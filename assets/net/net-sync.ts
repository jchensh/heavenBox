/**
 * 局域网对战，服务器端：给每个连着的人算“这一步该发给他什么”，只发变了的。
 *
 * 结果必须和 net-view.ts 的 projectView 一样（那是定义），这里只是它的省流量、省时间的做法：
 *  - createTickShare：每一步建一次、所有人共用。它记着哪些怪这一步变了（没变的怪谁都不用重算），
 *    并把每样东西 near / far 的样子各算一次存起来，八个人看同一只怪也只算一遍。
 *  - createViewerSync：每个人一个。begin() 给一份完整的底稿；之后每一步 tick() 把“现在该看到的”和“上次发给他的”
 *    一格一格比（格子 = 字段表里的一行），只把不一样的格子放进补丁。
 *  - 远处的东西，表里标了 lazy 的格子（位置）隔一会儿才更新（按编号错开）；死活、换代、进出视野当步就发。
 *
 * 补丁和底稿的格式写在 net-protocol.ts 开头。
 */
import type { Fighter, Loot, LootBag, MatchState, Monster } from '../sim/types.ts';
import { type Plan, type Plans, filterEvents, plansOf, projectBag, projectFighter, projectGlobals, projectLoot, projectMap, projectMonster, readCell } from './net-mask.ts';
import type { NetBase, NetDelta, NetEntry, NetPatch } from './net-protocol.ts';
import { type Baseline, type Eye, type ViewerTiers, FAR, SELF, TIER_NAMES, createTiers, eventViewerOf, eyeOf, updateTiers } from './net-view.ts';
import { FAR_REFRESH_TICKS } from './net-view-policy.ts';

// ───────────────────────── 一条记录“摊平”以后的样子，和怎么比 ─────────────────────────

/** 一条遮好的记录，按字段表的格子摊平。vals[j] = 第 j 格的值；值是对象的格子比的时候才转成文字（转过的存在 strs 里）。 */
interface Enc {
  readonly rec: object;
  readonly vals: unknown[];
  strs: (string | undefined)[] | null;
}

function encode(plan: Plan, rec: object): Enc {
  const cells = plan.cells;
  const vals = new Array<unknown>(cells.length);
  for (let j = 0; j < cells.length; j++) vals[j] = readCell(rec, cells[j]!);
  return { rec, vals, strs: null };
}

function textOf(e: Enc, j: number): string {
  let strs = e.strs;
  if (strs === null) strs = e.strs = new Array<string | undefined>(e.vals.length);
  let s = strs[j];
  if (s === undefined) s = strs[j] = JSON.stringify(e.vals[j]);
  return s;
}

function sameCell(a: Enc, b: Enc, j: number): boolean {
  const x = a.vals[j];
  const y = b.vals[j];
  if (x === y) return true;
  if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') return false;
  return textOf(a, j) === textOf(b, j);
}

/** 上次发的是 prev，现在是 cur：哪些格子要发。prev 没有 = 全部。一格都不用发返回 null。 */
function diff(plan: Plan, prev: Enc | undefined, cur: Enc): NetDelta | null {
  if (prev === cur) return null;
  let delta: NetDelta | null = null;
  const paths = plan.paths;
  for (let j = 0; j < paths.length; j++) {
    if (prev !== undefined && sameCell(prev, cur, j)) continue;
    if (delta === null) delta = {};
    delta[paths[j]!] = cur.vals[j];
  }
  return delta;
}

/** 有没有“不带 lazy 的格子”变了（= 要当步就发）。 */
function urgentChange(plan: Plan, prev: Enc, cur: Enc): boolean {
  for (let j = 0; j < plan.paths.length; j++) if (!plan.lazy[j] && !sameCell(prev, cur, j)) return true;
  return false;
}
function anyChange(plan: Plan, prev: Enc, cur: Enc): boolean {
  for (let j = 0; j < plan.paths.length; j++) if (!sameCell(prev, cur, j)) return true;
  return false;
}

// ───────────────────────── 怪：这一步变了没有 ─────────────────────────

/**
 * 怪身上“会变、而且会影响发出去的东西”的字段。每一步拿它们和上一步的快照比，没变的怪整个跳过
 * （一千五百多只怪，一步里真正在动的通常只有几只到几十只）。
 * 表里某一格换了档、让别的字段也会发出去时，要把那个字段加进来；net-replica.test.ts 照字段表逐格检查有没有漏。
 * 为什么手写：这里每步要读 1593 × 16 个数，照名单循环着读比手写慢十来倍。
 */
export const MONSTER_STAMP_FIELDS = [
  'generation', 'alive', 'x', 'z', 'yaw', 'moveSpeed', 'hp', 'maxHp', 'speed', 'radius', 'homeX', 'homeZ',
  'targetFighterId', 'lastAttackTick', 'deathTick', 'stunTicks',
] as const;
const STAMP = MONSTER_STAMP_FIELDS.length;

/** 把这只怪现在的数写进快照，返回和上一次比变了没有。 */
function stampMonster(m: Monster, s: Float64Array, o: number): boolean {
  let changed = false;
  let v: number;
  v = m.generation; if (s[o] !== v) { s[o] = v; changed = true; }
  v = m.alive ? 1 : 0; if (s[o + 1] !== v) { s[o + 1] = v; changed = true; }
  v = m.x; if (s[o + 2] !== v) { s[o + 2] = v; changed = true; }
  v = m.z; if (s[o + 3] !== v) { s[o + 3] = v; changed = true; }
  v = m.yaw; if (s[o + 4] !== v) { s[o + 4] = v; changed = true; }
  v = m.moveSpeed; if (s[o + 5] !== v) { s[o + 5] = v; changed = true; }
  v = m.hp; if (s[o + 6] !== v) { s[o + 6] = v; changed = true; }
  v = m.maxHp; if (s[o + 7] !== v) { s[o + 7] = v; changed = true; }
  v = m.speed; if (s[o + 8] !== v) { s[o + 8] = v; changed = true; }
  v = m.radius; if (s[o + 9] !== v) { s[o + 9] = v; changed = true; }
  v = m.homeX; if (s[o + 10] !== v) { s[o + 10] = v; changed = true; }
  v = m.homeZ; if (s[o + 11] !== v) { s[o + 11] = v; changed = true; }
  v = m.targetFighterId; if (s[o + 12] !== v) { s[o + 12] = v; changed = true; }
  v = m.lastAttackTick; if (s[o + 13] !== v) { s[o + 13] = v; changed = true; }
  v = m.deathTick; if (s[o + 14] !== v) { s[o + 14] = v; changed = true; }
  v = m.stunTicks; if (s[o + 15] !== v) { s[o + 15] = v; changed = true; }
  return changed;
}

// ───────────────────────── 每一步共用的那一份 ─────────────────────────

/** 跨步留着的部分（快照、哪一步变的、算好的样子）。 */
interface Core {
  readonly baseline: Baseline;
  readonly plans: Plans;
  tick: number;
  readonly stamp: Float64Array;
  /** 第 i 只怪最近一次“有会发出去的字段变了”是哪一步；far 的样子变了是哪一步；far 里不带 lazy 的格子变了是哪一步。 */
  readonly dirtyTick: Int32Array;
  readonly farDirtyTick: Int32Array;
  readonly urgentTick: Int32Array;
  readonly monFar: Enc[];
  readonly monNear: (Enc | undefined)[];
  readonly fFar: Enc[];
  readonly fDirtyTick: number[];
  readonly fUrgentTick: number[];
  readonly lootAlive: boolean[];
  readonly lootDirtyTick: number[];
  /** [档位][编号] → 算好的样子（散装备除了“在不在”什么都不变，所以能一直留着）。 */
  readonly lootEnc: (Enc | undefined)[][];
}

/** 每一步建一次、所有人共用的那一份。里面的东西只给 createViewerSync 用。 */
export interface TickShare {
  readonly tick: number;
  readonly baseline: Baseline;
}

interface Share extends TickShare {
  readonly core: Core;
  readonly state: MatchState;
  /** [档位][编号]，用到才算。 */
  readonly fEnc: (Enc | undefined)[][];
  readonly bagEnc: (Enc | undefined)[][];
  readonly globals: Enc;
}

function farFighter(core: Core, f: Fighter, tick: number): Enc {
  return encode(core.plans.fighter, projectFighter(f, 'far', tick, core.baseline.policy));
}
function farMonster(core: Core, m: Monster, i: number): Enc {
  return encode(core.plans.monster, projectMonster(m, 'far', core.baseline.monsters[i] ?? null, core.baseline.policy));
}

function newCore(state: MatchState, baseline: Baseline): Core {
  const n = state.monsters.length;
  const tick = state.tick;
  const core: Core = {
    baseline, plans: plansOf(baseline.policy), tick,
    stamp: new Float64Array(n * STAMP),
    dirtyTick: new Int32Array(n).fill(tick), farDirtyTick: new Int32Array(n).fill(tick), urgentTick: new Int32Array(n).fill(tick),
    monFar: [], monNear: new Array<Enc | undefined>(n),
    fFar: [], fDirtyTick: [], fUrgentTick: [],
    lootAlive: [], lootDirtyTick: [], lootEnc: [[], [], [], []],
  };
  for (let i = 0; i < n; i++) {
    const m = state.monsters[i]!;
    stampMonster(m, core.stamp, i * STAMP);
    core.monFar.push(farMonster(core, m, i));
  }
  for (let i = 0; i < state.fighters.length; i++) {
    core.fFar.push(farFighter(core, state.fighters[i]!, tick));
    core.fDirtyTick.push(tick);
    core.fUrgentTick.push(tick);
  }
  for (let i = 0; i < state.loot.length; i++) {
    core.lootAlive.push(state.loot[i]!.alive);
    core.lootDirtyTick.push(tick);
  }
  return core;
}

function advanceCore(core: Core, state: MatchState): void {
  const tick = state.tick;
  core.tick = tick;
  const plans = core.plans;
  const monsters = state.monsters;
  const stamp = core.stamp;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (!stampMonster(m, stamp, i * STAMP)) continue;
    core.dirtyTick[i] = tick;
    core.monNear[i] = undefined;
    const before = core.monFar[i]!;
    const now = farMonster(core, m, i);
    if (!anyChange(plans.monster, before, now)) continue;
    core.farDirtyTick[i] = tick;
    if (urgentChange(plans.monster, before, now)) core.urgentTick[i] = tick;
    core.monFar[i] = now;
  }
  for (let i = 0; i < state.fighters.length; i++) {
    const before = core.fFar[i]!;
    const now = farFighter(core, state.fighters[i]!, tick);
    if (!anyChange(plans.fighter, before, now)) continue;
    core.fDirtyTick[i] = tick;
    if (urgentChange(plans.fighter, before, now)) core.fUrgentTick[i] = tick;
    core.fFar[i] = now;
  }
  const loot = state.loot;
  for (let i = 0; i < loot.length; i++) {
    const alive = loot[i]!.alive;
    if (i < core.lootAlive.length && core.lootAlive[i] === alive) continue;
    core.lootAlive[i] = alive;
    core.lootDirtyTick[i] = tick;
    for (let t = 0; t < 4; t++) core.lootEnc[t]![i] = undefined;
  }
}

/**
 * 每个服务器步建一次（stepMatch 之后、给各人算补丁之前）。
 * previous = 上一步的那一份：给了才能跳过没变的怪；不给也对，只是每一步都把所有怪重算一遍，慢。
 * 同一局里 baseline 必须始终是同一个。
 */
export function createTickShare(state: MatchState, baseline: Baseline, previous?: TickShare): TickShare {
  const old = previous === undefined ? undefined : (previous as Share).core;
  let core: Core;
  if (old !== undefined && old.baseline === baseline && old.stamp.length === state.monsters.length * STAMP && old.fFar.length === state.fighters.length && old.tick <= state.tick) {
    core = old;
    advanceCore(core, state);
  } else core = newCore(state, baseline);
  const share: Share = {
    tick: state.tick, baseline, core, state,
    fEnc: [[], [], [], []], bagEnc: [[], [], [], []],
    globals: encode(core.plans.global, projectGlobals(state, baseline.matchId, baseline.policy)),
  };
  return share;
}

function fighterEnc(share: Share, i: number, tier: number): Enc {
  if (tier <= FAR) return share.core.fFar[i]!;
  const row = share.fEnc[tier]!;
  let e = row[i];
  if (e === undefined) e = row[i] = encode(share.core.plans.fighter, projectFighter(share.state.fighters[i]!, TIER_NAMES[tier]!, share.tick, share.baseline.policy));
  return e;
}

function monsterNear(share: Share, i: number): Enc {
  const core = share.core;
  let e = core.monNear[i];
  if (e === undefined) e = core.monNear[i] = encode(core.plans.monster, projectMonster(share.state.monsters[i]!, 'near', null, share.baseline.policy));
  return e;
}

function lootEnc(share: Share, i: number, tier: number): Enc {
  const row = share.core.lootEnc[tier]!;
  let e = row[i];
  if (e === undefined) e = row[i] = encode(share.core.plans.loot, projectLoot(share.state.loot[i]!, TIER_NAMES[tier]!, share.baseline.policy));
  return e;
}

/** 遗物在 absent / far / near 的样子（self 的样子和“谁在看”有关，由各人自己算）。 */
function bagEnc(share: Share, i: number, tier: number): Enc {
  const row = share.bagEnc[tier]!;
  let e = row[i];
  if (e === undefined) e = row[i] = encode(share.core.plans.bag, projectBag(share.state.bags[i]!, TIER_NAMES[tier]!, null, share.baseline.policy));
  return e;
}

// ───────────────────────── 每个人一个 ─────────────────────────

export interface ViewerSyncOptions {
  /** 他是几号（Fighter.id）。 */
  readonly seat: number;
  /** 他报的屏幕宽高比（会被收进 1 ～ 2.4）。之后窗口大小变了用 setAspect 改。 */
  readonly aspect: number;
  /** 这一局的开局记录（createBaseline）。对局编号和字段表都在它里面。 */
  readonly baseline: Baseline;
  /** 远处的位置隔几步更新一次；不给用 FAR_REFRESH_TICKS。测试里传 1 = 每步都更新。 */
  readonly farRefreshTicks?: { readonly fighter: number; readonly monster: number };
}

export interface ViewerSync {
  readonly seat: number;
  /** 他现在对每样东西的档位（只读，给测试和排查用）。 */
  readonly tiers: ViewerTiers;
  /**
   * 一份完整的底稿（开局，或者中途连回来）。之后的 tick() 都是相对它的变化。
   * share 给这一步共用的那一份；不给就临时建一份（慢一点，结果一样）。
   */
  begin(state: MatchState, share?: TickShare): NetBase;
  /**
   * 这一步的补丁。每个 share 只能调一次，而且要按步数从小到大调（跳过几步没关系，下一次会把落下的一起补上）。
   * afterEndTicks = 对局结束后又过了多少步（结束后还想让镜头换到冠军身上就继续调，传累计的步数）。
   */
  tick(state: MatchState, share: TickShare, afterEndTicks?: number): NetPatch;
  /**
   * 他的窗口变了形状（客户端在 in 消息里重新报了宽高比）：换成新的视野半径，下一步 tick() 自然按新半径重新定档。
   * 变宽：新进视野的东西下一步就带着细节发过去。变窄：已经在近处的要出了新的外圈才收回。
   */
  setAspect(aspect: number): void;
}

/** 从上次同步到现在，这个编号有没有跨过一次“该更新了”的时刻（每 every 步一次，按编号错开）。 */
function crossed(tick: number, synced: number, id: number, every: number): boolean {
  return every <= 1 || Math.floor((tick + id) / every) > Math.floor((synced + id) / every);
}

export function createViewerSync(options: ViewerSyncOptions): ViewerSync {
  const { seat, baseline } = options;
  const policy = baseline.policy;
  const plans = plansOf(policy);
  let eye: Eye = eyeOf(seat, options.aspect);
  const everyF = Math.max(1, Math.floor(options.farRefreshTicks?.fighter ?? FAR_REFRESH_TICKS.fighter));
  const everyM = Math.max(1, Math.floor(options.farRefreshTicks?.monster ?? FAR_REFRESH_TICKS.monster));

  let began = false;
  let tiers: ViewerTiers = { focus: seat, fighters: new Uint8Array(0), monsters: new Uint8Array(0), loot: [], bags: [], bossInView: false, bossId: -1 };
  let sentFocus = seat;
  // 上次发给他的：每样东西的样子、当时的档位、是哪一步。
  let sentF: Enc[] = [];
  let tierF: number[] = [];
  let syncF: number[] = [];
  let sentM: Enc[] = [];
  let tierM = new Uint8Array(0);
  let syncM = new Int32Array(0);
  let sentL: Enc[] = [];
  let tierL: number[] = [];
  let syncL: number[] = [];
  let sentB: Enc[] = [];
  let sentG: Enc | undefined;

  const ownLooting = (state: MatchState) => {
    const own = state.fighters[seat];
    return own !== undefined && own.alive ? own.looting : null;
  };
  const bagFor = (share: Share, i: number, tier: number): Enc =>
    tier === SELF ? encode(plans.bag, projectBag(share.state.bags[i]!, 'self', ownLooting(share.state), policy)) : bagEnc(share, i, tier);

  function begin(state: MatchState, given?: TickShare): NetBase {
    const share = (given ?? createTickShare(state, baseline)) as Share;
    if (share.baseline !== baseline) throw new Error('net-sync：这一份 share 不是这一局的');
    const tick = share.tick;
    tiers = createTiers(state, seat);
    updateTiers(tiers, state, eye, 0, policy);
    sentFocus = tiers.focus;
    const nF = state.fighters.length;
    const nM = state.monsters.length;
    sentF = [];
    tierF = [];
    syncF = [];
    for (let i = 0; i < nF; i++) {
      const t = tiers.fighters[i]!;
      sentF.push(fighterEnc(share, i, t));
      tierF.push(t);
      syncF.push(tick);
    }
    sentM = new Array<Enc>(nM);
    tierM = new Uint8Array(nM);
    syncM = new Int32Array(nM).fill(tick);
    for (let i = 0; i < nM; i++) {
      const t = tiers.monsters[i]!;
      sentM[i] = t > FAR ? monsterNear(share, i) : share.core.monFar[i]!;
      tierM[i] = t;
    }
    sentL = [];
    tierL = [];
    syncL = [];
    for (let i = 0; i < state.loot.length; i++) {
      const t = tiers.loot[i]!;
      sentL.push(lootEnc(share, i, t));
      tierL.push(t);
      syncL.push(tick);
    }
    sentB = [];
    for (let i = 0; i < state.bags.length; i++) sentB.push(bagFor(share, i, tiers.bags[i]!));
    sentG = share.globals;
    began = true;
    return {
      ...projectGlobals(state, baseline.matchId, policy),
      map: projectMap(state.map, baseline.matchId, policy),
      fighters: sentF.map((e) => e.rec as Fighter),
      monsters: { keys: [...plans.monster.paths], rows: sentM.map((e) => e.vals) },
      loot: sentL.map((e) => e.rec as Loot),
      bags: sentB.map((e) => e.rec as LootBag),
      focus: tiers.focus,
    };
  }

  function tick(state: MatchState, given: TickShare, afterEndTicks = 0): NetPatch {
    if (!began) throw new Error('net-sync：先调 begin() 才能调 tick()');
    const share = given as Share;
    if (share.baseline !== baseline) throw new Error('net-sync：这一份 share 不是这一局的');
    const core = share.core;
    const now = share.tick;
    updateTiers(tiers, state, eye, afterEndTicks, policy);
    const patch: NetPatch = { tick: now };
    if (tiers.focus !== sentFocus) {
      sentFocus = tiers.focus;
      patch.c = sentFocus;
    }

    // 角色：近处的和自己每步都比；远处的只在要紧的变了、或者轮到它更新位置时才比。
    let entries: NetEntry[] | null = null;
    for (let i = 0; i < sentF.length; i++) {
      const t = tiers.fighters[i]!;
      if (t === FAR && tierF[i] === FAR) {
        const synced = syncF[i]!;
        if (!(core.fUrgentTick[i]! > synced || (core.fDirtyTick[i]! > synced && crossed(now, synced, i, everyF)))) continue;
      }
      const enc = fighterEnc(share, i, t);
      const delta = diff(plans.fighter, sentF[i], enc);
      if (delta !== null) (entries ??= []).push([i, delta]);
      sentF[i] = enc;
      tierF[i] = t;
      syncF[i] = now;
    }
    if (entries !== null) patch.f = entries;

    // 怪：绝大多数这一步没变、档位也没变，第一行就跳过了。
    entries = null;
    const mt = tiers.monsters;
    const dirty = core.dirtyTick;
    const farDirty = core.farDirtyTick;
    const urgent = core.urgentTick;
    for (let i = 0; i < sentM.length; i++) {
      const t = mt[i]!;
      const synced = syncM[i]!;
      if (t === tierM[i]) {
        if (t > FAR) {
          if (dirty[i]! <= synced) continue;
        } else if (farDirty[i]! <= synced || !(urgent[i]! > synced || crossed(now, synced, i, everyM))) continue;
      }
      const enc = t > FAR ? monsterNear(share, i) : core.monFar[i]!;
      const delta = diff(plans.monster, sentM[i], enc);
      if (delta !== null) (entries ??= []).push([i, delta]);
      sentM[i] = enc;
      tierM[i] = t;
      syncM[i] = now;
    }
    if (entries !== null) patch.m = entries;

    // 散装备：只有新掉的、被拿走的、档位变了的才比。
    entries = null;
    const loot = state.loot;
    for (let i = 0; i < loot.length; i++) {
      const t = tiers.loot[i]!;
      const fresh = i >= sentL.length;
      if (!fresh && t === tierL[i] && core.lootDirtyTick[i]! <= syncL[i]!) continue;
      const enc = lootEnc(share, i, t);
      const delta = diff(plans.loot, fresh ? undefined : sentL[i], enc);
      if (delta !== null) (entries ??= []).push([i, delta]);
      sentL[i] = enc;
      tierL[i] = t;
      syncL[i] = now;
    }
    if (entries !== null) patch.l = entries;

    // 遗物：最多八个，每步都比。
    entries = null;
    const bags = state.bags;
    for (let i = 0; i < bags.length; i++) {
      const enc = bagFor(share, i, tiers.bags[i]!);
      const delta = diff(plans.bag, i >= sentB.length ? undefined : sentB[i], enc);
      if (delta !== null) (entries ??= []).push([i, delta]);
      sentB[i] = enc;
    }
    if (entries !== null) patch.b = entries;

    const g = diff(plans.global, sentG, share.globals);
    if (g !== null) patch.g = g;
    sentG = share.globals;

    // 过滤事件时问“他看得见谁”：和定义（projectView）用同一个 eventViewerOf，照当步的档位表答。
    if (state.events.length > 0) {
      const events = filterEvents(state.events, state, eventViewerOf(seat, tiers), policy);
      if (events.length > 0) patch.e = events;
    }
    return patch;
  }

  return {
    seat,
    get tiers() {
      return tiers;
    },
    begin,
    tick,
    setAspect(aspect: number): void {
      eye = eyeOf(seat, aspect);
    },
  };
}

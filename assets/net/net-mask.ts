/**
 * 局域网对战：把真实状态变成“某一个人该看到的样子”。全是纯函数，照 net-view-policy.ts 的字段表做。
 *
 * 规矩：
 *  - 出来的永远是完整、类型正确的记录（画面层不会遇到 undefined）；不给看的字段填成固定的“中性值”，和真实值无关。
 *  - 出来的记录不和真实状态共用任何会被规则改写的对象（都抄了一份），所以可以留着、晚一点再发。
 *  - 别人的装备 = 同部位同品质的标准件（baseItem）；别人和怪的血量 = 四舍五入到 1% 的百分比配最大生命 100。
 *  - 远处的怪 = 它开局时的那条记录，只把表里 far 的那几格换成现在的值：没被动过的营地开局以后一个字节都不用发。
 */
import { BOSS_TIER, SLOTS } from '../sim/config.ts';
import { baseItem } from '../sim/items.ts';
import type {
  BotBrain, CircleState, ClassState, Fighter, GameMap, Gear, Item, Loot, LootBag, LootingState, MatchState, Monster, Rarity, SimEvent, Slot, Stats,
} from '../sim/types.ts';
import {
  type Coarse, type PolicyKind, type PolicyRow, type ViewPolicy, type ViewTier,
  GLOBAL_NOT_SYNCED, LOOT_HIT_FLASH_TICKS, SPECTATE_DELAY_TICKS, TIER_RANK, VIEW_POLICY,
} from './net-view-policy.ts';

type Bag = Record<string, unknown>;

// ───────────────────────── 字段表编译成“一格一格” ─────────────────────────

/** 表里的一格：顶层字段，或者“对象.字段”。 */
export interface Cell {
  readonly path: string;
  readonly head: string;
  readonly sub: string | null;
  readonly row: PolicyRow;
}

/** 一种东西的全部格子，和每一档各给什么（'exact' 原值 / 粗略版的名字 / null 不给）。 */
export interface Plan {
  readonly kind: PolicyKind;
  readonly cells: readonly Cell[];
  readonly paths: readonly string[];
  readonly index: ReadonlyMap<string, number>;
  /** forms[TIER_RANK[档]][第几格]；怪的首领另有一份。 */
  readonly forms: readonly (readonly (Coarse | 'exact' | null)[])[];
  readonly bossForms: readonly (readonly (Coarse | 'exact' | null)[])[];
  /** 远处可以晚一点更新的格子（下标）。 */
  readonly lazy: readonly boolean[];
}

const TIERS: readonly ViewTier[] = ['absent', 'far', 'near', 'self'];

/** 这一格在这一档给什么。 */
export function formOf(row: PolicyRow, tier: ViewTier, boss = false): Coarse | 'exact' | null {
  if (tier === 'absent') return null;
  const need = boss && row.boss !== undefined ? row.boss : row.tier;
  if (need !== 'never' && TIER_RANK[tier] >= TIER_RANK[need]) return 'exact';
  const coarse = row.coarse;
  if (coarse === undefined) return null;
  if (tier !== 'far' && coarse.near !== undefined) return coarse.near;
  return coarse.far ?? null;
}

function compile(kind: PolicyKind, rows: readonly PolicyRow[]): Plan {
  const used = kind === 'global' ? rows.filter((r) => !GLOBAL_NOT_SYNCED.includes(r.path)) : rows;
  const cells: Cell[] = used.map((row) => {
    const dot = row.path.indexOf('.');
    return { path: row.path, head: dot < 0 ? row.path : row.path.slice(0, dot), sub: dot < 0 ? null : row.path.slice(dot + 1), row };
  });
  const index = new Map<string, number>();
  cells.forEach((c, i) => index.set(c.path, i));
  return {
    kind, cells, paths: cells.map((c) => c.path), index,
    forms: TIERS.map((t) => cells.map((c) => formOf(c.row, t, false))),
    bossForms: TIERS.map((t) => cells.map((c) => formOf(c.row, t, true))),
    lazy: cells.map((c) => c.row.lazy === true),
  };
}

export type Plans = Readonly<Record<PolicyKind, Plan>>;
const compiled = new WeakMap<ViewPolicy, Plans>();

/** 字段表 → 每种东西的格子（同一张表只编译一次）。 */
export function plansOf(policy: ViewPolicy = VIEW_POLICY): Plans {
  let plans = compiled.get(policy);
  if (plans === undefined) {
    plans = {
      fighter: compile('fighter', policy.fighter), monster: compile('monster', policy.monster),
      loot: compile('loot', policy.loot), bag: compile('bag', policy.bag), global: compile('global', policy.global),
    };
    compiled.set(policy, plans);
  }
  return plans;
}

/** 读 / 写一格。 */
export function readCell(record: object, cell: Cell): unknown {
  const top = (record as Bag)[cell.head];
  return cell.sub === null ? top : (top as Bag)[cell.sub];
}
export function writeCell(record: object, cell: Cell, value: unknown): void {
  if (cell.sub === null) (record as Bag)[cell.head] = value;
  else ((record as Bag)[cell.head] as Bag)[cell.sub] = value;
}

/** 纯数据的深拷贝。 */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = cloneValue(value[i]);
    return out as T;
  }
  const out: Bag = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) out[keys[i]!] = cloneValue((value as Bag)[keys[i]!]);
  return out as T;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

// ───────────────────────── 中性值（不给看的字段一律是这些，和真实状态无关） ─────────────────────────

const NEUTRAL_BRAIN: BotBrain = deepFreeze({
  nextThinkTick: 0, goalX: 0, goalZ: 0, goalId: -1, goalLootKind: 'loot', stuckX: 0, stuckZ: 0, stuckTick: 0,
  detour: 0, detourUntilTick: 0, routing: false, routeX: 0, routeZ: 0, routeTick: 0, dodgeKey: -1, dodgeTick: -1,
  ultIdleTick: 0, ultHoldTick: 0, orbit: 1, keepTick: 0, fleeX: 0, fleeZ: 0, fleeTick: 0,
});
const NEUTRAL_CLS: ClassState = deepFreeze({
  tier: 0, fury: 0, cast: null, dashCharges: 1, dashRechargeTicks: 0, dashTouched: [], lastSkill: '', lastSkillTick: -1,
  openingKind: 'none', openingId: -1, openingHits: 0, openingTick: -1, sureCritTicks: 0,
  shield: 0, tideTicks: 0, gust: 0, galeTicks: 0, riposteTicks: 0, evadeTicks: 0, mistTicks: 0,
  woundTicks: 0, slowTicks: 0, slowFraction: 0, tideHitTick: -1, foeId: -1, foeTick: -1,
});
/** 中性属性：最大生命 100（配合血量百分比），其余全 0。事件里遮掉的属性也用它。 */
export const NEUTRAL_STATS: Stats = deepFreeze({ maxHp: 100, atk: 0, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 });
const NEUTRAL_GEAR: Gear = deepFreeze([null, null, null, null]);
const NEUTRAL_DASH_TOUCHED: number[] = deepFreeze([]);
const NEUTRAL_SKILL_CD: [number, number] = deepFreeze([0, 0]);
const NEUTRAL_FIGHTER: Fighter = deepFreeze({
  id: 0, name: '', isBot: false, classId: null, cls: NEUTRAL_CLS, autoKeepMain: true, alive: false, x: 0, z: 0, yaw: 0, moveSpeed: 0,
  hp: 100, stats: NEUTRAL_STATS, power: 0, gear: NEUTRAL_GEAR, exp: 0, realmLevel: 0, autoDismantleBelow: 0, looting: null,
  stunTicks: 0, stunImmuneTicks: 0, kills: 0, monsterKills: 0, attackCdTicks: 0, skillCdTicks: NEUTRAL_SKILL_CD,
  dashTicks: 0, dashDx: 0, dashDz: 0, targetKind: 'none', targetId: -1, lastCombatTick: -1, lastAttackTick: -1, lastWhirlwindTick: -1,
  lastAttackerId: -1, lastAttackerTick: -1, lastAttackerHits: 0, outsideCircle: false, deathTick: -1, rank: 0, killedBy: '',
  goal: 'human', brain: NEUTRAL_BRAIN,
});
const NEUTRAL_MONSTER: Monster = deepFreeze({
  id: 0, tier: 1, generation: 1, alive: false, x: 0, z: 0, yaw: 0, moveSpeed: 0, hp: 100, maxHp: 100, atk: 0, speed: 0, radius: 0,
  homeX: 0, homeZ: 0, targetFighterId: -1, returning: false, attackCdTicks: 0, lastAttackTick: -1, deathTick: -1, stunTicks: 0, stunImmuneTicks: 0,
});
/** 在搜刮的空壳：只说明“窗口开着”，不带在看哪一件。 */
const NEUTRAL_LOOTING: LootingState = deepFreeze({
  sourceKind: 'loot', sourceId: -1, itemUid: 0, windowOpenTick: 0, itemTick: 0, decideTick: 0, moveArmed: false, lastHitTick: -1, handled: 0,
});
const NEUTRAL_CIRCLE: CircleState = deepFreeze({
  phase: 0, cx: 0, cz: 0, radius: 0, fromRadius: 0, toRadius: 0, shrinking: false, ticksToNextChange: 0, damagePercentPerSecond: 0,
});

/** 同部位、同品质的标准件（没有词条、数值是表里的中心值、编号 0）：除了部位和品质什么都不透露。每种只有一份，冻结的。 */
const LOOK_ITEMS: Item[] = [];
for (let s = 0; s < SLOTS.length; s++) for (let r = 0; r < 8; r++) LOOK_ITEMS.push(deepFreeze(baseItem(SLOTS[s]!, r as Rarity, 0)));
export function lookItem(slot: Slot, rarity: number): Item {
  const s = SLOTS.indexOf(slot);
  const r = rarity >= 0 && rarity <= 7 ? Math.floor(rarity) : 0;
  return LOOK_ITEMS[(s < 0 ? 0 : s) * 8 + r]!;
}
const NEUTRAL_ITEM = lookItem('weapon', 0);
const NEUTRAL_LOOT: Loot = deepFreeze({ id: 0, alive: false, x: 0, z: 0, item: NEUTRAL_ITEM });
const NEUTRAL_BAG: LootBag = deepFreeze({ id: 0, alive: false, x: 0, z: 0, ownerId: -1, ownerName: '', items: [] });
const NEUTRAL_GLOBALS = deepFreeze({ seed: 0, tick: 0, phase: 'running', winnerId: -1, nextItemUid: 0, circle: NEUTRAL_CIRCLE, showdown: null, rngState: 0 });

/** 每种东西的中性记录（冻结的）：复制品用它核对补丁里每一格的类型，和给新掉的散装备 / 遗物垫底。 */
export function neutralOf(kind: PolicyKind): object {
  switch (kind) {
    case 'fighter': return NEUTRAL_FIGHTER;
    case 'monster': return NEUTRAL_MONSTER;
    case 'loot': return NEUTRAL_LOOT;
    case 'bag': return NEUTRAL_BAG;
    case 'global': return NEUTRAL_GLOBALS;
  }
}

// ───────────────────────── 粗略版 ─────────────────────────

/**
 * 血量 → 整数百分比：四舍五入（和头顶血条自己画的时候取整到 1% 是同一个取法）；没血了是 0，还有血至少是 1。
 * 同一个百分比里的不同血量，别人分不出来——包括“满血”和“只差不到半个百分点”：有没有被蹭掉一点点血，别人看不出来。
 */
export function hpPercent(hp: number, maxHp: number): number {
  if (!(hp > 0)) return 0;
  const p = Math.round((hp / (maxHp >= 1 ? maxHp : 1)) * 100);
  return p < 1 ? 1 : p > 100 ? 100 : p;
}

/** 护盾 ÷ 最大生命 → 整数百分比（四舍五入，和头顶标签上护盾条的取整一致）。 */
export function shieldPercent(shield: number, maxHp: number): number {
  if (!(shield > 0)) return 0;
  return Math.round((shield / (maxHp >= 1 ? maxHp : 1)) * 100);
}

const gearLooks = new Map<number, Gear>();
/** 四个部位各换成标准件。同样的四件品质永远返回同一个（冻结的）数组。 */
function gearLook(gear: Gear): Gear {
  let key = 0;
  for (let i = 0; i < 4; i++) {
    const item = gear[i]!;
    key = key * 33 + (item === null ? 0 : 1 + (SLOTS.indexOf(item.slot) & 3) * 8 + (item.rarity & 7));
  }
  let look = gearLooks.get(key);
  if (look === undefined) {
    look = deepFreeze(gear.map((item) => (item === null ? null : lookItem(item.slot, item.rarity))) as Gear);
    gearLooks.set(key, look);
  }
  return look;
}

/** “窗口开着时刚挨打”（画面上搜刮的光圈变红）：和 assets/game/hud-loot.ts 的 lootingUnderAttack 是同一个判断。 */
function lootingFlag(looting: LootingState | null, tick: number): LootingState | null {
  if (looting === null) return null;
  const hit = looting.lastHitTick;
  if (hit < 0 || tick - hit > LOOT_HIT_FLASH_TICKS) return NEUTRAL_LOOTING;
  // 挨打的那一步别人在画面上本来就看得见（出手事件），所以原样给；过了闪红的时间就收回。
  return { ...NEUTRAL_LOOTING, lastHitTick: hit };
}

function bestOf(items: readonly Item[]): number {
  let best = 0;
  for (let i = 0; i < items.length; i++) if (items[i]!.rarity > best) best = items[i]!.rarity;
  return best;
}

/** 算一格的粗略版。value = 这一格的真实值，source = 整条真实记录，tick = 现在第几步。 */
function coarseValue(as: Coarse, value: unknown, source: object, tick: number): unknown {
  const src = source as { hp: number; maxHp?: number; stats?: Stats; cls?: ClassState };
  switch (as) {
    case 'tenth':
      return Math.round((value as number) * 10) / 10 + 0;
    case 'percent':
      return hpPercent(src.hp, src.stats !== undefined ? src.stats.maxHp : src.maxHp!);
    case 'hundred':
      return 100;
    case 'flag':
      return (value as number) > 0 ? 1 : 0;
    case 'target-flag':
      return (value as number) >= 0 ? 0 : -1;
    case 'shield-percent':
      return shieldPercent(value as number, src.stats!.maxHp);
    case 'gear-look':
      return gearLook(value as Gear);
    case 'looting-flag':
      return lootingFlag(value as LootingState | null, tick);
    case 'item-look':
      return lookItem((value as Item).slot, (value as Item).rarity);
    case 'bag-best': {
      const items = value as Item[];
      const best = lookItem('weapon', bestOf(items));
      return items.map(() => best);
    }
    case 'bag-look':
      return (value as Item[]).map((item) => lookItem(item.slot, item.rarity));
  }
}

/** 把 source 里这一档看得到的格子写进 out（out 事先是中性值 / 开局记录）。 */
function fill(out: object, source: object, plan: Plan, forms: readonly (Coarse | 'exact' | null)[], tick: number): void {
  const cells = plan.cells;
  for (let i = 0; i < cells.length; i++) {
    const form = forms[i]!;
    if (form === null) continue;
    const cell = cells[i]!;
    const value = readCell(source, cell);
    writeCell(out, cell, form === 'exact' ? cloneValue(value) : coarseValue(form, value, source, tick));
  }
}

// ───────────────────────── 四种东西 ─────────────────────────

/** 一个角色在这一档的样子。tick = 现在第几步（只用来判断“搜刮时刚挨打”还闪不闪）。absent 按 far 算（角色不会整个消失）。 */
export function projectFighter(f: Fighter, tier: ViewTier, tick: number, policy: ViewPolicy = VIEW_POLICY): Fighter {
  const plan = plansOf(policy).fighter;
  const out: Fighter = { ...NEUTRAL_FIGHTER, cls: { ...NEUTRAL_CLS }, stats: { ...NEUTRAL_STATS } };
  fill(out, f, plan, plan.forms[TIER_RANK[tier === 'absent' ? 'far' : tier]]!, tick);
  return out;
}

/**
 * 一只怪在这一档的样子。首领不管传哪一档都按 near（全图都有它的血条）。
 * near：从中性值起，填上 near 和 far 的格子。
 * far ：从 baseline（它开局时 near 的样子，见 createBaseline）起，只换 far 的格子；没给 baseline 就从中性值起。
 */
export function projectMonster(m: Monster, tier: ViewTier, baseline: Monster | null = null, policy: ViewPolicy = VIEW_POLICY): Monster {
  const plan = plansOf(policy).monster;
  const boss = m.tier === BOSS_TIER;
  const near = boss || TIER_RANK[tier] >= TIER_RANK.near;
  const out: Monster = { ...(near || baseline === null ? NEUTRAL_MONSTER : baseline) };
  fill(out, m, plan, (boss ? plan.bossForms : plan.forms)[near ? TIER_RANK.near : TIER_RANK.far]!, 0);
  return out;
}

/** 一件散装备在这一档的样子。absent = 不存在（alive false、位置 0、标准件）；self = 整件装备。 */
export function projectLoot(l: Loot, tier: ViewTier, policy: ViewPolicy = VIEW_POLICY): Loot {
  const out: Loot = { ...NEUTRAL_LOOT, id: l.id };
  if (tier === 'absent') return out;
  const plan = plansOf(policy).loot;
  fill(out, l, plan, plan.forms[TIER_RANK[tier]]!, 0);
  return out;
}

/**
 * 一个遗物在这一档的样子。absent = 不存在（alive false、空包）。
 * self（走到跟前，或者正在搜刮它）：最上面那一件（按 F 会先打开的）和 viewerLooting 正在看的那一件是整件，其余只有品质。
 */
export function projectBag(b: LootBag, tier: ViewTier, viewerLooting: LootingState | null = null, policy: ViewPolicy = VIEW_POLICY): LootBag {
  const out: LootBag = { ...NEUTRAL_BAG, id: b.id, items: [] };
  if (tier === 'absent') return out;
  const plan = plansOf(policy).bag;
  const forms = plan.forms[TIER_RANK[tier]]!;
  fill(out, b, plan, forms, 0);
  const at = plan.index.get('items');
  if (at !== undefined && forms[at] === 'exact') {
    const uid = viewerLooting !== null && viewerLooting.sourceKind === 'bag' && viewerLooting.sourceId === b.id ? viewerLooting.itemUid : -1;
    out.items = b.items.map((item, i) => (i === 0 || item.uid === uid ? cloneValue(item) : lookItem(item.slot, item.rarity)));
  }
  return out;
}

/** 全局那几样（不含四个数组、事件和地图）。 */
export type NetGlobals = Pick<MatchState, 'seed' | 'tick' | 'phase' | 'winnerId' | 'nextItemUid' | 'circle' | 'showdown' | 'rngState'>;

/** 全局部分该发的样子：种子换成公开的对局编号，随机数状态和装备编号是 0。 */
export function projectGlobals(state: MatchState, matchId: number, policy: ViewPolicy = VIEW_POLICY): NetGlobals {
  const plan = plansOf(policy).global;
  const out: NetGlobals = { seed: matchId, tick: state.tick, phase: 'running', winnerId: -1, nextItemUid: 0, circle: { ...NEUTRAL_CIRCLE }, showdown: null, rngState: 0 };
  fill(out, state, plan, plan.forms[TIER_RANK.far]!, 0);
  return out;
}

/** 地图该发的样子（开局发一次）：种子换成对局编号，出生点是空表。障碍物数组直接沿用（规则不会改它）。 */
export function projectMap(map: GameMap, matchId: number, policy: ViewPolicy = VIEW_POLICY): GameMap {
  const row = (path: string): boolean => {
    const r = policy.global.find((p) => p.path === path);
    return r !== undefined && formOf(r, 'far') === 'exact';
  };
  const out: GameMap = { seed: row('map.seed') ? map.seed : matchId, radius: row('map.radius') ? map.radius : 0, obstacles: row('map.obstacles') ? map.obstacles : [], spawnPoints: row('map.spawnPoints') ? map.spawnPoints : [] };
  if (map.terrain !== undefined && row('map.terrain')) out.terrain = map.terrain;
  return out;
}

// ───────────────────────── 看的资格 ─────────────────────────

/** 按距离定近还是远。d2 = 距离的平方；previous = 上一步的档（已经在近处的，要出了 leave 才算远）。 */
export function tierOf(d2: number, previous: ViewTier, enter: number, leave: number): 'near' | 'far' {
  const r = TIER_RANK[previous] >= TIER_RANK.near ? leave : enter;
  return d2 <= r * r ? 'near' : 'far';
}

/**
 * 这个人的镜头跟着谁（= 他的视野圆心）。和 assets/game/royale-camera.ts 的 chooseCameraTarget 是同一套规则（测试对过）：
 * 活着是自己；倒下后先停 SPECTATE_DELAY_TICKS 步，再跟打倒自己的人（按名字找，名字由房间保证不重复），没有就跟最近的幸存者；
 * 正在看的人也倒了就接着往下找；打完了跟冠军。
 * current = 上一步跟着谁（第一次传 seat）；afterEndTicks = 对局结束后又过了多少步（结束后 state.tick 不再走）。
 */
export function focusOf(state: MatchState, seat: number, current: number = seat, afterEndTicks = 0): number {
  const fighters = state.fighters;
  const self = fighters[seat];
  if (self === undefined) return seat;
  const tick = state.tick + afterEndTicks;
  if (state.phase === 'finished' && state.winnerId >= 0) {
    return current === seat && !self.alive && self.deathTick >= 0 && tick - self.deathTick < SPECTATE_DELAY_TICKS ? seat : state.winnerId;
  }
  if (self.alive) return seat;
  const watched = fighters[current] ?? self;
  if (watched.alive) return watched.id;
  if (watched.deathTick >= 0 && tick - watched.deathTick < SPECTATE_DELAY_TICKS) return watched.id;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (f.alive && f.name === watched.killedBy) return f.id;
  }
  let best = watched.id;
  let bestDistance = Infinity;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive) continue;
    const d = Math.hypot(f.x - watched.x, f.z - watched.z);
    if (d < bestDistance) {
      bestDistance = d;
      best = f.id;
    }
  }
  return best;
}

// ───────────────────────── 事件 ─────────────────────────

const farPositions = new WeakMap<ViewPolicy, (value: number, axis: 'x' | 'z') => number>();
/** 远处的人的位置，照字段表“角色”那张里 x / z 两行在 far 档给的样子算（原值 / 粗略版 / 不给就是 0）。 */
function farPosition(policy: ViewPolicy): (value: number, axis: 'x' | 'z') => number {
  let fn = farPositions.get(policy);
  if (fn === undefined) {
    const plan = plansOf(policy).fighter;
    const forms = plan.forms[TIER_RANK.far]!;
    const formX = forms[plan.index.get('x') ?? -1] ?? null;
    const formZ = forms[plan.index.get('z') ?? -1] ?? null;
    fn = (value, axis) => {
      const form = axis === 'x' ? formX : formZ;
      if (form === null) return 0;
      return form === 'exact' ? value : (coarseValue(form, value, NEUTRAL_FIGHTER, 0) as number);
    };
    farPositions.set(policy, fn);
  }
  return fn;
}

/**
 * 过滤事件时要知道的：这个人是几号，哪些角色 / 怪【真的在他的视野半径里】（自己永远算）。
 * 首领的记录虽然永远按近处发，但它在不在视野里要照实答：不然和首领有关的出手会发给全图的人。
 */
export interface EventViewer {
  readonly seat: number;
  seesFighter(id: number): boolean;
  seesMonster(id: number): boolean;
}

/**
 * 这一步的事件里，这个人该收到哪些、收到的是什么样（不改原来的事件；要遮的另做一份）。
 *   全员：角色倒下（看不到那个人时位置只给远处本来就公开的精度、不带遗物编号）、首领出现 / 倒下、缩圈、决战、对局结束。
 *   近处：出手（自己打出去的原样；自己挨的带伤害、吸血只留“有没有”；别人之间的不带伤害、吸血只留“有没有”）、
 *         回旋、冲刺、前摇和放出、职业机制、怪倒下、
 *         升阶位（不带属性和战力）、换装备（只带部位、品质和“变强了没有”）。
 *   只给当事人：搜刮窗口的开、分解、被拿走、关，取消前摇，大招就绪，流派档位，自己打出来的掉落（只带部位和品质）。
 *   不发：遗物掉落的明细、余烬。
 * 认不出来的事件一律不发。
 */
export function filterEvents(events: readonly SimEvent[], _state: MatchState, viewer: EventViewer, policy: ViewPolicy = VIEW_POLICY): SimEvent[] {
  const out: SimEvent[] = [];
  const me = viewer.seat;
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    switch (e.type) {
      case 'attack': {
        // 自己打出去的：原样。自己挨的：伤害照给（自己的血量本来就看得见），但对方吸了多少血只留“有没有”
        // （吸血量 ÷ 伤害 = 对方的吸血属性，那是只给本人的）。
        if (e.attackerKind === 'fighter' && e.attackerId === me) out.push(e);
        else if (e.targetKind === 'fighter' && e.targetId === me) out.push({ ...e, lifesteal: e.lifesteal > 0 ? 1 : 0 });
        else if (
          (e.attackerKind === 'fighter' ? viewer.seesFighter(e.attackerId) : viewer.seesMonster(e.attackerId)) ||
          (e.targetKind === 'fighter' ? viewer.seesFighter(e.targetId) : viewer.seesMonster(e.targetId))
        ) out.push({ ...e, damage: 0, lifesteal: e.lifesteal > 0 ? 1 : 0 });
        break;
      }
      case 'whirlwind':
      case 'dash':
      case 'cast-start':
      case 'cast-release':
      case 'class-proc':
        if (e.fighterId === me || viewer.seesFighter(e.fighterId)) out.push(e);
        break;
      case 'cast-cancel':
      case 'ult-ready':
      case 'style-tier':
      case 'loot-open':
      case 'loot-dismantle':
      case 'loot-taken-by-other':
      case 'loot-close':
        if (e.fighterId === me) out.push(e);
        break;
      case 'monster-death':
        if (e.tier >= BOSS_TIER || e.killerFighterId === me || viewer.seesMonster(e.monsterId)) out.push(e);
        break;
      case 'fighter-death':
        if (e.fighterId === me || viewer.seesFighter(e.fighterId)) out.push(e);
        else {
          // 看不见他：位置只给远处本来就公开的那个精度（不能填 0：画面会在地图正中放一团倒地的烟）。
          const far = farPosition(policy);
          out.push({ ...e, x: far(e.x, 'x'), z: far(e.z, 'z'), bagId: -1 });
        }
        break;
      case 'loot-drop':
        if (e.killerFighterId === me) out.push({ ...e, item: lookItem(e.item.slot, e.item.rarity) });
        break;
      case 'loot-replace':
        if (e.fighterId === me) out.push(e);
        else if (viewer.seesFighter(e.fighterId)) {
          out.push({
            type: 'loot-replace', fighterId: e.fighterId, sourceKind: 'loot', sourceId: -1, item: lookItem(e.item.slot, e.item.rarity), replaced: null,
            expGained: 0, powerBefore: 0, powerAfter: e.powerAfter > e.powerBefore ? 1 : 0, statsBefore: NEUTRAL_STATS, statsAfter: NEUTRAL_STATS,
          });
        }
        break;
      case 'realm-up':
        if (e.fighterId === me) out.push(e);
        else if (viewer.seesFighter(e.fighterId)) {
          out.push({ type: 'realm-up', fighterId: e.fighterId, level: e.level, major: e.major, powerBefore: 0, powerAfter: 0, statsBefore: NEUTRAL_STATS, statsAfter: NEUTRAL_STATS, x: e.x, z: e.z });
        }
        break;
      case 'boss-spawn':
      case 'circle-shrink-start':
      case 'circle-shrink-end':
      case 'showdown':
      case 'match-end':
        out.push(e);
        break;
      case 'bag-drop':
      case 'exp-gain':
        break;
      default: {
        // 规则层加了新事件而这里没登记：编译时这一行会报错；万一运行到这里，就不发。
        const unknown: never = e;
        void unknown;
      }
    }
  }
  return out;
}

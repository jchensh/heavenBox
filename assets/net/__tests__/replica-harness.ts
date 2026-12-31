/**
 * 复制品不变量测试共用的家什（不是测试本身）：一局对局 + 几个观看者，每走一步就给每个人发补丁、打补丁、
 * 再和定义（net-view.ts 的 projectView / 各个 project*）核对。net-replica.test.ts 和 net-replica-lazy.test.ts 都用它。
 *
 * 怎么对的（每一步、每个人）：
 *  - 角色、遗物、全局、事件：每一步全部重算一遍对；
 *  - 怪和散装备太多（一千五百多只怪），每一步对这几类：补丁里提到的、这个人对它的档位变了的、真实状态这一步变了的；
 *    另外指定的那些步和之后每 61 步整份重算对一遍（没在上面几类里的记录，这一步既没被补丁碰过、真实值和档位也没变，本来就该和上一步一样）；
 *  - 四个数组的长度、首领是不是最后一只、镜头跟谁，每一步都看。
 * every = 远处多久更新一次：1 = 每步都更新，这时是逐字段相等；大于 1 时远处标了 lazy 的格子（位置）允许是旧的，但不能旧过这个间隔。
 */
import { expect } from 'vitest';
import { BOSS_TIER } from '../../sim/config.ts';
import type { MatchState, Monster } from '../../sim/types.ts';
import { type Plan, filterEvents, plansOf, projectBag, projectFighter, projectGlobals, projectLoot, projectMonster, readCell } from '../net-mask.ts';
import type { NetPatch } from '../net-protocol.ts';
import { applyTick, createReplica, replicaFocus } from '../net-replica.ts';
import { type ViewerSync, createTickShare, createViewerSync } from '../net-sync.ts';
import { type Baseline, type ViewerTiers, FAR, TIER_NAMES, createBaseline, createTiers, eventViewerOf, eyeOf, projectView, updateTiers } from '../net-view.ts';
import { firstDiff, newMatch, same, stepScripted, wire } from './net-fixtures.ts';

const ASPECTS = [16 / 9, 2.4, 1.25];
const MONSTER_FIELDS = 22;

/** 测试自己记的“怪的真实值快照”（全部 22 个字段，和 net-sync.ts 里那份名单无关）：返回这一步哪些怪变了。 */
function changedMonsters(monsters: readonly Monster[], snap: Float64Array, out: number[]): void {
  out.length = 0;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    const o = i * MONSTER_FIELDS;
    let c = false;
    let v: number;
    v = m.id; if (snap[o] !== v) { snap[o] = v; c = true; }
    v = m.tier; if (snap[o + 1] !== v) { snap[o + 1] = v; c = true; }
    v = m.generation; if (snap[o + 2] !== v) { snap[o + 2] = v; c = true; }
    v = m.alive ? 1 : 0; if (snap[o + 3] !== v) { snap[o + 3] = v; c = true; }
    v = m.x; if (snap[o + 4] !== v) { snap[o + 4] = v; c = true; }
    v = m.z; if (snap[o + 5] !== v) { snap[o + 5] = v; c = true; }
    v = m.yaw; if (snap[o + 6] !== v) { snap[o + 6] = v; c = true; }
    v = m.moveSpeed; if (snap[o + 7] !== v) { snap[o + 7] = v; c = true; }
    v = m.hp; if (snap[o + 8] !== v) { snap[o + 8] = v; c = true; }
    v = m.maxHp; if (snap[o + 9] !== v) { snap[o + 9] = v; c = true; }
    v = m.atk; if (snap[o + 10] !== v) { snap[o + 10] = v; c = true; }
    v = m.speed; if (snap[o + 11] !== v) { snap[o + 11] = v; c = true; }
    v = m.radius; if (snap[o + 12] !== v) { snap[o + 12] = v; c = true; }
    v = m.homeX; if (snap[o + 13] !== v) { snap[o + 13] = v; c = true; }
    v = m.homeZ; if (snap[o + 14] !== v) { snap[o + 14] = v; c = true; }
    v = m.targetFighterId; if (snap[o + 15] !== v) { snap[o + 15] = v; c = true; }
    v = m.returning ? 1 : 0; if (snap[o + 16] !== v) { snap[o + 16] = v; c = true; }
    v = m.attackCdTicks; if (snap[o + 17] !== v) { snap[o + 17] = v; c = true; }
    v = m.lastAttackTick; if (snap[o + 18] !== v) { snap[o + 18] = v; c = true; }
    v = m.deathTick; if (snap[o + 19] !== v) { snap[o + 19] = v; c = true; }
    v = m.stunTicks; if (snap[o + 20] !== v) { snap[o + 20] = v; c = true; }
    v = m.stunImmuneTicks; if (snap[o + 21] !== v) { snap[o + 21] = v; c = true; }
    if (c) out.push(i);
  }
}

interface Watcher {
  readonly seat: number;
  readonly sync: ViewerSync;
  readonly replica: MatchState;
  /** 测试自己算的档位（和 sync 里那份互不相干，只是用同一个 updateTiers）。 */
  readonly tiers: ViewerTiers;
  readonly eye: ReturnType<typeof eyeOf>;
  prevMonsterTiers: Uint8Array;
  prevLootTiers: number[];
  /** 远处那几格“从哪一步起和现在的值不一样了”；-1 = 现在是一样的。 */
  staleFighter: number[];
  staleMonster: Int32Array;
  bytes: number;
}

/** 一局 + 几个观看者 + 逐步核对的全套家什。every = 远处多久更新一次。 */
export function harness(seed: number, every: { fighter: number; monster: number }, seats: readonly number[] = [0, 1, 2]) {
  const state = newMatch(seed);
  expect(Object.keys(state.monsters[0]!).length).toBe(MONSTER_FIELDS);
  const baseline: Baseline = createBaseline(state, 770000 + seed);
  const plans = plansOf();
  let share = createTickShare(state, baseline);
  const watchers: Watcher[] = seats.map((seat, k) => {
    const sync = createViewerSync({ seat, aspect: ASPECTS[k % ASPECTS.length]!, baseline, farRefreshTicks: every });
    const replica = createReplica(wire(sync.begin(state, share)));
    const tiers = createTiers(state, seat);
    const eye = eyeOf(seat, ASPECTS[k % ASPECTS.length]!);
    updateTiers(tiers, state, eye);
    return {
      seat, sync, replica, tiers, eye, prevMonsterTiers: tiers.monsters.slice(), prevLootTiers: [],
      staleFighter: state.fighters.map(() => -1), staleMonster: new Int32Array(state.monsters.length).fill(-1), bytes: 0,
    };
  });
  const snap = new Float64Array(state.monsters.length * MONSTER_FIELDS);
  const moved: number[] = [];
  changedMonsters(state.monsters, snap, moved);
  const lootAlive: boolean[] = [];
  const lootChanged: number[] = [];
  const counts = { ticks: 0, fullChecks: 0, monsterChecks: 0, lootChecks: 0, patchBytes: 0, staleSeen: 0, focusMoves: 0, afterEnd: 0 };
  const fail = (w: Watcher, what: string, detail: string): never => {
    throw new Error(`第 ${state.tick} 步，${w.seat} 号的复制品，${what}：${detail}`);
  };

  /**
   * 一条记录对不对。exact = 必须逐格相等；否则（远处、而且允许晚）标了 lazy 的格子可以是旧的，返回它们现在是不是旧的。
   */
  const recordStale = (w: Watcher, what: string, plan: Plan, got: object, want: object, exact: boolean): boolean => {
    if (exact) {
      if (!same(got, want)) fail(w, what, firstDiff(got, want));
      return false;
    }
    let stale = false;
    for (let j = 0; j < plan.cells.length; j++) {
      const cell = plan.cells[j]!;
      const a = readCell(got, cell);
      const b = readCell(want, cell);
      if (same(a, b)) continue;
      if (!plan.lazy[j]) fail(w, what, `${cell.path}：${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
      stale = true;
    }
    return stale;
  };

  const checkFighter = (w: Watcher, i: number): void => {
    const tier = w.tiers.fighters[i]!;
    const want = projectFighter(state.fighters[i]!, TIER_NAMES[tier]!, state.tick);
    const stale = recordStale(w, `角色 ${i}`, plans.fighter, w.replica.fighters[i]!, want, tier !== FAR || every.fighter <= 1);
    if (!stale) w.staleFighter[i] = -1;
    else {
      counts.staleSeen++;
      if (w.staleFighter[i]! < 0) w.staleFighter[i] = state.tick;
      if (state.tick - w.staleFighter[i]! >= every.fighter) fail(w, `角色 ${i}`, `远处的位置从第 ${w.staleFighter[i]} 步起就是旧的，超过了 ${every.fighter} 步`);
    }
  };

  // 一只怪在某一档“该是什么样”和谁在看无关：同一步里三个人问同一只怪，只算一次。
  const memo: (Monster | undefined)[][] = [[], [], [], []];
  const memoStep = [new Int32Array(state.monsters.length).fill(-1), new Int32Array(state.monsters.length).fill(-1), new Int32Array(state.monsters.length).fill(-1), new Int32Array(state.monsters.length).fill(-1)];
  const wantMonster = (i: number, tier: number): Monster => {
    if (memoStep[tier]![i] !== counts.ticks) {
      memoStep[tier]![i] = counts.ticks;
      memo[tier]![i] = projectMonster(state.monsters[i]!, TIER_NAMES[tier]!, baseline.monsters[i]!);
    }
    return memo[tier]![i]!;
  };

  const checkMonster = (w: Watcher, i: number): void => {
    counts.monsterChecks++;
    const tier = w.tiers.monsters[i]!;
    const want = wantMonster(i, tier);
    const stale = recordStale(w, `怪 ${i}`, plans.monster, w.replica.monsters[i]!, want, tier !== FAR || every.monster <= 1);
    if (!stale) w.staleMonster[i] = -1;
    else {
      counts.staleSeen++;
      if (w.staleMonster[i]! < 0) w.staleMonster[i] = state.tick;
      if (state.tick - w.staleMonster[i]! >= every.monster) fail(w, `怪 ${i}`, `远处的位置从第 ${w.staleMonster[i]} 步起就是旧的，超过了 ${every.monster} 步`);
    }
  };

  const checkLoot = (w: Watcher, i: number): void => {
    counts.lootChecks++;
    const want = projectLoot(state.loot[i]!, TIER_NAMES[w.tiers.loot[i]!]!);
    if (!same(w.replica.loot[i], want)) fail(w, `散装备 ${i}`, firstDiff(w.replica.loot[i], want));
  };

  const checkShape = (w: Watcher): void => {
    const r = w.replica;
    if (r.fighters.length !== state.fighters.length || r.monsters.length !== state.monsters.length || r.loot.length !== state.loot.length || r.bags.length !== state.bags.length) {
      fail(w, '数组长度', `${r.fighters.length}/${r.monsters.length}/${r.loot.length}/${r.bags.length} ≠ ${state.fighters.length}/${state.monsters.length}/${state.loot.length}/${state.bags.length}`);
    }
    if (r.monsters[r.monsters.length - 1]!.tier !== BOSS_TIER) fail(w, '首领', '不是最后一只怪');
    if (r.tick !== state.tick) fail(w, 'tick', `${r.tick} ≠ ${state.tick}`);
    if (replicaFocus(r) !== w.tiers.focus) fail(w, '镜头跟谁', `${replicaFocus(r)} ≠ ${w.tiers.focus}`);
  };

  /** 每一步都全部重算的那几类。 */
  const checkSmall = (w: Watcher): void => {
    const r = w.replica;
    const own = state.fighters[w.seat]!;
    const g = projectGlobals(state, baseline.matchId);
    const got = { seed: r.seed, tick: r.tick, phase: r.phase, winnerId: r.winnerId, nextItemUid: r.nextItemUid, circle: r.circle, showdown: r.showdown, rngState: r.rngState };
    if (!same(got, g)) fail(w, '全局', firstDiff(got, g));
    for (let i = 0; i < state.fighters.length; i++) checkFighter(w, i);
    for (let i = 0; i < state.bags.length; i++) {
      const want = projectBag(state.bags[i]!, TIER_NAMES[w.tiers.bags[i]!]!, own.alive ? own.looting : null);
      if (!same(r.bags[i], want)) fail(w, `遗物 ${i}`, firstDiff(r.bags[i], want));
    }
    const events = filterEvents(state.events, state, eventViewerOf(w.seat, w.tiers));
    if (!same(r.events, events)) fail(w, '事件', firstDiff(r.events, events));
  };

  /** 整份重算对一遍。 */
  const checkFull = (w: Watcher): void => {
    counts.fullChecks++;
    checkShape(w);
    checkSmall(w);
    for (let i = 0; i < state.monsters.length; i++) checkMonster(w, i);
    for (let i = 0; i < state.loot.length; i++) checkLoot(w, i);
    if (every.fighter <= 1 && every.monster <= 1) {
      // 每步都更新时，再和 projectView 的整份结果直接比一次（上面是一条条比的，这里防“漏了哪一类”）。
      const want = projectView(state, w.tiers, w.seat, baseline);
      if (!same(w.replica, want)) fail(w, '整份', firstDiff(w.replica, want));
    }
  };

  /** 走一步，给每个人发补丁、打补丁、核对。full = 这一步每个人都整份核对。afterEnd = 对局结束后第几步（不再走规则）。 */
  const advance = (full: boolean, afterEnd = 0): void => {
    if (afterEnd === 0) {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
      changedMonsters(state.monsters, snap, moved);
      lootChanged.length = 0;
      for (let i = 0; i < state.loot.length; i++) {
        if (i < lootAlive.length && lootAlive[i] === state.loot[i]!.alive) continue;
        lootAlive[i] = state.loot[i]!.alive;
        lootChanged.push(i);
      }
    } else {
      // 结束以后规则不走了（事件是空的），但镜头还要换到冠军身上：同一份状态接着发。
      state.events.length = 0;
      share = createTickShare(state, baseline, share);
      moved.length = 0;
      lootChanged.length = 0;
      counts.afterEnd++;
    }
    counts.ticks++;
    for (let k = 0; k < watchers.length; k++) {
      const w = watchers[k]!;
      const text = JSON.stringify(w.sync.tick(state, share, afterEnd));
      w.bytes += text.length;
      counts.patchBytes += text.length;
      const patch = JSON.parse(text) as NetPatch;
      const problem = applyTick(w.replica, patch);
      if (problem !== null) fail(w, '补丁被拒收', problem);
      w.prevMonsterTiers.set(w.tiers.monsters);
      w.prevLootTiers.length = 0;
      for (let i = 0; i < w.tiers.loot.length; i++) w.prevLootTiers.push(w.tiers.loot[i]!);
      const focusBefore = w.tiers.focus;
      updateTiers(w.tiers, state, w.eye, afterEnd);
      if (w.tiers.focus !== focusBefore) counts.focusMoves++;
      if (full || (state.tick + afterEnd) % 61 === k) {
        checkFull(w);
        continue;
      }
      checkShape(w);
      checkSmall(w);
      for (const entry of patch.m ?? []) checkMonster(w, entry[0]);
      for (let i = 0; i < moved.length; i++) checkMonster(w, moved[i]!);
      const mt = w.tiers.monsters;
      const before = w.prevMonsterTiers;
      for (let i = 0; i < mt.length; i++) if (mt[i] !== before[i]) checkMonster(w, i);
      for (const entry of patch.l ?? []) checkLoot(w, entry[0]);
      for (let i = 0; i < lootChanged.length; i++) checkLoot(w, lootChanged[i]!);
      for (let i = 0; i < w.tiers.loot.length; i++) if (w.tiers.loot[i] !== w.prevLootTiers[i]) checkLoot(w, i);
    }
  };

  return { state, baseline, watchers, counts, advance, checkFull, share: () => share };
}


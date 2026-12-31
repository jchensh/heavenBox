/**
 * 局域网对战：“这个人此刻该看到的整份状态”的【定义】。
 *
 *  - ViewerTiers：他对每个角色、每只怪、每件散装备、每个遗物各是哪一档（absent / far / near / self），和他的镜头跟着谁；
 *  - updateTiers：每一步按距离重新定档（进视野按半径，出视野要再远 4 米；自己永远是 self；首领的记录永远按 near 发，
 *    但它“真的在不在视野里”另记在 bossInView 里，事件按那个算；散装备和遗物走到跟前、或者正在搜刮它，才是 self）；
 *  - projectView：照这些档位把真实状态整份遮一遍，得到一份完整的 MatchState。
 *
 * net-sync.ts（服务器端，只发变了的）和 net-replica.ts（浏览器端，打补丁）合起来做的事，
 * 结果必须和 projectView 一模一样——测试就是这么对的。所以想知道“某个人到底能看到什么”，看这个文件和字段表就够了。
 */
import { BOSS_TIER } from '../sim/config.ts';
import type { MatchState, Monster } from '../sim/types.ts';
import { type EventViewer, type Plan, filterEvents, focusOf, formOf, plansOf, projectBag, projectFighter, projectGlobals, projectLoot, projectMap, projectMonster } from './net-mask.ts';
import {
  type ViewPolicy, type ViewTier,
  LOOT_DETAIL_LEAVE_MARGIN, NEAR_LOOT_DETAIL, VIEW_POLICY, viewRange,
} from './net-view-policy.ts';

/** 档位的数字写法（= TIER_RANK）：0 absent / 1 far / 2 near / 3 self。 */
export const ABSENT = 0;
export const FAR = 1;
export const NEAR = 2;
export const SELF = 3;
export const TIER_NAMES: readonly ViewTier[] = ['absent', 'far', 'near', 'self'];

/**
 * 一局的“开局记录”：每只怪开局时 near 的样子。远处的怪 = 这条记录 + 表里 far 的那几格换成现在的值。
 * 整局只建一次（createMatch 之后、第一步之前），所有人共用。
 */
export interface Baseline {
  /** 这一局公开的编号（代替种子发给客户端）。 */
  readonly matchId: number;
  readonly policy: ViewPolicy;
  readonly monsters: readonly Monster[];
}

/** state 必须是刚开局（还没走过一步）的状态。 */
export function createBaseline(state: MatchState, matchId: number, policy: ViewPolicy = VIEW_POLICY): Baseline {
  return { matchId, policy, monsters: state.monsters.map((m) => Object.freeze(projectMonster(m, 'near', null, policy))) };
}

/** 一个观看者：坐几号位、进 / 出视野的半径（米）。 */
export interface Eye {
  readonly seat: number;
  readonly enter: number;
  readonly leave: number;
}

/** 按座位和屏幕宽高比建一个观看者。 */
export function eyeOf(seat: number, aspect: number): Eye {
  const range = viewRange(aspect);
  return { seat, enter: range.enter, leave: range.leave };
}

/** 他对每样东西各是哪一档（数字写法），和镜头跟着谁。 */
export interface ViewerTiers {
  focus: number;
  fighters: Uint8Array;
  monsters: Uint8Array;
  loot: number[];
  bags: number[];
  /**
   * 首领是不是真的在他的视野半径里（同样带进出的缓冲）。首领的记录不管远近都按 near 发（全图都有它的血条），
   * 所以 monsters 里它那一格永远是 NEAR；但事件不能照那一格算，否则和首领有关的出手会发给全图的人。
   */
  bossInView: boolean;
  /** 首领是几号怪（updateTiers 见到它时记下；还没见到是 -1）。 */
  bossId: number;
}

/** 全新的档位表：什么都还没见过（都按“远”起步，第一次 updateTiers 时按进视野的半径算）。 */
export function createTiers(state: MatchState, seat: number): ViewerTiers {
  return { focus: seat, fighters: new Uint8Array(state.fighters.length).fill(FAR), monsters: new Uint8Array(state.monsters.length).fill(FAR), loot: [], bags: [], bossInView: false, bossId: -1 };
}

interface DropRules { readonly positionPublic: boolean; readonly nearDiffers: boolean }
const dropRulesOf = new WeakMap<Plan, DropRules>();
/** 散装备 / 遗物：位置是不是全图公开；近和远给的东西有没有区别（没区别就不用分）。 */
function dropRules(plan: Plan): DropRules {
  let rules = dropRulesOf.get(plan);
  if (rules === undefined) {
    const x = plan.cells.find((c) => c.path === 'x');
    const far = plan.forms[FAR]!;
    const near = plan.forms[NEAR]!;
    rules = { positionPublic: x === undefined || formOf(x.row, 'far') !== null, nearDiffers: near.some((form, i) => form !== far[i]) };
    dropRulesOf.set(plan, rules);
  }
  return rules;
}

const DETAIL_ENTER2 = NEAR_LOOT_DETAIL * NEAR_LOOT_DETAIL;
const DETAIL_LEAVE2 = (NEAR_LOOT_DETAIL + LOOT_DETAIL_LEAVE_MARGIN) ** 2;

/**
 * 按现在的状态重新定档（原地改 tiers；上一步的档位就是它进来时的样子，出视野的缓冲靠它）。
 * afterEndTicks = 对局结束后又过了多少步（结束后 state.tick 不走了，镜头换到冠军身上要靠它数）。
 */
export function updateTiers(tiers: ViewerTiers, state: MatchState, eye: Eye, afterEndTicks = 0, policy: ViewPolicy = VIEW_POLICY): void {
  const plans = plansOf(policy);
  const seat = eye.seat;
  const fighters = state.fighters;
  tiers.focus = focusOf(state, seat, tiers.focus, afterEndTicks);
  const centre = fighters[tiers.focus] ?? fighters[seat];
  const cx = centre === undefined ? 0 : centre.x;
  const cz = centre === undefined ? 0 : centre.z;
  const enter2 = eye.enter * eye.enter;
  const leave2 = eye.leave * eye.leave;

  const ft = tiers.fighters;
  for (let i = 0; i < fighters.length; i++) {
    if (i === seat) {
      ft[i] = SELF;
      continue;
    }
    const f = fighters[i]!;
    const dx = f.x - cx;
    const dz = f.z - cz;
    ft[i] = dx * dx + dz * dz <= (ft[i]! >= NEAR ? leave2 : enter2) ? NEAR : FAR;
  }

  const monsters = state.monsters;
  const mt = tiers.monsters;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    const dx = m.x - cx;
    const dz = m.z - cz;
    if (m.tier === BOSS_TIER) {
      tiers.bossInView = dx * dx + dz * dz <= (tiers.bossInView ? leave2 : enter2);
      tiers.bossId = i;
      mt[i] = NEAR;
      continue;
    }
    mt[i] = dx * dx + dz * dz <= (mt[i]! >= NEAR ? leave2 : enter2) ? NEAR : FAR;
  }

  // 散装备和遗物：走到跟前（或者正在搜刮它）才看得到整件；自己倒下了就没有“跟前”。
  const own = fighters[seat];
  const reach = own !== undefined && own.alive;
  const ox = reach ? own.x : 0;
  const oz = reach ? own.z : 0;
  const looting = reach ? own.looting : null;
  for (let pass = 0; pass < 2; pass++) {
    const kind = pass === 0 ? 'loot' : 'bag';
    const list = pass === 0 ? state.loot : state.bags;
    const dt = pass === 0 ? tiers.loot : tiers.bags;
    const rules = dropRules(pass === 0 ? plans.loot : plans.bag);
    for (let i = 0; i < list.length; i++) {
      const it = list[i]!;
      const prev = i < dt.length ? dt[i]! : ABSENT;
      let tier = -1;
      if (reach && it.alive) {
        if (looting !== null && looting.sourceKind === kind && looting.sourceId === i) tier = SELF;
        else {
          const dx = it.x - ox;
          const dz = it.z - oz;
          if (dx * dx + dz * dz <= (prev === SELF ? DETAIL_LEAVE2 : DETAIL_ENTER2)) tier = SELF;
        }
      }
      if (tier < 0) {
        if (rules.positionPublic && !rules.nearDiffers) tier = FAR;
        else {
          const dx = it.x - cx;
          const dz = it.z - cz;
          const near = dx * dx + dz * dz <= (prev >= NEAR ? leave2 : enter2);
          tier = near ? NEAR : rules.positionPublic ? FAR : ABSENT;
        }
      }
      dt[i] = tier;
    }
    dt.length = list.length;
  }
}

/**
 * 过滤事件用的“他看得见谁”：照档位表答（自己是 self，也算看得见）。
 * 首领那一格恒为 NEAR，不能用：照 bossInView 答。
 */
export function eventViewerOf(seat: number, tiers: ViewerTiers): EventViewer {
  return {
    seat,
    seesFighter: (id) => id === seat || (tiers.fighters[id] ?? FAR) >= NEAR,
    seesMonster: (id) => (tiers.monsters[id] ?? FAR) >= NEAR && (id !== tiers.bossId || tiers.bossInView),
  };
}

/**
 * 【定义】照 tiers 把整份真实状态遮一遍：这就是 seat 号此刻该看到的全部。
 * 每次都是全新的对象（不和真实状态共用会被改写的东西），可以直接 JSON.stringify。
 */
export function projectView(state: MatchState, tiers: ViewerTiers, seat: number, baseline: Baseline): MatchState {
  const policy = baseline.policy;
  const own = state.fighters[seat];
  const looting = own !== undefined && own.alive ? own.looting : null;
  return {
    ...projectGlobals(state, baseline.matchId, policy),
    map: projectMap(state.map, baseline.matchId, policy),
    fighters: state.fighters.map((f, i) => projectFighter(f, TIER_NAMES[tiers.fighters[i] ?? FAR]!, state.tick, policy)),
    monsters: state.monsters.map((m, i) => projectMonster(m, TIER_NAMES[tiers.monsters[i] ?? FAR]!, baseline.monsters[i] ?? null, policy)),
    loot: state.loot.map((l, i) => projectLoot(l, TIER_NAMES[tiers.loot[i] ?? FAR]!, policy)),
    bags: state.bags.map((b, i) => projectBag(b, TIER_NAMES[tiers.bags[i] ?? FAR]!, looting, policy)),
    events: filterEvents(state.events, state, eventViewerOf(seat, tiers), policy),
  };
}

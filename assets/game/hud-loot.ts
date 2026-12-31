/**
 * 搜刮相关的 HUD 数据组装（按 shared/royale-protocol.ts 的格式）：对比窗口、“按 F 拾取”提示、掉落物小标签。
 * 所有“算数”都调模拟层的纯函数（currentLootItem / previewReplace / previewChoice / lootReach），这里只做相减和取整，不写规则。
 */
import { LOOT_HIT_FLASH_SECONDS, TICKS_PER_SECOND } from '../sim/config.ts';
import { currentLootItem, hasMainAffix, lootReach, previewChoice, previewReplace, styleTier } from '../sim/index.ts';
import type { ChoicePreview, Fighter, LootReach, MatchState, Rarity, Stats } from '../sim/types.ts';
import type { HudAttrs, HudLooting, HudLootLabel, HudLootOutcome, HudLootPrompt, HudStatDelta } from '../shared/royale-protocol.ts';
import { bestRarity } from './rarity-look.ts';
import type { Projector } from './screen-projection.ts';
import { selfId } from './self-id.ts';

/** 掉落物小标签：只发自己这么多米以内的，最多这么多个。 */
export const LOOT_LABEL_RANGE = 12;
export const LOOT_LABEL_LIMIT = 8;
/** 标签画在掉落物上方多高（米）。 */
const LOOT_LABEL_HEIGHT = 1.7;

export const round1 = (v: number) => Math.round(v * 10) / 10;
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** 十项属性的变化量（后 − 前）：攻防血取整，移速两位小数，六个战斗属性三位小数。“+ 0” 把 -0 变成 0。 */
export function statDelta(before: Stats, after: Stats): HudStatDelta {
  return {
    maxHp: Math.round(after.maxHp - before.maxHp) + 0,
    atk: Math.round(after.atk - before.atk) + 0,
    def: Math.round(after.def - before.def) + 0,
    speed: round2(after.speed - before.speed) + 0,
    crit: round3(after.crit - before.crit) + 0,
    combo: round3(after.combo - before.combo) + 0,
    dodge: round3(after.dodge - before.dodge) + 0,
    stun: round3(after.stun - before.stun) + 0,
    lifesteal: round3(after.lifesteal - before.lifesteal) + 0,
    counter: round3(after.counter - before.counter) + 0,
  };
}

/** 六个战斗属性的当前值（直接取最终属性）。 */
export function hudAttrs(stats: Stats): HudAttrs {
  return { crit: stats.crit, combo: stats.combo, dodge: stats.dodge, stun: stats.stun, lifesteal: stats.lifesteal, counter: stats.counter };
}

/** “窗口开着时刚挨了打”要闪红多少步。 */
export const LOOT_HIT_FLASH_TICKS = Math.round(LOOT_HIT_FLASH_SECONDS * TICKS_PER_SECOND);

/** 某个人此刻是不是“开着窗口刚挨了打”（HUD 的窗口闪红、画面上的搜刮光圈变红都看它）。 */
export function lootingUnderAttack(state: MatchState, f: Fighter): boolean {
  const looting = f.looting;
  return looting !== null && looting.lastHitTick >= 0 && state.tick - looting.lastHitTick <= LOOT_HIT_FLASH_TICKS;
}

function outcome(p: ChoicePreview): HudLootOutcome {
  return { exp: p.exp, realmLevel: p.realmAfter, realmUps: p.realmAfter - p.realmBefore, power: p.powerAfter, powerDelta: p.powerAfter - p.powerBefore };
}

/** 对比窗口的全部内容；f 没开窗口（或那件装备已经不在了）返回 null。reach 可以把已经算好的 lootReach 传进来。 */
export function buildLooting(state: MatchState, f: Fighter, reach: LootReach = lootReach(state, f)): HudLooting | null {
  const looting = f.looting;
  if (looting === null) return null;
  const item = currentLootItem(state, f);
  if (item === null) return null;
  const preview = previewReplace(f, item);
  const bag = looting.sourceKind === 'bag' ? state.bags[looting.sourceId] : undefined;
  return {
    sourceKind: looting.sourceKind,
    sourceId: looting.sourceId,
    bagOwner: bag?.ownerName ?? '',
    item,
    equipped: preview.equipped,
    delta: statDelta(preview.statsBefore, preview.statsAfter),
    powerNow: preview.powerBefore,
    powerAfter: preview.powerAfter,
    powerDelta: preview.powerAfter - preview.powerBefore,
    replaceExp: preview.replaceExp,
    dismantleExp: preview.dismantleExp,
    outcomes: { replace: outcome(previewChoice(f, item, 'replace')), dismantle: outcome(previewChoice(f, item, 'dismantle')) },
    ...(f.classId === null ? {} : { styleTier: { now: styleTier(preview.statsBefore, f.classId), replace: styleTier(preview.statsAfter, f.classId) } }),
    remaining: Math.max(0, reach.count - 1),
    handled: looting.handled,
    ready: state.tick >= looting.decideTick,
    underAttack: lootingUnderAttack(state, f),
  };
}

/** “按 F 拾取”提示：活着、没开窗口、够得着的范围里有东西时才有。 */
export function buildLootPrompt(f: Fighter, reach: LootReach): HudLootPrompt | null {
  if (!f.alive || f.looting !== null) return null;
  const nearest = reach.nearest;
  if (nearest === null) return null;
  return {
    sourceKind: nearest.sourceKind,
    rarity: nearest.item.rarity,
    slot: nearest.item.slot,
    bagOwner: nearest.ownerName,
    count: reach.count,
    bestRarity: (reach.bestRarity < 0 ? nearest.item.rarity : reach.bestRarity) as Rarity,
    // 带本职业主词条的会留下来开窗口比（见 Fighter.autoKeepMain）。
    willAutoDismantle: nearest.item.rarity < f.autoDismantleBelow && !(f.autoKeepMain && hasMainAffix(nearest.item, f.classId)),
  };
}

/**
 * 自己附近的掉落物小标签：LOOT_LABEL_RANGE 米内、在画面里的散件和遗物，最多 LOOT_LABEL_LIMIT 个，近的优先。
 * inReach 只标“现在按 F 会先处理的那一个”（reach.nearest）。自己死了就不发。
 */
export function buildLootLabels(state: MatchState, reach: LootReach, project: Projector, groundAt: (x: number, z: number) => number): HudLootLabel[] {
  const self = state.fighters[selfId()];
  if (self === undefined || !self.alive) return [];
  interface Near {
    readonly kind: 'loot' | 'bag';
    readonly id: number;
    readonly away: number;
  }
  const near: Near[] = [];
  for (const l of state.loot) {
    if (!l.alive) continue;
    const away = Math.hypot(l.x - self.x, l.z - self.z);
    if (away <= LOOT_LABEL_RANGE) near.push({ kind: 'loot', id: l.id, away });
  }
  for (const b of state.bags) {
    if (!b.alive) continue;
    const away = Math.hypot(b.x - self.x, b.z - self.z);
    if (away <= LOOT_LABEL_RANGE) near.push({ kind: 'bag', id: b.id, away });
  }
  // 距离相同：散件在前，再按 id（和模拟层“找下一件”的顺序一致）。
  near.sort((a, b) => a.away - b.away || (a.kind === b.kind ? a.id - b.id : a.kind === 'loot' ? -1 : 1));
  const focus = reach.nearest;
  const labels: HudLootLabel[] = [];
  for (const n of near) {
    if (labels.length >= LOOT_LABEL_LIMIT) break;
    const inReach = focus !== null && focus.sourceKind === n.kind && focus.sourceId === n.id;
    if (n.kind === 'loot') {
      const l = state.loot[n.id]!;
      const p = project(l.x, groundAt(l.x, l.z) + LOOT_LABEL_HEIGHT, l.z);
      if (!p.onScreen) continue;
      labels.push({ kind: 'loot', id: l.id, sx: round3(p.sx), sy: round3(p.sy), dist: round1(p.dist), rarity: l.item.rarity, slot: l.item.slot, count: 1, ownerName: '', inReach });
    } else {
      const b = state.bags[n.id]!;
      const p = project(b.x, groundAt(b.x, b.z) + LOOT_LABEL_HEIGHT, b.z);
      if (!p.onScreen) continue;
      labels.push({
        kind: 'bag', id: b.id, sx: round3(p.sx), sy: round3(p.sy), dist: round1(p.dist),
        rarity: bestRarity(b.items) as Rarity, slot: null, count: b.items.length, ownerName: b.ownerName, inReach,
      });
    }
  }
  return labels;
}

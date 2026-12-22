/**
 * 8 档品质在画面上的“长相”换算（纯函数，可单测）。
 * 品质越高：掉落光柱越高越粗、装备部件越大；最高档“烬冠”是彩色：
 * 散件图标 / 光柱 / 遗物宝石是“余烬红 → 金”的网格（第 5 轮返修前是七彩），身上的装备是每个部件各取一个品质色一起轮换（wornRarity），光环循环换色。
 * 这里不建任何材质：彩色档的换色是在已有的 6 种品质色之间轮换（光效换那一档颜色的网格，身上的装备换那一档的网格 / 镶边染色；不为它多建材质，守住材质预算）。
 */
import { RARITY_COUNT, RAINBOW_RARITY } from '../sim/config.ts';
import type { Gear } from '../sim/types.ts';

/** 掉落光柱的高度倍数（下标 = 品质 0～7；乘 loot-meshes.ts 的 BEAM_BASE_HEIGHT = 4 米）：粗铁 2 米，烬冠约 8 米，上面三分之一淡出到看不见。 */
export const BEAM_HEIGHT = [0.5, 0.6, 0.72, 0.86, 1.03, 1.24, 1.5, 2.05] as const;
/** 掉落光柱的粗细倍数（下标 = 品质）。 */
export const BEAM_WIDTH = [0.8, 0.8, 0.85, 0.9, 1, 1.2, 1.55, 1.8] as const;

/** 彩色档轮换用的品质色顺序（按色相排：红 → 金 → 绿 → 青 → 蓝 → 紫）。 */
export const RAINBOW_CYCLE = [5, 4, 1, 6, 2, 3] as const;
/** 彩色档每秒换几次颜色。 */
export const RAINBOW_STEPS_PER_SECOND = 4;

/** 把任意数截成合法的品质下标 0～7。 */
export function clampRarity(rarity: number): number {
  if (!Number.isFinite(rarity)) return 0;
  return Math.min(RARITY_COUNT - 1, Math.max(0, Math.round(rarity)));
}

/**
 * 这一刻该用哪一档的品质色（返回 0～6，永远不会是烬冠 7）：普通品质就是它自己；彩色档（烬冠）按时间在 RAINBOW_CYCLE 里轮换。
 * phase 让不同的东西错开（不然满地的彩光会同时变色）。
 */
export function colorRarity(rarity: number, now: number, phase = 0): number {
  const r = clampRarity(rarity);
  if (r !== RAINBOW_RARITY) return r;
  const step = Math.floor(Math.max(0, now) * RAINBOW_STEPS_PER_SECOND + phase);
  return RAINBOW_CYCLE[((step % RAINBOW_CYCLE.length) + RAINBOW_CYCLE.length) % RAINBOW_CYCLE.length]!;
}

/** 身上的烬冠装备每秒换几次颜色（比光环慢：大面积的颜色跳得太快会闪眼）。 */
export const WORN_RAINBOW_STEPS_PER_SECOND = 1.5;

/**
 * 身上某个装备部件这一刻用哪一档的品质色（返回 0～6）：普通品质就是它自己；
 * 烬冠档每个部件按 offset 错开取色（见 WORN_RAINBOW_OFFSET），所以一身同时有好几种颜色，再整体慢慢轮换——
 * 从高处看是“一身彩虹”，和粗铁的灰白、任何单色品质都不会混。
 */
export function wornRarity(rarity: number, now: number, offset: number): number {
  const r = clampRarity(rarity);
  if (r !== RAINBOW_RARITY) return r;
  const step = Math.floor(Math.max(0, now) * WORN_RAINBOW_STEPS_PER_SECOND) + Math.max(0, Math.round(offset));
  return RAINBOW_CYCLE[step % RAINBOW_CYCLE.length]!;
}

/**
 * 角色身上各个装备部件在彩虹里错开几格（RAINBOW_CYCLE 的下标偏移）：
 * 躯干红、肩甲金、武器绿、头盔青、盔缨和靴子蓝、光轮紫（然后一起往后轮）。没列出的部件按 0。
 */
export const WORN_RAINBOW_OFFSET: Readonly<Record<string, number>> = { torso: 0, pauldrons: 1, weapon: 2, helmet: 3, crest: 4, bootL: 4, bootR: 4, nimbus: 5 };

/**
 * 品质 → “外观等级”（-1 没穿，0～3）：第 2 轮的部件大小是按 4 档品质调的，
 * 8 档品质线性压回同一个范围，这样烬冠档的武器不会大得离谱。
 */
export function lookLevel(rarity: number): number {
  if (rarity < 0) return -1;
  return (clampRarity(rarity) * 3) / (RARITY_COUNT - 1);
}

/** 身上某个部位的品质；没穿为 -1。 */
export function gearRarity(gear: Gear, slot: number): number {
  return gear[slot]?.rarity ?? -1;
}

/** 身上装备的平均品质（四舍五入到 0～7）；一件都没穿返回 0。 */
export function averageRarity(gear: Gear): number {
  let sum = 0;
  let count = 0;
  for (const item of gear) {
    if (item === null) continue;
    sum += item.rarity;
    count += 1;
  }
  return count === 0 ? 0 : clampRarity(sum / count);
}

/** 一堆装备里最高的品质；空的返回 0。 */
export function bestRarity(items: readonly { readonly rarity: number }[]): number {
  let best = 0;
  for (const item of items) if (item.rarity > best) best = item.rarity;
  return clampRarity(best);
}

/**
 * 8 档品质的显示方式（纯逻辑）：名字、一个字的颜色名、颜色、是不是彩色档、值不值得特别提醒。
 * 名字和颜色全部查 assets/sim/config.ts，这里不另写一份；彩色档（烬冠）用类名 q-rainbow，
 * 由 CSS 的关键帧在 RAINBOW_COLORS 之间循环变色（样式表读不到 config，__tests__/rarity-style.test.ts 负责核对两边颜色一致）。
 */
import { RAINBOW_COLORS, RAINBOW_RARITY, RARE_DROP_ANNOUNCE_RARITY, RARITY_COLOR_NAMES, RARITY_COLORS, RARITY_COUNT, RARITY_NAMES } from '../sim/config.ts';
import type { EquippedRarity, Rarity } from '../sim/types.ts';

/** 彩色档用的类名（加在要上色的那个元素上）。 */
export const RAINBOW_CLASS = 'q-rainbow';
/** 小地图上从这一档（辉金）起才画得醒目；更低的只是一个小点。 */
export const NOTABLE_RARITY = 4;

export interface RarityStyle {
  /** 正式名字（粗铁…烬冠）；没穿为“空”。 */
  name: string;
  /** 一个字的颜色名（白…彩）；没穿为“空”。 */
  short: string;
  /** 单色（彩色档给的是保底色）；没穿为 null（用样式里的默认灰色）。 */
  color: string | null;
  /** 彩色档：要加 RAINBOW_CLASS。 */
  rainbow: boolean;
}

function valid(rarity: number): rarity is Rarity {
  return Number.isInteger(rarity) && rarity >= 0 && rarity < RARITY_COUNT;
}

export function rarityStyle(rarity: EquippedRarity | number): RarityStyle {
  if (!valid(rarity)) return { name: '空', short: '空', color: null, rainbow: false };
  return {
    name: RARITY_NAMES[rarity],
    short: RARITY_COLOR_NAMES[rarity],
    color: RARITY_COLORS[rarity],
    rainbow: rarity === RAINBOW_RARITY,
  };
}

/** 小地图 / 提示要不要强调这一档。 */
export function isNotableRarity(rarity: number): boolean {
  return rarity >= NOTABLE_RARITY;
}

/** 稀有掉落（星陨及以上）。 */
export function isRareDrop(rarity: number): boolean {
  return rarity >= RARE_DROP_ANNOUNCE_RARITY;
}

/** 彩色档在第 phase（0～1）个时刻的颜色：在 RAINBOW_COLORS 里按顺序取（小地图的画布用，画布不能用 CSS 动画）。 */
export function rainbowColorAt(phase: number): string {
  const p = Number.isFinite(phase) ? phase - Math.floor(phase) : 0;
  return RAINBOW_COLORS[Math.min(RAINBOW_COLORS.length - 1, Math.floor(p * RAINBOW_COLORS.length))]!;
}

/** 给一个元素按品质上色：写 --fx-q，并开关彩色类。 */
export function applyRarity(
  el: { style: CSSStyleDeclaration; classList: DOMTokenList },
  rarity: EquippedRarity | number,
): RarityStyle {
  const style = rarityStyle(rarity);
  const current = el.style.getPropertyValue('--fx-q');
  if (style.color === null) {
    if (current !== '') el.style.removeProperty('--fx-q');
  } else if (current !== style.color) {
    el.style.setProperty('--fx-q', style.color);
  }
  if (el.classList.contains(RAINBOW_CLASS) !== style.rainbow) el.classList.toggle(RAINBOW_CLASS, style.rainbow);
  return style;
}

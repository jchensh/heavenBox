/**
 * 全图统一的调色表：暖光冷影（制作人 2026-12-24 定，治“颜色散”）。亮处往金色推、暗处往蓝青推，中间调的反差拉开一点。
 * 用代码生成，挂在镜头的 colorLut 上：引擎在色调映射那一遍里顺手查表，不多画一遍，也不占材质。
 * 越鲜艳的颜色动得越少：队伍色、七档品质色、血色、火光要一眼认得出，只统一灰扑扑的地面、石头和草木。
 * 输入和输出都是屏幕上看到的颜色（sRGB 编码，0～1）。
 */
import type { TextureAsset } from '@forgeax/engine/types';
import type { Rgb } from './mesh-kit.ts';
import { toHalf } from './sky-env.ts';

export const GRADE_LOOK = {
  /** 暗处 / 亮处各加多少（红、绿、蓝）。三个数加起来约等于 0，只变色、不变亮。 */
  shadow: [-0.05, -0.004, 0.053] as Rgb,
  light: [0.04, 0.012, -0.05] as Rgb,
  /** 暗到多少算“全是影子”、亮到多少算“全是阳光”（亮度，0～1）。 */
  from: 0.16,
  to: 0.62,
  /** 中间调的反差（0 = 不动）：S 形曲线掺进来多少。 */
  contrast: 0.27,
  /** 大片的绿收一点鲜艳度：草地原来和别的地方不是一个调子。 */
  greenCalm: 0.32,
  /** 鲜艳度在这两个数之间，调色从全力淡到只剩 keep 成。 */
  vividFrom: 0.2,
  vividTo: 0.55,
  keep: 0.25,
} as const;

const luma = (c: readonly number[]): number => 0.299 * c[0]! + 0.587 * c[1]! + 0.114 * c[2]!;
const clamp = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 一个颜色调完是什么（纯函数）。纯黑和纯白不变。 */
export function grade(color: Rgb): Rgb {
  const L = GRADE_LOOK, y = luma(color), vivid = Math.max(...color) - Math.min(...color);
  const amount = 1 - (1 - L.keep) * smooth(L.vividFrom, L.vividTo, vivid);
  // 反差：只动亮度，按比例乘回去，颜色不会跟着变艳。
  const curved = y + (y * y * (3 - 2 * y) - y) * L.contrast * amount, gain = y > 1e-4 ? curved / y : 1;
  // 绿色比红和蓝都高多少，就往灰里收多少。
  const green = clamp((color[1] - Math.max(color[0], color[2])) * 5) * L.greenCalm * amount;
  const t = smooth(L.from, L.to, y), edge = Math.min(1, y * 8) * Math.min(1, (1 - y) * 5) * amount;
  return [0, 1, 2].map((k) => {
    const base = color[k]! * gain, calm = base + (curved - base) * green;
    return clamp(calm + (L.shadow[k]! + (L.light[k]! - L.shadow[k]!) * t) * edge);
  }) as unknown as Rgb;
}

export const GRADE_LUT_SIZE = 32;

/** 引擎要的格式：32 × 32 × 32 的 rgba16float，红在 x、绿在 y、蓝在 z。 */
export function buildGradeLut(size = GRADE_LUT_SIZE): TextureAsset {
  const half = new Uint16Array(size ** 3 * 4), one = toHalf(1);
  let at = 0;
  for (let b = 0; b < size; b += 1) for (let g = 0; g < size; g += 1) for (let r = 0; r < size; r += 1) {
    const out = grade([r / (size - 1), g / (size - 1), b / (size - 1)]);
    for (let k = 0; k < 3; k += 1) half[at++] = toHalf(out[k]!);
    half[at++] = one;
  }
  return {
    kind: 'texture',
    shape: { viewDimension: '3d', extent: { width: size, height: size, depth: size } },
    format: 'rgba16float',
    data: new Uint8Array(half.buffer),
    colorSpace: 'linear',
    mips: { kind: 'none' },
  };
}

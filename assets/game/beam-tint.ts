/**
 * 品质光的颜色（纯函数，不碰引擎，可单测）。
 *
 * 散件光柱、遗物光环、战力光环、升级光柱 / 地面光环 / 冲击环、带色的刀光、变红的搜刮圈，以前各挂 8 个“品质色半透明材质”（lootBeam）里的一个；
 * 现在它们共用 1 个白色半透明材质（materials.beam），颜色和透明度烘在网格的顶点色里：每种形状按 7 档颜色各建一张网格，换色 = 换网格。
 * 着色器里颜色和透明度都是“材质 × 顶点色”，所以乘出来和以前逐位相同（look-parity.test 拿改前样本守着）。
 *
 * 只有 7 档（0～6）：烬冠档不是一种颜色，是在 1～6 档之间轮换（rarity-look.ts 的 colorRarity），或者用自己的金 / 余烬网格配 glowSoft。
 */
import { RAINBOW_RARITY } from '../sim/config.ts';
import { LOOT_BEAM_ALPHA, LOOT_BEAM_GAIN, RARITY_LINEAR } from './materials.ts';
import { shade, type MeshKit } from './mesh-kit.ts';

/** 品质光一共几档颜色（下标 0～6）。 */
export const BEAM_TINTS = RAINBOW_RARITY;

/** 测试里越界直接报错；正式运行时没有 process（引擎跑在 Worker 里），只在控制台报一次、按最近的一档画。 */
const STRICT = typeof process !== 'undefined' && process.env?.['VITEST'] !== undefined;
let warned = false;

/**
 * 把“第几档颜色”核对成合法的下标 0～6。
 * 越界不是正常情况：现有的调用点下标全部来自 colorRarity / 常量，都在 0～6 里；越界 = 新写的调用点把烬冠（7）或 -1 直接传了进来。
 * 所以不悄悄当成 0：测试里直接抛错；正式运行时为了不让一帧的报错把整局卡死，退到最近的一档并在控制台留一行。
 */
export function beamTint(rarity: number): number {
  if (Number.isInteger(rarity) && rarity >= 0 && rarity < BEAM_TINTS) return rarity;
  if (STRICT) throw new RangeError(`品质光只有第 0～${BEAM_TINTS - 1} 档颜色，收到 ${rarity}（烬冠档要先用 colorRarity 换成这一刻轮到的颜色）`);
  if (!warned) {
    warned = true;
    console.error(`[fx] 品质光只有第 0～${BEAM_TINTS - 1} 档颜色，收到 ${rarity}，按最近的一档画`);
  }
  return Number.isFinite(rarity) ? Math.min(BEAM_TINTS - 1, Math.max(0, Math.round(rarity))) : 0;
}

/** 第 rarity 档品质光的颜色和透明度（线性 RGBA）：品质色 × LOOT_BEAM_GAIN，透明度 LOOT_BEAM_ALPHA。就是以前 lootBeam[rarity] 那个材质的底色。 */
export function beamRgba(rarity: number): readonly [number, number, number, number] {
  const color = shade(RARITY_LINEAR[beamTint(rarity)]!, LOOT_BEAM_GAIN);
  return [color[0], color[1], color[2], LOOT_BEAM_ALPHA];
}

/**
 * 同一个形状的 7 张带色网格（下标 = 第几档颜色）：整张网格的顶点色连透明度一起乘上那一档的颜色。
 * build 每次要返回一张新的网格（会被就地改色）。整张统一乘：比如散件光柱的网格里还带着墨色的圆垫，它以前也是被材质的颜色和透明度乘着的。
 */
export function beamTintKits(build: () => MeshKit): MeshKit[] {
  return Array.from({ length: BEAM_TINTS }, (_, rarity) => {
    const [r, g, b, a] = beamRgba(rarity);
    return build().tintRgba([r, g, b], a);
  });
}

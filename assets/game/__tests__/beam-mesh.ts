/**
 * 测试辅助（不是测试文件）：认出一张“品质光”网格烘的是哪一档颜色。
 * 品质光的颜色不在材质里（材质是共用的白色 beam），在网格的顶点色里；所以测试核对“这是第几档的光”要看网格：
 * 把这种形状的原始网格（build()）乘上第 r 档的颜色和透明度（按 float32），逐个数和实体上那张网格的顶点色比，完全相等才算。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { BEAM_TINTS, beamRgba } from '../beam-tint.ts';
import type { MeshKit } from '../mesh-kit.ts';

/** 一张网格的顶点色（每个顶点 RGBA 四个数）。 */
export function meshColors(assets: AssetRegistry, mesh: unknown): Float32Array {
  const read = assets.read(mesh as never) as { ok: boolean; value?: unknown };
  if (!read.ok || read.value === undefined) throw new Error('读不出网格数据');
  const color = (meshAttributeChannels(read.value as never) as { color?: Float32Array }).color;
  if (color === undefined) throw new Error('这张网格没有顶点色');
  return color;
}

/** 形状 kit 乘上第 rarity 档品质光颜色以后应有的顶点色（rarity = -1：不乘，原样）。 */
export function expectedBeamColors(kit: MeshKit, rarity: number): Float32Array {
  const out = new Float32Array(kit.colors);
  if (rarity < 0) return out;
  const by = beamRgba(rarity).map((c) => Math.fround(c));
  for (let i = 0; i < out.length; i += 1) out[i] = Math.fround(out[i]! * by[i % 4]!);
  return out;
}

const same = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/**
 * 这张网格是 build() 这个形状的第几档颜色：0～6 = 那一档的品质光；-1 = 没烘颜色的原样（配 glowSoft 的白色版本）；
 * -9 = 都不是（形状不对，或者颜色对不上任何一档）。
 */
export function beamTintOf(assets: AssetRegistry, mesh: unknown, build: () => MeshKit): number {
  const actual = meshColors(assets, mesh);
  if (same(actual, expectedBeamColors(build(), -1))) return -1;
  for (let rarity = 0; rarity < BEAM_TINTS; rarity += 1) if (same(actual, expectedBeamColors(build(), rarity))) return rarity;
  return -9;
}

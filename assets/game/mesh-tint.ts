/**
 * 给一张网格按“材质位”写顶点色，得到一张带颜色的网格副本（纯函数：不碰资产注册表，不改原网格）。
 *
 * 用途：美术模型的队伍色 / 装备金属色原来是“每种颜色复制一份材质、改它的底色”；
 * 着色器里底色 = 材质底色 × 贴图 × 顶点色，所以把颜色写进网格的顶点色、材质继续用模型自带的那一个（底色是白的），乘出来一样，
 * 却不用为每种颜色多占一个材质。代价是每种颜色多一份网格（网格不计入材质预算）。
 *
 * 一张网格可以有好几个材质位（比如一件装备 = 金属 + 镶边），每个材质位各上各的颜色；顶点色是逐顶点的，
 * 所以两个颜色不同的材质位不能共用同一个顶点（美术导出的模型里每个材质位是单独的图元，本来就不共用）。
 */
import { meshAttributeChannels, withVertexColors } from '@forgeax/engine/geometry';
import type { MeshAsset } from '@forgeax/engine/types';
import type { Rgb } from './mesh-kit.ts';

/** 一个材质位要乘上的颜色（线性）；null = 这个材质位不染（顶点色保持原样，原来没有顶点色就是白）。 */
export type SlotTint = Rgb | null;

export type TintMeshResult = { readonly ok: true; readonly value: MeshAsset } | { readonly ok: false; readonly error: string };

const f = Math.fround;

/**
 * tints[i] = 第 i 个材质位（mesh.materialSlots 的顺序）要乘的颜色。
 * 原网格已经有顶点色的话是“原来的 × 新的”（引擎的 withVertexColors 是整个替换，所以这里先乘好再交给它）；透明度不动。
 * 相乘按 float32 做，和显卡上“材质底色 × 顶点色”逐位一致。位置、法线、贴图坐标、蒙皮骨骼号和权重、索引、分段都原样保留。
 * 失败（返回 ok: false）的情况：读不出位置数据；同一个顶点被两个要染不同颜色的材质位共用；引擎重新打包顶点数据失败。
 */
export function tintMeshBySlot(mesh: MeshAsset, tints: readonly SlotTint[]): TintMeshResult {
  let channels: { position?: unknown; color?: unknown };
  try {
    channels = meshAttributeChannels(mesh) as { position?: unknown; color?: unknown };
  } catch (error) {
    return { ok: false, error: `读不出顶点数据：${error instanceof Error ? error.message : String(error)}` };
  }
  const position = channels.position;
  if (!(position instanceof Float32Array) || position.length === 0 || position.length % 3 !== 0) return { ok: false, error: '网格没有可读的位置数据' };
  const count = position.length / 3;
  const colors = new Float32Array(count * 4);
  const existing = channels.color instanceof Float32Array && channels.color.length === count * 4 ? channels.color : null;
  if (existing === null) colors.fill(1);
  else colors.set(existing);
  // owner[v] = 这个顶点已经被哪个材质位上过色（-1 = 还没有）。
  const owner = new Int32Array(count).fill(-1);
  const sameTint = (a: SlotTint, b: SlotTint): boolean => (a === null || b === null ? a === b : f(a[0]) === f(b[0]) && f(a[1]) === f(b[1]) && f(a[2]) === f(b[2]));
  for (const sub of mesh.submeshes) {
    const slot = sub.materialSlot ?? 0;
    const tint = tints[slot] ?? null;
    for (let i = sub.indexOffset; i < sub.indexOffset + sub.indexCount; i += 1) {
      // 没有索引的网格：第 i 个“索引”就是第 i 个顶点。
      const vertex = mesh.indices === undefined ? i : mesh.indices[i]!;
      if (vertex >= count) return { ok: false, error: `索引 ${vertex} 超出顶点数 ${count}` };
      const seen = owner[vertex]!;
      if (seen === slot) continue;
      if (seen >= 0) {
        if (sameTint(tints[seen] ?? null, tint)) continue;
        return { ok: false, error: `顶点 ${vertex} 被第 ${seen} 和第 ${slot} 个材质位共用，而它们要染不同的颜色` };
      }
      owner[vertex] = slot;
      if (tint === null) continue;
      for (let k = 0; k < 3; k += 1) colors[vertex * 4 + k] = f(f(colors[vertex * 4 + k]!) * f(tint[k]!));
    }
  }
  const tinted = withVertexColors(mesh, colors);
  if (!tinted.ok) return { ok: false, error: `重新打包顶点数据失败：${String((tinted.error as { code?: unknown }).code ?? tinted.error)}` };
  return { ok: true, value: tinted.value };
}

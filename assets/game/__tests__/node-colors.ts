/**
 * 测试辅助（不是测试文件）：读出一个网格实体每个材质位的顶点色。
 * 模型的队伍色 / 装备金属色现在写在网格副本的顶点色里（材质是模型自带的），所以测试核对“这个节点染的是什么颜色”要看网格，不看材质。
 * 染色是整个材质位一个颜色，所以这里要求同一个材质位的所有顶点颜色完全相同（不同就报错），返回那一个 RGBA。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { MeshFilter } from '@forgeax/engine/render';

export interface SlotColor {
  /** 材质位的名字（glb 里的材质名）。 */
  readonly slot: string;
  /** 这个材质位所有顶点共同的顶点色 RGBA（float32 的值）；null = 这张网格没有顶点色（等于白）。 */
  readonly color: readonly number[] | null;
}

/**
 * 读过的网格记一下（按“资产注册表 + 网格句柄”）：读一次网格要把整份顶点数据拷出来，有的测试一局要核对上万次同样的几十张网格。
 * 网格建好以后内容不变（游戏里没有就地改顶点色的地方），句柄归还后引擎也不会把同一个号发给别的资产，所以记下来是安全的。
 */
const seen = new WeakMap<AssetRegistry, Map<number, SlotColor[]>>();

/** 这个实体现在挂的网格，每个材质位的顶点色。 */
export function nodeSlotColors(world: World, assets: AssetRegistry, entity: EntityHandle): SlotColor[] {
  const handle = (world.get(entity, MeshFilter).unwrap() as { assetHandle: number }).assetHandle;
  let cache = seen.get(assets);
  if (cache === undefined) {
    cache = new Map();
    seen.set(assets, cache);
  }
  // 句柄已经失效（网格被归还了）时不能拿记下来的结果充数：让下面的 read 去报错。
  const known = assets.validate(handle as never).ok ? cache.get(handle) : undefined;
  if (known !== undefined) return known;
  const colors = readSlotColors(assets, handle);
  cache.set(handle, colors);
  return colors;
}

function readSlotColors(assets: AssetRegistry, handle: number): SlotColor[] {
  const read = assets.read(handle as never) as {
    ok: boolean;
    value?: { indices: ArrayLike<number>; submeshes: readonly { indexOffset: number; indexCount: number; materialSlot: number }[]; materialSlots: readonly { slotName?: string }[] };
  };
  if (!read.ok || read.value === undefined) throw new Error('读不出网格数据');
  const mesh = read.value;
  const color = (meshAttributeChannels(mesh as never) as { color?: Float32Array }).color;
  return mesh.submeshes.map((sub) => {
    const slot = mesh.materialSlots[sub.materialSlot]?.slotName ?? '';
    if (color === undefined) return { slot, color: null };
    const first = mesh.indices[sub.indexOffset]!;
    const rgba = [0, 1, 2, 3].map((k) => color[first * 4 + k]!);
    for (let i = sub.indexOffset; i < sub.indexOffset + sub.indexCount; i += 1) {
      const vertex = mesh.indices[i]!;
      for (let k = 0; k < 4; k += 1) if (!Object.is(color[vertex * 4 + k], rgba[k])) throw new Error(`材质位 ${slot} 的顶点色不是同一个颜色（顶点 ${vertex}）`);
    }
    return { slot, color: rgba };
  });
}

/** 一个染色（线性 RGB）写进顶点色以后的样子：float32 的 RGB + 透明度 1。 */
export const asVertexColor = (rgb: readonly number[]): number[] => [Math.fround(rgb[0]!), Math.fround(rgb[1]!), Math.fround(rgb[2]!), 1];

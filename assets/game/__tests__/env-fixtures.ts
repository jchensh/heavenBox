/**
 * 测试辅助（不是测试文件）：按 docs/asset-list.md 第 3.5 节的规格尺寸，造几个“假装已经到货”的套件节点（只有尺寸，没有网格），
 * 给环境套件的纯函数测试（env-fit / env-plan）用。真正从 glb 里读节点的那一层在 env-kit.test.ts 里测。
 */
import type { NodeInfo, NodeLookup } from '../env-fit.ts';
import type { EnvSlotId } from '../env-rules.ts';

/** 不带旋转缩放的节点。 */
export const IDENTITY_RS: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** 原点在底部中心、宽 w（x）× 高 h × 深 d（z）的一个节点。reach 不给 = 让程序按包围盒四角估。 */
export function boxNode(w: number, h: number, d: number, reach?: number): NodeInfo {
  return { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2], rs: IDENTITY_RS, ...(reach === undefined ? {} : { reach }) };
}

/**
 * 按规格尺寸的三个环带套件（树：高度和树冠宽；石头：宽和高，reach 按“大致是圆的”给）：
 *   古林：橡树高 4.5～5、树冠宽约 4；苔石宽 1.5～2.5
 *   原野：桦树高 4；石冢
 *   废堡：霜松高 4.5；碎石堆
 */
export const SPEC_KITS: Readonly<Record<string, NodeInfo>> = {
  'env.forest_kit|oak_a': boxNode(4, 4.5, 4),
  'env.forest_kit|oak_b': boxNode(4.2, 4.8, 3.8),
  'env.forest_kit|oak_c': boxNode(3.6, 5, 3.6),
  'env.forest_kit|mossrock_a': boxNode(2.5, 1.4, 2.1, 1.3),
  'env.forest_kit|mossrock_b': boxNode(1.5, 1.0, 1.4, 0.8),
  'env.plains_kit|birch_a': boxNode(2.4, 4, 2.4),
  'env.plains_kit|birch_b': boxNode(2.2, 4, 2.6),
  'env.plains_kit|cairn_a': boxNode(3.6, 1.6, 3.4, 1.9),
  'env.ruins_kit|frostpine_a': boxNode(3, 4.5, 3),
  'env.ruins_kit|frostpine_b': boxNode(2.6, 4.5, 2.6),
  'env.ruins_kit|rubble_a': boxNode(3.8, 1.2, 3.6, 2),
  'env.ruins_kit|rubble_b': boxNode(3.4, 0.9, 3.8, 2),
  // 废墟的部件（规格：断墙长 4、高 2.5～3.5；拱门宽 4、高 5；塔基直径 5、高 3；整柱高 4；都按半径 4 米的废墟建模）。
  'env.ruins_kit|wall_straight_a': boxNode(4, 3.2, 0.6),
  'env.ruins_kit|wall_corner_a': boxNode(1.6, 2.8, 1.6),
  'env.ruins_kit|arch_a': boxNode(4, 5, 1),
  'env.ruins_kit|tower_base_a': boxNode(5, 3, 5, 2.5),
  'env.ruins_kit|pillar_whole_a': boxNode(1, 4, 1),
  'env.ruins_kit|pillar_broken_a': boxNode(1, 1.6, 1),
  'env.ruins_kit|banner_a': boxNode(1, 4.2, 0.2),
  'env.ruins_kit|brazier_a': boxNode(0.9, 1, 0.9),
  // 王座地标（规格：断拱高 8～10；王座高 6；宝藏堆直径 5、高 1.2；方尖碑高 5）。
  'env.throne_landmark|throne': boxNode(11, 6, 4.6),
  'env.throne_landmark|hoard': boxNode(5, 1.2, 5, 2.5),
  'env.throne_landmark|arch_ring_segment': boxNode(8.6, 9, 1.8),
  'env.throne_landmark|obelisk': boxNode(1.2, 5, 1.2),
  // 古林的小件（规格没给尺寸；按“不到 1 米的小东西”造）。
  'env.forest_kit|bush_a': boxNode(1, 0.7, 1),
  'env.forest_kit|fern_a': boxNode(1.1, 0.6, 1.1),
  'env.forest_kit|fern_b': boxNode(0.9, 0.8, 0.9),
  'env.forest_kit|mushrooms_a': boxNode(0.6, 0.3, 0.5),
};

/** 查表函数：only = 只有这几个套件到货了（不传 = 全到货）；without = 这几个节点文件里没有；replace = 把某几个节点（“槽位|节点”）换成别的尺寸。 */
export function specLookup(options: { readonly only?: readonly EnvSlotId[]; readonly without?: readonly string[]; readonly replace?: Readonly<Record<string, NodeInfo>> } = {}): NodeLookup {
  return (slot, node) => {
    if (options.only !== undefined && !options.only.includes(slot)) return null;
    if (options.without?.includes(node) === true) return null;
    return options.replace?.[`${slot}|${node}`] ?? SPEC_KITS[`${slot}|${node}`] ?? null;
  };
}

/** 把一个实例矩阵作用到一个点上（列主序）。 */
export function applyMatrix(m: ArrayLike<number>, p: readonly [number, number, number], offset = 0): [number, number, number] {
  const at = (i: number) => m[offset + i]!;
  return [
    at(0) * p[0] + at(4) * p[1] + at(8) * p[2] + at(12),
    at(1) * p[0] + at(5) * p[1] + at(9) * p[2] + at(13),
    at(2) * p[0] + at(6) * p[1] + at(10) * p[2] + at(14),
  ];
}

/** 一个节点包围盒的 8 个角（节点自己的坐标：还没乘 rs）。只对 rs 是单位矩阵的假节点有意义。 */
export function boxCorners(info: NodeInfo): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const x of [info.min[0], info.max[0]]) for (const y of [info.min[1], info.max[1]]) for (const z of [info.min[2], info.max[2]]) out.push([x, y, z]);
  return out;
}

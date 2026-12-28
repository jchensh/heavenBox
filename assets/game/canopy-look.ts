/**
 * 树冠的加工（样片，2026-12-28）：借隔壁 RTS 项目树木的三条做法，全在淡化材质的着色器里做（assets/materials/tree-fade.wgsl），不动模型。
 *  1. 受光方向往“从树心朝外”靠，整棵树像一个柔和的团，不再是一片片叶子各亮各的；
 *  2. 靠树心暗、枝梢亮，树冠有层次；
 *  3. 每棵树按栽的位置取一个随机数，偏青绿或偏黄褐。
 * 只登记了古林的橡树。别的套件不写 = 全关，和以前逐像素相同。
 */
import type { EnvSlotId } from './env-rules.ts';

export interface CanopyLook {
  /** 总强度，0 = 关，1 = 全开。 */
  readonly strength: number;
  /** 树冠从离地多高开始（米，模型自己的尺寸）。这个高度以下是树干，不动。 */
  readonly base: number;
  /** 树冠中心离地多高（米）。 */
  readonly centre: number;
  /** 树冠半径（米）。 */
  readonly radius: number;
  /** 靠树心的地方底色乘多少。 */
  readonly coreTone: number;
  /** 枝梢的底色乘多少。 */
  readonly tipTone: number;
  /** 每棵树的颜色差多少，0 = 都一样，1 = 差得最多。 */
  readonly vary: number;
  /** 枝叶卡片的叶色（线性 RGB）。套件里有枝叶卡片（tools/oak-cards.py 加工过）才用得上。 */
  readonly leafColor: readonly [number, number, number];
  /** 叶面的粗糙度（1 = 完全不反光）。太低的话朝太阳的一面会发白。 */
  readonly leafRoughness: number;
  /** 每棵树偏色的两头：偏青绿、偏黄褐（乘在叶色上）。 */
  readonly tintCool: readonly [number, number, number];
  readonly tintWarm: readonly [number, number, number];
}

/** 样片总开关：改成 false 再构建，就是改前的样子（拍对比图用）。 */
export const CANOPY_ENABLED = true;

/** 三棵橡树高 4.5～5 米、树冠最宽 4.4～5.5 米，合用一组数。 */
export const CANOPY_LOOKS: Partial<Record<EnvSlotId, CanopyLook>> = {
  'env.forest_kit': { strength: 0, base: 1.9, centre: 3.1, radius: 2.5, coreTone: 0.62, tipTone: 1.12, vary: 1, leafColor: [0.1, 0.17, 0.04], leafRoughness: 1, tintCool: [0.7, 1.05, 0.95], tintWarm: [1.45, 1.05, 0.55] },
};

/** 写进淡化材质的两组数；这个套件没登记（或总开关关着）就不写，材质留着默认的“全关”。 */
export function canopyValues(slot: EnvSlotId): Record<string, number[]> {
  const look = CANOPY_LOOKS[slot];
  if (!CANOPY_ENABLED || look === undefined) return {};
  return {
    canopy: [look.strength, look.base, look.centre, look.radius],
    canopyTone: [look.coreTone, look.tipTone, look.vary, 0],
    leafColor: [...look.leafColor, look.leafRoughness],
    tintCool: [...look.tintCool, 0],
    tintWarm: [...look.tintWarm, 0],
  };
}

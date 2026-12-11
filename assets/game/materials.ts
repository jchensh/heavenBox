/**
 * 全场共用的材质（一共 34 个，远低于 60 的预算）。
 * 大部分东西的颜色写在网格顶点色里，只用一个白色受光材质；
 * 需要“换装变色”的部件（武器 / 头盔 / 铠甲 / 靴子）按品质各有一个材质，换装 = 换材质句柄。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { Materials } from '@forgeax/engine/render';
import type { AssetHandle, MaterialRootAsset } from '@forgeax/engine/types';
import { RenderQueue } from '@forgeax/engine/types';
import { FIGHTER_COUNT, RARITY_COLORS } from '../sim/config.ts';
import { hex, shade, type Rgb } from './mesh-kit.ts';

export type MaterialHandle = AssetHandle<'material'>;

/** 普通半透明混合（不写深度、双面）。 */
const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
} as const;

/** 8 个玩家各自的识别色（披风 / 头巾）：0 号（自己）是金色。 */
export const FIGHTER_COLORS = ['#ffc533', '#e5484d', '#3d8bff', '#3ddc5a', '#ff8a3d', '#b455ff', '#30c9c9', '#f2f2f2'] as const;

/** 品质色（线性）。 */
export const RARITY_LINEAR: readonly Rgb[] = RARITY_COLORS.map((c) => hex(c));

/** 发光体的亮度倍数：画面是 HDR 的，超过泛光阈值的部分才会有光晕。 */
export const GLOW = 5;

export interface RoyaleMaterials {
  /** 白色受光材质 × 顶点色：地形。 */
  readonly ground: MaterialHandle;
  /** 白色受光材质 × 顶点色：树 / 石头 / 废墟。 */
  readonly scenery: MaterialHandle;
  /** 白色受光材质 × 顶点色：角色和怪物的身体。 */
  readonly actor: MaterialHandle;
  /** 装备材质（头盔 / 铠甲 / 靴子）：下标 = 品质 + 1（0 = 没穿，布衣色）。品质越高自发光越强，从高处也能一眼分出来。 */
  readonly gear: readonly MaterialHandle[];
  /** 武器材质：下标 = 品质 + 1（0 = 木棍）。比同品质的防具更亮，蓝 / 紫武器会带光晕。 */
  readonly weapon: readonly MaterialHandle[];
  /** 玩家识别色：下标 = 玩家 id。 */
  readonly identity: readonly MaterialHandle[];
  /** 受击闪白。 */
  readonly flash: MaterialHandle;
  /** 不受光 × 顶点色的发光体（地面裂缝、符文、浮环）。 */
  readonly glow: MaterialHandle;
  /** 半透明 × 顶点色（中心光柱、特效）。 */
  readonly glowSoft: MaterialHandle;
  /**
   * 掉落物宝石 / 光柱：下标 = 品质。
   * lootBeam 是“品质色的半透明发光”，战力光环、换装光柱、刀光也共用这 4 个（不为每个角色单独建材质）。
   */
  readonly lootGem: readonly MaterialHandle[];
  readonly lootBeam: readonly MaterialHandle[];
  /** 毒圈墙、下一圈的提示环。 */
  readonly wall: MaterialHandle;
  readonly wallNext: MaterialHandle;
  readonly count: number;
  dispose(): void;
}

export function createMaterials(assets: AssetRegistry): RoyaleMaterials {
  const all: MaterialHandle[] = [];
  const make = (asset: MaterialRootAsset): MaterialHandle => {
    const handle = assets.create(asset).unwrap() as MaterialHandle;
    all.push(handle);
    return handle;
  };
  const lit = (color: Rgb, roughness: number, metallic = 0, glow = 0) =>
    make(
      Materials.standard({
        baseColor: [color[0], color[1], color[2], 1],
        roughness,
        metallic,
        ...(glow > 0 ? { emissive: color, emissiveIntensity: glow } : {}),
      }),
    );
  const soft = (color: Rgb, alpha: number) =>
    make(
      Materials.unlit([color[0], color[1], color[2], alpha], {
        renderState: { blend: ALPHA_BLEND, depthWriteEnabled: false, cullMode: 'none' },
        queue: RenderQueue.Transparent,
      }),
    );
  const white: Rgb = [1, 1, 1];
  const cloth = hex('#8a6a4a');
  const materials: Omit<RoyaleMaterials, 'count' | 'dispose'> = {
    ground: lit(white, 0.95),
    scenery: lit(white, 0.9),
    actor: lit(white, 0.8),
    gear: [
      lit(cloth, 0.9),
      lit(shade(RARITY_LINEAR[0]!, 0.75), 0.45, 0.6),
      lit(RARITY_LINEAR[1]!, 0.4, 0.5, 0.35),
      lit(RARITY_LINEAR[2]!, 0.35, 0.5, 0.8),
      lit(RARITY_LINEAR[3]!, 0.3, 0.5, 1.5),
    ],
    weapon: [
      lit(hex('#6b4a2e'), 0.9),
      lit(RARITY_LINEAR[0]!, 0.3, 0.8, 0.15),
      lit(RARITY_LINEAR[1]!, 0.3, 0.6, 1.0),
      lit(RARITY_LINEAR[2]!, 0.25, 0.6, 2.2),
      lit(RARITY_LINEAR[3]!, 0.2, 0.6, 3.6),
    ],
    identity: Array.from({ length: FIGHTER_COUNT }, (_, i) => lit(hex(FIGHTER_COLORS[i % FIGHTER_COLORS.length]!), 0.7, 0, 0.25)),
    flash: make(Materials.unlit([3, 3, 3, 1])),
    glow: make(Materials.unlit([1, 1, 1, 1], { renderState: { cullMode: 'none' } })),
    glowSoft: soft(white, 1),
    lootGem: RARITY_LINEAR.map((c) => make(Materials.unlit([c[0] * GLOW, c[1] * GLOW, c[2] * GLOW, 1]))),
    lootBeam: RARITY_LINEAR.map((c) => soft(shade(c, 2.5), 0.55)),
    wall: soft([1.6, 0.35, 2.6], 0.32),
    wallNext: soft([2.4, 2.4, 2.4], 0.5),
  };
  return {
    ...materials,
    count: all.length,
    dispose() {
      for (const handle of all.splice(0).reverse()) assets.release(handle).unwrap();
    },
  };
}

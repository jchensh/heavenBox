/**
 * 水面材质的“图纸”：资产编号、参数清单、默认值。构建（water.pack.ts）和游戏里（assets/game/water-view.ts）共用。
 * 自己写了着色器（water.wgsl）的材质必须在构建时编好，运行中现建会被引擎拒收，所以走资源包（和 tree-fade-material.ts 同一个道理）。
 */
import { AssetGuid } from '@forgeax/engine/pack/guid';
import { definePackageId } from '@forgeax/engine/pack/source';
import { Materials } from '@forgeax/engine/render';
import type { MaterialRootAsset } from '@forgeax/engine/types';
import { RenderQueue } from '@forgeax/engine/types';

export const WATER_PACKAGE_ID = definePackageId('019fb7ce-7d00-7000-8000-000000000000');
export const WATER_MATERIAL_KEY = 'material/water';
export const WATER_MATERIAL_GUID = AssetGuid.format(AssetGuid.derive(WATER_PACKAGE_ID, WATER_MATERIAL_KEY));

/** 颜色都是线性 RGB（palette.ts 的 WATER 转过来，构建清单里传进来）。 */
export interface WaterLook {
  readonly shallow: readonly [number, number, number];
  readonly deep: readonly [number, number, number];
  readonly foam: readonly [number, number, number];
}

export function waterMaterial(look: WaterLook): MaterialRootAsset {
  const rgba = (c: readonly [number, number, number]) => [c[0], c[1], c[2], 1];
  return Materials.standard({
    surfaceModule: 'royale::water_surface',
    renderState: {
      blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      },
      depthWriteEnabled: false,
    },
    queue: RenderQueue.Transparent,
    parameters: [
      { name: 'shallowColor', type: 'vec4', default: rgba(look.shallow) },
      { name: 'deepColor', type: 'vec4', default: rgba(look.deep) },
      { name: 'foamColor', type: 'vec4', default: rgba(look.foam) },
      // x = 最浅处、y = 最深处有多不透明。
      { name: 'opacity', type: 'vec4', default: [0.42, 0.93, 0, 0] },
      { name: 'depthRange', type: 'f32', default: 2.1 },
      { name: 'rippleStrength', type: 'f32', default: 0.3 },
      { name: 'roughness', type: 'f32', default: 0.13 },
    ],
    values: {},
  });
}

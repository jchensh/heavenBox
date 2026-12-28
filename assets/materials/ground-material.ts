/**
 * 地面细节材质的“图纸”：资产编号、参数清单、默认值。构建（ground.pack.ts）和游戏里（assets/game/ground-material-view.ts）共用这一份。
 * 自己写了着色器（ground.wgsl）的材质必须在构建时编好，运行中现建会被引擎拒收，所以走资源包（和 water-material.ts、tree-fade-material.ts 同一个道理）。
 *
 * 这里的默认值全是“什么细节都不加”：五张贴图是单色占位，数值是 0。真正的贴图和数值在游戏加载时写进去
 *（贴图是代码现算的，数值来自 assets/game/ground-look.ts）——所以调观感只改 ground-look.ts，不动这个文件和着色器，构建走缓存。
 * 改了这里的参数清单或 ground.wgsl，下一次构建要从头编着色器（三四分钟）。
 */
import { AssetGuid } from '@forgeax/engine/pack/guid';
import { definePackageId } from '@forgeax/engine/pack/source';
import { Materials } from '@forgeax/engine/render';
import type { MaterialAsset } from '@forgeax/engine/types';

export const GROUND_PACKAGE_ID = definePackageId('019fb7ce-8e00-7000-8000-000000000000');
export const GROUND_MATERIAL_KEY = 'material/ground';
/** 游戏里按这个编号加载构建好的那一个材质。 */
export const GROUND_MATERIAL_GUID = AssetGuid.format(AssetGuid.derive(GROUND_PACKAGE_ID, GROUND_MATERIAL_KEY));

/** 五张贴图：手绘笔触（原来就有的那张明暗图）和四层细节。名字和 ground.wgsl 里的一一对应。 */
export const GROUND_TEXTURE_NAMES = ['paintMap', 'grassMap', 'soilMap', 'stoneMap', 'rockMap'] as const;
export type GroundTextureName = (typeof GROUND_TEXTURE_NAMES)[number];

/** 材质里的一处贴图：贴图 + 采样器（构建时是资产编号，运行时是句柄）。 */
export type GroundTextureValue = NonNullable<NonNullable<MaterialAsset['values']>[string]>;

/** 数值参数的名字和默认值（含义见 ground.wgsl 开头；真正的数由 ground-material-view.ts 的 groundValues 算）。 */
export const GROUND_NUMBER_DEFAULTS = {
  paintScale: 1 / 7,
  paintKeep: 1,
  baseRoughness: 0.95,
  detail: 0,
  maxSlope: 0.45,
  occlusion: 0,
} as const;
export const GROUND_VECTOR_DEFAULTS = {
  tiles: [0.2, 0.2, 0.2, 0.2],
  turnA: [1, 0, 1, 0],
  turnB: [1, 0, 1, 0],
  bump: [0, 0, 0, 0],
  shade: [0, 0, 0, 0],
  tone: [0, 0, 0, 0],
  rough: [0.95, 0.95, 0.95, 0.95],
  gloss: [0, 0, 0, 0],
  lift: [0, 0, 0, 0],
  wet: [0.95, 0, 0.6, 0.3],
  fade: [70, 130, 0.55, 0.82],
  // 不能叫 macro：那是着色器语言的保留字，构建照过，运行时整个画面黑掉。
  wideTile: [0.02, 1, 0, 0],
  wideLook: [0, 0, 0, 0],
  bare: [0, 0, 0, 0],
} as const;

/**
 * 造出材质的定义。textures = 五张贴图各用什么（构建时给单色的小贴图占位：游戏里换贴图要求“原来就有一张”，留空的换不上去）。
 */
export function groundMaterial(textures: Readonly<Record<GroundTextureName, GroundTextureValue>>): MaterialAsset {
  return Materials.standard({
    surfaceModule: 'royale::ground_surface',
    parameters: [
      ...Object.entries(GROUND_NUMBER_DEFAULTS).map(([name, value]) => ({ name, type: 'f32' as const, default: value })),
      ...Object.entries(GROUND_VECTOR_DEFAULTS).map(([name, value]) => ({ name, type: 'vec4' as const, default: [...value] })),
      ...GROUND_TEXTURE_NAMES.map((name) => ({ name, type: 'texture' as const })),
    ],
    values: { ...textures },
  });
}

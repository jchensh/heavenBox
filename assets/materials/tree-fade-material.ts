/**
 * 树木淡化材质的“图纸”：资产编号、参数清单、默认值。构建（tree-fade.pack.ts）和游戏里（assets/game/fade-materials.ts）共用这一份。
 *
 * 为什么要放在 Pack 里预先构建：自己写了着色器（tree-fade.wgsl）的材质，着色器必须在构建时编好；游戏运行中现建的，引擎会因为找不到编好的程序而拒收。
 * 游戏里做的是“把构建好的这一个复制一份，再把贴图换成某个套件自己的”——只换数值不换程序，所以一共只编一次着色器，
 * 新套件到货也不用在这里登记贴图。
 */
import { AssetGuid } from '@forgeax/engine/pack/guid';
import { definePackageId } from '@forgeax/engine/pack/source';
import { Materials } from '@forgeax/engine/render';
import type { MaterialAsset, SamplerAsset, TextureAsset } from '@forgeax/engine/types';
import { FADE_FOCUS_NAMES, FADE_GATE_NAMES, FADE_TEXTURE_NAMES, type FadeTextureName } from './tree-fade-names.ts';

export const TREE_FADE_PACKAGE_ID = definePackageId('019fb7ce-6c00-7000-8000-000000000000');
export const TREE_FADE_MATERIAL_KEY = 'material/tree-fade';
/** 游戏里按这个编号加载构建好的那一个材质。 */
export const TREE_FADE_MATERIAL_GUID = AssetGuid.format(AssetGuid.derive(TREE_FADE_PACKAGE_ID, TREE_FADE_MATERIAL_KEY));

/** 材质里的一处贴图：贴图 + 采样器（构建时是资产编号，运行时是句柄）。 */
export type FadeTextureValue = NonNullable<NonNullable<MaterialAsset['values']>[string]>;

/**
 * 造出材质的定义。textures = 三张贴图各用什么（构建时给一组中性的小贴图占位：游戏里换贴图要求“原来就有一张”，留空的换不上去）。
 * 其余参数的默认值就是“一个洞都不开、外观照标准材质”。
 */
export function treeFadeMaterial(textures: Readonly<Record<FadeTextureName, FadeTextureValue>>): MaterialAsset {
  const vec4 = (name: string, value: readonly number[]) => ({ name, type: 'vec4' as const, default: value });
  const f32 = (name: string, value: number) => ({ name, type: 'f32' as const, default: value });
  return Materials.standard({
    surfaceModule: 'royale::tree_fade_surface',
    alphaClip: true,
    // 套件的叶子是单层面片，自带材质就是双面画的。
    renderState: { cullMode: 'none' },
    parameters: [
      { name: 'baseColor', type: 'color', default: [1, 1, 1, 1] },
      f32('metallic', 1),
      f32('roughness', 1),
      f32('occlusionStrength', 1),
      f32('alphaCut', 0.5),
      ...FADE_FOCUS_NAMES.map((name) => vec4(name, [0, 0, 0, 0])),
      ...FADE_GATE_NAMES.map((name) => vec4(name, [0, 0, 0, 0])),
      // 开洞的形状（含义见着色器）；真正的数值每个套件的材质建好时写进去，来自 fade-cut.ts 的 FADE_SHAPE。
      vec4('fadeShape', [1, 1, 0, 0.3]),
      f32('fadeRise', 0.5),
      // 树冠的加工（含义见着色器）；默认全关，哪个套件开、开多少在 assets/game/canopy-look.ts。
      vec4('canopy', [0, 0, 0, 1]),
      vec4('canopyTone', [1, 1, 0, 0]),
      // 枝叶卡片的叶色和图案。图案默认拿一张现成的白图顶着（换贴图要求“原来就有一张”），真正的图案游戏里现画现换。
      vec4('leafColor', [0.2, 0.3, 0.08, 0.9]),
      vec4('tintCool', [0.84, 1.05, 0.86, 0]),
      vec4('tintWarm', [1.2, 1, 0.7, 0]),
      { name: 'sprayTexture', type: 'texture' as const },
      ...FADE_TEXTURE_NAMES.map((name) => ({ name, type: 'texture' as const })),
    ],
    values: { ...textures, sprayTexture: textures.metallicRoughnessTexture },
  });
}

/** 一张单色的 4×4 小贴图（占位用，游戏里会换掉）。 */
export function flatTexture(rgba: readonly [number, number, number, number], srgb: boolean): TextureAsset {
  const data = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return {
    kind: 'texture',
    shape: { viewDimension: '2d', extent: { width: 4, height: 4 } },
    format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    colorSpace: srgb ? 'srgb' : 'linear',
    data,
    mips: { kind: 'none' },
  };
}

/** 占位贴图用的采样器。 */
export const FLAT_SAMPLER: SamplerAsset = {
  kind: 'sampler', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat',
};

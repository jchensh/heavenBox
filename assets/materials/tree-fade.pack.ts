/**
 * 树木淡化材质的构建清单：构建时把 tree-fade.wgsl 编好、连同一个材质一起放进资源包，游戏里按编号加载（assets/game/fade-materials.ts）。
 * 材质里的三张贴图只是单色占位：每个树木套件到货时，游戏把这个材质复制一份、换上套件自己的贴图（为什么这么做见 tree-fade-material.ts）。
 *
 * 改了 .wgsl 或下面引用的参数清单以后，下一次构建会慢得多（着色器相关的缓存全部作废，要从头编一遍）。
 */
import { AssetGuid } from '@forgeax/engine/pack/guid';
import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
import { flatTexture, FLAT_SAMPLER, TREE_FADE_MATERIAL_KEY, TREE_FADE_PACKAGE_ID, treeFadeMaterial } from './tree-fade-material.ts';

const guid = (key: string) => AssetGuid.derive(TREE_FADE_PACKAGE_ID, key);
const binding = (key: string) => ({ texture: guid(key), sampler: guid('sampler/flat') });

export default definePack({
  schemaVersion: '2.0.0',
  packageId: TREE_FADE_PACKAGE_ID,
  name: '烬冠之争 / 树木淡化材质',
  build: () =>
    ok({
      // 白底色、白的金属粗糙度遮蔽图、平的法线：乘上去等于什么都没改，和“没有这张贴图”一个样（套件缺哪张贴图就留着这一张）。
      'texture/flat-color': flatTexture([255, 255, 255, 255], true),
      'texture/flat-orm': flatTexture([255, 255, 255, 255], false),
      'texture/flat-normal': flatTexture([128, 128, 255, 255], false),
      'sampler/flat': FLAT_SAMPLER,
      [TREE_FADE_MATERIAL_KEY]: treeFadeMaterial({
        baseColorTexture: binding('texture/flat-color'),
        metallicRoughnessTexture: binding('texture/flat-orm'),
        normalTexture: binding('texture/flat-normal'),
      }),
    }),
});

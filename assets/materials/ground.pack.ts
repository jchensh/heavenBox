/**
 * 地面细节材质的构建清单：构建时把 ground.wgsl 编好、连同一个材质一起放进资源包，游戏里按编号加载（assets/game/ground-material-view.ts）。
 * 材质里的五张贴图只是单色占位（白的笔触图 = 不改颜色；中灰的细节图 = 平地、不高不低）：真正的贴图是游戏加载时代码现算的，再换上去。
 * 所以包里不带任何大图，包体只多了一个着色器和两张 4×4 的小图。
 *
 * 改了 .wgsl 或 ground-material.ts 的参数清单以后，下一次构建会慢得多（着色器相关的缓存全部作废，要从头编一遍）。
 */
import { AssetGuid } from '@forgeax/engine/pack/guid';
import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
import { GROUND_MATERIAL_KEY, GROUND_PACKAGE_ID, groundMaterial } from './ground-material.ts';
import { flatTexture, FLAT_SAMPLER } from './tree-fade-material.ts';

const guid = (key: string) => AssetGuid.derive(GROUND_PACKAGE_ID, key);
const binding = (key: string) => ({ texture: guid(key), sampler: guid('sampler/flat') });

export default definePack({
  schemaVersion: '2.0.0',
  packageId: GROUND_PACKAGE_ID,
  name: '烬冠之争 / 地面细节材质',
  build: () =>
    ok({
      'texture/flat-paint': flatTexture([255, 255, 255, 255], true),
      'texture/flat-detail': flatTexture([128, 128, 128, 128], false),
      'sampler/flat': FLAT_SAMPLER,
      [GROUND_MATERIAL_KEY]: groundMaterial({
        paintMap: binding('texture/flat-paint'),
        grassMap: binding('texture/flat-detail'),
        soilMap: binding('texture/flat-detail'),
        stoneMap: binding('texture/flat-detail'),
        rockMap: binding('texture/flat-detail'),
      }),
    }),
});

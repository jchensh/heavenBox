/**
 * 水面材质的构建清单：构建时把 water.wgsl 编好，游戏里按编号加载（assets/game/water-view.ts）。
 * 改了 .wgsl 或参数清单以后，下一次构建会慢得多（着色器相关的缓存作废，见 CLAUDE.md 的“构建时间”）。
 */
import { definePack } from '@forgeax/engine/pack/source';
import { ok } from '@forgeax/engine/types';
import { hex } from '../game/mesh-kit.ts';
import { WATER } from '../game/palette.ts';
import { WATER_MATERIAL_KEY, WATER_PACKAGE_ID, waterMaterial } from './water-material.ts';

export default definePack({
  schemaVersion: '2.0.0',
  packageId: WATER_PACKAGE_ID,
  name: '烬冠之争 / 水面材质',
  build: () => ok({ [WATER_MATERIAL_KEY]: waterMaterial({ shallow: hex(WATER.shallow), deep: hex(WATER.deep), foam: hex(WATER.foam) }) }),
});

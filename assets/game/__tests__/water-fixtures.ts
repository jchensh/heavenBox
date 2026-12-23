/** 测试辅助：测试里没有资源包，水面材质用同一份图纸现建一个顶替——不顶替它会加载失败、换成公共材质，材质数就少 1，不是真实现状。 */
import { hex } from '../mesh-kit.ts';
import { waterMaterial } from '../../materials/water-material.ts';
import { WATER } from '../palette.ts';
import type { MaterialHandle } from '../materials.ts';
import type { WaterMaterialSource } from '../water-view.ts';

export const memoryWaterSource: WaterMaterialSource = async (assets) => {
  const { staticSwitches: _cooked, ...plain } = waterMaterial({ shallow: hex(WATER.shallow), deep: hex(WATER.deep), foam: hex(WATER.foam) }) as ReturnType<typeof waterMaterial> & { staticSwitches?: unknown };
  return assets.create(plain as never) as unknown as { ok: true; value: MaterialHandle } | { ok: false; error: unknown };
};

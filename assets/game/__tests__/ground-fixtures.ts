/**
 * 测试辅助（不是测试文件）：地面细节材质的“现建版”。
 * 正式运行时这个材质是构建好、按资产编号从资源包加载的；测试里没有资源包，这里用同一份图纸（ground-material.ts）当场建一个顶替。
 * 唯一的差别：去掉了“着色器要按哪几个开关编好”的那一栏——没有构建过的程序，带着它引擎会拒收（真机上靠构建）。
 * 参数的名字、类型、贴图换绑的规矩都和正式的一样，由引擎照常检查。
 * 顶替不顶替，材质总数都一样（顶替：细节材质 +1、旧地面材质 −1；不顶替：走退路，谁也不动），差别只在地形和石板地挂的是哪一个。
 */
import { groundMaterial, type GroundTextureValue } from '../../materials/ground-material.ts';
import type { GroundMaterialSource } from '../ground-material-view.ts';
import type { MaterialHandle } from '../materials.ts';
import { testTexture } from './fade-fixtures.ts';

/** 测试里细节贴图的边长：只要有、能换上去就行，不看图案（图案由 ground-detail-texture.test.ts 单独量）。 */
export const TEST_GROUND_TEXTURE_SIZE = 8;

export const memoryGroundSource: GroundMaterialSource = async (assets) => {
  const paint = testTexture(assets, [255, 255, 255, 255], true), flat = testTexture(assets, [128, 128, 128, 128]);
  const detail = flat.value as GroundTextureValue;
  const { staticSwitches: _cooked, ...plain } = groundMaterial({ paintMap: paint.value as GroundTextureValue, grassMap: detail, soilMap: detail, stoneMap: detail, rockMap: detail }) as ReturnType<typeof groundMaterial> & { staticSwitches?: unknown };
  const created = assets.create(plain as never) as unknown as { ok: true; value: MaterialHandle } | { ok: false; error: unknown };
  // 材质自己拿着这两张占位贴图，这里的一份引用可以还了。
  paint.release();
  flat.release();
  return created;
};

/** 加载失败的来源：看退路用。 */
export const failingGroundSource: GroundMaterialSource = async () => ({ ok: false, error: { code: 'asset-not-found' } });

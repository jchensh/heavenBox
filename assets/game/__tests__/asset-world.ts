/**
 * 测试辅助（不是测试文件）：带网格 / 材质字段的组件只能写进绑定了 AssetRegistry 的 World。
 * assetWorld() 新建一个注册表和绑定它的 World，并记下注册表发出的每个句柄（新建的 create / createOwned，和复制出来的 copy——
 * 模型登记处的染色 / 变体材质就是 copy 出来的，不记的话它们漏放了也查不出来）；
 * liveAssets() = 其中还没释放完的句柄数，用来核对插件拆除后没有漏放的网格 / 材质。
 */
import { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { World } from '@forgeax/engine/ecs';
import { defaultAssetDecoderContributions } from '@forgeax/engine/runtime';

/**
 * 和引擎 Worker 里一样的注册表：装上引擎默认的整套解码器（App 启动时也是装这一套）。
 * 不装时网格 / 材质还能创建，但贴图、采样器会报 asset-invalid-value（"active runtime preparation for kind sampler"）。
 */
export function createTestAssetRegistry(): AssetRegistry {
  const assets = new AssetRegistry();
  for (const { kind, decoder } of defaultAssetDecoderContributions) assets.installDecoder(kind as never, decoder);
  return assets;
}

export interface AssetWorld {
  readonly world: World;
  readonly assets: AssetRegistry;
  /** 注册表经 create / createOwned / copy 发出、现在仍然有效（有人持有）的句柄数。 */
  liveAssets(): number;
}

export function assetWorld(): AssetWorld {
  const assets = createTestAssetRegistry();
  // 用 Set：create(kind, value) 这个重载在引擎内部会再调一次 this.create(value)，同一个句柄会被记两次。
  const issued = new Set<number>();
  const record = <F extends (...args: never[]) => unknown>(fn: F): F =>
    ((...args: Parameters<F>) => {
      const result = fn(...args);
      const r = result as { ok?: boolean; value?: unknown };
      if (r.ok === true && typeof r.value === 'number') issued.add(r.value);
      return result;
    }) as F;
  assets.create = record(assets.create.bind(assets) as AssetRegistry['create']);
  assets.createOwned = record(assets.createOwned.bind(assets) as AssetRegistry['createOwned']);
  assets.copy = record(assets.copy.bind(assets) as AssetRegistry['copy']);
  const world = new World({ assets });
  // 已经失效的句柄顺手从记录里删掉（以后同一个号要是再发出来，会重新记上）：染色材质反复借还的测试里记录会很长，不删的话每数一次都要全部重验一遍。
  const liveAssets = (): number => {
    for (const handle of [...issued]) if (!assets.validate(handle).ok) issued.delete(handle);
    return issued.size;
  };
  return { world, assets, liveAssets };
}

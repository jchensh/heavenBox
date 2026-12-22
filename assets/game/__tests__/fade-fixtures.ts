/**
 * 测试辅助（不是测试文件）：树木淡化材质的“现建版”。
 * 正式运行时这个材质是构建好、按资产编号从资源包加载的；测试里没有资源包，这里用同一份图纸（tree-fade-material.ts）当场建一个。
 * 唯一的差别：去掉了“着色器要按哪几个开关编好”的那一栏——没有构建过的程序，带着它引擎会拒收（真机上靠构建）。
 * 参数的名字、类型、贴图换绑的规矩都和正式的一样，由引擎照常检查。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { createWorldContext } from '@forgeax/engine/ecs';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { meshIrToMeshAsset, parseGlb } from '@forgeax/engine/gltf';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import type { MeshAsset } from '@forgeax/engine/types';
import { readFileSync } from 'node:fs';
import { FLAT_SAMPLER, flatTexture, treeFadeMaterial } from '../../materials/tree-fade-material.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import type { NodeInfo, NodeLookup } from '../env-fit.ts';
import { readKitNodes } from '../env-kit-nodes.ts';
import type { EnvSlotId } from '../env-rules.ts';
import type { FadeMaterialSource } from '../fade-materials.ts';
import type { MaterialHandle } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import type { ModelManifest } from '../model-slots.ts';
import { assetWorld } from './asset-world.ts';
import { meshPositions } from './env-kit-world.ts';
import { importedWithOnlyEnvKits } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';

/** 古林套件的正式文件（相对 assets/models/）。 */
export const FOREST_FILE = 'env/forest_kit.glb';

/** 建一张单色小贴图 + 采样器，返回材质里用的那种写法；用完各 release 一次。 */
export function testTexture(assets: AssetRegistry, rgba: readonly [number, number, number, number], srgb = false) {
  const texture = assets.create(flatTexture(rgba, srgb)).unwrap(), sampler = assets.create(FLAT_SAMPLER).unwrap();
  return { value: { texture, sampler }, release: () => [texture, sampler].forEach((handle) => assets.release(handle).unwrap()) };
}

export const memoryFadeSource: FadeMaterialSource = async (assets) => {
  const maps = [testTexture(assets, [255, 255, 255, 255], true), testTexture(assets, [255, 255, 255, 255]), testTexture(assets, [128, 128, 255, 255])];
  const [baseColorTexture, metallicRoughnessTexture, normalTexture] = maps.map((map) => map.value as never) as [never, never, never];
  const { staticSwitches: _cooked, ...plain } = treeFadeMaterial({ baseColorTexture, metallicRoughnessTexture, normalTexture }) as ReturnType<typeof treeFadeMaterial> & { staticSwitches?: unknown };
  const created = assets.create(plain as never) as unknown as { ok: true; value: MaterialHandle } | { ok: false; error: unknown };
  // 材质自己拿着这几张贴图，这里的一份引用可以还了。
  for (const map of maps) map.release();
  return created;
};

/** 读一个材质现在的全部数值。 */
export function materialValues(assets: AssetRegistry, handle: MaterialHandle): Readonly<Record<string, unknown>> {
  return (assets.read(handle, ['values'] as never) as unknown as { unwrap(): { values: Record<string, unknown> } }).unwrap().values;
}

/** 一套正式环境套件里每个节点的尺寸和三角形。 */
export interface KitTriangles {
  readonly lookup: NodeLookup;
  readonly triangles: ReadonlyMap<string, Float32Array>;
  readonly release: () => void;
}

/** 读一套正式环境套件（只装这一套）：每个节点的尺寸和三角形。用完调 release（会核对没有漏放的句柄）。 */
export async function kitTriangles(slot: EnvSlotId): Promise<KitTriangles> {
  const file = MODEL_MANIFEST.slots[slot].file;
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const off = (id: 'character.hero' | 'monster.thornling' | 'monster.ember_dragon') => ({ ...MODEL_MANIFEST.slots[id], enabled: false });
  const manifest: ModelManifest = {
    ...MODEL_MANIFEST,
    slots: { ...MODEL_MANIFEST.slots, 'character.hero': off('character.hero'), 'monster.thornling': off('monster.thornling'), 'monster.ember_dragon': off('monster.ember_dragon') },
  };
  const lease = acquireModelRegistry(world, assets, { manifest, imported: importedWithOnlyEnvKits([slot]), source: createGlbMemorySource(assets, { [file]: new Uint8Array(readFileSync(`assets/models/${file}`)) }) });
  await lease.registry.settled;
  const kit = readKitNodes(world, assets, lease.registry, slot)!;
  const triangles = new Map<string, Float32Array>();
  const info = new Map<string, NodeInfo>();
  for (const [name, node] of kit.nodes) {
    const positions = meshPositions(assets, node.mesh as unknown as number);
    const indices = (assets.read(node.mesh as never).unwrap() as MeshAsset).indices!;
    const out = new Float32Array(indices.length * 3);
    indices.forEach((vertex, i) => out.set(positions.subarray(vertex * 3, vertex * 3 + 3), i * 3));
    triangles.set(name, out);
    info.set(name, node.info);
  }
  return {
    lookup: (id, name) => (id === slot ? (info.get(name) ?? null) : null),
    triangles,
    release: () => {
      kit.release();
      lease.release();
      const leaked = liveAssets();
      assets.dispose();
      if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
    },
  };
}

/** 真的古林套件（正式文件）。 */
export const forestTriangles = (): Promise<KitTriangles> => kitTriangles('env.forest_kit');

/**
 * 王座的残拱：尺寸和三角形，直接从正式文件里读（文件不在就报错：不能悄悄跳过，也不能改去读试验区里的原件，那样正式文件坏了测试还是绿的）。
 * 只认“没有旋转缩放”的节点——现在交来的就是；以后换成带的，这里会报错提醒改。
 */
export async function archTriangles(): Promise<{ readonly info: NodeInfo; readonly triangles: Float32Array }> {
  const path = `assets/models/${MODEL_MANIFEST.slots['env.throne_landmark'].file}`;
  const bytes = new Uint8Array(readFileSync(path));
  const parsed = await parseGlb(bytes.buffer as ArrayBuffer, path);
  if (!parsed.ok) throw new Error(`${path} 解析失败`);
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  const doc = parsed.value as any;
  const node = doc.nodes.find((each: { name: string }) => each.name === 'arch_ring_segment');
  if (JSON.stringify([node.transform.rotation, node.transform.scale]) !== '[[0,0,0,1],[1,1,1]]') throw new Error('残拱节点带了旋转或缩放');
  const mesh = meshIrToMeshAsset(doc.meshes.filter((each: { meshIndex: number }) => each.meshIndex === node.meshIndex), { nameByIndex: new Map() });
  if (!mesh.ok) throw new Error(`${path} 的残拱网格转换失败`);
  const positions = (meshAttributeChannels(mesh.value) as { position: Float32Array }).position, indices = mesh.value.indices!;
  const triangles = new Float32Array(indices.length * 3);
  indices.forEach((vertex, i) => triangles.set(positions.subarray(vertex * 3, vertex * 3 + 3), i * 3));
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  triangles.forEach((v, i) => {
    min[i % 3] = Math.min(min[i % 3]!, v);
    max[i % 3] = Math.max(max[i % 3]!, v);
  });
  return { info: { min, max, rs: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, triangles };
}

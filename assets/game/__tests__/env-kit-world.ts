/**
 * 测试辅助（不是测试文件）：给环境套件的运行时测试（env-kit / env-ruins / env-landmark / env-decor）搭场景——
 * 真的引擎 World（没有渲染器）+ 内存加载器 + 只开了指定几个环境试验套件的模型登记处，需要的话再加上总管（env-props）和占位地标。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle, type World } from '@forgeax/engine/ecs';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { Instances, renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import type { MeshAsset } from '@forgeax/engine/types';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { generateMap } from '../../sim/map.ts';
import { createEnvProps } from '../env-props.ts';
import { createLandmark } from '../landmark.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import type { ModelManifest, ModelSlotDef } from '../model-slots.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { ENV_PROBES, importedWithEnvProbes } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';

export type ProbeSlot = keyof typeof ENV_PROBES;
/** 默认用的地图。 */
export const KIT_SEED = 20261214;
export const kitField = createHeightField();

/** 磁盘上那一份试验套件的字节。 */
export const probeBytes = (slot: ProbeSlot): Uint8Array => new Uint8Array(readFileSync(`assets/models/${ENV_PROBES[slot].file}`));

const cleanups: (() => void)[] = [];
/** 每个测试结束时调：按建的逆序拆掉这个测试搭的全部场景（顺便核对资产句柄没有漏放），并还原被接管的 console。 */
export function cleanupKitWorlds(): void {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.restoreAllMocks();
}
/** 登记一件“测试结束时要做”的事。 */
export function onKitCleanup(fn: () => void): void {
  cleanups.push(fn);
}

export interface KitWorldOptions {
  /** 打开哪几个环境试验套件（不给 = 只开古林）。 */
  readonly slots?: readonly ProbeSlot[];
  /** 古林试验套件的字节（不给 = 磁盘上那一份；null = 不给字节，让它加载失败）。 */
  readonly bytes?: Uint8Array | null;
  /** 某个槽位换一份字节（null = 让它加载失败）。 */
  readonly files?: Readonly<Partial<Record<ProbeSlot, Uint8Array | null>>>;
  /** 加载器等它完成才开始加载（用来停在“加载中”）。 */
  readonly gate?: Promise<unknown>;
  /** 古林槽位在清单里多写的几项（整个文件的 scale / yawDeg）。 */
  readonly slot?: Partial<ModelSlotDef>;
  /** 要不要建占位地标并交给总管（不给 = 不建，总管不管地标）。 */
  readonly landmark?: boolean;
  /** 开局用哪张地图（不给 = KIT_SEED）。 */
  readonly seed?: number;
}

/** 带引擎场景插件的 World + 只开了指定试验套件的模型登记处（战士、棘妖、古龙这三个已经交了的槽位在这里停用，免得它们加载失败的日志混进来）。 */
export async function kitWorld(options: KitWorldOptions = {}) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const slots = options.slots ?? ['env.forest_kit'];
  const off = (id: 'character.hero' | 'monster.thornling' | 'monster.ember_dragon') => ({ ...MODEL_MANIFEST.slots[id], enabled: false });
  const manifest: ModelManifest = {
    ...MODEL_MANIFEST,
    debug: { ...MODEL_MANIFEST.debug, envProbe: [...slots] },
    slots: {
      ...MODEL_MANIFEST.slots,
      'character.hero': off('character.hero'),
      'monster.thornling': off('monster.thornling'),
      'monster.ember_dragon': off('monster.ember_dragon'),
      'env.forest_kit': { ...MODEL_MANIFEST.slots['env.forest_kit'], ...options.slot },
    },
  };
  const files: Record<string, Uint8Array> = {};
  for (const slot of slots) {
    const given = options.files?.[slot] !== undefined ? options.files[slot] : slot === 'env.forest_kit' && options.bytes !== undefined ? options.bytes : probeBytes(slot);
    if (given !== null && given !== undefined) files[ENV_PROBES[slot].file] = given;
  }
  // 试验套件平时不入库（真的索引里没有它们），这里用一份“假装已经入库”的索引；字节由内存加载器直接给。
  const lease = acquireModelRegistry(world, assets, { manifest, imported: importedWithEnvProbes(), source: createGlbMemorySource(assets, files, options.gate) });
  const materials = createMaterials(assets);
  cleanups.push(() => {
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  return { world, assets, liveAssets, registry: lease.registry, materials };
}

/** 再加上总管（用 options.seed 这张地图开局），要的话连占位地标一起。 */
export async function propsWorld(options: KitWorldOptions = {}) {
  const ctx = await kitWorld(options);
  const obstacles = generateMap(options.seed ?? KIT_SEED).obstacles;
  const landmark = options.landmark === true ? createLandmark(ctx.world, ctx.assets, ctx.materials, kitField) : null;
  if (landmark !== null) cleanups.push(() => landmark.dispose());
  const props = createEnvProps(ctx.world, ctx.assets, ctx.materials.scenery, kitField, obstacles, landmark);
  cleanups.push(() => props.dispose());
  return { ...ctx, obstacles, props, landmark };
}

/** 接管控制台，返回“到现在为止 [env] 开头的警告”。 */
export function watchWarnings(): () => string[] {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  return () => warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[env]'));
}

/** 一个实例实体上的全部矩阵。 */
export const transformsOf = (world: World, entity: EntityHandle): Float32Array => world.get(entity, Instances).unwrap().transforms as Float32Array;

/** 一个网格的全部顶点位置（模型坐标）。 */
export function meshPositions(assets: AssetRegistry, mesh: number): Float32Array {
  const asset = assets.read(mesh as never).unwrap() as MeshAsset;
  return (meshAttributeChannels(asset) as { position: Float32Array }).position;
}

/**
 * 换装以后，占位装饰块是摊到后面几帧里重画的（每调一次 refresh 画一块）：一直调到画完，返回调了几次。
 * 最多 16 块，超过就是出了问题。
 */
export function settle(props: { readonly pendingRebuilds: number; refresh(): void }): number {
  let frames = 0;
  while (props.pendingRebuilds > 0) {
    props.refresh();
    frames += 1;
    if (frames > 16) throw new Error('占位装饰块重画了 16 帧还没画完');
  }
  return frames;
}

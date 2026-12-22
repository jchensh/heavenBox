/**
 * 测试辅助（不是测试文件）：正式环境套件（assets/models/env/*.glb）的逐套件测试共用的东西
 *（forest-kit / plains-kit / ruins-kit / throne-kit 四个测试文件）。整机的两条预算另有 real-session-tools.ts。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { nodeMetrics, type NodeLookup } from '../env-fit.ts';
import { readKitNodes, type KitNodes } from '../env-kit-nodes.ts';
import type { FitReport, PropBatch } from '../env-plan-obstacles.ts';
import { envNodeDef, type EnvSlotId } from '../env-rules.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import type { ModelManifest } from '../model-slots.ts';
import { assetWorld } from './asset-world.ts';
import { onKitCleanup } from './env-kit-world.ts';
import { importedWithOnlyEnvKits } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';

/** 每套正式套件的测试都用这四张地图。 */
export const KIT_SEEDS = [20261214, 20261221, 20261211, 7] as const;

export const kitFile = (slot: EnvSlotId): string => MODEL_MANIFEST.slots[slot].file;
export const kitPath = (slot: EnvSlotId): string => `assets/models/${kitFile(slot)}`;

/** 真的引擎 World（没有渲染器）+ 真的清单（三个角色槽位停用）+ 只留 slots 这几套正式套件的索引和它们的字节。 */
export async function realKitWorld(slots: readonly EnvSlotId[]) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const off = (id: 'character.hero' | 'monster.thornling' | 'monster.ember_dragon') => ({ ...MODEL_MANIFEST.slots[id], enabled: false });
  const manifest: ModelManifest = {
    ...MODEL_MANIFEST,
    slots: { ...MODEL_MANIFEST.slots, 'character.hero': off('character.hero'), 'monster.thornling': off('monster.thornling'), 'monster.ember_dragon': off('monster.ember_dragon') },
  };
  const files = Object.fromEntries(slots.map((slot) => [kitFile(slot), new Uint8Array(readFileSync(kitPath(slot)))]));
  const lease = acquireModelRegistry(world, assets, { manifest, imported: importedWithOnlyEnvKits(slots), source: createGlbMemorySource(assets, files) });
  const materials = createMaterials(assets);
  onKitCleanup(() => {
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  return { world, assets, registry: lease.registry, materials };
}

/** 取一套套件的节点（测试结束时归还）。 */
export async function realKit(slot: EnvSlotId) {
  const ctx = await realKitWorld([slot]);
  await ctx.registry.settled;
  expect(ctx.registry.status(slot)).toBe('ready');
  const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, slot)!;
  onKitCleanup(() => kit.release());
  return { ...ctx, kit };
}

export const lookupOf = (slot: EnvSlotId, kit: KitNodes): NodeLookup => (asked, node) => (asked === slot ? (kit.nodes.get(node)?.info ?? null) : null);
/** 一笔账里退回占位的处数（各种原因合计）。 */
export const failures = (row: FitReport): number => row.missing + row.tooTall + row.badOrigin + row.degenerate + row.noRoom + row.blocked;

/** 一组点里，高度在 [lo, hi) 米之间的那些离原点最远的水平距离（没有点返回 0）。 */
export function reachBetween(positions: Float32Array, lo: number, hi: number): number {
  let far = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1]!;
    if (y >= lo && y < hi) far = Math.max(far, Math.hypot(positions[i]!, positions[i + 2]!));
  }
  return far;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** 直接读 glb 的 JSON（不经过引擎）：版本、材质、贴图、每个节点的图元用哪个材质、三角形数。 */
export function readGlbFacts(path: string) {
  const bytes = readFileSync(path);
  const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
  let triangles = 0;
  const parts: Record<string, string[]> = {};
  for (const node of doc.nodes) {
    parts[node.name] = doc.meshes[node.mesh].primitives.map((p: any) => {
      triangles += doc.accessors[p.indices].count / 3;
      return doc.materials[p.material].name as string;
    });
  }
  return {
    version: [bytes.byteLength, createHash('sha256').update(bytes).digest('hex')] as const,
    topLevel: doc.scenes[doc.scene ?? 0].nodes.length as number,
    /** 自己带位移 / 旋转 / 缩放 / 子节点的节点（应该一个都没有）。 */
    moved: doc.nodes.filter((n: any) => n.translation || n.rotation || n.scale || n.matrix || n.children).map((n: any) => n.name as string),
    materials: doc.materials.map((m: any) => [m.name, m.alphaMode ?? 'OPAQUE', m.doubleSided === true, m.emissiveTexture !== undefined]),
    images: doc.images.map((i: any) => i.mimeType as string),
    extensionsRequired: (doc.extensionsRequired ?? []) as string[],
    triangles,
    parts,
  };
}

export type NodeSizes = Readonly<Record<string, { size: readonly [number, number, number]; footprint: number; baseOffset: number }>>;
/** 逐个节点核对：宽 × 高 × 深、占地半径、最底下那一截的中心离原点多远；原点都在底部；没有一件超过自己的限高。 */
export function expectNodeSizes(slot: EnvSlotId, kit: KitNodes, measured: NodeSizes, defaultMax: number): void {
  for (const [name, want] of Object.entries(measured)) {
    const info = kit.nodes.get(name)!.info, def = envNodeDef(slot, name)!, metrics = nodeMetrics(def, info);
    expect([name, metrics.ok]).toEqual([name, true]);
    if (!metrics.ok) continue;
    want.size.forEach((v, axis) => expect(info.max[axis]! - info.min[axis]!, `${name} 的第 ${axis} 个尺寸`).toBeCloseTo(v, 2));
    expect(metrics.value.footprint, `${name} 的占地半径`).toBeCloseTo(want.footprint, 2);
    expect(Math.abs(metrics.value.minY), `${name} 的最低点`).toBeLessThan(1e-4);
    expect(Math.hypot(info.base![0], info.base![1]), `${name} 最底下那一截的中心离原点`).toBeCloseTo(want.baseOffset, 2);
    expect(metrics.value.height, name).toBeLessThanOrEqual((def.maxHeight ?? defaultMax) + 1e-4);
  }
}

/** 一种节点摆进地图以后的统计：几处、最小 / 最大缩放、最矮 / 最高（米），都保留两位小数。直接从实例矩阵里读，不重算规划。 */
export function placementStats(slot: EnvSlotId, kit: KitNodes, batches: readonly PropBatch[]): Record<string, { placed: number; scale: [number, number]; height: [number, number] }> {
  const raw = new Map<string, { n: number; lo: number; hi: number; h: number }>();
  for (const batch of batches) {
    if (batch.slot !== slot) continue;
    const metrics = nodeMetrics(envNodeDef(slot, batch.node)!, kit.nodes.get(batch.node)!.info);
    if (!metrics.ok) throw new Error(`${batch.node} 量不出来`);
    const row = raw.get(batch.node) ?? { n: 0, lo: Infinity, hi: -Infinity, h: metrics.value.height };
    // 列主序；竖直那一列（第 4～6 个数）的长度就是这一处的缩放。
    for (let i = 0; i < batch.transforms.length; i += 16) {
      const k = Math.hypot(batch.transforms[i + 4]!, batch.transforms[i + 5]!, batch.transforms[i + 6]!);
      row.n += 1;
      row.lo = Math.min(row.lo, k);
      row.hi = Math.max(row.hi, k);
    }
    raw.set(batch.node, row);
  }
  const r = (v: number) => Number(v.toFixed(2));
  return Object.fromEntries([...raw].map(([node, row]) => [node, { placed: row.n, scale: [r(row.lo), r(row.hi)], height: [r(row.lo * row.h), r(row.hi * row.h)] }]));
}

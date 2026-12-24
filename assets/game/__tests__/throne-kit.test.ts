/**
 * 王座套件第 1 版（正式文件 assets/models/env/throne_landmark.glb，就是 _test/throne_landmark_v1.glb 原样拷过来的）：做法同 forest-kit.test.ts。
 * 比古林多钉一件事：地标的 12 个构件全部由模型画（占位地标从 5 个实体变 3 个）；南边两座断拱、两座方尖碑被自动压矮到多少。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { generateMap } from '../../sim/map.ts';
import { planLandmark } from '../env-plan-landmark.ts';
import { createEnvProps } from '../env-props.ts';
import { ENV_NODES, envRuleNodes, LANDMARK_MAX_HEIGHT, LANDMARK_MIN_SHRINK } from '../env-rules.ts';
import { createLandmark } from '../landmark.ts';
import { HOARD_SPOT, LANDMARK_PARTS, THRONE_RADIUS } from '../landmark-layout.ts';
import { slotReport } from '../model-slots.ts';
import { groundRing } from '../terrain-mesh.ts';
import { cleanupKitWorlds, kitField, onKitCleanup, settle, watchWarnings } from './env-kit-world.ts';
import { expectNodeSizes, failures, KIT_SEEDS, kitFile, kitPath, lookupOf, placementStats, readGlbFacts, realKit, realKitWorld } from './real-kit-tools.ts';

const SLOT = 'env.throne_landmark';
const VERSION = [17_393_280, 'a1251f3f74f44f4fd4bc3a3498b4fbc9d31bd824c342e6516f162725ecad40fd'];
const USED = ['throne', 'hoard', 'arch_ring_segment', 'obelisk'] as const;
const MEASURED = {
  // 文件里高 6 米；占地半径按放大 1.5 倍以后算（文件里是 3.26）。
  throne: { size: [5.95, 6, 5.95], footprint: 4.89, baseOffset: 0 },
  hoard: { size: [4.9, 1.22, 4.77], footprint: 2.72, baseOffset: 0 },
  arch_ring_segment: { size: [5.23, 9, 3.4], footprint: 2.69, baseOffset: 0.63 },
  obelisk: { size: [1.68, 5, 1.7], footprint: 1.2, baseOffset: 0 },
} as const;
/** 摆出来的大小：王座 1.5 倍（9 米高）；南边两座断拱压到 0.75 倍（6.75 米）、南边两座方尖碑 0.8 倍（4 米），其余 1 倍。 */
const PLACED = {
  throne: { placed: 1, scale: [1.5, 1.5], height: [9, 9] },
  hoard: { placed: 1, scale: [1, 1], height: [1.22, 1.22] },
  arch_ring_segment: { placed: 6, scale: [0.75, 1], height: [6.75, 9] },
  obelisk: { placed: 4, scale: [0.8, 1], height: [4, 5] },
};

vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanupKitWorlds);

describe('王座套件第 1 版', () => {
  it('文件和入库：就是美术交来的那一版；4 个顶层节点都不带位移旋转缩放；2 个材质（只有 throne_glow 带自发光图）、4 张 PNG、9142 个三角形；裂纹 floor_cracks 文件里没有、规则表里也关着', () => {
    const facts = readGlbFacts(kitPath(SLOT));
    expect(facts.version).toEqual(VERSION);
    expect([facts.topLevel, facts.moved, facts.triangles, facts.extensionsRequired]).toEqual([4, [], 9142, []]);
    expect(facts.materials).toEqual([['throne', 'OPAQUE', true, false], ['throne_glow', 'OPAQUE', true, true]]);
    expect(facts.images).toEqual(['image/png', 'image/png', 'image/png', 'image/png']);
    expect(facts.parts).toEqual({ throne: ['throne'], arch_ring_segment: ['throne'], hoard: ['throne'], obelisk: ['throne_glow'] });
    expect(slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === SLOT)).toMatchObject({ use: 'model', file: kitFile(SLOT), issues: [] });
    expect(envRuleNodes(SLOT)).toEqual([...USED]);
    expect(ENV_NODES.filter((def) => def.slot === SLOT && def.enabled === false).map((def) => def.node)).toEqual(['floor_cracks']);
    expect(facts.parts.floor_cracks).toBeUndefined();
  });

  it('逐个节点的量数；12 个构件一座都没被判“挡首领场地”，压得最矮的断拱 0.75 倍（下限 0.55）', async () => {
    const { kit, registry } = await realKit(SLOT);
    expect([[...kit.nodes.keys()], kit.notes]).toEqual([[...USED], []]);
    expect([registry.instanceCount, registry.baseMaterialCount, registry.materialCount]).toEqual([0, 2, 2]);
    expectNodeSizes(SLOT, kit, MEASURED, LANDMARK_MAX_HEIGHT);
    const plan = planLandmark({ lookup: lookupOf(SLOT, kit), sample: kitField.sample, ring: groundRing });
    expect([...plan.parts].sort()).toEqual([...LANDMARK_PARTS].sort());
    for (const row of plan.reports) expect([row.node, failures(row)]).toEqual([row.node, 0]);
    expect(placementStats(SLOT, kit, plan.batches)).toEqual(PLACED);
    expect(PLACED.arch_ring_segment.scale[0]).toBeGreaterThan(LANDMARK_MIN_SHRINK);
    // 放大以后的王座没有压到旁边的宝藏堆（两个占地圆不相交；王座再大一点就要碰上了）。
    expect(Math.hypot(HOARD_SPOT[0], HOARD_SPOT[1] - THRONE_RADIUS)).toBeGreaterThan(MEASURED.throne.footprint + MEASURED.hoard.footprint);
  });

  it('总管 + 占位地标：4 个实例实体、12 处；占位地标 5 → 3 个实体；障碍和小件不动；没有一条 [env] 警告；重开一局不变', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials } = await realKitWorld([SLOT]);
    const landmark = createLandmark(world, assets, materials, kitField);
    onKitCleanup(() => landmark.dispose());
    const props = createEnvProps(world, assets, materials.scenery, kitField, generateMap(KIT_SEEDS[0]).obstacles, landmark);
    onKitCleanup(() => props.dispose());
    expect(landmark.entities).toHaveLength(5);
    await registry.settled;
    props.refresh();
    settle(props);
    for (const seed of [KIT_SEEDS[0], KIT_SEEDS[1]]) {
      if (seed !== KIT_SEEDS[0]) props.beginMatch(generateMap(seed).obstacles);
      settle(props);
      expect([props.kitSlots, props.instanceEntityCount, props.instanceCount, props.claimedObstacles, props.claimedDecor]).toEqual([[SLOT], 4, 12, 0, 0]);
      expect([props.landmarkParts.size, landmark.entities.length, props.placeholderEntities.length]).toEqual([12, 3, 32]);
    }
    expect([registry.materialCount, warnings()]).toEqual([2, []]);
  });
});

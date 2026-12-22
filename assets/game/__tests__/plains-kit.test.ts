/**
 * 原野套件第 1 版（正式文件 assets/models/env/plains_kit.glb，就是 _test/plains_kit_v1.glb 原样拷过来的）：
 * 做法和 forest-kit.test.ts 一样——正式文件的字节走游戏自己的“取节点 → 量尺寸 → 规划 → 实例实体”，把实测的数钉死。
 * 文件换了新版本这里会红：重新量一遍，改 VERSION / MEASURED / PLACED 三张表。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { generateMap } from '../../sim/map.ts';
import { TRUNK_OFFSET_MAX } from '../env-fit.ts';
import { planObstacles } from '../env-plan-obstacles.ts';
import { createEnvProps } from '../env-props.ts';
import { ENV_NODES, envRuleNodes, PROP_MAX_HEIGHT } from '../env-rules.ts';
import { slotReport } from '../model-slots.ts';
import { groundRing } from '../terrain-mesh.ts';
import { cleanupKitWorlds, kitField, meshPositions, onKitCleanup, settle, watchWarnings } from './env-kit-world.ts';
import { expectNodeSizes, failures, KIT_SEEDS, kitFile, kitPath, lookupOf, placementStats, reachBetween, readGlbFacts, realKit, realKitWorld } from './real-kit-tools.ts';

const SLOT = 'env.plains_kit';
const VERSION = [12_957_044, '6fa130c5713c99e273843abb9771377e38f23bfaaca57d5a74b2b4350c4e0a22'];
const USED = ['birch_a', 'birch_b', 'cairn_a'] as const;
const BIRCHES = ['birch_a', 'birch_b'] as const;
/** 实测（米）：1 倍大小时的宽 × 高 × 深、占地半径（桦树是手填的 0.7）、最底下 6% 那一截的中心离原点多远。 */
const MEASURED = {
  birch_a: { size: [3.17, 4, 2.53], footprint: 0.7, baseOffset: 0.25 },
  birch_b: { size: [3.14, 4, 2.18], footprint: 0.7, baseOffset: 0.09 },
  cairn_a: { size: [1.57, 1.4, 1.52], footprint: 0.87, baseOffset: 0 },
} as const;
/** 四张地图合起来：摆了几处、缩放范围、高度范围（米）。 */
const PLACED = {
  birch_a: { placed: 177, scale: [0.71, 1.25], height: [2.86, 5] },
  birch_b: { placed: 172, scale: [0.73, 1.25], height: [2.94, 5] },
  cairn_a: { placed: 119, scale: [1.31, 2.8], height: [1.84, 3.92] },
};

vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanupKitWorlds);

describe('原野套件第 1 版', () => {
  it('文件和入库：就是美术交来的那一版；3 个顶层节点都不带位移旋转缩放；2 个材质（主材质不透明、树叶 MASK，都是双面）、3 张 PNG、2484 个三角形；规则表要用的节点一个不缺', () => {
    const facts = readGlbFacts(kitPath(SLOT));
    expect(facts.version).toEqual(VERSION);
    expect([facts.topLevel, facts.moved, facts.triangles, facts.extensionsRequired]).toEqual([3, [], 2484, []]);
    expect(facts.materials).toEqual([['plains', 'OPAQUE', true, false], ['plains_leaf', 'MASK', true, false]]);
    expect(facts.images).toEqual(['image/png', 'image/png', 'image/png']);
    expect(facts.parts).toEqual({ birch_a: ['plains', 'plains_leaf'], birch_b: ['plains', 'plains_leaf'], cairn_a: ['plains'] });
    expect(slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === SLOT)).toMatchObject({ use: 'model', file: kitFile(SLOT), issues: [] });
    expect(envRuleNodes(SLOT)).toEqual([...USED]);
    // 规则表里关着的（立石、高草、栅栏、车轮）这一版文件里也没有。
    const off = ENV_NODES.filter((def) => def.slot === SLOT && def.enabled === false).map((def) => def.node);
    expect(off.filter((name) => IMPORTED_MODELS[kitFile(SLOT)]!.nodes.includes(name))).toEqual([]);
  });

  it('逐个节点的量数；桦树的原点离树干底部中心 0.25 / 0.09 米，都在判定线 0.37 米以内', async () => {
    const { kit, assets, registry } = await realKit(SLOT);
    expect([[...kit.nodes.keys()], kit.notes]).toEqual([[...USED], []]);
    expect([registry.instanceCount, registry.baseMaterialCount, registry.materialCount]).toEqual([0, 2, 2]);
    expectNodeSizes(SLOT, kit, MEASURED, PROP_MAX_HEIGHT);
    const limit = 0.7 * TRUNK_OFFSET_MAX + 0.02;
    for (const name of BIRCHES) expect(MEASURED[name].baseOffset).toBeLessThan(limit);
    // 树干最细处（离地 0.6～1 米）半径 0.38 / 0.40 米：比手填的 0.7 细，碰撞圆外缘是空的（人碰到的是空气，不是树皮）。
    const trunks = BIRCHES.map((name) => Number(reachBetween(meshPositions(assets, kit.nodes.get(name)!.mesh as number), 0.6, 1).toFixed(2)));
    expect(trunks).toEqual([0.38, 0.4]);
  });

  it('四张地图：中环的每一棵树、每一块石头都由模型画，没有一处退回占位；缩放和高度范围和实测表一样', async () => {
    const { kit } = await realKit(SLOT);
    const ctx = { lookup: lookupOf(SLOT, kit), sample: kitField.sample, ring: groundRing };
    const batches = KIT_SEEDS.flatMap((seed) => {
      const obstacles = generateMap(seed).obstacles;
      const plan = planObstacles(obstacles, ctx);
      for (const row of plan.reports) if (row.slot === SLOT) expect([seed, row.node, failures(row)]).toEqual([seed, row.node, 0]);
      obstacles.forEach((o, index) => expect(plan.claims.obstacles[index]).toBe(o.kind !== 'ruin' && groundRing(o.x, o.z) === 1 ? 1 : 0));
      return plan.batches;
    });
    expect(placementStats(SLOT, kit, batches)).toEqual(PLACED);
  });

  it('总管：3 个实例实体、2 个材质、没有一条 [env] 警告；重开一局还是 3 个', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials } = await realKitWorld([SLOT]);
    const props = createEnvProps(world, assets, materials.scenery, kitField, generateMap(KIT_SEEDS[0]).obstacles, null);
    onKitCleanup(() => props.dispose());
    await registry.settled;
    props.refresh();
    settle(props);
    for (const seed of [KIT_SEEDS[0], KIT_SEEDS[1]]) {
      if (seed !== KIT_SEEDS[0]) props.beginMatch(generateMap(seed).obstacles);
      settle(props);
      expect([props.kitSlots, props.instanceEntityCount, props.instanceCount - props.claimedObstacles, props.claimedDecor]).toEqual([[SLOT], USED.length, 0, 0]);
      expect(props.meshEntityCount).toBe(props.placeholderEntities.length + USED.length);
    }
    expect([registry.materialCount, warnings()]).toEqual([2, []]);
  });
});

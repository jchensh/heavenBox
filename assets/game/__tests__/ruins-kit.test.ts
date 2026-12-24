/**
 * 废堡套件第 1 版（正式文件 assets/models/env/ruins_kit.glb，就是 _test/ruins_kit_v1.glb 原样拷过来的）：做法同 forest-kit.test.ts。
 * 比古林多钉一件事：三个环带的每一处废墟，六个段落都由模型画（接管位掩码 63），没有一组因为放不进 / 太高退回占位。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { generateMap } from '../../sim/map.ts';
import { TRUNK_OFFSET_MAX } from '../env-fit.ts';
import { planObstacles } from '../env-plan-obstacles.ts';
import { pickRuinRecipe, planRuins, ruinFrame, ruinPartSpot } from '../env-plan-ruins.ts';
import { createEnvProps } from '../env-props.ts';
import { envRuleNodes, PROP_MAX_HEIGHT, RUIN_ALL_SECTIONS, RUIN_FLOOR, RUIN_RECIPES } from '../env-rules.ts';
import { slotReport } from '../model-slots.ts';
import { groundRing } from '../terrain-mesh.ts';
import { cleanupKitWorlds, kitField, meshPositions, onKitCleanup, settle, watchWarnings } from './env-kit-world.ts';
import { expectNodeSizes, failures, KIT_SEEDS, kitFile, kitPath, lookupOf, placementStats, reachBetween, readGlbFacts, realKit, realKitWorld } from './real-kit-tools.ts';

const SLOT = 'env.ruins_kit';
const VERSION = [14_810_552, '23e7a1be97c5ab99acde38de5717707614f883bd983dfe8034e080c934186bfb'];
const USED = ['frostpine_a', 'frostpine_b', 'rubble_a', 'rubble_b', 'wall_straight_a', 'wall_corner_a', 'arch_a', 'pillar_broken_a', 'pillar_whole_a', 'banner_a', 'tower_base_a', 'brazier_a'] as const;
const PINES = ['frostpine_a', 'frostpine_b'] as const;
const MEASURED = {
  frostpine_a: { size: [2.79, 4.5, 2.69], footprint: 0.7, baseOffset: 0.05 },
  frostpine_b: { size: [2.49, 4.2, 1.82], footprint: 0.7, baseOffset: 0.05 },
  rubble_a: { size: [1.99, 0.64, 2], footprint: 1.15, baseOffset: 0 },
  rubble_b: { size: [2.5, 0.79, 2.32], footprint: 1.48, baseOffset: 0 },
  wall_straight_a: { size: [4, 2.6, 1.62], footprint: 2.04, baseOffset: 0.04 },
  wall_corner_a: { size: [2.49, 2.2, 2.5], footprint: 1.57, baseOffset: 0 },
  arch_a: { size: [4, 4.6, 1.81], footprint: 2.13, baseOffset: 0 },
  pillar_broken_a: { size: [1.03, 1.8, 1.13], footprint: 0.65, baseOffset: 0 },
  pillar_whole_a: { size: [1.21, 4, 1.2], footprint: 0.77, baseOffset: 0 },
  banner_a: { size: [1.2, 3.5, 2.02], footprint: 1.07, baseOffset: 0.37 },
  tower_base_a: { size: [4.96, 3, 5], footprint: 2.66, baseOffset: 0 },
  brazier_a: { size: [0.88, 1.2, 0.87], footprint: 0.48, baseOffset: 0 },
} as const;
/** 四张地图合起来（112 处废墟：残垣式 74、塔基式 38）。碎石堆同时顶内环的石头和废墟里的碎石，所以范围很宽。 */
const PLACED = {
  frostpine_a: { placed: 120, scale: [0.71, 1.11], height: [3.21, 5] },
  frostpine_b: { placed: 130, scale: [0.72, 1.19], height: [3.02, 5] },
  rubble_a: { placed: 151, scale: [0.52, 2.11], height: [0.33, 1.35] },
  rubble_b: { placed: 166, scale: [0.41, 1.62], height: [0.32, 1.27] },
  wall_straight_a: { placed: 74, scale: [0.75, 1.24], height: [1.96, 3.23] },
  wall_corner_a: { placed: 74, scale: [0.75, 1.24], height: [1.66, 2.73] },
  arch_a: { placed: 74, scale: [0.75, 1.03], height: [3.46, 4.72] },
  tower_base_a: { placed: 38, scale: [0.75, 1.24], height: [2.26, 3.71] },
  pillar_whole_a: { placed: 112, scale: [0.75, 1.18], height: [3.01, 4.72] },
  pillar_broken_a: { placed: 112, scale: [0.75, 1.24], height: [1.35, 2.23] },
  banner_a: { placed: 112, scale: [0.75, 1.24], height: [2.63, 4.35] },
  brazier_a: { placed: 38, scale: [0.75, 1.24], height: [0.9, 1.48] },
};

vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanupKitWorlds);

describe('废堡套件第 1 版', () => {
  it('文件和入库：就是美术交来的那一版；12 个顶层节点都不带位移旋转缩放；3 个材质（树叶、旗面 MASK，都是双面）、3 张 PNG、13105 个三角形；规则表要用的 12 个节点一个不缺', () => {
    const facts = readGlbFacts(kitPath(SLOT));
    expect(facts.version).toEqual(VERSION);
    expect([facts.topLevel, facts.moved, facts.triangles, facts.extensionsRequired]).toEqual([12, [], 13_105, []]);
    expect(facts.materials).toEqual([['ruins', 'OPAQUE', true, false], ['ruins_leaf', 'MASK', true, false], ['ruins_cloth', 'MASK', true, false]]);
    expect(facts.images).toEqual(['image/png', 'image/png', 'image/png']);
    for (const name of USED) expect([name, facts.parts[name]]).toEqual([name, PINES.includes(name as never) ? ['ruins', 'ruins_leaf'] : name === 'banner_a' ? ['ruins', 'ruins_cloth'] : ['ruins']]);
    expect(slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === SLOT)).toMatchObject({ use: 'model', file: kitFile(SLOT), issues: [] });
    expect(envRuleNodes(SLOT)).toEqual([...USED]);
  });

  it('逐个节点的量数；霜松的原点离树干底部中心 0.05 米（判定线 0.37 米只管树；旗子偏 0.37 米没关系：废墟部件按包围盒中心摆）', async () => {
    const { kit, assets, registry } = await realKit(SLOT);
    expect([[...kit.nodes.keys()], kit.notes]).toEqual([[...USED], []]);
    expect([registry.instanceCount, registry.baseMaterialCount, registry.materialCount]).toEqual([0, 3, 3]);
    expectNodeSizes(SLOT, kit, MEASURED, PROP_MAX_HEIGHT);
    const limit = 0.7 * TRUNK_OFFSET_MAX + 0.02;
    for (const name of PINES) expect(MEASURED[name].baseOffset).toBeLessThan(limit);
    // 霜松的枝叶从很低的地方就铺开：离地 0.6～1 米处已经伸到 1.11 / 1.02 米（手填占地 0.7），人会站进最下面一层枝叶里。
    const skirts = PINES.map((name) => Number(reachBetween(meshPositions(assets, kit.nodes.get(name)!.mesh as number), 0.6, 1).toFixed(2)));
    expect(skirts).toEqual([1.11, 1.02]);
  });

  it('四张地图：内环的树和石头、三个环带的废墟（六个段落全部）都由模型画，没有一处退回占位；最高点不超过 5 米；缩放和高度范围和实测表一样', async () => {
    const { kit } = await realKit(SLOT);
    const ctx = { lookup: lookupOf(SLOT, kit), sample: kitField.sample, ring: groundRing };
    const recipes: Record<string, number> = {};
    const batches = KIT_SEEDS.flatMap((seed) => {
      const obstacles = generateMap(seed).obstacles;
      const trees = planObstacles(obstacles, ctx), ruins = planRuins(obstacles, ctx);
      for (const row of [...trees.reports, ...ruins.reports]) if (row.slot === SLOT) expect([seed, row.node, failures(row)]).toEqual([seed, row.node, 0]);
      obstacles.forEach((o, index) => {
        if (o.kind !== 'ruin') return void expect(trees.claims.obstacles[index]).toBe(groundRing(o.x, o.z) === 2 ? 1 : 0);
        expect(ruins.masks[index]).toBe(RUIN_ALL_SECTIONS);
        const id = pickRuinRecipe(o)!.id;
        recipes[id] = (recipes[id] ?? 0) + 1;
      });
      return [...trees.batches, ...ruins.batches];
    });
    expect(recipes).toEqual({ remnant: 74, tower: 38 });
    const stats = placementStats(SLOT, kit, batches);
    expect(stats).toEqual(PLACED);
    // 部件立在 0.28 米高的地基上：拱和整柱被压到 4.72 米，正好顶到 5 米。
    for (const name of ['arch_a', 'pillar_whole_a']) expect(stats[name]!.height[1] + RUIN_FLOOR).toBeCloseTo(PROP_MAX_HEIGHT, 2);
  });

  it('断墙一头高一头矮：高的那一头总是挨着转角，左右镜像的废墟也一样', async () => {
    const { kit, assets } = await realKit(SLOT);
    const points = meshPositions(assets, kit.nodes.get('wall_straight_a')!.mesh as number);
    // 墙长 4 米：离中间一米以外的那一头，最高点有多高。
    const topAt = (side: 1 | -1): number => {
      let top = 0;
      for (let i = 0; i < points.length; i += 3) if (points[i]! * side > 1) top = Math.max(top, points[i + 1]!);
      return top;
    };
    const high = topAt(1) > topAt(-1) ? 1 : -1;
    expect(topAt(high as 1 | -1) - topAt(-high as 1 | -1), '两头的高差（米）').toBeGreaterThan(0.5);
    const parts = RUIN_RECIPES.find((recipe) => recipe.id === 'remnant')!.groups.flatMap((group) => group.parts);
    const wall = parts.find((part) => part.node === 'wall_straight_a')!, corner = parts.find((part) => part.node === 'wall_corner_a')!;
    const seen = { straight: 0, mirrored: 0 };
    for (const o of KIT_SEEDS.flatMap((seed) => generateMap(seed).obstacles.filter((item) => item.kind === 'ruin'))) {
      seen[ruinFrame(o).dir > 0 ? 'straight' : 'mirrored'] += 1;
      const at = ruinPartSpot(o, wall), near = ruinPartSpot(o, corner);
      const gap = (side: number): number => Math.hypot(at.x + Math.cos(at.yaw) * side - near.x, at.z - Math.sin(at.yaw) * side - near.z);
      expect(gap(high)).toBeLessThan(gap(-high));
    }
    expect(Math.min(seen.straight, seen.mirrored)).toBeGreaterThan(20);
  });

  it('总管：12 个实例实体、3 个材质、没有一条 [env] 警告；占位废墟只剩地基和屋面板（占位块还在）；重开一局还是 12 个', async () => {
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
      expect([props.kitSlots, props.instanceEntityCount, props.claimedDecor]).toEqual([[SLOT], USED.length, 0]);
      expect(props.instanceCount).toBeGreaterThan(props.claimedObstacles);
      expect(props.meshEntityCount).toBe(props.placeholderEntities.length + USED.length);
    }
    expect([registry.materialCount, warnings()]).toEqual([3, []]);
  });
});

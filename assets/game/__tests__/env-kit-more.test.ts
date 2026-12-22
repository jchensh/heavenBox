/**
 * 场景摆设读美术套件的运行时，古林以外的三个试验套件（真的引擎 World，没有渲染器；古林在 env-kit.test.ts）：
 *  - 废堡（env_probe_ruins）：废墟配方——段落换成部件、缺拱门的那一段留给占位、部件都在碰撞圆以内；碎石堆同时顶替内环的石头；
 *  - 王座（env_probe_throne）：地标的 12 个构件换成模型、不挡首领场地、占位地标让位；
 *  - 原野（env_probe_plains）：中环的树和石头；
 *  - 四个一起开：实体和材质的账。
 * 用的是每个网格的真实顶点（乘上实例矩阵）来核位置，不是包围盒。
 */
import type { World } from '@forgeax/engine/ecs';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOSS_ARENA_RADIUS, generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { checkInstanceTransforms } from '../env-fit.ts';
import { pickObstacleRule } from '../env-plan-obstacles.ts';
import { pickRuinRecipe, ruinPartSpot } from '../env-plan-ruins.ts';
import type { EnvProps } from '../env-props.ts';
import { ENV_ENTITY_CAP, PROP_MAX_HEIGHT, RUIN_ALL_SECTIONS, RUIN_FLOOR, RUIN_RECIPES, ruinSectionBit, type EnvSlotId } from '../env-rules.ts';
import { archAngle, LANDMARK_PARTS, obeliskAngle, southern, THRONE_CLEARANCE, THRONE_MAX_HEIGHT } from '../landmark-layout.ts';
import { CAMERA_PITCH } from '../royale-camera.ts';
import { buildSceneryKits } from '../scenery.ts';
import { groundRing } from '../terrain-mesh.ts';
import { applyMatrix } from './env-fixtures.ts';
import { cleanupKitWorlds, kitField, meshPositions, propsWorld, transformsOf, watchWarnings } from './env-kit-world.ts';
import { loadProbeTools } from './env-probe-tools.ts';
import { entityFingerprint } from './scenery-golden-scenes.ts';

const field = kitField;
const golden = JSON.parse(readFileSync('assets/game/__tests__/scenery-golden.baseline.json', 'utf8')) as Record<string, string>;
vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanupKitWorlds);

const REMNANT = RUIN_RECIPES.find((r) => r.id === 'remnant')!;
const TOWER = RUIN_RECIPES.find((r) => r.id === 'tower')!;
const ARCH_BIT = ruinSectionBit('arch');

/**
 * 某种摆设的每一处：矩阵、把网格的全部顶点乘上矩阵以后的点，和“网格自己的包围盒水平中心”乘上矩阵以后落在哪
 *（节点不带旋转缩放的套件里，这就是程序拿来对位置的那个点）。
 */
function placedVertices(world: World, assets: AssetRegistry, props: EnvProps, slot: EnvSlotId, node: string): { matrix: number[]; points: [number, number, number][]; center: [number, number, number] }[] {
  const entity = props.instanceEntity(slot, node);
  if (entity === null) throw new Error(`${node} 没有实例实体`);
  const transforms = transformsOf(world, entity);
  expect(checkInstanceTransforms(transforms)).toBeNull();
  const mesh = meshPositions(assets, world.get(entity, MeshFilter).unwrap().assetHandle as number);
  const local = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let v = 0; v < mesh.length; v += 3) {
    local.minX = Math.min(local.minX, mesh[v]!);
    local.maxX = Math.max(local.maxX, mesh[v]!);
    local.minZ = Math.min(local.minZ, mesh[v + 2]!);
    local.maxZ = Math.max(local.maxZ, mesh[v + 2]!);
  }
  const out: { matrix: number[]; points: [number, number, number][]; center: [number, number, number] }[] = [];
  for (let i = 0; i < transforms.length; i += 16) {
    const matrix = [...transforms.subarray(i, i + 16)];
    const points: [number, number, number][] = [];
    for (let v = 0; v < mesh.length; v += 3) points.push(applyMatrix(matrix, [mesh[v]!, mesh[v + 1]!, mesh[v + 2]!]));
    out.push({ matrix, points, center: applyMatrix(matrix, [(local.minX + local.maxX) / 2, 0, (local.minZ + local.maxZ) / 2]) });
  }
  return out;
}
const span = (points: readonly (readonly [number, number, number])[]) => {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), zs = points.map((p) => p[2]);
  return { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cz: (Math.min(...zs) + Math.max(...zs)) / 2, low: Math.min(...ys), high: Math.max(...ys) };
};
const scaleOf = (m: readonly number[]): number => Math.hypot(m[4]!, m[5]!, m[6]!);

describe('废堡试验套件：废墟配方', () => {
  it('换装：每处废墟的段落换成部件（残垣式缺拱门，石拱那一段留给占位）；内环的树和石头也换了；占位摆设块照新的接管表重拼', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials, props, obstacles } = await propsWorld({ slots: ['env.ruins_kit'] });
    const materialsBefore = materials.count;
    await registry.settled;
    props.refresh();
    expect(props.kitSlots).toEqual(['env.ruins_kit']);

    // ── 接管表：废墟是段落位掩码（残垣式 = 除了石拱都接管，塔基式 = 全接管）；内环的树、石头是 1；别的环带是 0。
    const ruins = obstacles.map((o, index) => ({ o, index })).filter(({ o }) => o.kind === 'ruin');
    const expected = obstacles.map((o) => {
      if (o.kind === 'ruin') return pickRuinRecipe(o) === TOWER ? RUIN_ALL_SECTIONS : RUIN_ALL_SECTIONS & ~ARCH_BIT;
      return pickObstacleRule(o, groundRing(o.x, o.z))?.slot === 'env.ruins_kit' ? 1 : 0;
    });
    expect([...props.claims.obstacles]).toEqual(expected);
    expect(ruins.some(({ o }) => pickRuinRecipe(o) === TOWER) && ruins.some(({ o }) => pickRuinRecipe(o) === REMNANT)).toBe(true);
    expect(props.claimedObstacles).toBe(expected.filter((v) => v !== 0).length);
    // 小件和地标不归这个套件管。
    expect([props.claimedDecor, props.landmarkParts.size]).toEqual([0, 0]);

    // ── 占位摆设块 = 按这张接管表重拼出来的（逐顶点）：废墟只剩地基、屋面板和没接管的石拱。
    const kits = buildSceneryKits(field, obstacles, { obstacles: Uint8Array.from(expected) }).filter((kit) => kit.triangleCount > 0);
    const propBlocks = props.placeholderEntities.length - 16;
    expect(propBlocks).toBe(kits.length);
    kits.forEach((kit, i) => {
      expect(meshPositions(assets, world.get(props.placeholderEntities[i]!, MeshFilter).unwrap().assetHandle as number)).toEqual(new Float32Array(kit.positions));
    });

    // ── 实体账：套件里的 11 个节点各一个实体（文件里没有 arch_a）；材质只多套件自带的 3 个。
    const nodes = ['frostpine_a', 'frostpine_b', 'rubble_a', 'rubble_b', 'wall_straight_a', 'wall_corner_a', 'tower_base_a', 'pillar_whole_a', 'pillar_broken_a', 'banner_a', 'brazier_a'];
    expect(props.instanceEntityCount).toBe(11);
    for (const node of nodes) expect(props.instanceEntity('env.ruins_kit', node), node).not.toBeNull();
    expect(props.instanceEntity('env.ruins_kit', 'arch_a')).toBeNull();
    expect([registry.instanceCount, registry.meshEntityCount]).toEqual([0, 0]);
    expect([registry.baseMaterialCount, registry.materialCount]).toEqual([3, 3]);
    expect(materials.count).toBe(materialsBefore);
    // 一个网格两个材质的：旗（旗杆 + 旗面）、霜松（树干 + 针叶）。都投影子。
    const stone = registry.baseMaterial('env.ruins_kit', 'ruins'), leaf = registry.baseMaterial('env.ruins_kit', 'ruins_leaf'), cloth = registry.baseMaterial('env.ruins_kit', 'ruins_cloth');
    expect([...world.get(props.instanceEntity('env.ruins_kit', 'banner_a')!, MeshRenderer).unwrap().materials]).toEqual([stone, cloth]);
    expect([...world.get(props.instanceEntity('env.ruins_kit', 'frostpine_a')!, MeshRenderer).unwrap().materials]).toEqual([stone, leaf]);
    expect([...world.get(props.instanceEntity('env.ruins_kit', 'wall_straight_a')!, MeshRenderer).unwrap().materials]).toEqual([stone]);
    for (const node of nodes) expect(world.get(props.instanceEntity('env.ruins_kit', node)!, ShadowParticipation).unwrap()).toMatchObject({ cast: true, receive: true });

    // ── 每一件废墟部件（真实顶点）：整个在它那处废墟的碰撞圆以内、立在地基顶面上（塔基埋进去 sink 那么多，免得它的底边和地基顶面叠在一起闪）、最高点不超过圆心地面 5 米。
    const towers = ruins.filter(({ o }) => pickRuinRecipe(o) === TOWER), remnants = ruins.filter(({ o }) => pickRuinRecipe(o) === REMNANT);
    const users: Record<string, { o: Obstacle }[]> = {
      wall_straight_a: remnants, wall_corner_a: remnants, tower_base_a: towers, brazier_a: towers, pillar_whole_a: ruins, pillar_broken_a: ruins, banner_a: ruins,
    };
    for (const [node, list] of Object.entries(users)) {
      const placed = placedVertices(world, assets, props, 'env.ruins_kit', node);
      expect(placed.length, node).toBe(list.length);
      placed.forEach(({ points, center }, i) => {
        const o = list[i]!.o;
        // 位置查这处废墟自己的配方：塔基式的柱子和碎石另有一套位置（公用的那套会插进塔墙里）。
        const part = pickRuinRecipe(o)!.groups.flatMap((g) => g.parts).find((p) => p.node === node)!;
        const ground = field.sample(o.x, o.z);
        for (const p of points) expect(Math.hypot(p[0] - o.x, p[2] - o.z), `${node} r=${o.r}`).toBeLessThanOrEqual(o.r + 1e-3);
        const s = span(points);
        expect(part.sink ?? 0, node).toBe(node === 'tower_base_a' ? 0.025 : 0);
        expect(s.low, node).toBeCloseTo(ground + RUIN_FLOOR - (part.sink ?? 0), 3);
        expect(s.high).toBeLessThanOrEqual(ground + PROP_MAX_HEIGHT + 1e-3);
        // 包围盒的水平中心就在配方给的位置上——火盆的顶点整体偏了 (5, 0, 2)，照样摆在位置上。
        const spot = ruinPartSpot(o, part);
        expect([center[0], center[2]]).toEqual([expect.closeTo(spot.x, 3), expect.closeTo(spot.z, 3)]);
      });
    }
    // 做高了的整柱（5.5 米）：大一点的废墟上被压到正好 5 米（地基 0.28 + 部件 4.72）；小废墟上按规格大小摆，没到限高。
    const pillars = placedVertices(world, assets, props, 'env.ruins_kit', 'pillar_whole_a');
    let capped = 0;
    pillars.forEach(({ points }, i) => {
      const o = ruins[i]!.o;
      const tall = span(points).high - field.sample(o.x, o.z);
      if (5.5 * (o.r / 4) > PROP_MAX_HEIGHT - RUIN_FLOOR) {
        capped += 1;
        expect(tall).toBeCloseTo(PROP_MAX_HEIGHT, 3);
      } else expect(tall).toBeCloseTo(RUIN_FLOOR + 5.5 * (o.r / 4), 3);
    });
    expect(capped).toBeGreaterThan(0);
    expect(capped).toBeLessThan(pillars.length);

    // ── 碎石堆一种节点两个用处，合成一批、一个实体：前面是顶替内环石头的，后面是每处废墟一堆。
    for (const node of ['rubble_a', 'rubble_b']) {
      const rocks = obstacles.filter((o) => o.kind === 'rock' && pickObstacleRule(o, groundRing(o.x, o.z))?.node === node);
      const placed = placedVertices(world, assets, props, 'env.ruins_kit', node);
      expect(placed.length).toBe(rocks.length + ruins.length);
      expect(rocks.length).toBeGreaterThan(0);
      // 顶替石头的：半埋在土里、占地是碰撞圆的 95%；废墟里的：立在地基上、很小。
      placed.slice(0, rocks.length).forEach(({ points }, i) => {
        const far = Math.max(...points.map((p) => Math.hypot(p[0] - rocks[i]!.x, p[2] - rocks[i]!.z)));
        expect(far / rocks[i]!.r).toBeCloseTo(0.95, 2);
      });
      placed.slice(rocks.length).forEach(({ points }, i) => {
        const o = ruins[i]!.o;
        expect(span(points).low).toBeCloseTo(field.sample(o.x, o.z) + RUIN_FLOOR, 3);
        for (const p of points) expect(Math.hypot(p[0] - o.x, p[2] - o.z)).toBeLessThanOrEqual(o.r + 1e-3);
      });
    }

    // ── 控制台：只报一条——缺 arch_a，选中它的是残垣式的那些废墟。
    const lines = warnings();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('arch_a');
    expect(lines[0]).toContain('没有这个节点');
    expect(props.reports.find((r) => r.node === 'arch_a')).toMatchObject({ placed: 0, missing: remnants.length });
  });

  it('重开一局：实例实体不涨；部件做得太大放不进碰撞圆时，只有它顶替的那一段留给占位，并说明原因', async () => {
    const warnings = watchWarnings();
    const tools = await loadProbeTools();
    // 把断墙改成 12 米长（外接圆半径 6 米，比最大的废墟还大）。
    const spec = tools.envProbeKit('ruins');
    spec.nodes.find((n) => n.name === 'wall_straight_a')!.mesh!.parts[0]!.boxes = [{ c: [0, 1.5, 0], s: [12, 3, 0.6] }];
    const { registry, props, obstacles } = await propsWorld({ slots: ['env.ruins_kit'], files: { 'env.ruins_kit': tools.buildStaticGlb(spec) } });
    await registry.settled;
    props.refresh();
    expect(props.instanceEntity('env.ruins_kit', 'wall_straight_a')).toBeNull();
    expect(props.instanceEntityCount).toBe(10);
    obstacles.forEach((o, i) => {
      if (o.kind !== 'ruin') return;
      const mask = props.claims.obstacles[i]!;
      // 残垣式：断墙和石拱两段留给占位；塔基式不用断墙，不受影响。
      expect(mask).toBe(pickRuinRecipe(o) === TOWER ? RUIN_ALL_SECTIONS : RUIN_ALL_SECTIONS & ~ARCH_BIT & ~ruinSectionBit('wall'));
    });
    for (const seed of [7, 777]) {
      props.beginMatch(generateMap(seed).obstacles);
      expect(props.instanceEntityCount).toBeLessThanOrEqual(10);
      expect(props.instanceEntity('env.ruins_kit', 'wall_straight_a')).toBeNull();
    }
    const lines = warnings().filter((line) => line.includes('wall_straight_a'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('放不进废墟的碰撞圆');
  });
});

describe('王座试验套件：地标', () => {
  /** world-look.test.ts 对占位地标的两条检查，对摆好的模型的每个顶点再核一遍。 */
  const expectClear = (points: readonly (readonly [number, number, number])[], label: string) => {
    const y0 = field.sample(0, 0);
    for (const [x, y, z] of points) {
      if (Math.hypot(x, z) < THRONE_CLEARANCE) throw new Error(`${label} 伸进了首领场地：r = ${Math.hypot(x, z)}`);
      if (Math.hypot(x, z + Math.max(0, y - y0) / Math.tan(CAMERA_PITCH)) < BOSS_ARENA_RADIUS) throw new Error(`${label} 挡住了首领场地：(${x}, ${y}, ${z})`);
      if (y - y0 > THRONE_MAX_HEIGHT + 1e-3) throw new Error(`${label} 高过 10 米：${y - y0}`);
    }
  };

  it('换装：王座、宝藏堆、六座断拱、四座方尖碑换成模型（4 个实体、12 处）；占位地标的立体构件全部让位（5 个实体 → 3 个）；不挡首领场地', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials, props, landmark } = await propsWorld({ slots: ['env.throne_landmark'], landmark: true });
    const before = [...landmark!.entities];
    expect(before).toHaveLength(5);
    await registry.settled;
    props.refresh();
    expect(props.kitSlots).toEqual(['env.throne_landmark']);
    expect([...props.landmarkParts]).toEqual([...LANDMARK_PARTS]);
    expect([props.instanceEntityCount, props.instanceCount]).toEqual([4, 12]);
    // 障碍和小件一处都没动：占位摆设还是原来那 32 个实体。
    expect([props.claimedObstacles, props.claimedDecor, props.placeholderEntities.length]).toEqual([0, 0, 32]);
    // 占位地标：王庭地面、贴地图案、热气柱还是原来的实体；立体构件和它的发光件没有了。
    expect([...landmark!.entities]).toEqual([before[0], before[1], before[4]]);
    for (const old of [before[2]!, before[3]!]) expect(world.get(old, Transform).ok).toBe(false);
    // 材质：只多套件自带的 2 个；王座和方尖碑一个网格两个材质（石头 + 发光件）。
    expect([registry.baseMaterialCount, registry.materialCount, registry.instanceCount]).toEqual([2, 2, 0]);
    const stone = registry.baseMaterial('env.throne_landmark', 'throne'), glow = registry.baseMaterial('env.throne_landmark', 'throne_glow');
    expect([...world.get(props.instanceEntity('env.throne_landmark', 'throne')!, MeshRenderer).unwrap().materials]).toEqual([stone, glow]);
    expect([...world.get(props.instanceEntity('env.throne_landmark', 'obelisk')!, MeshRenderer).unwrap().materials]).toEqual([stone, glow]);
    expect([...world.get(props.instanceEntity('env.throne_landmark', 'hoard')!, MeshRenderer).unwrap().materials]).toEqual([stone]);

    // ── 每一座、每个顶点：不伸进净空线、不挡场地里的地面、不高过 10 米。
    const counts: Record<string, number> = { throne: 1, hoard: 1, arch_ring_segment: 6, obelisk: 4 };
    for (const [node, count] of Object.entries(counts)) {
      const placed = placedVertices(world, assets, props, 'env.throne_landmark', node);
      expect(placed.length, node).toBe(count);
      placed.forEach(({ points }, i) => expectClear(points, `${node} 第 ${i} 座`));
      // 最低点埋在地面以下一点（不悬空）。
      for (const { points } of placed) {
        const s = span(points);
        expect(s.low).toBeLessThan(field.sample(s.cx, s.cz));
      }
    }
    // 南边的两座断拱、两座方尖碑被自动压小；其余按 1 倍（断拱 9 米、方尖碑 5 米、王座 6 米）。
    const arches = placedVertices(world, assets, props, 'env.throne_landmark', 'arch_ring_segment').map(({ matrix }) => scaleOf(matrix));
    arches.forEach((k, i) => expect(k < 0.999, `断拱 ${i}`).toBe(southern(archAngle(i))));
    const obelisks = placedVertices(world, assets, props, 'env.throne_landmark', 'obelisk').map(({ matrix }) => scaleOf(matrix));
    obelisks.forEach((k, i) => expect(k < 0.999, `方尖碑 ${i}`).toBe(southern(obeliskAngle(i))));
    for (const k of [...arches, ...obelisks]) expect(k).toBeGreaterThanOrEqual(0.55 - 1e-6);
    // 规则表里关着的 floor_cracks 只是提示（info），不是警告；没有任何 [env] 警告。
    expect(warnings()).toEqual([]);
    expect(props.reports.filter((r) => r.slot === 'env.throne_landmark').map((r) => [r.node, r.placed, r.blocked + r.missing + r.tooTall])).toEqual([['throne', 1, 0], ['hoard', 1, 0], ['arch_ring_segment', 6, 0], ['obelisk', 4, 0]]);

    // ── 重开一局：地标和障碍无关，实体和矩阵都不变。
    const transforms = ['throne', 'hoard', 'arch_ring_segment', 'obelisk'].map((node) => [...transformsOf(world, props.instanceEntity('env.throne_landmark', node)!)]);
    props.beginMatch(generateMap(7).obstacles);
    expect(['throne', 'hoard', 'arch_ring_segment', 'obelisk'].map((node) => [...transformsOf(world, props.instanceEntity('env.throne_landmark', node)!)])).toEqual(transforms);
    expect(landmark!.entities).toHaveLength(3);

    // ── 槽位失效：实例实体删掉，占位地标回到 5 个实体、和改动前的样本逐顶点相同。
    const status = registry.status.bind(registry), ready = registry.ready.bind(registry);
    registry.status = (id) => (id === 'env.throne_landmark' ? 'failed' : status(id));
    registry.ready = (id) => (id === 'env.throne_landmark' ? false : ready(id));
    props.refresh();
    expect([props.instanceEntityCount, props.landmarkParts.size]).toEqual([0, 0]);
    const names = new Map<number, string>([[materials.scenery as number, 'scenery'], [materials.ground as number, 'ground'], [materials.glow as number, 'glow'], [materials.glowSoft as number, 'glowSoft']]);
    expect(landmark!.entities.map((e) => entityFingerprint(world, assets, e, names))).toEqual([0, 1, 2, 3, 4].map((i) => golden[`landmark/entity${i}`]));
    registry.status = status;
    registry.ready = ready;
  });

  it('缩到下限还挡住首领场地的那几座继续用占位矮墩（别的照常换），并说明原因', async () => {
    const warnings = watchWarnings();
    const tools = await loadProbeTools();
    // 把断拱改成径向进深 9 米的一大块：南边两座缩到 0.55 倍还是挡。
    const spec = tools.envProbeKit('throne');
    spec.nodes.find((n) => n.name === 'arch_ring_segment')!.mesh!.parts[0]!.boxes = [{ c: [0, 5, 0], s: [8.6, 10, 9] }];
    const { world, assets, registry, props, landmark } = await propsWorld({ slots: ['env.throne_landmark'], landmark: true, files: { 'env.throne_landmark': tools.buildStaticGlb(spec) } });
    await registry.settled;
    props.refresh();
    expect([...props.landmarkParts]).toEqual(LANDMARK_PARTS.filter((part) => part !== 'arch2' && part !== 'arch3'));
    expect(transformsOf(world, props.instanceEntity('env.throne_landmark', 'arch_ring_segment')!).length).toBe(4 * 16);
    // 占位地标还画着南边那两座矮墩（立体构件的实体还在，发光件全让出去了所以没有）：4 个实体。
    expect(landmark!.entities).toHaveLength(4);
    for (const { points } of placedVertices(world, assets, props, 'env.throne_landmark', 'arch_ring_segment')) expectClear(points, '断拱');
    const lines = warnings();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('arch_ring_segment');
    expect(lines[0]).toContain('挡住场地里的地面');
  });

  it('总管没有拿到占位地标时（只管障碍和装饰的用法）：王座套件到了也不摆地标', async () => {
    watchWarnings();
    const { registry, props } = await propsWorld({ slots: ['env.throne_landmark'] });
    await registry.settled;
    props.refresh();
    expect([props.instanceEntityCount, props.landmarkParts.size, props.kitSlots.length]).toEqual([0, 0, 1]);
  });
});

describe('原野试验套件，和四个套件一起开', () => {
  it('原野：中环的树换成两款桦树、石头换成石冢（3 个实体）；别的环带不动；关着的立石只是提示', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, props, obstacles } = await propsWorld({ slots: ['env.plains_kit'] });
    await registry.settled;
    props.refresh();
    const expected = obstacles.map((o) => (o.kind !== 'ruin' && pickObstacleRule(o, groundRing(o.x, o.z))?.slot === 'env.plains_kit' ? 1 : 0));
    expect([...props.claims.obstacles]).toEqual(expected);
    expect(expected.filter((v) => v === 1).length).toBeGreaterThan(80);
    expect(props.instanceEntityCount).toBe(3);
    for (const node of ['birch_a', 'birch_b', 'cairn_a']) {
      const placed = placedVertices(world, assets, props, 'env.plains_kit', node);
      const list = obstacles.filter((o) => pickObstacleRule(o, groundRing(o.x, o.z))?.node === node);
      expect(placed.length, node).toBe(list.length);
      placed.forEach(({ points }, i) => {
        const o = list[i]!;
        expect(groundRing(o.x, o.z)).toBe(1);
        const s = span(points);
        expect(s.high - s.low).toBeLessThanOrEqual(PROP_MAX_HEIGHT + 1e-3);
        // 石冢不鼓出碰撞圆；桦树的树干根部（离地 0.3 米以内的那一圈）不超出碰撞圆。
        const low = points.filter((p) => p[1] - s.low < 0.3);
        expect(Math.max(...low.map((p) => Math.hypot(p[0] - o.x, p[2] - o.z)))).toBeLessThanOrEqual(o.r + 1e-3);
      });
    }
    expect(props.instanceEntity('env.plains_kit', 'menhir_a')).toBeNull();
    expect(warnings()).toEqual([]);
  });

  it('四个套件一起开：24 种摆设各一个实体（不超过上限 44）；材质只多套件自带的 9 个；占位块只减不增；拆除不漏资产', async () => {
    watchWarnings();
    const { registry, materials, props, landmark, obstacles } = await propsWorld({ slots: ['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark'], landmark: true });
    const materialsBefore = materials.count;
    await registry.settled;
    props.refresh();
    expect(props.swaps).toBe(1);
    expect(props.kitSlots).toEqual(['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark']);
    // 古林 6（障碍 3 + 小件 3）+ 原野 3 + 废堡 11 + 王座 4。
    expect(props.instanceEntityCount).toBe(6 + 3 + 11 + 4);
    expect(props.instanceEntityCount).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    expect(props.placeholderEntities.length).toBeLessThanOrEqual(32);
    expect(landmark!.entities).toHaveLength(3);
    expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.materialCount]).toEqual([9, 0, 9]);
    expect(materials.count).toBe(materialsBefore);
    expect([registry.instanceCount, registry.meshEntityCount]).toEqual([0, 0]);
    // 每个障碍都有着落：除了选中 oak_b（缺）和 mossrock_b（太高）的，全部由模型画；废墟每处至少换了五段。
    obstacles.forEach((o, i) => {
      const node = pickObstacleRule(o, groundRing(o.x, o.z))?.node;
      if (o.kind === 'ruin') expect(props.claims.obstacles[i]! & ~ARCH_BIT).toBe(RUIN_ALL_SECTIONS & ~ARCH_BIT);
      else expect(props.claims.obstacles[i]).toBe(node === 'oak_b' || node === 'mossrock_b' ? 0 : 1);
    });
    // 重开两局：实体数不涨。
    for (const seed of [7, 777]) {
      props.beginMatch(generateMap(seed).obstacles);
      expect(props.instanceEntityCount).toBeLessThanOrEqual(24);
      expect(props.placeholderEntities.length).toBeLessThanOrEqual(32);
    }
    expect(props.swaps).toBe(1);
  });
});

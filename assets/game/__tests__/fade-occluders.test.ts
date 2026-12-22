/**
 * “谁被树挡住了”的快速判断（fade-occluders.ts）：哪边算挡住、树转了向 / 缩放了 / 节点自己带旋转也认得对、只管登记过的节点，以及每帧的耗时。
 * 和真三角形比准头的在 fade-cover.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import { composeInstance, type NodeInfo } from '../env-fit.ts';
import { planLandmark } from '../env-plan-landmark.ts';
import { planObstacles } from '../env-plan-obstacles.ts';
import { ENV_NODES, FADE_RULES, fadeRule, isFadeNode, type EnvSlotId } from '../env-rules.ts';
import { buildFadeOccluders, COVER_DEPTH, coverDepth, coverShare, isCovered, NO_OCCLUDERS } from '../fade-occluders.ts';
import { cameraOffset, DEFAULT_DISTANCE } from '../royale-camera.ts';
import { createHeightField, groundRing } from '../terrain-mesh.ts';
import { boxNode, IDENTITY_RS, specLookup } from './env-fixtures.ts';

const OAK = boxNode(4, 4.5, 4);
/** 一棵树：节点尺寸 info，摆在 (x, z)，转 yaw，放大 k 倍。 */
const oneTree = (info: NodeInfo, x: number, z: number, yaw = 0, k = 1, slot: EnvSlotId = 'env.forest_kit', node = 'oak_a') =>
  buildFadeOccluders([{ slot, node, transforms: new Float32Array(composeInstance(x, 0, z, yaw, k, info.rs)) } as never], () => info);
const offset = cameraOffset(DEFAULT_DISTANCE);
const EYE = [offset[0], offset[1] + 1, offset[2]] as const;

describe('哪边算挡住', () => {
  it('镜头在南边高处：站在树北边两米的被挡住；站在南边、东西两边、很远的北边都没有；没有树就谁也不挡', () => {
    const trees = oneTree(OAK, 0, 0);
    expect(trees.count).toBe(1);
    const covered = (x: number, z: number) => isCovered(trees, x, 0, z, 1.8, [EYE[0] + x, EYE[1], EYE[2] + z]);
    expect(covered(0, 2)).toBe(true);
    expect(covered(0, 1.5)).toBe(true);
    for (const [x, z] of [[0, -2.5], [4, 0.5], [-4, 0.5], [0, 8], [0, -20]] as const) expect(covered(x, z), `(${x}, ${z})`).toBe(false);
    expect(isCovered(NO_OCCLUDERS, 0, 0, 2, 1.8, EYE)).toBe(false);
  });

  it('越往树冠后面走，视线穿过的树冠越厚；擦着边的不到门槛，不算', () => {
    const trees = oneTree(OAK, 0, 0);
    const depth = (x: number) => coverDepth(trees, x, 0, 2, 1.8, [EYE[0] + x, EYE[1], EYE[2] + 2]);
    expect(depth(0)).toBeGreaterThan(2);
    for (let x = 0; x < 2.4; x += 0.2) expect(depth(x + 0.2)).toBeLessThanOrEqual(depth(x) + 1e-9);
    expect(depth(1.95)).toBeGreaterThan(0);
    expect(depth(1.95)).toBeLessThan(COVER_DEPTH);
    // 两棵树前后叠着，加在一起算。
    const two = buildFadeOccluders([{ slot: 'env.forest_kit', node: 'oak_a', transforms: new Float32Array([...composeInstance(0, 0, 0, 0, 1, OAK.rs), ...composeInstance(0, 0, -1, 0, 1, OAK.rs)]) } as never], () => OAK);
    expect(coverDepth(two, 0, 0, 2, 1.8, EYE)).toBeGreaterThan(depth(0) + 0.5);
  });

  it('扁树转了向、缩放了，跟着转、跟着变；节点自己带旋转缩放的（先躺着建模再扶正）结果一样', () => {
    // 东西宽 6 米、南北只有 1 米厚的一棵。
    const flat = boxNode(6, 4.5, 1);
    const at = (trees: ReturnType<typeof oneTree>, x: number, z: number) => coverDepth(trees, x, 0, z, 1.8, [EYE[0] + x, EYE[1], EYE[2] + z]);
    expect(at(oneTree(flat, 0, 0), 2.2, 1.6)).toBeGreaterThan(0.2);
    expect(at(oneTree(flat, 0, 0, Math.PI / 2), 2.2, 1.6)).toBe(0);
    expect(at(oneTree(flat, 0, 0, 0, 0.5), 2.2, 1.6)).toBe(0);
    // 同一棵树，建模时躺着、比例是十分之一：节点的旋转缩放把它扶正。包围盒按乘过旋转缩放以后量，所以和上面一样。
    const turned: NodeInfo = { ...flat, rs: [10, 0, 0, 0, 0, -10, 0, 10, 0] };
    for (const yaw of [0, 0.7, 2]) for (const k of [0.8, 1.2]) {
      const a = oneTree(flat, 3, -2, yaw, k), b = oneTree(turned, 3, -2, yaw, k);
      a.data.forEach((v, i) => expect(b.data[i]).toBeCloseTo(v, 4));
    }
    // 压扁成一片的节点（矩阵不可逆）跳过，不会出 NaN。
    expect(oneTree({ ...OAK, rs: [1, 0, 0, 0, 0, 0, 0, 0, 1] }, 0, 0).count).toBe(0);
    expect(oneTree({ ...OAK, rs: IDENTITY_RS }, 0, 0).count).toBe(1);
  });
});

describe('王座的残拱按方块算（四个角都在椭球外面）', () => {
  const ARCH = boxNode(5.2, 9, 3.4);
  const arch = (yaw = 0) => oneTree(ARCH, 0, 0, yaw, 1, 'env.throne_landmark', 'arch_ring_segment');
  /** 镜头对着 (x, z)，这个人被挡了几米。 */
  const at = (trees: ReturnType<typeof oneTree>, x: number, z: number) => coverDepth(trees, x, 0, z, 1.8, [EYE[0] + x, EYE[1], EYE[2] + z]);

  it('站在角后面和最远的地方、按椭球算会漏掉的，按方块算认得出；走出它的影子就不算', () => {
    const box = arch(), ellipsoid = oneTree(ARCH, 0, 0);
    for (const [x, z] of [[2.4, 1], [-2.4, 1], [2.2, 5], [0, 6]] as const) {
      expect(at(ellipsoid, x, z), `椭球 (${x}, ${z})`).toBeLessThan(COVER_DEPTH);
      expect(at(box, x, z), `方块 (${x}, ${z})`).toBeGreaterThan(COVER_DEPTH);
    }
    for (const [x, z] of [[3, 2], [-3, 2], [0, -2], [0, 8], [2.4, 8]] as const) expect(at(box, x, z), `(${x}, ${z})`).toBe(0);
  });

  it('深度算得准：正后方 2 米，视线穿过整个厚度（3.4 米 ÷ cos 俯角），再按空心打对折；转了 90 度就换成穿过宽的那一边；镜头正对着（和两面平行）时不出错', () => {
    const [, up, back] = EYE;
    // 四个高度各自的视线穿过 3.4 米厚：水平走 3.4 米，斜着就是 3.4 ×（斜边 ÷ 水平边）。
    const slant = (thick: number) => [0.1, 0.35, 0.6, 0.95].reduce((sum, part) => sum + (thick * Math.hypot(up - part * 1.8, back)) / -back, 0) / 4;
    expect(at(arch(), 0, 2)).toBeCloseTo(slant(3.4) * 0.5, 4);
    expect(at(arch(), 1.3, 2)).toBeCloseTo(slant(3.4) * 0.5, 4);
    expect(at(arch(Math.PI / 2), 0.4, 2.7)).toBeGreaterThan(at(arch(), 0.4, 2.7) + 0.5);
    for (const yaw of [0, Math.PI / 2, 0.8]) for (const x of [0, 0.5, 1.6]) for (const z of [0, 1, 2]) expect(Number.isFinite(at(arch(yaw), x, z))).toBe(true);
  });
});

it('镜头跟着的人，洞开几成：视线穿过不到 0.1 米不开，0.6 米（和“算挡住”同一条线）开满，中间平滑', () => {
  expect([0, 0.1].map(coverShare)).toEqual([0, 0]);
  expect(coverShare(0.35)).toBeCloseTo(0.5, 9);
  expect([COVER_DEPTH, 5].map(coverShare)).toEqual([1, 1]);
  for (let d = 0; d < 0.8; d += 0.02) expect(coverShare(d + 0.02)).toBeGreaterThanOrEqual(coverShare(d));
});

describe('哪些东西会淡化（规则表 FADE_RULES）', () => {
  it('四个套件各一行：古林的橡树、原野的桦树（金属度写 0）、废堡的霜松、王座的断拱（按方块判断）；每个节点都在规则表里登记过；别的一律不淡化', () => {
    expect(FADE_RULES.map(({ slot, nodes, shape, metallic }) => [slot, nodes, shape, metallic])).toEqual([
      ['env.forest_kit', ['oak_a', 'oak_b', 'oak_c'], undefined, undefined],
      ['env.plains_kit', ['birch_a', 'birch_b'], undefined, 0],
      ['env.ruins_kit', ['frostpine_a', 'frostpine_b'], undefined, undefined],
      ['env.throne_landmark', ['arch_ring_segment'], 'box', undefined],
    ]);
    for (const { slot, nodes } of FADE_RULES) for (const node of nodes) expect(ENV_NODES.some((def) => def.slot === slot && def.node === node), node).toBe(true);
    expect(fadeRule('env.cliff_kit')).toBeNull();
    for (const [slot, node] of [['env.forest_kit', 'mossrock_a'], ['env.forest_kit', 'bush_a'], ['env.ruins_kit', 'arch_a'], ['env.throne_landmark', 'throne'], ['env.plains_kit', 'oak_a']] as const) expect(isFadeNode(slot, node)).toBe(false);
  });

  it('四个套件都到货（按规格尺寸的假套件）：不加一行代码，桦树、霜松、断拱就都进了表；石头、废墟、王座不进', () => {
    const field = createHeightField(), obstacles = generateMap(20261214).obstacles;
    const ctx = { lookup: specLookup(), sample: field.sample, ring: groundRing };
    const batches = [...planObstacles(obstacles, ctx).batches, ...planLandmark(ctx).batches];
    const count = (names: RegExp) => batches.filter((b) => names.test(b.node)).reduce((sum, b) => sum + b.transforms.length / 16, 0);
    const trees = count(/^(oak|birch|frostpine)_/), arches = count(/^arch_ring_segment$/);
    expect(trees).toBeGreaterThan(150);
    expect(arches).toBeGreaterThan(0);
    expect(buildFadeOccluders(batches, ctx.lookup).count).toBe(trees + arches);
  });
});

it('耗时：28 个人 × 整张地图的树，一帧不到 1 毫秒（多跑几百帧取平均）', () => {
  const field = createHeightField(), obstacles = generateMap(20261214).obstacles;
  const ctx = { lookup: specLookup(), sample: field.sample, ring: groundRing };
  const batches = planObstacles(obstacles, ctx).batches;
  const trees = buildFadeOccluders(batches, ctx.lookup);
  // 人都站在树的北边（最费时的情况：粗筛排除不掉眼前这一棵）。
  const spots = obstacles.filter((o) => o.kind === 'tree').slice(0, 28).map((o) => ({ x: o.x, z: o.z + o.r + 1.2 }));
  expect(spots).toHaveLength(28);
  let covered = 0;
  const run = () => {
    covered = 0;
    for (const { x, z } of spots) if (isCovered(trees, x, 0, z, 1.8, [x + EYE[0], EYE[1], z + EYE[2]])) covered += 1;
  };
  for (let i = 0; i < 100; i += 1) run();
  const started = performance.now(), frames = 400;
  for (let i = 0; i < frames; i += 1) run();
  const each = (performance.now() - started) / frames;
  console.log(`[耗时] 28 个人 × ${trees.count} 棵树：每帧 ${each.toFixed(4)} 毫秒，其中 ${covered} 个被挡住`);
  expect(covered).toBeGreaterThan(14);
  expect(each).toBeLessThan(1);
});

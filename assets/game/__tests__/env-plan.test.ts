/**
 * 障碍 → 套件节点的规划（env-plan-obstacles.ts），用真实地图 + 按规格尺寸造的假套件：
 * 结果确定；缺一个节点只影响选中它的那些障碍；只到一个套件时只有那个环带换；接管的 + 占位的 = 全部障碍。
 */
import { describe, expect, it } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { checkInstanceTransforms } from '../env-fit.ts';
import { NO_KITS, obstacleYaw, pickObstacleRule, planObstacles, type ObstaclePlan, type PlanContext } from '../env-plan-obstacles.ts';
import { ENV_ENTITY_CAP, PROP_MAX_HEIGHT } from '../env-rules.ts';
import { createHeightField, groundRing, hash2 } from '../terrain-mesh.ts';
import { applyMatrix, SPEC_KITS, specLookup } from './env-fixtures.ts';

const field = createHeightField();
const context = (options?: Parameters<typeof specLookup>[0]): PlanContext => ({ lookup: specLookup(options), sample: field.sample, ring: groundRing });
const SEEDS = [20261214, 7, 777];

/** 每个被接管的障碍对应的（节点, 矩阵）。批次里的矩阵是按障碍表的先后排的。 */
function claimedRows(obstacles: readonly Obstacle[], plan: ObstaclePlan): Map<number, { node: string; matrix: number[] }> {
  const cursor = new Map<string, number>();
  const out = new Map<number, { node: string; matrix: number[] }>();
  obstacles.forEach((o, index) => {
    if (plan.claims.obstacles[index] !== 1) return;
    const rule = pickObstacleRule(o, groundRing(o.x, o.z))!;
    const batch = plan.batches.find((b) => b.slot === rule.slot && b.node === rule.node)!;
    const at = cursor.get(rule.node) ?? 0;
    cursor.set(rule.node, at + 1);
    out.set(index, { node: rule.node, matrix: [...batch.transforms.subarray(at * 16, at * 16 + 16)] });
  });
  return out;
}

describe('障碍换成套件节点的规划', () => {
  it('一个套件都没到货：没有批次，接管表全是 0（全部障碍照旧由占位画）', () => {
    const obstacles = generateMap(SEEDS[0]!).obstacles;
    const plan = planObstacles(obstacles, { lookup: NO_KITS, sample: field.sample, ring: groundRing });
    expect(plan.batches).toEqual([]);
    expect(plan.claims.obstacles).toHaveLength(obstacles.length);
    expect(plan.claims.obstacles.every((v) => v === 0)).toBe(true);
    // 账上记着“选中了哪个节点、但它没到货”：树和石头每一个都记了一笔。
    expect(plan.reports.reduce((n, r) => n + r.missing, 0)).toBe(obstacles.filter((o) => o.kind !== 'ruin').length);
    expect(plan.reports.every((r) => r.placed === 0)).toBe(true);
  });

  it('三个环带的套件全到货（规格尺寸）：所有的树和石头都由模型画，废墟照旧是占位；同一张地图每次结果一样；批次数不超过实体上限', () => {
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const plan = planObstacles(obstacles, context());
      const again = planObstacles(obstacles, context());
      expect(again.batches.map((b) => [b.slot, b.node, b.castShadow, [...b.transforms]])).toEqual(plan.batches.map((b) => [b.slot, b.node, b.castShadow, [...b.transforms]]));
      expect([...again.claims.obstacles]).toEqual([...plan.claims.obstacles]);
      obstacles.forEach((o, i) => expect(plan.claims.obstacles[i]).toBe(o.kind === 'ruin' ? 0 : 1));
      // 接管的个数 = 各批次的矩阵个数之和 = 账上“摆了几处”之和。
      const claimed = plan.claims.obstacles.reduce((n, v) => n + v, 0);
      expect(plan.batches.reduce((n, b) => n + b.transforms.length / 16, 0)).toBe(claimed);
      expect(plan.reports.reduce((n, r) => n + r.placed, 0)).toBe(claimed);
      expect(plan.reports.every((r) => r.missing + r.tooTall + r.badOrigin + r.degenerate === 0)).toBe(true);
      // 一种节点一批：12 种（橡树 3、苔石 2、桦树 2、石冢 1、霜松 2、碎石堆 2）。
      expect(plan.batches.map((b) => b.node)).toEqual(['oak_a', 'oak_b', 'oak_c', 'mossrock_a', 'mossrock_b', 'birch_a', 'birch_b', 'cairn_a', 'frostpine_a', 'frostpine_b', 'rubble_a', 'rubble_b']);
      expect(plan.batches.length).toBeLessThanOrEqual(ENV_ENTITY_CAP);
      for (const batch of plan.batches) {
        expect(batch.castShadow).toBe(true);
        expect(batch.transforms.length).toBeGreaterThan(0);
        expect(checkInstanceTransforms(batch.transforms)).toBeNull();
      }
    }
  });

  it('每一处：树的原点在障碍圆心上、转向和占位模型一样；模型的最高点不超过脚下地面 5 米', () => {
    const obstacles = generateMap(SEEDS[0]!).obstacles;
    const plan = planObstacles(obstacles, context());
    const rows = claimedRows(obstacles, plan);
    expect(rows.size).toBe(obstacles.filter((o) => o.kind !== 'ruin').length);
    for (const [index, row] of rows) {
      const o = obstacles[index]!;
      const m = row.matrix;
      // 缩放倍数 = 第二列（竖轴）的长度；竖轴没有被转歪。
      const k = Math.hypot(m[4]!, m[5]!, m[6]!);
      expect(m[5]).toBeCloseTo(k, 5);
      if (o.kind === 'tree') {
        const [x, , z] = applyMatrix(m, [0, 0, 0]);
        expect([x, z]).toEqual([expect.closeTo(o.x, 3), expect.closeTo(o.z, 3)]);
        // 模型的 +Z 朝向 = 占位树的转向（同一个随机数）。
        expect(Math.atan2(m[8]!, m[10]!)).toBeCloseTo(((obstacleYaw(o) + Math.PI) % (Math.PI * 2)) - Math.PI, 4);
        expect(obstacleYaw(o)).toBe(hash2(Math.round(o.x * 7), Math.round(o.z * 7)) * Math.PI * 2);
      }
      // 假节点的原点都在底部中心：矩阵的平移高度就是模型最低点。它不高于障碍圆心处的地面，最高点不超过圆心地面 + 5。
      const rule = pickObstacleRule(o, groundRing(o.x, o.z))!;
      const height = SPEC_KITS[`${rule.slot}|${rule.node}`]!.max[1];
      expect(m[13]!).toBeLessThanOrEqual(field.sample(o.x, o.z) + 1e-4);
      expect(m[13]! + height * k).toBeLessThanOrEqual(field.sample(o.x, o.z) + PROP_MAX_HEIGHT + 1e-4);
      // 也没有埋得太深：最低点离圆心地面不到 1 米（斜坡上取的是占地圆周的最低点，石头另埋 0.1 米）。
      expect(m[13]!).toBeGreaterThan(field.sample(o.x, o.z) - 1);
    }
  });

  it('文件里缺 oak_b：只有选中 oak_b 的那些树退回占位；其余每个障碍的款式和矩阵跟全到货时逐个相同（不重抽）', () => {
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const full = planObstacles(obstacles, context());
      const partial = planObstacles(obstacles, context({ without: ['oak_b'] }));
      const fullRows = claimedRows(obstacles, full), partialRows = claimedRows(obstacles, partial);
      let lost = 0;
      obstacles.forEach((o, index) => {
        const rule = pickObstacleRule(o, groundRing(o.x, o.z));
        if (rule?.node === 'oak_b') {
          lost += 1;
          expect(partial.claims.obstacles[index]).toBe(0);
          expect(full.claims.obstacles[index]).toBe(1);
        } else {
          expect(partial.claims.obstacles[index]).toBe(full.claims.obstacles[index]);
          expect(partialRows.get(index)).toEqual(fullRows.get(index));
        }
      });
      // 外环的树大约三分之一是 oak_b。
      expect(lost).toBeGreaterThan(10);
      expect(partial.batches.some((b) => b.node === 'oak_b')).toBe(false);
      expect(partial.reports.find((r) => r.node === 'oak_b')).toMatchObject({ placed: 0, missing: lost });
      expect(partial.reports.filter((r) => r.node !== 'oak_b').every((r) => r.missing === 0)).toBe(true);
    }
  });

  it('只到了古林套件：只有外环的树和石头被接管；中环、内环和所有废墟都是占位', () => {
    const obstacles = generateMap(SEEDS[0]!).obstacles;
    const plan = planObstacles(obstacles, context({ only: ['env.forest_kit'] }));
    let outer = 0;
    obstacles.forEach((o, index) => {
      const ring = groundRing(o.x, o.z);
      const expected = o.kind !== 'ruin' && ring === 0 ? 1 : 0;
      expect(plan.claims.obstacles[index]).toBe(expected);
      outer += expected;
    });
    expect(outer).toBeGreaterThan(100);
    expect(plan.batches.every((b) => b.slot === 'env.forest_kit')).toBe(true);
    expect(plan.batches.map((b) => b.node)).toEqual(['oak_a', 'oak_b', 'oak_c', 'mossrock_a', 'mossrock_b']);
  });

  it('选款：每个环带的每一款都有障碍选到；同一个障碍永远选同一款；废墟不选；中环的石头全是石冢（立石关着）', () => {
    const obstacles = generateMap(SEEDS[1]!).obstacles;
    const counts = new Map<string, number>();
    for (const o of obstacles) {
      const rule = pickObstacleRule(o, groundRing(o.x, o.z));
      if (o.kind === 'ruin') {
        expect(rule).toBeNull();
        continue;
      }
      expect(rule).not.toBeNull();
      expect(pickObstacleRule(o, groundRing(o.x, o.z))).toBe(rule);
      counts.set(rule!.node, (counts.get(rule!.node) ?? 0) + 1);
      if (o.kind === 'rock' && groundRing(o.x, o.z) === 1) expect(rule!.node).toBe('cairn_a');
    }
    expect([...counts.keys()].sort()).toEqual(['birch_a', 'birch_b', 'cairn_a', 'frostpine_a', 'frostpine_b', 'mossrock_a', 'mossrock_b', 'oak_a', 'oak_b', 'oak_c', 'rubble_a', 'rubble_b']);
    // 候选之间大致均匀：橡树三款里最少的也有最多的三分之一。
    const oaks = ['oak_a', 'oak_b', 'oak_c'].map((n) => counts.get(n)!);
    expect(Math.min(...oaks)).toBeGreaterThan(Math.max(...oaks) / 3);
    // 王座场地（环带 3，那里其实没有障碍）按内环算。
    expect(pickObstacleRule({ kind: 'tree', x: 1, z: 2, r: 0.7, variant: 0 }, 3)?.slot).toBe('env.ruins_kit');
  });
});

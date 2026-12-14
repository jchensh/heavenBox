import { describe, expect, it } from 'vitest';
import { FIGHTER_RADIUS, MAP_RADIUS, OBSTACLE_COUNTS, SPAWN_RADIUS_FRACTION, TERRAIN_MAX_HEIGHT } from '../config.ts';
import { BOSS_ARENA_RADIUS, generateMap, OBSTACLE_MIN_GAP, SPAWN_CLEAR_RADIUS, terrainHeight } from '../map.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { FighterInput } from '../types.ts';

describe('地形高度', () => {
  it('在 0 ～ 最大高度之间，中心和出生点附近是平的', () => {
    let max = 0;
    for (let x = -MAP_RADIUS; x <= MAP_RADIUS; x += 7) {
      for (let z = -MAP_RADIUS; z <= MAP_RADIUS; z += 7) {
        const h = terrainHeight(x, z);
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThanOrEqual(TERRAIN_MAX_HEIGHT);
        if (h > max) max = h;
      }
    }
    // 确实有起伏，不是一块平板。
    expect(max).toBeGreaterThan(TERRAIN_MAX_HEIGHT * 0.5);
    expect(terrainHeight(0, 0)).toBe(0);
    expect(terrainHeight(10, -12)).toBe(0);
    const r = MAP_RADIUS * SPAWN_RADIUS_FRACTION;
    for (const [x, z] of [[0, r], [r, 0], [0, -r], [-r, 0]] as const) {
      expect(terrainHeight(x, z)).toBeCloseTo(0, 6);
      expect(terrainHeight(x + 8, z - 6)).toBeCloseTo(0, 6);
    }
  });

  it('坡度平缓（相邻 1 米高度差很小）', () => {
    for (let x = -280; x <= 280; x += 13) {
      for (let z = -280; z <= 280; z += 13) {
        expect(Math.abs(terrainHeight(x + 1, z) - terrainHeight(x, z))).toBeLessThan(0.6);
      }
    }
  });
});

describe('地图生成', () => {
  const map = generateMap(5);

  it('同一个种子生成同一张图，不同种子不同', () => {
    expect(generateMap(5)).toEqual(map);
    expect(generateMap(6).obstacles[0]).not.toEqual(map.obstacles[0]);
  });

  it('4 个出生点在北/东/南/西的地图边缘', () => {
    const r = MAP_RADIUS * SPAWN_RADIUS_FRACTION;
    expect(map.spawnPoints.length).toBe(4);
    const expected = [[0, r], [r, 0], [0, -r], [-r, 0]] as const;
    map.spawnPoints.forEach((sp, i) => {
      expect(sp.x).toBeCloseTo(expected[i]![0], 6);
      expect(sp.z).toBeCloseTo(expected[i]![1], 6);
    });
  });

  it('障碍物数量基本够数、互不重叠、避开出生点和首领场地、都在地图内', () => {
    const total = OBSTACLE_COUNTS.tree + OBSTACLE_COUNTS.rock + OBSTACLE_COUNTS.ruin;
    expect(map.obstacles.length).toBeGreaterThanOrEqual(total * 0.95);
    expect(map.obstacles.length).toBeLessThanOrEqual(total);
    for (let i = 0; i < map.obstacles.length; i++) {
      const a = map.obstacles[i]!;
      expect(a.r).toBeGreaterThan(0);
      expect(a.variant).toBeGreaterThanOrEqual(0);
      expect(a.variant).toBeLessThan(1);
      const dc = Math.hypot(a.x, a.z);
      expect(dc + a.r).toBeLessThanOrEqual(MAP_RADIUS);
      expect(dc - a.r).toBeGreaterThanOrEqual(BOSS_ARENA_RADIUS);
      for (const sp of map.spawnPoints) {
        expect(Math.hypot(a.x - sp.x, a.z - sp.z) - a.r).toBeGreaterThanOrEqual(SPAWN_CLEAR_RADIUS);
      }
      for (let j = i + 1; j < map.obstacles.length; j++) {
        const b = map.obstacles[j]!;
        // 两个障碍物之间留的缝够一个人（直径 1 米）走过去。
        expect(Math.hypot(a.x - b.x, a.z - b.z) - a.r - b.r).toBeGreaterThanOrEqual(OBSTACLE_MIN_GAP - 1e-9);
      }
    }
    expect(OBSTACLE_MIN_GAP).toBeGreaterThan(FIGHTER_RADIUS * 2);
  });
});

describe('移动与碰撞', () => {
  it('输入长度超过 1 会被截断：1 秒最多走“移速”那么远', () => {
    const state = createMatch({ seed: 5, humanCount: 8 });
    for (const m of state.monsters) m.alive = false;
    const f = state.fighters[0]!;
    f.x = 0;
    f.z = 0;
    const input: FighterInput = { moveX: 30, moveZ: 40, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
    for (let i = 0; i < 60; i++) stepMatch(state, [input]);
    expect(Math.hypot(f.x, f.z)).toBeCloseTo(7, 5);
    expect(f.moveSpeed).toBeCloseTo(7, 5);
    expect(f.x / f.z).toBeCloseTo(0.75, 5);
    // 面向 = 移动方向：前方向量 = (sin yaw, cos yaw)。
    expect(Math.sin(f.yaw)).toBeCloseTo(0.6, 5);
    expect(Math.cos(f.yaw)).toBeCloseTo(0.8, 5);
  });

  it('走不进障碍物，但会贴着边滑过去', () => {
    const state = createMatch({ seed: 5, humanCount: 8 });
    for (const m of state.monsters) m.alive = false;
    const f = state.fighters[0]!;
    const o = state.map.obstacles.find((ob) => ob.kind === 'ruin')!;
    // 从障碍物左边稍微偏一点的位置一直往右走。
    f.x = o.x - o.r - 3;
    f.z = o.z + 0.3;
    const input: FighterInput = { moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
    for (let i = 0; i < 60 * 4; i++) {
      stepMatch(state, [input]);
      for (const ob of state.map.obstacles) {
        expect(Math.hypot(f.x - ob.x, f.z - ob.z)).toBeGreaterThanOrEqual(ob.r + FIGHTER_RADIUS - 1e-6);
      }
    }
    // 4 秒后已经绕到障碍物右边去了。
    expect(f.x).toBeGreaterThan(o.x);
  });

  it('走不出地图', () => {
    const state = createMatch({ seed: 5, humanCount: 8 });
    for (const m of state.monsters) m.alive = false;
    const f = state.fighters[0]!;
    const out: FighterInput = { moveX: f.x, moveZ: f.z, dash: true, whirlwind: false, interact: false, lootChoice: 'none' };
    for (let i = 0; i < 60 * 8 && f.alive; i++) {
      stepMatch(state, [out]);
      expect(Math.hypot(f.x, f.z)).toBeLessThanOrEqual(MAP_RADIUS - FIGHTER_RADIUS + 1e-6);
    }
    expect(Math.hypot(f.x, f.z)).toBeGreaterThan(MAP_RADIUS - 2);
  });

  it('两个人不会重叠站在一起', () => {
    const state = createMatch({ seed: 5, humanCount: 8 });
    for (const m of state.monsters) m.alive = false;
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    a.x = 10;
    a.z = 0;
    b.x = 10.2;
    b.z = 0;
    stepMatch(state, []);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(FIGHTER_RADIUS * 2 - 1e-6);
  });

  it('坏输入（NaN / 无穷大）不会污染状态', () => {
    const state = createMatch({ seed: 5, humanCount: 8 });
    const f = state.fighters[0]!;
    const x = f.x;
    stepMatch(state, [{ moveX: NaN, moveZ: Infinity, dash: false, whirlwind: false, interact: false, lootChoice: 'none' }]);
    expect(f.x).toBe(x);
    expect(Number.isFinite(f.z)).toBe(true);
  });
});

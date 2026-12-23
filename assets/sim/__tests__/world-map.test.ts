/** 游戏用的地图（world-map.ts）：旧地图那几条（map.test.ts 的“地图生成”）照样成立，再加上“不堵路、不进水、废墟不陷进坡里”。 */
import { describe, expect, it } from 'vitest';
import { MAP_RADIUS, OBSTACLE_COUNTS, WORLD } from '../config.ts';
import { generateMap, OBSTACLE_MIN_GAP, SPAWN_CLEAR_RADIUS } from '../map.ts';
import { createMatch } from '../match.ts';
import { generateWorldMap, unevenness } from '../world-map.ts';
import { polar, worldTerrain } from '../world-terrain.ts';
import { scorchedAt, worldRing } from '../world-zones.ts';

const world = worldTerrain();
const SEEDS = [1, 5, 7, 42, 99, 20261214, 20261221];

describe('世界地图', () => {
  it('真的对局用的就是它；同一个种子同一张图，不同种子不同；出生点和旧地图在同样的地方', () => {
    const map = generateWorldMap(5);
    expect(createMatch({ seed: 5 }).map).toEqual(map);
    expect(generateWorldMap(5)).toEqual(map);
    expect(generateWorldMap(6).obstacles[0]).not.toEqual(map.obstacles[0]);
    generateMap(5).spawnPoints.forEach((s, i) => {
      expect(map.spawnPoints[i]!.x).toBeCloseTo(s.x, 9);
      expect(map.spawnPoints[i]!.z).toBeCloseTo(s.z, 9);
    });
  });

  it.each(SEEDS)('种子 %i：障碍数量够、互不重叠、避开出生点、都在地图内；不堵路和桥、不进水、离岩坎留得下人；王座平顶上什么都不长', (seed) => {
    const { obstacles, spawnPoints } = generateWorldMap(seed);
    const total = OBSTACLE_COUNTS.tree + OBSTACLE_COUNTS.rock + OBSTACLE_COUNTS.ruin;
    expect(obstacles.length).toBeGreaterThanOrEqual(total * 0.95);
    expect(obstacles.length).toBeLessThanOrEqual(total);
    expect(obstacles.filter((o) => o.kind === 'ruin').length).toBeGreaterThanOrEqual(OBSTACLE_COUNTS.ruin - 1);
    obstacles.forEach((a, i) => {
      const r = Math.hypot(a.x, a.z);
      expect(r + a.r).toBeLessThanOrEqual(MAP_RADIUS);
      expect(r - a.r).toBeGreaterThanOrEqual(WORLD.summitRadius);
      expect(world.waterDistance(a.x, a.z)).toBeGreaterThan(a.r);
      expect(world.blockedDistance(a.x, a.z) - a.r).toBeGreaterThanOrEqual(WORLD.obstacleWaterGap);
      expect(world.roadDistance(a.x, a.z) - a.r).toBeGreaterThanOrEqual(WORLD.road.halfWidth);
      for (const s of spawnPoints) expect(Math.hypot(a.x - s.x, a.z - s.z) - a.r).toBeGreaterThanOrEqual(SPAWN_CLEAR_RADIUS);
      for (const b of obstacles.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.z - b.z) - a.r - b.r).toBeGreaterThanOrEqual(OBSTACLE_MIN_GAP - 1e-9);
      if (a.kind === 'tree') expect(scorchedAt(a.x, a.z)).toBeLessThanOrEqual(0.15);
      // 废墟脚下高低差不到 1.1 米：不会一头陷进坡里、一头悬空。
      if (a.kind === 'ruin') expect(unevenness(a.x, a.z, a.r)).toBeLessThanOrEqual(1.1);
    });
  });

  it('显眼的几处固定有一处大废墟当地标；古林的树最多', () => {
    for (const seed of SEEDS) {
      const { obstacles } = generateWorldMap(seed);
      const missing = WORLD.ruinSites.filter((site) => !obstacles.some((o) => o.kind === 'ruin' && Math.hypot(o.x - polar(site).x, o.z - polar(site).z) < 16));
      expect(missing.length, `种子 ${seed}`).toBeLessThanOrEqual(1);
      const trees = [0, 0, 0, 0];
      for (const o of obstacles) if (o.kind === 'tree') trees[worldRing(o.x, o.z)]! += 1;
      expect(trees[0]).toBeGreaterThan(trees[1]!);
      expect(trees[1]).toBeGreaterThan(10);
      expect(trees[2]).toBeGreaterThan(5);
    }
  });

  it('山顶给古龙留够地方（翼展约 17 米，下一代从 17 米高、背后 15 米处飞下来）：落点四周 40 米是平的，树石、废墟、岩坎都在 40 米以外', () => {
    const top = world.height(0, 0);
    for (let a = 0; a < 360; a += 5) for (let r = 0; r <= 40; r += 2) {
      const x = Math.sin((a * Math.PI) / 180) * r, z = Math.cos((a * Math.PI) / 180) * r;
      expect(Math.abs(world.height(x, z) - top)).toBeLessThan(1e-3);
      expect(world.blockedDistance(x, z)).toBeGreaterThan(5);
    }
    for (let seed = 1; seed <= 40; seed += 1) for (const o of generateWorldMap(seed).obstacles) expect(Math.hypot(o.x, o.z) - o.r).toBeGreaterThan(40);
  });
});

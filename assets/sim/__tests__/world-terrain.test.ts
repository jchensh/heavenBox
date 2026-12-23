/**
 * 世界地形（world-terrain.ts）：山高水低、坡走得上去、河往低处流、桥架在该架的地方。
 * 旧地形的几条要求（出生点和首领场地是平的、坡度平缓）在 map.test.ts，这里按同样的标准要求新地形；旧的那句“中心高度是 0”换成“中心是全图最高的平顶”。
 */
import { describe, expect, it } from 'vitest';
import { MAP_RADIUS, SHOWDOWN, SPAWN_RADIUS_FRACTION, WORLD } from '../config.ts';
import { BOSS_ARENA_RADIUS } from '../map.ts';
import { polar, SUMMIT_HEIGHT, worldTerrain } from '../world-terrain.ts';
import { scorchedAt, screeAt, wetlandAt, worldRing } from '../world-zones.ts';

const world = worldTerrain();
/** 半径 r 的一圈上每 3 度取一个高度。 */
const circle = (r: number): number[] => Array.from({ length: 120 }, (_, i) => world.height(Math.sin((i * Math.PI) / 60) * r, Math.cos((i * Math.PI) / 60) * r));
const mean = (a: readonly number[]) => a.reduce((x, y) => x + y, 0) / a.length;

describe('世界地形：高低', () => {
  it('王座在全图最高的平顶上：首领场地连同外面那圈断拱脚下高度完全一样，别处都不比它高', () => {
    for (const r of [0, 10, 20, BOSS_ARENA_RADIUS, 38, 41]) for (const h of circle(r)) expect(h).toBeCloseTo(SUMMIT_HEIGHT, 3);
    let highest = 0;
    for (let x = -MAP_RADIUS; x <= MAP_RADIUS; x += 3) for (let z = -MAP_RADIUS; z <= MAP_RADIUS; z += 3) if (Math.hypot(x, z) < MAP_RADIUS && Math.hypot(x, z) > 46) highest = Math.max(highest, world.height(x, z));
    expect(highest).toBeLessThan(SUMMIT_HEIGHT + 0.5);
  });

  it('越往外越低：三级台地一级比一级低，边缘的低地比王座低 25 米以上', () => {
    const levels = [0, 100, 190, 285].map((r) => mean(circle(r)));
    for (let i = 1; i < levels.length; i += 1) expect(levels[i]!, `第 ${i} 级`).toBeLessThan(levels[i - 1]! - 5);
    expect(levels[0]! - levels[3]!).toBeGreaterThan(25);
  });

  it('不是一个均匀的圆锥：同样离中心那么远，不同方向的高低差得多（山脊、谷地、丘）', () => {
    for (const r of [110, 150, 190, 230]) {
      const h = circle(r);
      expect(Math.max(...h) - Math.min(...h), `离中心 ${r} 米`).toBeGreaterThan(6);
    }
  });

  it('坡走得上去：离开岩坎、河岸（水边 5 米）和桥头，任何方向走 1 米高低不超过 0.6 米（和旧地形同一条要求）', () => {
    for (let x = -285; x <= 285; x += 4) for (let z = -285; z <= 285; z += 4) {
      if (Math.hypot(x, z) > 292 || world.blockedDistance(x, z) < 4 || world.waterDistance(x, z) < 5) continue;
      if (world.crossings.some((c) => Math.hypot(x - c.x, z - c.z) < c.half + 8)) continue;
      expect(Math.abs(world.height(x + 1, z) - world.height(x, z)), `(${x}, ${z}) 往 x`).toBeLessThan(0.6);
      expect(Math.abs(world.height(x, z + 1) - world.height(x, z)), `(${x}, ${z}) 往 z`).toBeLessThan(0.6);
    }
  });

  it('4 个出生点附近是平的，而且开阔：12 米以内高低差不到 0.4 米，30 米以内没有深水和岩坎', () => {
    for (let i = 0; i < 4; i += 1) {
      const s = polar([i * 90, MAP_RADIUS * SPAWN_RADIUS_FRACTION]);
      for (let a = 0; a < 12; a += 1) expect(Math.abs(world.height(s.x + Math.sin(a) * 12, s.z + Math.cos(a) * 12) - world.height(s.x, s.z))).toBeLessThan(0.4);
      expect(world.blockedDistance(s.x, s.z)).toBeGreaterThan(30);
    }
  });

  it('岩坎：二十段以上，每段坎顶都比坎脚高 1.5 米以上；路从缺口过，不会撞上去', () => {
    expect(world.ledges.length).toBeGreaterThan(20);
    for (const ledge of world.ledges) {
      const p = ledge.points[Math.floor(ledge.points.length / 2)]!;
      expect(world.height(p.x + p.upX * 3, p.z + p.upZ * 3) - world.height(p.x - p.upX * 3, p.z - p.upZ * 3)).toBeGreaterThan(1.5);
    }
    for (const road of world.roads) for (const p of road) if (Math.hypot(p.x, p.z) < MAP_RADIUS) expect(world.blockedDistance(p.x, p.z), `路 (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`).toBeGreaterThan(1.5);
  });
});

describe('世界地形：水', () => {
  it('河往低处流：水面从泉眼到出口只降不升，全程降 15 米以上', () => {
    expect(world.rivers).toHaveLength(WORLD.rivers.length);
    for (const river of world.rivers) {
      for (let i = 1; i < river.points.length; i += 1) expect(river.points[i]!.level, river.name).toBeLessThanOrEqual(river.points[i - 1]!.level + 1e-6);
      expect(river.points[0]!.level - river.points.at(-1)!.level, river.name).toBeGreaterThan(15);
    }
  });

  it('水装在河床里：深水处河床比水面低 1 米以上；岸边 7 米的地面不比水面低（水不会悬在半空）', () => {
    for (const river of world.rivers) {
      river.points.forEach((p, i) => {
        if (Math.hypot(p.x, p.z) > MAP_RADIUS - 4) return;
        if (p.deep > 2.5 && world.crossings.every((c) => Math.hypot(c.x - p.x, c.z - p.z) > c.half + 5)) expect(world.waterLevel(p.x, p.z) - world.height(p.x, p.z), `${river.name} 第 ${i} 点`).toBeGreaterThan(1);
      });
    }
    let checked = 0;
    for (let x = -290; x <= 290; x += 3) for (let z = -290; z <= 290; z += 3) {
      const d = world.waterDistance(x, z);
      if (Math.hypot(x, z) > 290 || d < 6 || d > 8 || world.roadDistance(x, z) < 16) continue;
      // 两片水中间（河口、湖口）离哪片水近说不准，水面高度会跳：不算。
      const near = [[4, 0], [-4, 0], [0, 4], [0, -4]].map(([dx, dz]) => world.waterLevel(x + dx!, z + dz!));
      if (Math.max(...near) - Math.min(...near) > 1) continue;
      checked += 1;
      expect(world.height(x, z) - world.waterLevel(x, z), `(${x}, ${z})`).toBeGreaterThan(0);
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('离中心 75 米以内没有水：缩圈后期和王冠决战不受影响', () => {
    for (let r = 0; r <= 75; r += 3) for (let a = 0; a < 90; a += 1) expect(world.waterDistance(Math.sin(a) * r, Math.cos(a) * r)).toBeGreaterThan(0);
    expect(SHOWDOWN.arenaRadius).toBeLessThan(75);
  });

  it('桥架在路真正要过河的地方：四座，都在路上；桥面正中走得过去，两头落在岸上；每条深河另外还有浅滩', () => {
    const bridges = world.crossings.filter((c) => c.kind === 'bridge'), fords = world.crossings.filter((c) => c.kind === 'ford');
    expect([bridges.length, fords.length]).toEqual([4, WORLD.fords.length]);
    for (const c of bridges) {
      expect(world.roadDistance(c.x, c.z)).toBeLessThan(2);
      for (let along = -c.half; along <= c.half; along += 0.5) expect(world.blockedDistance(c.x + c.dx * along, c.z + c.dz * along)).toBeGreaterThan(2);
      // 桥两边（桥面以外）真的是过不去的深水。
      expect(world.blockedDistance(c.x + c.dz * 5, c.z - c.dx * 5)).toBeLessThan(0);
      for (const side of [-1, 1]) expect(world.waterDistance(c.x + c.dx * c.half * side, c.z + c.dz * c.half * side)).toBeGreaterThan(1);
      // 桥面在水面以上，一个人划船过得去；两头不是台阶。
      expect(Math.min(...c.ends) - c.level).toBeGreaterThan(1.5);
      expect(Math.abs(c.ends[0] - c.ends[1])).toBeLessThan(1.5);
    }
    for (const c of fords) for (let along = -c.half; along <= c.half; along += 0.5) {
      const x = c.x + c.dx * along, z = c.z + c.dz * along;
      expect(world.blockedDistance(x, z)).toBeGreaterThanOrEqual(-1e-6);
      expect(world.waterLevel(x, z) - world.height(x, z), '蹚水不过膝').toBeLessThan(0.6);
    }
  });
});

describe('世界地形：地貌', () => {
  it('四个大环带都在，边是弯的；焦土、湿地、碎石坡各有一片', () => {
    const rings = [0, 0, 0, 0];
    let burnt = 0, wet = 0, scree = 0, total = 0;
    for (let x = -298; x <= 298; x += 6) for (let z = -298; z <= 298; z += 6) {
      if (Math.hypot(x, z) > MAP_RADIUS) continue;
      total += 1;
      rings[worldRing(x, z)]! += 1;
      if (scorchedAt(x, z) > 0.5) burnt += 1;
      if (wetlandAt(x, z) > 0.5) wet += 1;
      if (screeAt(x, z) > 0.5) scree += 1;
    }
    for (const n of rings) expect(n).toBeGreaterThan(50);
    for (const n of [burnt, wet, scree]) expect(n / total).toBeGreaterThan(0.01);
    expect(worldRing(0, 0)).toBe(3);
  });
});

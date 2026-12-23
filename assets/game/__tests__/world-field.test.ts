/** 世界地形的画面这一头（纯计算）：人踩在哪一层、桥、水面网格、岩坎、地面小件。规则那一头在 sim/__tests__/world-*.test.ts。 */
import { describe, expect, it } from 'vitest';
import { BOSS_ARENA_RADIUS, worldTerrain } from '../../sim/index.ts';
import { FIGHTER_RADIUS, MAP_RADIUS, WORLD } from '../../sim/config.ts';
import { generateWorldMap } from '../../sim/world-map.ts';
import { buildCrossingsKit, RAIL } from '../bridge-kit.ts';
import { buildEmberScarKit } from '../ember-scar.ts';
import { drawDecor } from '../ground-decor.ts';
import { buildLedgeKit } from '../ledge-kit.ts';
import type { MeshKit } from '../mesh-kit.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { buildWaterMesh } from '../water-view.ts';
import { planWorldDecor } from '../world-decor.ts';
import { createWorldField, deckHeight, worldBridges } from '../world-field.ts';

const world = worldTerrain();
const field = createWorldField();
const vertices = (kit: MeshKit) => Array.from({ length: kit.vertexCount }, (_, i) => [kit.positions[i * 3]!, kit.positions[i * 3 + 1]!, kit.positions[i * 3 + 2]!] as const);

describe('人踩的那一层', () => {
  it('首领场地一丝不差地平：古龙、王座、断拱都站得稳', () => {
    const middle = field.sample(0, 0);
    for (let x = -BOSS_ARENA_RADIUS; x <= BOSS_ARENA_RADIUS; x += 1.7) for (let z = -BOSS_ARENA_RADIUS; z <= BOSS_ARENA_RADIUS; z += 1.7) {
      if (Math.hypot(x, z) <= BOSS_ARENA_RADIUS) expect(field.sample(x, z)).toBeCloseTo(middle, 4);
    }
  });

  it('上桥下桥不会跳一下：桥头里外 0.3 米，左中右三处高低都差不到 10 厘米；桥中间高出水面两米上下', () => {
    expect(worldBridges()).toHaveLength(4);
    for (const b of worldBridges()) {
      const at = (along: number, side: number) => field.sample(b.x + b.dx * along + b.dz * side, b.z + b.dz * along - b.dx * side);
      for (const end of [-1, 1]) for (const side of [-2, 0, 2]) {
        expect(Math.abs(at(end * (b.half - 0.3), side) - at(end * (b.half + 0.3), side)), `桥 (${b.x.toFixed(0)}, ${b.z.toFixed(0)})`).toBeLessThan(0.1);
      }
      // 沿着桥中线一路走过去也没有台阶，桥两头再往外 6 米也一样。
      for (let along = -b.half - 6; along < b.half + 6; along += 0.5) expect(Math.abs(at(along + 0.5, 0) - at(along, 0))).toBeLessThan(0.4);
      const clear = deckHeight(b, b.x, b.z)! - field.waterLevel(b.x, b.z);
      expect(clear).toBeGreaterThan(1.8);
      expect(clear).toBeLessThan(3.2);
      // 桥底下露出来的还是河床：铺地面贴花、摆东西用的那一层不会跑到桥面上。
      expect(field.ground.sample(b.x, b.z)).toBeLessThan(field.waterLevel(b.x, b.z) - 0.5);
    }
  });

  it('走得进去的浅水最深到大腿：99.5% 的地方不到 0.8 米（瀑布口水面本身是斜的，除外的就是那几处）；浅滩正中不到膝盖', () => {
    let wet = 0, deep = 0;
    for (let x = -298; x <= 298; x += 2) for (let z = -298; z <= 298; z += 2) {
      if (Math.hypot(x, z) > 298 || world.waterDistance(x, z) >= 0 || world.blockedDistance(x, z) < FIGHTER_RADIUS) continue;
      wet += 1;
      if (field.waterLevel(x, z) - field.sample(x, z) > 0.8) deep += 1;
    }
    expect(wet).toBeGreaterThan(800);
    expect(deep / wet).toBeLessThan(0.005);
    for (const c of world.crossings) if (c.kind === 'ford') expect(field.waterLevel(c.x, c.z) - field.sample(c.x, c.z)).toBeLessThan(0.5);
  });

  it('风暴的压暗、圈线贴着的那一层：永远不低于看得见的地面和水面，最多预抬 0.9 米', () => {
    for (let x = -296; x <= 296; x += 7.3) for (let z = -296; z <= 296; z += 7.3) {
      if (Math.hypot(x, z) > 296) continue;
      const over = field.cover.sample(x, z) - field.seen(x, z);
      expect(over).toBeGreaterThanOrEqual(0);
      expect(over).toBeLessThanOrEqual(0.9 + 1e-6);
      if (world.waterDistance(x, z) < 0) expect(field.seen(x, z)).toBeGreaterThanOrEqual(field.waterLevel(x, z));
    }
  });

  it('旧的平地地形还在、没有变：不带参数的高度场是另一份（金样测试靠它）', () => {
    const old = createHeightField();
    expect(old.sample(0, 0)).not.toBeCloseTo(field.sample(0, 0), 1);
    expect(old.sample(120, -40)).not.toBeCloseTo(field.sample(120, -40), 1);
  });
});

describe('水面网格', () => {
  const mesh = buildWaterMesh(field);
  const points = Array.from({ length: mesh.position.length / 3 }, (_, i) => ({
    x: mesh.position[i * 3]!, y: mesh.position[i * 3 + 1]!, z: mesh.position[i * 3 + 2]!,
    depth: mesh.color[i * 4]! * 3, shore: mesh.color[i * 4 + 1]! * 12, rapid: mesh.color[i * 4 + 2]!, speed: mesh.color[i * 4 + 3]! * 4,
  }));

  it('一张网格盖住全部的水，每块水面都朝上，三角形不到 3 万', () => {
    expect(mesh.indices.length / 3).toBeLessThan(30_000);
    for (const v of mesh.position) expect(Number.isFinite(v)).toBe(true);
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => points[mesh.indices[t + k]!]!) as [(typeof points)[0], (typeof points)[0], (typeof points)[0]];
      expect((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)).toBeGreaterThan(0);
    }
    const cells = new Set(points.map((p) => `${Math.round(p.x / 1.5)},${Math.round(p.z / 1.5)}`));
    for (let i = -198; i <= 198; i += 1) for (let j = -198; j <= 198; j += 1) {
      const x = i * 1.5, z = j * 1.5;
      if (Math.hypot(x, z) < 298 && world.waterDistance(x, z) < 0) expect(cells.has(`${i},${j}`), `(${x}, ${z}) 有水却没有水面`).toBe(true);
    }
  });

  it('装给着色器的数：深的地方深、岸边浅；急流只在陡的河段和瀑布上；河在流、湖慢得多', () => {
    const lake = points.filter((p) => world.waterDistance(p.x, p.z) < -12), river = points.filter((p) => world.blockedDistance(p.x, p.z) < -2 && world.waterDistance(p.x, p.z) > -9);
    expect(lake.length).toBeGreaterThan(100);
    const mean = (list: typeof points) => list.reduce((sum, p) => sum + p.speed, 0) / list.length;
    expect(mean(river)).toBeGreaterThan(0.7);
    // 河从湖里穿过去的那一条还有一点流动，其余的湖面只是慢慢漂。
    expect(mean(lake)).toBeLessThan(mean(river) * 0.6);
    expect(Math.min(...lake.map((p) => p.depth))).toBeGreaterThan(1.5);
    // 岸上的那一条贴着地面（跌水的两边水面自己是斜的，除外的就是那几处）。
    const bank = points.filter((p) => world.waterDistance(p.x, p.z) > 0.6 && Math.hypot(p.x, p.z) < 298);
    expect(bank.filter((p) => p.depth > 0.35).length / bank.length).toBeLessThan(0.01);
    const rapid = points.filter((p) => p.rapid > 0.5).length / points.length;
    expect(rapid).toBeGreaterThan(0.005);
    expect(rapid).toBeLessThan(0.3);
  });
});

describe('桥、浅滩、岩坎、裂纹', () => {
  it('桥面上走人的地方是空的：能走的宽度以内，没有东西高出桥面', () => {
    for (const [x, y, z] of vertices(buildCrossingsKit())) {
      for (const b of worldBridges()) {
        const along = (x - b.x) * b.dx + (z - b.z) * b.dz, side = Math.abs((x - b.x) * b.dz - (z - b.z) * b.dx);
        if (Math.abs(along) < b.half && side < WORLD.bridge.halfWidth - 0.1) expect(y).toBeLessThanOrEqual(deckHeight(b, x, z)! + 0.02);
        // 栏杆矮：镜头从高处看下去挡不住桥上的人。
        if (Math.abs(along) < b.half - RAIL.post - 0.15 && side < WORLD.bridge.halfWidth + RAIL.thick) expect(y).toBeLessThan(deckHeight(b, b.x + b.dx * along, b.z + b.dz * along)! + 1.2);
      }
    }
  });

  it('岩块只长在走不进去的地方：每一段坎都立着石头，露出地面的部分伸出来最多 1.5 米，九成九以上不到 1 米；路上一块都没有', () => {
    // 埋在土里的不算。
    const rocks = vertices(buildLedgeKit()).filter(([x, y, z]) => y > field.sample(x, z) + 0.15);
    expect(rocks.filter(([x, , z]) => world.blockedDistance(x, z) > 1).length / rocks.length).toBeLessThan(0.01);
    for (const [x, , z] of rocks) {
      expect(world.blockedDistance(x, z)).toBeLessThan(1.5);
      expect(world.roadDistance(x, z)).toBeGreaterThan(WORLD.road.halfWidth);
    }
    for (const ledge of world.ledges) {
      const p = ledge.points[Math.floor(ledge.points.length / 2)]!;
      expect(rocks.some(([x, , z]) => Math.hypot(x - p.x, z - p.z) < 2.5)).toBe(true);
    }
  });

  it('面数：桥和岩坎合起来不到 9 万个三角形，裂纹不到 6 千；裂纹只在焦土上，不进水、不压路', () => {
    expect(buildLedgeKit(buildCrossingsKit()).triangleCount).toBeLessThan(90_000);
    const scar = buildEmberScarKit(field);
    expect(scar.triangleCount).toBeGreaterThan(500);
    expect(scar.triangleCount).toBeLessThan(6000);
    for (const [x, , z] of vertices(scar)) {
      expect(world.waterDistance(x, z)).toBeGreaterThan(2);
      expect(world.roadDistance(x, z)).toBeGreaterThan(1.5);
    }
  });
});

describe('地面小件', () => {
  for (const seed of [1, 20261211]) {
    it(`种子 ${seed}：每一块都不超过 56000 个三角形（和旧地图同一条上限）；路上、深水里、首领场地里、地图外一件都没有`, () => {
      const items = planWorldDecor(field, generateWorldMap(seed).obstacles);
      for (const kit of drawDecor(field, items)) expect(kit.triangleCount).toBeLessThanOrEqual(56_000);
      const loose = items.filter((item) => item.kind !== 'path' && item.kind !== 'step' && item.kind !== 'patch');
      expect(loose.length).toBeGreaterThan(8000);
      for (const { x, z, kind } of loose) {
        const r = Math.hypot(x, z);
        expect(r).toBeLessThan(MAP_RADIUS);
        expect(r).toBeGreaterThan(BOSS_ARENA_RADIUS);
        // 花是一小簇，最外面那朵会离开格点半米多。
        expect(world.roadDistance(x, z), kind).toBeGreaterThan(0.6);
        if (world.waterDistance(x, z) < 0) expect(world.blockedDistance(x, z), kind).toBeGreaterThan(-0.6);
      }
      // 路接得上：每条路都铺了，桥面上不铺。
      const path = items.filter((item) => item.kind === 'path');
      expect(path.length).toBeGreaterThan(1500);
      for (const { x, z } of path) for (const b of worldBridges()) expect(Math.abs((x - b.x) * b.dx + (z - b.z) * b.dz) < b.half && Math.abs((x - b.x) * b.dz - (z - b.z) * b.dx) < 3).toBe(false);
    });
  }
});

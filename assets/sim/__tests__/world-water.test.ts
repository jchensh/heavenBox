/**
 * 深水和岩坎的规则（world-water.ts）：走不进去、困不死人、绕得过去；真的对局里人、怪、装备都不会落在里面。
 */
import { describe, expect, it } from 'vitest';
import { FIGHTER_RADIUS, MAP_RADIUS } from '../config.ts';
import { generateMap } from '../map.ts';
import { createMatch, stepMatch } from '../match.ts';
import { generateWorldMap } from '../world-map.ts';
import { worldTerrain } from '../world-terrain.ts';
import { detourAroundWater, pushOutOfWater, routePieces, waterBetween } from '../world-water.ts';
import { inp } from './helpers.ts';

const world = worldTerrain();
const map = generateWorldMap(1);
/** 可重复的随机点（在地图里、站得住人）。 */
function spots(count: number, seed: number): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (let i = 0; out.length < count; i += 1) {
    const a = ((i * 0.61803 + seed * 0.37) % 1) * Math.PI * 2, r = Math.sqrt((i * 0.754877 + seed * 0.11) % 1) * (MAP_RADIUS - 6);
    const p = { x: Math.sin(a) * r, z: Math.cos(a) * r };
    if (world.blockedDistance(p.x, p.z) > 1) out.push(p);
  }
  return out;
}

describe('深水和岩坎', () => {
  it('没有一处被围死：人站得住的地方全部连成一片，从哪都走得到王座', () => {
    const cell = 1.5, half = Math.floor(MAP_RADIUS / cell), size = half * 2 + 1;
    const open = (i: number, j: number) => {
      const x = (i - half) * cell, z = (j - half) * cell;
      return Math.hypot(x, z) < MAP_RADIUS - FIGHTER_RADIUS && world.blockedDistance(x, z) > FIGHTER_RADIUS + 0.2;
    };
    const seen = new Uint8Array(size * size), queue = [half * size + half];
    seen[queue[0]!] = 1;
    while (queue.length > 0) {
      const at = queue.pop()!, i = at % size, j = Math.floor(at / size);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ni = i + di, nj = j + dj, n = nj * size + ni;
        if (ni < 0 || nj < 0 || ni >= size || nj >= size || seen[n] === 1 || !open(ni, nj)) continue;
        seen[n] = 1;
        queue.push(n);
      }
    }
    let cut = 0, all = 0;
    for (let j = 0; j < size; j += 1) for (let i = 0; i < size; i += 1) if (open(i, j)) { all += 1; if (seen[j * size + i] === 0) cut += 1; }
    expect(all).toBeGreaterThan(100_000);
    expect(cut).toBe(0);
  });

  it('绕路用的路标全部连成一张网（断成几块的话，有的地方永远算不出怎么绕）', () => {
    expect(routePieces()).toBe(1);
  });

  it('推上岸：不管落在哪，推完以后离深水和岩坎至少有身体半径那么远', () => {
    for (const radius of [FIGHTER_RADIUS, 1.1, 2.2]) for (let x = -290; x <= 290; x += 7) for (let z = -290; z <= 290; z += 7) {
      if (Math.hypot(x, z) > 290 || world.blockedDistance(x, z) > radius || world.blockedDistance(x, z) < -6) continue;
      const unit = { x, z };
      pushOutOfWater(map, unit, radius);
      expect(world.blockedDistance(unit.x, unit.z), `(${x}, ${z}) 半径 ${radius}`).toBeGreaterThan(radius - 0.02);
    }
  });

  it('绕路：任意两处之间都有路；照着一站一站走真的走得到，半路不碰水不撞坎，路程和说好的差不多', () => {
    const from = spots(120, 1), to = spots(120, 2), out = { x: 0, z: 0, length: 0 };
    let around = 0;
    from.forEach((start, i) => {
      const goal = to[i]!, at = { ...start };
      const promised = detourAroundWater(map, at.x, at.z, goal.x, goal.z, out) ? out.length : Math.hypot(goal.x - at.x, goal.z - at.z);
      expect(Number.isFinite(promised)).toBe(true);
      if (waterBetween(map, start.x, start.z, goal.x, goal.z)) around += 1;
      let walked = 0;
      while (Math.hypot(goal.x - at.x, goal.z - at.z) > 0.6 && walked < 2000) {
        detourAroundWater(map, at.x, at.z, goal.x, goal.z, out);
        const d = Math.hypot(out.x - at.x, out.z - at.z) || 1, step = Math.min(0.5, d);
        at.x += ((out.x - at.x) / d) * step;
        at.z += ((out.z - at.z) / d) * step;
        pushOutOfWater(map, at, FIGHTER_RADIUS);
        walked += step;
      }
      expect(walked, `从 (${start.x.toFixed(0)}, ${start.z.toFixed(0)}) 到 (${goal.x.toFixed(0)}, ${goal.z.toFixed(0)})`).toBeLessThan(promised * 1.08 + 4);
    });
    expect(around).toBeGreaterThan(40);
  });

  it('冲刺也冲不过河：贴着岸对着河心一直冲，人还在这一边', () => {
    const c = world.rivers[0]!.points.find((p, i) => i > 8 && p.deep > 3.5 && world.crossings.every((each) => Math.hypot(each.x - p.x, each.z - p.z) > 20))!;
    const state = createMatch({ seed: 5, humanCount: 8 });
    for (const m of state.monsters) m.alive = false;
    const f = state.fighters[0]!, start = { x: c.x + 12, z: c.z };
    pushOutOfWater(state.map, start, 2);
    Object.assign(f, start);
    const toRiver = Math.hypot(c.x - f.x, c.z - f.z);
    for (let i = 0; i < 60 * 8; i += 1) {
      stepMatch(state, [inp({ moveX: c.x - f.x, moveZ: c.z - f.z, dash: true })]);
      expect(world.blockedDistance(f.x, f.z)).toBeGreaterThanOrEqual(FIGHTER_RADIUS - 0.02);
    }
    expect(Math.hypot(c.x - f.x, c.z - f.z)).toBeLessThan(toRiver);
  });

  it('怪不理河对岸的人；人过了河、绕过去太远，它就回家', () => {
    const state = createMatch({ seed: 5, humanCount: 8 });
    const c = world.rivers[0]!.points.find((p, i) => i > 8 && p.deep > 3.5 && world.crossings.every((each) => Math.hypot(each.x - p.x, each.z - p.z) > 26))!;
    const next = world.rivers[0]!.points[world.rivers[0]!.points.indexOf(c) + 1]!, len = Math.hypot(next.x - c.x, next.z - c.z), nx = (next.z - c.z) / len, nz = -(next.x - c.x) / len;
    const m = state.monsters[0]!, f = state.fighters[0]!, bank = c.deep + 1;
    for (const other of state.monsters) if (other !== m) other.alive = false;
    Object.assign(m, { x: c.x + nx * bank, z: c.z + nz * bank, homeX: c.x + nx * bank, homeZ: c.z + nz * bank });
    Object.assign(f, { x: c.x - nx * bank, z: c.z - nz * bank });
    // 直线距离在警戒范围以内，只是隔着河。
    expect(Math.hypot(m.x - f.x, m.z - f.z)).toBeLessThan(11);
    for (let i = 0; i < 120; i += 1) stepMatch(state, []);
    expect(m.targetFighterId).toBe(-1);
    m.targetFighterId = 0;
    for (let i = 0; i < 60 * 6; i += 1) stepMatch(state, []);
    expect(m.targetFighterId).toBe(-1);
    expect(f.hp).toBe(f.stats.maxHp);
  });

  it('旧的平地地图没有这些：不推、不挡、不绕', () => {
    const old = generateMap(1), unit = { x: 176, z: -48 };
    expect(world.blockedDistance(unit.x, unit.z)).toBeLessThan(0);
    pushOutOfWater(old, unit, 1);
    expect(unit).toEqual({ x: 176, z: -48 });
    expect(waterBetween(old, 100, 0, 250, -60)).toBe(false);
  });

  it.each([3, 11, 29])('全 AI 整局（种子 %i）：人、追人的怪、回家的怪、散件、遗物，从头到尾没有一个落在深水或岩坎里；窝里的怪站得住', (seed) => {
    const state = createMatch({ seed, humanCount: 0 });
    for (const m of state.monsters) expect(world.blockedDistance(m.homeX, m.homeZ)).toBeGreaterThan(m.radius);
    const wet: string[] = [];
    while (state.phase === 'running' && state.tick < 60 * 60 * 16) {
      stepMatch(state, []);
      for (const f of state.fighters) if (f.alive && world.blockedDistance(f.x, f.z) < FIGHTER_RADIUS - 0.02) wet.push(`第 ${state.tick} 步 ${f.name}`);
      for (const e of state.events) if ((e.type === 'loot-drop' || e.type === 'bag-drop') && world.blockedDistance(e.x, e.z) < FIGHTER_RADIUS - 0.02) wet.push(`第 ${state.tick} 步 ${e.type}`);
      if (state.tick % 6 === 0) for (const m of state.monsters) if (m.alive && (m.returning || m.targetFighterId >= 0) && world.blockedDistance(m.x, m.z) < (m.returning ? 0 : m.radius - 0.05)) wet.push(`第 ${state.tick} 步 怪 ${m.id}`);
    }
    expect(state.phase).toBe('finished');
    expect(wet).toEqual([]);
  }, 30_000);
});

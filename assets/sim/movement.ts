/**
 * 移动与碰撞（只算 XZ 平面）：
 *  - 玩家按输入移动 / 冲刺
 *  - 单位被障碍物（圆）挤出去
 *  - 单位之间互相挤开
 *  - 不能走出地图圆
 * 障碍物用一张均匀网格加速查询：每个单位只看自己所在格子里登记的障碍物。
 */
import { DT, FIGHTER_RADIUS, MAP_RADIUS, SKILL_DASH, TICKS_PER_SECOND } from './config.ts';
import type { FighterInput, GameMap, MatchState, Obstacle } from './types.ts';

export interface Positioned {
  x: number;
  z: number;
}

/** 障碍物空间网格（CSR 结构：start[c] ～ start[c+1] 是第 c 格里的障碍物下标）。 */
export interface ObstacleGrid {
  cell: number;
  size: number;
  origin: number;
  start: Int32Array;
  items: Int32Array;
}

const GRID_CELL = 8;
/**
 * 登记时把障碍物“放大”这么多米再算它压到哪些格子。
 * 这样查询的一方只要看自己脚下那一格，就能看到这么远以内的全部障碍物（碰撞和 AI 探路都够用）。
 */
export const GRID_QUERY_REACH = 7;

/** 网格是从 map.obstacles 算出来的缓存，不属于存档；存档读回来后会自动重建。 */
const gridCache = new WeakMap<Obstacle[], ObstacleGrid>();

export function getObstacleGrid(map: GameMap): ObstacleGrid {
  let grid = gridCache.get(map.obstacles);
  if (grid === undefined) {
    grid = buildGrid(map);
    gridCache.set(map.obstacles, grid);
  }
  return grid;
}

function cellCoord(grid: { origin: number; cell: number; size: number }, v: number): number {
  let c = Math.floor((v - grid.origin) / grid.cell);
  if (c < 0) c = 0;
  else if (c >= grid.size) c = grid.size - 1;
  return c;
}

function buildGrid(map: GameMap): ObstacleGrid {
  const origin = -map.radius - GRID_CELL;
  const size = Math.ceil((map.radius * 2 + GRID_CELL * 2) / GRID_CELL);
  const header = { origin, cell: GRID_CELL, size };
  const counts = new Int32Array(size * size + 1);
  const obstacles = map.obstacles;
  // 第一遍数每格有几个，第二遍填进去。
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i]!;
      const reach = o.r + GRID_QUERY_REACH;
      const x0 = cellCoord(header, o.x - reach);
      const x1 = cellCoord(header, o.x + reach);
      const z0 = cellCoord(header, o.z - reach);
      const z1 = cellCoord(header, o.z + reach);
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          const c = cz * size + cx;
          if (pass === 0) counts[c + 1] = counts[c + 1]! + 1;
          else {
            fill[cursor[c]!] = i;
            cursor[c] = cursor[c]! + 1;
          }
        }
      }
    }
    if (pass === 0) {
      for (let c = 0; c < size * size; c++) counts[c + 1] = counts[c + 1]! + counts[c]!;
      fill = new Int32Array(counts[size * size]!);
      cursor = counts.slice(0, size * size);
    }
  }
  return { cell: GRID_CELL, size, origin, start: counts, items: fill };
}
// buildGrid 第二遍用的临时数组（只在建网格时用）。
let fill = new Int32Array(0);
let cursor = new Int32Array(0);

/** 取 (x,z) 所在格子的下标。 */
export function gridCellIndex(grid: ObstacleGrid, x: number, z: number): number {
  return cellCoord(grid, z) * grid.size + cellCoord(grid, x);
}

/** 把一个半径 radius 的单位从它压到的障碍物里挤出去（原地改坐标）。 */
export function resolveObstacles(map: GameMap, unit: Positioned, radius: number): void {
  const grid = getObstacleGrid(map);
  const c = gridCellIndex(grid, unit.x, unit.z);
  const items = grid.items;
  const obstacles = map.obstacles;
  const end = grid.start[c + 1]!;
  for (let k = grid.start[c]!; k < end; k++) {
    const o = obstacles[items[k]!]!;
    const dx = unit.x - o.x;
    const dz = unit.z - o.z;
    const min = o.r + radius;
    const d2 = dx * dx + dz * dz;
    if (d2 >= min * min) continue;
    if (d2 < 1e-12) {
      unit.x = o.x + min;
      continue;
    }
    const d = Math.sqrt(d2);
    const push = min / d;
    unit.x = o.x + dx * push;
    unit.z = o.z + dz * push;
  }
}

/** 不让单位走出地图圆。 */
export function clampToMap(unit: Positioned, radius: number): void {
  const limit = MAP_RADIUS - radius;
  const d2 = unit.x * unit.x + unit.z * unit.z;
  if (d2 > limit * limit) {
    const k = limit / Math.sqrt(d2);
    unit.x *= k;
    unit.z *= k;
  }
}

const DASH_TICKS = Math.round(SKILL_DASH.durationSeconds * TICKS_PER_SECOND);
const DASH_COOLDOWN_TICKS = Math.round(SKILL_DASH.cooldownSeconds * TICKS_PER_SECOND);
const DASH_STEP = SKILL_DASH.distance / DASH_TICKS;

/** 所有活着的玩家按输入走一步（含发动冲刺）。inputs[i] 缺省 = 不动。 */
export function moveFighters(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive) continue;
    // 搜刮中（窗口开着）和眩晕中的人不动，冲刺输入也无效。
    const input = f.looting !== null || f.stunTicks > 0 ? undefined : inputs[i];
    let mx = 0;
    let mz = 0;
    if (input !== undefined) {
      mx = input.moveX;
      mz = input.moveZ;
      // 防坏数据（NaN / 无穷大）污染整局状态。
      if (!(mx === mx) || !(mz === mz) || mx - mx !== 0 || mz - mz !== 0) {
        mx = 0;
        mz = 0;
      }
      const len2 = mx * mx + mz * mz;
      if (len2 > 1) {
        const k = 1 / Math.sqrt(len2);
        mx *= k;
        mz *= k;
      }
    }
    const ox = f.x;
    const oz = f.z;

    // 发动冲刺：朝移动方向，没在动就朝面向。
    if (input !== undefined && input.dash && f.skillCdTicks[0] === 0 && f.dashTicks === 0) {
      let dx = mx;
      let dz = mz;
      const len = Math.sqrt(dx * dx + dz * dz);
      if (len > 0.01) {
        dx /= len;
        dz /= len;
      } else {
        dx = Math.sin(f.yaw);
        dz = Math.cos(f.yaw);
      }
      f.dashDx = dx * DASH_STEP;
      f.dashDz = dz * DASH_STEP;
      f.dashTicks = DASH_TICKS;
      f.skillCdTicks[0] = DASH_COOLDOWN_TICKS;
      f.yaw = Math.atan2(dx, dz);
      state.events.push({ type: 'dash', fighterId: f.id, x: f.x, z: f.z });
    }

    if (f.dashTicks > 0) {
      // dashTicks 不在这里减，而是下一步开头（match.ts 的 tickCooldowns）才减：
      // 这样最后一步冲刺位移所在的那一步，出手/怪物结算时仍算“冲刺中”，免疫正好覆盖全部冲刺步数。
      f.x += f.dashDx;
      f.z += f.dashDz;
    } else if (mx !== 0 || mz !== 0) {
      const step = f.stats.speed * DT;
      f.x += mx * step;
      f.z += mz * step;
      f.yaw = Math.atan2(mx, mz);
    }

    if (f.x !== ox || f.z !== oz) {
      resolveObstacles(state.map, f, FIGHTER_RADIUS);
      clampToMap(f, FIGHTER_RADIUS);
      const ddx = f.x - ox;
      const ddz = f.z - oz;
      f.moveSpeed = Math.sqrt(ddx * ddx + ddz * ddz) * TICKS_PER_SECOND;
    } else {
      f.moveSpeed = 0;
    }
  }
}

/**
 * 单位之间互相挤开：
 *  - 玩家和玩家：各让一半
 *  - 玩家和怪物：玩家让（怪物块头大，推不动）
 * 冲刺中的玩家可以从别人身上穿过去。挤完后再做一次障碍物/地图边界修正。
 */
export function resolveUnitCollisions(state: MatchState): void {
  const fighters = state.fighters;
  const monsters = state.monsters;
  for (let i = 0; i < fighters.length; i++) {
    const a = fighters[i]!;
    if (!a.alive || a.dashTicks > 0) continue;
    let moved = false;
    for (let j = i + 1; j < fighters.length; j++) {
      const b = fighters[j]!;
      if (!b.alive || b.dashTicks > 0) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const min = FIGHTER_RADIUS * 2;
      const d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      let nx = 1;
      let nz = 0;
      let d = 0;
      if (d2 > 1e-12) {
        d = Math.sqrt(d2);
        nx = dx / d;
        nz = dz / d;
      }
      const half = (min - d) * 0.5;
      a.x -= nx * half;
      a.z -= nz * half;
      b.x += nx * half;
      b.z += nz * half;
      resolveObstacles(state.map, b, FIGHTER_RADIUS);
      clampToMap(b, FIGHTER_RADIUS);
      moved = true;
    }
    for (let j = 0; j < monsters.length; j++) {
      const m = monsters[j]!;
      if (!m.alive) continue;
      const dx = a.x - m.x;
      const dz = a.z - m.z;
      const min = FIGHTER_RADIUS + m.radius;
      // 先用便宜的方框判断筛掉绝大多数远处的怪。
      if (dx > min || dx < -min || dz > min || dz < -min) continue;
      const d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      if (d2 > 1e-12) {
        const k = min / Math.sqrt(d2);
        a.x = m.x + dx * k;
        a.z = m.z + dz * k;
      } else {
        a.x = m.x + min;
      }
      moved = true;
    }
    if (moved) {
      resolveObstacles(state.map, a, FIGHTER_RADIUS);
      clampToMap(a, FIGHTER_RADIUS);
    }
  }
}

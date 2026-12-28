/**
 * 移动与碰撞（只算 XZ 平面）：
 *  - 玩家按输入移动 / 冲刺
 *  - 单位被障碍物（圆）挤出去，走不进深水（world-water.ts）
 *  - 单位之间互相挤开
 *  - 不能走出地图圆
 * 障碍物用一张均匀网格加速查询：每个单位只看自己所在格子里登记的障碍物。
 */
import { gainGust, isCastBusy, isSkimming, startDash, stepBloodDash } from './class-rules.ts';
import { effectiveSpeed } from './classes.ts';
import { CLASS_PUSH_OUT_STEP, DT, FIGHTER_RADIUS, MAP_RADIUS, TICKS_PER_SECOND } from './config.ts';
import { isMonsterGridFresh, monsterGridMaxRadius, monsterQuery, queryMonstersNear } from './monster-grid.ts';
import type { Fighter, FighterInput, GameMap, MatchState, Monster, Obstacle } from './types.ts';
import { pushOutOfWater } from './world-water.ts';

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

/** 把一个半径 radius 的单位从它压到的障碍物和深水里挤出去（原地改坐标）。障碍离深水都留着空（world-map.ts），两样不会互相推来推去。 */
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
  pushOutOfWater(map, unit, radius);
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

/** 这一步自己走路的人：从哪出发、走了多远（0 = 没在走路）。挤开之后才知道实际挪了多少，风势到那时再记（settleGust）。 */
const walkFromX: number[] = [];
const walkFromZ: number[] = [];
const walked: number[] = [];

/** 所有活着的玩家按输入走一步（含发动冲刺、掠风斩的位移）。inputs[i] 缺省 = 不动。 */
export function moveFighters(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    walked[i] = 0;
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

    // 发动冲刺：朝移动方向，没在动就朝面向。前摇和掠风斩位移中按了没用。
    if (input !== undefined && input.dash && f.skillCdTicks[0] === 0 && f.dashTicks === 0 && !isCastBusy(f, state.tick)) {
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
      startDash(f, dx, dz);
      f.yaw = Math.atan2(dx, dz);
      state.events.push({ type: 'dash', fighterId: f.id, x: f.x, z: f.z });
    }

    let walking = false;
    if (f.dashTicks > 0 || isSkimming(f, state.tick)) {
      // dashTicks 不在这里减，而是下一步开头（match.ts 的 tickCooldowns）才减：
      // 这样最后一步冲刺位移所在的那一步，出手/怪物结算时仍算“冲刺中”，免疫正好覆盖全部冲刺步数。
      f.x += f.dashDx;
      f.z += f.dashDz;
    } else if (mx !== 0 || mz !== 0) {
      const step = effectiveSpeed(f) * DT;
      f.x += mx * step;
      f.z += mz * step;
      // 前摇中方向已经锁死，走动不转身。
      if (f.cls.cast === null) f.yaw = Math.atan2(mx, mz);
      walking = true;
    }

    if (f.x !== ox || f.z !== oz) {
      resolveObstacles(state.map, f, FIGHTER_RADIUS);
      clampToMap(f, FIGHTER_RADIUS);
      const ddx = f.x - ox;
      const ddz = f.z - oz;
      const moved = Math.sqrt(ddx * ddx + ddz * ddz);
      f.moveSpeed = moved * TICKS_PER_SECOND;
      if (walking) {
        walkFromX[i] = ox;
        walkFromZ[i] = oz;
        walked[i] = moved;
      }
    } else {
      f.moveSpeed = 0;
    }
    if (f.dashTicks > 0 && f.classId === 'bloodpact') stepBloodDash(state, f, ox, oz);
  }
}

/** 挤开之后记风势：按“自己走出去的”和“实际挪动的”里小的那个算，所以顶着怪或人原地跑不攒，被别人推着走也不攒。 */
export function settleGust(state: MatchState): void {
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive || walked[i] === 0) continue;
    gainGust(f, Math.min(walked[i]!, Math.hypot(f.x - walkFromX[i]!, f.z - walkFromZ[i]!)));
  }
}

/** 玩家 a 和怪 m 叠在一起的话，把 a 推到刚好贴着 m 的地方。推了返回 true。 */
function pushOutOfMonster(a: Fighter, m: Monster): boolean {
  const dx = a.x - m.x;
  const dz = a.z - m.z;
  const min = FIGHTER_RADIUS + m.radius;
  // 先用便宜的方框判断筛掉绝大多数远处的怪。
  if (dx > min || dx < -min || dz > min || dz < -min) return false;
  const d2 = dx * dx + dz * dz;
  if (d2 >= min * min) return false;
  if (d2 > 1e-12) {
    const k = min / Math.sqrt(d2);
    a.x = m.x + dx * k;
    a.z = m.z + dz * k;
  } else {
    a.x = m.x + min;
  }
  return true;
}

/** 用怪物网格查附近的怪时多看这么远（米）；被推得比这还远就退回全表循环重算（见 monsters.ts 的 SEPARATE_SLACK）。 */
const PUSH_SLACK = 3;

/** 把玩家 a 从所有怪身上推开（按怪物 id 从小到大逐只处理，顺序是确定性的一部分）。推过返回 true。 */
function pushOutOfMonsters(state: MatchState, a: Fighter): boolean {
  const monsters = state.monsters;
  let moved = false;
  if (isMonsterGridFresh(state)) {
    // 快路径：只看网格里附近的怪，结果和下面的全表循环完全一样（见 monster-grid.ts 开头的说明）。
    const sx = a.x;
    const sz = a.z;
    const n = queryMonstersNear(sx, sz, FIGHTER_RADIUS + monsterGridMaxRadius() + PUSH_SLACK);
    let ok = true;
    for (let k = 0; k < n; k++) {
      const m = monsters[monsterQuery[k]!]!;
      if (!m.alive || !pushOutOfMonster(a, m)) continue;
      moved = true;
      const mx = a.x - sx;
      const mz = a.z - sz;
      if (mx > PUSH_SLACK || mx < -PUSH_SLACK || mz > PUSH_SLACK || mz < -PUSH_SLACK) {
        ok = false;
        break;
      }
    }
    if (ok) return moved;
    // 被推得太远，附近的怪可能没看全：回到出发点，用全表循环重算一遍。
    a.x = sx;
    a.z = sz;
    moved = false;
  }
  for (let j = 0; j < monsters.length; j++) {
    const m = monsters[j]!;
    if (m.alive && pushOutOfMonster(a, m)) moved = true;
  }
  return moved;
}

/** 从 (x, z) 被怪推到了现在的位置：这一步只算 CLASS_PUSH_OUT_STEP 米，方向不变，剩下的下一步接着推。 */
function limitPush(a: Fighter, x: number, z: number): void {
  const dx = a.x - x;
  const dz = a.z - z;
  const d2 = dx * dx + dz * dz;
  if (d2 <= CLASS_PUSH_OUT_STEP * CLASS_PUSH_OUT_STEP) return;
  const k = CLASS_PUSH_OUT_STEP / Math.sqrt(d2);
  a.x = x + dx * k;
  a.z = z + dz * k;
}

/**
 * 单位之间互相挤开：
 *  - 玩家和玩家：各让一半
 *  - 玩家和怪物：玩家让（怪物块头大，推不动）；有职业的人陷得深时分几步挤出来（见 CLASS_PUSH_OUT_STEP）
 * 冲刺中（和掠风斩位移中）的玩家可以从别人身上穿过去。挤完后再做一次障碍物/地图边界修正。
 */
export function resolveUnitCollisions(state: MatchState): void {
  const fighters = state.fighters;
  const monsters = state.monsters;
  for (let i = 0; i < fighters.length; i++) {
    const a = fighters[i]!;
    if (!a.alive || a.dashTicks > 0 || isSkimming(a, state.tick)) continue;
    let moved = false;
    for (let j = i + 1; j < fighters.length; j++) {
      const b = fighters[j]!;
      if (!b.alive || b.dashTicks > 0 || isSkimming(b, state.tick)) continue;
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
    const px = a.x;
    const pz = a.z;
    if (pushOutOfMonsters(state, a)) {
      if (a.classId !== null) limitPush(a, px, pz);
      moved = true;
    }
    if (moved) {
      resolveObstacles(state.map, a, FIGHTER_RADIUS);
      clampToMap(a, FIGHTER_RADIUS);
    }
  }
}

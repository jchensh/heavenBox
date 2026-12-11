/**
 * 地图：地形高度函数 + 障碍物/出生点的生成。
 * 地形高度只影响画面；移动和战斗都按平面（XZ）算。
 */
import {
  MAP_RADIUS,
  OBSTACLE_COUNTS,
  SPAWN_POINT_COUNT,
  SPAWN_RADIUS_FRACTION,
  TERRAIN_MAX_HEIGHT,
} from './config.ts';
import { nextFloat, nextRange, seedToState, type RngHolder } from './rng.ts';
import type { GameMap, Obstacle, ObstacleKind, SpawnPoint } from './types.ts';

/** 中心首领场地：这个半径内没有障碍物，地形也是平的。 */
export const BOSS_ARENA_RADIUS = 30;
/** 出生点周围这个半径内没有障碍物。 */
export const SPAWN_CLEAR_RADIUS = 20;
/** 两个障碍物边缘之间至少留这么宽（米），保证人能从中间穿过去。 */
export const OBSTACLE_MIN_GAP = 2.5;

const SPAWN_RADIUS = MAP_RADIUS * SPAWN_RADIUS_FRACTION;

/** 出生点坐标是固定的：北(+Z)、东(+X)、南(-Z)、西(-X)。 */
function spawnX(i: number): number {
  return Math.sin((i * Math.PI * 2) / SPAWN_POINT_COUNT) * SPAWN_RADIUS;
}
function spawnZ(i: number): number {
  return Math.cos((i * Math.PI * 2) / SPAWN_POINT_COUNT) * SPAWN_RADIUS;
}

function smoothstep(edge0: number, edge1: number, v: number): number {
  let t = (v - edge0) / (edge1 - edge0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  t = t * t * (3 - 2 * t);
  return t;
}

/**
 * 地形高度（米），纯函数：0 ～ TERRAIN_MAX_HEIGHT 的平缓丘陵。
 * 中心首领场地和 4 个出生点附近被压平到接近 0。
 */
export function terrainHeight(x: number, z: number): number {
  // 三层不同频率的波叠加，结果在 -1 ～ 1 之间。
  const n =
    Math.sin(x * 0.021 + 1.3) * Math.cos(z * 0.017 - 0.6) * 0.5 +
    Math.sin((x + z) * 0.011 + 2.1) * 0.3 +
    Math.sin(x * 0.043 - z * 0.037) * 0.2;
  let flat = smoothstep(BOSS_ARENA_RADIUS, BOSS_ARENA_RADIUS + 50, Math.sqrt(x * x + z * z));
  for (let i = 0; i < SPAWN_POINT_COUNT; i++) {
    const dx = x - spawnX(i);
    const dz = z - spawnZ(i);
    flat *= smoothstep(14, 45, Math.sqrt(dx * dx + dz * dz));
  }
  return (n * 0.5 + 0.5) * TERRAIN_MAX_HEIGHT * flat;
}

/** 每种障碍物的碰撞半径范围（米）。 */
const OBSTACLE_RADIUS: Record<ObstacleKind, readonly [number, number]> = {
  tree: [0.5, 0.9],
  rock: [1.2, 2.6],
  ruin: [3, 5],
};

function canPlace(obstacles: Obstacle[], spawnPoints: SpawnPoint[], x: number, z: number, r: number): boolean {
  const dc = Math.sqrt(x * x + z * z);
  if (dc + r > MAP_RADIUS - 2) return false;
  if (dc - r < BOSS_ARENA_RADIUS) return false;
  for (let i = 0; i < spawnPoints.length; i++) {
    const s = spawnPoints[i]!;
    const d = Math.hypot(x - s.x, z - s.z);
    if (d - r < SPAWN_CLEAR_RADIUS) return false;
  }
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    const d = Math.hypot(x - o.x, z - o.z);
    if (d < r + o.r + OBSTACLE_MIN_GAP) return false;
  }
  return true;
}

/** 在整张地图上均匀随机放一个；放不下就多试几次，实在不行就跳过。 */
function placeScattered(
  rng: RngHolder,
  obstacles: Obstacle[],
  spawnPoints: SpawnPoint[],
  kind: ObstacleKind,
): void {
  const range = OBSTACLE_RADIUS[kind];
  for (let attempt = 0; attempt < 60; attempt++) {
    const r = nextRange(rng, range[0], range[1]);
    const angle = nextFloat(rng) * Math.PI * 2;
    // 开平方让点在圆面上均匀分布（否则会挤在中心）。
    const dist = Math.sqrt(nextFloat(rng)) * (MAP_RADIUS - 4);
    const x = Math.sin(angle) * dist;
    const z = Math.cos(angle) * dist;
    if (canPlace(obstacles, spawnPoints, x, z, r)) {
      obstacles.push({ kind, x, z, r, variant: nextFloat(rng) });
      return;
    }
  }
}

/** 生成地图：同一个种子永远得到同一张图。 */
export function generateMap(seed: number): GameMap {
  // 地图有自己独立的随机数流，和对局里的随机数互不影响。
  const rng: RngHolder = { rngState: seedToState(seed ^ 0x51ed270b) };
  const spawnPoints: SpawnPoint[] = [];
  for (let i = 0; i < SPAWN_POINT_COUNT; i++) spawnPoints.push({ x: spawnX(i), z: spawnZ(i) });

  const obstacles: Obstacle[] = [];
  // 先放大的（遗迹、石头），再放小的（树），大的不容易被挤得放不下。
  for (let i = 0; i < OBSTACLE_COUNTS.ruin; i++) placeScattered(rng, obstacles, spawnPoints, 'ruin');
  for (let i = 0; i < OBSTACLE_COUNTS.rock; i++) placeScattered(rng, obstacles, spawnPoints, 'rock');

  // 树：大约七成长成一片片小树林，其余零散分布。
  const groveTrees = Math.floor(OBSTACLE_COUNTS.tree * 0.7);
  const groveSize = 9;
  let placedInGroves = 0;
  while (placedInGroves < groveTrees) {
    const angle = nextFloat(rng) * Math.PI * 2;
    const dist = Math.sqrt(nextFloat(rng)) * (MAP_RADIUS - 20);
    const gx = Math.sin(angle) * dist;
    const gz = Math.cos(angle) * dist;
    for (let k = 0; k < groveSize && placedInGroves < groveTrees; k++) {
      placedInGroves++;
      for (let attempt = 0; attempt < 12; attempt++) {
        const a = nextFloat(rng) * Math.PI * 2;
        const d = Math.sqrt(nextFloat(rng)) * 17;
        const r = nextRange(rng, OBSTACLE_RADIUS.tree[0], OBSTACLE_RADIUS.tree[1]);
        const x = gx + Math.sin(a) * d;
        const z = gz + Math.cos(a) * d;
        if (canPlace(obstacles, spawnPoints, x, z, r)) {
          obstacles.push({ kind: 'tree', x, z, r, variant: nextFloat(rng) });
          break;
        }
      }
    }
  }
  for (let i = groveTrees; i < OBSTACLE_COUNTS.tree; i++) placeScattered(rng, obstacles, spawnPoints, 'tree');

  return { seed, radius: MAP_RADIUS, obstacles, spawnPoints };
}

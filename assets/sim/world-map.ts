/**
 * 游戏现在用的地图：世界地形（world-terrain.ts，每局一样）+ 按种子摆的树、石头、废墟（每局不同）。
 * 旧的 map.ts（平缓丘陵、没有水）不再给游戏用，只留给测试当固定考题。
 *
 * 摆的规矩（障碍的种类、个数、碰撞半径和旧地图一样，换的是“摆在哪”）：
 *  - 都不挡路、不堵桥和浅滩、离深水留得下人；王座平顶上什么都不长；
 *  - 树：古林和河边最密，原野和废堡稀，碎石坡和湿地更稀，焦土上没有；七成长成小树林；
 *  - 石头：碎石坡和原野最多；
 *  - 废墟：只摆在平地上（不会一头陷进坡里），先占几个显眼的高处当地标，其余随机。
 */
import { MAP_RADIUS, OBSTACLE_COUNTS, SPAWN_POINT_COUNT, SPAWN_RADIUS_FRACTION, WORLD } from './config.ts';
import { OBSTACLE_MIN_GAP, SPAWN_CLEAR_RADIUS } from './map.ts';
import { nextFloat, nextRange, seedToState, type RngHolder } from './rng.ts';
import type { GameMap, Obstacle, ObstacleKind, SpawnPoint } from './types.ts';
import { polar, worldTerrain } from './world-terrain.ts';
import { scorchedAt, screeAt, shoreAt, wetlandAt, worldRing } from './world-zones.ts';

const OBSTACLE_RADIUS: Record<ObstacleKind, readonly [number, number]> = { tree: [0.5, 0.9], rock: [1.2, 2.6], ruin: [3, 5] };
/** 王座平顶再往外留这么多米不摆障碍：断拱和王座在那里。 */
const SUMMIT_CLEAR = WORLD.summitRadius + 3;
/** 废墟脚下的地面高低最多差多少（米）；实在找不到就放宽到第二个数。 */
const RUIN_LEVEL = [0.7, 1.1] as const;
/** 环带对树 / 石头的偏好（下标 = 环带）。 */
const TREE_LIKES = [1, 0.46, 0.42, 0] as const;
const ROCK_LIKES = [0.35, 0.62, 0.55, 0] as const;

/** (x, z) 有多适合长树 / 摆石头（0～1）。 */
export function growth(kind: 'tree' | 'rock', x: number, z: number): number {
  const ring = worldRing(x, z);
  const burnt = scorchedAt(x, z);
  const wet = wetlandAt(x, z);
  const scree = screeAt(x, z);
  if (kind === 'tree') {
    const base = Math.max(TREE_LIKES[ring], shoreAt(x, z, 16) * 0.8);
    return burnt > 0.15 ? 0 : base * (1 - wet * 0.75) * (1 - scree * 0.7);
  }
  return Math.min(1, ROCK_LIKES[ring] + scree * 0.6 + burnt * 0.25) * (1 - wet * 0.8);
}

/** 半径 r 的一圈地面高低差多少米。 */
export function unevenness(x: number, z: number, r: number): number {
  const world = worldTerrain();
  let low = world.height(x, z);
  let high = low;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const h = world.height(x + Math.sin(a) * r, z + Math.cos(a) * r);
    if (h < low) low = h;
    if (h > high) high = h;
  }
  return high - low;
}

function canPlace(obstacles: readonly Obstacle[], spawnPoints: readonly SpawnPoint[], x: number, z: number, r: number): boolean {
  const world = worldTerrain();
  const dc = Math.sqrt(x * x + z * z);
  if (dc + r > MAP_RADIUS - 2 || dc - r < SUMMIT_CLEAR) return false;
  if (world.waterDistance(x, z) - r < 0.6 || world.blockedDistance(x, z) - r < WORLD.obstacleWaterGap) return false;
  if (world.roadDistance(x, z) - r < WORLD.obstacleRoadGap) return false;
  for (const s of spawnPoints) if (Math.hypot(x - s.x, z - s.z) - r < SPAWN_CLEAR_RADIUS) return false;
  for (const c of world.crossings) if (Math.hypot(x - c.x, z - c.z) - r < c.half + 3.5) return false;
  for (const o of obstacles) if (Math.hypot(x - o.x, z - o.z) < r + o.r + OBSTACLE_MIN_GAP) return false;
  return true;
}

const spot = { x: 0, z: 0 };
/** 圆面上均匀的随机一点。 */
function anywhere(rng: RngHolder, reach: number): void {
  const angle = nextFloat(rng) * Math.PI * 2;
  const dist = Math.sqrt(nextFloat(rng)) * reach;
  spot.x = Math.sin(angle) * dist;
  spot.z = Math.cos(angle) * dist;
}

function placeOne(rng: RngHolder, obstacles: Obstacle[], spawnPoints: readonly SpawnPoint[], kind: 'tree' | 'rock'): void {
  const range = OBSTACLE_RADIUS[kind];
  for (let attempt = 0; attempt < 240; attempt++) {
    const r = nextRange(rng, range[0], range[1]);
    anywhere(rng, MAP_RADIUS - 4);
    if (nextFloat(rng) >= growth(kind, spot.x, spot.z) || !canPlace(obstacles, spawnPoints, spot.x, spot.z, r)) continue;
    obstacles.push({ kind, x: spot.x, z: spot.z, r, variant: nextFloat(rng) });
    return;
  }
}

/** 生成地图：同一个种子永远得到同一张图。 */
export function generateWorldMap(seed: number): GameMap {
  // 地图有自己独立的随机数流，和对局里的随机数互不影响（和旧地图同一个换算）。
  const rng: RngHolder = { rngState: seedToState(seed ^ 0x51ed270b) };
  const spawnPoints: SpawnPoint[] = [];
  for (let i = 0; i < SPAWN_POINT_COUNT; i++) spawnPoints.push(polar([(i * 360) / SPAWN_POINT_COUNT, MAP_RADIUS * SPAWN_RADIUS_FRACTION]));

  const obstacles: Obstacle[] = [];
  // ── 废墟：先占高处的地标，再随机找平地。 ──
  for (const site of WORLD.ruinSites) {
    const at = polar(site);
    for (let attempt = 0; attempt < 160; attempt++) {
      const r = nextRange(rng, 3.9, OBSTACLE_RADIUS.ruin[1]);
      anywhere(rng, 4 + attempt * 0.07);
      const x = at.x + spot.x;
      const z = at.z + spot.z;
      if (unevenness(x, z, r) > RUIN_LEVEL[attempt < 90 ? 0 : 1] || !canPlace(obstacles, spawnPoints, x, z, r)) continue;
      obstacles.push({ kind: 'ruin', x, z, r, variant: nextFloat(rng) });
      break;
    }
  }
  for (let left = OBSTACLE_COUNTS.ruin - obstacles.length; left > 0; left--) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const r = nextRange(rng, OBSTACLE_RADIUS.ruin[0], OBSTACLE_RADIUS.ruin[1]);
      anywhere(rng, MAP_RADIUS - 8);
      const level = RUIN_LEVEL[attempt < 250 ? 0 : 1];
      if (wetlandAt(spot.x, spot.z) > 0.3 || unevenness(spot.x, spot.z, r) > level || !canPlace(obstacles, spawnPoints, spot.x, spot.z, r)) continue;
      obstacles.push({ kind: 'ruin', x: spot.x, z: spot.z, r, variant: nextFloat(rng) });
      break;
    }
  }
  for (let i = 0; i < OBSTACLE_COUNTS.rock; i++) placeOne(rng, obstacles, spawnPoints, 'rock');

  // ── 树：大约七成长成一片片小树林，其余零散分布。 ──
  const groveTrees = Math.floor(OBSTACLE_COUNTS.tree * 0.7);
  const groveSize = 9;
  let planted = 0;
  for (let guard = 0; planted < groveTrees && guard < 400; guard++) {
    anywhere(rng, MAP_RADIUS - 18);
    if (nextFloat(rng) >= growth('tree', spot.x, spot.z)) continue;
    const gx = spot.x;
    const gz = spot.z;
    for (let k = 0; k < groveSize && planted < groveTrees; k++) {
      for (let attempt = 0; attempt < 12; attempt++) {
        anywhere(rng, 13.5);
        const x = gx + spot.x;
        const z = gz + spot.z;
        const r = nextRange(rng, OBSTACLE_RADIUS.tree[0], OBSTACLE_RADIUS.tree[1]);
        if (growth('tree', x, z) < 0.12 || !canPlace(obstacles, spawnPoints, x, z, r)) continue;
        obstacles.push({ kind: 'tree', x, z, r, variant: nextFloat(rng) });
        planted++;
        break;
      }
    }
  }
  for (let i = planted; i < OBSTACLE_COUNTS.tree; i++) placeOne(rng, obstacles, spawnPoints, 'tree');

  return { seed, radius: MAP_RADIUS, obstacles, spawnPoints, terrain: 'world' };
}

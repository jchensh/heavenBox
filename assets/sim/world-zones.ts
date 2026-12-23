/**
 * 世界地形上的地貌：哪里是古林 / 原野 / 废堡 / 王座（四个大环带，美术套件按它换），哪里是焦土、湿地、碎石坡、湖滨、河岸。
 * 纯函数，和对局种子无关。规则层拿它决定哪里多长树、哪里多摆石头；画面层拿它上颜色、撒小件。
 * 环带的分界和怪物档位的环带大致对齐（config.ts 的 MONSTER_TIERS），但边是弯的：靠近时会错开十来米。
 */
import { MAP_RADIUS, MONSTER_TIERS, WORLD } from './config.ts';
import { BOSS_ARENA_RADIUS } from './map.ts';
import { polar, worldNoise, worldTerrain, type Vec2 } from './world-terrain.ts';

function smoothstep(edge0: number, edge1: number, v: number): number {
  let t = (v - edge0) / (edge1 - edge0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  t = t * t * (3 - 2 * t);
  return t;
}

/** 点到线段的距离。 */
function toSegment(x: number, z: number, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(x - a.x - dx * t, z - a.z - dz * t);
}

const OUTER = MONSTER_TIERS[0]!.ringInner * MAP_RADIUS;
const INNER = MONSTER_TIERS[1]!.ringInner * MAP_RADIUS;
/** 环带的边左右弯多少米。 */
const EDGE_BEND = 13;

/** 离中心多远，环带的边已经弯好。拿它和 INNER / OUTER 比就知道在哪一环。 */
export function bentDistance(x: number, z: number): number {
  const angle = Math.atan2(x, z);
  return Math.sqrt(x * x + z * z) + worldNoise(x + 500, z - 260, 46) * EDGE_BEND + Math.sin(angle * 3 + 0.9) * 6;
}

/** 在哪一环：0 古林、1 原野、2 废堡、3 王座场地（和 terrain-mesh.ts 的 groundRing 同一套编号）。 */
export function worldRing(x: number, z: number): 0 | 1 | 2 | 3 {
  if (x * x + z * z < BOSS_ARENA_RADIUS * BOSS_ARENA_RADIUS) return 3;
  const d = bentDistance(x, z);
  return d < INNER ? 2 : d < OUTER ? 1 : 0;
}

/** 古林 → 原野、原野 → 废堡各过渡到几成（0～1，上颜色用）。band = 过渡带宽（米）。 */
export function ringBlend(x: number, z: number, band: number): { plains: number; ruins: number } {
  const d = bentDistance(x, z);
  return { plains: 1 - smoothstep(OUTER - band / 2, OUTER + band / 2, d), ruins: 1 - smoothstep(INNER - band / 2, INNER + band / 2, d) };
}

const SCAR = [polar(WORLD.scorched.scarFrom), polar(WORLD.scorched.scarTo)] as const;
/** 焦土有多焦（0～1）：王座外一圈，加上一道往外伸的烧痕。 */
export function scorchedAt(x: number, z: number): number {
  const r = Math.sqrt(x * x + z * z);
  const rough = worldNoise(x - 80, z + 610, 15) * 0.5 + worldNoise(x + 21, z + 33, 34) * 0.5;
  const crown = 1 - smoothstep(WORLD.scorched.inner, WORLD.scorched.outer, r + rough * 14);
  const scar = 1 - smoothstep(0.45, 1, (toSegment(x, z, SCAR[0], SCAR[1]) + rough * 8) / WORLD.scorched.scarHalfWidth);
  return Math.max(crown, scar);
}

const WETLAND = polar(WORLD.wetland.at);
/** 湿地有多湿（0～1）。 */
export function wetlandAt(x: number, z: number): number {
  return 1 - smoothstep(0.62, 1, (Math.hypot(x - WETLAND.x, z - WETLAND.z) + worldNoise(x + 9, z - 77, 24) * 9) / WORLD.wetland.radius);
}

const SCREE = [polar(WORLD.scree.from), polar(WORLD.scree.to)] as const;
/** 碎石坡（0～1）：北岭两侧，加上所有够陡的坡。 */
export function screeAt(x: number, z: number): number {
  const ridge = 1 - smoothstep(0.5, 1, (toSegment(x, z, SCREE[0], SCREE[1]) + worldNoise(x - 55, z + 310, 20) * 9) / WORLD.scree.halfWidth);
  const steep = smoothstep(WORLD.scree.slope, WORLD.scree.slope + 0.16, worldTerrain().slope(x, z) + worldNoise(x, z, 9) * 0.06);
  return Math.max(ridge * 0.85, steep);
}

/** 水边（0～1）：离看得见的水 reach 米以内。 */
export function shoreAt(x: number, z: number, reach: number): number {
  return 1 - smoothstep(0, 1, Math.max(0, worldTerrain().waterDistance(x, z)) / reach);
}

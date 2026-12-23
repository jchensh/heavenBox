/**
 * 岩坎的样子：沿着规则层的坎（sim/world-terrain.ts 的 ledges）立一排挤在一起的岩块，从坎脚一直垒到坎顶。
 * 每块是六七条棱、上下两截错开的岩柱（平面着色，受光面和背光面分得很开），顶面略高出地面、长一点草色，坎脚散几块碎的。
 * 代码拼的，材质用公共的 scenery，和桥拼在同一张网格里，不另占实体。
 */
import { WORLD } from '../sim/config.ts';
import { scorchedAt, worldRing, worldTerrain } from '../sim/index.ts';
import type { LedgeLine } from '../sim/world-terrain.ts';
import { hex, MeshKit, mix, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { LANDFORM, PROPS } from './palette.ts';
import { hash2 } from './terrain-mesh.ts';
import { worldGroundColor } from './world-ground.ts';

type Tone = readonly [Rgb, Rgb, Rgb];
const ROCK: readonly Tone[] = [
  [shade(hex(LANDFORM.scree[2]), 0.8), hex(LANDFORM.scree[0]), hex(LANDFORM.scree[1])],
  [shade(hex(PROPS.rockWarm[0]), 0.85), mix(hex(PROPS.rockWarm[1]), hex(LANDFORM.scree[0]), 0.5), mix(hex(PROPS.rockWarm[2]), hex(LANDFORM.scree[1]), 0.5)],
  [shade(hex(LANDFORM.scree[2]), 0.7), mix(hex(PROPS.rock[0]), hex(LANDFORM.scree[0]), 0.5), mix(hex(PROPS.rock[1]), hex(LANDFORM.scree[0]), 0.5)],
];
const CHAR: Tone = [shade(hex(LANDFORM.scorched[2]), 0.9), hex(LANDFORM.scorched[0]), hex(LANDFORM.scorched[1])];

/** 主墙每隔多少米一块、半径（米）；前面矮一排的半径。 */
const STEP = 1.2;
const RADIUS = 1.25;
const FRONT_RADIUS = 0.8;

/** 一块岩柱：底 y0、顶 y1，中心 (x, z)，半径 r。 */
export function addCrag(kit: MeshKit, x: number, z: number, y0: number, y1: number, r: number, seed: number, tone: Tone, cap: Rgb): void {
  const sides = 6 + (seed % 2);
  const k = (n: number) => hash2(seed * 7 + n * 13, seed - n * 31);
  const waist = y0 + (y1 - y0) * (0.45 + k(1) * 0.2);
  const ring = (y: number, size: number, n: number, tilt: number): Vec3[] =>
    Array.from({ length: sides }, (_, i): Vec3 => {
      const a = ((i + k(2) + (k(n * 17 + i) - 0.5) * 0.5) / sides) * Math.PI * 2, d = r * size * (0.82 + k(n * 29 + i * 3) * 0.34);
      return [x + Math.sin(a) * d, y + (k(n * 41 + i) - 0.5) * tilt, z + Math.cos(a) * d];
    });
  const rings = [ring(y0, 1.12, 1, 0), ring(waist, 1, 2, 0.3), ring(waist + 0.12, 0.86, 3, 0.3), ring(y1, 0.78, 4, 0.22)];
  for (let level = 0; level + 1 < rings.length; level += 1) {
    const low = rings[level]!, high = rings[level + 1]!;
    for (let i = 0; i < sides; i += 1) {
      const j = (i + 1) % sides;
      const mid: Vec3 = [(low[i]![0] + low[j]![0]) / 2 - x, 0.25, (low[i]![2] + low[j]![2]) / 2 - z];
      const face = mix(tone[level === 0 ? 0 : 1], tone[level === 0 ? 1 : 2], k(level * 11 + i) * 0.7);
      kit.quad(low[i]!, low[j]!, high[j]!, high[i]!, level === 1 ? tone[2] : face, mid);
    }
  }
  const top = rings[3]!;
  const centre: Vec3 = [x, y1 + 0.08, z];
  for (let i = 0; i < sides; i += 1) kit.tri(centre, top[i]!, top[(i + 1) % sides]!, mix(cap, tone[2], 0.25 + k(50 + i) * 0.3), [0, 1, 0]);
}

/** 一段坎。 */
export function addLedge(kit: MeshKit, ledge: LedgeLine): void {
  const world = worldTerrain();
  let carry = 0;
  for (let i = 0; i + 1 < ledge.points.length; i += 1) {
    const a = ledge.points[i]!, b = ledge.points[i + 1]!, len = Math.hypot(b.x - a.x, b.z - a.z);
    for (; carry < len; carry += STEP) {
      const t = carry / len;
      // 和规则层“这一段挡不挡人”是同一个条件：坎的两头越来越矮，放人过去的地方不立石头。
      if (Math.min(a.drop, b.drop) <= 1) continue;
      const seed = Math.abs(Math.round((a.x + (b.x - a.x) * t) * 19 + (a.z + (b.z - a.z) * t) * 23));
      const k = hash2(seed, seed + 5), off = (k - 0.35) * 0.95;
      const x = a.x + (b.x - a.x) * t + a.upX * off, z = a.z + (b.z - a.z) * t + a.upZ * off;
      const reach = 2.6, high = world.height(x + a.upX * reach, z + a.upZ * reach), low = world.height(x - a.upX * reach, z - a.upZ * reach);
      const ring = Math.min(2, worldRing(x, z)), burnt = scorchedAt(x, z) > 0.45;
      const tone = burnt ? CHAR : ROCK[ring]!, cap = worldGroundColor(x + a.upX * 2.4, z + a.upZ * 2.4);
      // 主墙：大小高矮不一的岩块挤成一片，顶面是坎上那块地的颜色，和坎顶连成一片。
      addCrag(kit, x, z, low - 0.6, high - 0.12 + k * 0.34, RADIUS * (0.72 + hash2(seed + 3, seed) * 0.6), seed, tone, cap);
      // 前面错落的一排矮的：墙不是一刀切的平面。
      if (k > 0.32) {
        const out = 0.75 + hash2(seed + 9, seed - 2) * 0.35, side = (hash2(seed - 4, seed + 8) - 0.5) * 0.9, fx = x - a.upX * out - a.upZ * side, fz = z - a.upZ * out + a.upX * side;
        addCrag(kit, fx, fz, low - 0.6, low + (high - low) * (0.22 + k * 0.42), FRONT_RADIUS * (0.7 + k * 0.45), seed + 31, tone, tone[2]);
      }
      // 坎脚的碎块：离坎的中线不超过走不进去的那一条，不会绊住人。
      if (k > 0.55) {
        const s = 0.3 + (k - 0.55) * 0.7, fx = x - a.upX * (WORLD.ledges.halfThickness + 0.1), fz = z - a.upZ * (WORLD.ledges.halfThickness + 0.1);
        kit.blob(fx, world.height(fx, fz) + s * 0.2, fz, s, s * 0.7, s * 0.85, 6, 3, tone[0], tone[1]);
      }
    }
    carry -= len;
  }
}

export function buildLedgeKit(kit = new MeshKit()): MeshKit {
  for (const ledge of worldTerrain().ledges) addLedge(kit, ledge);
  return kit;
}

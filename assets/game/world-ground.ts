/**
 * 世界地形的地面颜色（顶点色，3 米一格）。一层层往上盖：
 *   四个大环带的主色和斑块（terrain-mesh.ts 的 ringColor，和以前一样）→ 焦土 → 湿地 → 河岸的湿草 → 碎石坡和陡坡露出的石头 → 河滩卵石 / 湖滨沙 → 水底
 * 最后压两层明暗：“比四周高还是低”（山脊亮、谷底和坡脚暗）和“坡朝不朝着光”（把真实光照的反差再加一把）。
 * 镜头是从高处往下看的，光靠影子分不清高低，这是最省、最管用的办法。
 * 颜色在 palette.ts 的 LANDFORM；哪里是什么地貌由规则层的 world-zones.ts 说了算。
 */
import { MAP_RADIUS } from '../sim/config.ts';
import { ringBlend, scorchedAt, screeAt, shoreAt, wetlandAt, worldTerrain } from '../sim/index.ts';
import { hex, mix, shade, type Rgb } from './mesh-kit.ts';
import { CLIFF, LANDFORM } from './palette.ts';
import { ringColor, RING_ARENA, smooth, TERRAIN_CELL, TERRAIN_HALF, valueNoise, type HeightField } from './terrain-mesh.ts';

/** 环与环之间过渡多宽（米）。 */
const RING_BAND = 20;
/** 按高低压明暗：和多远以外的地面比（米）、每高 / 低 1 米亮 / 暗几成、最多亮 / 暗到多少。 */
const RELIEF = { reach: 13, gain: 0.1, darkest: 0.7, brightest: 1.2 } as const;
/** 按坡向压明暗：光从哪边来（屏幕左上，和主光一致）、每 1 的坡度差几成、最多差多少。 */
const FACING = { x: 0.7, z: -0.55, gain: 0.85, most: 0.3 } as const;

type Landform = keyof typeof LANDFORM;
const TONES = Object.fromEntries(Object.entries(LANDFORM).map(([name, t]) => [name, t.map((c) => hex(c))])) as unknown as Readonly<Record<Landform, readonly [Rgb, Rgb, Rgb]>>;

/** 一种地貌的颜色：主色上有亮斑和暗斑，和四环主色的画法一样。 */
function tones(kind: Landform, x: number, z: number, size: number): Rgb {
  const [base, light, dark] = TONES[kind];
  const v = valueNoise(x + 137, z - 911, size) * 0.65 + valueNoise(x - 421, z + 58, size * 0.4) * 0.35;
  return mix(mix(base, light, smooth(0.52, 0.72, v)), dark, smooth(0.46, 0.28, v));
}

/** 这一处比 RELIEF.reach 米以外的四周高多少（米）。 */
export function prominence(x: number, z: number): number {
  const { height } = worldTerrain(), d = RELIEF.reach, k = d * 0.7071;
  return height(x, z) - (height(x + d, z) + height(x - d, z) + height(x, z + d) + height(x, z - d) + height(x + k, z + k) + height(x - k, z - k) + height(x + k, z - k) + height(x - k, z + k)) / 8;
}

/** 把一种地貌的浓淡（0～1）打碎一点：过渡带是一块块咬进去的，不是喷枪喷出来的一片虚。 */
function ragged(amount: number, x: number, z: number): number {
  if (amount <= 0 || amount >= 1) return amount;
  return smooth(0.2, 0.8, amount + (valueNoise(x + 77, z + 19, 6.5) - 0.5) * 0.75 * (1 - Math.abs(amount * 2 - 1)));
}

/**
 * (x, z) 处各种地貌各有几成（0～1，已经打碎过边）。颜色（下面的 worldGroundColor）和地表细节的权重（ground-weights.ts）都从这里取，
 * 所以“颜色变了的地方”和“质地变了的地方”永远是同一条边。
 */
export interface Landforms {
  /** 原野、废堡两个环带（古林 = 两个都是 0）。 */
  readonly plains: number;
  readonly ruins: number;
  /** 王座场地。 */
  readonly arena: number;
  /** 焦土 / 湿地 / 河岸的湿草 / 碎石坡和陡坡露出的石头。 */
  readonly burnt: number;
  readonly wet: number;
  readonly lush: number;
  readonly rock: number;
  /** 水边的滩（河滩卵石或湖滨沙，lake 说是哪一种）；水底。 */
  readonly beach: number;
  readonly lake: boolean;
  readonly bed: number;
  /** 离水多远（米，水里是负的）。 */
  readonly water: number;
  /** 地图边上的断崖。 */
  readonly cliff: number;
}

export function landformAt(x: number, z: number): Landforms {
  const world = worldTerrain();
  const r = Math.hypot(x, z);
  const { plains, ruins } = ringBlend(x, z, RING_BAND);
  const arena = 1 - smooth(RING_ARENA - 0.006, RING_ARENA + 0.006, r / MAP_RADIUS);
  const burnt = ragged(scorchedAt(x, z), x, z);
  const wet = ragged(wetlandAt(x, z), x, z);
  const water = world.waterDistance(x, z);
  const lush = ragged(shoreAt(x, z, 19), x, z) * (1 - burnt) * (1 - wet * 0.6);
  const rock = ragged(screeAt(x, z), x, z);
  // 水边的一条：河滩是卵石，湖滨是沙，湿地没有滩。
  const lake = water < 5 && shoreIsLake(x, z) > 0.5;
  const beach = water < 5 ? (1 - smooth(lake ? 2.2 : 0.8, lake ? 5 : 2.8, water)) * (1 - wet) : 0;
  const bed = water < 0.6 ? 1 - smooth(-0.6, 0.6, water) : 0;
  const cliff = r > MAP_RADIUS - 1 ? smooth(MAP_RADIUS - 1, MAP_RADIUS + 3, r) : 0;
  return { plains, ruins, arena, burnt, wet, lush, rock, beach, lake, bed, water, cliff };
}

export function worldGroundColor(x: number, z: number): Rgb {
  const world = worldTerrain();
  const r = Math.hypot(x, z);
  const { plains, ruins, arena, burnt, wet, lush, rock, beach, lake, bed, water, cliff } = landformAt(x, z);
  let color = mix(ringColor(0, x, z), ringColor(1, x, z), plains);
  color = mix(color, ringColor(2, x, z), ruins);
  if (burnt > 0) color = mix(color, tones('scorched', x, z, 13), burnt * 0.94);
  if (wet > 0) color = mix(color, tones('wetland', x, z, 11), wet * 0.9);
  if (lush > 0) color = mix(color, tones('meadow', x, z, 12), lush * 0.72);
  if (rock > 0) color = mix(color, tones('scree', x, z, 8), rock * (1 - burnt * 0.5) * 0.9);
  if (water < 5) color = mix(color, tones(lake ? 'sand' : 'gravel', x, z, 6), beach * 0.85);
  if (water < 0.6) {
    const [bedTone, bedLight, bedDeep] = TONES.bed;
    const depth = world.waterLevel(x, z) - world.height(x, z);
    color = mix(color, mix(mix(bedTone, bedLight, valueNoise(x, z, 4)), bedDeep, smooth(0.3, 1.9, depth)), bed);
  }
  color = mix(color, ringColor(3, x, z), arena);
  // 高低的明暗：王庭的石板地不参与。
  const e = 3, dx = (world.height(x + e, z) - world.height(x - e, z)) / (2 * e), dz = (world.height(x, z + e) - world.height(x, z - e)) / (2 * e);
  const facing = Math.min(FACING.most, Math.max(-FACING.most, (-dx * FACING.x - dz * FACING.z) * FACING.gain));
  const lift = Math.min(RELIEF.brightest, Math.max(RELIEF.darkest, 1 + prominence(x, z) * RELIEF.gain)) * (1 + facing);
  color = shade(color, 1 + (lift - 1) * (1 - arena) * smooth(-0.5, 2, water));
  if (r > MAP_RADIUS - 1) {
    const depth = (r - MAP_RADIUS - 4) / 34;
    color = mix(color, hex(CLIFF.top), cliff);
    color = mix(color, hex(CLIFF.side), smooth(0, 0.35, depth));
    color = mix(color, hex(CLIFF.deep), smooth(0.35, 1, depth));
  }
  return color;
}

/** 这一处的水边是湖岸（1）还是河岸（0）：看离最近的河中线够不够远。 */
function shoreIsLake(x: number, z: number): number {
  for (const river of worldTerrain().rivers) {
    for (const p of river.points) if (Math.hypot(p.x - x, p.z - z) < p.wide + 7) return 0;
  }
  return 1;
}

/** (x, z) 处地面网格上真正画出来的颜色：3 米一格的顶点色插值，再按坡度压暗（和 terrain-mesh.ts 的 buildChunk 同一个算法）。贴在地上要和地面同色的东西用它。 */
export function meshGroundColor(field: HeightField, x: number, z: number): Rgb {
  const cell = (v: number) => Math.floor((v + TERRAIN_HALF) / TERRAIN_CELL);
  const i = cell(x), j = cell(z), tx = (x + TERRAIN_HALF) / TERRAIN_CELL - i, tz = (z + TERRAIN_HALF) / TERRAIN_CELL - j;
  const corner = (di: number, dj: number): Rgb => {
    const key = (j + dj) * 1000 + i + di, known = vertexColors.get(key);
    if (known !== undefined) return known;
    const cx = -TERRAIN_HALF + (i + di) * TERRAIN_CELL, cz = -TERRAIN_HALF + (j + dj) * TERRAIN_CELL;
    const dx = (field.sample(cx + TERRAIN_CELL, cz) - field.sample(cx - TERRAIN_CELL, cz)) / (2 * TERRAIN_CELL), dz = (field.sample(cx, cz + TERRAIN_CELL) - field.sample(cx, cz - TERRAIN_CELL)) / (2 * TERRAIN_CELL);
    const color = shade(worldGroundColor(cx, cz), 1 - Math.min(1, Math.hypot(dx, dz) * 0.6) * 0.25);
    vertexColors.set(key, color);
    return color;
  };
  const c00 = corner(0, 0), c11 = corner(1, 1);
  if (tx >= tz) {
    const c10 = corner(1, 0);
    return [0, 1, 2].map((k) => c00[k]! + tx * (c10[k]! - c00[k]!) + tz * (c11[k]! - c10[k]!)) as unknown as Rgb;
  }
  const c01 = corner(0, 1);
  return [0, 1, 2].map((k) => c00[k]! + tz * (c01[k]! - c00[k]!) + tx * (c11[k]! - c01[k]!)) as unknown as Rgb;
}
/** 算过的顶点颜色（地形每局一样，只算一次）。 */
const vertexColors = new Map<number, Rgb>();

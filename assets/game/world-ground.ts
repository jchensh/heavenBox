/**
 * 世界地形的地面颜色（顶点色，3 米一格）。一层层往上盖：
 *   四个大环带的主色和斑块（terrain-mesh.ts 的 ringColor，和以前一样）→ 焦土 → 湿地 → 河岸的湿草 → 碎石坡和陡坡露出的石头 → 河滩卵石 / 湖滨沙 → 水底
 * 最后按“比四周高还是低”再压一层明暗：山脊亮一点、谷底和坡脚暗一点。镜头是从高处往下看的，光靠影子分不清高低，这一层是最省、最管用的办法。
 * 颜色在 palette.ts 的 LANDFORM；哪里是什么地貌由规则层的 world-zones.ts 说了算。
 */
import { MAP_RADIUS } from '../sim/config.ts';
import { ringBlend, scorchedAt, screeAt, shoreAt, wetlandAt, worldTerrain } from '../sim/index.ts';
import { hex, mix, shade, type Rgb } from './mesh-kit.ts';
import { CLIFF, LANDFORM } from './palette.ts';
import { ringColor, RING_ARENA, smooth, valueNoise } from './terrain-mesh.ts';

/** 环与环之间过渡多宽（米）。 */
const RING_BAND = 20;
/** 按高低压明暗：和多远以外的地面比（米）、每高 / 低 1 米亮 / 暗几成、最多亮 / 暗到多少。 */
const RELIEF = { reach: 13, gain: 0.1, darkest: 0.7, brightest: 1.2 } as const;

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

export function worldGroundColor(x: number, z: number): Rgb {
  const world = worldTerrain();
  const r = Math.hypot(x, z);
  const { plains, ruins } = ringBlend(x, z, RING_BAND);
  let color = mix(ringColor(0, x, z), ringColor(1, x, z), plains);
  color = mix(color, ringColor(2, x, z), ruins);
  const arena = 1 - smooth(RING_ARENA - 0.006, RING_ARENA + 0.006, r / MAP_RADIUS);
  const burnt = scorchedAt(x, z);
  if (burnt > 0) color = mix(color, tones('scorched', x, z, 13), burnt * 0.94);
  const wet = wetlandAt(x, z);
  if (wet > 0) color = mix(color, tones('wetland', x, z, 11), wet * 0.9);
  const water = world.waterDistance(x, z);
  const lush = shoreAt(x, z, 19) * (1 - burnt) * (1 - wet * 0.6);
  if (lush > 0) color = mix(color, tones('meadow', x, z, 12), lush * 0.72);
  const rock = screeAt(x, z);
  if (rock > 0) color = mix(color, tones('scree', x, z, 8), rock * (1 - burnt * 0.5) * 0.9);
  // 水边的一条：河滩是卵石，湖滨是沙，湿地没有滩。
  if (water < 5) {
    const lake = shoreIsLake(x, z);
    const beach = tones(lake > 0.5 ? 'sand' : 'gravel', x, z, 6);
    color = mix(color, beach, (1 - smooth(lake > 0.5 ? 2.2 : 0.8, lake > 0.5 ? 5 : 2.8, water)) * (1 - wet) * 0.85);
  }
  if (water < 0.6) {
    const [bed, bedLight, bedDeep] = TONES.bed;
    const depth = world.waterLevel(x, z) - world.height(x, z);
    color = mix(color, mix(mix(bed, bedLight, valueNoise(x, z, 4)), bedDeep, smooth(0.3, 1.9, depth)), 1 - smooth(-0.6, 0.6, water));
  }
  color = mix(color, ringColor(3, x, z), arena);
  // 高低的明暗：王庭的石板地不参与。
  const lift = Math.min(RELIEF.brightest, Math.max(RELIEF.darkest, 1 + prominence(x, z) * RELIEF.gain));
  color = shade(color, 1 + (lift - 1) * (1 - arena) * smooth(-0.5, 2, water));
  if (r > MAP_RADIUS - 1) {
    const depth = (r - MAP_RADIUS - 4) / 34;
    color = mix(color, hex(CLIFF.top), smooth(MAP_RADIUS - 1, MAP_RADIUS + 3, r));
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

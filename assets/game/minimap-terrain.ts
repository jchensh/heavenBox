/**
 * 小地图的地形底图：河、湖、桥、浅滩、路、岩坎、地貌和高低明暗，全都从规则层的世界地形（sim/world-terrain.ts）推出来，和场景是同一份数据。
 * 在引擎这边画（HUD 不直接读规则层）：HUD 要一次，这里画一次、整张发过去（shared/minimap-terrain-message.ts），HUD 之后每帧贴上去（ui/minimap.ts）。
 * 比地面本身压暗两三成：它是垫在怪物点、玩家、圈线下面的底，不能抢。王座在最亮的高处，越往外越暗，一眼看得出中间高、边上低。
 */
import type { MinimapTerrainImage } from '../shared/minimap-terrain-message.ts';
import { MAP_RADIUS } from '../sim/config.ts';
import { BOSS_ARENA_RADIUS, scorchedAt, screeAt, wetlandAt, worldRing, worldTerrain } from '../sim/index.ts';

type Rgb = readonly [number, number, number];
const c = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** 地面（下标 = 环带）和几种地貌。 */
const GROUND: readonly Rgb[] = [c('#35552c'), c('#756b39'), c('#5a5852'), c('#4a3a33')];
const SCORCHED = c('#46291f'), WETLAND = c('#30452f'), SCREE = c('#6d675f');
export const MINIMAP_WATER = { deep: '#256f8c', shallow: '#4f9aa0', bridge: '#f0cf8c' } as const;
const DEEP = c(MINIMAP_WATER.deep), SHALLOW = c(MINIMAP_WATER.shallow), BRIDGE = c(MINIMAP_WATER.bridge);
const ROAD = c('#a48f64'), LEDGE = c('#15110f'), LEDGE_TOP = c('#a59c8d');
/** 光从左上来（地图画高低的老规矩，看着才是凸的；场景里的主光在左下）；坡面明暗的力度。 */
const LIGHT = { x: 0.62, z: 0.5, gain: 1.5 } as const;

/** (x, z) 在小地图上是什么颜色。 */
export function terrainPixel(x: number, z: number): Rgb {
  const world = worldTerrain();
  const water = world.waterDistance(x, z), blocked = world.blockedDistance(x, z);
  for (const b of world.crossings) {
    if (b.kind !== 'bridge') continue;
    const rx = x - b.x, rz = z - b.z;
    // 桥在图上只有几个像素，画粗一点才找得到。
    if (Math.abs(rx * b.dx + rz * b.dz) < b.half + 1 && Math.abs(rx * b.dz - rz * b.dx) < 4.6) return BRIDGE;
  }
  if (water < 0) return mix(SHALLOW, DEEP, blocked < 0 ? 1 : 0.15);
  if (blocked < 0.5) return LEDGE;
  const h = world.height(x, z), e = 3;
  let color = GROUND[worldRing(x, z)]!;
  color = mix(color, SCREE, screeAt(x, z) * 0.55);
  color = mix(color, SCORCHED, scorchedAt(x, z) * 0.85);
  color = mix(color, WETLAND, wetlandAt(x, z) * 0.8);
  if (x * x + z * z < BOSS_ARENA_RADIUS * BOSS_ARENA_RADIUS) color = GROUND[3]!;
  else if (world.roadDistance(x, z) < 1.9) color = mix(color, ROAD, 0.62);
  const dx = (world.height(x + e, z) - world.height(x - e, z)) / (2 * e), dz = (world.height(x, z + e) - world.height(x, z - e)) / (2 * e);
  // 朝着光的坡亮、背着光的坡暗；再按高度整体提亮。
  const slope = Math.min(1.45, Math.max(0.5, 1 + (-dx * LIGHT.x - dz * LIGHT.z) * LIGHT.gain));
  const lift = 0.78 + (Math.min(31, h) / 31) * 0.5;
  color = [color[0] * slope * lift, color[1] * slope * lift, color[2] * slope * lift];
  // 坎顶一条亮边：哪边高一眼就知道。
  if (blocked < 3 && water > 6) {
    const up = h > world.height(x + dx * -6, z + dz * -6) + 0.8;
    if (up) color = mix(color, LEDGE_TOP, 0.35);
  }
  return color;
}

/** 整张底图的像素（RGBA，北朝上、+X 在左，和小地图同向）；地图外是透明的。 */
export function terrainPixels(size: number, mapRadius: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      const x = -((i + 0.5) / size - 0.5) * 2 * mapRadius, z = -((j + 0.5) / size - 0.5) * 2 * mapRadius;
      if (x * x + z * z > mapRadius * mapRadius) continue;
      const [r, g, b] = terrainPixel(x, z), at = (j * size + i) * 4;
      out[at] = r;
      out[at + 1] = g;
      out[at + 2] = b;
      out[at + 3] = 255;
    }
  }
  return out;
}

/** 底图的边长（像素）：地图直径 600 米，约 1.4 米一个像素，放大到 5 倍时也还认得出桥。 */
export const TERRAIN_IMAGE_SIZE = 420;

let painted: Uint8ClampedArray | null = null;
/** 发给 HUD 的那条消息（底图每局一样，只画一次）。 */
export function minimapTerrainMessage(): MinimapTerrainImage {
  painted ??= terrainPixels(TERRAIN_IMAGE_SIZE, MAP_RADIUS);
  return { type: 'br-minimap', kind: 'terrain', size: TERRAIN_IMAGE_SIZE, pixels: painted };
}

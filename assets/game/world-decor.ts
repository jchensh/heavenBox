/**
 * 世界地形上的地面小件怎么撒（哪里放什么；怎么画还是 ground-decor.ts 的那一套）。
 * 和旧规划（planDecor）的不同：
 *  - 按地貌换内容，不只看环带：湿地是高高的芦苇和烂木头，河滩和碎石坡是石头，焦土上只有焦木和碎炭，河岸的草最密；
 *  - 水里、桥上、路中间不放东西；路沿着规则层的路（worldTerrain().roads）铺，不再是五条直通中心的；
 *  - 中环不再放代码拼的橙色灌木（没有对应的模型，摆在一堆正式素材里很突兀），换成枯草。
 */
import { MAP_RADIUS } from '../sim/config.ts';
import { ringBlend, scorchedAt, screeAt, shoreAt, wetlandAt, worldRing, worldTerrain } from '../sim/index.ts';
import type { Obstacle } from '../sim/types.ts';
import type { GroundStyle } from './env-props.ts';
import {
  BUSH, DECOR_GRID, DRY_GRASS, GRASS, MOSS_GRASS, PATCH_TONES, PATH_LIFT, PATH_TONES, PEBBLE, RUBBLE, STEP_DEPTH, TRUNK, type DecorItem, type DecorKind, type Tone,
} from './ground-decor.ts';
import { hex, mix, shade } from './mesh-kit.ts';
import type { Point2 } from './ground-patch.ts';
import { LANDFORM, PATH } from './palette.ts';
import { hash2, RING_ARENA, TERRAIN_CELL, TERRAIN_HALF, valueNoise, type HeightField } from './terrain-mesh.ts';
import { worldBridges } from './world-field.ts';
import { meshGroundColor, worldGroundColor } from './world-ground.ts';

/** 候选位置的间距（米）；和旧规划一样，画面的疏密不变。 */
const SPACING = 3.6;
const PATCH_SPACING = 12;
/** 路面从外到里三层：半宽（米）、里面掺几成路的颜色（其余是地面本来的颜色）。 */
const PATH_LAYERS: readonly (readonly [number, number])[] = [[2.25, 0.42], [1.7, 0.74], [1.1, 1]];
const PATH_HALF = PATH_LAYERS[0]![0];
/** 土坎：每升高多少米一道；坡度在这之间才有；最高多少米。 */
const STEP = { every: 1.45, from: 0.17, full: 0.32, high: 0.34 } as const;

const REED: Tone = [hex('#4a4a26'), hex('#7c7a3a'), hex('#b5a75e')];
const SEDGE: Tone = [hex('#24381f'), hex('#48642f'), hex('#7d9148')];
const CHAR: Tone = [hex('#17120f'), hex('#2b2320'), hex('#453832')];
const SCREE: Tone = [hex(LANDFORM.scree[2]), hex(LANDFORM.scree[0]), hex(LANDFORM.scree[1])];
const GRAVEL: Tone = [hex(LANDFORM.gravel[2]), hex(LANDFORM.gravel[0]), hex(LANDFORM.gravel[1])];
const SCORCHED_PATH = mix(hex(LANDFORM.scorched[1]), hex(PATH[2]), 0.35);
const WET_PATH = shade(hex(PATH[0]), 0.72);

const cellOf = (v: number): number => Math.min(DECOR_GRID - 1, Math.max(0, Math.floor(((v + MAP_RADIUS) / (MAP_RADIUS * 2)) * DECOR_GRID)));
const cellAt = (x: number, z: number): number => cellOf(z) * DECOR_GRID + cellOf(x);

/** 路面在 (x, z) 处的颜色。 */
function pathColor(x: number, z: number) {
  const { plains, ruins } = ringBlend(x, z, 34);
  const base = mix(mix(PATH_TONES[0]!, PATH_TONES[1]!, plains * 0.8), PATH_TONES[2]!, ruins);
  // 踩出来的土路：掺一点脚下的地面色，不要一条鲜亮的橙带子。
  return mix(mix(mix(base, WET_PATH, wetlandAt(x, z) * 0.7), SCORCHED_PATH, scorchedAt(x, z)), worldGroundColor(x, z), 0.12);
}

export function planWorldDecor(field: HeightField, obstacles: readonly Obstacle[]): DecorItem[] {
  const world = worldTerrain();
  const items: DecorItem[] = [];
  const solid = obstacles.filter((o) => o.kind !== 'tree');
  const inSolid = (x: number, z: number, scale: number, pad: number): boolean => solid.some((o) => (x - o.x) * (x - o.x) + (z - o.z) * (z - o.z) < (o.r * scale + pad) * (o.r * scale + pad));
  const limit = MAP_RADIUS - 1.5;
  const summit = RING_ARENA * MAP_RADIUS + 0.5;
  const steps = Math.floor((MAP_RADIUS * 2) / SPACING);
  for (let j = 0; j < steps; j += 1) {
    for (let i = 0; i < steps; i += 1) {
      const pick = hash2(i * 3 + 11, j * 3 - 5);
      if (pick > 0.64) continue;
      const x = -MAP_RADIUS + (i + 0.15 + hash2(i, j) * 0.7) * SPACING;
      const z = -MAP_RADIUS + (j + 0.15 + hash2(j + 977, i - 311) * 0.7) * SPACING;
      const r = Math.hypot(x, z);
      if (r > limit || r < summit) continue;
      const water = world.waterDistance(x, z), wet = wetlandAt(x, z);
      const rnd = hash2(i * 7 + 3, j * 5 + 1);
      const put = (kind: DecorKind, more: Partial<DecorItem> = {}) => items.push({ kind, cell: cellAt(x, z), ring: Math.min(2, worldRing(x, z)), x, y: field.sample(x, z), z, rnd, scale: 1, ...more });
      /** 一片芦苇：三四簇细的挤在一起（一簇放大两倍会像爪子）。 */
      const reeds = (scale: number) => {
        for (let n = 0; n < 3 + Math.floor(rnd * 1.99); n += 1) {
          const turn = rnd * 6 + n * 2.1, d = n === 0 ? 0 : 0.35 + n * 0.08, rx = x + Math.sin(turn) * d, rz = z + Math.cos(turn) * d;
          put('tuft', { tone: REED, x: rx, y: field.sample(rx, rz), z: rz, rnd: hash2(i * 3 + n, j - n * 5), scale: scale * (0.85 + hash2(j + n, i) * 0.35) });
        }
      };
      // 浅水里：湿地和溪边长芦苇，别处什么都不放。
      if (water < 0.35) {
        if (water > -1.5 && world.blockedDistance(x, z) > 0.5 && world.roadDistance(x, z) > 2.8 && pick < (wet > 0.3 ? 0.42 : 0.12)) reeds(1.25);
        continue;
      }
      if (world.roadDistance(x, z) < 2.7 || inSolid(x, z, 1, 0.3)) continue;
      const burnt = scorchedAt(x, z), rock = screeAt(x, z), shore = shoreAt(x, z, 9);
      if (burnt > 0.45) {
        if (pick < 0.09) put('pebble', { tone: CHAR });
        else if (pick < 0.15) put('root', { tone: CHAR });
        else if (pick < 0.2) put('block', { tone: CHAR });
      } else if (wet > 0.35) {
        if (pick < 0.2) reeds(1.15);
        else if (pick < 0.36) put('tuft', { tone: SEDGE, scale: 1.05 + rnd * 0.4 });
        else if (pick < 0.42) put('root', { tone: TRUNK });
        else if (pick < 0.46) put('mushrooms');
      } else if (rock > 0.5) {
        if (pick < 0.2) put('pebble', { tone: SCREE });
        else if (pick < 0.34) put('block', { tone: SCREE });
        else if (pick < 0.4) put('tuft', { tone: DRY_GRASS, scale: 0.7 + rnd * 0.3 });
      } else if (shore > 0.25) {
        if (water < 2.6 && pick < 0.34) put('pebble', { tone: GRAVEL });
        else if (pick < 0.3) put('tuft', { tone: SEDGE, scale: 1 + rnd * 0.45 });
        else if (pick < 0.36) put('flower', { flower: Math.floor(rnd * 2.99), scale: 0.6 + rnd * 0.2 });
        else if (pick < 0.44) put('pebble', { tone: GRAVEL });
      } else if (worldRing(x, z) === 0) {
        if (pick < 0.36) put('tuft', { tone: GRASS, scale: 0.75 + rnd * 0.35 });
        else if (pick < 0.42) put('root', { tone: TRUNK });
        else if (pick < 0.47) {
          const kind = Math.floor(rnd * 2.99), count = 2 + Math.floor(hash2(i, j * 13) * 2.99);
          for (let f = 0; f < count; f += 1) {
            const a = rnd * 6 + f * 2.2, d = f === 0 ? 0 : 0.42 + hash2(i + f, j) * 0.3, fx = x + Math.sin(a) * d, fz = z + Math.cos(a) * d;
            put('flower', { x: fx, y: field.sample(fx, fz), z: fz, flower: kind, scale: 0.55 + hash2(i, j + f) * 0.25 });
          }
        } else if (pick < 0.55) put('pebble', { tone: PEBBLE[0]! });
        else if (pick < 0.61) put('bush', { tone: BUSH, scale: 0.8 + rnd * 0.4 });
        else put('mushrooms');
      } else if (worldRing(x, z) === 1) {
        if (pick < 0.27) put('tuft', { tone: DRY_GRASS, scale: 0.95 + rnd * 0.45 });
        else if (pick < 0.34) put('leaves');
        else if (pick < 0.42) put('pebble', { tone: PEBBLE[1]! });
        else if (pick < 0.46) put('block', { tone: RUBBLE });
        else if (pick < 0.5) put('root', { tone: TRUNK });
      } else if (pick < 0.16) put('tuft', { tone: MOSS_GRASS, scale: 0.6 + rnd * 0.3 });
      else if (pick < 0.28) put('pebble', { tone: PEBBLE[2]! });
      else if (pick < 0.37) put('pebble', { tone: RUBBLE });
      else if (pick < 0.48) put('block', { tone: RUBBLE });
    }
  }
  // 每棵树、每块石头脚下围一小圈东西。
  for (const o of obstacles) {
    if (o.kind === 'ruin') continue;
    const seed = hash2(Math.round(o.x * 11), Math.round(o.z * 11));
    const count = o.kind === 'tree' ? 2 : 3;
    for (let n = 0; n < count; n += 1) {
      const k = hash2(Math.round(o.x * 5) + n * 13, Math.round(o.z * 5) - n * 7);
      const a = seed * 6.3 + (n / count) * Math.PI * 2 + k, d = o.r + 0.55 + k * 1.1;
      const x = o.x + Math.sin(a) * d, z = o.z + Math.cos(a) * d;
      if (Math.hypot(x, z) > limit || world.waterDistance(x, z) < 0.3 || world.roadDistance(x, z) < 2 || inSolid(x, z, 1, 0.1)) continue;
      const ring = Math.min(2, worldRing(x, z)), kind = (n + Math.floor(seed * 4)) % 4;
      const put = (what: DecorKind, more: Partial<DecorItem> = {}) => items.push({ kind: what, cell: cellAt(o.x, o.z), ring, x, y: field.sample(x, z), z, rnd: k, scale: 1, ...more });
      if (screeAt(x, z) > 0.5) put('pebble', { tone: SCREE });
      else if (ring === 0) {
        if (kind === 0) put('bush', { tone: BUSH, scale: 0.75 + k * 0.4 });
        else if (kind === 1) put('mushrooms');
        else if (kind === 2) put('flower', { flower: Math.floor(k * 2.99), scale: 0.6 + k * 0.2 });
        else put('tuft', { tone: GRASS, scale: 1 + k * 0.3 });
      } else if (ring === 1) {
        if (kind === 1) put('leaves');
        else if (kind === 2) put('pebble', { tone: PEBBLE[1]! });
        else put('tuft', { tone: DRY_GRASS, scale: 0.9 + k * 0.3 });
      } else if (kind === 0) put('tuft', { tone: MOSS_GRASS, scale: 0.7 + k * 0.3 });
      else put('pebble', { tone: kind === 1 ? RUBBLE : PEBBLE[2]! });
    }
  }
  // 贴地的色斑：地貌自己有颜色的地方（焦土、湿地、碎石坡、水边）不铺。
  const patchSteps = Math.floor((MAP_RADIUS * 2) / PATCH_SPACING);
  for (let j = 0; j < patchSteps; j += 1) {
    for (let i = 0; i < patchSteps; i += 1) {
      const pick = hash2(i * 5 - 23, j * 7 + 41);
      if (pick > 0.66) continue;
      const x = -MAP_RADIUS + (i + 0.1 + hash2(i + 61, j - 7) * 0.8) * PATCH_SPACING;
      const z = -MAP_RADIUS + (j + 0.1 + hash2(j - 19, i + 87) * 0.8) * PATCH_SPACING;
      const rnd = hash2(i * 11 + 1, j * 13 + 5), radius = 1.8 + rnd * 2, reach = radius * 1.6, r = Math.hypot(x, z);
      if (r + reach > MAP_RADIUS - 2 || r - reach < summit + 1 || inSolid(x, z, 0.5, reach)) continue;
      if (world.waterDistance(x, z) < reach + 4 || world.roadDistance(x, z) < reach + 1.5 || scorchedAt(x, z) > 0.1 || wetlandAt(x, z) > 0.1 || screeAt(x, z) > 0.2) continue;
      const ring = Math.min(2, worldRing(x, z)), tones = PATCH_TONES[ring]!;
      // 掺一半脚下的地面色：只是“这一片草不一样”，不是贴在地上的一个圆片。
      const ground = worldGroundColor(x, z), color = mix(tones[pick < 0.2 ? 0 : pick < 0.36 ? 1 : pick < 0.52 ? 2 : 3]!, ground, 0.5);
      items.push({ kind: 'patch', cell: cellAt(x, z), ring, x, y: 0, z, rnd, scale: radius, color, edge: mix(color, ground, 0.55) });
    }
  }
  // 路：一节节接起来的带子，两边不齐；中间一条踩得更实的浅色。桥面上、水里和石头底下不铺。
  const bridges = worldBridges();
  world.roads.forEach((line, k) => {
    const width = (i: number, side: number, half: number): Point2 => {
      const p = line[i]!, a = line[Math.max(0, i - 1)]!, b = line[Math.min(line.length - 1, i + 1)]!, len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const w = half * (0.86 + hash2(Math.round(p.x * 3) + side * 7, Math.round(p.z * 3) + k) * 0.3);
      return [p.x + ((b.z - a.z) / len) * w * side, p.z - ((b.x - a.x) / len) * w * side];
    };
    for (let i = 0; i + 1 < line.length; i += 1) {
      const a = line[i]!, b = line[i + 1]!, x = (a.x + b.x) / 2, z = (a.z + b.z) / 2, r = Math.hypot(x, z);
      if (r > MAP_RADIUS - 4 || r < summit + 1.5 || inSolid(x, z, 0.5, PATH_HALF)) continue;
      const onBridge = bridges.some((c) => Math.abs((x - c.x) * c.dx + (z - c.z) * c.dz) < c.half + 0.2 && Math.abs((x - c.x) * c.dz - (z - c.z) * c.dx) < 4);
      // 浅溪照样铺过去（隔着水看得见水底的路），深水上只有桥。
      if (onBridge || world.blockedDistance(x, z) < 1.2) continue;
      const base = { kind: 'path' as const, cell: cellAt(x, z), ring: Math.min(2, worldRing(x, z)), x, y: 0, z, rnd: 0, scale: PATH_HALF };
      const color = pathColor(x, z), ground = worldGroundColor(x, z);
      // 上山的路到王座跟前慢慢没进焦土里，出生点那一头也是：不是齐刷刷切断的一条带子。
      const fade = Math.min(1, Math.max(0, (r - summit - 3) / 14)) * Math.min(1, Math.max(0, Math.min(i, line.length - 2 - i) / 10 + (r < 200 ? 1 : 0)));
      // 从外到里三层，颜色从地面慢慢变成路：没有一道硬边。
      PATH_LAYERS.forEach(([half, blend], layer) => {
        items.push({ ...base, color: mix(ground, color, blend * fade), outline: [width(i, -1, half), width(i + 1, -1, half), width(i + 1, 1, half), width(i, 1, half)], lift: PATH_LIFT - 0.022 + layer * 0.011 });
      });
    }
  });
  planTurfSteps(field, items);
  return items;
}

/** 坡面上顺着等高线的土坎。沿地形的三角面切等高线，所以每一小段首尾相接；高低处处不同，断断续续。 */
function planTurfSteps(field: HeightField, items: DecorItem[]): void {
  const world = worldTerrain();
  const count = (TERRAIN_HALF * 2) / TERRAIN_CELL;
  const at = (i: number) => -TERRAIN_HALF + i * TERRAIN_CELL;
  // 等高线本身弯一弯，不是一圈圈整齐的靶子。
  const height = (x: number, z: number) => field.sample(x, z) + (valueNoise(x + 60, z - 20, 14) - 0.5) * 1.5;
  /** 这一处的土坎有多高：太平、太靠近路和水和岩坎、和噪声说“这里断开”的地方是 0。 */
  const strength = (x: number, z: number): number => {
    const slope = world.slope(x, z);
    if (slope < STEP.from) return 0;
    const open = Math.min(1, Math.max(0, (world.waterDistance(x, z) - 4) / 3)) * Math.min(1, Math.max(0, (world.roadDistance(x, z) - 2.6) / 2)) * Math.min(1, Math.max(0, (world.blockedDistance(x, z) - 2.2) / 2));
    const patchy = Math.min(1, Math.max(0, (valueNoise(x - 210, z + 330, 12) - 0.4) / 0.24));
    return open * patchy * Math.min(1, (slope - STEP.from) / (STEP.full - STEP.from)) * STEP.high;
  };
  const uphill = (x: number, z: number): Point2 => {
    const e = 2, dx = field.sample(x + e, z) - field.sample(x - e, z), dz = field.sample(x, z + e) - field.sample(x, z - e), len = Math.hypot(dx, dz) || 1;
    return [dx / len, dz / len];
  };
  const far = MAP_RADIUS - 5, close = RING_ARENA * MAP_RADIUS + 16;
  for (let j = 0; j < count; j += 1) {
    for (let i = 0; i < count; i += 1) {
      const x0 = at(i), z0 = at(j), r = Math.hypot(x0, z0);
      if (r > far || r < close || world.slope(x0 + 1.5, z0 + 1.5) < STEP.from) continue;
      const corner = (di: number, dj: number) => ({ x: x0 + di * TERRAIN_CELL, z: z0 + dj * TERRAIN_CELL, h: height(x0 + di * TERRAIN_CELL, z0 + dj * TERRAIN_CELL) });
      const p00 = corner(0, 0), p10 = corner(1, 0), p01 = corner(0, 1), p11 = corner(1, 1);
      for (const tri of [[p00, p11, p10], [p00, p01, p11]] as const) {
        const low = Math.min(tri[0].h, tri[1].h, tri[2].h), high = Math.max(tri[0].h, tri[1].h, tri[2].h);
        for (let level = Math.ceil(low / STEP.every) * STEP.every; level < high; level += STEP.every) {
          const cut: Point2[] = [];
          for (let e = 0; e < 3; e += 1) {
            const p = tri[e]!, q = tri[(e + 1) % 3]!;
            if (p.h < level === q.h < level) continue;
            const t = (level - p.h) / (q.h - p.h);
            cut.push([p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t]);
          }
          if (cut.length !== 2) continue;
          const [a, b] = cut as [Point2, Point2], ha = strength(a[0], a[1]), hb = strength(b[0], b[1]);
          if (ha + hb < 0.06 || Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05) continue;
          const x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2, ua = uphill(a[0], a[1]), ub = uphill(b[0], b[1]);
          const ground = (p: Point2, up: Point2) => meshGroundColor(field, p[0] + up[0] * STEP_DEPTH, p[1] + up[1] * STEP_DEPTH);
          items.push({
            kind: 'step', cell: cellAt(x, z), ring: Math.min(2, worldRing(x, z)), x, y: 0, z, rnd: 0, scale: 1,
            step: { line: [a, b, ua, ub], high: [ha, hb], ground: [ground(a, ua), ground(b, ub), meshGroundColor(field, a[0], a[1]), meshGroundColor(field, b[0], b[1])] },
          });
        }
      }
    }
  }
}

/** 游戏用的地貌（交给 env-props.ts）。 */
export const WORLD_STYLE: GroundStyle = { ring: worldRing, planDecor: planWorldDecor, ruinSlab: false };

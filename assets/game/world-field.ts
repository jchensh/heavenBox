/**
 * 世界地形的高度场（画面层用的那一份）：规则层的高度表（sim/world-terrain.ts）按 3 米一格取点，加上地图外的断崖。
 *  - ground：露在外面的地面（桥底下是河床）。铺地面贴花、摆树摆石头用它；
 *  - 本身的 sample：人和怪踩的那一层——桥上是桥面，其余地方等于 ground。角色、装备、光圈、特效都用它；
 *  - cover：从天上往下看最先碰到的那一层——水面盖住河床。风暴的压暗、雾墙、下一圈的提示点贴着它画，不会沉到水底。
 *    这几样都是每隔三四米才取一次高度、中间拉直线的大片网格，坡一鼓起来就会被地面戳穿（漏出一块亮的），所以鼓的地方预先抬高一点。
 */
import type { Crossing } from '../sim/index.ts';
import { worldTerrain } from '../sim/index.ts';
import { MAP_RADIUS, WORLD } from '../sim/config.ts';
import { cliffDrop, createHeightField, TERRAIN_CELL, TERRAIN_HALF, type HeightField } from './terrain-mesh.ts';

export interface WorldField extends HeightField {
  readonly ground: HeightField;
  readonly cover: HeightField;
  /** 从天上往下看最先碰到的那一层，不带 cover 的预抬高（测试量“有没有被戳穿”用）。 */
  seen(x: number, z: number): number;
  /** (x, z) 处的水面高度（米；断崖外面跟着崖壁往下落）。离水很远的地方没有意义。 */
  waterLevel(x: number, z: number): number;
}

/** 桥面从两头到中间拱起多高（米）。 */
export const BRIDGE_CAMBER = 0.55;
/** cover：按多长的直线查地面鼓不鼓（风暴压暗层一格最长 4 米，斜着 5 米多）、最多抬多少（米）。 */
const COVER_SPAN = 4.6;
const COVER_MOST = 0.9;
/** 桥面的边比能走的宽度再宽出这么多（米）：栏杆底下也算桥面。 */
const DECK_LIP = 0.7;

/** 桥上 (x, z) 处桥面有多高；不在这座桥上返回 null。 */
export function deckHeight(bridge: Crossing, x: number, z: number): number | null {
  const rx = x - bridge.x, rz = z - bridge.z;
  const along = (rx * bridge.dx + rz * bridge.dz) / bridge.half;
  if (Math.abs(along) > 1 || Math.abs(rx * bridge.dz - rz * bridge.dx) > WORLD.bridge.halfWidth + DECK_LIP) return null;
  return bridge.ends[0] + ((bridge.ends[1] - bridge.ends[0]) * (along + 1)) / 2 + BRIDGE_CAMBER * (1 - along * along);
}

export const worldBridges = (): readonly Crossing[] => worldTerrain().crossings.filter((c) => c.kind === 'bridge');

export function createWorldField(): WorldField {
  const world = worldTerrain();
  const ground = createHeightField(world.height);
  const bridges = worldBridges();
  const deck = (x: number, z: number): number | null => {
    for (const bridge of bridges) {
      const dx = x - bridge.x, dz = z - bridge.z, reach = bridge.half + WORLD.bridge.halfWidth + 1;
      if (dx > reach || dx < -reach || dz > reach || dz < -reach) continue;
      const h = deckHeight(bridge, x, z);
      if (h !== null) return h;
    }
    return null;
  };
  const sample = (x: number, z: number): number => {
    const low = ground.sample(x, z), high = deck(x, z);
    return high !== null && high > low ? high : low;
  };
  const waterLevel = (x: number, z: number): number => world.waterLevel(x, z) - cliffDrop(Math.hypot(x, z));
  const seen = (x: number, z: number): number => {
    const h = sample(x, z);
    return world.waterDistance(x, z) < 0 ? Math.max(h, waterLevel(x, z)) : h;
  };
  /** 每个 3 米格点上要抬多少：往八个方向各拉一条 COVER_SPAN 米的直线，看地面最多鼓出直线多少。第一次用到时才算。 */
  let bulge: Float32Array | null = null;
  const side = (TERRAIN_HALF * 2) / TERRAIN_CELL + 1;
  const buildBulge = (): Float32Array => {
    const out = new Float32Array(side * side), reach = MAP_RADIUS + 6;
    for (let j = 0; j < side; j += 1) for (let i = 0; i < side; i += 1) {
      const x = -TERRAIN_HALF + i * TERRAIN_CELL, z = -TERRAIN_HALF + j * TERRAIN_CELL;
      if (x * x + z * z > reach * reach) continue;
      const h = seen(x, z);
      let most = 0;
      for (let k = 0; k < 8; k += 1) {
        const dx = Math.sin((k * Math.PI) / 4) * COVER_SPAN, dz = Math.cos((k * Math.PI) / 4) * COVER_SPAN, end = seen(x + dx, z + dz);
        for (const t of [0.3, 0.5, 0.7]) most = Math.max(most, seen(x + dx * t, z + dz * t) - (h + (end - h) * t));
      }
      out[j * side + i] = Math.min(COVER_MOST, most);
    }
    return out;
  };
  const lift = (x: number, z: number): number => {
    bulge ??= buildBulge();
    const gx = Math.min(side - 1.001, Math.max(0, (x + TERRAIN_HALF) / TERRAIN_CELL)), gz = Math.min(side - 1.001, Math.max(0, (z + TERRAIN_HALF) / TERRAIN_CELL));
    const i = Math.floor(gx), j = Math.floor(gz), k = j * side + i;
    return Math.max(bulge[k]!, bulge[k + 1]!, bulge[k + side]!, bulge[k + side + 1]!);
  };
  return {
    heights: ground.heights,
    sample,
    ground,
    waterLevel,
    seen,
    cover: {
      heights: ground.heights,
      sample: (x, z) => seen(x, z) + lift(x, z),
    },
  };
}

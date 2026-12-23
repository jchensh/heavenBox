/**
 * 世界地形的高度场（画面层用的那一份）：规则层的高度表（sim/world-terrain.ts）按 3 米一格取点，加上地图外的断崖。
 *  - ground：露在外面的地面（桥底下是河床）。铺地面贴花、摆树摆石头用它；
 *  - 本身的 sample：人和怪踩的那一层——桥上是桥面，其余地方等于 ground。角色、装备、光圈、特效都用它；
 *  - cover：从天上往下看最先碰到的那一层——水面盖住河床。风暴的压暗、雾墙、下一圈的提示点贴着它画，不会沉到水底。
 */
import type { Crossing } from '../sim/index.ts';
import { worldTerrain } from '../sim/index.ts';
import { WORLD } from '../sim/config.ts';
import { cliffDrop, createHeightField, type HeightField } from './terrain-mesh.ts';

export interface WorldField extends HeightField {
  readonly ground: HeightField;
  readonly cover: HeightField;
  /** (x, z) 处的水面高度（米；断崖外面跟着崖壁往下落）。离水很远的地方没有意义。 */
  waterLevel(x: number, z: number): number;
}

/** 桥面从两头到中间拱起多高（米）。 */
export const BRIDGE_CAMBER = 0.55;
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
  return {
    heights: ground.heights,
    sample,
    ground,
    waterLevel,
    cover: {
      heights: ground.heights,
      sample(x, z) {
        const h = sample(x, z);
        return world.waterDistance(x, z) < 0 ? Math.max(h, waterLevel(x, z)) : h;
      },
    },
  };
}

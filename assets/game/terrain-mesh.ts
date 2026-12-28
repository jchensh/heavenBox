/**
 * 地形：一张 3 米一格的高度网格。
 * 游戏里高度和颜色来自世界地形（world-field.ts、world-ground.ts 传进来）；这里的默认值是旧的平缓丘陵和四个正圆环带，
 * 只有测试还在用（金样的固定考题，见 docs/world-terrain.md），不要改。
 * - HeightField.sample() 按网格三角形插值取高度，和画出来的三角面完全一致，角色的脚正好踩在面上；
 * - 顶点色按“离中心多远”分四环（颜色来自 palette.ts 的 GROUND）：外环苍翠古林 → 中环荒风原野 → 内环残垣废堡 → 正中龙眠王座，
 *   每一环是“主色 + 大块亮斑 / 暗斑”的干净色块，环与环之间约 15 米渐变；
 * - 地图半径之外做成往下掉的悬崖（世界断崖）：风化的暖灰岩渐变到蓝黑的深谷，崖下是 cloud-sea.ts 的雾海。
 * 网格切成 5×5 块，引擎可以按块做视锥剔除。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { createMeshBuilder } from '@forgeax/engine/geometry';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, MobilityKindValue, Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { MAP_RADIUS, MONSTER_TIERS } from '../sim/config.ts';
import { BOSS_ARENA_RADIUS, terrainHeight } from '../sim/map.ts';
import { hex, mix, shade, type Rgb } from './mesh-kit.ts';
import { CLIFF as CLIFF_COLORS, GROUND } from './palette.ts';

/** 网格一格的边长（米）。 */
export const TERRAIN_CELL = 3;
/** 网格覆盖的半宽（米），比地图半径多出一圈悬崖。 */
export const TERRAIN_HALF = 345;
const CELLS = (TERRAIN_HALF * 2) / TERRAIN_CELL;
const POINTS = CELLS + 1;
const CHUNKS = 5;
const CHUNK_CELLS = CELLS / CHUNKS;
/** 悬崖：从地图半径外这么多米开始往下掉，一共掉这么深。 */
const CLIFF_START = MAP_RADIUS + 4;
const CLIFF_WIDTH = 34;
const CLIFF_DROP = 95;

/** 三环的分界（占地图半径的比例），和怪物档位的环带一致。 */
export const RING_MID = MONSTER_TIERS[0]!.ringInner;
export const RING_INNER = MONSTER_TIERS[1]!.ringInner;
export const RING_ARENA = BOSS_ARENA_RADIUS / MAP_RADIUS;

/** 四个环带的地面色（线性）：下标 0 外环苍翠古林、1 中环荒风原野、2 内环残垣废堡、3 中心龙眠王座。 */
/**
 * 地面颜色的整体倍数（线性空间）。第 4 轮是 0.84（把糖果绿压回去）；第 5 轮的调色板本身就是偏暗的大地色，
 * 主光 + 天光 + 轮廓光合计约 0.87（见 environment.ts），不用再压，取 1。
 */
export const GROUND_GAIN = 1;
const RING_COLORS = GROUND.map((g) => ({ base: shade(hex(g.base), GROUND_GAIN), light: shade(hex(g.light), GROUND_GAIN), dark: shade(hex(g.dark), GROUND_GAIN) }));
/** 每一环亮斑 / 暗斑的大致尺寸（米）：镜头里能看到二十来米宽的地面，斑块做到“一屏一两块”。 */
const PATCH_SIZE = [30, 36, 24, 18] as const;
/** 环与环之间渐变带的宽度（占地图半径的比例；0.05 ≈ 15 米，林地慢慢稀成原野、原野慢慢露出石板，没有硬边）。 */
const BAND_WIDTH = 0.05;
const CLIFF_TOP = hex(CLIFF_COLORS.top);
const CLIFF_SIDE = hex(CLIFF_COLORS.side);
const CLIFF_DEEP = hex(CLIFF_COLORS.deep);

export interface HeightField {
  /** 画面上 (x, z) 处的地面高度（米）。 */
  sample(x: number, z: number): number;
  readonly heights: Float32Array;
}

/** 确定的小噪声（0～1），只用来给颜色加斑驳，不影响规则。 */
export function hash2(x: number, z: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 平滑的值噪声（0～1），scale 是一个起伏的大致尺寸（米）。 */
export function valueNoise(x: number, z: number, scale: number): number {
  const fx = x / scale, fz = z / scale;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** 离中心 r 米处，悬崖往下掉了多少（地图半径以内是 0）。瀑布贴着它往下流。 */
export function cliffDrop(r: number): number {
  const t = Math.min(1, Math.max(0, (r - CLIFF_START) / CLIFF_WIDTH));
  return t * t * (3 - 2 * t) * CLIFF_DROP;
}

/** heightAt = 地面多高（不传 = 旧地形）。地图半径之外自动往下掉成悬崖。 */
export function createHeightField(heightAt: (x: number, z: number) => number = terrainHeight): HeightField {
  const heights = new Float32Array(POINTS * POINTS);
  for (let j = 0; j < POINTS; j += 1) {
    for (let i = 0; i < POINTS; i += 1) {
      const x = -TERRAIN_HALF + i * TERRAIN_CELL, z = -TERRAIN_HALF + j * TERRAIN_CELL;
      heights[j * POINTS + i] = heightAt(x, z) - cliffDrop(Math.hypot(x, z));
    }
  }
  const at = (i: number, j: number) => heights[j * POINTS + i] ?? 0;
  return {
    heights,
    sample(x, z) {
      const gx = Math.min(CELLS - 1e-6, Math.max(0, (x + TERRAIN_HALF) / TERRAIN_CELL));
      const gz = Math.min(CELLS - 1e-6, Math.max(0, (z + TERRAIN_HALF) / TERRAIN_CELL));
      const i = Math.floor(gx), j = Math.floor(gz);
      const fx = gx - i, fz = gz - j;
      const h00 = at(i, j), h10 = at(i + 1, j), h01 = at(i, j + 1), h11 = at(i + 1, j + 1);
      // 每格沿 (0,0)-(1,1) 对角线切成两个三角形，和 buildChunk 的切法一致。
      return fx >= fz ? h00 + fx * (h10 - h00) + fz * (h11 - h10) : h00 + fz * (h01 - h00) + fx * (h11 - h01);
    },
  };
}

export function smooth(edge0: number, edge1: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 环带的边界不是正圆：用大尺度噪声把“离中心多远”抖动几米。返回抖动后的比例（0 = 中心，1 = 地图边）。 */
function wobbledFraction(x: number, z: number): number {
  return Math.hypot(x, z) / MAP_RADIUS + (valueNoise(x, z, 38) - 0.5) * 0.04;
}

/** (x, z) 落在哪一环（0 外环古林、1 中环原野、2 内环废堡、3 中心王座）。摆设和装饰按它换样子。 */
export function groundRing(x: number, z: number): 0 | 1 | 2 | 3 {
  if (Math.hypot(x, z) / MAP_RADIUS < RING_ARENA) return 3;
  const f = wobbledFraction(x, z);
  return f < RING_INNER ? 2 : f < RING_MID ? 1 : 0;
}

/** 一环之内的颜色：主色上浮着大块的亮斑和暗斑（各占四分之一左右），边界是柔的，没有细碎噪点。 */
export function ringColor(ring: number, x: number, z: number): Rgb {
  const c = RING_COLORS[ring]!;
  const size = PATCH_SIZE[ring]!;
  const v = valueNoise(x + ring * 311, z - ring * 173, size) * 0.7 + valueNoise(x - 700, z + 500, size * 0.45) * 0.3;
  // 过渡带放宽：地形是 3 米一格的顶点色，边界太陡会沿着格子露出一段段直边（多边形的色块）。清楚的小色斑交给 ground-decor.ts 的贴花。
  return mix(mix(c.base, c.light, smooth(0.54, 0.7, v)), c.dark, smooth(0.46, 0.3, v));
}

/**
 * (x, z) 处的地面颜色：四个环带各有自己的色块，环与环之间约 15 米的渐变带；
 * 地图半径之外是悬崖：崖顶暖灰岩 → 崖壁冷褐 → 深谷蓝黑（下面接雾海）。
 */
export function groundColor(x: number, z: number): Rgb {
  const r = Math.hypot(x, z);
  const edge = wobbledFraction(x, z);
  const band = (from: number) => smooth(from - BAND_WIDTH / 2, from + BAND_WIDTH / 2, edge);
  let color = mix(ringColor(2, x, z), ringColor(1, x, z), band(RING_INNER));
  color = mix(color, ringColor(0, x, z), band(RING_MID));
  // 王座场地的边是齐的（上面还盖着 landmark.ts 的石板），不参与抖动。
  color = mix(ringColor(3, x, z), color, smooth(RING_ARENA - 0.006, RING_ARENA + 0.006, r / MAP_RADIUS));
  if (r > MAP_RADIUS - 1) {
    color = mix(color, CLIFF_TOP, smooth(MAP_RADIUS - 1, MAP_RADIUS + 3, r));
    const depth = (r - CLIFF_START) / CLIFF_WIDTH;
    color = mix(color, CLIFF_SIDE, smooth(0, 0.35, depth));
    color = mix(color, CLIFF_DEEP, smooth(0.35, 1, depth));
  }
  return color;
}

export interface TerrainView {
  readonly field: HeightField;
  readonly entities: readonly EntityHandle[];
  /** 整片地形换一个材质（地面细节材质加载好以后换上去，见 ground-material-view.ts）。 */
  setMaterial(material: AssetHandle<'material'>): void;
  dispose(): void;
}

/**
 * 每个顶点额外带的六个数，放在第 0、1、2 组贴图坐标里（地面本来不用贴图坐标）。
 * 现在装的是地表细节的权重（ground-weights.ts）；旧的地面材质不读它们，带不带画出来都一样。
 */
export type GroundExtra = (x: number, z: number) => ArrayLike<number>;

function buildChunk(field: HeightField, ci: number, cj: number, colorAt: GroundColor, extraAt?: GroundExtra) {
  const size = CHUNK_CELLS + 1;
  const uv = new Float32Array(size * size * 2);
  const uv1 = extraAt === undefined ? null : new Float32Array(size * size * 2), uv2 = extraAt === undefined ? null : new Float32Array(size * size * 2);
  const position = new Float32Array(size * size * 3);
  const normal = new Float32Array(size * size * 3);
  const tangent = new Float32Array(size * size * 4);
  const color = new Float32Array(size * size * 4);
  const indices: number[] = [];
  const i0 = ci * CHUNK_CELLS, j0 = cj * CHUNK_CELLS;
  const h = (i: number, j: number) => field.heights[Math.min(POINTS - 1, Math.max(0, j)) * POINTS + Math.min(POINTS - 1, Math.max(0, i))] ?? 0;
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      const gi = i0 + i, gj = j0 + j;
      const x = -TERRAIN_HALF + gi * TERRAIN_CELL, z = -TERRAIN_HALF + gj * TERRAIN_CELL;
      const v = j * size + i;
      position.set([x, h(gi, gj), z], v * 3);
      const dx = (h(gi + 1, gj) - h(gi - 1, gj)) / (2 * TERRAIN_CELL);
      const dz = (h(gi, gj + 1) - h(gi, gj - 1)) / (2 * TERRAIN_CELL);
      const nl = Math.hypot(dx, 1, dz);
      normal.set([-dx / nl, 1 / nl, -dz / nl], v * 3);
      const tl = Math.hypot(1, dx);
      tangent.set([1 / tl, dx / tl, 0, 1], v * 4);
      const c = colorAt(x, z);
      // 陡坡（主要是悬崖）压暗一点，显出立面。
      const steep = Math.min(1, Math.hypot(dx, dz) * 0.6);
      color.set([c[0] * (1 - steep * 0.25), c[1] * (1 - steep * 0.25), c[2] * (1 - steep * 0.25), 1], v * 4);
      if (extraAt !== undefined) {
        const extra = extraAt(x, z);
        uv.set([extra[0] ?? 0, extra[1] ?? 0], v * 2);
        uv1!.set([extra[2] ?? 0, extra[3] ?? 0], v * 2);
        uv2!.set([extra[4] ?? 0, extra[5] ?? 0], v * 2);
      }
    }
  }
  const limit = TERRAIN_HALF * TERRAIN_HALF;
  for (let j = 0; j < CHUNK_CELLS; j += 1) {
    for (let i = 0; i < CHUNK_CELLS; i += 1) {
      const x = -TERRAIN_HALF + (i0 + i + 0.5) * TERRAIN_CELL, z = -TERRAIN_HALF + (j0 + j + 0.5) * TERRAIN_CELL;
      if (x * x + z * z > limit) continue;
      const p00 = j * size + i, p10 = p00 + 1, p01 = p00 + size, p11 = p01 + 1;
      indices.push(p00, p11, p10, p00, p01, p11);
    }
  }
  if (indices.length === 0) return null;
  const builder = createMeshBuilder();
  builder.appendVertices({ position, normal, uv, tangent, color, ...(uv1 === null || uv2 === null ? {} : { uv1, uv2 }) }).unwrap();
  builder.appendIndices(indices).unwrap();
  return builder.build().unwrap();
}

/** 地面上某处的颜色（线性）。 */
export type GroundColor = (x: number, z: number) => Rgb;

/** 建地形实体。material 是一个白色的受光材质（颜色全在顶点色里）。colorAt 不传 = 旧的四环颜色；extraAt 不传 = 顶点上不带额外的数（网格和以前逐字节相同）。 */
export function createTerrain(world: World, assets: AssetRegistry, material: AssetHandle<'material'>, field: HeightField, colorAt: GroundColor = groundColor, extraAt?: GroundExtra): TerrainView {
  const entities: EntityHandle[] = [];
  for (let cj = 0; cj < CHUNKS; cj += 1) {
    for (let ci = 0; ci < CHUNKS; ci += 1) {
      const asset = buildChunk(field, ci, cj, colorAt, extraAt);
      if (asset === null) continue;
      const mesh = assets.createOwned(asset).unwrap();
      entities.push(
        world
          .spawn(
            { component: Transform, data: { pos: [0, 0, 0] } },
            { component: MeshFilter, data: { assetHandle: mesh } },
            { component: MeshRenderer, data: { materials: [material] } },
            // 地面只接收影子；让它也投影只会白白多画一遍。
            { component: ShadowParticipation, data: { cast: false, receive: true } },
            { component: Mobility, data: { kind: MobilityKindValue.static } },
          )
          .unwrap(),
      );
      assets.release(mesh).unwrap();
    }
  }
  return {
    field,
    entities,
    setMaterial(next) {
      for (const e of entities) world.set(e, MeshRenderer, { materials: [next] }).unwrap();
    },
    dispose() {
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
    },
  };
}

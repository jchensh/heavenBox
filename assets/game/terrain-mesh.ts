/**
 * 地形：一张 3 米一格的高度网格，高度来自模拟层的 terrainHeight(x, z)（所以和规则用的是同一份地形）。
 * - HeightField.sample() 按网格三角形插值取高度，和画出来的三角面完全一致，角色的脚正好踩在面上；
 * - 顶点色按“离中心多远”分三环：外圈青草 → 中圈干土碎石 → 内圈暗色石地，正中是 Boss 的石台色；
 * - 地图半径之外做成往下掉的悬崖（浮空岛的边缘），下面交给雾。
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
import { hex, mix, type Rgb } from './mesh-kit.ts';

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

const GRASS_A = hex('#5f9c3a');
const GRASS_B = hex('#86b247');
const DRY_A = hex('#a8935a');
const DRY_B = hex('#8a7f66');
const STONE_A = hex('#3d3b47');
const STONE_B = hex('#555262');
const ARENA = hex('#7a7385');
const CLIFF = hex('#5a5048');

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

function cliffDrop(r: number): number {
  const t = Math.min(1, Math.max(0, (r - CLIFF_START) / CLIFF_WIDTH));
  return t * t * (3 - 2 * t) * CLIFF_DROP;
}

export function createHeightField(): HeightField {
  const heights = new Float32Array(POINTS * POINTS);
  for (let j = 0; j < POINTS; j += 1) {
    for (let i = 0; i < POINTS; i += 1) {
      const x = -TERRAIN_HALF + i * TERRAIN_CELL, z = -TERRAIN_HALF + j * TERRAIN_CELL;
      heights[j * POINTS + i] = terrainHeight(x, z) - cliffDrop(Math.hypot(x, z));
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

/** (x, z) 处的地面颜色：按环带取色，交界处过渡，再加两层噪声做斑驳。 */
export function groundColor(x: number, z: number): Rgb {
  const r = Math.hypot(x, z);
  const f = r / MAP_RADIUS;
  const big = valueNoise(x, z, 38);
  const small = valueNoise(x + 900, z - 400, 9);
  // 环带边界用噪声抖一下，不是一条正圆线。
  const edge = f + (big - 0.5) * 0.06;
  const band = (from: number, width: number) => Math.min(1, Math.max(0, (edge - from) / width + 0.5));
  const grass = mix(GRASS_A, GRASS_B, small);
  const dry = mix(DRY_A, DRY_B, big);
  const stone = mix(STONE_A, STONE_B, small * 0.7);
  let color = mix(stone, dry, band(RING_INNER, 0.05));
  color = mix(color, grass, band(RING_MID, 0.06));
  color = mix(ARENA, color, Math.min(1, Math.max(0, (f - RING_ARENA) / 0.012 + 0.5)));
  if (r > MAP_RADIUS) color = mix(color, CLIFF, Math.min(1, (r - MAP_RADIUS) / 10));
  const light = 0.86 + small * 0.2 + (big - 0.5) * 0.12;
  return [color[0] * light, color[1] * light, color[2] * light];
}

export interface TerrainView {
  readonly field: HeightField;
  readonly entities: readonly EntityHandle[];
  dispose(): void;
}

function buildChunk(field: HeightField, ci: number, cj: number) {
  const size = CHUNK_CELLS + 1;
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
      const c = groundColor(x, z);
      // 陡坡（主要是悬崖）压暗一点，显出立面。
      const steep = Math.min(1, Math.hypot(dx, dz) * 0.6);
      color.set([c[0] * (1 - steep * 0.45), c[1] * (1 - steep * 0.45), c[2] * (1 - steep * 0.45), 1], v * 4);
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
  builder.appendVertices({ position, normal, uv: new Float32Array(size * size * 2), tangent, color }).unwrap();
  builder.appendIndices(indices).unwrap();
  return builder.build().unwrap();
}

/** 建地形实体。material 是一个白色的受光材质（颜色全在顶点色里）。 */
export function createTerrain(world: World, assets: AssetRegistry, material: AssetHandle<'material'>, field: HeightField): TerrainView {
  const entities: EntityHandle[] = [];
  for (let cj = 0; cj < CHUNKS; cj += 1) {
    for (let ci = 0; ci < CHUNKS; ci += 1) {
      const asset = buildChunk(field, ci, cj);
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
    dispose() {
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
    },
  };
}

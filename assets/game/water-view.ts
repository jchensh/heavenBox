/**
 * 水面：全图的河、湖、水塘拼成一张贴着水面高度的网格（1 个实体、1 个材质），每局一样，只建一次。
 *
 * 为什么是一张：半透明的面叠在一起会变深，河口接湖面的地方就会露出一道缝；按 1.5 米的格子铺，哪一格属于哪片水由规则层的水面高度决定，天然不重叠。
 * 网格比看得见的水边多铺一点，伸进岸里：水和岸的交线由地面自己挡出来，永远对得上。
 * 水深、离岸远近、急不急、往哪流都烘在顶点里，着色器（assets/materials/water.wgsl）只管让它动起来。
 *
 * 材质要从资源包里加载。加载不出来时换成“白色半透明 × 顶点色”的公共材质（glowSoft）画一层不动的水色：难看一点，但河还在，控制台留一行 [water]。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { createMeshBuilder } from '@forgeax/engine/geometry';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, MobilityKindValue, Transform } from '@forgeax/engine/scene';
import type { MeshAsset } from '@forgeax/engine/types';
import { WATER_MATERIAL_GUID } from '../materials/water-material.ts';
import { worldTerrain } from '../sim/index.ts';
import type { MaterialHandle } from './materials.ts';
import { hex, mix } from './mesh-kit.ts';
import { WATER } from './palette.ts';
import { smooth } from './terrain-mesh.ts';
import type { WorldField } from './world-field.ts';

type WaterLoad = { readonly ok: true; readonly value: MaterialHandle } | { readonly ok: false; readonly error: unknown };
export type WaterMaterialSource = (assets: AssetRegistry) => Promise<WaterLoad>;
const catalogSource: WaterMaterialSource = async (assets) => await assets.load(WATER_MATERIAL_GUID, 'material');
let override: WaterMaterialSource | null = null;
/** 只给测试用：换掉材质的来源（null = 恢复正式的）。 */
export function setWaterMaterialSource(source: WaterMaterialSource | null): void {
  override = source;
}

/**
 * 水面实体摆在地图北边两公里外（网格反着挪回来，画面上位置不变）：半透明的东西引擎按实体位置由远到近画，
 * 水要最先画——风暴的压暗、脚下的影子和光圈、光柱都得盖在水面上，不能反过来被水盖掉。
 */
export const WATER_ORIGIN_Z = 2000;
/** 水面网格的格子（米）。 */
const CELL = 1.5;
/** 往岸上多铺多少米（打湿的一条也由水面画）；瀑布顺着断崖往外铺到离中心多远（米）。 */
const OVERLAP = 2.4;
const FALLS_END = 336;
/** 河的流速（米 / 秒）：平缓处 / 每下降一成坡度再加多少；湖面慢慢漂。 */
const FLOW = { calm: 0.7, perSlope: 9, most: 3.6, lake: 0.08 } as const;

export interface WaterMesh {
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly tangent: Float32Array;
  readonly uv: Float32Array;
  readonly color: Float32Array;
  readonly indices: readonly number[];
}

/** 拼水面（纯计算）。顶点里装了什么见 water.wgsl 开头。 */
export function buildWaterMesh(field: WorldField): WaterMesh {
  const world = worldTerrain();
  const segments = world.rivers.flatMap((river) => {
    let walked = 0;
    return river.points.slice(1).map((b, i) => {
      const a = river.points[i]!, from = walked;
      walked += Math.hypot(b.x - a.x, b.z - a.z);
      return { a, b, from };
    });
  });
  const half = Math.ceil(FALLS_END / CELL), size = half * 2 + 1;
  const index = new Map<number, number>();
  const position: number[] = [], normal: number[] = [], tangent: number[] = [], uv: number[] = [], color: number[] = [], indices: number[] = [];
  const wet = (i: number, j: number): boolean => {
    const x = (i - half) * CELL, z = (j - half) * CELL;
    return x * x + z * z < FALLS_END * FALLS_END && world.waterDistance(x, z) < OVERLAP;
  };
  const vertex = (i: number, j: number): number => {
    const key = j * size + i, known = index.get(key);
    if (known !== undefined) return known;
    const x = (i - half) * CELL, z = (j - half) * CELL;
    const y = field.waterLevel(x, z), distance = world.waterDistance(x, z);
    // 往哪流：离得最近的那一段河的方向；湖里离河远，慢慢漂。
    let best = Infinity, fx = 1, fz = 0, drop = 0, along = 0, across = 0;
    for (const { a, b, from } of segments) {
      const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz;
      const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2));
      const d = Math.hypot(x - a.x - dx * t, z - a.z - dz * t) - (a.wide + b.wide) / 2;
      if (d >= best) continue;
      const len = Math.sqrt(len2);
      best = d;
      fx = dx / len;
      fz = dz / len;
      drop = (a.level - b.level) / len;
      along = from + t * len;
      across = (x - a.x) * fz - (z - a.z) * fx;
    }
    const inRiver = 1 - smooth(0.5, 7, best);
    const falls = smooth(299, 306, Math.hypot(x, z));
    const speed = Math.max(FLOW.lake, Math.min(FLOW.most, FLOW.calm + drop * FLOW.perSlope) * inRiver, falls * FLOW.most);
    const e = CELL * 0.5;
    const nx = field.waterLevel(x - e, z) - field.waterLevel(x + e, z), nz = field.waterLevel(x, z - e) - field.waterLevel(x, z + e);
    const nl = Math.hypot(nx, CELL, nz);
    const at = position.length / 3;
    position.push(x, y, z);
    normal.push(nx / nl, CELL / nl, nz / nl);
    tangent.push(fx, 0, fz, 1);
    uv.push(along, across);
    color.push(Math.max(0, y - field.ground.sample(x, z)) / 3, Math.min(1, Math.max(0, 2 - distance) / 12), Math.max(falls, smooth(0.03, 0.24, drop) * inRiver), speed / 4);
    index.set(key, at);
    return at;
  };
  for (let j = 0; j + 1 < size; j += 1) {
    for (let i = 0; i + 1 < size; i += 1) {
      if (!(wet(i, j) || wet(i + 1, j) || wet(i, j + 1) || wet(i + 1, j + 1))) continue;
      const p00 = vertex(i, j), p10 = vertex(i + 1, j), p01 = vertex(i, j + 1), p11 = vertex(i + 1, j + 1);
      // 对角线的切法和地形一样（terrain-mesh.ts），水深在三角形里是准的。
      indices.push(p00, p11, p10, p00, p01, p11);
    }
  }
  return { position: new Float32Array(position), normal: new Float32Array(normal), tangent: new Float32Array(tangent), uv: new Float32Array(uv), color: new Float32Array(color), indices };
}

function toAsset(mesh: WaterMesh, color = mesh.color): MeshAsset {
  const builder = createMeshBuilder();
  const position = mesh.position.map((v, i) => (i % 3 === 2 ? v - WATER_ORIGIN_Z : v));
  builder.appendVertices({ position, normal: mesh.normal, uv: mesh.uv, tangent: mesh.tangent, color }).unwrap();
  builder.appendIndices([...mesh.indices]).unwrap();
  return builder.build().unwrap();
}

/** 退路用的顶点色：直接就是水的颜色和透明度。 */
function plainColors(mesh: WaterMesh): Float32Array {
  const shallow = hex(WATER.shallow), deep = hex(WATER.deep), out = new Float32Array(mesh.color.length);
  for (let i = 0; i < out.length; i += 4) {
    const depth = smooth(0.1, 1.7, mesh.color[i]! * 3), c = mix(shallow, deep, depth);
    out.set([c[0], c[1], c[2], (0.35 + depth * 0.5) * smooth(1.9, 2.3, mesh.color[i + 1]! * 12)], i);
  }
  return out;
}

export interface WaterView {
  readonly entities: readonly EntityHandle[];
  /** 这里新占了几个材质（加载好了 = 1，还没好或用退路 = 0）。 */
  readonly materialCount: number;
  dispose(): void;
}

export function createWaterView(world: World, assets: AssetRegistry, fallback: MaterialHandle, field: WorldField): WaterView {
  const entities: EntityHandle[] = [];
  const mesh = buildWaterMesh(field);
  let material: MaterialHandle | null = null;
  let disposed = false;
  const show = (asset: MeshAsset, by: MaterialHandle) => {
    const handle = assets.createOwned(asset).unwrap();
    entities.push(
      world
        .spawn(
          { component: Transform, data: { pos: [0, 0, WATER_ORIGIN_Z] } },
          { component: MeshFilter, data: { assetHandle: handle } },
          { component: MeshRenderer, data: { materials: [by] } },
          { component: ShadowParticipation, data: { cast: false, receive: true } },
          { component: Mobility, data: { kind: MobilityKindValue.static } },
        )
        .unwrap(),
    );
    assets.release(handle).unwrap();
  };
  const giveUp = (reason: string) => {
    if (disposed) return;
    console.warn(`[water] 水面材质加载不出来（${reason}）：换成不会动的水色，河和湖照常显示。`);
    show(toAsset(mesh, plainColors(mesh)), fallback);
  };
  (override ?? catalogSource)(assets).then(
    (result) => {
      if (!result.ok) return giveUp(String((result.error as { code?: unknown } | null)?.code ?? result.error));
      if (disposed) {
        assets.release(result.value);
        return;
      }
      material = result.value;
      show(toAsset(mesh), material);
    },
    (error: unknown) => giveUp(String(error)),
  );
  return {
    entities,
    get materialCount() {
      return material === null ? 0 : 1;
    },
    dispose() {
      disposed = true;
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
      if (material !== null) assets.release(material).unwrap();
      material = null;
    },
  };
}

/**
 * 场景摆设：把模拟层给的障碍物（树 / 石头 / 废墟）画出来。
 * 每局地图的障碍位置不同，所以每开一局重建一次。
 * 做法：按位置分成 4×4 块，每块把所有摆设拼成一个带顶点色的网格（一块一个实体、一次绘制），
 * 比“一个障碍一个实体”省四百个实体，每棵树还能有自己的颜色。
 * 外观跟着所在的环带走：外圈是绿树，中圈是枯黄的树，内圈是发暗的枯木和黑石。
 * 高度限制：镜头固定从南边高处往下看（俯角约 57°），高 h 的东西会挡住它北边约 0.65 × h 米的地面。
 * 合并网格做不了“挡住主角时变透明”（没有逐物体的透明度），所以所有摆设都压到 5 米以内，最多挡住约 3 米的一条。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, MobilityKindValue, Transform } from '@forgeax/engine/scene';
import { MAP_RADIUS } from '../sim/config.ts';
import type { Obstacle } from '../sim/types.ts';
import type { MaterialHandle } from './materials.ts';
import { hex, MeshKit, mix, shade, type Rgb } from './mesh-kit.ts';
import { hash2, RING_INNER, RING_MID, type HeightField } from './terrain-mesh.ts';

const GRID = 4;

const TRUNK = hex('#5b4030');
const LEAF_GREEN = hex('#3f8f3a');
const LEAF_LIGHT = hex('#7dbb45');
const LEAF_DRY = hex('#c08a34');
const LEAF_RED = hex('#a8552c');
const DEAD_WOOD = hex('#3a3238');
const ROCK = hex('#8d8a85');
const ROCK_DARK = hex('#3b3944');
const RUIN = hex('#cfc7b4');
const RUIN_SHADOW = hex('#8f8878');
const MOSS = hex('#6f9a52');

/** 一棵树：树干 + 三层收尖的树冠（内圈是光秃的枯木）。 */
export function addTree(kit: MeshKit, o: Obstacle, y: number): void {
  const f = Math.hypot(o.x, o.z) / MAP_RADIUS;
  const rnd = hash2(Math.round(o.x * 7), Math.round(o.z * 7));
  // 镜头是固定的高处俯视：树太高、树冠太大就会把树后面的人挡住，所以树做得矮而瘦（最高约 5 米）。
  const height = 3.2 + o.variant * 1.8;
  const trunkR = Math.max(0.22, o.r * 0.6);
  const yaw = rnd * Math.PI * 2;
  const tree = new MeshKit();
  if (f < RING_INNER) {
    // 枯木：歪的树干加两根秃枝。
    tree.prism(0, -0.4, 0, trunkR, trunkR * 0.35, height * 0.8, 5, DEAD_WOOD, shade(DEAD_WOOD, 1.4), 0.5);
    tree.box(trunkR * 1.6, height * 0.5, 0, height * 0.32, 0.16, 0.16, DEAD_WOOD, 0.6, 0.4);
    tree.box(-trunkR * 1.4, height * 0.62, 0.2, height * 0.26, 0.14, 0.14, shade(DEAD_WOOD, 1.3), 0.6, -0.7);
  } else {
    const leaf = f > RING_MID ? mix(LEAF_GREEN, LEAF_LIGHT, rnd) : mix(LEAF_DRY, LEAF_RED, rnd);
    tree.prism(0, -0.4, 0, trunkR, trunkR * 0.6, height * 0.45, 5, TRUNK, shade(TRUNK, 1.25));
    const crown = 1.15 + o.variant * 0.6;
    for (let layer = 0; layer < 3; layer += 1) {
      const k = 1 - layer * 0.24;
      tree.prism(0, height * (0.3 + layer * 0.2), 0, crown * k, 0, height * 0.36, 6, shade(leaf, 0.72 + layer * 0.14), shade(leaf, 1.05 + layer * 0.1));
    }
  }
  kit.append(tree, { x: o.x, y, z: o.z, yaw });
}

/** 一块石头：压扁的低模椭球，一半埋在土里。 */
export function addRock(kit: MeshKit, o: Obstacle, y: number): void {
  const f = Math.hypot(o.x, o.z) / MAP_RADIUS;
  const rnd = hash2(Math.round(o.x * 5), Math.round(o.z * 5));
  const base: Rgb = f < RING_INNER ? ROCK_DARK : mix(ROCK, hex('#a99c7e'), f < RING_MID ? 0.6 : 0);
  const rock = new MeshKit();
  const h = o.r * (0.75 + o.variant * 0.7);
  rock.blob(0, h * 0.25, 0, o.r * 1.05, h, o.r * (0.8 + rnd * 0.25), 5, 3, shade(base, 0.7), shade(base, 1.15));
  if (o.r > 1) rock.blob(o.r * 0.7, h * 0.05, o.r * 0.3, o.r * 0.5, h * 0.5, o.r * 0.45, 5, 3, shade(base, 0.65), base);
  kit.append(rock, { x: o.x, y, z: o.z, yaw: rnd * Math.PI * 2 });
}

/** 一处废墟：石台 + 断柱（大的废墟是一圈断柱加一根横梁）。 */
export function addRuin(kit: MeshKit, o: Obstacle, y: number): void {
  const rnd = hash2(Math.round(o.x * 3), Math.round(o.z * 3));
  const ruin = new MeshKit();
  ruin.prism(0, -0.5, 0, o.r * 1.02, o.r * 0.95, 0.85, 8, RUIN_SHADOW, RUIN);
  const column = (x: number, z: number, radius: number, height: number) => {
    ruin.prism(x, 0.3, z, radius * 1.25, radius * 1.25, 0.3, 6, RUIN_SHADOW, RUIN);
    ruin.prism(x, 0.6, z, radius, radius * 0.88, height, 6, shade(RUIN, 0.82), RUIN);
    // 断口：斜着的一小截。
    ruin.prism(x, 0.6 + height, z, radius * 0.88, radius * 0.3, 0.35, 5, RUIN, mix(RUIN, MOSS, 0.5), 0.6);
  };
  if (o.r < 1.6) {
    column(0, 0, Math.max(0.35, o.r * 0.5), 1.5 + o.variant * 1.7);
  } else {
    const count = 4;
    const heights: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2 + Math.PI / 4;
      const height = 1.6 + hash2(i * 13 + Math.round(o.x), Math.round(o.z)) * 2.2;
      heights.push(height);
      column(Math.sin(a) * o.r * 0.62, Math.cos(a) * o.r * 0.62, Math.min(0.7, o.r * 0.2), height);
    }
    // 还立着的两根柱子上架一根横梁。
    const top = Math.min(heights[0]!, heights[1]!) + 0.75;
    const a0 = Math.PI / 4, a1 = a0 + Math.PI / 2;
    const x0 = Math.sin(a0) * o.r * 0.62, z0 = Math.cos(a0) * o.r * 0.62;
    const x1 = Math.sin(a1) * o.r * 0.62, z1 = Math.cos(a1) * o.r * 0.62;
    ruin.box((x0 + x1) / 2, top, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) + 1, 0.5, 0.8, RUIN, 1, Math.atan2(-(z1 - z0), x1 - x0));
    // 地上倒着的一块。
    ruin.box(0, 0.6, 0, o.r * 0.5, 0.45, o.r * 0.28, shade(RUIN, 0.9), 1, 0.5);
  }
  kit.append(ruin, { x: o.x, y, z: o.z, yaw: rnd * Math.PI * 2 });
}

export interface SceneryView {
  readonly entities: readonly EntityHandle[];
  dispose(): void;
}

export function createScenery(
  world: World,
  assets: AssetRegistry,
  material: MaterialHandle,
  field: HeightField,
  obstacles: readonly Obstacle[],
): SceneryView {
  const kits: MeshKit[] = Array.from({ length: GRID * GRID }, () => new MeshKit());
  const cellOf = (v: number) => Math.min(GRID - 1, Math.max(0, Math.floor(((v + MAP_RADIUS) / (MAP_RADIUS * 2)) * GRID)));
  for (const o of obstacles) {
    const kit = kits[cellOf(o.z) * GRID + cellOf(o.x)]!;
    const y = field.sample(o.x, o.z);
    if (o.kind === 'tree') addTree(kit, o, y);
    else if (o.kind === 'rock') addRock(kit, o, y);
    else addRuin(kit, o, y);
  }
  const entities: EntityHandle[] = [];
  for (const kit of kits) {
    if (kit.triangleCount === 0) continue;
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    entities.push(
      world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: ShadowParticipation, data: { cast: true, receive: true } },
          { component: Mobility, data: { kind: MobilityKindValue.static } },
        )
        .unwrap(),
    );
    assets.release(mesh).unwrap();
  }
  return {
    entities,
    dispose() {
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
    },
  };
}

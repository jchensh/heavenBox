/**
 * 地图中心的地标（每局都一样，只建一次）：让玩家在很远的地方就看得见“Boss 在那儿”。
 * - 内圈石地上的发光裂缝（贴着地面的细带子，不受光）；
 * - Boss 石台边缘的两圈符文环；
 * - 石台上空缓缓转动的浮环、几块浮石，和一根冲天的光柱。
 * 这些都没有碰撞（规则层不知道它们），所以全部放在脚下或头顶，不挡路。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { MAP_RADIUS } from '../sim/config.ts';
import { GLOW, type MaterialHandle, type RoyaleMaterials } from './materials.ts';
import { hex, MeshKit, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { hash2, RING_ARENA, RING_INNER, type HeightField } from './terrain-mesh.ts';

const CRACK: Rgb = shade(hex('#35d6ff'), GLOW * 0.8);
const RUNE: Rgb = shade(hex('#ffb040'), GLOW);
const FLOAT_ROCK = hex('#6d6878');
const HALO_HEIGHT = 34;

/** 贴地的带子：沿折线每段一个四边形，抬高一点避免和地面抢深度。 */
function ribbon(kit: MeshKit, field: HeightField, points: readonly (readonly [number, number])[], width: number, color: Rgb): void {
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [x0, z0] = points[i]!, [x1, z1] = points[i + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0) || 1;
    const nx = (-(z1 - z0) / len) * width * 0.5, nz = ((x1 - x0) / len) * width * 0.5;
    const p = (x: number, z: number): Vec3 => [x, field.sample(x, z) + 0.14, z];
    kit.quad(p(x0 - nx, z0 - nz), p(x1 - nx, z1 - nz), p(x1 + nx, z1 + nz), p(x0 + nx, z0 + nz), color, [0, 1, 0]);
  }
}

function buildGroundGlow(field: HeightField): MeshKit {
  const kit = new MeshKit();
  // 裂缝：从内圈随机点出发，大致朝外歪歪扭扭走几段。
  const inner = RING_ARENA * MAP_RADIUS + 3, outer = RING_INNER * MAP_RADIUS;
  for (let c = 0; c < 80; c += 1) {
    const angle = hash2(c, 11) * Math.PI * 2;
    let r = inner + hash2(c, 23) * (outer - inner) * 0.85;
    let a = angle;
    const points: [number, number][] = [];
    const steps = 4 + Math.floor(hash2(c, 37) * 5);
    for (let s = 0; s <= steps; s += 1) {
      points.push([Math.sin(a) * r, Math.cos(a) * r]);
      r = Math.min(outer, r + 1.5 + hash2(c, 50 + s) * 2);
      a += ((hash2(c, 90 + s) - 0.5) * 5) / r;
    }
    ribbon(kit, field, points, 0.22 + hash2(c, 5) * 0.2, shade(CRACK, 0.6 + hash2(c, 7) * 0.6));
  }
  // 符文环：石台边一圈，里面再一圈。
  for (const [radius, width] of [[RING_ARENA * MAP_RADIUS, 0.7], [RING_ARENA * MAP_RADIUS * 0.45, 0.4]] as const) {
    const points: [number, number][] = [];
    for (let i = 0; i <= 72; i += 1) {
      // 每隔几段留一个缺口，像刻出来的符文。
      const a = (i / 72) * Math.PI * 2;
      points.push([Math.sin(a) * radius, Math.cos(a) * radius]);
      if (i % 9 === 7) {
        ribbon(kit, field, points, width, RUNE);
        points.length = 0;
      }
    }
    ribbon(kit, field, points, width, RUNE);
  }
  return kit;
}

function buildHalo(): MeshKit {
  const kit = new MeshKit();
  const radius = 13, segments = 28;
  for (let i = 0; i < segments; i += 1) {
    if (i % 7 === 6) continue;
    const a = ((i + 0.5) / segments) * Math.PI * 2;
    kit.box(Math.sin(a) * radius, 0, Math.cos(a) * radius, (Math.PI * 2 * radius) / segments + 0.1, 0.7, 0.5, RUNE, 1, a);
  }
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2;
    kit.octa(Math.sin(a) * (radius - 3.5), 0, Math.cos(a) * (radius - 3.5), 0.7, 1.6, 0.7, RUNE);
  }
  return kit;
}

function buildFloatingRocks(): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < 11; i += 1) {
    const a = (i / 11) * Math.PI * 2 + hash2(i, 3);
    const r = 17 + hash2(i, 5) * 12;
    const size = 1.2 + hash2(i, 7) * 2.2;
    const y = 13 + hash2(i, 9) * 20;
    // 上平下尖的浮石。
    kit.prism(Math.sin(a) * r, y, Math.cos(a) * r, size * 0.35, size, size * 0.5, 6, shade(FLOAT_ROCK, 0.6), FLOAT_ROCK);
    kit.prism(Math.sin(a) * r, y - size * 1.4, Math.cos(a) * r, 0.01, size * 0.35, size * 1.4, 6, shade(FLOAT_ROCK, 0.45), shade(FLOAT_ROCK, 0.6));
  }
  return kit;
}

/** 冲天光柱：下亮上淡（顶点色里的透明度从下往上降到 0）。 */
function buildBeacon(): MeshKit {
  const kit = new MeshKit();
  const sides = 10, radius = 2.2, height = 260;
  const color: Rgb = shade(hex('#ffcf7a'), 2.2);
  for (let i = 0; i < sides; i += 1) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const b0: Vec3 = [Math.sin(a0) * radius, 0, Math.cos(a0) * radius], b1: Vec3 = [Math.sin(a1) * radius, 0, Math.cos(a1) * radius];
    const t0: Vec3 = [b0[0] * 0.5, height, b0[2] * 0.5], t1: Vec3 = [b1[0] * 0.5, height, b1[2] * 0.5];
    // 手写两个三角形，才能让上下两端的透明度不同。
    const base = kit.vertexCount;
    for (const [p, alpha] of [[b0, 0.3], [b1, 0.3], [t1, 0], [t0, 0]] as const) {
      kit.positions.push(p[0], p[1], p[2]);
      kit.normals.push(Math.sin((a0 + a1) / 2), 0, Math.cos((a0 + a1) / 2));
      kit.colors.push(color[0], color[1], color[2], alpha);
    }
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return kit;
}

export interface LandmarkView {
  readonly entities: readonly EntityHandle[];
  /** 每帧调用：让浮环慢慢转。 */
  update(elapsed: number): void;
  dispose(): void;
}

export function createLandmark(world: World, assets: AssetRegistry, materials: RoyaleMaterials, field: HeightField): LandmarkView {
  const entities: EntityHandle[] = [];
  const y0 = field.sample(0, 0);
  const spawn = (kit: MeshKit, material: MaterialHandle, pos: Vec3, cast: boolean): EntityHandle => {
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    const e = world
      .spawn(
        { component: Transform, data: { pos: [pos[0], pos[1], pos[2]] } },
        { component: MeshFilter, data: { assetHandle: mesh } },
        { component: MeshRenderer, data: { materials: [material] } },
        { component: ShadowParticipation, data: { cast, receive: false } },
      )
      .unwrap();
    assets.release(mesh).unwrap();
    entities.push(e);
    return e;
  };
  spawn(buildGroundGlow(field), materials.glow, [0, 0, 0], false);
  const halo = spawn(buildHalo(), materials.glow, [0, y0 + HALO_HEIGHT, 0], false);
  spawn(buildFloatingRocks(), materials.scenery, [0, y0, 0], true);
  spawn(buildBeacon(), materials.glowSoft, [0, y0, 0], false);
  return {
    entities,
    update(elapsed) {
      const half = elapsed * 0.06;
      world.set(halo, Transform, { pos: [0, y0 + HALO_HEIGHT + Math.sin(elapsed * 0.5) * 0.8, 0], quat: [0, Math.sin(half), 0, Math.cos(half)] }).unwrap();
    },
    dispose() {
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
    },
  };
}

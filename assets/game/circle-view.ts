/**
 * 毒圈：一堵半透明的紫色光墙围成的圆筒，半径每帧跟着模拟的 circle.radius 变。
 * 另有一圈白色虚线矮墙标出“下一圈缩到哪儿”。
 * 网格是半径 1 的单位圆筒，靠缩放改半径；半径小到看不出来时直接隐藏（不用 0 缩放）。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { CircleState } from '../sim/types.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import { MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';

const SEGMENTS = 96;
const WHITE: Rgb = [1, 1, 1];
/** 半径小于这个值就不画了。 */
const MIN_VISIBLE_RADIUS = 0.6;

/**
 * 单位圆筒（半径 1）。bands = 从下到上每一圈的 [高度, 不透明度]；dashed = 隔一段空一段。
 * 墙脚最亮，越往上越淡，这样圈的边界在地面上是一条清楚的亮线。
 */
export function buildWallKit(bands: readonly (readonly [number, number])[], dashed: boolean): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < SEGMENTS; i += 1) {
    if (dashed && i % 2 === 1) continue;
    const a0 = (i / SEGMENTS) * Math.PI * 2, a1 = ((i + 1) / SEGMENTS) * Math.PI * 2;
    const nx = Math.sin((a0 + a1) / 2), nz = Math.cos((a0 + a1) / 2);
    for (let b = 0; b + 1 < bands.length; b += 1) {
      const [y0, alpha0] = bands[b]!, [y1, alpha1] = bands[b + 1]!;
      const corners: readonly (readonly [Vec3, number])[] = [
        [[Math.sin(a0), y0, Math.cos(a0)], alpha0],
        [[Math.sin(a1), y0, Math.cos(a1)], alpha0],
        [[Math.sin(a1), y1, Math.cos(a1)], alpha1],
        [[Math.sin(a0), y1, Math.cos(a0)], alpha1],
      ];
      const base = kit.vertexCount;
      for (const [p, alpha] of corners) {
        kit.positions.push(p[0], p[1], p[2]);
        kit.normals.push(nx, 0, nz);
        kit.colors.push(WHITE[0], WHITE[1], WHITE[2], alpha);
      }
      kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return kit;
}

/** 这一帧墙和提示环该怎么摆（纯计算，测试用）。 */
export function circlePresentation(circle: CircleState): { wallVisible: boolean; wallRadius: number; nextVisible: boolean; nextRadius: number } {
  const wallVisible = circle.radius >= MIN_VISIBLE_RADIUS;
  const nextVisible = circle.toRadius >= MIN_VISIBLE_RADIUS && circle.toRadius < circle.radius - 0.5;
  return { wallVisible, wallRadius: Math.max(circle.radius, MIN_VISIBLE_RADIUS), nextVisible, nextRadius: Math.max(circle.toRadius, MIN_VISIBLE_RADIUS) };
}

export class CircleView {
  private readonly wall: EntityHandle;
  private readonly next: EntityHandle;
  private wallShown = true;
  private nextShown = true;
  readonly meshEntityCount = 2;

  constructor(private readonly world: World, assets: AssetRegistry, materials: RoyaleMaterials) {
    const spawn = (kit: MeshKit, material: MaterialHandle) => {
      const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
      const e = world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: Visibility, data: { state: VisibilityStateValue.inherited } },
          { component: ShadowParticipation, data: { cast: false, receive: false } },
        )
        .unwrap();
      assets.release(mesh).unwrap();
      return e;
    };
    this.wall = spawn(buildWallKit([[-12, 0.85], [-4, 0.8], [16, 0.4], [110, 0.1]], false), materials.wall);
    this.next = spawn(buildWallKit([[-12, 0.5], [13, 0.5], [16, 0]], true), materials.wallNext);
  }

  update(circle: CircleState, now: number): void {
    const world = this.world;
    const view = circlePresentation(circle);
    if (view.wallVisible !== this.wallShown) {
      this.wallShown = view.wallVisible;
      world.set(this.wall, Visibility, { state: view.wallVisible ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    }
    if (view.nextVisible !== this.nextShown) {
      this.nextShown = view.nextVisible;
      world.set(this.next, Visibility, { state: view.nextVisible ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    }
    if (view.wallVisible) {
      world.set(this.wall, Transform, { pos: [circle.cx, 0, circle.cz], scale: [view.wallRadius, 1, view.wallRadius] }).unwrap();
    }
    if (view.nextVisible) {
      // 虚线慢慢转，和静止的场景区分开。
      const half = now * 0.02;
      world
        .set(this.next, Transform, { pos: [circle.cx, 0, circle.cz], quat: [0, Math.sin(half), 0, Math.cos(half)], scale: [view.nextRadius, 1, view.nextRadius] })
        .unwrap();
    }
  }

  dispose(): void {
    this.world.despawn(this.wall).unwrap();
    this.world.despawn(this.next).unwrap();
  }
}

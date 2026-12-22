/**
 * 凋零风暴（缩圈）：风暴的边界 + “下一圈缩到哪儿”的提示，半径每帧跟着模拟的 circle.radius 变。三样东西，各 1 个实体：
 *  - 墙外压暗的地面（ground，见 storm-ground.ts）：从圈线往外铺出去的一大片半透明的暗影，圈线上最浓、没有硬边——风暴里的地面发暗、褪色，不管脚下是哪种地面都看得出风暴在哪；
 *  - 雾墙（curtain）：沿着圈线立起来的三米高的灰紫色雾幕，墙脚浓、往上淡出、顶边高低不齐。镜头在高处往下看，墙太高会在画面上盖住一大片，所以只做这么矮；
 *  第 5 轮返修：以前是“紫 · 白 · 紫”三条发光的带子，像画在地上的一条 UI 线，也是全场最霓虹的颜色；现在没有任何发光的硬线。
 *  - 下一圈的提示（next）：贴地的一圈羊皮纸白的小点（半透明、不发光），只是“提示”，不能比风暴本身和角色更抢眼。
 * 不闪烁、不抖动（docs/art-direction.md 第 8.2 节）。
 * 没有“远处的整圈光幕”：镜头只看得到焦点周围二三十米的地面（超宽屏、拉到最远时左右各约 57 米），离风暴远的时候墙根本不在画面里（远处的看小地图）。
 * 三样都要贴着起伏的地面，没法只建一次再缩放：只建镜头附近的一段弧（一百五十米长），圈缩了一米左右或镜头沿着圈走远了才重建一次，
 * 两次重建之间用缩放跟住半径（压暗的地面在圈很小、人在风暴深处、合拢以后另有办法，见 storm-ground.ts）。雾墙和提示点在镜头离圈远的时候不画；压暗的地面只有人在圈里、离圈远的时候才不画，在风暴里不管多深都画。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { CircleState } from '../sim/types.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import { hex, MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';
import { CIRCLE } from './palette.ts';
import { EDGE_HALF_LENGTH, EDGE_RANGE, EDGE_REBUILD_RADIUS, EDGE_REBUILD_SLIDE, MIN_VISIBLE_RADIUS, StormGround } from './storm-ground.ts';
import type { HeightField } from './terrain-mesh.ts';

export { buildEdgeKit, EDGE_INSIDE, EDGE_OUTSIDE, EDGE_RANGE, EDGE_REBUILD_RADIUS } from './storm-ground.ts';

/** 雾墙的重建门槛（米），比压暗的地面略大一点，两者不会总在同一帧重建。 */
const CURTAIN_REBUILD_RADIUS = 1.3;

/** 这一帧墙和提示环该怎么摆（纯计算，测试用）。 */
export function circlePresentation(circle: CircleState): { wallVisible: boolean; wallRadius: number; nextVisible: boolean; nextRadius: number } {
  const wallVisible = circle.radius >= MIN_VISIBLE_RADIUS;
  const nextVisible = circle.toRadius >= MIN_VISIBLE_RADIUS && circle.toRadius < circle.radius - 0.5;
  return { wallVisible, wallRadius: Math.max(circle.radius, MIN_VISIBLE_RADIUS), nextVisible, nextRadius: Math.max(circle.toRadius, MIN_VISIBLE_RADIUS) };
}

/** 沿着圈的东西（雾墙、下一圈的提示点）该画哪一段弧（纯计算，测试用）：angle 是弧的正中（从圆心看焦点的方向，0 = +Z、π/2 = +X），half 是半张角。 */
export function edgeArc(circle: Pick<CircleState, 'cx' | 'cz' | 'radius'>, focusX: number, focusZ: number): { visible: boolean; angle: number; half: number } {
  const dx = focusX - circle.cx, dz = focusZ - circle.cz;
  const visible = circle.radius >= MIN_VISIBLE_RADIUS && Math.abs(Math.hypot(dx, dz) - circle.radius) < EDGE_RANGE;
  return { visible, angle: Math.atan2(dx, dz), half: Math.min(Math.PI, EDGE_HALF_LENGTH / Math.max(circle.radius, MIN_VISIBLE_RADIUS)) };
}

/** 矮光幕：每条竖纹大约这么宽（米），总高（米）。 */
const CURTAIN_STEP = 0.6;
const CURTAIN_HEIGHT = 3.2;

/**
 * 近处的矮光幕：沿着圈立起来的一条条竖纹（隔一条淡一条），墙脚贴着地面、最实，往上淡出。坐标相对圆心。
 * 配凋零风暴墙的半透明材质（颜色在材质里，这里只有亮度和透明度）。
 */
export function buildCurtainKit(field: HeightField, cx: number, cz: number, radius: number, angle: number, half: number): MeshKit {
  const kit = new MeshKit();
  const steps = Math.max(8, Math.ceil((2 * half * radius) / CURTAIN_STEP));
  // 四层：墙脚实 → 中段 → 上沿淡出（上沿的高度一条高一条低，顶边是波浪形的，不是一刀切的平线）。
  // 明暗：墙脚略暗（接着地上的暗影），中段是雾的本色，往上淡出；没有比 1 更亮的地方（不泛光）。
  const layers: readonly (readonly [number, number, number])[] = [[0.05, 0.85, 0.7], [CURTAIN_HEIGHT * 0.3, 0.6, 1], [CURTAIN_HEIGHT * 0.65, 0.26, 1.05], [CURTAIN_HEIGHT, 0, 1]];
  for (let s = 0; s < steps; s += 1) {
    // 三条一组：实 · 淡 · 更淡（比“隔一条淡一条”柔和，远看是一片渐变而不是斑马纹）。
    const fade = [1, 0.72, 0.5][s % 3]!;
    const u0 = angle - half + (2 * half * s) / steps, u1 = angle - half + (2 * half * (s + 1)) / steps;
    const x0 = Math.sin(u0) * radius, z0 = Math.cos(u0) * radius, x1 = Math.sin(u1) * radius, z1 = Math.cos(u1) * radius;
    const y0 = field.sample(cx + x0, cz + z0), y1 = field.sample(cx + x1, cz + z1);
    const normal: Vec3 = [Math.sin((u0 + u1) / 2), 0, Math.cos((u0 + u1) / 2)];
    const base = kit.vertexCount;
    const tall = 0.72 + 0.2 * Math.sin(s * 0.9) + 0.08 * Math.sin(s * 2.3 + 1);
    for (const [h, alpha, light] of layers) {
      const y = h <= 0.05 ? h : h * tall;
      kit.vert([x0, y0 + y, z0], normal, [light, light, light], alpha * fade);
      kit.vert([x1, y1 + y, z1], normal, [light, light, light], alpha * fade);
    }
    for (let l = 0; l + 1 < layers.length; l += 1) {
      const a = base + l * 2;
      kit.indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  return kit;
}

/** 下一圈的小圆点：每隔多少米一颗、半径（米）、离地（米）。 */
const NEXT_GAP = 1.7;
const NEXT_DOT = 0.09;
const NEXT_LIFT = 0.12;
/** 羊皮纸白（palette 的 CIRCLE.next；和灰紫的风暴、四种地面都分得开），半透明，不超过泛光阈值。 */
const NEXT_COLOR: Rgb = hex(CIRCLE.next);
export const NEXT_ALPHA = 0.6;

/**
 * 下一圈的提示：贴地的一串小圆点（六边形，中间实、边上淡出）。坐标相对圆心。
 * 配“白色半透明 × 顶点色”的材质（glowSoft）：只是提示，要比圈的亮边、角色、掉落物都低调，不描黑边。
 */
export function buildNextKit(field: HeightField, cx: number, cz: number, radius: number, angle: number, half: number): MeshKit {
  const kit = new MeshKit();
  const steps = Math.max(6, Math.ceil((2 * half * radius) / NEXT_GAP));
  for (let s = 0; s < steps; s += 1) {
    const u = angle - half + (2 * half * (s + 0.5)) / steps;
    const x = Math.sin(u) * radius, z = Math.cos(u) * radius;
    const y = field.sample(cx + x, cz + z) + NEXT_LIFT;
    const centre = kit.vert([x, y, z], [0, 1, 0], NEXT_COLOR, NEXT_ALPHA);
    const first = kit.vertexCount;
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2;
      const px = x + Math.sin(a) * NEXT_DOT, pz = z + Math.cos(a) * NEXT_DOT;
      kit.vert([px, field.sample(cx + px, cz + pz) + NEXT_LIFT, pz], [0, 1, 0], NEXT_COLOR, NEXT_ALPHA * 0.55);
    }
    for (let i = 0; i < 6; i += 1) kit.indices.push(centre, first + i, first + ((i + 1) % 6));
  }
  return kit;
}

/** 一段贴地的弧（矮光幕 / 下一圈的虚线）：记着它现在这张网格是按什么建的，过时了就重建。 */
class LocalArc {
  shown = false;
  rebuilds = 0;
  private built = { cx: 0, cz: 0, radius: -1, angle: 0, half: 0 };

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    readonly entity: EntityHandle,
    private readonly build: (cx: number, cz: number, radius: number, angle: number, half: number) => MeshKit,
    private readonly rebuildRadius = EDGE_REBUILD_RADIUS,
  ) {}

  /** radius = 这一圈现在的半径；visible = 该不该画（已含“离镜头够近”）。 */
  update(cx: number, cz: number, radius: number, visible: boolean, angle: number, half: number): void {
    const world = this.world;
    if (visible !== this.shown) {
      this.shown = visible;
      world.set(this.entity, Visibility, { state: visible ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    }
    if (!visible) return;
    const built = this.built;
    let turn = Math.abs(angle - built.angle) % (Math.PI * 2);
    if (turn > Math.PI) turn = Math.PI * 2 - turn;
    const stale =
      built.radius < 0 || built.cx !== cx || built.cz !== cz ||
      Math.abs(radius - built.radius) > this.rebuildRadius ||
      // 整圈都建了（小圈）就不用管焦点转到哪儿；否则焦点沿圈走远了、或者圈缩小后这段弧不够长了，就重建。
      (built.half < Math.PI && (turn * radius > EDGE_REBUILD_SLIDE || half > built.half * 1.25));
    if (stale) {
      const mesh = this.assets.createOwned(this.build(cx, cz, radius, angle, half).toMeshAsset()).unwrap();
      world.set(this.entity, MeshFilter, { assetHandle: mesh }).unwrap();
      this.assets.release(mesh).unwrap();
      this.built = { cx, cz, radius, angle, half };
      this.rebuilds += 1;
    }
    const scale = radius / this.built.radius;
    world.set(this.entity, Transform, { pos: [cx, 0, cz], scale: [scale, 1, scale] }).unwrap();
  }
}

export class CircleView {
  private readonly ground: StormGround;
  private readonly curtain: LocalArc;
  private readonly next: LocalArc;
  readonly meshEntityCount = 3;

  constructor(private readonly world: World, assets: AssetRegistry, materials: RoyaleMaterials, field: HeightField) {
    const spawn = (kit: MeshKit, material: MaterialHandle) => {
      const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
      const e = world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: Visibility, data: { state: VisibilityStateValue.hidden } },
          { component: ShadowParticipation, data: { cast: false, receive: false } },
        )
        .unwrap();
      assets.release(mesh).unwrap();
      return e;
    };
    // 三样先放一小段占位，第一次 update 时按真实位置重建。
    this.ground = new StormGround(world, assets, materials.glowSoft, field);
    this.curtain = new LocalArc(world, assets, spawn(buildCurtainKit(field, 0, 0, 10, 0, 0.5), materials.wall), (cx, cz, r, a, h) => buildCurtainKit(field, cx, cz, r, a, h), CURTAIN_REBUILD_RADIUS);
    this.next = new LocalArc(world, assets, spawn(buildNextKit(field, 0, 0, 10, 0, 0.5), materials.glowSoft), (cx, cz, r, a, h) => buildNextKit(field, cx, cz, r, a, h));
  }

  /** focusX / focusZ 是镜头焦点（跟着的那个人）的位置：压暗的地面、矮光幕和小圆点只画它附近的一段。now 留着给以后的动画用。 */
  update(circle: CircleState, _now: number, focusX = 0, focusZ = 0): void {
    const view = circlePresentation(circle);
    const arc = edgeArc(circle, focusX, focusZ);
    this.ground.update(circle, focusX, focusZ);
    this.curtain.update(circle.cx, circle.cz, circle.radius, view.wallVisible && arc.visible, arc.angle, arc.half);
    // 下一圈的半径在一轮缩圈里是固定的，这段弧只会因为焦点走远而重建。
    this.scratch.cx = circle.cx;
    this.scratch.cz = circle.cz;
    this.scratch.radius = view.nextRadius;
    const nextArc = edgeArc(this.scratch, focusX, focusZ);
    this.next.update(circle.cx, circle.cz, view.nextRadius, view.nextVisible && nextArc.visible, nextArc.angle, nextArc.half);
  }
  private readonly scratch = { cx: 0, cz: 0, radius: 0 };

  /** 压暗的地面现在是不是显示着、一共重建了几次、是哪个实体、画着哪张网格（测试和排查用）。 */
  get edgeVisible(): boolean {
    return this.ground.shown;
  }
  get edgeRebuilds(): number {
    return this.ground.rebuilds;
  }
  get edgeEntity(): EntityHandle {
    return this.ground.entity;
  }
  get edgeKit(): MeshKit | null {
    return this.ground.kit;
  }

  dispose(): void {
    this.ground.dispose();
    for (const arc of [this.curtain, this.next]) this.world.despawn(arc.entity).unwrap();
  }
}

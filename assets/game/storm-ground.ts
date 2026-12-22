/**
 * 凋零风暴里压暗的地面（1 个实体，由 circle-view.ts 管）：站在风暴里，脚下和周围一定是暗的，不管离圈多远、圈还剩多大。
 *
 * 只建镜头附近的一块（整张图太大），所以分两种建法：
 *  - 沿着圈线的一段弧形带子（buildEdgeKit）：圈线上最浓，往圈外铺开。人在圈里或离圈不远时用；
 *    人越往风暴里走，带子就往外铺得越远（每 REACH_STEP 米一档），保证人身边看得到的地方都铺到；
 *  - 以人为中心的一整片（buildBlanketKit）：离圈太远（圈线早就不在画面里）、或者风暴已经合拢没有圈线时用。
 * 第二种平时几乎用不到：一次缩圈最多走 60 米，14 分半以后才会合拢到 0。王冠决战一口气能收一百多米、随时可能合拢（见 docs/endgame-showdown.md）。
 *
 * 圈在动的时候，两次重建之间整张网格跟着圈缩放，暗边才和雾墙一样是平滑滑过去的。缩放会让顶点横着挪一小段，
 * 所以人在风暴里、圈在收的时候，每个顶点的高度取它接下来要滑过的那一小段里最高的地面（sweep），免得滑进坡里、地面一闪一闪地变亮；
 * 圈一停就按停住的大小重建一次，重新贴紧地面。
 *
 * 两种建法的坐标都相对圆心，实体也一直放在圆心：半透明的东西谁先画是按实体的位置排的（materials.ts 开头），
 * 跟着人跑的话，光柱、脚下的影子和它的叠放先后就会变。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { CircleState } from '../sim/types.ts';
import type { MaterialHandle } from './materials.ts';
import { hex, MeshKit, type Rgb } from './mesh-kit.ts';
import { CIRCLE } from './palette.ts';
import type { HeightField } from './terrain-mesh.ts';

/** 圈的半径小于这个值就当作已经合拢，没有圈线了。 */
export const MIN_VISIBLE_RADIUS = 0.6;

/** 镜头焦点还在圈里时，离圈这么近（米）才画（在圈外不管多远都画）。要盖住 32:9 的屏幕把镜头拉到最远时的左右上角（离焦点约 60 米）。 */
export const EDGE_RANGE = 62;
/** 只建焦点两侧各这么长的一段弧（米）：最多能看到的 57 米 + 焦点沿圈走出 EDGE_REBUILD_SLIDE 才重建的 14 米 + 两头淡出的几米。 */
export const EDGE_HALF_LENGTH = 76;
/** 沿着圈线，每段大约这么长（米）。段越短越贴地。 */
const EDGE_STEP = 0.75;
/** 带子最外沿那一圈，每段最多这么长（米）：圈很小的时候，照圈线分段的话外面会变成又长又直的大块，被起伏的地面戳穿。 */
const OUTER_STEP = 4;
/** 暗影带：往圈里淡入多远、往圈外铺多远（米；镜头拉到最远时，16:9 看得到约 34 米，32:9 约 60 米），离地的高度（米）。 */
export const EDGE_INSIDE = 1.6;
export const EDGE_OUTSIDE = 62;
const EDGE_LIFT = 0.18;
type Row = readonly [number, number, number];
/**
 * 暗影带的横截面：[离圈线多远（米，正 = 圈外）, 透明度, 明暗]。圈里淡入 → 圈线上最浓 → 圈外一片均匀的暗 → 末端淡出。
 * 每条不超过 4 米宽，起伏的地面上才不会被小土包顶穿。
 */
const EDGE_PROFILE: readonly Row[] = [
  [-EDGE_INSIDE, 0, 1], [-0.5, 0.2, 1], [0, 0.62, 0.8], [0.7, 0.66, 0.8], [2.2, 0.56, 1], [5, 0.52, 1], [9, 0.5, 1], [13, 0.5, 1], [17, 0.5, 1], [21, 0.5, 1],
  [25, 0.5, 1], [29, 0.5, 1], [33, 0.5, 1], [37, 0.5, 1], [41, 0.5, 1], [45, 0.5, 1], [49, 0.5, 1], [53, 0.5, 1], [57, 0.46, 1], [EDGE_OUTSIDE, 0, 1],
];
/** 圈外均匀的那一片有多浓。 */
const FLAT_ALPHA = 0.5;
/**
 * 人在风暴里每深入这么多米，带子往外多铺这么多米；另外总是再多铺一档：
 * 网格跟着圈缩放时外沿会往里收（圈越小收得越多，最多七米左右），不留余量的话超宽屏的角落会在重建前亮一下。
 */
const REACH_STEP = 8;

/**
 * 半径变了这么多（米）或焦点沿圈走了这么远（米）就重建。
 * 第一圈每秒缩 2 米：1 米重建一次 = 每秒 2 次（原来 0.4 米一次是每秒 5 次）；矮光幕的门槛略大一点，两者不会总在同一帧重建。
 */
export const EDGE_REBUILD_RADIUS = 1;
export const EDGE_REBUILD_SLIDE = 14;
/**
 * 圈小于这么大（米）以后，改成每缩百分之五就重建一次（但不细过 SMALL_STEP_MIN 米）：
 * 要是还等到缩满 1 米，圈从 2 米缩到 1 米时整张网格会跟着缩一半，铺到 62 米外的暗影只剩三十来米，画面边上会提前变亮。
 */
const SMALL_RADIUS = 12;
const SMALL_STEP_MAX = 0.25;
const SMALL_STEP_MIN = 0.06;
/**
 * 人在圈外深过 FAR_ENTER 米算“深处”，回到 FAR_LEAVE 米以内才算出来（错开一截，免得在边界上来回换）。
 * 圈线这时已经很远（16:9 拉到最远看得到约 34 米，只有超宽屏的边上还看得见），不用照着它细分，弧也只取人身边的一段（FAR_HALF_LENGTH），
 * 省一半顶点。人离圆心不到 FAR_FULL 米时画面会跨过圆心，画整圈。
 */
const FAR_ENTER = 40;
const FAR_LEAVE = 36;
const FAR_HALF_LENGTH = 114;
const FAR_FULL = 80;
const FAR_FULL_LEAVE = 84;
/** 画面里最远看得到离焦点这么多米的地面（32:9 拉到最远时的两个上角）。圈小的时候画面能越过圈看到对面的风暴，那时要画整圈。 */
const SIGHT = 60;
/** 比这更深（米）就不再跟着圈缩放：圈线在任何屏幕上都看不见了，网格不动，地面最贴合。 */
const FOLLOW_DEPTH = 60;

/** 以人为中心的那一整片：铺多远（米）、人走出多远（米）才重建。两者的差 = 人身边至少盖住多远。 */
const BLANKET_REACH = 72;
const BLANKET_SLIDE = 8;
/** 人离圈线这么远（米）以后换成一整片，回到这么近再换回带子（错开一截，免得在边界上来回换）。都比 BLANKET_REACH 大，所以那一片绝不会盖到圈里。 */
const BLANKET_ENTER = 84;
const BLANKET_LEAVE = 76;

/** 暗影的颜色：带一点紫的灰黑（palette 的 CIRCLE.outsideTint），不发光。 */
const EDGE_SHADE: Rgb = hex(CIRCLE.outsideTint);

/** 横截面铺到 outside 米：62 米就是 EDGE_PROFILE 本身，更远就把均匀的那一片接长，末端照样淡出。 */
function edgeRows(outside: number): readonly Row[] {
  if (outside <= EDGE_OUTSIDE) return EDGE_PROFILE;
  const rows = EDGE_PROFILE.slice(0, -2);
  for (let r = 57; r < outside - 6; r += 4) rows.push([r, FLAT_ALPHA, 1]);
  rows.push([outside - 5, 0.46, 1], [outside, 0, 1]);
  return rows;
}

/** keep = 下次重建之前会缩到几倍（1 = 不缩）：高度取这一路上最高的地面。 */
function shadeVertex(kit: MeshKit, field: HeightField, cx: number, cz: number, x: number, z: number, alpha: number, tone: number, keep = 1): void {
  let y = field.sample(cx + x, cz + z);
  if (keep < 1) {
    // 每隔一米左右（不到地形一格）看一眼
    const samples = Math.max(1, Math.ceil(Math.hypot(x, z) * (1 - keep)));
    for (let i = 1; i <= samples; i += 1) {
      const k = 1 - ((1 - keep) * i) / samples;
      y = Math.max(y, field.sample(cx + x * k, cz + z * k));
    }
  }
  kit.vert([x, y + EDGE_LIFT, z], [0, 1, 0], [EDGE_SHADE[0] * tone, EDGE_SHADE[1] * tone, EDGE_SHADE[2] * tone], alpha);
}

/** 把“一格一格沿着圈走、每格一整列横截面”的顶点连成面。 */
function stitch(kit: MeshKit, first: number, steps: number, rows: number): void {
  for (let s = 0; s < steps; s += 1) {
    for (let r = 0; r + 1 < rows; r += 1) {
      const k = first + s * rows + r, n = k + rows;
      kit.indices.push(k, n + 1, n, k, k + 1, n + 1);
    }
  }
}

/**
 * 墙外压暗的地面（以前叫“亮边”，第 5 轮返修前它是一条紫白紫的亮线）：贴着地面的一段弧形带子，坐标相对圆心 (cx, cz)。
 * 从圈线往里 EDGE_INSIDE 米开始淡入，圈线上最浓（墙脚的一道深影），往外一直铺到 outside 米、末端淡出——
 * 风暴里的地面整片发暗、褪色，圈在哪一眼就看得出，但没有任何一条硬线。配“半透明 × 顶点色”的材质（glowSoft）。
 * 高度逐点取地形高度再抬一点；half = π 时是一整圈。coarse = 不照着圈线细分（人在深处时用）；sweep = 下次重建之前半径还会缩多少米。
 */
export function buildEdgeKit(field: HeightField, cx: number, cz: number, radius: number, angle: number, half: number, outside = EDGE_OUTSIDE, coarse = false, sweep = 0): MeshKit {
  const kit = new MeshKit();
  const steps = Math.max(8, coarse ? 0 : Math.ceil((2 * half * radius) / EDGE_STEP), Math.ceil((2 * half * (radius + outside)) / OUTER_STEP));
  const rows = edgeRows(outside);
  const keep = 1 - sweep / radius;
  const first = kit.vertexCount;
  for (let s = 0; s <= steps; s += 1) {
    const u = angle - half + (2 * half * s) / steps;
    // 弧的两头淡出（不是整圈的时候），免得带子的断口是一刀切的。
    const end = half >= Math.PI ? 1 : Math.min(1, Math.min(s, steps - s) / 6);
    for (const [offset, alpha, tone] of rows) {
      const r = Math.max(0.05, radius + offset);
      shadeVertex(kit, field, cx, cz, Math.sin(u) * r, Math.cos(u) * r, alpha * end, tone, keep);
    }
  }
  stitch(kit, first, steps, rows.length);
  return kit;
}

/** 以 (focusX, focusZ) 为中心的一整片暗影，边上淡出。坐标仍然相对圆心 (cx, cz)，浓淡和带子在圈外的那一片一样。 */
export function buildBlanketKit(field: HeightField, cx: number, cz: number, focusX: number, focusZ: number): MeshKit {
  const kit = new MeshKit();
  const rows: Row[] = [];
  for (let r = 0; r < BLANKET_REACH - 6; r += 4) rows.push([r, FLAT_ALPHA, 1]);
  rows.push([BLANKET_REACH - 5, 0.46, 1], [BLANKET_REACH, 0, 1]);
  const steps = Math.ceil((2 * Math.PI * BLANKET_REACH) / OUTER_STEP);
  for (let s = 0; s <= steps; s += 1) {
    const u = (2 * Math.PI * s) / steps;
    // 最里面一圈收在正中间的一个点上，不留小洞。
    for (const [r, alpha, tone] of rows) shadeVertex(kit, field, cx, cz, focusX - cx + Math.sin(u) * r, focusZ - cz + Math.cos(u) * r, alpha, tone);
  }
  stitch(kit, 0, steps, rows.length);
  return kit;
}

/** 人在圈外 depth 米时，平时那段弧（两侧各 EDGE_HALF_LENGTH）够不够盖住画面里圈对面的风暴；不够就是 true。 */
function seesAcross(radius: number, depth: number): boolean {
  const from = radius + depth;
  // 圈线上离焦点 SIGHT 米的那一点，从圆心看偏了多少角度（余弦定理）。
  const cos = (from * from + radius * radius - SIGHT * SIGHT) / (2 * from * radius);
  // 换成沿圈线走多少米来比；弧的两头各有四五米是淡出的，不算数。圈大的时候这个数总是六十来米，一定够。
  return cos < 1 && Math.acos(Math.max(-1, cos)) * radius > EDGE_HALF_LENGTH - 8;
}

/** 现在这张网格是按什么建的。 */
interface Built {
  kind: 'none' | 'edge' | 'blanket';
  cx: number;
  cz: number;
  /** 带子：圈的半径、弧的正中和半张角、比 EDGE_OUTSIDE 多铺的米数。 */
  radius: number;
  angle: number;
  half: number;
  extra: number;
  /** 带子：是不是按“深处”建的（见 FAR_ENTER）；高度有没有按“还要往里滑”抬过。 */
  far: boolean;
  swept: boolean;
  /** 一整片：中心在哪。 */
  focusX: number;
  focusZ: number;
}

export class StormGround {
  readonly entity: EntityHandle;
  shown = false;
  rebuilds = 0;
  /** 现在画着的那张网格的顶点（测试和排查用）；还没画过为 null。 */
  kit: MeshKit | null = null;
  private built: Built = { kind: 'none', cx: 0, cz: 0, radius: 0, angle: 0, half: 0, extra: 0, far: false, swept: false, focusX: 0, focusZ: 0 };

  constructor(private readonly world: World, private readonly assets: AssetRegistry, material: MaterialHandle, private readonly field: HeightField) {
    // 先放一小段占位，第一次 update 时按真实位置重建。
    const mesh = assets.createOwned(buildEdgeKit(field, 0, 0, 10, 0, 0.5).toMeshAsset()).unwrap();
    this.entity = world
      .spawn(
        { component: Transform, data: { pos: [0, 0, 0] } },
        { component: MeshFilter, data: { assetHandle: mesh } },
        { component: MeshRenderer, data: { materials: [material] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: false, receive: false } },
      )
      .unwrap();
    assets.release(mesh).unwrap();
  }

  update(circle: Pick<CircleState, 'cx' | 'cz' | 'radius' | 'shrinking'>, focusX: number, focusZ: number): void {
    const { cx, cz } = circle;
    const dx = focusX - cx, dz = focusZ - cz;
    /** 焦点在圈外多深（米）；负数 = 还在圈里。 */
    const depth = Math.hypot(dx, dz) - circle.radius;
    // 只有在圈里、而且离圈线够远（画面里看不到风暴）才不画；在风暴里不管多深都要画。
    const visible = depth > -EDGE_RANGE;
    if (visible !== this.shown) {
      this.shown = visible;
      this.world.set(this.entity, Visibility, { state: visible ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    }
    if (!visible) return;
    const blanket = circle.radius < MIN_VISIBLE_RADIUS || depth > (this.built.kind === 'blanket' ? BLANKET_LEAVE : BLANKET_ENTER);
    const scale = blanket ? this.updateBlanket(cx, cz, focusX, focusZ) : this.updateEdge(circle, Math.atan2(dx, dz), depth);
    this.world.set(this.entity, Transform, { pos: [cx, 0, cz], scale: [scale, 1, scale] }).unwrap();
  }

  private updateBlanket(cx: number, cz: number, focusX: number, focusZ: number): number {
    const b = this.built;
    if (b.kind !== 'blanket' || b.cx !== cx || b.cz !== cz || Math.hypot(focusX - b.focusX, focusZ - b.focusZ) > BLANKET_SLIDE) {
      this.rebuild(buildBlanketKit(this.field, cx, cz, focusX, focusZ), { kind: 'blanket', cx, cz, radius: 0, angle: 0, half: Math.PI, extra: 0, far: false, swept: false, focusX, focusZ });
    }
    return 1;
  }

  private updateEdge(circle: Pick<CircleState, 'cx' | 'cz' | 'radius' | 'shrinking'>, angle: number, depth: number): number {
    const { cx, cz, radius } = circle;
    const b = this.built;
    const far = depth > (b.kind === 'edge' && b.far ? FAR_LEAVE : FAR_ENTER);
    // 弧有多长、焦点沿弧走了多远，都按这个半径算：平时是圈线，深处是人站的地方。
    const along = far ? radius + depth : radius;
    const outside = depth > 0;
    const full = far ? along < (b.far && b.half >= Math.PI ? FAR_FULL_LEAVE : FAR_FULL) : outside && seesAcross(radius, depth);
    const half = full ? Math.PI : Math.min(Math.PI, (far ? FAR_HALF_LENGTH : EDGE_HALF_LENGTH) / along);
    const small = radius < SMALL_RADIUS;
    const step = small ? Math.min(SMALL_STEP_MAX, Math.max(SMALL_STEP_MIN, radius * 0.05)) : EDGE_REBUILD_RADIUS;
    // 人在圈里、圈还大的时候不接长，和以前一模一样。
    const extra = outside || small ? (Math.max(0, Math.ceil(depth / REACH_STEP)) + 1) * REACH_STEP : 0;
    const follow = depth <= FOLLOW_DEPTH;
    const swept = outside && circle.shrinking;
    let turn = Math.abs(angle - b.angle) % (Math.PI * 2);
    if (turn > Math.PI) turn = Math.PI * 2 - turn;
    const stale =
      b.kind !== 'edge' || b.far !== far || b.cx !== cx || b.cz !== cz ||
      Math.abs(radius - b.radius) > step ||
      // 整圈都建了（小圈）就不用管焦点转到哪儿；否则焦点沿圈走远了、或者圈缩小后这段弧不够长了，就重建。
      (b.half < Math.PI && (turn * along > EDGE_REBUILD_SLIDE || half > b.half * 1.25 || full)) ||
      // 人在风暴里：圈开始收了要把高度抬起来，圈停了要按停住的大小重新贴紧地面。
      (outside && (swept !== b.swept || (!swept && radius !== b.radius))) ||
      // 往外铺得不够远了就接长；用不着那么长了再缩回来（多留两档，免得在边界上来回建）。
      extra > b.extra || extra < b.extra - REACH_STEP * 2;
    if (stale) {
      const kit = buildEdgeKit(this.field, cx, cz, radius, angle, half, EDGE_OUTSIDE + extra, far, swept ? step : 0);
      this.rebuild(kit, { kind: 'edge', cx, cz, radius, angle, half, extra, far, swept, focusX: 0, focusZ: 0 });
    }
    // 两次重建之间用缩放跟住半径，和雾墙一起平滑地滑。
    return follow ? radius / this.built.radius : 1;
  }

  private rebuild(kit: MeshKit, built: Built): void {
    const mesh = this.assets.createOwned(kit.toMeshAsset()).unwrap();
    this.world.set(this.entity, MeshFilter, { assetHandle: mesh }).unwrap();
    this.assets.release(mesh).unwrap();
    this.kit = kit;
    this.built = built;
    this.rebuilds += 1;
  }

  dispose(): void {
    this.world.despawn(this.entity).unwrap();
  }
}

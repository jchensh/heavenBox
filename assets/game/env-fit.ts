/**
 * 把一个套件节点“摆”到地图上某一处要做的几道算术（纯函数，不碰引擎）：
 * 量它的大小 → 缩放到对上碰撞圆、同时不超过限高 → 在斜坡上找落脚的高度 → 拼成一个 4×4 矩阵。
 *
 * 美术文件各种不规范的情况都在这里兜住：
 *  - 节点在文件里排成一排（节点带平移）：平移根本不进这里（NodeInfo 里只有旋转和缩放）；
 *  - 原点不在底部：按包围盒最低点落地；
 *  - 石头这类“按包围盒量占地”的节点，原点没放在正中、甚至顶点整体带着十几米的偏移：按包围盒的水平中心回正；
 *  - 树这类“手填占地”的节点不回正（树干不在包围盒正中），原点要是落在自己的包围盒水平范围之外，判为不可用；
 *    原点还在包围盒里、但离树干底部太远的（原点放在了树冠正下方而不是树干底下），同样判为不可用——不然树干会立在碰撞圆外面；
 *  - 做得太高：等比缩小到限高以内；缩完占地比碰撞圆小太多的，这一处不用模型。
 */
import { PROP_MAX_HEIGHT, type EnvNodeDef, type EnvSlotId } from './env-rules.ts';

export type Vec3 = readonly [number, number, number];

/** 一个套件节点的尺寸信息（由 env-kit-nodes.ts 从加载好的模型里取）。 */
export interface NodeInfo {
  /** 包围盒（米）：已经乘过节点自己的旋转、缩放，和清单里槽位的 scale / yawDeg；节点自己的平移不算。 */
  readonly min: Vec3;
  readonly max: Vec3;
  /** 上面说的“旋转 × 缩放”那个 3×3 矩阵，列主序 9 个数。 */
  readonly rs: readonly number[];
  /**
   * 真实顶点离“包围盒水平中心”最远的水平距离（米）。读得到顶点数据时才有；
   * 没有就用包围盒四角的距离代替——那是个只会偏大的估计（模型会被摆得偏小，但不会鼓出碰撞圆）。
   */
  readonly reach?: number;
  /**
   * 最底下那一截（从最低点往上 TRUNK_BAND 这么高）的顶点，水平方向的中心在哪（米，相对节点原点）。读得到顶点数据时才有。
   * 对树来说这就是“树干底部的中心”：手填占地的节点靠它判断原点是不是真的在树干底下。
   */
  readonly base?: readonly [number, number];
}

/** “最底下那一截”有多高：整件高度的这么多成（5 米的树就是离地 0.3 米以内，正好是板根 / 树干底）。 */
export const TRUNK_BAND = 0.06;
/**
 * 手填占地的节点（树），树干底部的中心最多离原点多远：手填占地半径的这么多成。
 * 碰撞圆是以原点为圆心的；树干底部偏出半个占地半径，树干就有一半立在碰撞圆外面了——玩家看到的是“空地上撞墙、树干能穿过去”。
 */
export const TRUNK_OFFSET_MAX = 0.5;

/** 查一个节点的尺寸；null = 这个节点现在用不了（套件没到货、文件里没有它、读不出来……）。 */
export type NodeLookup = (slot: EnvSlotId, node: string) => NodeInfo | null;

/** 为什么这一处不能用模型。 */
export type FitFailure =
  /** 手填占地的节点，原点不在树干底下：在自己的包围盒水平范围之外（多半是导出前把“位置”也应用掉了），或者离树干底部的中心太远。 */
  | 'bad-origin'
  /** 太高：缩到限高以内以后，占地比碰撞圆小得太多。 */
  | 'too-tall'
  /** 包围盒是空的 / 压扁的 / 含无效数。 */
  | 'degenerate'
  /** 废墟的部件：缩到下限也放不进碰撞圆。 */
  | 'no-room'
  /** 地标的构件：缩到下限还是伸进了首领场地、或挡住了场地里的地面。 */
  | 'blocked';

/** 节点 1 倍大小时的几个量（已经乘上逐件修正 baseScale）。 */
export interface NodeMetrics {
  /** 最高点到最低点（米）。 */
  readonly height: number;
  /** 最低点的高度（原点在底部时是 0，原点在中心时是负的）。 */
  readonly minY: number;
  /** 占地半径（米）。 */
  readonly footprint: number;
  /** 摆放前要先挪掉的水平偏移（按包围盒量占地的节点 = 包围盒水平中心；手填占地的节点 = 0）。 */
  readonly centerX: number;
  readonly centerZ: number;
}

export type MetricsResult = { readonly ok: true; readonly value: NodeMetrics } | { readonly ok: false; readonly reason: FitFailure };

/** 原点“在包围盒水平范围之内”的容差（米）：正好压在边上的不算出界。 */
const ORIGIN_SLACK = 0.02;

/** 量一个节点（1 倍大小）。 */
export function nodeMetrics(def: EnvNodeDef, info: NodeInfo): MetricsResult {
  const s = def.baseScale ?? 1;
  const numbers = [...info.min, ...info.max, ...info.rs, s];
  if (numbers.some((v) => !Number.isFinite(v)) || info.rs.length !== 9 || !(s > 0)) return { ok: false, reason: 'degenerate' };
  const height = (info.max[1] - info.min[1]) * s;
  const halfX = (info.max[0] - info.min[0]) / 2, halfZ = (info.max[2] - info.min[2]) / 2;
  if (!(height > 1e-6) || halfX < 0 || halfZ < 0) return { ok: false, reason: 'degenerate' };
  if (def.footprint === 'bounds') {
    const reach = info.reach !== undefined && Number.isFinite(info.reach) && info.reach > 0 ? info.reach : Math.hypot(halfX, halfZ);
    if (!(reach > 1e-6)) return { ok: false, reason: 'degenerate' };
    return { ok: true, value: { height, minY: info.min[1] * s, footprint: reach * s, centerX: ((info.min[0] + info.max[0]) / 2) * s, centerZ: ((info.min[2] + info.max[2]) / 2) * s } };
  }
  if (!(def.footprint > 0)) return { ok: false, reason: 'degenerate' };
  const inside = info.min[0] <= ORIGIN_SLACK && info.max[0] >= -ORIGIN_SLACK && info.min[2] <= ORIGIN_SLACK && info.max[2] >= -ORIGIN_SLACK;
  if (!inside) return { ok: false, reason: 'bad-origin' };
  // 原点在包围盒里，但不在树干底下（比如原点放在了整棵树包围盒的正中，而树冠是歪的）：量得到“最底下那一截”的中心时才能查。
  if (info.base !== undefined && Math.hypot(info.base[0], info.base[1]) > def.footprint * TRUNK_OFFSET_MAX + ORIGIN_SLACK) return { ok: false, reason: 'bad-origin' };
  return { ok: true, value: { height, minY: info.min[1] * s, footprint: def.footprint * s, centerX: 0, centerZ: 0 } };
}

/**
 * 缩放倍数：想把占地放大到 target，但最高点不能超过 maxHeight。
 * 返回 null = 被限高压小以后占地不到 minFootprint，这一处不用模型。
 */
export function fitScale(metrics: NodeMetrics, target: number, minFootprint: number, maxHeight: number): number | null {
  const k = Math.min(target / metrics.footprint, maxHeight / metrics.height);
  if (!(k > 0) || !Number.isFinite(k)) return null;
  // 留一点浮点误差的余地：正好等于下限的算合格。
  return metrics.footprint * k < minFootprint - 1e-9 ? null : k;
}

/** 落脚处取几个点：圆心 + 占地圆周上均匀的这么多个。 */
export const GROUND_SAMPLES = 6;

/**
 * 斜坡上的落脚高度：圆心和占地圆周上几个点里最低的那个。
 * 只取圆心的话，半径两米多的石头在 12% 的坡上，下坡一侧会悬空三十厘米；取最低点，就是上坡一侧多埋进土里一点。
 */
export function groundUnder(sample: (x: number, z: number) => number, x: number, z: number, radius: number): number {
  let low = sample(x, z);
  for (let i = 0; i < GROUND_SAMPLES; i += 1) {
    const a = (i / GROUND_SAMPLES) * Math.PI * 2;
    low = Math.min(low, sample(x + Math.sin(a) * radius, z + Math.cos(a) * radius));
  }
  return low;
}

/**
 * 拼一个实例矩阵（列主序 16 个数）：
 *   平移到 (x, y, z) × 绕竖轴转 yaw × 挪掉水平偏移 (cx, cz) × 等比缩放 k × 节点的旋转缩放 rs。
 * cx / cz 是“缩放以后”的米数（模型放大到 k 倍后，它的中心离原点多远）。
 * 转向的约定和 mesh-kit.ts 的 append 一样（yaw 为正时 +Z 转向 +X）。
 */
export function composeInstance(x: number, y: number, z: number, yaw: number, k: number, rs: readonly number[], cx = 0, cz = 0): number[] {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 3; c += 1) {
    const vx = rs[c * 3]! * k, vy = rs[c * 3 + 1]! * k, vz = rs[c * 3 + 2]! * k;
    out[c * 4] = vx * cos + vz * sin;
    out[c * 4 + 1] = vy;
    out[c * 4 + 2] = -vx * sin + vz * cos;
  }
  const ox = -cx, oz = -cz;
  out[12] = x + ox * cos + oz * sin;
  out[13] = y;
  out[14] = z - ox * sin + oz * cos;
  out[15] = 1;
  return out;
}

/** 一处摆放的要求。 */
export interface FitRequest {
  readonly def: EnvNodeDef;
  readonly info: NodeInfo;
  /** 摆在哪（障碍的圆心）。 */
  readonly x: number;
  readonly z: number;
  /** 转向（弧度）。逐件的 yawDeg 会再加上去。 */
  readonly yaw: number;
  /** 想要的占地半径，和可以接受的最小占地半径（米）。 */
  readonly target: number;
  readonly minFootprint: number;
  /** 地面高度。 */
  readonly sample: (x: number, z: number) => number;
}

export interface FitPlacement {
  /** 实例矩阵，列主序 16 个数。 */
  readonly matrix: number[];
  /** 相对节点 1 倍大小又乘了多少（不含 baseScale）。 */
  readonly scale: number;
  /** 摆好以后的占地半径（米）。 */
  readonly footprint: number;
  /** 模型最低点 / 最高点的世界高度（米）。 */
  readonly bottom: number;
  readonly top: number;
  /** 落脚处的地面高度（占地圆周上最低的那个点）。 */
  readonly ground: number;
}

export type FitResult = { readonly ok: true; readonly value: FitPlacement } | { readonly ok: false; readonly reason: FitFailure };

/** 把一个节点摆到一处：量 → 缩放 → 落地 → 拼矩阵。 */
export function fitNode(request: FitRequest): FitResult {
  const { def, info } = request;
  const measured = nodeMetrics(def, info);
  if (!measured.ok) return measured;
  const m = measured.value;
  const k = fitScale(m, request.target, request.minFootprint, def.maxHeight ?? PROP_MAX_HEIGHT);
  if (k === null) return { ok: false, reason: 'too-tall' };
  const footprint = m.footprint * k;
  const ground = groundUnder(request.sample, request.x, request.z, footprint);
  const bottom = ground - (def.sink ?? 0);
  const s = def.baseScale ?? 1;
  const yaw = request.yaw + ((def.yawDeg ?? 0) * Math.PI) / 180;
  const matrix = composeInstance(request.x, bottom - m.minY * k, request.z, yaw, k * s, info.rs, m.centerX * k, m.centerZ * k);
  return { ok: true, value: { matrix, scale: k, footprint, bottom, top: bottom + m.height * k, ground } };
}

/**
 * 核对一列实例矩阵能不能交给引擎：长度是 16 的倍数、每个数都是有限的、每个矩阵的三条轴都不是零长（没有被压扁）、最后一行是 0 0 0 1。
 * 引擎的 ECS 不拦这些（长度不对、全是 NaN 的数组照样写得进去），要到渲染器那一头才报 instance-transforms-*，画面上就是整种摆设消失。
 * 返回 null = 合格，否则是一句说明。
 */
export function checkInstanceTransforms(transforms: ArrayLike<number>): string | null {
  if (transforms.length % 16 !== 0) return `长度 ${transforms.length} 不是 16 的倍数`;
  for (let i = 0; i < transforms.length; i += 16) {
    for (let k = 0; k < 16; k += 1) if (!Number.isFinite(transforms[i + k])) return `第 ${i / 16} 个矩阵里有无效的数`;
    for (let c = 0; c < 3; c += 1) {
      if (Math.hypot(transforms[i + c * 4]!, transforms[i + c * 4 + 1]!, transforms[i + c * 4 + 2]!) < 1e-6) return `第 ${i / 16} 个矩阵的缩放是 0`;
    }
    if (transforms[i + 3] !== 0 || transforms[i + 7] !== 0 || transforms[i + 11] !== 0 || transforms[i + 15] !== 1) return `第 ${i / 16} 个矩阵的最后一行不是 0 0 0 1`;
  }
  return null;
}

// ── 废墟的部件（env-plan-ruins.ts 用）────────────────────────────────────────────────────────────

/** 把一个部件摆进一个圆里的要求。 */
export interface PartRequest {
  readonly def: EnvNodeDef;
  readonly info: NodeInfo;
  /** 圆（废墟的碰撞圆）的圆心和半径。 */
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
  /** 部件（包围盒水平中心）摆在哪。 */
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  /** 想要的大小：scale = 相对节点 1 倍大小的倍数；fill = 改成按占地对齐（占地半径，米）。二选一。 */
  readonly scale?: number;
  readonly fill?: number;
  /** 最多压到想要的大小的几成。 */
  readonly minShrink: number;
  /** 部件立在多高的面上（世界高度，米），和它的最高点最多比这个面高多少。 */
  readonly base: number;
  readonly maxHeight: number;
}

/**
 * 把一个部件摆进圆里：想要的大小 → 被限高压小 → 被“整个部件（按它的外接圆算）必须在圆以内”压小。
 * 压到下限还不行：太高记 too-tall，放不进记 no-room。部件按包围盒水平中心对到 (x, z)，最低点落在 base 上（不埋）。
 */
export function fitPart(request: PartRequest): FitResult {
  const { def, info } = request;
  const measured = nodeMetrics(def, info);
  if (!measured.ok) return measured;
  const m = measured.value;
  const wanted = request.fill !== undefined ? request.fill / m.footprint : (request.scale ?? 1);
  if (!(wanted > 0) || !Number.isFinite(wanted)) return { ok: false, reason: 'degenerate' };
  const floor = wanted * request.minShrink - 1e-9;
  const byHeight = Math.min(wanted, request.maxHeight / m.height);
  if (byHeight < floor) return { ok: false, reason: 'too-tall' };
  // 外接圆：圆心在包围盒水平中心、半径 = 占地半径（转多少度都一样）。
  const room = request.radius - Math.hypot(request.x - request.cx, request.z - request.cz);
  const k = Math.min(byHeight, room / m.footprint);
  if (!(k > 0) || k < floor) return { ok: false, reason: 'no-room' };
  const s = def.baseScale ?? 1;
  const yaw = request.yaw + ((def.yawDeg ?? 0) * Math.PI) / 180;
  const matrix = composeInstance(request.x, request.base - m.minY * k, request.z, yaw, k * s, info.rs, m.centerX * k, m.centerZ * k);
  return { ok: true, value: { matrix, scale: k, footprint: m.footprint * k, bottom: request.base, top: request.base + m.height * k, ground: request.base } };
}

// ── 地标的构件（env-plan-landmark.ts 用）─────────────────────────────────────────────────────────

/** “不挡首领场地”要核对的几个量（坐标都相对王庭中心：x / z 是水平位置，y 是比场地地面高多少）。 */
export interface ArenaGuard {
  /** 净空线：构件的任何一点离圆心都不能比它近（米）。 */
  readonly clearance: number;
  /** 首领场地的半径（米）：构件不能挡住场地里的地面。 */
  readonly arena: number;
  /** 镜头的俯角（弧度）。镜头从南（-Z）往北看，高 y 的点会挡住它正北 y ÷ tan(俯角) 米处的地面。 */
  readonly pitch: number;
}

/** 圆心（原点）到线段 (ax, az)–(bx, bz) 最近的距离。 */
function distanceToSegment(ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const length2 = dx * dx + dz * dz;
  const t = length2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + az * dz) / length2)) : 0;
  return Math.hypot(ax + dx * t, az + dz * t);
}

/** 点 (0, pz)（Z 轴上的一个点）在不在轮廓里面（射线法；轮廓至少 3 个角才有“里面”）。 */
function onAxisInside(corners: readonly (readonly [number, number])[], pz: number): boolean {
  if (corners.length < 3) return false;
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i, i += 1) {
    const [ax, az] = corners[i]!;
    const [bx, bz] = corners[j]!;
    if (az > pz !== bz > pz && 0 < ax + ((bx - ax) * (pz - az)) / (bz - az)) inside = !inside;
  }
  return inside;
}

/**
 * 一个摆好的构件（包围盒：底面的轮廓 corners，按绕一圈的顺序给；从 bottom 到 top 这么高）是不是守规矩。
 * 返回 null = 没问题；'inside' = 伸进了净空线；'hides' = 挡住了场地里的地面。
 *
 * 核的是整个包围盒，不只是四个角：两个角之间的边，中段比两头离圆心近（宽 16 米的构件，边的中点比角近 0.3 米多），只看角会漏。
 *  - 净空线：圆心到轮廓每一条边的最近距离；
 *  - 挡地面：高 y 的点挡住的是它正北 y ÷ tan(俯角) 米处的地面，所以整个盒子挡住的地面 = 轮廓沿 +Z 从“底的那一档”平移到“顶的那一档”扫过的那一片。
 *    这一片离圆心最近的地方一定在它的边上：轮廓在底那一档的边、在顶那一档的边、四个角平移划出来的四条线——逐条算最近距离（都是精确的，不取样）。
 *    另外补一条：大到把圆心整个罩在里面的（边都离得远，光算“到边的距离”会当成没事）也算伸进去 / 挡住。
 * 包围盒比真实的轮廓大，所以只会偏严。只给一个角 = 核一根竖棱，给两个 = 核一面竖墙。
 */
export function arenaViolation(corners: readonly (readonly [number, number])[], bottom: number, top: number, guard: ArenaGuard): 'inside' | 'hides' | null {
  const slope = 1 / Math.tan(guard.pitch);
  const low = Math.max(0, Math.min(bottom, top)) * slope, high = Math.max(0, Math.max(bottom, top)) * slope;
  const count = corners.length;
  // 圆心在轮廓里面：整个构件罩在场地正中。
  if (onAxisInside(corners, 0)) return 'inside';
  // 轮廓平移扫过的那一片把圆心罩住了 = 平移路上某一档的轮廓盖着圆心 = Z 轴上从 −high 到 −low 那一段有一头在轮廓里，或者穿过了轮廓的某条边。
  let hides = onAxisInside(corners, -low) || onAxisInside(corners, -high);
  for (let i = 0; i < count; i += 1) {
    const [ax, az] = corners[i]!;
    const [bx, bz] = corners[(i + 1) % count]!;
    if (distanceToSegment(ax, az, bx, bz) < guard.clearance) return 'inside';
    // 这条边和 Z 轴的交点落在 −high 到 −low 之间：平移到某一档时它正好压在圆心上。
    if (ax > 0 !== bx > 0) {
      const cross = az + ((bz - az) * -ax) / (bx - ax);
      if (cross >= -high && cross <= -low) hides = true;
    }
    if (
      distanceToSegment(ax, az + low, bx, bz + low) < guard.arena ||
      distanceToSegment(ax, az + high, bx, bz + high) < guard.arena ||
      distanceToSegment(ax, az + low, ax, az + high) < guard.arena
    ) hides = true;
  }
  return hides ? 'hides' : null;
}

/** 一座地标构件的摆放要求。 */
export interface LandmarkRequest {
  readonly def: EnvNodeDef;
  readonly info: NodeInfo;
  /** 摆在哪（包围盒水平中心的世界位置）和转向。 */
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  /** 王庭中心的世界位置和场地地面的高度。 */
  readonly originX: number;
  readonly originZ: number;
  readonly arenaY: number;
  readonly guard: ArenaGuard;
  /** 最多缩到 1 倍的几成，和每次试着缩多少。 */
  readonly minShrink: number;
  readonly sample: (x: number, z: number) => number;
}

/** 试缩的步子：1 倍 → 0.95 → 0.9 → …… 一直到下限（最后再试一次正好等于下限的）。 */
const SHRINK_STEP = 0.05;

/**
 * 摆一座地标构件：按 1 倍大小（规格是按米建模的）摆，超过限高先等比压到限高；然后核“不挡首领场地”的两条，
 * 不过就一步步缩小再核，缩到下限还不过返回 blocked（这一座继续用占位）。
 * 核对用的是包围盒转到位以后的整个盒子（四条边连同四个角，见 arenaViolation）——比真实的轮廓大，只会偏严。
 */
export function fitLandmark(request: LandmarkRequest): FitResult {
  const { def, info } = request;
  const measured = nodeMetrics(def, info);
  if (!measured.ok) return measured;
  const m = measured.value;
  const s = def.baseScale ?? 1;
  const yaw = request.yaw + ((def.yawDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const halfX = ((info.max[0] - info.min[0]) / 2) * s, halfZ = ((info.max[2] - info.min[2]) / 2) * s;
  const start = Math.min(1, (def.maxHeight ?? PROP_MAX_HEIGHT) / m.height);
  // 光是压到限高就已经比下限还小：太高，不用模型。
  if (start < request.minShrink - 1e-9) return { ok: false, reason: 'too-tall' };
  const tries: number[] = [];
  for (let k = start; k > request.minShrink + 1e-9; k -= SHRINK_STEP) tries.push(k);
  tries.push(Math.min(start, request.minShrink));
  for (const k of tries) {
    const ground = groundUnder(request.sample, request.x, request.z, m.footprint * k);
    const bottom = ground - (def.sink ?? 0);
    const top = bottom + m.height * k;
    // 四个角按绕一圈的顺序给（arenaViolation 把相邻两个角连成边）。
    const corners: [number, number][] = [];
    for (const [sx, sz] of [[-1, -1], [-1, 1], [1, 1], [1, -1]] as const) {
      const lx = sx * halfX * k, lz = sz * halfZ * k;
      corners.push([request.x + lx * cos + lz * sin - request.originX, request.z - lx * sin + lz * cos - request.originZ]);
    }
    if (arenaViolation(corners, bottom - request.arenaY, top - request.arenaY, request.guard) !== null) continue;
    const matrix = composeInstance(request.x, bottom - m.minY * k, request.z, yaw, k * s, info.rs, m.centerX * k, m.centerZ * k);
    return { ok: true, value: { matrix, scale: k, footprint: m.footprint * k, bottom, top, ground } };
  }
  return { ok: false, reason: 'blocked' };
}

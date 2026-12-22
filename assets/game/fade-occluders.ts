/**
 * “这个人有没有被树挡住”的快速判断（纯函数，不碰引擎）。
 *
 * 不拿模型的几千个三角形去算：每棵树的树冠当成一个立着的椭球（包围盒从离地 0.6 米到树顶），从人身上四个高度往镜头各拉一根线，
 * 量这几根线平均在树冠里穿过多少米，超过 COVER_DEPTH 就算挡住。王座的残拱是方方正正的一大块，四个角都在椭球外面，所以它按整个包围盒算
 *（env-rules.ts 的 FADE_RULES 里写 shape: 'box'）；拱中间是空的，穿过的长度只按一半计。
 *
 * 为什么量“穿过多少米”，不是“碰到就算”：名额只有 8 个，站在树冠边上、其实看得清清楚楚的小怪要是也算被挡住，会把名额占光，
 * 真被挡住的反而轮不到（第一版就是这样：身边四只棘妖占满了名额，后面被整个盖住的兽人没露出来）。
 * 和逐三角形的精确结果对过（两张地图、四种会淡化的东西旁边随机站 14 万多处，三种镜头距离）：挡掉六成以上的 10717 处里漏了 10 处，
 * 整个人都被挡住的一处没漏；明明看得见的，树旁边误报不到 4%（碰到就算的话是 19%），残拱旁边 11.5%（拱只有王庭里的六座，宁可多开）。
 *
 * 这一步只用来挑“8 个名额给谁”，以及镜头跟着的那个人的洞要开到几成（coverShare），不决定哪棵树开洞。每帧最多二十来个人 × 二百六十棵树，先按水平距离排除，剩下没几对要细算（耗时见 fade-occluders.test.ts）。
 */
import type { NodeLookup } from './env-fit.ts';
import type { PropBatch } from './env-plan-obstacles.ts';
import { fadeRule, isFadeNode } from './env-rules.ts';

/** 椭球从摆放处的地面往上多少米开始（再往下是树干，只有零点几米粗，挡不住人）。 */
const TRUNK_CLEAR = 0.6;
/** 判断用的四个点在身高的几成处。 */
const BODY_POINTS = [0.1, 0.35, 0.6, 0.95] as const;
/** 视线平均在树冠里穿过多少米以上才算挡住。 */
export const COVER_DEPTH = 0.6;
/** 镜头跟着的那个人从穿过多少米起开始开洞；到 COVER_DEPTH 开满，中间慢慢过渡：他一直在画面正中，一下子开一下子关很扎眼。 */
const COVER_START = 0.1;
/** 方块形状的（残拱）穿过的长度只算几成：拱中间是空的。 */
const BOX_SHARE = 0.5;
/** 每棵树存 10 个数：椭球（或方块）中心 x y z、绕竖轴转角的 cos / sin、三个半径的倒数、水平方向够得着多远、是不是方块（1 / 0）。 */
const STRIDE = 10;

export interface FadeOccluders {
  readonly count: number;
  readonly data: Float64Array;
}

export const NO_OCCLUDERS: FadeOccluders = { count: 0, data: new Float64Array(0) };

/** 3×3 矩阵求逆（列主序）；压扁的返回 null。 */
function invert3(m: ArrayLike<number>): number[] | null {
  const a = m[0]!, b = m[1]!, c = m[2]!, d = m[3]!, e = m[4]!, f = m[5]!, g = m[6]!, h = m[7]!, i = m[8]!;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-12)) return null;
  const s = 1 / det;
  return [A * s, (c * h - b * i) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, (c * d - a * f) * s, C * s, (b * g - a * h) * s, (a * e - b * d) * s];
}

/**
 * 从“这一局摆了哪些模型”（总管 env-props.ts 交给后端的那份批次）里，把登记过要淡化的节点（env-rules.ts 的 FADE_RULES）逐处变成椭球。
 * 换装或重开一局时重算一次，平时不动。
 */
export function buildFadeOccluders(batches: readonly PropBatch[], lookup: NodeLookup): FadeOccluders {
  const rows: number[] = [];
  for (const batch of batches) {
    if (!isFadeNode(batch.slot, batch.node)) continue;
    const info = lookup(batch.slot, batch.node);
    // 实例矩阵 = 平移 × 转向 × 缩放 × 节点自己的旋转缩放（rs），而包围盒是乘过 rs 以后量的：先把 rs 从矩阵里除掉。
    const inverse = info === null ? null : invert3(info.rs);
    if (info === null || inverse === null) continue;
    const { min, max } = info;
    const box = fadeRule(batch.slot)?.shape === 'box';
    const m = batch.transforms;
    for (let at = 0; at < m.length; at += 16) {
      // 剩下的是“转向 × 等比缩放”，它的第一列 = (cos, 0, -sin) × k。
      const first = (r: number): number => m[at + r]! * inverse[0]! + m[at + 4 + r]! * inverse[1]! + m[at + 8 + r]! * inverse[2]!;
      const x = first(0), z = first(2);
      const k = Math.hypot(x, first(1), z);
      if (!(k > 0)) continue;
      const cos = x / k, sin = -z / k;
      const cx = ((min[0] + max[0]) / 2) * k, cz = ((min[2] + max[2]) / 2) * k;
      const bottom = m[at + 13]! + min[1] * k + (box ? 0 : TRUNK_CLEAR), top = m[at + 13]! + max[1] * k;
      if (top <= bottom) continue;
      const rx = Math.max(((max[0] - min[0]) / 2) * k, 0.01), ry = (top - bottom) / 2, rz = Math.max(((max[2] - min[2]) / 2) * k, 0.01);
      rows.push(m[at + 12]! + cx * cos + cz * sin, (bottom + top) / 2, m[at + 14]! - cx * sin + cz * cos, cos, sin, 1 / rx, 1 / ry, 1 / rz, box ? Math.hypot(rx, rz) : Math.max(rx, rz), box ? 1 : 0);
    }
  }
  return { count: rows.length / STRIDE, data: new Float64Array(rows) };
}

/** 站在 (x, y, z)（脚底）、身高 height 的东西，从镜头 eye 看过去，视线平均在树冠里穿过多少米（几棵树叠着挡的加在一起）。 */
export function coverDepth(trees: FadeOccluders, x: number, y: number, z: number, height: number, eye: readonly [number, number, number]): number {
  let through = 0;
  const data = trees.data;
  const ex = eye[0] - x, ez = eye[2] - z;
  const flat = Math.hypot(ex, ez), rise = Math.max(eye[1] - y, 0.1);
  /** 视线每升高 1 米，往镜头方向水平走多少米。 */
  const run = flat / rise;
  const ux = flat > 0 ? ex / flat : 0, uz = flat > 0 ? ez / flat : 0;
  for (let i = 0; i < trees.count * STRIDE; i += STRIDE) {
    const cy = data[i + 1]!, reach = data[i + 8]!;
    const dx = data[i]! - x, dz = data[i + 2]! - z;
    // 粗筛：树冠沿视线投到地上够不着这个人就跳过。toward = 树在镜头那一侧多远，side = 偏出视线多远。
    const side = dx * uz - dz * ux;
    if (side > reach || side < -reach) continue;
    const toward = dx * ux + dz * uz;
    const top = cy + 1 / data[i + 6]! - y;
    if (top <= 0 || toward < -reach || toward > reach + top * run) continue;
    const cos = data[i + 3]!, sin = data[i + 4]!, sx = data[i + 5]!, sy = data[i + 6]!, sz = data[i + 7]!, box = data[i + 9] === 1;
    for (const part of BODY_POINTS) {
      const py = y + part * height;
      // 换到椭球自己的坐标系里，椭球就成了单位球：直线和单位球求交。
      const vy = eye[1] - py;
      const ax = (dz * sin - dx * cos) * sx, ay = (py - cy) * sy, az = (-dx * sin - dz * cos) * sz;
      const bx = (ex * cos - ez * sin) * sx, by = vy * sy, bz = (ex * sin + ez * cos) * sz;
      if (box) {
        // 方块成了边长 2 的正方体：三对面各夹出一段，取公共的那一段（视线和某对面平行时分母是 0，换成一个极小的数）。
        const ix = 1 / (bx || 1e-9), iy = 1 / (by || 1e-9), iz = 1 / (bz || 1e-9);
        const enter = Math.max(0, -ax * ix - Math.abs(ix), -ay * iy - Math.abs(iy), -az * iz - Math.abs(iz));
        const leave = Math.min(1, -ax * ix + Math.abs(ix), -ay * iy + Math.abs(iy), -az * iz + Math.abs(iz));
        if (leave > enter) through += (leave - enter) * Math.hypot(ex, vy, ez) * BOX_SHARE;
        continue;
      }
      const a = bx * bx + by * by + bz * bz;
      const b = ax * bx + ay * by + az * bz;
      const root = b * b - a * (ax * ax + ay * ay + az * az - 1);
      if (root <= 0) continue;
      // 进出椭球的两个位置（0 = 人，1 = 镜头）；人自己就站在椭球里的，从人开始算。
      const enter = Math.max(0, (-b - Math.sqrt(root)) / a), leave = Math.min(1, (-b + Math.sqrt(root)) / a);
      if (leave > enter) through += (leave - enter) * Math.hypot(ex, vy, ez);
    }
  }
  return through / BODY_POINTS.length;
}

/** 视线穿过 depth 米时，镜头跟着的那个人的洞该开到几成（0 = 没挡着，树原样；1 = 开满）。 */
export function coverShare(depth: number): number {
  const t = Math.min(1, Math.max(0, (depth - COVER_START) / (COVER_DEPTH - COVER_START)));
  return t * t * (3 - 2 * t);
}

/** 算不算被挡住。 */
export function isCovered(trees: FadeOccluders, x: number, y: number, z: number, height: number, eye: readonly [number, number, number]): boolean {
  return coverDepth(trees, x, y, z, height, eye) > COVER_DEPTH;
}

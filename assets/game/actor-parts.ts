/**
 * 角色 / 怪物模型的公共部分：部件的类型定义、建部件的小工具、把一个形状“压扁 / 倾斜”后再并进网格的小工具。
 * 各个模型（hero-model.ts、monster-*.ts）都从这里取，actor-models.ts 负责把它们汇总导出。
 */
import { hex, MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';

/** 部件用哪类材质：身体（顶点色）、光滑的果冻（顶点色）、装备（按品质）、识别色（按玩家）、发光。 */
export type PartMaterial = 'actor' | 'toy' | 'gear' | 'identity' | 'glow';

export interface PartDef {
  readonly name: string;
  /** 父部件的名字；空串 = 直接挂在角色根上。 */
  readonly parent: string;
  /** 关节在父部件坐标系里的位置。 */
  readonly pivot: Vec3;
  readonly kit: MeshKit;
  readonly material: PartMaterial;
  /** 装备部件对应的槽位下标（同 SLOTS：0 武器 1 头盔 2 铠甲 3 靴子）。 */
  readonly slot?: number;
  /** 这个槽位的品质（0～7）至少到几才显示这个部件（不写 = 一直显示）。例：肩甲要霜银以上，盔缨要辉金以上，光轮要星陨以上。 */
  readonly showFrom?: number;
  /**
   * 部件随品质放大多少：缩放 = 1 + grow × 外观等级。外观等级 = 品质 0～7 线性压到 0～3（没穿为 -1，见 rarity-look.ts 的 lookLevel）。
   * 让好装备的轮廓更大。
   */
  readonly grow?: number;
}

/** 部件的可选项（槽位、从哪档品质开始显示、随品质放大多少）。 */
export interface PartOptions {
  readonly slot?: number;
  readonly showFrom?: number;
  readonly grow?: number;
}

/** 动作套路：人形、棘妖（弹跳）、四足、巨人。 */
export type RigKind = 'humanoid' | 'slime' | 'quadruped' | 'brute';

export interface ActorModel {
  readonly rig: RigKind;
  readonly parts: readonly PartDef[];
  /** 头顶标签的高度（米）。 */
  readonly height: number;
}

export function part(name: string, parent: string, pivot: Vec3, material: PartMaterial, build: (kit: MeshKit) => void, options: PartOptions = {}): PartDef {
  const kit = new MeshKit();
  build(kit);
  return { name, parent, pivot, kit, material, ...options };
}

/** 调色板里的“暗 / 主 / 亮”三个十六进制色 → 线性 RGB。 */
export function tones(colors: readonly [string, string, string]): readonly [Rgb, Rgb, Rgb] {
  return [hex(colors[0]), hex(colors[1]), hex(colors[2])];
}

/** 形状的变形：先按 (sx, sy, sz) 缩放，再绕 X 轴转 rx，再绕 Z 轴转 rz（都绕形状自己的原点）。 */
export interface Warp {
  readonly sx?: number;
  readonly sy?: number;
  readonly sz?: number;
  readonly rx?: number;
  readonly rz?: number;
}

/**
 * 在原点建一个形状，变形（压扁 / 倾斜）后返回，调用方再用 MeshKit.append 摆到位。
 * mesh-kit 的 ball / lathe 只能做正着的圆形截面；扁的剑身、斜着的翎子和叶子靠这个。法线跟着一起变，光照仍然是圆滑的。
 */
export function shape(build: (kit: MeshKit) => void, warp: Warp = {}): MeshKit {
  const kit = new MeshKit();
  build(kit);
  const sx = warp.sx ?? 1, sy = warp.sy ?? 1, sz = warp.sz ?? 1;
  const cx = Math.cos(warp.rx ?? 0), sxn = Math.sin(warp.rx ?? 0);
  const cz = Math.cos(warp.rz ?? 0), szn = Math.sin(warp.rz ?? 0);
  const turn = (x: number, y: number, z: number): Vec3 => {
    const y1 = y * cx - z * sxn;
    const z1 = y * sxn + z * cx;
    return [x * cz - y1 * szn, x * szn + y1 * cz, z1];
  };
  for (let i = 0; i < kit.positions.length; i += 3) {
    const p = turn(kit.positions[i]! * sx, kit.positions[i + 1]! * sy, kit.positions[i + 2]! * sz);
    kit.positions[i] = p[0];
    kit.positions[i + 1] = p[1];
    kit.positions[i + 2] = p[2];
    // 法线要除以缩放（压扁的方向法线反而更“立”），再转、再归一。
    const n = turn(kit.normals[i]! / sx, kit.normals[i + 1]! / sy, kit.normals[i + 2]! / sz);
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    kit.normals[i] = n[0] / l;
    kit.normals[i + 1] = n[1] / l;
    kit.normals[i + 2] = n[2] / l;
  }
  return kit;
}

/** 双面的平三角形（叶子、鬃毛、闪电尾巴这类薄片：从上面和下面看都在）。 */
export function leaf(kit: MeshKit, a: Vec3, b: Vec3, c: Vec3, color: Rgb): void {
  kit.tri(a, b, c, color, [0, 1, 0]);
  kit.tri(a, b, c, color, [0, -1, 0]);
}

/** 折线上按弧长取点（Catmull-Rom 平滑：拐弯是圆的，不是折的）。t = 0～1。 */
function alongPath(points: readonly Vec3[], t: number): Vec3 {
  const last = points.length - 1;
  const f = Math.min(last - 1e-6, Math.max(0, t * last));
  const i = Math.floor(f), u = f - i;
  const p0 = points[Math.max(0, i - 1)]!, p1 = points[i]!, p2 = points[Math.min(last, i + 1)]!, p3 = points[Math.min(last, i + 2)]!;
  const at = (c: 0 | 1 | 2): number =>
    0.5 * (2 * p1[c] + (p2[c] - p0[c]) * u + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u * u + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * u * u * u);
  return [at(0), at(1), at(2)];
}

/**
 * 一根由粗到细的连续“肉条”（龙的脖子、腿和尾巴，狼的尾巴，兽人的手臂）：沿 points 扫出一根圆管，
 * 半径从 r0 渐变到 r1，两头收成圆头。count = 沿长度切几段（越多拐弯越顺）。
 * 第 5 轮返修：以前是一串互相咬住的圆球，从镜头里看是“一串珠子”（玩具感的来源之一），现在是一根光滑的锥形管，
 * 中间略鼓一点（像肌肉），朝上的一面用 topColor、朝下的一面用 color。
 */
export function chain(kit: MeshKit, points: readonly Vec3[], r0: number, r1: number, count: number, color: Rgb, topColor: Rgb, sides = 8): void {
  if (points.length < 2) return;
  const rings = Math.max(4, count);
  const first = kit.vertexCount;
  const cols = sides + 1;
  // 沿路径的截面坐标架：用“上一圈的侧向”做平行移动，管子不会拧。
  let side: Vec3 = [1, 0, 0];
  const centres: Vec3[] = [];
  for (let r = 0; r <= rings; r += 1) centres.push(alongPath(points, r / rings));
  // 两头各多一圈收口（半径 0，沿走向探出去一点），一共 rings + 3 圈。
  for (let r = -1; r <= rings + 1; r += 1) {
    const k = Math.min(rings, Math.max(0, r));
    const a = centres[Math.max(0, k - 1)]!, b = centres[Math.min(rings, k + 1)]!;
    const tl = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
    const tan: Vec3 = [(b[0] - a[0]) / tl, (b[1] - a[1]) / tl, (b[2] - a[2]) / tl];
    // side = 去掉沿走向分量后的上一圈 side；退化时换一个轴。
    let d = side[0] * tan[0] + side[1] * tan[1] + side[2] * tan[2];
    let sx = side[0] - tan[0] * d, sy = side[1] - tan[1] * d, sz = side[2] - tan[2] * d;
    let sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-4) {
      d = tan[2];
      sx = -tan[0] * d; sy = -tan[1] * d; sz = 1 - tan[2] * d;
      sl = Math.hypot(sx, sy, sz) || 1;
    }
    side = [sx / sl, sy / sl, sz / sl];
    const up: Vec3 = [tan[1] * side[2] - tan[2] * side[1], tan[2] * side[0] - tan[0] * side[2], tan[0] * side[1] - tan[1] * side[0]];
    const t = k / rings;
    const base = r0 + (r1 - r0) * t;
    const cap = r < 0 || r > rings;
    const radius = cap ? 0 : base * (1 + 0.1 * Math.sin(t * Math.PI));
    const push = cap ? base * 0.7 * (r < 0 ? -1 : 1) : 0;
    const c = centres[k]!;
    for (let s = 0; s <= sides; s += 1) {
      const u = (s / sides) * Math.PI * 2;
      const nx = side[0] * Math.cos(u) + up[0] * Math.sin(u), ny = side[1] * Math.cos(u) + up[1] * Math.sin(u), nz = side[2] * Math.cos(u) + up[2] * Math.sin(u);
      const normal: Vec3 = cap ? [tan[0] * Math.sign(push), tan[1] * Math.sign(push), tan[2] * Math.sign(push)] : [nx, ny, nz];
      const lit = cap ? 0.5 + 0.5 * normal[1] : 0.5 + 0.5 * ny;
      const tint: Rgb = [color[0] + (topColor[0] - color[0]) * lit, color[1] + (topColor[1] - color[1]) * lit, color[2] + (topColor[2] - color[2]) * lit];
      kit.vert([c[0] + nx * radius + tan[0] * push, c[1] + ny * radius + tan[1] * push, c[2] + nz * radius + tan[2] * push], normal, tint);
    }
  }
  // 连成三角形：朝向跟着顶点法线走（和 MeshKit.stitch 同一个规则），退化的三角形（收口）跳过。
  const P = kit.positions, N = kit.normals;
  const emit = (a: number, b: number, c: number): void => {
    const ux = P[b * 3]! - P[a * 3]!, uy = P[b * 3 + 1]! - P[a * 3 + 1]!, uz = P[b * 3 + 2]! - P[a * 3 + 2]!;
    const vx = P[c * 3]! - P[a * 3]!, vy = P[c * 3 + 1]! - P[a * 3 + 1]!, vz = P[c * 3 + 2]! - P[a * 3 + 2]!;
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    if (Math.hypot(fx, fy, fz) < 1e-10) return;
    const out = fx * (N[a * 3]! + N[b * 3]! + N[c * 3]!) + fy * (N[a * 3 + 1]! + N[b * 3 + 1]! + N[c * 3 + 1]!) + fz * (N[a * 3 + 2]! + N[b * 3 + 2]! + N[c * 3 + 2]!);
    if (out >= 0) kit.indices.push(a, b, c);
    else kit.indices.push(a, c, b);
  };
  for (let r = 0; r < rings + 2; r += 1) {
    for (let s = 0; s < sides; s += 1) {
      const a = first + r * cols + s, d = a + cols;
      emit(a, a + 1, d + 1);
      emit(a, d + 1, d);
    }
  }
}

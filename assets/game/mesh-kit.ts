/**
 * 低多边形网格拼装工具。
 * 每个面用自己的顶点和面法线（色块化的低模外观），颜色写在顶点色里，
 * 所以一大堆东西可以共用一个白色材质。所有颜色都是线性 RGB。
 */
import { createMeshBuilder } from '@forgeax/engine/geometry';
import type { MeshAsset } from '@forgeax/engine/types';

export type Vec3 = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

/** sRGB 十六进制颜色（'#rrggbb'）→ 线性 RGB。 */
export function hex(color: string): Rgb {
  const v = Number.parseInt(color.replace('#', ''), 16);
  const ch = (shift: number) => {
    const c = ((v >> shift) & 0xff) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return [ch(16), ch(8), ch(0)];
}

/** 颜色乘一个系数（调明暗）。 */
export function shade(color: Rgb, factor: number): Rgb {
  return [color[0] * factor, color[1] * factor, color[2] * factor];
}

/** 两个颜色按 t 混合（t = 0 取 a，1 取 b）。 */
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** 把局部形状摆到某处：先绕 Y 轴转 yaw，再平移。 */
export interface Placement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw?: number;
  readonly scale?: number;
}

export class MeshKit {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get triangleCount(): number {
    return this.indices.length / 3;
  }

  /**
   * 加一个三角形（面法线）。outward 是“希望法线朝哪边”的提示；实际法线相反时自动调换顶点顺序。
   * alpha 写进顶点色的第 4 个数（只有开了混合的材质才用得到）。
   */
  tri(a: Vec3, b: Vec3, c: Vec3, color: Rgb, outward?: Vec3, alpha = 1): void {
    let n = normalize(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]));
    let p1 = b;
    let p2 = c;
    if (outward !== undefined && n[0] * outward[0] + n[1] * outward[1] + n[2] * outward[2] < 0) {
      p1 = c;
      p2 = b;
      n = [-n[0], -n[1], -n[2]];
    }
    const base = this.vertexCount;
    for (const p of [a, p1, p2]) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(n[0], n[1], n[2]);
      this.colors.push(color[0], color[1], color[2], alpha);
    }
    this.indices.push(base, base + 1, base + 2);
  }

  /** 四边形 a-b-c-d（按顺序绕一圈）。 */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb, outward?: Vec3, alpha = 1): void {
    this.tri(a, b, c, color, outward, alpha);
    this.tri(a, c, d, color, outward, alpha);
  }

  /**
   * 长方体：中心 (cx, cy, cz)，尺寸 (sx, sy, sz)。
   * taper < 1 时顶面按比例收窄（做成梯台），yaw 是绕自身竖轴的转角。
   */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, color: Rgb, taper = 1, yaw = 0): void {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const corner = (x: number, y: number, z: number): Vec3 => {
      const k = y > 0 ? taper : 1;
      const lx = x * k;
      const lz = z * k;
      return [cx + lx * cos + lz * sin, cy + y, cz - lx * sin + lz * cos];
    };
    const p = [
      corner(-hx, -hy, -hz), corner(hx, -hy, -hz), corner(hx, -hy, hz), corner(-hx, -hy, hz),
      corner(-hx, hy, -hz), corner(hx, hy, -hz), corner(hx, hy, hz), corner(-hx, hy, hz),
    ] as const;
    const centre: Vec3 = [cx, cy, cz];
    const face = (i: number, j: number, k: number, l: number) => {
      const a = p[i]!, b = p[j]!, c = p[k]!, d = p[l]!;
      const out: Vec3 = [
        (a[0] + b[0] + c[0] + d[0]) / 4 - centre[0],
        (a[1] + b[1] + c[1] + d[1]) / 4 - centre[1],
        (a[2] + b[2] + c[2] + d[2]) / 4 - centre[2],
      ];
      this.quad(a, b, c, d, color, out);
    };
    face(0, 1, 2, 3);
    face(4, 5, 6, 7);
    face(0, 1, 5, 4);
    face(1, 2, 6, 5);
    face(2, 3, 7, 6);
    face(3, 0, 4, 7);
  }

  /**
   * 竖直棱柱 / 棱台 / 棱锥：底面中心 (cx, y0, cz)，底半径 r0、顶半径 r1（0 = 尖顶），高 h，sides 条边。
   * 侧面颜色可以上下不同（topColor），做渐变。
   */
  prism(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, sides: number, color: Rgb, topColor: Rgb = color, twist = 0): void {
    const y1 = y0 + h;
    const ring = (r: number, y: number, offset: number): Vec3[] => {
      const out: Vec3[] = [];
      for (let i = 0; i < sides; i += 1) {
        const a = (i / sides) * Math.PI * 2 + offset;
        out.push([cx + Math.sin(a) * r, y, cz + Math.cos(a) * r]);
      }
      return out;
    };
    const bottom = ring(r0, y0, 0);
    const top = ring(Math.max(r1, 0), y1, twist);
    for (let i = 0; i < sides; i += 1) {
      const j = (i + 1) % sides;
      const b0 = bottom[i]!, b1 = bottom[j]!, t0 = top[i]!, t1 = top[j]!;
      const out: Vec3 = [(b0[0] + b1[0]) / 2 - cx, 0.3 * (r0 - r1), (b0[2] + b1[2]) / 2 - cz];
      if (r1 <= 0) {
        this.tri(b0, b1, [cx, y1, cz], mix(color, topColor, 0.5), out);
      } else {
        this.tri(b0, b1, t1, color, out);
        this.tri(b0, t1, t0, topColor, out);
        this.tri([cx, y1, cz], t0, t1, topColor, [0, 1, 0]);
      }
      if (r0 > 0) this.tri([cx, y0, cz], b0, b1, color, [0, -1, 0]);
    }
  }

  /** 八面体（宝石 / 圆球的低模替身）：中心 + 三个方向的半径。 */
  octa(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, color: Rgb, topColor: Rgb = color): void {
    const top: Vec3 = [cx, cy + ry, cz];
    const bottom: Vec3 = [cx, cy - ry, cz];
    const ring: Vec3[] = [[cx + rx, cy, cz], [cx, cy, cz + rz], [cx - rx, cy, cz], [cx, cy, cz - rz]];
    for (let i = 0; i < 4; i += 1) {
      const a = ring[i]!, b = ring[(i + 1) % 4]!;
      const mid: Vec3 = [(a[0] + b[0]) / 2 - cx, 0, (a[2] + b[2]) / 2 - cz];
      this.tri(a, b, top, topColor, [mid[0], 1, mid[2]]);
      this.tri(a, b, bottom, color, [mid[0], -1, mid[2]]);
    }
  }

  /** 低模椭球：rings 圈纬线 × sides 条经线。底色到顶色按高度渐变。 */
  blob(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, sides: number, rings: number, color: Rgb, topColor: Rgb = color): void {
    const point = (ring: number, side: number): Vec3 => {
      const v = (ring / rings) * Math.PI;
      const u = (side / sides) * Math.PI * 2;
      return [cx + Math.sin(v) * Math.sin(u) * rx, cy - Math.cos(v) * ry, cz + Math.sin(v) * Math.cos(u) * rz];
    };
    for (let r = 0; r < rings; r += 1) {
      const tint = mix(color, topColor, (r + 0.5) / rings);
      for (let s = 0; s < sides; s += 1) {
        const a = point(r, s), b = point(r, s + 1), c = point(r + 1, s + 1), d = point(r + 1, s);
        const out: Vec3 = [(a[0] + c[0]) / 2 - cx, (a[1] + c[1]) / 2 - cy, (a[2] + c[2]) / 2 - cz];
        if (r > 0) this.tri(a, b, c, tint, out);
        if (r < rings - 1) this.tri(a, c, d, tint, out);
      }
    }
  }

  /** 加一个带自己法线的顶点（圆滑的形状用：相邻的面共用顶点，光照就是连续的），返回它的下标。 */
  vert(p: Vec3, normal: Vec3, color: Rgb, alpha = 1): number {
    const n = normalize(normal);
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.colors.push(color[0], color[1], color[2], alpha);
    return this.vertexCount - 1;
  }

  /**
   * 把一张 rows × (cols + 1) 的顶点网格（vert() 建好的，按行连续）连成三角形，朝向跟着顶点法线走。
   * 退化的三角形（两个点重合，比如球的两极）自动跳过。
   */
  private stitch(first: number, rows: number, cols: number): void {
    const p = (i: number): Vec3 => [this.positions[i * 3]!, this.positions[i * 3 + 1]!, this.positions[i * 3 + 2]!];
    const n = (i: number): Vec3 => [this.normals[i * 3]!, this.normals[i * 3 + 1]!, this.normals[i * 3 + 2]!];
    const emit = (a: number, b: number, c: number) => {
      const pa = p(a), pb = p(b), pc = p(c);
      const face = cross([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]);
      if (Math.hypot(face[0], face[1], face[2]) < 1e-10) return;
      const na = n(a), nb = n(b), nc = n(c);
      const out = face[0] * (na[0] + nb[0] + nc[0]) + face[1] * (na[1] + nb[1] + nc[1]) + face[2] * (na[2] + nb[2] + nc[2]);
      if (out >= 0) this.indices.push(a, b, c);
      else this.indices.push(a, c, b);
    };
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const a = first + r * (cols + 1) + c;
        const d = a + cols + 1;
        emit(a, a + 1, d + 1);
        emit(a, d + 1, d);
      }
    }
  }

  /**
   * 圆滑的椭球 / 圆角方块（卡通角色的头、身体、手、树冠、石头都用它）：中心 + 三个方向的半径。
   * square = 1 是椭球；越大越方（2.5 左右是“圆角方块”，4 以上接近方盒子但棱是圆的）。
   * 颜色按高度从 color（底）渐变到 topColor（顶），自带一点“下暗上亮”的体积感。
   */
  ball(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, color: Rgb, topColor: Rgb = color, sides = 10, rings = 6, square = 1): void {
    const e = 1 / Math.max(1, square);
    const pw = (v: number, k: number) => Math.sign(v) * Math.pow(Math.abs(v), k);
    const first = this.vertexCount;
    for (let r = 0; r <= rings; r += 1) {
      const v = (r / rings) * Math.PI;
      const tint = mix(color, topColor, r / rings);
      for (let s = 0; s <= sides; s += 1) {
        const u = (s / sides) * Math.PI * 2;
        const dx = Math.sin(v) * Math.sin(u), dy = -Math.cos(v), dz = Math.sin(v) * Math.cos(u);
        const p: Vec3 = [cx + pw(dx, e) * rx, cy + pw(dy, e) * ry, cz + pw(dz, e) * rz];
        this.vert(p, [pw(dx, 2 - e) / rx, pw(dy, 2 - e) / ry, pw(dz, 2 - e) / rz], tint);
      }
    }
    this.stitch(first, rings + 1, sides);
  }

  /**
   * 旋转体（圆滑）：把一条轮廓线绕轴转一圈。profile 是从一端到另一端的若干个 [半径, 沿轴的位置]，
   * 半径为 0 的端点自动收成尖 / 圆顶。用来做胳膊腿（胶囊）、柱子、钟形的身体、蘑菇、瓶子、尖帽。
   * axis = 'y' 竖着（沿轴的位置 = 高度），'z' 横着朝前（做狼的身体、剑身这类）。颜色从第一个点渐变到最后一个点。
   */
  lathe(cx: number, cy: number, cz: number, profile: readonly (readonly [number, number])[], color: Rgb, topColor: Rgb = color, sides = 10, axis: 'y' | 'z' = 'y'): void {
    const count = profile.length;
    if (count < 2) return;
    const first = this.vertexCount;
    // 轮廓线可以从下往上写，也可以从上往下写：dir 让法线始终朝外。
    const dir = profile[count - 1]![1] >= profile[0]![1] ? 1 : -1;
    for (let r = 0; r < count; r += 1) {
      const [radius, along] = profile[r]!;
      // 轮廓线在这个点的走向（前后两点的差），法线是它在“半径 - 轴”平面里转 90°。
      const prev = profile[Math.max(0, r - 1)]!;
      const next = profile[Math.min(count - 1, r + 1)]!;
      let nr = (next[1] - prev[1]) * dir;
      let na = -(next[0] - prev[0]) * dir;
      if (radius <= 1e-6) {
        nr = 0;
        na = (r === 0 ? -1 : 1) * dir;
      }
      const tint = mix(color, topColor, r / (count - 1));
      for (let s = 0; s <= sides; s += 1) {
        const u = (s / sides) * Math.PI * 2;
        const sx = Math.sin(u), sc = Math.cos(u);
        if (axis === 'y') this.vert([cx + sx * radius, cy + along, cz + sc * radius], [sx * nr, na, sc * nr], tint);
        else this.vert([cx + sx * radius, cy + sc * radius, cz + along], [sx * nr, sc * nr, na], tint);
      }
    }
    this.stitch(first, count, sides);
  }

  /**
   * 给现在已有的全部形状加一圈“描边”：把网格沿法线鼓出 thickness 米、翻成里朝外、涂成墨色，并进同一个网格。
   * 从外面只看得到鼓出来的那一圈边，所以不用多建实体、也不用多建材质（卡通描边的省钱做法）。
   * 只适合圆滑的形状（ball / lathe）；box 这类每个面各有顶点的形状鼓出来会在棱上裂缝。三角形数会翻倍，最后调用一次。
   * 用在装备部件上时，描边会带上品质材质的自发光：低品质是墨线，高品质是一圈品质色的亮边（有意为之）。
   */
  outlined(thickness: number, color: Rgb = [0.012, 0.014, 0.045]): this {
    const count = this.vertexCount;
    const triangles = this.indices.length;
    for (let i = 0; i < count; i += 1) {
      const nx = this.normals[i * 3]!, ny = this.normals[i * 3 + 1]!, nz = this.normals[i * 3 + 2]!;
      this.positions.push(this.positions[i * 3]! + nx * thickness, this.positions[i * 3 + 1]! + ny * thickness, this.positions[i * 3 + 2]! + nz * thickness);
      this.normals.push(-nx, -ny, -nz);
      this.colors.push(color[0], color[1], color[2], this.colors[i * 4 + 3]!);
    }
    for (let i = 0; i < triangles; i += 3) {
      this.indices.push(count + this.indices[i]!, count + this.indices[i + 2]!, count + this.indices[i + 1]!);
    }
    return this;
  }

  /** 并入另一个网格，可以先缩放、绕 Y 转、再平移。 */
  append(other: MeshKit, place?: Placement): void {
    const base = this.vertexCount;
    const s = place?.scale ?? 1;
    const cos = Math.cos(place?.yaw ?? 0);
    const sin = Math.sin(place?.yaw ?? 0);
    const ox = place?.x ?? 0, oy = place?.y ?? 0, oz = place?.z ?? 0;
    for (let i = 0; i < other.positions.length; i += 3) {
      const x = other.positions[i]! * s, y = other.positions[i + 1]! * s, z = other.positions[i + 2]! * s;
      this.positions.push(ox + x * cos + z * sin, oy + y, oz - x * sin + z * cos);
      const nx = other.normals[i]!, ny = other.normals[i + 1]!, nz = other.normals[i + 2]!;
      this.normals.push(nx * cos + nz * sin, ny, -nx * sin + nz * cos);
    }
    for (const c of other.colors) this.colors.push(c);
    for (const i of other.indices) this.indices.push(base + i);
  }

  /** 所有顶点色乘一个颜色（同一个形状做出不同色调的变体）。 */
  tint(color: Rgb): this {
    for (let i = 0; i < this.colors.length; i += 4) {
      this.colors[i] = this.colors[i]! * color[0];
      this.colors[i + 1] = this.colors[i + 1]! * color[1];
      this.colors[i + 2] = this.colors[i + 2]! * color[2];
    }
    return this;
  }

  /**
   * 所有顶点色连同透明度一起乘一组数（把“原来写在材质底色里的颜色和透明度”烘进网格，材质就能换成白色的、大家共用一个）。
   * 按 float32 相乘：先把两边各取成 float32 再乘、结果再取一次 float32——和显卡上“材质底色 × 顶点色”算出来的逐位相同
   *（上面的 tint() 是按双精度乘的，转成 float32 后大约三分之一的数会差最后一位，所以不能拿它来做这件事）。
   */
  tintRgba(color: Rgb, alpha = 1): this {
    const by = [Math.fround(color[0]), Math.fround(color[1]), Math.fround(color[2]), Math.fround(alpha)];
    for (let i = 0; i < this.colors.length; i += 1) this.colors[i] = Math.fround(Math.fround(this.colors[i]!) * by[i % 4]!);
    return this;
  }

  /** 整体平移（把关节点挪到原点，方便绕关节转）。 */
  translate(dx: number, dy: number, dz: number): this {
    for (let i = 0; i < this.positions.length; i += 3) {
      this.positions[i] = this.positions[i]! + dx;
      this.positions[i + 1] = this.positions[i + 1]! + dy;
      this.positions[i + 2] = this.positions[i + 2]! + dz;
    }
    return this;
  }

  /** 生成引擎网格。阴影着色器要求网格带切线，这里按法线补一个正交的。 */
  toMeshAsset(): MeshAsset {
    const count = this.vertexCount;
    const tangent = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) {
      const n: Vec3 = [this.normals[i * 3] ?? 0, this.normals[i * 3 + 1] ?? 1, this.normals[i * 3 + 2] ?? 0];
      const t = normalize(cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n));
      tangent[i * 4] = t[0];
      tangent[i * 4 + 1] = t[1];
      tangent[i * 4 + 2] = t[2];
      tangent[i * 4 + 3] = 1;
    }
    const builder = createMeshBuilder();
    builder
      .appendVertices({
        position: new Float32Array(this.positions),
        normal: new Float32Array(this.normals),
        uv: new Float32Array(count * 2),
        tangent,
        color: new Float32Array(this.colors),
      })
      .unwrap();
    builder.appendIndices(this.indices).unwrap();
    return builder.build().unwrap();
  }
}

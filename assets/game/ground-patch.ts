/**
 * 贴地的色块（“贴花”）：把一个凸多边形沿着地形网格的三角面切开，每一小片都正好落在地形的那个三角面上，再整体抬高几厘米。
 * 这样色块和地面处处平行、间距恒定：不会和地面抢深度（边上出现一串虚线），也不用为了躲开鼓起来的地面把整片抬高半个巴掌。
 * 地面的色斑、小路都用它（ground-decor.ts）。不同种类的色块用不同的抬高量分层（差 1 厘米以上就不会互相打架）：
 *   斑块的外圈 0.02 → 斑块的内芯 0.035 → 小路 0.05 → （脚下软阴影 0.07、掉落物的墨垫、战力光环都在它们上面）。
 * 引擎没有“贴花”或给材质加深度偏移的现成能力，所以在网格里自己切（记在 docs/feedback.md）。
 */
import { MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';
import { TERRAIN_CELL, TERRAIN_HALF, type HeightField } from './terrain-mesh.ts';

/** 平面上的一个点（x, z）。 */
export type Point2 = readonly [number, number];

/** 椭圆形的凸多边形：中心、两个半轴、转角、边数。 */
export function ellipseOutline(cx: number, cz: number, rx: number, rz: number, turn: number, sides: number): Point2[] {
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const out: Point2[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    const lx = Math.sin(a) * rx, lz = Math.cos(a) * rz;
    out.push([cx + lx * cos + lz * sin, cz - lx * sin + lz * cos]);
  }
  return out;
}

type P3 = [number, number, number];

/** 用凸多边形 outline 去裁三角形 tri（Sutherland–Hodgman）；裁出来的点还在原三角形的平面上。sign = 多边形的绕向。 */
function clip(tri: readonly P3[], outline: readonly Point2[], sign: number): P3[] {
  let poly: P3[] = tri.slice();
  for (let e = 0; e < outline.length && poly.length > 0; e += 1) {
    const a = outline[e]!, b = outline[(e + 1) % outline.length]!;
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const side = (p: P3) => (ex * (p[2] - a[1]) - ez * (p[0] - a[0])) * sign;
    const next: P3[] = [];
    for (let i = 0; i < poly.length; i += 1) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const sp = side(p), sq = side(q);
      if (sp >= 0) next.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        next.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
      }
    }
    poly = next;
  }
  return poly;
}

/**
 * 往 kit 里加一块贴地的凸多边形色块。outline 必须是凸的（顺时针逆时针都行）；lift = 离地多高（米）。
 * 法线取地形在该处的平滑法线（和地面受光一致，不会一格一格地变色）。返回加了多少个三角形。
 */
export function addDecal(kit: MeshKit, field: HeightField, outline: readonly Point2[], lift: number, color: Rgb): number {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, area = 0;
  for (let i = 0; i < outline.length; i += 1) {
    const p = outline[i]!, q = outline[(i + 1) % outline.length]!;
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minZ = Math.min(minZ, p[1]);
    maxZ = Math.max(maxZ, p[1]);
    area += p[0] * q[1] - q[0] * p[1];
  }
  if (outline.length < 3 || Math.abs(area) < 1e-9) return 0;
  const sign = area > 0 ? 1 : -1;
  const cell = (v: number) => Math.floor((v + TERRAIN_HALF) / TERRAIN_CELL);
  const corner = (i: number, j: number): P3 => {
    const x = -TERRAIN_HALF + i * TERRAIN_CELL, z = -TERRAIN_HALF + j * TERRAIN_CELL;
    return [x, field.sample(x, z), z];
  };
  const normalAt = (x: number, z: number): Vec3 => {
    const d = TERRAIN_CELL / 2;
    return [-(field.sample(x + d, z) - field.sample(x - d, z)) / (2 * d), 1, -(field.sample(x, z + d) - field.sample(x, z - d)) / (2 * d)];
  };
  const before = kit.triangleCount;
  for (let j = cell(minZ); j <= cell(maxZ); j += 1) {
    for (let i = cell(minX); i <= cell(maxX); i += 1) {
      const p00 = corner(i, j), p10 = corner(i + 1, j), p01 = corner(i, j + 1), p11 = corner(i + 1, j + 1);
      // 每格沿 (0,0)-(1,1) 对角线切成两个三角形，和 terrain-mesh.ts 的切法一致。
      for (const tri of [[p00, p11, p10], [p00, p01, p11]] as const) {
        const poly = clip(tri, outline, sign);
        if (poly.length < 3) continue;
        const first = kit.vertexCount;
        for (const p of poly) kit.vert([p[0], p[1] + lift, p[2]], normalAt(p[0], p[2]), color);
        // 地形三角形的顶点顺序本来就是面朝上的（见 terrain-mesh.ts 的 buildChunk），裁完顺序不变。
        for (let k = 1; k + 1 < poly.length; k += 1) kit.indices.push(first, first + k, first + k + 1);
      }
    }
  }
  return kit.triangleCount - before;
}

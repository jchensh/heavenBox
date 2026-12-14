/**
 * 脚下的软阴影圆片（玩家和首领用；小怪靠真实阴影）：一张贴地的圆片，中心不透明、边缘透明，
 * 配 materials.blobShadow（墨色半透明 × 顶点透明度）。卡通画面里它让角色“踩在地上”，在哪种地面色上都看得清脚下。
 */
import { MeshKit, type Rgb } from './mesh-kit.ts';
import type { HeightField } from './terrain-mesh.ts';

/** 圆片比地面高这么多（米），免得和地面打架。 */
export const BLOB_SHADOW_LIFT = 0.07;

/** 半径 1 米的软阴影圆片（用的时候按角色大小缩放）：中心一圈实的，往外淡到 0。 */
export function blobShadowKit(sides = 16): MeshKit {
  const kit = new MeshKit();
  const white: Rgb = [1, 1, 1];
  const rings: readonly (readonly [number, number])[] = [[0, 1], [0.55, 0.9], [0.82, 0.4], [1, 0]];
  for (const [radius, alpha] of rings) {
    for (let s = 0; s <= sides; s += 1) {
      const u = (s / sides) * Math.PI * 2;
      kit.vert([Math.sin(u) * radius, 0, Math.cos(u) * radius], [0, 1, 0], white, alpha);
    }
  }
  for (let r = 0; r < rings.length - 1; r += 1) {
    for (let s = 0; s < sides; s += 1) {
      const a = r * (sides + 1) + s;
      const d = a + sides + 1;
      if (r > 0) kit.indices.push(a, a + 1, d + 1);
      kit.indices.push(a, d + 1, d);
    }
  }
  return kit;
}

/**
 * 把“朝上”转到 (x, z) 处地面法线方向的四元数：圆片贴着坡面躺，不会一半插进坡里。
 * span = 取坡度用的半个跨度（米），大的角色取大一点。
 */
export function groundTilt(field: HeightField, x: number, z: number, span = 0.5): [number, number, number, number] {
  const dx = (field.sample(x + span, z) - field.sample(x - span, z)) / (2 * span);
  const dz = (field.sample(x, z + span) - field.sample(x, z - span)) / (2 * span);
  // 法线 n = normalize(-dx, 1, -dz)；从 (0,1,0) 转到 n 的最短旋转：轴 = up × n，w = 1 + n.y。
  const l = Math.hypot(dx, 1, dz);
  const nx = -dx / l, ny = 1 / l, nz = -dz / l;
  const qx = nz, qz = -nx, qw = 1 + ny;
  const q = Math.hypot(qx, qz, qw) || 1;
  return [qx / q, 0, qz / q, qw / q];
}

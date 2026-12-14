/**
 * 贴地色块（ground-patch.ts）和它在地面装饰里的用法：沿地形三角面切出来的贴花处处离地一样高（不抢深度、不悬空），
 * 色斑分两层、小路在最上面，都在脚下软阴影的下面；下一圈的提示是低调的半透明小圆点。
 */
import { describe, expect, it } from 'vitest';
import { MAP_RADIUS } from '../../sim/config.ts';
import { BLOB_SHADOW_LIFT } from '../blob-shadow.ts';
import { buildNextKit, NEXT_ALPHA } from '../circle-view.ts';
import { LOOK } from '../environment.ts';
import { addPatch, addPathDisc, PATCH_CORE_LIFT, PATCH_RIM_LIFT, PATH_COUNT, PATH_LIFT, pathPoint } from '../ground-decor.ts';
import { addDecal, ellipseOutline } from '../ground-patch.ts';
import { MeshKit, type Rgb } from '../mesh-kit.ts';
import { createHeightField } from '../terrain-mesh.ts';

const WHITE: Rgb = [1, 1, 1];

/** 网格的水平投影面积（所有三角形在 XZ 平面上的面积之和）。 */
function flatArea(kit: MeshKit): number {
  let area = 0;
  for (let t = 0; t < kit.indices.length; t += 3) {
    const [a, b, c] = [kit.indices[t]! * 3, kit.indices[t + 1]! * 3, kit.indices[t + 2]! * 3];
    const ux = kit.positions[b]! - kit.positions[a]!, uz = kit.positions[b + 2]! - kit.positions[a + 2]!;
    const vx = kit.positions[c]! - kit.positions[a]!, vz = kit.positions[c + 2]! - kit.positions[a + 2]!;
    area += Math.abs(ux * vz - uz * vx) / 2;
  }
  return area;
}

describe('贴地色块', () => {
  const field = createHeightField();

  it('每个顶点都正好离地 lift 米（跨着好几格起伏的地面也一样），面积等于多边形的面积，面朝上', () => {
    for (const [cx, cz] of [[151.3, 20.7], [-88.2, 133.1], [40.5, -210.9]] as const) {
      const kit = new MeshKit();
      const added = addDecal(kit, field, ellipseOutline(cx, cz, 4.2, 2.6, 0.7, 16), 0.03, WHITE);
      expect(added).toBe(kit.triangleCount);
      expect(added).toBeGreaterThan(10);
      for (let i = 0; i < kit.positions.length; i += 3) {
        expect(kit.positions[i + 1]! - field.sample(kit.positions[i]!, kit.positions[i + 2]!)).toBeCloseTo(0.03, 4);
      }
      // 16 边形的面积 = 椭圆面积 × sin(2π/16) / (2π/16)。
      const expected = Math.PI * 4.2 * 2.6 * (Math.sin(Math.PI / 8) / (Math.PI / 8));
      expect(flatArea(kit)).toBeCloseTo(expected, 2);
      for (let t = 0; t < kit.indices.length; t += 3) {
        const [a, b, c] = [kit.indices[t]! * 3, kit.indices[t + 1]! * 3, kit.indices[t + 2]! * 3];
        const ux = kit.positions[b]! - kit.positions[a]!, uz = kit.positions[b + 2]! - kit.positions[a + 2]!;
        const vx = kit.positions[c]! - kit.positions[a]!, vz = kit.positions[c + 2]! - kit.positions[a + 2]!;
        // 法线的 y 分量 = uz * vx - ux * vz，朝上为正（退化的小碎片算 0）。
        expect(uz * vx - ux * vz).toBeGreaterThanOrEqual(-1e-9);
      }
    }
    // 顺时针的轮廓也行；不成形的轮廓什么都不加。
    const kit = new MeshKit();
    expect(addDecal(kit, field, ellipseOutline(100, 100, 2, 2, 0, 12).reverse(), 0.03, WHITE)).toBeGreaterThan(4);
    expect(addDecal(kit, field, [[0, 0], [1, 1]], 0.03, WHITE)).toBe(0);
  });

  it('色斑分两层（外圈在下、内芯在上），小路在它们上面，全部低于脚下的软阴影', () => {
    expect(PATCH_RIM_LIFT).toBeLessThan(PATCH_CORE_LIFT - 0.01);
    expect(PATCH_CORE_LIFT).toBeLessThan(PATH_LIFT - 0.01);
    expect(PATH_LIFT).toBeLessThan(BLOB_SHADOW_LIFT - 0.01);
    const patch = new MeshKit();
    addPatch(patch, field, 180, 30, 3, 0.4, [0.1, 0.3, 0.1], [0.2, 0.4, 0.2]);
    const lifts = new Set<string>();
    for (let i = 0; i < patch.positions.length; i += 3) lifts.add((patch.positions[i + 1]! - field.sample(patch.positions[i]!, patch.positions[i + 2]!)).toFixed(3));
    expect([...lifts].sort()).toEqual([PATCH_RIM_LIFT.toFixed(3), PATCH_CORE_LIFT.toFixed(3)]);
    const disc = new MeshKit();
    addPathDisc(disc, field, 180, 30, 1.25, WHITE);
    expect(disc.triangleCount).toBeGreaterThan(8);
    expect(disc.triangleCount).toBeLessThan(60);
  });

  it('小路：五条，从里往外连续（相邻两个圆片的圆心不超过 2.1 米，一定压得上），彼此分得开', () => {
    for (let k = 0; k < PATH_COUNT; k += 1) {
      for (let d = 30; d < MAP_RADIUS - 10; d += 1.6) {
        const a = pathPoint(k, d), b = pathPoint(k, d + 1.6);
        expect(Math.hypot(a[0], a[1])).toBeCloseTo(d, 6);
        expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThan(2.1);
      }
      const here = pathPoint(k, 200), next = pathPoint((k + 1) % PATH_COUNT, 200);
      expect(Math.hypot(here[0] - next[0], here[1] - next[1])).toBeGreaterThan(120);
    }
  });

  it('下一圈的提示：贴地的半透明小圆点，不泛光、不描黑边（比圈的亮边低调）', () => {
    const kit = buildNextKit(field, 0, 0, 240, 0.3, 0.15);
    expect(kit.triangleCount).toBeGreaterThan(60);
    expect(NEXT_ALPHA).toBeLessThan(0.75);
    for (let i = 0; i < kit.colors.length; i += 4) {
      // 没有墨色的衬底；最亮的分量也在泛光阈值以下。
      expect(Math.max(kit.colors[i]!, kit.colors[i + 1]!, kit.colors[i + 2]!)).toBeGreaterThan(0.5);
      expect(Math.max(kit.colors[i]!, kit.colors[i + 1]!, kit.colors[i + 2]!)).toBeLessThan(LOOK.bloomThreshold);
      expect(kit.colors[i + 3]!).toBeLessThanOrEqual(NEXT_ALPHA);
    }
    for (let i = 0; i < kit.positions.length; i += 3) {
      const x = kit.positions[i]!, z = kit.positions[i + 2]!;
      expect(Math.abs(Math.hypot(x, z) - 240)).toBeLessThan(0.3);
      expect(kit.positions[i + 1]! - field.sample(x, z)).toBeGreaterThan(0.05);
    }
  });
});

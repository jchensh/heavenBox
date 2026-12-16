/**
 * 第 4 轮新增的“圆滑形状”工具（mesh-kit.ts 的 ball / lathe / outlined）和调色板、材质表的基本约束。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, MONSTER_TIERS, RARITY_COLORS } from '../../sim/config.ts';
import { FIGHTER_COLORS, GEAR_GLOW, WEAPON_GLOW } from '../materials.ts';
import { MeshKit, type Vec3 } from '../mesh-kit.ts';
import { GROUND, MONSTERS, TEAM_COLORS } from '../palette.ts';

/** 每个三角形的面法线都应该和它三个顶点的法线同向（没有里外翻反的面）。 */
function facesAgreeWithNormals(kit: MeshKit, from = 0, to = kit.indices.length): boolean {
  const p = (i: number): Vec3 => [kit.positions[i * 3]!, kit.positions[i * 3 + 1]!, kit.positions[i * 3 + 2]!];
  for (let t = from; t < to; t += 3) {
    const [a, b, c] = [kit.indices[t]!, kit.indices[t + 1]!, kit.indices[t + 2]!];
    const pa = p(a), pb = p(b), pc = p(c);
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const face = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    let dot = 0;
    for (const i of [a, b, c]) for (let k = 0; k < 3; k += 1) dot += face[k]! * kit.normals[i * 3 + k]!;
    if (dot < 0) return false;
  }
  return true;
}

function unitNormals(kit: MeshKit): boolean {
  for (let i = 0; i < kit.normals.length; i += 3) {
    if (Math.abs(Math.hypot(kit.normals[i]!, kit.normals[i + 1]!, kit.normals[i + 2]!) - 1) > 1e-6) return false;
  }
  return true;
}

function bounds(kit: MeshKit): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < kit.positions.length; i += 1) {
    min[i % 3] = Math.min(min[i % 3]!, kit.positions[i]!);
    max[i % 3] = Math.max(max[i % 3]!, kit.positions[i]!);
  }
  return { min, max };
}

describe('圆滑形状', () => {
  it('ball：椭球落在给定的半径里，顶点共用、法线朝外', () => {
    const kit = new MeshKit();
    kit.ball(1, 2, 3, 0.5, 0.8, 0.3, [0.2, 0.2, 0.2], [1, 1, 1], 8, 6);
    expect(kit.vertexCount).toBe(9 * 7);
    expect(kit.triangleCount).toBe(8 * 6 * 2 - 16);
    const b = bounds(kit);
    expect(b.min[1]).toBeCloseTo(1.2, 5);
    expect(b.max[1]).toBeCloseTo(2.8, 5);
    expect(b.max[0]).toBeLessThanOrEqual(1.5 + 1e-6);
    expect(unitNormals(kit)).toBe(true);
    expect(facesAgreeWithNormals(kit)).toBe(true);
    // 底是暗色、顶是亮色。
    expect(kit.colors[0]).toBeCloseTo(0.2, 5);
    expect(kit.colors[(kit.vertexCount - 1) * 4]).toBeCloseTo(1, 5);
  });

  it('ball：square 越大越接近方盒子（斜角上的点更靠外）', () => {
    const round = new MeshKit();
    round.ball(0, 0, 0, 1, 1, 1, [1, 1, 1], [1, 1, 1], 8, 4, 1);
    const boxy = new MeshKit();
    boxy.ball(0, 0, 0, 1, 1, 1, [1, 1, 1], [1, 1, 1], 8, 4, 3);
    const far = (kit: MeshKit) => {
      let best = 0;
      for (let i = 0; i < kit.positions.length; i += 3) best = Math.max(best, Math.hypot(kit.positions[i]!, kit.positions[i + 1]!, kit.positions[i + 2]!));
      return best;
    };
    expect(far(round)).toBeCloseTo(1, 5);
    expect(far(boxy)).toBeGreaterThan(1.2);
    expect(unitNormals(boxy)).toBe(true);
    expect(facesAgreeWithNormals(boxy)).toBe(true);
  });

  it('lathe：竖着 / 横着、正着写 / 倒着写，法线都朝外', () => {
    const capsule: [number, number][] = [[0, 0], [0.2, 0.1], [0.2, 0.6], [0, 0.7]];
    const up = new MeshKit();
    up.lathe(0, 0, 0, capsule, [1, 1, 1], [1, 1, 1], 8);
    const down = new MeshKit();
    down.lathe(0, 0, 0, [...capsule].reverse(), [1, 1, 1], [1, 1, 1], 8);
    const forward = new MeshKit();
    forward.lathe(0, 1, 0, capsule, [1, 1, 1], [1, 1, 1], 8, 'z');
    for (const kit of [up, down, forward]) {
      expect(kit.triangleCount).toBe(8 * 3 * 2 - 16);
      expect(unitNormals(kit)).toBe(true);
      expect(facesAgreeWithNormals(kit)).toBe(true);
    }
    expect(bounds(up).max[1]).toBeCloseTo(0.7, 5);
    expect(bounds(forward).max[2]).toBeCloseTo(0.7, 5);
    // 侧面的法线朝外（相邻两段之间是平滑过渡的，所以会带一点上下的倾斜）。
    const i = (2 * 9 + 2) * 3;
    expect(Math.abs(up.normals[i + 1]!)).toBeLessThan(0.5);
    expect(up.normals[i]! * up.positions[i]! + up.normals[i + 2]! * up.positions[i + 2]!).toBeGreaterThan(0);
  });

  it('outlined：三角形翻倍，外壳鼓出去、里朝外、墨色', () => {
    const kit = new MeshKit();
    kit.ball(0, 0, 0, 1, 1, 1, [1, 1, 1], [1, 1, 1], 8, 6);
    const vertices = kit.vertexCount;
    const triangles = kit.triangleCount;
    kit.outlined(0.1);
    expect(kit.vertexCount).toBe(vertices * 2);
    expect(kit.triangleCount).toBe(triangles * 2);
    expect(bounds(kit).max[1]).toBeCloseTo(1.1, 5);
    // 外壳的面法线和它（朝里的）顶点法线同向 = 从外面看是背面，只露出边缘一圈。
    expect(facesAgreeWithNormals(kit, triangles * 3)).toBe(true);
    expect(kit.normals[vertices * 3 + 1]).toBeCloseTo(1, 5);
    expect(kit.colors[vertices * 4]).toBeLessThan(0.05);
    expect(() => kit.toMeshAsset()).not.toThrow();
  });
});

describe('调色板和材质表', () => {
  it('识别色 8 个、互不相同，也不和品质色撞', () => {
    expect(FIGHTER_COLORS).toBe(TEAM_COLORS);
    expect(new Set(TEAM_COLORS).size).toBe(8);
    for (const c of TEAM_COLORS) expect(RARITY_COLORS as readonly string[]).not.toContain(c);
  });

  it('四环地面、六种怪物（五档普通怪 + 首领，和规则层的档位表一样长）都有颜色，主色互不相同', () => {
    expect(GROUND).toHaveLength(4);
    expect(MONSTERS).toHaveLength(MONSTER_TIERS.length);
    expect(MONSTERS).toHaveLength(BOSS_TIER);
    expect(new Set(MONSTERS.map((m) => m.body[1])).size).toBe(MONSTERS.length);
  });

  it('自发光一档比一档亮，防具不超过 1.5（再亮会被洗成白色）', () => {
    for (const glow of [GEAR_GLOW, WEAPON_GLOW]) {
      expect(glow).toHaveLength(RARITY_COLORS.length);
      for (let i = 1; i < glow.length; i += 1) expect(glow[i]!).toBeGreaterThan(glow[i - 1]!);
    }
    expect(Math.max(...GEAR_GLOW)).toBeLessThanOrEqual(1.5);
  });
});

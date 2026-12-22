/**
 * 环境套件“摆一处”的算术（env-fit.ts）：按规格尺寸的节点摆到各种大小的障碍上，
 * 不超 5 米、占地对得上碰撞圆、最低点落地；美术文件不规范的几种情况（原点不在底部 / 不在正中、顶点带偏移、做得太高、节点带旋转缩放）都兜得住。
 */
import { describe, expect, it } from 'vitest';
import { checkInstanceTransforms, composeInstance, fitNode, fitScale, GROUND_SAMPLES, groundUnder, nodeMetrics, TRUNK_BAND, TRUNK_OFFSET_MAX, type FitPlacement, type NodeInfo } from '../env-fit.ts';
import { envNodeDef, PROP_MAX_HEIGHT, ROCK_RULES, TREE_RULES, type EnvNodeDef } from '../env-rules.ts';
import { applyMatrix, boxCorners, boxNode, IDENTITY_RS, SPEC_KITS } from './env-fixtures.ts';

const flat = () => 0;
const TREE_DEF: EnvNodeDef = { slot: 'env.forest_kit', node: 'oak_a', footprint: 0.7, castShadow: true };
const ROCK_DEF: EnvNodeDef = { slot: 'env.forest_kit', node: 'mossrock_a', footprint: 'bounds', castShadow: true };

/** 摆好以后，节点包围盒 8 个角的世界坐标。 */
function placedCorners(info: NodeInfo, fit: FitPlacement): [number, number, number][] {
  // 假节点的 rs 是单位矩阵时，包围盒的角就是节点坐标里的点。
  return boxCorners(info).map((p) => applyMatrix(fit.matrix, p));
}

function place(def: EnvNodeDef, info: NodeInfo, r: number, fill: number, minFill: number, extra: { x?: number; z?: number; yaw?: number; sample?: (x: number, z: number) => number } = {}) {
  return fitNode({ def, info, x: extra.x ?? 0, z: extra.z ?? 0, yaw: extra.yaw ?? 0, target: fill * r, minFootprint: minFill * r, sample: extra.sample ?? flat });
}

describe('按规格尺寸的节点 × 障碍半径的两端', () => {
  it('树（半径 0.5～0.9）：都能用模型；最高点不超过 5 米；树干占地在碰撞圆的六成到十成之间；最低点正好落地；原点就在障碍的圆心', () => {
    for (const rules of TREE_RULES) {
      for (const rule of rules) {
        const def = envNodeDef(rule.slot, rule.node)!;
        const info = SPEC_KITS[`${rule.slot}|${rule.node}`]!;
        for (const r of [0.5, 0.7, 0.9]) {
          const fit = place(def, info, r, rule.fill, rule.minFill, { x: 40, z: -25, yaw: 1.1 });
          expect(fit.ok, `${rule.node} r=${r}`).toBe(true);
          if (!fit.ok) continue;
          const v = fit.value;
          expect(v.top).toBeLessThanOrEqual(PROP_MAX_HEIGHT + 1e-9);
          expect(v.footprint).toBeLessThanOrEqual(r + 1e-9);
          expect(v.footprint).toBeGreaterThanOrEqual(r * 0.6 - 1e-9);
          const corners = placedCorners(info, v);
          expect(Math.min(...corners.map((c) => c[1]))).toBeCloseTo(0, 9);
          expect(Math.max(...corners.map((c) => c[1]))).toBeCloseTo(v.top, 9);
          expect(applyMatrix(v.matrix, [0, 0, 0])).toEqual([40, expect.closeTo(0, 9), -25]);
          expect(checkInstanceTransforms(v.matrix)).toBeNull();
        }
      }
    }
  });

  it('规格里最高的橡树（5 米）放到最大的碰撞圆上：想放大 1.29 倍但被限高卡在 1 倍，树干只占碰撞圆的 78%（比碰撞圆细两成，已知并接受）', () => {
    const fit = place(TREE_DEF, SPEC_KITS['env.forest_kit|oak_c']!, 0.9, 1, 0.6);
    expect(fit.ok && [fit.value.scale, fit.value.top]).toEqual([1, 5]);
    expect(fit.ok && fit.value.footprint / 0.9).toBeCloseTo(0.778, 3);
    // 4.5 米高的那一款：能放大到 1.11 倍，树干占到 86%。
    const lower = place(TREE_DEF, SPEC_KITS['env.forest_kit|oak_a']!, 0.9, 1, 0.6);
    expect(lower.ok && lower.value.scale).toBeCloseTo(5 / 4.5, 9);
  });

  it('石头（半径 1.2～2.6）：都能用模型；不超 5 米；占地是碰撞圆的 95%（不鼓出去）；埋进土里 0.1 米；包围盒的中心正对障碍的圆心', () => {
    for (const rules of ROCK_RULES) {
      for (const rule of rules) {
        const def = envNodeDef(rule.slot, rule.node)!;
        if (def.enabled === false) continue;
        const info = SPEC_KITS[`${rule.slot}|${rule.node}`]!;
        for (const r of [1.2, 1.9, 2.6]) {
          const fit = place(def, info, r, rule.fill, rule.minFill, { x: -12, z: 33, yaw: 2.4 });
          expect(fit.ok, `${rule.node} r=${r}`).toBe(true);
          if (!fit.ok) continue;
          const v = fit.value;
          expect(v.top).toBeLessThanOrEqual(PROP_MAX_HEIGHT);
          expect(v.footprint / r).toBeCloseTo(0.95, 9);
          expect(v.bottom).toBeCloseTo(-0.1, 9);
          const corners = placedCorners(info, v);
          expect(Math.min(...corners.map((c) => c[1]))).toBeCloseTo(-0.1, 9);
          const cx = (Math.min(...corners.map((c) => c[0])) + Math.max(...corners.map((c) => c[0]))) / 2;
          const cz = (Math.min(...corners.map((c) => c[2])) + Math.max(...corners.map((c) => c[2]))) / 2;
          expect([cx, cz]).toEqual([expect.closeTo(-12, 9), expect.closeTo(33, 9)]);
        }
      }
    }
  });
});

describe('美术文件不规范时', () => {
  it('超高但缩得进：6 米的树等比缩到 5 米，树干占地仍在六成以上，用模型', () => {
    const tall = boxNode(3, 6, 3);
    for (const r of [0.5, 0.9]) {
      const fit = place(TREE_DEF, tall, r, 1, 0.6);
      expect(fit.ok).toBe(true);
      if (!fit.ok) continue;
      expect(fit.value.top).toBeLessThanOrEqual(5 + 1e-9);
      expect(fit.value.scale).toBeCloseTo(Math.min(r / 0.7, 5 / 6), 9);
      expect(fit.value.footprint / r).toBeGreaterThanOrEqual(0.6);
    }
  });

  it('超高缩不进：6 米高的细尖柱当石头，缩到 5 米以后占地不到碰撞圆的八成，这一处不用模型', () => {
    const spire = boxNode(1.2, 6, 1.2);
    for (const r of [1.2, 2.6]) expect(place(ROCK_DEF, spire, r, 0.95, 0.8)).toEqual({ ok: false, reason: 'too-tall' });
    // 同一根柱子只有 3 米高时就放得进。
    expect(place(ROCK_DEF, boxNode(1.2, 3, 1.2), 1.2, 0.95, 0.8).ok).toBe(true);
    // fitScale 单独看：正好压在下限上的算合格。
    const m = { height: 5, minY: 0, footprint: 1, centerX: 0, centerZ: 0 };
    expect(fitScale(m, 2, 1, 5)).toBe(1);
    expect(fitScale(m, 2, 1.01, 5)).toBeNull();
    expect(fitScale(m, 0.5, 0.4, 5)).toBe(0.5);
  });

  it('原点在中心（不在底部）：按包围盒最低点落地', () => {
    const centered: NodeInfo = { min: [-0.5, -0.4, -0.5], max: [0.5, 0.4, 0.5], rs: IDENTITY_RS };
    const fit = place({ ...ROCK_DEF, sink: 0 }, centered, 1.2, 0.95, 0.8, { sample: () => 3 });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(Math.min(...placedCorners(centered, fit.value).map((c) => c[1]))).toBeCloseTo(3, 9);
    expect(fit.value.bottom).toBe(3);
  });

  it('按包围盒量占地的节点（石头），顶点整体带着十几米的偏移：按包围盒的水平中心回正，仍然摆在障碍的圆心上', () => {
    const shifted: NodeInfo = { min: [14, 0, -7], max: [16, 1.2, -5], rs: IDENTITY_RS };
    const fit = place(ROCK_DEF, shifted, 2, 0.95, 0.8, { x: 5, z: 6, yaw: 0.7 });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    for (const c of placedCorners(shifted, fit.value)) expect(Math.hypot(c[0] - 5, c[2] - 6)).toBeCloseTo(0.95 * 2, 9);
    // 没给 reach 时按包围盒四角量（只会偏大）；给了真实顶点的 reach 就用它。
    expect(nodeMetrics(ROCK_DEF, shifted)).toMatchObject({ ok: true, value: { footprint: Math.SQRT2, centerX: 15, centerZ: -6 } });
    expect(nodeMetrics(ROCK_DEF, { ...shifted, reach: 1.05 })).toMatchObject({ ok: true, value: { footprint: 1.05 } });
  });

  it('手填占地的节点（树），原点落在自己的包围盒水平范围之外：判为不可用（不猜它的树干在哪）；压在边上的不算出界', () => {
    const shifted: NodeInfo = { min: [10, 0, -1.5], max: [13, 4.5, 1.5], rs: IDENTITY_RS };
    expect(place(TREE_DEF, shifted, 0.7, 1, 0.6)).toEqual({ ok: false, reason: 'bad-origin' });
    expect(place(TREE_DEF, { min: [-1.5, 0, 0.5], max: [1.5, 4.5, 3] , rs: IDENTITY_RS }, 0.7, 1, 0.6)).toEqual({ ok: false, reason: 'bad-origin' });
    expect(place(TREE_DEF, { min: [0, 0, -1.5], max: [3, 4.5, 1.5], rs: IDENTITY_RS }, 0.7, 1, 0.6).ok).toBe(true);
    // 同样的包围盒，按包围盒量占地的节点不受影响（它会回正）。
    expect(place(ROCK_DEF, { ...shifted, max: [13, 1.5, 1.5] }, 2.6, 0.95, 0.8).ok).toBe(true);
  });

  it('手填占地的节点（树），原点在包围盒里但不在树干底下：树干底部的中心离原点超过占地半径的一半就判为不可用；量不到树干底部（没有顶点数据）时只能查包围盒', () => {
    expect([TRUNK_BAND, TRUNK_OFFSET_MAX]).toEqual([0.06, 0.5]);
    // 4 米宽树冠的橡树，顶点整体偏了 1.5 米：包围盒 x 从 −0.5 到 3.5，原点还在里面。
    const box = { min: [-0.5, 0, -2], max: [3.5, 4.5, 2], rs: IDENTITY_RS } as const;
    // 量到了树干底部在 (1.5, 0)：离原点 1.5 米，占地半径 0.7 —— 摆出来树干在碰撞圆外面，不用。
    expect(place(TREE_DEF, { ...box, base: [1.5, 0] }, 0.9, 1, 0.6)).toEqual({ ok: false, reason: 'bad-origin' });
    expect(place(TREE_DEF, { ...box, base: [0, -0.4] }, 0.9, 1, 0.6)).toEqual({ ok: false, reason: 'bad-origin' });
    // 树干底部就在原点（树冠是歪的没关系）：用；偏一点点（不到占地半径的一半 0.35）也用。
    expect(place(TREE_DEF, { ...box, base: [0, 0] }, 0.9, 1, 0.6).ok).toBe(true);
    expect(place(TREE_DEF, { ...box, base: [0.2, 0.2] }, 0.9, 1, 0.6).ok).toBe(true);
    expect(place(TREE_DEF, { ...box, base: [0.35, 0] }, 0.9, 1, 0.6).ok).toBe(true);
    // 门槛跟着手填的占地半径走：占地 2 米的大树，偏 0.9 米还在一半以内。
    expect(place({ ...TREE_DEF, footprint: 2 }, { ...box, base: [0.9, 0] }, 0.9, 1, 0.3).ok).toBe(true);
    // 没有顶点数据（只有包围盒）：查不了树干在哪，只要原点在包围盒里就放行（和以前一样）。
    expect(place(TREE_DEF, box, 0.9, 1, 0.6).ok).toBe(true);
    // 按包围盒量占地的节点（石头）会回正，不看这一项。
    expect(place(ROCK_DEF, { min: [-0.5, 0, -2], max: [3.5, 1.5, 2], rs: IDENTITY_RS, base: [3, 1] }, 2.6, 0.95, 0.8).ok).toBe(true);
  });

  it('包围盒是空的、压扁的、含无效数：不可用', () => {
    expect(nodeMetrics(ROCK_DEF, { min: [0, 0, 0], max: [1, 0, 1], rs: IDENTITY_RS })).toEqual({ ok: false, reason: 'degenerate' });
    expect(nodeMetrics(ROCK_DEF, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], rs: IDENTITY_RS })).toEqual({ ok: false, reason: 'degenerate' });
    expect(nodeMetrics(ROCK_DEF, { min: [0, 0, 0], max: [0, 1, 0], rs: IDENTITY_RS })).toEqual({ ok: false, reason: 'degenerate' });
    expect(nodeMetrics(TREE_DEF, { min: [-1, 0, -1], max: [1, Number.NaN, 1], rs: IDENTITY_RS })).toEqual({ ok: false, reason: 'degenerate' });
    expect(nodeMetrics(TREE_DEF, { min: [-1, 0, -1], max: [1, 2, 1], rs: [1, 0, 0] })).toEqual({ ok: false, reason: 'degenerate' });
    expect(nodeMetrics({ ...TREE_DEF, footprint: 0 }, boxNode(1, 1, 1))).toEqual({ ok: false, reason: 'degenerate' });
  });

  it('节点带旋转和缩放：矩阵里乘上它（rs），模型坐标里的点落到该在的地方', () => {
    // 节点绕竖轴转 90°、放大 2 倍：模型坐标的 +Z 变成世界的 +X 方向 2 米。包围盒按变换以后的给（env-kit-nodes.ts 就是这样算的）。
    const rs = [0, 0, -2, 0, 2, 0, 2, 0, 0];
    const info: NodeInfo = { min: [-1, 0, -0.6], max: [1, 1.6, 0.6], rs };
    const fit = place({ ...ROCK_DEF, sink: 0 }, info, 2, 0.95, 0.8, { x: 100, z: 50 });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    const k = fit.value.scale;
    expect(k).toBeCloseTo((0.95 * 2) / Math.hypot(1, 0.6), 9);
    // 模型坐标里 (0, 0.8, 0.5) 这个点：先 rs → (1, 1.6, 0)，再乘 k、平移。
    expect(applyMatrix(fit.value.matrix, [0, 0.8, 0.5])).toEqual([expect.closeTo(100 + k, 9), expect.closeTo(1.6 * k, 9), expect.closeTo(50, 9)]);
    expect(checkInstanceTransforms(fit.value.matrix)).toBeNull();
  });

  it('逐件修正：baseScale 把模型当成大 / 小了那么多倍来量；yawDeg 加在转向上', () => {
    const info = boxNode(1, 1, 1);
    const twice = nodeMetrics({ ...ROCK_DEF, baseScale: 2 }, info);
    expect(twice).toMatchObject({ ok: true, value: { height: 2, footprint: Math.SQRT2 } });
    // 做小了一半的石头，写 baseScale: 2 以后，摆出来的大小和“本来就做对了”的一样。
    const right = place(ROCK_DEF, boxNode(2, 2, 2), 2, 0.95, 0.8, { x: 3, z: 4 });
    const fixed = place({ ...ROCK_DEF, baseScale: 2 }, info, 2, 0.95, 0.8, { x: 3, z: 4 });
    expect(right.ok && fixed.ok && [fixed.value.footprint, fixed.value.top]).toEqual(right.ok && [right.value.footprint, right.value.top]);
    expect(fixed.ok && right.ok && applyMatrix(fixed.value.matrix, [0.5, 1, 0.5])).toEqual(right.ok && applyMatrix(right.value.matrix, [1, 2, 1]).map((v) => expect.closeTo(v, 9)));
    const turned = place({ ...TREE_DEF, yawDeg: 90 }, boxNode(3, 4, 3), 0.7, 1, 0.6);
    const plain = place(TREE_DEF, boxNode(3, 4, 3), 0.7, 1, 0.6, { yaw: Math.PI / 2 });
    expect(turned).toEqual(plain);
  });
});

describe('落地和矩阵', () => {
  it('转向的约定和占位模型（MeshKit.append）一样：yaw 为正时，模型的 +Z 转向世界的 +X', () => {
    const m = composeInstance(0, 0, 0, Math.PI / 2, 1, IDENTITY_RS);
    expect(applyMatrix(m, [0, 0, 1])).toEqual([expect.closeTo(1, 9), 0, expect.closeTo(0, 9)]);
    expect(applyMatrix(m, [1, 0, 0])).toEqual([expect.closeTo(0, 9), 0, expect.closeTo(-1, 9)]);
    // 缩放、平移、挪掉水平偏移。
    const n = composeInstance(10, 2, -3, 0, 2, IDENTITY_RS, 4, 6);
    expect(applyMatrix(n, [2, 1, 3])).toEqual([10, 4, -3]);
  });

  it('斜坡：落脚高度取圆心和占地圆周 6 个点里最低的；石头在下坡一侧不悬空', () => {
    // 12% 的坡（往 +X 方向升高）。
    const slope = (x: number) => 0.12 * x;
    expect(GROUND_SAMPLES).toBe(6);
    expect(groundUnder(slope, 0, 0, 2)).toBeCloseTo(-0.12 * 2 * Math.sin(Math.PI / 3), 9);
    expect(groundUnder(slope, 0, 0, 0)).toBe(0);
    const info = boxNode(3, 1.5, 3, 1.5);
    const fit = place(ROCK_DEF, info, 2.6, 0.95, 0.8, { sample: slope });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    const reach = fit.value.footprint;
    // 整个占地圆里，模型的底面都不高于地面（最多差“6 个采样点之间”那一点：圆周最低处比采样点低不到 4%）。
    for (let i = 0; i < 36; i += 1) {
      const a = (i / 36) * Math.PI * 2;
      expect(fit.value.bottom).toBeLessThanOrEqual(slope(Math.sin(a) * reach) + 0.05);
    }
    expect(fit.value.ground).toBeLessThan(0);
  });

  it('矩阵的核对：长度、无效数、缩放为 0、最后一行', () => {
    const good = composeInstance(1, 2, 3, 0.3, 1.5, IDENTITY_RS);
    expect(checkInstanceTransforms(new Float32Array([...good, ...good]))).toBeNull();
    expect(checkInstanceTransforms(new Float32Array(0))).toBeNull();
    expect(checkInstanceTransforms(new Float32Array(17))).toContain('不是 16 的倍数');
    expect(checkInstanceTransforms(good.map((v, i) => (i === 13 ? Number.NaN : v)))).toContain('无效');
    expect(checkInstanceTransforms([...good, ...good.map((v, i) => (i === 5 ? Infinity : v))])).toContain('第 1 个');
    expect(checkInstanceTransforms(composeInstance(0, 0, 0, 0, 0, IDENTITY_RS))).toContain('缩放是 0');
    expect(checkInstanceTransforms(good.map((v, i) => (i === 15 ? 0 : v)))).toContain('最后一行');
  });
});

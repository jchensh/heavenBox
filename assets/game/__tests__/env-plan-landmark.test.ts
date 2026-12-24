/**
 * 龙眠王座地标的规划（env-plan-landmark.ts），用按规格尺寸造的假套件：
 * 王座 1、宝藏堆 1、断拱 6、方尖碑 4 摆在和占位地标同一套位置上；每一座都不伸进净空线、不挡住首领场地里的地面——
 * 南半圈的被自动缩小，缩到下限还挡的那一座继续用占位矮墩。
 * 占位那一头（buildThrone 按构件少画、applyClaims）在 scenery-claims.test.ts 里测。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_ARENA_RADIUS } from '../../sim/map.ts';
import { arenaViolation, checkInstanceTransforms, type NodeInfo } from '../env-fit.ts';
import { LANDMARK_GUARD, planLandmark, type LandmarkPlan } from '../env-plan-landmark.ts';
import { NO_KITS, type PlanContext } from '../env-plan-obstacles.ts';
import { LANDMARK_MIN_SHRINK } from '../env-rules.ts';
import { archAngle, HOARD_SPOT, LANDMARK_PARTS, landmarkSpots, obeliskAngle, southern, THRONE_CLEARANCE, THRONE_MAX_HEIGHT, THRONE_RADIUS } from '../landmark-layout.ts';
import { CAMERA_PITCH } from '../royale-camera.ts';
import { createHeightField, groundRing } from '../terrain-mesh.ts';
import { applyMatrix, boxCorners, boxNode, SPEC_KITS, specLookup } from './env-fixtures.ts';

const field = createHeightField();
const context = (options?: Parameters<typeof specLookup>[0]): PlanContext => ({ lookup: specLookup(options), sample: field.sample, ring: groundRing });
const SLOT = 'env.throne_landmark';
const matrices = (plan: LandmarkPlan, node: string): number[][] => {
  const batch = plan.batches.find((b) => b.node === node);
  if (batch === undefined) return [];
  return Array.from({ length: batch.transforms.length / 16 }, (_, i) => [...batch.transforms.subarray(i * 16, i * 16 + 16)]);
};
const scaleOf = (m: readonly number[]): number => Math.hypot(m[4]!, m[5]!, m[6]!);

/** 一个节点包围盒 12 条棱上密密的一排点（节点自己的坐标；每条棱 n + 1 个点，含两头的角）。 */
function boxEdgePoints(info: NodeInfo, n = 32): [number, number, number][] {
  const lo = info.min, hi = info.max;
  const out: [number, number, number][] = [];
  for (let axis = 0; axis < 3; axis += 1) {
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    for (const a of [lo[u]!, hi[u]!]) {
      for (const b of [lo[v]!, hi[v]!]) {
        for (let i = 0; i <= n; i += 1) {
          const p: [number, number, number] = [0, 0, 0];
          p[axis] = lo[axis]! + ((hi[axis]! - lo[axis]!) * i) / n;
          p[u] = a;
          p[v] = b;
          out.push(p);
        }
      }
    }
  }
  return out;
}

/**
 * world-look.test.ts 对占位地标的那两条检查，搬过来对“摆好的模型的包围盒”再核一遍。
 * 核的是 12 条棱上密密的一排点，不只是 8 个角：两个角之间的顶边，中段比两头离圆心近，只看角会漏（宽的构件尤其）。
 */
function expectClearOfArena(corners: readonly (readonly [number, number, number])[], label: string): void {
  const y0 = field.sample(0, 0);
  for (const [x, y, z] of corners) {
    expect(Math.hypot(x, z), `${label} 伸进了首领场地`).toBeGreaterThanOrEqual(THRONE_CLEARANCE);
    const hidden = Math.hypot(x, z + Math.max(0, y - y0) / Math.tan(CAMERA_PITCH));
    expect(hidden, `${label} 挡住了首领场地`).toBeGreaterThanOrEqual(BOSS_ARENA_RADIUS);
    expect(y - y0).toBeLessThanOrEqual(THRONE_MAX_HEIGHT + 1e-6);
  }
}

describe('地标换成套件构件的规划', () => {
  it('王座套件没到货：没有批次，一个构件都不接管', () => {
    const plan = planLandmark({ lookup: NO_KITS, sample: field.sample, ring: groundRing });
    expect(plan.batches).toEqual([]);
    expect(plan.parts.size).toBe(0);
    expect(plan.reports.map((r) => [r.node, r.missing])).toEqual([['throne', 1], ['hoard', 1], ['arch_ring_segment', 6], ['obelisk', 4]]);
  });

  it('王座套件到货（规格尺寸）：12 个构件全部由模型画——王座 1、宝藏堆 1、断拱 6、方尖碑 4；每次结果一样', () => {
    const plan = planLandmark(context());
    expect([...plan.parts]).toEqual([...LANDMARK_PARTS]);
    expect(plan.batches.map((b) => [b.slot, b.node, b.castShadow, b.transforms.length / 16])).toEqual([[SLOT, 'throne', true, 1], [SLOT, 'hoard', true, 1], [SLOT, 'arch_ring_segment', true, 6], [SLOT, 'obelisk', true, 4]]);
    for (const batch of plan.batches) expect(checkInstanceTransforms(batch.transforms)).toBeNull();
    expect(plan.reports.every((r) => r.missing + r.tooTall + r.badOrigin + r.degenerate + r.noRoom + r.blocked === 0)).toBe(true);
    const again = planLandmark(context());
    expect(again.batches.map((b) => [...b.transforms])).toEqual(plan.batches.map((b) => [...b.transforms]));
  });

  it('每一座都不伸进净空线、不挡住场地里的地面（和占位地标同一条检查）；位置和占位的一样，脸朝圆心（后三座断拱背朝圆心）', () => {
    const plan = planLandmark(context());
    for (const [node, kind] of [['throne', 'throne'], ['hoard', 'hoard'], ['arch_ring_segment', 'arch'], ['obelisk', 'obelisk']] as const) {
      const info = SPEC_KITS[`${SLOT}|${node}`]!;
      const spots = landmarkSpots(kind);
      matrices(plan, node).forEach((m, i) => {
        expectClearOfArena(boxCorners(info).map((p) => applyMatrix(m, p)), `${node} 第 ${i} 座`);
        expectClearOfArena(boxEdgePoints(info).map((p) => applyMatrix(m, p)), `${node} 第 ${i} 座（棱上）`);
        // 原点（包围盒水平中心）在占位那个构件的位置上。
        const [x, , z] = applyMatrix(m, [0, 0, 0]);
        expect([x, z]).toEqual([expect.closeTo(spots[i]!.x, 4), expect.closeTo(spots[i]!.z, 4)]);
        // 模型的 +Z（正面）朝着圆心；画面右边那三座断拱多转了 180 度，背朝圆心。
        const back = node === 'arch_ring_segment' && i >= 3 ? -1 : 1;
        const facing = [m[8]! / scaleOf(m), m[10]! / scaleOf(m)];
        expect(facing[0]! * x + facing[1]! * z).toBeCloseTo(-back * Math.hypot(x, z), 3);
      });
    }
    // 王座在正北 36.5 米，宝藏堆在台基的西南角外。
    expect(applyMatrix(matrices(plan, 'throne')[0]!, [0, 0, 0])[2]).toBeCloseTo(THRONE_RADIUS, 4);
    const hoard = applyMatrix(matrices(plan, 'hoard')[0]!, [0, 0, 0]);
    expect([hoard[0], hoard[2]]).toEqual([expect.closeTo(HOARD_SPOT[0], 4), expect.closeTo(HOARD_SPOT[1], 4)]);
    // 宝藏堆（直径 5 米）离圆心最近的地方也在净空线外面（占位那两小堆的位置放不下它）。
    expect(Math.hypot(HOARD_SPOT[0], HOARD_SPOT[1]) - 2.5).toBeGreaterThan(THRONE_CLEARANCE);
  });

  it('六座断拱左右对称：左边第 i 座照镜子就是右边第 5 − i 座，断口（模型自己的 X 方向）也跟着对过去', () => {
    const arches = matrices(planLandmark(context()), 'arch_ring_segment');
    for (let i = 0; i < 3; i += 1) {
      const left = arches[i]!, right = arches[5 - i]!, k = scaleOf(left);
      expect([right[12], right[14], scaleOf(right)], `断拱 ${i} 的位置和大小`).toEqual([expect.closeTo(-left[12]!, 4), expect.closeTo(left[14]!, 4), expect.closeTo(k, 5)]);
      expect([right[0]! / k, right[2]! / k], `断拱 ${i} 的断口朝向`).toEqual([expect.closeTo(-left[0]! / k, 5), expect.closeTo(left[2]! / k, 5)]);
    }
  });

  it('南半圈的自动缩小：北边、东西两边的断拱和方尖碑按 1 倍摆；南边的两座断拱、两座方尖碑被压小（不低于 0.55 倍），越矮越不挡场地', () => {
    const plan = planLandmark(context());
    const arches = matrices(plan, 'arch_ring_segment').map(scaleOf);
    const obelisks = matrices(plan, 'obelisk').map(scaleOf);
    arches.forEach((k, i) => {
      if (southern(archAngle(i))) {
        expect(k, `断拱 ${i}`).toBeLessThan(1);
        expect(k).toBeGreaterThanOrEqual(LANDMARK_MIN_SHRINK - 1e-6);
      } else expect(k, `断拱 ${i}`).toBeCloseTo(1, 5);
    });
    obelisks.forEach((k, i) => {
      if (southern(obeliskAngle(i))) {
        expect(k, `方尖碑 ${i}`).toBeLessThan(1);
        expect(k).toBeGreaterThanOrEqual(LANDMARK_MIN_SHRINK - 1e-6);
      } else expect(k, `方尖碑 ${i}`).toBeCloseTo(1, 5);
    });
    // 南边各两座。
    expect(arches.filter((k) => k < 0.999)).toHaveLength(2);
    expect(obelisks.filter((k) => k < 0.999)).toHaveLength(2);
    // 9 米高的断拱在南边大约能留到七八成（评审估的是 0.77）。
    for (const k of arches.filter((v) => v < 0.999)) expect(k).toBeGreaterThan(0.65);
    // 王座按 1.5 倍摆（制作人 2026-12-24 定），没有被限高或场地压小。
    expect(scaleOf(matrices(plan, 'throne')[0]!)).toBeCloseTo(1.5, 5);
    expect(scaleOf(matrices(plan, 'hoard')[0]!)).toBeCloseTo(1, 5);
  });

  it('缩到下限还挡：只有那几座继续用占位（不接管），别的照常；账上记着', () => {
    // 径向进深 9 米的“断拱”：南边两座缩到 0.55 倍还是会挡住场地。
    const deep = planLandmark(context({ replace: { [`${SLOT}|arch_ring_segment`]: boxNode(8.6, 10, 9) } }));
    const south = [0, 1, 2, 3, 4, 5].filter((i) => southern(archAngle(i)));
    expect(south).toEqual([2, 3]);
    for (let i = 0; i < 6; i += 1) expect(deep.parts.has(`arch${i}`), `断拱 ${i}`).toBe(!south.includes(i));
    expect(matrices(deep, 'arch_ring_segment')).toHaveLength(4);
    expect(deep.reports.find((r) => r.node === 'arch_ring_segment')).toMatchObject({ placed: 4, blocked: 2 });
    for (const part of ['throne', 'hoard', 'obelisk0', 'obelisk1', 'obelisk2', 'obelisk3'] as const) expect(deep.parts.has(part)).toBe(true);
    // 伸进净空线的（一个 30 米宽的“宝藏堆”）：怎么缩都不行。
    const wide = planLandmark(context({ replace: { [`${SLOT}|hoard`]: boxNode(30, 1.2, 30) } }));
    expect(wide.parts.has('hoard')).toBe(false);
    expect(wide.reports.find((r) => r.node === 'hoard')).toMatchObject({ placed: 0, blocked: 1 });
    // 太高的（30 米的方尖碑：压到 10 米限高就已经只有三成）：记“太高”。
    const tall = planLandmark(context({ replace: { [`${SLOT}|obelisk`]: boxNode(1.2, 30, 1.2) } }));
    expect([0, 1, 2, 3].some((i) => tall.parts.has(`obelisk${i}`))).toBe(false);
    expect(tall.reports.find((r) => r.node === 'obelisk')).toMatchObject({ placed: 0, tooTall: 4 });
  });

  it('很宽的构件（16 米宽的断拱）：四个角都在线外、但顶边的中段会挡住场地——照整条边核，南边的要么缩得更小、要么不用；摆出来的每一座整条棱都不挡', () => {
    const wideArch = boxNode(16, 9, 1.8);
    const plan = planLandmark(context({ replace: { [`${SLOT}|arch_ring_segment`]: wideArch } }));
    const placed = matrices(plan, 'arch_ring_segment');
    const report = plan.reports.find((r) => r.node === 'arch_ring_segment')!;
    expect(report.placed + report.blocked).toBe(6);
    expect(placed).toHaveLength(report.placed);
    // 北边和东西两边的照样摆得上。
    expect(report.placed).toBeGreaterThanOrEqual(4);
    placed.forEach((m, i) => expectClearOfArena(boxEdgePoints(wideArch, 64).map((p) => applyMatrix(m, p)), `宽断拱 第 ${i} 座`));
    // 只看四个角的话，南边那两座缩到 0.90 倍就“过”了（角离圆心 30.17 米，顶边中段却只有 29.8 米）；现在不会停在 0.90。
    const southern09 = placed.map(scaleOf).filter((k) => Math.abs(k - 0.9) < 1e-6);
    expect(southern09).toEqual([]);
  });

  it('文件里缺一个节点：只有它顶替的那一类构件继续用占位', () => {
    const plan = planLandmark(context({ without: ['obelisk'] }));
    expect([...plan.parts]).toEqual(LANDMARK_PARTS.filter((part) => !part.startsWith('obelisk')));
    expect(plan.reports.find((r) => r.node === 'obelisk')).toMatchObject({ placed: 0, missing: 4 });
    const full = planLandmark(context());
    for (const node of ['throne', 'hoard', 'arch_ring_segment']) expect(matrices(plan, node)).toEqual(matrices(full, node));
  });

  it('“挡没挡住场地”的算法本身：净空线以内算伸进场地；南边的高处算挡住；北边再高也不挡', () => {
    const guard = LANDMARK_GUARD;
    expect([guard.clearance, guard.arena, guard.pitch]).toEqual([THRONE_CLEARANCE, BOSS_ARENA_RADIUS, CAMERA_PITCH]);
    expect(arenaViolation([[0, 30.4]], 0, 1, guard)).toBe('inside');
    expect(arenaViolation([[0, 30.6]], 0, 10, guard)).toBeNull();
    // 正南 33 米处：3 米高没事（挡住的是 31 米处），6 米高就挡到 29.1 米处了。
    expect(arenaViolation([[0, -33]], 0, 3, guard)).toBeNull();
    expect(arenaViolation([[0, -33]], 0, 6, guard)).toBe('hides');
    // 地面以下的部分不算（埋在土里的那一截）。
    expect(arenaViolation([[0, -31]], -2, 0, guard)).toBeNull();
    // 两个角之间的边也要核：一面东西向的矮墙，两头离圆心 31.6 米（在净空线外），中点只有 30 米——伸进去了。
    expect(Math.hypot(10, 30)).toBeGreaterThan(guard.clearance);
    expect(arenaViolation([[-10, -30], [10, -30]], 0, 0.5, guard)).toBe('inside');
    expect(arenaViolation([[-10, 30], [10, 30]], 0, 0.5, guard)).toBe('inside');
    expect(arenaViolation([[-10, -31], [10, -31]], 0, 0.5, guard)).toBeNull();
    // 正南 33 米处一面 16 米宽的墙：高到“中点挡住 29.9 米处”时，两头挡住的地方离圆心还有 30.9 米——只看两头会漏，现在算挡住。
    const slope = 1 / Math.tan(guard.pitch);
    const tall = (33 - 29.9) / slope;
    expect(Math.hypot(8, 29.9)).toBeGreaterThan(guard.arena);
    expect(arenaViolation([[-8, -33]], 0, tall, guard)).toBeNull();
    expect(arenaViolation([[8, -33]], 0, tall, guard)).toBeNull();
    expect(arenaViolation([[-8, -33], [8, -33]], 0, tall, guard)).toBe('hides');
    // 同一面墙矮一点（中点只挡到 30.2 米处）：不挡。
    expect(arenaViolation([[-8, -33], [8, -33]], 0, (33 - 30.2) / slope, guard)).toBeNull();
    // 竖棱中间的高度也算（不是只看底和顶）：一根从 2 米到 20 米高的柱子，顶挡住的地方已经越过圆心到了北边场地外，中间那一截挡着场地里面。
    expect(arenaViolation([[0, -33]], 2, 200, guard)).toBe('hides');
    // 四个角按绕一圈的顺序给（相邻两个连成边）：西边那条边离圆心 30.4 米（两头的角都在 50 米外）——伸进去了；挪到 31 米就没事。
    expect(arenaViolation([[-30.4, -40], [-30.4, -90], [-60, -90], [-60, -40]], 0, 0, guard)).toBeNull();
    expect(arenaViolation([[-30.4, -40], [-30.4, 40], [-60, 40], [-60, -40]], 0, 0, guard)).toBe('inside');
    expect(arenaViolation([[-31, -40], [-31, 40], [-60, 40], [-60, -40]], 0, 0, guard)).toBeNull();
    // 大到把圆心整个罩在里面的方框：四条边都在 40 米外，光算“到边的距离”会当成没事——算伸进去。
    expect(arenaViolation([[-40, -40], [-40, 40], [40, 40], [40, -40]], 0, 0, guard)).toBe('inside');
    // 南边 100 米外一个 80 米见方、很高的大块头：自己离得远，但从镜头看过去它把整个场地罩住了——算挡住。
    expect(arenaViolation([[-40, -180], [-40, -100], [40, -100], [40, -180]], 0, 140 / slope, guard)).toBe('hides');
    expect(arenaViolation([[-40, -180], [-40, -100], [40, -100], [40, -180]], 0, 60 / slope, guard)).toBeNull();
  });
});

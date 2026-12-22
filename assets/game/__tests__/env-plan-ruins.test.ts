/**
 * 废墟配方的规划（env-plan-ruins.ts），用真实地图 + 按规格尺寸造的假套件：
 * 每处废墟固定选一种配方；一组部件顶替它那几个段落；缺一个必需的部件只有那一组退回占位；部件都在碰撞圆以内、5 米以下、立在地基上（只有塔基埋进地基两三厘米）。
 * 占位那一头（addRuin 按位掩码少画段落）在 scenery-claims.test.ts 里测；真的从 glb 里读节点在 env-kit-more.test.ts 里测。
 */
import { describe, expect, it } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { checkInstanceTransforms, fitPart } from '../env-fit.ts';
import { NO_KITS, type PlanContext } from '../env-plan-obstacles.ts';
import { fitRuinPart, pickRuinRecipe, planRuins, ruinFrame, ruinPartSpot, type RuinPlan } from '../env-plan-ruins.ts';
import { envNodeDef, PROP_MAX_HEIGHT, RUIN_ALL_SECTIONS, RUIN_FLOOR, RUIN_RECIPES, ruinSectionBit, type RuinPart } from '../env-rules.ts';
import { createHeightField, groundRing } from '../terrain-mesh.ts';
import { applyMatrix, boxCorners, boxNode, SPEC_KITS, specLookup } from './env-fixtures.ts';

const field = createHeightField();
const context = (options?: Parameters<typeof specLookup>[0]): PlanContext => ({ lookup: specLookup(options), sample: field.sample, ring: groundRing });
const SEEDS = [20261214, 7, 777];
const REMNANT = RUIN_RECIPES.find((r) => r.id === 'remnant')!;
const TOWER = RUIN_RECIPES.find((r) => r.id === 'tower')!;
const bits = (...sections: Parameters<typeof ruinSectionBit>[0][]) => sections.reduce((n, s) => n | ruinSectionBit(s), 0);

/** 每处废墟上摆了哪些部件（节点, 配方里的那一项, 矩阵）。批次里的矩阵是按“废墟 → 组 → 部件”的先后排的。只对“摆上的都算数”的规划有意义。 */
function placedParts(obstacles: readonly Obstacle[], plan: RuinPlan, ctx: PlanContext): Map<number, { part: RuinPart; matrix: number[] }[]> {
  const cursor = new Map<string, number>();
  const out = new Map<number, { part: RuinPart; matrix: number[] }[]>();
  obstacles.forEach((o, index) => {
    const recipe = pickRuinRecipe(o);
    if (recipe === null) return;
    const rows: { part: RuinPart; matrix: number[] }[] = [];
    for (const group of recipe.groups) {
      if (o.r < (group.rMin ?? -Infinity)) continue;
      if (!group.replaces.every((section) => (plan.masks[index]! & ruinSectionBit(section)) !== 0)) continue;
      for (const part of group.parts) {
        const fit = fitRuinPart(o, part, ctx);
        if (fit === null || fit === 'missing' || !fit.ok) continue;
        const batch = plan.batches.find((b) => b.node === part.node)!;
        const at = cursor.get(part.node) ?? 0;
        cursor.set(part.node, at + 1);
        rows.push({ part, matrix: [...batch.transforms.subarray(at * 16, at * 16 + 16)] });
      }
    }
    out.set(index, rows);
  });
  // 批次里的矩阵正好被数完。
  for (const batch of plan.batches) expect(cursor.get(batch.node) ?? 0, batch.node).toBe(batch.transforms.length / 16);
  return out;
}

describe('废墟换成套件部件的规划', () => {
  it('废堡套件没到货：没有批次，位掩码全是 0（整处废墟照旧由程序画）', () => {
    const obstacles = generateMap(SEEDS[0]!).obstacles;
    const plan = planRuins(obstacles, { lookup: NO_KITS, sample: field.sample, ring: groundRing });
    expect(plan.batches).toEqual([]);
    expect(plan.masks).toHaveLength(obstacles.length);
    expect(plan.masks.every((v) => v === 0)).toBe(true);
    expect(plan.reports.every((r) => r.placed === 0 && r.missing > 0)).toBe(true);
  });

  it('选配方：每处废墟按自己的坐标固定选一种，两种都有废墟选到（残垣式约占三分之二）；树、石头、小废墟不选', () => {
    const counts = { remnant: 0, tower: 0 };
    for (const seed of SEEDS) {
      for (const o of generateMap(seed).obstacles) {
        const recipe = pickRuinRecipe(o);
        if (o.kind !== 'ruin') {
          expect(recipe).toBeNull();
          continue;
        }
        expect(recipe).not.toBeNull();
        expect(pickRuinRecipe(o)).toBe(recipe);
        counts[recipe!.id as 'remnant' | 'tower'] += 1;
      }
    }
    expect(counts.remnant).toBeGreaterThan(counts.tower);
    expect(counts.tower).toBeGreaterThan((counts.remnant + counts.tower) / 6);
    expect(pickRuinRecipe({ kind: 'ruin', x: 30, z: 40, r: 1.5, variant: 0 })).toBeNull();
  });

  it('废堡套件到货（规格尺寸）：每处废墟的六个段落全部由部件顶替；同一张地图每次结果一样；废墟以外的格子是 0', () => {
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const plan = planRuins(obstacles, context());
      const again = planRuins(obstacles, context());
      expect(again.batches.map((b) => [b.node, [...b.transforms]])).toEqual(plan.batches.map((b) => [b.node, [...b.transforms]]));
      expect([...again.masks]).toEqual([...plan.masks]);
      obstacles.forEach((o, i) => expect(plan.masks[i], `${o.kind} r=${o.r}`).toBe(o.kind === 'ruin' ? RUIN_ALL_SECTIONS : 0));
      expect(plan.reports.every((r) => r.missing + r.tooTall + r.badOrigin + r.degenerate + r.noRoom + r.blocked === 0)).toBe(true);
      expect(plan.batches.every((b) => b.slot === 'env.ruins_kit' && b.castShadow && checkInstanceTransforms(b.transforms) === null)).toBe(true);
      // 每处废墟一根断柱、一根整柱、一面旗、两堆碎石；断墙 / 转角 / 拱门只有残垣式有，塔基 / 火盆只有塔基式有。
      const ruins = obstacles.filter((o) => o.kind === 'ruin');
      const towers = ruins.filter((o) => pickRuinRecipe(o) === TOWER).length;
      const countOf = (node: string) => (plan.batches.find((b) => b.node === node)?.transforms.length ?? 0) / 16;
      for (const node of ['pillar_broken_a', 'pillar_whole_a', 'banner_a', 'rubble_a', 'rubble_b']) expect(countOf(node), node).toBe(ruins.length);
      for (const node of ['wall_straight_a', 'wall_corner_a', 'arch_a']) expect(countOf(node), node).toBe(ruins.length - towers);
      for (const node of ['tower_base_a', 'brazier_a']) expect(countOf(node), node).toBe(towers);
    }
  });

  it('每一件部件：整个在碰撞圆以内、立在地基顶面上（塔基往下埋 2.5 厘米）、最高点不超过圆心地面 5 米；位置 = 圆心 + 配方给的比例（跟着废墟的转向和左右镜像）', () => {
    let mirrored = 0, straight = 0;
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const ctx = context();
      const plan = planRuins(obstacles, ctx);
      for (const [index, rows] of placedParts(obstacles, plan, ctx)) {
        const o = obstacles[index]!;
        const ground = field.sample(o.x, o.z);
        const { yaw, dir } = ruinFrame(o);
        if (dir > 0) straight += 1;
        else mirrored += 1;
        for (const { part, matrix } of rows) {
          const info = SPEC_KITS[`env.ruins_kit|${part.node}`]!;
          const corners = boxCorners(info).map((p) => applyMatrix(matrix, p));
          // 整个部件在碰撞圆以内：按它的外接圆算（圆心 = 包围盒水平中心，半径 = 真实顶点离中心最远的距离；假节点没给的话就是包围盒的角）。
          const k = Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!);
          const reach = (info.reach ?? Math.hypot(info.max[0] - info.min[0], info.max[2] - info.min[2]) / 2) * k;
          const spot = applyMatrix(matrix, [0, 0, 0]);
          expect(Math.hypot(spot[0] - o.x, spot[2] - o.z) + reach, `${part.node} r=${o.r}`).toBeLessThanOrEqual(o.r + 1e-3);
          if (info.reach === undefined) for (const c of corners) expect(Math.hypot(c[0] - o.x, c[2] - o.z), `${part.node} r=${o.r}`).toBeLessThanOrEqual(o.r + 1e-3);
          expect(Math.min(...corners.map((c) => c[1]))).toBeCloseTo(ground + RUIN_FLOOR - (part.node === 'tower_base_a' ? 0.025 : 0), 4);
          expect(Math.max(...corners.map((c) => c[1]))).toBeLessThanOrEqual(ground + PROP_MAX_HEIGHT + 1e-4);
          // 包围盒的水平中心就在配方给的位置上：把它转回废墟自己的坐标，x 跟着镜像取反。
          const cx = (Math.min(...corners.map((c) => c[0])) + Math.max(...corners.map((c) => c[0]))) / 2 - o.x;
          const cz = (Math.min(...corners.map((c) => c[2])) + Math.max(...corners.map((c) => c[2]))) / 2 - o.z;
          const center = applyMatrix(matrix, [0, 0, 0]);
          const lx = (center[0] - o.x) * Math.cos(yaw) - (center[2] - o.z) * Math.sin(yaw), lz = (center[0] - o.x) * Math.sin(yaw) + (center[2] - o.z) * Math.cos(yaw);
          expect([lx / o.r, lz / o.r]).toEqual([expect.closeTo(part.at[0] * dir, 4), expect.closeTo(part.at[1], 4)]);
          // 假节点的原点在底部中心、方盒子转过以后包围盒中心不变，所以两种算法得到同一个点。
          expect(Math.hypot(cx - (center[0] - o.x), cz - (center[2] - o.z))).toBeLessThan(1e-3);
          expect(ruinPartSpot(o, part)).toMatchObject({ x: expect.closeTo(center[0], 4), z: expect.closeTo(center[2], 4) });
        }
      }
    }
    // 两种朝向都出现过。
    expect(Math.min(mirrored, straight)).toBeGreaterThan(5);
  });

  it('只有塔基埋进地基一点点（它的裙边和地基顶面同高，会闪）；别的部件都没写 sink', () => {
    const parts = RUIN_RECIPES.flatMap((recipe) => recipe.groups.flatMap((group) => group.parts));
    expect(parts.filter((part) => part.sink !== undefined).map((part) => [part.node, part.sink])).toEqual([['tower_base_a', 0.025]]);
  });

  it('塔基式自己的断柱、整柱和两堆碎石都摆在塔的圆外面（照抄残垣式的位置时，两根柱子和一堆碎石的中心在塔里头）', () => {
    // 塔的占地是一整个圆：规格直径 5 米，半径 4 米的废墟上半径 2.5 米。碎石堆可以靠着塔脚，但中心要在圆外。
    const o: Obstacle = { kind: 'ruin', x: 80, z: 20, r: 4, variant: 0.3 };
    const partsOf = (recipe: typeof TOWER) => recipe.groups.flatMap((group) => group.parts);
    const tower = ruinPartSpot(o, partsOf(TOWER).find((part) => part.node === 'tower_base_a')!);
    const inside = (part: RuinPart) => {
      const spot = ruinPartSpot(o, part);
      return Math.hypot(spot.x - tower.x, spot.z - tower.z) < 2.5;
    };
    const loose = (recipe: typeof TOWER) => partsOf(recipe).filter((part) => /^(pillar|rubble)_/.test(part.node));
    expect(loose(TOWER).map((part) => [part.node, inside(part)])).toEqual([['pillar_broken_a', false], ['pillar_whole_a', false], ['rubble_a', false], ['rubble_b', false]]);
    expect(loose(REMNANT).filter(inside).map((part) => part.node)).toEqual(expect.arrayContaining(['pillar_broken_a', 'pillar_whole_a', 'rubble_b']));
    // 顶替的段落和“必需”没变。
    expect(TOWER.groups.map((group) => [group.replaces, group.parts.filter((part) => part.required).map((part) => part.node)])).toEqual([
      [['wall', 'corner', 'arch'], ['tower_base_a']],
      [['pillar'], ['pillar_broken_a']],
      [['rubble'], []],
      [['banner'], ['banner_a']],
    ]);
  });

  it('大小：按规格大小（半径 ÷ 4）；拱门、整柱被限高（5 − 地基 0.28）压住；碎石堆按占地对齐；转角镜像时多转 90°', () => {
    const at = (r: number, x = 80): Obstacle => ({ kind: 'ruin', x, z: 20, r, variant: 0.3 });
    const scaleOf = (o: Obstacle, node: string): number => {
      const part = REMNANT.groups.flatMap((g) => g.parts).find((p) => p.node === node)!;
      const fit = fitRuinPart(o, part, context());
      if (fit === null || fit === 'missing' || !fit.ok) throw new Error(`${node} 没摆上`);
      return fit.value.scale;
    };
    // 断墙（高 3.2）：半径 3 → 0.75 倍，半径 5 → 1.25 倍。
    expect(scaleOf(at(3), 'wall_straight_a')).toBeCloseTo(0.75, 6);
    expect(scaleOf(at(5), 'wall_straight_a')).toBeCloseTo(1.25, 6);
    // 拱门（高 5）：半径 3 时 0.75 倍（3.75 米）；半径 4 起被限高压在 4.72 ÷ 5。
    expect(scaleOf(at(3), 'arch_a')).toBeCloseTo(0.75, 6);
    expect(scaleOf(at(4), 'arch_a')).toBeCloseTo((PROP_MAX_HEIGHT - RUIN_FLOOR) / 5, 6);
    expect(scaleOf(at(5), 'arch_a')).toBeCloseTo((PROP_MAX_HEIGHT - RUIN_FLOOR) / 5, 6);
    // 碎石堆：占地 = 碰撞半径的 13%，和它自己做多大无关。
    const rubble = REMNANT.groups.flatMap((g) => g.parts).find((p) => p.node === 'rubble_a')!;
    for (const info of [SPEC_KITS['env.ruins_kit|rubble_a']!, boxNode(0.8, 0.3, 0.8, 0.4)]) {
      const fit = fitRuinPart(at(4), rubble, context({ replace: { 'env.ruins_kit|rubble_a': info } }));
      expect(fit !== null && fit !== 'missing' && fit.ok && fit.value.footprint).toBeCloseTo(0.13 * 4, 6);
    }
    // 转角：不镜像时转 0°，镜像时 -0° + 90°（两条臂从“朝 -X 和 +Z”变成“朝 +X 和 +Z”）。
    const corner = REMNANT.groups.flatMap((g) => g.parts).find((p) => p.node === 'wall_corner_a')!;
    const obstacles = generateMap(SEEDS[0]!).obstacles.filter((o) => o.kind === 'ruin');
    const plus = obstacles.find((o) => ruinFrame(o).dir > 0)!, minus = obstacles.find((o) => ruinFrame(o).dir < 0)!;
    expect(ruinPartSpot(plus, corner).yaw - ruinFrame(plus).yaw).toBeCloseTo(0, 9);
    expect(ruinPartSpot(minus, corner).yaw - ruinFrame(minus).yaw).toBeCloseTo(Math.PI / 2, 9);
  });

  it('文件里缺 arch_a：只有残垣式废墟的“石拱”那一段退回占位；其余部件的矩阵跟全到货时逐个相同（不重选配方）', () => {
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const full = planRuins(obstacles, context());
      const partial = planRuins(obstacles, context({ without: ['arch_a'] }));
      let lost = 0;
      obstacles.forEach((o, index) => {
        if (o.kind !== 'ruin') return;
        if (pickRuinRecipe(o) === REMNANT) {
          lost += 1;
          expect(partial.masks[index]).toBe(RUIN_ALL_SECTIONS & ~bits('arch'));
        } else expect(partial.masks[index]).toBe(RUIN_ALL_SECTIONS);
      });
      expect(lost).toBeGreaterThan(0);
      expect(partial.batches.some((b) => b.node === 'arch_a')).toBe(false);
      expect(partial.reports.find((r) => r.node === 'arch_a')).toMatchObject({ placed: 0, missing: lost });
      for (const batch of full.batches.filter((b) => b.node !== 'arch_a')) {
        expect([...partial.batches.find((b) => b.node === batch.node)!.transforms], batch.node).toEqual([...batch.transforms]);
      }
    }
  });

  it('一组里必需的部件用不了，整组退回占位（别的组不受影响）；不必需的部件用不了，只是少摆一件', () => {
    const obstacles = generateMap(SEEDS[0]!).obstacles;
    const ruins = obstacles.map((o, index) => ({ o, index })).filter(({ o }) => o.kind === 'ruin');
    const towers = ruins.filter(({ o }) => pickRuinRecipe(o) === TOWER);
    expect(towers.length).toBeGreaterThan(0);
    // 缺必需的断柱：断柱那一组不用——连本来摆得上的整柱也不摆。
    const noStump = planRuins(obstacles, context({ without: ['pillar_broken_a'] }));
    for (const { index } of ruins) expect(noStump.masks[index]).toBe(RUIN_ALL_SECTIONS & ~bits('pillar'));
    expect(noStump.batches.some((b) => b.node === 'pillar_whole_a' || b.node === 'pillar_broken_a')).toBe(false);
    // 缺不必需的整柱 / 火盆 / 一种碎石堆：那一组照用，只是少一件。
    const fewer = planRuins(obstacles, context({ without: ['pillar_whole_a', 'brazier_a', 'rubble_b'] }));
    for (const { index } of ruins) expect(fewer.masks[index]).toBe(RUIN_ALL_SECTIONS);
    expect(fewer.batches.map((b) => b.node)).toEqual(['rubble_a', 'wall_straight_a', 'wall_corner_a', 'arch_a', 'tower_base_a', 'pillar_broken_a', 'banner_a']);
    // 两种碎石堆都缺：碎石那一组一件都没摆成，也算没用上。
    const noRubble = planRuins(obstacles, context({ without: ['rubble_a', 'rubble_b'] }));
    for (const { index } of ruins) expect(noRubble.masks[index]).toBe(RUIN_ALL_SECTIONS & ~bits('rubble'));
    // 缺塔基：塔基式废墟的“断墙 + 转角 + 石拱”三段一起退回占位（火盆也不摆）；残垣式不受影响。
    const noTower = planRuins(obstacles, context({ without: ['tower_base_a'] }));
    for (const { o, index } of ruins) expect(noTower.masks[index]).toBe(pickRuinRecipe(o) === TOWER ? RUIN_ALL_SECTIONS & ~bits('wall', 'corner', 'arch') : RUIN_ALL_SECTIONS);
    expect(noTower.batches.some((b) => b.node === 'brazier_a')).toBe(false);
  });

  it('部件做得太高 / 太大：压到六成还不行的，那一组退回占位，账上记着原因', () => {
    const obstacles = generateMap(SEEDS[0]!).obstacles;
    const remnants = obstacles.map((o, index) => ({ o, index })).filter(({ o }) => pickRuinRecipe(o) === REMNANT);
    // 9 米高的断墙：限高 4.72 米 = 0.52 倍，半径 3.5 米以上的废墟（规格大小 ≥ 0.875 倍，六成是 0.525）放不下。
    const tall = planRuins(obstacles, context({ replace: { 'env.ruins_kit|wall_straight_a': boxNode(4, 9, 0.6) } }));
    const tooTall = remnants.filter(({ o }) => (PROP_MAX_HEIGHT - RUIN_FLOOR) / 9 < (o.r / 4) * 0.6);
    expect(tooTall.length).toBeGreaterThan(0);
    for (const { o, index } of remnants) expect((tall.masks[index]! & bits('wall')) !== 0, `r=${o.r}`).toBe(!tooTall.some((t) => t.index === index));
    expect(tall.reports.find((r) => r.node === 'wall_straight_a')).toMatchObject({ tooTall: tooTall.length, noRoom: 0 });
    // 12 米长的断墙：外接圆半径 6 米，哪处废墟都放不进。
    const long = planRuins(obstacles, context({ replace: { 'env.ruins_kit|wall_straight_a': boxNode(12, 3, 0.6) } }));
    for (const { index } of remnants) expect(long.masks[index]! & bits('wall')).toBe(0);
    expect(long.reports.find((r) => r.node === 'wall_straight_a')).toMatchObject({ placed: 0, noRoom: remnants.length });
    // 稍大一点（5.6 米长）：缩一缩放得进，照样用。
    const snug = planRuins(obstacles, context({ replace: { 'env.ruins_kit|wall_straight_a': boxNode(5.6, 3, 0.6) } }));
    for (const { index } of remnants) expect(snug.masks[index]! & bits('wall')).toBe(bits('wall'));
  });

  it('fitPart 本身：想要的大小 → 限高 → 进圆；原点不在正中的部件按包围盒中心摆', () => {
    const def = envNodeDef('env.ruins_kit', 'brazier_a')!;
    // 顶点整体偏了 (5, 0, 2) 的火盆：包围盒中心在 (5, 2)。
    const info = { min: [4.55, 0, 1.55], max: [5.45, 1, 2.45], rs: [1, 0, 0, 0, 1, 0, 0, 0, 1] } as const;
    const fit = fitPart({ def, info, cx: 0, cz: 0, radius: 4, x: 1, z: -2, yaw: 0.7, scale: 1, minShrink: 0.6, base: 3, maxHeight: 4.72 });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    const corners = boxCorners(info).map((p) => applyMatrix(fit.value.matrix, p));
    expect((Math.min(...corners.map((c) => c[0])) + Math.max(...corners.map((c) => c[0]))) / 2).toBeCloseTo(1, 6);
    expect((Math.min(...corners.map((c) => c[2])) + Math.max(...corners.map((c) => c[2]))) / 2).toBeCloseTo(-2, 6);
    expect(Math.min(...corners.map((c) => c[1]))).toBeCloseTo(3, 9);
    expect([fit.value.scale, fit.value.bottom, fit.value.top]).toEqual([1, 3, 4]);
    // 离圆边太近：缩小到正好贴着圆；再近就放不进。
    const near = fitPart({ def, info, cx: 0, cz: 0, radius: 4, x: 3.5, z: 0, yaw: 0, scale: 1, minShrink: 0.6, base: 0, maxHeight: 4.72 });
    expect(near.ok && near.value.footprint).toBeCloseTo(0.5, 9);
    expect(fitPart({ def, info, cx: 0, cz: 0, radius: 4, x: 3.9, z: 0, yaw: 0, scale: 1, minShrink: 0.6, base: 0, maxHeight: 4.72 })).toEqual({ ok: false, reason: 'no-room' });
    expect(fitPart({ def, info, cx: 0, cz: 0, radius: 4, x: 0, z: 0, yaw: 0, scale: 1, minShrink: 0.6, base: 0, maxHeight: 0.5 })).toEqual({ ok: false, reason: 'too-tall' });
    expect(fitPart({ def, info, cx: 0, cz: 0, radius: 4, x: 0, z: 0, yaw: 0, scale: 0, minShrink: 0.6, base: 0, maxHeight: 4 })).toEqual({ ok: false, reason: 'degenerate' });
  });
});

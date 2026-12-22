/**
 * 小件的规划（env-plan-decor.ts）和地面装饰拆成“规划 / 绘制”两步（ground-decor.ts），用真实地图 + 按“不到 1 米的小东西”造的假套件：
 * 外环的灌木换成灌木 / 蕨、外环的蘑菇换成蘑菇簇，一处换一处；别的装饰一件不动；缺节点、太高的那几处继续用占位。
 */
import { describe, expect, it } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import { checkInstanceTransforms } from '../env-fit.ts';
import { decorSize, pickDecorRule, planDecorProps } from '../env-plan-decor.ts';
import { NO_KITS, type PlanContext } from '../env-plan-obstacles.ts';
import { DECOR_MAX_HEIGHT, DECOR_RULES } from '../env-rules.ts';
import { buildDecorKits, DECOR_GRID, drawDecor, planDecor, type DecorItem } from '../ground-decor.ts';
import { createHeightField, groundRing } from '../terrain-mesh.ts';
import { applyMatrix, boxCorners, boxNode, SPEC_KITS, specLookup } from './env-fixtures.ts';
import { kitFingerprint } from './scenery-golden-scenes.ts';

const field = createHeightField();
const context = (options?: Parameters<typeof specLookup>[0]): PlanContext => ({ lookup: specLookup(options), sample: field.sample, ring: groundRing });
const SEED = 20261214;
const obstacles = generateMap(SEED).obstacles;
const items = planDecor(field, obstacles);
/** 会被小件规则认领的那两类：外环的灌木和蘑菇。 */
const replaceable = (item: DecorItem): boolean => item.ring === 0 && (item.kind === 'bush' || item.kind === 'mushrooms');

describe('地面装饰拆成“规划”和“绘制”两步', () => {
  it('规划 + 绘制 = 原来的 buildDecorKits（逐顶点相同）；同一张地图每次规划结果一样', () => {
    const direct = buildDecorKits(field, obstacles);
    const split = drawDecor(field, items);
    expect(split.map(kitFingerprint)).toEqual(direct.map(kitFingerprint));
    expect(split).toHaveLength(DECOR_GRID * DECOR_GRID);
    expect(planDecor(field, obstacles)).toEqual(items);
    // 一万多件；外环的灌木约 700 丛、蘑菇约 450 簇（调查里实跑 4 个种子是 670～720 / 442～496）。
    expect(items.length).toBeGreaterThan(10000);
    expect(items.filter((i) => i.kind === 'bush' && i.ring === 0).length).toBeGreaterThan(600);
    expect(items.filter((i) => i.kind === 'mushrooms' && i.ring === 0).length).toBeGreaterThan(400);
    for (const item of items) {
      expect(item.cell).toBeGreaterThanOrEqual(0);
      expect(item.cell).toBeLessThan(DECOR_GRID * DECOR_GRID);
      // 王座场地上什么都不放。
      expect(item.ring).not.toBe(3);
    }
  });

  it('按接管表少画：被认领的那几件不画，其余的顶点和顺序都不变（= 只画剩下那些件）', () => {
    const claims = new Uint8Array(items.length);
    items.forEach((item, i) => {
      if (replaceable(item)) claims[i] = 1;
    });
    const skipped = drawDecor(field, items, claims);
    const rest = drawDecor(field, items.filter((item) => !replaceable(item)));
    expect(skipped.map(kitFingerprint)).toEqual(rest.map(kitFingerprint));
    // 少掉的三角形正好是那些灌木和蘑菇的。
    const total = (kits: readonly { triangleCount: number }[]) => kits.reduce((n, kit) => n + kit.triangleCount, 0);
    expect(total(drawDecor(field, items)) - total(skipped)).toBe(total(drawDecor(field, items.filter(replaceable))));
    // 全是 0 的接管表 = 不传。
    expect(drawDecor(field, items, new Uint8Array(items.length)).map(kitFingerprint)).toEqual(drawDecor(field, items).map(kitFingerprint));
  });
});

describe('小件换成套件节点的规划', () => {
  it('古林套件没到货：没有批次，接管表是 null（装饰块不用重画）', () => {
    const plan = planDecorProps(items, { lookup: NO_KITS, sample: field.sample, ring: groundRing });
    expect(plan.batches).toEqual([]);
    expect(plan.claims).toBeNull();
    expect(plan.reports.reduce((n, r) => n + r.missing, 0)).toBe(items.filter(replaceable).length);
  });

  it('古林套件到货：外环的灌木和蘑菇一处换一处，别的装饰（别的环带的灌木、草丛、花、碎石、色斑、小路）一件不动；小件不投影子', () => {
    const plan = planDecorProps(items, context());
    const claims = plan.claims!;
    items.forEach((item, i) => expect(claims[i], `${item.kind} ring ${item.ring}`).toBe(replaceable(item) ? 1 : 0));
    expect(plan.batches.map((b) => b.node)).toEqual(['bush_a', 'fern_a', 'fern_b', 'mushrooms_a']);
    for (const batch of plan.batches) {
      expect(batch.slot).toBe('env.forest_kit');
      expect(batch.castShadow).toBe(false);
      expect(checkInstanceTransforms(batch.transforms)).toBeNull();
    }
    const countOf = (node: string) => plan.batches.find((b) => b.node === node)!.transforms.length / 16;
    expect(countOf('bush_a') + countOf('fern_a') + countOf('fern_b')).toBe(items.filter((i) => i.kind === 'bush' && i.ring === 0).length);
    expect(countOf('mushrooms_a')).toBe(items.filter((i) => i.kind === 'mushrooms' && i.ring === 0).length);
    // 三款灌木大致均匀。
    const kinds = ['bush_a', 'fern_a', 'fern_b'].map(countOf);
    expect(Math.min(...kinds)).toBeGreaterThan(Math.max(...kinds) / 2);
    expect(plan.reports.every((r) => r.missing + r.tooTall + r.badOrigin + r.degenerate === 0)).toBe(true);
    // 同样的输入结果一样。
    expect(planDecorProps(items, context()).batches.map((b) => [...b.transforms])).toEqual(plan.batches.map((b) => [...b.transforms]));
  });

  it('每一处：摆在占位那一件的位置上，大小跟着占位那一件的大小，不到 1 米高，最低点埋进土里一点点', () => {
    const plan = planDecorProps(items, context());
    const cursor = new Map<string, number>();
    let checked = 0;
    items.forEach((item) => {
      const rule = pickDecorRule(item);
      if (rule === null) return;
      expect(replaceable(item)).toBe(true);
      const batch = plan.batches.find((b) => b.node === rule.node)!;
      const at = cursor.get(rule.node) ?? 0;
      cursor.set(rule.node, at + 1);
      const m = [...batch.transforms.subarray(at * 16, at * 16 + 16)];
      const info = SPEC_KITS[`env.forest_kit|${rule.node}`]!;
      const corners = boxCorners(info).map((p) => applyMatrix(m, p));
      const [x, , z] = applyMatrix(m, [0, 0, 0]);
      expect([x, z]).toEqual([expect.closeTo(item.x, 3), expect.closeTo(item.z, 3)]);
      const ground = field.sample(item.x, item.z);
      const low = Math.min(...corners.map((c) => c[1])), high = Math.max(...corners.map((c) => c[1]));
      expect(high - low).toBeLessThanOrEqual(DECOR_MAX_HEIGHT + 1e-6);
      // 落在脚下几个点里最低的那个再往下 3 厘米：不会漂在地面上，也不会埋得太深。
      expect(low).toBeLessThanOrEqual(ground - 0.03 + 1e-6);
      expect(low).toBeGreaterThan(ground - 0.4);
      // 占地 = 规则给的大小 × 占位那一件的大小（没被 1 米限高压到时）。
      const k = Math.hypot(m[4]!, m[5]!, m[6]!);
      const reach = Math.hypot(info.max[0] - info.min[0], info.max[2] - info.min[2]) / 2;
      const wanted = (rule.size * decorSize(item)) / reach;
      expect(k).toBeCloseTo(Math.min(wanted, DECOR_MAX_HEIGHT / info.max[1]), 5);
      checked += 1;
    });
    expect(checked).toBe(items.filter(replaceable).length);
    for (const batch of plan.batches) expect(cursor.get(batch.node)).toBe(batch.transforms.length / 16);
  });

  it('文件里缺 fern_b：只有选中它的那些灌木继续用占位；其余每一处的款式和矩阵跟全到货时相同（不重抽）', () => {
    const full = planDecorProps(items, context());
    const partial = planDecorProps(items, context({ without: ['fern_b'] }));
    let lost = 0;
    items.forEach((item, i) => {
      const rule = pickDecorRule(item);
      if (rule?.node === 'fern_b') {
        lost += 1;
        expect(partial.claims![i]).toBe(0);
      } else expect(partial.claims![i]).toBe(full.claims![i]);
    });
    expect(lost).toBeGreaterThan(100);
    expect(partial.batches.map((b) => b.node)).toEqual(['bush_a', 'fern_a', 'mushrooms_a']);
    expect(partial.reports.find((r) => r.node === 'fern_b')).toMatchObject({ placed: 0, missing: lost });
    for (const batch of partial.batches) expect([...batch.transforms]).toEqual([...full.batches.find((b) => b.node === batch.node)!.transforms]);
  });

  it('做得太高的小件：压到 1 米以内，照样用；压完以后小得不到一半的，那一处继续用占位', () => {
    // 1.4 米高、1 米宽的蕨：压到 1 米（0.71 倍）以后占地还有 0.5 米，够用。
    const tallish = planDecorProps(items, context({ replace: { 'env.forest_kit|fern_a': boxNode(1, 1.4, 1) } }));
    const fern = tallish.batches.find((b) => b.node === 'fern_a')!;
    expect(tallish.reports.find((r) => r.node === 'fern_a')).toMatchObject({ tooTall: 0 });
    for (let i = 0; i < fern.transforms.length; i += 16) expect(Math.hypot(fern.transforms[i + 4]!, fern.transforms[i + 5]!, fern.transforms[i + 6]!) * 1.4).toBeLessThanOrEqual(DECOR_MAX_HEIGHT + 1e-6);
    // 3 米高、0.4 米宽的“蕨”：压到 1 米以后只剩一丁点，全部退回占位。
    const spike = planDecorProps(items, context({ replace: { 'env.forest_kit|fern_a': boxNode(0.4, 3, 0.4) } }));
    const picked = items.filter((item) => pickDecorRule(item)?.node === 'fern_a').length;
    expect(spike.batches.some((b) => b.node === 'fern_a')).toBe(false);
    expect(spike.reports.find((r) => r.node === 'fern_a')).toMatchObject({ placed: 0, tooTall: picked });
    items.forEach((item, i) => {
      if (pickDecorRule(item)?.node === 'fern_a') expect(spike.claims![i]).toBe(0);
    });
  });

  it('关着的规则不起作用：原野的高草节点是关的，就算文件里有它，中环的草丛也不换；沿路摆的那几条没有占位可换', () => {
    const lookup = specLookup({ replace: { 'env.plains_kit|tallgrass_a': boxNode(0.6, 0.8, 0.6), 'env.plains_kit|tallgrass_b': boxNode(0.6, 0.8, 0.6), 'env.forest_kit|log_a': boxNode(2.4, 0.5, 0.6) } });
    const plan = planDecorProps(items, { lookup, sample: field.sample, ring: groundRing });
    expect(plan.batches.map((b) => b.node)).toEqual(['bush_a', 'fern_a', 'fern_b', 'mushrooms_a']);
    for (const item of items.filter((i) => i.kind === 'tuft')) expect(pickDecorRule(item)).toBeNull();
    // 现在生效的规则只有外环的灌木（3 款）和蘑菇（1 款）。
    expect(new Set(items.map((item) => pickDecorRule(item)?.node)).size).toBe(5);
    expect(DECOR_RULES.filter((rule) => rule.replaces === 'path-side')).toHaveLength(4);
  });
});

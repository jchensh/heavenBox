/**
 * 掷装备：主属性浮动、词条条数 / 种类 / 数值范围、评分、uid、确定性。
 */
import { describe, expect, it } from 'vitest';
import {
  AFFIX_KINDS,
  AFFIX_RARITY_SCALE,
  AFFIXES,
  DISMANTLE_EXP,
  GEAR_TABLE,
  ITEM_MAIN_VARIANCE,
  POWER_WEIGHTS,
  RARITY_AFFIX_COUNT,
  RARITY_COLORS,
  RARITY_COUNT,
  RARITY_NAMES,
  SLOTS,
} from '../config.ts';
import { computePower, computeStats } from '../gear.ts';
import { baseItem, itemScore, rollItem } from '../items.ts';
import { createMatch } from '../match.ts';
import type { MainStats, Rarity, Slot } from '../types.ts';

const MAIN_KEYS = ['maxHp', 'atk', 'def', 'speed'] as const;
function center(slot: Slot, rarity: number, key: keyof MainStats): number {
  const row = GEAR_TABLE[slot] as Partial<Record<keyof MainStats, readonly number[]>>;
  return row[key]?.[rarity] ?? 0;
}

describe('配置自洽', () => {
  it('8 档品质：名字、颜色、词条数、词条倍数、分解余烬都是 8 项，越高档越多', () => {
    expect(RARITY_COUNT).toBe(8);
    for (const list of [RARITY_NAMES, RARITY_COLORS, RARITY_AFFIX_COUNT, AFFIX_RARITY_SCALE, DISMANTLE_EXP]) expect(list.length).toBe(8);
    expect(RARITY_AFFIX_COUNT[0]).toBe(0);
    expect(RARITY_AFFIX_COUNT[7]).toBeGreaterThanOrEqual(3);
    expect(RARITY_AFFIX_COUNT[7]).toBeLessThanOrEqual(4);
    for (let r = 1; r < 8; r++) {
      expect(RARITY_AFFIX_COUNT[r]!).toBeGreaterThanOrEqual(RARITY_AFFIX_COUNT[r - 1]!);
      expect(DISMANTLE_EXP[r]!).toBeGreaterThan(DISMANTLE_EXP[r - 1]!);
      for (const slot of SLOTS) for (const key of MAIN_KEYS) expect(center(slot, r, key)).toBeGreaterThanOrEqual(center(slot, r - 1, key));
    }
  });

  it('单条词条最大也不超过个人上限；四件都出同一种最大词条才可能碰到上限', () => {
    for (const kind of AFFIX_KINDS) {
      const cfg = AFFIXES[kind];
      expect(cfg.rollMin).toBeGreaterThan(0);
      expect(cfg.rollMax).toBeGreaterThan(cfg.rollMin);
      const biggest = cfg.rollMax * AFFIX_RARITY_SCALE[7];
      expect(biggest).toBeLessThan(cfg.cap);
      expect(biggest * 4).toBeLessThanOrEqual(cfg.cap * 1.2);
    }
  });
});

describe('标准件和评分', () => {
  it('baseItem：主属性取中心值、没有词条、不消耗随机数', () => {
    const item = baseItem('armor', 5, 42);
    expect(item).toMatchObject({ uid: 42, slot: 'armor', rarity: 5, affixes: [] });
    expect(item.main).toEqual({ maxHp: GEAR_TABLE.armor.maxHp[5], atk: 0, def: GEAR_TABLE.armor.def[5], speed: 0 });
    expect(baseItem('boots', 2).uid).toBe(0);
  });

  it('评分 = 这件装备单独穿上时多出来的战力', () => {
    const state = createMatch({ seed: 5, humanCount: 0 });
    for (let i = 0; i < 400; i++) {
      const item = rollItem(state, SLOTS[i % 4]!, (i % 8) as Rarity);
      expect(item.score).toBe(itemScore(item.main, item.affixes));
      const gear: [null, null, null, null] = [null, null, null, null];
      (gear as unknown[])[i % 4] = item;
      // 两边各自四舍五入，最多差 1。
      expect(Math.abs(computePower(computeStats(gear, 0)) - 300 - item.score)).toBeLessThanOrEqual(1);
    }
    expect(itemScore({ maxHp: 500, atk: 10, def: 5, speed: 1 }, [{ kind: 'lifesteal', value: 0.02 }])).toBe(
      Math.round(10 * 2 + 5 * 2 + 500 / 5 + 50 + 0.02 * POWER_WEIGHTS.lifesteal),
    );
  });
});

describe('rollItem', () => {
  it('uid 从 1 开始逐件加 1；同样的种子掷出一模一样的装备', () => {
    const a = createMatch({ seed: 77, humanCount: 0 });
    const b = createMatch({ seed: 77, humanCount: 0 });
    expect(a.nextItemUid).toBe(1);
    for (let i = 0; i < 50; i++) {
      const ia = rollItem(a, SLOTS[i % 4]!, (i % 8) as Rarity);
      const ib = rollItem(b, SLOTS[i % 4]!, (i % 8) as Rarity);
      expect(ia.uid).toBe(i + 1);
      expect(ia).toEqual(ib);
    }
    expect(a.nextItemUid).toBe(51);
    expect(a.rngState).toBe(b.rngState);
  });

  it('主属性在中心值 ±12% 以内，只有这个部位该有的项不为 0；同品质的两件确实有好有坏', () => {
    const state = createMatch({ seed: 9, humanCount: 0 });
    for (const slot of SLOTS) {
      for (let r = 0; r < RARITY_COUNT; r++) {
        const seen = new Set<number>();
        for (let i = 0; i < 300; i++) {
          const item = rollItem(state, slot, r as Rarity);
          expect(item.slot).toBe(slot);
          expect(item.rarity).toBe(r);
          for (const key of MAIN_KEYS) {
            const c = center(slot, r, key);
            const v = item.main[key];
            if (c === 0) {
              expect(v).toBe(0);
              continue;
            }
            // 取整带来的误差：攻防血 ±0.5，移速 ±0.005。
            const slack = key === 'speed' ? 0.0051 : 0.51;
            expect(v).toBeGreaterThanOrEqual(c * (1 - ITEM_MAIN_VARIANCE) - slack);
            expect(v).toBeLessThanOrEqual(c * (1 + ITEM_MAIN_VARIANCE) + slack);
            if (key !== 'speed') expect(Number.isInteger(v)).toBe(true);
          }
          seen.add(item.score);
        }
        expect(seen.size).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it('相邻两档的攻击 / 防御 / 生命不重叠：高一档最差的也比低一档最好的强', () => {
    for (const slot of SLOTS) {
      for (const key of ['maxHp', 'atk', 'def'] as const) {
        for (let r = 1; r < RARITY_COUNT; r++) {
          const lo = center(slot, r, key);
          const prev = center(slot, r - 1, key);
          if (lo === 0) continue;
          expect(lo * (1 - ITEM_MAIN_VARIANCE)).toBeGreaterThan(prev * (1 + ITEM_MAIN_VARIANCE));
        }
      }
    }
  });

  it('词条：条数按品质、种类不重复、数值 = 基础范围 × 品质倍数（四舍五入到 0.1%）', () => {
    const state = createMatch({ seed: 21, humanCount: 0 });
    for (let r = 0; r < RARITY_COUNT; r++) {
      const kindCounts: Record<string, number> = {};
      const n = 1200;
      for (let i = 0; i < n; i++) {
        const item = rollItem(state, SLOTS[i % 4]!, r as Rarity);
        expect(item.affixes.length).toBe(RARITY_AFFIX_COUNT[r]);
        expect(new Set(item.affixes.map((a) => a.kind)).size).toBe(item.affixes.length);
        for (const a of item.affixes) {
          const cfg = AFFIXES[a.kind];
          const scale = AFFIX_RARITY_SCALE[r]!;
          expect(a.value).toBeGreaterThanOrEqual(cfg.rollMin * scale - 0.00051);
          expect(a.value).toBeLessThanOrEqual(cfg.rollMax * scale + 0.00051);
          expect(Math.abs(a.value * 1000 - Math.round(a.value * 1000))).toBeLessThan(1e-6);
          kindCounts[a.kind] = (kindCounts[a.kind] ?? 0) + 1;
        }
      }
      // 六种词条一样常见：每种占 1/6 左右。
      const total = n * RARITY_AFFIX_COUNT[r]!;
      if (total > 0) {
        for (const kind of AFFIX_KINDS) {
          const share = (kindCounts[kind] ?? 0) / total;
          expect(share, `品质 ${r} ${kind}`).toBeGreaterThan(1 / 6 - 0.04);
          expect(share, `品质 ${r} ${kind}`).toBeLessThan(1 / 6 + 0.04);
        }
      }
    }
  });

  it('粗铁 / 翠铜没有词条；烬冠一件就有 4 条', () => {
    const state = createMatch({ seed: 2, humanCount: 0 });
    expect(rollItem(state, 'weapon', 0).affixes).toEqual([]);
    expect(rollItem(state, 'weapon', 1).affixes).toEqual([]);
    expect(rollItem(state, 'weapon', 7).affixes.length).toBe(4);
  });
});

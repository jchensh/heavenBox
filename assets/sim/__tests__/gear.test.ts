import { describe, expect, it } from 'vitest';
import { FIGHTER_BASE } from '../config.ts';
import { computePower, computeStats, equipItem, isUpgrade } from '../gear.ts';
import { createMatch } from '../match.ts';

describe('装备与战力', () => {
  it('没装备 = 基础属性，战力 300', () => {
    const s = computeStats([-1, -1, -1, -1]);
    expect(s).toEqual({ maxHp: FIGHTER_BASE.maxHp, atk: FIGHTER_BASE.atk, def: FIGHTER_BASE.def, speed: FIGHTER_BASE.speed });
    // 50×2 + 0×2 + 1000÷5 + 0 = 300
    expect(computePower(s)).toBe(300);
  });

  it('每个部位加对应的属性', () => {
    expect(computeStats([0, -1, -1, -1]).atk).toBe(70);
    expect(computeStats([-1, 1, -1, -1]).maxHp).toBe(1450);
    const armor = computeStats([-1, -1, 2, -1]);
    expect(armor.def).toBe(45);
    expect(armor.maxHp).toBe(1350);
    const boots = computeStats([-1, -1, -1, 3]);
    expect(boots.speed).toBeCloseTo(8.3);
    expect(boots.maxHp).toBe(1550);
  });

  it('全紫：攻 180 防 70 血 3400 速 8.3，战力 1245', () => {
    const s = computeStats([3, 3, 3, 3]);
    expect(s.atk).toBe(180);
    expect(s.def).toBe(70);
    expect(s.maxHp).toBe(3400);
    expect(s.speed).toBeCloseTo(8.3);
    // 180×2 + 70×2 + 3400÷5 + 1.3×50 = 360 + 140 + 680 + 65
    expect(computePower(s)).toBe(1245);
  });

  it('品质越高战力越高', () => {
    let last = computePower(computeStats([-1, -1, -1, -1]));
    for (const r of [0, 1, 2, 3] as const) {
      const p = computePower(computeStats([r, r, r, r]));
      expect(p).toBeGreaterThan(last);
      last = p;
    }
  });

  it('只有严格更高的品质才算更好', () => {
    expect(isUpgrade([-1, -1, -1, -1], { slot: 'weapon', rarity: 0 })).toBe(true);
    expect(isUpgrade([1, -1, -1, -1], { slot: 'weapon', rarity: 1 })).toBe(false);
    expect(isUpgrade([1, -1, -1, -1], { slot: 'weapon', rarity: 0 })).toBe(false);
    expect(isUpgrade([1, -1, -1, -1], { slot: 'weapon', rarity: 2 })).toBe(true);
    expect(isUpgrade([3, -1, -1, -1], { slot: 'boots', rarity: 0 })).toBe(true);
  });

  it('换装会刷新属性和战力，多出来的最大生命同时加到当前生命上', () => {
    const state = createMatch({ seed: 1, humanCount: 8 });
    const f = state.fighters[0]!;
    f.hp = 600;
    const replaced = equipItem(f, { slot: 'helmet', rarity: 1 });
    expect(replaced).toBe(-1);
    expect(f.stats.maxHp).toBe(1450);
    expect(f.hp).toBe(1050);
    expect(f.power).toBe(computePower(f.stats));
    expect(equipItem(f, { slot: 'helmet', rarity: 3 })).toBe(1);
    expect(f.gear).toEqual([-1, 3, -1, -1]);
  });
});

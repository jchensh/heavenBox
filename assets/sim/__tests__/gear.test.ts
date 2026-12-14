/**
 * 装备 + 阶位 → 属性 → 战力：公式、上限、对比预览。
 */
import { describe, expect, it } from 'vitest';
import { AFFIX_KINDS, AFFIXES, DISMANTLE_EXP, FIGHTER_BASE, GEAR_TABLE, POWER_WEIGHTS, RARITY_COUNT, REALMS, SLOTS } from '../config.ts';
import { computePower, computeStats, isUpgrade, powerAfterReplace, previewReplace, refreshFighterStats, slotIndex } from '../gear.ts';
import { baseItem } from '../items.ts';
import { createMatch } from '../match.ts';
import type { Gear, Rarity } from '../types.ts';
import { equipBase, equipFullSet, makeItem } from './helpers.ts';

const fullSet = (r: number): Gear => SLOTS.map((s) => baseItem(s, r as Rarity)) as Gear;

describe('属性与战力', () => {
  it('没装备 = 基础属性，六个战斗属性都是 0，战力 300', () => {
    const s = computeStats([null, null, null, null], 0);
    expect(s).toEqual({ ...FIGHTER_BASE, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 });
    expect(computePower(s)).toBe(300);
    expect(slotIndex('weapon')).toBe(0);
    expect(slotIndex('boots')).toBe(3);
  });

  it('每个部位加对应的主属性', () => {
    expect(computeStats([baseItem('weapon', 4), null, null, null], 0).atk).toBe(50 + GEAR_TABLE.weapon.atk[4]);
    expect(computeStats([null, baseItem('helmet', 4), null, null], 0).maxHp).toBe(1000 + GEAR_TABLE.helmet.maxHp[4]);
    const armor = computeStats([null, null, baseItem('armor', 4), null], 0);
    expect(armor.def).toBe(GEAR_TABLE.armor.def[4]);
    expect(armor.maxHp).toBe(1000 + GEAR_TABLE.armor.maxHp[4]);
    const boots = computeStats([null, null, null, baseItem('boots', 4)], 0);
    expect(boots.speed).toBeCloseTo(7 + GEAR_TABLE.boots.speed[4], 5);
    expect(boots.maxHp).toBe(1000 + GEAR_TABLE.boots.maxHp[4]);
  });

  it('打印：四件同品质（无词条、无阶位）的战力，一档比一档高', () => {
    const powers = Array.from({ length: RARITY_COUNT }, (_, r) => computePower(computeStats(fullSet(r), 0)));
    console.log('四件同品质战力（光身 300）：' + powers.join(' / '));
    let prev = 300;
    for (const p of powers) {
      expect(p).toBeGreaterThan(prev);
      prev = p;
    }
  });

  it('阶位加成只乘 攻击 / 防御 / 最大生命，不乘移速和六个战斗属性', () => {
    const gear = fullSet(4);
    gear[0] = makeItem('weapon', 4, [{ kind: 'crit', value: 0.05 }]);
    const base = computeStats(gear, 0);
    for (const cfg of REALMS) {
      const s = computeStats(gear, cfg.level);
      const k = 1 + cfg.statBonusPercent / 100;
      expect(s.atk).toBe(Math.round(base.atk * k));
      expect(s.def).toBe(Math.round(base.def * k));
      expect(s.maxHp).toBe(Math.round(base.maxHp * k));
      expect(s.speed).toBe(base.speed);
      expect(s.crit).toBe(0.05);
    }
    // 阶位越高战力越高，跨大阶位那一下涨得更多。
    const p = REALMS.map((cfg) => computePower(computeStats(gear, cfg.level)));
    for (let i = 1; i < p.length; i++) expect(p[i]!).toBeGreaterThan(p[i - 1]!);
    expect(p[3]! - p[2]!).toBeGreaterThan(p[2]! - p[1]!);
    expect(p[6]! - p[5]!).toBeGreaterThan(p[5]! - p[4]!);
  });

  it('同种词条相加；超过上限按上限算，战力也不再涨', () => {
    for (const kind of AFFIX_KINDS) {
      const cap = AFFIXES[kind].cap;
      const each = Math.round((cap / 3) * 1000) / 1000;
      const gear: Gear = [
        makeItem('weapon', 7, [{ kind, value: each }]),
        makeItem('helmet', 7, [{ kind, value: each }]),
        null,
        null,
      ];
      const two = computeStats(gear, 0);
      expect(two[kind]).toBeCloseTo(each * 2, 6);
      gear[2] = makeItem('armor', 7, [{ kind, value: each }]);
      gear[3] = makeItem('boots', 7, [{ kind, value: each }]);
      const four = computeStats(gear, 0);
      expect(four[kind]).toBe(cap);
      // 再把一件的词条加大：属性和战力都不变。
      const powerAtCap = computePower(four);
      gear[3] = makeItem('boots', 7, [{ kind, value: each * 3 }]);
      expect(computeStats(gear, 0)[kind]).toBe(cap);
      expect(computePower(computeStats(gear, 0))).toBe(powerAtCap);
    }
  });

  it('战力把六个战斗属性都算进去（每项 = 数值 × 权重）', () => {
    const plain = computePower(computeStats([baseItem('weapon', 3), null, null, null], 0));
    for (const kind of AFFIX_KINDS) {
      const withAffix = computePower(computeStats([makeItem('weapon', 3, [{ kind, value: 0.05 }]), null, null, null], 0));
      expect(withAffix - plain).toBe(Math.round(0.05 * POWER_WEIGHTS[kind]));
    }
  });
});

describe('对比预览（previewReplace / isUpgrade）', () => {
  it('空部位：换上就是纯提升，替换没有余烬，分解有', () => {
    const f = createMatch({ seed: 1, humanCount: 1 }).fighters[0]!;
    const item = baseItem('weapon', 2, 7);
    const p = previewReplace(f, item);
    expect(p.equipped).toBeNull();
    expect(p.powerBefore).toBe(f.power);
    expect(p.powerAfter).toBe(300 + item.score);
    expect(p.statsBefore).toEqual(f.stats);
    expect(p.statsAfter.atk).toBe(50 + item.main.atk);
    expect(p.replaceExp).toBe(0);
    expect(p.dismantleExp).toBe(DISMANTLE_EXP[2]);
    expect(isUpgrade(f, item)).toBe(true);
    expect(powerAfterReplace(f, item)).toBe(p.powerAfter);
    // 预览不改任何东西。
    expect(f.gear).toEqual([null, null, null, null]);
    expect(f.power).toBe(300);
  });

  it('同部位已经有装备：预览的是“换掉以后”的属性，替换的余烬 = 旧装备的分解余烬', () => {
    const f = createMatch({ seed: 1, humanCount: 1 }).fighters[0]!;
    const old = equipBase(f, 'helmet', 3);
    const worse = baseItem('helmet', 1);
    const p = previewReplace(f, worse);
    expect(p.equipped).toBe(old);
    expect(p.powerAfter).toBeLessThan(p.powerBefore);
    expect(p.replaceExp).toBe(DISMANTLE_EXP[3]);
    expect(isUpgrade(f, worse)).toBe(false);
    expect(isUpgrade(f, baseItem('helmet', 3))).toBe(false);
    expect(isUpgrade(f, baseItem('helmet', 4))).toBe(true);
  });

  it('高一档不一定更好：属性已经到上限时，带同种词条的高档装备可能不如低档的', () => {
    const f = createMatch({ seed: 1, humanCount: 1 }).fighters[0]!;
    // 三件装备已经把暴击堆到上限。
    f.gear[1] = makeItem('helmet', 4, [{ kind: 'crit', value: 0.2 }]);
    f.gear[2] = makeItem('armor', 4, [{ kind: 'crit', value: 0.2 }]);
    f.gear[3] = makeItem('boots', 4, [{ kind: 'crit', value: 0.2 }]);
    // 手上的武器带吸血；地上的武器品质一样、带暴击（已经溢出，白给）。
    f.gear[0] = makeItem('weapon', 4, [{ kind: 'lifesteal', value: 0.03 }]);
    refreshFighterStats(f);
    expect(f.stats.crit).toBe(AFFIXES.crit.cap);
    const critWeapon = makeItem('weapon', 4, [{ kind: 'crit', value: 0.06 }]);
    expect(critWeapon.score).toBe(f.gear[0]!.score);
    expect(isUpgrade(f, critWeapon)).toBe(false);
  });

  it('换装会刷新属性和战力：多出来的最大生命同时加到当前生命上，变少时截到上限', () => {
    const f = createMatch({ seed: 1, humanCount: 1 }).fighters[0]!;
    f.hp = 400;
    equipBase(f, 'helmet', 4);
    expect(f.stats.maxHp).toBe(1000 + GEAR_TABLE.helmet.maxHp[4]);
    expect(f.hp).toBe(400 + GEAR_TABLE.helmet.maxHp[4]);
    f.hp = f.stats.maxHp;
    f.gear[1] = null;
    refreshFighterStats(f);
    expect(f.hp).toBe(1000);
    equipFullSet(f, 5, 4);
    expect(f.power).toBe(computePower(computeStats(f.gear, 4)));
    expect(f.hp).toBe(f.stats.maxHp);
  });
});

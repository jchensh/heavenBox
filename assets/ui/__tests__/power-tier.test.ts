import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLASS_IDS, FIGHTER_BASE, GEAR_TABLE, POWER_WEIGHTS, RARITY_COUNT, SLOTS } from '../../sim/config.ts';
import { computePower, computeStats } from '../../sim/gear.ts';
import { baseItem } from '../../sim/items.ts';
import type { Gear, Rarity } from '../../sim/types.ts';

/** assets/ui 下所有非测试的源码（原文），用来检查引入边界。 */
const UI_DIR = new URL('../', import.meta.url);
const UI_SOURCES: Record<string, string> = Object.fromEntries(
  readdirSync(UI_DIR).filter((name) => name.endsWith('.ts')).map((name) => [name, readFileSync(new URL(name, UI_DIR), 'utf8')]),
);
import {
  attainablePowerRange, classPowerTierThresholds, derivePowerTierThresholds, fullSetPower, POWER_TIER_NAMES, POWER_TIER_THRESHOLDS, powerTierInfo, tierNextText, tierRarity, tierUpText,
} from '../power-tier.ts';

/** 不借助模拟层，直接按 config 的表手算“全身某档品质”的战力，用来核对门槛确实是从 config 推出来的。 */
function handPower(rarity: number): number {
  const at = (table: readonly number[] | undefined) => (rarity >= 0 ? (table?.[rarity] ?? 0) : 0);
  const atk = FIGHTER_BASE.atk + at(GEAR_TABLE.weapon.atk);
  const def = FIGHTER_BASE.def + at(GEAR_TABLE.armor.def);
  const maxHp = FIGHTER_BASE.maxHp + at(GEAR_TABLE.helmet.maxHp) + at(GEAR_TABLE.armor.maxHp) + at(GEAR_TABLE.boots.maxHp);
  const speedBonus = at(GEAR_TABLE.boots.speed);
  return Math.round(atk * POWER_WEIGHTS.atk + def * POWER_WEIGHTS.def + maxHp / POWER_WEIGHTS.hpDivisor + speedBonus * POWER_WEIGHTS.speedBonus);
}

describe('战力威名：门槛从 config 推出来', () => {
  it('全身同一档品质的战力和按装备表手算的一致', () => {
    for (const r of [-1, 0, 1, 2, 3, 4, 5, 6, 7] as const) expect(fullSetPower(r)).toBe(handPower(r));
  });
  it('和模拟层的战力公式（sim/gear.ts）逐档一致——模拟层改了公式这里会报错', () => {
    expect(fullSetPower(-1)).toBe(computePower(computeStats([null, null, null, null], 0)));
    for (let r = 0; r < RARITY_COUNT; r++) {
      const gear = SLOTS.map((slot) => baseItem(slot, r as Rarity)) as Gear;
      expect(fullSetPower(r as Rarity)).toBe(computePower(computeStats(gear, 0)));
    }
  });
  it('有职业：每个职业的门槛各按自己的光身和各档装备算，也和模拟层逐档一致；光身是新兵、进度从 0 走，一身粗铁正好是老兵', () => {
    for (const id of CLASS_IDS) {
      const real = (rarity: number) => computePower(computeStats(SLOTS.map((slot) => (rarity < 0 ? null : baseItem(slot, rarity as Rarity))) as Gear, 0, id), id);
      for (let r = -1; r < RARITY_COUNT; r++) expect(fullSetPower(r as Rarity, id), `${id} ${r}`).toBe(real(r));
      const t = classPowerTierThresholds(id);
      expect(t, id).toEqual([-1, 0, 2, 4, 6].map(real));
      expect(powerTierInfo(real(-1), t), id).toMatchObject({ name: '新兵', progress: 0 });
      expect(powerTierInfo(real(0) - 1, t).name, id).toBe('新兵');
      expect(powerTierInfo(real(0), t).name, id).toBe('老兵');
    }
    expect(classPowerTierThresholds(undefined)).toEqual(POWER_TIER_THRESHOLDS);
  });
  it('界面代码不引入模拟层的规则模块，只引入数值表和类型', () => {
    const offenders: string[] = [];
    for (const [path, source] of Object.entries(UI_SOURCES)) {
      for (const m of source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'(\.\.\/sim\/[^']+)'/gm)) {
        const typeOnly = m[1] !== undefined;
        if (!typeOnly && m[2] !== '../sim/config.ts') offenders.push(`${path} -> ${m[2]}`);
      }
    }
    expect(Object.keys(UI_SOURCES).length).toBeGreaterThan(5);
    expect(offenders).toEqual([]);
  });
  it('5 个威名：光身 / 一身粗铁 / 一身霜银 / 一身辉金 / 一身星陨，严格递增，都在能达到的范围内', () => {
    const t = derivePowerTierThresholds();
    const { min, max } = attainablePowerRange();
    expect(POWER_TIER_NAMES).toEqual(['新兵', '老兵', '勇将', '英豪', '传奇']);
    expect(t).toHaveLength(POWER_TIER_NAMES.length);
    expect([0, 1, 2, 3, 4].map(tierRarity)).toEqual([-1, 0, 2, 4, 6]);
    expect(t).toEqual([handPower(-1), handPower(0), handPower(2), handPower(4), handPower(6)]);
    for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThan(t[i - 1]!);
    expect(t[0]).toBe(min);
    expect(t.at(-1)!).toBeLessThanOrEqual(max);
    expect(POWER_TIER_THRESHOLDS).toEqual(t);
  });
});

describe('战力威名：查询', () => {
  const t = [300, 460, 640, 900, 1070];
  it('刚开局是新兵，进度 0', () => {
    expect(powerTierInfo(300, t)).toEqual({ index: 0, name: '新兵', nextName: '老兵', nextAt: 460, remaining: 160, progress: 0 });
  });
  it('段内进度按比例；踩到门槛就升段', () => {
    expect(powerTierInfo(380, t)).toMatchObject({ index: 0, progress: 0.5, remaining: 80 });
    expect(powerTierInfo(459, t)).toMatchObject({ index: 0, remaining: 1 });
    expect(powerTierInfo(460, t)).toMatchObject({ index: 1, name: '老兵', nextName: '勇将', progress: 0 });
    expect(powerTierInfo(899.5, t)).toMatchObject({ index: 2, remaining: 1 });
  });
  it('最高段：没有下一段，进度满', () => {
    expect(powerTierInfo(5000, t)).toEqual({ index: 4, name: '传奇', nextName: null, nextAt: null, remaining: 0, progress: 1 });
  });
  it('坏数据和低于起点的数都算最低段', () => {
    expect(powerTierInfo(Number.NaN, t).index).toBe(0);
    expect(powerTierInfo(-5, t)).toMatchObject({ index: 0, progress: 0 });
  });
  it('文字', () => {
    expect(tierNextText(powerTierInfo(380, t))).toBe('距「老兵」还差 80');
    expect(tierNextText(powerTierInfo(2000, t))).toBe('已达最高威名');
    expect(tierUpText({ name: '勇将' })).toBe('威名晋升「勇将」！');
  });
  it('用真实数值表：光身是新兵，一身辉金是英豪，一身星陨 / 烬冠是传奇', () => {
    expect(powerTierInfo(fullSetPower(-1)).name).toBe('新兵');
    expect(powerTierInfo(fullSetPower(0)).name).toBe('老兵');
    expect(powerTierInfo(fullSetPower(1)).name).toBe('老兵');
    expect(powerTierInfo(fullSetPower(4)).name).toBe('英豪');
    expect(powerTierInfo(fullSetPower(6)).name).toBe('传奇');
    expect(powerTierInfo(fullSetPower(7)).name).toBe('传奇');
  });
});

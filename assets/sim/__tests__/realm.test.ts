/**
 * 余烬与阶位：门槛、进度、自动升级（可连升）、事件。
 */
import { describe, expect, it } from 'vitest';
import { REALM_MAJOR_NAMES, REALM_MAX_LEVEL, REALM_STAGE_NAMES, REALMS } from '../config.ts';
import { grantExp, realmLevelForExp, realmProgress } from '../realm.ts';
import { arena, equipFullSet } from './helpers.ts';

describe('阶位表', () => {
  it('3 个大阶位 × 3 个小阶段 = 9 层，名字和门槛都对得上', () => {
    expect(REALMS.length).toBe(9);
    expect(REALM_MAX_LEVEL).toBe(8);
    REALMS.forEach((cfg, i) => {
      expect(cfg.level).toBe(i);
      expect(cfg.major).toBe(Math.floor(i / 3));
      expect(cfg.stage).toBe(i % 3);
      expect(cfg.name).toBe(`${REALM_MAJOR_NAMES[cfg.major]}·${REALM_STAGE_NAMES[cfg.stage]}`);
      if (i > 0) {
        expect(cfg.expRequired).toBeGreaterThan(REALMS[i - 1]!.expRequired);
        expect(cfg.statBonusPercent).toBeGreaterThan(REALMS[i - 1]!.statBonusPercent);
      }
    });
    expect(REALMS[0]).toMatchObject({ expRequired: 0, statBonusPercent: 0 });
    // 跨大阶位那一下涨得比平时多。
    const step = (i: number) => REALMS[i]!.statBonusPercent - REALMS[i - 1]!.statBonusPercent;
    expect(step(3)).toBeGreaterThan(step(2));
    expect(step(6)).toBeGreaterThan(step(5));
  });

  it('realmLevelForExp：刚好够就升，差 1 点不升', () => {
    expect(realmLevelForExp(0)).toBe(0);
    for (let i = 1; i < REALMS.length; i++) {
      expect(realmLevelForExp(REALMS[i]!.expRequired - 1)).toBe(i - 1);
      expect(realmLevelForExp(REALMS[i]!.expRequired)).toBe(i);
    }
    expect(realmLevelForExp(999999)).toBe(8);
  });

  it('realmProgress：这一层攒了多少 / 一共要多少；最高层恒为满', () => {
    const l2 = REALMS[2]!.expRequired;
    const l3 = REALMS[3]!.expRequired;
    expect(realmProgress(l2 + 10)).toEqual({ level: 2, expInto: 10, expSpan: l3 - l2, fraction: 10 / (l3 - l2) });
    expect(realmProgress(0)).toMatchObject({ level: 0, expInto: 0, fraction: 0 });
    expect(realmProgress(REALMS[8]!.expRequired + 500)).toEqual({ level: 8, expInto: 0, expSpan: 0, fraction: 1 });
  });
});

describe('grantExp', () => {
  it('不够升级：只发 exp-gain', () => {
    const state = arena();
    const f = state.fighters[0]!;
    grantExp(state, f, REALMS[1]!.expRequired - 1, 'dismantle');
    expect(f.exp).toBe(REALMS[1]!.expRequired - 1);
    expect(f.realmLevel).toBe(0);
    expect(state.events).toEqual([
      { type: 'exp-gain', fighterId: 0, amount: REALMS[1]!.expRequired - 1, source: 'dismantle', exp: f.exp, realmLevel: 0 },
    ]);
    grantExp(state, f, 0, 'dismantle');
    grantExp(state, f, -5, 'dismantle');
    expect(state.events.length).toBe(1);
  });

  it('够了当场升：属性和战力按新阶位重算，多出来的最大生命加到当前生命上，发 realm-up', () => {
    const state = arena();
    const f = state.fighters[0]!;
    equipFullSet(f, 3);
    f.hp = 500;
    const powerBefore = f.power;
    const statsBefore = { ...f.stats };
    grantExp(state, f, REALMS[1]!.expRequired, 'replace');
    expect(f.realmLevel).toBe(1);
    const k = 1 + REALMS[1]!.statBonusPercent / 100;
    expect(f.stats.atk).toBe(Math.round(statsBefore.atk * k));
    expect(f.stats.maxHp).toBe(Math.round(statsBefore.maxHp * k));
    expect(f.hp).toBe(500 + f.stats.maxHp - statsBefore.maxHp);
    expect(f.power).toBeGreaterThan(powerBefore);
    expect(state.events.map((e) => e.type)).toEqual(['exp-gain', 'realm-up']);
    expect(state.events[0]).toMatchObject({ source: 'replace', realmLevel: 1 });
    expect(state.events[1]).toMatchObject({ fighterId: 0, level: 1, major: false, powerBefore, powerAfter: f.power, statsBefore, x: f.x, z: f.z });
    const up = state.events[1]!;
    if (up.type === 'realm-up') {
      expect(up.statsAfter).toEqual(f.stats);
      // 事件里是拷贝，之后再变不会跟着变。
      expect(up.statsAfter).not.toBe(f.stats);
    }
  });

  it('一次够升几层就连发几条 realm-up（从低到高），跨大阶位的那条 major = true，前后战力首尾相接', () => {
    const state = arena();
    const f = state.fighters[0]!;
    grantExp(state, f, REALMS[4]!.expRequired, 'dismantle');
    expect(f.realmLevel).toBe(4);
    const ups = state.events.filter((e) => e.type === 'realm-up');
    expect(ups.map((e) => (e.type === 'realm-up' ? e.level : -1))).toEqual([1, 2, 3, 4]);
    expect(ups.map((e) => (e.type === 'realm-up' ? e.major : null))).toEqual([false, false, true, false]);
    for (let i = 1; i < ups.length; i++) {
      const prev = ups[i - 1]!;
      const cur = ups[i]!;
      if (prev.type === 'realm-up' && cur.type === 'realm-up') expect(cur.powerBefore).toBe(prev.powerAfter);
    }
    expect(state.events[0]).toMatchObject({ type: 'exp-gain', realmLevel: 4 });
  });

  it('到了领主高阶以后余烬照样累计，但不再升', () => {
    const state = arena();
    const f = state.fighters[0]!;
    grantExp(state, f, REALMS[8]!.expRequired, 'dismantle');
    expect(f.realmLevel).toBe(8);
    state.events.length = 0;
    grantExp(state, f, 1000, 'dismantle');
    expect(f.realmLevel).toBe(8);
    expect(f.exp).toBe(REALMS[8]!.expRequired + 1000);
    expect(state.events.map((e) => e.type)).toEqual(['exp-gain']);
  });
});

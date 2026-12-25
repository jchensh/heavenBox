/** 前摇、放出、怎么躲、怎么被打断、技能伤害和封顶、重创减速、赤潮、掠风斩的位移（CONTRACT-CLASSES.md 第 1～3 节）。 */
import { describe, expect, it } from 'vitest';
import { isSkimming } from '../class-rules.ts';
import { effectiveSpeed } from '../classes.ts';
import { CLASS_MECHANICS, CLASS_SYSTEM, CLASSES, FIGHTER_RADIUS, PVP_HIT_MAX_HP_FRACTION, TICKS_PER_SECOND } from '../config.ts';
import { fighterHitsFighter, HIT_BASIC } from '../strike.ts';
import type { ClassId, Fighter, MatchState } from '../types.ts';
import { worldTerrain } from '../world-terrain.ts';
import { cast, classArena, dummy, hold, kinds, near, of, run } from './class-arena.ts';
import { makeItem, placeLoot } from './helpers.ts';

const ticks = (s: number) => Math.round(s * TICKS_PER_SECOND);
/** 让 f 下一次按 Q 放的是大招。 */
function charge(f: Fighter): void {
  f.realmLevel = CLASS_SYSTEM.ultRealmLevel;
  f.cls.fury = CLASS_SYSTEM.furyMax;
}
/** 一定把 t 打晕（用真的普攻结算）。 */
function stun(s: MatchState, a: Fighter, t: Fighter): void {
  a.stats.stun = 1;
  fighterHitsFighter(s, a, t, HIT_BASIC);
  a.stats.stun = 0;
  expect(t.stunTicks).toBeGreaterThan(0);
}

describe('前摇', () => {
  it('按下的那一步只发 cast-start、锁方向、转身、Q 进冷却；倒数完的那一步才发 cast-release 和伤害', () => {
    const s = classArena(['cleaver']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 3, 0)];
    hold(f, o);
    const q = CLASSES.cleaver.q;
    const first = run(s, 1, { 0: { whirlwind: true } });
    expect(of(first, 'cast-start')).toEqual([{ type: 'cast-start', fighterId: 0, skill: 'verdict', ult: false, x: 20, z: 0, dirX: 1, dirZ: expect.closeTo(0, 9), seconds: q.windupSeconds }]);
    expect(f.yaw).toBeCloseTo(Math.PI / 2, 9);
    expect(f.skillCdTicks[1]).toBe(ticks(q.cooldownSeconds));
    expect(f.cls.cast).toMatchObject({ skill: 'verdict', ticks: ticks(q.windupSeconds), totalTicks: ticks(q.windupSeconds) });
    const waiting = run(s, ticks(q.windupSeconds) - 1);
    expect(kinds(waiting)).toEqual([]);
    expect(o.hp).toBe(o.stats.maxHp);
    const last = run(s, 1);
    expect(kinds(last)).toEqual(['cast-release', 'attack']);
    expect(of(last, 'attack')[0]).toMatchObject({ skill: true, targetId: 1, attackerId: 0 });
    expect(f.cls.cast).toBeNull();
    expect(f.cls.lastSkill).toBe('verdict');
    expect([f.cls.lastSkillTick, f.lastWhirlwindTick, f.lastAttackTick]).toEqual([s.tick, s.tick, s.tick]);
  });

  it('方向：有普攻目标朝目标，没有就朝移动方向，也没在动就朝面向', () => {
    const s = classArena(['mist']);
    const f = s.fighters[0]!;
    f.yaw = 1;
    expect(of(run(s, 1, { 0: { whirlwind: true } }), 'cast-start')[0]).toMatchObject({ dirX: expect.closeTo(Math.sin(1), 9), dirZ: expect.closeTo(Math.cos(1), 9) });
    run(s, 60);
    f.skillCdTicks[1] = 0;
    expect(of(run(s, 1, { 0: { whirlwind: true, moveX: -1 } }), 'cast-start')[0]).toMatchObject({ dirX: -1, dirZ: expect.closeTo(0, 9) });
    run(s, 60);
    f.skillCdTicks[1] = 0;
    dummy(s, 0, f.x - 20, f.z - 2);
    expect(of(run(s, 1, { 0: { whirlwind: true, moveX: -1 } }), 'cast-start')[0]).toMatchObject({ dirZ: expect.closeTo(-1, 2) });
  });

  it.each([['cleaver', 0], ['bloodpact', 1], ['gale', 1], ['mist', 0.5]] as const)('%s 前摇中：移速 ×%s、不转身、不普攻，空格和 F 按了没用', (id, factor) => {
    const s = classArena([id]);
    const f = s.fighters[0]!;
    dummy(s, 0, 0, 2.5);
    placeLoot(s, 20, 0, makeItem('helmet', 2));
    f.attackCdTicks = 2;
    run(s, 1, { 0: { whirlwind: true } });
    const [x, yaw] = [f.x, f.yaw];
    const n = ticks(CLASSES[id].q.windupSeconds) - 1;
    const events = run(s, n, { 0: { moveX: 1, dash: true, interact: true } });
    expect(kinds(events)).toEqual([]);
    expect(f.x - x).toBeCloseTo((f.stats.speed * factor * n) / TICKS_PER_SECOND, 6);
    expect(f.yaw).toBe(yaw);
    // 放完就能接着普攻（掠风斩掠过去以后怪已经在身后了，不算）。
    if (id !== 'gale') expect(of(run(s, 40), 'attack').some((e) => !e.skill)).toBe(true);
  });

  it('眩晕、搜刮、冲刺中按 Q 没用，冷却没好也没用，都不排队', () => {
    const s = classArena(['cleaver']);
    const f = s.fighters[0]!;
    f.stunTicks = 3;
    run(s, 1, { 0: { whirlwind: true } });
    run(s, 5);
    run(s, 1, { 0: { dash: true } });
    run(s, 1, { 0: { whirlwind: true } });
    run(s, 20);
    placeLoot(s, f.x, f.z, makeItem('helmet', 2));
    run(s, 1, { 0: { interact: true } });
    expect(f.looting).not.toBeNull();
    run(s, 1, { 0: { whirlwind: true } });
    f.looting = null;
    f.skillCdTicks[1] = 10;
    run(s, 1, { 0: { whirlwind: true } });
    run(s, 20);
    expect(f.cls.lastSkill).toBe('');
    expect(f.cls.cast).toBeNull();
  });

  it('战意满了：Q 放出来的是大招，不看也不动 Q 的冷却，战意到放出来才清零', () => {
    const s = classArena(['cleaver']);
    const f = s.fighters[0]!;
    charge(f);
    f.skillCdTicks[1] = 500;
    const start = run(s, 1, { 0: { whirlwind: true } });
    expect(of(start, 'cast-start')[0]).toMatchObject({ skill: 'finale', ult: true });
    expect(f.skillCdTicks[1]).toBe(499);
    run(s, ticks(CLASSES.cleaver.ult.windupSeconds) - 1);
    expect(f.cls.fury).toBe(CLASS_SYSTEM.furyMax);
    expect(of(run(s, 1), 'cast-release')[0]).toMatchObject({ skill: 'finale', ult: true });
    expect(f.cls.fury).toBe(0);
  });
});

describe('怎么躲、怎么打断', () => {
  it('方向锁死：前摇里横着走开就躲掉；站着不动就挨打', () => {
    for (const dodge of [true, false]) {
      const s = classArena(['cleaver', 'gale']);
      const o = near(s, 1, 0, 2.8);
      hold(s.fighters[0]!, o);
      run(s, 1, { 0: { whirlwind: true } });
      const events = run(s, 25, { 1: { moveX: dodge ? 1 : 0 } });
      expect(of(events, 'cast-release')).toHaveLength(1);
      expect(of(events, 'attack')).toHaveLength(dodge ? 0 : 1);
    }
  });

  it('位置按放出来那一刻算：边走边放，按下时够不着、放出来时够得着也打中；反过来就打空', () => {
    const reach = 5 + FIGHTER_RADIUS;
    for (const [start, move, hits] of [[reach + 1, 1, 1], [reach - 1, -1, 0]] as const) {
      const s = classArena(['bloodpact']);
      hold(s.fighters[0]!, near(s, 1, start, 0));
      expect(of(cast(s, 0, 20, { moveX: move }), 'attack')).toHaveLength(hits);
    }
  });

  it('冲刺中的人打不到，雾影还因此得到反隙', () => {
    const s = classArena(['bloodpact', 'mist', 'cleaver']);
    const [mist, cleaver] = [near(s, 1, 0, 2), near(s, 2, 2, 0)];
    hold(s.fighters[0]!, mist, cleaver);
    run(s, 1, { 0: { whirlwind: true } });
    run(s, ticks(0.25) - 2);
    const events = run(s, 1, { 1: { dash: true, moveX: 1 }, 2: { dash: true, moveZ: 1 } }).concat(run(s, 1));
    expect(of(events, 'cast-release')).toHaveLength(1);
    expect(of(events, 'attack')).toHaveLength(0);
    expect(mist.cls.riposteTicks).toBeGreaterThan(0);
    expect(cleaver.cls.riposteTicks).toBe(0);
  });

  it('被晕：立刻取消。Q 只退一半冷却，大招留一半战意', () => {
    for (const ult of [false, true]) {
      const s = classArena(['cleaver']);
      const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2)];
      hold(f, o);
      if (ult) charge(f);
      run(s, 5, { 0: { whirlwind: true } });
      const cd = f.skillCdTicks[1];
      stun(s, o, f);
      expect(s.events.at(-1)).toEqual({ type: 'cast-cancel', fighterId: 0, skill: ult ? 'finale' : 'verdict', ult });
      expect(f.cls.cast).toBeNull();
      if (ult) expect(f.cls.fury).toBeCloseTo(CLASS_SYSTEM.furyMax * CLASS_SYSTEM.cancelFuryKeep, 6);
      else expect(f.skillCdTicks[1]).toBe(Math.round(cd * CLASS_SYSTEM.cancelCooldownFactor));
      expect(of(run(s, 60), 'cast-release')).toHaveLength(0);
    }
  });

  it('前摇中死了：cast-cancel 排在死亡事件前面，战意、护盾、持续状态清零，之后不会再放出来', () => {
    const s = classArena(['bloodpact']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2)];
    hold(f, o);
    charge(f);
    run(s, 3, { 0: { whirlwind: true } });
    f.hp = 1;
    f.cls.tideTicks = 50;
    s.events.length = 0;
    fighterHitsFighter(s, o, f, HIT_BASIC);
    expect(kinds(s.events).slice(0, 3)).toEqual(['attack', 'cast-cancel', 'fighter-death']);
    expect(f.cls).toMatchObject({ cast: null, fury: 0, shield: 0, tideTicks: 0 });
    expect(of(run(s, 60), 'cast-release')).toHaveLength(0);
  });

  it('前摇中仍然能反击', () => {
    const s = classArena(['cleaver']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2)];
    hold(f, o);
    f.stats.counter = 1;
    run(s, 3, { 0: { whirlwind: true } });
    s.events.length = 0;
    fighterHitsFighter(s, o, f, HIT_BASIC);
    expect(of(s.events, 'attack').map((e) => e.counter)).toEqual([false, true]);
  });
});

describe('技能伤害', () => {
  it.each([['cleaver', false], ['cleaver', true], ['bloodpact', false], ['gale', false], ['mist', false]] as const)('%s（大招 %s）：伤害 = 攻击 × 倍数；躲不掉、不晕人、不触发连击和反击；玩家和怪都打', (id, ult) => {
    const s = classArena([id]);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2.5)];
    const m = dummy(s, 0, 0.4, 4.5);
    hold(f, o);
    if (ult) charge(f);
    f.yaw = 0;
    f.stats.stun = f.stats.combo = 1;
    o.stats.dodge = o.stats.counter = 1;
    o.stats.maxHp = o.hp = 1e5;
    const cfg = ult ? CLASSES[id].ult : CLASSES[id].q;
    const events = cast(s, 0, ticks(cfg.windupSeconds));
    const hits = of(events, 'attack');
    expect(hits.map((e) => [e.targetKind, e.targetId])).toEqual([['fighter', 1], ['monster', m.id]]);
    for (const e of hits) {
      expect(e).toMatchObject({ skill: true, dodged: false, combo: false, counter: false, stun: false });
      const want = (f.stats.atk * cfg.damageMultiplier * 100) / (100 + (e.targetKind === 'fighter' ? o.stats.def : 0));
      expect(e.damage).toBeGreaterThanOrEqual(Math.floor(want * 0.9));
      expect(e.damage).toBeLessThanOrEqual(Math.ceil(want * 1.1));
    }
    expect(of(events, 'whirlwind')).toHaveLength(id === 'bloodpact' ? 1 : 0);
  });

  it('技能能暴击；血契的回旋吸血更多', () => {
    const s = classArena(['bloodpact']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2.5)];
    hold(f, o);
    f.stats.crit = 1;
    f.stats.lifesteal = 0.1;
    f.hp = f.stats.maxHp * 0.8;
    const e = of(cast(s, 0, 15), 'attack')[0]!;
    expect(e.crit).toBe(true);
    expect(e.lifesteal).toBe(Math.round(e.damage * 0.1 * CLASSES.bloodpact.q.lifestealFactor));
  });

  it('封顶：单次不超过目标最大生命的 40%；赤潮每一跳平分，整个大招加起来也不超过', () => {
    const s = classArena(['cleaver', 'mist']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2.5)];
    hold(f, o);
    f.stats.atk = 1e6;
    charge(f);
    const max = Math.round(o.stats.maxHp * PVP_HIT_MAX_HP_FRACTION);
    expect(of(cast(s, 0, 40), 'attack').map((e) => e.damage)).toEqual([max]);

    const s2 = classArena(['bloodpact', 'mist']);
    const [a, t] = [s2.fighters[0]!, near(s2, 1, 0, 2.5)];
    hold(a, t);
    a.stats.atk = 1e6;
    a.stats.crit = 1;
    charge(a);
    const events = cast(s2, 0, 400);
    const total = of(events, 'attack').reduce((n, e) => n + e.damage, 0);
    expect(of(events, 'attack')).toHaveLength(8);
    expect(total).toBeLessThanOrEqual(max);
    expect(total).toBeGreaterThan(max * 0.97);
  });

  it('重创和减速：裁决斩重创 5 秒，回旋减速 2 秒；重复中 = 重新计时，减速留更狠的那个；没命中不上；到点清掉', () => {
    const s = classArena(['cleaver', 'bloodpact']);
    const [f, o] = [s.fighters[0]!, near(s, 2, 0, 2.5)];
    hold(f, o, s.fighters[1]!);
    cast(s, 0, 21);
    expect(o.cls).toMatchObject({ woundTicks: ticks(CLASSES.cleaver.q.woundSeconds), slowTicks: 0 });
    expect(f.cls.woundTicks).toBe(0);
    near(s, 1, 0, 6);
    cast(s, 1, 15);
    expect(o.cls).toMatchObject({ slowTicks: ticks(2), slowFraction: 0.25 });
    expect(f.cls.slowTicks).toBe(0);
    expect(effectiveSpeed(o)).toBeCloseTo(o.stats.speed * 0.75, 9);
    // 身上还有一个更狠、快到点的减速：时间重新算，比例留着狠的。
    o.cls.slowFraction = 0.3;
    o.cls.slowTicks = 40;
    s.fighters[1]!.skillCdTicks[1] = 0;
    cast(s, 1, 15);
    expect(o.cls).toMatchObject({ slowTicks: ticks(2), slowFraction: 0.3 });
    run(s, ticks(2));
    expect(o.cls).toMatchObject({ slowTicks: 0, slowFraction: 0 });
    expect(effectiveSpeed(o)).toBe(o.stats.speed);
  });

  it('减速真的让人走得慢', () => {
    const s = classArena(['gale']);
    const f = s.fighters[0]!;
    f.cls.slowTicks = 1000;
    f.cls.slowFraction = 0.3;
    run(s, 60, { 0: { moveX: 1 } });
    expect(f.x - 20).toBeCloseTo(f.stats.speed * 0.7, 6);
  });
});

describe('赤潮', () => {
  it('第一跳在放出来的那一步，之后每半秒一跳，一共 8 跳；期间照常走动（变慢）和普攻', () => {
    const s = classArena(['bloodpact']);
    const f = s.fighters[0]!;
    dummy(s, 0, 0, 2.5);
    charge(f);
    run(s, 1, { 0: { whirlwind: true } });
    const hits: number[] = [];
    let basics = 0;
    let released = -1;
    for (let i = 0; i < 400; i++) {
      for (const e of run(s, 1)) {
        if (e.type === 'cast-release') released = s.tick;
        if (e.type === 'attack' && e.skill) hits.push(s.tick - released);
        if (e.type === 'attack' && !e.skill) basics++;
      }
      if (s.tick === released + 1) expect(effectiveSpeed(f)).toBeCloseTo(f.stats.speed * CLASS_MECHANICS.blood.tideSpeedFactor, 9);
    }
    expect(hits).toEqual([0, 30, 60, 90, 120, 150, 180, 210]);
    expect(basics).toBeGreaterThanOrEqual(5);
    expect(f.cls.tideTicks).toBe(0);
  });

  it('跟着人走：跑出圈就不挨打；血契自己被晕了圈也不停', () => {
    const s = classArena(['bloodpact']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 4)];
    hold(f, o);
    charge(f);
    cast(s, 0, 31);
    f.stunTicks = 60;
    expect(of(run(s, 60), 'attack')).toHaveLength(2);
    o.z = 30;
    expect(of(run(s, 200), 'attack')).toHaveLength(0);
  });

  it('只是被赤潮扫到的路人，不会让我丢下怪去砍他', () => {
    const s = classArena(['bloodpact']);
    const f = s.fighters[0]!;
    dummy(s, 0, 0, 2.5);
    hold(near(s, 1, 2.5, 0));
    charge(f);
    const basics = of(cast(s, 0, 300, { moveX: 0 }), 'attack').filter((e) => !e.skill && e.attackerId === 0);
    expect(basics.length).toBeGreaterThan(3);
    expect(basics.every((e) => e.targetKind === 'monster')).toBe(true);
  });
});

describe('放技能不打断自动普攻', () => {
  /** 0 号追着一个只逃不还手的 1 号跑，旁边还有一只怪；放一次技能，数后面两秒里普攻都打了谁。 */
  const chase = (id: ClassId, ult: boolean): string[] => {
    const s = classArena([id, 'mist']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2.2)];
    for (const x of [f, o]) x.stats.maxHp = x.hp = 1e6;
    hold(o);
    f.targetKind = 'fighter';
    f.targetId = 1;
    // 先站定砍一刀，再一起跑起来。
    run(s, 2);
    expect(f.cls.foeId).toBe(1);
    const both = { 0: { moveZ: 1 }, 1: { moveZ: 1 } };
    if (ult) charge(f);
    f.skillCdTicks[1] = 0;
    const out = [...run(s, 1, { 0: { moveZ: 1, whirlwind: true }, 1: { moveZ: 1 } })];
    for (let i = 0; i < 120; i++) {
      // 两个人的距离固定住，怪也一直跟在旁边：只看选谁，不看追不追得上。
      o.x = f.x;
      o.z = f.z + 2.2;
      dummy(s, 0, f.x - 20 + 2.2, f.z);
      out.push(...run(s, 1, both));
    }
    expect(of(out, 'attack').some((e) => e.skill && e.attackerId === 0 && e.targetKind === 'fighter')).toBe(id !== 'gale' && id !== 'mist' ? true : !ult);
    return of(out, 'attack').filter((e) => !e.skill && e.attackerId === 0).map((e) => `${e.targetKind}${e.targetId}`);
  };
  it.each([['cleaver', false], ['cleaver', true], ['bloodpact', false], ['bloodpact', true], ['gale', false], ['mist', false]] as const)('%s 边追边打时放技能（大招 = %s），后面的普攻还是砍他，不会转去砍怪', (id, ult) => {
    const swings = chase(id, ult);
    expect(swings.length).toBeGreaterThanOrEqual(2);
    expect(new Set(swings)).toEqual(new Set(['fighter1']));
  });

  it('跑动中放站定的重斩，放出来那一步不会顺手砍没招惹过的路人', () => {
    const s = classArena(['cleaver', 'mist']);
    const f = s.fighters[0]!;
    // 路人不还手，不然就成了“他先打我”。
    hold(near(s, 1, 2, 0));
    f.yaw = 0;
    const out = cast(s, 0, 40, { moveZ: 1 });
    expect(of(out, 'cast-release')).toHaveLength(1);
    expect(of(out, 'attack').filter((e) => !e.skill && e.attackerId === 0)).toHaveLength(0);
  });
});

describe('掠风斩', () => {
  const dur = ticks(CLASS_MECHANICS.gust.skimSeconds);
  function skim(s: MatchState): void {
    run(s, 1, { 0: { whirlwind: true } });
    run(s, ticks(CLASSES.gale.q.windupSeconds));
    expect(isSkimming(s.fighters[0]!, s.tick)).toBe(true);
  }

  it('沿锁死的方向掠 8 米：从人和怪中间穿过去，期间不能普攻、按键无效；伤害在放出来那一步一次结清', () => {
    const s = classArena(['gale']);
    const f = s.fighters[0]!;
    const o = near(s, 1, 0, 3.5);
    dummy(s, 0, 0, 6);
    hold(o);
    f.realmLevel = CLASS_SYSTEM.ultRealmLevel;
    skim(s);
    expect(o.hp).toBeLessThan(o.stats.maxHp);
    const hp = o.hp;
    f.cls.fury = CLASS_SYSTEM.furyMax;
    // 大招也好了、手边就有怪，但是位移没走完之前什么都做不了。
    expect(kinds(run(s, dur, { 0: { moveX: 1, dash: true, whirlwind: true, interact: true } }))).toEqual([]);
    expect(f.z).toBeCloseTo(8, 6);
    expect(f.x).toBeCloseTo(20, 6);
    expect(o.hp).toBe(hp);
    expect(isSkimming(f, s.tick + 1)).toBe(false);
  });

  it('掠过去的路上不会被别的玩家挤歪（不管谁的编号大）', () => {
    for (const me of [0, 1]) {
      const s = classArena(['gale', 'gale']);
      const [f, o] = [s.fighters[me]!, s.fighters[1 - me]!];
      Object.assign(f, { x: 20, z: 0, yaw: 0 });
      Object.assign(o, { x: 20.3, z: 5 });
      hold(f, o);
      cast(s, me, ticks(CLASSES.gale.q.windupSeconds) + ticks(CLASS_MECHANICS.gust.skimSeconds));
      expect(f.x).toBeCloseTo(20, 9);
      expect(f.z).toBeCloseTo(8, 6);
    }
  });

  it('途中不免疫：照样挨普攻；被晕就停下', () => {
    const s = classArena(['gale']);
    const [f, o] = [s.fighters[0]!, near(s, 1, 1, 1)];
    hold(f, o);
    o.z = 60;
    skim(s);
    run(s, 4);
    stun(s, o, f);
    const z = f.z;
    run(s, 50);
    expect(f.z).toBe(z);
    expect(z).toBeLessThan(3);
  });

  it('撞到障碍停在边上；掠不过河', () => {
    const s = classArena(['gale']);
    const f = s.fighters[0]!;
    s.map.obstacles = [{ kind: 'rock', x: 20, z: 5, r: 1.5, variant: 0 }];
    skim(s);
    run(s, dur);
    expect(f.z).toBeCloseTo(5 - 1.5 - FIGHTER_RADIUS, 6);

    const world = worldTerrain();
    const c = world.rivers[0]!.points[Math.floor(world.rivers[0]!.points.length / 2)]!;
    const s2 = classArena(['gale']);
    s2.map.terrain = 'world';
    const g = s2.fighters[0]!;
    // 从河心往外找第一处站得住的岸，对着河心掠。
    let r = 0;
    while (world.blockedDistance(c.x + r, c.z) < FIGHTER_RADIUS + 0.3) r += 0.25;
    g.x = c.x + r;
    g.z = c.z;
    g.yaw = -Math.PI / 2;
    skim(s2);
    run(s2, dur);
    expect(world.blockedDistance(g.x, g.z)).toBeGreaterThan(FIGHTER_RADIUS - 0.05);
  });

  it('打中至少一个人或怪就多攒一层风势（打中几个都只加一层）；打空不加', () => {
    for (const [monsters, want] of [[0, 0], [1, 1], [3, 1]] as const) {
      const s = classArena(['gale']);
      const f = s.fighters[0]!;
      hold(f);
      for (let i = 0; i < monsters; i++) dummy(s, i, 0, 3 + i * 2);
      f.yaw = 0;
      skim(s);
      expect(f.cls.gust).toBe(want);
      run(s, dur);
      expect(f.cls.gust).toBe(want);
    }
  });
});

describe('没有职业的人', () => {
  it('Q 还是当场放钢刃回旋，没有前摇，也不会动职业状态', () => {
    const s = classArena([]);
    const f = s.fighters[0]!;
    f.classId = null;
    hold(f, near(s, 1, 0, 3));
    const before = structuredClone(f.cls);
    const events = run(s, 1, { 0: { whirlwind: true } });
    expect(kinds(events)).toEqual(['whirlwind', 'attack']);
    run(s, 1, { 0: { dash: true, moveX: 1 } });
    run(s, 400, { 0: { moveX: 1 } });
    expect(f.cls).toEqual(before);
  });
});

/** 四个职业的机制、两级流派、战意、治疗和护盾（CONTRACT-CLASSES.md 第 3～5 节）。 */
import { describe, expect, it } from 'vitest';
import { healFighter, shieldCap } from '../class-rules.ts';
import { effectiveSpeed } from '../classes.ts';
import { BOSS_TIER, CLASS_MECHANICS, CLASS_PUSH_OUT_STEP, CLASS_SYSTEM, CLASSES, FIGHTER_RADIUS, KILL_HEAL_PERCENT, MONSTER_KILL_HEAL_PERCENT, REGEN_DELAY_SECONDS, REGEN_PERCENT_PER_SECOND, TICKS_PER_SECOND } from '../config.ts';
import { fighterHitsFighter, fighterHitsMonster, HIT_BASIC, HIT_CLEAVE, HIT_COMBO, HIT_COUNTER, HIT_SKILL, type HitKind, monsterHitsFighter } from '../strike.ts';
import type { Fighter, MatchState, Monster, SimEvent, StyleTier } from '../types.ts';
import { cast, classArena, dummy, hold, kinds, near, of, run } from './class-arena.ts';

const { opening, blood, gust, riposte } = CLASS_MECHANICS;
const ticks = (s: number) => Math.round(s * TICKS_PER_SECOND);

/** 直接结算一下，返回它的 attack 事件和这一下发出的 class-proc。 */
function hit(s: MatchState, a: Fighter, t: Fighter | Monster, kind: HitKind = HIT_BASIC) {
  s.events.length = 0;
  if ('classId' in t) fighterHitsFighter(s, a, t, kind);
  else fighterHitsMonster(s, a, t, kind);
  return { ...of(s.events, 'attack')[0]!, procs: of(s.events, 'class-proc').map((e) => e.proc) };
}
/** 打很多下取平均，量伤害倍数用（浮动 ±10%）。每下之前调一次 prepare。 */
function average(s: MatchState, a: Fighter, t: Fighter, prepare: () => void = () => {}): number {
  let sum = 0;
  for (let i = 0; i < 400; i++) {
    prepare();
    sum += hit(s, a, t).damage;
  }
  return sum / 400;
}
function duel(a: Parameters<typeof classArena>[0][number], b: Parameters<typeof classArena>[0][number] = 'gale') {
  const s = classArena([a, b]);
  const [f, o] = [s.fighters[0]!, near(s, 1, 0, 2)];
  hold(f, o);
  o.stats.maxHp = o.hp = 1e7;
  return { s, f, o };
}

describe('冲刺停在怪身体里', () => {
  /** 0 号陷在首领身体里（偏一点点，往 +X 推），每步挪了多远；直到贴着边不再动。 */
  function squeeze(offset: number, classless = false): number[] {
    const s = classArena(['cleaver']);
    const f = s.fighters[0]!;
    if (classless) f.classId = null;
    hold(f);
    const boss = dummy(s, s.monsters.length - 1, 0, 0);
    f.x = boss.x + offset;
    f.z = boss.z;
    const steps: number[] = [];
    for (let i = 0; i < 12; i++) {
      const { x, z } = f;
      run(s, 1);
      steps.push(Math.hypot(f.x - x, f.z - z));
    }
    expect(Math.hypot(f.x - boss.x, f.z - boss.z)).toBeCloseTo(boss.radius + FIGHTER_RADIUS, 6);
    return steps;
  }

  it('每步最多挤出 0.5 米，几步之内挤完；没陷多深的照旧一步到位', () => {
    for (const offset of [0, 0.1, 1]) {
      const steps = squeeze(offset);
      expect(Math.max(...steps)).toBeLessThanOrEqual(CLASS_PUSH_OUT_STEP + 1e-9);
      expect(steps.filter((d) => d > 1e-9).length).toBeLessThanOrEqual(6);
    }
    expect(squeeze(2.4).filter((d) => d > 1e-9).length).toBe(1);
  });

  it('同时压着两只怪，一步里加起来也不超过 0.5 米', () => {
    const s = classArena(['gale']);
    const f = s.fighters[0]!;
    hold(f);
    dummy(s, 0, -0.3, 0).radius = 1.4;
    dummy(s, 1, -0.6, 0.2).radius = 1.4;
    for (let i = 0; i < 10; i++) {
      const { x, z } = f;
      run(s, 1);
      expect(Math.hypot(f.x - x, f.z - z)).toBeLessThanOrEqual(CLASS_PUSH_OUT_STEP + 1e-9);
    }
    for (const m of [s.monsters[0]!, s.monsters[1]!]) expect(Math.hypot(f.x - m.x, f.z - m.z)).toBeGreaterThan(m.radius + FIGHTER_RADIUS - 1e-6);
  });

  it('没有职业的人照旧一步弹到边上', () => {
    expect(squeeze(0.1, true).filter((d) => d > 1e-9)).toHaveLength(1);
  });
});

describe('裁锋', () => {
  it('打中同一个目标，每第 4 下必暴并清零；连击也算一下，顺劈、反击、技能不算', () => {
    const { s, f, o } = duel('cleaver');
    const crits: boolean[] = [];
    for (let i = 0; i < 12; i++) crits.push(hit(s, f, o, i % 2 === 0 ? HIT_BASIC : HIT_COMBO).crit);
    expect(crits).toEqual([false, false, false, true, false, false, false, true, false, false, false, true]);
    for (let i = 0; i < 3; i++) hit(s, f, o);
    for (const kind of [HIT_COUNTER, HIT_SKILL]) expect(hit(s, f, o, kind).crit).toBe(false);
    expect(f.cls.openingHits).toBe(3);
    const fourth = hit(s, f, o);
    expect(fourth).toMatchObject({ crit: true, procs: ['opening'] });
    expect(of(s.events, 'class-proc')[0]).toMatchObject({ fighterId: 0, x: o.x, z: o.z });
    const m = dummy(s, 0, 0, 2);
    for (let i = 0; i < 5; i++) hit(s, f, m, HIT_CLEAVE);
    expect(f.cls.openingKind).toBe('fighter');
    expect([1, 2, 3, 4].map(() => hit(s, f, m).crit)).toEqual([false, false, false, true]);
  });

  it('换目标、3 秒没打中都从头数；被闪避的不计数也不清零', () => {
    const { s, f, o } = duel('cleaver');
    const other = near(s, 2, 2, 0);
    hold(other);
    for (let i = 0; i < 3; i++) hit(s, f, o);
    hit(s, f, other);
    expect(f.cls).toMatchObject({ openingId: 2, openingHits: 1 });
    for (let i = 0; i < 3; i++) hit(s, f, o);
    o.stats.dodge = 1;
    expect(hit(s, f, o)).toMatchObject({ dodged: true, procs: [] });
    expect(f.cls.openingHits).toBe(3);
    o.stats.dodge = 0;
    run(s, ticks(opening.keepSeconds));
    expect(f.cls.openingHits).toBe(3);
    run(s, 1);
    expect(f.cls).toMatchObject({ openingHits: 0, openingKind: 'none' });
    expect(hit(s, f, o).crit).toBe(false);
  });

  it('真的一刀一刀砍过去也是每第 4 刀暴击', () => {
    const s = classArena(['cleaver']);
    dummy(s, 0, 0, 2.5);
    expect(of(run(s, 60 * 8 - 1), 'attack').map((e) => e.crit)).toEqual([false, false, false, true, false, false, false, true]);
  });

  it('压步落地后 1.5 秒内下一次普攻必暴，不动计数；冲刺中和过期以后没有', () => {
    const { s, f, o } = duel('cleaver');
    hit(s, f, o);
    run(s, 1, { 0: { dash: true } });
    const dur = ticks(CLASSES.cleaver.dash.durationSeconds);
    run(s, dur - 1);
    expect([f.dashTicks, f.cls.sureCritTicks]).toEqual([1, 0]);
    expect(f.z).toBeCloseTo(CLASSES.cleaver.dash.distance, 6);
    run(s, 1);
    expect([f.dashTicks, f.cls.sureCritTicks]).toEqual([0, ticks(opening.stepSeconds)]);
    expect(hit(s, f, o)).toMatchObject({ crit: true, procs: ['opening'] });
    expect(f.cls.openingHits).toBe(1);
    expect(hit(s, f, o).crit).toBe(false);
    // 连击那一下不会把必暴用掉。
    f.cls.sureCritTicks = 9;
    expect(hit(s, f, o, HIT_COMBO).crit).toBe(false);
    expect(f.cls.sureCritTicks).toBe(9);
    f.cls.sureCritTicks = 0;
    f.skillCdTicks[0] = f.cls.dashRechargeTicks = 1;
    run(s, 1);
    run(s, 1, { 0: { dash: true } });
    run(s, dur + ticks(opening.stepSeconds));
    expect(f.cls.sureCritTicks).toBe(0);
  });

  it('暴击倍数按流派等级；二级起每次暴击（含技能）让 Q 少 0.5 秒冷却', () => {
    for (const tier of [0, 1, 2] as StyleTier[]) {
      const { s, f, o } = duel('cleaver');
      f.cls.tier = tier;
      const plain = average(s, f, o, () => { f.cls.openingHits = 0; });
      const crit = average(s, f, o, () => { f.cls.sureCritTicks = 9; });
      expect(crit / plain).toBeGreaterThan(opening.critMultiplier[tier] * 0.97);
      expect(crit / plain).toBeLessThan(opening.critMultiplier[tier] * 1.03);
      f.stats.crit = 1;
      for (const kind of [HIT_BASIC, HIT_SKILL]) {
        f.skillCdTicks[1] = 100;
        hit(s, f, o, kind);
        expect(f.skillCdTicks[1]).toBe(tier === 2 ? 100 - ticks(0.5) : 100);
      }
      f.skillCdTicks[1] = 10;
      hit(s, f, o);
      expect(f.skillCdTicks[1]).toBe(tier === 2 ? 0 : 10);
    }
  });
});

describe('血契', () => {
  it('血债：血量低于一半时吸血 1.5 倍，最高到 30%，可以超过词条上限', () => {
    const { s, f, o } = duel('bloodpact');
    for (const [ls, fraction, want] of [[0.1, 0.5, 0.1], [0.1, 0.49, 0.15], [0.2, 0.3, 0.3], [0.25, 0.3, 0.3]] as const) {
      f.stats.lifesteal = ls;
      f.hp = f.stats.maxHp * fraction;
      const before = f.hp;
      const e = hit(s, f, o);
      expect(f.hp - before).toBeCloseTo(e.damage * want, 6);
      expect(e.lifesteal).toBe(Math.round(e.damage * want));
    }
  });

  it('血影冲：身体碰到冲刺路径的每个敌人回一次 3%，玩家和怪都算，同一个只算一次，最多 3 个；侧面够不着的不算', () => {
    const lanes: [number, number][] = [[0.9, 2], [-0.9, 3.5], [0, 5], [0.5, 6.5]];
    for (const count of [0, 1, 2, 4]) {
      const s = classArena(['bloodpact']);
      const f = s.fighters[0]!;
      lanes.slice(0, count).forEach(([dx, dz], i) => (i % 2 === 0 ? hold(near(s, i + 1, dx, dz)) : dummy(s, i, dx, dz)));
      hold(near(s, 6, 1.2, 4), f);
      dummy(s, 50, 5, 4);
      f.yaw = 0;
      f.hp = 100;
      run(s, 1, { 0: { dash: true } });
      run(s, 20);
      expect(f.z).toBeGreaterThan(7.4);
      expect(f.cls.dashTouched).toHaveLength(Math.min(count, blood.dashHealMax));
      expect(f.hp - 100).toBeCloseTo(f.stats.maxHp * blood.dashHealFraction * Math.min(count, 3), 6);
      // 再冲一次重新算。
      f.cls.dashCharges = 1;
      f.cls.dashRechargeTicks = 0;
      run(s, 1);
      f.z = 0;
      f.x = 20;
      f.yaw = 0;
      run(s, 1, { 0: { dash: true } });
      expect(f.cls.dashTouched.length).toBeLessThan(2);
    }
  });

  it('血影冲：一大堆怪叠在一起，一步之内碰到再多也只算 3 个', () => {
    const s = classArena(['bloodpact']);
    const f = s.fighters[0]!;
    for (let i = 0; i < 6; i++) dummy(s, i, 0, 3);
    f.hp = 100;
    run(s, 15, { 0: { dash: true, moveZ: 1 } });
    expect(f.cls.dashTouched).toEqual([0, 1, 2]);
    expect(f.hp - 100).toBeCloseTo(f.stats.maxHp * blood.dashHealFraction * 3, 6);
  });

  it('溢出的吸血变成护盾：一级起才有，上限 7% / 12%；别的治疗溢出不变护盾；事件只写实际回的生命', () => {
    for (const tier of [0, 1, 2] as StyleTier[]) {
      const { s, f, o } = duel('bloodpact');
      f.cls.tier = tier;
      f.stats.lifesteal = 0.2;
      f.hp = f.stats.maxHp - 1;
      const e = hit(s, f, o);
      expect(e.lifesteal).toBe(1);
      const cap = f.stats.maxHp * blood.shieldFraction[tier];
      expect(shieldCap(f)).toBe(cap);
      if (tier === 0) expect(f.cls.shield).toBe(0);
      else expect(f.cls.shield).toBeCloseTo(e.damage * 0.2 - 1, 6);
      for (let i = 0; i < 50; i++) hit(s, f, o);
      expect(f.cls.shield).toBeCloseTo(cap, 6);
      f.cls.shield = 0;
      healFighter(f, 1000);
      expect(f.cls.shield).toBe(0);
    }
  });

  it('护盾先于生命扣，怪打的也一样；凋零风暴无视护盾', () => {
    const { s, f, o } = duel('bloodpact');
    f.cls.tier = 2;
    f.cls.shield = 60;
    const max = f.stats.maxHp;
    o.stats.atk = 40;
    const e = hit(s, o, f);
    expect(e.damage).toBeLessThan(60);
    expect([f.hp, f.cls.shield]).toEqual([max, 60 - e.damage]);
    const m = dummy(s, 0, 0, 2);
    m.atk = 100;
    const left = f.cls.shield;
    s.events.length = 0;
    monsterHitsFighter(s, m, f);
    expect(f.cls.shield).toBe(0);
    expect(f.hp).toBeCloseTo(max + left - of(s.events, 'attack')[0]!.damage, 9);
    f.hp = max;
    f.cls.shield = 60;
    s.circle.radius = s.circle.fromRadius = 1;
    s.circle.damagePercentPerSecond = 6;
    run(s, 1);
    expect(f.hp).toBeLessThan(max);
    expect(f.cls.shield).toBe(60);
  });

  it('脱战 4 秒后护盾按每秒 25% 掉光；换装备上限变低就跟着降', () => {
    const { s, f } = duel('bloodpact');
    f.cls.tier = 2;
    const cap = shieldCap(f);
    f.cls.shield = cap;
    f.lastCombatTick = s.tick;
    run(s, ticks(blood.shieldKeepSeconds) - 1);
    expect(f.cls.shield).toBe(cap);
    run(s, 60);
    expect(f.cls.shield).toBeCloseTo(cap * 0.75, 4);
    run(s, 200);
    expect(f.cls.shield).toBe(0);
    f.cls.shield = cap;
    f.cls.tier = 1;
    f.lastCombatTick = s.tick;
    run(s, 1);
    expect(f.cls.shield).toBeCloseTo(f.stats.maxHp * 0.07, 6);
  });
});

describe('逐风', () => {
  it('跑 15 米一层，满 3 层封顶；一级起快 25%；冲刺的位移不算；减速时按实际走的算', () => {
    for (const tier of [0, 1, 2] as StyleTier[]) {
      const s = classArena(['gale']);
      const f = s.fighters[0]!;
      f.cls.tier = tier;
      run(s, 60, { 0: { moveX: 1 } });
      expect(f.cls.gust).toBeCloseTo((f.stats.speed / gust.metersPerLayer) * gust.gainFactor[tier], 6);
      const g = f.cls.gust;
      run(s, 1, { 0: { moveX: -1, dash: true } });
      run(s, 11, { 0: { moveX: -1 } });
      expect(f.cls.gust).toBe(g);
      f.cls.slowTicks = 60;
      f.cls.slowFraction = 0.3;
      run(s, 59, { 0: { moveX: -1 } });
      expect(f.cls.gust - g).toBeCloseTo(((f.stats.speed * 0.7 * 59) / 60 / gust.metersPerLayer) * gust.gainFactor[tier], 6);
      run(s, 600, { 0: { moveZ: 1 } });
      expect(f.cls.gust).toBe(gust.layers);
    }
  });

  it('顶着石头原地跑不攒风势', () => {
    const s = classArena(['gale']);
    s.map.obstacles = [{ kind: 'rock', x: 23, z: 0, r: 2, variant: 0 }];
    run(s, 300, { 0: { moveX: 1 } });
    expect(s.fighters[0]!.cls.gust).toBeLessThan(0.1);
  });

  it('顶着怪、顶着人原地跑也不攒；被别人推着走不攒', () => {
    const s = classArena(['gale', 'mist']);
    const f = s.fighters[0]!;
    hold(f);
    dummy(s, 0, 1.6, 0);
    run(s, 60, { 0: { moveX: 1 } });
    const before = f.cls.gust;
    run(s, 300, { 0: { moveX: 1 } });
    expect(f.cls.gust - before).toBeLessThan(0.1);
    // 站着不动，被旁边的人一路推着走。
    const t = classArena(['gale', 'mist']);
    const g = t.fighters[0]!;
    hold(g, near(t, 1, -1, 0));
    const from = g.x;
    run(t, 120, { 1: { moveX: 1 } });
    expect(g.x - from).toBeGreaterThan(2);
    expect(g.cls.gust).toBe(0);
  });

  it('满层的下一次普攻 1.6 倍、躲不掉；放完清零，二级留一层；落空（千雾）不算用掉；连击和技能不会用掉', () => {
    for (const tier of [0, 1, 2] as StyleTier[]) {
      const { s, f, o } = duel('gale', 'mist');
      f.cls.tier = tier;
      const plain = average(s, f, o);
      const boosted = average(s, f, o, () => { f.cls.gust = 3; });
      expect(boosted / plain).toBeGreaterThan(gust.damageMultiplier * 0.97);
      expect(boosted / plain).toBeLessThan(gust.damageMultiplier * 1.03);
      o.stats.dodge = 1;
      o.cls.evadeTicks = 100;
      f.cls.gust = 3;
      hit(s, f, o, HIT_SKILL);
      expect(f.cls.gust).toBe(3);
      expect(hit(s, f, o)).toMatchObject({ dodged: false, procs: ['gust'] });
      expect(f.cls.gust).toBe(gust.keepLayers[tier]);
      expect(o.cls.evadeTicks).toBe(100);
      f.cls.gust = 2.99;
      expect(hit(s, f, o).dodged).toBe(true);
      f.cls.gust = 3;
      o.cls.mistTicks = 100;
      expect(hit(s, f, o)).toMatchObject({ dodged: true, procs: ['evade'] });
      expect(f.cls.gust).toBe(3);
    }
  });

  it('空格存 2 次：连冲两次，skillCdTicks[0] 始终是“还要几步才能用”；一次一次地存回来', () => {
    const s = classArena(['gale']);
    const f = s.fighters[0]!;
    const cd = ticks(CLASSES.gale.dash.cooldownSeconds);
    const dash = () => of(run(s, 1, { 0: { dash: true, moveX: 1 } }), 'dash').length;
    expect(dash()).toBe(1);
    expect([f.cls.dashCharges, f.cls.dashRechargeTicks, f.skillCdTicks[0]]).toEqual([1, cd, 0]);
    expect(dash()).toBe(0);
    run(s, 20);
    expect(dash()).toBe(1);
    expect(f.cls.dashCharges).toBe(0);
    expect(f.skillCdTicks[0]).toBe(f.cls.dashRechargeTicks);
    expect(f.skillCdTicks[0]).toBe(cd - 22);
    run(s, 20);
    expect(dash()).toBe(0);
    run(s, cd - 22 - 21);
    expect([f.cls.dashCharges, f.skillCdTicks[0], f.cls.dashRechargeTicks]).toEqual([1, 0, cd]);
    run(s, cd);
    expect([f.cls.dashCharges, f.skillCdTicks[0], f.cls.dashRechargeTicks]).toEqual([2, 0, 0]);
  });

  it('四个职业的空格：距离和冷却照配置，冷却时间到了正好能再冲', () => {
    for (const id of ['cleaver', 'bloodpact', 'mist'] as const) {
      const s = classArena([id]);
      const f = s.fighters[0]!;
      const cfg = CLASSES[id].dash;
      run(s, 1, { 0: { dash: true, moveX: 1 } });
      expect(f.skillCdTicks[0]).toBe(ticks(cfg.cooldownSeconds));
      run(s, 30);
      expect(f.x - 20).toBeCloseTo(cfg.distance, 6);
      const seen = of(run(s, ticks(cfg.cooldownSeconds) - 31, { 0: { dash: true } }), 'dash').length;
      expect([seen, of(run(s, 1, { 0: { dash: true } }), 'dash').length]).toEqual([0, 1]);
    }
  });

  it('长风：移速 +25%，普攻必定连击，普攻和连击都躲不掉；到点就没了', () => {
    const { s, f, o } = duel('gale', 'mist');
    o.stats.dodge = 1;
    o.cls.evadeTicks = 1000;
    f.realmLevel = 3;
    f.cls.fury = 100;
    f.attackCdTicks = 0;
    const events = cast(s, 0, ticks(CLASSES.gale.ult.windupSeconds) + ticks(CLASSES.gale.ult.durationSeconds) - 1);
    const basics = of(events, 'attack').filter((e) => !e.combo);
    expect(basics.length).toBeGreaterThanOrEqual(3);
    expect(of(events, 'attack').every((e) => !e.dodged)).toBe(true);
    expect(of(events, 'attack').filter((e) => e.combo)).toHaveLength(basics.length);
    expect(effectiveSpeed(f)).toBeCloseTo(f.stats.speed * gust.galeSpeedFactor, 9);
    run(s, 1);
    expect(effectiveSpeed(f)).toBe(f.stats.speed);
    f.attackCdTicks = 0;
    expect(of(run(s, 1), 'attack').map((e) => e.dodged)).toEqual([true]);
  });
});

describe('雾影', () => {
  it('躲开以后 3 秒内的下一次普攻加伤、躲不掉；倍数和空格的冷却看流派等级', () => {
    for (const tier of [0, 1, 2] as StyleTier[]) {
      const { s, f, o } = duel('mist', 'mist');
      f.cls.tier = tier;
      const plain = average(s, f, o);
      const boosted = average(s, f, o, () => { f.cls.riposteTicks = 9; });
      expect(boosted / plain).toBeGreaterThan(riposte.damageMultiplier[tier] * 0.97);
      expect(boosted / plain).toBeLessThan(riposte.damageMultiplier[tier] * 1.03);
      f.stats.dodge = 1;
      run(s, 1, { 0: { dash: true, moveX: 1 } });
      f.dashTicks = 0;
      const cd = f.skillCdTicks[0];
      hit(s, o, f);
      expect(f.cls.riposteTicks).toBe(ticks(riposte.seconds));
      expect(f.skillCdTicks[0]).toBe(cd - ticks(riposte.dashRefundSeconds[tier]));
      o.stats.dodge = 1;
      expect(hit(s, f, o)).toMatchObject({ dodged: false, procs: ['riposte'] });
      expect(f.cls.riposteTicks).toBe(0);
      expect(hit(s, f, o).dodged).toBe(true);
      f.cls.riposteTicks = 5;
      run(s, 5);
      expect(f.cls.riposteTicks).toBe(0);
    }
  });

  it('靠闪避词条躲开怪的攻击，一样得到反隙和空格退冷却', () => {
    const { s, f } = duel('mist');
    const m = dummy(s, 0, 0, 2);
    f.cls.tier = 1;
    f.stats.dodge = 1;
    run(s, 1, { 0: { dash: true, moveX: 1 } });
    f.dashTicks = 0;
    const cd = f.skillCdTicks[0];
    expect([f.cls.riposteTicks, f.cls.evadeTicks]).toEqual([0, 0]);
    s.events.length = 0;
    monsterHitsFighter(s, m, f);
    expect(of(s.events, 'attack')[0]!.dodged).toBe(true);
    expect(f.cls.riposteTicks).toBe(ticks(riposte.seconds));
    expect(f.skillCdTicks[0]).toBe(cd - ticks(riposte.dashRefundSeconds[1]));
  });

  it('别的职业靠词条躲开，什么都不会得到', () => {
    const { s, f, o } = duel('gale');
    f.stats.dodge = 1;
    expect(hit(s, o, f)).toMatchObject({ dodged: true, procs: [] });
    expect(f.cls.riposteTicks).toBe(0);
  });

  it('雾步落地后 2 秒内挨的下一次普攻必定落空（怪的也算），只躲一次；躲不掉必中的和反击', () => {
    const { s, f, o } = duel('mist');
    run(s, 1, { 0: { dash: true, moveX: 1 } });
    run(s, ticks(CLASSES.mist.dash.durationSeconds) - 1);
    expect(f.cls.evadeTicks).toBe(0);
    run(s, 1);
    expect(f.cls.evadeTicks).toBe(ticks(riposte.stepSeconds));
    expect(hit(s, o, f, HIT_COUNTER).dodged).toBe(false);
    expect(hit(s, o, f, HIT_SKILL).dodged).toBe(false);
    o.cls.gust = 3;
    expect(hit(s, o, f).dodged).toBe(false);
    expect(hit(s, o, f)).toMatchObject({ dodged: true, damage: 0, procs: ['evade'] });
    expect(of(s.events, 'class-proc')[0]).toMatchObject({ fighterId: 0, x: f.x, z: f.z });
    expect(hit(s, o, f).dodged).toBe(false);
    f.cls.evadeTicks = 9;
    s.events.length = 0;
    monsterHitsFighter(s, dummy(s, 0, 0, 2), f);
    expect(kinds(s.events)).toEqual(['attack', 'class-proc']);
    expect(f.cls).toMatchObject({ evadeTicks: 0, riposteTicks: ticks(riposte.seconds) });
  });

  it('千雾：普攻、连击、反击、怪的攻击全落空，压过满层风势 / 长风 / 反隙；技能和风暴照样打中', () => {
    const { s, f, o } = duel('mist', 'gale');
    const mist2 = near(s, 2, 2, 0);
    mist2.classId = 'mist';
    f.realmLevel = 3;
    f.cls.fury = 100;
    cast(s, 0, ticks(CLASSES.mist.ult.windupSeconds));
    expect(f.cls.mistTicks).toBe(ticks(CLASSES.mist.ult.durationSeconds));
    o.cls.gust = 3;
    o.cls.galeTicks = 100;
    mist2.cls.riposteTicks = 100;
    const hp = f.hp;
    for (const [a, kind] of [[o, HIT_BASIC], [o, HIT_COMBO], [o, HIT_COUNTER], [mist2, HIT_BASIC]] as const) {
      f.cls.riposteTicks = 0;
      expect(hit(s, a, f, kind)).toMatchObject({ dodged: true, damage: 0, combo: false, counter: false, procs: ['evade'] });
      expect(f.cls.riposteTicks).toBeGreaterThan(0);
    }
    s.events.length = 0;
    monsterHitsFighter(s, dummy(s, 0, 0, 2), f);
    expect(of(s.events, 'attack')[0]!.dodged).toBe(true);
    expect(f.hp).toBe(hp);
    expect(hit(s, o, f, HIT_SKILL).damage).toBeGreaterThan(0);
    const after = f.hp;
    s.circle.radius = s.circle.fromRadius = 1;
    s.circle.damagePercentPerSecond = 6;
    run(s, 1);
    expect(f.hp).toBeLessThan(after);
  });
});

describe('重创：每一种治疗都减半', () => {
  /** 做一件会回血的事，返回回了多少。 */
  const sources: [string, (s: MatchState, f: Fighter, o: Fighter) => void, (f: Fighter, o: Fighter, events: readonly SimEvent[]) => number][] = [
    ['吸血', (s, f, o) => { f.stats.lifesteal = 0.1; hit(s, f, o); }, (_f, _o, ev) => of(ev, 'attack')[0]!.damage * 0.1],
    ['击杀玩家', (s, f, o) => { o.hp = 1; hit(s, f, o); }, (f) => (f.stats.maxHp * KILL_HEAL_PERCENT) / 100],
    ['打死怪', (s, f) => { hit(s, f, dummy(s, 0, 0, 2, 1)); }, (f) => (f.stats.maxHp * MONSTER_KILL_HEAL_PERCENT) / 100],
    ['脱战回血', (s, f) => { f.lastCombatTick = s.tick - ticks(REGEN_DELAY_SECONDS); run(s, 1); }, (f) => (f.stats.maxHp * REGEN_PERCENT_PER_SECOND) / 100 / TICKS_PER_SECOND],
    ['血影冲', (s) => { run(s, 10, { 0: { dash: true, moveZ: 1 } }); }, (f) => f.stats.maxHp * blood.dashHealFraction],
  ];
  it.each(sources)('%s', (_name, act, full) => {
    for (const wounded of [false, true]) {
      const { s, f, o } = duel('bloodpact');
      s.tick = 1000;
      f.lastCombatTick = 1000;
      f.hp = f.stats.maxHp * 0.6;
      if (wounded) f.cls.woundTicks = 300;
      const before = f.hp;
      s.events.length = 0;
      act(s, f, o);
      expect(f.hp - before).toBeCloseTo(full(f, o, s.events) * (wounded ? CLASS_SYSTEM.woundHealFactor : 1), 6);
    }
  });
});

describe('战意', () => {
  const knight = CLASS_SYSTEM.ultRealmLevel;
  it('骑士之前不攒；之后按打掉的血：打人 1% 得 1 点，挨打 1% 得 0.5 点；领主起快 25%', () => {
    for (const [level, factor] of [[0, 0], [knight, 1], [CLASS_SYSTEM.furyFastRealmLevel, 1.25]] as const) {
      const { s, f, o } = duel('cleaver');
      f.realmLevel = o.realmLevel = level;
      o.stats.maxHp = o.hp = 1000;
      const percent = hit(s, f, o).damage / 10;
      expect(f.cls.fury).toBeCloseTo(percent * factor, 6);
      expect(o.cls.fury).toBeCloseTo(percent * 0.5 * factor, 6);
    }
  });

  it('只算实际打掉的：溢出不算，打在护盾上的算；被怪打不给', () => {
    const { s, f, o } = duel('cleaver', 'bloodpact');
    f.realmLevel = o.realmLevel = knight;
    o.stats.maxHp = 1000;
    o.hp = 10;
    o.cls.shield = 10;
    hit(s, f, o);
    expect(o.alive).toBe(false);
    expect(f.cls.fury).toBeCloseTo(2, 6);
    expect(o.cls.fury).toBe(0);
    monsterHitsFighter(s, dummy(s, 0, 0, 2), f);
    expect(f.cls.fury).toBeCloseTo(2, 6);
  });

  it('打死怪按档位给；首领按打掉的血给', () => {
    const { s, f } = duel('cleaver');
    f.realmLevel = knight;
    const seen = new Set<number>();
    for (const m of s.monsters) {
      if (seen.has(m.tier)) continue;
      seen.add(m.tier);
      dummy(s, m.id, 0, 2, m.tier === BOSS_TIER ? 1000 : 1);
      f.cls.fury = 0;
      const e = hit(s, f, m);
      expect(f.cls.fury).toBeCloseTo(m.tier === BOSS_TIER ? e.damage / 10 : CLASS_SYSTEM.furyPerKill[m.tier - 1]!, 6);
      m.alive = false;
    }
    expect(seen.size).toBe(BOSS_TIER);
    // 只剩 1 点血的怪：战意和吸血都只算这 1 点，溢出的不算。
    const boss = dummy(s, s.monsters.find((m) => m.tier === BOSS_TIER)!.id, 0, 2, 1000);
    boss.hp = 1;
    f.cls.fury = 0;
    f.stats.lifesteal = 1;
    f.hp = 1;
    expect(hit(s, f, boss)).toMatchObject({ lifesteal: 1 });
    expect(f.cls.fury).toBeCloseTo(0.1, 6);
  });

  it('攒满的那一下发一次 ult-ready，之后不重复发、不超过上限', () => {
    const { s, f, o } = duel('cleaver');
    f.realmLevel = knight;
    o.stats.maxHp = o.hp = 1000;
    f.cls.fury = 99;
    hit(s, f, o);
    expect(of(s.events, 'ult-ready')).toEqual([{ type: 'ult-ready', fighterId: 0 }]);
    expect(f.cls.fury).toBe(CLASS_SYSTEM.furyMax);
    hit(s, f, o);
    expect(of(s.events, 'ult-ready')).toHaveLength(0);
  });
});

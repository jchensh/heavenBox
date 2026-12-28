/** AI 学会用职业：打不打得过的估算、四个职业各自的空格 / Q / 大招、看见预警会躲（不是每次都躲得掉）、不误伤路人、整局打得完。 */
import { describe, expect, it } from 'vitest';
import { botCanKill, killSeconds } from '../bots.ts';
import { ATTACK_RANGE, BOT_PEACE_SECONDS, CLASS_IDS, CLASS_SYSTEM, CLASSES, FIGHTER_RADIUS, TICKS_PER_SECOND } from '../config.ts';
import { expectedDamage } from '../damage.ts';
import { createMatch, NO_INPUT, stepMatch } from '../match.ts';
import { seedToState } from '../rng.ts';
import { waterBetween } from '../world-water.ts';
import type { ClassId, ClassSkillId, Fighter, MatchState, SimEvent } from '../types.ts';
import { cast, classArena, dummy, hold, near, of, run } from './class-arena.ts';
import { arena, equipFullSet, findBadNumber, makeItem, placeLoot } from './helpers.ts';

const ticks = (s: number) => Math.round(s * TICKS_PER_SECOND);
const REACH = FIGHTER_RADIUS * 2 + ATTACK_RANGE;

/** 开一局要几十毫秒，这里要跑几百个种子：同样的两个职业只开一次，之后复制一份、换个随机数。 */
const arenas = new Map<string, MatchState>();
function freshArena(me: ClassId, foe: ClassId, seed: number): MatchState {
  const key = `${me}-${foe}`;
  if (!arenas.has(key)) arenas.set(key, classArena([me, foe]));
  const s = structuredClone(arenas.get(key)!);
  s.rngState = seedToState(seed);
  return s;
}

/** 0 号是 AI，认定了要打 1 号（真人，给什么输入做什么）；不让它重新想，只看它怎么用职业。双方血厚、1 号不还手。 */
function duel(me: ClassId, dz = 2.4, foe: ClassId = 'gale', seed = 11): { s: MatchState; f: Fighter; o: Fighter } {
  const s = freshArena(me, foe, seed);
  s.tick = 3600;
  const f = s.fighters[0]!;
  const o = near(s, 1, 0, dz);
  hold(o);
  for (const x of [f, o]) x.hp = x.stats.maxHp = 1e5;
  f.isBot = true;
  f.goal = 'fight';
  f.brain.goalId = 1;
  f.brain.nextThinkTick = Infinity;
  f.brain.ultIdleTick = f.brain.ultHoldTick = s.tick;
  return { s, f, o };
}
/** 空格交掉了，10 秒以后才好。 */
function noDash(...list: Fighter[]): void {
  for (const f of list) {
    f.cls.dashCharges = 0;
    f.skillCdTicks[0] = f.cls.dashRechargeTicks = 600;
  }
}
/** 0 号改成打怪：身边站着 n 只盯着它的站桩怪，血很厚。 */
function farming(me: ClassId, n: number, seed = 11): { s: MatchState; f: Fighter; o: Fighter } {
  const d = duel(me, 150, 'gale', seed);
  for (let i = 0; i < n; i++) dummy(d.s, i, (i - (n - 1) / 2) * 0.8, 2.4 + (i % 2) * 0.6).targetFighterId = 0;
  d.f.goal = 'farm';
  d.f.brain.goalId = 0;
  return d;
}
/** 战意满、大招解锁。 */
function charge(f: Fighter): void {
  f.realmLevel = CLASS_SYSTEM.ultRealmLevel;
  f.cls.fury = CLASS_SYSTEM.furyMax;
}
const skills = (events: readonly SimEvent[], id = 0): ClassSkillId[] => of(events, 'cast-start').filter((e) => e.fighterId === id).map((e) => e.skill);
const dashes = (events: readonly SimEvent[], id = 0): number => of(events, 'dash').filter((e) => e.fighterId === id).length;

describe('打不打得过（killSeconds）', () => {
  /** 两个人都在场，属性清零；改动 change 以后，f 砍死 o 要的时间变成原来的几倍。 */
  function change(me: ClassId, foe: ClassId, edit: (f: Fighter, o: Fighter) => void): number {
    const s = classArena([me, foe]);
    const [f, o] = [s.fighters[0]!, s.fighters[1]!];
    for (const x of [f, o]) x.skillCdTicks[1] = 600;
    const before = killSeconds(f, o);
    edit(f, o);
    return killSeconds(f, o) / before;
  }

  it('双方都没有职业：就是“血 ÷ 每刀伤害”，六个属性一概不看', () => {
    const s = arena();
    const [f, o] = [s.fighters[0]!, s.fighters[1]!];
    o.stats.def = 40;
    o.stats.dodge = o.stats.lifesteal = f.stats.crit = 0.3;
    expect(killSeconds(f, o)).toBe(o.hp / expectedDamage(f.stats.atk, 40));
  });

  it('自己的暴击、连击越高越快；对手的闪避、吸血、护盾、眩晕越高越慢', () => {
    for (const k of ['crit', 'combo'] as const) expect(change('cleaver', 'gale', (f) => { f.stats[k] = 0.3; })).toBeLessThan(0.95);
    for (const k of ['dodge', 'lifesteal', 'stun'] as const) expect(change('cleaver', 'gale', (_, o) => { o.stats[k] = 0.2; })).toBeGreaterThan(1.02);
    expect(change('cleaver', 'bloodpact', (_, o) => { o.cls.shield = o.stats.maxHp * 0.1; })).toBeGreaterThan(1.02);
  });

  it('大招好了、Q 好了都算进去；血契中着重创就吸不回来', () => {
    for (const id of CLASS_IDS) {
      expect(change(id, 'cleaver', (f) => { f.skillCdTicks[1] = 0; })).toBeLessThan(1);
      // 大招占一场架的份量看双方的血和攻击（调平衡会动），这里只要求明显更快。
      expect(change(id, 'cleaver', charge)).toBeLessThan(0.96);
    }
    const steal = (o: Fighter) => { o.stats.lifesteal = 0.2; };
    const healthy = change('gale', 'bloodpact', (_, o) => steal(o));
    const wounded = change('gale', 'bloodpact', (_, o) => { steal(o); o.cls.woundTicks = 300; });
    expect(wounded).toBeLessThan(healthy * 0.95);
  });

  it('克制关系：闪避挡得住裁锋，挡不住满层风势；裁锋的重创让血契更好杀', () => {
    const dodge = (_: Fighter, o: Fighter) => { o.stats.dodge = 0.3; };
    expect(change('gale', 'mist', dodge)).toBeLessThan(change('cleaver', 'mist', dodge));
    // 把雾影的攻击调到和裁锋打得一样快，再让血契能吸血：裁锋被拖慢得少一些。
    const time = (me: ClassId, atk: number, steal: number): number => {
      const s = classArena([me, 'bloodpact']);
      const [f, o] = [s.fighters[0]!, s.fighters[1]!];
      for (const x of [f, o]) x.skillCdTicks[1] = 600;
      f.stats.atk = atk;
      o.stats.lifesteal = steal;
      return killSeconds(f, o);
    };
    const same = (60 * time('mist', 60, 0)) / time('cleaver', 60, 0);
    expect(time('mist', same, 0)).toBeCloseTo(time('cleaver', 60, 0), 6);
    expect(time('cleaver', 60, 0.2)).toBeLessThan(time('mist', same, 0.2) * 0.99);
  });

  it('只看不改', () => {
    const s = classArena(['mist', 'bloodpact']);
    charge(s.fighters[0]!);
    const before = JSON.stringify(s);
    killSeconds(s.fighters[0]!, s.fighters[1]!);
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe('打怪的估算（botCanKill）', () => {
  /** 0 号对着一只怪，返回“刚好打得过”的怪攻击力：越大 = 越敢打。 */
  function nerve(id: ClassId, edit: (f: Fighter) => void = () => {}): number {
    const s = classArena([id]);
    const f = s.fighters[0]!;
    edit(f);
    const m = dummy(s, 0, 0, 3, 400);
    let atk = 1;
    while (atk < 500 && (m.atk = atk, botCanKill(s, f, m))) atk++;
    return atk;
  }

  it('会吸血、会闪避、带护盾的敢打更凶的怪；中了重创就收敛', () => {
    const plain = nerve('bloodpact');
    const steal = nerve('bloodpact', (f) => { f.stats.lifesteal = 0.15; });
    expect(steal).toBeGreaterThan(plain);
    expect(nerve('bloodpact', (f) => { f.stats.lifesteal = 0.15; f.cls.woundTicks = 300; })).toBeLessThan(steal);
    expect(nerve('bloodpact', (f) => { f.cls.shield = 200; })).toBeGreaterThan(plain);
    expect(nerve('cleaver', (f) => { f.stats.dodge = 0.3; })).toBeGreaterThan(nerve('cleaver') * 1.2);
  });
});

describe('裁锋', () => {
  it('对手站着、空格交了：砍完一刀接裁决斩，砍中并上重创', () => {
    const { s, f, o } = duel('cleaver');
    noDash(f, o);
    const events = run(s, 60);
    expect(skills(events)).toEqual(['verdict']);
    expect(of(events, 'attack').filter((e) => e.attackerId === 0).map((e) => e.skill).slice(0, 2)).toEqual([false, true]);
    expect(o.cls.woundTicks).toBeGreaterThan(0);
  });

  it('对手横着跑、空格还在：多半先忍着；晕住了、自己也在前摇：马上砍', () => {
    const casts = (edit: (o: Fighter) => void): number => {
      let n = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const { s, f, o } = duel('cleaver', 4, 'gale', seed);
        noDash(f);
        hold(f);
        run(s, 1, { 1: { moveX: 0.5 } });
        o.x = f.x;
        f.cls.cast = null;
        f.skillCdTicks[1] = 0;
        edit(o);
        n += skills(run(s, 3, { 1: { moveX: 0.5 } })).length;
      }
      return n;
    };
    expect(casts(() => {})).toBeLessThan(12);
    expect(casts((o) => { o.stunTicks = 60; })).toBe(40);
    expect(casts((o) => { o.cls.cast = { skill: 'long-gale', ult: true, dirX: 0, dirZ: 1, ticks: 18, totalTicks: 18 }; })).toBe(40);
  });

  it('隔着 8 米：压步贴上去，落地那一刀必暴', () => {
    const { s, f } = duel('cleaver', 8);
    const events = run(s, 40);
    expect(dashes(events)).toBe(1);
    expect(of(events, 'attack').find((e) => e.attackerId === 0)!.crit).toBe(true);
    expect(f.skillCdTicks[0]).toBeGreaterThan(0);
  });

  it('没盯上我的首领就在他身后：不放裁决斩，免得把首领砍醒', () => {
    const { s, f, o } = duel('cleaver');
    noDash(f, o);
    dummy(s, s.monsters.length - 1, 0, 6);
    expect(skills(run(s, 300))).toEqual([]);
  });
});

describe('血契', () => {
  it('血少、身边有敌人：开赤潮；血多先留着，但人一直在眼前也不会留过几秒', () => {
    const start = (hp: number, wound = 0): number => {
      const { s, f } = duel('bloodpact');
      charge(f);
      f.hp = f.stats.maxHp * hp;
      f.cls.woundTicks = wound;
      const t0 = s.tick;
      while (skills(run(s, 1)).length === 0) if (s.tick > t0 + ticks(10)) return Infinity;
      return (s.tick - t0) / TICKS_PER_SECOND;
    };
    expect(start(0.4)).toBeLessThan(1);
    const patient = start(1);
    expect(patient).toBeGreaterThan(3);
    expect(patient).toBeLessThan(6);
    // 中着重创时吸不回来：先等它过去。
    expect(start(0.4, ticks(2.5))).toBeGreaterThan(2);
  });

  it('血不满、怪排成一溜：血影冲穿过去回血；满血不浪费', () => {
    for (const hp of [0.5, 1]) {
      const { s, f } = farming('bloodpact', 0);
      for (let i = 0; i < 3; i++) dummy(s, i, 0, 2.4 + i * 1.6).targetFighterId = 0;
      f.hp = f.stats.maxHp * hp;
      f.skillCdTicks[1] = 1e6;
      f.stats.lifesteal = 0;
      const events = run(s, 30);
      expect(dashes(events)).toBe(hp < 1 ? 1 : 0);
      if (hp < 1) expect(f.hp).toBeGreaterThan(f.stats.maxHp * (hp + 0.08));
    }
  });
});

describe('逐风', () => {
  it('绕着人跑着打：普攻没有断，风势攒得满、打得出来', () => {
    const { s, f, o } = duel('gale');
    let still = 0;
    let far = 0;
    const events: SimEvent[] = [];
    for (let i = 0; i < ticks(15); i++) {
      events.push(...run(s, 1));
      if (f.moveSpeed < 3) still++;
      if (i > 60 && Math.hypot(o.x - f.x, o.z - f.z) > REACH) far++;
    }
    expect(still).toBeLessThan(ticks(15) * 0.15);
    expect(far).toBeLessThan(ticks(15) * 0.25);
    expect(of(events, 'class-proc').filter((e) => e.proc === 'gust').length).toBeGreaterThanOrEqual(2);
    expect(of(events, 'attack').filter((e) => e.attackerId === 0 && !e.skill).length).toBeGreaterThanOrEqual(12);
    expect(skills(events)).toContain('skim');
  });

  it('追人只交一次突进，另一次留着；长风等到贴身了才开', () => {
    // 站在“一次突进差两米够不着”的地方；远的那次站在两次突进刚好够得着的地方。
    const reach = CLASSES.gale.dash.distance;
    const { s, f, o } = duel('gale', reach + 2);
    charge(f);
    const events = run(s, 90, { 1: { moveZ: 1 } });
    expect(dashes(events)).toBe(1);
    expect(f.cls.dashCharges).toBe(1);
    const cast = of(events, 'cast-start')[0]!;
    expect(cast.skill).toBe('long-gale');
    expect(Math.hypot(o.x - f.x, o.z - f.z)).toBeLessThan(REACH + 1);
    // 一次没追上也不接着交第二次；他快死了才值得。
    for (const hp of [1, 0.2]) {
      const far = duel('gale', reach * 2 - 1);
      far.f.skillCdTicks[1] = 1e6;
      far.o.stats.speed = far.f.stats.speed;
      far.o.hp *= hp;
      expect(dashes(run(far.s, 90, { 1: { moveZ: 1 } }))).toBe(hp === 1 ? 1 : 2);
    }
  });

  it('残血逃跑会用突进，但两次之间隔开 1.2 秒以上', () => {
    const { s, f, o } = duel('gale', 5);
    f.brain.nextThinkTick = s.tick + 1;
    f.goal = 'idle';
    f.hp = f.stats.maxHp * 0.1;
    const at: number[] = [];
    for (let i = 0; i < ticks(4); i++) {
      run(s, 1);
      for (const e of s.events) if (e.type === 'dash') at.push(s.tick);
      // 追兵一直跟在身后 6 米。
      o.x = f.x;
      o.z = f.z - 6;
    }
    expect(f.goal).toBe('flee');
    expect(at.length).toBe(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(ticks(1.2));
  });
});

describe('雾影', () => {
  it('对手下一刀要来了：雾步穿过去，那一刀落空，回头打出反隙', () => {
    const { s, f, o } = duel('mist', 2.4, 'cleaver');
    f.attackCdTicks = 40;
    f.skillCdTicks[1] = 1e6;
    o.attackCdTicks = 14;
    const events = run(s, ticks(3), { 1: {} });
    expect(dashes(events)).toBe(1);
    const procs = of(events, 'class-proc').filter((e) => e.fighterId === 0).map((e) => e.proc);
    expect(procs.slice(0, 2)).toEqual(['evade', 'riposte']);
  });

  it('对手正在爆发、或者自己血少：开千雾；平常先留着', () => {
    const opened = (edit: (f: Fighter, o: Fighter) => void): boolean => {
      const { s, f, o } = duel('mist', 2.4, 'gale');
      noDash(f);
      charge(f);
      run(s, 2);
      expect(f.cls.cast).toBe(null);
      edit(f, o);
      return skills(run(s, 30)).includes('thousand-mist');
    };
    expect(opened(() => {})).toBe(false);
    expect(opened((_, o) => { o.cls.galeTicks = 200; })).toBe(true);
    expect(opened((f) => { f.hp = f.stats.maxHp * 0.4; })).toBe(true);
  });
});

describe('大招留给谁', () => {
  it('打小怪：20 秒没碰上人才拿来清一大窝；只有两只就一直留着', () => {
    for (const id of CLASS_IDS) {
      const { s, f } = farming(id, 5);
      charge(f);
      expect(skills(run(s, ticks(19)))).toEqual([]);
      expect(skills(run(s, ticks(6)))[0]).toBe(CLASSES[id].ult.id);
      const few = farming(id, 2);
      charge(few.f);
      for (let i = 0; i < 25; i++) {
        // 每秒回满到“再砍三刀”：只数少，也不肉。
        for (const m of few.s.monsters) if (m.alive) m.hp = few.f.stats.atk * 3;
        expect(skills(run(few.s, ticks(1)))).toEqual([]);
      }
    }
  });

  it('打首领：几秒之内就放', () => {
    for (const id of CLASS_IDS) {
      const { s, f } = farming(id, 0);
      charge(f);
      const boss = dummy(s, s.monsters.length - 1, 0, 3);
      boss.targetFighterId = 0;
      f.brain.goalId = boss.id;
      expect(skills(run(s, ticks(6)))[0]).toBe(CLASSES[id].ult.id);
    }
  });
});

describe('换目标、逃跑不来回掉头', () => {
  /** 0 号是 AI，正在打 0 号怪，刚刚才换到这个目标；1 号是远处的真人。圈半径 300。 */
  function busy(): { s: MatchState; f: Fighter; o: Fighter } {
    const { s, f, o } = farming('cleaver', 1);
    s.tick = 6000;
    f.brain.keepTick = s.tick;
    f.brain.nextThinkTick = s.tick + 1;
    s.monsters[0]!.atk = 1;
    s.monsters[0]!.hp = s.monsters[0]!.maxHp = 200;
    return { s, f, o };
  }

  it('刚换过目标，又冒出一个差不多的：先不换，0.75 秒以后才换', () => {
    const { s, f, o } = busy();
    o.hp = o.stats.maxHp = 200;
    o.z = 12;
    f.stats.speed = 0;
    s.monsters[0]!.hp = s.monsters[0]!.maxHp = 1e5;
    run(s, 40);
    expect(f.goal).toBe('farm');
    run(s, 20);
    expect(f.goal).toBe('fight');
  });

  it('急事不等：残血被怪盯着、强敌靠近、出了圈、决战、人到了跟前、被人打，下一次想就换', () => {
    const next = (edit: (s: MatchState, f: Fighter, o: Fighter) => void): string => {
      const { s, f, o } = busy();
      edit(s, f, o);
      run(s, 1);
      return f.goal;
    };
    expect(next(() => {})).toBe('farm');
    expect(next((_, f) => { f.hp = f.stats.maxHp * 0.2; })).toBe('flee');
    expect(next((_, f, o) => { o.z = 10; o.stats.atk = 5000; f.hp = f.stats.maxHp = 1000; })).toBe('flee');
    expect(next((s) => { s.circle.radius = s.circle.toRadius = 10; s.circle.cx = 60; })).toBe('rotate');
    expect(next((s) => { for (const x of s.fighters) if (x.id > 1) x.alive = false; })).toBe('rotate');
    const weak = (o: Fighter, z: number) => { o.hp = o.stats.maxHp = 200; o.z = z; };
    expect(next((_, _f, o) => weak(o, 5))).toBe('fight');
    expect(next((_, _f, o) => weak(o, 12))).toBe('farm');
    expect(next((s, f, o) => { weak(o, 12); f.lastAttackerId = 1; f.lastAttackerTick = s.tick; f.lastAttackerHits = 5; })).toBe('fight');
  });

  it('一直打到底的决战里，对手离得再远也立刻换成打他', () => {
    const { s, f, o } = busy();
    for (const x of s.fighters) if (x.id > 1) x.alive = false;
    const t = s.tick;
    s.showdown = { startTick: t - 1800, fighterIds: [0, 1], stage: 'hold', fromRadius: 90, arenaRadius: 300, shrinkTick: t - 1200, holdTick: t - 60, closeTick: t + 1200, closedTick: t + 2100 };
    o.z = 20;
    run(s, 1);
    expect(f.goal).toBe('fight');
  });

  it('捡东西的惯性：东西没了、有怪打我，都不守着', () => {
    const next = (edit: (s: MatchState, f: Fighter, id: number) => void): string => {
      const { s, f } = busy();
      // 打得过的怪在远处（会想去打它）；脚边 5 米有一件用不上的，刚决定去捡。
      s.monsters[0]!.z = s.monsters[0]!.homeZ = 30;
      s.monsters[0]!.targetFighterId = -1;
      const l = placeLoot(s, f.x + 5, f.z, makeItem('weapon', 0));
      f.goal = 'loot';
      Object.assign(f.brain, { goalId: l.id, goalLootKind: 'loot' });
      edit(s, f, l.id);
      run(s, 1);
      return f.goal;
    };
    expect(next(() => {})).toBe('loot');
    expect(next((s, _f, id) => { s.loot[id]!.alive = false; })).toBe('farm');
    expect(next((s) => { Object.assign(dummy(s, 1, 0, 3, 200), { atk: 1, targetFighterId: 0 }); })).toBe('farm');
  });

  /** 0 号残血、ago 步之前刚开始朝 +X 逃；空格交掉了。at = 他站的位置。 */
  function fleeing(ago: number, at = { x: 20, z: 0 }): { s: MatchState; f: Fighter } {
    const { s, f } = busy();
    // 怪都刚死，这会儿不会重生。
    for (const m of s.monsters) Object.assign(m, { alive: false, deathTick: s.tick });
    Object.assign(f, at);
    f.goal = 'flee';
    f.skillCdTicks[0] = 1e6;
    Object.assign(f.brain, { goalId: -1, goalX: f.x + 18, goalZ: f.z, fleeX: 1, fleeZ: 0, fleeTick: s.tick - ago, keepTick: s.tick - ago });
    return { s, f };
  }

  it('甩开了威胁：不马上回头，沿原来的方向跑满 1 秒，再去捡脚边的东西', () => {
    const { s, f } = fleeing(30);
    placeLoot(s, f.x - 3, f.z, makeItem('weapon', 5));
    const x = f.x;
    run(s, 28);
    expect(f.goal).toBe('flee');
    expect(f.x - x).toBeGreaterThan(1);
    expect(Math.abs(f.z)).toBeLessThan(0.5);
    run(s, 15);
    expect(f.goal).toBe('loot');
  });

  /** 刚起逃 5 步，threat = 追兵相对他的位置；下一次想完以后往哪跑（单位方向）。 */
  function turnTo(threat: readonly [number, number], edit: (s: MatchState, f: Fighter) => void = () => {}, at?: { x: number; z: number }): [number, number] {
    const { s, f } = fleeing(5, at);
    edit(s, f);
    f.hp = f.stats.maxHp = 1000;
    const o = s.fighters[1]!;
    Object.assign(o, { x: f.x + threat[0], z: f.z + threat[1] });
    o.stats.atk = 5000;
    const from = [f.x, f.z] as const;
    hold(o);
    run(s, 1);
    expect(f.goal).toBe('flee');
    const [dx, dz] = [f.brain.goalX - from[0], f.brain.goalZ - from[1]];
    const d = Math.hypot(dx, dz);
    return [dx / d, dz / d];
  }

  it('刚起逃又算出个大拐弯：先沿老方向跑；老方向撞上他、要出圈，就马上拐', () => {
    // 他在 +X 方向 10 米外，按说该掉头往 -X 跑：离得还远，先不拐。
    expect(turnTo([10, 0])[0]).toBeGreaterThan(0.9);
    // 6 米就挡在脸前了。
    expect(turnTo([6, 0])[0]).toBeLessThan(0);
    // 再往前 8 米就出圈了。
    expect(turnTo([10, 0], (s) => { s.circle.radius = s.circle.toRadius = 70; s.circle.cx = -44; })[0]).toBeLessThan(0);
  });

  it('前面是深水也马上拐', () => {
    const real = createMatch({ seed: 11, humanCount: 0 }).map;
    // 找一处：往 +X 走 8 米会碰到水，自己和背后都是干的。
    let at: { x: number; z: number } | undefined;
    for (let x = -120; x < 120 && at === undefined; x += 2) {
      for (let z = -120; z < 120; z += 4) {
        if (!waterBetween(real, x, z, x + 5, z) && waterBetween(real, x, z, x + 8, z) && !waterBetween(real, x, z, x - 20, z)) {
          at = { x, z };
          break;
        }
      }
    }
    const wet = (s: MatchState) => { s.map.terrain = 'world'; };
    expect(turnTo([10, 0], () => {}, at)[0]).toBeGreaterThan(0.9);
    expect(turnTo([10, 0], wet, at)[0]).toBeLessThan(0.5);
  });

  it('贴着圈边被人从里面堵住：沿着圈边跑，不往他脸上拐', () => {
    // 圈半径 60，他站在 +X 边上（离圈心 52 米），追兵在里面 4 米、偏 -Z 2 米。
    const [x, z] = turnTo([-4, -2], (s) => { s.circle.radius = s.circle.toRadius = 60; s.circle.cx = -32; });
    expect(Math.abs(x)).toBeLessThan(0.2);
    expect(z).toBeGreaterThan(0.9);
  });

  it('圈收到 0 时，转移的目标点不是负零（存成 JSON 再读回来会对不上）', () => {
    const { s, f } = busy();
    Object.assign(f, { x: -30, z: -30 });
    Object.assign(s.circle, { cx: 0, cz: 0, radius: 40, fromRadius: 40, toRadius: 0, shrinking: true, ticksToNextChange: 600 });
    run(s, 1);
    expect(f.goal).toBe('rotate');
    expect([f.brain.goalX, f.brain.goalZ].map((v) => Object.is(v, 0))).toEqual([true, true]);
  });

  it('整局里来回掉头很少见（以前每人每分钟十四五次）', () => {
    const turn = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
    let flips = 0;
    let minutes = 0;
    for (const seed of [2, 5]) {
      const s = createMatch({ seed, humanCount: 0, classes: 'auto' });
      /** 每个人最近 0.8 秒每一步往哪走（没在走 = NaN）。 */
      const tracks = s.fighters.map((): number[] => []);
      while (s.phase === 'running') {
        const from = s.fighters.map((f) => [f.x, f.z] as const);
        stepMatch(s, []);
        for (const f of s.fighters) {
          if (!f.alive) continue;
          minutes += 1 / 3600;
          const dx = f.x - from[f.id]![0];
          const dz = f.z - from[f.id]![1];
          const h = tracks[f.id]!;
          const now = Math.hypot(dx, dz) * TICKS_PER_SECOND > 1 ? Math.atan2(dx, dz) : NaN;
          const last = h[h.length - 1] ?? NaN;
          // 这一步掉了头，而 0.8 秒以内本来就是朝这边走的 = 来回。
          if (turn(last, now) > 2.1) {
            let j = h.length - 1;
            while (j >= 0 && turn(h[j]!, now) > 2.1) j--;
            if (j >= 0 && turn(h[j]!, now) <= Math.PI / 3) flips++;
          }
          h.push(now);
          if (h.length > 48) h.shift();
        }
      }
    }
    expect(flips / minutes).toBeLessThan(4);
  }, 60_000);

  it('逃跑：被两个人夹着、他们左右晃，不会每次想都掉头', () => {
    const { s, f, o } = duel('cleaver', 9, 'cleaver');
    const p = near(s, 2, 0, -9);
    for (const x of [o, p]) {
      x.stats.atk = 5000;
      hold(x);
    }
    f.hp = f.stats.maxHp = 1000;
    f.goal = 'idle';
    f.brain.goalId = -1;
    f.brain.nextThinkTick = s.tick + 1;
    f.skillCdTicks[0] = 1e6;
    let turns = 0;
    let [hx, hz] = [0, 0];
    for (let i = 0; i < 24; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      Object.assign(o, { x: f.x + side, z: f.z + 9 });
      Object.assign(p, { x: f.x + side, z: f.z - 9 });
      run(s, 10);
      expect(f.goal).toBe('flee');
      const [gx, gz] = [f.brain.goalX - f.x, f.brain.goalZ - f.z];
      if (hx * gx + hz * gz < 0) turns++;
      [hx, hz] = [gx, gz];
    }
    expect(turns).toBeLessThanOrEqual(4);
  });
});

describe('挨着打捡东西，不会一开一关搜刮窗口', () => {
  /** 0 号是 AI，穿着一身蓝装，刚被远处的 1 号打过一下；没有别的事可做。 */
  function hit(): { s: MatchState; f: Fighter } {
    const { s, f } = duel('cleaver', 150);
    s.tick = 6000;
    equipFullSet(f, 2);
    f.hp = f.stats.maxHp;
    f.goal = 'idle';
    f.brain.goalId = -1;
    f.brain.nextThinkTick = s.tick + 1;
    Object.assign(f, { lastAttackerId: 1, lastAttackerTick: s.tick, lastAttackerHits: 1 });
    return { s, f };
  }

  it('脚边的遗物第一件不值得冒险、第二件是大提升：先不去翻，等没人打了再搜刮', () => {
    const { s, f } = hit();
    const good = makeItem('armor', 5, [], 902);
    s.bags.push({ id: s.bags.length, alive: true, x: f.x + 1, z: f.z, ownerId: 5, ownerName: '', items: [makeItem('weapon', 1, [], 901), good] });
    expect(of(run(s, 60), 'loot-open').length).toBeLessThanOrEqual(1);
    run(s, ticks(8));
    expect(f.gear.some((g) => g?.uid === 902)).toBe(true);
  });

  it('遗物第一件就是大提升：挨着打也照捡', () => {
    const { s, f } = hit();
    s.bags.push({ id: s.bags.length, alive: true, x: f.x + 1, z: f.z, ownerId: 5, ownerName: '', items: [makeItem('armor', 5, [], 902), makeItem('weapon', 1, [], 901)] });
    run(s, ticks(1.5));
    expect(f.gear.some((g) => g?.uid === 902)).toBe(true);
  });

  it('刚决定去捡一件小东西就挨了打：当场放下，不会被惯性拉回来', () => {
    const { s, f } = hit();
    const l = placeLoot(s, f.x + 1, f.z, makeItem('weapon', 1, [], 901));
    f.goal = 'loot';
    Object.assign(f.brain, { goalId: l.id, goalLootKind: 'loot', keepTick: s.tick });
    expect(of(run(s, 60), 'loot-open').length).toBeLessThanOrEqual(1);
  });
});

describe('放完大招喘口气', () => {
  it('大招放出来以后至少 21 步才起手 Q（不然收招动作当场被切掉）；之后照放不误', () => {
    for (const id of CLASS_IDS) {
      const { s, f, o } = duel(id);
      noDash(f, o);
      charge(f);
      f.hp = f.stats.maxHp * 0.4;
      let released = -1;
      let gap = -1;
      for (let i = 0; i < ticks(12) && gap < 0; i++) {
        const events = run(s, 1);
        f.skillCdTicks[1] = 0;
        if (of(events, 'cast-release').some((e) => e.fighterId === 0 && e.ult)) released = s.tick;
        else if (released >= 0 && skills(events).includes(CLASSES[id].q.id)) gap = s.tick - released;
      }
      expect(gap, id).toBeGreaterThanOrEqual(21);
      expect(gap, id).toBeLessThan(ticks(2));
    }
  });
});

describe('王冠决战', () => {
  /** 决战场里贴身对砍 8 秒，首领趴在对手身后睡着：AI 起手过哪些技能，首领醒了没有。stage = 决战走到哪一步。 */
  function besideBoss(me: ClassId, stage: 'shrink' | 'hold', ult: boolean): { used: ClassSkillId[]; woke: boolean } {
    const { s, f, o } = duel(me);
    const t = s.tick;
    const holdTick = stage === 'hold' ? t - 60 : t + 1200;
    s.showdown = { startTick: t - 1800, fighterIds: [0, 1], stage, fromRadius: 90, arenaRadius: 18, shrinkTick: t - 1200, holdTick, closeTick: holdTick + 1200, closedTick: holdTick + 2100 };
    Object.assign(f, { x: 5.6, z: 0 });
    Object.assign(o, { x: 3.4, z: 0 });
    noDash(f, o);
    if (ult) charge(f);
    f.hp = f.stats.maxHp / 2;
    const boss = dummy(s, s.monsters.length - 1, 0, 0);
    boss.x = boss.homeX = 0;
    const used: ClassSkillId[] = [];
    let woke = false;
    for (let i = 0; i < ticks(8) && used.length === 0; i++) {
      used.push(...skills(run(s, 1)));
      woke ||= boss.targetFighterId >= 0;
    }
    return { used, woke };
  }

  it('等开打的时候对手站着不动：来回踱步，不会站着发愣；也不会踱到他跟前', () => {
    for (const id of CLASS_IDS) {
      const s = classArena(['cleaver', id]);
      const [me, f] = [s.fighters[0]!, s.fighters[1]!];
      for (const o of s.fighters) if (o.id > 1) o.alive = false;
      f.isBot = true;
      f.goal = 'idle';
      s.tick = 30_000;
      f.brain.nextThinkTick = 0;
      Object.assign(me, { x: 0, z: 13 });
      Object.assign(f, { x: 30, z: -10 });
      let [x, z, still, longest, closest, sides] = [f.x, f.z, 0, 0, Infinity, 0];
      let turn = 0;
      const waiting = (): boolean => f.goal !== 'fight';
      for (let i = 0; i < ticks(34) && waiting(); i++) {
        run(s, 1);
        const inside = Math.hypot(f.x, f.z) < 18;
        if (Math.hypot(f.x - x, f.z - z) > 0.5) {
          // 绕着圆心往哪边挪的：正 / 负。
          const side = Math.sign(x * f.z - z * f.x);
          if (inside && side !== turn) sides++;
          if (inside) turn = side;
          [x, z, still] = [f.x, f.z, 0];
        } else if (++still > longest) longest = still;
        closest = Math.min(closest, Math.hypot(f.x - me.x, f.z - me.z));
      }
      expect(longest, id).toBeLessThan(ticks(2));
      expect(sides, id).toBeGreaterThanOrEqual(3);
      expect(closest, id).toBeGreaterThan(12);
    }
  });

  it('决战场到位以后，首领睡在旁边也照放大招；Q 还是避开它', () => {
    for (const id of ['cleaver', 'bloodpact'] as const) {
      expect(besideBoss(id, 'hold', true).used, id).toEqual([CLASSES[id].ult.id]);
      expect(besideBoss(id, 'hold', false), id).toEqual({ used: [], woke: false });
      // 风暴还在收拢：先不去惊动它。
      expect(besideBoss(id, 'shrink', true), id).toEqual({ used: [], woke: false });
    }
  });
});

describe('清怪不误伤路人', () => {
  it('路人站在怪旁边：10 秒里一下技能都没挨到；他走了就放 Q', () => {
    for (const id of CLASS_IDS) {
      const { s, f, o } = farming(id, 4);
      o.x = 20;
      o.z = 4.4;
      const hits = of(run(s, ticks(10)), 'attack').filter((e) => e.attackerId === 0 && e.targetKind === 'fighter');
      expect(hits).toEqual([]);
      o.z = 150;
      f.skillCdTicks[1] = 0;
      expect(skills(run(s, ticks(3)))).toContain(CLASSES[id].q.id);
    }
  });

  it('有职业的开局：前 60 秒没有人打人（全 AI，和旁边有挂机的真人）', () => {
    for (const humanCount of [0, 1]) {
      for (let seed = 30; seed < 38; seed++) {
        const s = createMatch({ seed, humanCount, classes: 'auto' });
        while (s.tick < BOT_PEACE_SECONDS * TICKS_PER_SECOND) {
          stepMatch(s, [NO_INPUT]);
          const pvp = s.events.find((e) => e.type === 'attack' && e.attackerKind === 'fighter' && e.targetKind === 'fighter');
          if (pvp !== undefined) expect.fail(`种子 ${seed} 第 ${s.tick} 步：${JSON.stringify(pvp)}`);
        }
      }
    }
  }, 60_000);
});

describe('看见预警会躲', () => {
  /** 真人 1 号对着 AI 放技能，跑很多个种子：没挨到的比例，和 AI 最早第几步交的空格。 */
  function dodged(caster: ClassId, ult: boolean, dash: boolean): { rate: number; first: number } {
    let away = 0;
    let first = Infinity;
    const N = 150;
    for (let seed = 1; seed <= N; seed++) {
      const { s, f, o } = duel('cleaver', 2.4, caster, seed);
      hold(f);
      f.skillCdTicks[1] = 1e6;
      // 打人时自己也会用压步；这里只看躲。
      f.cls.openingHits = 3;
      f.cls.openingKind = 'fighter';
      f.cls.openingId = 1;
      f.cls.openingTick = s.tick;
      if (!dash) noDash(f);
      if (ult) charge(o);
      const { q, ult: big } = CLASSES[caster];
      const windup = ticks((ult ? big : q).windupSeconds);
      const events: SimEvent[] = [];
      for (let i = 0; i <= windup; i++) {
        const now = i === 0 ? cast(s, 1, 0) : run(s, 1);
        events.push(...now);
        if (dashes(now) > 0) first = Math.min(first, i);
      }
      if (!of(events, 'attack').some((e) => e.attackerId === 1 && e.skill)) away++;
    }
    return { rate: away / N, first };
  }

  it('裁决斩：空格在手能躲掉大约六成，最快也要 0.15 秒才反应过来；空格不在手多半挨打', () => {
    const { rate, first } = dodged('cleaver', false, true);
    expect(rate).toBeGreaterThan(0.45);
    expect(rate).toBeLessThan(0.75);
    expect(first).toBeGreaterThanOrEqual(ticks(0.15));
    expect(dodged('cleaver', false, false).rate).toBeLessThan(0.3);
  });

  it('终裁前摇长：不用空格也走得出去，但照样有三四成反应不过来', () => {
    const { rate } = dodged('cleaver', true, false);
    expect(rate).toBeGreaterThan(0.35);
    expect(rate).toBeLessThan(0.75);
  });

  it('赤潮：反应过来的跑出圈，等它过去再回来；没反应过来的留在里面', () => {
    let out = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const { s, f, o } = duel('cleaver', 2.4, 'bloodpact', seed);
      hold(f);
      f.skillCdTicks[1] = 1e6;
      charge(o);
      cast(s, 1, ticks(2.5));
      const d = Math.hypot(o.x - f.x, o.z - f.z);
      if (d > 6.5) {
        out++;
        run(s, ticks(3.5));
        expect(Math.hypot(o.x - f.x, o.z - f.z)).toBeLessThan(REACH);
      } else expect(d).toBeLessThan(REACH + 1);
    }
    expect(out).toBeGreaterThan(24);
    expect(out).toBeLessThan(48);
  });
});

describe('有职业的全 AI 整局', () => {
  it('打得完、没有坏数；四个职业都真的在用空格、Q、大招，大招很少浪费在小怪身上', () => {
    const use = Object.fromEntries(CLASS_IDS.map((id) => [id, { dash: 0, q: 0, ult: 0, onMonsters: 0, minutes: 0 }])) as Record<ClassId, { dash: number; q: number; ult: number; onMonsters: number; minutes: number }>;
    for (const seed of [3, 21, 77, 404, 1009, 5011]) {
      const s = createMatch({ seed, humanCount: 0, classes: 'auto' });
      const boss = s.monsters.length - 1;
      while (s.phase === 'running' && s.tick < 54_060) {
        stepMatch(s, []);
        for (const e of s.events) {
          if (e.type === 'dash') use[s.fighters[e.fighterId]!.classId!].dash++;
          if (e.type !== 'cast-release') continue;
          const f = s.fighters[e.fighterId]!;
          const u = use[f.classId!];
          if (!e.ult) u.q++;
          else {
            u.ult++;
            // 清怪时放的：没有要打的人，手上的目标也不是首领。
            if (f.goal === 'farm' && f.brain.goalId !== boss && f.targetId !== boss) u.onMonsters++;
          }
        }
      }
      expect(s.phase).toBe('finished');
      expect(findBadNumber(s)).toBe('');
      for (const f of s.fighters) use[f.classId!].minutes += (f.alive ? s.tick : f.deathTick) / 3600;
    }
    let ults = 0;
    let wasted = 0;
    for (const id of CLASS_IDS) {
      const u = use[id];
      expect(u.dash / u.minutes).toBeGreaterThan(2);
      expect(u.q / u.minutes).toBeGreaterThan(1);
      expect(u.ult).toBeGreaterThan(5);
      ults += u.ult;
      wasted += u.onMonsters;
    }
    expect(wasted / ults).toBeLessThan(0.35);
  }, 60_000);

  it('同一个种子跑两遍，结果逐项相同', () => {
    const play = (): string => {
      const s = createMatch({ seed: 9, humanCount: 0, classes: 'auto' });
      while (s.tick < ticks(240)) stepMatch(s, []);
      return JSON.stringify(s.fighters) + s.rngState;
    };
    expect(play()).toBe(play());
  }, 30_000);
});

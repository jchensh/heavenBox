/**
 * 六个战斗属性的结算（strike.ts / combat.ts）：暴击、连击、闪避、眩晕、吸血、反击。
 * 为了不靠运气，测试里直接把 f.stats 里的概率改成 0 或 1（属性上限由 gear.test.ts 另外测）。
 */
import { describe, expect, it } from 'vitest';
import {
  AFFIXES,
  ATTACK_INTERVAL_SECONDS,
  BOSS_STUN_IMMUNE,
  BOSS_TIER,
  COMBO_DAMAGE_MULTIPLIER,
  COUNTER_DAMAGE_MULTIPLIER,
  CRIT_DAMAGE_MULTIPLIER,
  PVP_HIT_MAX_HP_FRACTION,
  SKILL_WHIRLWIND,
  STUN_IMMUNITY_SECONDS,
  STUN_SECONDS,
  TICKS_PER_SECOND,
  WHIRLWIND_CAN_CRIT,
} from '../config.ts';
import { baseItem } from '../items.ts';
import { stepMatch } from '../match.ts';
import { STUN_IMMUNE_TICKS, STUN_TICKS } from '../strike.ts';
import type { Fighter, FighterInput, MatchState, Monster, SimEvent } from '../types.ts';
import { arena, equipFullSet, inp, placeLoot } from './helpers.ts';

type AttackEvent = Extract<SimEvent, { type: 'attack' }>;
const NEVER = 999999;
const ATTACK_CD = Math.round(ATTACK_INTERVAL_SECONDS * TICKS_PER_SECOND);

/** 0 号（a）和 1 号（b）面对面站着；默认 b 的普攻一直在冷却（只看 a 打 b）。 */
function duel(bAttacks = false): { state: MatchState; a: Fighter; b: Fighter } {
  const state = arena();
  const a = state.fighters[0]!;
  const b = state.fighters[1]!;
  b.x = a.x + 2;
  b.z = a.z;
  if (!bAttacks) b.attackCdTicks = NEVER;
  return { state, a, b };
}

/** 把一只怪摆到 (x,z)，满血、不会出手（除非 canAttack）。 */
function putMonster(state: MatchState, tier: number, x: number, z: number, canAttack = false): Monster {
  const m = state.monsters.find((mm) => mm.tier === tier && !mm.alive)!;
  Object.assign(m, { alive: true, hp: m.maxHp, x, z, homeX: x, homeZ: z, targetFighterId: -1, returning: false, attackCdTicks: canAttack ? 0 : NEVER });
  return m;
}

function step(state: MatchState, input: FighterInput = inp(), second?: FighterInput): AttackEvent[] {
  stepMatch(state, [input, second]);
  return state.events.filter((e): e is AttackEvent => e.type === 'attack');
}

const NO_FLAGS = { crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0 };

describe('规则参数', () => {
  it('上限：闪避 ≤ 35%，眩晕 ≤ 0.6 秒且之后有免疫时间，暴击倍数固定', () => {
    expect(AFFIXES.dodge.cap).toBeLessThanOrEqual(0.35);
    expect(AFFIXES.crit.cap).toBeLessThanOrEqual(0.5);
    for (const kind of Object.keys(AFFIXES) as (keyof typeof AFFIXES)[]) expect(AFFIXES[kind].cap).toBeLessThan(1);
    expect(STUN_SECONDS).toBeLessThanOrEqual(0.6);
    expect(STUN_IMMUNITY_SECONDS).toBeGreaterThanOrEqual(2);
    expect(STUN_TICKS).toBe(Math.round(STUN_SECONDS * 60));
    expect(STUN_IMMUNE_TICKS).toBe(STUN_TICKS + STUN_IMMUNITY_SECONDS * 60);
    expect(CRIT_DAMAGE_MULTIPLIER).toBe(1.8);
  });

  it('没有任何属性时：一下普攻就是一条 attack 事件，六个标记全是“没有”', () => {
    const { state } = duel();
    const attacks = step(state);
    expect(attacks.length).toBe(1);
    expect(attacks[0]).toMatchObject({ attackerId: 0, targetId: 1, skill: false, ...NO_FLAGS });
  });
});

describe('暴击', () => {
  it('暴击率 100%：每一下都是 ×1.8，事件带 crit', () => {
    const { state, a, b } = duel();
    a.stats.crit = 1;
    for (let i = 0; i < 5; i++) {
      const hp = b.hp;
      let attacks: AttackEvent[] = [];
      while (attacks.length === 0) attacks = step(state);
      expect(attacks[0]!.crit).toBe(true);
      // 50 × 1.8 = 90，±10%。
      expect(attacks[0]!.damage).toBeGreaterThanOrEqual(81);
      expect(attacks[0]!.damage).toBeLessThanOrEqual(99);
      expect(hp - b.hp).toBe(attacks[0]!.damage);
    }
  });

  it('打怪也能暴击；钢刃回旋每个目标各掷一次', () => {
    const { state, a, b } = duel();
    a.stats.crit = 1;
    const m = putMonster(state, 3, a.x - 2, a.z);
    const attacks = step(state, inp({ whirlwind: true }));
    const ww = attacks.filter((e) => e.skill);
    expect(ww.length).toBe(2);
    expect(WHIRLWIND_CAN_CRIT).toBe(true);
    for (const e of ww) {
      expect(e.crit).toBe(true);
      const base = 50 * SKILL_WHIRLWIND.damageMultiplier * CRIT_DAMAGE_MULTIPLIER;
      expect(e.damage).toBeGreaterThanOrEqual(Math.floor(base * 0.9));
      expect(e.damage).toBeLessThanOrEqual(Math.ceil(base * 1.1));
    }
    expect(m.hp).toBeLessThan(m.maxHp);
    expect(b.hp).toBeLessThan(1000);
  });

  it('暴击率 30% 时，长期命中里大约三成暴击', () => {
    const { state, a, b } = duel();
    a.stats.crit = 0.3;
    let crits = 0;
    let hits = 0;
    for (let i = 0; i < 400 * ATTACK_CD; i++) {
      b.hp = 1000;
      for (const e of step(state)) {
        hits++;
        if (e.crit) crits++;
      }
    }
    expect(hits).toBeGreaterThanOrEqual(399);
    expect(crits / hits).toBeGreaterThan(0.22);
    expect(crits / hits).toBeLessThan(0.38);
  });
});

describe('连击', () => {
  it('连击率 100%：一次普攻打两下（第二下带 combo），不会有第三下，普攻冷却只进一次', () => {
    const { state, a, b } = duel();
    a.stats.combo = 1;
    const attacks = step(state);
    expect(attacks.map((e) => e.combo)).toEqual([false, true]);
    expect(attacks.every((e) => e.attackerId === 0 && e.targetId === 1 && !e.skill)).toBe(true);
    expect(1000 - b.hp).toBe(attacks[0]!.damage + attacks[1]!.damage);
    expect(a.attackCdTicks).toBe(ATTACK_CD);
    const base = 50 * COMBO_DAMAGE_MULTIPLIER;
    expect(attacks[1]!.damage).toBeGreaterThanOrEqual(Math.floor(base * 0.9));
    expect(attacks[1]!.damage).toBeLessThanOrEqual(Math.ceil(base * 1.1));
    // 下一次出手要等满一个普攻间隔。
    let wait = 0;
    while (step(state).length === 0) wait++;
    expect(wait).toBe(ATTACK_CD - 1);
  });

  it('连击那一下也能暴击、能被闪避', () => {
    const { state, a, b } = duel();
    a.stats.combo = 1;
    a.stats.crit = 1;
    expect(step(state).map((e) => e.crit)).toEqual([true, true]);
    b.stats.dodge = 1;
    for (let i = 0; i < ATTACK_CD - 1; i++) step(state);
    const attacks = step(state);
    expect(attacks.map((e) => e.dodged)).toEqual([true, true]);
    expect(attacks.every((e) => e.damage === 0)).toBe(true);
  });

  it('打怪：本体 → 顺劈带到的怪（不算连击）→ 对主目标的连击；钢刃回旋不触发连击', () => {
    const { state, a, b } = duel();
    b.x = -200;
    a.stats.combo = 1;
    a.stats.atk = 10;
    const main = putMonster(state, 3, a.x + 2, a.z);
    const side = putMonster(state, 3, a.x + 2, a.z + 1.5);
    const attacks = step(state);
    expect(attacks.map((e) => [e.targetId, e.combo])).toEqual([[main.id, false], [side.id, false], [main.id, true]]);
    // 钢刃回旋：每个目标只有一下。
    for (let i = 0; i < 5; i++) step(state);
    const ww = step(state, inp({ whirlwind: true }));
    expect(ww.filter((e) => e.skill).length).toBe(2);
    expect(ww.some((e) => e.combo)).toBe(false);
  });

  it('主目标被第一下打死了：不再连击', () => {
    const { state, a, b } = duel();
    a.stats.combo = 1;
    b.hp = 1;
    const attacks = step(state);
    expect(attacks.length).toBe(1);
    expect(b.alive).toBe(false);
  });
});

describe('闪避', () => {
  it('闪避率 100%：普攻落空（damage 0、dodged），不掉血；但出手方照样进冷却，“他打了我”照样记', () => {
    const { state, a, b } = duel();
    b.stats.dodge = 1;
    a.stats.crit = 1;
    a.stats.stun = 1;
    a.stats.lifesteal = 0.2;
    b.stats.counter = 1;
    a.hp = 500;
    const attacks = step(state);
    expect(attacks.length).toBe(1);
    expect(attacks[0]).toMatchObject({ attackerId: 0, targetId: 1, damage: 0, ...NO_FLAGS, dodged: true });
    expect(b.hp).toBe(1000);
    // 闪掉的那一下：不暴击、不晕、不吸血、不触发反击。
    expect(b.stunTicks).toBe(0);
    expect(a.hp).toBe(500);
    expect(a.attackCdTicks).toBe(ATTACK_CD);
    expect(a.lastCombatTick).toBe(state.tick);
    expect(b.lastCombatTick).toBe(state.tick);
    expect(b.lastAttackerId).toBe(0);
    expect(b.lastAttackerTick).toBe(state.tick);
    expect(b.lastAttackerHits).toBe(1);
  });

  it('钢刃回旋不能被闪避；怪物的攻击可以', () => {
    const { state, a, b } = duel();
    b.stats.dodge = 1;
    a.attackCdTicks = NEVER;
    const ww = step(state, inp({ whirlwind: true }));
    expect(ww.length).toBe(1);
    expect(ww[0]).toMatchObject({ skill: true, dodged: false });
    expect(b.hp).toBeLessThan(1000);
    // 怪打 b：全部落空。
    a.x = -150;
    const hp = b.hp;
    const wolf = putMonster(state, 2, b.x + 1.5, b.z, true);
    b.attackCdTicks = NEVER;
    let dodged = 0;
    for (let i = 0; i < 4 * TICKS_PER_SECOND; i++) {
      for (const e of step(state)) {
        if (e.attackerKind !== 'monster') continue;
        expect(e).toMatchObject({ attackerId: wolf.id, targetId: 1, damage: 0, dodged: true });
        dodged++;
      }
    }
    expect(dodged).toBeGreaterThanOrEqual(3);
    expect(b.hp).toBe(hp);
  });

  it('闪避率 35%（上限）时，长期大约躲掉三分之一', () => {
    const { state, b } = duel();
    b.stats.dodge = AFFIXES.dodge.cap;
    let dodged = 0;
    let total = 0;
    for (let i = 0; i < 400 * ATTACK_CD; i++) {
      b.hp = 1000;
      for (const e of step(state)) {
        total++;
        if (e.dodged) dodged++;
      }
    }
    expect(dodged / total).toBeGreaterThan(0.27);
    expect(dodged / total).toBeLessThan(0.43);
  });
});

describe('眩晕', () => {
  it('晕 0.6 秒：不能移动、不普攻、不能放技能；然后有 3 秒免疫', () => {
    const { state, a, b } = duel(true);
    a.stats.stun = 1;
    b.attackCdTicks = 5;
    const attacks = step(state);
    expect(attacks[0]).toMatchObject({ attackerId: 0, stun: true });
    expect(b.stunTicks).toBe(STUN_TICKS);
    expect(b.stunImmuneTicks).toBe(STUN_IMMUNE_TICKS);
    expect(b.targetKind).toBe('none');
    const x = b.x;
    let stunnedSteps = 0;
    while (b.stunTicks > 0) {
      const ev = step(state, inp(), inp({ moveX: 1, dash: true, whirlwind: true }));
      if (b.stunTicks === 0) break;
      stunnedSteps++;
      expect(b.x).toBe(x);
      expect(ev.filter((e) => e.attackerId === 1).length).toBe(0);
      expect(b.skillCdTicks).toEqual([0, 0]);
      expect(b.targetKind).toBe('none');
    }
    expect(stunnedSteps).toBe(STUN_TICKS - 1);
    // 晕完马上能动、能还手。
    expect(b.x).toBeGreaterThan(x);
    expect(b.dashTicks).toBeGreaterThan(0);
  });

  it('不能连控：对面 100% 眩晕率追着打 30 秒，被晕的时间占比 ≤ 0.6 ÷ 3.6', () => {
    const { state, a, b } = duel();
    a.stats.stun = 1;
    a.stats.combo = 1;
    let stunned = 0;
    let stuns = 0;
    const total = 30 * TICKS_PER_SECOND;
    for (let i = 0; i < total; i++) {
      b.hp = 1000;
      for (const e of step(state)) if (e.stun) stuns++;
      if (b.stunTicks > 0) stunned++;
    }
    expect(stuns).toBeGreaterThanOrEqual(7);
    expect(stuns).toBeLessThanOrEqual(Math.ceil(30 / (STUN_SECONDS + STUN_IMMUNITY_SECONDS)) + 1);
    expect(stunned / total).toBeLessThanOrEqual(STUN_SECONDS / (STUN_SECONDS + STUN_IMMUNITY_SECONDS) + 0.005);
  });

  it('钢刃回旋不晕人；冲刺中的人打不到也晕不到', () => {
    const { state, a, b } = duel();
    a.stats.stun = 1;
    a.attackCdTicks = NEVER;
    const ww = step(state, inp({ whirlwind: true }));
    expect(ww[0]).toMatchObject({ skill: true, stun: false });
    expect(b.stunTicks).toBe(0);
    a.attackCdTicks = 0;
    const dash = step(state, inp(), inp({ moveZ: 1, dash: true }));
    expect(dash.length).toBe(0);
    expect(b.stunTicks).toBe(0);
  });

  it('小怪会被晕（晕着不动不打），首领免疫', () => {
    const { state, a, b } = duel();
    b.x = -200;
    a.stats.stun = 1;
    a.stats.atk = 5;
    const wolf = putMonster(state, 2, a.x + 2, a.z, true);
    wolf.attackCdTicks = 3;
    const attacks = step(state);
    expect(attacks[0]).toMatchObject({ targetKind: 'monster', targetId: wolf.id, stun: true });
    expect(wolf.stunTicks).toBe(STUN_TICKS);
    const hp = a.hp;
    for (let i = 0; i < STUN_TICKS - 1; i++) {
      const ev = step(state);
      expect(ev.filter((e) => e.attackerKind === 'monster').length).toBe(0);
    }
    expect(a.hp).toBe(hp);
    // 晕完就咬人。
    let bitten = false;
    for (let i = 0; i < 10 && !bitten; i++) bitten = step(state).some((e) => e.attackerKind === 'monster');
    expect(bitten).toBe(true);
    // 首领。
    expect(BOSS_STUN_IMMUNE).toBe(true);
    wolf.alive = false;
    const boss = putMonster(state, BOSS_TIER, a.x + 3.5, a.z);
    a.attackCdTicks = 0;
    const onBoss = step(state);
    expect(onBoss[0]).toMatchObject({ targetId: boss.id, stun: false });
    expect(boss.stunTicks).toBe(0);
  });
});

describe('吸血', () => {
  it('回 吸血比例 × 实际打掉的血，不超过自己缺的血；事件里是整数', () => {
    const { state, a, b } = duel();
    a.stats.lifesteal = 0.2;
    a.hp = 500;
    const [e] = step(state);
    expect(e!.lifesteal).toBe(Math.round(e!.damage * 0.2));
    expect(a.hp).toBeCloseTo(500 + e!.damage * 0.2, 6);
    // 满血：不回，事件里是 0。
    a.hp = a.stats.maxHp;
    for (let i = 0; i < ATTACK_CD - 1; i++) step(state);
    expect(step(state)[0]!.lifesteal).toBe(0);
    expect(a.hp).toBe(a.stats.maxHp);
    // 只差 3 点血：只回 3 点。
    a.hp = a.stats.maxHp - 3;
    for (let i = 0; i < ATTACK_CD - 1; i++) step(state);
    expect(step(state)[0]!.lifesteal).toBe(3);
    expect(a.hp).toBe(a.stats.maxHp);
    expect(b.alive).toBe(true);
  });

  it('补刀只按对方剩下的血算（打死残血的人不会吸一大口）；打怪、钢刃回旋也吸', () => {
    const { state, a, b } = duel();
    a.stats.lifesteal = 0.2;
    a.hp = 100;
    b.hp = 10;
    // 把击杀回血的影响单独算：这里只看事件里的吸血量。
    const [e] = step(state);
    expect(b.alive).toBe(false);
    expect(e!.lifesteal).toBe(2);
    a.hp = 100;
    a.attackCdTicks = NEVER;
    const m = putMonster(state, 3, a.x - 2, a.z);
    const [ww] = step(state, inp({ whirlwind: true }));
    expect(ww).toMatchObject({ skill: true, targetKind: 'monster', targetId: m.id });
    expect(ww!.lifesteal).toBe(Math.round(ww!.damage * 0.2));
  });
});

describe('反击', () => {
  it('反击率 100%：被普攻打中立刻还一下（counter），不占自己的普攻冷却，也没有“反击的反击”', () => {
    const { state, a, b } = duel();
    a.stats.counter = 1;
    b.stats.counter = 1;
    const attacks = step(state);
    expect(attacks.map((e) => [e.attackerId, e.targetId, e.counter])).toEqual([[0, 1, false], [1, 0, true]]);
    expect(1000 - a.hp).toBe(attacks[1]!.damage);
    const base = 50 * COUNTER_DAMAGE_MULTIPLIER;
    expect(attacks[1]!.damage).toBeGreaterThanOrEqual(Math.floor(base * 0.9));
    expect(attacks[1]!.damage).toBeLessThanOrEqual(Math.ceil(base * 1.1));
    expect(b.attackCdTicks).toBe(NEVER - 1);
    expect(b.lastAttackTick).toBe(state.tick);
    // a 也因此记下“b 打了我”。
    expect(a.lastAttackerId).toBe(1);
  });

  it('连击那一下不触发反击：一次普攻最多 3 下（本体、反击、连击）', () => {
    const { state, a, b } = duel();
    a.stats.combo = 1;
    a.stats.counter = 1;
    b.stats.counter = 1;
    b.stats.combo = 1;
    const attacks = step(state);
    expect(attacks.map((e) => [e.attackerId, e.counter, e.combo])).toEqual([[0, false, false], [1, true, false], [0, false, true]]);
  });

  it('反击不能被闪避、不晕人，但能暴击、能吸血', () => {
    const { state, a, b } = duel();
    b.stats.counter = 1;
    b.stats.stun = 1;
    b.stats.crit = 1;
    b.stats.lifesteal = 0.2;
    a.stats.dodge = 1;
    const attacks = step(state);
    expect(attacks[1]).toMatchObject({ attackerId: 1, counter: true, dodged: false, stun: false, crit: true });
    expect(attacks[1]!.lifesteal).toBeGreaterThan(0);
    expect(a.stunTicks).toBe(0);
    expect(a.hp).toBeLessThan(1000);
  });

  it('钢刃回旋不触发反击；被晕着、正在搜刮的人不反击', () => {
    const { state, a, b } = duel();
    b.stats.counter = 1;
    a.attackCdTicks = NEVER;
    expect(step(state, inp({ whirlwind: true })).length).toBe(1);
    // 被晕着。
    a.attackCdTicks = 0;
    b.stunTicks = 20;
    b.stunImmuneTicks = 200;
    expect(step(state).length).toBe(1);
    // 这一下把 b 打晕：晕上了就不反击。
    b.stunTicks = 0;
    b.stunImmuneTicks = 0;
    a.stats.stun = 1;
    a.attackCdTicks = 0;
    const stunHit = step(state);
    expect(stunHit.length).toBe(1);
    expect(stunHit[0]!.stun).toBe(true);
    // 搜刮中。
    a.stats.stun = 0;
    while (b.stunTicks > 0) step(state);
    placeLoot(state, b.x + 1, b.z, baseItem('weapon', 1, 1));
    a.attackCdTicks = NEVER;
    step(state, inp(), inp({ interact: true }));
    expect(b.looting).not.toBeNull();
    a.attackCdTicks = 0;
    const onLooter = step(state);
    expect(onLooter.length).toBe(1);
    expect(onLooter[0]).toMatchObject({ attackerId: 0, targetId: 1, counter: false });
    expect(b.looting).not.toBeNull();
  });

  it('怪打我，我也能反击它（反击不会把怪打晕）', () => {
    const { state, a, b } = duel();
    b.x = -200;
    a.stats.counter = 1;
    a.stats.stun = 1;
    a.attackCdTicks = NEVER;
    const boss = putMonster(state, BOSS_TIER, a.x + 3.5, a.z, true);
    const wolf = putMonster(state, 2, a.x - 1.5, a.z, true);
    const attacks = step(state);
    const counters = attacks.filter((e) => e.counter);
    expect(counters.length).toBe(2);
    expect(counters.map((e) => e.targetId).sort()).toEqual([wolf.id, boss.id].sort());
    expect(counters.every((e) => e.attackerKind === 'fighter' && e.attackerId === 0 && e.targetKind === 'monster' && !e.stun)).toBe(true);
    expect(wolf.stunTicks).toBe(0);
    // 每条反击都紧跟在怪打我的那一下后面。
    for (let i = 0; i < attacks.length; i++) {
      if (attacks[i]!.counter) expect(attacks[i - 1]!.attackerKind).toBe('monster');
    }
  });
});

describe('同装备单挑：带满词条也不会被秒', () => {
  it('双方暴击 / 连击 / 反击全部触发的极端一步：一方一步之内掉的血 ≤ 最大生命的 35%（不含钢刃回旋叠加）', () => {
    for (const [rarity, realm] of [[-1, 0], [2, 2], [4, 4], [5, 5], [7, 8]] as const) {
      const { state, a, b } = duel(true);
      equipFullSet(a, rarity, realm);
      equipFullSet(b, rarity, realm);
      for (const f of [a, b]) Object.assign(f.stats, { crit: 1, combo: 1, counter: 1 });
      stepMatch(state, []);
      const toB = state.events.filter((e): e is AttackEvent => e.type === 'attack' && e.targetId === 1).reduce((s, e) => s + e.damage, 0);
      const biggest = Math.max(...state.events.filter((e): e is AttackEvent => e.type === 'attack').map((e) => e.damage));
      // b 这一步挨了：a 的本体 + a 的连击 + a 的反击，三下全暴击。
      expect(toB / b.stats.maxHp, `品质 ${rarity}`).toBeLessThanOrEqual(0.35);
      expect(biggest / b.stats.maxHp).toBeLessThan(0.15);
    }
  });

  it('钢刃回旋暴击是最重的一下：同装备时不超过最大生命的 35%', () => {
    for (const [rarity, realm] of [[-1, 0], [0, 0], [2, 2], [4, 4], [5, 5], [6, 6], [7, 8]] as const) {
      const { state, a, b } = duel();
      equipFullSet(a, rarity, realm);
      equipFullSet(b, rarity, realm);
      a.stats.crit = 1;
      a.attackCdTicks = NEVER;
      const [ww] = step(state, inp({ whirlwind: true }));
      expect(ww!.crit).toBe(true);
      expect(ww!.damage / b.stats.maxHp, `品质 ${rarity}`).toBeLessThanOrEqual(0.35);
    }
  });
});

describe('装备差距很大时也不会一下秒人：玩家打玩家的单次伤害封顶', () => {
  it('前提：封顶在同装备最重一下（35%）之上、明显低于 100%', () => {
    expect(PVP_HIT_MAX_HP_FRACTION).toBeGreaterThanOrEqual(0.35);
    expect(PVP_HIT_MAX_HP_FRACTION).toBeLessThanOrEqual(0.5);
  });

  it('一身烬冠 + 领主高阶对白板放暴击钢刃回旋：最多打掉对方最大生命的封顶比例，人还活着', () => {
    const { state, a, b } = duel();
    equipFullSet(a, 7, 8);
    a.stats.crit = 1;
    a.attackCdTicks = NEVER;
    const cap = Math.round(b.stats.maxHp * PVP_HIT_MAX_HP_FRACTION);
    // 不封顶的话这一下远超对方的血量。
    expect(a.stats.atk * SKILL_WHIRLWIND.damageMultiplier * 0.9).toBeGreaterThan(b.stats.maxHp);
    const [ww] = step(state, inp({ whirlwind: true }));
    expect(ww!.crit).toBe(true);
    expect(ww!.damage).toBe(cap);
    expect(b.alive).toBe(true);
    expect(b.hp).toBeCloseTo(b.stats.maxHp - cap, 6);
  });

  it('普攻、连击、反击也封顶；吸血按封顶后的伤害算', () => {
    const { state, a, b } = duel();
    equipFullSet(a, 7, 8);
    a.stats.atk = 5000;
    a.stats.combo = 1;
    a.stats.lifesteal = 0.1;
    a.hp = 1;
    const cap = Math.round(b.stats.maxHp * PVP_HIT_MAX_HP_FRACTION);
    const attacks = step(state);
    expect(attacks.length).toBe(2);
    expect(attacks.map((e) => e.damage)).toEqual([cap, cap]);
    expect(attacks[0]!.lifesteal).toBe(Math.round(cap * 0.1));
    expect(b.alive).toBe(true);
  });

  it('只限玩家打玩家：打怪不封顶（首领照样能被一刀砍掉一大截）', () => {
    const { state, a, b } = duel();
    b.x = a.x + 100;
    a.stats.atk = 3000;
    const boss = putMonster(state, BOSS_TIER, a.x + 2.5, a.z);
    const [hit] = step(state);
    expect(hit!.targetKind).toBe('monster');
    expect(hit!.damage).toBeGreaterThan(boss.maxHp * PVP_HIT_MAX_HP_FRACTION);
  });
});

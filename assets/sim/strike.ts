/**
 * “打一下”的结算：暴击、闪避、吸血、眩晕、反击都在这里（玩家打玩家、玩家打怪、怪打玩家共用）。
 * 规则表见 CONTRACT-R3.md 第 4 节。所有概率都用种子随机数掷；属性为 0 时不掷（不消耗随机数）。
 *
 * 一次普攻最多变成 3 下：本体、连击（combat.ts 负责掷）、对方的反击（这里掷）。
 * 没有“反击的反击”，也没有“连击的连击”。
 * 职业机制（必暴、风势、反隙、雾步……）的判断都在 class-rules.ts，这里只决定它们插在哪一步；没有职业的人每一处都等于没插。
 */
import {
  BOSS_STUN_IMMUNE,
  BOSS_TIER,
  type ClassSkillConfig,
  COMBO_DAMAGE_MULTIPLIER,
  COUNTER_DAMAGE_MULTIPLIER,
  PVP_HIT_MAX_HP_FRACTION,
  SKILL_WHIRLWIND,
  STUN_IMMUNITY_SECONDS,
  STUN_SECONDS,
  TICKS_PER_SECOND,
  WHIRLWIND_CAN_CRIT,
} from './config.ts';
import {
  applySkillDebuffs,
  boostMultiplier,
  cancelCast,
  countOpening,
  evadeByClass,
  fireProc,
  healFighter,
  inLongGale,
  landCrit,
  lifestealOf,
  onDodged,
  readyBoost,
  skillHitCount,
} from './class-rules.ts';
import { hurtFighter, hurtMonster, noteAttacker, rollDamage } from './damage.ts';
import { nextFloat } from './rng.ts';
import type { AttackFlags, Fighter, MatchState, Monster, SimEvent } from './types.ts';

/** 这一下是什么（决定能不能被闪避 / 打晕 / 触发反击，以及伤害倍数）。 */
export type HitKind = 0 | 1 | 2 | 3 | 4;
/** 普攻打主目标。 */
export const HIT_BASIC: HitKind = 0;
/** 普攻顺劈带到的其他怪。 */
export const HIT_CLEAVE: HitKind = 1;
/** 连击多打的那一下。 */
export const HIT_COMBO: HitKind = 2;
/** 反击打的那一下。 */
export const HIT_COUNTER: HitKind = 3;
/** 钢刃回旋，和职业的 Q / 大招。 */
export const HIT_SKILL: HitKind = 4;

export const STUN_TICKS = Math.round(STUN_SECONDS * TICKS_PER_SECOND);
export const STUN_IMMUNE_TICKS = STUN_TICKS + Math.round(STUN_IMMUNITY_SECONDS * TICKS_PER_SECOND);

type AttackEvent = Extract<SimEvent, { type: 'attack' }>;

/** 发一条 attack 事件（六个标记先全写“没有”，结算过程中再改），返回它。 */
function pushAttack(
  state: MatchState,
  attackerKind: 'fighter' | 'monster',
  attackerId: number,
  targetKind: 'fighter' | 'monster',
  targetId: number,
  damage: number,
  x: number,
  z: number,
  kind: HitKind,
): AttackEvent & AttackFlags {
  const e: AttackEvent = {
    type: 'attack', attackerKind, attackerId, targetKind, targetId, damage, x, z, skill: kind === HIT_SKILL,
    crit: false, dodged: false, combo: kind === HIT_COMBO, counter: kind === HIT_COUNTER, stun: false, lifesteal: 0,
  };
  state.events.push(e);
  return e;
}

/** 伤害倍数（乘在攻击力上）。skill = 哪个职业技能，null = 旧的钢刃回旋。 */
function hitMultiplier(kind: HitKind, skill: ClassSkillConfig | null): number {
  if (kind === HIT_SKILL) return skill === null ? SKILL_WHIRLWIND.damageMultiplier : skill.damageMultiplier;
  if (kind === HIT_COMBO) return COMBO_DAMAGE_MULTIPLIER;
  if (kind === HIT_COUNTER) return COUNTER_DAMAGE_MULTIPLIER;
  return 1;
}

/** 掷暴击：返回这一下的暴击倍数（1 = 没暴击）。sure = 必暴，不掷。 */
function rollCrit(state: MatchState, a: Fighter, kind: HitKind, sure: boolean): number {
  if (!sure) {
    if (kind === HIT_SKILL && !WHIRLWIND_CAN_CRIT) return 1;
    const crit = a.stats.crit;
    if (crit <= 0 || nextFloat(state) >= crit) return 1;
  }
  return landCrit(a);
}

/** 吸血：回 lifesteal × 实际打掉的血（含打在护盾上的），不超过自己缺的血；返回实际回的生命，四舍五入成整数（事件用）。 */
function applyLifesteal(a: Fighter, dealt: number, skill: ClassSkillConfig | null): number {
  if (!a.alive || a.stats.lifesteal <= 0) return 0;
  return Math.round(healFighter(a, lifestealOf(a) * (skill === null ? 1 : skill.lifestealFactor) * dealt, true));
}

/**
 * 玩家 a 打玩家 t 一下（调用方保证双方都活着、t 不在冲刺免疫中）。返回 false = 被闪避了。
 *  - 普攻本体 / 连击：能被闪避、能打晕；普攻本体还能触发 t 的反击；
 *  - 反击 / 钢刃回旋：不能被闪避、不晕人、不触发反击；
 *  - 四种都能暴击、能吸血（钢刃回旋的暴击看 WHIRLWIND_CAN_CRIT）。
 * 不动 a 的普攻冷却和目标（由调用方管）。skill = 职业的 Q / 大招（kind 是 HIT_SKILL）；null = 别的。
 */
export function fighterHitsFighter(state: MatchState, a: Fighter, t: Fighter, kind: HitKind, skill: ClassSkillConfig | null = null): boolean {
  const tick = state.tick;
  // 职业技能的出手动作从放出来那一步算起（class-rules.ts 已经记过），赤潮后面的每一跳不重新挥一次。
  if (skill === null) a.lastAttackTick = tick;
  a.lastCombatTick = tick;
  const basicLike = kind === HIT_BASIC || kind === HIT_COMBO;
  const boost = readyBoost(a, kind);

  // 1. 闪避：整下落空，但“他打了我”照样记。
  if (kind !== HIT_SKILL) {
    const sureHit = boost !== null || (basicLike && inLongGale(a));
    const evaded = evadeByClass(t, kind, sureHit);
    if (evaded || (basicLike && !sureHit && t.stats.dodge > 0 && nextFloat(state) < t.stats.dodge)) {
      const e = pushAttack(state, 'fighter', a.id, 'fighter', t.id, 0, t.x, t.z, kind);
      e.dodged = true;
      e.combo = false;
      e.counter = false;
      if (evaded) fireProc(state, t, 'evade', t.x, t.z);
      t.lastCombatTick = tick;
      noteAttacker(t, a.id, tick);
      onDodged(t);
      return false;
    }
  }

  // 2. 伤害（含暴击）。
  const opening = countOpening(a, kind, 'fighter', t.id, tick);
  const critMult = rollCrit(state, a, kind, opening);
  let dmg = rollDamage(state, a.stats.atk * hitMultiplier(kind, skill) * boostMultiplier(a, boost), t.stats.def, critMult);
  // 单次伤害封顶（按目标的最大生命）：装备差距再大也不会一下秒人。持续型大招的每一跳平分这个顶，加起来也不超过它。
  let cap = Math.round(t.stats.maxHp * PVP_HIT_MAX_HP_FRACTION);
  if (skill !== null) cap = Math.floor(cap / skillHitCount(skill));
  if (dmg > cap) dmg = cap < 1 ? 1 : cap;
  const e = pushAttack(state, 'fighter', a.id, 'fighter', t.id, dmg, t.x, t.z, kind);
  e.crit = critMult !== 1;
  if (boost !== null || opening) fireProc(state, a, boost ?? 'opening', t.x, t.z);

  // 3. 吸血按“实际打掉的血”算，然后扣血（attack 事件已经排在可能的死亡事件前面）。
  const left = t.hp + t.cls.shield;
  e.lifesteal = applyLifesteal(a, dmg < left ? dmg : left, skill);
  hurtFighter(state, t, dmg, 'fighter', a.id);
  if (state.phase !== 'running' || !t.alive) return true;
  if (skill !== null) applySkillDebuffs(t, skill);

  // 4. 眩晕（有免疫窗口，不能连控），然后是 t 的反击。
  if (basicLike && a.stats.stun > 0 && t.stunImmuneTicks === 0 && nextFloat(state) < a.stats.stun) {
    t.stunTicks = STUN_TICKS;
    t.stunImmuneTicks = STUN_IMMUNE_TICKS;
    t.targetKind = 'none';
    t.targetId = -1;
    e.stun = true;
    cancelCast(state, t);
  }
  if (kind === HIT_BASIC) tryCounterFighter(state, t, a);
  return true;
}

/** t 刚挨了 a 的一下普攻：没被晕、没在搜刮、没在冲刺才掷反击，掷中就立刻还 a 一下。 */
function tryCounterFighter(state: MatchState, t: Fighter, a: Fighter): void {
  if (!a.alive || t.stunTicks > 0 || t.looting !== null || t.dashTicks > 0) return;
  const counter = t.stats.counter;
  if (counter <= 0 || nextFloat(state) >= counter) return;
  fighterHitsFighter(state, t, a, HIT_COUNTER);
}

/**
 * 玩家 a 打怪物 m 一下。怪物没有闪避 / 反击；能暴击、能吸血；
 * 普攻本体 / 顺劈 / 连击能把怪打晕（首领免疫），反击和钢刃回旋不晕。
 */
export function fighterHitsMonster(state: MatchState, a: Fighter, m: Monster, kind: HitKind, skill: ClassSkillConfig | null = null): void {
  const tick = state.tick;
  if (skill === null) a.lastAttackTick = tick;
  a.lastCombatTick = tick;
  const boost = readyBoost(a, kind);
  const opening = countOpening(a, kind, 'monster', m.id, tick);
  const critMult = rollCrit(state, a, kind, opening);
  const dmg = rollDamage(state, a.stats.atk * hitMultiplier(kind, skill) * boostMultiplier(a, boost), 0, critMult);
  const e = pushAttack(state, 'fighter', a.id, 'monster', m.id, dmg, m.x, m.z, kind);
  e.crit = critMult !== 1;
  if (boost !== null || opening) fireProc(state, a, boost ?? 'opening', m.x, m.z);
  e.lifesteal = applyLifesteal(a, dmg < m.hp ? dmg : m.hp, skill);
  hurtMonster(state, m, dmg, a);
  if (!m.alive) return;
  if (
    (kind === HIT_BASIC || kind === HIT_CLEAVE || kind === HIT_COMBO) &&
    a.stats.stun > 0 &&
    m.stunImmuneTicks === 0 &&
    !(BOSS_STUN_IMMUNE && m.tier === BOSS_TIER) &&
    nextFloat(state) < a.stats.stun
  ) {
    m.stunTicks = STUN_TICKS;
    m.stunImmuneTicks = STUN_IMMUNE_TICKS;
    e.stun = true;
  }
}

/**
 * 怪物 m 打玩家 t 一下（调用方保证 t 活着、不在冲刺免疫中）。
 * 怪物不暴击；t 可以闪避；打中以后 t 没被晕、没在搜刮就可以反击这只怪。
 */
export function monsterHitsFighter(state: MatchState, m: Monster, t: Fighter): void {
  const tick = state.tick;
  const evaded = evadeByClass(t, HIT_BASIC, false);
  if (evaded || (t.stats.dodge > 0 && nextFloat(state) < t.stats.dodge)) {
    const e = pushAttack(state, 'monster', m.id, 'fighter', t.id, 0, t.x, t.z, HIT_BASIC);
    e.dodged = true;
    if (evaded) fireProc(state, t, 'evade', t.x, t.z);
    t.lastCombatTick = tick;
    onDodged(t);
    return;
  }
  const dmg = rollDamage(state, m.atk, t.stats.def);
  pushAttack(state, 'monster', m.id, 'fighter', t.id, dmg, t.x, t.z, HIT_BASIC);
  hurtFighter(state, t, dmg, 'monster', m.id);
  if (state.phase !== 'running' || !t.alive) return;
  if (t.stunTicks > 0 || t.looting !== null || t.dashTicks > 0) return;
  const counter = t.stats.counter;
  if (counter <= 0 || nextFloat(state) >= counter) return;
  fighterHitsMonster(state, t, m, HIT_COUNTER);
}

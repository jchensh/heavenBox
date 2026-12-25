/**
 * 伤害结算与死亡处理（玩家、怪物共用）。
 */
import { absorbWithShield, clearClassOnDeath, gainFury, healFighter } from './class-rules.ts';
import {
  BOSS_TIER,
  CLASS_SYSTEM,
  DAMAGE_VARIANCE,
  DEF_CONSTANT,
  FIGHTER_HOSTILE_SECONDS,
  KILL_HEAL_PERCENT,
  MONSTER_KILL_HEAL_PERCENT,
  MONSTER_TIERS,
  TICKS_PER_SECOND,
} from './config.ts';
import { dropFighterBag, dropMonsterLoot } from './loot.ts';
import { closeLooting } from './looting.ts';
import { nextFloat } from './rng.ts';
import type { Fighter, MatchState, Monster, SimEvent } from './types.ts';

const HOSTILE_TICKS = Math.round(FIGHTER_HOSTILE_SECONDS * TICKS_PER_SECOND);

/** o 是不是“刚打过 f”（FIGHTER_HOSTILE_SECONDS 秒以内）。 */
export function wasHitBy(f: Fighter, o: Fighter, tick: number): boolean {
  return f.lastAttackerId === o.id && tick - f.lastAttackerTick <= HOSTILE_TICKS;
}

/** 凋零风暴杀人时显示的名字。 */
export const CIRCLE_KILLER_NAME = '凋零风暴';

/** 不带随机浮动的期望伤害：攻击 × 100 / (100 + 防御)。 */
export function expectedDamage(atk: number, def: number): number {
  return (atk * DEF_CONSTANT) / (DEF_CONSTANT + def);
}

/** 实际伤害：期望伤害 × (0.9 ～ 1.1) 的随机浮动 × 暴击倍数（没暴击传 1），四舍五入，至少 1。 */
export function rollDamage(state: MatchState, atk: number, def: number, critMultiplier = 1): number {
  const variance = 1 - DAMAGE_VARIANCE + 2 * DAMAGE_VARIANCE * nextFloat(state);
  const dmg = Math.round(expectedDamage(atk, def) * variance * critMultiplier);
  return dmg < 1 ? 1 : dmg;
}

/**
 * 记下“谁刚打了我、连着打了几下”（被我闪避掉的那一下也算）。
 * 换了人、或者两下之间隔了 FIGHTER_HOSTILE_SECONDS 以上，就从 1 重新数。
 */
export function noteAttacker(target: Fighter, attackerId: number, tick: number): void {
  if (target.lastAttackerId === attackerId && tick - target.lastAttackerTick <= HOSTILE_TICKS) {
    target.lastAttackerHits++;
  } else {
    target.lastAttackerId = attackerId;
    target.lastAttackerHits = 1;
  }
  target.lastAttackerTick = tick;
}

export function countAlive(state: MatchState): number {
  let n = 0;
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) if (fighters[i]!.alive) n++;
  return n;
}

/** 比赛结束：给冠军记第 1 名，发事件。 */
export function finishMatch(state: MatchState, winnerId: number): void {
  state.phase = 'finished';
  state.winnerId = winnerId;
  const w = state.fighters[winnerId];
  if (w !== undefined) w.rank = 1;
  state.events.push({ type: 'match-end', winnerId });
}

/**
 * 玩家死亡。名次 = 死的时候还活着几个人（含自己）。
 * 顺序：（正在前摇）cast-cancel →（正在搜刮）关窗 → fighter-death（带 bagId）→ 装备装进遗物掉在脚下（bag-drop）→（只剩一人）match-end。
 * gear 清空；stats / power / exp / realmLevel 保留死前的数值，方便结算界面展示。
 */
export function killFighter(
  state: MatchState,
  f: Fighter,
  killerKind: 'fighter' | 'monster' | 'circle',
  killerId: number,
): void {
  if (!f.alive) return;
  const rank = countAlive(state);
  let killerName = CIRCLE_KILLER_NAME;
  if (killerKind === 'fighter') {
    const k = state.fighters[killerId]!;
    killerName = k.name;
    k.kills++;
    if (k.alive) healFighter(k, (k.stats.maxHp * KILL_HEAL_PERCENT) / 100);
  } else if (killerKind === 'monster') {
    killerName = MONSTER_TIERS[state.monsters[killerId]!.tier - 1]!.name;
  }
  f.alive = false;
  f.hp = 0;
  f.deathTick = state.tick;
  f.rank = rank;
  f.killedBy = killerName;
  f.targetKind = 'none';
  f.targetId = -1;
  f.dashTicks = 0;
  f.stunTicks = 0;
  f.stunImmuneTicks = 0;
  f.moveSpeed = 0;
  clearClassOnDeath(state, f);
  closeLooting(state, f, 'dead');
  const death: SimEvent & { type: 'fighter-death' } = {
    type: 'fighter-death',
    fighterId: f.id,
    killerKind,
    killerId,
    killerName,
    rank,
    x: f.x,
    z: f.z,
    bagId: -1,
  };
  state.events.push(death);
  // 事件要排在 bag-drop 前面，所以先发事件、掉完包再把包的 id 补进去。
  death.bagId = dropFighterBag(state, f);

  if (rank === 2) {
    // 只剩一个人了：他就是冠军。
    const fighters = state.fighters;
    for (let i = 0; i < fighters.length; i++) {
      if (fighters[i]!.alive) {
        finishMatch(state, i);
        break;
      }
    }
  }
}

/** 玩家受到伤害（调用方负责判断冲刺免疫）：护盾先扣，再扣生命。凋零风暴不走这里，它无视护盾。 */
export function hurtFighter(
  state: MatchState,
  target: Fighter,
  amount: number,
  killerKind: 'fighter' | 'monster' | 'circle',
  killerId: number,
): void {
  const tick = state.tick;
  // 打人和挨打都攒战意：按实际打掉的算（含护盾，不含溢出）。
  const left = target.hp + target.cls.shield;
  const percent = ((amount < left ? amount : left) / target.stats.maxHp) * 100;
  target.hp -= absorbWithShield(target, amount);
  target.lastCombatTick = tick;
  if (killerKind === 'fighter') {
    gainFury(state, state.fighters[killerId]!, percent * CLASS_SYSTEM.furyPerDealtPercent);
    if (target.hp > 0) gainFury(state, target, percent * CLASS_SYSTEM.furyPerTakenPercent);
  }
  // 搜刮时挨打不关窗，只记一下（HUD 让窗口闪红）；凋零风暴不算。
  if (target.looting !== null && killerKind !== 'circle') target.looting.lastHitTick = tick;
  if (killerKind === 'fighter') noteAttacker(target, killerId, tick);
  if (target.hp <= 0) killFighter(state, target, killerKind, killerId);
}

/** 怪物受到玩家的伤害；闲着的怪被打会立刻盯上打它的人。 */
export function hurtMonster(state: MatchState, m: Monster, amount: number, attacker: Fighter): void {
  if (m.tier === BOSS_TIER) gainFury(state, attacker, ((amount < m.hp ? amount : m.hp) / m.maxHp) * 100 * CLASS_SYSTEM.furyPerBossPercent);
  m.hp -= amount;
  if (m.hp <= 0) {
    m.alive = false;
    m.hp = 0;
    m.deathTick = state.tick;
    m.targetFighterId = -1;
    m.returning = false;
    m.moveSpeed = 0;
    attacker.monsterKills++;
    if (attacker.alive) healFighter(attacker, (attacker.stats.maxHp * MONSTER_KILL_HEAL_PERCENT) / 100);
    gainFury(state, attacker, CLASS_SYSTEM.furyPerKill[m.tier - 1]!);
    state.events.push({
      type: 'monster-death',
      monsterId: m.id,
      tier: m.tier,
      killerFighterId: attacker.id,
      x: m.x,
      z: m.z,
    });
    m.stunTicks = 0;
    m.stunImmuneTicks = 0;
    dropMonsterLoot(state, m, attacker.id);
    return;
  }
  if (m.targetFighterId < 0 && !m.returning) m.targetFighterId = attacker.id;
}

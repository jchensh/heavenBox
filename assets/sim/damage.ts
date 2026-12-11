/**
 * 伤害结算与死亡处理（玩家、怪物共用）。
 */
import {
  DAMAGE_VARIANCE,
  DEF_CONSTANT,
  FIGHTER_HOSTILE_SECONDS,
  KILL_HEAL_PERCENT,
  MONSTER_KILL_HEAL_PERCENT,
  MONSTER_TIERS,
  TICKS_PER_SECOND,
} from './config.ts';
import { dropFighterGear, dropMonsterLoot } from './loot.ts';
import { nextFloat } from './rng.ts';
import type { Fighter, MatchState, Monster } from './types.ts';

const HOSTILE_TICKS = Math.round(FIGHTER_HOSTILE_SECONDS * TICKS_PER_SECOND);

/** o 是不是“刚打过 f”（FIGHTER_HOSTILE_SECONDS 秒以内）。 */
export function wasHitBy(f: Fighter, o: Fighter, tick: number): boolean {
  return f.lastAttackerId === o.id && tick - f.lastAttackerTick <= HOSTILE_TICKS;
}

/** 毒圈杀人时显示的名字。 */
export const CIRCLE_KILLER_NAME = '毒圈';

/** 不带随机浮动的期望伤害：攻击 × 100 / (100 + 防御)。 */
export function expectedDamage(atk: number, def: number): number {
  return (atk * DEF_CONSTANT) / (DEF_CONSTANT + def);
}

/** 实际伤害：期望伤害 × (0.9 ～ 1.1) 的随机浮动，四舍五入，至少 1。 */
export function rollDamage(state: MatchState, atk: number, def: number): number {
  const variance = 1 - DAMAGE_VARIANCE + 2 * DAMAGE_VARIANCE * nextFloat(state);
  const dmg = Math.round(expectedDamage(atk, def) * variance);
  return dmg < 1 ? 1 : dmg;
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
 * 装备全部掉在原地（gear 清空）；stats / power 保留死前的数值，方便结算界面展示。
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
    if (k.alive) {
      k.hp += (k.stats.maxHp * KILL_HEAL_PERCENT) / 100;
      if (k.hp > k.stats.maxHp) k.hp = k.stats.maxHp;
    }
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
  f.moveSpeed = 0;
  state.events.push({
    type: 'fighter-death',
    fighterId: f.id,
    killerKind,
    killerId,
    killerName,
    rank,
    x: f.x,
    z: f.z,
  });
  dropFighterGear(state, f);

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

/** 玩家受到伤害（调用方负责判断冲刺免疫）。 */
export function hurtFighter(
  state: MatchState,
  target: Fighter,
  amount: number,
  killerKind: 'fighter' | 'monster' | 'circle',
  killerId: number,
): void {
  const tick = state.tick;
  target.hp -= amount;
  target.lastCombatTick = tick;
  if (killerKind === 'fighter') {
    // 记下“谁刚打了我、连着打了几下”。
    if (target.lastAttackerId === killerId && tick - target.lastAttackerTick <= HOSTILE_TICKS) {
      target.lastAttackerHits++;
    } else {
      target.lastAttackerId = killerId;
      target.lastAttackerHits = 1;
    }
    target.lastAttackerTick = tick;
  }
  if (target.hp <= 0) killFighter(state, target, killerKind, killerId);
}

/** 怪物受到玩家的伤害；闲着的怪被打会立刻盯上打它的人。 */
export function hurtMonster(state: MatchState, m: Monster, amount: number, attacker: Fighter): void {
  m.hp -= amount;
  if (m.hp <= 0) {
    m.alive = false;
    m.hp = 0;
    m.deathTick = state.tick;
    m.targetFighterId = -1;
    m.returning = false;
    m.moveSpeed = 0;
    attacker.monsterKills++;
    if (attacker.alive && MONSTER_KILL_HEAL_PERCENT > 0) {
      attacker.hp += (attacker.stats.maxHp * MONSTER_KILL_HEAL_PERCENT) / 100;
      if (attacker.hp > attacker.stats.maxHp) attacker.hp = attacker.stats.maxHp;
    }
    state.events.push({
      type: 'monster-death',
      monsterId: m.id,
      tier: m.tier,
      killerFighterId: attacker.id,
      x: m.x,
      z: m.z,
    });
    dropMonsterLoot(state, m);
    return;
  }
  if (m.targetFighterId < 0 && !m.returning) m.targetFighterId = attacker.id;
}

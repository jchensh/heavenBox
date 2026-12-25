/**
 * 玩家的战斗：自动普攻（选目标 + 出手；打怪时带顺劈；可能触发连击）和钢刃回旋（没有职业的人的 Q；有职业的 Q / 大招在 class-rules.ts）。
 * 每一下具体怎么结算（暴击 / 闪避 / 吸血 / 眩晕 / 反击）在 strike.ts。
 * 冲刺的位移在 movement.ts；冲刺期间（dashTicks > 0）免疫普攻/技能/怪物伤害，但不免凋零风暴。
 * 搜刮中（looting !== null）和眩晕中（stunTicks > 0）的人不选目标、不普攻、不放钢刃回旋。
 */
import { beginCast, inLongGale, isCastBusy, isMyFoe, stepCast, stepTide } from './class-rules.ts';
import {
  ATTACK_INTERVAL_SECONDS,
  ATTACK_RANGE,
  BOT_PROVOKE_HITS,
  FIGHTER_RADIUS,
  MELEE_CLEAVE,
  SKILL_WHIRLWIND,
  TICKS_PER_SECOND,
} from './config.ts';
import { wasHitBy } from './damage.ts';
import { isMonsterGridFresh, monsterGridMaxRadius, monsterQuery, queryMonstersNear } from './monster-grid.ts';
import { nextFloat } from './rng.ts';
import { fighterHitsFighter, fighterHitsMonster, HIT_BASIC, HIT_CLEAVE, HIT_COMBO, HIT_SKILL } from './strike.ts';
import type { Fighter, FighterInput, MatchState, Monster } from './types.ts';

const ATTACK_COOLDOWN_TICKS = Math.round(ATTACK_INTERVAL_SECONDS * TICKS_PER_SECOND);
const WHIRLWIND_COOLDOWN_TICKS = Math.round(SKILL_WHIRLWIND.cooldownSeconds * TICKS_PER_SECOND);
/** 顺劈最多额外砍中几只（主目标之外）。 */
const CLEAVE_EXTRA = MELEE_CLEAVE.maxTargets > 1 ? Math.floor(MELEE_CLEAVE.maxTargets) - 1 : 0;
const CLEAVE_COS = Math.cos((MELEE_CLEAVE.halfAngleDegrees * Math.PI) / 180);
/** 顺劈选中的怪（每次出手重写的临时草稿）：按离我从近到远排。 */
const cleaveIds: number[] = [];
const cleaveGaps: number[] = [];
/** 打玩家时的圆心距离上限。 */
const FIGHTER_REACH = FIGHTER_RADIUS * 2 + ATTACK_RANGE;

/**
 * 这个在普攻距离内的玩家 o，是不是 f “该优先打”的人（排在怪物前面）：
 *  - 真人：正在和 o 交手（o 刚打过我，或者我刚用普攻打过 o）。
 *    技能（钢刃回旋、职业的 Q 和大招）顺带扫到的人不算“我打过他”：清怪时技能蹭到路人，不会因此丢下怪去追着他砍。
 *  - AI：o 是我决定要打的人；或者 o 连着打了我好几下（认定他是真要打我）。
 *  - 王冠决战的预告过后，真人身边的对手一律优先：场上只剩这一个人，不能让普攻被旁边的怪吸走。
 */
function isHostileTarget(f: Fighter, o: Fighter, tick: number, showdown: boolean): boolean {
  if (!f.isBot) {
    if (showdown) return true;
    if (wasHitBy(f, o, tick)) return true;
    if (f.classId !== null) return isMyFoe(f, o, tick);
    // 没有职业的人照老规矩：o 最近挨的那一下是我打的，而且不是我那次钢刃回旋扫到的。
    return wasHitBy(o, f, tick) && o.lastAttackerTick !== f.lastWhirlwindTick;
  }
  if (f.goal === 'fight' && f.brain.goalId === o.id) return true;
  return f.lastAttackerHits >= BOT_PROVOKE_HITS && wasHitBy(f, o, tick);
}

/**
 * 自动选普攻目标，写进 f.targetKind / f.targetId（规矩见 config.ts 的 FIGHTER_HOSTILE_SECONDS）：
 *  1. 攻击范围内有“该优先打”的玩家（刚打过我的 / AI 决定要打的）→ 打他（优先保持原目标，否则打最近的）
 *  2. 否则范围内有怪 → 打怪（同样优先保持原目标）；这时旁边站着的其他玩家不会被自动攻击
 *  3. 范围内没有怪、只有别的玩家 → 真人站定时会打最近的那个（走到别人身边停下 = 想打他）；跑动中不会，AI 也不会；
 *     前摇中和刚放出来的那一步也不会：是技能把人定住了，不等于他自己想站定
 *  4. 都没有 → 无目标
 * 王冠决战里 AI 不去招惹没盯上自己的怪（怪物都在让路，见 SHOWDOWN.monstersStandDown，砍它一刀它就会还手）。
 */
export function selectTarget(state: MatchState, f: Fighter): void {
  const fighters = state.fighters;
  const tick = state.tick;
  const showdown = state.showdown !== null && state.showdown.stage !== 'warning';
  const letMonstersBe = f.isBot && state.showdown !== null;
  let best = -1;
  let bestD2 = Infinity;
  /** 范围内最近的“不相干”的玩家（第 3 条用）。 */
  let bystander = -1;
  let bystanderD2 = Infinity;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === f || !o.alive) continue;
    const dx = o.x - f.x;
    const dz = o.z - f.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > FIGHTER_REACH * FIGHTER_REACH) continue;
    // 距离一样时取 id 小的（循环顺序保证），结果确定。
    if (isHostileTarget(f, o, tick, showdown)) {
      if (f.targetKind === 'fighter' && f.targetId === i) {
        best = i;
        bestD2 = -1;
      } else if (d2 < bestD2) {
        best = i;
        bestD2 = d2;
      }
    } else if (d2 < bystanderD2) {
      bystander = i;
      bystanderD2 = d2;
    }
  }
  if (best >= 0) {
    f.targetKind = 'fighter';
    f.targetId = best;
    return;
  }

  const monsters = state.monsters;
  best = -1;
  let bestGap = Infinity;
  // 有这一步的怪物网格就只看附近的怪（id 从小到大，和全表循环的顺序、结果完全一样），没有就全表扫。
  const useGrid = isMonsterGridFresh(state);
  const count = useGrid
    ? queryMonstersNear(f.x, f.z, FIGHTER_RADIUS + monsterGridMaxRadius() + ATTACK_RANGE)
    : monsters.length;
  for (let k = 0; k < count; k++) {
    const i = useGrid ? monsterQuery[k]! : k;
    const m = monsters[i]!;
    if (!m.alive) continue;
    if (letMonstersBe && m.targetFighterId !== f.id) continue;
    const reach = FIGHTER_RADIUS + m.radius + ATTACK_RANGE;
    const dx = m.x - f.x;
    const dz = m.z - f.z;
    if (dx > reach || dx < -reach || dz > reach || dz < -reach) continue;
    const d2 = dx * dx + dz * dz;
    if (d2 > reach * reach) continue;
    if (f.targetKind === 'monster' && f.targetId === i) {
      best = i;
      break;
    }
    const gap = Math.sqrt(d2) - m.radius;
    if (gap < bestGap) {
      best = i;
      bestGap = gap;
    }
  }
  if (best >= 0) {
    f.targetKind = 'monster';
    f.targetId = best;
  } else if (bystander >= 0 && !f.isBot && f.moveSpeed === 0 && f.cls.cast === null && f.cls.lastSkillTick !== tick) {
    f.targetKind = 'fighter';
    f.targetId = bystander;
  } else {
    f.targetKind = 'none';
    f.targetId = -1;
  }
}

/**
 * 钢刃回旋：对周围一圈的其他玩家和怪物各结算一次伤害。
 * 每个目标各掷一次暴击（WHIRLWIND_CAN_CRIT）、各算一次吸血；不能被闪避，不晕人，不触发连击和反击。
 */
function castWhirlwind(state: MatchState, f: Fighter): void {
  const tick = state.tick;
  f.skillCdTicks[1] = WHIRLWIND_COOLDOWN_TICKS;
  f.lastWhirlwindTick = tick;
  f.lastAttackTick = tick;
  f.lastCombatTick = tick;
  state.events.push({ type: 'whirlwind', fighterId: f.id, x: f.x, z: f.z });
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === f || !o.alive || o.dashTicks > 0) continue;
    const reach = SKILL_WHIRLWIND.radius + FIGHTER_RADIUS;
    const dx = o.x - f.x;
    const dz = o.z - f.z;
    if (dx * dx + dz * dz > reach * reach) continue;
    fighterHitsFighter(state, f, o, HIT_SKILL);
    if (state.phase !== 'running') return;
  }
  const monsters = state.monsters;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (!m.alive) continue;
    const reach = SKILL_WHIRLWIND.radius + m.radius;
    const dx = m.x - f.x;
    const dz = m.z - f.z;
    if (dx > reach || dx < -reach || dz > reach || dz < -reach) continue;
    if (dx * dx + dz * dz > reach * reach) continue;
    fighterHitsMonster(state, f, m, HIT_SKILL);
  }
}

/** 这次普攻之后要不要再打一下：长风期间必定，否则按连击率掷（为 0 不掷）。 */
function rollCombo(state: MatchState, f: Fighter): boolean {
  return inLongGale(f) || (f.stats.combo > 0 && nextFloat(state) < f.stats.combo);
}

/**
 * 普攻一次当前目标（目标正在冲刺免疫时先不出手，留着这一刀）。
 * 打人：本体 →（对方可能反击）→ 双方都还活着就掷连击，连击那一下不再触发反击和连击。
 * 打怪：本体 → 顺劈带到的其他怪（不触发连击）→ 主目标还活着就掷连击。
 */
function autoAttack(state: MatchState, f: Fighter): void {
  if (f.targetKind === 'fighter') {
    const o = state.fighters[f.targetId]!;
    if (o.dashTicks > 0) return;
    if (f.moveSpeed === 0) f.yaw = Math.atan2(o.x - f.x, o.z - f.z);
    f.attackCdTicks = ATTACK_COOLDOWN_TICKS;
    f.cls.foeId = o.id;
    f.cls.foeTick = state.tick;
    fighterHitsFighter(state, f, o, HIT_BASIC);
    if (state.phase !== 'running' || !f.alive || !o.alive) return;
    if (rollCombo(state, f)) fighterHitsFighter(state, f, o, HIT_COMBO);
  } else if (f.targetKind === 'monster') {
    const m = state.monsters[f.targetId]!;
    if (f.moveSpeed === 0) f.yaw = Math.atan2(m.x - f.x, m.z - f.z);
    f.attackCdTicks = ATTACK_COOLDOWN_TICKS;
    // 先选好顺劈会带到的怪（主目标死了位置也不会变，所以先选后打结果一样）。
    const extra = CLEAVE_EXTRA > 0 ? selectCleaveTargets(state, f, m) : 0;
    fighterHitsMonster(state, f, m, HIT_BASIC);
    for (let k = 0; k < extra; k++) {
      const o = state.monsters[cleaveIds[k]!]!;
      if (o.alive) fighterHitsMonster(state, f, o, HIT_CLEAVE);
    }
    if (m.alive && rollCombo(state, f)) fighterHitsMonster(state, f, m, HIT_COMBO);
  }
}

/**
 * 顺劈：以“我 → 主目标”为中线的扇形里、同样在普攻距离内的其他怪，挑离我最近的几只。
 * 选中的 id 写进 cleaveIds（从近到远），返回选中了几只。
 */
function selectCleaveTargets(state: MatchState, f: Fighter, primary: Monster): number {
  let fx = primary.x - f.x;
  let fz = primary.z - f.z;
  const fl = Math.sqrt(fx * fx + fz * fz);
  if (fl > 1e-6) {
    fx /= fl;
    fz /= fl;
  } else {
    fx = Math.sin(f.yaw);
    fz = Math.cos(f.yaw);
  }
  const monsters = state.monsters;
  let count = 0;
  for (let i = 0; i < monsters.length; i++) {
    const o = monsters[i]!;
    if (!o.alive || o === primary) continue;
    const reach = FIGHTER_RADIUS + o.radius + ATTACK_RANGE;
    const dx = o.x - f.x;
    const dz = o.z - f.z;
    if (dx > reach || dx < -reach || dz > reach || dz < -reach) continue;
    const d2 = dx * dx + dz * dz;
    if (d2 > reach * reach) continue;
    const d = Math.sqrt(d2);
    // 贴在我身上的（d≈0）算在扇形里。
    if (d > 1e-6 && dx * fx + dz * fz < d * CLEAVE_COS) continue;
    const gap = d - o.radius;
    // 插入排序：只保留最近的 CLEAVE_EXTRA 只；一样近时 id 小的优先（循环顺序保证）。
    let pos = count;
    while (pos > 0 && cleaveGaps[pos - 1]! > gap) pos--;
    if (pos >= CLEAVE_EXTRA) continue;
    const last = count < CLEAVE_EXTRA ? count : CLEAVE_EXTRA - 1;
    for (let k = last; k > pos; k--) {
      cleaveIds[k] = cleaveIds[k - 1]!;
      cleaveGaps[k] = cleaveGaps[k - 1]!;
    }
    cleaveIds[pos] = i;
    cleaveGaps[pos] = gap;
    if (count < CLEAVE_EXTRA) count++;
  }
  return count;
}

/**
 * 所有玩家的战斗步：选目标 → 钢刃回旋（按了且冷却好）→ 普攻（冷却好且有目标）。
 * 有职业的人：赤潮的跳 → 选目标 → 前摇倒数到 0 就放 → 按了 Q 就开始前摇 → 普攻（前摇和掠风斩位移中不打）。
 * 每步轮换从谁开始结算，避免同一步互杀时总是 id 小的占便宜。
 */
export function stepFighterCombat(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
  const fighters = state.fighters;
  const n = fighters.length;
  const offset = state.tick % n;
  for (let k = 0; k < n; k++) {
    const i = (k + offset) % n;
    const f = fighters[i]!;
    if (!f.alive) continue;
    if (f.cls.tideTicks > 0) {
      stepTide(state, f);
      if (state.phase !== 'running') return;
    }
    if (f.looting !== null || f.stunTicks > 0) {
      f.targetKind = 'none';
      f.targetId = -1;
      continue;
    }
    selectTarget(state, f);
    if (f.dashTicks > 0) continue;
    const input = inputs[i];
    if (f.classId !== null) {
      if (stepCast(state, f)) {
        if (state.phase !== 'running') return;
        // 目标可能被这一下打死了，重新选一次。
        selectTarget(state, f);
      }
      if (input !== undefined && input.whirlwind) beginCast(state, f);
      if (isCastBusy(f, state.tick)) continue;
    } else if (input !== undefined && input.whirlwind && f.skillCdTicks[1] === 0) {
      castWhirlwind(state, f);
      if (state.phase !== 'running') return;
      // 钢刃回旋可能把目标打死了，重新选一次。
      selectTarget(state, f);
    }
    if (f.attackCdTicks === 0 && f.targetKind !== 'none') {
      autoAttack(state, f);
      if (state.phase !== 'running') return;
    }
  }
}

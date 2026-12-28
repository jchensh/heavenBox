/**
 * 对局主流程：开一局（createMatch）和推进一步（stepMatch）。
 * 一步里的顺序是固定的（确定性的一部分）：
 *   冷却和眩晕倒数（职业状态、护盾、空格充能也在这里）→ 缩圈（只剩两人时改走王冠决战，见 showdown.ts）→ AI 出输入 → 搜刮 → 玩家移动 → 怪物行动 → 互相挤开 → 玩家出手 → 凋零风暴掉血 → 脱战回血 → 怪物重生
 *   → 首领换代（只在缩圈刚缩完的那一步）→ 超时判定
 *（第 3 轮起没有“自动拾取”这一步；搜刮的规则在 looting.ts）
 */
import { computeBotInput } from './bots.ts';
import { createCircle, stepCircle } from './circle.ts';
import { healFighter, landDash, tickClassState } from './class-rules.ts';
import { assignClasses, emptyClassState, styleTier } from './classes.ts';
import { stepFighterCombat } from './combat.ts';
import {
  AUTO_DISMANTLE_DEFAULT,
  BOT_NAMES,
  CLASS_SYSTEM,
  DT,
  FIGHTER_COUNT,
  MATCH_HARD_LIMIT_SECONDS,
  REGEN_DELAY_SECONDS,
  REGEN_PERCENT_PER_SECOND,
  SPAWN_PAIR_GAP,
  TICKS_PER_SECOND,
} from './config.ts';
import { finishMatch, killFighter } from './damage.ts';
import { computePower, computeStats } from './gear.ts';
import { stepLooting } from './looting.ts';
import { invalidateMonsterGrid, rebuildMonsterGrid } from './monster-grid.ts';
import { respawnBossAfterShrink, spawnMonsters, stepMonsterRespawn, stepMonsters } from './monsters.ts';
import { moveFighters, resolveUnitCollisions, settleGust } from './movement.ts';
import { nextInt, seedToState } from './rng.ts';
import { beginShowdown, stepShowdown } from './showdown.ts';
import type { CreateMatchOptions, Fighter, FighterInput, MatchState } from './types.ts';
import { generateWorldMap } from './world-map.ts';
import { prepareRoutes } from './world-water.ts';

/** 全零输入：不动、不放技能、不按 F、不选。 */
export const NO_INPUT: FighterInput = Object.freeze({
  moveX: 0,
  moveZ: 0,
  dash: false,
  whirlwind: false,
  interact: false,
  lootChoice: 'none',
});

const HARD_LIMIT_TICKS = MATCH_HARD_LIMIT_SECONDS * TICKS_PER_SECOND;
const REGEN_DELAY_TICKS = REGEN_DELAY_SECONDS * TICKS_PER_SECOND;

/** 每步复用的“最终输入表”（真人用传进来的，AI 用自己算的）。 */
const resolvedInputs: (FighterInput | undefined)[] = [];

/** 开一局。同样的 options 永远得到同样的初始状态。 */
export function createMatch(options: CreateMatchOptions): MatchState {
  const seed = options.seed;
  let humanCount = options.humanCount === undefined ? 1 : Math.floor(options.humanCount);
  if (humanCount < 0) humanCount = 0;
  if (humanCount > FIGHTER_COUNT) humanCount = FIGHTER_COUNT;

  const state: MatchState = {
    seed,
    tick: 0,
    phase: 'running',
    winnerId: -1,
    map: generateWorldMap(seed),
    fighters: [],
    monsters: [],
    loot: [],
    bags: [],
    nextItemUid: 1,
    circle: createCircle(),
    showdown: null,
    rngState: seedToState(seed),
    events: [],
  };

  // 8 个出生位（4 个点 × 每点 2 个）洗牌后分给 8 个人，所以每局真人的出生点和邻居都不一样。
  const slots: number[] = [];
  for (let i = 0; i < FIGHTER_COUNT; i++) slots.push(i);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = nextInt(state, i + 1);
    const tmp = slots[i]!;
    slots[i] = slots[j]!;
    slots[j] = tmp;
  }

  // 职业用另一份随机数分（assignClasses），不动对局的随机数：有没有职业，同一个种子的出生点和怪都一样。
  const classes = CLASS_SYSTEM.enabled && options.classes === 'auto' ? assignClasses(seed, FIGHTER_COUNT, options.humanClasses?.slice(0, humanCount)) : null;

  const spawnPoints = state.map.spawnPoints;
  for (let id = 0; id < FIGHTER_COUNT; id++) {
    const slot = slots[id]!;
    const sp = spawnPoints[Math.floor(slot / 2) % spawnPoints.length]!;
    const side = slot % 2 === 0 ? -1 : 1;
    // 同一出生点的两人沿“切线方向”左右排开，都面朝地图中心。
    const len = Math.hypot(sp.x, sp.z) || 1;
    const tx = sp.z / len;
    const tz = -sp.x / len;
    const x = sp.x + tx * side * (SPAWN_PAIR_GAP / 2);
    const z = sp.z + tz * side * (SPAWN_PAIR_GAP / 2);
    const isBot = id >= humanCount;
    let name: string;
    if (isBot) {
      const k = id - humanCount;
      const round = Math.floor(k / BOT_NAMES.length);
      name = BOT_NAMES[k % BOT_NAMES.length]! + (round > 0 ? String(round + 1) : '');
    } else {
      name = options.humanNames?.[id] ?? `玩家${id + 1}`;
    }
    const gear: Fighter['gear'] = [null, null, null, null];
    const classId = classes === null ? null : classes[id]!;
    const stats = computeStats(gear, 0, classId);
    const cls = emptyClassState(classId);
    cls.tier = styleTier(stats, classId);
    state.fighters.push({
      id,
      name,
      isBot,
      classId,
      cls,
      autoKeepMain: true,
      alive: true,
      x,
      z,
      yaw: Math.atan2(-x, -z),
      moveSpeed: 0,
      hp: stats.maxHp,
      stats,
      power: computePower(stats, classId),
      gear,
      exp: 0,
      realmLevel: 0,
      autoDismantleBelow: AUTO_DISMANTLE_DEFAULT,
      looting: null,
      stunTicks: 0,
      stunImmuneTicks: 0,
      kills: 0,
      monsterKills: 0,
      attackCdTicks: 0,
      skillCdTicks: [0, 0],
      dashTicks: 0,
      dashDx: 0,
      dashDz: 0,
      targetKind: 'none',
      targetId: -1,
      lastCombatTick: -1,
      lastAttackTick: -1,
      lastWhirlwindTick: -1,
      lastAttackerId: -1,
      lastAttackerTick: -1,
      lastAttackerHits: 0,
      outsideCircle: false,
      deathTick: -1,
      rank: 0,
      killedBy: '',
      goal: isBot ? 'idle' : 'human',
      brain: {
        // 错开每个 AI 的决策时刻，避免所有 AI 同一步一起“想”。
        nextThinkTick: 1 + id,
        goalX: x,
        goalZ: z,
        goalId: -1,
        goalLootKind: 'loot',
        stuckX: x,
        stuckZ: z,
        stuckTick: 0,
        detour: 0,
        detourUntilTick: 0,
        routing: false,
        routeX: x,
        routeZ: z,
        routeTick: 0,
        dodgeKey: -1,
        dodgeTick: -1,
        ultIdleTick: 0,
        ultHoldTick: 0,
        orbit: id % 2 === 0 ? 1 : -1,
        keepTick: 0,
        fleeX: 0,
        fleeZ: 0,
        fleeTick: 0,
      },
    });
  }

  spawnMonsters(state);
  prepareRoutes(state.map);
  return state;
}

/** 技能和普攻冷却、冲刺剩余步数、眩晕和眩晕免疫、职业状态各减一步。 */
function tickCooldowns(state: MatchState): void {
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive) continue;
    if (f.attackCdTicks > 0) f.attackCdTicks--;
    // 冲刺剩余步数在这里（移动之前）减：发动那一步不减，所以冲刺位移和免疫都是完整的 DASH_TICKS 步。
    const landed = f.dashTicks === 1;
    if (f.dashTicks > 0) f.dashTicks--;
    if (f.skillCdTicks[0] > 0) f.skillCdTicks[0]--;
    if (f.skillCdTicks[1] > 0) f.skillCdTicks[1]--;
    if (f.stunTicks > 0) f.stunTicks--;
    if (f.stunImmuneTicks > 0) f.stunImmuneTicks--;
    tickClassState(state, f);
    // 冲刺刚结束 = 落地：压步 / 雾步的窗口从这一步算起，所以放在倒数后面。
    if (landed) landDash(f);
  }
  // 怪物的眩晕和眩晕免疫也在这里倒数（只有刚被晕过的怪才有数，绝大多数直接跳过）。
  const monsters = state.monsters;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (m.stunImmuneTicks === 0) continue;
    m.stunImmuneTicks--;
    if (m.stunTicks > 0) m.stunTicks--;
  }
}

/** 凋零风暴：圈外的人每秒掉最大生命的一定百分比（冲刺也躲不掉，护盾也挡不住）。 */
function applyCircleDamage(state: MatchState): void {
  const c = state.circle;
  const fighters = state.fighters;
  const n = fighters.length;
  const r2 = c.radius * c.radius;
  const fraction = (c.damagePercentPerSecond * DT) / 100;
  // 和出手一样轮换起点：最后一圈缩到 0 时大家同时掉血，不让固定的人占便宜。
  const offset = state.tick % n;
  for (let k = 0; k < n; k++) {
    const f = fighters[(k + offset) % n]!;
    if (!f.alive) continue;
    const dx = f.x - c.cx;
    const dz = f.z - c.cz;
    f.outsideCircle = dx * dx + dz * dz > r2;
    if (!f.outsideCircle) continue;
    f.hp -= f.stats.maxHp * fraction;
    f.lastCombatTick = state.tick;
    if (f.hp <= 0) {
      killFighter(state, f, 'circle', -1);
      if (state.phase !== 'running') return;
    }
  }
}

/** 脱战回血：一段时间没受伤、没出手后，每秒回最大生命的一定百分比。 */
function applyRegen(state: MatchState): void {
  const fighters = state.fighters;
  const tick = state.tick;
  const fraction = (REGEN_PERCENT_PER_SECOND * DT) / 100;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive || f.hp >= f.stats.maxHp) continue;
    if (tick - f.lastCombatTick < REGEN_DELAY_TICKS) continue;
    healFighter(f, f.stats.maxHp * fraction);
  }
}

/**
 * 15 分钟硬上限：还有多人活着时，按“血量百分比 → 战力 → id 小”排名次，第一名获胜。
 * 这些人不算死亡（alive 仍为 true、没有死亡事件），只是被写上名次。
 */
function resolveHardLimit(state: MatchState): void {
  const living: Fighter[] = [];
  for (let i = 0; i < state.fighters.length; i++) {
    const f = state.fighters[i]!;
    if (f.alive) living.push(f);
  }
  living.sort((a, b) => {
    const ha = a.hp / a.stats.maxHp;
    const hb = b.hp / b.stats.maxHp;
    if (ha !== hb) return hb - ha;
    if (a.power !== b.power) return b.power - a.power;
    return a.id - b.id;
  });
  for (let i = 0; i < living.length; i++) living[i]!.rank = i + 1;
  finishMatch(state, living.length > 0 ? living[0]!.id : -1);
}

/**
 * 推进一步（1/60 秒），原地修改 state。
 * inputs[i] 是 i 号玩家这一步的输入；AI 的输入由模拟自己算（传入的会被忽略）；真人没给输入就当作不动。
 * 比赛结束后再调用只会清空事件，其余不变。
 */
export function stepMatch(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
  state.events.length = 0;
  if (state.phase !== 'running') return;
  state.tick++;
  // 怪物网格（加速用的草稿，见 monster-grid.ts）：每一步开头按当前位置重建，这一步结束就作废。
  rebuildMonsterGrid(state);
  stepRunning(state, inputs);
  invalidateMonsterGrid();
}

/** 推进安全区：平时按缩圈时间表，只剩两人后走王冠决战。返回这一步是不是“某一轮缩圈刚缩完”（决战里恒为 false）。 */
function stepStorm(state: MatchState): boolean {
  if (beginShowdown(state)) {
    stepShowdown(state);
    return false;
  }
  const change = stepCircle(state.circle, state.tick);
  if (change === 'shrink-start') {
    state.events.push({ type: 'circle-shrink-start', phase: state.circle.phase, toRadius: state.circle.toRadius });
  } else if (change === 'shrink-end') {
    state.events.push({ type: 'circle-shrink-end', phase: state.circle.phase, radius: state.circle.radius });
  }
  return change === 'shrink-end';
}

function stepRunning(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
  const tick = state.tick;

  tickCooldowns(state);

  const shrinkEnded = stepStorm(state);

  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive) resolvedInputs[i] = undefined;
    else if (f.isBot) resolvedInputs[i] = computeBotInput(state, f);
    else resolvedInputs[i] = inputs[i];
  }
  resolvedInputs.length = fighters.length;

  stepLooting(state, resolvedInputs);
  moveFighters(state, resolvedInputs);
  stepMonsters(state);
  if (state.phase !== 'running') return;
  resolveUnitCollisions(state);
  settleGust(state);
  stepFighterCombat(state, resolvedInputs);
  if (state.phase !== 'running') return;
  applyCircleDamage(state);
  if (state.phase !== 'running') return;
  applyRegen(state);
  stepMonsterRespawn(state);
  // 首领换代：上一代死了以后，等到某一轮缩圈缩完的这一步才来下一代（放在一步的最后，和小怪重生一样）。
  if (shrinkEnded) respawnBossAfterShrink(state);

  if (tick >= HARD_LIMIT_TICKS) resolveHardLimit(state);
}

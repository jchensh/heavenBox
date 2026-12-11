/**
 * 测试辅助：一个“真的在玩”的脚本真人（0 号），用来检查真人的实际体验。
 * 打法很朴素：走向最近的、自己这身装备该打的怪 → 站着自动普攻 → 看到更好的装备就去捡 → 圈快缩过来就往里走。
 * 不躲人、不逃跑、不用冲刺（比真人笨），所以它能活下来说明规则本身对真人是友好的。
 */
import {
  ATTACK_RANGE,
  BOT_TIER_MIN_POWER,
  FIGHTER_RADIUS,
  SKILL_WHIRLWIND,
  TICKS_PER_SECOND,
} from '../config.ts';
import { isUpgrade } from '../gear.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { FighterInput, MatchState } from '../types.ts';

export interface ActiveHumanOptions {
  /** 跑多少秒（真人死了或比赛结束会提前停）。 */
  seconds: number;
  /** 旋风斩好了、身边有 2 只以上的怪就放。默认不放（只用普攻）。 */
  whirlwind?: boolean;
  /** 只打这一档及以下的怪。默认按战力决定（和 AI 用同一张门槛表 BOT_TIER_MIN_POWER）。 */
  maxTier?: number;
  /** 血量低于这个比例时站着不动等回血（0 = 从不休息）。默认 0。 */
  restBelow?: number;
}

export interface ActiveHumanResult {
  seed: number;
  state: MatchState;
  /** 真人活到第几秒（没死 = 跑完的秒数）。 */
  survivedSeconds: number;
  dead: boolean;
  killerKind: 'fighter' | 'monster' | 'circle' | 'none';
  killedBy: string;
  /** 第一次“别的玩家打到真人”/“真人打到别的玩家”是第几秒；没有为 -1。 */
  firstHitByFighterSecond: number;
  firstHitOnFighterSecond: number;
  /** 被别的玩家打掉的血、被怪打掉的血（合计）。 */
  damageFromFighters: number;
  damageFromMonsters: number;
  /** 各档怪杀了几只：[史莱姆, 狼, 石像魔, 首领]。 */
  killsByTier: number[];
  /** 每一分钟里杀了几只怪（下标 = 第几分钟，从 0 开始）。 */
  killsPerMinute: number[];
  /** 全程血量比例的最低点；以及只看“在打第 1 档怪的那段时间”（战力还没到第 2 档门槛）的最低点。 */
  minHpFraction: number;
  minHpFractionRing1: number;
  /** 最长连续多少秒没杀到怪（从开局算起，到结束或死亡为止）。 */
  longestDrySeconds: number;
  finalPower: number;
  finalGear: number[];
}

const STOP_FRACTION = 0.6;
/** 只找这么远以内的怪。 */
const SEARCH_RADIUS = 70;

/** 算出脚本真人这一步的输入（写进 out）。 */
function scriptInput(state: MatchState, options: ActiveHumanOptions, out: FighterInput): void {
  out.moveX = 0;
  out.moveZ = 0;
  out.dash = false;
  out.whirlwind = false;
  const f = state.fighters[0]!;
  if (!f.alive) return;
  const c = state.circle;
  const planR = c.shrinking || c.ticksToNextChange < 40 * TICKS_PER_SECOND ? c.toRadius : c.radius;
  const distC = Math.hypot(f.x, f.z);

  if (options.whirlwind === true && f.skillCdTicks[1] === 0) {
    let near = 0;
    for (const m of state.monsters) {
      if (m.alive && Math.hypot(m.x - f.x, m.z - f.z) <= SKILL_WHIRLWIND.radius + m.radius - 0.3) near++;
    }
    if (near >= 2) out.whirlwind = true;
  }

  // 圈快缩过来了：先往里走。
  if (distC > planR - 10 && distC > 1) {
    out.moveX = -f.x / distC;
    out.moveZ = -f.z / distC;
    return;
  }
  // 残血休息（身边没有怪追着才歇得住；有怪就接着打）。
  if (options.restBelow !== undefined && f.hp < f.stats.maxHp * options.restBelow) {
    let chased = false;
    for (const m of state.monsters) if (m.alive && m.targetFighterId === 0) chased = true;
    if (!chased) return;
  }

  let tx = 0;
  let tz = 0;
  let stop = 0;
  let found = false;
  // 20 米内有更好的装备就先去捡。
  let bestD = 20;
  for (const l of state.loot) {
    if (!l.alive || !isUpgrade(f.gear, l.item)) continue;
    const d = Math.hypot(l.x - f.x, l.z - f.z);
    if (d < bestD && Math.hypot(l.x, l.z) < planR - 6) {
      bestD = d;
      tx = l.x;
      tz = l.z;
      stop = 0.2;
      found = true;
    }
  }
  if (!found) {
    let maxTier = options.maxTier ?? 0;
    if (maxTier === 0) {
      maxTier = 1;
      for (let t = 1; t < 3; t++) if (f.power >= BOT_TIER_MIN_POWER[t]! || c.phase >= t) maxTier = t + 1;
    }
    bestD = Infinity;
    for (const m of state.monsters) {
      if (!m.alive || m.returning || m.tier > maxTier) continue;
      if (Math.hypot(m.x, m.z) > planR - 12) continue;
      // 已经追着我的怪优先（不然会背对着它们走）。
      const real = Math.hypot(m.x - f.x, m.z - f.z);
      // 太远的不去（不会为了一只怪横穿地图）。
      if (real > SEARCH_RADIUS && m.targetFighterId !== 0) continue;
      const d = real - (m.targetFighterId === 0 ? 30 : 0);
      if (d < bestD) {
        bestD = d;
        tx = m.x;
        tz = m.z;
        stop = FIGHTER_RADIUS + m.radius + ATTACK_RANGE * STOP_FRACTION;
        found = true;
      }
    }
  }
  if (!found) {
    // 附近没怪：沿着当前这一圈顺时针溜达着找（太靠外就同时往里收一点）。
    if (distC < 1) return;
    const inward = distC > planR - 30 ? 0.5 : 0;
    out.moveX = f.z / distC - (f.x / distC) * inward;
    out.moveZ = -f.x / distC - (f.z / distC) * inward;
    return;
  }
  const dx = tx - f.x;
  const dz = tz - f.z;
  const d = Math.hypot(dx, dz);
  if (d <= stop) return;
  out.moveX = dx / d;
  out.moveZ = dz / d;
}

/** 让脚本真人玩一局（其余 7 个是 AI），返回体验统计。 */
export function runActiveHuman(seed: number, options: ActiveHumanOptions): ActiveHumanResult {
  const state = createMatch({ seed, humanCount: 1 });
  const f = state.fighters[0]!;
  const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false };
  const inputs = [input];
  const minutes = Math.ceil(options.seconds / 60);
  const result: ActiveHumanResult = {
    seed,
    state,
    survivedSeconds: 0,
    dead: false,
    killerKind: 'none',
    killedBy: '',
    firstHitByFighterSecond: -1,
    firstHitOnFighterSecond: -1,
    damageFromFighters: 0,
    damageFromMonsters: 0,
    killsByTier: [0, 0, 0, 0],
    killsPerMinute: Array.from({ length: minutes }, () => 0),
    minHpFraction: 1,
    minHpFractionRing1: 1,
    longestDrySeconds: 0,
    finalPower: 0,
    finalGear: [],
  };
  let lastKillTick = 0;
  const endTick = options.seconds * TICKS_PER_SECOND;
  while (state.phase === 'running' && state.tick < endTick && f.alive) {
    scriptInput(state, options, input);
    stepMatch(state, inputs);
    const sec = state.tick / TICKS_PER_SECOND;
    for (const e of state.events) {
      if (e.type === 'attack') {
        if (e.targetKind === 'fighter' && e.targetId === 0) {
          if (e.attackerKind === 'fighter') {
            result.damageFromFighters += e.damage;
            if (result.firstHitByFighterSecond < 0) result.firstHitByFighterSecond = sec;
          } else {
            result.damageFromMonsters += e.damage;
          }
        } else if (e.attackerKind === 'fighter' && e.attackerId === 0 && e.targetKind === 'fighter') {
          if (result.firstHitOnFighterSecond < 0) result.firstHitOnFighterSecond = sec;
        }
      } else if (e.type === 'monster-death' && e.killerFighterId === 0) {
        result.killsByTier[e.tier - 1]!++;
        const minute = Math.min(minutes - 1, Math.floor((state.tick - 1) / (60 * TICKS_PER_SECOND)));
        result.killsPerMinute[minute]!++;
        const dry = (state.tick - lastKillTick) / TICKS_PER_SECOND;
        if (dry > result.longestDrySeconds) result.longestDrySeconds = dry;
        lastKillTick = state.tick;
      } else if (e.type === 'fighter-death' && e.fighterId === 0) {
        result.dead = true;
        result.killerKind = e.killerKind;
        result.killedBy = e.killerName;
      }
    }
    const frac = f.alive ? f.hp / f.stats.maxHp : 0;
    if (frac < result.minHpFraction) result.minHpFraction = frac;
    if (f.power < BOT_TIER_MIN_POWER[1]! && state.circle.phase === 0 && frac < result.minHpFractionRing1) {
      result.minHpFractionRing1 = frac;
    }
  }
  const dry = (state.tick - lastKillTick) / TICKS_PER_SECOND;
  if (dry > result.longestDrySeconds) result.longestDrySeconds = dry;
  result.survivedSeconds = state.tick / TICKS_PER_SECOND;
  result.finalPower = f.power;
  result.finalGear = [...f.gear];
  return result;
}

/** 一行摘要。 */
export function formatActiveHuman(r: ActiveHumanResult): string {
  const gear = r.finalGear.map((g) => (g < 0 ? '-' : '白绿蓝紫'[g])).join('');
  const fate = r.dead ? `第 ${r.survivedSeconds.toFixed(0)} 秒死于 ${r.killedBy}` : `活到 ${r.survivedSeconds.toFixed(0)} 秒`;
  return (
    `seed ${String(r.seed).padStart(4)} | ${fate.padEnd(16)} | 被人打 ${String(Math.round(r.damageFromFighters)).padStart(4)}（首次 ${r.firstHitByFighterSecond.toFixed(0)}s）` +
    ` 被怪打 ${String(Math.round(r.damageFromMonsters)).padStart(5)} | 最低血 ${Math.round(r.minHpFraction * 100)}%（外圈阶段 ${Math.round(r.minHpFractionRing1 * 100)}%）` +
    ` | 杀怪 ${r.killsByTier.join('/')} 每分钟 [${r.killsPerMinute.join(',')}] 最长空窗 ${r.longestDrySeconds.toFixed(0)}s | 战力 ${r.finalPower} ${gear}`
  );
}

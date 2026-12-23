/**
 * 测试辅助：一个“真的在玩”的脚本真人（0 号），用来检查真人的实际体验。
 * 打法很朴素：走向最近的、自己这身装备该打的怪 → 站着自动普攻 → 怪清完了就走到掉落物 / 遗物旁边停下按 F，
 *   等过防误触时间后选“替换”（换上战力更高）或“分解”（换余烬）→ 圈快缩过来就往里走。
 * 不躲人、不逃跑、不用冲刺（比真人笨），所以它能活下来说明规则本身对真人是友好的。
 */
import {
  ATTACK_RANGE,
  BOT_TIER_MIN_POWER,
  FIGHTER_RADIUS,
  MONSTER_TIERS,
  NORMAL_MONSTER_TIER_COUNT,
  SKILL_WHIRLWIND,
  TICKS_PER_SECOND,
} from '../config.ts';
import { isUpgrade } from '../gear.ts';
import { currentLootItem } from '../looting.ts';
import { gearRarities, rarityLetters } from './helpers.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { FighterInput, MatchState } from '../types.ts';
import { detourAroundWater } from '../world-water.ts';

export interface ActiveHumanOptions {
  /** 跑多少秒（真人死了或比赛结束会提前停）。 */
  seconds: number;
  /** 钢刃回旋好了、身边有 2 只以上的怪就放。默认不放（只用普攻）。 */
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
  /**
   * 最后 LAST_SECONDS 秒里（死前 / 跑完前）被别的玩家、被怪各打掉多少血。
   * 用来分清“被怪打死”到底是怪的问题，还是被人打残以后怪补的最后一下。
   */
  lastDamageFromFighters: number;
  lastDamageFromMonsters: number;
  /** 各档怪杀了几只（下标 = 档位 - 1）：[棘妖, 狼, 灰疤兽人, 烬鳞龙裔, 烬冠禁卫, 首领]。 */
  killsByTier: number[];
  /** 每一分钟里杀了几只怪（下标 = 第几分钟，从 0 开始）。 */
  killsPerMinute: number[];
  /** 全程血量比例的最低点；以及只看“在打第 1 档怪的那段时间”（战力还没到第 2 档门槛）的最低点。 */
  minHpFraction: number;
  minHpFractionRing1: number;
  /** 最长连续多少秒没杀到怪（从开局算起，到结束或死亡为止）。 */
  longestDrySeconds: number;
  finalPower: number;
  /** 身上四件的品质（-1 = 没穿）。 */
  finalGear: number[];
  finalRealm: number;
  finalExp: number;
  /** 按 F 开了几次窗口、替换了几件、分解了几件（含自动分解）。 */
  lootOpens: number;
  lootReplaces: number;
  lootDismantles: number;
  /** 升到第 N 层阶位是第几秒（下标 0 不用；没升到为 -1）。 */
  realmSeconds: number[];
}

/** lastDamageFrom* 统计的是最后这么多秒。 */
export const LAST_SECONDS = 10;
const STOP_FRACTION = 0.6;
/** 走到离掉落物这么近就停下按 F。 */
const LOOT_STOP = 1.2;
const around = { x: 0, z: 0, length: 0 };
/** 只找这么远以内的怪。 */
const SEARCH_RADIUS = 70;

/** 算出脚本真人这一步的输入（写进 out）。 */
function scriptInput(state: MatchState, options: ActiveHumanOptions, out: FighterInput): void {
  out.moveX = 0;
  out.moveZ = 0;
  out.dash = false;
  out.whirlwind = false;
  out.interact = false;
  out.lootChoice = 'none';
  const f = state.fighters[0]!;
  if (!f.alive) return;
  // 窗口开着：站着不动，过了防误触时间就选（换上战力更高 → 替换，否则分解）。
  if (f.looting !== null) {
    const item = currentLootItem(state, f);
    if (item !== null && state.tick >= f.looting.decideTick) out.lootChoice = isUpgrade(f, item) ? 'replace' : 'dismantle';
    return;
  }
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
  // 身边没有追着我的怪时：20 米内有更好的装备、或者 8 米内有任何掉落（分解换余烬），就走过去按 F。
  let chasedNear = false;
  for (const m of state.monsters) {
    if (m.alive && m.targetFighterId === 0 && Math.hypot(m.x - f.x, m.z - f.z) < 9 + m.radius) chasedNear = true;
  }
  let bestD = 20;
  if (!chasedNear) {
    const consider = (x: number, z: number, upgrade: boolean): void => {
      const d = Math.hypot(x - f.x, z - f.z);
      if (d >= bestD || (!upgrade && d > 8) || Math.hypot(x, z) >= planR - 6) return;
      bestD = d;
      tx = x;
      tz = z;
      stop = LOOT_STOP;
      found = true;
    };
    for (const l of state.loot) if (l.alive) consider(l.x, l.z, isUpgrade(f, l.item));
    for (const b of state.bags) if (b.alive) consider(b.x, b.z, b.items.some((it) => isUpgrade(f, it)));
    if (found && bestD <= LOOT_STOP) {
      // 到了：站定按 F。
      out.interact = true;
      return;
    }
  }
  if (!found) {
    let maxTier = options.maxTier ?? 0;
    if (maxTier === 0) {
      maxTier = 1;
      for (let t = 1; t < NORMAL_MONSTER_TIER_COUNT; t++) if (f.power >= BOT_TIER_MIN_POWER[t]! || c.phase >= t) maxTier = t + 1;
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
  let dx = tx - f.x;
  let dz = tz - f.z;
  let d = Math.hypot(dx, dz);
  if (d <= stop) return;
  // 隔着河：真人看得见桥在哪，会自己绕过去（2026-12-23 有了河和湖以后加的；没有这一段，脚本会一直顶着河岸走）。
  if (detourAroundWater(state.map, f.x, f.z, tx, tz, around)) {
    dx = around.x - f.x;
    dz = around.z - f.z;
    d = Math.hypot(dx, dz);
    if (d < 1e-6) return;
  }
  out.moveX = dx / d;
  out.moveZ = dz / d;
}

/** 让脚本真人玩一局（其余 7 个是 AI），返回体验统计。 */
export function runActiveHuman(seed: number, options: ActiveHumanOptions): ActiveHumanResult {
  const state = createMatch({ seed, humanCount: 1 });
  const f = state.fighters[0]!;
  const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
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
    lastDamageFromFighters: 0,
    lastDamageFromMonsters: 0,
    killsByTier: MONSTER_TIERS.map(() => 0),
    killsPerMinute: Array.from({ length: minutes }, () => 0),
    minHpFraction: 1,
    minHpFractionRing1: 1,
    longestDrySeconds: 0,
    finalPower: 0,
    finalGear: [],
    finalRealm: 0,
    finalExp: 0,
    lootOpens: 0,
    lootReplaces: 0,
    lootDismantles: 0,
    realmSeconds: Array.from({ length: 9 }, () => -1),
  };
  let lastKillTick = 0;
  // 每秒被人 / 被怪打掉的血（下标 = 第几秒），最后用来算“最后 LAST_SECONDS 秒”。
  const perSecondFromFighters: number[] = [];
  const perSecondFromMonsters: number[] = [];
  let lastGear = gearRarities(f.gear);
  const endTick = options.seconds * TICKS_PER_SECOND;
  while (state.phase === 'running' && state.tick < endTick && f.alive) {
    scriptInput(state, options, input);
    stepMatch(state, inputs);
    const sec = state.tick / TICKS_PER_SECOND;
    for (const e of state.events) {
      if (e.type === 'attack') {
        if (e.targetKind === 'fighter' && e.targetId === 0) {
          const bucket = Math.floor(sec);
          if (e.attackerKind === 'fighter') {
            result.damageFromFighters += e.damage;
            perSecondFromFighters[bucket] = (perSecondFromFighters[bucket] ?? 0) + e.damage;
            if (result.firstHitByFighterSecond < 0) result.firstHitByFighterSecond = sec;
          } else {
            result.damageFromMonsters += e.damage;
            perSecondFromMonsters[bucket] = (perSecondFromMonsters[bucket] ?? 0) + e.damage;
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
      } else if (e.type === 'loot-open' && e.fighterId === 0 && e.first) {
        result.lootOpens++;
      } else if (e.type === 'loot-replace' && e.fighterId === 0) {
        result.lootReplaces++;
      } else if (e.type === 'loot-dismantle' && e.fighterId === 0) {
        result.lootDismantles++;
      } else if (e.type === 'realm-up' && e.fighterId === 0) {
        result.realmSeconds[e.level] = sec;
      } else if (e.type === 'fighter-death' && e.fighterId === 0) {
        // 遗物已经掉了，身上是空的：记死前那一刻的装备要在这之前（见下面的 lastGear）。
        result.dead = true;
        result.killerKind = e.killerKind;
        result.killedBy = e.killerName;
      }
    }
    if (f.alive) lastGear = gearRarities(f.gear);
    const frac = f.alive ? f.hp / f.stats.maxHp : 0;
    if (frac < result.minHpFraction) result.minHpFraction = frac;
    if (f.power < BOT_TIER_MIN_POWER[1]! && state.circle.phase === 0 && frac < result.minHpFractionRing1) {
      result.minHpFractionRing1 = frac;
    }
  }
  const dry = (state.tick - lastKillTick) / TICKS_PER_SECOND;
  if (dry > result.longestDrySeconds) result.longestDrySeconds = dry;
  result.survivedSeconds = state.tick / TICKS_PER_SECOND;
  // 正好 LAST_SECONDS 个“一秒桶”：死的那一秒（或跑完的那一秒）算最后一个，再往前数 LAST_SECONDS - 1 个。
  for (let sec = Math.max(0, Math.floor(result.survivedSeconds) - LAST_SECONDS + 1); sec <=Math.floor(result.survivedSeconds); sec++) {
    result.lastDamageFromFighters += perSecondFromFighters[sec] ?? 0;
    result.lastDamageFromMonsters += perSecondFromMonsters[sec] ?? 0;
  }
  result.finalPower = f.power;
  result.finalGear = lastGear;
  result.finalRealm = f.realmLevel;
  result.finalExp = f.exp;
  return result;
}

/** 一行摘要。 */
export function formatActiveHuman(r: ActiveHumanResult): string {
  const gear = rarityLetters(r.finalGear);
  const fate = r.dead ? `第 ${r.survivedSeconds.toFixed(0)} 秒死于 ${r.killedBy}` : `活到 ${r.survivedSeconds.toFixed(0)} 秒`;
  return (
    `seed ${String(r.seed).padStart(4)} | ${fate.padEnd(16)} | 被人打 ${String(Math.round(r.damageFromFighters)).padStart(4)}（首次 ${r.firstHitByFighterSecond.toFixed(0)}s）` +
    ` 被怪打 ${String(Math.round(r.damageFromMonsters)).padStart(5)} | 最低血 ${Math.round(r.minHpFraction * 100)}%（外圈阶段 ${Math.round(r.minHpFractionRing1 * 100)}%）` +
    ` | 杀怪 ${r.killsByTier.join('/')} 每分钟 [${r.killsPerMinute.join(',')}] 最长空窗 ${r.longestDrySeconds.toFixed(0)}s | 战力 ${r.finalPower} ${gear} 阶位 ${r.finalRealm}（余烬 ${r.finalExp}）| F ${r.lootOpens} 换 ${r.lootReplaces} 拆 ${r.lootDismantles}`
  );
}

/**
 * 测试辅助：把一局跑到结束并收集统计数据。
 */
import { TICKS_PER_SECOND } from '../config.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { FighterInput, MatchState } from '../types.ts';

export interface MatchSummary {
  seed: number;
  state: MatchState;
  endSecond: number;
  wallMs: number;
  /** 每个死者的死因，按死亡顺序。 */
  deathCauses: ('fighter' | 'monster' | 'circle')[];
  /** 每次死亡发生在第几秒。 */
  deathSeconds: number[];
  fighterDeaths: number;
  monsterDeaths: number;
  circleDeaths: number;
  /** 第一次玩家杀玩家发生在第几秒；没有为 -1。 */
  firstPkSecond: number;
  winnerPower: number;
  /** 冠军在比赛结束时身上的四件装备品质。 */
  winnerGear: number[];
  /** 第 5 / 10 分钟时活着的人的平均战力（没人活着或比赛已结束为 0）。 */
  avgPowerAt5: number;
  avgPowerAt10: number;
  /** 卡住检测发现的问题（空 = 没问题）。 */
  stuckReports: string[];
  monstersKilled: number;
  /** 成长曲线：在 PROGRESS_SECONDS 的每个时刻，对活着的人拍一张快照（比赛已结束的时刻没有）。 */
  progress: ProgressSample[];
  /** 每个人捡到第一件装备是第几秒（没捡到过为 -1），下标 = 玩家 id。 */
  firstItemSeconds: number[];
  /** 每个人第一次穿上某品质装备是第几秒：[白, 绿, 蓝, 紫]，没穿过为 -1。下标 = 玩家 id。 */
  firstRaritySeconds: number[][];
  /** 冠军一整局打死首领了吗。 */
  bossKilled: boolean;
}

/** 成长曲线的采样时刻（秒）：1 / 2 / 3 / 5 / 8 分钟。 */
export const PROGRESS_SECONDS = [60, 120, 180, 300, 480] as const;

export interface ProgressSample {
  second: number;
  alive: number;
  avgPower: number;
  maxPower: number;
  /** 活着的人身上所有部位的品质分布：[没穿, 白, 绿, 蓝, 紫] 各占多少件。 */
  gearCounts: number[];
}

function sampleProgress(state: MatchState, second: number): ProgressSample {
  const gearCounts = [0, 0, 0, 0, 0];
  let alive = 0;
  let sum = 0;
  let max = 0;
  for (const f of state.fighters) {
    if (!f.alive) continue;
    alive++;
    sum += f.power;
    if (f.power > max) max = f.power;
    for (const g of f.gear) gearCounts[g + 1]!++;
  }
  return { second, alive, avgPower: alive > 0 ? Math.round(sum / alive) : 0, maxPower: max, gearCounts };
}

function avgAlivePower(state: MatchState): number {
  let sum = 0;
  let n = 0;
  for (const f of state.fighters) {
    if (f.alive) {
      sum += f.power;
      n++;
    }
  }
  return n > 0 ? Math.round(sum / n) : 0;
}

const WINDOW_TICKS = 20 * TICKS_PER_SECOND;
const SAMPLE_TICKS = 30;

export function runMatch(
  seed: number,
  humanCount = 0,
  inputs: readonly (FighterInput | undefined)[] = [],
  maxTicks = 60 * TICKS_PER_SECOND * 16,
): MatchSummary {
  const state = createMatch({ seed, humanCount });
  const deathCauses: MatchSummary['deathCauses'] = [];
  const deathSeconds: number[] = [];
  let firstPkSecond = -1;
  let avgPowerAt5 = 0;
  let avgPowerAt10 = 0;
  let monstersKilled = 0;
  let bossKilled = false;
  const progress: ProgressSample[] = [];
  const firstItemSeconds = state.fighters.map(() => -1);
  const firstRaritySeconds = state.fighters.map(() => [-1, -1, -1, -1]);
  const stuckReports: string[] = [];
  // 卡住检测：每个 AI 记一个 20 秒窗口的起点；窗口内打过架、或者圈已经很小，就不算。
  const winX = state.fighters.map((f) => f.x);
  const winZ = state.fighters.map((f) => f.z);
  const winStart = state.fighters.map(() => 0);
  const winMax = state.fighters.map(() => 0);
  const winFought = state.fighters.map(() => false);

  const t0 = performance.now();
  while (state.phase === 'running' && state.tick < maxTicks) {
    stepMatch(state, inputs);
    for (const e of state.events) {
      if (e.type === 'fighter-death') {
        deathCauses.push(e.killerKind);
        deathSeconds.push(Math.round(state.tick / TICKS_PER_SECOND));
        if (e.killerKind === 'fighter' && firstPkSecond < 0) firstPkSecond = state.tick / TICKS_PER_SECOND;
      } else if (e.type === 'monster-death') {
        monstersKilled++;
        if (e.tier === 4) bossKilled = true;
      } else if (e.type === 'loot-pickup') {
        const sec = state.tick / TICKS_PER_SECOND;
        if (firstItemSeconds[e.fighterId]! < 0) firstItemSeconds[e.fighterId] = sec;
        const fr = firstRaritySeconds[e.fighterId]!;
        if (fr[e.item.rarity]! < 0) fr[e.item.rarity] = sec;
      }
    }
    for (const sec of PROGRESS_SECONDS) {
      if (state.tick === sec * TICKS_PER_SECOND && state.phase === 'running') progress.push(sampleProgress(state, sec));
    }
    if (state.tick === 300 * TICKS_PER_SECOND) avgPowerAt5 = avgAlivePower(state);
    if (state.tick === 600 * TICKS_PER_SECOND) avgPowerAt10 = avgAlivePower(state);

    if (state.tick % SAMPLE_TICKS === 0) {
      for (const f of state.fighters) {
        const i = f.id;
        if (!f.alive || !f.isBot) continue;
        const d = Math.hypot(f.x - winX[i]!, f.z - winZ[i]!);
        if (d > winMax[i]!) winMax[i] = d;
        if (f.lastCombatTick >= winStart[i]! || state.circle.radius < 20) winFought[i] = true;
        if (state.tick - winStart[i]! >= WINDOW_TICKS) {
          if (!winFought[i] && winMax[i]! < 3) {
            stuckReports.push(
              `seed ${seed} ${f.name}(#${i}) 在第 ${Math.round(winStart[i]! / 60)}~${Math.round(state.tick / 60)} 秒只移动了 ${winMax[i]!.toFixed(2)} 米，goal=${f.goal} 位置=(${f.x.toFixed(1)},${f.z.toFixed(1)})`,
            );
          }
          winX[i] = f.x;
          winZ[i] = f.z;
          winStart[i] = state.tick;
          winMax[i] = 0;
          winFought[i] = false;
        }
      }
    }
  }
  const wallMs = performance.now() - t0;
  const winner = state.fighters[state.winnerId];
  return {
    seed,
    state,
    endSecond: state.tick / TICKS_PER_SECOND,
    wallMs,
    deathCauses,
    deathSeconds,
    fighterDeaths: deathCauses.filter((c) => c === 'fighter').length,
    monsterDeaths: deathCauses.filter((c) => c === 'monster').length,
    circleDeaths: deathCauses.filter((c) => c === 'circle').length,
    firstPkSecond,
    winnerPower: winner ? winner.power : 0,
    winnerGear: winner ? [...winner.gear] : [],
    avgPowerAt5,
    avgPowerAt10,
    stuckReports,
    monstersKilled,
    progress,
    firstItemSeconds,
    firstRaritySeconds,
    bossKilled,
  };
}

/** 一行摘要。 */
export function formatSummary(s: MatchSummary): string {
  const causes = s.deathCauses
    .map((c, i) => `${s.deathSeconds[i]}${c === 'fighter' ? '人' : c === 'monster' ? '怪' : '圈'}`)
    .join(' ');
  const gear = s.winnerGear.map((g) => (g < 0 ? '-' : '白绿蓝紫'[g])).join('');
  return (
    `seed ${String(s.seed).padStart(4)} | 结束 ${s.endSecond.toFixed(0).padStart(3)}s | 死因 ${causes} ` +
    `(人${s.fighterDeaths} 怪${s.monsterDeaths} 圈${s.circleDeaths}) | 首杀 ${s.firstPkSecond.toFixed(0).padStart(3)}s | ` +
    `冠军战力 ${String(s.winnerPower).padStart(4)} 装备 ${gear} | 5分均战力 ${s.avgPowerAt5} 10分 ${s.avgPowerAt10} | ` +
    `杀怪 ${s.monstersKilled} | 卡住 ${s.stuckReports.length} | ${s.wallMs.toFixed(0)}ms`
  );
}

/** 递归检查状态里有没有 NaN / 无穷大；返回第一个坏值的路径，没有则为空串。 */
export function findBadNumber(value: unknown, path = 'state'): string {
  if (typeof value === 'number') return Number.isFinite(value) ? '' : path;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const r = findBadNumber(value[i], `${path}[${i}]`);
      if (r) return r;
    }
    return '';
  }
  if (value !== null && typeof value === 'object') {
    for (const k of Object.keys(value)) {
      const r = findBadNumber((value as Record<string, unknown>)[k], `${path}.${k}`);
      if (r) return r;
    }
  }
  return '';
}

/** 成长曲线的一行摘要：每个采样时刻的“平均战力(最高战力) 没穿/白/绿/蓝/紫 件数”。 */
export function formatProgress(s: MatchSummary): string {
  const parts = s.progress.map(
    (p) => `${p.second / 60}分 ${p.avgPower}(${p.maxPower}) [${p.gearCounts.join('/')}]×${p.alive}人`,
  );
  const got = s.firstItemSeconds.filter((t) => t >= 0);
  const avgFirst = got.length > 0 ? got.reduce((a, b) => a + b, 0) / got.length : -1;
  return `seed ${String(s.seed).padStart(5)} | 首件 ${avgFirst.toFixed(0)}s | ${parts.join(' | ')} | 首领${s.bossKilled ? '已杀' : '没杀'}`;
}

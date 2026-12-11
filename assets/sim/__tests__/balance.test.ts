/**
 * 整局平衡测试：全 AI 对局跑到结束，检查“一定会正常结束”和几个平衡目标。
 */
import { describe, expect, it } from 'vitest';
import { FIGHTER_COUNT, MATCH_HARD_LIMIT_SECONDS } from '../config.ts';
import { NO_INPUT } from '../match.ts';
import { findBadNumber, formatSummary, runMatch, type MatchSummary } from './helpers.ts';

const SEEDS = [1, 2, 3, 7, 42, 99, 2024, 31337];

function checkFinished(s: MatchSummary): void {
  const { state } = s;
  expect(state.phase).toBe('finished');
  expect(s.endSecond).toBeLessThan(MATCH_HARD_LIMIT_SECONDS);
  expect(findBadNumber(state)).toBe('');
  const ranks = state.fighters.map((f) => f.rank).sort((a, b) => a - b);
  expect(ranks).toEqual(Array.from({ length: FIGHTER_COUNT }, (_, i) => i + 1));
  const winners = state.fighters.filter((f) => f.rank === 1);
  expect(winners.length).toBe(1);
  expect(winners[0]!.id).toBe(state.winnerId);
  expect(winners[0]!.alive).toBe(true);
  expect(state.fighters.filter((f) => f.alive).length).toBe(1);
}

describe('全 AI 整局', () => {
  const summaries: MatchSummary[] = [];
  // 先空跑一局热身（让 JIT 编译好），计时才公平。
  runMatch(12345);
  for (const seed of SEEDS) summaries.push(runMatch(seed));
  console.log('\n' + summaries.map(formatSummary).join('\n') + '\n');

  it.each(summaries.map((s) => [s.seed, s] as const))('seed %i 正常结束', (_seed, s) => {
    checkFinished(s);
  });

  it('单局模拟耗时 < 3 秒；平均每步远低于 1 毫秒', () => {
    let worstStepMs = 0;
    for (const s of summaries) {
      expect(s.wallMs).toBeLessThan(3000);
      const perStep = s.wallMs / s.state.tick;
      if (perStep > worstStepMs) worstStepMs = perStep;
    }
    console.log(`平均每步耗时（最慢的一局）：${(worstStepMs * 1000).toFixed(1)} 微秒`);
    expect(worstStepMs).toBeLessThan(0.25);
  });

  it('AI 不会长时间卡住不动', () => {
    const reports = summaries.flatMap((s) => s.stuckReports);
    expect(reports).toEqual([]);
  });

  it('平衡目标：多数人死于玩家之手、首杀够早、冠军装备够好', () => {
    const n = summaries.length;
    const avgFighterDeaths = summaries.reduce((a, s) => a + s.fighterDeaths, 0) / n;
    const earlyPk = summaries.filter((s) => s.firstPkSecond >= 0 && s.firstPkSecond < 360).length;
    const goodGear = summaries.filter((s) => s.winnerGear.filter((g) => g >= 2).length >= 3).length;
    console.log(
      `平均每局死于玩家 ${avgFighterDeaths.toFixed(2)} / 7；6 分钟内出现首杀 ${earlyPk}/${n} 局；冠军至少 3 件蓝/紫 ${goodGear}/${n} 局`,
    );
    expect(avgFighterDeaths).toBeGreaterThanOrEqual(4);
    expect(earlyPk).toBeGreaterThanOrEqual(Math.ceil(n * 0.6));
    expect(goodGear).toBeGreaterThanOrEqual(Math.ceil(n * 0.6));
  });
});

describe('有一个挂机真人的对局', () => {
  it('挂机的人会被淘汰，比赛照常结束', () => {
    for (const seed of [5, 6]) {
      const s = runMatch(seed, 1, [NO_INPUT]);
      console.log('挂机局 ' + formatSummary(s) + ` | 真人名次 ${s.state.fighters[0]!.rank} 死于 ${s.state.fighters[0]!.killedBy}`);
      checkFinished(s);
      const human = s.state.fighters[0]!;
      expect(human.isBot).toBe(false);
      expect(human.alive).toBe(false);
      expect(human.rank).toBeGreaterThan(1);
    }
  });
});

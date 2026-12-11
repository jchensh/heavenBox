/**
 * 装备成长节奏：多跑几局全 AI 对局，看“什么时候拿到第一件 / 什么时候大多是绿装 / 蓝装紫装什么时候出现”。
 * 目标（给会玩的人/AI 的参考）：十几二十秒拿到第一件 → 2～3 分钟大多是绿装 → 蓝装在中段出现 → 紫装主要来自内圈和首领、出得晚。
 * 这里的断言留了余量（防的是“一上来就满身紫”或“打到结束还是白板”这类跑偏），具体数字看打印出来的表。
 */
import { describe, expect, it } from 'vitest';
import { formatProgress, PROGRESS_SECONDS, runMatch, type MatchSummary } from './helpers.ts';

const SEEDS = [11, 23, 500, 777, 4096, 9001];

function median(values: number[]): number {
  const v = values.filter((x) => x >= 0).sort((a, b) => a - b);
  return v.length > 0 ? v[Math.floor(v.length / 2)]! : -1;
}
function mean(values: number[]): number {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

describe('装备成长节奏（全 AI 对局）', () => {
  const runs: MatchSummary[] = SEEDS.map((seed) => runMatch(seed));

  /** 所有对局、所有人：第一次穿上某品质的秒数。 */
  const firstOf = (rarity: number) => runs.flatMap((s) => s.firstRaritySeconds.map((f) => f[rarity]!));
  /** 第 index 个采样时刻，活着的人身上“品质 ≥ minRarity”的部位占比（全部对局合计）。 */
  function shareAtLeast(index: number, minRarity: number): number {
    let hit = 0;
    let all = 0;
    for (const s of runs) {
      const p = s.progress[index];
      if (p === undefined) continue;
      for (let g = 0; g < p.gearCounts.length; g++) {
        all += p.gearCounts[g]!;
        if (g - 1 >= minRarity) hit += p.gearCounts[g]!;
      }
    }
    return all > 0 ? hit / all : 0;
  }
  function avgPowerAt(index: number): number {
    return Math.round(mean(runs.map((s) => s.progress[index]).filter((p) => p !== undefined).map((p) => p!.avgPower)));
  }

  it('打印成长曲线', () => {
    const lines = runs.map(formatProgress);
    lines.push(
      '平均战力：' + PROGRESS_SECONDS.map((sec, i) => `${sec / 60}分 ${avgPowerAt(i)}`).join(' → ') + '（裸装 300 / 全白 459 / 全绿 642 / 全蓝 895 / 全紫 1245）',
    );
    lines.push(
      '绿装及以上的部位占比：' + PROGRESS_SECONDS.map((sec, i) => `${sec / 60}分 ${Math.round(shareAtLeast(i, 1) * 100)}%`).join(' → '),
    );
    lines.push(
      '蓝装及以上的部位占比：' + PROGRESS_SECONDS.map((sec, i) => `${sec / 60}分 ${Math.round(shareAtLeast(i, 2) * 100)}%`).join(' → '),
    );
    lines.push(
      '紫装的部位占比：' + PROGRESS_SECONDS.map((sec, i) => `${sec / 60}分 ${Math.round(shareAtLeast(i, 3) * 100)}%`).join(' → '),
    );
    lines.push(
      `第一件装备：中位 ${median(runs.flatMap((s) => s.firstItemSeconds)).toFixed(0)} 秒；` +
        `第一件绿装中位 ${median(firstOf(1)).toFixed(0)} 秒，蓝装 ${median(firstOf(2)).toFixed(0)} 秒，紫装 ${median(firstOf(3)).toFixed(0)} 秒` +
        `（全场最早的蓝 ${Math.min(...firstOf(2).filter((x) => x >= 0)).toFixed(0)} 秒、紫 ${Math.min(...firstOf(3).filter((x) => x >= 0), 9999).toFixed(0)} 秒）`,
    );
    const winners = runs.map((s) => s.winnerGear.map((g) => (g < 0 ? '-' : '白绿蓝紫'[g])).join(''));
    lines.push(`冠军装备：${winners.join(' ')}；首领被打死 ${runs.filter((s) => s.bossKilled).length}/${runs.length} 局`);
    console.log('\n' + lines.join('\n') + '\n');
  });

  it('开局很快就有第一件装备（中位数 ≤ 25 秒），几乎人人都捡得到', () => {
    const first = runs.flatMap((s) => s.firstItemSeconds);
    expect(median(first)).toBeLessThanOrEqual(25);
    expect(first.filter((x) => x >= 0).length / first.length).toBeGreaterThanOrEqual(0.85);
  });

  it('战力一路往上走：1 → 2 → 3 → 5 → 8 分钟的平均战力递增', () => {
    for (let i = 1; i < PROGRESS_SECONDS.length; i++) expect(avgPowerAt(i)).toBeGreaterThan(avgPowerAt(i - 1));
    // 1 分钟时还远没成型，8 分钟时至少是全绿以上的水平。
    expect(avgPowerAt(0)).toBeLessThan(560);
    expect(avgPowerAt(4)).toBeGreaterThan(750);
  });

  it('3 分钟时大多是绿装（绿及以上 ≥ 55%），但蓝装还是少数（< 35%）', () => {
    expect(shareAtLeast(2, 1)).toBeGreaterThanOrEqual(0.55);
    expect(shareAtLeast(2, 2)).toBeLessThan(0.35);
  });

  it('蓝装在中段才普及：第一件蓝装的中位时间在 3.3～6 分钟', () => {
    const m = median(firstOf(2));
    expect(m).toBeGreaterThanOrEqual(200);
    expect(m).toBeLessThanOrEqual(360);
    // 2 分钟时蓝装还很少见。
    expect(shareAtLeast(1, 2)).toBeLessThan(0.12);
  });

  it('紫装出得晚、而且稀有：2 分钟时几乎没有（< 2%），3 分钟时不到 8%，8 分钟时也不到一半', () => {
    expect(shareAtLeast(1, 3)).toBeLessThan(0.02);
    expect(shareAtLeast(2, 3)).toBeLessThan(0.08);
    expect(shareAtLeast(4, 3)).toBeLessThan(0.5);
  });

  it('冠军通常是蓝/紫为主，但不是局局满身紫', () => {
    const mostlyGood = runs.filter((s) => s.winnerGear.filter((g) => g >= 2).length >= 3).length;
    const fullPurple = runs.filter((s) => s.winnerGear.every((g) => g === 3)).length;
    expect(mostlyGood).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.6));
    expect(fullPurple).toBeLessThan(runs.length);
  });
});

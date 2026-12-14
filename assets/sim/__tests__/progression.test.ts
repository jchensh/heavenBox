/**
 * 成长节奏（第 3 轮：8 档品质 + 余烬阶位 + 手动搜刮）：多跑几局全 AI 对局，看战力、阶位、装备品质怎么随时间涨。
 * 目标：
 *  - 十几二十秒搜刮到第一件；战力一路往上走；
 *  - 积极的人大约 1 分钟升一层阶位，好的一局打到后期才进领主，领主高阶很少见；
 *  - 外圈出粗铁 / 翠铜，越往里越好；冠军通常一身辉金 / 龙血，星陨 / 烬冠是稀有的惊喜。
 * 这里的断言留了余量（防的是“一上来就满身神装”或“打到结束还是白板”这类跑偏），具体数字看打印出来的表。
 */
import { describe, expect, it } from 'vitest';
import { RARITY_COUNT, RARITY_NAMES, REALMS } from '../config.ts';
import { formatProgress, PROGRESS_SECONDS, rarityLetters, runMatch, type MatchSummary } from './helpers.ts';

const SEEDS = [11, 23, 500, 777, 4096, 9001, 1, 2, 3, 7, 42, 99, 2024, 31337, 64, 128];

function median(values: number[]): number {
  const v = values.filter((x) => x >= 0).sort((a, b) => a - b);
  return v.length > 0 ? v[Math.floor(v.length / 2)]! : -1;
}
function mean(values: number[]): number {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}
const pct = (x: number) => `${Math.round(x * 100)}%`;

describe('成长节奏（全 AI 对局）', () => {
  const runs: MatchSummary[] = SEEDS.map((seed) => runMatch(seed));

  /** 所有对局、所有人：第一次穿上某品质的秒数。 */
  const firstOf = (rarity: number) => runs.flatMap((s) => s.firstRaritySeconds.map((f) => f[rarity]!));
  /** 所有对局、所有人：升到某一层阶位的秒数（没升到为 -1）。 */
  const realmAt = (level: number) => runs.flatMap((s) => s.realmSeconds.map((r) => r[level]!));
  /** 第 index 个采样时刻，活着的人身上各品质的件数（全部对局合计）：[没穿, 粗铁 … 烬冠]。 */
  function gearCountsAt(index: number): number[] {
    const counts = Array.from({ length: RARITY_COUNT + 1 }, () => 0);
    for (const s of runs) {
      const p = s.progress[index];
      if (p === undefined) continue;
      p.gearCounts.forEach((c, g) => (counts[g]! += c));
    }
    return counts;
  }
  /** 第 index 个采样时刻，活着的人身上“品质 ≥ minRarity”的部位占比。 */
  function shareAtLeast(index: number, minRarity: number): number {
    const counts = gearCountsAt(index);
    const all = counts.reduce((a, b) => a + b, 0);
    let hit = 0;
    for (let g = minRarity + 1; g < counts.length; g++) hit += counts[g]!;
    return all > 0 ? hit / all : 0;
  }
  const samplesAt = (index: number) => runs.map((s) => s.progress[index]).filter((p) => p !== undefined);
  const avgPowerAt = (index: number) => Math.round(mean(samplesAt(index).map((p) => p!.avgPower)));
  const maxPowerAt = (index: number) => Math.round(mean(samplesAt(index).map((p) => p!.maxPower)));
  const avgRealmAt = (index: number) => mean(samplesAt(index).map((p) => p!.avgRealm));
  const maxRealmAt = (index: number) => mean(samplesAt(index).map((p) => p!.maxRealm));

  const winnerPieces = runs.flatMap((s) => s.winnerGear);
  const winnerMeanRarity = mean(winnerPieces.filter((g) => g >= 0));
  const winnerTop2 = winnerPieces.filter((g) => g >= 6).length / runs.length;
  const winnerRainbow = winnerPieces.filter((g) => g === 7).length / runs.length;

  it('打印成长表', () => {
    const lines = runs.map(formatProgress);
    lines.push('');
    lines.push('时刻 | 活着的人平均战力（各局最高的平均） | 平均阶位层数（各局最高的平均） | 身上各品质的部位占比：没穿 / ' + RARITY_NAMES.join(' / '));
    PROGRESS_SECONDS.forEach((sec, i) => {
      const counts = gearCountsAt(i);
      const all = counts.reduce((a, b) => a + b, 0) || 1;
      lines.push(
        `${String(sec / 60).padStart(2)} 分 | ${String(avgPowerAt(i)).padStart(4)}（${maxPowerAt(i)}） | ${avgRealmAt(i).toFixed(1)}（${maxRealmAt(i).toFixed(1)}） | ` +
          counts.map((c) => pct(c / all).padStart(4)).join(' / ') + `  （${samplesAt(i).length} 局还在打）`,
      );
    });
    lines.push('');
    lines.push(
      '升到各层阶位的时间（中位数，秒；括号里是“升到的人占全部人的比例”）：' +
        REALMS.slice(1).map((cfg) => `${cfg.name} ${median(realmAt(cfg.level)).toFixed(0)}（${pct(realmAt(cfg.level).filter((x) => x >= 0).length / (runs.length * 8))}）`).join(' → '),
    );
    lines.push(
      `第一件装备：中位 ${median(runs.flatMap((s) => s.firstItemSeconds)).toFixed(0)} 秒；第一次穿上各品质的中位时间：` +
        RARITY_NAMES.map((n, r) => `${n} ${median(firstOf(r)).toFixed(0)}s`).join(' / '),
    );
    lines.push(
      `冠军装备：${runs.map((s) => rarityLetters(s.winnerGear) + `(境${s.winnerRealm})`).join(' ')}`,
    );
    lines.push(
      `冠军平均品质 ${winnerMeanRarity.toFixed(2)}（4 = 辉金，5 = 龙血）；平均每个冠军 ${winnerTop2.toFixed(2)} 件星陨以上、${winnerRainbow.toFixed(2)} 件烬冠；` +
        `冠军平均战力 ${Math.round(mean(runs.map((s) => s.winnerPower)))}、平均阶位 ${mean(runs.map((s) => s.winnerRealm)).toFixed(1)}；` +
        `首领被打死 ${runs.filter((s) => s.bossKilled).length}/${runs.length} 局`,
    );
    const loot = runs.reduce(
      (a, s) => ({
        replace: a.replace + s.lootCounts.replace, dismantle: a.dismantle + s.lootCounts.dismantle, auto: a.auto + s.lootCounts.autoDismantle,
        taken: a.taken + s.lootCounts.taken, moved: a.moved + s.lootCounts.closeMoved, bag: a.bag + s.lootCounts.bagItemsLooted, killed: a.killed + s.killedWhileLooting,
      }),
      { replace: 0, dismantle: 0, auto: 0, taken: 0, moved: 0, bag: 0, killed: 0 },
    );
    const n = runs.length;
    lines.push(
      `每局搜刮：替换 ${(loot.replace / n).toFixed(0)} 件、手动分解 ${(loot.dismantle / n).toFixed(0)} 件、自动分解 ${(loot.auto / n).toFixed(0)} 件，` +
        `其中来自遗物 ${(loot.bag / n).toFixed(1)} 件；被别人抢先 ${(loot.taken / n).toFixed(1)} 次；走开关窗 ${(loot.moved / n).toFixed(1)} 次；开着窗口被人打死 ${(loot.killed / n).toFixed(2)} 人`,
    );
    console.log('\n' + lines.join('\n') + '\n');
  });

  it('开局很快就有第一件装备（中位数 ≤ 30 秒），几乎人人都搜刮得到', () => {
    const first = runs.flatMap((s) => s.firstItemSeconds);
    expect(median(first)).toBeLessThanOrEqual(30);
    expect(first.filter((x) => x >= 0).length / first.length).toBeGreaterThanOrEqual(0.85);
  });

  it('战力一路往上走：1 → 2 → 3 → 5 → 8 分钟的平均战力递增，而且涨得明显', () => {
    for (let i = 1; i < PROGRESS_SECONDS.length; i++) expect(avgPowerAt(i)).toBeGreaterThan(avgPowerAt(i - 1) * 1.1);
    // 1 分钟时还远没成型；8 分钟时至少是一身辉金的水平。
    expect(avgPowerAt(0)).toBeLessThan(600);
    expect(avgPowerAt(4)).toBeGreaterThan(1300);
  });

  it('阶位节奏：前几层大约 1 分钟一层', () => {
    // 扈从中阶：多数人 1～2 分钟内到；骑士初阶：3～5 分钟。
    const l1 = median(realmAt(1));
    const l3 = median(realmAt(3));
    expect(l1).toBeGreaterThanOrEqual(30);
    expect(l1).toBeLessThanOrEqual(110);
    expect(l3).toBeGreaterThanOrEqual(140);
    expect(l3).toBeLessThanOrEqual(300);
    // 活着的人的平均层数：2 分钟约 1 层、3 分钟约 2 层、5 分钟 3～5 层。
    expect(avgRealmAt(1)).toBeGreaterThan(0.6);
    expect(avgRealmAt(1)).toBeLessThan(2.2);
    expect(avgRealmAt(2)).toBeGreaterThan(1.3);
    expect(avgRealmAt(2)).toBeLessThan(3.2);
    expect(avgRealmAt(3)).toBeGreaterThan(2.5);
    expect(avgRealmAt(3)).toBeLessThan(5.2);
    // 每一局领头的那个人：5 分钟时大约 5 层上下（一分钟一层）。
    expect(maxRealmAt(3)).toBeGreaterThan(3.5);
    expect(maxRealmAt(3)).toBeLessThan(6.5);
  });

  it('领主是后期的事：3 分钟时几乎没人进领主；一整局下来进领主的人不到四成，领主高阶极少（不到 4%）', () => {
    // 极少数“开局就捡到好武器、直接冲进内圈”的幸运儿会提前（一路滚雪球），所以看的是“绝大多数”而不是“最早的那一个”。
    expect(samplesAt(2).filter((p) => p!.maxRealm >= 6).length).toBeLessThanOrEqual(1);
    const total = runs.length * 8;
    const heaven = realmAt(6).filter((x) => x >= 0);
    expect(heaven.length / total).toBeLessThan(0.4);
    expect(heaven.length).toBeGreaterThan(0);
    // 4 分钟前就进领主的人不到全部人的 3%。
    expect(heaven.filter((x) => x < 240).length / total).toBeLessThan(0.03);
    expect(median(realmAt(6))).toBeGreaterThanOrEqual(330);
    expect(realmAt(8).filter((x) => x >= 0).length / total).toBeLessThan(0.04);
    // 冠军也不是人人都到领主中阶以上：平均层数在 5～7.2 之间。
    const winnerRealm = mean(runs.map((s) => s.winnerRealm));
    expect(winnerRealm).toBeGreaterThanOrEqual(5);
    expect(winnerRealm).toBeLessThanOrEqual(7.2);
  });

  it('外圈出低档：1 分钟时八成以上是粗铁 / 翠铜 / 没穿，紫晶以上不到 5%；3 分钟时辉金以上还是少数（< 20%）', () => {
    expect(1 - shareAtLeast(0, 2)).toBeGreaterThan(0.8);
    expect(shareAtLeast(0, 3)).toBeLessThan(0.05);
    expect(shareAtLeast(2, 4)).toBeLessThan(0.2);
    // 2 分钟时紫晶以上还很少见。
    expect(shareAtLeast(1, 3)).toBeLessThan(0.2);
  });

  it('越往后越好：霜银以上、辉金以上的占比都随时间上升', () => {
    for (let i = 1; i < PROGRESS_SECONDS.length; i++) {
      expect(shareAtLeast(i, 2)).toBeGreaterThan(shareAtLeast(i - 1, 2));
      expect(shareAtLeast(i, 4)).toBeGreaterThanOrEqual(shareAtLeast(i - 1, 4));
    }
    expect(shareAtLeast(4, 4)).toBeGreaterThan(0.5);
  });

  it('最高两档是稀有的惊喜：5 分钟时星陨 / 烬冠不到一成，8 分钟时不到四分之一', () => {
    expect(shareAtLeast(3, 6)).toBeLessThan(0.1);
    expect(shareAtLeast(4, 6)).toBeLessThan(0.25);
    expect(shareAtLeast(4, 7)).toBeLessThan(0.06);
  });

  it('冠军通常一身辉金 / 龙血，平均不到一件星陨以上，烬冠好几局才见一件', () => {
    expect(winnerMeanRarity).toBeGreaterThanOrEqual(4);
    expect(winnerMeanRarity).toBeLessThanOrEqual(5.5);
    // 多数冠军至少 3 件是辉金 / 龙血。
    const typical = runs.filter((s) => s.winnerGear.filter((g) => g === 4 || g === 5).length >= 3).length;
    expect(typical).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.5));
    expect(winnerTop2).toBeLessThanOrEqual(1);
    expect(winnerRainbow).toBeLessThanOrEqual(0.25);
    // 带两件以上星陨 / 烬冠的冠军是少数。
    expect(runs.filter((s) => s.winnerGear.filter((g) => g >= 6).length >= 2).length).toBeLessThanOrEqual(Math.floor(runs.length * 0.3));
    // 没有哪一局的冠军是“满身星陨 / 烬冠”。
    expect(runs.filter((s) => s.winnerGear.every((g) => g >= 6)).length).toBe(0);
  });
});

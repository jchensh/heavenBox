/**
 * 成长节奏（第 3 轮：8 档品质 + 余烬阶位 + 手动搜刮）：多跑几局全 AI 对局，看战力、阶位、装备品质怎么随时间涨。
 * 目标：
 *  - 十几二十秒搜刮到第一件；战力一路往上走；
 *  - 外圈出粗铁 / 翠铜，越往里越好；冠军通常一身龙血 / 星陨（第 5 轮之前是辉金 / 龙血，见下面第 5 轮的说明）。
 * 这里的断言留了余量（防的是“一上来就满身神装”或“打到结束还是白板”这类跑偏），具体数字看打印出来的表。
 *
 * 【怪物数量 ×3 之后】（产品决定：怪变成三倍、掉率不动，就是要多掉东西）每局杀怪从约 590 只变成约 1060 只，
 * 成长整体快了一截，下面带“三倍后实测”注释的带子都是按新数字重新定的。量法：本文件的 16 个种子 + 另外三组各 16 个种子，
 * 注释里写的是“四组的范围（三倍之前的范围）”，带子在实测范围外各留了余量。
 * 变化最大的是阶位：以前“约 1 分钟一层、领主高阶很少见（1%～3% 的人）”，现在约 40 秒一层、
 * 四分之一到三成的人打到领主高阶（最高一层）、冠军几乎都是领主高阶——阶位表（config.ts 的 REALMS）要不要跟着加长是产品决定。
 *
 * 【第 5 轮：怪物再加一半（1593 只）+ 两档新怪 + 首领换代】（产品决定：更难、成长更快、要多掉东西，都接受）
 * 下面带“五档后实测”注释的带子是这一轮重新定的，量法同上（本文件的 16 个种子 + 种子 101～116 / 201～216 / 301～316 三组）。
 * 变化最大的是装备顶端：首领一局平均被打死 3 只多（第 2、3 代掉 6～7 件、星陨 / 烬冠的概率也高），死人的装备又会顺着遗物集中到冠军身上，
 * 所以冠军从“一身辉金 / 龙血、偶尔一件星陨”变成“一身龙血 / 星陨、一半左右的冠军带烬冠”。
 * “最高两档是稀有的惊喜”对普通怪仍然成立（每件不到 2%），对冠军已经不成立——这是首领换代带来的，要不要压是产品决定。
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
    // 1 分钟时还远没成型（不到一身霜银的 680）；8 分钟时至少是一身龙血带阶位的水平。
    // 五档后实测（四组）：1 分钟 590～605（之前 540～570，带子 < 600）；8 分钟 2270～2352（之前约 2000，带子 > 1300）。
    expect(avgPowerAt(0)).toBeLessThan(680);
    expect(avgPowerAt(4)).toBeGreaterThan(1900);
  });

  it('阶位节奏：前几层大约 40 秒一层（怪物 ×3 之前是 1 分钟一层）', () => {
    // 扈从中阶：多数人 1 分钟内到。三倍后实测中位 46～51 秒（之前 67～69）。
    const l1 = median(realmAt(1));
    const l3 = median(realmAt(3));
    // 五档后实测中位 43～45 秒（带子从 30～110 收到 30～75）。
    expect(l1).toBeGreaterThanOrEqual(30);
    expect(l1).toBeLessThanOrEqual(75);
    // 骑士初阶：2 分钟上下。三倍后实测中位 118～124 秒（之前 175～202，带子是 140～300）。
    // 五档后实测中位 106～110 秒（带子从 90～190 改成 80～160）。
    expect(l3).toBeGreaterThanOrEqual(80);
    expect(l3).toBeLessThanOrEqual(160);
    // 活着的人的平均层数。三倍后实测：2 分钟 2.25～2.45（之前 1.14～1.29，带子 0.6～2.2）、
    // 3 分钟 3.48～3.74（之前 2.06～2.21，带子 1.3～3.2）、5 分钟 5.31～5.50（之前 3.82～4.18，带子 2.5～5.2）。
    // 五档后实测：2 分钟 2.64～2.79、3 分钟 4.04～4.25、5 分钟 5.57～5.60（下限跟着抬高，3 分钟的上限从 4.8 放到 5.0）。
    expect(avgRealmAt(1)).toBeGreaterThan(1.8);
    expect(avgRealmAt(1)).toBeLessThan(3.4);
    expect(avgRealmAt(2)).toBeGreaterThan(3.0);
    expect(avgRealmAt(2)).toBeLessThan(5.0);
    expect(avgRealmAt(3)).toBeGreaterThan(4.5);
    expect(avgRealmAt(3)).toBeLessThan(6.8);
    // 每一局领头的那个人：5 分钟时大约 6 层。三倍后实测 6.00～6.38（之前 5.00～5.44，带子 3.5～6.5）。
    expect(maxRealmAt(3)).toBeGreaterThan(4.8);
    expect(maxRealmAt(3)).toBeLessThan(7.4);
  });

  it('领主仍然不是开局的事：3 分钟时进领主的还是个别（16 局里最多 3 局）；一整局下来进领主的人不到六成，打到领主高阶的不到四成（冠军几乎都满阶，这一点没有上限在守）',() => {
    // 极少数“开局就捡到好武器、直接冲进内圈”的幸运儿会提前（一路滚雪球），所以看的是“绝大多数”而不是“最早的那一个”。
    // 三倍后实测四组都是 0 局（之前 0～1 局）。
    // 五档后实测四组是 2 / 1 / 1 / 0 局（带子从 ≤ 1 放到 ≤ 3）。
    expect(samplesAt(2).filter((p) => p!.maxRealm >= 6).length).toBeLessThanOrEqual(3);
    const total = runs.length * 8;
    const heaven = realmAt(6).filter((x) => x >= 0);
    // 进领主的人：三倍后实测 35%～39%（之前 19%～20%，带子 < 40%）。
    // 五档后实测 41%～51%（带子从 20%～55% 改成 30%～62%）。
    expect(heaven.length / total).toBeLessThan(0.62);
    expect(heaven.length / total).toBeGreaterThan(0.3);
    // 4 分钟前就进领主的人：三倍后实测 6.3%～8.6%（之前 0%～1.6%，带子 < 3%）。
    // 五档后实测 7.8%～10.2%（带子从 < 14% 放到 < 16%）。
    expect(heaven.filter((x) => x < 240).length / total).toBeLessThan(0.16);
    // 进领主的中位时间：三倍后实测 278～303 秒（之前 384～437，带子 ≥ 330）。
    // 五档后实测 281～291 秒（带子没动）。
    expect(median(realmAt(6))).toBeGreaterThanOrEqual(230);
    // 领主高阶（最高一层）：三倍后实测 23%～30% 的人（之前 0%～3%，带子 < 4%）——已经不是“极少”了，见文件开头的说明。
    // 五档后实测 29%～34%（带子没动）。
    expect(realmAt(8).filter((x) => x >= 0).length / total).toBeLessThan(0.42);
    // 冠军平均层数：三倍后实测 7.81～7.94，几乎都是最高的第 8 层（之前 6.25～6.75，带子 5～7.2）。
    // 【现在没有上限，故意不守】三倍之前的上限 7.2 守的是“不是每个冠军都打到领主高阶”；现在冠军几乎都顶到阶位表的顶（第 8 层），
    // 平均层数不可能超过 8，再写一个“≤ 8”的上限等于没写，所以不写。也就是说：“顶层稀有 / 冠军不一定满阶”这个旧目标眼下没有任何断言在守，
    // 上面那条“领主高阶不到四成的人”只是记录现状的带子。等产品定了（加长 REALMS / 提高领主门槛，还是接受现状）再在这里补一个低于表顶的真上限。
    const winnerRealm = mean(runs.map((s) => s.winnerRealm));
    expect(winnerRealm).toBeGreaterThanOrEqual(7);
  });

  it('外圈出低档：1 分钟时近六成以上是粗铁 / 翠铜 / 没穿，紫晶以上是个别（< 13%）；3 分钟时辉金以上不到七成', () => {
    // 1 分钟时粗铁 / 翠铜 / 没穿：三倍后实测 73%～80%（之前 86%～92%，带子 > 80%）。
    // 五档后实测 67%～71%（带子从 > 62% 放到 > 58%）。
    expect(1 - shareAtLeast(0, 2)).toBeGreaterThan(0.58);
    // 1 分钟时紫晶以上：三倍后实测 4.7%～6.8%（之前 1.4%～3.3%，带子 < 5%）。
    // 五档后实测 7.2%～9.0%（带子从 < 11% 放到 < 13%）。
    expect(shareAtLeast(0, 3)).toBeLessThan(0.13);
    // 3 分钟时辉金以上：三倍后实测 37%～42%（之前 12%～16%，带子 < 20%）。
    // 五档后实测 58%～59%（带子从 < 55% 放到 < 70%）：三分钟时已经有人在打烬鳞龙裔了，辉金来得更早。
    expect(shareAtLeast(2, 4)).toBeLessThan(0.7);
    // 2 分钟时紫晶以上：三倍后实测 32%～36%（之前 15%～16%，带子 < 20%）。
    // 五档后实测 38%～47%（带子从 < 48% 放到 < 56%）。
    expect(shareAtLeast(1, 3)).toBeLessThan(0.56);
  });

  it('越往后越好：霜银以上、辉金以上的占比都随时间上升', () => {
    for (let i = 1; i < PROGRESS_SECONDS.length; i++) {
      // 还没到头的时候必须严格上升；已经人人霜银以上（≥ 99%）之后只能持平，不许回落。
      // （五档后实测：霜银以上 30% → 71%～78% → 93%～95% → 99%～100% → 100%，5 分钟起就到头了，原来的“每一段都严格上升”不可能再成立。）
      if (shareAtLeast(i - 1, 2) < 0.99) expect(shareAtLeast(i, 2)).toBeGreaterThan(shareAtLeast(i - 1, 2));
      else expect(shareAtLeast(i, 2)).toBeGreaterThanOrEqual(shareAtLeast(i - 1, 2));
      expect(shareAtLeast(i, 4)).toBeGreaterThanOrEqual(shareAtLeast(i - 1, 4));
    }
    // 前三个采样点（1 → 2 → 3 分钟）离到头还远，一定是严格上升的。
    expect(shareAtLeast(1, 2)).toBeGreaterThan(shareAtLeast(0, 2) + 0.2);
    expect(shareAtLeast(2, 2)).toBeGreaterThan(shareAtLeast(1, 2) + 0.1);
    // 8 分钟时辉金以上：五档后实测 100%（之前带子 > 50%）。
    expect(shareAtLeast(4, 4)).toBeGreaterThan(0.9);
  });

  // 五档后实测（四组）：5 分钟时星陨以上 8.3%～11.5%（之前带子 < 10%）；8 分钟时 25%～36%（之前 < 25%）、烬冠 3.8%～6.9%（之前 < 6%）。
  // 多出来的几乎全是首领第 2、3 代掉的（普通怪每件不到 2%）。带子按新的实测放宽，仍然守着“不是人手一件”。
  it('最高两档不是人手一件：5 分钟时星陨 / 烬冠不到六分之一，8 分钟时不到一半、烬冠不到一成', () => {
    expect(shareAtLeast(3, 6)).toBeLessThan(0.16);
    expect(shareAtLeast(4, 6)).toBeLessThan(0.46);
    // 8 分钟时还活着的人不多（16 局加起来三十来个），烬冠多一两件就差一个百分点，所以这一条再加 16 局一起算（2026-12-23 换世界地形时加的，上限没动）：
    // 换地形前后各 400 局全 AI 实测是 5.9% 和 6.0%，没有变化；只看这 16 局会在 4%～10% 之间跳。
    const more = Array.from({ length: 16 }, (_, i) => runMatch(201 + i).progress[4]).filter((p) => p !== undefined);
    const counts = [...samplesAt(4).filter((p) => p !== undefined), ...more].map((p) => p!.gearCounts);
    expect(counts.reduce((n, c) => n + c[8]!, 0) / counts.reduce((n, c) => n + c.reduce((x, y) => x + y, 0), 0)).toBeLessThan(0.1);
    // 3 分钟时（首领第 2 代刚出来不久）还很少见：实测 0.7%～2.4%。
    expect(shareAtLeast(2, 6)).toBeLessThan(0.06);
  }, 60_000);

  // 三倍后实测（四组）：冠军平均品质 5.09～5.31（之前 4.80～5.00）；每个冠军平均 0.69～1.19 件星陨以上（之前 0.19～0.81，带子 ≤ 1）、
  // 0～0.25 件烬冠（之前 0～0.19，带子 ≤ 0.25）；16 局里带两件以上星陨 / 烬冠的冠军 2～6 个（之前 0～3 个，带子 ≤ 4 个）；满身星陨以上的 0 个。
  //
  // 五档 + 首领换代后实测（四组）：冠军平均品质 5.63～5.89；64 个冠军四件全是龙血以上（一件辉金都没有）；
  // 每个冠军平均 2.06～2.56 件星陨以上、0.44～1.00 件烬冠（16 局里带烬冠的冠军 5～13 个，各组差别很大）；
  // 带两件以上星陨 / 烬冠的冠军 12～15 个（以前是少数，现在是多数）；满身星陨以上的 1～3 个（以前 0 个）。
  // 所以这条从“冠军通常一身辉金 / 龙血、星陨是惊喜”整体上移了一档：
  //  - 原来的“多数冠军至少 3 件辉金 / 龙血”改成“绝大多数冠军至少 3 件龙血以上”；
  //  - 原来的“带两件以上星陨 / 烬冠的冠军是少数（≤ 45%）”方向已经反过来了，改成下限“至少一半”（守着首领换代真的把好东西送到了冠军手里），
  //    “顶端不能失控”改由下面两条上限守：平均不超过 3.2 件星陨以上、满身星陨以上的冠军不超过 16 局里的 6 局（原来是必须 0 局）。
  it('冠军通常一身龙血 / 星陨：平均两件多星陨以上，烬冠平均不到一件半，满身星陨 / 烬冠的仍是少数', () => {
    expect(winnerMeanRarity).toBeGreaterThanOrEqual(5);
    expect(winnerMeanRarity).toBeLessThanOrEqual(6.3);
    // 绝大多数冠军至少 3 件是龙血以上。
    const typical = runs.filter((s) => s.winnerGear.filter((g) => g >= 5).length >= 3).length;
    expect(typical).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.85));
    expect(winnerTop2).toBeGreaterThanOrEqual(1.2);
    expect(winnerTop2).toBeLessThanOrEqual(3.2);
    expect(winnerRainbow).toBeLessThanOrEqual(1.5);
    // 带两件以上星陨 / 烬冠的冠军现在是多数（至少一半）。
    expect(runs.filter((s) => s.winnerGear.filter((g) => g >= 6).length >= 2).length).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.5));
    // “满身星陨 / 烬冠”的冠军仍然是少数（不到四成）。
    expect(runs.filter((s) => s.winnerGear.every((g) => g >= 6)).length).toBeLessThanOrEqual(Math.floor(runs.length * 0.4));
  });

  // 五档 + 首领换代后实测（四组各 16 局）：每一局首领都被打死过，平均每局 3.1～3.4 只；打死过的最高代数 2～4（多数是第 3 代，约三成到第 4 代）。
  it('首领换代在全 AI 对局里真的发生：每局都打死过首领，平均每局 2 只以上，最高打到第 3 代以上的占多数，没有哪局打穿到第 6 代', () => {
    const kills = runs.map((s) => s.bossKills);
    const gens = runs.map((s) => s.bossGenerationKilled);
    console.log(`首领：每局打死 ${kills.join('/')} 只；打死过的最高代数 ${gens.join('/')}`);
    expect(runs.filter((s) => s.bossKilled).length).toBeGreaterThanOrEqual(runs.length - 1);
    expect(mean(kills)).toBeGreaterThanOrEqual(2);
    expect(mean(kills)).toBeLessThanOrEqual(4.5);
    expect(gens.filter((g) => g >= 3).length).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.6));
    expect(Math.max(...gens)).toBeLessThanOrEqual(5);
    // 打死几只就是打到第几代（每一代只有一只，按顺序来）。
    for (const s of runs) expect(s.bossGenerationKilled).toBe(s.bossKills);
  });
});

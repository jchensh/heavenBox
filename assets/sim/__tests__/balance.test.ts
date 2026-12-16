/**
 * 整局平衡测试：全 AI 对局跑到结束，检查“一定会正常结束”和几个平衡目标。
 */
import { describe, expect, it } from 'vitest';
import { FIGHTER_COUNT, MATCH_HARD_LIMIT_SECONDS, MONSTER_AGGRO_RADIUS, TICKS_PER_SECOND } from '../config.ts';
import { NO_INPUT } from '../match.ts';
import { findBadNumber, formatSummary, isPveDeath, PVP_ASSIST_SHARE, runMatch, type MatchSummary } from './helpers.ts';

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
    // 卡住检测是真的在跑：每一局每个 AI 都被采样过（活过 20 秒的都至少走完一个检测窗口）。
    for (const s of summaries) expect(s.endSecond).toBeGreaterThan(60);
  });

  it('没有 AI 卡死在搜刮窗口里：窗口最长也就开几秒（一堆掉落连着处理）', () => {
    for (const s of summaries) {
      expect(s.longestLootWindowSeconds, `seed ${s.seed}`).toBeLessThan(12);
      // 比赛结束时没有人还开着窗口发呆超过思考时间。
      for (const f of s.state.fighters) {
        if (f.alive && f.looting !== null) expect(s.state.tick - f.looting.itemTick).toBeLessThanOrEqual(90);
      }
      // 每一局 AI 都真的在搜刮：有替换、有分解、遗物也有人搜刮。
      expect(s.lootCounts.replace).toBeGreaterThan(30);
      expect(s.lootCounts.dismantle + s.lootCounts.autoDismantle).toBeGreaterThan(20);
      expect(s.lootCounts.bagDrops).toBeGreaterThanOrEqual(5);
      expect(s.lootCounts.bagItemsLooted).toBeGreaterThan(0);
    }
    const n = summaries.length;
    console.log(
      `搜刮统计（每局平均）：替换 ${(summaries.reduce((a, s) => a + s.lootCounts.replace, 0) / n).toFixed(0)}，` +
        `分解 ${(summaries.reduce((a, s) => a + s.lootCounts.dismantle, 0) / n).toFixed(0)}，自动分解 ${(summaries.reduce((a, s) => a + s.lootCounts.autoDismantle, 0) / n).toFixed(0)}，` +
        `搜刮遗物 ${(summaries.reduce((a, s) => a + s.lootCounts.bagItemsLooted, 0) / n).toFixed(1)} 件，最长窗口 ${Math.max(...summaries.map((s) => s.longestLootWindowSeconds)).toFixed(1)} 秒，` +
        `开着窗口被人打死 ${summaries.reduce((a, s) => a + s.killedWhileLooting, 0)} 人`,
    );
  });

  /**
   * 第 5 轮（怪物 1593 只 + 两档新怪 + 首领换代）以后，产品不再要求“没有人死在怪手里”，但要如实量。
   * 结算上“死于怪”分两种（见 helpers.ts 的 isPveDeath）：
   *  - 怪自己打死的：死前 10 秒掉的血，玩家打掉的不到六成；
   *  - 被人打残、怪补了最后一下的：本质是死于玩家，只是最后一下落在了旁边的怪头上。
   * 种子 1～100 共 100 局全 AI（逃跑方向修正后）：700 个出局的人里 10 个记在怪头上（荒牙狼 3、灰疤兽人 2、烬鳞龙裔 2、烬冠禁卫 1、烬冠古龙 2；
   * 最早第 192 秒），其中怪自己打死的只有 1 个（种子 15，第 654 秒死于首领，玩家占 56%），其余 9 个都是被人打残后补的。
   * 这里的 8 局实测是 0 个（修正前是 1 个：种子 7，第 129 秒）。
   * 守两件事：这 8 局里开局 90 秒内没有怪自己打死的人（更宽的种子范围见下面“开局 90 秒”那一组）；记在怪头上的仍然是少数（8 局 56 个出局的人里不超过 4 个）。
   */
  it('开局 90 秒内没有人被怪自己打死；整局死于怪的是少数', () => {
    let byMonster = 0;
    let pve = 0;
    for (const s of summaries) {
      s.deathCauses.forEach((cause, i) => {
        if (cause !== 'monster') return;
        byMonster++;
        const d = s.deathDetails[i]!;
        const alone = isPveDeath(s, i);
        if (alone) pve++;
        console.log(
          `seed ${s.seed} 第 ${d.second.toFixed(0)} 秒 ${d.fighterId} 号死于 ${d.killerName}：死前 10 秒被人打掉 ${Math.round(d.damageFromFighters)}、被怪打掉 ${Math.round(d.damageFromMonsters)}` +
            `（${alone ? '怪自己打死的' : '被人打残后怪补的'}）`,
        );
        if (alone) expect(d.second, `seed ${s.seed} 有人在第 ${d.second.toFixed(1)} 秒被怪打死`).toBeGreaterThanOrEqual(90);
      });
    }
    console.log(`死于怪：${summaries.length} 局共 ${byMonster} 人（其中怪自己打死的 ${pve} 人）；首领：每局打死 ${summaries.map((s) => s.bossKills).join('/')} 只`);
    expect(byMonster).toBeLessThanOrEqual(4);
  });

  it('死人的装备都进了遗物：身上清空，战力 / 余烬 / 阶位保留给结算界面', () => {
    for (const s of summaries) {
      for (const f of s.state.fighters) {
        if (f.alive) continue;
        expect(f.gear).toEqual([null, null, null, null]);
        expect(f.looting).toBeNull();
        expect(f.power).toBeGreaterThanOrEqual(300);
      }
      // 所有装备的 uid 不重复（地上的、包里的、身上的）。
      const uids: number[] = [];
      for (const l of s.state.loot) uids.push(l.item.uid);
      expect(new Set(uids).size).toBe(uids.length);
      for (const b of s.state.bags) {
        expect(b.alive).toBe(b.items.length > 0);
        for (const it of b.items) expect(uids.includes(it.uid) || it.uid > 0).toBe(true);
      }
    }
  });

  it('平衡目标：多数人死于玩家之手、首杀够早、冠军装备够好', () => {
    const n = summaries.length;
    const avgFighterDeaths = summaries.reduce((a, s) => a + s.fighterDeaths, 0) / n;
    const earlyPk = summaries.filter((s) => s.firstPkSecond >= 0 && s.firstPkSecond < 360).length;
    const goodGear = summaries.filter((s) => s.winnerGear.filter((g) => g >= 4).length >= 3).length;
    console.log(
      `平均每局死于玩家 ${avgFighterDeaths.toFixed(2)} / 7；6 分钟内出现首杀 ${earlyPk}/${n} 局；冠军至少 3 件辉金以上 ${goodGear}/${n} 局`,
    );
    expect(avgFighterDeaths).toBeGreaterThanOrEqual(4);
    expect(earlyPk).toBeGreaterThanOrEqual(Math.ceil(n * 0.6));
    expect(goodGear).toBeGreaterThanOrEqual(Math.ceil(n * 0.6));
  });
});

/**
 * 硬要求：开局 90 秒内，没有人在出生点一带被怪打死。只看上面那 8 局说明不了问题（评审在种子 103、209 上找到过
 * “被怪追着一路往圆心逃、死在内圈”的例子，见 bots.ts 的 pickFleeDirection），所以这里另外用一批没调过参的种子只跑开局这一段。
 * “被怪打死”按意思来量，不按结算上的最后一下：
 *  - 怪自己打死的（死前 10 秒玩家打掉的不到六成）：一个都不能有，不管死在哪；
 *  - 被人打残、怪补了最后一下的：允许（那是玩家之间的事），但不能发生在自己出生点上（离出生点要超过怪的警戒距离）。
 * 实测（逃跑方向修正后，种子 1～1000 各跑 90 秒）：出局 163 人，记在怪头上的 3 人（种子 102、288、464，都是棘妖补的最后一下，
 * 玩家占 93%～99%，离出生点 47～124 米），怪自己打死的 0 人。修正前种子 103 在第 85 秒有一个记在灰疤兽人头上的。
 */
describe('开局 90 秒：没有人被怪打死（更多种子，只跑开局）', () => {
  const EARLY_SECONDS = 90;
  // 101～180：和上面调参用的 8 个种子、以及实测用的 1～100 都不重合；包含评审给的复现种子 103。
  const EARLY_SEEDS = Array.from({ length: 80 }, (_, i) => 101 + i);
  const early = EARLY_SEEDS.map((seed) => runMatch(seed, 0, [], EARLY_SECONDS * TICKS_PER_SECOND));

  it('这一段确实跑满了 90 秒，而且有人打过架（不是空跑）', () => {
    for (const s of early) expect(s.state.tick, `seed ${s.seed}`).toBe(EARLY_SECONDS * TICKS_PER_SECOND);
    expect(early.reduce((a, s) => a + s.monstersKilled, 0)).toBeGreaterThan(early.length * 20);
  });

  it('没有怪自己打死的人；被人打残后怪补最后一下的，也不在自己出生点上', () => {
    const alone: string[] = [];
    const atSpawn: string[] = [];
    let credited = 0;
    let deaths = 0;
    for (const s of early) {
      s.deathCauses.forEach((cause, i) => {
        deaths++;
        if (cause !== 'monster') return;
        credited++;
        const d = s.deathDetails[i]!;
        const line =
          `seed ${s.seed} 第 ${d.second.toFixed(1)} 秒 ${d.fighterId} 号死于 ${d.killerName}（离中心 ${d.centerDistance.toFixed(0)} 米，离出生点 ${d.spawnDistance.toFixed(0)} 米，` +
          `死前 10 秒被人打掉 ${Math.round(d.damageFromFighters)}、被怪打掉 ${Math.round(d.damageFromMonsters)}）`;
        console.log(line);
        if (d.fighterShare < PVP_ASSIST_SHARE) alone.push(line);
        if (d.spawnDistance <= MONSTER_AGGRO_RADIUS) atSpawn.push(line);
      });
    }
    console.log(`开局 ${EARLY_SECONDS} 秒 × ${early.length} 局：出局 ${deaths} 人，记在怪头上的 ${credited} 人，怪自己打死的 ${alone.length} 人`);
    expect(alone).toEqual([]);
    expect(atSpawn).toEqual([]);
  });

  it('AI 没有卡住', () => {
    expect(early.flatMap((s) => s.stuckReports)).toEqual([]);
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

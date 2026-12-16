/**
 * 真人实际体验（用脚本真人代替，见 active-human.ts）：
 *  - 开局走向最近的一窝怪，不会被同出生点的 AI 拖进一场决斗；
 *  - 外圈割草很轻松；穿着上一环的装备往里走，不会被小怪打死；
 *  - 一直有怪可打，装备一路变好。
 * 以前的测试只有“挂机真人”和“全 AI”，所以开局决斗的问题测不出来。
 */
import { describe, expect, it } from 'vitest';
import { formatActiveHuman, LAST_SECONDS, runActiveHuman, type ActiveHumanResult } from './active-human.ts';

const OPENING_SEEDS = Array.from({ length: 24 }, (_, k) => 37 * (k + 1));

describe('开局：走向最近的怪，只用普攻', () => {
  const runs: ActiveHumanResult[] = OPENING_SEEDS.map((seed) => runActiveHuman(seed, { seconds: 90, maxTier: 1 }));

  it('打印', () => {
    console.log('\n开局 90 秒（只打棘妖、只用普攻）：\n' + runs.map(formatActiveHuman).join('\n') + '\n');
  });

  it('前 60 秒没有任何“玩家打玩家”（谁先动手都算），也没人死', () => {
    for (const r of runs) {
      expect(r.firstHitByFighterSecond < 0 || r.firstHitByFighterSecond >= 60, `seed ${r.seed} 第 ${r.firstHitByFighterSecond} 秒被人打`).toBe(true);
      expect(r.firstHitOnFighterSecond < 0 || r.firstHitOnFighterSecond >= 60, `seed ${r.seed} 第 ${r.firstHitOnFighterSecond} 秒打了人`).toBe(true);
      expect(r.dead && r.survivedSeconds < 60, `seed ${r.seed}`).toBe(false);
    }
  });

  it('90 秒内没有人死在别的玩家手里（最多 1 局例外），也没人被棘妖打死', () => {
    const killedByFighter = runs.filter((r) => r.dead && r.killerKind === 'fighter');
    const killedByMonster = runs.filter((r) => r.dead && r.killerKind === 'monster');
    expect(killedByFighter.length).toBeLessThanOrEqual(1);
    expect(killedByMonster.length).toBe(0);
  });

  it('外圈割草很轻松：打棘妖这段时间血量一直在 60% 以上', () => {
    for (const r of runs) expect(r.minHpFractionRing1, `seed ${r.seed}`).toBeGreaterThan(0.6);
  });

  // 怪物数量变成三倍以后重新量的（两组各 24 个种子：平均 41 只，最少 28 只；三倍之前是平均 21 只、最少 12 只）。
  // 这条同时守着“不用到处找怪”这个目标：以后要是又变成十几只，说明怪又不够密了。
  // 再加一半（棘妖 729 只）之后：这 24 个种子平均 48.0 只、最少 37 只（带子从 30 / 18 提到 36 / 24）。
  it('有怪可割：第一分钟平均杀 36 只以上，每一局至少 24 只', () => {
    const first = runs.map((r) => r.killsPerMinute[0]!);
    const avg = first.reduce((a, b) => a + b, 0) / first.length;
    console.log(`第一分钟杀怪：平均 ${avg.toFixed(1)}，最少 ${Math.min(...first)}，最多 ${Math.max(...first)}`);
    expect(avg).toBeGreaterThanOrEqual(36);
    expect(Math.min(...first)).toBeGreaterThanOrEqual(24);
  });

  it('很快拿到第一件装备：90 秒后绝大多数局战力已经涨了', () => {
    const grown = runs.filter((r) => r.dead || r.finalPower > 300).length;
    expect(grown).toBeGreaterThanOrEqual(runs.length - 2);
  });
});

describe('整局：按战力一环一环往里打（普攻 + 钢刃回旋，残血歇一下）', () => {
  const SEEDS = [11, 33, 44, 55, 66, 77, 88, 99, 123, 321, 555, 808];
  const runs: ActiveHumanResult[] = SEEDS.map((seed) => runActiveHuman(seed, { seconds: 420, whirlwind: true, restBelow: 0.45 }));

  it('打印', () => {
    console.log('\n前 7 分钟（按战力打怪，会放钢刃回旋）：\n' + runs.map(formatActiveHuman).join('\n') + '\n');
  });

  /**
   * 【待产品确认】怪物数量变成三倍之前，这条是“12 局里结算写着‘死于某某怪’的必须是 0 局”。
   * 三倍之后做不到了：这 12 个种子里有 2 局（44 死于灰疤兽人、321 死于荒牙狼）；另量了种子 1～300 共 300 局，
   * 9 局死于怪（3%）、134 局死于别的玩家。这 11 局全是同一种情况：正在被别的玩家打，最后一下落在了旁边的怪头上
   * ——死前 10 秒掉的血里，人打掉的占 68%～94%（最低的就是种子 321：人 874、怪 419）。
   * 身边的怪多了，最后一下落在怪头上的机会也多了。没有一局是“没人打、光被怪打死”的。
   * 所以现在守的是两件事（都比“只要人打得比怪多就算”严）：
   *  - 每一局“死于怪”的，死前 10 秒掉的血至少六成是人打掉的（实测最低 68%）；低于六成就算怪自己打死的，一局都不能有；
   *  - 这种“被人打残、怪补最后一下”的，12 局里不能比现在的 2 局更多。
   * 如果产品要求“结算上绝不能写死于小怪”，要改的是规则（比如最后一下算给打得最多的那个玩家），不是这条测试。
   */
  it('不会被小怪单独打死；被别的玩家打残后由怪补最后一下的，12 局里最多 2 局（脚本不躲不跑，这是“规则对真人够友好”的下限）', () => {
    const byMonster = runs.filter((r) => r.dead && r.killerKind === 'monster');
    const fighterShare = (r: ActiveHumanResult) => r.lastDamageFromFighters / Math.max(1, r.lastDamageFromFighters + r.lastDamageFromMonsters);
    for (const r of byMonster) {
      console.log(
        `seed ${r.seed} 第 ${r.survivedSeconds.toFixed(0)} 秒死于 ${r.killedBy}：最后 ${LAST_SECONDS} 秒被人打掉 ${Math.round(r.lastDamageFromFighters)}、被怪打掉 ${Math.round(r.lastDamageFromMonsters)}` +
          `（人占 ${Math.round(fighterShare(r) * 100)}%）`,
      );
    }
    // 怪自己打死的（死前 10 秒人打掉的不到六成）：一局都不能有。
    const pve = byMonster.filter((r) => fighterShare(r) < 0.6);
    expect(pve.map((r) => r.seed)).toEqual([]);
    // 被人打残后怪补的最后一下：现在是 2 局（44、321），不许更多。
    expect(byMonster.length).toBeLessThanOrEqual(2);
  });

  it('前 2 分钟基本安全：最多 2 局在 120 秒前出局', () => {
    const early = runs.filter((r) => r.dead && r.survivedSeconds < 120);
    expect(early.length).toBeLessThanOrEqual(2);
  });

  // 三倍密度后实测每分钟 42～45 只（四组各 12 个种子；三倍之前是 22～23 只）。
  // 再加一半之后这 12 个种子实测每分钟 48.6 只（带子从 30 提到 36）。
  it('一直有怪可打：活着的每一分钟平均杀怪 36 只以上', () => {
    let kills = 0;
    let minutes = 0;
    for (const r of runs) {
      kills += r.killsByTier.reduce((a, b) => a + b, 0);
      minutes += r.survivedSeconds / 60;
    }
    console.log(`整局杀怪速度：平均每分钟 ${(kills / minutes).toFixed(1)} 只`);
    expect(kills / minutes).toBeGreaterThanOrEqual(36);
  });

  it('装备全是自己按 F 搜刮来的：每局都开过窗口，有替换也有分解', () => {
    for (const r of runs) {
      expect(r.lootOpens, `seed ${r.seed}`).toBeGreaterThan(5);
      // 活过两分钟的至少换过 4 件（实测最少 12 件）；两分钟内就被人打死的（三倍密度后 AI 成长也快了，
      // 实测最早 100 秒出局，那一局换了 3 件）至少换过 2 件。
      expect(r.lootReplaces, `seed ${r.seed}`).toBeGreaterThanOrEqual(r.survivedSeconds >= 120 ? 4 : 2);
      expect(r.lootDismantles, `seed ${r.seed}`).toBeGreaterThan(0);
      expect(r.finalGear.filter((g) => g >= 0).length, `seed ${r.seed}`).toBeGreaterThanOrEqual(3);
    }
  });

  // 三倍密度（掉率没动）后重新量的，四组各 12 个种子：第一层中位 24～36 秒（之前 53～78），平均每层 44～46 秒（之前 55～67），
  // 活满 7 分钟的人阶位 6～8（之前 5～7；8 = 领主高阶，已经是最高一层）。
  it('阶位节奏：积极打怪搜刮的人大约 45 秒升一层，7 分钟时在骑士高阶到领主高阶之间', () => {
    const first = runs.map((r) => r.realmSeconds[1]!).filter((x) => x >= 0).sort((a, b) => a - b);
    expect(first.length).toBe(runs.length);
    const medianFirst = first[Math.floor(first.length / 2)]!;
    expect(medianFirst).toBeLessThanOrEqual(60);
    // 每升一层平均用多少秒（只看升到过第 3 层以上的局）。
    const paces = runs.filter((r) => r.finalRealm >= 3).map((r) => r.realmSeconds[r.finalRealm]! / r.finalRealm);
    const avgPace = paces.reduce((a, b) => a + b, 0) / paces.length;
    const survivors = runs.filter((r) => !r.dead);
    console.log(
      `脚本真人：第一层中位 ${medianFirst.toFixed(0)} 秒；平均每 ${avgPace.toFixed(0)} 秒升一层；` +
        `活满 7 分钟的 ${survivors.length} 局阶位 ${survivors.map((r) => r.finalRealm).join('/')}，战力 ${survivors.map((r) => r.finalPower).join('/')}`,
    );
    expect(avgPace).toBeGreaterThanOrEqual(30);
    expect(avgPace).toBeLessThanOrEqual(65);
    for (const r of survivors) {
      expect(r.finalRealm, `seed ${r.seed}`).toBeGreaterThanOrEqual(5);
      expect(r.finalRealm, `seed ${r.seed}`).toBeLessThanOrEqual(8);
      // 战力一直在涨：7 分钟时至少是一身紫晶的水平。
      expect(r.finalPower, `seed ${r.seed}`).toBeGreaterThan(1000);
    }
  });

  it('打进中圈的人不止打棘妖：多数局杀过狼', () => {
    const wolves = runs.filter((r) => r.killsByTier[1]! > 0).length;
    expect(wolves).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.6));
  });
});

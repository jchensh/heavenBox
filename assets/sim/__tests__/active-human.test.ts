/**
 * 真人实际体验（用脚本真人代替，见 active-human.ts）：
 *  - 开局走向最近的一窝怪，不会被同出生点的 AI 拖进一场决斗；
 *  - 外圈割草很轻松；穿着上一环的装备往里走，不会被小怪打死；
 *  - 一直有怪可打，装备一路变好。
 * 以前的测试只有“挂机真人”和“全 AI”，所以开局决斗的问题测不出来。
 */
import { describe, expect, it } from 'vitest';
import { formatActiveHuman, runActiveHuman, type ActiveHumanResult } from './active-human.ts';

const OPENING_SEEDS = Array.from({ length: 24 }, (_, k) => 37 * (k + 1));

describe('开局：走向最近的怪，只用普攻', () => {
  const runs: ActiveHumanResult[] = OPENING_SEEDS.map((seed) => runActiveHuman(seed, { seconds: 90, maxTier: 1 }));

  it('打印', () => {
    console.log('\n开局 90 秒（只打史莱姆、只用普攻）：\n' + runs.map(formatActiveHuman).join('\n') + '\n');
  });

  it('前 60 秒没有任何“玩家打玩家”（谁先动手都算），也没人死', () => {
    for (const r of runs) {
      expect(r.firstHitByFighterSecond < 0 || r.firstHitByFighterSecond >= 60, `seed ${r.seed} 第 ${r.firstHitByFighterSecond} 秒被人打`).toBe(true);
      expect(r.firstHitOnFighterSecond < 0 || r.firstHitOnFighterSecond >= 60, `seed ${r.seed} 第 ${r.firstHitOnFighterSecond} 秒打了人`).toBe(true);
      expect(r.dead && r.survivedSeconds < 60, `seed ${r.seed}`).toBe(false);
    }
  });

  it('90 秒内没有人死在别的玩家手里（最多 1 局例外），也没人被史莱姆打死', () => {
    const killedByFighter = runs.filter((r) => r.dead && r.killerKind === 'fighter');
    const killedByMonster = runs.filter((r) => r.dead && r.killerKind === 'monster');
    expect(killedByFighter.length).toBeLessThanOrEqual(1);
    expect(killedByMonster.length).toBe(0);
  });

  it('外圈割草很轻松：打史莱姆这段时间血量一直在 60% 以上', () => {
    for (const r of runs) expect(r.minHpFractionRing1, `seed ${r.seed}`).toBeGreaterThan(0.6);
  });

  it('有怪可割：第一分钟平均杀 15 只以上，每一局至少 8 只', () => {
    const first = runs.map((r) => r.killsPerMinute[0]!);
    const avg = first.reduce((a, b) => a + b, 0) / first.length;
    console.log(`第一分钟杀怪：平均 ${avg.toFixed(1)}，最少 ${Math.min(...first)}，最多 ${Math.max(...first)}`);
    expect(avg).toBeGreaterThanOrEqual(15);
    expect(Math.min(...first)).toBeGreaterThanOrEqual(8);
  });

  it('很快拿到第一件装备：90 秒后绝大多数局战力已经涨了', () => {
    const grown = runs.filter((r) => r.dead || r.finalPower > 300).length;
    expect(grown).toBeGreaterThanOrEqual(runs.length - 2);
  });
});

describe('整局：按战力一环一环往里打（普攻 + 旋风斩，残血歇一下）', () => {
  const SEEDS = [11, 33, 44, 55, 66, 77, 88, 99, 123, 321, 555, 808];
  const runs: ActiveHumanResult[] = SEEDS.map((seed) => runActiveHuman(seed, { seconds: 420, whirlwind: true, restBelow: 0.45 }));

  it('打印', () => {
    console.log('\n前 7 分钟（按战力打怪，会放旋风斩）：\n' + runs.map(formatActiveHuman).join('\n') + '\n');
  });

  it('不会被小怪打死（脚本不躲不跑，所以这是“规则对真人够友好”的下限）', () => {
    const byMonster = runs.filter((r) => r.dead && r.killerKind === 'monster');
    expect(byMonster.map((r) => r.seed)).toEqual([]);
  });

  it('前 2 分钟基本安全：最多 2 局在 120 秒前出局', () => {
    const early = runs.filter((r) => r.dead && r.survivedSeconds < 120);
    expect(early.length).toBeLessThanOrEqual(2);
  });

  it('一直有怪可打：活着的每一分钟平均杀怪 10 只以上', () => {
    let kills = 0;
    let minutes = 0;
    for (const r of runs) {
      kills += r.killsByTier.reduce((a, b) => a + b, 0);
      minutes += r.survivedSeconds / 60;
    }
    console.log(`整局杀怪速度：平均每分钟 ${(kills / minutes).toFixed(1)} 只`);
    expect(kills / minutes).toBeGreaterThanOrEqual(10);
  });

  it('打进中圈的人不止打史莱姆：多数局杀过狼', () => {
    const wolves = runs.filter((r) => r.killsByTier[1]! > 0).length;
    expect(wolves).toBeGreaterThanOrEqual(Math.ceil(runs.length * 0.6));
  });
});

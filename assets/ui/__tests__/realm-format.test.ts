/** 阶位名字 / 颜色、余烬进度、“余烬 +N”的合并。 */
import { describe, expect, it } from 'vitest';
import { REALM_MAJOR_COLORS, REALM_MAX_LEVEL, REALMS } from '../../sim/config.ts';
import { EXP_MERGE_MS, pushExpGain } from '../exp-gain.ts';
import { expGainText, realmBarFraction, realmExpText, realmInfo, realmUpTitle } from '../realm-format.ts';
import { labelStateText } from '../labels-view.ts';
import { resultTexts } from '../result-view.ts';
import { makeLabel, makeState } from './fixtures.ts';

describe('阶位：名字和颜色', () => {
  it('3 个大阶 × 3 个小阶段 = 9 层，名字和 config.REALMS 一致', () => {
    expect(REALMS).toHaveLength(9);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((l) => realmInfo(l).name)).toEqual([
      '扈从·初阶', '扈从·中阶', '扈从·高阶', '骑士·初阶', '骑士·中阶', '骑士·高阶', '领主·初阶', '领主·中阶', '领主·高阶',
    ]);
    expect(realmInfo(4)).toEqual({ level: 4, name: '骑士·中阶', major: 1, majorName: '骑士', stageName: '中阶', color: REALM_MAJOR_COLORS[1], max: false });
    expect(realmInfo(REALM_MAX_LEVEL).max).toBe(true);
  });
  it('坏数据按最近的合法层算', () => {
    expect(realmInfo(-3).level).toBe(0);
    expect(realmInfo(99).level).toBe(REALM_MAX_LEVEL);
    expect(realmInfo(Number.NaN).name).toBe('扈从·初阶');
    expect(realmInfo(2.6).level).toBe(3);
  });
  it('升级标题：小阶段写完整名字，跨大阶是“晋封！”', () => {
    expect(realmUpTitle(4, false)).toBe('阶位晋升 骑士·中阶');
    expect(realmUpTitle(3, true)).toBe('晋封！骑士');
    expect(realmUpTitle(6, true)).toBe('晋封！领主');
  });
});

describe('余烬进度', () => {
  it('文字：这一层攒了多少 / 要多少；最高层写“余烬已满”', () => {
    expect(realmExpText(30, 100)).toBe('余烬 30/100');
    expect(realmExpText(0, 50)).toBe('余烬 0/50');
    expect(realmExpText(420, 0)).toBe('余烬已满');
  });
  it('余烬条：用引擎给的进度；没有就用 攒了 ÷ 要的；最高层恒为满；都截在 0～1', () => {
    expect(realmBarFraction({ realmProgress: 0.3, realmExpInto: 30, realmExpSpan: 100 })).toBe(0.3);
    expect(realmBarFraction({ realmExpInto: 25, realmExpSpan: 100 })).toBe(0.25);
    expect(realmBarFraction({ realmProgress: 1.7, realmExpInto: 170, realmExpSpan: 100 })).toBe(1);
    expect(realmBarFraction({ realmProgress: 0.2, realmExpInto: 10, realmExpSpan: 0 })).toBe(1);
    expect(realmBarFraction({})).toBe(1);
  });
  it('“余烬 +N”：短时间内连着得到的合并成一个数，隔久了另起', () => {
    expect(expGainText(26)).toBe('余烬 +26');
    const a = pushExpGain(null, 26, 1000);
    expect(a).toEqual({ seq: 1, lastMs: 1000, total: 26, count: 1 });
    const b = pushExpGain(a, 10, 1000 + EXP_MERGE_MS);
    expect(b).toEqual({ seq: 2, lastMs: 1000 + EXP_MERGE_MS, total: 36, count: 2 });
    const c = pushExpGain(b, 300, b.lastMs + EXP_MERGE_MS + 1);
    expect(c).toEqual({ seq: 3, lastMs: b.lastMs + EXP_MERGE_MS + 1, total: 300, count: 1 });
    expect(pushExpGain(null, Number.NaN, 0).total).toBe(0);
  });
});

describe('别处显示的阶位', () => {
  it('其他玩家头顶：阶位 + 状态（眩晕 / 搜刮中）；怪物只有状态', () => {
    expect(labelStateText(makeLabel({ realmLevel: 5 }))).toBe('骑士·高阶');
    expect(labelStateText(makeLabel({ realmLevel: 0, looting: true }))).toBe('扈从·初阶 · 搜刮中');
    expect(labelStateText(makeLabel({ realmLevel: 6, stunned: true, looting: true }))).toBe('领主·初阶 · 眩晕 · 搜刮中');
    expect(labelStateText(makeLabel({ kind: 'monster', stunned: true }))).toBe('眩晕');
    expect(labelStateText(makeLabel({ kind: 'monster' }))).toBe('');
  });
  it('结算界面带上结束时的阶位', () => {
    const texts = resultTexts(makeState({
      phase: 'finished',
      result: { rank: 1, won: true, winnerName: '玩家1', kills: 3, monsterKills: 40, power: 1620, realmLevel: 6, survivedSec: 700 },
    }));
    expect(texts).toMatchObject({ realm: '领主·初阶', realmColor: REALM_MAJOR_COLORS[2], power: '1620' });
  });
});

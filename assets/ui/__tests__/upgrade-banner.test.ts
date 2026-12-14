import { describe, expect, it } from 'vitest';
import { REALM_MAJOR_COLORS } from '../../sim/config.ts';
import { statDeltaLines } from '../item-format.ts';
import {
  BANNER_MAJOR_SHOW_MS, BANNER_MERGE_MS, BANNER_SHOW_MS, bannerExpired, bannerGain, bannerIsMajor, pushUpgrade, statDeltaText, upgradeBannerTexts,
  upgradeItemText, upgradeRealmText, type RealmUpEvent, type ReplaceEvent,
} from '../upgrade-banner.ts';
import { makeItem, zeroDelta } from './fixtures.ts';

const loot = (over: Partial<ReplaceEvent> = {}): ReplaceEvent => ({
  type: 'br-event', matchId: 1, kind: 'loot-replace', slot: 'weapon', rarity: 2, replaced: 0, item: makeItem('weapon', 2), old: makeItem('weapon', 0),
  powerBefore: 340, powerAfter: 460, delta: zeroDelta({ atk: 60 }), expGained: 10, ...over,
});
const realm = (level: number, major: boolean, powerBefore: number, powerAfter: number, over: Partial<RealmUpEvent> = {}): RealmUpEvent => ({
  type: 'br-event', matchId: 1, kind: 'realm-up', level, name: '', major, powerBefore, powerAfter, delta: zeroDelta({ atk: 2, maxHp: 40 }), ...over,
});

describe('升级横幅：合并 / 顶替', () => {
  it('第一件：新开一条', () => {
    const b = pushUpgrade(null, loot(), 1000);
    expect(b).toMatchObject({ seq: 1, count: 1, lastMs: 1000, powerBefore: 340, powerAfter: 460, rarity: 2, realm: null });
    expect(b.delta.atk).toBe(60);
    expect(b.items).toEqual([{ slot: 'weapon', from: 0, to: 2 }]);
    expect(bannerGain(b)).toBe(120);
  });
  it(`${BANNER_MERGE_MS} 毫秒内又来一件：合并，涨幅和属性加起来，颜色取最高品质`, () => {
    const a = pushUpgrade(null, loot(), 1000);
    const b = pushUpgrade(a, loot({ slot: 'helmet', rarity: 3, replaced: -1, powerBefore: 460, powerAfter: 720, delta: zeroDelta({ maxHp: 1300, crit: 0.045 }) }), 1000 + BANNER_MERGE_MS);
    expect(b).toMatchObject({ seq: 2, count: 2, powerBefore: 340, powerAfter: 720, rarity: 3 });
    expect(b.delta).toMatchObject({ atk: 60, maxHp: 1300, crit: 0.045 });
    expect(bannerGain(b)).toBe(380);
    expect(b.items).toEqual([{ slot: 'weapon', from: 0, to: 2 }, { slot: 'helmet', from: -1, to: 3 }]);
    // 不改原来的
    expect(a.items).toHaveLength(1);
    expect(a.count).toBe(1);
    expect(a.delta.maxHp).toBe(0);
  });
  it('同一部位连换两次：并成“最初 → 最后”一行', () => {
    const a = pushUpgrade(null, loot({ rarity: 1, replaced: -1, powerBefore: 300, powerAfter: 390, delta: zeroDelta({ atk: 45 }) }), 0);
    const b = pushUpgrade(a, loot({ rarity: 3, replaced: 1, powerBefore: 390, powerAfter: 560, delta: zeroDelta({ atk: 85 }) }), 400);
    expect(b.items).toEqual([{ slot: 'weapon', from: -1, to: 3 }]);
    expect(b).toMatchObject({ count: 2, powerBefore: 300, powerAfter: 560 });
    expect(b.delta.atk).toBe(130);
  });
  it('过了合并时间：新的一条顶替旧的（不叠加），序号继续涨', () => {
    const a = pushUpgrade(null, loot(), 1000);
    const b = pushUpgrade(a, loot({ slot: 'boots', rarity: 1, powerBefore: 460, powerAfter: 500, delta: zeroDelta({ speed: 0.3, maxHp: 100 }) }), 1000 + BANNER_MERGE_MS + 1);
    expect(b).toMatchObject({ seq: 2, count: 1, powerBefore: 460, powerAfter: 500, rarity: 1 });
    expect(b.delta).toMatchObject({ atk: 0, speed: 0.3, maxHp: 100 });
    expect(b.items).toEqual([{ slot: 'boots', from: 0, to: 1 }]);
  });
  it('连着来很多件：每件都在上一件的一秒内就一直合并', () => {
    let b = pushUpgrade(null, loot({ powerBefore: 300, powerAfter: 400 }), 0);
    const slots = ['helmet', 'armor', 'boots'] as const;
    slots.forEach((slot, i) => {
      b = pushUpgrade(b, loot({ slot, powerBefore: 400 + i * 100, powerAfter: 500 + i * 100 }), (i + 1) * 900);
    });
    expect(b.count).toBe(4);
    expect(b.items).toHaveLength(4);
    expect(bannerGain(b)).toBe(400);
  });
  it('到时间收起：从最后一次更新算起', () => {
    const a = pushUpgrade(null, loot(), 1000);
    expect(bannerExpired(a, 1000 + BANNER_SHOW_MS - 1)).toBe(false);
    expect(bannerExpired(a, 1000 + BANNER_SHOW_MS)).toBe(true);
    const b = pushUpgrade(a, loot({ slot: 'armor' }), 1800);
    expect(bannerExpired(b, 1000 + BANNER_SHOW_MS)).toBe(false);
  });
  it('引擎没带数值字段也不出错：按 0 处理', () => {
    const bare = { type: 'br-event', matchId: 1, kind: 'loot-replace', slot: 'armor', rarity: 1 } as unknown as ReplaceEvent;
    const b = pushUpgrade(null, bare, 0);
    expect(b).toMatchObject({ powerBefore: 0, powerAfter: 0 });
    expect(b.delta).toEqual(zeroDelta());
    expect(b.items).toEqual([{ slot: 'armor', from: -1, to: 1 }]);
    expect(upgradeBannerTexts(b)).toMatchObject({ title: '装备升级 ↑', total: '', stats: '', items: '铠甲 空 → 翠铜' });
  });
});

describe('升级横幅：升阶位', () => {
  it('升一个小阶段：标题还是“战力 +N”，下面写从哪层到哪层，颜色用大阶的代表色', () => {
    const b = pushUpgrade(null, realm(4, false, 800, 830), 0);
    expect(b.realm).toEqual({ from: 3, to: 4, major: false, levels: 1 });
    expect(bannerIsMajor(b)).toBe(false);
    expect(upgradeBannerTexts(b)).toEqual({
      title: '战力 +30 ↑', total: '当前战力 830', stats: '攻击 +2   生命 +40', items: '骑士·初阶 → 骑士·中阶',
      color: REALM_MAJOR_COLORS[1], rainbow: false, major: false,
    });
  });
  it('一次分解连升几层（连着几条 realm-up）：合成一条，从最初那层到最后那层，涨幅相加', () => {
    let b = pushUpgrade(null, realm(1, false, 500, 512), 0);
    b = pushUpgrade(b, realm(2, false, 512, 524), 0);
    b = pushUpgrade(b, realm(3, true, 524, 560, { delta: zeroDelta({ atk: 6, maxHp: 120 }) }), 0);
    expect(b.realm).toEqual({ from: 0, to: 3, major: true, levels: 3 });
    expect(b).toMatchObject({ count: 3, powerBefore: 500, powerAfter: 560 });
    expect(b.delta).toMatchObject({ atk: 10, maxHp: 200 });
    expect(upgradeRealmText(b.realm!)).toBe('扈从·初阶 → 骑士·初阶');
    expect(upgradeBannerTexts(b)).toMatchObject({
      title: '晋封！骑士', total: '战力 +60 ↑   当前战力 560', stats: '攻击 +10   生命 +200', items: '扈从·初阶 → 骑士·初阶', major: true,
    });
  });
  it('跨大阶的横幅停留更久', () => {
    const b = pushUpgrade(null, realm(6, true, 1200, 1300), 1000);
    expect(BANNER_MAJOR_SHOW_MS).toBeGreaterThan(BANNER_SHOW_MS);
    expect(bannerExpired(b, 1000 + BANNER_SHOW_MS)).toBe(false);
    expect(bannerExpired(b, 1000 + BANNER_MAJOR_SHOW_MS)).toBe(true);
    expect(upgradeBannerTexts(b)).toMatchObject({ title: '晋封！领主', color: REALM_MAJOR_COLORS[2] });
  });
  it('替换 + 升阶位合在一条里：装备和阶位各一段，颜色跟阶位', () => {
    const a = pushUpgrade(null, loot({ rarity: 7, replaced: 4 }), 0);
    expect(upgradeBannerTexts(a)).toMatchObject({ rainbow: true, items: '武器 辉金 → 烬冠' });
    const b = pushUpgrade(a, realm(2, false, 460, 475), 100);
    expect(upgradeBannerTexts(b)).toMatchObject({
      title: '战力 +135 ↑', items: '武器 辉金 → 烬冠   扈从·中阶 → 扈从·高阶', color: REALM_MAJOR_COLORS[0], rainbow: false, major: false,
    });
  });
});

describe('升级横幅：文字', () => {
  it('属性变化：没变的不显示，移速留小数，六个战斗属性写百分比', () => {
    expect(statDeltaText(45)).toBe('+45');
    expect(statDeltaText(0)).toBe('');
    expect(statDeltaText(0.3, 1)).toBe('+0.3');
    expect(statDeltaText(0.30000000000000004, 1)).toBe('+0.3');
    expect(statDeltaText(-12)).toBe('-12');
    expect(statDeltaLines({ atk: 45, def: 0, maxHp: 350, speed: 0.6 })).toEqual(['攻击 +45', '生命 +350', '移速 +0.6']);
    expect(statDeltaLines({ atk: 0, def: 14, maxHp: 0, speed: 0 })).toEqual(['防御 +14']);
    expect(statDeltaLines(zeroDelta({ crit: 0.045, lifesteal: -0.015 }))).toEqual(['暴击 +4.5%', '吸血 -1.5%']);
    expect(statDeltaLines(undefined)).toEqual([]);
  });
  it('换下 / 换上的品质（8 档正式名字）', () => {
    expect(upgradeItemText({ slot: 'weapon', from: 0, to: 2 })).toBe('武器 粗铁 → 霜银');
    expect(upgradeItemText({ slot: 'boots', from: -1, to: 7 })).toBe('靴子 空 → 烬冠');
  });
  it('整条横幅：标题是涨了多少战力，颜色是品质色', () => {
    const a = pushUpgrade(null, loot(), 0);
    expect(upgradeBannerTexts(a)).toEqual({
      title: '战力 +120 ↑', total: '当前战力 460', stats: '攻击 +60', items: '武器 粗铁 → 霜银', color: '#3d8bff', rainbow: false, major: false,
    });
    const b = pushUpgrade(a, loot({ slot: 'armor', rarity: 3, replaced: 1, powerBefore: 460, powerAfter: 618, delta: zeroDelta({ def: 44, maxHp: 350 }) }), 500);
    expect(upgradeBannerTexts(b)).toMatchObject({
      title: '战力 +278 ↑', total: '当前战力 618', stats: '攻击 +60   防御 +44   生命 +350', items: '武器 粗铁 → 霜银   铠甲 翠铜 → 紫晶', color: '#b455ff',
    });
  });
});

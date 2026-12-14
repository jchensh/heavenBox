/** 8 档品质的名字 / 颜色映射，装备和属性的文字，飘字的六种战斗标记，小地图上的掉落点。 */
import { describe, expect, it } from 'vitest';
import { AFFIX_KINDS, AFFIXES, RAINBOW_COLORS, RARITY_COLOR_NAMES, RARITY_COLORS, RARITY_COUNT, RARITY_NAMES } from '../../sim/config.ts';
import { CRIT_SCALE_BOOST, DAMAGE_BIG_SCALE, damageScale, floaterClassName, floaterScale, floaterText, healText } from '../damage-view.ts';
import {
  attrTexts, deltaDir, formatAttrPercent, formatStatDelta, formatStatValue, itemAffixText, itemLines, itemMainText, itemTitle, STAT_KEYS,
} from '../item-format.ts';
import { bagMarkerPoints, createGeo, drawMinimap, lootDotStyle } from '../minimap.ts';
import { applyRarity, isNotableRarity, isRareDrop, RAINBOW_CLASS, rainbowColorAt, rarityStyle } from '../rarity-style.ts';
import { createFakeContext, FakeElement } from './fake-dom.ts';
import { makeItem, makeState } from './fixtures.ts';

describe('8 档品质', () => {
  it('每一档的名字、一个字的颜色名、颜色都来自 config；只有烬冠是彩色档', () => {
    expect(RARITY_COUNT).toBe(8);
    for (let r = 0; r < RARITY_COUNT; r++) {
      expect(rarityStyle(r)).toEqual({ name: RARITY_NAMES[r], short: RARITY_COLOR_NAMES[r], color: RARITY_COLORS[r], rainbow: r === 7 });
    }
    expect(RARITY_NAMES.map((_, r) => rarityStyle(r).name)).toEqual(['粗铁', '翠铜', '霜银', '紫晶', '辉金', '龙血', '星陨', '烬冠']);
    expect(new Set(RARITY_COLORS).size).toBe(8);
  });
  it('没穿 / 坏数据：显示“空”，没有颜色', () => {
    for (const bad of [-1, 8, 2.5, Number.NaN]) expect(rarityStyle(bad)).toEqual({ name: '空', short: '空', color: null, rainbow: false });
  });
  it('给元素上色：写 --fx-q，烬冠档加循环变色的类；换成空位全部去掉', () => {
    const el = new FakeElement();
    applyRarity(el as never, 5);
    expect(el.style.getPropertyValue('--fx-q')).toBe('#ff4b3e');
    expect(el.classList.contains(RAINBOW_CLASS)).toBe(false);
    applyRarity(el as never, 7);
    expect(el.style.getPropertyValue('--fx-q')).toBe(RARITY_COLORS[7]);
    expect(el.classList.contains(RAINBOW_CLASS)).toBe(true);
    const writes = el.style.writes;
    applyRarity(el as never, 7);
    expect(el.style.writes).toBe(writes);
    applyRarity(el as never, -1);
    expect(el.style.getPropertyValue('--fx-q')).toBe('');
    expect(el.classList.contains(RAINBOW_CLASS)).toBe(false);
  });
  it('值得注意的品质：辉金及以上；稀有掉落：星陨及以上；彩色循环取 RAINBOW_COLORS', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(isNotableRarity)).toEqual([false, false, false, false, true, true, true, true]);
    expect([5, 6, 7].map(isRareDrop)).toEqual([false, true, true]);
    expect(rainbowColorAt(0)).toBe(RAINBOW_COLORS[0]);
    expect(rainbowColorAt(0.999)).toBe(RAINBOW_COLORS.at(-1));
    expect(rainbowColorAt(1.5)).toBe(rainbowColorAt(0.5));
  });
});

describe('装备和属性的文字', () => {
  it('十项属性的固定顺序：攻防血速 + 六个战斗属性', () => {
    expect(STAT_KEYS).toEqual(['atk', 'def', 'maxHp', 'speed', ...AFFIX_KINDS]);
  });
  it('百分比：一位小数，整数不带小数', () => {
    expect(formatAttrPercent(0.045)).toBe('4.5%');
    expect(formatAttrPercent(0.05)).toBe('5%');
    expect(formatAttrPercent(0.108)).toBe('10.8%');
    expect(formatAttrPercent(0)).toBe('0%');
    expect(formatStatValue('speed', 0.45)).toBe('0.45');
    expect(formatStatValue('maxHp', 459.6)).toBe('460');
  });
  it('变化量：绿涨（↑ +）红跌（↓ −），看不出来的差当没变', () => {
    expect(formatStatDelta('atk', 29)).toBe('↑ +29');
    expect(formatStatDelta('crit', -0.015)).toBe('↓ −1.5%');
    expect(formatStatDelta('speed', 0.2)).toBe('↑ +0.2');
    expect(formatStatDelta('def', 0)).toBe('');
    expect(deltaDir('crit', 0.0002)).toBe('same');
    expect(deltaDir('atk', 0.4)).toBe('same');
  });
  it('一件装备：标题、逐行、装备格里的短句', () => {
    const item = makeItem('armor', 6, { main: { maxHp: 790, atk: 0, def: 91, speed: 0 } },
      [{ kind: 'crit', value: 0.075 }, { kind: 'stun', value: 0.045 }, { kind: 'counter', value: 0.06 }]);
    expect(itemTitle(item)).toBe('星陨 · 铠甲');
    expect(itemLines(item)).toEqual(['防御 +91', '生命 +790', '暴击 +7.5%', '眩晕 +4.5%', '反击 +6%']);
    expect(itemMainText(item)).toBe('防御 91 生命 790');
    expect(itemAffixText(item)).toBe('暴7.5% 眩4.5% 反6%');
    expect(itemAffixText(makeItem('weapon', 0))).toBe('');
  });
  it('六个战斗属性的简写互不相同（装备格里不会认错）', () => {
    expect(new Set(AFFIX_KINDS.map((k) => [...AFFIXES[k].name][0])).size).toBe(6);
  });
  it('属性面板：名字来自 config，到上限标出来，缺数据当 0', () => {
    const texts = attrTexts({ crit: AFFIXES.crit.cap, combo: 0.032 });
    expect(texts.map((t) => t.name)).toEqual(['暴击', '连击', '闪避', '眩晕', '吸血', '反击']);
    expect(texts[0]).toMatchObject({ value: '50%', capped: true, zero: false });
    expect(texts[1]).toMatchObject({ value: '3.2%', capped: false, zero: false });
    expect(texts[2]).toMatchObject({ value: '0%', capped: false, zero: true });
    expect(attrTexts(undefined).every((t) => t.zero)).toBe(true);
  });
});

describe('飘字：暴击 / 闪避 / 连击 / 反击 / 眩晕 / 吸血', () => {
  const base = { amount: 120, dealtBySelf: true, skill: false };
  it('暴击：前面加“暴击”，字更大、单独的颜色类', () => {
    expect(floaterText({ ...base, crit: true })).toBe('暴击 120');
    const plain = damageScale(base);
    const crit = floaterScale({ ...base, crit: true });
    expect(crit).toBeGreaterThan(plain);
    expect(crit).toBeGreaterThanOrEqual(DAMAGE_BIG_SCALE);
    expect(CRIT_SCALE_BOOST).toBeGreaterThan(1);
    expect(floaterClassName({ ...base, crit: true }, crit)).toBe('floater big crit');
  });
  it('闪避：不飘数字，飘“闪避”，固定大小', () => {
    expect(floaterText({ amount: 0, dodged: true })).toBe('闪避');
    expect(floaterScale({ amount: 0, dealtBySelf: false, dodged: true })).toBe(1);
    expect(floaterClassName({ dealtBySelf: false, skill: false, dodged: true })).toBe('floater dodge taken');
    expect(floaterClassName({ dealtBySelf: true, skill: false, dodged: true })).toBe('floater dodge');
  });
  it('连击 / 反击写在数字前，眩晕写在数字后，可以叠在一起', () => {
    expect(floaterText({ amount: 80, combo: true })).toBe('连击 80');
    expect(floaterText({ amount: 80, counter: true })).toBe('反击 80');
    expect(floaterText({ amount: 80, stun: true })).toBe('80 眩晕');
    expect(floaterText({ amount: 80, combo: true, crit: true, stun: true })).toBe('连击·暴击 80 眩晕');
    expect(floaterText({ amount: 80 })).toBe('80');
    expect(floaterClassName({ dealtBySelf: false, skill: false, counter: true, stun: true })).toBe('floater taken counter stun');
  });
  it('吸血：只有自己打出的那一下回了血才另飘绿色 +N', () => {
    expect(healText({ dealtBySelf: true, heal: 12.4 })).toBe('+12');
    expect(healText({ dealtBySelf: true, heal: 0 })).toBe('');
    expect(healText({ dealtBySelf: false, heal: 30 })).toBe('');
    expect(healText({ dealtBySelf: true })).toBe('');
  });
});

describe('小地图：掉落物和遗物', () => {
  it('8 档品质各有颜色；只有辉金及以上才画得醒目（更大、带描边），稀有的最大带白边', () => {
    const styles = [0, 1, 2, 3, 4, 5, 6, 7].map(lootDotStyle);
    styles.forEach((s, r) => expect(s.color).toBe(RARITY_COLORS[r]));
    for (const r of [0, 1, 2, 3]) expect(styles[r]).toMatchObject({ ring: null });
    for (const r of [0, 1, 2, 3]) expect(styles[r]!.alpha).toBeLessThan(1);
    for (const r of [4, 5, 6, 7]) expect(styles[r]!.ring).not.toBeNull();
    expect(styles[4]!.half).toBeGreaterThan(styles[3]!.half);
    expect(styles[6]!.half).toBeGreaterThan(styles[5]!.half);
    expect(styles[6]!.ring).toBe('#ffffff');
    expect(lootDotStyle(99).color).toBe(RARITY_COLORS[7]);
    expect(lootDotStyle(Number.NaN).color).toBe(RARITY_COLORS[0]);
  });
  it('遗物是尖朝上的三角，和散件的方块、怪物的圆点都不一样', () => {
    const [top, right, left] = bagMarkerPoints(50, 50, 4);
    expect(top).toEqual([50, 46]);
    expect(right![0]).toBeGreaterThan(50);
    expect(left![0]).toBeLessThan(50);
    expect(right![1]).toBe(left![1]);
  });
  it('画的时候：不值钱的只填色，值得注意的再描边；遗物画成三角', () => {
    const { ctx, calls } = createFakeContext();
    const state = makeState({ minimap: { loot: [10, 10, 0, 20, 20, 5], bags: [30, 30, 6], fighters: [], monsters: [] } });
    drawMinimap(ctx, createGeo(200, 300), state);
    expect(calls.filter((c) => c.name === 'fillRect')).toHaveLength(2);
    expect(calls.filter((c) => c.name === 'strokeRect')).toHaveLength(1);
    const fills = calls.filter((c) => c.name === 'set:fillStyle').map((c) => c.args[0]);
    expect(fills).toContain(RARITY_COLORS[0]);
    expect(fills).toContain(RARITY_COLORS[5]);
    expect(fills).toContain(RARITY_COLORS[6]);
    // 画完半透明的小点后把透明度恢复，不影响后面的怪物和玩家
    expect(calls.filter((c) => c.name === 'set:globalAlpha').at(-1)!.args[0]).toBe(1);
  });
  it('旧数据里没有 bags 字段也不出错', () => {
    const { ctx } = createFakeContext();
    const state = makeState();
    delete (state.minimap as { bags?: number[] }).bags;
    expect(() => drawMinimap(ctx, createGeo(200, 300), state)).not.toThrow();
  });
});

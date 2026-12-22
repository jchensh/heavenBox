/** 对比窗口（“搜刮”窗口）的排版模型：左右两栏、逐项箭头和差值、空部位、战力变化、排队件数、按钮上的余烬。 */
import { describe, expect, it } from 'vitest';
import { betterChoice, lootCountText, lootPanelModel, lootPowerText, lootTakenText, lootTitle, LOOT_MOVE_HINT } from '../loot-panel.ts';
import { makeItem, makeLooting, zeroDelta } from './fixtures.ts';

describe('对比窗口：两栏内容', () => {
  it('身上是空的：左栏显示“空”，右栏每项都是绿色上箭头，替换没有余烬', () => {
    const m = lootPanelModel(makeLooting());
    expect(m.uid).toBe(501);
    expect(m.title).toBe('地上的装备');
    expect(m.old).toMatchObject({ heading: '身上', empty: true, rarity: -1, rarityName: '空', slotName: '武器', score: '', rows: [] });
    expect(m.next).toMatchObject({ heading: '地上', empty: false, rarity: 3, rarityName: '紫晶', slotName: '武器', score: '评分 177' });
    expect(m.next.rows).toEqual([
      { key: 'atk', name: '攻击', value: '+110', dir: 'up', delta: '↑ +110' },
      { key: 'crit', name: '暴击', value: '+4.5%', dir: 'up', delta: '↑ +4.5%' },
    ]);
    expect(m.replace).toEqual({ label: '替换 [1]', sub: '' });
    expect(m.dismantle).toEqual({ label: '分解 [2]', sub: '+42 余烬' });
    expect(m.hint).toBe(LOOT_MOVE_HINT);
    expect(LOOT_MOVE_HINT).toBe('移动即关闭');
  });

  it('身上有装备：左栏逐行列出主属性和每条词条；右栏按引擎给的差值画绿涨红跌', () => {
    const equipped = makeItem('armor', 4, { main: { maxHp: 460, atk: 0, def: 53, speed: 0 }, score: 260 },
      [{ kind: 'dodge', value: 0.04 }, { kind: 'lifesteal', value: 0.02 }]);
    const item = makeItem('armor', 5, { uid: 77, main: { maxHp: 600, atk: 0, def: 50, speed: 0 }, score: 300 },
      [{ kind: 'dodge', value: 0.05 }, { kind: 'crit', value: 0.06 }]);
    const m = lootPanelModel(makeLooting({
      item, equipped,
      // 引擎算好的“最终属性差”（已含阶位加成和上限）：防御略跌、生命涨、闪避涨、吸血没了、暴击到上限所以只涨 1%
      delta: zeroDelta({ def: -4, maxHp: 176, dodge: 0.01, lifesteal: -0.02, crit: 0.01 }),
      powerNow: 1500, powerAfter: 1532, powerDelta: 32, replaceExp: 68, dismantleExp: 110,
    }));
    expect(m.old.rows.map((r) => `${r.name} ${r.value}`)).toEqual(['防御 +53', '生命 +460', '闪避 +4%', '吸血 +2%']);
    expect(m.old.rows.every((r) => r.dir === 'same' && r.delta === '')).toBe(true);
    expect(m.old).toMatchObject({ empty: false, rarityName: '辉金', score: '评分 260' });
    expect(m.next.rows).toEqual([
      { key: 'def', name: '防御', value: '+50', dir: 'down', delta: '↓ −4' },
      { key: 'maxHp', name: '生命', value: '+600', dir: 'up', delta: '↑ +176' },
      { key: 'crit', name: '暴击', value: '+6%', dir: 'up', delta: '↑ +1%' },
      { key: 'dodge', name: '闪避', value: '+5%', dir: 'up', delta: '↑ +1%' },
      // 身上那件有、这件没有的词条也列出来：数值“—”，红色
      { key: 'lifesteal', name: '吸血', value: '—', dir: 'down', delta: '↓ −2%' },
    ]);
    expect(m.replace.sub).toBe('旧装备分解 +68 余烬');
    expect(m.dismantle.sub).toBe('+110 余烬');
    expect(m.powerText).toBe('战力 +32 ↑');
    expect(m.powerDir).toBe('up');
  });

  it('差值为 0 的项不画箭头（比如词条已到上限、换上去不再涨）', () => {
    const item = makeItem('helmet', 2, { main: { maxHp: 500, atk: 0, def: 0, speed: 0 } }, [{ kind: 'stun', value: 0.02 }]);
    const m = lootPanelModel(makeLooting({ item, delta: zeroDelta({ maxHp: 500 }) }));
    expect(m.next.rows).toEqual([
      { key: 'maxHp', name: '生命', value: '+500', dir: 'up', delta: '↑ +500' },
      { key: 'stun', name: '眩晕', value: '+2%', dir: 'same', delta: '' },
    ]);
  });

  it('靴子的移速保留小数', () => {
    const item = makeItem('boots', 1, { main: { maxHp: 160, atk: 0, def: 0, speed: 0.45 } });
    const m = lootPanelModel(makeLooting({ item, delta: zeroDelta({ maxHp: 160, speed: 0.45 }) }));
    expect(m.next.rows[1]).toEqual({ key: 'speed', name: '移速', value: '+0.45', dir: 'up', delta: '↑ +0.45' });
  });
});

describe('对比窗口：两个选择的完整结果', () => {
  const none = { exp: 0, realmLevel: 2, realmUps: 0, power: 300, powerDelta: 0 };
  it('按钮上各写战力变多少、会不会晋升；大字用“替换”的完整结果（含晋升），不是只看换装的那个数', () => {
    const m = lootPanelModel(makeLooting({
      powerDelta: 32, replaceExp: 68, dismantleExp: 110,
      outcomes: {
        replace: { exp: 68, realmLevel: 3, realmUps: 1, power: 420, powerDelta: 120 },
        dismantle: { exp: 110, realmLevel: 4, realmUps: 2, power: 355, powerDelta: 55 },
      },
    }));
    expect(m.powerText).toBe('战力 +120 ↑');
    expect(m.replace).toEqual({ label: '替换 [1]', sub: '旧装备分解 +68 余烬', power: '战力 +120 ↑', powerDir: 'up', realm: '晋升 骑士·初阶' });
    // 连升两层：只写最后到的那一层
    expect(m.dismantle).toEqual({ label: '分解 [2]', sub: '+110 余烬', power: '战力 +55 ↑', powerDir: 'up', realm: '晋升 骑士·中阶' });
  });
  it('哪个按钮烧热：战力涨得多的那个；一样多、都不涨就都不亮；没有完整结果时只看替换涨不涨', () => {
    const out = (replace: number, dismantle: number) => {
      const one = (powerDelta: number) => ({ exp: 0, realmLevel: 0, realmUps: 0, power: 300 + powerDelta, powerDelta });
      return betterChoice(makeLooting({ outcomes: { replace: one(replace), dismantle: one(dismantle) } }));
    };
    expect(out(326, 47)).toBe('replace');
    expect(out(-10, 55)).toBe('dismantle');
    expect(out(20, 20)).toBeNull();
    expect(out(-74, 0)).toBeNull();
    expect(betterChoice(makeLooting({ powerDelta: 132 }))).toBe('replace');
    expect(betterChoice(makeLooting({ powerDelta: -5 }))).toBeNull();
  });
  it('不晋升就不写那一行；战力不变、会跌也照实写', () => {
    const m = lootPanelModel(makeLooting({ outcomes: { replace: { ...none, powerDelta: -40 }, dismantle: none } }));
    expect(m).toMatchObject({ powerText: '战力 −40 ↓', powerDir: 'down' });
    expect(m.replace).toMatchObject({ power: '战力 −40 ↓', powerDir: 'down', realm: '' });
    expect(m.dismantle).toMatchObject({ power: '战力 不变', powerDir: 'same', realm: '' });
  });
});

describe('对比窗口：战力变化、排队、标题', () => {
  it('战力变化：涨绿跌红，不变也写明', () => {
    expect(lootPowerText(132)).toEqual({ text: '战力 +132 ↑', dir: 'up' });
    expect(lootPowerText(-40)).toEqual({ text: '战力 −40 ↓', dir: 'down' });
    expect(lootPowerText(0)).toEqual({ text: '战力 不变', dir: 'same' });
    expect(lootPanelModel(makeLooting({ powerDelta: -40 }))).toMatchObject({ powerText: '战力 −40 ↓', powerDir: 'down' });
  });
  it('后面还排着几件：“还有 N 件”；没有了就不写', () => {
    expect(lootCountText(3)).toBe('还有 3 件');
    expect(lootCountText(0)).toBe('');
    expect(lootPanelModel(makeLooting({ remaining: 2 })).countText).toBe('还有 2 件');
    expect(lootPanelModel(makeLooting()).countText).toBe('');
  });
  it('遗物：标题写主人的名字，右栏小标题是“遗物”', () => {
    const m = lootPanelModel(makeLooting({ sourceKind: 'bag', bagOwner: '布兰德', remaining: 3 }));
    expect(m.title).toBe('布兰德的遗物');
    expect(m.next.heading).toBe('遗物');
    expect(m.countText).toBe('还有 3 件');
    expect(lootTitle({ sourceKind: 'bag', bagOwner: '' })).toBe('遗物');
  });
  it('防误触和挨打闪红原样透传；被别人拿走的提示', () => {
    expect(lootPanelModel(makeLooting({ ready: false, underAttack: true }))).toMatchObject({ ready: false, flashing: true });
    expect(lootPanelModel(makeLooting())).toMatchObject({ ready: true, flashing: false });
    expect(lootTakenText('赛琳')).toBe('已被 赛琳 拿走');
    expect(lootTakenText('')).toBe('已被拿走');
  });
});

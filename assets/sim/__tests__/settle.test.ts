/**
 * 结算预演（previewChoice）= 真结算：预览的余烬、晋升、战力，必须和真的按下“替换 / 分解”以后一个数不差。
 * 这里的“真的按下去”一律走完整的一局模拟（放装备 → 按 F → 等保护时间 → 按 1 / 2），不是直接调结算函数。
 */
import { describe, expect, it } from 'vitest';
import { AFFIX_KINDS, DISMANTLE_EXP, LOOT_HUMAN_DECISION_GUARD_SECONDS, RARITY_COUNT, REALM_MAX_LEVEL, REALMS, SLOTS, TICKS_PER_SECOND } from '../config.ts';
import { previewReplace, refreshFighterStats, slotIndex } from '../gear.ts';
import { rollItem } from '../items.ts';
import { stepMatch } from '../match.ts';
import { realmLevelForExp } from '../realm.ts';
import { nextFloat, nextInt } from '../rng.ts';
import { previewChoice } from '../settle.ts';
import type { ChoicePreview, Fighter, Item, MatchState, Rarity, SimEvent } from '../types.ts';
import { arena, equipBase, inp, makeItem, placeLoot } from './helpers.ts';

type Choice = 'replace' | 'dismantle';

/** 把 exp 点余烬直接记到人身上（阶位、属性跟着重算）。 */
function setExp(f: Fighter, exp: number): void {
  f.exp = exp;
  f.realmLevel = realmLevelForExp(exp);
  refreshFighterStats(f);
}

/** 在 0 号脚边放一件 item，按 F 开窗，等过保护时间，返回窗口开着时的对局。 */
function openWindow(state: MatchState, item: Item): Fighter {
  const f = state.fighters[0]!;
  placeLoot(state, f.x + 0.5, f.z, item);
  stepMatch(state, [inp({ interact: true })]);
  expect(f.looting?.itemUid).toBe(item.uid);
  for (let i = 0; i <= LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND; i++) stepMatch(state, []);
  return f;
}

/** 真的选下去，返回选完那一步的实际结果和事件。 */
function press(state: MatchState, choice: Choice): { actual: ChoicePreview; events: SimEvent[] } {
  const f = state.fighters[0]!;
  const before = { exp: f.exp, realm: f.realmLevel, power: f.power };
  stepMatch(state, [inp({ lootChoice: choice })]);
  expect(f.looting).toBeNull();
  return {
    actual: {
      exp: f.exp - before.exp, realmBefore: before.realm, realmAfter: f.realmLevel,
      powerBefore: before.power, powerAfter: f.power, statsAfter: { ...f.stats },
    },
    events: [...state.events],
  };
}

describe('结算预演 = 真按下去的结果', () => {
  it('随机 300 组（装备、词条、余烬、残血都随机）× 两个选择：余烬、阶位、战力、十项属性一个数不差', () => {
    let promoted = 0;
    let multi = 0;
    let emptySlot = 0;
    let worse = 0;
    for (let n = 0; n < 300; n++) {
      for (const choice of ['replace', 'dismantle'] as const) {
        const state = arena(1000 + n);
        const f = state.fighters[0]!;
        for (const slot of SLOTS) {
          if (nextFloat(state) < 0.2) continue;
          f.gear[slotIndex(slot)] = rollItem(state, slot, nextInt(state, RARITY_COUNT) as Rarity);
        }
        setExp(f, nextInt(state, REALMS[REALM_MAX_LEVEL]!.expRequired + 200));
        f.hp = f.stats.maxHp * (0.2 + 0.8 * nextFloat(state));
        const item = rollItem(state, SLOTS[nextInt(state, SLOTS.length)]!, nextInt(state, RARITY_COUNT) as Rarity);
        openWindow(state, item);

        const preview = previewChoice(f, item, choice);
        const { actual } = press(state, choice);
        expect(actual, `第 ${n} 组 ${choice}`).toEqual(preview);
        if (preview.realmAfter > preview.realmBefore) promoted++;
        if (preview.realmAfter > preview.realmBefore + 1) multi++;
        if (choice === 'replace' && preview.exp === 0) emptySlot++;
        if (preview.powerAfter < preview.powerBefore) worse++;
      }
    }
    // 随机出来的确实盖到了这些情况，不是全在走同一条路。
    expect(promoted).toBeGreaterThan(50);
    expect(multi).toBeGreaterThan(0);
    expect(emptySlot).toBeGreaterThan(20);
    expect(worse).toBeGreaterThan(20);
  }, 30_000);

  it('旧装备分解的余烬刚好够晋升：替换的战力要把晋升也算进去（只看换装会少算）', () => {
    const state = arena();
    const f = state.fighters[0]!;
    equipBase(f, 'weapon', 4);
    setExp(f, REALMS[3]!.expRequired - DISMANTLE_EXP[4]!);
    const item = makeItem('weapon', 5);
    openWindow(state, item);
    const preview = previewChoice(f, item, 'replace');
    expect([preview.realmBefore, preview.realmAfter]).toEqual([2, 3]);
    expect(preview.exp).toBe(DISMANTLE_EXP[4]);
    expect(preview.powerAfter).toBeGreaterThan(previewReplace(f, item).powerAfter);
    expect(press(state, 'replace').actual).toEqual(preview);
  });

  it('差 1 点余烬就晋升不了：预演也说不晋升', () => {
    const state = arena();
    const f = state.fighters[0]!;
    setExp(f, REALMS[3]!.expRequired - DISMANTLE_EXP[4]! - 1);
    const item = makeItem('weapon', 4);
    openWindow(state, item);
    const preview = previewChoice(f, item, 'dismantle');
    expect([preview.realmBefore, preview.realmAfter]).toEqual([2, 2]);
    expect(preview.powerAfter).toBe(preview.powerBefore);
    expect(press(state, 'dismantle').actual).toEqual(preview);
  });

  it('已经满阶：分解只加余烬，战力不变', () => {
    const state = arena();
    const f = state.fighters[0]!;
    setExp(f, REALMS[REALM_MAX_LEVEL]!.expRequired);
    const item = makeItem('boots', 7);
    openWindow(state, item);
    const preview = previewChoice(f, item, 'dismantle');
    expect(preview).toMatchObject({ exp: DISMANTLE_EXP[7], realmBefore: REALM_MAX_LEVEL, realmAfter: REALM_MAX_LEVEL, powerAfter: preview.powerBefore });
    expect(press(state, 'dismantle').actual).toEqual(preview);
  });

  it('真结算的事件和预演对得上：余烬数、最后一条晋升的层数和战力', () => {
    const state = arena();
    const f = state.fighters[0]!;
    setExp(f, 0);
    const item = makeItem('armor', 7);
    openWindow(state, item);
    const preview = previewChoice(f, item, 'dismantle');
    expect(preview.realmAfter).toBeGreaterThan(1);
    const { events } = press(state, 'dismantle');
    const ups = events.filter((e): e is Extract<SimEvent, { type: 'realm-up' }> => e.type === 'realm-up');
    expect(ups).toHaveLength(preview.realmAfter - preview.realmBefore);
    expect(ups[ups.length - 1]).toMatchObject({ level: preview.realmAfter, powerAfter: preview.powerAfter });
    expect(events.find((e) => e.type === 'loot-dismantle')).toMatchObject({ exp: preview.exp });
  });
});

describe('结算预演不碰真人', () => {
  it('预演前后，人和整局的状态一个字都没变（不改装备、不加余烬、不发事件、不消耗随机数）', () => {
    const state = arena();
    const f = state.fighters[0]!;
    for (const slot of SLOTS) equipBase(f, slot, 3);
    setExp(f, 100);
    const item = makeItem('helmet', 7, AFFIX_KINDS.slice(0, 2).map((kind) => ({ kind, value: 0.05 })));
    openWindow(state, item);
    const before = JSON.stringify(state);
    previewChoice(f, item, 'replace');
    previewChoice(f, item, 'dismantle');
    expect(JSON.stringify(state)).toBe(before);
  });
});

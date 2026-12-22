/**
 * AI 搜刮：和真人同一套规则——走过去、停下、按 F、等“思考时间”（期间站着挨打）、选替换或分解。
 */
import { describe, expect, it } from 'vitest';
import {
  BOT_AMBUSH_LOOTER,
  BOT_AUTO_DISMANTLE_MARGIN,
  BOT_LOOT_BIG_UPGRADE_FRACTION,
  BOT_LOOT_DECISION_SECONDS,
  BOT_LOOT_FINISH_ITEM_HP_FRACTION,
  BOT_PEACE_SECONDS,
  BOT_LOOT_UNDER_ATTACK_SECONDS,
  DISMANTLE_EXP,
  LOOT_INTERACT_RADIUS,
  TICKS_PER_SECOND,
} from '../config.ts';
import { killFighter } from '../damage.ts';
import { powerAfterReplace } from '../gear.ts';
import { baseItem } from '../items.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { Fighter, MatchState, SimEvent } from '../types.ts';
import { equipBase, equipFullSet, inp, keepFarBystander, makeItem, placeLoot } from './helpers.ts';

/** 一个 AI（1 号）站在空地上，0 号是真人（默认站得很远）；其他人和怪都清掉。 */
function botState(seed = 11): { state: MatchState; bot: Fighter; human: Fighter } {
  const state = createMatch({ seed, humanCount: 1 });
  for (const m of state.monsters) m.alive = false;
  const human = state.fighters[0]!;
  const bot = state.fighters[1]!;
  for (const f of state.fighters) if (f !== bot && f !== human) f.alive = false;
  keepFarBystander(state);
  bot.x = 20;
  bot.z = 0;
  human.x = -150;
  human.z = 0;
  return { state, bot, human };
}

/** 跑到 stop 返回 true 或者超时，收集事件。 */
function runUntil(state: MatchState, seconds: number, stop: (events: SimEvent[]) => boolean): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < seconds * TICKS_PER_SECOND; i++) {
    stepMatch(state, [inp()]);
    all.push(...state.events);
    if (stop(all)) break;
  }
  return all;
}
const has = (type: SimEvent['type']) => (events: SimEvent[]) => events.some((e) => e.type === type);

describe('AI 搜刮散件', () => {
  it('看到能变强的装备：走过去停下 → 按 F → 想 0.6～1 秒 → 替换。想的时候站着不动', () => {
    for (const seed of [11, 12, 13, 14, 15]) {
      const { state, bot } = botState(seed);
      const loot = placeLoot(state, bot.x + 10, bot.z, baseItem('weapon', 2, 1));
      const before = runUntil(state, 10, has('loot-open'));
      expect(before.some((e) => e.type === 'loot-open' && e.fighterId === 1 && e.first), `seed ${seed}`).toBe(true);
      // 不是路过顺手捡的：人已经停在够得着的地方，窗口开着。
      expect(Math.hypot(bot.x - loot.x, bot.z - loot.z)).toBeLessThanOrEqual(LOOT_INTERACT_RADIUS);
      expect(bot.goal).toBe('loot');
      const L = bot.looting!;
      const delay = L.decideTick - L.itemTick;
      expect(delay).toBeGreaterThanOrEqual(Math.round(BOT_LOOT_DECISION_SECONDS.min * TICKS_PER_SECOND));
      expect(delay).toBeLessThanOrEqual(Math.round(BOT_LOOT_DECISION_SECONDS.max * TICKS_PER_SECOND));
      const openTick = state.tick;
      const x = bot.x;
      const z = bot.z;
      // 思考期间：窗口一直开着、人不动、东西还在地上。
      while (state.tick < L.decideTick - 1) {
        stepMatch(state, [inp()]);
        expect(state.events).toEqual([]);
        expect(bot.looting).not.toBeNull();
        expect(bot.x).toBe(x);
        expect(bot.z).toBe(z);
        expect(loot.alive).toBe(true);
      }
      const after = runUntil(state, 1, has('loot-close'));
      expect(after.map((e) => e.type)).toEqual(['loot-replace', 'loot-close']);
      expect((state.tick - openTick) / TICKS_PER_SECOND).toBeGreaterThanOrEqual(BOT_LOOT_DECISION_SECONDS.min);
      expect((state.tick - openTick) / TICKS_PER_SECOND).toBeLessThanOrEqual(BOT_LOOT_DECISION_SECONDS.max + 0.05);
      expect(bot.gear[0]).toBe(loot.item);
      expect(bot.power).toBeGreaterThan(300);
    }
  });

  it('用不上的装备（换上战力不涨）：顺路的也会去搜刮，选的是分解，换成余烬', () => {
    const { state, bot } = botState();
    equipFullSet(bot, 4);
    const loot = placeLoot(state, bot.x + 6, bot.z, baseItem('helmet', 3, 1));
    const events = runUntil(state, 10, has('loot-close'));
    expect(events.filter((e) => e.type.startsWith('loot-')).map((e) => e.type)).toEqual(['loot-open', 'loot-dismantle', 'loot-close']);
    expect(loot.alive).toBe(false);
    expect(bot.exp).toBe(DISMANTLE_EXP[3]);
    expect(bot.gear[1]!.rarity).toBe(4);
  });

  it('评分一样高但换上不涨战力的不换（比的是战力，不是品质）', () => {
    const { state, bot } = botState();
    equipFullSet(bot, 4);
    const same = placeLoot(state, bot.x + 5, bot.z, baseItem('weapon', 4, 1));
    expect(powerAfterReplace(bot, same.item)).toBe(bot.power);
    const events = runUntil(state, 10, has('loot-close'));
    expect(events.some((e) => e.type === 'loot-dismantle' && !e.auto)).toBe(true);
    expect(bot.gear[0]!.uid).toBe(0);
  });

  it('一堆掉落：停一次，一件一件处理完（每件都要想一会儿），然后才走', () => {
    const { state, bot } = botState();
    placeLoot(state, bot.x + 8, bot.z, baseItem('weapon', 2, 1));
    placeLoot(state, bot.x + 9, bot.z + 0.5, baseItem('helmet', 2, 2));
    placeLoot(state, bot.x + 9, bot.z - 0.5, baseItem('boots', 2, 3));
    const events = runUntil(state, 15, has('loot-close'));
    const opens = events.filter((e) => e.type === 'loot-open');
    expect(opens.map((e) => (e.type === 'loot-open' ? e.first : null))).toEqual([true, false, false]);
    expect(events.filter((e) => e.type === 'loot-replace').length).toBe(3);
    expect(events[events.length - 1]).toMatchObject({ type: 'loot-close', reason: 'done' });
    expect(bot.gear.filter((g) => g !== null).length).toBe(3);
    // 处理完就接着干别的，不会留在原地发呆。
    const x = bot.x;
    const z = bot.z;
    runUntil(state, 3, () => false);
    expect(Math.hypot(bot.x - x, bot.z - z)).toBeGreaterThan(3);
  });

  it('AI 也搜刮遗物：能用的换上，不能用的分解，包搜刮空', () => {
    const { state, bot } = botState();
    const victim = state.fighters[2]!;
    victim.alive = true;
    equipBase(bot, 'weapon', 5, 50);
    equipBase(victim, 'weapon', 2, 61);
    equipBase(victim, 'armor', 3, 62);
    victim.x = bot.x + 12;
    victim.z = bot.z;
    killFighter(state, victim, 'circle', -1);
    const events = runUntil(state, 15, has('loot-close'));
    expect(bot.brain.goalLootKind).toBe('bag');
    expect(events.filter((e) => e.type === 'loot-open').every((e) => e.type === 'loot-open' && e.sourceKind === 'bag')).toBe(true);
    expect(state.bags[0]!.alive).toBe(false);
    expect(bot.gear.map((g) => g?.uid ?? 0)).toEqual([50, 0, 62, 0]);
    expect(bot.exp).toBe(DISMANTLE_EXP[2]);
  });
});

describe('AI 搜刮时的风险意识', () => {
  it('前提：思考时间 0.6～1 秒，大提升 = 战力涨 12% 以上', () => {
    expect(BOT_LOOT_DECISION_SECONDS.min).toBeGreaterThanOrEqual(0.5);
    expect(BOT_LOOT_DECISION_SECONDS.max).toBeGreaterThanOrEqual(BOT_LOOT_DECISION_SECONDS.min);
    expect(BOT_LOOT_BIG_UPGRADE_FRACTION).toBeGreaterThan(0);
    expect(BOT_LOOT_UNDER_ATTACK_SECONDS).toBeGreaterThan(1);
  });

  it('开着窗口时没法还手：旁边的人可以白打它（这就是搜刮的代价）', () => {
    const { state, bot, human } = botState();
    // 一件大提升：被打着也会坚持搜刮完。
    placeLoot(state, bot.x + 1, bot.z, baseItem('weapon', 6, 1));
    runUntil(state, 5, has('loot-open'));
    expect(bot.looting).not.toBeNull();
    human.x = bot.x - 2;
    human.z = bot.z;
    const events = runUntil(state, 3, has('loot-close'));
    const hitsOnBot = events.filter((e) => e.type === 'attack' && e.attackerId === 0 && e.targetId === 1);
    const hitsByBot = events.filter((e) => e.type === 'attack' && e.attackerId === 1);
    expect(hitsOnBot.length).toBeGreaterThanOrEqual(1);
    expect(hitsByBot.length).toBe(0);
    expect(bot.looting).toBeNull();
    expect(bot.gear[0]!.uid).toBe(1);
  });

  it('小提升、血还多：眼前这件想完（站着挨打）再走；跳到下一件时还在被打 → 走开关窗，下一件留在地上', () => {
    const { state, bot, human } = botState();
    equipFullSet(bot, 4);
    equipFullSet(human, 4);
    const small = () => [{ kind: 'crit' as const, value: 0.03 }];
    const first = placeLoot(state, bot.x + 1, bot.z, makeItem('weapon', 4, small(), 1));
    const second = placeLoot(state, bot.x + 1, bot.z + 0.4, makeItem('helmet', 4, small(), 2));
    for (const l of [first, second]) {
      const gain = powerAfterReplace(bot, l.item) - bot.power;
      expect(gain).toBeGreaterThan(0);
      expect(gain).toBeLessThan(bot.power * BOT_LOOT_BIG_UPGRADE_FRACTION);
    }
    runUntil(state, 5, has('loot-open'));
    const L = bot.looting!;
    const firstUid = L.itemUid;
    const decideTick = L.decideTick;
    human.x = bot.x - 2;
    human.z = bot.z;
    const events = runUntil(state, 3, has('loot-close'));
    // 挨了打（没法还手），但把眼前这件换上了，而且是等到思考时间到了才换的。
    const hitIndex = events.findIndex((e) => e.type === 'attack' && e.attackerId === 0 && e.targetId === 1 && !e.dodged);
    const replaceIndex = events.findIndex((e) => e.type === 'loot-replace');
    expect(hitIndex).toBeGreaterThanOrEqual(0);
    expect(replaceIndex).toBeGreaterThan(hitIndex);
    expect(events.filter((e) => e.type === 'attack' && e.attackerId === 1).length).toBe(0);
    expect(events.filter((e) => e.type === 'loot-replace').length).toBe(1);
    expect(state.tick).toBeGreaterThanOrEqual(decideTick);
    expect(bot.gear.some((g) => g !== null && g.uid === firstUid)).toBe(true);
    // 第二件没处理：走开关窗，留在地上谁都能拿。
    expect(events[events.length - 1]).toEqual({ type: 'loot-close', fighterId: 1, reason: 'moved' });
    expect([first, second].filter((l) => l.alive).length).toBe(1);
    expect(bot.hp).toBeLessThan(bot.stats.maxHp);
  });

  it('小提升、血不到一半：窗口开着时被玩家打了 → 立刻走开关窗，东西留在地上', () => {
    const { state, bot, human } = botState();
    equipFullSet(bot, 4);
    equipFullSet(human, 4);
    const loot = placeLoot(state, bot.x + 1, bot.z, makeItem('weapon', 4, [{ kind: 'crit', value: 0.03 }], 1));
    runUntil(state, 5, has('loot-open'));
    bot.hp = bot.stats.maxHp * (BOT_LOOT_FINISH_ITEM_HP_FRACTION - 0.05);
    human.x = bot.x - 2;
    human.z = bot.z;
    const events = runUntil(state, 2, has('loot-close'));
    expect(events[events.length - 1]).toEqual({ type: 'loot-close', fighterId: 1, reason: 'moved' });
    expect(events.some((e) => e.type === 'loot-replace')).toBe(false);
    expect(loot.alive).toBe(true);
    expect(bot.gear[0]!.uid).toBe(0);
  });

  it('偷袭搜刮的人：势均力敌的人站着不打；他一开拾取窗口（不能还手）AI 就上去打，发育期内除外', () => {
    for (const [startTick, looting, expectFight] of [
      [BOT_PEACE_SECONDS * TICKS_PER_SECOND, false, false],
      [BOT_PEACE_SECONDS * TICKS_PER_SECOND, true, true],
      [0, true, false],
    ] as const) {
      const { state, bot, human } = botState();
      state.tick = startTick;
      equipFullSet(bot, 4);
      equipFullSet(human, 4);
      expect(BOT_AMBUSH_LOOTER.powerRatio).toBeLessThanOrEqual(1);
      human.x = bot.x + 14;
      human.z = bot.z;
      // 真人脚边有一件装备（离 AI 远、又在真人眼前，AI 不会来抢），真人按 F 打开窗口后就一直站着。
      placeLoot(state, human.x + 1, human.z, baseItem('weapon', 0, 1));
      let hits = 0;
      for (let i = 0; i < 6 * TICKS_PER_SECOND; i++) {
        stepMatch(state, [inp({ interact: looting && i === 0 })]);
        if (looting && i < 5 * TICKS_PER_SECOND) expect(human.looting, `tick ${i}`).not.toBeNull();
        for (const e of state.events) if (e.type === 'attack' && e.attackerId === 1 && e.targetId === 0) hits++;
      }
      const label = `startTick ${startTick} looting ${looting}`;
      if (expectFight) {
        expect(hits, label).toBeGreaterThanOrEqual(2);
        // 被打不关窗；搜刮的人不还手。
        expect(human.looting, label).not.toBeNull();
      } else {
        expect(hits, label).toBe(0);
      }
    }
  });

  it('正被玩家打着（2.5 秒内挨过打）：小提升不去搜刮；过了这段时间才去', () => {
    const { state, bot } = botState();
    equipFullSet(bot, 4);
    const loot = placeLoot(state, bot.x + 1.5, bot.z, makeItem('weapon', 4, [{ kind: 'crit', value: 0.03 }], 1));
    const window = Math.round(BOT_LOOT_UNDER_ATTACK_SECONDS * TICKS_PER_SECOND);
    // 假装 0 号每隔一会儿打它一下（只记“谁打了我”，不真的掉血）。
    for (let i = 0; i < 4 * TICKS_PER_SECOND; i++) {
      bot.lastAttackerId = 0;
      bot.lastAttackerHits = 1;
      bot.lastAttackerTick = state.tick;
      stepMatch(state, [inp()]);
      expect(bot.looting).toBeNull();
      // 别让它走太远（这里只关心它按不按 F）。
      bot.x = 20;
      bot.z = 0;
    }
    expect(loot.alive).toBe(true);
    const events = runUntil(state, window / TICKS_PER_SECOND + 6, has('loot-replace'));
    expect(events.some((e) => e.type === 'loot-replace')).toBe(true);
    const open = events.find((e) => e.type === 'loot-open')!;
    expect(events.indexOf(open)).toBeGreaterThanOrEqual(0);
    expect(bot.gear[0]!.uid).toBe(1);
  });

  it('身边还有盯着它的怪：先打怪，打完才搜刮', () => {
    const { state, bot } = botState();
    equipFullSet(bot, 2);
    placeLoot(state, bot.x + 2, bot.z, baseItem('weapon', 3, 1));
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    Object.assign(wolf, { alive: true, hp: wolf.maxHp, x: bot.x - 3, z: bot.z, homeX: bot.x - 3, homeZ: bot.z, targetFighterId: 1 });
    const events = runUntil(state, 15, has('loot-replace'));
    const death = events.findIndex((e) => e.type === 'monster-death');
    const open = events.findIndex((e) => e.type === 'loot-open');
    expect(death).toBeGreaterThanOrEqual(0);
    expect(open).toBeGreaterThan(death);
  });

  it('真人眼前的掉落留给真人：AI 不过来抢', () => {
    const { state, bot, human } = botState();
    human.x = bot.x + 14;
    human.z = bot.z;
    const loot = placeLoot(state, human.x - 3.5, human.z, baseItem('weapon', 3, 1));
    runUntil(state, 6, () => false);
    expect(loot.alive).toBe(true);
    expect(bot.looting).toBeNull();
    expect(bot.gear[0]).toBeNull();
  });
});

describe('AI 的自动分解门槛', () => {
  it('没穿满四件：门槛 0；穿满以后 = 身上最低品质 − 1，通过输入写进状态', () => {
    const { state, bot } = botState();
    equipBase(bot, 'weapon', 5);
    equipBase(bot, 'helmet', 4);
    equipBase(bot, 'armor', 4);
    stepMatch(state, [inp()]);
    expect(bot.autoDismantleBelow).toBe(0);
    equipBase(bot, 'boots', 3);
    stepMatch(state, [inp()]);
    expect(bot.autoDismantleBelow).toBe(3 - BOT_AUTO_DISMANTLE_MARGIN);
    equipBase(bot, 'boots', 6);
    stepMatch(state, [inp()]);
    expect(bot.autoDismantleBelow).toBe(4 - BOT_AUTO_DISMANTLE_MARGIN);
    equipFullSet(bot, 0);
    stepMatch(state, [inp()]);
    expect(bot.autoDismantleBelow).toBe(0);
  });

  it('低于门槛的掉落：AI 走到跟前按一下 F 就分解了，不用停下来想', () => {
    const { state, bot } = botState();
    equipFullSet(bot, 4);
    const loot = placeLoot(state, bot.x + 6, bot.z, baseItem('helmet', 1, 1));
    const events = runUntil(state, 10, has('loot-dismantle'));
    expect(events.filter((e) => e.type.startsWith('loot-'))).toEqual([
      { type: 'loot-dismantle', fighterId: 1, sourceKind: 'loot', sourceId: 0, item: loot.item, exp: DISMANTLE_EXP[1], auto: true },
    ]);
    expect(bot.looting).toBeNull();
    expect(bot.exp).toBe(DISMANTLE_EXP[1]);
  });
});

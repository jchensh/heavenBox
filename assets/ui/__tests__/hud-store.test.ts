import { describe, expect, it } from 'vitest';
import type { HudEvent } from '../../shared/royale-protocol.ts';
import {
  applyMessage, createHudStore, expireEntries, FEED_MAX, FEED_TTL_MS, isFading, RESYNC_STALE_STATES, TOAST_MAX, TOAST_TTL_MS,
} from '../hud-store.ts';
import { makeItem, makeState, zeroDelta } from './fixtures.ts';

const kill = (matchId: number, victim: string, selfInvolved = false): HudEvent => ({
  type: 'br-event', matchId, kind: 'kill', killer: '布兰德', victim, byCircle: false, byMonster: false, selfInvolved, aliveLeft: 5,
});
const loot = (matchId: number, over: Record<string, unknown> = {}): HudEvent => ({
  type: 'br-event', matchId, kind: 'loot-replace', slot: 'weapon', rarity: 2, replaced: -1, item: makeItem('weapon', 2), old: null,
  powerBefore: 300, powerAfter: 460, delta: zeroDelta({ atk: 80 }), expGained: 0, ...over,
} as HudEvent);
const dismantle = (auto: boolean, exp = 10): HudEvent => ({ type: 'br-event', matchId: 1, kind: 'loot-dismantle', slot: 'helmet', rarity: 0, exp, auto });

describe('HUD 仓库：按 matchId 丢过期消息', () => {
  it('第一条消息定下局号', () => {
    const store = createHudStore();
    const r = applyMessage(store, makeState({ matchId: 3 }), 0);
    expect(r).toMatchObject({ kind: 'state', newMatch: true });
    expect(store.matchId).toBe(3);
    expect(store.hud?.matchId).toBe(3);
  });
  it('上一局的状态和事件都被丢弃，不改任何东西', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 3, timeSec: 50 }), 0);
    expect(applyMessage(store, makeState({ matchId: 2, timeSec: 999 }), 1)).toEqual({ kind: 'stale' });
    expect(applyMessage(store, kill(2, '赛琳'), 1)).toEqual({ kind: 'stale' });
    expect(store.hud?.timeSec).toBe(50);
    expect(store.feed).toHaveLength(0);
  });
  it('新一局来了：清空播报，从新局开始', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 1 }), 0);
    applyMessage(store, kill(1, '赛琳'), 10);
    applyMessage(store, loot(1), 10);
    expect(store.feed).toHaveLength(1);
    const r = applyMessage(store, makeState({ matchId: 2 }), 20);
    expect(r).toMatchObject({ kind: 'state', newMatch: true });
    expect(store.feed).toHaveLength(0);
    expect(store.toasts).toHaveLength(0);
  });
  it('新局的事件比状态先到也认', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 1 }), 0);
    const r = applyMessage(store, kill(2, '赛琳'), 5);
    expect(r).toMatchObject({ kind: 'event', newMatch: true });
    expect(store.matchId).toBe(2);
    expect(store.hud).toBeNull();
    expect(store.feed).toHaveLength(1);
  });
});

describe('HUD 仓库：局号倒退（引擎被重建）时重新对齐', () => {
  it('小局号 + 比赛刚开始的状态包：立刻认作新会话', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 5, timeSec: 300 }), 0);
    applyMessage(store, kill(5, '赛琳'), 1);
    const r = applyMessage(store, makeState({ matchId: 1, timeSec: 0.05 }), 2);
    expect(r).toMatchObject({ kind: 'state', newMatch: true });
    expect(store.matchId).toBe(1);
    expect(store.feed).toHaveLength(0);
    // 之后这个局号的消息正常收
    expect(applyMessage(store, kill(1, '艾薇拉'), 3)).toMatchObject({ kind: 'event', newMatch: false });
    expect(applyMessage(store, makeState({ matchId: 1, timeSec: 20 }), 4)).toMatchObject({ kind: 'state', newMatch: false });
  });
  it(`小局号的状态包连续来 ${RESYNC_STALE_STATES} 条：认作新会话（比赛已经进行到中途也能接上）`, () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 5, timeSec: 300 }), 0);
    for (let i = 1; i < RESYNC_STALE_STATES; i++) {
      expect(applyMessage(store, makeState({ matchId: 2, timeSec: 100 + i }), i)).toEqual({ kind: 'stale' });
      expect(applyMessage(store, kill(2, '赛琳'), i)).toEqual({ kind: 'stale' });
    }
    expect(store.matchId).toBe(5);
    const r = applyMessage(store, makeState({ matchId: 2, timeSec: 120 }), 99);
    expect(r).toMatchObject({ kind: 'state', newMatch: true });
    expect(store.matchId).toBe(2);
    expect(store.hud?.timeSec).toBe(120);
  });
  it('零星几条残留不会触发：中间来了当前局的消息就重新计数', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 5, timeSec: 300 }), 0);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < RESYNC_STALE_STATES - 1; i++) {
        expect(applyMessage(store, makeState({ matchId: 4, timeSec: 600 }), i)).toEqual({ kind: 'stale' });
      }
      applyMessage(store, makeState({ matchId: 5, timeSec: 301 + round }), 50);
    }
    expect(store.matchId).toBe(5);
    expect(store.hud?.timeSec).toBe(303);
  });
  it('局号没变但比赛时间倒退：认作新会话；正常的小抖动不算', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 1, timeSec: 300, self: { power: 900 } }), 0);
    applyMessage(store, kill(1, '赛琳'), 1);
    expect(applyMessage(store, makeState({ matchId: 1, timeSec: 299.9 }), 2)).toMatchObject({ newMatch: false });
    expect(store.feed).toHaveLength(1);
    const r = applyMessage(store, makeState({ matchId: 1, timeSec: 0.1, self: { power: 300 } }), 3);
    expect(r).toMatchObject({ kind: 'state', newMatch: true });
    expect(store.feed).toHaveLength(0);
  });
});

describe('HUD 仓库：播报', () => {
  it(`击杀播报最多 ${FEED_MAX} 条，留最新的；和自己有关的带标记`, () => {
    const store = createHudStore();
    for (let i = 0; i < 7; i++) applyMessage(store, kill(1, `敌${i}`, i === 6), i);
    expect(store.feed).toHaveLength(FEED_MAX);
    expect(store.feed[0]!.text).toBe('布兰德 击败了 敌2');
    expect(store.feed.at(-1)).toMatchObject({ text: '布兰德 击败了 敌6', self: true });
    expect(new Set(store.feed.map((e) => e.id)).size).toBe(FEED_MAX);
  });
  it(`装备提示最多 ${TOAST_MAX} 条，带品质颜色`, () => {
    const store = createHudStore();
    for (let i = 0; i < 5; i++) applyMessage(store, loot(1), i);
    expect(store.toasts).toHaveLength(TOAST_MAX);
    expect(store.toasts[0]).toMatchObject({ text: '换上 霜银 · 武器', color: '#3d8bff', equipped: true, rainbow: false, auto: null });
  });
  it('换上的装备战力没涨：普通提示（不高亮）；烬冠档高亮时带彩色标记', () => {
    const store = createHudStore();
    applyMessage(store, loot(1, { powerAfter: 260 }), 0);
    expect(store.toasts[0]).toMatchObject({ text: '换上 霜银 · 武器（战力 -40）', equipped: false, rainbow: false });
    applyMessage(store, loot(1, { rarity: 7 }), 0);
    expect(store.toasts[1]).toMatchObject({ text: '换上 烬冠 · 武器', equipped: true, rainbow: true });
  });
  it('手动分解不出提示；自动分解出一条低调的，连着来的并进同一条', () => {
    const store = createHudStore();
    applyMessage(store, dismantle(false, 42), 0);
    expect(store.toasts).toHaveLength(0);
    applyMessage(store, dismantle(true, 10), 100);
    applyMessage(store, dismantle(true, 16), 200);
    applyMessage(store, dismantle(true, 16), 300);
    expect(store.toasts).toHaveLength(1);
    expect(store.toasts[0]).toMatchObject({ text: '自动分解 ×3，余烬 +42', equipped: false, auto: { count: 3, exp: 42 }, bornMs: 300 });
    // 上一条快消失了：另起一条
    applyMessage(store, dismantle(true, 10), 300 + TOAST_TTL_MS);
    expect(store.toasts.at(-1)).toMatchObject({ text: '自动分解 ×1，余烬 +10' });
  });
  it('拾取被打断给小提示，正常关窗不提示；稀有掉落高亮', () => {
    const store = createHudStore();
    const close = (reason: string) => ({ type: 'br-event', matchId: 1, kind: 'loot-close', reason }) as HudEvent;
    applyMessage(store, close('done'), 0);
    applyMessage(store, close('dead'), 0);
    expect(store.toasts).toHaveLength(0);
    applyMessage(store, close('moved'), 0);
    expect(store.toasts[0]).toMatchObject({ text: '移动了，拾取已中断', equipped: false });
    applyMessage(store, { type: 'br-event', matchId: 1, kind: 'rare-drop', slot: 'armor', rarity: 6, sx: 0.5, sy: 0.5 }, 0);
    expect(store.toasts[1]).toMatchObject({ text: '稀有掉落！星陨 · 铠甲', color: '#35e0e0', equipped: true });
  });
  it('过期后移除；过期前 1 秒开始变淡', () => {
    const store = createHudStore();
    applyMessage(store, kill(1, '赛琳'), 1000);
    applyMessage(store, loot(1), 1000);
    expect(expireEntries(store, 1000 + TOAST_TTL_MS - 1)).toBe(false);
    expect(expireEntries(store, 1000 + TOAST_TTL_MS)).toBe(true);
    expect(store.toasts).toHaveLength(0);
    expect(store.feed).toHaveLength(1);
    expect(isFading(1000, FEED_TTL_MS, 1000 + FEED_TTL_MS - 1001)).toBe(false);
    expect(isFading(1000, FEED_TTL_MS, 1000 + FEED_TTL_MS - 1000)).toBe(true);
    expect(expireEntries(store, 1000 + FEED_TTL_MS)).toBe(true);
    expect(store.feed).toHaveLength(0);
  });
  it('其他事件（伤害 / 缩圈 / 技能）原样交给界面，不进列表', () => {
    const store = createHudStore();
    const event: HudEvent = { type: 'br-event', matchId: 1, kind: 'damage', amount: 55, dealtBySelf: true, sx: 0.5, sy: 0.5, skill: false,
      crit: false, dodged: false, combo: false, counter: false, stun: false, heal: 0 };
    expect(applyMessage(store, event, 0)).toMatchObject({ kind: 'event', event });
    expect(store.feed).toHaveLength(0);
  });
});

describe('HUD 仓库：战力上涨', () => {
  it('同一局里战力涨了才记一次闪光，并记下涨了多少', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ self: { power: 300 } }), 0);
    expect(store.powerPulse).toBe(0);
    applyMessage(store, makeState({ self: { power: 300 } }), 1);
    expect(store.powerPulse).toBe(0);
    applyMessage(store, makeState({ self: { power: 390 } }), 2);
    expect(store.powerPulse).toBe(1);
    expect(store.powerGain).toBe(90);
    // 掉战力（理论上不会）不闪
    applyMessage(store, makeState({ self: { power: 350 } }), 3);
    expect(store.powerPulse).toBe(1);
  });
  it('新一局的第一帧不算上涨', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ matchId: 1, self: { power: 300 } }), 0);
    applyMessage(store, makeState({ matchId: 2, self: { power: 900 } }), 1);
    expect(store.powerPulse).toBe(0);
  });
});

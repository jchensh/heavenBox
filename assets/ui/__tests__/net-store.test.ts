/**
 * HUD 仓库在局域网对战里怎么认“新的一局”：不看比赛时间倒退，只看房间走到哪一段（还没开打 / 开打以后）。
 * 单机的那几条自救规则不变（hud-store.test.ts 守着）。
 */
import { describe, expect, it } from 'vitest';
import type { HudNet, HudState } from '../../shared/royale-protocol.ts';
import { applyMessage, createHudStore, netStageOf, type HudStore } from '../hud-store.ts';
import { makeState } from './fixtures.ts';

const net = (phase: HudNet['phase']): HudNet => ({ phase, host: false, waiting: false, players: [], notice: '', pingMs: -1 });
const state = (phase: HudNet['phase'] | null, timeSec: number, matchId = 1): HudState =>
  makeState({ matchId, timeSec, ...(phase === null ? {} : { net: net(phase) }) } as never);
/** 依次喂进去，返回每一包是不是被当成了新的一局。 */
const feed = (store: HudStore, list: HudState[]) => list.map((s) => {
  const r = applyMessage(store, s, 0);
  return r.kind === 'stale' ? 'stale' : r.newMatch;
});

describe('房间走到哪一段', () => {
  it('进房间 / 选职业 / 进不去 = 还没开打；对局中 / 打完等房主 = 开打以后；掉线沿用之前那一段', () => {
    expect((['connecting', 'lobby', 'refused'] as const).map((p) => netStageOf(p, null))).toEqual(['pre', 'pre', 'pre']);
    expect((['playing', 'ended'] as const).map((p) => netStageOf(p, 'pre'))).toEqual(['match', 'match']);
    expect([netStageOf('lost', 'match'), netStageOf('lost', 'pre'), netStageOf('lost', null)]).toEqual(['match', 'pre', 'pre']);
  });
  it('进过对局以后又报“正在进房间”（重连时这么报的）：和掉线一样沿用之前那一段', () => {
    expect([netStageOf('connecting', 'match'), netStageOf('connecting', 'pre'), netStageOf('connecting', null)]).toEqual(['match', 'pre', 'pre']);
    // 选职业和进不去不沿用：到了这两步就一定是还没开打。
    expect([netStageOf('lobby', 'match'), netStageOf('refused', 'match')]).toEqual(['pre', 'pre']);
  });
});

describe('对战：什么算新的一局', () => {
  it('选职业 → 开打 → 打完 → 回到选职业 → 再开打：每换一段算一次，段里面不算（局号一直没变）', () => {
    const store = createHudStore();
    expect(feed(store, [
      state('connecting', 0), state('lobby', 0), state('lobby', 0),
      state('playing', 0.1), state('playing', 30), state('ended', 600), state('ended', 600),
      state('lobby', 0), state('lobby', 0),
      state('playing', 0.1), state('playing', 5),
    ])).toEqual([true, false, false, true, false, false, false, true, false, true, false]);
    expect(store.netStage).toBe('match');
  });
  it('比赛时间倒退不算新的一局：选职业时来回跳、掉线时归零又接上，都不算', () => {
    const store = createHudStore();
    expect(feed(store, [state('lobby', 40), state('lobby', 0), state('lobby', 12), state('lobby', 0)])).toEqual([true, false, false, false]);
    expect(feed(store, [state('playing', 300), state('lost', 0), state('lost', 0), state('playing', 301), state('playing', 200)])).toEqual([true, false, false, false, false]);
    // 段里的播报还在（没被清掉）。
    applyMessage(store, { type: 'br-event', matchId: 1, kind: 'kill', killer: 'a', victim: 'b', byCircle: false, byMonster: false, selfInvolved: false, aliveLeft: 3 }, 0);
    feed(store, [state('lost', 0), state('playing', 202)]);
    expect(store.feed).toHaveLength(1);
  });
  it('掉线不换段：在房间里掉线再回来不算；对局里掉线、回来时已经打完也不算', () => {
    const lobby = createHudStore();
    expect(feed(lobby, [state('lobby', 0), state('lost', 0), state('lobby', 0)])).toEqual([true, false, false]);
    const match = createHudStore();
    expect(feed(match, [state('playing', 50), state('lost', 50), state('ended', 400)])).toEqual([true, false, false]);
    // 掉线期间上一局打完、房主已经开了下一局：回来时在选职业，算新的一局。
    expect(feed(match, [state('lost', 400), state('lobby', 0)])).toEqual([false, true]);
  });
  it('对局里重连时报 connecting：不换段，连回来不算新的一局；回来时已经在选职业才算', () => {
    const store = createHudStore();
    expect(feed(store, [state('lobby', 0), state('playing', 300), state('lost', 0), state('connecting', 0), state('playing', 301)])).toEqual([true, true, false, false, false]);
    expect(feed(store, [state('connecting', 0), state('ended', 600), state('connecting', 0), state('lobby', 0)])).toEqual([false, false, false, true]);
  });
  it('对局里有一包没带 net：沿用之前那一段，不换段、不看时间倒退，也不把段忘掉', () => {
    const store = createHudStore();
    expect(feed(store, [state('playing', 300), state(null, 300.1), state(null, 0), state('playing', 301)])).toEqual([true, false, false, false]);
    expect(store.netStage).toBe('match');
    // 没带 net 的那几包过后回到选职业：照样认得出是新的一段。
    expect(feed(store, [state(null, 301), state('lobby', 301)])).toEqual([false, true]);
  });
  it('局号变大照旧算新的一局；过期的小局号照旧丢掉', () => {
    const store = createHudStore();
    expect(feed(store, [state('lobby', 0, 3), state('lobby', 0, 4), state('playing', 1, 4), state('playing', 2, 5)])).toEqual([true, true, true, true]);
    expect(feed(store, [state('playing', 500, 2)])).toEqual(['stale']);
    expect(store.matchId).toBe(5);
  });
  it('引擎先发了几包单机的占位状态，房间状态后到：接上去不算新的一局；之后照房间的规矩走', () => {
    const store = createHudStore();
    expect(feed(store, [state(null, 0), state(null, 0), state('connecting', 0), state('lobby', 0), state('playing', 0.1)])).toEqual([true, false, false, false, true]);
  });
});

describe('单机：自救规则不变', () => {
  it('不带 net 的状态包：局号没变但时间倒退，仍然认作新会话；仓库不记段', () => {
    const store = createHudStore();
    expect(feed(store, [state(null, 300), state(null, 299.9), state(null, 0.1)])).toEqual([true, false, true]);
    expect(store.netStage).toBeNull();
  });
});

/**
 * 引擎 → HUD 的整包状态里的房间（HudState.net）：给了就原样带上，不给（单机）包里就没有这个字段，别的字段一个不变。
 */
import { describe, expect, it } from 'vitest';
import { createMatch } from '../../sim/index.ts';
import { HUD_NET_PHASES, type HudNet } from '../../shared/royale-protocol.ts';
import { buildHudState } from '../hud-bridge.ts';

const net: HudNet = {
  phase: 'lobby', host: true, waiting: false, notice: '', pingMs: 23,
  players: [
    { name: '阿青', classId: 'gale', ready: true, connected: true, host: true, self: true },
    { name: '布兰德', classId: null, ready: false, connected: false, host: false, self: false },
  ],
};

describe('HudState.net', () => {
  it('单机不给：包里没有 net 这个键，和以前的包逐字段相同', () => {
    const state = createMatch({ seed: 11 });
    const plain = buildHudState(state, 1, 0, []);
    expect('net' in plain).toBe(false);
    expect(buildHudState(state, 1, 0, [], () => [], undefined, undefined)).toEqual(plain);
    const picking = buildHudState(state, 1, 0, [], () => [], { chosen: null });
    expect('net' in picking).toBe(false);
  });
  it('给了：原样放在 net 上（同一个对象，不拷贝、不改），其余字段和不给时一样', () => {
    const state = createMatch({ seed: 11 });
    const plain = buildHudState(state, 1, 0, []);
    const hud = buildHudState(state, 1, 0, [], () => [], undefined, net);
    expect(hud.net).toBe(net);
    const { net: _net, ...rest } = hud;
    expect(rest).toEqual(plain);
  });
  it('和选职业一起给：两样都带（选职业界面同时是房间）', () => {
    const state = createMatch({ seed: 11 });
    const hud = buildHudState(state, 1, 0, [], () => [], { chosen: 'gale' }, net);
    expect(hud.classSelect).toEqual({ chosen: 'gale' });
    expect(hud.net).toBe(net);
    expect(Object.keys(hud).indexOf('net')).toBe(Object.keys(hud).indexOf('classSelect') + 1);
  });
  it('六个阶段的名字和协议里写的一致', () => {
    expect([...HUD_NET_PHASES]).toEqual(['connecting', 'lobby', 'playing', 'ended', 'lost', 'refused']);
  });
});

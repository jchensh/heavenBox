/**
 * “自己是几号”（self-id.ts）：联机时第 k 台电脑上的自己是 k 号，不再永远是 0 号。
 * 这里用 4 个真人的对局、把自己设成 3 号，核对不碰引擎的那几块：HUD 的整包状态和播报、镜头跟谁、谁放大提亮、打击感和“一刀秒”的计数；
 * 再核对改回 0 号以后和从来没改过一模一样。带模型和背饰的那一半在 self-id-session.test.ts。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { HudEvent, HudLabel } from '../../shared/royale-protocol.ts';
import { createMatch } from '../../sim/match.ts';
import type { LootReach, MatchState, SimEvent } from '../../sim/types.ts';
import { HitCounter } from '../hit-counter.ts';
import { bossKillEvent, buildHudState, buildLabels, selfLootEvent, toHudEvent } from '../hud-bridge.ts';
import { selfClassEvent } from '../hud-class.ts';
import { buildLootLabels } from '../hud-loot.ts';
import { IMPACT, Impacts } from '../impact.ts';
import { MatchDriver } from '../match-driver.ts';
import { buildProbeItems } from '../probe-report.ts';
import { chooseCameraTarget, createCameraRig, SPECTATE_DELAY_TICKS } from '../royale-camera.ts';
import type { Projector } from '../screen-projection.ts';
import { selfId, setSelfId } from '../self-id.ts';
import { bodyScale, SELF_LOOK, standsOut } from '../self-look.ts';
import { attackEvent, placeLoot } from './loot-fixtures.ts';

afterEach(() => setSelfId(0));

const ME = 3;
/** 4 个真人（0～3 号）+ 4 个 AI。 */
const match = (): MatchState => createMatch({ seed: 20261231, humanCount: 4 });
const project: Projector = () => ({ sx: 0.5, sy: 0.5, dist: 10, front: true, onScreen: true });
const flat = (): number => 0;
const hud = (event: SimEvent, state: MatchState): HudEvent | null => toHudEvent(event, state, 1, project, flat);
/** 小地图上“别的玩家”那一串数里每个人的 [x, z, 战力]。 */
const dot = (state: MatchState, id: number): number[] => {
  const f = state.fighters[id]!;
  return [Math.round(f.x * 10) / 10, Math.round(f.z * 10) / 10, f.power];
};
const others = (state: MatchState, me: number): number[] => state.fighters.filter((f) => f.id !== me).flatMap((f) => dot(state, f.id));

describe('编号本身', () => {
  it('默认 0 号；只收 0～7 的整数，别的直接报错、原来的不变', () => {
    expect(selfId()).toBe(0);
    setSelfId(7);
    expect(selfId()).toBe(7);
    for (const bad of [-1, 8, 1.5, Number.NaN, Infinity, '3' as unknown as number]) expect(() => setSelfId(bad)).toThrow();
    expect(selfId()).toBe(7);
    setSelfId(0);
    expect(selfId()).toBe(0);
  });

  it('一个进程只有一个自己：给“第二个客户端”设成 1 号，“第一个客户端”再算同一份状态，看到的也变成 1 号', () => {
    // 这是现在的限制，不是想要的功能（见 self-id.ts 文件头）：同一个进程里没法同时有 0 号和 1 号两个客户端。
    // 哪天把这个号改成每个根插件各拿各的，这一条会红，那时把它改成“两个客户端各看各的”。
    const state = createMatch({ seed: 20261231, humanCount: 2 });
    const first = (): string => buildHudState(state, 1, 0, []).self.name;
    setSelfId(0);
    expect(first()).toBe(state.fighters[0]!.name);
    // 第二个客户端设自己的号……
    setSelfId(1);
    // ……第一个客户端什么都没做，它的 HUD、镜头、提亮却都跟着换了人。
    expect(first()).toBe(state.fighters[1]!.name);
    expect(createCameraRig().targetId).toBe(1);
    expect([standsOut(0), standsOut(1)]).toEqual([false, true]);
  });
});

describe('自己是 3 号：HUD 的整包状态', () => {
  it('self 是 3 号；小地图把 0 号算成别的玩家，3 号不在里面', () => {
    const state = match();
    Object.assign(state.fighters[ME]!, { hp: 77, kills: 2 });
    setSelfId(ME);
    const packet = buildHudState(state, 1, 0, []);
    expect([packet.self.name, packet.self.hp, packet.self.kills]).toEqual([state.fighters[ME]!.name, 77, 2]);
    expect([packet.self.x, packet.self.z]).toEqual(dot(state, ME).slice(0, 2));
    expect(packet.minimap.fighters).toEqual(others(state, ME));
    expect(packet.minimap.fighters.slice(0, 3)).toEqual(dot(state, 0));
    expect(packet.minimap.fighters).toHaveLength(7 * 3);
  });

  it('结算认 3 号：3 号赢了才算赢；0 号赢了，3 号看到的是输', () => {
    const state = match();
    setSelfId(ME);
    state.phase = 'finished';
    state.winnerId = ME;
    expect(buildHudState(state, 1, 0, []).result).toMatchObject({ won: true, rank: 1 });
    state.winnerId = 0;
    expect(buildHudState(state, 1, 0, []).result).toMatchObject({ won: false, winnerName: state.fighters[0]!.name });
  });

  it('头顶标签：镜头跟着 3 号时不给他画，0 号照画；“正在打的那只”看的是 3 号的目标', () => {
    const state = match();
    setSelfId(ME);
    const fighters = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, model: { height: 1.8 } }));
    const monsters = state.monsters.map((m) => ({ x: m.x, y: 0, z: m.z, model: { height: 1 } }));
    Object.assign(state.fighters[ME]!, { targetKind: 'monster', targetId: 5 });
    Object.assign(state.fighters[0]!, { targetKind: 'monster', targetId: 6 });
    const labels = buildLabels(state, { fighters, monsters }, project, ME, 1e6);
    const is = (kind: HudLabel['kind'], id: number) => (l: HudLabel) => l.kind === kind && l.id === id;
    expect([labels.some(is('fighter', ME)), labels.some(is('fighter', 0))]).toEqual([false, true]);
    expect(labels.filter((l) => l.targeted).map((l) => [l.kind, l.id])).toEqual([['monster', 5]]);
  });

  it('掉落物的小标签按 3 号的位置筛；3 号倒下就不发（0 号活着也没用）', () => {
    const state = match(), me = state.fighters[ME]!;
    setSelfId(ME);
    // 只有 3 号脚边有一件，0 号那边什么都没有。
    for (const l of state.loot) l.alive = false;
    const near = placeLoot(state, me.x + 1, me.z, 'weapon', 1);
    const reach: LootReach = { nearest: null, count: 0, bestRarity: -1 };
    expect(buildLootLabels(state, reach, project, flat).map((l) => [l.kind, l.id])).toEqual([['loot', near.id]]);
    me.alive = false;
    expect(buildLootLabels(state, reach, project, flat)).toEqual([]);
  });
});

describe('自己是 3 号：播报', () => {
  it('伤害数字：3 号打出去的标成“自己打的”，0 号打别人的不发，0 号打 3 号的是“自己挨的”', () => {
    const state = match();
    setSelfId(ME);
    expect(hud(attackEvent({ attackerId: ME }), state)).toMatchObject({ kind: 'damage', dealtBySelf: true });
    expect(hud(attackEvent({ attackerId: 0 }), state)).toBeNull();
    expect(hud(attackEvent({ attackerId: 0, targetKind: 'fighter', targetId: 1 }), state)).toBeNull();
    expect(hud(attackEvent({ attackerId: 0, targetKind: 'fighter', targetId: ME }), state)).toMatchObject({ kind: 'damage', dealtBySelf: false });
  });

  it('挨打的数字从放大后的头顶冒：打在 3 号身上按 1.4 倍身高，打在 0 号身上不放大', () => {
    const state = match();
    setSelfId(ME);
    const heights: number[] = [];
    const tall: Projector = (_x, y) => (heights.push(y), { sx: 0.5, sy: 0.5, dist: 10, front: true, onScreen: true });
    toHudEvent(attackEvent({ attackerId: 0, targetKind: 'fighter', targetId: ME }), state, 1, tall, flat);
    toHudEvent(attackEvent({ attackerId: ME, targetKind: 'fighter', targetId: 0 }), state, 1, tall, flat);
    expect(heights).toEqual([1.8 * SELF_LOOK.scale, 1.8]);
  });

  it('击杀播报、杀怪、首领：和 3 号有关才算“有自己”', () => {
    const state = match();
    setSelfId(ME);
    const death = (fighterId: number, killerId: number): SimEvent => ({ type: 'fighter-death', fighterId, killerKind: 'fighter', killerId, killerName: state.fighters[killerId]!.name, rank: 5, x: 0, z: 0, bagId: -1 });
    expect(hud(death(1, ME), state)).toMatchObject({ kind: 'kill', selfInvolved: true });
    expect(hud(death(ME, 1), state)).toMatchObject({ kind: 'kill', selfInvolved: true });
    expect(hud(death(1, 0), state)).toMatchObject({ kind: 'kill', selfInvolved: false });
    const kill = (killerFighterId: number): SimEvent => ({ type: 'monster-death', monsterId: 2, tier: 1, killerFighterId, x: 0, z: 0 });
    expect(hud(kill(ME), state)).toMatchObject({ kind: 'monster-kill' });
    expect(hud(kill(0), state)).toBeNull();
    const boss = state.monsters.at(-1)!;
    const bossKill = (killerFighterId: number): SimEvent => ({ type: 'monster-death', monsterId: boss.id, tier: boss.tier, killerFighterId, x: 0, z: 0 });
    expect(bossKillEvent(bossKill(ME), state, 1)).toMatchObject({ kind: 'boss-kill', selfInvolved: true });
    expect(bossKillEvent(bossKill(0), state, 1)).toMatchObject({ selfInvolved: false });
  });

  it('冲刺的声音、要不要立刻补发一包状态：只认 3 号', () => {
    const state = match();
    setSelfId(ME);
    expect(hud({ type: 'dash', fighterId: ME, x: 0, z: 0 }, state)).toMatchObject({ kind: 'skill', skill: 0 });
    expect(hud({ type: 'dash', fighterId: 0, x: 0, z: 0 }, state)).toBeNull();
    const close = (fighterId: number): SimEvent => ({ type: 'loot-close', fighterId, reason: 'moved' } as SimEvent);
    expect([selfLootEvent(close(ME)), selfLootEvent(close(0))]).toEqual([true, false]);
    expect([selfClassEvent({ type: 'ult-ready', fighterId: ME }), selfClassEvent({ type: 'ult-ready', fighterId: 0 })]).toEqual([true, false]);
  });

  it('王冠决战：对手是“和 3 号决战的那个人”', () => {
    const state = match();
    setSelfId(ME);
    const event: SimEvent = { type: 'showdown', stage: 'warning', fighterIds: [0, ME], radius: 60, toRadius: 20, seconds: 10 };
    expect(hud(event, state)).toMatchObject({ kind: 'showdown', opponent: state.fighters[0]!.name });
    expect(hud({ ...event, fighterIds: [0, 1] }, state)).toMatchObject({ kind: 'showdown', opponent: '' });
  });
});

describe('自己是 3 号：镜头、显眼、打击感', () => {
  it('镜头：3 号活着就跟 3 号（0 号死活都不管）；3 号倒下先看完倒地，再跟打倒他的人', () => {
    const state = match(), me = state.fighters[ME]!;
    setSelfId(ME);
    expect(createCameraRig().targetId).toBe(ME);
    expect([chooseCameraTarget(state, ME), chooseCameraTarget(state, 0)]).toEqual([ME, ME]);
    state.fighters[0]!.alive = false;
    state.fighters[0]!.deathTick = 0;
    state.tick = 600;
    expect(chooseCameraTarget(state, ME)).toBe(ME);
    Object.assign(me, { alive: false, deathTick: state.tick, killedBy: state.fighters[5]!.name });
    expect(chooseCameraTarget(state, ME)).toBe(ME);
    state.tick += SPECTATE_DELAY_TICKS;
    expect(chooseCameraTarget(state, ME)).toBe(5);
  });

  it('放大 1.4 倍和提亮给 3 号，0 号和别人一样', () => {
    setSelfId(ME);
    expect([bodyScale(ME), bodyScale(0), bodyScale(7)]).toEqual([SELF_LOOK.scale, 1, 1]);
    expect([standsOut(ME), standsOut(0)]).toEqual([true, false]);
  });

  it('量画面的报告里，“自己”那一项是 3 号', () => {
    const state = match();
    setSelfId(ME);
    const fighters = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, model: { height: 1.8 } }));
    const items = buildProbeItems(state, { fighters, monsters: [] }, { project, groundAt: flat, ringAt: () => 0, focusX: 0, focusZ: 0, range: 1e6, bodyScale } as never);
    expect(items.filter((i) => i.kind === 'self').map((i) => i.id)).toEqual([ME]);
    expect(items.some((i) => i.kind === 'fighter' && i.id === 0)).toBe(true);
  });

  it('“一刀秒”只数 3 号砍的；打击感只认 3 号：他暴击才顿，0 号暴击别人不顿', () => {
    const state = match();
    setSelfId(ME);
    const hits = new HitCounter();
    hits.record(attackEvent({ attackerId: ME, targetId: 9 }));
    hits.record(attackEvent({ attackerId: 0, targetId: 9 }));
    expect(hits.count(9)).toBe(1);
    const held: [string, number][] = [];
    let shakes = 0;
    const impacts = new Impacts({ hold: (kind, id) => void held.push([kind, id]), shake: () => void (shakes += 1), punch: () => {}, pulse: () => {} });
    impacts.onEvent(attackEvent({ attackerId: 0, crit: true }), 1, state);
    expect([held, shakes]).toEqual([[], 0]);
    impacts.onEvent(attackEvent({ attackerId: ME, crit: true, targetId: 4 }), 1, state);
    expect([held, shakes]).toEqual([[['fighter', ME], ['monster', 4]], 1]);
    // 3 号打死一只怪：停的是 3 号和那只怪。
    held.length = 0;
    impacts.onEvent({ type: 'monster-death', monsterId: 4, tier: 1, killerFighterId: ME, x: 0, z: 0 }, 2, state);
    expect(held).toEqual([['fighter', ME], ['monster', 4]]);
    expect(IMPACT.hold.kill).toBeGreaterThan(0);
  });

  it('能不能重开看 3 号：0 号倒了、3 号还活着，不能', () => {
    const driver = new MatchDriver(() => 5);
    driver.state.fighters[0]!.alive = false;
    expect(driver.canRestart()).toBe(true);
    setSelfId(ME);
    expect(driver.canRestart()).toBe(false);
    driver.state.fighters[ME]!.alive = false;
    expect(driver.canRestart()).toBe(true);
  });
});

describe('改回 0 号：和从来没改过一样', () => {
  it('整包状态、播报、镜头、显眼逐项相同', () => {
    const state = match();
    const snapshot = () => ({
      packet: buildHudState(state, 1, 0, []),
      dealt: [hud(attackEvent({ attackerId: 0 }), state), hud(attackEvent({ attackerId: ME }), state)],
      camera: [createCameraRig().targetId, chooseCameraTarget(state, 0)],
      look: [0, 1, ME].map((id) => [bodyScale(id), standsOut(id)]),
    });
    const before = snapshot();
    expect(before.packet.self.name).toBe(state.fighters[0]!.name);
    expect(before.packet.minimap.fighters).toEqual(others(state, 0));
    expect(before.dealt).toEqual([expect.objectContaining({ dealtBySelf: true }), null]);
    expect(before.camera).toEqual([0, 0]);
    expect(before.look).toEqual([[SELF_LOOK.scale, true], [1, false], [1, false]]);
    setSelfId(ME);
    expect(snapshot()).not.toEqual(before);
    setSelfId(0);
    expect(snapshot()).toEqual(before);
  });
});

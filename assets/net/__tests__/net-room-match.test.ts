/**
 * 房间：对局是怎么走的——每一步的先后、操作队列、看表补步、掉线接管和连回来、发送失败、规则出错、结束后的那 3 秒。
 * 进门、选职业、打完再来在 net-room-lobby.test.ts；八个人打完一整局在 net-room-full.test.ts。
 */
import { describe, expect, it } from 'vitest';
import type { MatchState } from '../../sim/types.ts';
import { REFUSE } from '../net-protocol.ts';
import { ROOM_CLOSE, ROOM_NOTICE } from '../net-room.ts';
import { rngVeilKeyFromText, rngVeilMask } from '../net-rng-veil.ts';
import { type FakeClient, type Harness, type SpySim, STEP_MS, createHarness, quickSim, spySim, startWith } from './net-room-harness.ts';

const NAMES = ['甲', '乙', '丙', '丁'];

interface Setup {
  h: Harness;
  sim: SpySim;
  state: MatchState;
  a: FakeClient;
  b: FakeClient;
  clients: FakeClient[];
}

function setup(humans = 2, inner = quickSim(1_000_000), tunables = {}): Setup {
  const sim = spySim(inner);
  const h = createHarness({ sim, tunables });
  h.track = true;
  const clients = startWith(h, NAMES.slice(0, humans));
  return { h, sim, state: sim.state!, a: clients[0]!, b: clients[1]!, clients };
}

/** 录像里解析好的每一行（开头那一行除外）。 */
const logLines = (h: Harness, index = h.logs.length - 1): unknown[] => h.logs[index]!.slice(1).map((line) => JSON.parse(line) as unknown);
const botLines = (h: Harness) => logLines(h).filter((l) => (l as { k?: string }).k === 'bot');

describe('一步里的先后', () => {
  it('每一步：先搅随机数、再走规则——第一步也搅', () => {
    const { h, sim, state } = setup();
    const key = rngVeilKeyFromText(h.header().key)!;
    let after = state.rngState;
    for (let i = 0; i < 40; i++) {
      const tick = state.tick;
      h.steps(1);
      expect(sim.fedTick[i]).toBe(tick);
      expect(sim.rngBefore[i]).toBe((after ^ rngVeilMask(key, tick)) >>> 0);
      expect(sim.rngBefore[i]).not.toBe(after);
      after = state.rngState;
    }
  });

  it('每走一步，每个有座位且连着的人收到一条 tick，步数一步一加；复制品跟得上', () => {
    const { h, a, b, state } = setup();
    for (let i = 1; i <= 30; i++) {
      h.steps(1, () => {
        a.input({ moveX: 1, moveZ: 0 });
        b.input({ moveX: 0, moveZ: i % 2 === 0 ? 1 : -1 });
      });
      for (const c of [a, b]) {
        expect(c.ticks).toBe(i);
        expect(c.lastTick).toBe(i);
        expect(c.replica!.tick).toBe(i);
      }
    }
    expect(a.problems).toEqual([]);
    expect(b.problems).toEqual([]);
    // 自己的位置是原样发的；别人在近处，位置到 0.1 米。
    expect(a.replica!.fighters[0]!.x).toBe(state.fighters[0]!.x);
    expect(b.replica!.fighters[1]!.z).toBe(state.fighters[1]!.z);
    expect(state.fighters[0]!.moveSpeed).toBeGreaterThan(0);
  });

  it('每条连接只能操作自己的座位', () => {
    const { h, sim, a, b } = setup();
    a.send({ t: 'in', seq: 1, seat: 1, input: { moveX: 1, moveZ: 0, dash: true }, lootUid: 0 });
    h.steps(1);
    expect(sim.fed[0]![0]).toMatchObject({ moveX: 1, dash: true });
    expect(sim.fed[0]![1]).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(b.ack).toBe(0);
  });
});

describe('操作队列', () => {
  it('还一条都没收到：站着不动；ack 是 0', () => {
    const { h, sim, a } = setup();
    h.steps(2);
    expect(sim.fed[1]![0]).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(a.ack).toBe(0);
  });

  it('一步里到了两条：一步用一条，按到的先后——按键不会丢，下一步也有得用；再下一步空了就沿用方向、按键全松开', () => {
    const { h, sim, a } = setup();
    a.input({ moveX: 1, moveZ: 0, dash: true });
    a.input({ moveX: 0, moveZ: 1, whirlwind: true });
    h.steps(1);
    expect(sim.fed[0]![0]).toMatchObject({ moveX: 1, moveZ: 0, dash: true, whirlwind: false });
    expect(a.ack).toBe(1);
    h.steps(1);
    expect(sim.fed[1]![0]).toMatchObject({ moveX: 0, moveZ: 1, dash: false, whirlwind: true });
    expect(a.ack).toBe(2);
    h.steps(1);
    expect(sim.fed[2]![0]).toEqual({ moveX: 0, moveZ: 1, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(a.ack).toBe(2);
    h.steps(1);
    expect(sim.fed[3]![0]).toEqual(sim.fed[2]![0]);
  });

  it('只有方向的操作不排队：几条一起到，这一步用最新的那条，旧的跳过——不会压着越积越晚', () => {
    const { h, sim, a } = setup();
    // 网络卡了一下，三条一起到。
    for (let seq = 1; seq <= 3; seq++) a.input({ moveX: seq / 10, moveZ: 0 });
    h.steps(1);
    expect(Math.round(sim.fed[0]![0]!.moveX * 10)).toBe(3);
    expect(a.ack).toBe(3);
    // 之后照常一步来一条：来的那条当步就用上（前面没有压着的）。
    for (let seq = 4; seq <= 8; seq++) {
      a.input({ moveX: seq / 10, moveZ: 0 });
      h.steps(1);
      expect(Math.round(sim.fed.at(-1)![0]!.moveX * 10)).toBe(seq);
      expect(a.ack).toBe(seq);
    }
    // 一口气来了 7 条：也是只用最新的。
    for (let seq = 9; seq <= 15; seq++) a.input({ moveX: (seq - 8) / 10, moveZ: 0 });
    h.steps(2);
    expect(sim.fed.slice(-2).map((row) => Math.round(row[0]!.moveX * 10))).toEqual([7, 7]);
    expect(a.ack).toBe(15);
  });

  it('带着按键的不跳也不丢：夹在一堆只有方向的中间，照样一下不少、也不多', () => {
    const { h, sim, a } = setup();
    // 第 1 条带着冲刺，后面 5 条只有方向（队列只留 4 条，丢的是只有方向的）；第 7 条带着 Q，后面又是两条方向。
    a.input({ moveX: 0.1, moveZ: 0, dash: true });
    for (let seq = 2; seq <= 6; seq++) a.input({ moveX: seq / 10, moveZ: 0 });
    h.steps(1);
    a.input({ moveX: 0.7, moveZ: 0, whirlwind: true });
    a.input({ moveX: 0.8, moveZ: 0 });
    a.input({ moveX: 0.9, moveZ: 0 });
    for (let i = 0; i < 3; i++) h.steps(1);
    // 第 1 步：冲刺那条；第 2 步：跳过压着的方向，轮到 Q 那条；第 3 步：最新的方向；第 4 步：空了，沿用方向。
    expect(sim.fed.map((row) => [Math.round(row[0]!.moveX * 10), row[0]!.dash, row[0]!.whirlwind])).toEqual([
      [1, true, false], [7, false, true], [9, false, false], [9, false, false],
    ]);
    expect(a.ack).toBe(9);
  });

  it('带着设置、带着搜刮选择的也不丢', () => {
    const { h, sim, a } = setup();
    a.input({ moveX: 0, moveZ: 0, autoDismantleBelow: 3, autoKeepMain: false });
    a.input({ moveX: 0, moveZ: 0, lootChoice: 'dismantle' }, { lootUid: 9 });
    for (let seq = 3; seq <= 9; seq++) a.input({ moveX: seq / 10, moveZ: 0 });
    for (let i = 0; i < 4; i++) h.steps(1);
    expect(sim.fed[0]![0]).toMatchObject({ autoDismantleBelow: 3, autoKeepMain: false });
    // 没开对比窗口，所以“分解”被核对掉了；但这条操作确实排到了（没被丢）：第二步用的是它的方向 0，不是后面的 0.8。
    expect(sim.fed[1]![0]).toMatchObject({ moveX: 0, lootChoice: 'none' });
    expect(a.ack).toBe(9);
    expect(sim.fed.slice(2, 4).map((row) => Math.round(row[0]!.moveX * 10))).toEqual([9, 9]);
  });

  it('条条都带着按键还超了：把最老那条的按键并进下一条，一步还是只用一条（发得再快也不比别人多按）', () => {
    const { h, sim, a } = setup();
    a.input({ moveX: 0.1, moveZ: 0, dash: true, autoDismantleBelow: 2 });
    a.input({ moveX: 0.2, moveZ: 0, whirlwind: true });
    a.input({ moveX: 0.3, moveZ: 0, interact: true });
    a.input({ moveX: 0.4, moveZ: 0, dash: true });
    a.input({ moveX: 0.5, moveZ: 0, interact: true });
    for (let i = 0; i < 5; i++) h.steps(1);
    const used = sim.fed.map((row) => {
      const input = row[0]!;
      return [Math.round(input.moveX * 10), input.dash, input.whirlwind, input.interact, input.autoDismantleBelow];
    });
    expect(used).toEqual([
      [2, true, true, false, 2],
      [3, false, false, true, undefined],
      [4, true, false, false, undefined],
      [5, false, false, true, undefined],
      [5, false, false, false, undefined],
    ]);
    expect(a.ack).toBe(5);
    // 录像照实记的是并过以后的那一条，重放对得上。
    expect((JSON.parse(h.logs[0]![1]!) as unknown[]).slice(0, 3)).toEqual([0, 0, [Math.fround(0.2), 0, 3, 2]]);
  });

  it('操作照白名单重建：乱七八糟的字段丢掉；没在搜刮时的“替换”不算数', () => {
    const { h, sim, a } = setup();
    a.send({ t: 'in', seq: 1, lootUid: 5, input: { moveX: 9, moveZ: 'x', dash: 'yes', whirlwind: 1, interact: true, lootChoice: 'replace', hp: 9999, isBot: true, autoDismantleBelow: 99 } });
    h.steps(1);
    expect(sim.fed[0]![0]).toEqual({ moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: true, lootChoice: 'none' });
  });

  it('没开打时发来的操作：不理', () => {
    const h = createHarness();
    const a = h.join('甲');
    const before = a.count;
    a.input({ moveX: 1 });
    expect(h.advance(100)).toBe(0);
    expect(a.count).toBe(before);
    expect(a.closed).toBeNull();
  });
});

describe('看表补步', () => {
  it('到点才走：刚开打不走；过了几步的时间就走几步', () => {
    const { h, state } = setup();
    expect(h.advance(0)).toBe(0);
    expect(h.advance(STEP_MS - 0.5)).toBe(0);
    expect(h.advance(0.5)).toBe(1);
    expect(h.advance(STEP_MS * 3)).toBe(3);
    expect(h.advance(1)).toBe(0);
    expect(state.tick).toBe(4);
  });

  it('不整齐的定时器（一会儿 15 毫秒一会儿 31 毫秒）：十秒下来正好 600 步', () => {
    const { h, state } = setup(1);
    let elapsed = 0;
    for (let i = 0; elapsed < 10_000; i++) {
      const gap = Math.min(i % 3 === 0 ? 31.2 : 15.6, 10_000 - elapsed);
      elapsed += gap;
      h.advance(gap);
    }
    expect(state.tick).toBe(600);
  });

  it('睡过头：一次最多补 5 步，剩下的不补，表从现在重新算', () => {
    const { h, state, a } = setup();
    expect(h.advance(1000)).toBe(5);
    expect(state.tick).toBe(5);
    expect(a.ticks).toBe(5);
    expect(h.advance(0)).toBe(0);
    expect(h.advance(STEP_MS - 1)).toBe(0);
    expect(h.advance(1)).toBe(1);
    // 正好欠 5 步不算睡过头。
    expect(h.advance(STEP_MS * 5)).toBe(5);
    expect(h.advance(STEP_MS)).toBe(1);
    expect(state.tick).toBe(12);
  });

  it('表倒着走了：不走，从现在重新算', () => {
    const { h, state } = setup();
    h.steps(3);
    h.time -= 5000;
    expect(h.room.pump()).toBe(0);
    expect(h.advance(STEP_MS)).toBe(1);
    expect(state.tick).toBe(4);
  });
});

describe('掉线：电脑接管；连回来：还给他', () => {
  it('有座位的人断开：当步把他的角色交给电脑，记进录像，room 里标成没连着', () => {
    const { h, sim, state, a, b } = setup();
    const f = state.fighters[1]!;
    const stood = { x: f.x, z: f.z };
    h.steps(30, () => a.input({ moveX: 0, moveZ: 0 }));
    expect(f.isBot).toBe(false);
    b.leave();
    expect(f.isBot).toBe(true);
    expect(botLines(h)).toEqual([{ k: 'bot', tick: 30, seat: 1, on: true }]);
    expect(a.last('notice')).toEqual({ t: 'notice', kind: ROOM_NOTICE.left, text: expect.stringContaining('乙') });
    expect(a.last('room')!.players.map((p) => [p.name, p.connected, p.seat])).toEqual([['甲', true, 0], ['乙', false, 1]]);
    // 没人操作时他一直站在原地；电脑接手以后自己走起来了。
    expect(stood).toEqual({ x: state.fighters[1]!.x, z: state.fighters[1]!.z });
    h.steps(300, () => a.input({ moveX: 0, moveZ: 0 }));
    expect(Math.hypot(f.x - stood.x, f.z - stood.z)).toBeGreaterThan(1);
    expect(sim.fed[29]![1]).toBeDefined();
    expect(sim.fed[30]![1]).toBeUndefined();
    expect(sim.fed[329]![1]).toBeUndefined();
    expect(b.ticks).toBe(30);
    expect(a.ticks).toBe(330);
    expect(a.problems).toEqual([]);
  });

  it('60 秒内带口令连回来：welcome、room、新的 begin；角色还给他，电脑改过的设置也带回来', () => {
    const { h, sim, state, a, b } = setup();
    h.steps(10, () => b.input({ moveX: 0, moveZ: 0, autoDismantleBelow: 3, autoKeepMain: false }));
    const f = state.fighters[1]!;
    expect([f.autoDismantleBelow, f.autoKeepMain]).toEqual([3, false]);
    b.leave();
    h.steps(120, () => a.input({ moveX: 0, moveZ: 0 }));
    // 装作电脑代打时把门槛改了。
    f.autoDismantleBelow = 6;

    const back = h.join('随便', { token: b.token, aspect: 2.2 });
    expect(back.messages.map((m) => m.t)).toEqual(['welcome', 'room', 'begin']);
    expect(back.last('welcome')).toMatchObject({ you: b.you, token: b.token, host: false });
    expect(back.last('room')!.players.map((p) => [p.name, p.connected, p.seat])).toEqual([['甲', true, 0], ['乙', true, 1]]);
    expect(back.last('begin')).toMatchObject({ seat: 1, tick: 130, matchId: h.header().matchId });
    expect(a.all('notice').map((n) => n.kind)).toEqual([ROOM_NOTICE.left, ROOM_NOTICE.back]);
    expect(f.isBot).toBe(false);
    expect(f.goal).toBe('human');
    expect(botLines(h)).toEqual([{ k: 'bot', tick: 10, seat: 1, on: true }, { k: 'bot', tick: 130, seat: 1, on: false }]);

    h.steps(1);
    // 回来后的第一步：还没有新操作，站着不动，带着掉线前的设置。
    expect(sim.fed[130]![1]).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none', autoDismantleBelow: 3, autoKeepMain: false });
    expect([f.autoDismantleBelow, f.autoKeepMain]).toEqual([3, false]);
    expect(back.ack).toBe(0);
    h.steps(40, () => back.input({ moveX: 1, moveZ: 0 }));
    expect(sim.fed[131]![1]).toEqual({ moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(back.ticks).toBe(41);
    expect(back.ack).toBe(40);
    expect(back.replica!.tick).toBe(171);
    expect(back.replica!.fighters[1]!.x).toBe(f.x);
    expect(back.problems).toEqual([]);
    // 旧的那条连接早就不算数了。
    expect(b.ticks).toBe(10);
  });

  it('过了 60 秒：口令作废，房间里没有他了，角色一直由电脑打；他再进来算新人、等下一局', () => {
    const { h, sim, state, a, b } = setup();
    h.steps(5);
    b.leave();
    for (let second = 0; second < 59; second++) {
      h.advance(1000);
      a.send({ t: 'ping', at: second });
    }
    expect(a.last('room')!.players).toHaveLength(2);
    h.advance(990);
    expect(a.last('room')!.players).toHaveLength(2);
    h.advance(20);
    expect(a.last('room')!.players.map((p) => p.name)).toEqual(['甲']);
    expect(h.room.snapshot().phase).toBe('playing');

    const again = h.join('乙', { token: b.token });
    expect(again.messages.map((m) => m.t)).toEqual(['welcome', 'room']);
    expect(again.you).not.toBe(b.you);
    expect(again.token).not.toBe(b.token);
    expect(again.last('room')!.players.map((p) => [p.name, p.seat])).toEqual([['甲', 0], ['乙2', null]]);
    again.input({ moveX: 1, moveZ: 0, dash: true });
    const fedBefore = sim.fed.length;
    h.steps(3);
    expect(again.ticks).toBe(0);
    expect(state.fighters[1]!.isBot).toBe(true);
    expect(sim.fed[fedBefore]![1]).toBeUndefined();
    expect(botLines(h)).toEqual([{ k: 'bot', tick: 5, seat: 1, on: true }]);
  });

  it('口令对不上（瞎编的、别的房间的）：当新人进', () => {
    const { h, b } = setup();
    const guess = h.join('丙', { token: 'f'.repeat(48) });
    expect(guess.last('welcome')!.you).toBe(3);
    const almost = h.join('丁', { token: `${b.token.slice(0, 47)}${b.token.endsWith('0') ? '1' : '0'}` });
    expect(almost.last('welcome')!.you).toBe(4);
    expect(b.closed).toBeNull();
    expect(h.leaks).toEqual([]);
  });

  it('旧连接还挂着（浏览器先发现断线）就带口令从新连接进来：旧的被顶掉，电脑不用接管', () => {
    const { h, state, a, b } = setup();
    h.steps(8, () => b.input({ moveX: 1, moveZ: 0 }));
    const fresh = h.join('乙', { token: b.token });
    expect(b.closed).toEqual({ code: ROOM_CLOSE.replaced, reason: expect.any(String) });
    expect(fresh.messages.map((m) => m.t)).toEqual(['welcome', 'room', 'begin']);
    expect(fresh.last('begin')).toMatchObject({ seat: 1, tick: 8 });
    expect(state.fighters[1]!.isBot).toBe(false);
    expect(botLines(h)).toEqual([]);
    expect(a.all('notice')).toEqual([]);
    // 旧连接上再来的东西不算数；它之后“断开”也不影响新连接。
    b.input({ moveX: -1, moveZ: 0, dash: true });
    b.leave();
    h.steps(5, () => fresh.input({ moveX: 0, moveZ: 1 }));
    expect(state.fighters[1]!.isBot).toBe(false);
    expect(fresh.ticks).toBe(5);
    expect(b.ticks).toBe(8);
    expect(fresh.problems).toEqual([]);
    expect(a.last('room')!.players[1]).toMatchObject({ connected: true, seat: 1 });
  });

  it('没开打时旧连接还挂着就带口令进来：还是同一个人，职业和房主都在', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    a.send({ t: 'pick', classId: 'mist' });
    const fresh = h.join('换个名字', { token: a.token });
    expect(a.closed?.code).toBe(ROOM_CLOSE.replaced);
    expect(fresh.last('welcome')).toMatchObject({ you: 1, host: true, token: a.token });
    expect(b.last('room')!.players).toEqual([
      { id: 1, name: '甲', classId: 'mist', ready: true, connected: true, host: true, seat: null },
      { id: 2, name: '乙', classId: null, ready: false, connected: true, host: false, seat: null },
    ]);
    fresh.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('playing');
  });

  it('10 秒没消息的人：按断开处理，电脑接管；别人照常', () => {
    const { h, state, a, b } = setup();
    for (let i = 0; i < 100; i++) {
      h.advance(100);
      a.input({ moveX: 0, moveZ: 0 });
    }
    expect(b.closed).toEqual({ code: ROOM_CLOSE.silent, reason: expect.any(String) });
    expect(a.closed).toBeNull();
    expect(state.fighters[1]!.isBot).toBe(true);
    expect(state.fighters[0]!.isBot).toBe(false);
  });

  it('一秒超过 120 条：断开这条连接，电脑接管，60 秒内可以带口令回来', () => {
    const { h, state, b } = setup();
    h.steps(2);
    for (let i = 0; i < 121; i++) b.input({ moveX: 1, moveZ: 0 });
    expect(b.last('refuse')).toMatchObject({ reason: REFUSE.flood });
    expect(b.closed?.code).toBe(ROOM_CLOSE.refused);
    expect(state.fighters[1]!.isBot).toBe(true);
    h.time += 1000;
    const back = h.join('乙', { token: b.token });
    expect(back.last('begin')).toMatchObject({ seat: 1 });
    expect(state.fighters[1]!.isBot).toBe(false);
  });

  it('有座位的人都走光了：这一局不打了，等着的人回到选职业、当房主，可以开新的一局', () => {
    const { h, a, b } = setup();
    const late = h.join('丙');
    h.steps(4);
    a.leave();
    b.leave();
    for (let second = 0; second < 60; second++) {
      expect(late.last('room')!.phase).toBe('playing');
      h.advance(1000);
      late.send({ t: 'ping', at: second });
    }
    expect(late.last('notice')).toMatchObject({ kind: ROOM_NOTICE.abort });
    expect(late.last('room')).toEqual({ t: 'room', phase: 'lobby', you: late.you, players: [{ id: late.you, name: '丙', classId: null, ready: false, connected: true, host: true, seat: null }] });
    const lines = logLines(h);
    expect(lines[lines.length - 1]).toMatchObject({ k: 'abort' });
    expect(h.closed).toEqual([true]);
    late.send({ t: 'pick', classId: 'gale' });
    late.send({ t: 'start' });
    expect(late.last('begin')).toMatchObject({ seat: 0, tick: 0 });
  });

  it('所有人都走了：房间回到最初的样子，下一个进来的人是房主', () => {
    const { h, a, b } = setup();
    h.steps(4);
    a.leave();
    b.leave();
    expect(h.room.snapshot()).toMatchObject({ phase: 'playing', connections: 0 });
    h.wait(60_000);
    expect(h.room.snapshot()).toEqual({ phase: 'lobby', players: [], connections: 0, matchId: null, matchTick: null });
    expect(h.closed).toEqual([true]);
    expect(h.advance(1000)).toBe(0);
    expect(h.join('丙').last('welcome')).toMatchObject({ host: true });
  });
});

describe('出错了也不连累别人', () => {
  it('往某个人那里发东西抛了错：只断开他一个（电脑接管），别人照常收', () => {
    const { h, state, a, b } = setup(3);
    h.steps(5);
    a.broken = true;
    expect(h.steps(1)).toBe(1);
    expect(a.closed).toEqual({ code: ROOM_CLOSE.failed, reason: expect.any(String) });
    expect(state.fighters[0]!.isBot).toBe(true);
    expect(h.reports.map((r) => r[0])).toEqual(['send-failed']);
    expect(b.last('room')!.players[0]).toMatchObject({ name: '甲', connected: false, host: true });
    expect(b.last('notice')).toMatchObject({ kind: ROOM_NOTICE.left });
    h.steps(20);
    expect(b.ticks).toBe(26);
    expect(b.problems).toEqual([]);
    expect(a.ticks).toBe(5);
    // 连接修好以后带口令回来，一切照旧。
    const back = h.join('甲', { token: a.token });
    expect(back.last('begin')).toMatchObject({ seat: 0, tick: 26 });
    expect(state.fighters[0]!.isBot).toBe(false);
  });

  it('群发的中途有人的 send 抛错：这一轮别人该收的一条不少', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    const c = h.join('丙');
    a.broken = true;
    c.send({ t: 'pick', classId: 'gale' });
    expect(a.closed?.code).toBe(ROOM_CLOSE.failed);
    // 乙先收到“丙选了职业”，再收到“甲走了、房主换人”。
    expect(b.messages.slice(-3).map((m) => m.t)).toEqual(['room', 'notice', 'room']);
    expect(b.last('room')!.players).toEqual([
      expect.objectContaining({ name: '乙', host: true }),
      expect.objectContaining({ name: '丙', classId: 'gale', host: false }),
    ]);
    expect(c.last('room')!.players).toEqual(b.last('room')!.players);
  });

  it('send 里当场报告“断线了”（重入）：不乱套', () => {
    const { h, state, a } = setup();
    let peer: { receive(text: string): void; disconnected(): void } | null = null;
    let sent = 0;
    let dropNow = false;
    peer = h.room.connect({
      send() {
        sent++;
        if (dropNow) {
          peer!.disconnected();
          peer!.receive('{"t":"ping","at":1}');
          expect(h.room.pump()).toBe(0);
        }
      },
      close() {},
    });
    peer.receive(JSON.stringify({ t: 'hello', protocol: 1, build: '', name: '丙', aspect: 1.5, token: a.token }));
    expect(sent).toBe(3);
    expect(a.closed?.code).toBe(ROOM_CLOSE.replaced);
    dropNow = true;
    expect(h.steps(1)).toBe(1);
    expect(state.fighters[0]!.isBot).toBe(true);
    expect(h.reports).toEqual([]);
    expect(h.steps(3)).toBe(3);
    expect(sent).toBe(4);
  });

  it('规则抛了错：这一局结束，所有人收到提示、回到选职业，记进录像和日志；还能再开', () => {
    const { h, sim, a, b } = setup();
    const late = h.join('丙');
    sim.failAt = 7;
    expect(h.steps(20)).toBe(7);
    for (const c of [a, b, late]) {
      expect(c.messages.slice(-2).map((m) => m.t)).toEqual(['notice', 'room']);
      expect(c.last('notice')).toEqual({ t: 'notice', kind: ROOM_NOTICE.abort, text: expect.any(String) });
      expect(c.last('notice')!.text).not.toContain('装作');
      expect(c.last('room')!.phase).toBe('lobby');
      expect(c.last('room')!.players.map((p) => [p.classId, p.ready, p.seat])).toEqual([[null, false, null], [null, false, null], [null, false, null]]);
      expect(c.closed).toBeNull();
    }
    expect(a.ticks).toBe(7);
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]![0]).toBe('match-aborted');
    expect(h.reports[0]![1]).toContain('装作规则出错');
    const lines = logLines(h);
    expect(lines[lines.length - 1]).toEqual({ k: 'abort', tick: 7, why: expect.any(String) });
    expect(h.closed).toEqual([true]);
    expect(h.room.snapshot()).toMatchObject({ phase: 'lobby', matchId: null });

    sim.failAt = -1;
    a.send({ t: 'pick', classId: 'cleaver' });
    a.send({ t: 'start' });
    expect(late.last('begin')).toMatchObject({ seat: 2, tick: 0 });
    expect(h.steps(5)).toBe(5);
    expect(late.ticks).toBe(5);
  });

  it('录像写不了（磁盘满了）：对局照常打，只是不再录，记一笔', () => {
    let writes = 0;
    const h = createHarness({
      tweak: (o) => void (o.openLog = () => ({
        write: () => {
          if (++writes > 3) throw new Error('磁盘满了');
        },
        close: () => {},
      })),
    });
    const [a] = startWith(h, ['甲']);
    expect(h.steps(30, (i) => a!.input({ moveX: i % 2, moveZ: 0 }))).toBe(30);
    expect(a!.ticks).toBe(30);
    expect(writes).toBe(4);
    expect(h.reports.map((r) => r[0])).toEqual(['log-failed']);
    expect(h.reports[0]![1]).toContain('磁盘满了');
  });

  it('开不了录像（openLog 抛错）：照常打', () => {
    const h = createHarness({ tweak: (o) => void (o.openLog = () => { throw new Error('目录没有了'); }) });
    const [a] = startWith(h, ['甲']);
    expect(a!.last('begin')).toBeDefined();
    expect(h.steps(3)).toBe(3);
    expect(h.reports.map((r) => r[0])).toEqual(['log-failed']);
  });

  it('不给 openLog：不录像，照常打', () => {
    const h = createHarness({ noLog: true });
    const [a] = startWith(h, ['甲']);
    expect(h.steps(3)).toBe(3);
    expect(a!.ticks).toBe(3);
    expect(h.logs).toEqual([]);
  });
});

describe('结束后的那 3 秒', () => {
  it('规则判定结束后再走 180 步（状态不变、不再走规则、不再搅随机数），然后 over；录像在判定结束的那一步就收尾', () => {
    const END = 12;
    const { h, sim, state, a, b } = setup(2, quickSim(END, 1));
    h.steps(END, () => a.input({ moveX: 1, moveZ: 0 }));
    expect(state.phase).toBe('finished');
    expect(h.room.snapshot().phase).toBe('playing');
    const lines = logLines(h);
    expect(lines[lines.length - 1]).toMatchObject({ k: 'end', tick: END, winnerSeat: 1 });
    expect(h.closed).toEqual([true]);
    const rng = state.rngState;

    expect(h.steps(179, () => a.input({ moveX: 1, moveZ: 0 }))).toBe(179);
    expect(a.last('over')).toBeUndefined();
    expect(a.ticks).toBe(END + 179);
    expect(a.lastTick).toBe(END);
    // 操作照取（ack 接着走），但规则没有再被调过。
    expect(a.ack).toBe(END + 179);
    expect(sim.fed).toHaveLength(END);
    expect(state.rngState).toBe(rng);
    expect(state.tick).toBe(END);
    // 镜头转到了冠军身上（1 号）。
    expect(a.replica!.phase).toBe('finished');
    expect(a.replica!.winnerId).toBe(1);

    expect(h.steps(5)).toBe(1);
    expect(a.messages.slice(-2).map((m) => m.t)).toEqual(['over', 'room']);
    expect(b.last('over')).toMatchObject({ tick: END, winnerSeat: 1 });
    expect(a.ticks).toBe(END + 180);
    expect(a.problems).toEqual([]);
    expect(h.logs[0]).toHaveLength(lines.length + 1);
  });

  it('那 3 秒里掉线的人不用电脑接管；连回来照样有 begin；到 over 还没回来的从房间里去掉', () => {
    const END = 6;
    const { h, state, a, b, clients } = setup(3, quickSim(END, 0), { afterEndTicks: 30 });
    const c = clients[2]!;
    h.steps(END + 5);
    b.leave();
    c.leave();
    expect(state.fighters[1]!.isBot).toBe(false);
    expect(botLines(h)).toEqual([]);
    const back = h.join('乙', { token: b.token });
    expect(back.last('begin')).toMatchObject({ seat: 1, tick: END });
    h.steps(25);
    expect(back.last('over')).toBeDefined();
    expect(back.problems).toEqual([]);
    expect(a.last('room')).toMatchObject({ phase: 'ended' });
    expect(a.last('room')!.players.map((p) => p.name)).toEqual(['甲', '乙']);
  });
});

describe('别的', () => {
  it('操作里带了宽高比：视野半径跟着变（窗口从方的拉成带鱼屏，更远的怪带着细节发过来）', () => {
    const count = (wide: boolean): number => {
      const sim = spySim(quickSim(1_000_000));
      const h = createHarness({ sim });
      const a = h.join('甲', { aspect: 1 });
      a.keep = true;
      a.send({ t: 'pick', classId: 'cleaver' });
      a.send({ t: 'start' });
      h.steps(3, () => a.input({ moveX: 0, moveZ: 0 }));
      a.texts.length = 0;
      h.steps(2, (i) => a.input({ moveX: 0, moveZ: 0 }, wide && i === 0 ? { aspect: 2.4 } : {}));
      let cells = 0;
      for (const text of a.texts) {
        const patch = JSON.parse(text) as { m?: [number, Record<string, unknown>][] };
        for (const entry of patch.m ?? []) cells += Object.keys(entry[1]).length;
      }
      return cells;
    };
    const same = count(false);
    const wider = count(true);
    expect(wider).toBeGreaterThan(same + 10);
  });

  it('没在打的时候收到的操作：操作本身不理，但里面带的宽高比记下，下一局用（对局刚结束时还在路上的那一条）', () => {
    const base = (late: boolean): number => {
      const h = createHarness({ sim: quickSim(5) });
      const a = h.join('甲', { aspect: 1 });
      a.send({ t: 'pick', classId: 'cleaver' });
      a.send({ t: 'start' });
      h.steps(5 + 181);
      expect(h.room.snapshot().phase).toBe('ended');
      // 房间已经打完了，这条操作才到。
      if (late) a.input({ moveX: 0, moveZ: 0 }, { aspect: 2.4 });
      a.send({ t: 'again' });
      a.send({ t: 'pick', classId: 'cleaver' });
      a.send({ t: 'start' });
      expect(h.room.snapshot().phase).toBe('playing');
      // 第二局的底稿里，按近处发的怪有几只（远处的位置只到 0.1 米，近处的是原值）。
      const begin = a.all('begin')[1]!;
      const x = begin.base.monsters.keys.indexOf('x');
      return begin.base.monsters.rows.filter((row) => Math.abs((row[x] as number) * 10 - Math.round((row[x] as number) * 10)) > 1e-6).length;
    };
    expect(base(true)).toBeGreaterThan(base(false));
  });

  it('shutdown：正在打的一局在录像里记成中断，所有连接关掉，房间清空', () => {
    const { h, a, b } = setup();
    const waiting = h.connect();
    h.steps(4);
    h.room.shutdown();
    for (const c of [a, b, waiting]) expect(c.closed?.code).toBe(ROOM_CLOSE.shutdown);
    const lines = logLines(h);
    expect(lines[lines.length - 1]).toMatchObject({ k: 'abort', tick: 4 });
    expect(h.closed).toEqual([true]);
    expect(h.room.snapshot()).toEqual({ phase: 'lobby', players: [], connections: 0, matchId: null, matchTick: null });
    expect(h.advance(1000)).toBe(0);
    // 口令也作废了。
    expect(h.join('甲', { token: a.token }).last('welcome')).toMatchObject({ host: true });
  });

  it('report 自己抛错、close 抛错：房间不受影响', () => {
    const h = createHarness({ tweak: (o) => void (o.report = () => { throw new Error('x'); }) });
    const a = h.join('甲');
    const peer = h.room.connect({ send: () => { throw new Error('坏的'); }, close: () => { throw new Error('也坏'); } });
    expect(() => peer.receive(JSON.stringify({ t: 'hello', protocol: 1, build: '', name: '乙', aspect: 1.5 }))).not.toThrow();
    expect(() => h.advance(10)).not.toThrow();
    expect(a.last('room')!.players.map((p) => p.name)).toEqual(['甲']);
  });
});

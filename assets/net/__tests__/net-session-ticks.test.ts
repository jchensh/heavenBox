/**
 * 会话（net-session.ts）在对局里的那一半：底稿建复制品、补丁排队、每个固定步打几条（planTicks）、操作的流水号、
 * 坏补丁、对局中途断线重连、打完再开一局。
 * 底稿和真实的补丁是数据面的真家伙出的（net-session-fake.ts 的 matchServer）；量“每步打几条”的那几条用只带步数的空补丁。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { MatchState } from '../../sim/types.ts';
import { applyTick, createReplica, replicaFocus } from '../net-replica.ts';
import { SESSION_DEFAULTS } from '../net-session.ts';
import { projectView } from '../net-view.ts';
import { firstDiff, same, wire } from './net-fixtures.ts';
import { type FakeLink, type MatchServer, emptyTick, enterLobby, fakeLink, matchServer, player, room, welcome } from './net-session-fake.ts';

/** 一份开局的底稿（0 号座位，第 0 步）的原文：每条测试各解析一遍，互不相干。 */
let beginText = '';
beforeAll(() => {
  beginText = JSON.stringify(matchServer(31).begin(0));
});

const playingRoom = () => room('playing', [player(0, '甲', { host: true, seat: 0, classId: 'cleaver', ready: true })]);

/** 进门、收到底稿和“开打了”的名单。 */
function enterMatch(link: FakeLink, begin: string = beginText): void {
  enterLobby(link);
  link.session.receive(begin);
  link.deliver(playingRoom());
  link.take();
}

/** 一个固定步：先收这些消息，再照会话说的条数打补丁。返回打了几条。 */
function frame(link: FakeLink, arrivals: readonly object[]): number {
  for (const message of arrivals) link.deliver(message);
  link.session.update();
  const planned = link.session.planTicks();
  for (let k = 0; k < planned; k++) {
    const result = link.session.applyNextTick();
    if (!result.ok) throw new Error(`第 ${k + 1} 条没打上：${result.reason}`);
  }
  return planned;
}

/** 一条条往后编号的空补丁。 */
function emptyTicks(from = 0): (count: number) => object[] {
  let tick = from;
  return (count) => Array.from({ length: count }, () => emptyTick(++tick));
}

/** 复制品是不是等于“服务器此刻照字段表遮给这个座位的整份状态”（定义）。 */
function expectMatchesDefinition(replica: MatchState | null, server: MatchServer, seat: number, justBegun = false): void {
  expect(replica).not.toBeNull();
  const want = projectView(server.state, server.sync(seat).tiers, seat, server.baseline);
  // 刚用底稿建出来时事件是空的（底稿不带事件），这时不比事件。
  const got = justBegun ? { ...replica!, events: want.events } : replica;
  if (!same(got, want)) throw new Error(`第 ${server.state.tick} 步，复制品和定义对不上：${firstDiff(got, want)}`);
}

const INPUT = { moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' } as const;

describe('底稿', () => {
  it('begin：建出复制品，座位、对局编号、镜头都有了；名单还没更新也已经是 playing', () => {
    const link = fakeLink();
    enterLobby(link);
    expect(link.session.replica).toBeNull();
    expect(link.session.focus).toBe(-1);
    expect(link.session.matchId).toBeNull();
    link.session.receive(beginText);
    const replica = link.session.replica!;
    expect(replica.fighters.length).toBe(8);
    expect(replica.tick).toBe(0);
    expect(link.session.seat).toBe(0);
    expect(link.session.matchId).toBe(880031);
    expect(link.session.focus).toBe(0);
    expect(replicaFocus(replica)).toBe(0);
    expect(link.session.phase).toBe('playing');
    expect(link.session.queued).toBe(0);
    link.deliver(playingRoom());
    expect(link.session.phase).toBe('playing');
    expect(link.session.replica).toBe(replica);
  });

  it('底稿不能用：复制品不换，要求重连', () => {
    const link = fakeLink();
    enterLobby(link);
    link.deliver({ t: 'begin', seat: 0, matchId: 1, tick: 0, base: {} });
    expect(link.session.replica).toBeNull();
    expect(link.session.wantsReconnect).toBe(true);
    expect(link.session.problem).toContain('底稿');
    expect(link.session.update()).toBe(true);

    const again = fakeLink();
    enterMatch(again);
    const before = again.session.replica;
    again.deliver({ ...(JSON.parse(beginText) as object), seat: 99 });
    expect(again.session.replica).toBe(before);
    expect(again.session.wantsReconnect).toBe(true);
    again.deliver({ ...(JSON.parse(beginText) as object), matchId: 'x' });
    expect(again.session.replica).toBe(before);
  });

  it('还没有底稿就来了 tick：不理', () => {
    const link = fakeLink();
    enterLobby(link);
    link.deliver(playingRoom());
    link.deliver(emptyTick(5, 3));
    expect(link.session.queued).toBe(0);
    expect(link.session.lastAck).toBe(0);
    expect(link.session.planTicks()).toBe(0);
    expect(link.session.applyNextTick().ok).toBe(false);
    expect(link.session.wantsReconnect).toBe(false);
  });
});

describe('每个固定步打几条（planTicks）', () => {
  it('begin 以后攒够 2 条才开始；之后每帧来 1 条就每帧打 1 条，队列一直是 1 ～ 2 条', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    expect(frame(link, [])).toBe(0);
    expect(frame(link, next(1))).toBe(0);
    expect(link.session.planTicks()).toBe(0);
    expect(frame(link, next(1))).toBe(1);
    for (let i = 0; i < 300; i++) {
      expect(frame(link, next(1))).toBe(1);
      expect(link.session.queued).toBe(1);
    }
    expect(link.session.replica!.tick).toBe(301);
  });

  it('一次来 2 条、隔一帧才来（Windows 定时器的样子）：开始以后一帧都不停', () => {
    for (const firstEmpty of [false, true]) {
      const link = fakeLink();
      enterMatch(link);
      const next = emptyTicks();
      let started = false;
      let most = 0;
      for (let i = 0; i < 400; i++) {
        const burst = (i % 2 === 0) !== firstEmpty;
        const planned = frame(link, next(burst ? 2 : 0));
        if (planned > 0) started = true;
        else expect(started, `第 ${i} 帧停了`).toBe(false);
        expect(planned).toBeLessThanOrEqual(1);
        most = Math.max(most, link.session.queued);
      }
      expect(started).toBe(true);
      expect(most).toBeLessThanOrEqual(2);
    }
  });

  it('每帧 1 条里夹着“这一帧没来、下一帧来 2 条”的抖动：停过一帧以后就多攒了一条，不再停', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    frame(link, next(2));
    let stalls = 0;
    for (let i = 0; i < 600; i++) {
      // 每 10 帧里有一帧晚到：这一帧 0 条，下一帧 2 条。
      const arrive = i % 10 === 4 ? 0 : i % 10 === 5 ? 2 : 1;
      if (frame(link, next(arrive)) === 0) stalls++;
    }
    expect(stalls).toBe(0);
  });

  it('队列空了就是 0；再来一条马上接着走（不用重新攒）', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    expect(frame(link, next(2))).toBe(1);
    expect(frame(link, [])).toBe(1);
    expect(link.session.queued).toBe(0);
    expect(frame(link, [])).toBe(0);
    expect(frame(link, [])).toBe(0);
    expect(link.session.applyNextTick()).toEqual({ ok: false, reason: '队列是空的' });
    expect(link.session.wantsReconnect).toBe(false);
    expect(frame(link, next(1))).toBe(1);
  });

  it('几条线：不超过 4 条打 1 条，5 ～ 10 条打 2 条，11 ～ 30 条按上限 4 条，超过 30 条（落后半秒以上）一次返回除了缓冲以外的全部', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    frame(link, next(2));
    // 现在队列里 1 条。
    const planAt = (length: number): number => {
      for (const message of next(length - link.session.queued)) link.deliver(message);
      expect(link.session.queued).toBe(length);
      return link.session.planTicks();
    };
    expect(planAt(1)).toBe(1);
    expect(planAt(2)).toBe(1);
    expect(planAt(4)).toBe(1);
    expect(planAt(5)).toBe(2);
    expect(planAt(10)).toBe(2);
    expect(planAt(11)).toBe(4);
    expect(planAt(SESSION_DEFAULTS.jumpBehindTicks)).toBe(4);
    // 落后半秒以上：不慢慢快进了，这一步就追到只剩缓冲那两条（调用的人看到比 maxTicksPerFrame 大，中间的不放特效）。
    expect(planAt(SESSION_DEFAULTS.jumpBehindTicks + 1)).toBe(SESSION_DEFAULTS.jumpBehindTicks + 1 - SESSION_DEFAULTS.bufferTicks);
    expect(planAt(200)).toBe(200 - SESSION_DEFAULTS.bufferTicks);
    expect(planAt(3000)).toBe(3000 - SESSION_DEFAULTS.bufferTicks);
  });

  it('切走窗口 5 秒再回来（队列里排着 300 条）：一步追上，不是 4 倍速快进一两秒；之后照常一步一条', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    for (let i = 0; i < 60; i++) frame(link, next(1));
    // 画面帧停了 5 秒：补丁照收，没人来取。
    for (const message of next(300)) link.deliver(message);
    expect(link.session.wantsReconnect).toBe(false);
    const plan = frame(link, next(1));
    expect(plan).toBeGreaterThan(290);
    expect(link.session.queued).toBe(SESSION_DEFAULTS.bufferTicks);
    for (let i = 0; i < 30; i++) expect(frame(link, next(1))).toBe(1);
    // 一条没丢：发来的 = 打上的 + 还排着的。
    expect(link.session.replica!.tick + link.session.queued).toBe(60 + 300 + 1 + 30);
  });

  it('打到复制品上的每一条都带着它的 ack（服务器用到自己的第几条操作了）', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    const [first, second] = next(2) as [{ ack: number }, { ack: number }];
    first.ack = 7;
    second.ack = 9;
    link.deliver(first);
    link.deliver(second);
    expect(link.session.lastAck).toBe(9);
    expect(link.session.planTicks()).toBe(1);
    expect(link.session.applyNextTick()).toMatchObject({ ok: true, ack: 7 });
    expect(link.session.applyNextTick()).toMatchObject({ ok: true, ack: 9 });
  });

  it('卡了 500 毫秒、然后一下子来 30 条：每帧最多 4 条，一秒以内追回正常', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    for (let i = 0; i < 60; i++) frame(link, next(1));
    for (let i = 0; i < 30; i++) expect(frame(link, [])).toBeLessThanOrEqual(1);
    expect(link.session.queued).toBe(0);

    const plans: number[] = [frame(link, next(30))];
    while (link.session.queued > SESSION_DEFAULTS.bufferTicks + 2 && plans.length < 600) plans.push(frame(link, next(1)));
    expect(Math.max(...plans)).toBe(4);
    expect(Math.min(...plans)).toBeGreaterThanOrEqual(1);
    // 30 条：先每帧 4 条（净减 3 条）追到 10 条以内，再每帧 2 条，一共十几帧。
    expect(plans.length).toBeLessThanOrEqual(20);
    // 追上以后回到每帧 1 条。
    for (let i = 0; i < 30; i++) expect(frame(link, next(1))).toBeLessThanOrEqual(2);
    expect(frame(link, next(1))).toBe(1);
    expect(link.session.queued).toBeLessThanOrEqual(SESSION_DEFAULTS.bufferTicks + 2);
    // 一条没丢：发来的 = 打上的 + 还排着的。
    const delivered = 60 + 30 + (plans.length - 1) + 31;
    expect(link.session.replica!.tick + link.session.queued).toBe(delivered);
  });

  it('卡过以后队列停在 4 条上：完整的一段 5 秒里都没用上多出来的那两条，就接连两步各多打一条消掉，回到平时的 2 条；之后不再动', () => {
    const link = fakeLink();
    enterMatch(link);
    const next = emptyTicks();
    frame(link, next(2));
    for (let i = 0; i < 60; i++) expect(frame(link, next(1))).toBe(1);
    // 一下子多来了两条（不到 5 条，不会去追）：从此每一步开头队列里都是 4 条，画面一直比平时晚两步。
    expect(frame(link, next(3))).toBe(1);
    const plans: number[] = [];
    for (let i = 0; i < SESSION_DEFAULTS.drainAfterFrames * 2; i++) plans.push(frame(link, next(1)));
    // 5 秒一段、一段一段地看：卡的那一下落在第一段里（那一段里队列也有过只有 2 条的时候，不算），所以是第二段看完才消。
    const first = plans.indexOf(2);
    expect(first).toBeGreaterThan(SESSION_DEFAULTS.drainAfterFrames);
    expect(first).toBeLessThan(SESSION_DEFAULTS.drainAfterFrames * 2);
    expect(plans.slice(first, first + 3)).toEqual([2, 2, 1]);
    expect(plans.filter((n) => n === 2)).toHaveLength(2);
    expect(plans.filter((n) => n === 0)).toHaveLength(0);
    // 回到每一步开头 2 条（打完剩 1 条）；再过很久也不再多打，也不会停。
    for (let i = 0; i < SESSION_DEFAULTS.drainAfterFrames * 3; i++) {
      expect(frame(link, next(1))).toBe(1);
      expect(link.session.queued).toBe(1);
    }
  });

  it('一直在用的缓冲不消：补丁两条两条地来（队列在 1 条和 3 条之间晃），多久都是每步一条、一步不停', () => {
    const link = fakeLink({ drainAfterFrames: 40 });
    enterMatch(link);
    const next = emptyTicks();
    frame(link, next(2));
    frame(link, next(1));
    for (let i = 0; i < 400; i++) expect(frame(link, next(i % 2 === 0 ? 2 : 0))).toBe(1);
  });

  it('可调的数：缓冲 3 条、每步最多 2 条', () => {
    const link = fakeLink({ bufferTicks: 3, maxTicksPerFrame: 2, farBehindTicks: 6 });
    enterMatch(link);
    const next = emptyTicks();
    expect(frame(link, next(2))).toBe(0);
    expect(frame(link, next(1))).toBe(1);
    for (const message of next(20)) link.deliver(message);
    expect(link.session.planTicks()).toBe(2);
  });

  it('积压到上限：不追了，要求重连重新要底稿', () => {
    const link = fakeLink({ maxQueueTicks: 5 });
    enterMatch(link);
    const next = emptyTicks();
    for (const message of next(5)) link.deliver(message);
    expect(link.session.wantsReconnect).toBe(false);
    link.deliver(next(1)[0]!);
    expect(link.session.wantsReconnect).toBe(true);
    expect(link.session.problem).toContain('积压');
    expect(link.session.planTicks()).toBe(0);
    expect(link.session.queued).toBe(0);
  });

  it('过期的 tick（步数比手里最新的还小）丢掉；步数一样的、往前跳的照收', () => {
    const link = fakeLink();
    enterMatch(link);
    for (const tick of [3, 3, 2, 0, 4, 9, 9, 7]) link.deliver(emptyTick(tick));
    link.deliver({ t: 'tick', ack: 0, tick: 'x' });
    link.deliver({ t: 'tick', ack: 0 });
    expect(link.session.queued).toBe(5);
    const seen: number[] = [];
    for (;;) {
      const result = link.session.applyNextTick();
      if (!result.ok) break;
      seen.push(result.tick);
    }
    expect(seen).toEqual([3, 3, 4, 9, 9]);
    expect(link.session.replica!.tick).toBe(9);
    expect(link.session.wantsReconnect).toBe(false);
  });
});

describe('打补丁（真实的对局）', () => {
  it('一步步打：复制品始终等于定义；每一步的事件原样交出来；镜头跟着服务器说的走', () => {
    const server = matchServer(41);
    const link = fakeLink();
    enterMatch(link, JSON.stringify(server.begin(1)));
    expect(link.session.seat).toBe(1);
    let events = 0;
    for (let i = 0; i < 240; i++) {
      server.step();
      const message = server.tick(1, i);
      link.session.receive(JSON.stringify(message));
      link.session.update();
      const planned = link.session.planTicks();
      for (let k = 0; k < planned; k++) {
        const result = link.session.applyNextTick();
        if (!result.ok) throw new Error(result.reason);
        expect(result.tick).toBe(link.session.replica!.tick);
        expect(result.events).toBe(link.session.replica!.events);
        events += result.events.length;
      }
      expect(link.session.lastAck).toBe(i);
      expect(link.session.focus).toBe(replicaFocus(link.session.replica!));
    }
    // 平时落后一条（缓冲）；把它打掉再和服务器此刻的状态对。
    expect(link.session.queued).toBe(1);
    expect(link.session.applyNextTick().ok).toBe(true);
    expect(link.session.replica!.tick).toBe(240);
    expectMatchesDefinition(link.session.replica, server, 1);
    expect(events).toBeGreaterThan(0);
    expect(link.session.wantsReconnect).toBe(false);
  });

  it('服务器有几步没给他算补丁（步数往前跳）：下一条把落下的一起带上，复制品照样等于定义', () => {
    const server = matchServer(43);
    const link = fakeLink();
    enterMatch(link, JSON.stringify(server.begin(0)));
    const ticks: number[] = [];
    for (let i = 1; i <= 360; i++) {
      server.step();
      // 每 3 步才算一次，中间还夹一段连着 40 步不算。
      if (i % 3 !== 0 || (i > 120 && i < 160)) continue;
      link.session.receive(JSON.stringify(server.tick(0)));
      for (;;) {
        const result = link.session.applyNextTick();
        if (!result.ok) break;
        ticks.push(result.tick);
      }
      expect(link.session.wantsReconnect).toBe(false);
      expectMatchesDefinition(link.session.replica, server, 0);
    }
    expect(ticks.slice(0, 3)).toEqual([3, 6, 9]);
    expect(ticks).toContain(120);
    expect(ticks).not.toContain(123);
    expect(ticks).toContain(162);
    expect(ticks.at(-1)).toBe(360);
  });

  it('对局结束后的那 3 秒：步数不变的补丁照样打，镜头转到冠军身上', () => {
    const server = matchServer(41);
    const link = fakeLink();
    enterMatch(link, JSON.stringify(server.begin(0)));
    for (let i = 0; i < 20; i++) {
      server.step();
      frame(link, [server.tick(0)]);
    }
    expect(link.session.focus).toBe(0);
    // 不等真的打完（要十来分钟）：直接让规则这边判 5 号赢，之后和房间一样不再走规则、只接着发。
    server.state.phase = 'finished';
    server.state.winnerId = 5;
    const ticks = new Set<number>();
    for (let after = 1; after <= 30; after++) {
      server.hold();
      const message = server.tick(0, 0, after);
      ticks.add(message.tick);
      frame(link, [message]);
    }
    while (link.session.queued > 0) expect(link.session.applyNextTick().ok).toBe(true);
    expect([...ticks]).toEqual([20]);
    expect(link.session.replica!.tick).toBe(20);
    expect(link.session.replica!.phase).toBe('finished');
    expect(link.session.replica!.winnerId).toBe(5);
    expect(link.session.focus).toBe(5);
    expectMatchesDefinition(link.session.replica, server, 0);
    expect(link.session.wantsReconnect).toBe(false);
  });

  it('反过来不行：服务器算给他了、浏览器却没打上的补丁，里面的变化就丢了（所以会话收到的每一条都按顺序打，一条不跳）', () => {
    const server = matchServer(43);
    const replica = createReplica(wire(server.begin(0).base));
    let diverged = '';
    for (let i = 1; i <= 240 && diverged === ''; i++) {
      server.step();
      const patch = wire(server.tick(0));
      // 单数步的补丁服务器照常算了，这边故意不打。
      if (i % 2 === 1) continue;
      const trouble = applyTick(replica, patch);
      if (trouble !== null) diverged = trouble;
      else diverged = firstDiff({ ...replica, events: [] }, { ...projectView(server.state, server.sync(0).tiers, 0, server.baseline), events: [] });
    }
    expect(diverged).not.toBe('');
  });

  it('坏补丁：这一条打不上，复制品一个字不变，要求重连；之后不再打、不再发操作', () => {
    const link = fakeLink();
    enterMatch(link);
    link.deliver(emptyTick(1));
    link.deliver({ t: 'tick', ack: 0, tick: 2, f: [[0, { x: 5 }]] });
    link.deliver({ t: 'tick', ack: 0, tick: 3, f: [[99, { x: 1 }]] });
    link.deliver(emptyTick(4));
    expect(link.session.applyNextTick().ok).toBe(true);
    expect(link.session.applyNextTick().ok).toBe(true);
    expect(link.session.replica!.fighters[0]!.x).toBe(5);
    const replica = link.session.replica;
    const before = JSON.stringify(replica);
    const result = link.session.applyNextTick();
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain('角色');
    expect(link.session.replica).toBe(replica);
    expect(JSON.stringify(link.session.replica)).toBe(before);
    expect(link.session.wantsReconnect).toBe(true);
    expect(link.session.problem).toContain('补丁');
    expect(link.session.update()).toBe(true);
    expect(link.session.queued).toBe(0);
    expect(link.session.planTicks()).toBe(0);
    link.deliver(emptyTick(5));
    expect(link.session.queued).toBe(0);
    expect(link.session.sendInput(INPUT, 0)).toBe(0);
    expect(link.take()).toEqual([]);
    // 画面停在原地，状态还是“在对局里”，等连接的主人断开重连。
    expect(link.session.phase).toBe('playing');
    link.session.closed();
    expect(link.session.phase).toBe('lost');
    expect(link.session.replica).toBe(replica);
  });
});

describe('操作', () => {
  it('流水号从 1 起一条加 1；内容照白名单重建；带着窗口里那一件的编号', () => {
    const link = fakeLink();
    enterMatch(link);
    expect(link.session.sendInput(INPUT, 0)).toBe(1);
    expect(link.session.sendInput({ ...INPUT, moveX: 7, lootChoice: 'replace', hack: true } as never, 55)).toBe(2);
    expect(link.session.sendInput(INPUT, -3)).toBe(3);
    expect(link.take()).toEqual([
      { t: 'in', seq: 1, input: INPUT, lootUid: 0 },
      { t: 'in', seq: 2, input: { ...INPUT, moveX: 1, lootChoice: 'replace' }, lootUid: 55 },
      { t: 'in', seq: 3, input: INPUT, lootUid: 0 },
    ]);
    expect(JSON.parse(link.wire.at(-2)!)).toEqual({ t: 'in', seq: 2, input: { ...INPUT, moveX: 1, lootChoice: 'replace' }, lootUid: 55 });
  });

  it('服务器在 tick 里说用到第几条了：lastAck 跟着走（收到就算，不等打补丁）', () => {
    const link = fakeLink();
    enterMatch(link);
    expect(link.session.lastAck).toBe(0);
    link.deliver(emptyTick(1, 4));
    expect(link.session.lastAck).toBe(4);
    link.deliver(emptyTick(2, 9));
    link.deliver({ t: 'tick', tick: 3, ack: 'x' });
    expect(link.session.lastAck).toBe(9);
    expect(link.session.queued).toBe(3);
  });

  it('宽高比只在变了以后带一次', () => {
    const link = fakeLink({ aspect: 1.6 });
    enterMatch(link);
    link.session.sendInput(INPUT, 0);
    link.session.setAspect(1.6);
    link.session.sendInput(INPUT, 0);
    link.session.setAspect(2.1);
    link.session.setAspect(5);
    link.session.sendInput(INPUT, 0);
    link.session.sendInput(INPUT, 0);
    link.session.setAspect(2.4);
    link.session.sendInput(INPUT, 0);
    expect(link.takeOf('in').map((m) => m.aspect)).toEqual([undefined, undefined, 2.4, undefined, undefined]);

    // 断线期间变了：重连的 hello 里带着新的，操作里就不用再带。
    link.session.setAspect(1.25);
    link.session.closed();
    link.session.opened();
    expect(link.takeOf('hello')[0]!.aspect).toBe(1.25);
    link.deliver(welcome());
    link.deliver(playingRoom());
    link.session.receive(beginText);
    link.take();
    link.session.sendInput(INPUT, 0);
    expect(link.takeOf('in').map((m) => m.aspect)).toEqual([undefined]);
  });

  it('没在对局里不发：选职业时、等下一局时、断线时、打完以后', () => {
    const link = fakeLink();
    enterLobby(link);
    link.take();
    expect(link.session.sendInput(INPUT, 0)).toBe(0);
    link.deliver(room('playing', [player(0, '甲', { host: true }), player(1, '乙', { seat: 0 })]));
    expect(link.session.sendInput(INPUT, 0)).toBe(0);
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    link.session.receive(beginText);
    link.deliver(playingRoom());
    expect(link.session.sendInput(INPUT, 0)).toBe(1);
    link.deliver({ t: 'over', matchId: 880031, tick: 100, winnerSeat: 0, standings: [] });
    expect(link.session.sendInput(INPUT, 0)).toBe(0);
    link.session.closed();
    expect(link.session.sendInput(INPUT, 0)).toBe(0);
    expect(link.takeOf('in').length).toBe(1);
  });
});

describe('对局中途断线重连', () => {
  it('断了：lost，复制品留着不动；连回来带口令；新底稿 = 新的复制品，队列清空，旧的 tick 不要；之后照常', () => {
    const server = matchServer(47);
    const link = fakeLink();
    enterLobby(link);
    link.deliver(welcome(0, true, 'tok-9'));
    link.session.receive(JSON.stringify(server.begin(0)));
    link.deliver(playingRoom());
    for (let i = 0; i < 60; i++) {
      server.step();
      frame(link, [server.tick(0)]);
    }
    const old = link.session.replica!;
    expect(old.tick).toBe(59);
    expect(link.session.queued).toBe(1);

    link.session.closed();
    expect(link.session.phase).toBe('lost');
    expect(link.session.replica).toBe(old);
    expect(link.session.seat).toBe(0);
    expect(link.session.queued).toBe(0);
    expect(link.session.planTicks()).toBe(0);
    expect(old.tick).toBe(59);

    // 掉线的这一段服务器照常走，但不给他算补丁（电脑替他打）。
    for (let i = 0; i < 90; i++) server.step();

    link.take();
    link.session.opened();
    expect(link.takeOf('hello')[0]!.token).toBe('tok-9');
    expect(link.session.phase).toBe('lost');
    link.deliver(welcome(0, true, 'tok-9'));
    link.deliver(playingRoom());
    // 名单说在打、自己有座位：已经是 playing，但新底稿还没到，手里是旧的那份，不能接着打。
    expect(link.session.phase).toBe('playing');
    expect(link.session.replica).toBe(old);
    link.deliver(emptyTick(151));
    expect(link.session.queued).toBe(0);
    expect(link.session.planTicks()).toBe(0);
    expect(link.session.sendInput(INPUT, 0)).toBe(0);

    link.session.receive(JSON.stringify(server.begin(0)));
    const fresh = link.session.replica!;
    expect(fresh).not.toBe(old);
    expect(fresh.tick).toBe(150);
    expect(link.session.queued).toBe(0);
    expect(fresh.events).toEqual([]);
    expectMatchesDefinition(fresh, server, 0, true);
    // 比底稿还旧的 tick：丢掉。
    link.deliver(emptyTick(149));
    link.deliver(emptyTick(120));
    expect(link.session.queued).toBe(0);
    // 重新攒够缓冲才走。
    expect(link.session.planTicks()).toBe(0);
    expect(link.session.sendInput(INPUT, 0)).toBeGreaterThan(0);

    for (let i = 0; i < 60; i++) {
      server.step();
      frame(link, [server.tick(0)]);
    }
    while (link.session.queued > 0) expect(link.session.applyNextTick().ok).toBe(true);
    expect(link.session.replica).toBe(fresh);
    expect(fresh.tick).toBe(210);
    expectMatchesDefinition(fresh, server, 0);
    expect(link.session.wantsReconnect).toBe(false);
  });

  it('同一条连接上又来一份底稿：排着队的旧补丁全部不要', () => {
    const link = fakeLink();
    enterMatch(link);
    const first = link.session.replica;
    for (const tick of [1, 2, 3]) link.deliver(emptyTick(tick));
    expect(link.session.queued).toBe(3);
    link.session.receive(beginText);
    expect(link.session.replica).not.toBe(first);
    expect(link.session.queued).toBe(0);
    expect(link.session.replica!.tick).toBe(0);
    // 新底稿以后又要先攒够。
    link.deliver(emptyTick(1));
    expect(link.session.planTicks()).toBe(0);
    link.deliver(emptyTick(2));
    expect(link.session.planTicks()).toBe(1);
  });

  it('连回来时口令已经作废（成了新人、没有座位）：手里那份旧对局作废，等下一局', () => {
    const link = fakeLink();
    enterMatch(link);
    expect(link.session.replica).not.toBeNull();
    link.session.closed();
    link.session.opened();
    link.deliver(welcome(4, false, 'tok-new'));
    link.deliver(room('playing', [player(1, '乙', { host: true, seat: 1 }), player(4, '甲')], 4));
    expect(link.session.replica).toBeNull();
    expect(link.session.seat).toBeNull();
    expect(link.session.matchId).toBeNull();
    expect(link.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    expect(link.session.token).toBe('tok-new');
  });

  it('连回来时那一局已经打完：ended，旧的复制品留着（没有结算数据）', () => {
    const link = fakeLink();
    enterMatch(link);
    const old = link.session.replica;
    link.session.closed();
    link.session.opened();
    link.deliver(welcome(0, true));
    link.deliver(room('ended', [player(0, '甲', { host: true, seat: 0 })]));
    expect(link.session.phase).toBe('ended');
    expect(link.session.replica).toBe(old);
    expect(link.session.over).toBeNull();
    expect(link.session.planTicks()).toBe(0);
  });
});

describe('打完再开一局', () => {
  it('over → 名单 ended → 名单 lobby → 第二份 begin：复制品换了新的，队列清空，座位和对局编号是新的', () => {
    const link = fakeLink();
    enterMatch(link);
    const first = link.session.replica!;
    for (const tick of [1, 2, 3, 4]) link.deliver(emptyTick(tick));
    expect(frame(link, [])).toBe(1);

    const over = { t: 'over', matchId: 880031, tick: 4, winnerSeat: 2, standings: [{ seat: 2, name: '丙', rank: 1, kills: 4, classId: 'bloodpact' }, { seat: 0, name: '甲', rank: 2, kills: 1, classId: null }] };
    link.deliver(over);
    expect(link.session.over).toEqual(over);
    // 名单还没变成 ended：阶段跟着名单走；剩下的几条补丁照样打完（镜头转到冠军身上的那几步）。
    expect(link.session.phase).toBe('playing');
    link.deliver(room('ended', [player(0, '甲', { host: true, seat: 0 })]));
    expect(link.session.phase).toBe('ended');
    expect(link.session.replica).toBe(first);
    while (link.session.queued > 0) expect(link.session.applyNextTick().ok).toBe(true);
    expect(first.tick).toBe(4);
    expect(link.session.again()).toBe(true);

    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    expect(link.session.phase).toBe('lobby');
    expect(link.session.replica).toBeNull();
    expect(link.session.over).toBeNull();
    expect(link.session.seat).toBeNull();
    expect(link.session.matchId).toBeNull();
    expect(link.session.focus).toBe(-1);
    expect(link.session.planTicks()).toBe(0);
    expect(link.session.pick('mist')).toBe(true);

    const second = matchServer(53, 424242);
    link.session.receive(JSON.stringify(second.begin(2)));
    link.deliver(room('playing', [player(0, '甲', { host: true, seat: 2, classId: 'mist', ready: true })]));
    const replica = link.session.replica!;
    expect(replica).not.toBe(first);
    expect(link.session.seat).toBe(2);
    expect(link.session.matchId).toBe(424242);
    expect(link.session.focus).toBe(2);
    expect(link.session.queued).toBe(0);
    expect(link.session.over).toBeNull();
    expect(link.session.phase).toBe('playing');
    // 第二局照常走，流水号接着上一局的往下编。
    const seqBefore = link.session.sendInput(INPUT, 0);
    for (let i = 0; i < 30; i++) {
      second.step();
      frame(link, [second.tick(2)]);
    }
    while (link.session.queued > 0) expect(link.session.applyNextTick().ok).toBe(true);
    expectMatchesDefinition(link.session.replica, second, 2);
    expect(link.session.sendInput(INPUT, 0)).toBe(seqBefore + 1);
  });
});

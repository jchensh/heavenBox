/**
 * 房间：进门、选职业、开战、打完、再来一局（docs/lan-versus.md 第 5.1 节的每一条），和乱发、猛发的人怎么处理。
 * 对局本身怎么走在 net-room-match.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { BOT_NAMES, CLASS_IDS } from '../../sim/config.ts';
import { NET_PROTOCOL, REFUSE } from '../net-protocol.ts';
import { ROOM_CLOSE, ROOM_DEFAULTS, ROOM_NOTICE } from '../net-room.ts';
import { type FakeClient, STEP_MS, createHarness, quickSim, spySim, startWith } from './net-room-harness.ts';

const names = (c: FakeClient) => c.last('room')!.players.map((p) => p.name);

describe('默认的数', () => {
  it('和文档写的一样', () => {
    expect(ROOM_DEFAULTS).toEqual({
      ticksPerSecond: 60, helloTimeoutMs: 5000, silenceTimeoutMs: 10_000, reconnectGraceMs: 60_000,
      inputQueue: 4, floodPerSecond: 120, badMessagesInRow: 20, seats: 8, afterEndTicks: 180, catchUpTicks: 5,
      stallMs: 2000, perAddress: 2, beginGapMs: 1000, resumesPerMinute: 12,
    });
  });
});

describe('进门', () => {
  it('第一个人：先 welcome（编号、口令、是房主、成品版本），紧接着 room', () => {
    const h = createHarness();
    const a = h.join('甲');
    expect(a.messages.map((m) => m.t)).toEqual(['welcome', 'room']);
    const welcome = a.last('welcome')!;
    expect(welcome).toEqual({ t: 'welcome', protocol: NET_PROTOCOL, release: 'test-release', you: 1, token: welcome.token, host: true });
    expect(welcome.token).toMatch(/^[0-9a-f]{48}$/);
    expect(a.last('room')).toEqual({
      t: 'room', phase: 'lobby', you: 1,
      players: [{ id: 1, name: '甲', classId: null, ready: false, connected: true, host: true, seat: null }],
    });
    expect(a.closed).toBeNull();
  });

  it('第二个人进来：两个人都收到新的 room，各自的 you 不同；后来的不是房主', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    expect(b.last('welcome')).toMatchObject({ you: 2, host: false });
    expect(a.all('room')).toHaveLength(2);
    expect(a.last('room')!.you).toBe(1);
    expect(b.last('room')!.you).toBe(2);
    expect(a.last('room')!.players).toEqual(b.last('room')!.players);
    expect(a.last('room')!.players.map((p) => [p.id, p.name, p.host])).toEqual([[1, '甲', true], [2, '乙', false]]);
  });

  it('协议版本不对：refuse(protocol) 然后断开，房间里没有他', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙', { protocol: NET_PROTOCOL + 1 });
    expect(b.messages).toEqual([{ t: 'refuse', reason: REFUSE.protocol, text: expect.any(String) }]);
    expect(b.closed).toEqual({ code: ROOM_CLOSE.refused, reason: REFUSE.protocol });
    expect(names(a)).toEqual(['甲']);
    expect(h.room.snapshot().connections).toBe(1);
  });

  it('成品版本对不上：refuse(build)；有一边是空串就不核对', () => {
    const h = createHarness();
    const old = h.join('旧', { build: 'old-release' });
    expect(old.last('refuse')).toMatchObject({ reason: REFUSE.build });
    expect(old.last('refuse')!.text).toContain('刷新');
    expect(old.closed?.code).toBe(ROOM_CLOSE.refused);
    expect(h.join('空', { build: '' }).last('welcome')).toBeDefined();

    const any = createHarness({ release: '' });
    expect(any.join('甲', { build: 'whatever' }).last('welcome')).toMatchObject({ release: '' });
  });

  it('第一句不是 hello、或者读不懂：refuse(bad-hello) 然后断开', () => {
    const h = createHarness();
    for (const first of [{ t: 'ping', at: 1 }, { t: 'start' }, 'not json', '{"t":"hello"}', '']) {
      const c = h.connect();
      c.send(first);
      expect(c.messages).toEqual([{ t: 'refuse', reason: REFUSE.badHello, text: expect.any(String) }]);
      expect(c.closed?.code).toBe(ROOM_CLOSE.refused);
      // 断开以后再发什么都没有反应。
      c.hello('甲');
      expect(c.messages).toHaveLength(1);
    }
    expect(h.room.snapshot()).toMatchObject({ connections: 0, players: [] });
  });

  it('5 秒内没报到：refuse(bad-hello)；差一点到 5 秒的还来得及', () => {
    const h = createHarness();
    const slow = h.connect();
    const late = h.connect();
    h.wait(4999);
    expect(slow.closed).toBeNull();
    slow.hello('慢');
    expect(slow.last('welcome')).toBeDefined();
    h.advance(1);
    expect(late.last('refuse')).toMatchObject({ reason: REFUSE.badHello });
    expect(late.closed?.code).toBe(ROOM_CLOSE.refused);
  });

  it('过了 5 秒才到的 hello（房间还没来得及看表）也不认', () => {
    const h = createHarness();
    const late = h.connect();
    h.time += 5001;
    late.hello('晚');
    expect(late.messages).toEqual([{ t: 'refuse', reason: REFUSE.badHello, text: expect.any(String) }]);
    expect(late.closed?.code).toBe(ROOM_CLOSE.refused);
  });

  it('房间满了（8 个人）：refuse(full)；有人走了就能进', () => {
    const h = createHarness();
    const eight = ['一', '二', '三', '四', '五', '六', '七', '八'].map((n) => h.join(n));
    const ninth = h.join('九');
    expect(ninth.last('refuse')).toMatchObject({ reason: REFUSE.full });
    expect(ninth.closed?.code).toBe(ROOM_CLOSE.refused);
    expect(names(eight[0]!)).toHaveLength(8);
    eight[3]!.leave();
    expect(h.join('九').last('welcome')).toBeDefined();
    expect(names(eight[0]!)).toEqual(['一', '二', '三', '五', '六', '七', '八', '九']);
  });

  it('名字：洗干净、不重名、不许用电脑和怪的名字、空的叫“玩家N”', () => {
    const h = createHarness();
    const a = h.join('  阿\u200b甲\u202e  ');
    h.join('阿甲');
    h.join('ＡＢＣ');
    h.join('abc');
    h.join(BOT_NAMES[0]!);
    h.join('');
    h.join('凋零风暴');
    expect(names(a)).toEqual(['阿甲', '阿甲2', 'ＡＢＣ', 'abc2', `${BOT_NAMES[0]!}2`, '玩家6', '凋零风暴2']);
    for (const name of names(a)) expect(Array.from(name).length).toBeLessThanOrEqual(8);
  });

  it('口令：每人一个、互不相同、48 个十六进制字符（192 位）、只发给本人', () => {
    const h = createHarness();
    const clients = ['甲', '乙', '丙', '丁'].map((n) => h.join(n));
    const tokens = clients.map((c) => c.token);
    expect(new Set(tokens).size).toBe(4);
    for (const t of tokens) expect(t).toMatch(/^[0-9a-f]{48}$/);
    expect(h.leaks).toEqual([]);
    // 口令全是从传进来的安全随机数里取的：每人 6 个数。
    expect(h.random.calls).toBe(4 * 6);
  });

  it('ping → pong，原样带回 at', () => {
    const h = createHarness();
    const a = h.join('甲');
    h.time += 250;
    a.send({ t: 'ping', at: 123.5 });
    expect(a.last('pong')).toEqual({ t: 'pong', at: 123.5, now: h.time });
  });

  it('已经报到过了再发 hello：不理', () => {
    const h = createHarness();
    const a = h.join('甲');
    const before = a.count;
    a.hello('改名');
    a.hello('改名', { protocol: 99 });
    expect(a.count).toBe(before);
    expect(a.closed).toBeNull();
    expect(names(a)).toEqual(['甲']);
  });
});

describe('选职业和开战', () => {
  it('pick = 准备好了；pick null = 取消；重复发同样的不算错也不重发 room', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    b.send({ t: 'pick', classId: 'gale' });
    expect(a.last('room')!.players[1]).toMatchObject({ classId: 'gale', ready: true });
    const rooms = a.all('room').length;
    b.send({ t: 'pick', classId: 'gale' });
    expect(a.all('room')).toHaveLength(rooms);
    b.send({ t: 'pick', classId: 'mist' });
    expect(a.last('room')!.players[1]).toMatchObject({ classId: 'mist', ready: true });
    b.send({ t: 'pick', classId: null });
    expect(a.last('room')!.players[1]).toMatchObject({ classId: null, ready: false });
    b.send({ t: 'pick', classId: null });
    expect(a.all('room')).toHaveLength(rooms + 2);
    // 不认识的职业：整条读不懂，不理。
    b.send({ t: 'pick', classId: 'wizard' });
    expect(a.all('room')).toHaveLength(rooms + 2);
    expect(b.closed).toBeNull();
  });

  it('start 只认房主，而且房主自己要准备好', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    b.send({ t: 'pick', classId: 'gale' });
    b.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('lobby');
    a.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('lobby');
    a.send({ t: 'pick', classId: 'cleaver' });
    a.send({ t: 'pick', classId: null });
    a.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('lobby');
    expect(a.last('begin')).toBeUndefined();
    a.send({ t: 'pick', classId: 'cleaver' });
    a.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('playing');
  });

  it('开战：有座位的人先收到 begin，再是所有人的 room；真人按进来的先后坐 0、1、2 号；没准备的随机发职业；空位电脑补满 8 人', () => {
    const h = createHarness();
    const [a, b, c] = startWith(h, ['甲', '乙', '丙'], ['bloodpact', null, 'mist']);
    for (const [seat, client] of [a, b, c].entries()) {
      const tail = client!.messages.slice(-2);
      expect(tail.map((m) => m.t)).toEqual(['begin', 'room']);
      const begin = client!.last('begin')!;
      expect(begin).toMatchObject({ seat, tick: 0, matchId: h.header().matchId });
      expect(begin.base.fighters).toHaveLength(8);
      expect(begin.base.fighters.slice(0, 3).map((f) => f.name)).toEqual(['甲', '乙', '丙']);
      expect(begin.base.focus).toBe(seat);
    }
    const room = a!.last('room')!;
    expect(room.phase).toBe('playing');
    expect(room.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(room.players[0]!.classId).toBe('bloodpact');
    expect(room.players[2]!.classId).toBe('mist');
    // 没准备的那个人拿到了一个职业（房间抽的），但“准备好了”还是 false。
    expect(CLASS_IDS).toContain(room.players[1]!.classId);
    expect(room.players[1]!.ready).toBe(false);
    const head = h.header();
    expect(head.options).toMatchObject({ humanCount: 3, humanNames: ['甲', '乙', '丙'], classes: 'auto' });
    expect(head.options.humanClasses).toEqual(['bloodpact', room.players[1]!.classId, 'mist']);
    expect(a!.last('begin')!.base.fighters.slice(0, 3).map((f) => f.classId)).toEqual(head.options.humanClasses);
  });

  it('种子、对局编号、密钥各取各的随机数；对外的编号不是种子', () => {
    const h = createHarness();
    const before = h.random.calls;
    const [a] = startWith(h, ['甲']);
    // 1 个口令（6）之后：种子 1 + 编号 1 + 密钥 8。人人都选了职业，不用抽。
    expect(before).toBe(0);
    expect(h.random.calls).toBe(6 + 10);
    const head = h.header();
    expect(head.matchId).not.toBe(head.options.seed);
    expect(a!.last('begin')!.matchId).toBe(head.matchId);
    expect(a!.last('begin')!.base.seed).toBe(head.matchId);
    expect(head.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('对局中：pick / start / again 不理；中途进来的人只收到 welcome 和 room（没有座位、没有 begin、没有 tick）', () => {
    const h = createHarness();
    const [a, b] = startWith(h, ['甲', '乙']);
    h.steps(3);
    const rooms = a!.all('room').length;
    b!.send({ t: 'pick', classId: 'mist' });
    a!.send({ t: 'start' });
    a!.send({ t: 'again' });
    expect(a!.all('room')).toHaveLength(rooms);
    expect(a!.all('begin')).toHaveLength(1);

    const late = h.join('丙');
    expect(late.messages.map((m) => m.t)).toEqual(['welcome', 'room']);
    expect(late.last('room')!.phase).toBe('playing');
    expect(late.last('room')!.players.map((p) => p.seat)).toEqual([0, 1, null]);
    late.send({ t: 'pick', classId: 'mist' });
    late.input({ moveX: 1 });
    h.steps(5);
    expect(late.ticks).toBe(0);
    expect(late.last('begin')).toBeUndefined();
    expect(late.last('room')!.players[2]).toMatchObject({ classId: null, ready: false });
    expect(a!.ticks).toBe(8);
    expect(late.closed).toBeNull();
  });

  it('开局时规则出错：留在选职业，所有人收到一句提示，下一次还能开', () => {
    const sim = spySim();
    const h = createHarness({ sim });
    const a = h.join('甲');
    const b = h.join('乙');
    a.send({ t: 'pick', classId: 'cleaver' });
    sim.failCreate = true;
    a.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('lobby');
    expect(b.last('notice')).toMatchObject({ kind: ROOM_NOTICE.startFailed });
    expect(h.reports.map((r) => r[0])).toEqual(['start-failed']);
    expect(h.logs).toHaveLength(0);
    a.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('playing');
  });

  it('安全随机数坏了（给的全是 0，或者不是整数）：开不了局，不会带着坏密钥悄悄开', () => {
    for (const bad of [0, 1.5, -1, 2 ** 32]) {
      let broken = false;
      const h = createHarness({ tweak: (o) => void (o.secureRandom = { uint32: () => (broken ? bad : 0x89abcdef) }) });
      const a = h.join('甲');
      a.send({ t: 'pick', classId: 'cleaver' });
      broken = true;
      a.send({ t: 'start' });
      expect(h.room.snapshot().phase).toBe('lobby');
      expect(a.last('notice')).toMatchObject({ kind: ROOM_NOTICE.startFailed });
      expect(h.reports.map((r) => r[0])).toEqual(['start-failed']);
      expect(h.logs).toHaveLength(0);
      broken = false;
      a.send({ t: 'start' });
      expect(h.room.snapshot().phase).toBe('playing');
    }
  });
});

describe('打完和再来一局', () => {
  const END = 20;
  const TAIL = 6;
  const play = () => {
    const h = createHarness({ sim: quickSim(END, 1), tunables: { afterEndTicks: TAIL } });
    const [a, b] = startWith(h, ['甲', '乙'], ['cleaver', null]);
    const late = h.join('丙');
    h.steps(END + TAIL);
    return { h, a: a!, b: b!, late };
  };

  it('打完：所有人（含没座位等着的）收到 over 和 room(ended)，表停了', () => {
    const { h, a, late } = play();
    for (const c of [a, late]) {
      expect(c.messages.slice(-2).map((m) => m.t)).toEqual(['over', 'room']);
      expect(c.last('room')!.phase).toBe('ended');
      expect(c.last('room')!.players.map((p) => p.seat)).toEqual([0, 1, null]);
    }
    const over = a.last('over')!;
    expect(over).toMatchObject({ matchId: h.header().matchId, tick: END, winnerSeat: 1 });
    expect(over.standings).toHaveLength(8);
    expect(over.standings[0]).toMatchObject({ seat: 1, name: '乙', rank: 1 });
    expect(over.standings.map((s) => s.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(h.steps(30)).toBe(0);
    expect(a.ticks).toBe(END + TAIL);
    expect(h.room.snapshot()).toMatchObject({ phase: 'ended', matchId: null, matchTick: null });
  });

  it('打完以后：pick / start / 操作不理；again 只认房主', () => {
    const { h, a, b, late } = play();
    const rooms = a.all('room').length;
    b.send({ t: 'again' });
    late.send({ t: 'again' });
    b.send({ t: 'pick', classId: 'mist' });
    a.send({ t: 'start' });
    a.input({ moveX: 1 });
    expect(a.all('room')).toHaveLength(rooms);
    expect(h.room.snapshot().phase).toBe('ended');
  });

  it('房主发 again：所有人回到 lobby，职业、准备、座位都清掉；等着的人这时可以选职业；再开的一局是全新的', () => {
    const { h, a, b, late } = play();
    a.send({ t: 'again' });
    for (const c of [a, b, late]) {
      expect(c.last('room')).toMatchObject({ phase: 'lobby' });
      expect(c.last('room')!.players.map((p) => [p.classId, p.ready, p.seat])).toEqual([[null, false, null], [null, false, null], [null, false, null]]);
    }
    late.send({ t: 'pick', classId: 'mist' });
    expect(a.last('room')!.players[2]).toMatchObject({ classId: 'mist', ready: true });
    a.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('lobby');
    a.send({ t: 'pick', classId: 'gale' });
    a.send({ t: 'start' });
    expect(late.last('begin')).toMatchObject({ seat: 2, tick: 0 });
    expect(a.all('begin')).toHaveLength(2);
    expect(h.logs).toHaveLength(2);
    const [first, second] = [h.header(0), h.header(1)];
    expect(second.options.seed).not.toBe(first.options.seed);
    expect(second.matchId).not.toBe(first.matchId);
    expect(second.key).not.toBe(first.key);
    expect(second.options.humanNames).toEqual(['甲', '乙', '丙']);
    expect(h.steps(4)).toBe(4);
    expect(late.ticks).toBe(4);
  });
});

describe('房主换人', () => {
  it('没开打时房主走了：最早进来的那个人当场当房主，所有人收到提示和新的 room', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    const c = h.join('丙');
    a.leave();
    expect(b.last('notice')).toEqual({ t: 'notice', kind: ROOM_NOTICE.host, text: expect.stringContaining('乙') });
    expect(c.last('room')!.players.map((p) => [p.name, p.host])).toEqual([['乙', true], ['丙', false]]);
    // 新房主能开战，老规矩照旧：自己要准备好。
    c.send({ t: 'pick', classId: 'gale' });
    c.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('lobby');
    b.send({ t: 'pick', classId: 'gale' });
    b.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('playing');
    expect(b.last('begin')!.seat).toBe(0);
  });

  it('不是房主的人走了：房主不变，没有换房主的提示', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    b.leave();
    expect(a.last('notice')).toBeUndefined();
    expect(a.last('room')!.players).toEqual([expect.objectContaining({ name: '甲', host: true })]);
  });

  it('对局中房主掉线：60 秒内房主还是他；过了 60 秒换成下一个人', () => {
    const h = createHarness({ sim: quickSim(100_000) });
    const [a, b] = startWith(h, ['甲', '乙']);
    h.steps(3);
    a!.leave();
    expect(b!.last('room')!.players.map((p) => [p.name, p.host, p.connected])).toEqual([['甲', true, false], ['乙', false, true]]);
    // 乙每秒吱一声（不然 10 秒没消息他自己也会被当成掉线）。
    for (let second = 0; second < 59; second++) {
      h.advance(1000);
      b!.send({ t: 'ping', at: second });
    }
    expect(b!.last('room')!.players).toHaveLength(2);
    h.advance(1000);
    expect(b!.last('room')!.players.map((p) => [p.name, p.host, p.seat])).toEqual([['乙', true, 1]]);
    expect(b!.all('notice').map((n) => n.kind)).toEqual([ROOM_NOTICE.left, ROOM_NOTICE.host]);
  });

  it('打完以后房主走了：当场换人，新房主可以点再来一局', () => {
    const h = createHarness({ sim: quickSim(10), tunables: { afterEndTicks: 2 } });
    const [a, b] = startWith(h, ['甲', '乙']);
    h.steps(12);
    expect(h.room.snapshot().phase).toBe('ended');
    a!.leave();
    expect(b!.last('room')!.players.map((p) => [p.name, p.host])).toEqual([['乙', true]]);
    b!.send({ t: 'again' });
    expect(b!.last('room')).toMatchObject({ phase: 'lobby' });
  });

  it('对局中掉线、打完时还没回来的房主：发 over 的那一刻去掉，换人', () => {
    const h = createHarness({ sim: quickSim(10), tunables: { afterEndTicks: 2 } });
    const [a, b] = startWith(h, ['甲', '乙']);
    h.steps(3);
    a!.leave();
    h.steps(9);
    expect(b!.messages.slice(-3).map((m) => m.t)).toEqual(['over', 'notice', 'room']);
    expect(b!.last('room')).toMatchObject({ phase: 'ended', players: [{ name: '乙', host: true, seat: 1 }] });
    // 他的口令已经作废：再进来是新人。
    const again = h.join('甲', { token: a!.token });
    expect(again.last('welcome')!.you).toBe(3);
    expect(again.token).not.toBe(a!.token);
  });
});

describe('乱发和猛发', () => {
  it('一秒 120 条没事，第 121 条：refuse(flood) 然后断开；什么消息都算数', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    for (let i = 0; i < 119; i++) a.send({ t: 'ping', at: i });
    expect(a.closed).toBeNull();
    expect(a.all('pong')).toHaveLength(119);
    a.send({ t: 'ping', at: 0 });
    expect(a.last('refuse')).toMatchObject({ reason: REFUSE.flood });
    expect(a.closed).toEqual({ code: ROOM_CLOSE.refused, reason: REFUSE.flood });
    expect(names(b)).toEqual(['乙']);
    a.send({ t: 'ping', at: 0 });
    expect(a.all('pong')).toHaveLength(119);
  });

  it('量的是“任意一秒”：发满 120 条，过了一秒又能发 120 条', () => {
    const h = createHarness();
    const a = h.join('甲');
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < (round === 0 ? 119 : 120); i++) a.send({ t: 'ping', at: i });
      expect(a.closed).toBeNull();
      h.time += 1000;
    }
    // 均匀地每秒 119 条，发多久都没事。
    for (let i = 0; i < 600; i++) {
      h.time += 1000 / 119;
      a.send({ t: 'ping', at: i });
    }
    expect(a.closed).toBeNull();
  });

  it('读不懂的消息也算进“一秒几条”', () => {
    const h = createHarness({ tunables: { badMessagesInRow: 1000 } });
    const a = h.join('甲');
    for (let i = 0; i < 119; i++) a.send('garbage');
    expect(a.closed).toBeNull();
    a.send('garbage');
    expect(a.last('refuse')).toMatchObject({ reason: REFUSE.flood });
  });

  it('还没报到的连接猛发也一样断开', () => {
    const h = createHarness({ tunables: { floodPerSecond: 3 } });
    const c = h.connect();
    c.hello('甲');
    c.send({ t: 'ping', at: 1 });
    c.send({ t: 'ping', at: 2 });
    expect(c.closed).toBeNull();
    c.send({ t: 'ping', at: 3 });
    expect(c.last('refuse')).toMatchObject({ reason: REFUSE.flood });
  });

  it('读不懂的消息：不理；连着 20 条才断开，中间夹一条看得懂的就重新数', () => {
    const h = createHarness();
    const a = h.join('甲');
    const junk = ['', 'x', '[]', 'null', '{"t":"nope"}', '{"t":"in","seq":-1,"input":{}}', '{"t":"pick","classId":7}', `{"t":"ping","at":"${'9'.repeat(3000)}"}`];
    for (let i = 0; i < 19; i++) a.send(junk[i % junk.length]!);
    expect(a.closed).toBeNull();
    a.send({ t: 'ping', at: 1 });
    for (let i = 0; i < 19; i++) a.send(junk[i % junk.length]!);
    expect(a.closed).toBeNull();
    expect(a.all('pong')).toHaveLength(1);
    a.send(junk[0]!);
    expect(a.closed).toEqual({ code: ROOM_CLOSE.garbage, reason: expect.any(String) });
    expect(h.room.snapshot().players).toEqual([]);
  });

  it('不是文字的东西、带陷阱的东西：receive 不抛错', () => {
    const h = createHarness();
    const a = h.join('甲');
    const odd: unknown[] = [undefined, null, 42, {}, [], new Uint8Array(4), { toString: () => { throw new Error('x'); } }, '{"t":"in","seq":1,"input":{"__proto__":{"dash":true}}}'];
    for (const thing of odd) expect(() => a.peer.receive(thing as string)).not.toThrow();
    expect(a.closed).toBeNull();
    expect(h.reports).toEqual([]);
  });

  it('10 秒没收到某个人的任何消息：按断开处理', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    for (let i = 0; i < 9; i++) {
      h.advance(1000);
      a.send({ t: 'ping', at: i });
    }
    expect(b.closed).toBeNull();
    h.advance(1000);
    expect(b.closed).toEqual({ code: ROOM_CLOSE.silent, reason: expect.any(String) });
    expect(a.closed).toBeNull();
    expect(names(a)).toEqual(['甲']);
  });

  it('连接断了以后 disconnected 多调几次、再来消息：都没事', () => {
    const h = createHarness();
    const a = h.join('甲');
    const b = h.join('乙');
    b.leave();
    b.leave();
    b.send({ t: 'ping', at: 1 });
    b.send({ t: 'start' });
    expect(names(a)).toEqual(['甲']);
    expect(a.all('room')).toHaveLength(3);
    expect(h.reports).toEqual([]);
  });

  it('pump 在没有对局时返回 0；STEP_MS 是六十分之一秒', () => {
    const h = createHarness();
    h.join('甲');
    expect(h.advance(1000)).toBe(0);
    expect(STEP_MS * 60).toBeCloseTo(1000, 9);
  });
});

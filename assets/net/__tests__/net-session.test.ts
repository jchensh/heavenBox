/**
 * 会话（net-session.ts）的“对话”那一半：进门、房间、给界面的那一份状态、三条命令、ping、掉线、乱七八糟的消息。
 * 对局里的那一半（底稿、补丁、排队、操作）在 net-session-ticks.test.ts。
 * 服务器是假的：一条条手写的消息。
 */
import { describe, expect, it } from 'vitest';
import type { HudNet } from '../../shared/royale-protocol.ts';
import { lobbyNoteText, lobbyStage, matchStarted } from '../../ui/net-lobby.ts';
import { NET_PROTOCOL, REFUSE } from '../net-protocol.ts';
import { ROOM_CLOSE } from '../net-room.ts';
import { type SessionHudNet, CLOSE_REPLACED, REFUSED_REPLACED, SESSION_DEFAULTS } from '../net-session.ts';
import { enterLobby, fakeLink, player, room, welcome } from './net-session-fake.ts';

describe('进门', () => {
  it('连上就发 hello：协议版本、成品版本、名字、宽高比；没有口令就不带', () => {
    const link = fakeLink({ name: '小明', aspect: 2, build: 'abcdef123456' });
    expect(link.wire).toEqual([]);
    link.session.opened();
    expect(link.wire.length).toBe(1);
    expect(JSON.parse(link.wire[0]!)).toEqual({ t: 'hello', protocol: NET_PROTOCOL, build: 'abcdef123456', name: '小明', aspect: 2 });
    expect(link.take()).toEqual([{ t: 'hello', protocol: NET_PROTOCOL, build: 'abcdef123456', name: '小明', aspect: 2 }]);
    expect(link.session.token).toBe('');
  });

  it('传进来的口令第一次进门就带上；宽高比收进 1 ～ 2.4', () => {
    const link = fakeLink({ token: 'saved-token', aspect: 9 });
    link.session.opened();
    expect(link.take()).toEqual([{ t: 'hello', protocol: NET_PROTOCOL, build: 'abcdef123456', name: '甲', aspect: 2.4, token: 'saved-token' }]);
  });

  it('welcome 给的口令记下来，断了再连时带上；名字换成服务器收拾过的', () => {
    const link = fakeLink({ name: '  甲  ' });
    link.session.opened();
    link.deliver(welcome(3, false, 'tok-A'));
    link.deliver(room('lobby', [player(0, '乙', { host: true }), player(3, '甲2')], 3));
    expect(link.session.token).toBe('tok-A');
    expect(link.session.you).toBe(3);
    expect(link.session.name).toBe('甲2');
    link.take();
    link.session.closed();
    link.session.opened();
    const hello = link.takeOf('hello');
    expect(hello).toEqual([{ t: 'hello', protocol: NET_PROTOCOL, build: 'abcdef123456', name: '甲2', aspect: 16 / 9, token: 'tok-A' }]);
  });

  it('想叫的名字特别长：hello 里只带前 64 个字（再长整条会超过服务器的长度上限，进不了门）', () => {
    const link = fakeLink({ name: '很长的名字'.repeat(300) });
    link.session.opened();
    // take() 会拿服务器的读法过一遍：读不懂就抛错。
    const hello = link.takeOf('hello');
    expect(hello).toHaveLength(1);
    expect(hello[0]!.name).toBe('很长的名字'.repeat(300).slice(0, 64));
    expect(link.wire[0]!.length).toBeLessThan(300);
  });

  it('连接没开着的时候一个字都不发', () => {
    const link = fakeLink();
    // fakeLink 的 send 在连接没开着时会抛错，所以下面这些只要不抛就说明没发。
    link.session.pick('gale');
    link.session.start();
    link.session.again();
    link.session.update();
    link.session.sendInput({ moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' }, 0);
    enterLobby(link);
    link.session.closed();
    link.advance(3000);
    link.session.update();
    link.session.pick('gale');
    link.session.start();
    expect(link.wire.filter((text) => !text.includes('"hello"') && !text.includes('"ping"'))).toEqual([]);
  });
});

describe('走到哪一步（五条约定）', () => {
  it('还没收到 welcome 是 connecting；welcome 到了、名单还没到也还是 connecting；名单到了是 lobby', () => {
    const link = fakeLink();
    expect(link.session.phase).toBe('connecting');
    expect(link.session.hudNet()).toEqual({ phase: 'connecting', host: false, waiting: false, players: [], notice: '', pingMs: -1 });
    link.session.opened();
    expect(link.session.phase).toBe('connecting');
    link.deliver(welcome(0, true));
    expect(link.session.phase).toBe('connecting');
    expect(lobbyStage(link.session.hudNet(), false, false)).toBe('connecting');
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    expect(link.session.phase).toBe('lobby');
    expect(link.session.hudNet()).toEqual({
      phase: 'lobby', host: true, waiting: false, notice: '', pingMs: -1,
      players: [{ name: '甲', classId: null, ready: false, connected: true, host: true, self: true }],
    });
    expect(lobbyStage(link.session.hudNet(), false, false)).toBe('picking');
  });

  it('从没进过门就断了：还是 connecting（界面上是“正在进房间”）', () => {
    const link = fakeLink();
    link.session.opened();
    link.session.closed();
    expect(link.session.phase).toBe('connecting');
    link.session.opened();
    expect(link.session.phase).toBe('connecting');
  });

  it('进过房间以后断开是 lost，重连的路上一直是 lost，新名单到了才回来；名单在掉线时留着', () => {
    const link = fakeLink();
    enterLobby(link, [player(0, '甲', { host: true, classId: 'gale', ready: true }), player(1, '乙')]);
    link.session.closed();
    expect(link.session.phase).toBe('lost');
    expect(lobbyStage(link.session.hudNet(), true, false)).toBe('offline');
    expect(link.session.hudNet().players.map((p) => p.name)).toEqual(['甲', '乙']);
    link.session.opened();
    expect(link.session.phase).toBe('lost');
    link.deliver(welcome(0, true));
    expect(link.session.phase).toBe('lost');
    link.deliver(room('lobby', [player(0, '甲', { host: true, classId: 'gale', ready: true }), player(1, '乙')]));
    expect(link.session.phase).toBe('lobby');
    expect(lobbyStage(link.session.hudNet(), true, false)).toBe('ready-host');
  });

  it('被拒：refused，notice 是服务器给的那句话；断开以后还是 refused，也不要求重连', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver({ t: 'refuse', reason: REFUSE.build, text: '版本不一样，请刷新页面' });
    expect(link.session.phase).toBe('refused');
    expect(link.session.refusedReason).toBe('build');
    expect(link.session.hudNet().notice).toBe('版本不一样，请刷新页面');
    expect(lobbyStage(link.session.hudNet(), false, false)).toBe('refused');
    expect(lobbyNoteText('refused', link.session.hudNet())).toBe('版本不一样，请刷新页面');
    link.session.closed();
    expect(link.session.phase).toBe('refused');
    link.advance(60_000);
    expect(link.session.update()).toBe(false);
    expect(link.session.wantsReconnect).toBe(false);
    expect(link.session.hudNet().notice).toBe('版本不一样，请刷新页面');
    // 连接的主人要是自己再连一次，就从头来。
    link.session.opened();
    expect(link.session.phase).toBe('connecting');
    expect(link.session.refusedReason).toBe('');
  });

  it('进过房间以后被请出去（比如版本换了）：也是 refused', () => {
    const link = fakeLink();
    enterLobby(link);
    link.deliver({ t: 'refuse', reason: REFUSE.build, text: '版本换了，请刷新页面' });
    link.session.closed();
    expect(link.session.phase).toBe('refused');
    expect(link.session.hudNet().notice).toBe('版本换了，请刷新页面');
  });

  it('进了门以后因为发得太快被断开：不算被拒（位置和口令都还在），要求重连，那句话照样给玩家看几秒', () => {
    const link = fakeLink();
    enterLobby(link);
    link.deliver({ t: 'refuse', reason: REFUSE.flood, text: '消息发得太多太快，连接已断开。' });
    expect(link.session.refusedReason).toBe('');
    expect(link.session.wantsReconnect).toBe(true);
    expect(link.session.update()).toBe(true);
    link.session.closed();
    expect(link.session.phase).toBe('lost');
    expect(link.session.hudNet().notice).toBe('消息发得太多太快，连接已断开。');
    link.take();
    link.session.opened();
    expect(link.takeOf('hello')[0]!.token).toBe('tok-1');
    expect(link.session.wantsReconnect).toBe(false);
  });

  it('被别的窗口顶掉（关闭的原因码是 4002）：算被拒，不要求重连，给一句说明；别的原因码照常是掉线', () => {
    expect(CLOSE_REPLACED).toBe(ROOM_CLOSE.replaced);
    const link = fakeLink();
    enterLobby(link);
    link.session.closed(CLOSE_REPLACED);
    expect(link.session.phase).toBe('refused');
    expect(link.session.refusedReason).toBe(REFUSED_REPLACED);
    expect(link.session.hudNet().notice).toContain('另一个窗口');
    expect(lobbyStage(link.session.hudNet(), false, false)).toBe('refused');
    link.advance(60_000);
    expect(link.session.update()).toBe(false);
    expect(link.session.wantsReconnect).toBe(false);
    // 玩家自己要再连（比如点了“重新进入”）：从头来，口令还带着。
    link.take();
    link.session.opened();
    expect(link.session.refusedReason).toBe('');
    expect(link.takeOf('hello')[0]!.token).toBe('tok-1');

    for (const code of [undefined, 1000, 1006, ROOM_CLOSE.silent, ROOM_CLOSE.garbage, ROOM_CLOSE.failed, ROOM_CLOSE.shutdown, ROOM_CLOSE.refused]) {
      const other = fakeLink();
      enterLobby(other);
      other.session.closed(code);
      expect(other.session.phase, String(code)).toBe('lost');
      expect(other.session.refusedReason, String(code)).toBe('');
    }
    // 先收到了 refuse（原因在那句话里），再被关：原因以 refuse 的为准。
    const refused = fakeLink();
    refused.session.opened();
    refused.deliver({ t: 'refuse', reason: REFUSE.full, text: '房间满了' });
    refused.session.closed(CLOSE_REPLACED);
    expect(refused.session.refusedReason).toBe(REFUSE.full);
  });

  it('对局中才进来：没有座位 → lobby + waiting；那一局打完 → ended（不再是 waiting）；回到选职业 → 能选了', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(welcome(2, false));
    const others = [player(0, '乙', { host: true, classId: 'gale', ready: true, seat: 0 }), player(1, '丙', { classId: 'mist', ready: true, seat: 1 })];
    link.deliver(room('playing', [...others, player(2, '甲')], 2));
    expect(link.session.phase).toBe('lobby');
    expect(link.session.hudNet().waiting).toBe(true);
    expect(lobbyStage(link.session.hudNet(), false, false)).toBe('waiting');
    expect(link.session.replica).toBeNull();
    expect(link.session.seat).toBeNull();

    link.deliver({ t: 'over', matchId: 7, tick: 9000, winnerSeat: 1, standings: [{ seat: 1, name: '丙', rank: 1, kills: 3, classId: 'mist' }] });
    link.deliver(room('ended', [...others, player(2, '甲')], 2));
    expect(link.session.phase).toBe('ended');
    expect(link.session.hudNet().waiting).toBe(false);
    expect(matchStarted(link.session.hudNet())).toBe(true);
    expect(link.session.over?.winnerSeat).toBe(1);

    link.deliver(room('lobby', [player(0, '乙', { host: true }), player(1, '丙'), player(2, '甲')], 2));
    expect(link.session.phase).toBe('lobby');
    expect(link.session.hudNet().waiting).toBe(false);
    expect(link.session.over).toBeNull();
    expect(lobbyStage(link.session.hudNet(), false, false)).toBe('picking');
  });

  it('没座位等着的人正好是房主：别人那一局打完以后他能发“再来一局”', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(welcome(2, true));
    link.deliver(room('playing', [player(1, '丙', { seat: 0 }), player(2, '甲', { host: true })], 2));
    link.take();
    expect(link.session.again()).toBe(false);
    link.deliver(room('ended', [player(1, '丙', { seat: 0 }), player(2, '甲', { host: true })], 2));
    expect(link.session.hudNet()).toMatchObject({ phase: 'ended', host: true, waiting: false });
    expect(link.session.again()).toBe(true);
    expect(link.takeOf('again')).toEqual([{ t: 'again' }]);
  });

  it('名单里有座位：playing（底稿还没到也是）', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(welcome(0, true));
    link.deliver(room('playing', [player(0, '甲', { host: true, seat: 0, classId: 'cleaver', ready: true })]));
    expect(link.session.phase).toBe('playing');
    expect(link.session.hudNet().waiting).toBe(false);
    expect(link.session.replica).toBeNull();
    expect(lobbyStage(link.session.hudNet(), true, false)).toBe('closing');
  });

  it('名单：自己那一行标 self，名字、职业、准备、连没连着、房主原样带过去，先后不变', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(welcome(5, false));
    link.deliver(room('lobby', [
      player(2, '<b>乙</b>', { host: true, classId: 'bloodpact', ready: true }),
      player(5, ' 甲 '),
      player(9, '丙', { connected: false, classId: 'mist', ready: true }),
    ], 5));
    const net = link.session.hudNet();
    expect(net.host).toBe(false);
    expect(net.players).toEqual([
      { name: '<b>乙</b>', classId: 'bloodpact', ready: true, connected: true, host: true, self: false },
      { name: ' 甲 ', classId: null, ready: false, connected: true, host: false, self: true },
      { name: '丙', classId: 'mist', ready: true, connected: false, host: false, self: false },
    ]);
    // 每次都是新对象：界面拿去改不会改到会话里的。
    expect(link.session.hudNet()).not.toBe(net);
    expect(link.session.hudNet().players).not.toBe(net.players);
  });

  it('房主换成自己：以名单里自己那一行为准', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(welcome(1, false));
    link.deliver(room('lobby', [player(0, '乙', { host: true }), player(1, '甲')], 1));
    expect(link.session.host).toBe(false);
    link.deliver(room('lobby', [player(1, '甲', { host: true })], 1));
    expect(link.session.host).toBe(true);
    expect(link.session.hudNet().host).toBe(true);
  });

  it('服务器的一句提示在 notice 里留几秒就没了；新的一句顶掉旧的', () => {
    const link = fakeLink();
    enterLobby(link);
    expect(link.session.hudNet().notice).toBe('');
    link.deliver({ t: 'notice', kind: 'left', text: '乙 掉线了' });
    expect(link.session.hudNet().notice).toBe('乙 掉线了');
    link.advance(SESSION_DEFAULTS.noticeMs - 1);
    expect(link.session.hudNet().notice).toBe('乙 掉线了');
    link.deliver({ t: 'notice', kind: 'host', text: '房主换成 甲 了' });
    link.advance(SESSION_DEFAULTS.noticeMs - 1);
    expect(link.session.hudNet().notice).toBe('房主换成 甲 了');
    link.advance(1);
    expect(link.session.hudNet().notice).toBe('');
  });

  it('给界面的那一份和 HudNet 是同一个形状（编译时核对）', () => {
    const link = fakeLink();
    const asHud: HudNet = link.session.hudNet();
    const back: SessionHudNet = asHud;
    expect(Object.keys(back).sort()).toEqual(['host', 'notice', 'phase', 'pingMs', 'players', 'waiting']);
  });
});

describe('三条命令：说不通的时候本地就不理', () => {
  it('pick：选职业的阶段才发；等下一局、对局中、掉线、还没进门都不发', () => {
    const link = fakeLink();
    expect(link.session.pick('gale')).toBe(false);
    link.session.opened();
    link.take();
    expect(link.session.pick('gale')).toBe(false);
    link.deliver(welcome(0, true));
    expect(link.session.pick('gale')).toBe(false);
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    link.take();
    expect(link.session.pick('gale')).toBe(true);
    expect(link.session.pick(null)).toBe(true);
    expect(link.session.pick('wizard' as never)).toBe(false);
    expect(link.take()).toEqual([{ t: 'pick', classId: 'gale' }, { t: 'pick', classId: null }]);

    link.deliver(room('playing', [player(0, '甲', { host: true, seat: 0 })]));
    expect(link.session.pick('mist')).toBe(false);
    link.deliver(room('playing', [player(0, '甲', { host: true }), player(1, '乙', { seat: 0 })]));
    expect(link.session.hudNet().waiting).toBe(true);
    expect(link.session.pick('mist')).toBe(false);
    link.deliver(room('ended', [player(0, '甲', { host: true })]));
    expect(link.session.pick('mist')).toBe(false);
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    link.session.closed();
    expect(link.session.pick('mist')).toBe(false);
    expect(link.take()).toEqual([]);
  });

  it('start：只有房主、在选职业的阶段', () => {
    const guest = fakeLink();
    enterLobby(guest, [player(0, '乙', { host: true }), player(1, '甲')], 1);
    guest.take();
    expect(guest.session.start()).toBe(false);
    expect(guest.take()).toEqual([]);

    const host = fakeLink();
    enterLobby(host);
    host.take();
    expect(host.session.start()).toBe(true);
    expect(host.take()).toEqual([{ t: 'start' }]);
    host.deliver(room('playing', [player(0, '甲', { host: true, seat: 0 })]));
    expect(host.session.start()).toBe(false);
    host.deliver(room('ended', [player(0, '甲', { host: true, seat: 0 })]));
    expect(host.session.start()).toBe(false);
    host.deliver(room('playing', [player(0, '甲', { host: true }), player(1, '乙', { seat: 0 })]));
    expect(host.session.start()).toBe(false);
    expect(host.take()).toEqual([]);
  });

  it('again：只有房主、打完以后', () => {
    const host = fakeLink();
    enterLobby(host);
    host.take();
    expect(host.session.again()).toBe(false);
    host.deliver(room('playing', [player(0, '甲', { host: true, seat: 0 })]));
    expect(host.session.again()).toBe(false);
    host.deliver(room('ended', [player(0, '甲', { host: true, seat: 0 })]));
    expect(host.session.again()).toBe(true);
    expect(host.take()).toEqual([{ t: 'again' }]);

    const guest = fakeLink();
    enterLobby(guest, [player(0, '乙', { host: true }), player(1, '甲')], 1);
    guest.deliver(room('ended', [player(0, '乙', { host: true, seat: 0 }), player(1, '甲', { seat: 1 })], 1));
    guest.take();
    expect(guest.session.again()).toBe(false);
    expect(guest.take()).toEqual([]);
  });
});

describe('量延迟和掉线', () => {
  it('进门就 ping 一次，之后每秒一次；没进门不 ping', () => {
    const link = fakeLink();
    link.session.opened();
    link.take();
    link.advance(1500);
    link.session.update();
    expect(link.take()).toEqual([]);
    link.deliver(welcome());
    expect(link.take()).toEqual([{ t: 'ping', at: link.now() }]);
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    link.advance(999);
    link.session.update();
    expect(link.take()).toEqual([]);
    link.advance(1);
    link.session.update();
    link.session.update();
    expect(link.take()).toEqual([{ t: 'ping', at: link.now() }]);
    for (let frame = 0; frame < 150; frame++) {
      link.advance(20);
      link.deliver({ t: 'pong', at: link.now(), now: 0 });
      link.session.update();
    }
    expect(link.takeOf('ping').length).toBe(3);
  });

  it('pong 回来算往返：第一次直接用，之后平滑；乱写的 pong 不算', () => {
    const link = fakeLink();
    enterLobby(link);
    expect(link.session.pingMs).toBe(-1);
    const sentAt = link.now();
    link.advance(40);
    link.deliver({ t: 'pong', at: sentAt, now: 123 });
    expect(link.session.pingMs).toBe(40);
    expect(link.session.hudNet().pingMs).toBe(40);
    link.advance(1000);
    const second = link.now();
    link.advance(80);
    link.deliver({ t: 'pong', at: second, now: 456 });
    // 40 + (80 - 40) × 0.25
    expect(link.session.pingMs).toBe(50);
    link.deliver({ t: 'pong', at: 'x', now: 1 });
    link.deliver({ t: 'pong', now: 1 });
    link.deliver({ t: 'pong', at: link.now() + 5000, now: 1 });
    link.deliver({ t: 'pong', at: -1e9, now: 1 });
    expect(link.session.pingMs).toBe(50);
  });

  it('5 秒没收到任何消息：update() 返回 true、wantsReconnect；有消息就不算；断开 / 重新连上以后清掉', () => {
    const link = fakeLink();
    enterLobby(link);
    link.advance(4999);
    expect(link.session.update()).toBe(false);
    link.advance(1);
    expect(link.session.update()).toBe(true);
    expect(link.session.wantsReconnect).toBe(true);
    expect(link.session.problem).toContain('没收到');
    link.session.closed();
    expect(link.session.wantsReconnect).toBe(false);
    expect(link.session.phase).toBe('lost');
    // 没连着的时候时间再久也不报（重连的节奏归连接的主人管）。
    link.advance(30_000);
    expect(link.session.update()).toBe(false);

    link.session.opened();
    expect(link.session.wantsReconnect).toBe(false);
    for (let i = 0; i < 20; i++) {
      link.advance(1000);
      link.deliver({ t: 'pong', at: link.now(), now: 0 });
      expect(link.session.update()).toBe(false);
    }
  });

  it('连上以后服务器一直不理（没有 welcome）：5 秒后同样要求重连', () => {
    const link = fakeLink();
    link.session.opened();
    link.advance(5000);
    expect(link.session.update()).toBe(true);
    expect(link.session.phase).toBe('connecting');
  });
});

describe('乱七八糟的消息', () => {
  it('不是 JSON、不认识的种类、不是对象：不理，也不抛错', () => {
    const link = fakeLink();
    enterLobby(link);
    const before = JSON.stringify(link.session.hudNet());
    for (const text of ['', '{', 'null', '[]', '42', '"room"', '{"t":"dance"}', '{"t":["room"]}', '{"phase":"playing"}']) link.session.receive(text);
    link.session.receive(undefined);
    link.session.receive({ t: 'room', phase: 'playing', players: [] });
    expect(JSON.stringify(link.session.hudNet())).toBe(before);
    expect(link.session.wantsReconnect).toBe(false);
  });

  it('写坏了的 welcome / room / over：整条不理', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver({ t: 'welcome', you: 'zero', token: 'x', host: true });
    expect(link.session.you).toBe(-1);
    link.deliver(welcome(0, true));
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    const before = JSON.stringify(link.session.hudNet());
    link.deliver({ t: 'room', phase: 'party', players: [], you: 0 });
    link.deliver({ t: 'room', phase: 'playing', players: 'all', you: 0 });
    link.deliver({ t: 'room', phase: 'playing', players: [null], you: 0 });
    link.deliver({ t: 'room', phase: 'playing', players: [{ id: 0, name: 7 }], you: 0 });
    link.deliver({ t: 'over', matchId: 1 });
    link.deliver({ t: 'over', matchId: 1, tick: 5, winnerSeat: 0, standings: [{ seat: 'a' }] });
    expect(JSON.stringify(link.session.hudNet())).toBe(before);
    expect(link.session.over).toBeNull();
  });

  it('名单里不认识的职业当成没选；多余的字段不带进来', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(welcome(0, true));
    link.deliver({ t: 'room', phase: 'lobby', you: 0, players: [{ id: 0, name: '甲', classId: 'wizard', ready: 1, connected: true, host: true, seat: null, secret: 1 }] });
    expect(link.session.hudNet().players).toEqual([{ name: '甲', classId: null, ready: false, connected: true, host: true, self: true }]);
  });

  it('还没进门（没有 welcome）就来的 room / notice：不理', () => {
    const link = fakeLink();
    link.session.opened();
    link.deliver(room('lobby', [player(0, '甲', { host: true })]));
    link.deliver({ t: 'notice', kind: 'x', text: '你好' });
    expect(link.session.phase).toBe('connecting');
    expect(link.session.hudNet().players).toEqual([]);
    expect(link.session.hudNet().notice).toBe('');
  });

  it('断开以后才送到的消息：不理', () => {
    const link = fakeLink();
    enterLobby(link);
    link.session.closed();
    link.deliver(room('playing', [player(0, '甲', { host: true, seat: 0 })]));
    link.deliver({ t: 'refuse', reason: 'full', text: '满了' });
    expect(link.session.phase).toBe('lost');
  });

  it('提示太长就截短；不是字符串当成没有', () => {
    const link = fakeLink();
    enterLobby(link);
    link.deliver({ t: 'notice', kind: 'x', text: '啊'.repeat(5000) });
    expect(Array.from(link.session.hudNet().notice).length).toBe(120);
    link.deliver({ t: 'notice', kind: 'x', text: { html: '<img>' } });
    expect(link.session.hudNet().notice).toBe('');
  });
});

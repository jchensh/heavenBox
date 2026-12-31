/**
 * 会话（net-session.ts）的测试共用的家什（不是测试本身）：
 *  - fakeLink：一个会话 + 一只假时钟 + 一个记下“它往服务器发了什么”的本子；
 *  - 手写服务器消息的几个小函数（welcome / room / 只带步数的空 tick）；
 *  - matchServer：用数据面的真家伙（createMatch + createBaseline + createViewerSync）当服务器，出真实的 begin 和 tick。
 */
import type { MatchState } from '../../sim/types.ts';
import { type ClientMessage, type RoomPlayer, type ServerBegin, type ServerRoom, type ServerTick, parseClientMessage } from '../net-protocol.ts';
import { type Session, type SessionOptions, createSession } from '../net-session.ts';
import { type TickShare, type ViewerSync, createTickShare, createViewerSync } from '../net-sync.ts';
import { type Baseline, createBaseline } from '../net-view.ts';
import { newMatch, stepScripted } from './net-fixtures.ts';

export interface FakeLink {
  readonly session: Session;
  /** 会话发出去的每一条（原文）。 */
  readonly wire: string[];
  /** 假时钟：现在几点（毫秒）。 */
  now(): number;
  /** 时钟往前走。 */
  advance(ms: number): void;
  /** 服务器发来一条消息（对象会先变成文字，和真的一样）。 */
  deliver(message: object): void;
  /** 发出去的消息里还没看过的那些：每一条都必须是服务器认得的（过 parseClientMessage）。看过就清掉。 */
  take(): ClientMessage[];
  /** 同上，但只要某一种。 */
  takeOf<K extends ClientMessage['t']>(kind: K): Extract<ClientMessage, { t: K }>[];
}

export function fakeLink(options: Partial<SessionOptions> = {}): FakeLink {
  let clock = 1000;
  let open = false;
  const wire: string[] = [];
  let seen = 0;
  const base = createSession({
    name: '甲', aspect: 16 / 9, build: 'abcdef123456',
    ...options,
    now: () => clock,
    send: (text) => {
      if (!open) throw new Error('连接没开着就发了消息');
      wire.push(text);
    },
  });
  // 包一层：记着连接开没开着（会话只许在开着的时候发）。读状态的那些字段原样转给真的会话。
  const session: Session = Object.create(base, {
    opened: { value: () => { open = true; base.opened(); } },
    closed: { value: (code?: number) => { open = false; base.closed(code); } },
  }) as Session;
  const take = (): ClientMessage[] => {
    const out: ClientMessage[] = [];
    for (; seen < wire.length; seen++) {
      const message = parseClientMessage(wire[seen]);
      if (message === null) throw new Error(`会话发了一条服务器不认的消息：${wire[seen]}`);
      out.push(message);
    }
    return out;
  };
  return {
    session, wire,
    now: () => clock,
    advance: (ms) => { clock += ms; },
    deliver: (message) => session.receive(JSON.stringify(message)),
    take,
    takeOf: <K extends ClientMessage['t']>(kind: K) => take().filter((m): m is Extract<ClientMessage, { t: K }> => m.t === kind),
  };
}

export const welcome = (you = 0, host = true, token = 'tok-1') => ({ t: 'welcome', protocol: 1, release: 'abcdef123456', you, token, host });

/** 名单里的一个人；没写的字段：没选职业、没准备、连着、不是房主、没座位。 */
export function player(id: number, name: string, more: Partial<RoomPlayer> = {}): RoomPlayer {
  return { id, name, classId: null, ready: false, connected: true, host: false, seat: null, ...more };
}

export const room = (phase: ServerRoom['phase'], players: RoomPlayer[], you = 0): ServerRoom => ({ t: 'room', phase, players, you });

/** 只带步数的空补丁（合格：什么都没变）。 */
export const emptyTick = (tick: number, ack = 0): ServerTick => ({ t: 'tick', ack, tick });

/** 连上、进门、收到一份选职业的名单（自己是 0 号、房主）。 */
export function enterLobby(link: FakeLink, players: RoomPlayer[] = [player(0, '甲', { host: true })], you = 0): void {
  link.session.opened();
  link.deliver(welcome(you, players.find((p) => p.id === you)?.host ?? false));
  link.deliver(room('lobby', players, you));
}

export interface MatchServer {
  readonly state: MatchState;
  readonly baseline: Baseline;
  readonly matchId: number;
  /** 给这个座位一份底稿（第一次是开局；再调一次 = 他中途连回来）。 */
  begin(seat: number): ServerBegin;
  /** 规则走一步（不给任何人算补丁）。 */
  step(): void;
  /** 规则已经判定结束以后的一步：状态不再变、步数不变，只是重新算一份共用的数据（和房间做的一样）。 */
  hold(): void;
  /** 给这个座位算这一步的补丁（每一步每个座位只能调一次）。afterEnd = 对局结束后第几步。 */
  tick(seat: number, ack?: number, afterEnd?: number): ServerTick;
  /** 这个座位的同步器（看档位用）。 */
  sync(seat: number): ViewerSync;
}

/** 一局三个脚本真人 + 五个电脑的对局，当服务器用。远处每步都更新（好和定义逐格对）。 */
export function matchServer(seed: number, matchId = 880000 + seed): MatchServer {
  const state = newMatch(seed);
  const baseline = createBaseline(state, matchId);
  let share: TickShare = createTickShare(state, baseline);
  const syncs = new Map<number, ViewerSync>();
  const syncOf = (seat: number): ViewerSync => {
    let sync = syncs.get(seat);
    if (sync === undefined) {
      sync = createViewerSync({ seat, aspect: 16 / 9, baseline, farRefreshTicks: { fighter: 1, monster: 1 } });
      syncs.set(seat, sync);
    }
    return sync;
  };
  return {
    state, baseline, matchId,
    begin: (seat) => ({ t: 'begin', seat, matchId, tick: state.tick, base: syncOf(seat).begin(state, share) }),
    step: () => {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
    },
    hold: () => {
      state.events.length = 0;
      share = createTickShare(state, baseline, share);
    },
    tick: (seat, ack = 0, afterEnd = 0) => ({ t: 'tick', ack, ...syncOf(seat).tick(state, share, afterEnd) }),
    sync: syncOf,
  };
}

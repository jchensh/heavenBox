/**
 * 测试辅助（不是测试文件）：局域网对战里“浏览器这一头”的测试共用的家什。
 * 一个真的房间（assets/net/net-room.ts）在同一个进程里，不开任何网络：给连接（net-client.ts）一个假的 WebSocket 类，
 * 它的每个实例接到 room.connect 上；房间、会话、重连的计时共用一只假表。
 *
 *  - 假 WebSocket 和真的一样不会在 send() / close() 里当场回调：两个方向的东西都先排队，deliver() 时按先后送到。
 *  - pump() = 过一帧的时间：表往前走 16.67 毫秒 → 到点的定时器响 → 送到 → 房间看一眼表走该走的步 → 再送到。
 *    连接要的“报平安”的定时器也是假的（env.every），跟着这只假表走：只 pump、不让驱动走固定步 = 页面被切走了
 *    （画面帧停了，网络和定时器照常）。
 *  - holdUplink = true：浏览器发出去的东西先压着（上行卡住了）；releaseUplink() 一次全放出去（同一瞬间到服务器）。
 *  - 房间用的规则外面包了一层：记下房间手里的对局状态、每一步喂给规则的操作、每种事件出了几次，
 *    测试可以在每一步前后改服务器上的状态（摆一只怪、打倒一个人），也可以让对局到某一步就结束。
 *  - raw(名字) = 不走会话、直接对着房间说话的另一个人（扮演先进房间的房主等）。
 */
import { finishMatch } from '../../sim/damage.ts';
import { createMatch, stepMatch } from '../../sim/match.ts';
import type { ClassId, FighterInput, MatchState } from '../../sim/types.ts';
import type { MatchSim } from '../../net/net-log.ts';
import { NET_PROTOCOL, parseServerMessage, type ServerMessage } from '../../net/net-protocol.ts';
import { createRoom, type Room, type RoomPeer, type RoomTunables } from '../../net/net-room.ts';
import type { NetEnv, NetSocket } from '../net-client.ts';

export const FRAME_MS = 1000 / 60;
/** 房间发的成品版本（进房间时报同一个才进得去）。 */
export const KIT_RELEASE = 'kit-release';

/** 假 WebSocket 的一个实例。 */
export interface KitSocket extends NetSocket {
  readonly url: string;
  /** connecting 还没答 · open 连着 · closed 关了。 */
  state: 'connecting' | 'open' | 'closed';
  /** 浏览器这头发出去的每一段文字。 */
  readonly sent: string[];
  /** true = 服务器发来的东西到不了（连接看着还开着，其实没动静）。 */
  muted: boolean;
  /** 建的时候表上是第几毫秒。 */
  readonly bornAt: number;
}

/** 直接对着房间说话的另一个人。 */
export interface RawPeer {
  /** 收到的消息（tick 太多，只数不存）。 */
  readonly messages: ServerMessage[];
  ticks: number;
  /** 被房间关掉时的原因码；没关是 null。 */
  closed: number | null;
  send(message: object): void;
  last<T extends ServerMessage['t']>(type: T): Extract<ServerMessage, { t: T }> | undefined;
  pick(classId: ClassId | null): void;
  /** 断开。 */
  leave(): void;
}

export interface KitServer {
  /** 房间手里最近一局的状态（同一个对象）；还没开过局是 null。 */
  state: MatchState | null;
  /** 开过几局、规则一共走了几步。 */
  matches: number;
  steps: number;
  /** 每一步喂给规则的操作（抄了一份），和那一步之前是第几步。 */
  readonly fed: (FighterInput | undefined)[][];
  readonly fedTick: number[];
  /** 每种事件出了几次：键是“种类”和“种类@角色编号”。 */
  readonly events: Map<string, number>;
  /** 每一步走完以后每个角色在哪：键 = 第几步，值 = [x0, z0, x1, z1, …]。 */
  readonly track: Map<number, number[]>;
  /** 每一步之前 / 之后调（测试用它改服务器上的状态）。 */
  beforeStep: ((state: MatchState) => void) | null;
  afterStep: ((state: MatchState) => void) | null;
  /** 到这一步就判定结束（还活着的人里座位最小的夺冠）；null = 照真的规则打。 */
  endAtTick: number | null;
}

export interface VsKit {
  readonly clock: { now: number };
  readonly room: Room;
  /** 交给 MatchDriver / RoyaleConfig.net：假 WebSocket、假地址、假 fetch、假表。 */
  readonly env: NetEnv;
  /** 建过的每一个假 WebSocket。 */
  readonly sockets: KitSocket[];
  readonly server: KitServer;
  /** 连接留的记录（env.report）。 */
  readonly reports: string[];
  /** 房间让服务器记的事。 */
  readonly roomReports: string[];
  /** false = 连不上（每条新连接都是先报错再报断了，原因码 1006）。 */
  reachable: boolean;
  /** true = 新连接没人答（既不连上也不报错）。 */
  hang: boolean;
  /** /__play 答什么：一个对象（当 JSON 答）、'html'（答的不是 JSON）、'error'（问不到）。 */
  playInfo: object | 'html' | 'error';
  /** 问过 /__play 的地址。 */
  readonly asked: string[];
  /** 服务器发给浏览器的每一段文字先过它（改坏一条补丁用）；null = 原样。 */
  tamper: ((text: string) => string) | null;
  /** true = 浏览器发出去的东西先压着不送（上行卡住了）。 */
  holdUplink: boolean;
  /** 把压着的一次全放出去；返回放了几条。 */
  releaseUplink(): number;
  /** 还开着的定时器有几个（连接的“报平安”）。 */
  readonly timers: number;
  /** 把排着的都送到。 */
  deliver(): void;
  /** 过 n 帧的时间（每帧：表走 16.67 毫秒 → 送到 → 房间走步 → 送到）。 */
  pump(frames?: number): void;
  /** 另一个人直接连进房间并报到。token = 冒用的口令。 */
  raw(name: string, token?: string): RawPeer;
  /** 掐断一条连接：服务器那头当场知道，浏览器这头收到“断了”（原因码 1006）。 */
  cut(socket: KitSocket): void;
  /** 现在开着的那条（最后一个 state 是 open 的）；没有是 undefined。 */
  readonly live: KitSocket | undefined;
}

/** 定了种子的假“安全随机数”。 */
function fakeSecureRandom(seed: number): { uint32(): number } {
  let s = seed >>> 0 || 1;
  return {
    uint32(): number {
      for (;;) {
        s ^= s << 13;
        s >>>= 0;
        s ^= s >>> 17;
        s ^= s << 5;
        s >>>= 0;
        if (s >= 0x40000000) return s;
      }
    },
  };
}

export function createVsKit(options: { seed?: number; tunables?: Partial<RoomTunables>; release?: string; session?: NetEnv['session'] } = {}): VsKit {
  const clock = { now: 1_000_000 };
  const queue: (() => void)[] = [];
  const sockets: KitSocket[] = [];
  const raws: { peer: RoomPeer; open: boolean; lastPing: number }[] = [];
  const reports: string[] = [];
  const roomReports: string[] = [];
  const asked: string[] = [];
  /** 压着没送的上行。 */
  const parked: (() => void)[] = [];
  /** 假定时器。 */
  const timers: { ms: number; run: () => void; next: number; on: boolean }[] = [];
  const server: KitServer = {
    state: null, matches: 0, steps: 0, fed: [], fedTick: [], events: new Map(), track: new Map(), beforeStep: null, afterStep: null, endAtTick: null,
  };

  const bump = (key: string) => void server.events.set(key, (server.events.get(key) ?? 0) + 1);
  const sim: MatchSim = {
    createMatch(matchOptions) {
      const state = createMatch(matchOptions);
      server.state = state;
      server.matches += 1;
      return state;
    },
    stepMatch(state, inputs) {
      server.beforeStep?.(state);
      server.fed.push(inputs.map((input) => (input === undefined ? undefined : { ...input })));
      server.fedTick.push(state.tick);
      stepMatch(state, inputs);
      server.steps += 1;
      server.afterStep?.(state);
      if (server.endAtTick !== null && state.phase === 'running' && state.tick >= server.endAtTick) {
        const winner = state.fighters.find((f) => f.alive)?.id ?? 0;
        let rank = 2;
        for (const f of state.fighters) if (f.alive && f.id !== winner) f.rank = rank++;
        finishMatch(state, winner);
      }
      for (const e of state.events) {
        bump(e.type);
        // 出手的事件按“哪个角色出的手”记（怪出的手不记到角色头上）。
        const who = e.type === 'attack' ? (e.attackerKind === 'fighter' ? e.attackerId : undefined) : (e as { fighterId?: number }).fighterId;
        if (typeof who === 'number') bump(`${e.type}@${who}`);
      }
      const at: number[] = [];
      for (const f of state.fighters) at.push(f.x, f.z);
      server.track.set(state.tick, at);
    },
  };

  const room = createRoom({
    sim,
    now: () => clock.now,
    secureRandom: fakeSecureRandom(options.seed ?? 20261231),
    release: options.release ?? KIT_RELEASE,
    report: (kind, detail) => void roomReports.push(`${kind}: ${detail}`),
    tunables: options.tunables,
  });

  const kit: VsKit = {
    clock, room, sockets, server, reports, roomReports, asked,
    reachable: true,
    hang: false,
    playInfo: { release: KIT_RELEASE, vs: true },
    tamper: null,
    holdUplink: false,
    releaseUplink(): number {
      const n = parked.length;
      queue.push(...parked.splice(0));
      return n;
    },
    get timers() {
      return timers.filter((t) => t.on).length;
    },
    env: {
      now: () => clock.now,
      every: (ms, run) => {
        const timer = { ms, run, next: clock.now + ms, on: true };
        timers.push(timer);
        return () => void (timer.on = false);
      },
      report: (text) => void reports.push(text),
      location: { protocol: 'https:', host: 'play.test:8843' },
      session: options.session,
      fetch: (url) => {
        asked.push(url);
        const info = kit.playInfo;
        if (info === 'error') return Promise.reject(new Error('问不到'));
        return Promise.resolve({ status: 200, json: () => (info === 'html' ? Promise.reject(new SyntaxError('不是 JSON')) : Promise.resolve(info)) });
      },
      WebSocket: class implements KitSocket {
        onopen: KitSocket['onopen'] = null;
        onmessage: KitSocket['onmessage'] = null;
        onclose: KitSocket['onclose'] = null;
        onerror: KitSocket['onerror'] = null;
        state: KitSocket['state'] = 'connecting';
        readonly sent: string[] = [];
        muted = false;
        readonly bornAt = clock.now;
        peer: RoomPeer | null = null;
        constructor(readonly url: string) {
          sockets.push(this);
          queue.push(() => this.answer());
        }
        private answer(): void {
          if (this.state !== 'connecting' || kit.hang) return;
          if (!kit.reachable) {
            this.state = 'closed';
            this.onerror?.({});
            this.onclose?.({ code: 1006 });
            return;
          }
          this.state = 'open';
          this.peer = room.connect({
            send: (text) => {
              const shown = kit.tamper === null ? text : kit.tamper(text);
              queue.push(() => {
                if (this.state === 'open' && !this.muted) this.onmessage?.({ data: shown });
              });
            },
            close: (code) => {
              queue.push(() => {
                if (this.state === 'closed') return;
                this.state = 'closed';
                this.onclose?.({ code });
              });
            },
          });
          this.onopen?.({});
        }
        send(text: string): void {
          if (this.state !== 'open') throw new Error('连接没开着');
          this.sent.push(text);
          (kit.holdUplink ? parked : queue).push(() => {
            this.peer?.receive(text);
            room.pump();
          });
        }
        close(code?: number): void {
          if (this.state === 'closed') return;
          this.state = 'closed';
          queue.push(() => {
            this.peer?.disconnected();
            this.onclose?.({ code: code ?? 1005 });
          });
        }
      },
    },
    deliver(): void {
      for (let guard = 0; queue.length > 0; guard += 1) {
        if (guard > 1_000_000) throw new Error('假网络停不下来');
        queue.shift()!();
      }
    },
    pump(frames = 1): void {
      for (let i = 0; i < frames; i += 1) {
        clock.now += FRAME_MS;
        for (const timer of timers) {
          while (timer.on && clock.now >= timer.next) {
            timer.next += timer.ms;
            timer.run();
          }
        }
        // 直接对着房间说话的人每秒 ping 一次，不然 10 秒没动静会被房间当成掉线。
        for (const raw of raws) {
          if (!raw.open || clock.now - raw.lastPing < 1000) continue;
          raw.lastPing = clock.now;
          raw.peer.receive(JSON.stringify({ t: 'ping', at: clock.now }));
        }
        kit.deliver();
        room.pump();
        kit.deliver();
      }
    },
    raw(name, token): RawPeer {
      const entry = { peer: null as unknown as RoomPeer, open: true, lastPing: clock.now };
      const raw: RawPeer = {
        messages: [],
        ticks: 0,
        closed: null,
        send(message) {
          if (!entry.open) return;
          entry.peer.receive(JSON.stringify(message));
          room.pump();
        },
        last(type) {
          for (let i = raw.messages.length - 1; i >= 0; i -= 1) if (raw.messages[i]!.t === type) return raw.messages[i] as never;
          return undefined;
        },
        pick(classId) {
          raw.send({ t: 'pick', classId });
        },
        leave() {
          if (!entry.open) return;
          entry.open = false;
          entry.peer.disconnected();
          room.pump();
        },
      };
      entry.peer = room.connect({
        send(text) {
          if (text.startsWith('{"t":"tick"')) {
            raw.ticks += 1;
            return;
          }
          const message = parseServerMessage(text);
          if (message !== null) raw.messages.push(message);
        },
        close(code) {
          raw.closed = code;
          entry.open = false;
        },
      });
      raws.push(entry);
      raw.send({ t: 'hello', protocol: NET_PROTOCOL, build: options.release ?? KIT_RELEASE, name, aspect: 16 / 9, ...(token === undefined ? {} : { token }) });
      return raw;
    },
    cut(socket): void {
      if (socket.state === 'closed') return;
      const peer = (socket as KitSocket & { peer: RoomPeer | null }).peer;
      socket.state = 'closed';
      peer?.disconnected();
      queue.push(() => socket.onclose?.({ code: 1006 }));
    },
    get live() {
      for (let i = sockets.length - 1; i >= 0; i -= 1) if (sockets[i]!.state === 'open') return sockets[i];
      return undefined;
    },
  };
  return kit;
}

/**
 * 房间和录像的测试共用的东西（不是测试本身）：
 *  - 一只假表、一个定了种子的“安全随机数”（测试要能重现）、一个把录像收进数组的假文件；
 *  - 假客户端：把房间发给它的每一条记下来（或者只数字节），需要时照着维护一份复制品；
 *  - 保密检查：每收到一条就在里面搜“不该出现的字”（种子、密钥、别人的口令）。
 */
import { finishMatch } from '../../sim/damage.ts';
import { createMatch, stepMatch } from '../../sim/match.ts';
import type { FighterInput, MatchState } from '../../sim/types.ts';
import type { LogHeader, MatchSim } from '../net-log.ts';
import { type NetPatch, type ServerMessage, NET_PROTOCOL, parseServerMessage } from '../net-protocol.ts';
import { applyTick, createReplica } from '../net-replica.ts';
import { type Room, type RoomOptions, type RoomPeer, type RoomTunables, createRoom } from '../net-room.ts';

export const REAL_SIM: MatchSim = { createMatch, stepMatch };

/** 一步是多少毫秒。 */
export const STEP_MS = 1000 / 60;

/** 定了种子的假“安全随机数”（xorshift32；只在测试里用）。给出的数都很大，写成文字不会和别的数字撞上。 */
export function fakeRandom(seed: number): { uint32(): number; calls: number } {
  let s = seed >>> 0 || 1;
  const self = {
    calls: 0,
    uint32(): number {
      self.calls++;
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
  return self;
}

export interface FakeClient {
  readonly label: string;
  peer: RoomPeer;
  /** 房间发来的每一条原文（keep = false 时不存）。 */
  readonly texts: string[];
  keep: boolean;
  /** 收到的条数和字数。 */
  count: number;
  bytes: number;
  /** tick 以外的消息，解析好的，按先后。 */
  readonly messages: ServerMessage[];
  /** 最近一条 tick 的 ack；一共收了几条 tick；最近一条 tick 是第几步。 */
  ack: number;
  ticks: number;
  lastTick: number;
  /** 房间关掉这条连接时给的。 */
  closed: { code: number; reason: string } | null;
  /** send 要不要抛错（装作连接坏了）。 */
  broken: boolean;
  /** 要不要照着 begin / tick 维护复制品；补丁打不上会记在 problems 里。 */
  track: boolean;
  replica: MatchState | null;
  readonly problems: string[];
  you: number;
  token: string;
  seat: number;
  seq: number;
  /** 发一条消息给房间（对象会转成文字）。 */
  send(message: unknown): void;
  /** 发一条操作，流水号自己加。 */
  input(input: Partial<FighterInput>, extra?: Record<string, unknown>): void;
  hello(name: string, extra?: Record<string, unknown>): void;
  /** 最近一条某种消息；没有返回 undefined。 */
  last<T extends ServerMessage['t']>(type: T): Extract<ServerMessage, { t: T }> | undefined;
  all<T extends ServerMessage['t']>(type: T): Extract<ServerMessage, { t: T }>[];
  /** 断开（连接自己断了）。 */
  leave(): void;
}

export interface Harness {
  readonly room: Room;
  /** 假表：现在是第几毫秒。 */
  time: number;
  /** 之后连上的客户端要不要维护复制品（默认不要）。 */
  track: boolean;
  readonly random: { uint32(): number; calls: number };
  /** 每一局的录像，一行一个。closed[i] = 第 i 局的录像关了没有。 */
  readonly logs: string[][];
  readonly closed: boolean[];
  readonly reports: [kind: string, detail: string][];
  readonly clients: FakeClient[];
  /**
   * 不该出现在任何人收到的东西里的字；owner = 唯一可以收到它的人（没有就是谁都不行）。
   * whole = 要是一个完整的数才算（十进制的种子、密钥：免得和某个坐标的小数位碰巧撞上）。
   * 口令在各人收到 welcome 时自动登记；种子和密钥在录像写下开头那一行时自动登记（都早于它们可能被发出去的时刻）。
   */
  readonly secrets: { text: string; owner: FakeClient | null; what: string; whole: boolean }[];
  /** 搜到的泄露。 */
  readonly leaks: string[];
  /** 连上但不报到。 */
  connect(label?: string): FakeClient;
  /** 连上并报到。 */
  join(name: string, extra?: Record<string, unknown>): FakeClient;
  /** 把表往前拨，然后 pump 一次。一次拨 2 秒以上，房间会当成“服务器自己卡住了”（那一段不算在任何人的超时里）：要等超时用 wait。 */
  advance(ms: number): number;
  /** 等 ms 毫秒：像真的服务器那样至少每秒 pump 一次。返回一共走了几步。 */
  wait(ms: number): number;
  /** 走 n 步：每次拨一步的时间、pump 一次；each 在每一步之前调（发操作用）。 */
  steps(n: number, each?: (index: number) => void): number;
  /** 第 index 局录像的开头。 */
  header(index?: number): LogHeader;
}

export interface HarnessOptions {
  sim?: MatchSim;
  release?: string;
  seed?: number;
  tunables?: Partial<RoomTunables>;
  /** 不录像。 */
  noLog?: boolean;
  /** 改房间的选项（最后生效）。 */
  tweak?(options: { -readonly [K in keyof RoomOptions]: RoomOptions[K] }): void;
}

export function createHarness(given: HarnessOptions = {}): Harness {
  const logs: string[][] = [];
  const closed: boolean[] = [];
  const reports: [string, string][] = [];
  const clients: FakeClient[] = [];
  const random = fakeRandom(given.seed ?? 20261231);
  const options: { -readonly [K in keyof RoomOptions]: RoomOptions[K] } = {
    sim: given.sim ?? REAL_SIM,
    now: () => harness.time,
    secureRandom: random,
    release: given.release ?? 'test-release',
    report: (kind, detail) => void reports.push([kind, detail]),
    tunables: given.tunables,
  };
  if (given.noLog !== true) {
    options.openLog = () => {
      const lines: string[] = [];
      const index = logs.push(lines) - 1;
      closed.push(false);
      return {
        write: (line) => {
          lines.push(line);
          if (lines.length === 1) guardMatchSecrets(index);
        },
        close: () => void (closed[index] = true),
      };
    };
  }
  given.tweak?.(options);

  function scan(client: FakeClient, text: string): void {
    const secrets = harness.secrets;
    for (let i = 0; i < secrets.length; i++) {
      const s = secrets[i]!;
      // 自己的口令（包括带着它连回来的那条新连接）本人可以收到。
      if (s.owner === client || (s.owner !== null && s.owner.token === client.token) || !text.includes(s.text)) continue;
      if (s.whole && !new RegExp(`(?<![\\d.])${s.text}(?![\\d.])`).test(text)) continue;
      harness.leaks.push(`${client.label} 收到了 ${s.what}：${text.slice(0, 80)}`);
    }
  }

  /** 把这一局的种子、密钥登记成“不该出现的字”。 */
  function guardMatchSecrets(index: number): void {
    const head = JSON.parse(logs[index]![0]!) as LogHeader;
    const add = (text: string, what: string, whole: boolean) => void harness.secrets.push({ text, owner: null, what, whole });
    add(String(head.options.seed), '种子', true);
    add(head.options.seed.toString(16).padStart(8, '0'), '种子（十六进制）', false);
    add(head.key, '密钥', false);
    for (let i = 0; i < 8; i++) {
      const hex = head.key.slice(i * 8, i * 8 + 8);
      add(hex, `密钥第 ${i} 段`, false);
      add(String(parseInt(hex, 16)), `密钥第 ${i} 段（十进制）`, true);
    }
  }

  function connect(label = `c${clients.length}`): FakeClient {
    const client: FakeClient = {
      label, peer: undefined as unknown as RoomPeer, texts: [], keep: true, count: 0, bytes: 0, messages: [],
      ack: 0, ticks: 0, lastTick: -1, closed: null, broken: false, track: harness.track, replica: null, problems: [],
      you: 0, token: '', seat: -1, seq: 0,
      send(message) {
        client.peer.receive(typeof message === 'string' ? message : JSON.stringify(message));
      },
      input(input, extra = {}) {
        client.seq++;
        client.send({ t: 'in', seq: client.seq, input, lootUid: 0, ...extra });
      },
      hello(name, extra = {}) {
        if (typeof extra.token === 'string') client.token = extra.token;
        client.send({ t: 'hello', protocol: NET_PROTOCOL, build: 'test-release', name, aspect: 16 / 9, ...extra });
      },
      last(type) {
        for (let i = client.messages.length - 1; i >= 0; i--) if (client.messages[i]!.t === type) return client.messages[i] as never;
        return undefined;
      },
      all(type) {
        return client.messages.filter((m) => m.t === type) as never;
      },
      leave() {
        client.peer.disconnected();
      },
    };
    client.peer = harness.room.connect({
      remote: label,
      send(text) {
        if (client.broken) throw new Error('这条连接坏了');
        client.count++;
        client.bytes += text.length;
        if (client.keep) client.texts.push(text);
        scan(client, text);
        if (text.startsWith('{"t":"tick"')) {
          client.ticks++;
          if (!client.track) {
            // 不维护复制品时只从开头把 ack 和步数读出来，省得整条解析。
            const m = /^\{"t":"tick","ack":(\d+),"tick":(\d+)/.exec(text);
            if (m === null) client.problems.push(`tick 的开头不认识：${text.slice(0, 60)}`);
            else {
              client.ack = Number(m[1]);
              client.lastTick = Number(m[2]);
            }
            return;
          }
          const patch = JSON.parse(text) as NetPatch & { ack: number };
          client.ack = patch.ack;
          client.lastTick = patch.tick;
          if (client.replica === null) client.problems.push('还没有底稿就来了 tick');
          else {
            const problem = applyTick(client.replica, patch);
            if (problem !== null) client.problems.push(`第 ${patch.tick} 步：${problem}`);
          }
          return;
        }
        const message = parseServerMessage(text);
        if (message === null) {
          client.problems.push(`读不懂：${text.slice(0, 60)}`);
          return;
        }
        client.messages.push(message);
        if (message.t === 'welcome') {
          client.you = message.you;
          client.token = message.token;
          harness.secrets.push({ text: message.token, owner: client, what: `${label} 的口令`, whole: false });
        } else if (message.t === 'begin') {
          client.seat = message.seat;
          if (client.track) client.replica = createReplica(message.base);
        }
      },
      close(code, reason) {
        client.closed = { code, reason };
      },
    });
    clients.push(client);
    return client;
  }

  const harness: Harness = {
    room: undefined as unknown as Room,
    time: 1_000_000,
    track: false,
    random,
    logs,
    closed,
    reports,
    clients,
    secrets: [],
    leaks: [],
    connect,
    join(name, extra) {
      const client = connect(name);
      client.hello(name, extra);
      return client;
    },
    advance(ms) {
      harness.time += ms;
      return harness.room.pump();
    },
    wait(ms) {
      let ran = 0;
      for (let left = ms; left > 0; left -= 1000) {
        harness.time += Math.min(1000, left);
        ran += harness.room.pump();
      }
      return ran;
    },
    steps(n, each) {
      let ran = 0;
      for (let i = 0; i < n; i++) {
        each?.(i);
        harness.time += STEP_MS;
        ran += harness.room.pump();
      }
      return ran;
    },
    header(index = logs.length - 1) {
      return JSON.parse(logs[index]![0]!) as LogHeader;
    },
  };
  (harness as { room: Room }).room = createRoom(options);
  return harness;
}

/** 从大厅走到开打：names 里的人依次进来、选职业（null = 不选），第一个人点开战。返回各个客户端。 */
export function startWith(h: Harness, names: readonly string[], picks: readonly (string | null)[] = []): FakeClient[] {
  const joined = names.map((name) => h.join(name));
  joined.forEach((c, i) => {
    const pick = i < picks.length ? picks[i]! : 'cleaver';
    if (pick !== null) c.send({ t: 'pick', classId: pick });
  });
  joined[0]!.send({ t: 'start' });
  return joined;
}

/** 一份“到第 endTick 步就判定结束”的规则（照 15 分钟硬上限的做法：活着的人按座位排名次，winner 号夺冠）。测试要快点打完时用。 */
export function quickSim(endTick: number, winner = 0): MatchSim {
  return {
    createMatch,
    stepMatch(state, inputs) {
      stepMatch(state, inputs);
      if (state.phase !== 'running' || state.tick < endTick) return;
      let rank = 2;
      for (const f of state.fighters) if (f.alive && f.id !== winner) f.rank = rank++;
      finishMatch(state, winner);
    },
  };
}

export interface SpySim extends MatchSim {
  /** 最近一次 createMatch 建出来的状态（房间手里的那一份）。 */
  state: MatchState | null;
  /** 每一步喂给规则的操作（抄了一份）；fedTick[i] = 那一步之前是第几步。 */
  readonly fed: (FighterInput | undefined)[][];
  readonly fedTick: number[];
  /** 每一步调 stepMatch 之前 rngState 是多少（看有没有搅过）。 */
  readonly rngBefore: number[];
  /** 走到这一步（之前）就抛错；-1 = 不抛。 */
  failAt: number;
  /** 下一次 createMatch 抛错。 */
  failCreate: boolean;
}

/** 包一层规则：记下每一步喂了什么，需要时装作出错。 */
export function spySim(inner: MatchSim = REAL_SIM): SpySim {
  const spy: SpySim = {
    state: null, fed: [], fedTick: [], rngBefore: [], failAt: -1, failCreate: false,
    createMatch(options) {
      if (spy.failCreate) {
        spy.failCreate = false;
        throw new Error('装作开局出错');
      }
      spy.state = inner.createMatch(options);
      return spy.state;
    },
    stepMatch(state, inputs) {
      if (spy.failAt >= 0 && state.tick >= spy.failAt) throw new Error('装作规则出错');
      spy.fed.push(inputs.map((input) => (input === undefined ? undefined : { ...input })));
      spy.fedTick.push(state.tick);
      spy.rngBefore.push(state.rngState);
      inner.stepMatch(state, inputs);
    },
  };
  return spy;
}

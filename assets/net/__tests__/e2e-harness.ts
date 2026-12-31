/**
 * 整条链路的测试共用的家什（不是测试本身）：一个真的房间（net-room.ts）+ 几个真的会话（net-session.ts），中间是一段假的网络。
 *
 *  - 一只假表：房间的 now()、每个会话的 now()、网络上每条消息什么时候到，全看它。
 *  - 假网络：每条连接两个方向各是一条不会乱序的队伍（TCP 不乱序）。可以调的：固定延迟、抖动、一阵一阵地放行
 *    （burst：每隔 15～31 毫秒才放一批，中间来的攒着，模拟 Windows 定时器的样子）。
 *  - 房间：每 pumpEveryMs 毫秒 pump 一次，每送到一条客户端的消息之后再 pump 一次（和真的服务器一样）。
 *  - 客户端：每 16.67 毫秒一帧，照 net-session.ts 开头写的先后调：update → planTicks → applyNextTick × N → sendInput。
 *    这里同时扮演“连接的主人”：会话说该重连了、或者连接被掐了，就 closed()，过一会儿 opened()。
 *  - 逐帧核对：房间每发出一条 begin / tick，就在这里照定义（net-view.ts）另算一份“这个人这一步该看到什么”，
 *    跟着那条消息一起走；会话把它打到复制品上的那一帧，拿复制品和这一份逐格比。档位是这里自己照同一个 updateTiers 另记的，
 *    不读房间里的任何东西（房间手里的对局状态是从包着的规则里拿到的同一个对象）。
 *      每一条 tick 都比：步数、四个数组的长度、镜头跟谁、全局、八个角色、所有遗物、事件、视野里的每一只怪；
 *      每隔 fullEvery 条、以及每一份 begin：整份（所有怪、所有散装备、地图）再比一遍。
 *      远处的位置允许是旧的，但必须是服务器最近 N 步之内真有过的值（N = 字段表里写的间隔）。
 */
import { finishMatch } from '../../sim/damage.ts';
import { createMatch, stepMatch } from '../../sim/match.ts';
import type { Fighter, FighterInput, MatchState, Monster, SimEvent } from '../../sim/types.ts';
import type { LogHeader, MatchSim } from '../net-log.ts';
import { type Plan, filterEvents, plansOf, projectBag, projectFighter, projectGlobals, projectMonster, readCell } from '../net-mask.ts';
import { type ServerMessage, parseServerMessage } from '../net-protocol.ts';
import { replicaFocus } from '../net-replica.ts';
import { type Room, type RoomPeer, type RoomTunables, createRoom } from '../net-room.ts';
import { type Session, type SessionOptions, type SessionPhase, createSession } from '../net-session.ts';
import { type Baseline, type Eye, type ViewerTiers, FAR, NEAR, TIER_NAMES, createBaseline, createTiers, eventViewerOf, eyeOf, projectView, updateTiers } from '../net-view.ts';
import { FAR_REFRESH_TICKS, clampAspect } from '../net-view-policy.ts';
import { firstDiff, same, wire } from './net-fixtures.ts';

export const REAL_SIM: MatchSim = { createMatch, stepMatch };

/** 客户端一帧、服务器一步都是这么多毫秒。 */
export const FRAME_MS = 1000 / 60;

/** 一个方向的网络是什么样。 */
export interface NetShape {
  /** 固定延迟（毫秒）。 */
  latencyMs: number;
  /** 每条再加 0 ～ 这么多毫秒的随机延迟（不会让后发的先到）。 */
  jitterMs: number;
  /** 一阵一阵地放行：每隔 minGapMs ～ maxGapMs 才放一批；null = 来一条放一条。 */
  burst: { minGapMs: number; maxGapMs: number } | null;
}

/** 一局的旁观记录：房间手里的那份状态、每一步喂给规则的操作、每种事件出了几次。 */
export interface MatchWatch {
  /** 房间手里的对局状态（同一个对象）。只读。 */
  readonly state: MatchState;
  matchId: number;
  /** 每一步喂给规则的操作（抄了一份）；fedTick[i] = 那一步之前是第几步。 */
  readonly fed: (FighterInput | undefined)[][];
  readonly fedTick: number[];
  /** 规则走了几步。 */
  simSteps: number;
  /** 规则判定结束以后又过了几步；还没结束是 -1。 */
  afterEnd: number;
  /** 每种事件出了几次：键是“种类”和“种类@角色编号”（角色 = fighterId，没有就是 killerFighterId）。 */
  readonly events: Map<string, number>;
}

export interface FrameInput {
  input: Partial<FighterInput>;
  lootUid?: number;
}

export interface ClientStats {
  /** 过了几帧；其中连接开着、对局在走的有几帧。 */
  frames: number;
  liveFrames: number;
  /** 打了几条补丁。 */
  applied: number;
  /** 开始走了以后、对局还在打，却一条补丁都没打的帧数；stallAt = 各是第几个“对局在走的帧”。 */
  stalls: number;
  readonly stallAt: number[];
  /** 每帧开头队列里有几条：出现过的最大值，和各个值出现的帧数。 */
  queueMax: number;
  readonly queueHist: number[];
  /** 一帧里打了几条：下标 = 条数。 */
  readonly perFrame: number[];
  /** 发了几条操作。 */
  sent: number;
}

export interface E2EClient {
  readonly label: string;
  readonly session: Session;
  /** 每帧调一次，返回这一帧的操作（null = 不发）。 */
  script: ((client: E2EClient) => FrameInput | null | undefined) | null;
  /** 连接断了以后自己过一会儿重连（被拒了不重连）。默认开。 */
  autoReconnect: boolean;
  reconnectMs: number;
  /** 连接开着吗。 */
  readonly online: boolean;
  /** 一共过了几帧（不清零）。 */
  readonly frame: number;
  stats: ClientStats;
  resetStats(): void;
  /** 走过的阶段（相邻不重复）；每帧、每收到一条消息之后各看一次。 */
  readonly phases: SessionPhase[];
  /** 房间关掉过这个人的哪些连接。 */
  readonly closes: { code: number; reason: string }[];
  /** 收到过的事件各几次（键和 MatchWatch.events 一样）。 */
  readonly seen: Map<string, number>;
  /** 收到的各种消息各几条、一共多少字。 */
  readonly got: Map<string, number>;
  bytes: number;
  /** 连了几次（含第一次）。 */
  opens: number;
  /** 下一条补丁整份核对。 */
  fullNext: boolean;
  /** 掐断连接。silent = 服务器那头不知道（只能等它自己发现）；否则服务器过一个延迟就知道。 */
  drop(options?: { silent?: boolean }): void;
  /** 连上（已经连着就先掐断）。 */
  connect(): void;
  /** 网络卡一下：这个方向上接下来 ms 毫秒里发的东西都憋着，到点一起到（up = 他发给服务器的，down = 服务器发给他的）。 */
  hiccup(ms: number, direction: 'up' | 'down' | 'both'): void;
}

/** 不走会话、直接往房间发字的连接（装坏人用）。没有延迟：发了当场到，房间回的当场记下。 */
export interface RawPeer {
  readonly label: string;
  readonly texts: string[];
  readonly messages: ServerMessage[];
  closed: { code: number; reason: string } | null;
  send(message: unknown): void;
  last<T extends ServerMessage['t']>(type: T): Extract<ServerMessage, { t: T }> | undefined;
  leave(): void;
}

export interface E2EOptions {
  /** 假的“安全随机数”和网络抖动的种子。 */
  seed?: number;
  /** 用哪一份规则（默认真的）。 */
  sim?: MatchSim;
  release?: string;
  tunables?: Partial<RoomTunables>;
  /** 服务器 → 客户端、客户端 → 服务器两个方向的网络。 */
  down?: Partial<NetShape>;
  up?: Partial<NetShape>;
  /** 房间的定时器多久醒一次（毫秒，默认 4）。 */
  pumpEveryMs?: number;
  /** 逐帧核对复制品（默认开）。 */
  check?: boolean;
  /** 每隔多少条 tick 整份核对一次（默认 47）。 */
  fullEvery?: number;
  /** 每条发给客户端的字里搜不该出现的东西（种子、密钥、别人的口令）。默认关（整局搜一遍要几秒）。 */
  secrecy?: boolean;
}

export interface JoinOptions extends Partial<Omit<SessionOptions, 'send' | 'now' | 'name'>> {
  /** 这个人的帧和表差多少毫秒（默认按进来的先后错开）。 */
  framePhaseMs?: number;
  /** 这个人一帧多少毫秒（默认 16.67；调一点点 = 他电脑的表比服务器的快或者慢）。 */
  frameMs?: number;
  /** 先不连（之后自己调 connect()）。 */
  offline?: boolean;
}

export interface E2E {
  readonly room: Room;
  /** 假表：现在第几毫秒。 */
  readonly time: number;
  readonly clients: E2EClient[];
  readonly reports: [kind: string, detail: string][];
  /** 每一局的录像，一行一个；logClosed[i] = 第 i 局的录像关了没有。 */
  readonly logs: string[][];
  readonly logClosed: boolean[];
  /** 最近一局的旁观记录；还没开过局是 null。matches = 开过的每一局。 */
  readonly match: MatchWatch | null;
  readonly matches: MatchWatch[];
  /** 房间一共走了几步。 */
  readonly roomSteps: number;
  /** 核对做了多少：tick 条数、整份的次数、begin 的次数、碰到“远处位置是旧的”几格、视野里的怪比了几只。 */
  readonly checks: { ticks: number; full: number; begins: number; stale: number; nearMonsters: number };
  /** 搜到的泄露（secrecy 开着才搜）。 */
  readonly leaks: string[];
  /** 已经登记了几样不该出现的东西。 */
  readonly secretCount: number;
  /** 进来一个人（建会话、连上、发 hello）。 */
  join(name: string, options?: JoinOptions): E2EClient;
  raw(label?: string): RawPeer;
  /** 表往前走这么多毫秒，把这段时间里该发生的事都做掉。 */
  advance(ms: number): void;
  /** 往前走 n 帧的时间。 */
  frames(n: number): void;
  /** 一帧一帧往前走，直到 done() 为真；走了 maxFrames 帧还不成就抛错。返回走了几帧。 */
  until(done: () => boolean, maxFrames: number, what?: string): number;
  header(index?: number): LogHeader;
}

// ───────────────────────── 小工具 ─────────────────────────

/** 定了种子的随机数（0 ～ 1）。只在测试里用。 */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 定了种子的假“安全随机数”：给的数都很大，写成文字不会和别的数字撞上。 */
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

/**
 * 一份“到第 endTick 步就判定结束”的规则：还活着的人里座位最小的夺冠，其余活着的按座位排名次（和 15 分钟硬上限的做法一样）。
 * 整局要打十来分钟，测试里要快点看到“打完”时用。
 */
export function quickSim(endTick: number, inner: MatchSim = REAL_SIM): MatchSim {
  return {
    createMatch: (options) => inner.createMatch(options),
    stepMatch(state, inputs) {
      inner.stepMatch(state, inputs);
      if (state.phase !== 'running' || state.tick < endTick) return;
      const winner = state.fighters.find((f) => f.alive)?.id ?? 0;
      let rank = 2;
      for (const f of state.fighters) if (f.alive && f.id !== winner) f.rank = rank++;
      finishMatch(state, winner);
    },
  };
}

/**
 * 一份“前 humans 个座位（真人）不会倒下”的规则：每一步开头把他们的血补满。别的都是真的。
 * 测的是网络这一路、和谁输谁赢无关的地方用它，免得规则的数值一调，测试里的人半路倒下。（用它录的录像不能拿真规则重放。）
 */
export function safeSim(humans: number, inner: MatchSim = REAL_SIM): MatchSim {
  return {
    createMatch: (options) => inner.createMatch(options),
    stepMatch(state, inputs) {
      for (let seat = 0; seat < humans; seat++) {
        const f = state.fighters[seat];
        if (f !== undefined && f.alive) f.hp = f.stats.maxHp;
      }
      inner.stepMatch(state, inputs);
    },
  };
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function tallyEvents(map: Map<string, number>, events: readonly SimEvent[]): void {
  for (const e of events) {
    bump(map, e.type);
    const who = (e as { fighterId?: number }).fighterId ?? (e as { killerFighterId?: number }).killerFighterId;
    if (typeof who === 'number') bump(map, `${e.type}@${who}`);
  }
}

interface Ev {
  at: number;
  n: number;
  run(): void;
}

/** 按时刻排的小顶堆；同一时刻先进的先出。 */
function createQueue() {
  const heap: Ev[] = [];
  let count = 0;
  const before = (a: Ev, b: Ev): boolean => a.at < b.at || (a.at === b.at && a.n < b.n);
  return {
    push(at: number, run: () => void): void {
      const ev: Ev = { at, n: count++, run };
      let i = heap.push(ev) - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (!before(ev, heap[up]!)) break;
        heap[i] = heap[up]!;
        i = up;
      }
      heap[i] = ev;
    },
    peek: (): Ev | undefined => heap[0],
    pop(): Ev {
      const top = heap[0]!;
      const last = heap.pop()!;
      if (heap.length > 0) {
        let i = 0;
        for (;;) {
          let child = i * 2 + 1;
          if (child >= heap.length) break;
          if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++;
          if (!before(heap[child]!, last)) break;
          heap[i] = heap[child]!;
          i = child;
        }
        heap[i] = last;
      }
      return top;
    },
  };
}

// ───────────────────────── 核对用的记录 ─────────────────────────

const HIST = 64;

/** 一局里核对要用的东西。 */
interface Mirror extends MatchWatch {
  baseline: Baseline | null;
  roomStepsAtStart: number;
  /** 结束后的这一轮里，上一条 tick 是发给几号的（用来数“又过了一步”）。 */
  lastSeat: number;
  /** 最近 64 步每个角色、每只怪的真实位置（x、z 交替）；histTick[k] = 那一格存的是第几步。 */
  readonly histTick: Int32Array;
  readonly histF: Float64Array[];
  readonly histM: Float64Array[];
}

/** 这条连接上的人对每样东西的档位（这里自己照定义记的）。 */
interface Viewer {
  readonly mirror: Mirror;
  readonly seat: number;
  eye: Eye;
  readonly tiers: ViewerTiers;
  ticks: number;
}

/** 跟着一条 tick 一起走的“他该看到什么”。 */
interface Expect {
  readonly mirror: Mirror;
  readonly seat: number;
  readonly tick: number;
  readonly focus: number;
  readonly lengths: [number, number, number, number];
  /** 全局、角色、遗物、事件。 */
  readonly small: { globals: unknown; fighters: Fighter[]; bags: unknown[]; events: unknown[] };
  readonly fighterTiers: Uint8Array;
  /** 视野里的怪：[编号, 该是什么样]。 */
  readonly near: [number, Monster][];
  /** 整份（projectView）和当时每只怪的档位；不是每条都有。 */
  readonly full: { view: MatchState; monsterTiers: Uint8Array } | null;
}

interface Link {
  readonly owner: ClientInner | null;
  peer: RoomPeer;
  /** 客户端这头还当它开着。 */
  alive: boolean;
  /** 房间那头还没关它、也还没被告知断了。 */
  serverOpen: boolean;
  aspect: number;
  viewer: Viewer | null;
  downLast: number;
  upLast: number;
  downGate: number;
  upGate: number;
}

interface ClientInner extends E2EClient {
  link: Link | null;
  /** 排在会话队列里的补丁各自该是什么样（和会话的队列一一对应）。 */
  pending: Expect[];
  /** 这份复制品上已经开始走了。 */
  playback: boolean;
  lastReplica: MatchState | null;
  frameCount: number;
  reopenAt: number;
}

// ───────────────────────── 家什本身 ─────────────────────────

export function createE2E(given: E2EOptions = {}): E2E {
  const seed = given.seed ?? 20261231;
  const random = mulberry(seed ^ 0x9e3779b9);
  const release = given.release ?? 'e2e-release';
  const down: NetShape = { latencyMs: 2, jitterMs: 0, burst: null, ...given.down };
  const up: NetShape = { latencyMs: 2, jitterMs: 0, burst: null, ...given.up };
  const pumpEveryMs = given.pumpEveryMs ?? 4;
  const checking = given.check !== false;
  const fullEvery = given.fullEvery ?? 47;
  const secrecy = given.secrecy === true;
  const inner = given.sim ?? REAL_SIM;

  let time = 1_000_000;
  let roomSteps = 0;
  const queue = createQueue();
  const clients: ClientInner[] = [];
  const reports: [string, string][] = [];
  const logs: string[][] = [];
  const logClosed: boolean[] = [];
  const matches: Mirror[] = [];
  const checks = { ticks: 0, full: 0, begins: 0, stale: 0, nearMonsters: 0 };
  const leaks: string[] = [];
  /** 不该出现在别人收到的东西里的字；owner = 唯一可以收到它的口令（空串 = 谁都不行）。whole = 要是一个完整的数才算。 */
  const secrets: { text: string; owner: string; what: string; whole: boolean }[] = [];
  const plans = plansOf();
  let mirror: Mirror | null = null;

  // ───────────── 规则外面包一层：拿到房间手里的状态，记下每一步 ─────────────

  function remember(m: Mirror): void {
    const state = m.state;
    const k = state.tick % HIST;
    m.histTick[k] = state.tick;
    const hf = m.histF[k]!;
    for (let i = 0; i < state.fighters.length; i++) {
      hf[i * 2] = state.fighters[i]!.x;
      hf[i * 2 + 1] = state.fighters[i]!.z;
    }
    const hm = m.histM[k]!;
    for (let i = 0; i < state.monsters.length; i++) {
      hm[i * 2] = state.monsters[i]!.x;
      hm[i * 2 + 1] = state.monsters[i]!.z;
    }
  }

  const sim: MatchSim = {
    createMatch(options) {
      const state = inner.createMatch(options);
      const m: Mirror = {
        state, matchId: -1, fed: [], fedTick: [], simSteps: 0, afterEnd: -1, events: new Map(),
        baseline: null, roomStepsAtStart: roomSteps, lastSeat: -1,
        histTick: new Int32Array(HIST).fill(-1),
        histF: Array.from({ length: HIST }, () => new Float64Array(state.fighters.length * 2)),
        histM: Array.from({ length: HIST }, () => new Float64Array(state.monsters.length * 2)),
      };
      remember(m);
      mirror = m;
      matches.push(m);
      return state;
    },
    stepMatch(state, inputs) {
      const m = mirror;
      if (m !== null && m.state === state) {
        m.fed.push(inputs.map((input) => (input === undefined ? undefined : { ...input })));
        m.fedTick.push(state.tick);
      }
      inner.stepMatch(state, inputs);
      if (m !== null && m.state === state) {
        m.simSteps++;
        tallyEvents(m.events, state.events);
        remember(m);
        if (state.phase !== 'running') {
          m.afterEnd = 0;
          m.lastSeat = -1;
        }
      }
    },
  };

  // ───────────── 房间 ─────────────

  const room = createRoom({
    sim,
    now: () => time,
    secureRandom: fakeSecureRandom(seed),
    release,
    report: (kind, detail) => void reports.push([kind, detail]),
    tunables: given.tunables,
    openLog: () => {
      const lines: string[] = [];
      const index = logs.push(lines) - 1;
      logClosed.push(false);
      return {
        write: (line) => {
          lines.push(line);
          if (lines.length === 1) guardMatchSecrets(JSON.parse(line) as LogHeader);
        },
        close: () => void (logClosed[index] = true),
      };
    },
  });

  function guardMatchSecrets(head: LogHeader): void {
    const add = (text: string, what: string, whole: boolean) => void secrets.push({ text, owner: '', what, whole });
    add(String(head.options.seed), '种子', true);
    add(head.options.seed.toString(16).padStart(8, '0'), '种子（十六进制）', false);
    add(head.key, '密钥', false);
    for (let i = 0; i < 8; i++) {
      const hex = head.key.slice(i * 8, i * 8 + 8);
      add(hex, `密钥第 ${i} 段`, false);
      add(String(parseInt(hex, 16)), `密钥第 ${i} 段（十进制）`, true);
    }
  }

  /** 房间发出去的一条：是别人的口令、种子、密钥吗。holder = 收的这个人自己的口令。 */
  function scan(label: string, holder: () => string, text: string): void {
    if (text.startsWith('{"t":"welcome"')) {
      const token = (JSON.parse(text) as { token: string }).token;
      if (!secrets.some((s) => s.text === token)) secrets.push({ text: token, owner: token, what: `${label} 的口令`, whole: false });
      return;
    }
    if (!secrecy) return;
    for (let i = 0; i < secrets.length; i++) {
      const s = secrets[i]!;
      if (!text.includes(s.text)) continue;
      if (s.owner !== '' && s.owner === holder()) continue;
      if (s.whole && !new RegExp(`(?<![\\d.])${s.text}(?![\\d.])`).test(text)) continue;
      leaks.push(`${label} 收到了 ${s.what}：${text.slice(0, 80)}`);
    }
  }

  function pump(): void {
    const m = mirror;
    if (m !== null) m.lastSeat = Infinity;
    roomSteps += room.pump();
    // 结束以后又过了几步，以房间实际走的步数为准（这一轮里没人连着时，上面靠 tick 数不出来）。
    if (m !== null && m.afterEnd >= 0) m.afterEnd = roomSteps - m.roomStepsAtStart - m.simSteps;
  }

  // ───────────── 假网络 ─────────────

  /** 现在发出去的一条什么时候到（同一个方向后发的不会先到）。 */
  function arrival(shape: NetShape, link: Link, dir: 'down' | 'up'): number {
    let at = time;
    if (shape.burst !== null) {
      let gate = dir === 'down' ? link.downGate : link.upGate;
      while (gate < time) gate += shape.burst.minGapMs + random() * (shape.burst.maxGapMs - shape.burst.minGapMs);
      if (dir === 'down') link.downGate = gate;
      else link.upGate = gate;
      at = gate;
    }
    at += shape.latencyMs + (shape.jitterMs > 0 ? random() * shape.jitterMs : 0);
    const last = dir === 'down' ? link.downLast : link.upLast;
    if (at < last) at = last;
    if (dir === 'down') link.downLast = at;
    else link.upLast = at;
    return at;
  }

  function newLink(owner: ClientInner | null): Link {
    // 每条连接的放行时刻各排各的（从一个随机的相位起）。
    return { owner, peer: undefined as unknown as RoomPeer, alive: true, serverOpen: true, aspect: clampAspect(undefined), viewer: null, downLast: 0, upLast: 0, downGate: time + random() * 16, upGate: time + random() * 16 };
  }

  /** 客户端发来的一条到了房间门口：照房间的规矩记下它报的宽高比（这里要用它算视野）。 */
  function observeUp(link: Link, text: string): void {
    if (!text.includes('"aspect"')) return;
    let raw: { t?: unknown; aspect?: unknown };
    try {
      raw = JSON.parse(text) as { t?: unknown; aspect?: unknown };
    } catch {
      return;
    }
    if (raw.t === 'hello') link.aspect = clampAspect(raw.aspect);
    else if (raw.t === 'in' && typeof raw.aspect === 'number' && Number.isFinite(raw.aspect)) {
      link.aspect = clampAspect(raw.aspect);
      if (link.viewer !== null) link.viewer.eye = eyeOf(link.viewer.seat, link.aspect);
    }
  }

  // ───────────── 照定义另算一份 ─────────────

  function expectTick(link: Link): Expect | undefined {
    const v = link.viewer;
    const m = mirror;
    if (!checking || v === null || m === null || v.mirror !== m || m.baseline === null) return undefined;
    const state = m.state;
    if (state.phase !== 'running') {
      if (v.seat <= m.lastSeat) m.afterEnd++;
      m.lastSeat = v.seat;
    }
    const tiers = v.tiers;
    updateTiers(tiers, state, v.eye, m.afterEnd > 0 ? m.afterEnd : 0);
    const seat = v.seat;
    const own = state.fighters[seat]!;
    const looting = own.alive ? own.looting : null;
    // 遮出来的记录都是新建的（不和真实状态共用会被改写的东西），可以直接留到客户端打补丁的那一帧；事件是原对象，抄一份。
    const small = {
      globals: projectGlobals(state, m.baseline.matchId),
      fighters: state.fighters.map((f, i) => projectFighter(f, TIER_NAMES[tiers.fighters[i]!]!, state.tick)),
      bags: state.bags.map((b, i) => projectBag(b, TIER_NAMES[tiers.bags[i]!]!, looting)),
      events: wire(filterEvents(state.events, state, eventViewerOf(seat, tiers))),
    };
    const near: [number, Monster][] = [];
    const mt = tiers.monsters;
    for (let i = 0; i < mt.length; i++) if (mt[i]! >= NEAR) near.push([i, projectMonster(state.monsters[i]!, 'near', m.baseline.monsters[i]!)]);
    v.ticks++;
    let full: Expect['full'] = null;
    if (link.owner !== null && (link.owner.fullNext || (v.ticks + seat * 7) % fullEvery === 0)) {
      link.owner.fullNext = false;
      full = { view: projectView(state, tiers, seat, m.baseline), monsterTiers: mt.slice() };
    }
    return {
      mirror: m, seat, tick: state.tick, focus: tiers.focus,
      lengths: [state.fighters.length, state.monsters.length, state.loot.length, state.bags.length],
      small, fighterTiers: tiers.fighters.slice(), near, full,
    };
  }

  /** 房间发了一份底稿：这条连接上的档位从头记起，另算一份整份的。 */
  function expectBegin(link: Link, text: string): MatchState | undefined {
    const m = mirror;
    const head = /^\{"t":"begin","seat":(\d+),"matchId":(\d+),/.exec(text);
    if (m === null || head === null) throw new Error(`begin 的开头不认识：${text.slice(0, 80)}`);
    const seat = Number(head[1]);
    if (m.baseline === null) {
      // 一局的第一份底稿：这时状态还是刚开局的样子，照它建核对用的开局记录。
      if (m.state.tick !== 0) throw new Error('第一份 begin 发出来时对局已经走过了');
      m.matchId = Number(head[2]);
      m.baseline = createBaseline(m.state, m.matchId);
    }
    const tiers = createTiers(m.state, seat);
    const eye = eyeOf(seat, link.aspect);
    updateTiers(tiers, m.state, eye, 0);
    link.viewer = { mirror: m, seat, eye, tiers, ticks: 0 };
    if (!checking) return undefined;
    const view = projectView(m.state, tiers, seat, m.baseline);
    view.events = [];
    return view;
  }

  function mismatch(client: ClientInner, tick: number, what: string, detail: string): never {
    throw new Error(`[${client.label}] 第 ${tick} 步的复制品，${what}：${detail}`);
  }

  /** 远处那几格允许是旧的：这个值必须是服务器最近 every 步之内真有过的。 */
  function wasRecently(m: Mirror, kind: 'fighter' | 'monster', id: number, path: string, got: unknown, want: Fighter | Monster, tick: number, every: number): boolean {
    if (path !== 'x' && path !== 'z') return false;
    const offset = id * 2 + (path === 'x' ? 0 : 1);
    for (let t = tick; t > tick - every && t >= 0; t--) {
      const k = t % HIST;
      if (m.histTick[k] !== t) continue;
      const was = kind === 'fighter' ? m.histF[k]![offset]! : m.histM[k]![offset]!;
      const far = kind === 'fighter'
        ? projectFighter({ ...(want as Fighter), [path]: was }, 'far', tick)
        : projectMonster({ ...(want as Monster), [path]: was }, 'far', m.baseline!.monsters[id]!);
      if (same((far as unknown as Record<string, unknown>)[path], got)) return true;
    }
    return false;
  }

  function checkRecord(client: ClientInner, e: Expect, kind: 'fighter' | 'monster', plan: Plan, id: number, got: object, want: Fighter | Monster, far: boolean): void {
    if (!far) {
      if (!same(got, want)) mismatch(client, e.tick, `${kind === 'fighter' ? '角色' : '怪'} ${id}`, firstDiff(got, want));
      return;
    }
    const every = kind === 'fighter' ? FAR_REFRESH_TICKS.fighter : FAR_REFRESH_TICKS.monster;
    for (let j = 0; j < plan.cells.length; j++) {
      const cell = plan.cells[j]!;
      const a = readCell(got, cell);
      const b = readCell(want, cell);
      if (same(a, b)) continue;
      const what = `远处的${kind === 'fighter' ? '角色' : '怪'} ${id} 的 ${cell.path}`;
      if (!plan.lazy[j]) mismatch(client, e.tick, what, `${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
      checks.stale++;
      if (!wasRecently(e.mirror, kind, id, cell.path, a, want, e.tick, every)) mismatch(client, e.tick, what, `${JSON.stringify(a)} 不是最近 ${every} 步之内有过的值（现在是 ${JSON.stringify(b)}）`);
    }
  }

  /** 会话刚把一条补丁打到复制品上：和当时另算的那一份比。 */
  function verifyTick(client: ClientInner, e: Expect, events: readonly SimEvent[]): void {
    const session = client.session;
    const r = session.replica!;
    checks.ticks++;
    if (r.tick !== e.tick) mismatch(client, e.tick, '步数', `${r.tick}`);
    if (session.seat !== e.seat) mismatch(client, e.tick, '座位', `${session.seat} ≠ ${e.seat}`);
    const lengths = [r.fighters.length, r.monsters.length, r.loot.length, r.bags.length];
    if (!same(lengths, e.lengths)) mismatch(client, e.tick, '数组长度', `${lengths.join('/')} ≠ ${e.lengths.join('/')}`);
    if (replicaFocus(r) !== e.focus || session.focus !== e.focus) mismatch(client, e.tick, '镜头跟谁', `${session.focus} ≠ ${e.focus}`);
    const globals = { seed: r.seed, tick: r.tick, phase: r.phase, winnerId: r.winnerId, nextItemUid: r.nextItemUid, circle: r.circle, showdown: r.showdown, rngState: r.rngState };
    if (!same(globals, e.small.globals)) mismatch(client, e.tick, '全局', firstDiff(globals, e.small.globals));
    for (let i = 0; i < r.fighters.length; i++) checkRecord(client, e, 'fighter', plans.fighter, i, r.fighters[i]!, e.small.fighters[i]!, e.fighterTiers[i] === FAR);
    if (!same(r.bags, e.small.bags)) mismatch(client, e.tick, '遗物', firstDiff(r.bags, e.small.bags));
    if (!same(r.events, e.small.events)) mismatch(client, e.tick, '事件', firstDiff(r.events, e.small.events));
    if (events !== r.events) mismatch(client, e.tick, '事件', 'applyNextTick 交出来的不是复制品上的那一份');
    for (const [i, want] of e.near) {
      checks.nearMonsters++;
      if (!same(r.monsters[i], want)) mismatch(client, e.tick, `视野里的怪 ${i}`, firstDiff(r.monsters[i], want));
    }
    if (e.full === null) return;
    checks.full++;
    const view = e.full.view;
    for (let i = 0; i < r.monsters.length; i++) checkRecord(client, e, 'monster', plans.monster, i, r.monsters[i]!, view.monsters[i]!, e.full.monsterTiers[i] === FAR);
    if (!same(r.loot, view.loot)) mismatch(client, e.tick, '散装备', firstDiff(r.loot, view.loot));
    if (!same(r.map, view.map)) mismatch(client, e.tick, '地图', firstDiff(r.map, view.map));
    if (!same(r.bags, view.bags)) mismatch(client, e.tick, '遗物（整份）', firstDiff(r.bags, view.bags));
  }

  // ───────────── 客户端 ─────────────

  function notePhase(client: ClientInner): void {
    const phase = client.session.phase;
    if (client.phases[client.phases.length - 1] !== phase) client.phases.push(phase);
  }

  /** 会话的队列被清空过（新底稿、断了、出错）：跟着走的那些也不要了。 */
  function trimPending(client: ClientInner): void {
    if (client.session.queued === 0 && client.pending.length > 0) client.pending.length = 0;
  }

  function deliverDown(link: Link, text: string, expect: Expect | MatchState | undefined): void {
    const client = link.owner;
    if (client === null || !link.alive || client.link !== link) return;
    const session = client.session;
    const kind = text.startsWith('{"t":"tick"') ? 'tick' : (/^\{"t":"(\w+)"/.exec(text)?.[1] ?? '?');
    bump(client.got, kind);
    client.bytes += text.length;
    const queued = session.queued;
    session.receive(text);
    if (kind === 'tick') {
      if (session.queued === queued + 1) {
        if (checking) {
          if (expect === undefined) throw new Error(`[${client.label}] 收了一条没有对照的 tick`);
          client.pending.push(expect as Expect);
        }
      } else trimPending(client);
    } else {
      trimPending(client);
      if (kind === 'begin') {
        client.playback = false;
        if (session.replica === client.lastReplica || session.replica === null) throw new Error(`[${client.label}] 会话没有收下这份 begin：${session.problem}`);
        client.lastReplica = session.replica;
        if (expect !== undefined) {
          checks.begins++;
          const view = expect as MatchState;
          if (!same(session.replica, view)) mismatch(client, view.tick, '底稿', firstDiff(session.replica, view));
        }
      }
    }
    notePhase(client);
  }

  function sendDown(link: Link, text: string): void {
    const client = link.owner;
    let expect: Expect | MatchState | undefined;
    if (text.startsWith('{"t":"tick"')) expect = expectTick(link);
    else if (text.startsWith('{"t":"begin"')) expect = expectBegin(link, text);
    if (client !== null) scan(client.label, () => client.session.token, text);
    queue.push(arrival(down, link, 'down'), () => deliverDown(link, text, expect));
  }

  /** 客户端这头的连接没了：告诉会话，需要的话排一次重连。 */
  function lostLink(client: ClientInner, code?: number): void {
    const link = client.link;
    if (link === null) return;
    link.alive = false;
    client.link = null;
    client.pending.length = 0;
    client.playback = false;
    client.session.closed(code);
    notePhase(client);
    client.reopenAt = client.autoReconnect ? time + client.reconnectMs : Infinity;
  }

  /** 服务器那头过一个延迟才知道这条连接断了（排在还在路上的消息后面）。 */
  function tellServerGone(link: Link): void {
    queue.push(arrival(up, link, 'up'), () => {
      if (!link.serverOpen) return;
      link.serverOpen = false;
      link.peer.disconnected();
      pump();
    });
  }

  function open(client: ClientInner): void {
    if (client.link !== null) {
      const old = client.link;
      lostLink(client);
      tellServerGone(old);
    }
    const link = newLink(client);
    client.link = link;
    client.reopenAt = Infinity;
    client.opens++;
    link.peer = room.connect({
      remote: client.label,
      send: (text) => sendDown(link, text),
      close(code, reason) {
        link.serverOpen = false;
        client.closes.push({ code, reason });
        // 已经在路上的消息先到，然后客户端才发现连接关了。
        queue.push(arrival(down, link, 'down'), () => {
          if (client.link === link) lostLink(client, code);
        });
      },
    });
    client.session.opened();
    notePhase(client);
  }

  function emptyStats(): ClientStats {
    return { frames: 0, liveFrames: 0, applied: 0, stalls: 0, stallAt: [], queueMax: 0, queueHist: [], perFrame: [], sent: 0 };
  }

  function runFrame(client: ClientInner): void {
    const session = client.session;
    const stats = client.stats;
    client.frameCount++;
    stats.frames++;
    if (client.link === null && time >= client.reopenAt && session.phase !== 'refused') open(client);
    if (session.update() && client.link !== null) {
      const link = client.link;
      lostLink(client);
      tellServerGone(link);
    }
    if (session.replica !== client.lastReplica) {
      // 复制品没了（回到选职业）。新的复制品在收到 begin 的那一刻已经记过了。
      client.lastReplica = session.replica;
      client.playback = false;
      client.pending.length = 0;
    }
    const waiting = session.queued;
    const live = client.link !== null && session.replica !== null && session.phase === 'playing';
    if (live) {
      stats.liveFrames++;
      if (waiting > stats.queueMax) stats.queueMax = waiting;
      stats.queueHist[waiting] = (stats.queueHist[waiting] ?? 0) + 1;
    }
    const plan = session.planTicks();
    let applied = 0;
    for (let i = 0; i < plan; i++) {
      const result = session.applyNextTick();
      if (!result.ok) break;
      applied++;
      tallyEvents(client.seen, result.events);
      if (checking) {
        const expect = client.pending.shift();
        if (expect === undefined) throw new Error(`[${client.label}] 会话打了一条这里没有对照的补丁（第 ${result.tick} 步）`);
        verifyTick(client, expect, result.events);
      }
    }
    trimPending(client);
    if (checking && client.pending.length !== session.queued) throw new Error(`[${client.label}] 会话的队列（${session.queued}）和这里跟着的（${client.pending.length}）对不上`);
    stats.applied += applied;
    if (live) {
      stats.perFrame[applied] = (stats.perFrame[applied] ?? 0) + 1;
      if (applied > 0) client.playback = true;
      else if (client.playback && session.over === null && client.session.replica!.phase === 'running') {
        stats.stalls++;
        stats.stallAt.push(stats.liveFrames);
      }
    }
    const act = client.script?.(client);
    if (act !== null && act !== undefined && session.sendInput(act.input as FighterInput, act.lootUid ?? 0) > 0) stats.sent++;
    notePhase(client);
  }

  function join(name: string, options: JoinOptions = {}): E2EClient {
    const { framePhaseMs, frameMs, offline, ...rest } = options;
    const label = name === '' ? `c${clients.length}` : name;
    const session = createSession({
      aspect: 16 / 9, build: release,
      ...rest,
      name,
      now: () => time,
      send: (text) => {
        const link = client.link;
        if (link === null || !link.alive) throw new Error(`[${label}] 连接没开着，会话却发了消息`);
        queue.push(arrival(up, link, 'up'), () => {
          if (!link.serverOpen) return;
          observeUp(link, text);
          link.peer.receive(text);
          pump();
        });
      },
    });
    const client: ClientInner = {
      label, session, script: null, autoReconnect: true, reconnectMs: 1000,
      get online() {
        return client.link !== null;
      },
      get frame() {
        return client.frameCount;
      },
      stats: emptyStats(),
      resetStats() {
        client.stats = emptyStats();
      },
      phases: [], closes: [], seen: new Map(), got: new Map(), bytes: 0, opens: 0, fullNext: false,
      drop(how = {}) {
        const link = client.link;
        if (link === null) return;
        lostLink(client);
        if (how.silent !== true) tellServerGone(link);
      },
      connect() {
        open(client);
      },
      hiccup(ms, direction) {
        const link = client.link;
        if (link === null) return;
        if (direction !== 'down' && link.upLast < time + ms) link.upLast = time + ms;
        if (direction !== 'up' && link.downLast < time + ms) link.downLast = time + ms;
      },
      link: null, pending: [], playback: false, lastReplica: null, frameCount: 0, reopenAt: Infinity,
    };
    clients.push(client);
    notePhase(client);
    // 每个人的帧和表错开一点（真的浏览器不会和服务器对齐）。
    const phase = framePhaseMs ?? ((clients.length * 5.3) % FRAME_MS);
    let k = 0;
    const base = time + phase;
    const every = frameMs ?? FRAME_MS;
    const tick = (): void => {
      runFrame(client);
      k++;
      queue.push(base + k * every, tick);
    };
    queue.push(base, tick);
    if (offline !== true) open(client);
    return client;
  }

  function raw(label = `raw${clients.length}`): RawPeer {
    let token = '';
    const peer: RawPeer = {
      label, texts: [], messages: [], closed: null,
      send(message) {
        if (peer.closed !== null) return;
        link.peer.receive(typeof message === 'string' ? message : JSON.stringify(message));
        pump();
      },
      last(type) {
        for (let i = peer.messages.length - 1; i >= 0; i--) if (peer.messages[i]!.t === type) return peer.messages[i] as never;
        return undefined;
      },
      leave() {
        link.peer.disconnected();
        pump();
      },
    };
    const link = newLink(null);
    link.peer = room.connect({
      remote: label,
      send(text) {
        scan(label, () => token, text);
        // 一条 tick 就是一大段，只留开头；别的留全文。
        peer.texts.push(text.startsWith('{"t":"tick"') ? text.slice(0, 40) : text);
        const message = parseServerMessage(text);
        if (message === null) return;
        if (message.t === 'welcome') token = message.token;
        if (message.t !== 'tick' && message.t !== 'begin') peer.messages.push(message);
      },
      close(code, reason) {
        peer.closed = { code, reason };
      },
    });
    return peer;
  }

  // ───────────── 走表 ─────────────

  let pumpCount = 0;
  const pumpBase = time;
  const pumpTimer = (): void => {
    pump();
    pumpCount++;
    queue.push(pumpBase + pumpCount * pumpEveryMs, pumpTimer);
  };
  queue.push(pumpBase, pumpTimer);

  function advance(ms: number): void {
    const target = time + ms;
    for (;;) {
      const next = queue.peek();
      if (next === undefined || next.at > target) break;
      queue.pop();
      if (next.at > time) time = next.at;
      next.run();
    }
    time = target;
  }

  return {
    room,
    get time() {
      return time;
    },
    clients, reports, logs, logClosed,
    get match() {
      return mirror;
    },
    matches,
    get roomSteps() {
      return roomSteps;
    },
    checks, leaks,
    get secretCount() {
      return secrets.length;
    },
    join, raw, advance,
    frames: (n) => advance(n * FRAME_MS),
    until(done, maxFrames, what = '等的那件事') {
      for (let i = 0; i < maxFrames; i++) {
        if (done()) return i;
        advance(FRAME_MS);
      }
      if (done()) return maxFrames;
      throw new Error(`走了 ${maxFrames} 帧，${what} 还是没等到`);
    },
    header: (index = logs.length - 1) => JSON.parse(logs[index]![0]!) as LogHeader,
  };
}

// ───────────────────────── 照着复制品玩的脚本玩家 ─────────────────────────

/**
 * 一个只看自己那份复制品的脚本玩家（和真人一样：屏幕上有什么才知道什么），每帧出一条操作：
 *  - 对比窗口开着：站住；过了防误触的那一小会儿就选（装备编号单数替换、双数分解），带上窗口里那一件的编号；
 *  - 附近有散装备 / 遗物：走过去，到跟前按拾取；
 *  - 否则找最近的小怪走过去（到跟前站住，普攻是自动的），隔一会儿按一次 Q；路远时隔一会儿冲刺一次；
 *  - 快出圈了先往圈里走。
 */
export function scriptedPlayer(): (client: E2EClient) => FrameInput | null {
  let n = 0;
  return (client) => {
    const session = client.session;
    const r = session.replica;
    const seat = session.seat;
    if (r === null || seat === null) return null;
    n++;
    const me = r.fighters[seat]!;
    if (!me.alive) return { input: { moveX: 0, moveZ: 0 } };
    if (me.looting !== null) {
      const uid = me.looting.itemUid;
      if (r.tick >= me.looting.decideTick + 2) return { input: { moveX: 0, moveZ: 0, lootChoice: uid % 2 === 1 ? 'replace' : 'dismantle' }, lootUid: uid };
      return { input: { moveX: 0, moveZ: 0 } };
    }
    const toward = (x: number, z: number, more: Partial<FighterInput> = {}): FrameInput => {
      const d = Math.hypot(x - me.x, z - me.z) || 1;
      return { input: { moveX: (x - me.x) / d, moveZ: (z - me.z) / d, ...more } };
    };
    const circle = r.circle;
    if (Math.hypot(me.x - circle.cx, me.z - circle.cz) > circle.radius - 12) return toward(circle.cx, circle.cz, { dash: n % 120 === 0 });
    // 最近的掉落物（散装备和遗物一起比）。
    let dropX = 0;
    let dropZ = 0;
    let dropD = 45;
    for (const list of [r.loot, r.bags]) {
      for (const it of list) {
        if (!it.alive) continue;
        const d = Math.hypot(it.x - me.x, it.z - me.z);
        if (d < dropD) {
          dropD = d;
          dropX = it.x;
          dropZ = it.z;
        }
      }
    }
    if (dropD < 45) {
      if (dropD <= 2) return { input: { moveX: 0, moveZ: 0, interact: n % 5 === 0 } };
      return toward(dropX, dropZ);
    }
    // 最近的小怪（档位低的优先：远一倍也先打低档的）。
    let foe: Monster | null = null;
    let foeScore = Infinity;
    for (const m of r.monsters) {
      if (!m.alive || m.tier > 2) continue;
      const score = Math.hypot(m.x - me.x, m.z - me.z) * m.tier;
      if (score < foeScore) {
        foeScore = score;
        foe = m;
      }
    }
    if (foe === null) return { input: { moveX: 0, moveZ: 0 } };
    const d = Math.hypot(foe.x - me.x, foe.z - me.z);
    if (d <= 1.7) return { input: { moveX: 0, moveZ: 0, whirlwind: n % 45 === 0 } };
    return toward(foe.x, foe.z, { dash: d > 14 && n % 150 === 0, whirlwind: d < 5 && n % 45 === 0 });
  };
}

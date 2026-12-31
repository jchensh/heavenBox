/**
 * 局域网对战，服务器端的“房间”：谁在房间里、谁是房主、什么时候开打、每一步喂什么操作、发给谁什么。
 * 两边怎么对话照 docs/lan-versus.md 第 5.1 节；数据怎么遮、怎么发在同目录的其他文件里（见 README.md）。
 *
 * 这里是纯逻辑，不碰网络、文件、时钟、随机数——全是外面传进来的：
 *   createRoom({ sim, now, secureRandom, release, openLog?, report?, wallClock?, tunables? })
 *   room.connect({ send, close, remote? }) → { receive(text), disconnected() }   每来一条连接调一次；房间只往 send 里写文字
 *   room.pump() → 这次走了几步      定时器每次醒来调一次，每收到一条消息之后也调一次：看一眼表，把该走的步数补上，顺带处理超时
 *
 * 这份文档没写死、这里定下来的规矩（改之前先想清楚，浏览器那一头和测试都照这些）：
 *  - 成员：报到（hello）成功才算房间里的人。没有座位的人（没开打时的所有人、对局中途进来等着的人）一断开就从房间里去掉，
 *    口令当场作废；有座位、对局还在打的人断开后留 60 秒（电脑替他打），过了 60 秒去掉。对局打完（发 over）的那一刻还没连回来的也去掉。
 *  - 口令只要还对得上房间里的某个人就认：那个人的旧连接还挂着（浏览器先发现断线、服务器还没发现）就把旧连接顶掉。
 *    对不上（过期了、瞎编的）当新人进。
 *  - 带口令连回来要发一整份底稿（约 200 KB），所以有限速：同一个人两份“连回来的底稿”之间至少隔 1 秒（来得太快的那一次先只发
 *    welcome 和 room，底稿到点再发，这期间不给他发 tick）；一分钟里连回来超过 12 次，这一次按“发得太快”拒掉，口令作废
 *    （他那条旧连接要是还在，照常用；断了就回不来了）。
 *  - 同一个地址（transport.remote 一样）最多进 2 个人，多的按“这个地址的人太多了”拒掉；没给 remote 的不限。
 *    服务器对本机回环不给 remote（见 tools/play-host.mjs）：能从回环连进来的只有开服务器的那台电脑自己。
 *  - 房主：只在房主被从房间里去掉时才换，换给最早进来而且连着的人。所以对局中房主掉线 60 秒内房主还是他（这期间也用不着房主）；
 *    没开打或者打完以后房主一断开，当场换人，别人不用干等。
 *  - 房间满 = 房间里已经有 8 个人（含等着的、掉线还没过期的）。
 *  - 没准备的人开战时由房间用安全随机数在四个职业里抽一个（不看每个职业的名额）。
 *  - 一局里有座位的人全都走光了（60 秒都过了）：这一局不再打下去，房间回到选职业，等着的人可以开新的一局。
 *  - 掉线时把那个人当时的“自动分解门槛 / 主词条保护”记下来（电脑代打时会改门槛）；他回来后的第一条操作带上它们，和单机里关掉代打时一样。
 *  - 操作里带的宽高比（aspect）收到就生效，不等那条操作排到；没在打的时候收到的也记下（下一局用），那条操作本身不理。
 *  - 操作队列：每一步用一条。队列里排在前面的“只有方向”的旧操作直接跳过（只用最新的方向，不让旧操作压着越积越晚）；
 *    带着按键、搜刮的选择、设置的一条不跳、一条不丢，一步用一条。队列最多 4 条，满了先丢只有方向的；条条都带着按键才把最老的并进下一条。
 *  - 人倒下以后他的操作照样从队列里取（ack 照走），但不喂给规则，也不进录像。
 *  - tick 消息里的 ack：还一条都没用过是 0（客户端的流水号从 1 起）；连回来以后重新从 0 起。
 *  - 一秒超过 120 条、连着 20 条读不懂：只断开这条连接（有座位的话电脑接管，60 秒内可以带口令回来）。
 *  - 定时器睡过头：一次最多补 5 步，剩下的不补，表从现在重新算（对局慢了那一下，不会事后快进）。时钟倒着走也是重新算。
 *  - pump 隔了 2 秒以上才来一次 = 服务器自己卡住了（或者电脑睡了一下）：这一段不算在任何人头上——“多久没报到、多久没说话、
 *    掉线了多久”都把这一段扣掉。不扣的话，服务器卡 10 秒，醒来第一件事就是把所有人都当成“太久没说话”踢掉。
 *  - 版本对不上的人不让进。服务器说这个房间用的已经是旧版本（options.superseded，见 tools/play-host.mjs：发布了新版、
 *    而这个房间里的一局还没打完）时，给他的是另一句话和另一个原因（old-room）：这时候刷新页面没有用，要等这一局打完。
 *
 * 保密：种子、搅随机数的密钥、随机数状态、别人的口令，绝不出现在任何 send() 里（有测试把一整局发出去的每个字节搜一遍）。
 * 它们只进录像（openLog 给的那个“收的人”），录像只能留在服务器本地。
 *
 * 这个文件只能引入 assets/sim 和 assets/net 自己（服务器的 Node 直接读它，见 README.md）。
 */
import { CLASS_IDS, FIGHTER_COUNT, TICKS_PER_SECOND } from '../sim/config.ts';
import type { ClassId, FighterInput, MatchState } from '../sim/types.ts';
import { restInput, sanitizeInput } from './net-input.ts';
import { type LogSink, type MatchLog, type MatchSim, createMatchLog, setBotDriver, standingsOf } from './net-log.ts';
import {
  type ClientHello, type ClientIn, type ClientMessage, type RoomPlayer, type ServerMessage,
  NET_LIMITS, NET_PROTOCOL, REFUSE, cleanName, parseClientMessage, reservedNames,
} from './net-protocol.ts';
import { RNG_VEIL_KEY_WORDS, isRngVeilKey, veilRng } from './net-rng-veil.ts';
import { type TickShare, type ViewerSync, createTickShare, createViewerSync } from './net-sync.ts';
import { type Baseline, createBaseline } from './net-view.ts';

// ───────────────────────── 对外的类型和常量 ─────────────────────────

/** 可以调的数，和它们的默认值（docs/lan-versus.md 第 4、5 节）。 */
export const ROOM_DEFAULTS = {
  /** 每秒走几步。 */
  ticksPerSecond: TICKS_PER_SECOND,
  /** 连上以后多久之内必须报到（毫秒）。 */
  helloTimeoutMs: 5000,
  /** 多久没收到某个人的任何消息就按断开处理（毫秒）。 */
  silenceTimeoutMs: 10_000,
  /** 有座位的人掉线后，口令留多久（毫秒）。 */
  reconnectGraceMs: 60_000,
  /** 每个座位最多攒几条操作。 */
  inputQueue: 4,
  /** 一条连接一秒最多发几条消息（什么消息都算）。 */
  floodPerSecond: 120,
  /** 连着几条读不懂的消息就断开。 */
  badMessagesInRow: 20,
  /** 房间最多几个人（不会超过一局的人数 8）。 */
  seats: FIGHTER_COUNT,
  /** 规则判定结束以后再走几步才发 over（3 秒，镜头转到冠军身上）。 */
  afterEndTicks: TICKS_PER_SECOND * 3,
  /** pump 一次最多补几步。 */
  catchUpTicks: 5,
  /** pump 隔了这么久才来一次，就当服务器自己卡住了：这一段不算在任何人的超时里（毫秒）。 */
  stallMs: 2000,
  /** 同一个地址（transport.remote）最多进几个人；没给 remote 的不限。 */
  perAddress: 2,
  /** 同一个人两份“带口令连回来的底稿”之间至少隔多久（毫秒）。 */
  beginGapMs: 1000,
  /** 同一个人一分钟里最多带口令连回来几次；再多就拒掉、口令作废。 */
  resumesPerMinute: 12,
} as const;

export type RoomTunables = { -readonly [K in keyof typeof ROOM_DEFAULTS]: number };

/** 房间关掉一条连接时给的原因码（WebSocket 留给应用自己用的 4000 段）。 */
export const ROOM_CLOSE = {
  /** 不让进 / 被请出去（之前已经发过一条 refuse 说明原因）。 */
  refused: 4001,
  /** 同一个人带着口令从新的连接进来了，旧的这条作废。 */
  replaced: 4002,
  /** 太久没收到他的消息。 */
  silent: 4003,
  /** 连着发读不懂的消息。 */
  garbage: 4004,
  /** 往这条连接上发东西时出了错。 */
  failed: 4005,
  /** 房间关了（服务要停）。 */
  shutdown: 4006,
} as const;

/** notice 消息的 kind。 */
export const ROOM_NOTICE = {
  left: 'left',
  back: 'back',
  host: 'host',
  abort: 'abort',
  startFailed: 'start-failed',
} as const;

/** 一条连接：房间只会调这两个函数。send 抛错 = 这条连接坏了（只断开它一个）。 */
export interface RoomTransport {
  send(text: string): void;
  close(code: number, reason: string): void;
  /** 对方的地址：写进 report，也用来数“同一个地址进了几个人”（见 ROOM_DEFAULTS.perAddress）。不给 = 不限他。 */
  readonly remote?: string;
  /** 这条连接报到成功、算房间里的人了（新人进门，或者带口令连回来）的那一刻调一次。服务器靠它分清“还没报到的连接”。 */
  admitted?(): void;
}

/** connect 的返回值：收到一条消息调 receive，连接断了调 disconnected（多调几次没关系）。两个都不会抛错。 */
export interface RoomPeer {
  receive(text: string): void;
  disconnected(): void;
}

export interface RoomOptions {
  /** 规则层的 createMatch / stepMatch（服务器递进来“现在发布的那一版”）。 */
  readonly sim: MatchSim;
  /** 现在是第几毫秒。只用来算间隔，不要求是几点几分；最好是不会被对时改动的那种表。 */
  now(): number;
  /** 安全随机数（服务器接 node:crypto）：每次给一个 0 ～ 2^32-1 的整数。种子、对局编号、密钥、口令、随机职业都从这里来。 */
  readonly secureRandom: { uint32(): number };
  /** 服务器发的是哪一版成品。空串 = 不核对版本。 */
  readonly release: string;
  /** 每开一局调一次，给一个收录像的（见 net-log.ts）；不给、或者返回 null = 这一局不录。 */
  openLog?(info: { matchId: number; startedAt: number; release: string }): LogSink | null | undefined;
  /** 房间想让服务器记一笔的事（规则抛错、发送失败、录像写不了……）。kind 给程序看，detail 给人看。 */
  report?(kind: string, detail: string): void;
  /** 录像开头的“开局时刻”用的表（毫秒）；不给就用 now()。 */
  wallClock?(): number;
  /** 服务器已经换了新版本、这个房间用的是旧的：返回 true。版本对不上的人这时收到的是“等这一局打完”，不是“请刷新”。不给 = 永远是 false。 */
  superseded?(): boolean;
  readonly tunables?: Partial<RoomTunables>;
}

/** 房间现在的样子（给服务器的状态页和测试看；里面没有任何保密的东西）。 */
export interface RoomSnapshot {
  phase: 'lobby' | 'playing' | 'ended';
  players: RoomPlayer[];
  /** 挂着的连接数（含还没报到的）。 */
  connections: number;
  /** 对局的公开编号和现在第几步；没在打是 null。 */
  matchId: number | null;
  matchTick: number | null;
}

export interface Room {
  connect(transport: RoomTransport): RoomPeer;
  /** 看一眼表：处理超时，把该走的步数走掉。返回这次走了几步。 */
  pump(): number;
  snapshot(): RoomSnapshot;
  /** 服务要停：正在打的一局在录像里记成中断，所有连接关掉，房间清空。 */
  shutdown(): void;
}

// ───────────────────────── 里面用的记录 ─────────────────────────

interface Conn {
  readonly transport: RoomTransport;
  /** 还能不能往上发。 */
  open: boolean;
  /** 已经善后过了（不再理它的任何事）。 */
  dropped: boolean;
  member: Member | null;
  /** 连上的时刻、最近一次收到消息的时刻（服务器自己卡住的那一段会从里面扣掉，见 forgive）。 */
  since: number;
  heardAt: number;
  /** 最近若干条消息各是什么时候到的（环形，量“一秒几条”用）。 */
  readonly stamps: number[];
  stampAt: number;
  /** 连着几条读不懂。 */
  bad: number;
}

interface Member {
  readonly id: number;
  readonly name: string;
  token: string;
  classId: ClassId | null;
  ready: boolean;
  conn: Conn | null;
  /** 断开的时刻（连着时没有意义）。 */
  lostAt: number;
  seat: number | null;
  aspect: number;
  sync: ViewerSync | null;
  readonly queue: ClientIn[];
  /** 上一条用掉的操作（队列空了照它的方向接着走）。 */
  last: FighterInput | null;
  ack: number;
  /** 他的角色现在是电脑在打。 */
  botDriven: boolean;
  /** 交还给他时要带回去的设置。 */
  restore: { below: number; keep: boolean } | null;
  /** 他是从哪个地址连进来的（没给是空串）。 */
  remote: string;
  /** 上一份“连回来的底稿”是什么时候发的；欠着一份还没发（等到点）；最近一分钟里连回来的时刻。 */
  beginAt: number;
  beginDue: boolean;
  readonly resumes: number[];
}

interface Match {
  readonly state: MatchState;
  readonly matchId: number;
  readonly key: number[];
  readonly baseline: Baseline;
  share: TickShare;
  readonly log: MatchLog | null;
  /** 录像写不了这件事记过一笔了没有。 */
  logFailNoted: boolean;
  /** 第 0 步对应的时刻；到现在一共走了几步（含结束后的那 3 秒）。 */
  clockStart: number;
  steps: number;
  /** 规则判定结束后又走了几步；还没结束是 -1。 */
  afterEnd: number;
  readonly humanCount: number;
  /** 座位 → 房间里的人（人已经被去掉了是 null，那个角色一直由电脑打）。 */
  readonly bySeat: (Member | null)[];
  readonly inputs: (FighterInput | undefined)[];
}

const TEXT = {
  protocol: '版本对不上，请刷新页面。',
  build: '游戏更新了，请刷新页面。',
  oldRoom: '上一局还在用旧版本打，打完才能进。过一会儿再刷新页面。',
  full: '房间满了，等有人离开再进。',
  crowded: '这个地址进房间的人太多了。',
  badHello: '没有按规矩报到，连接已断开。',
  lateHello: '太久没有报到，连接已断开。',
  flood: '消息发得太多太快，连接已断开。',
  abort: '这一局出了问题，已经回到房间，可以重新开。',
  empty: '这一局的人都走了，已经回到房间。',
  startFailed: '开不了局，请再试一次。',
} as const;

const STEP_ABORTED = 0;
const STEP_OK = 1;
const STEP_LAST = 2;

/** 口令比对：不管哪一位不一样，都把整段比完（比的时间不透露“前几位对了”）。 */
function sameToken(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < NET_LIMITS.shortText; i++) diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return diff === 0;
}

/** 这条操作里除了方向还有别的：按键、搜刮的选择、设置。 */
function carriesPress(input: FighterInput): boolean {
  return input.dash || input.whirlwind || input.interact || input.lootChoice !== 'none' || input.autoDismantleBelow !== undefined || input.autoKeepMain !== undefined;
}

function tunable(value: number | undefined, fallback: number, min: number, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return fallback;
  return value > max ? max : value;
}

// ───────────────────────── 房间 ─────────────────────────

export function createRoom(options: RoomOptions): Room {
  const { sim, release } = options;
  const now = (): number => options.now();
  const given = options.tunables ?? {};
  const tps = tunable(given.ticksPerSecond, ROOM_DEFAULTS.ticksPerSecond, 1);
  const helloTimeoutMs = tunable(given.helloTimeoutMs, ROOM_DEFAULTS.helloTimeoutMs, 1);
  const silenceTimeoutMs = tunable(given.silenceTimeoutMs, ROOM_DEFAULTS.silenceTimeoutMs, 1);
  const reconnectGraceMs = tunable(given.reconnectGraceMs, ROOM_DEFAULTS.reconnectGraceMs, 0);
  const inputQueue = Math.floor(tunable(given.inputQueue, ROOM_DEFAULTS.inputQueue, 1));
  const floodPerSecond = Math.floor(tunable(given.floodPerSecond, ROOM_DEFAULTS.floodPerSecond, 1));
  const badMessagesInRow = Math.floor(tunable(given.badMessagesInRow, ROOM_DEFAULTS.badMessagesInRow, 1));
  const seats = Math.floor(tunable(given.seats, ROOM_DEFAULTS.seats, 1, FIGHTER_COUNT));
  const afterEndTicks = Math.floor(tunable(given.afterEndTicks, ROOM_DEFAULTS.afterEndTicks, 0));
  const catchUpTicks = Math.floor(tunable(given.catchUpTicks, ROOM_DEFAULTS.catchUpTicks, 1));
  const stallMs = tunable(given.stallMs, ROOM_DEFAULTS.stallMs, 1);
  const perAddress = Math.floor(tunable(given.perAddress, ROOM_DEFAULTS.perAddress, 1));
  const beginGapMs = tunable(given.beginGapMs, ROOM_DEFAULTS.beginGapMs, 0);
  const resumesPerMinute = Math.floor(tunable(given.resumesPerMinute, ROOM_DEFAULTS.resumesPerMinute, 1));
  /** 和客户端报的版本比的时候用的样子（客户端那边读进来时只留了可见的 ASCII、最多 64 个字）。 */
  const releaseKey = release.replace(/[^\x21-\x7e]/g, '').slice(0, NET_LIMITS.shortText);

  let phase: 'lobby' | 'playing' | 'ended' = 'lobby';
  const conns = new Set<Conn>();
  /** 房间里的人，按进来的先后。 */
  const members: Member[] = [];
  let host: Member | null = null;
  let nextId = 1;
  let match: Match | null = null;
  /** 上一次 pump 是什么时候（看服务器自己有没有卡住）。 */
  let lastPumpAt = now();

  /** 正在处理一件事（收消息 / 走表）。处理的中途又被叫到（比如 send 里当场报告断线）就先排着。 */
  let busy = false;
  const later: (() => void)[] = [];
  /** 发送失败、等着善后的连接。 */
  const failed: Conn[] = [];

  function note(kind: string, detail: string): void {
    try {
      options.report?.(kind, detail);
    } catch {
      // 记一笔的人自己出错不能影响房间。
    }
  }
  const brief = (error: unknown): string => String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 600);

  function word(): number {
    const v = options.secureRandom.uint32();
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new Error('net-room：secureRandom.uint32() 给的不是 0 ～ 2^32-1 的整数');
    return v;
  }
  /** 一个猜不到的口令：6 个安全随机数（192 位）写成 48 个十六进制字符。 */
  function newToken(): string {
    let text = '';
    for (let i = 0; i < 6; i++) text += word().toString(16).padStart(8, '0');
    return text;
  }

  // ───────────── 发 ─────────────

  function sendText(conn: Conn, text: string): void {
    if (!conn.open) return;
    try {
      conn.transport.send(text);
    } catch (error) {
      // 只坏这一条：先不许再发，等手头的事做完再善后（免得一边群发一边改名单）。
      conn.open = false;
      failed.push(conn);
      note('send-failed', `${conn.transport.remote ?? ''} ${brief(error)}`);
    }
  }
  function sendTo(conn: Conn | null, message: ServerMessage): void {
    if (conn !== null && conn.open) sendText(conn, JSON.stringify(message));
  }
  /** 发给房间里所有连着的人（except = 不用发给他）。 */
  function sendAll(message: ServerMessage, except: Member | null = null): void {
    const text = JSON.stringify(message);
    for (const m of members) if (m.conn !== null && m !== except) sendText(m.conn, text);
  }
  function notice(kind: string, text: string, except: Member | null = null): void {
    sendAll({ t: 'notice', kind, text }, except);
  }

  function playerList(): RoomPlayer[] {
    return members.map((m) => ({ id: m.id, name: m.name, classId: m.classId, ready: m.ready, connected: m.conn !== null, host: m === host, seat: m.seat }));
  }
  /** 给所有人发一份房间现在的样子（每人的 you 不一样）。 */
  function sendRoom(): void {
    const head = `{"t":"room","phase":"${phase}","players":${JSON.stringify(playerList())},"you":`;
    for (const m of members) if (m.conn !== null) sendText(m.conn, `${head}${m.id}}`);
  }

  // ───────────── 断开和善后 ─────────────

  /** 房间主动关一条连接。 */
  function drop(conn: Conn, code: number, reason: string): void {
    if (conn.dropped) return;
    conn.dropped = true;
    conn.open = false;
    conns.delete(conn);
    try {
      conn.transport.close(code, reason);
    } catch {
      // 关不掉也没办法；这条连接已经不算数了。
    }
    detach(conn);
  }
  /** 连接自己断了。 */
  function gone(conn: Conn): void {
    if (conn.dropped) return;
    conn.dropped = true;
    conn.open = false;
    conns.delete(conn);
    detach(conn);
  }
  function refuse(conn: Conn, reason: string, text: string): void {
    sendTo(conn, { t: 'refuse', reason, text });
    drop(conn, ROOM_CLOSE.refused, reason);
  }

  /** 这条连接上的人没连接了：有座位而且还在打 → 电脑接管、留着等他；否则直接从房间里去掉。 */
  function detach(conn: Conn): void {
    const m = conn.member;
    conn.member = null;
    if (m === null || m.conn !== conn) return;
    m.conn = null;
    m.lostAt = now();
    m.queue.length = 0;
    if (phase === 'playing' && match !== null && m.seat !== null) {
      takeOver(match, m);
      notice(ROOM_NOTICE.left, `${m.name} 掉线了，电脑先替他打。`);
      sendRoom();
      return;
    }
    removeMember(m);
    settle();
    sendRoom();
  }

  /** 电脑接管这个人的角色（对局已经判定结束就不用了）。 */
  function takeOver(game: Match, m: Member): void {
    if (game.afterEnd >= 0 || m.seat === null || m.botDriven) return;
    const f = game.state.fighters[m.seat];
    if (f === undefined) return;
    // 上一次交还时要带的设置还没来得及用上，就接着留着；否则记下现在的。
    if (m.restore === null) m.restore = { below: f.autoDismantleBelow, keep: f.autoKeepMain };
    setBotDriver(game.state, m.seat, true);
    game.log?.driver(game.state.tick, m.seat, true);
    m.botDriven = true;
    m.last = null;
  }
  /** 把角色还给他。 */
  function handBack(game: Match, m: Member): void {
    if (!m.botDriven || m.seat === null) return;
    m.botDriven = false;
    if (game.afterEnd >= 0) return;
    setBotDriver(game.state, m.seat, false);
    game.log?.driver(game.state.tick, m.seat, false);
  }

  function removeMember(m: Member): void {
    const at = members.indexOf(m);
    if (at < 0) return;
    members.splice(at, 1);
    m.token = '';
    m.sync = null;
    if (match !== null && m.seat !== null && match.bySeat[m.seat] === m) match.bySeat[m.seat] = null;
    pickHost();
  }

  /** 房主不在房间里了就换一个：最早进来而且连着的；都没连着就最早进来的。 */
  function pickHost(): void {
    if (host !== null && members.includes(host)) return;
    const before = host;
    host = members.find((m) => m.conn !== null) ?? members[0] ?? null;
    if (host !== null && before !== null) notice(ROOM_NOTICE.host, `${host.name} 现在是房主。`);
  }

  /** 有人被去掉以后：房间空了就回到最初的样子；对局里有座位的人都走光了就不打了。 */
  function settle(): void {
    if (members.length === 0) {
      endMatchEarly('人都走了');
      phase = 'lobby';
      return;
    }
    if (phase === 'playing' && !members.some((m) => m.seat !== null)) {
      endMatchEarly('人都走了');
      notice(ROOM_NOTICE.abort, TEXT.empty);
      backToLobby();
    }
  }

  /** 这一局不打了：录像里记一行（sound = 状态是完好的，把指纹也记上，核对录像时能一直对到这一步），放掉对局。 */
  function endMatchEarly(why: string, sound = true): void {
    const game = match;
    if (game === null) return;
    match = null;
    if (game.afterEnd < 0) game.log?.abort(game.state.tick, why, sound ? game.state : undefined);
    for (const m of members) m.sync = null;
  }

  /** 所有人回到选职业：职业、准备、座位清掉；没连着的人去掉。 */
  function backToLobby(): void {
    match = null;
    phase = 'lobby';
    for (const m of [...members]) {
      m.classId = null;
      m.ready = false;
      m.seat = null;
      m.sync = null;
      m.queue.length = 0;
      m.last = null;
      m.ack = 0;
      m.botDriven = false;
      m.restore = null;
      m.beginDue = false;
      if (m.conn === null) removeMember(m);
    }
    pickHost();
  }

  // ───────────── 进门 ─────────────

  /** 这个口令是房间里谁的；不是任何人的返回 null。每个人都比完，不提前停。 */
  function findByToken(token: string): Member | null {
    let found: Member | null = null;
    for (const m of members) if (m.token !== '' && sameToken(m.token, token) && found === null) found = m;
    return found;
  }

  function hello(conn: Conn, msg: ClientHello): void {
    if (msg.protocol !== NET_PROTOCOL) return refuse(conn, REFUSE.protocol, TEXT.protocol);
    if (releaseKey !== '' && msg.build !== '' && msg.build !== releaseKey) {
      // 服务器已经换了新版、这个房间还钉在旧版上：对拿着新网页的人说“请刷新”是骗他，刷新多少次都进不来。
      return superseded() ? refuse(conn, REFUSE.oldRoom, TEXT.oldRoom) : refuse(conn, REFUSE.build, TEXT.build);
    }
    if (msg.token !== undefined) {
      const known = findByToken(msg.token);
      if (known !== null) return resume(conn, known, msg);
    }
    if (members.length >= seats) return refuse(conn, REFUSE.full, TEXT.full);
    // 同一个地址进的人有上限：不然一个脚本连着报到 8 次就把房间坐满了。
    const remote = remoteOf(conn);
    if (remote !== '') {
      let same = 0;
      for (const other of members) if (other.remote === remote) same++;
      if (same >= perAddress) return refuse(conn, REFUSE.crowded, TEXT.crowded);
    }

    const id = nextId++;
    const taken = [...members.map((m) => m.name), ...reservedNames()];
    // 正在打的那一局里的名字也算占着（人走了、角色还在场上）。
    if (match !== null) for (const f of match.state.fighters) taken.push(f.name);
    const m: Member = {
      id, name: cleanName(msg.name, taken, id), token: newToken(), classId: null, ready: false,
      conn, lostAt: 0, seat: null, aspect: msg.aspect, sync: null, queue: [], last: null, ack: 0, botDriven: false, restore: null,
      remote, beginAt: -Infinity, beginDue: false, resumes: [],
    };
    members.push(m);
    conn.member = m;
    admitted(conn);
    if (host === null) host = m;
    sendTo(conn, { t: 'welcome', protocol: NET_PROTOCOL, release, you: m.id, token: m.token, host: m === host });
    sendRoom();
  }

  /** 带着有效的口令进来：这条连接就是那个人的新连接。 */
  function resume(conn: Conn, m: Member, msg: ClientHello): void {
    // 连回来得太勤（每次都要给他算、发一整份底稿）：这一次不认，口令作废。
    const t = now();
    const resumes = m.resumes;
    while (resumes.length > 0 && t - resumes[0]! >= 60_000) resumes.shift();
    if (resumes.length >= resumesPerMinute) {
      note('resume-flood', `${remoteOf(conn)} ${m.name} 一分钟里带口令连回来超过 ${resumesPerMinute} 次，口令作废`);
      m.token = '';
      return refuse(conn, REFUSE.flood, TEXT.flood);
    }
    resumes.push(t);
    const old = m.conn;
    if (old !== null) {
      old.member = null;
      drop(old, ROOM_CLOSE.replaced, 'replaced');
    }
    const wasAway = old === null;
    m.conn = conn;
    conn.member = m;
    m.remote = remoteOf(conn);
    admitted(conn);
    m.aspect = msg.aspect;
    m.queue.length = 0;
    m.ack = 0;
    sendTo(conn, { t: 'welcome', protocol: NET_PROTOCOL, release, you: m.id, token: m.token, host: m === host });
    const game = match;
    if (phase === 'playing' && game !== null && m.seat !== null) {
      handBack(game, m);
      if (wasAway) notice(ROOM_NOTICE.back, `${m.name} 回来了。`, m);
      sendRoom();
      // 离上一份“连回来的底稿”还不到时候：先欠着，到点由 pump 补发（见 sendDueBegins）；欠着的时候不给他发 tick。
      if (t - m.beginAt >= beginGapMs) {
        m.beginAt = t;
        m.beginDue = false;
        sendBegin(game, m);
      } else m.beginDue = true;
    } else sendRoom();
  }

  /** 欠着的底稿到点了就发。在走步之前做：这时候的状态和“这一步所有人共用的那一份”是对得上的。 */
  function sendDueBegins(game: Match, t: number): void {
    for (const m of members) {
      if (!m.beginDue || t - m.beginAt < beginGapMs) continue;
      m.beginDue = false;
      if (m.conn === null || m.seat === null) continue;
      m.beginAt = t;
      sendBegin(game, m);
    }
  }

  const remoteOf = (conn: Conn): string => (typeof conn.transport.remote === 'string' ? conn.transport.remote : '');
  function superseded(): boolean {
    try {
      return options.superseded?.() === true;
    } catch {
      return false;
    }
  }
  /** 告诉服务器：这条连接报到成功了。 */
  function admitted(conn: Conn): void {
    try {
      conn.transport.admitted?.();
    } catch {
      // 服务器那头记账出错不能影响房间。
    }
  }

  /** 给他发一份完整的底稿（开局，或者中途连回来）。 */
  function sendBegin(game: Match, m: Member): void {
    const conn = m.conn;
    if (conn === null || m.sync === null || m.seat === null) return;
    try {
      m.sync.setAspect(m.aspect);
      const base = m.sync.begin(game.state, game.share);
      sendTo(conn, { t: 'begin', seat: m.seat, matchId: game.matchId, tick: game.state.tick, base });
    } catch (error) {
      note('begin-failed', brief(error));
      conn.open = false;
      failed.push(conn);
    }
  }

  // ───────────── 收 ─────────────

  /** 记一条消息的到达时刻；这一秒里已经超过上限返回 true。 */
  function flooded(conn: Conn, t: number): boolean {
    const stamps = conn.stamps;
    if (stamps.length < floodPerSecond) {
      stamps.push(t);
      return false;
    }
    // 环形：stampAt 指着最老的那一条。它还在一秒以内 = 这一秒已经收满了。
    if (t - stamps[conn.stampAt]! < 1000) return true;
    stamps[conn.stampAt] = t;
    conn.stampAt = (conn.stampAt + 1) % floodPerSecond;
    return false;
  }

  function onMessage(conn: Conn, text: unknown): void {
    if (conn.dropped || !conn.open) return;
    const t = now();
    conn.heardAt = t;
    if (flooded(conn, t)) return refuse(conn, REFUSE.flood, TEXT.flood);
    const msg = parseClientMessage(text);
    const m = conn.member;
    if (m === null) {
      // 第一句必须是合格的 hello，而且要在时限之内。
      if (msg === null || msg.t !== 'hello') return refuse(conn, REFUSE.badHello, TEXT.badHello);
      if (t - conn.since > helloTimeoutMs) return refuse(conn, REFUSE.badHello, TEXT.lateHello);
      return hello(conn, msg);
    }
    if (msg === null) {
      conn.bad++;
      if (conn.bad >= badMessagesInRow) drop(conn, ROOM_CLOSE.garbage, 'garbage');
      return;
    }
    conn.bad = 0;
    handle(conn, m, msg, t);
  }

  /**
   * 队列超了一条，去掉一条：丢最老的那条“只有方向”的（少走一步的方向没人看得出来）。按键、搜刮的选择、设置不能跟着丢——
   * 网络卡一下、五六条一起到的时候，丢掉的要是正好带着“按了冲刺”的那一条，玩家就是按了没反应。
   * 条条都带着按键（很少见）才并：把最老那条的按键并到下一条里，方向用下一条的。
   */
  function trimQueue(queue: ClientIn[]): void {
    for (let i = 0; i < queue.length; i++) {
      if (carriesPress(queue[i]!.input)) continue;
      queue.splice(i, 1);
      return;
    }
    const old = queue.shift()!;
    const next = queue[0];
    if (next === undefined) return;
    const from = old.input;
    const into = next.input;
    into.dash = into.dash || from.dash;
    into.whirlwind = into.whirlwind || from.whirlwind;
    into.interact = into.interact || from.interact;
    if (into.lootChoice === 'none' && from.lootChoice !== 'none') {
      // 选择和“选的是哪一件”要一起搬：服务器是拿这个编号核对的。
      into.lootChoice = from.lootChoice;
      next.lootUid = old.lootUid;
    }
    if (into.autoDismantleBelow === undefined) into.autoDismantleBelow = from.autoDismantleBelow;
    if (into.autoKeepMain === undefined) into.autoKeepMain = from.autoKeepMain;
    if (into.autoDismantleBelow === undefined) delete into.autoDismantleBelow;
    if (into.autoKeepMain === undefined) delete into.autoKeepMain;
  }

  /** 房间里的人发来的一条消息。这个阶段不该有的一律不理，不算错。 */
  function handle(conn: Conn, m: Member, msg: ClientMessage, t: number): void {
    switch (msg.t) {
      case 'ping':
        sendTo(conn, { t: 'pong', at: msg.at, now: t });
        return;
      case 'pick':
        if (phase !== 'lobby' || m.classId === msg.classId) return;
        m.classId = msg.classId;
        m.ready = msg.classId !== null;
        sendRoom();
        return;
      case 'start':
        if (phase === 'lobby' && m === host && m.ready) startMatch();
        return;
      case 'again':
        if (phase !== 'ended' || m !== host) return;
        backToLobby();
        sendRoom();
        return;
      case 'in':
        // 宽高比先记下，哪个阶段都记：对局刚结束的那一瞬间还在路上的操作里带着的新宽高比，下一局要用（客户端只报这一次）。
        if (msg.aspect !== undefined) {
          m.aspect = msg.aspect;
          m.sync?.setAspect(msg.aspect);
        }
        if (phase !== 'playing' || match === null || m.seat === null) return;
        m.queue.push(msg);
        if (m.queue.length > inputQueue) trimQueue(m.queue);
        return;
      default:
        // 已经报到过了又发 hello：不理。
        return;
    }
  }

  // ───────────── 开打 ─────────────

  function startMatch(): void {
    const humans = members.slice(0, FIGHTER_COUNT);
    let game: Match;
    try {
      const humanClasses = humans.map((m) => m.classId ?? CLASS_IDS[word() % CLASS_IDS.length]!);
      // 种子、对外的编号、密钥各取各的随机数：从一个推不出另一个。
      const seed = word();
      const matchId = word();
      const key: number[] = [];
      for (let i = 0; i < RNG_VEIL_KEY_WORDS; i++) key.push(word());
      if (!isRngVeilKey(key)) throw new Error('net-room：生成的密钥不合格（安全随机数给的全是 0？）');
      const matchOptions = { seed, humanCount: humans.length, humanNames: humans.map((m) => m.name), humanClasses, classes: 'auto' as const };
      const state = sim.createMatch(matchOptions);
      const baseline = createBaseline(state, matchId);
      const share = createTickShare(state, baseline);
      let log: MatchLog | null = null;
      try {
        const startedAt = options.wallClock === undefined ? now() : options.wallClock();
        const sink = options.openLog?.({ matchId, startedAt, release });
        if (sink !== null && sink !== undefined) log = createMatchLog(sink, { protocol: NET_PROTOCOL, release, matchId, key, startedAt, options: matchOptions });
      } catch (error) {
        // 录像开不了不耽误打。
        note('log-failed', brief(error));
      }
      game = { state, matchId, key, baseline, share, log, logFailNoted: false, clockStart: 0, steps: 0, afterEnd: -1, humanCount: humans.length, bySeat: [...humans], inputs: [] };
    } catch (error) {
      note('start-failed', brief(error));
      notice(ROOM_NOTICE.startFailed, TEXT.startFailed);
      return;
    }
    match = game;
    phase = 'playing';
    for (let seat = 0; seat < humans.length; seat++) {
      const m = humans[seat]!;
      m.seat = seat;
      m.classId = game.state.fighters[seat]?.classId ?? m.classId;
      m.sync = createViewerSync({ seat, aspect: m.aspect, baseline: game.baseline });
      m.queue.length = 0;
      m.last = null;
      m.ack = 0;
      m.botDriven = false;
      m.restore = null;
      m.beginDue = false;
    }
    for (const m of humans) sendBegin(game, m);
    sendRoom();
    game.clockStart = now();
  }

  // ───────────── 一步 ─────────────

  function abortMatch(why: string, error: unknown): void {
    note('match-aborted', `${why}：${brief(error)}`);
    // 规则走到一半抛的错：状态可能只改了一半，指纹不记。
    endMatchEarly(why, false);
    notice(ROOM_NOTICE.abort, TEXT.abort);
    backToLobby();
    sendRoom();
  }

  /** 走一步。返回：STEP_ABORTED 这一步没走成、对局中断了；STEP_OK 走了；STEP_LAST 走了，而且这一局到此为止（发了 over）。 */
  function stepOnce(game: Match): number {
    const state = game.state;
    if (game.afterEnd < 0) {
      // ① 每个真人座位取一条操作。
      const inputs = game.inputs;
      for (let seat = 0; seat < game.humanCount; seat++) {
        const m = game.bySeat[seat] ?? null;
        const f = state.fighters[seat];
        if (m === null || m.botDriven || f === undefined) {
          inputs[seat] = undefined;
          continue;
        }
        // 排在前面的“只有方向”的旧操作跳过，用最新的方向；带着按键、选择、设置的一条不跳（一步用一条，按先后）。
        // 不跳的话，网络卡一下、三四条一起到以后，队列里就一直压着三四条（两边都是每秒 60 条，压着的永远消不掉），
        // 从此每次按键都晚三四步才生效（实测一次 80 毫秒的卡顿以后，按下到看见从 2 帧变成 5 帧，再也回不来）。
        let msg = m.queue.shift();
        while (msg !== undefined && m.queue.length > 0 && !carriesPress(msg.input)) msg = m.queue.shift();
        let input: FighterInput;
        if (msg !== undefined) {
          input = sanitizeInput(msg.input, { lootUid: msg.lootUid, looting: f.looting });
          m.ack = msg.seq;
        } else input = restInput(m.last);
        if (m.restore !== null) {
          if (input.autoDismantleBelow === undefined) input.autoDismantleBelow = m.restore.below;
          if (input.autoKeepMain === undefined) input.autoKeepMain = m.restore.keep;
          m.restore = null;
        }
        m.last = input;
        inputs[seat] = f.alive ? input : undefined;
      }
      game.log?.inputs(state, inputs);
      // ② 搅随机数 ③ 走一步。
      try {
        veilRng(state, game.key);
        sim.stepMatch(state, inputs);
      } catch (error) {
        abortMatch('规则出错', error);
        return STEP_ABORTED;
      }
      game.log?.stepped(state);
      if (game.log !== null && game.log.failed !== null && !game.logFailNoted) {
        game.logFailNoted = true;
        note('log-failed', game.log.failed);
      }
      if (state.phase !== 'running') {
        game.afterEnd = 0;
        game.log?.end(state);
      }
    } else {
      // 规则已经判定结束：状态不再变，只是接着发（镜头要转到冠军身上）。操作照取，只为了 ack 接着走。
      for (let seat = 0; seat < game.humanCount; seat++) {
        const msg = game.bySeat[seat]?.queue.shift();
        if (msg !== undefined) game.bySeat[seat]!.ack = msg.seq;
      }
      state.events.length = 0;
      game.afterEnd++;
    }
    game.steps++;

    // ④ 这一步所有人共用的那一份 ⑤ 每个连着的人各自的补丁。
    try {
      game.share = createTickShare(state, game.baseline, game.share);
    } catch (error) {
      abortMatch('算同步数据出错', error);
      return STEP_ABORTED;
    }
    for (let seat = 0; seat < game.humanCount; seat++) {
      const m = game.bySeat[seat] ?? null;
      // 欠着底稿的人（刚连回来、离上一份还不到时候）先不发：他手里没有可以接这条补丁的东西。
      if (m === null || m.conn === null || !m.conn.open || m.sync === null || m.beginDue) continue;
      try {
        const patch = m.sync.tick(state, game.share, game.afterEnd > 0 ? game.afterEnd : 0);
        sendText(m.conn, JSON.stringify({ t: 'tick', ack: m.ack, ...patch }));
      } catch (error) {
        note('tick-failed', brief(error));
        m.conn.open = false;
        failed.push(m.conn);
      }
    }

    if (game.afterEnd >= afterEndTicks) {
      finishMatch(game);
      return STEP_LAST;
    }
    return STEP_OK;
  }

  /** 3 秒走完了：发 over，房间进入“打完了”。 */
  function finishMatch(game: Match): void {
    const state = game.state;
    match = null;
    phase = 'ended';
    sendAll({ t: 'over', matchId: game.matchId, tick: state.tick, winnerSeat: state.winnerId, standings: standingsOf(state) });
    for (const m of [...members]) {
      m.sync = null;
      m.queue.length = 0;
      m.botDriven = false;
      m.restore = null;
      // 到这时还没连回来的：对局已经不在打了，座位还不回去，口令作废。
      if (m.conn === null) removeMember(m);
    }
    pickHost();
    sendRoom();
  }

  // ───────────── 超时 ─────────────

  /** 服务器自己卡住了 gap 毫秒：这一段不算在任何人头上（往后挪，但不超过现在）。 */
  function forgive(gap: number, t: number): void {
    for (const conn of conns) {
      conn.since = Math.min(t, conn.since + gap);
      conn.heardAt = Math.min(t, conn.heardAt + gap);
    }
    for (const m of members) if (m.conn === null) m.lostAt = Math.min(t, m.lostAt + gap);
  }

  function sweep(t: number): void {
    const gap = t - lastPumpAt;
    lastPumpAt = t;
    if (gap >= stallMs) forgive(gap, t);
    for (const conn of [...conns]) {
      if (conn.dropped) continue;
      if (conn.member === null) {
        if (t - conn.since >= helloTimeoutMs) refuse(conn, REFUSE.badHello, TEXT.lateHello);
      } else if (t - conn.heardAt >= silenceTimeoutMs) drop(conn, ROOM_CLOSE.silent, 'silent');
    }
    let removed = false;
    for (const m of [...members]) {
      if (m.conn !== null || t - m.lostAt < reconnectGraceMs) continue;
      removeMember(m);
      removed = true;
    }
    if (removed) {
      settle();
      sendRoom();
    }
  }

  // ───────────── 对外 ─────────────

  /** 手头的事做完以后：发送失败的连接善后，中途排着的事做掉。 */
  function drain(): void {
    for (let guard = 0; guard < 10_000 && (failed.length > 0 || later.length > 0); guard++) {
      const conn = failed.shift();
      if (conn !== undefined) {
        drop(conn, ROOM_CLOSE.failed, 'send failed');
        continue;
      }
      later.shift()!();
    }
  }

  /** 做一件事；房间里面出了没料到的错不往外抛。 */
  function run(job: () => void, conn: Conn | null): void {
    if (busy) {
      later.push(() => attempt(job, conn));
      return;
    }
    busy = true;
    try {
      attempt(job, conn);
      drain();
    } catch (error) {
      note('room-error', brief(error));
    } finally {
      busy = false;
    }
  }
  function attempt(job: () => void, conn: Conn | null): void {
    try {
      job();
    } catch (error) {
      note('room-error', brief(error));
      if (conn !== null && !conn.dropped) {
        conn.open = false;
        failed.push(conn);
      }
    }
  }

  function connect(transport: RoomTransport): RoomPeer {
    const t = now();
    const conn: Conn = { transport, open: true, dropped: false, member: null, since: t, heardAt: t, stamps: [], stampAt: 0, bad: 0 };
    conns.add(conn);
    return {
      receive(text: string): void {
        run(() => onMessage(conn, text), conn);
      },
      disconnected(): void {
        run(() => gone(conn), null);
      },
    };
  }

  function pump(): number {
    if (busy) return 0;
    busy = true;
    let ran = 0;
    try {
      const t = now();
      sweep(t);
      const game = match;
      if (game !== null) {
        sendDueBegins(game, t);
        const due = Math.floor(((t - game.clockStart) * tps) / 1000 + 1e-6) - game.steps;
        const todo = due > catchUpTicks ? catchUpTicks : due;
        for (let i = 0; i < todo; i++) {
          const result = stepOnce(game);
          if (result !== STEP_ABORTED) ran++;
          if (result !== STEP_OK) break;
        }
        // 欠得太多（定时器睡过头）或者表倒着走了：不补了，从现在重新算。
        if (match === game && (due > catchUpTicks || due < 0)) game.clockStart = t - (game.steps * 1000) / tps;
      }
      drain();
    } catch (error) {
      note('room-error', brief(error));
    } finally {
      busy = false;
    }
    return ran;
  }

  function snapshot(): RoomSnapshot {
    return {
      phase, players: playerList(), connections: conns.size,
      matchId: match === null ? null : match.matchId,
      matchTick: match === null ? null : match.state.tick,
    };
  }

  function shutdown(): void {
    run(() => {
      endMatchEarly('服务停了');
      for (const conn of [...conns]) {
        conn.member = null;
        drop(conn, ROOM_CLOSE.shutdown, 'shutdown');
      }
      for (const m of members) m.token = '';
      members.length = 0;
      host = null;
      phase = 'lobby';
    }, null);
  }

  return { connect, pump, snapshot, shutdown };
}

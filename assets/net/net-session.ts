/**
 * 局域网对战，浏览器这一头的“会话”：和服务器的那场对话（docs/lan-versus.md 第 5.1 节）在浏览器这边怎么走。
 *
 * 它是一台纯粹的状态机：不碰网络、不开定时器、不引入引擎。连接归别人管（引擎线程里的那个连接），
 * 那边把“连上了 / 收到一段文字 / 断了（带上关闭的原因码）”告诉它；它要发什么就调传进来的 send。时钟也是传进来的（毫秒）。
 * 连接的主人要守的两条：换了新连接以后，旧连接上迟到的消息和“断了”不要再转给它；phase 是 refused 时不要自动重连。
 *
 * 它管的事：
 *  - 进门：连上就发 hello（有口令就带上），等 welcome 和第一份 room；
 *  - 房间：选职业 / 开战 / 再来一局，只在说得通的时候才发，别的时候本地就不理；
 *  - 对局：收到 begin 建一份新的复制品，之后的 tick 先排队，由接对局的那一层每个固定步来取（planTicks → applyNextTick）；
 *  - 每秒一次 ping、5 秒没动静就报“该重连了”；
 *  - 把这些拼成界面要的那一份房间状态（hudNet()，形状就是 royale-protocol.ts 的 HudNet，几条约定写在那个类型上面）。
 *
 * 【接对局的那一层每一帧 / 每个固定步怎么调】
 *   每帧一次：  update()          到点就发 ping；太久没收到任何东西 → wantsReconnect 变 true（连接的主人看到就断开、重连）
 *   每个固定步：planTicks()       这一步该打几条服务器的补丁（平时 0～4；落后半秒以上时是“一口气追上”的条数，见下）。
 *                                 一步只调一次：它自己在数步数（看缓冲有没有白等的）
 *               applyNextTick()   上面说几条就调几次；两次之间由调用的人自己记“上一步的位置”
 *               sendInput(...)    这一步的操作发上去（没在对局里不发）
 *   打完了（phase 变成 ended）以后照样每步调 planTicks / applyNextTick：“打完了”的消息到的时候队列里通常还排着最后两三条补丁。
 *
 * 【缓冲怎么走】begin 以后攒够 bufferTicks 条（2 条）才开始，之后每步打一条；哪一步没有补丁可打就空一步——空过的这一步
 * 正好让缓冲多出一条，所以网络抖得比缓冲大的时候，是“空一两步以后不再空”。落后到 5 条以上每步打 2 条、10 条以上每步打 4 条追回来。
 * 追到 4 条以内就不追了；要是接下来完整的一段 5 秒里队列从没少到过 2 条以下，多出来的那几条就是白等的，一步多打一条消掉
 * （不消的话，网络卡过一下以后画面就一直比平时晚一两步）。
 * 落后超过半秒（队列里多于 jumpBehindTicks = 30 条：切走窗口几秒再回来、网络卡了半秒以上）：不再一步 4 条地慢慢快进——
 * 那样玩家要看一两秒 4 倍速的旧画面，这期间按的键却作用在服务器的“现在”上。planTicks 这时一次返回“除了缓冲以外的全部”，
 * 接对局的那一层看到这个数比 maxTicksPerFrame 大，就一口气打完、中间那些步不放特效（见 assets/game/net-driver.ts）。
 * 积到 maxQueueTicks（3600 条，一分钟）还没人来取（窗口切走了一分钟以上）才放弃手里这些补丁、重新要底稿：
 * 这时连接本身是好的（wantsFreshBase 为 true），连接的主人不用等，先连上新的再放开旧的，服务器那头这个人一直连着、电脑不会接管。
 *
 * 【补丁中间缺号行不行】行，但只限“服务器那一步没给他算补丁”的缺号：服务器比的是“上一次算给他的样子”，
 * 下一条补丁自然把落下的状态一起带上（落下的那几步的事件不补）。反过来，服务器算出来了、浏览器却没打上去的补丁，
 * 里面的变化就永远丢了。所以这里收到的每一条 tick 都按顺序打，一条不跳；只丢步数比手里最新的还小的（过期的，本来也打不上）。
 * 步数和手里最新的一样的要照打：对局结束后服务器还会接着发 3 秒，那时规则不走了、步数不变，镜头转到冠军身上靠的就是这几条。
 *
 * 这个文件服务器的 Node 也会装载（见 README.md）：只引入 assets/sim 和自己，不用擦不掉的写法。
 */
import { CLASS_IDS } from '../sim/config.ts';
import type { ClassId, FighterInput, MatchState, SimEvent } from '../sim/types.ts';
import { cleanInput } from './net-input.ts';
import { type RoomPlayer, type ServerOver, type ServerRoom, type ServerTick, NET_PROTOCOL, REFUSE, parseServerMessage } from './net-protocol.ts';
import { applyTick, createReplica, replicaFocus } from './net-replica.ts';
import { clampAspect } from './net-view-policy.ts';

/** 几个可调的数的默认值（createSession 的 options 里同名的字段可以改）。 */
export const SESSION_DEFAULTS = {
  /** 多久发一次 ping（毫秒）。 */
  pingEveryMs: 1000,
  /** 这么久没收到服务器的任何消息，就当掉线（毫秒）。 */
  silenceMs: 5000,
  /** 平时手里攒几步当缓冲：begin 以后攒到这么多才开始走。 */
  bufferTicks: 2,
  /** 一个固定步最多打几条补丁。 */
  maxTicksPerFrame: 4,
  /** 队列比这个数还长 = 落后太多了，按上限追。 */
  farBehindTicks: 10,
  /** 队列比这个数还长（落后半秒以上）：不快进了，planTicks 一次返回除了缓冲以外的全部，由调用的人一口气打完。 */
  jumpBehindTicks: 30,
  /** 队列长到这个数（一分钟没人来取）：重新要一份底稿，直接报“该重连了”。 */
  maxQueueTicks: 3600,
  /**
   * 连着这么多个固定步（5 秒），每一步开头队列里都比 bufferTicks 多：多出来的那几条是白等的，接下来每步多打一条把它们消掉。
   * 网络卡一下以后队列会停在三四条上（落后 5 条以上才追），不消的话从此画面一直晚一两帧。
   */
  drainAfterFrames: 300,
  /** 服务器发来的一句提示在界面上留多久（毫秒）。 */
  noticeMs: 4000,
} as const;

/**
 * 服务器因为“同一个人带着口令从别的连接进来了”关掉这条连接时用的原因码（和 net-room.ts 的 ROOM_CLOSE.replaced 是同一个数，
 * 整条链路的测试对着核过；这里不引入房间那个文件，浏览器用不着它）。连接的主人把关闭时的原因码传给 closed()。
 */
export const CLOSE_REPLACED = 4002;
/** 被上面那个原因关掉以后，refusedReason 是这个词。 */
export const REFUSED_REPLACED = 'replaced';
const REPLACED_TEXT = '这个房间已经在另一个窗口里打开了，这个窗口不再重连。';
/** hello 里的名字最多带这么长（服务器读的时候也只留这么长；太长整条 hello 会超过服务器的长度上限，进不了门）。 */
const HELLO_NAME_MAX = 64;

/** 界面上那句话最多留多少个字（服务器给的字，防它发来一大段）。 */
const NOTICE_MAX_CHARS = 120;
/** 延迟的平滑：新量到的一次占多大比重。 */
const PING_BLEND = 0.25;

/** 会话走到哪一步（和 HudNet.phase 是同一组词）。 */
export type SessionPhase = 'connecting' | 'lobby' | 'playing' | 'ended' | 'lost' | 'refused';

/** 界面要的房间状态。和 royale-protocol.ts 的 HudNet 逐字段相同（这里不能引入那个文件，测试里对着它核过）。 */
export interface SessionHudNet {
  phase: SessionPhase;
  host: boolean;
  waiting: boolean;
  players: { name: string; classId: ClassId | null; ready: boolean; connected: boolean; host: boolean; self: boolean }[];
  notice: string;
  pingMs: number;
}

export interface SessionOptions {
  /** 往服务器发一段文字。只会在 opened() 之后、closed() 之前被调。 */
  readonly send: (text: string) => void;
  /** 现在几点（毫秒，只要一直往前走就行）。 */
  readonly now: () => number;
  /** 想叫的名字（空串 = 让服务器起）。 */
  readonly name: string;
  /** 屏幕的宽 ÷ 高。 */
  readonly aspect: number;
  /** 成品的版本号（页脚里那 12 位；找不到是空串）。 */
  readonly build: string;
  /** 上次存下来的口令（断线重连 / 刷新页面后认回自己用）；没有就不给。 */
  readonly token?: string;
  readonly pingEveryMs?: number;
  readonly silenceMs?: number;
  readonly bufferTicks?: number;
  readonly maxTicksPerFrame?: number;
  readonly farBehindTicks?: number;
  readonly jumpBehindTicks?: number;
  readonly maxQueueTicks?: number;
  readonly drainAfterFrames?: number;
  readonly noticeMs?: number;
}

/**
 * applyNextTick 的结果。ok 为 false 而且 wantsReconnect 变成了 true = 这条补丁打不上，复制品没动，要重连。
 * ack = 这条补丁里服务器说的“你的操作我用到第几条了”：复制品现在的样子，已经算上了流水号不大于它的每一条操作
 * （lastAck 是收到时就记的，比复制品早两三步；要问“我刚按的那一下到复制品上了没有”看这个）。
 */
export type ApplyResult =
  | { ok: true; tick: number; events: SimEvent[]; ack: number }
  | { ok: false; reason: string };

export interface Session {
  // ── 连接的主人调 ──
  /** 连上了：发 hello。 */
  opened(): void;
  /** 收到一段文字。认不出来的不理。 */
  receive(text: unknown): void;
  /**
   * 断了（不管是谁断的）。code = 连接关闭时带的原因码（WebSocket 的 CloseEvent.code），不知道就不给。
   * 原因码是 CLOSE_REPLACED（同一个口令在别的窗口进了房间，这条被顶掉）时算被拒：phase 变 refused，不要自动重连——
   * 不然两个窗口会你顶我、我顶你，没完没了。别的原因码照常重连。
   */
  closed(code?: number): void;

  // ── 房间里的三条命令：发出去了返回 true，现在不该发（本地就没理）返回 false ──
  /** 选职业 = 准备好了；null = 取消。只在选职业的阶段、而且自己不是“等下一局”时发。 */
  pick(classId: ClassId | null): boolean;
  /** 开战。只有房主、在选职业的阶段才发。 */
  start(): boolean;
  /** 再来一局。只有房主、打完以后才发。 */
  again(): boolean;
  /** 屏幕的宽 ÷ 高变了。下一条操作会带上它。 */
  setAspect(aspect: number): void;

  // ── 接对局的那一层调（先后见文件开头）──
  /** 每帧一次。返回 wantsReconnect。 */
  update(): boolean;
  /** 这个固定步该打几条补丁。每个固定步只调一次（它在数步数）。比 maxTicksPerFrame 大 = 落后太多，要一口气追上（见文件开头）。 */
  planTicks(): number;
  /** 打队列里最早的一条。 */
  applyNextTick(): ApplyResult;
  /** 发这一步的操作。发出去了返回它的流水号（从 1 起）；没在对局里不发，返回 0。 */
  sendInput(input: FighterInput, lootUid: number): number;

  // ── 只读的状态 ──
  readonly phase: SessionPhase;
  /** 对局里自己是几号（Fighter.id）；手里没有对局为 null。 */
  readonly seat: number | null;
  /** 这一局的公开编号；手里没有对局为 null。 */
  readonly matchId: number | null;
  /** 复制品。每来一份 begin 就是一个新的对象（接对局的那一层靠“对象换了”知道开了新的一局 / 重新接上了）。只读，别拿去调 stepMatch。 */
  readonly replica: MatchState | null;
  /** 镜头该跟着几号；没有复制品是 -1。 */
  readonly focus: number;
  /** 服务器说它已经用到我们的第几条操作了。 */
  readonly lastAck: number;
  /** 往返延迟（毫秒，平滑过、取整）；还没量到是 -1。 */
  readonly pingMs: number;
  /** 最近一份“打完了”的消息；新的一局开始 / 回到选职业就清掉。 */
  readonly over: ServerOver | null;
  /** 服务器给的口令（存起来，下次进门带上）；还没有是空串。 */
  readonly token: string;
  /** 自己现在叫什么：服务器收拾过的名字；还不知道时是传进来的那个。 */
  readonly name: string;
  /** 自己在房间里的编号；还没进门是 -1。 */
  readonly you: number;
  /** 自己是不是房主。 */
  readonly host: boolean;
  /** 该断开重连了（太久没动静 / 补丁或底稿不能用 / 积压太多 / 发得太快被服务器断开）。opened() 和 closed() 会把它清掉。 */
  readonly wantsReconnect: boolean;
  /** wantsReconnect 是因为什么（给日志看的一句话）；没有是空串。 */
  readonly problem: string;
  /**
   * wantsReconnect 只是因为“补丁攒得太多，要一份新底稿”（页面被切走一分钟以上）：连接本身是好的。
   * 连接的主人这时不用等那一秒，而且该先连上新的、再放开旧的——服务器看到同一个口令从新连接进来，会直接把人换到新连接上，
   * 中间没有“掉线了”的那一刻，电脑不会替他打，别人也看不到他掉线。
   */
  readonly wantsFreshBase: boolean;
  /**
   * 被拒的原因（程序看的那个词，见 REFUSE；被别的窗口顶掉是 REFUSED_REPLACED）；没被拒是空串。被拒以后不要自动重连
   * （玩家自己要再试就再调 opened()，会清掉）。进了门以后“发得太快”被断开不算被拒（照常重连）。
   */
  readonly refusedReason: string;
  /** 队列里还有几条没打的补丁。 */
  readonly queued: number;
  /** 界面要的房间状态（每次都是新对象）。 */
  hudNet(): SessionHudNet;
  /**
   * 连接的主人给的一句说明（比如“一直连不上，多半是打开网页用的名字服务器不认”）：还没进门、或者掉线正在重连的时候放在 hudNet().notice 里；
   * 服务器给的话（被拒的原因、提示）优先。给空串 = 收回。进了门（收到房间名单）自动收回。
   */
  setLinkNote(text: string): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

function tunable(value: number | undefined, fallback: number, min: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
}

/** 服务器给人看的一句话：必须是字符串，截到上限。 */
function shownText(value: unknown): string {
  return typeof value === 'string' ? Array.from(value).slice(0, NOTICE_MAX_CHARS).join('') : '';
}

/** 把 room 消息里的一个人照字段重建一份；不合格返回 null。名字原样留着（服务器已经收拾过）。 */
function readPlayer(raw: unknown): RoomPlayer | null {
  if (!isRecord(raw) || !isIndex(raw.id) || typeof raw.name !== 'string') return null;
  const at = CLASS_IDS.indexOf(raw.classId as ClassId);
  return {
    id: raw.id, name: raw.name, classId: at < 0 ? null : CLASS_IDS[at]!,
    ready: raw.ready === true, connected: raw.connected === true, host: raw.host === true,
    seat: isIndex(raw.seat) ? raw.seat : null,
  };
}

function readRoom(raw: unknown): ServerRoom | null {
  if (!isRecord(raw) || !Array.isArray(raw.players)) return null;
  const phase = raw.phase;
  if (phase !== 'lobby' && phase !== 'playing' && phase !== 'ended') return null;
  const players: RoomPlayer[] = [];
  for (const row of raw.players) {
    const player = readPlayer(row);
    if (player === null) return null;
    players.push(player);
  }
  return { t: 'room', phase, players, you: isIndex(raw.you) ? raw.you : -1 };
}

function readOver(raw: unknown): ServerOver | null {
  if (!isRecord(raw) || typeof raw.matchId !== 'number' || !isIndex(raw.tick) || typeof raw.winnerSeat !== 'number' || !Array.isArray(raw.standings)) return null;
  const standings: ServerOver['standings'] = [];
  for (const row of raw.standings as unknown[]) {
    if (!isRecord(row) || !isIndex(row.seat) || typeof row.name !== 'string' || typeof row.rank !== 'number' || typeof row.kills !== 'number') return null;
    const at = CLASS_IDS.indexOf(row.classId as ClassId);
    standings.push({ seat: row.seat, name: row.name, rank: row.rank, kills: row.kills, classId: at < 0 ? null : CLASS_IDS[at]! });
  }
  return { t: 'over', matchId: raw.matchId, tick: raw.tick, winnerSeat: raw.winnerSeat, standings };
}

export function createSession(options: SessionOptions): Session {
  const { send, now } = options;
  const pingEveryMs = tunable(options.pingEveryMs, SESSION_DEFAULTS.pingEveryMs, 1);
  const silenceMs = tunable(options.silenceMs, SESSION_DEFAULTS.silenceMs, 1);
  const bufferTicks = Math.floor(tunable(options.bufferTicks, SESSION_DEFAULTS.bufferTicks, 1));
  const maxTicksPerFrame = Math.floor(tunable(options.maxTicksPerFrame, SESSION_DEFAULTS.maxTicksPerFrame, 1));
  const farBehindTicks = Math.floor(tunable(options.farBehindTicks, SESSION_DEFAULTS.farBehindTicks, 1));
  const jumpBehindTicks = Math.floor(tunable(options.jumpBehindTicks, SESSION_DEFAULTS.jumpBehindTicks, 1));
  const maxQueueTicks = Math.floor(tunable(options.maxQueueTicks, SESSION_DEFAULTS.maxQueueTicks, 1));
  const drainAfterFrames = Math.floor(tunable(options.drainAfterFrames, SESSION_DEFAULTS.drainAfterFrames, 1));
  const noticeMs = tunable(options.noticeMs, SESSION_DEFAULTS.noticeMs, 0);
  const build = typeof options.build === 'string' ? options.build : '';

  // ── 连接 ──
  /** 连接开着（opened 之后、closed 之前）。 */
  let open = false;
  /** 这条连接上收到过 welcome 了。 */
  let joined = false;
  /** 这条连接上收到过 room 了（上一条连接留下的 room 只是旧名单，不能当现在的）。 */
  let roomFresh = false;
  /** 以前进过房间（哪一条连接都算；收到过名单才算进了）：断了以后报 lost 而不是 connecting。 */
  let everJoined = false;
  let refusedReason = '';
  let refusedText = '';
  let wantsReconnect = false;
  let wantsFreshBase = false;
  let problem = '';
  /** 连接的主人给的说明（见 setLinkNote）。 */
  let linkNote = '';
  let lastHeardAt = 0;
  let lastPingAt = 0;
  let pingMs = -1;

  // ── 自己是谁 ──
  let name = typeof options.name === 'string' ? options.name : '';
  let token = typeof options.token === 'string' ? options.token : '';
  let you = -1;
  let welcomeHost = false;
  let aspect = clampAspect(options.aspect);
  /** 服务器手里的宽高比（hello 或者上一条带了 aspect 的操作里报的那个）。 */
  let aspectSent = aspect;

  // ── 房间 ──
  let room: ServerRoom | null = null;
  let noticeText = '';
  let noticeAt = 0;

  // ── 对局 ──
  let replica: MatchState | null = null;
  let seat: number | null = null;
  let matchId: number | null = null;
  let over: ServerOver | null = null;
  /** 这条连接上收到过 begin：之后的 tick 才是接着这份复制品的。 */
  let synced = false;
  /** begin 以后缓冲攒够过了，开始走了。 */
  let started = false;
  /** 开始走了以后：最近这一段里，每一步开头队列里最少有过几条；这一段已经过了几步；还有几条白等的要消。 */
  let lowWater = Infinity;
  let calmFrames = 0;
  let spare = 0;
  let queue: ServerTick[] = [];
  /** 手里最新的一步（队列末尾那条的步数；队列空着就是复制品的步数）。 */
  let newestTick = -1;
  let seq = 0;
  let lastAck = 0;

  const say = (message: object): void => {
    if (open) send(JSON.stringify(message));
  };

  const self = (): RoomPlayer | null => {
    if (room === null) return null;
    for (const p of room.players) if (p.id === you) return p;
    return null;
  };

  const isHost = (): boolean => self()?.host ?? welcomeHost;

  /** 手里的对局作废（回到选职业了 / 这一局没有自己）。 */
  function dropMatch(): void {
    replica = null;
    seat = null;
    matchId = null;
    over = null;
    synced = false;
    started = false;
    queue = [];
    newestTick = -1;
  }

  /** 这条连接不能再用了：复制品留着（画面停在原地），等重连以后的新底稿。freshBase = 连接本身是好的，只是要一份新底稿。 */
  function fail(reason: string, freshBase = false): void {
    wantsReconnect = true;
    wantsFreshBase = freshBase;
    problem = reason;
    synced = false;
    started = false;
    queue = [];
  }

  function phaseNow(): SessionPhase {
    if (refusedReason !== '') return 'refused';
    if (!open || !joined || !roomFresh || room === null) return everJoined ? 'lost' : 'connecting';
    if (room.phase === 'ended') return 'ended';
    if (room.phase === 'playing') return synced || self()?.seat != null ? 'playing' : 'lobby';
    // 开打时 begin 比 room 先到：名单还停在选职业，但底稿已经在手里了。
    return synced ? 'playing' : 'lobby';
  }

  /** 别人那一局还在打、这一局没有自己。 */
  function waitingNow(): boolean {
    return phaseNow() === 'lobby' && room !== null && room.phase === 'playing';
  }

  function sendPing(at: number): void {
    lastPingAt = at;
    say({ t: 'ping', at });
  }

  function onWelcome(raw: Record<string, unknown>): void {
    if (!isIndex(raw.you)) return;
    joined = true;
    you = raw.you;
    welcomeHost = raw.host === true;
    if (typeof raw.token === 'string' && raw.token !== '') token = raw.token;
    // 进门就量一次延迟，不等满一秒。
    sendPing(now());
  }

  function onRoom(raw: unknown): void {
    const next = readRoom(raw);
    if (next === null) return;
    if (next.you >= 0) you = next.you;
    room = next;
    roomFresh = true;
    everJoined = true;
    linkNote = '';
    const me = self();
    if (me !== null) name = me.name;
    if (next.phase === 'lobby') dropMatch();
    // 对局在打、名单里自己没有座位、这条连接上也没收到过底稿：手里那份是断线前留下的，已经不是自己的对局了。
    else if (next.phase === 'playing' && !synced && (me === null || me.seat === null)) dropMatch();
  }

  function onBegin(raw: Record<string, unknown>): void {
    let next: MatchState;
    try {
      if (!isIndex(raw.seat) || typeof raw.matchId !== 'number' || !Number.isFinite(raw.matchId)) throw new Error('开局消息不完整');
      next = createReplica(raw.base as Parameters<typeof createReplica>[0]);
      if (raw.seat >= next.fighters.length || !isIndex(next.tick)) throw new Error('开局消息里的座位或步数不对');
    } catch (error) {
      fail(`底稿不能用：${error instanceof Error ? error.message : '未知的错'}`);
      return;
    }
    // 打完以后服务器不会再给同一局发底稿，所以来了底稿，手里那份“打完了”一定是上一局的。
    over = null;
    replica = next;
    seat = raw.seat;
    matchId = raw.matchId;
    synced = true;
    started = false;
    queue = [];
    newestTick = next.tick;
  }

  function onTick(message: ServerTick): void {
    // 还没有底稿（或者底稿是上一条连接的）：这条补丁没有可以接的东西。
    if (!synced) return;
    const ack: unknown = message.ack;
    if (typeof ack === 'number' && Number.isSafeInteger(ack) && ack >= 0) lastAck = ack;
    const tick: unknown = message.tick;
    // 比手里最新的还早 = 过期的，丢掉。一样的照收（对局结束后的那 3 秒步数不变）；往前跳没关系（见文件开头）。
    if (!isIndex(tick) || tick < newestTick) return;
    queue.push(message);
    newestTick = tick;
    if (queue.length > maxQueueTicks) fail(`积压了 ${queue.length} 步，重新要底稿`, true);
  }

  function onPong(raw: Record<string, unknown>): void {
    const at = raw.at;
    if (typeof at !== 'number' || !Number.isFinite(at)) return;
    const trip = now() - at;
    if (!(trip >= 0) || trip > silenceMs * 2) return;
    pingMs = pingMs < 0 ? trip : pingMs + (trip - pingMs) * PING_BLEND;
  }

  function hudNet(): SessionHudNet {
    const phase = phaseNow();
    const players: SessionHudNet['players'] = [];
    if (room !== null) {
      for (const p of room.players) players.push({ name: p.name, classId: p.classId, ready: p.ready, connected: p.connected, host: p.host, self: p.id === you });
    }
    let notice = '';
    if (phase === 'refused') notice = refusedText;
    else if (noticeText !== '' && now() - noticeAt < noticeMs) notice = noticeText;
    else if (phase === 'connecting' || phase === 'lost') notice = linkNote;
    return { phase, host: isHost(), waiting: waitingNow(), players, notice, pingMs: pingMs < 0 ? -1 : Math.round(pingMs) };
  }

  return {
    opened(): void {
      open = true;
      joined = false;
      roomFresh = false;
      synced = false;
      started = false;
      queue = [];
      refusedReason = '';
      refusedText = '';
      wantsReconnect = false;
      wantsFreshBase = false;
      problem = '';
      lastHeardAt = now();
      lastPingAt = lastHeardAt;
      aspectSent = aspect;
      const hello: Record<string, unknown> = { t: 'hello', protocol: NET_PROTOCOL, build, name: name.length > HELLO_NAME_MAX ? name.slice(0, HELLO_NAME_MAX) : name, aspect };
      if (token !== '') hello.token = token;
      say(hello);
    },

    receive(text: unknown): void {
      if (!open) return;
      lastHeardAt = now();
      const message = parseServerMessage(text);
      if (message === null) return;
      const raw = message as unknown as Record<string, unknown>;
      switch (message.t) {
        case 'welcome':
          onWelcome(raw);
          return;
        case 'refuse': {
          const reason = typeof raw.reason === 'string' && raw.reason !== '' ? raw.reason : 'refused';
          const words = shownText(raw.text);
          if (reason === REFUSE.flood && joined) {
            // 进了门以后因为发得太快被断开：房间里的位置和口令都还在，带口令连回去就行，不算“进不去”。
            noticeText = words;
            noticeAt = now();
            fail(words === '' ? '发得太快，被服务器断开了' : words);
            return;
          }
          refusedReason = reason;
          refusedText = words;
          wantsReconnect = false;
          wantsFreshBase = false;
          return;
        }
        case 'pong':
          onPong(raw);
          return;
        default:
      }
      // 其余的消息都是进了门以后才有的。
      if (!joined) return;
      switch (message.t) {
        case 'room':
          onRoom(raw);
          return;
        case 'begin':
          onBegin(raw);
          return;
        case 'tick':
          onTick(message);
          return;
        case 'over': {
          const next = readOver(raw);
          if (next !== null) over = next;
          return;
        }
        case 'notice':
          noticeText = shownText(raw.text);
          noticeAt = now();
          return;
        default:
      }
    },

    closed(code?: number): void {
      open = false;
      joined = false;
      roomFresh = false;
      synced = false;
      started = false;
      queue = [];
      wantsReconnect = false;
      wantsFreshBase = false;
      if (code === CLOSE_REPLACED && refusedReason === '') {
        refusedReason = REFUSED_REPLACED;
        refusedText = REPLACED_TEXT;
      }
    },

    pick(classId: ClassId | null): boolean {
      if (phaseNow() !== 'lobby' || waitingNow()) return false;
      if (classId !== null && CLASS_IDS.indexOf(classId) < 0) return false;
      say({ t: 'pick', classId });
      return true;
    },

    start(): boolean {
      if (phaseNow() !== 'lobby' || waitingNow() || !isHost()) return false;
      say({ t: 'start' });
      return true;
    },

    again(): boolean {
      if (phaseNow() !== 'ended' || !isHost()) return false;
      say({ t: 'again' });
      return true;
    },

    setAspect(value: number): void {
      aspect = clampAspect(value);
    },

    update(): boolean {
      if (!open || refusedReason !== '') return wantsReconnect;
      const at = now();
      if (at - lastHeardAt >= silenceMs) {
        if (!wantsReconnect) fail(`${Math.round((at - lastHeardAt) / 1000)} 秒没收到服务器的消息`);
        return true;
      }
      if (joined && at - lastPingAt >= pingEveryMs) sendPing(at);
      return wantsReconnect;
    },

    planTicks(): number {
      if (!synced || replica === null) return 0;
      const waiting = queue.length;
      if (!started) {
        if (waiting < bufferTicks) return 0;
        started = true;
        lowWater = Infinity;
        calmFrames = 0;
        spare = 0;
      }
      if (waiting < lowWater) lowWater = waiting;
      calmFrames += 1;
      if (waiting === 0) return 0;
      if (waiting > jumpBehindTicks && waiting - bufferTicks > maxTicksPerFrame) {
        // 落后半秒以上：一口气追到只剩缓冲那几条。之前数的“白等”不算数了，重新看一段。
        lowWater = Infinity;
        calmFrames = 0;
        spare = 0;
        return waiting - bufferTicks;
      }
      if (waiting > farBehindTicks) return Math.min(maxTicksPerFrame, waiting);
      if (waiting > bufferTicks + 2) return Math.min(2, maxTicksPerFrame);
      if (calmFrames >= drainAfterFrames) {
        // 这一段里队列最少也有 lowWater 条：比 bufferTicks 多出来的都是白等的。记下来，接下来一步消一条，然后重新看一段。
        spare = lowWater > bufferTicks ? lowWater - bufferTicks : 0;
        lowWater = Infinity;
        calmFrames = 0;
      }
      if (spare > 0 && waiting > bufferTicks) {
        spare -= 1;
        return Math.min(2, maxTicksPerFrame);
      }
      spare = 0;
      return 1;
    },

    applyNextTick(): ApplyResult {
      if (!synced || replica === null) return { ok: false, reason: '没有接着的对局' };
      const patch = queue.shift();
      if (patch === undefined) return { ok: false, reason: '队列是空的' };
      const trouble = applyTick(replica, patch);
      if (trouble !== null) {
        fail(`补丁不能用：${trouble}`);
        return { ok: false, reason: trouble };
      }
      const ack: unknown = patch.ack;
      return { ok: true, tick: replica.tick, events: replica.events, ack: typeof ack === 'number' && Number.isSafeInteger(ack) && ack >= 0 ? ack : 0 };
    },

    sendInput(input: FighterInput, lootUid: number): number {
      if (!open || !synced || replica === null || over !== null) return 0;
      seq += 1;
      const message: Record<string, unknown> = {
        t: 'in', seq, input: cleanInput(input),
        lootUid: typeof lootUid === 'number' && Number.isSafeInteger(lootUid) && lootUid > 0 ? lootUid : 0,
      };
      if (aspect !== aspectSent) {
        message.aspect = aspect;
        aspectSent = aspect;
      }
      say(message);
      return seq;
    },

    get phase() {
      return phaseNow();
    },
    get seat() {
      return seat;
    },
    get matchId() {
      return matchId;
    },
    get replica() {
      return replica;
    },
    get focus() {
      return replica === null ? -1 : replicaFocus(replica);
    },
    get lastAck() {
      return lastAck;
    },
    get pingMs() {
      return pingMs < 0 ? -1 : Math.round(pingMs);
    },
    get over() {
      return over;
    },
    get token() {
      return token;
    },
    get name() {
      return name;
    },
    get you() {
      return you;
    },
    get host() {
      return isHost();
    },
    get wantsReconnect() {
      return wantsReconnect;
    },
    get problem() {
      return problem;
    },
    get wantsFreshBase() {
      return wantsReconnect && wantsFreshBase;
    },
    get refusedReason() {
      return refusedReason;
    },
    get queued() {
      return queue.length;
    },
    hudNet,
    setLinkNote(text: string): void {
      linkNote = shownText(text);
    },
  };
}

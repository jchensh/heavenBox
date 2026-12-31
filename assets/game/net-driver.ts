/**
 * 局域网对战时对局驱动（match-driver.ts）的“联网那一半”：拿着连接（net-client.ts）和会话（assets/net/net-session.ts），
 * 每个固定步把自己的操作发上去、把服务器发来的几步打到复制品上。规则一步都不在这里算——复制品绝不交给 stepMatch。
 *
 * 只有收到 HUD 的 net-join 才会建它；单机永远没有这个对象，也就不会开任何连接。
 *
 * 一个固定步里的先后（由 match-driver.ts 和 royale.pack.ts 调）：
 *   1. update()            会话到点发 ping、太久没动静就断开重连、到点了再连
 *   2. （驱动）看复制品换没换：换了 = 开了新的一局 / 重新接上了，画面重新进场；没了 = 回到房间
 *   3. （驱动）把键盘鼠标和 HUD 的点击并成这一步的操作
 *   4. send(input, lootUid, starts) 发上去（一秒最多 100 条，见 INPUT_MAX_PER_SECOND；服务器没在收的时候少发，见 UNACKED_MAX）
 *   5. advance(state, hooks) 会话说这一步该打几条就打几条：每条之前调 beforeStep（画面记下插值用的旧位置），
 *                           打完把这一步的事件一条条交给 onEvent——和单机走一步前后做的事一模一样
 *
 * 【自己刚按的那一下，复制品上还看不出来】复制品比服务器晚两三步，再加上操作在路上的时间：按了空格以后的三五步里，
 * 复制品上的自己还“没在冲刺”；按了 F 以后的三五步里，复制品上的对比窗口还“没开”。画面层有几处是看着自己的状态决定
 * 怎么处理下一次按键的（冲刺里按的 Q 先留着、开窗时按着的左键不算移动），照复制品看就会判断错。所以这里记下每一种按键
 * 最近一次发出去的流水号（pressPending）：服务器用到它的那一步打到复制品上之前，都算“还在路上”。
 *
 * 【一口气追上】会话说这一步要打的条数比 JUMP_ABOVE 多（落后了半秒以上：切走窗口几秒再回来、网络卡了半秒以上）：
 * 全部打完，但只有最后一条照常（记旧位置、放事件）；中间那些步不记旧位置，事件里只把播报类的（见 isAnnouncement）
 * 交给 onSkippedEvent，特效、震屏、飘字都不放——不然几秒钟的动静会挤在一帧里。中间那些步打完、最后一条还没打的时候调一次 onCatchUp：
 * 画面层靠事件数出来的东西（“这只怪我打了几下”）在跳过去的那一段里既没记也没清，要从这里重新数。
 *
 * 【插值】画面在“上一步的位置”和“这一步的位置”之间按固定步走到哪了来插值。
 *  - 这一步打了 2 条：每条之前各记一次旧位置，所以画面是从倒数第二条插到最后一条；
 *  - 这一步一条都没打（网络抖了一下 / 掉线了）：不记旧位置，并且 starved 为 true——画面这时直接停在最新的位置上，
 *    不再拿“走到哪了”去插值。不这样的话，屏幕刷新比每秒 60 次快的时候，同一段路会被从头再插一遍，人会往回跳一下。
 */
import { BOSS_TIER, TICKS_PER_SECOND } from '../sim/config.ts';
import type { FighterInput, MatchState, SimEvent } from '../sim/types.ts';
import type { Session } from '../net/net-session.ts';
import { createNetClient, type NetClient, type NetEnv } from './net-client.ts';

/**
 * 一秒最多发几条操作。服务器一秒收到超过 120 条（什么消息都算）就断开这条连接；平时一个固定步一条是 60 条，
 * 卡了一下以后引擎会连着补好几个固定步，这里把它压在 100 条以内（留出 ping 和房间命令的份）。
 */
export const INPUT_MAX_PER_SECOND = 100;
/** 窗口的宽 ÷ 高变了这么多（比例）才重新报给服务器。 */
export const ASPECT_CHANGE = 0.02;
/**
 * 发出去还没被服务器用到的操作超过这么多条 = 服务器没在收（上行卡住了）。这时“只有方向”的操作不再每步都发，
 * 隔（没用到的条数 ÷ UNACKED_SPACING）步才发一条；带着按键、搜刮的选择、设置的照发。
 * 不这样的话：Wi-Fi 卡一秒多，卡住的这几十上百条操作会在恢复的一瞬间一起到服务器，被它当成“发得太多太快”断开——
 * 本来卡一秒的事，变成再掉线一秒、电脑代打、画面重新进场。平时没用到的只有三五条，碰不到这个数。
 */
export const UNACKED_MAX = 20;
export const UNACKED_SPACING = 4;
/** 再怎么少发，隔这么多步也发一条（半秒）。 */
export const UNACKED_WAIT_MAX = 30;
/**
 * 没被用到的操作到了这么多条：带着按键的也不再每条都发，并在一起、隔 UNACKED_WAIT_MAX 步才发一条（按键一下不丢，连按的几下并成一下——
 * 服务器的队列本来也只留 4 条，多的它也是这么并的）。不封这个顶的话，卡住的时候连按键（发现没反应的人都会这么按），
 * 四五秒就能攒出六七十条，再久一点光是攒下的就超过服务器一秒 120 条的上限。
 */
export const UNACKED_HARD_MAX = 60;
/** 上行恢复以后，攒下的那些算在“一秒最多 INPUT_MAX_PER_SECOND 条”里多久（毫秒）：它们是在恢复的那一瞬间一起到服务器的。 */
export const BACKLOG_COUNTS_MS = 1000;
/** 一种按键发出去以后最多算这么多步“还在路上”（半秒）：再久就是丢了（连接断了、对局结束了），不能一直等。 */
export const PRESS_PENDING_MAX_STEPS = 30;
/** 会话说一步要打的条数比这个数多 = 要一口气追上（平时最多 4 条）。 */
export const JUMP_ABOVE = 8;

/** HUD 的 net-join 带来的几样。 */
export interface NetJoin {
  readonly name: string;
  readonly aspect: number;
  readonly build: string;
  /** 页面存着的上一次的口令；没有就不给。 */
  readonly token?: string;
}

/** 和 match-driver.ts 的 StepHooks 同一个形状（这里不引入那个文件，免得两个文件互相引用）。 */
export interface NetStepHooks {
  beforeStep?(state: MatchState): void;
  onEvent?(event: SimEvent, state: MatchState): void;
  onSkippedEvent?(event: SimEvent, state: MatchState): void;
  onCatchUp?(state: MatchState): void;
}

/** 会分开记“还在路上”的三种按键。 */
export type PressKind = 'dash' | 'whirlwind' | 'interact';
/**
 * 照复制品看，这一步的空格 / Q 交上去会不会真的放出来（不会的那种不用记“还在路上”，服务器本来就不理）；
 * opens = 这一步的 F 开不开得了对比窗口（够得着东西、人没在冲刺 / 前摇 / 被晕；不给就当开不了）。
 */
export interface PressStarts {
  readonly dash: boolean;
  readonly whirlwind: boolean;
  readonly opens?: boolean;
}
const ALL_START: PressStarts = { dash: true, whirlwind: true };
/** 自己刚按的 F 还在路上时，猜服务器上的对比窗口是什么样（和 player-input.ts 的 KeyWait.window 同一组词）。 */
export type WindowGuess = 'none' | 'armed' | 'unarmed';

/**
 * 一口气追上的时候，中间那些步的事件里还要交给 HUD 的：谁倒下了、缩圈、决战、首领出场和倒下、对局结束，
 * 和自己的装备 / 境界提示（它们只是一行字，不带画面上的位置）。别的（出手、冲刺、前摇、掉落……）都是当场才有意义的特效。
 */
export function isAnnouncement(event: SimEvent): boolean {
  switch (event.type) {
    case 'fighter-death': case 'boss-spawn': case 'circle-shrink-start': case 'circle-shrink-end': case 'showdown': case 'match-end':
    case 'loot-replace': case 'loot-dismantle': case 'loot-taken-by-other': case 'loot-close': case 'realm-up':
      return true;
    case 'monster-death':
      return event.tier === BOSS_TIER;
    default:
      return false;
  }
}

/** 这条操作里除了方向还有别的：按键、搜刮的选择、设置（和 assets/net/net-room.ts 的 carriesPress 同一条规则）。 */
function carriesPress(input: FighterInput): boolean {
  return input.dash || input.whirlwind || input.interact || input.lootChoice !== 'none' || input.autoDismantleBelow !== undefined || input.autoKeepMain !== undefined;
}

/** 没发出去的“按一下”并到下一条里：方向用新的，按键、搜刮的选择、设置只要有一条带着就带着。 */
function mergePresses(held: FighterInput, next: FighterInput): FighterInput {
  const merged: FighterInput = {
    ...next,
    dash: held.dash || next.dash,
    whirlwind: held.whirlwind || next.whirlwind,
    interact: held.interact || next.interact,
    lootChoice: next.lootChoice !== 'none' ? next.lootChoice : held.lootChoice,
  };
  if (merged.autoDismantleBelow === undefined && held.autoDismantleBelow !== undefined) merged.autoDismantleBelow = held.autoDismantleBelow;
  if (merged.autoKeepMain === undefined && held.autoKeepMain !== undefined) merged.autoKeepMain = held.autoKeepMain;
  return merged;
}

export class NetPlay {
  readonly client: NetClient;
  readonly session: Session;
  /** 画面现在照着的那份复制品；null = 没在对局里（画的是垫在房间后面的那一局）。由对局驱动改。 */
  shown: MatchState | null = null;
  /** shown 是服务器的哪一局（公开编号）。 */
  shownMatchId: number | null = null;
  /** 上一个固定步在对局里、却一条补丁都没打：画面停在最新的位置上，不插值。 */
  starved = false;
  /** 已经报给会话的宽高比。 */
  private aspect: number;
  private readonly now: () => number;
  /** 最近一秒里发操作的时刻（环形）。 */
  private readonly sentAt: number[] = [];
  /** 因为发得太密没发出去的那一条（下一条带上它的按键），和它当时“会不会真的放出来”。 */
  private held: FighterInput | null = null;
  private heldStarts: PressStarts = { dash: false, whirlwind: false, opens: false };
  /** 最近发出去的那一条操作的流水号；离上一条发出去的操作过了几步。 */
  private lastSeq = 0;
  private sinceSent = 0;
  /** 上行正卡着：这一段里“没被用到的”最多攒到过几条（恢复的那一刻它们一起到服务器）。没卡着是 0。 */
  private backlog = 0;
  /** 刚恢复：攒下的那些有几条、算到什么时候为止（见 BACKLOG_COUNTS_MS）。 */
  private owed = 0;
  private owedUntil = -Infinity;
  /** 自己刚按的 F 还在路上时，猜服务器上的对比窗口（见 pendingWindow）。 */
  private windowGuess: WindowGuess = 'none';
  /** 这份复制品到手时已经发到第几条了（数“没被用到的”从它后面数起）。 */
  private ackFloor = 0;
  /** 每一种按键最近一次发出去的流水号（0 = 没有在路上的），和它已经等了几步。 */
  private readonly pressSeq: Record<PressKind, number> = { dash: 0, whirlwind: 0, interact: 0 };
  private readonly pressAge: Record<PressKind, number> = { dash: 0, whirlwind: 0, interact: 0 };

  constructor(join: NetJoin, env: NetEnv = {}) {
    const scope = globalThis as unknown as { performance?: { now?: () => number } };
    this.now = env.now ?? (() => (typeof scope.performance?.now === 'function' ? scope.performance.now() : Date.now()));
    this.client = createNetClient({ ...env, now: this.now, name: join.name, aspect: join.aspect, build: join.build, token: join.token });
    this.session = this.client.session;
    this.aspect = join.aspect;
  }

  /** 每个固定步开头调一次。 */
  update(): void {
    this.client.update();
  }

  /** 画面这一帧的宽 ÷ 高：比上次报的差了 2% 以上才告诉会话（它会跟着下一条操作带给服务器）。 */
  reportAspect(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    if (Math.abs(aspect - this.aspect) <= this.aspect * ASPECT_CHANGE) return;
    this.aspect = aspect;
    this.session.setAspect(aspect);
  }

  /**
   * 发这一步的操作。lootUid = 自己窗口里正在看的那件装备的 uid（没开窗口是 0）。
   * starts = 照复制品看，这一步的空格 / Q 交上去会不会真的放出来（不给就当会）：会的才记“还在路上”。
   * 返回 false = 没发出去（没连着 / 对局已经打完）：这一步的按键作废，调用的人要是带了设置得下次再带。
   * 发得太密（一秒超过 INPUT_MAX_PER_SECOND 条）时这一条先不发，按键并进下一条，也算“发了”。
   * 服务器没在收（见 UNACKED_MAX）时，“只有方向”的操作隔几步才发一条，没发的那几条也算“发了”（服务器会照上一条的方向接着走）；
   * 攒到 UNACKED_HARD_MAX 条以后带按键的也并着、隔半秒才发一条。恢复以后的一秒里，攒下的那些也算在一秒的上限里（见 BACKLOG_COUNTS_MS）。
   */
  send(input: FighterInput, lootUid: number, starts: PressStarts = ALL_START): boolean {
    const at = this.now();
    const sent = this.sentAt;
    while (sent.length > 0 && at - sent[0]! >= 1000) sent.shift();
    const next = this.held === null ? input : mergePresses(this.held, input);
    const nextStarts = this.held === null ? starts : {
      dash: starts.dash || this.heldStarts.dash, whirlwind: starts.whirlwind || this.heldStarts.whirlwind,
      opens: starts.opens === true || this.heldStarts.opens === true,
    };
    const hold = (): true => {
      this.held = next;
      this.heldStarts = nextStarts;
      return true;
    };
    // 只数这份复制品到手以后发的（重连以后服务器的 ack 从 0 重新数，之前发的那些不算）。
    const unacked = this.lastSeq - Math.max(this.session.lastAck, this.ackFloor);
    if (unacked > UNACKED_MAX) {
      if (unacked > this.backlog) this.backlog = unacked;
    } else if (this.backlog > 0) {
      // 服务器又在收了：卡住期间攒下的那些刚刚一起到它那里，接下来的一秒把它们也算进去。
      this.owed = this.backlog;
      this.owedUntil = at + BACKLOG_COUNTS_MS;
      this.backlog = 0;
    }
    const owed = at < this.owedUntil ? this.owed : 0;
    this.sinceSent += 1;
    if (sent.length + owed >= INPUT_MAX_PER_SECOND) return hold();
    const pressed = carriesPress(next);
    if (!pressed) {
      // 服务器没在收：越攒越稀。刚恢复：这一秒还剩多少份额就照多稀发，别一口气用完以后断半秒。
      const spacing = unacked > UNACKED_MAX ? Math.min(unacked / UNACKED_SPACING, UNACKED_WAIT_MAX) : owed > 0 ? TICKS_PER_SECOND / (INPUT_MAX_PER_SECOND - owed) : 0;
      if (this.sinceSent < spacing) return true;
    } else if (unacked >= UNACKED_HARD_MAX && this.sinceSent < UNACKED_WAIT_MAX) return hold();
    this.held = null;
    const seq = this.session.sendInput(next, lootUid);
    if (seq === 0) return false;
    this.lastSeq = seq;
    this.sinceSent = 0;
    sent.push(at);
    if (next.dash && nextStarts.dash) this.markPress('dash', seq);
    if (next.whirlwind && nextStarts.whirlwind) this.markPress('whirlwind', seq);
    if (next.interact) {
      this.markPress('interact', seq);
      // 开窗的那一步还按着方向 = 窗口是“没上膛”的（这时给方向服务器不理），松过一下才上膛（见 sim 的 LootingState.moveArmed）。
      this.windowGuess = nextStarts.opens === true ? (next.moveX !== 0 || next.moveZ !== 0 ? 'unarmed' : 'armed') : 'none';
    } else if (this.windowGuess === 'unarmed' && next.moveX === 0 && next.moveZ === 0) this.windowGuess = 'armed';
    return true;
  }

  private markPress(kind: PressKind, seq: number): void {
    this.pressSeq[kind] = seq;
    this.pressAge[kind] = 0;
  }

  /**
   * 自己最近按的那一下（空格 / Q / F）发出去了，但服务器用到它的那一步还没打到复制品上：
   * 这时复制品上自己的样子还是“按之前”的，不能照它来判断下一次按键（见文件开头）。
   */
  pressPending(kind: PressKind): boolean {
    return this.pressSeq[kind] !== 0;
  }

  /**
   * 自己刚按的 F 发出去了、结果还没打到复制品上，而且照复制品看这一下开得了窗口：服务器上的窗口多半已经开了，
   * 是“上膛”的还是“没上膛”的（开窗那一步按没按着方向、之后松没松过）。没有在路上的 F、或者那一下开不了窗口，是 'none'。
   * 画面层这几步要照“窗口开着”的规矩处理空格和 Q（先留着、给方向的那一步一起交），不然它们发上去时窗口还开着，服务器不理。
   */
  pendingWindow(): WindowGuess {
    return this.pressSeq.interact !== 0 ? this.windowGuess : 'none';
  }

  /** 换了一份复制品（开了新的一局 / 重连接上）、回到房间：在路上的按键都不算了，“没被用到的操作”从现在重新数。 */
  forgetPresses(): void {
    for (const kind of ['dash', 'whirlwind', 'interact'] as const) this.pressSeq[kind] = 0;
    this.windowGuess = 'none';
    this.held = null;
    this.heldStarts = { dash: false, whirlwind: false, opens: false };
    this.ackFloor = this.lastSeq;
    this.sinceSent = 0;
    // 新连接上服务器的“一秒几条”是重新数的：上一条连接攒下的不算了。
    this.backlog = 0;
    this.owed = 0;
    this.owedUntil = -Infinity;
  }

  /** 过了一个固定步：这一步打到复制品上的补丁里服务器用到了第几条操作（没打就是 -1），据此把“在路上”的按键销掉。 */
  private settlePresses(appliedAck: number): void {
    for (const kind of ['dash', 'whirlwind', 'interact'] as const) {
      const seq = this.pressSeq[kind];
      if (seq === 0) continue;
      this.pressAge[kind] += 1;
      if (appliedAck >= seq || this.pressAge[kind] >= PRESS_PENDING_MAX_STEPS) this.pressSeq[kind] = 0;
    }
    if (this.pressSeq.interact === 0) this.windowGuess = 'none';
  }

  /** 把会话说这一步该打的补丁打到复制品上。返回打了几条。 */
  advance(state: MatchState, hooks: NetStepHooks): number {
    const session = this.session;
    const planned = session.planTicks();
    // 一口气追上：除了最后一条，中间的都是“跳过去”的（不记旧位置、不放特效，只留播报）。
    const quietBefore = planned > JUMP_ABOVE ? planned - 1 : 0;
    let applied = 0;
    let appliedAck = -1;
    for (let i = 0; i < planned; i += 1) {
      const quiet = i < quietBefore;
      // 中间那些步都跳过去了、最后一步还没打：那些步里的出手、普通怪的死活都没交给画面层，靠它们数数的东西从这里重新数。
      if (quietBefore > 0 && i === quietBefore) hooks.onCatchUp?.(state);
      if (!quiet) hooks.beforeStep?.(state);
      // 打不上（补丁坏了）：复制品没动，会话已经记下“该重连了”，下一个固定步的 update() 会去断开重连；画面留在最后一份好的上。
      const result = session.applyNextTick();
      if (!result.ok) break;
      applied += 1;
      appliedAck = result.ack;
      if (quiet) {
        if (hooks.onSkippedEvent !== undefined) for (const event of state.events) if (isAnnouncement(event)) hooks.onSkippedEvent(event, state);
      } else if (hooks.onEvent !== undefined) for (const event of state.events) hooks.onEvent(event, state);
    }
    this.starved = applied === 0;
    this.settlePresses(appliedAck);
    return applied;
  }

  /** 页面要拆了：关连接。 */
  dispose(): void {
    this.client.close();
  }
}

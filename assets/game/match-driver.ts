/**
 * 对局驱动：拥有“当前这一局”的模拟状态，负责开新局、处理 HUD 发来的命令、每个固定步推进模拟。
 * 不碰引擎，所以可以单测。规则全在 assets/sim，这里只是调用它。
 *
 * AI 接管（autopilot）：开局时总是按 1 个真人创建，然后把自己（self-id.ts；单机永远是 0 号）的 isBot 开关拨到当前设置。
 * 这是画面层唯一会改模拟状态的地方（一个调试 / 观战开关），名字和属性都不变。
 *
 * 搜刮相关的 HUD 命令（点“按 F 拾取”、点“替换 / 分解”、改自动分解门槛）不直接改模拟：
 * 先记在这里，下一个固定步并进自己的输入（FighterInput）再交给模拟——和按键走同一条路，保证确定性。
 *  - 自动分解门槛是玩家的“设置”：这里记住它（跨局保留），只在三种时候带进输入：
 *    收到命令后的下一步、每局的第一步、AI 接管关掉后的下一步（AI 代打时可能把它改掉了）；
 *  - “替换 / 分解”命令带着点的时候窗口里那件装备的 uid：和模拟里当前那件对不上（窗口已经跳到下一件）就丢弃；
 *  - 时间加速（一个固定步走多个模拟步）时，这些“按一下”的输入和技能键一样只进第一个模拟步。
 *  “带本职业主词条的不自动分解”也是设置，和自动分解门槛一起记、同样的时机带进输入。
 *
 * 这里自己算规则的那条路是单机的：对局按 1 个真人建（humanCount: 1），输入表里只有 0 号那一格（stepMatch(state, [input])）。
 * “自己是几号”只用在查状态上（能不能重开、窗口里是哪一件、AI 接管拨谁）；局域网对战时规则在服务器上跑，走的是下面“局域网对战”那一段。
 *
 * 职业（构造时 classes = true 才有）：第一局先停在选职业界面（selecting）——对局已经建好、能画，但 step 不推进；
 * 收到 select-class 就用同一个种子、带上选的职业重建对局并开打。选过的职业记在这里，再来一局直接沿用；change-class 才会再停下来选。
 *
 * 局域网对战（docs/lan-versus.md；只有收到 HUD 的 net-join 才进，进了以后这个页面一直是对战，net 不再是 null）：
 *  - 规则在服务器上算。这里的 state 换成会话手里的“复制品”（net-driver.ts / assets/net/net-replica.ts），只读，绝不交给 stepMatch；
 *    每个固定步把自己的操作发上去，再把服务器发来的几步打上去，前后调的钩子和单机走一步时一样。
 *  - 没在对局里的时候（正在进房间、选职业等开战、这一局没有自己、进不去）：画面垫着一局本地建的、时间不走的对局，
 *    和单机停在选职业界面时一模一样（selecting 为 true）。
 *  - select-class = 我选好了、准备好了（转给服务器）；net-start / net-again 是房主的开战和再来一局。
 *    restart、change-class、autopilot、timescale 一律不理，canRestart() 永远是 false。搜刮和设置那几条照旧并进自己的操作。
 *  - “自己是几号”（self-id.ts）在复制品换了的那一刻、画面重新进场之前改成服务器给的座位号；回到房间时改回 0。
 *  - 复制品比服务器晚几步：自己刚按的空格 / Q / F 还没在复制品上显出来的那三五步里，画面层要问 netKeyWait / netPressPending，
 *    不能只照复制品判断（不然空格后马上按的 Q 会被服务器忽略、按着左键按 F 开的窗口一闪就关）。单机里这两个都是原样返回 / false。
 *  单机（从没收到过 net-join）走的还是原来那几条路：下面每一处联网的分支都先看 net 是不是 null。
 */
import { nextCast } from '../sim/classes.ts';
import { AUTO_DISMANTLE_DEFAULT, AUTO_DISMANTLE_MAX, CLASS_IDS, CLASS_SYSTEM } from '../sim/config.ts';
import { isCastBusy, lootReach } from '../sim/index.ts';
import { createMatch, NO_INPUT, stepMatch } from '../sim/match.ts';
import type { ClassId, Fighter, FighterInput, MatchState, SimEvent } from '../sim/types.ts';
import { isNetJoin, type HudClassSelect, type HudCommand, type HudNet } from '../shared/royale-protocol.ts';
import { clampMoveFeel, MOVE_FEEL_DEFAULT, type MoveFeel } from './move-feel.ts';
import type { NetEnv } from './net-client.ts';
import { NetPlay, type PressKind } from './net-driver.ts';
import type { KeyWait } from './player-input.ts';
import { selfId, setSelfId } from './self-id.ts';

export const MAX_TIMESCALE = 16;

export interface StepHooks {
  /** 每个模拟步之前（画面层记下插值用的旧位置）。 */
  beforeStep?(state: MatchState): void;
  /** 每个模拟事件。 */
  onEvent?(event: SimEvent, state: MatchState): void;
  /**
   * 只在局域网对战里有：落后太多、一口气追上的时候，中间那些步里的播报类事件（谁倒下了、缩圈、自己的装备提示……）。
   * 这些步不调 beforeStep，别的事件（特效、飘字）不给。见 net-driver.ts。
   */
  onSkippedEvent?(event: SimEvent, state: MatchState): void;
  /**
   * 只在局域网对战里有：一口气追上时，中间那些步都打完了、最后一步还没打的时候调一次。
   * 中间那些步里的出手、普通怪的死活都没交给画面层：靠事件数出来的东西（“这只怪我打了几下”）要从这里重新数。
   */
  onCatchUp?(state: MatchState): void;
}

/** 时间加速倍数：取整并限制在 1～16。 */
export function clampTimescale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_TIMESCALE, Math.max(1, Math.round(value)));
}

/** 自动分解门槛：取整并限制在 0～AUTO_DISMANTLE_MAX；不是有效数字返回 null（忽略这条命令）。 */
export function clampAutoDismantle(value: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(AUTO_DISMANTLE_MAX, Math.max(0, Math.round(value)));
}

export class MatchDriver {
  state: MatchState;
  /** 每开一局加 1。 */
  matchId = 0;
  autopilot = false;
  timescale = 1;
  /** 玩家设置的自动分解门槛（0 = 关）。跨局保留。 */
  autoDismantleBelow: number = AUTO_DISMANTLE_DEFAULT;
  /** 玩家设置的“带本职业主词条的不自动分解”。跨局保留。 */
  autoKeepMain = true;
  /** 停在选职业界面：对局已经建好，但时间不走。 */
  selecting: boolean;
  /** 开没开职业系统。 */
  private readonly classes: boolean;
  /** 上次选的职业；'auto' = 按种子分，null = 还没选过。跨局保留。 */
  private pick: ClassId | 'auto' | null = null;
  /** 键盘移动的手感档位（见 move-feel.ts）。跨局保留。 */
  moveFeel: MoveFeel = MOVE_FEEL_DEFAULT;
  /** 鼠标指针正停在 HUD 上“能点的区域”：这时按住左键不算“朝指针走”。每开一局复位。 */
  uiPointerOver = false;
  /** HUD 点了“按 F 拾取”，还没并进输入。 */
  private interactQueued = false;
  /** HUD 点了“替换 / 分解”，还没并进输入。 */
  private choiceQueued: { choice: 'replace' | 'dismantle'; itemUid: number } | null = null;
  /** 下一步要把自动分解的设置带进输入。 */
  private settingDirty = true;
  /** 局域网对战的连接和会话：收到 net-join 才建，之后一直在；单机永远是 null。 */
  net: NetPlay | null = null;
  /** 这一步照复制品算出来的“哪些键要先留着”（netKeyWait 记下，stepNet 用完就清）。 */
  private netBaseWait: KeyWait | null = null;

  /**
   * nextSeed：每次开局向外面要一个新种子（模拟本身不许用时间 / 随机数）。
   * netEnv：局域网对战的连接要用到的外面的东西（WebSocket、地址、时钟），正式运行不给，测试里换成假的；没进对战时用不到它。
   */
  constructor(private readonly nextSeed: () => number, private readonly playerName = '玩家', classes = false, private readonly netEnv: NetEnv = {}) {
    this.classes = classes && CLASS_SYSTEM.enabled;
    this.selecting = this.classes;
    this.state = this.create(this.nextSeed() >>> 0);
  }

  private create(seed: number): MatchState {
    this.matchId += 1;
    const state = createMatch({
      seed, humanCount: 1, humanNames: [this.playerName],
      // 还在选的时候先不发职业：选完用同一个种子重建，地图、出生点和怪都不变。
      ...(this.classes && !this.selecting ? { classes: 'auto' as const, humanClasses: [this.chosen] } : {}),
    });
    this.applyAutopilot(state);
    // 新的一局：上一局没用掉的点击作废；设置在第一步重新带进去；指针状态复位。
    this.interactQueued = false;
    this.choiceQueued = null;
    this.settingDirty = true;
    this.uiPointerOver = false;
    return state;
  }

  private applyAutopilot(state: MatchState): void {
    const self = state.fighters[selfId()];
    if (self === undefined) return;
    self.isBot = this.autopilot;
    if (!this.autopilot) self.goal = 'human';
  }

  /** 玩家自己选的职业；还没选过、或者选的是“随便分一个”为 null。 */
  private get chosen(): ClassId | null {
    return this.pick === 'auto' ? null : this.pick;
  }

  /**
   * HudState.classSelect：正在等玩家选职业时才有。
   * 局域网对战：垫着本地那一局、而且房间还在“正在进房间 / 选职业”时才有（选职业界面同时是房间）；
   * 卡片停在哪由 HUD 自己记，这里不给。别人那一局打完了、自己在等的时候不带，不然选职业界面会盖在结算上。
   */
  get classSelect(): HudClassSelect | undefined {
    if (this.net !== null) {
      if (!this.selecting) return undefined;
      const phase = this.net.session.phase;
      return phase === 'lobby' || phase === 'connecting' ? { chosen: null } : undefined;
    }
    return this.selecting ? { chosen: this.chosen } : undefined;
  }

  /** 开一局新的（职业沿用上次选的；正停在选职业界面就换张地图继续停着）。局域网对战里不起作用。 */
  restart(): void {
    if (this.net !== null) return;
    this.state = this.create(this.nextSeed() >>> 0);
  }

  /** 自己已经死了或比赛结束了，才允许按 R 重开；选职业时不行；局域网对战里永远不行（下一局由房主开）。 */
  canRestart(): boolean {
    if (this.net !== null) return false;
    return !this.selecting && (this.state.phase === 'finished' || this.state.fighters[selfId()]?.alive !== true);
  }

  // ── 局域网对战 ──

  /** 是不是局域网对战（收到过 net-join）。 */
  get networked(): boolean {
    return this.net !== null;
  }

  /** HudState.net：局域网对战时每一包都带；单机是 undefined（包里就没有这个字段）。 */
  get hudNet(): HudNet | undefined {
    return this.net === null ? undefined : this.net.session.hudNet();
  }

  /**
   * 局域网对战、画面照着复制品时：镜头该跟着几号（服务器定的：活着是自己，倒下以后是它替这个人选的观战对象，
   * 它就是按这个人周围发细节的）。单机、或者垫着本地那一局时是 null，镜头照原来的规则自己选。
   */
  get netFocus(): number | null {
    const net = this.net;
    if (net === null || net.shown === null || net.shown !== this.state) return null;
    const focus = net.session.focus;
    return focus >= 0 && focus < this.state.fighters.length ? focus : null;
  }

  /** 局域网对战里上一个固定步一条补丁都没打（见 net-driver.ts 的“插值”）：画面停在最新的位置上。单机永远是 false。 */
  get netStarved(): boolean {
    return this.net !== null && this.net.shown !== null && this.net.starved;
  }

  /** 画面这一帧的宽 ÷ 高（局域网对战时变了 2% 以上会报给服务器，它按这个算视野；单机什么都不做）。 */
  reportAspect(aspect: number): void {
    this.net?.reportAspect(aspect);
  }

  /** 页面要拆了：关掉对战的连接（单机什么都不做）。 */
  dispose(): void {
    this.net?.dispose();
  }

  /** 局域网对战里服务器给这个页面的口令（交给 HUD 存起来，刷新页面后认回座位用）；还没有、或者是单机，为 null。 */
  get netToken(): string | null {
    const token = this.net?.session.token ?? '';
    return token === '' ? null : token;
  }

  /**
   * 局域网对战里：自己刚按的那一下（空格 / Q / F）发出去了，结果还没到复制品上（见 net-driver.ts）。单机永远是 false。
   * 画面层用它：按着左键按 F 开窗以后，窗口在复制品上显出来之前，不能因为“窗口没开”就把这一次按住重新当成移动。
   */
  netPressPending(kind: PressKind): boolean {
    const net = this.net;
    return net !== null && net.shown !== null && net.pressPending(kind);
  }

  /**
   * 这一步哪些键要先留着：base 是照自己现在的状态算的（player-input.ts 的 keyWait）。单机原样返回。
   * 局域网对战里状态是复制品，比服务器晚几步：刚发出去的空格还没显出“在冲刺”、刚发出去的 Q 还没显出“在前摇”的那几步，
   * 按单机里“正在冲刺 / 正在前摇”的规矩办——后按的键先留着，等复制品跟上以后照常处理。
   * 不这样的话，空格后两三帧里按的 Q 会被当成“现在能用”发上去，而服务器上那个人正在冲刺，规则直接不理，这一下就白按了。
   */
  netKeyWait(self: Fighter | undefined, base: KeyWait): KeyWait {
    const net = this.net;
    if (net === null || net.shown === null) return base;
    this.netBaseWait = base;
    // 没有职业、倒下了、被晕着：从来不留键（和 keyWait 一样）。
    if (self === undefined || self.classId === null || !self.alive || self.stunTicks > 0) return base;
    const dashing = net.pressPending('dash');
    if (!dashing && !net.pressPending('whirlwind')) {
      // 刚发出去的 F 多半已经在服务器上把对比窗口打开了，复制品上还没显出来：这几步照“窗口开着”的规矩办
      // （空格 / Q 先留着，给方向关窗的那一步一起交）。不这样的话，F 后一两帧按的空格发上去时窗口正开着，服务器不理，白按。
      const opening = base.window === 'none' ? net.pendingWindow() : 'none';
      return opening === 'none' ? base : { dash: false, whirlwind: false, dashStarts: base.dashStarts, window: opening };
    }
    return { dash: true, whirlwind: base.whirlwind || dashing, dashStarts: false, window: base.window };
  }

  /** 收到 net-join：从现在起是局域网对战。画面垫一局时间不走的本地对局（已经停在选职业界面就用现成的那一局）。 */
  private enterNet(command: Extract<HudCommand, { kind: 'net-join' }>): void {
    this.net = new NetPlay({ name: command.name, aspect: command.aspect, build: command.build, token: command.token }, this.netEnv);
    // 调试开关在对战里不生效：已经开着的先关掉。
    this.autopilot = false;
    this.timescale = 1;
    if (this.selecting) {
      this.applyAutopilot(this.state);
      return;
    }
    this.selecting = true;
    this.state = this.create(this.nextSeed() >>> 0);
  }

  /**
   * 局域网对战，每个固定步开头调一次（处理完 HUD 命令以后、走这一步之前）：
   * 先让连接和会话看一眼表，再看会话手里的复制品换没换。
   *  - 换了一份（服务器发了新的底稿：开了新的一局，或者断线重连接上了）：先把“自己是几号”改成服务器给的座位，再把 state 换成复制品；
   *  - 没了（房主点了再来一局、回到选职业；或者这一局已经没有自己）：state 换回一局新建的、时间不走的本地对局。
   * 返回 null = 没变；否则画面要重新进场，rebuildScenery = 地图换了（同一局重连接上的不用重建摆设）。
   * 单机永远返回 null。
   */
  syncNet(): { rebuildScenery: boolean } | null {
    const net = this.net;
    if (net === null) return null;
    net.update();
    const session = net.session;
    const replica = session.replica;
    if (replica !== null) {
      const seat = session.seat;
      if (replica === net.shown || seat === null || replica.fighters[seat] === undefined) return null;
      try {
        setSelfId(seat);
      } catch {
        // 座位号超出了这一版能画的人数（两边不是同一版）：这份底稿不能用，留在原来的画面上。
        return null;
      }
      const sameMatch = net.shown !== null && net.shownMatchId === session.matchId;
      net.shown = replica;
      net.shownMatchId = session.matchId;
      net.starved = false;
      this.state = replica;
      this.selecting = false;
      // 没用掉的点击作废（和单机开新的一局一样；断线前点的也不留到接上以后）。
      this.interactQueued = false;
      this.choiceQueued = null;
      net.forgetPresses();
      if (!sameMatch) {
        // 新的一局：局号加 1（HUD 靠它丢掉上一局的过期消息），自动分解的设置第一步带一次，指针状态复位。
        // 同一局重连接上的都不动：局号不加、战报不清；掉线时电脑代打改过的设置由服务器自己恢复，断线期间改的还记着没发（settingDirty）。
        this.matchId += 1;
        this.settingDirty = true;
        this.uiPointerOver = false;
      }
      return { rebuildScenery: !sameMatch };
    }
    if (net.shown === null) return null;
    // 回到房间：垫一局新的。自己的号改回 0（本地这一局里真人是 0 号）。
    net.shown = null;
    net.shownMatchId = null;
    net.starved = false;
    net.forgetPresses();
    setSelfId(0);
    this.selecting = true;
    this.state = this.create(this.nextSeed() >>> 0);
    return { rebuildScenery: true };
  }

  /** 局域网对战的一个固定步：发操作 → 打服务器发来的几步。垫着本地那一局时什么都不做（这一步的输入作废）。 */
  private stepNet(net: NetPlay, input: FighterInput, hooks: StepHooks): void {
    const state = this.state;
    const base = this.netBaseWait;
    this.netBaseWait = null;
    if (net.shown === null || net.shown !== state) return;
    const merged = this.composeInput(input);
    const self = state.fighters[selfId()];
    // 窗口里正在看的那一件：服务器靠它核对“替换 / 分解”点的是不是眼前这一件（和 composeInput 里比的是同一个 uid）。
    const lootUid = self?.looting?.itemUid ?? 0;
    // 照复制品看，这一步的空格 / Q 会不会真的放出来（冷却没好、正在前摇的那种，服务器本来就不理，不用记“还在路上”）。
    // 这一步的 F 开不开得了对比窗口（和规则里按 F 的条件一样：没开着窗口、没被晕、没在冲刺 / 前摇，而且够得着东西）。
    const starts = {
      dash: base === null || base.dashStarts,
      whirlwind: self !== undefined && self.classId !== null && !isCastBusy(self, state.tick) && nextCast(self) !== null,
      opens: merged.interact && self !== undefined && self.alive && self.looting === null && self.stunTicks === 0 && self.dashTicks === 0
        && !isCastBusy(self, state.tick) && lootReach(state, self).nearest !== null,
    };
    // 没发出去（没连着 / 已经打完）：这一步的按键作废；带着的设置下次再带。
    if (!net.send(merged, lootUid, starts) && (merged.autoDismantleBelow !== undefined || merged.autoKeepMain !== undefined)) this.settingDirty = true;
    net.advance(state, hooks);
  }

  /** HUD 点了“按 F 拾取”，下一步会按一次 F（画面层据此取消“朝指针走”的目的地）。 */
  get interactPending(): boolean {
    return this.interactQueued;
  }

  /** 处理 HUD 命令；返回 true 表示开了新局（画面层要重建场景）。 */
  applyCommand(command: HudCommand): boolean {
    const net = this.net;
    if (net !== null) {
      // 局域网对战：房间的三条命令转给会话（该不该发由会话判断）；单机的重开、换职业和调试开关一律不理。
      switch (command.kind) {
        case 'select-class':
          // 'auto' 是单机无界面验收用的；对战里没选的人开战时由服务器随机发。
          if (command.classId !== 'auto' && CLASS_IDS.includes(command.classId)) net.session.pick(command.classId);
          return false;
        case 'net-start':
          net.session.start();
          return false;
        case 'net-again':
          net.session.again();
          return false;
        case 'restart':
        case 'change-class':
        case 'autopilot':
        case 'timescale':
        case 'net-join':
          return false;
        default:
          // 搜刮和设置那几条和单机一样：落到下面，并进自己下一步的操作。
      }
    }
    switch (command.kind) {
      case 'net-join':
        // 进房间（网址带 vs=1 时 HUD 只发一次）。写得不对的不理。返回 true：画面跟着重新进场，调试用的展台 / 风景也随之收掉。
        if (!isNetJoin(command)) return false;
        this.enterNet(command);
        return true;
      case 'restart':
        if (this.selecting) return false;
        this.restart();
        return true;
      case 'select-class':
        if (!this.selecting || (command.classId !== 'auto' && !CLASS_IDS.includes(command.classId))) return false;
        this.pick = command.classId;
        this.selecting = false;
        this.state = this.create(this.state.seed);
        return true;
      case 'change-class':
        if (!this.classes || this.selecting) return false;
        this.selecting = true;
        this.restart();
        return true;
      case 'autopilot': {
        const on = command.value === 1;
        // AI 代打期间它可能改过门槛：交还给玩家时把玩家自己的设置重新带进去。
        if (this.autopilot && !on) this.settingDirty = true;
        this.autopilot = on;
        this.applyAutopilot(this.state);
        return false;
      }
      case 'timescale':
        this.timescale = clampTimescale(command.value);
        return false;
      case 'loot-interact':
        this.interactQueued = true;
        return false;
      case 'loot-choice':
        if ((command.choice === 'replace' || command.choice === 'dismantle') && typeof command.itemUid === 'number') {
          this.choiceQueued = { choice: command.choice, itemUid: command.itemUid };
        }
        return false;
      case 'auto-dismantle': {
        const below = clampAutoDismantle(command.below);
        if (below === null) return false;
        this.autoDismantleBelow = below;
        this.settingDirty = true;
        return false;
      }
      case 'auto-keep-main':
        this.autoKeepMain = command.on === 1;
        this.settingDirty = true;
        return false;
      case 'move-feel': {
        const feel = clampMoveFeel(command.value);
        if (feel !== null) this.moveFeel = feel;
        return false;
      }
      case 'ui-pointer':
        this.uiPointerOver = command.over === 1;
        return false;
      default:
        return false;
    }
  }

  /**
   * 把键盘鼠标的输入和排队的 HUD 命令并成自己这一步的输入（并清空队列）。
   * 键盘优先：这一步键盘已经按了 1 / 2，就不看 HUD 的点击。
   */
  composeInput(input: FighterInput): FighterInput {
    const self = this.state.fighters[selfId()];
    const merged: FighterInput = { ...input };
    if (this.interactQueued) merged.interact = true;
    const queued = this.choiceQueued;
    if (queued !== null && merged.lootChoice === 'none' && self?.looting?.itemUid === queued.itemUid) merged.lootChoice = queued.choice;
    this.interactQueued = false;
    this.choiceQueued = null;
    // AI 代打时模拟不看自己的输入：设置留到交还给玩家后再带。
    if (this.settingDirty && !this.autopilot) {
      merged.autoDismantleBelow = this.autoDismantleBelow;
      if (this.classes) merged.autoKeepMain = this.autoKeepMain;
      this.settingDirty = false;
    }
    return merged;
  }

  /**
   * 推进一个固定步（时间加速时连走 timescale 个模拟步）。局域网对战时改成“发操作、打服务器发来的几步”，调之前先调 syncNet()。
   * 技能键、F、替换 / 分解、自动分解设置只在第一个模拟步生效，避免加速时一次按键被当成好几次。
   * 停在选职业界面时什么都不做（这一步的输入作废）。
   */
  step(input: FighterInput, hooks: StepHooks = {}): void {
    // 局域网对战：不在这里算规则，照服务器发来的走（见 stepNet）。
    if (this.net !== null) {
      this.stepNet(this.net, input, hooks);
      return;
    }
    if (this.selecting) return;
    const state = this.state;
    const first = this.composeInput(input);
    const rest: FighterInput = { moveX: input.moveX, moveZ: input.moveZ, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
    for (let i = 0; i < this.timescale; i += 1) {
      if (state.phase !== 'running') return;
      hooks.beforeStep?.(state);
      stepMatch(state, [i === 0 ? first : rest]);
      if (hooks.onEvent !== undefined) for (const event of state.events) hooks.onEvent(event, state);
    }
  }
}

export { NO_INPUT };

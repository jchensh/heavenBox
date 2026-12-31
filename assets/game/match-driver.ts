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
 * 这个驱动本身还是单机的：对局按 1 个真人建（humanCount: 1），输入表里只有 0 号那一格（stepMatch(state, [input])）。
 * “自己是几号”只用在查状态上（能不能重开、窗口里是哪一件、AI 接管拨谁）；联机以后规则在服务器上跑，这两处由接对局的那一层换掉。
 *
 * 职业（构造时 classes = true 才有）：第一局先停在选职业界面（selecting）——对局已经建好、能画，但 step 不推进；
 * 收到 select-class 就用同一个种子、带上选的职业重建对局并开打。选过的职业记在这里，再来一局直接沿用；change-class 才会再停下来选。
 */
import { AUTO_DISMANTLE_DEFAULT, AUTO_DISMANTLE_MAX, CLASS_IDS, CLASS_SYSTEM } from '../sim/config.ts';
import { createMatch, NO_INPUT, stepMatch } from '../sim/match.ts';
import type { ClassId, FighterInput, MatchState, SimEvent } from '../sim/types.ts';
import type { HudClassSelect, HudCommand } from '../shared/royale-protocol.ts';
import { clampMoveFeel, MOVE_FEEL_DEFAULT, type MoveFeel } from './move-feel.ts';
import { selfId } from './self-id.ts';

export const MAX_TIMESCALE = 16;

export interface StepHooks {
  /** 每个模拟步之前（画面层记下插值用的旧位置）。 */
  beforeStep?(state: MatchState): void;
  /** 每个模拟事件。 */
  onEvent?(event: SimEvent, state: MatchState): void;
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

  /** nextSeed：每次开局向外面要一个新种子（模拟本身不许用时间 / 随机数）。 */
  constructor(private readonly nextSeed: () => number, private readonly playerName = '玩家', classes = false) {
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

  /** HudState.classSelect：正在等玩家选职业时才有。 */
  get classSelect(): HudClassSelect | undefined {
    return this.selecting ? { chosen: this.chosen } : undefined;
  }

  /** 开一局新的（职业沿用上次选的；正停在选职业界面就换张地图继续停着）。 */
  restart(): void {
    this.state = this.create(this.nextSeed() >>> 0);
  }

  /** 自己已经死了或比赛结束了，才允许按 R 重开；选职业时不行。 */
  canRestart(): boolean {
    return !this.selecting && (this.state.phase === 'finished' || this.state.fighters[selfId()]?.alive !== true);
  }

  /** HUD 点了“按 F 拾取”，下一步会按一次 F（画面层据此取消“朝指针走”的目的地）。 */
  get interactPending(): boolean {
    return this.interactQueued;
  }

  /** 处理 HUD 命令；返回 true 表示开了新局（画面层要重建场景）。 */
  applyCommand(command: HudCommand): boolean {
    switch (command.kind) {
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
   * 推进一个固定步（时间加速时连走 timescale 个模拟步）。
   * 技能键、F、替换 / 分解、自动分解设置只在第一个模拟步生效，避免加速时一次按键被当成好几次。
   * 停在选职业界面时什么都不做（这一步的输入作废）。
   */
  step(input: FighterInput, hooks: StepHooks = {}): void {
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

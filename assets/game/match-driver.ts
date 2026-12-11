/**
 * 对局驱动：拥有“当前这一局”的模拟状态，负责开新局、处理 HUD 发来的命令、每个固定步推进模拟。
 * 不碰引擎，所以可以单测。规则全在 assets/sim，这里只是调用它。
 *
 * AI 接管（autopilot）：开局时总是按 1 个真人创建，然后把 0 号玩家的 isBot 开关拨到当前设置。
 * 这是画面层唯一会改模拟状态的地方（一个调试 / 观战开关），名字和属性都不变。
 */
import { createMatch, NO_INPUT, stepMatch } from '../sim/match.ts';
import type { FighterInput, MatchState, SimEvent } from '../sim/types.ts';
import type { HudCommand } from '../shared/royale-protocol.ts';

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

export class MatchDriver {
  state: MatchState;
  /** 每开一局加 1。 */
  matchId = 0;
  autopilot = false;
  timescale = 1;

  /** nextSeed：每次开局向外面要一个新种子（模拟本身不许用时间 / 随机数）。 */
  constructor(private readonly nextSeed: () => number, private readonly playerName = '玩家') {
    this.state = this.create();
  }

  private create(): MatchState {
    this.matchId += 1;
    const state = createMatch({ seed: this.nextSeed() >>> 0, humanCount: 1, humanNames: [this.playerName] });
    this.applyAutopilot(state);
    return state;
  }

  private applyAutopilot(state: MatchState): void {
    const self = state.fighters[0];
    if (self === undefined) return;
    self.isBot = this.autopilot;
    if (!this.autopilot) self.goal = 'human';
  }

  /** 开一局新的。 */
  restart(): void {
    this.state = this.create();
  }

  /** 自己已经死了或比赛结束了，才允许按 R 重开。 */
  canRestart(): boolean {
    return this.state.phase === 'finished' || this.state.fighters[0]?.alive !== true;
  }

  /** 处理 HUD 命令；返回 true 表示开了新局（画面层要重建场景）。 */
  applyCommand(command: HudCommand): boolean {
    switch (command.kind) {
      case 'restart':
        this.restart();
        return true;
      case 'autopilot':
        this.autopilot = command.value === 1;
        this.applyAutopilot(this.state);
        return false;
      case 'timescale':
        this.timescale = clampTimescale(command.value);
        return false;
      default:
        return false;
    }
  }

  /**
   * 推进一个固定步（时间加速时连走 timescale 个模拟步）。
   * 技能键只在第一个模拟步生效，避免加速时一次按键被当成好几次。
   */
  step(input: FighterInput, hooks: StepHooks = {}): void {
    const state = this.state;
    for (let i = 0; i < this.timescale; i += 1) {
      if (state.phase !== 'running') return;
      hooks.beforeStep?.(state);
      stepMatch(state, [i === 0 ? input : { ...input, dash: false, whirlwind: false }]);
      if (hooks.onEvent !== undefined) for (const event of state.events) hooks.onEvent(event, state);
    }
  }
}

export { NO_INPUT };

/**
 * 顶部的风暴牌：把“第 2/7 轮  01:30 后风暴收拢”拆成一行小字（现在是什么状态）和一个大数字（还剩多久），
 * 下面七颗菱形表示已经开始过几轮。玩家最常看的是倒计时，所以它最大。
 *  - 正在收拢 / 快收拢了 / 王冠决战各有各的颜色（类名 shrinking / soon / duel，见 hud.ui.css 的 .plate）；
 *  - 附注那一行写首领几时回来，或者决战对手有多远，没有就收起；
 *  - 完整的一句话仍然写在 'circle-line' 里（hud-view 负责），给读屏软件用。
 */
import type { HudShowdown, HudState } from '../shared/royale-protocol.ts';
import { makeEl, setText } from './dom-util.ts';
import { formatCountdown, type CircleLineMode } from './hud-format.ts';

export const STORM_PARTS = ['storm-state', 'storm-time', 'storm-pips', 'storm-note'] as const;

export type StormPartName = (typeof STORM_PARTS)[number];

export interface StormTexts {
  /** 小字：现在是什么状态。 */
  state: string;
  /** 大字：倒计时；已经合拢时没有倒计时，写两个字。 */
  time: string;
}

/** 平时的两段字（纯函数）。 */
export function stormTexts(circle: Pick<HudState['circle'], 'phase' | 'totalPhases' | 'shrinking' | 'secondsToNextChange'>): StormTexts {
  const total = Math.max(1, Math.round(circle.totalPhases));
  const started = Math.min(total, Math.max(0, Math.round(circle.phase)));
  const time = formatCountdown(circle.secondsToNextChange);
  if (circle.shrinking) return { state: `第 ${Math.max(1, started)}/${total} 轮 · 风暴收拢中`, time };
  if (started >= total) return { state: '风暴已合拢', time: '决战' };
  return { state: `第 ${started + 1}/${total} 轮 · 距风暴收拢`, time };
}

/** 王冠决战（只剩最后两人）的两段字（纯函数）。 */
export function stormDuelTexts(s: Pick<HudShowdown, 'stage' | 'secondsLeft'>): StormTexts {
  const time = formatCountdown(s.secondsLeft);
  switch (s.stage) {
    case 'warning':
      return { state: '王冠决战 · 距风暴收拢', time };
    case 'shrink':
      return { state: '王冠决战 · 风暴收拢中', time };
    case 'hold':
      return { state: '王冠决战 · 距风暴合拢', time };
    case 'close':
      return { state: '王冠决战 · 风暴合拢中', time };
    case 'closed':
      return { state: '王冠决战', time: '已合拢' };
  }
}

export interface StormView {
  /** note = 附注（首领几时回来 / 对手多远），空串 = 没有。 */
  update(circle: HudState['circle'], showdown: HudShowdown | null, mode: CircleLineMode, note: string): void;
}

export function createStormView(part: (name: StormPartName) => HTMLElement): StormView {
  const state = part('storm-state');
  const time = part('storm-time');
  const pipBox = part('storm-pips');
  const note = part('storm-note');
  const plate = state.parentElement;
  let pips: HTMLElement[] = [];
  return {
    update(circle, showdown, mode, noteText) {
      const texts = showdown === null ? stormTexts(circle) : stormDuelTexts(showdown);
      setText(state, texts.state);
      setText(time, texts.time);
      plate?.classList.toggle('soon', mode === 'soon');
      plate?.classList.toggle('shrinking', mode === 'shrinking' || mode === 'closed');
      plate?.classList.toggle('duel', showdown !== null);
      const total = Math.max(1, Math.round(circle.totalPhases));
      if (pips.length !== total) {
        pips = Array.from({ length: total }, () => makeEl(pipBox, 'span', 'storm-pip'));
        pipBox.replaceChildren(...pips);
      }
      for (let i = 0; i < pips.length; i++) {
        const on = i < circle.phase;
        if (pips[i]!.classList.contains('on') !== on) pips[i]!.classList.toggle('on', on);
      }
      setText(note, noteText);
      if (note.classList.contains('on') !== (noteText !== '')) note.classList.toggle('on', noteText !== '');
    },
  };
}

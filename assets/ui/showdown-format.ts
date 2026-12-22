/** 王冠决战（只剩最后两人）的文字：顶部风暴状态行、横幅、战报。纯函数，不碰界面。 */
import type { HudEvent, HudShowdown } from '../shared/royale-protocol.ts';
import { formatCountdown, truncateName, type CircleLine } from './hud-format.ts';

type ShowdownEvent = Extract<HudEvent, { kind: 'showdown' }>;

/** 状态行正文：决战期间代替平时的“第 k/7 轮 …”。 */
export function showdownLine(s: HudShowdown): CircleLine {
  const left = formatCountdown(s.secondsLeft);
  switch (s.stage) {
    case 'warning':
      return { text: `王冠决战  ${left} 后风暴收拢`, mode: 'soon' };
    case 'shrink':
      return { text: `王冠决战  风暴收拢中 ${left}`, mode: 'shrinking' };
    case 'hold':
      return { text: `王冠决战  ${left} 后风暴合拢`, mode: 'soon' };
    case 'close':
      return { text: `王冠决战  风暴合拢中 ${left}`, mode: 'shrinking' };
    case 'closed':
      return { text: '王冠决战  风暴已合拢', mode: 'closed' };
  }
}

/** 状态行后面接的半句：“对手 布兰德 43 米”；自己不在决战里为空串。 */
export function showdownSuffix(s: HudShowdown): string {
  return s.opponent === null ? '' : `对手 ${truncateName(s.opponent.name)} ${s.opponent.distance} 米`;
}

/** 顶部横幅；这一步不用出横幅为空串。 */
export function showdownBannerText(e: Pick<ShowdownEvent, 'stage' | 'names' | 'opponent'>): string {
  switch (e.stage) {
    case 'warning':
      return e.opponent ? `王冠决战！对手 ${truncateName(e.opponent)}` : `王冠决战！${truncateName(e.names[0])} 对 ${truncateName(e.names[1])}`;
    case 'shrink':
      return e.opponent ? '风暴收拢！往王座去' : '风暴开始收拢！';
    case 'close':
      return '风暴合拢！最后时刻';
    default:
      return '';
  }
}

/** 战报：只在决战开始时记一条。 */
export function showdownFeedText(e: Pick<ShowdownEvent, 'names' | 'seconds'>): string {
  return `王冠决战：${truncateName(e.names[0])} 对 ${truncateName(e.names[1])} · ${e.seconds} 秒后风暴收拢`;
}

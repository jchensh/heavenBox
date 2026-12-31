/**
 * 局域网对战：对局里一直在的两样小东西（单机时都不显示）。
 *  - 延迟：顶部右翼下面一行小字“延迟 23 ms”；还不知道（pingMs < 0）就不显示。
 *  - 掉线：屏幕中间偏上一条横幅“和服务器断开了，正在重连…”，盖在所有界面上面；连回来（阶段不再是 lost）就收起。
 *    对局开打以后引擎又报“正在进房间”（connecting，重连时可能这么报）也算掉线，一样压这条横幅。
 *    引擎给了说明（HudNet.notice）就接在后面的括号里；说明是服务器 / 引擎给的字，只当纯文本写。
 */
import type { HudNet } from '../shared/royale-protocol.ts';
import { setText } from './dom-util.ts';
import type { NetStage } from './hud-store.ts';

export const NET_PARTS = ['net-ping', 'net-lost'] as const;
export type NetPartName = (typeof NET_PARTS)[number];

/** “延迟 23 ms”；还不知道、不是数为空串。 */
export function pingText(pingMs: number): string {
  return Number.isFinite(pingMs) && pingMs >= 0 ? `延迟 ${Math.round(pingMs)} ms` : '';
}

export const LOST_TEXT = '和服务器断开了，正在重连…';

/** 掉线横幅上的字。 */
export function lostText(notice: string): string {
  const reason = notice.trim();
  return reason === '' ? LOST_TEXT : `${LOST_TEXT}（${reason}）`;
}

export interface NetStatusView {
  /** 按最新的房间状态刷新；单机传 undefined（两样都收起）。stage = 房间走到哪一段（hud-store.ts 的 netStage）。 */
  update(net: HudNet | undefined, stage?: NetStage | null): void;
}

export function createNetStatusView(part: (name: NetPartName) => HTMLElement): NetStatusView {
  const ping = part('net-ping');
  const lost = part('net-lost');
  /** 单机时一次都不碰这两个元素。 */
  let shown = false;
  return {
    update(net, stage = null) {
      if (net === undefined && !shown) return;
      shown = net !== undefined;
      const text = net === undefined ? '' : pingText(net.pingMs);
      setText(ping, text);
      ping.classList.toggle('on', text !== '');
      ping.hidden = text === '';
      const down = net !== undefined && (net.phase === 'lost' || (net.phase === 'connecting' && stage === 'match'));
      if (down) setText(lost, lostText(net.notice));
      lost.classList.toggle('on', down);
      lost.hidden = !down;
    },
  };
}

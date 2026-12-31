/**
 * 局域网对战：选职业界面上“房间里有谁”的那一行（data-ui-part="pick-room"）。
 * 每个人一小条：职业图标（选了才有）+ 名字（和头顶名牌一样最多 8 个字）+“（你）”+“房主”+ 准备了没有；掉线的整条变淡。
 * 名字是别人起的、经服务器发来的：一律用 textContent 写，带尖括号的也只是原样显示的字。
 * 名单很短（最多 8 个人）又不常变：内容变了才整行重建。
 */
import type { HudNet } from '../shared/royale-protocol.ts';
import { makeEl } from './dom-util.ts';
import { truncateName } from './hud-format.ts';

export type RoomPlayer = HudNet['players'][number];

/** 名字是空的时候写这个。 */
export const NAMELESS = '玩家';

/** 这个人的状态写成几个字。 */
export function roomStateText(player: Pick<RoomPlayer, 'ready' | 'connected'>): string {
  return !player.connected ? '掉线了' : player.ready ? '已准备' : '还在选';
}

/** 这一条的类名：自己 self、准备好了 ready、掉线了 off。 */
export function roomPlayerClass(player: Pick<RoomPlayer, 'ready' | 'connected' | 'self'>): string {
  return `room-player${player.self ? ' self' : ''}${player.ready ? ' ready' : ''}${player.connected ? '' : ' off'}`;
}

export interface RoomView {
  /** 按最新的名单重画（空名单 = 清空）。 */
  update(players: readonly RoomPlayer[]): void;
}

export function createRoomView(host: HTMLElement): RoomView {
  /** 上次画的名单（变了才重建）。 */
  let drawn = '[]';
  return {
    update(players) {
      const next = JSON.stringify(players);
      if (next === drawn) return;
      drawn = next;
      host.replaceChildren(...players.map((p) => {
        const row = makeEl(host, 'span', roomPlayerClass(p));
        // 职业图标借用战报里名字前面那一种（feed-name c-职业）。
        row.append(makeEl(host, 'span', `room-name feed-name${p.classId === null ? '' : ` c-${p.classId}`}`, truncateName(p.name === '' ? NAMELESS : p.name)));
        if (p.self) row.append(makeEl(host, 'span', 'room-mark you', '（你）'));
        if (p.host) row.append(makeEl(host, 'span', 'room-mark host', '房主'));
        row.append(makeEl(host, 'span', 'room-mark state', roomStateText(p)));
        return row;
      }));
    },
  };
}

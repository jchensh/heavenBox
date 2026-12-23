/**
 * 只给看画面用的调试消息（HUD → 引擎）：网址带 ?tour=K 时，HUD 每局发一次——主角直接站到第 K 处风景，镜头拉到那一处规定的远近。
 * 和 showcase-message.ts 一样不是玩法协议的一部分，正式玩法没有入口。有哪些地方见 TOUR_NAMES（位置在 assets/game/terrain-tour.ts）。
 */
export const TOUR_NAMES = [
  '全图俯瞰', '王座山丘', '烬水上的桥', '镜湖', '边缘低地', '湿地', '北岭碎石坡', '浅滩', '焦土', '外环路的桥', '瀑布', '寒溪河谷', '霜潭', '东南台地', '镜湖上口的跌水',
] as const;

export interface TerrainTourMessage {
  type: 'br-debug';
  kind: 'terrain-tour';
  spot: number;
}

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < TOUR_NAMES.length;

export function isTerrainTourMessage(data: unknown): data is TerrainTourMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; spot?: unknown };
  return m.type === 'br-debug' && m.kind === 'terrain-tour' && valid(m.spot);
}

/** 从网址参数里读 tour：0 ～ 地点数 - 1 的整数才算，没写或写错是 -1（关）。 */
export function parseTerrainTour(search: string): number {
  const raw = new URLSearchParams(search).get('tour');
  const n = raw === null || raw === '' ? -1 : Number(raw);
  return valid(n) ? n : -1;
}

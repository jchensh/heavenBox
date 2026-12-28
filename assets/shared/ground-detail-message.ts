/**
 * 只给对比画面用的调试消息，正式玩法没有入口（和 showcase-message.ts、probe-message.ts 一样不是玩法协议的一部分）：
 *   ?ground=0     → 地表细节整个关掉，地面画成加细节以前的样子（同一个材质，只是把总开关调成 0）
 *   ?ground=0.5   → 细节减半；1 = 原样（和不写一样）
 *   ?ground=old   → 换回旧的地面材质（加细节以前的那一个，原样再建一份）：量帧率、量画面时拿它当“改前”，同一个版本里就能对比
 * 默认关：网址不带 ground= 时 HUD 不发，引擎照 ground-look.ts 的数画。给制作人对比“有 / 没有细节”、定细节强弱用。
 */
export interface GroundDetailMessage {
  type: 'br-debug';
  kind: 'ground-detail';
  /** 细节的强弱倍数，0～1。 */
  strength: number;
  /** true = 换回旧的地面材质。 */
  old?: boolean;
}

const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

export function isGroundDetailMessage(data: unknown): data is GroundDetailMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; strength?: unknown; old?: unknown };
  return m.type === 'br-debug' && m.kind === 'ground-detail' && valid(m.strength) && (m.old === undefined || typeof m.old === 'boolean');
}

/** 网址参数 → 调试消息；没写、写得不对（不是 0～1 的数，也不是 old）都是 null。 */
export function parseGroundDetail(search: string): GroundDetailMessage | null {
  const raw = new URLSearchParams(search).get('ground');
  if (raw === null || raw.trim() === '') return null;
  if (raw === 'old') return { type: 'br-debug', kind: 'ground-detail', strength: 1, old: true };
  const n = Number(raw);
  return valid(n) ? { type: 'br-debug', kind: 'ground-detail', strength: n } : null;
}

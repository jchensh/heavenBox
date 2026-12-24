/**
 * 引擎 → HUD：古龙做了一件有分量的事，HUD 放对应的低音。只是声音，不是玩法协议的一部分（royale-protocol.ts 不认它）。
 */
export const IMPACT_KINDS = ['slam', 'land', 'roar', 'breath'] as const;
export type ImpactKind = (typeof IMPACT_KINDS)[number];

export interface ImpactMessage {
  type: 'br-impact';
  kind: ImpactKind;
  /** 离镜头焦点多近：1 = 就在身边，0 = 远得听不见。 */
  near: number;
}

export function isImpactMessage(data: unknown): data is ImpactMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; near?: unknown };
  return m.type === 'br-impact' && (IMPACT_KINDS as readonly unknown[]).includes(m.kind) && typeof m.near === 'number' && m.near >= 0 && m.near <= 1;
}

/**
 * 只给看画面用的调试消息（HUD → 引擎），比光影效果用，正式玩法没有入口：
 *   ?seed=N         → 固定用第 N 号地图开局（前后两张截图才是同一处）
 *   ?light=a,b,c    → 只开这几样光影；?light=0 全关（= 加这些效果之前的样子）；不写 = 全开
 * 每次打开页面只发一次（固定种子会重开一局）。有哪几样见 LIGHT_PARTS（做法在 assets/game/throne-mood.ts 和 environment.ts）。
 */
export const LIGHT_PARTS = ['mood', 'mist', 'beam', 'embers', 'cracks', 'fire'] as const;
export type LightPart = (typeof LIGHT_PARTS)[number];

export interface LightLabMessage {
  type: 'br-debug';
  kind: 'light-lab';
  /** null = 不固定。 */
  seed: number | null;
  /** null = 全开。 */
  parts: LightPart[] | null;
}

const isPart = (v: unknown): v is LightPart => (LIGHT_PARTS as readonly unknown[]).includes(v);

export function isLightLabMessage(data: unknown): data is LightLabMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; seed?: unknown; parts?: unknown };
  return (
    m.type === 'br-debug' && m.kind === 'light-lab' && (m.seed === null || (Number.isInteger(m.seed) && (m.seed as number) >= 0)) &&
    (m.parts === null || (Array.isArray(m.parts) && m.parts.every(isPart)))
  );
}

/** 从网址参数里读；两个都没写就是 null（不用发）。 */
export function parseLightLab(search: string): LightLabMessage | null {
  const params = new URLSearchParams(search);
  const rawSeed = params.get('seed'), rawLight = params.get('light');
  const n = rawSeed === null || rawSeed.trim() === '' ? Number.NaN : Number(rawSeed);
  const seed = Number.isInteger(n) && n >= 0 && n < 2 ** 32 ? n : null;
  if (seed === null && rawLight === null) return null;
  return { type: 'br-debug', kind: 'light-lab', seed, parts: rawLight === null ? null : rawLight.split(',').map((s) => s.trim()).filter(isPart) };
}

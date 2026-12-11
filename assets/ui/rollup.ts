/**
 * 数字滚动（纯逻辑）：战力从旧值“滚”到新值，先快后慢，让玩家看见数字在涨。
 */
export const ROLL_MIN_MS = 500;
export const ROLL_MAX_MS = 1400;

/** 涨得越多滚得越久（有上下限）。 */
export function rollDurationMs(delta: number): number {
  const d = Math.abs(Number.isFinite(delta) ? delta : 0);
  return Math.round(Math.min(ROLL_MAX_MS, Math.max(ROLL_MIN_MS, ROLL_MIN_MS + d * 3)));
}

/** 滚动到第 elapsedMs 毫秒时该显示的整数：开头等于 from，结尾等于 to，中间单调、先快后慢。 */
export function rollValue(from: number, to: number, elapsedMs: number, durationMs: number): number {
  if (!(durationMs > 0) || elapsedMs >= durationMs) return Math.round(to);
  if (!(elapsedMs > 0)) return Math.round(from);
  const t = elapsedMs / durationMs;
  const eased = 1 - (1 - t) ** 3;
  return Math.round(from + (to - from) * eased);
}

export interface Roll {
  from: number;
  to: number;
  startMs: number;
  durationMs: number;
}

export function startRoll(from: number, to: number, nowMs: number): Roll {
  return { from, to, startMs: nowMs, durationMs: rollDurationMs(to - from) };
}

export function rollNow(roll: Roll, nowMs: number): number {
  return rollValue(roll.from, roll.to, nowMs - roll.startMs, roll.durationMs);
}

export function rollDone(roll: Roll, nowMs: number): boolean {
  return nowMs - roll.startMs >= roll.durationMs;
}

/**
 * 网址里的调试参数（无界面验收 / 截图用，正式玩法没有入口）：
 *   ?auto=1   → 让 AI 接管 0 号玩家
 *   ?speed=N  → 时间加速 N 倍（限制在 1～16）
 *   ?move=N   → 键盘移动的手感档位（0 经典 / 1 顺滑 / 2 顺滑＋对准；试玩对比用）
 */
export interface UrlOptions {
  auto: boolean;
  /** null = 没给或不是数字。 */
  speed: number | null;
  /** null = 没给或不是 0 / 1 / 2。 */
  move: number | null;
}

export const SPEED_MIN = 1;
export const SPEED_MAX = 16;

export function clampSpeed(value: number): number {
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, value));
}

export function parseUrlOptions(search: string): UrlOptions {
  const params = new URLSearchParams(search);
  const rawSpeed = params.get('speed');
  const speed = rawSpeed === null || rawSpeed.trim() === '' ? Number.NaN : Number(rawSpeed);
  const rawMove = params.get('move');
  return {
    move: rawMove === '0' || rawMove === '1' || rawMove === '2' ? Number(rawMove) : null,
    auto: params.get('auto') === '1',
    speed: Number.isFinite(speed) ? clampSpeed(speed) : null,
  };
}

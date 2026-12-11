/**
 * 连杀计数（纯逻辑）：连续击杀怪物时数字往上涨，隔太久没杀就清零。
 * 用来做“割草”的爽快感：屏幕左侧显示「连杀 x12」和一条倒计时。
 */
/** 两次击杀之间不到这么久才算连杀（毫秒）；倒计时条走完的那一刻就算断。 */
export const STREAK_WINDOW_MS = 4000;
/** 连杀到这个数才开始显示（只杀 1 只不算连杀）。 */
export const STREAK_MIN_SHOW = 2;
/** 到这些数时字变大变色，并响一声。 */
export const STREAK_LEVELS = [5, 10, 20] as const;

export interface KillStreak {
  count: number;
  /** 最近一次击杀的时间；还没杀过为 -Infinity。 */
  lastKillMs: number;
  /** 本局最高连杀。 */
  best: number;
}

export function createKillStreak(): KillStreak {
  return { count: 0, lastKillMs: -Infinity, best: 0 };
}

/** 记一次击杀（返回新状态，不改原来的）：窗口内 +1，超时了从 1 重新数。 */
export function addKill(streak: KillStreak, nowMs: number): KillStreak {
  const count = nowMs - streak.lastKillMs < STREAK_WINDOW_MS ? streak.count + 1 : 1;
  return { count, lastKillMs: nowMs, best: Math.max(streak.best, count) };
}

/** 连杀倒计时还剩多少（1 = 刚杀完，0 = 已断）。 */
export function streakRemaining(streak: KillStreak, nowMs: number): number {
  const left = 1 - (nowMs - streak.lastKillMs) / STREAK_WINDOW_MS;
  return Number.isFinite(left) ? Math.min(1, Math.max(0, left)) : 0;
}

/** 现在该不该显示连杀。 */
export function streakActive(streak: KillStreak, nowMs: number): boolean {
  return streak.count >= STREAK_MIN_SHOW && streakRemaining(streak, nowMs) > 0;
}

/** 连杀档次 0～3（越高字越大）。 */
export function streakLevel(count: number): number {
  let level = 0;
  for (const at of STREAK_LEVELS) if (count >= at) level++;
  return level;
}

/** 刚好踩到里程碑（5 / 10 / 20，之后每 10 个一次）。 */
export function isStreakMilestone(count: number): boolean {
  return (STREAK_LEVELS as readonly number[]).includes(count) || (count > 20 && count % 10 === 0);
}

export function streakText(count: number): string {
  return `连杀 x${Math.max(0, Math.round(count))}`;
}

export const ONE_HIT_TEXT = '一击必杀!';

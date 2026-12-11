/**
 * 连杀显示：屏幕左侧的「连杀 x12」和一条越走越短的倒计时；断了就收起。
 * 计数规则在 kill-streak.ts。
 */
import { replayAnimation, setStyle, setText } from './dom-util.ts';
import { addKill, createKillStreak, streakActive, streakLevel, streakRemaining, streakText, STREAK_LEVELS, type KillStreak } from './kill-streak.ts';

export const STREAK_PARTS = ['streak', 'streak-count', 'streak-bar'] as const;

export type StreakPartName = (typeof STREAK_PARTS)[number];

export interface StreakView {
  /** 记一次击杀并刷新显示；返回最新的连杀状态。 */
  kill(nowMs: number): KillStreak;
  /** 推进倒计时；还在显示返回 true。 */
  tick(nowMs: number): boolean;
  clear(): void;
}

export function createStreakView(part: (name: StreakPartName) => HTMLElement): StreakView {
  const box = part('streak');
  const count = part('streak-count');
  const bar = part('streak-bar');
  let streak = createKillStreak();

  const tick = (nowMs: number): boolean => {
    const active = streakActive(streak, nowMs);
    box.classList.toggle('on', active);
    if (active) setStyle(bar, 'transform', `scaleX(${Math.round(streakRemaining(streak, nowMs) * 100) / 100})`);
    return active;
  };

  return {
    kill(nowMs) {
      streak = addKill(streak, nowMs);
      if (streakActive(streak, nowMs)) {
        setText(count, streakText(streak.count));
        const level = streakLevel(streak.count);
        for (let i = 1; i <= STREAK_LEVELS.length; i++) box.classList.toggle(`lv-${i}`, i === level);
        replayAnimation(count, 'ka', 'kb');
      }
      tick(nowMs);
      return streak;
    },
    tick,
    clear() {
      streak = createKillStreak();
      box.classList.remove('on');
    },
  };
}

import { describe, expect, it } from 'vitest';
import {
  addKill, createKillStreak, isStreakMilestone, STREAK_WINDOW_MS, streakActive, streakLevel, streakRemaining, streakText,
} from '../kill-streak.ts';

describe('连杀计数', () => {
  it('窗口内连着杀就一直涨；只杀 1 只不显示', () => {
    let s = addKill(createKillStreak(), 1000);
    expect(s).toEqual({ count: 1, lastKillMs: 1000, best: 1 });
    expect(streakActive(s, 1000)).toBe(false);
    s = addKill(s, 2000);
    s = addKill(s, 2000 + STREAK_WINDOW_MS - 1);
    expect(s.count).toBe(3);
    expect(streakActive(s, 2000 + STREAK_WINDOW_MS - 1)).toBe(true);
    // 倒计时条刚好走完的那一刻再杀：已经断了，从 1 重新数
    expect(addKill(s, 2000 + STREAK_WINDOW_MS * 2 - 1).count).toBe(1);
  });
  it('隔太久：断了，从 1 重新数；最高连杀留着', () => {
    let s = createKillStreak();
    for (let i = 0; i < 6; i++) s = addKill(s, i * 500);
    expect(s.count).toBe(6);
    s = addKill(s, 2500 + STREAK_WINDOW_MS + 1);
    expect(s).toMatchObject({ count: 1, best: 6 });
  });
  it('倒计时：刚杀完是 1，过一半是 0.5，到点是 0 并收起', () => {
    let s = addKill(createKillStreak(), 0);
    s = addKill(s, 100);
    expect(streakRemaining(s, 100)).toBe(1);
    expect(streakRemaining(s, 100 + STREAK_WINDOW_MS / 2)).toBe(0.5);
    expect(streakActive(s, 100 + STREAK_WINDOW_MS - 1)).toBe(true);
    expect(streakRemaining(s, 100 + STREAK_WINDOW_MS)).toBe(0);
    expect(streakActive(s, 100 + STREAK_WINDOW_MS)).toBe(false);
    expect(streakRemaining(createKillStreak(), 0)).toBe(0);
  });
  it('addKill 不改原来的状态', () => {
    const a = addKill(createKillStreak(), 0);
    addKill(a, 10);
    expect(a.count).toBe(1);
  });
  it('档次和里程碑', () => {
    expect([1, 4, 5, 9, 10, 19, 20, 99].map(streakLevel)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect([4, 5, 10, 15, 20, 25, 30, 40].map(isStreakMilestone)).toEqual([false, true, true, false, true, false, true, true]);
    expect(streakText(12)).toBe('连杀 x12');
  });
});

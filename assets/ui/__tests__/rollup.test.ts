import { describe, expect, it } from 'vitest';
import { ROLL_MAX_MS, ROLL_MIN_MS, rollDone, rollDurationMs, rollNow, rollValue, startRoll } from '../rollup.ts';

describe('数字滚动', () => {
  it('开头是旧值，结尾（和之后）是新值', () => {
    expect(rollValue(300, 460, 0, 800)).toBe(300);
    expect(rollValue(300, 460, -50, 800)).toBe(300);
    expect(rollValue(300, 460, 800, 800)).toBe(460);
    expect(rollValue(300, 460, 99999, 800)).toBe(460);
  });
  it('中间单调上涨、都是整数、不会超过终点', () => {
    let prev = 300;
    for (let t = 0; t <= 800; t += 16) {
      const v = rollValue(300, 460, t, 800);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(460);
      prev = v;
    }
  });
  it('先快后慢：走到一半时间时已经涨了大半', () => {
    const half = rollValue(0, 1000, 400, 800);
    expect(half).toBe(875);
  });
  it('时长为 0 或坏数据：直接到终点', () => {
    expect(rollValue(300, 460, 0, 0)).toBe(460);
    expect(rollValue(300, 460, 10, Number.NaN)).toBe(460);
  });
  it('涨得越多滚得越久，有上下限', () => {
    expect(rollDurationMs(0)).toBe(ROLL_MIN_MS);
    expect(rollDurationMs(100)).toBe(800);
    expect(rollDurationMs(100000)).toBe(ROLL_MAX_MS);
    expect(rollDurationMs(Number.NaN)).toBe(ROLL_MIN_MS);
  });
  it('startRoll / rollNow / rollDone', () => {
    const roll = startRoll(300, 400, 1000);
    expect(roll).toEqual({ from: 300, to: 400, startMs: 1000, durationMs: 800 });
    expect(rollNow(roll, 1000)).toBe(300);
    expect(rollDone(roll, 1799)).toBe(false);
    expect(rollNow(roll, 1800)).toBe(400);
    expect(rollDone(roll, 1800)).toBe(true);
  });
});

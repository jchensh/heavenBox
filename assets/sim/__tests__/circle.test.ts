import { describe, expect, it } from 'vitest';
import { createCircle, stepCircle } from '../circle.ts';
import { CIRCLE_PHASES, INITIAL_CIRCLE_DAMAGE_PERCENT, MAP_RADIUS, TICKS_PER_SECOND } from '../config.ts';

/** 从头一步步走到第 second 秒，返回圈的状态。 */
function circleAt(second: number) {
  const c = createCircle();
  for (let tick = 1; tick <= second * TICKS_PER_SECOND; tick++) stepCircle(c, tick);
  return c;
}

describe('缩圈日程', () => {
  it('开局：整张地图都是安全区，120 秒后开始第一次缩', () => {
    const c = createCircle();
    expect(c.phase).toBe(0);
    expect(c.radius).toBe(MAP_RADIUS);
    expect(c.shrinking).toBe(false);
    expect(c.toRadius).toBeCloseTo(240);
    expect(c.ticksToNextChange).toBe(120 * TICKS_PER_SECOND);
    expect(c.damagePercentPerSecond).toBe(INITIAL_CIRCLE_DAMAGE_PERCENT);
  });

  it('关键时刻的半径', () => {
    expect(circleAt(119).radius).toBe(300);
    const mid1 = circleAt(135);
    expect(mid1.shrinking).toBe(true);
    expect(mid1.phase).toBe(1);
    expect(mid1.radius).toBeCloseTo(270);
    expect(mid1.ticksToNextChange).toBe(15 * TICKS_PER_SECOND);
    const after1 = circleAt(150);
    expect(after1.shrinking).toBe(false);
    expect(after1.radius).toBeCloseTo(240);
    expect(after1.fromRadius).toBeCloseTo(240);
    expect(after1.toRadius).toBeCloseTo(0.62 * 300);
    expect(after1.ticksToNextChange).toBe(90 * TICKS_PER_SECOND);
    expect(circleAt(300).radius).toBeCloseTo(186);
    expect(circleAt(400).radius).toBeCloseTo(135);
    expect(circleAt(520).radius).toBeCloseTo(90);
    expect(circleAt(640).radius).toBeCloseTo(54);
    expect(circleAt(760).radius).toBeCloseTo(24);
    expect(circleAt(855).radius).toBeCloseTo(12);
  });

  it('一共缩 7 次，最后缩到 0，伤害逐轮升高', () => {
    const c = createCircle();
    const starts: number[] = [];
    const ends: number[] = [];
    let lastRadius = c.radius;
    let lastDamage = c.damagePercentPerSecond;
    for (let tick = 1; tick <= 900 * TICKS_PER_SECOND; tick++) {
      const r = stepCircle(c, tick);
      if (r === 'shrink-start') starts.push(tick / TICKS_PER_SECOND);
      if (r === 'shrink-end') ends.push(tick / TICKS_PER_SECOND);
      // 半径只会变小，伤害只会变大。
      expect(c.radius).toBeLessThanOrEqual(lastRadius);
      expect(c.damagePercentPerSecond).toBeGreaterThanOrEqual(lastDamage);
      lastRadius = c.radius;
      lastDamage = c.damagePercentPerSecond;
    }
    expect(starts).toEqual([120, 240, 360, 480, 600, 720, 840]);
    expect(ends).toEqual([150, 270, 390, 510, 630, 750, 870]);
    expect(CIRCLE_PHASES.length).toBe(7);
    expect(c.phase).toBe(7);
    expect(c.radius).toBe(0);
    expect(c.toRadius).toBe(0);
    expect(c.shrinking).toBe(false);
    expect(c.ticksToNextChange).toBe(0);
    expect(c.damagePercentPerSecond).toBe(15);
  });

  it('只由步数决定：直接跳到某一步和一步步走到那里结果一样', () => {
    for (const second of [0.5, 130, 150, 275, 845, 880]) {
      const tick = second * TICKS_PER_SECOND;
      const stepped = createCircle();
      for (let t = 1; t <= tick; t++) stepCircle(stepped, t);
      const jumped = createCircle();
      stepCircle(jumped, tick);
      expect(jumped).toEqual(stepped);
    }
  });
});

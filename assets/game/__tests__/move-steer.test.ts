import { describe, expect, it } from 'vitest';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { angleDelta, createMoveSteer, SNAP_TURN_DEGREES, steerToward, stopMoveSteer, TURN_DEGREES_PER_SECOND } from '../move-steer.ts';

const DEG = Math.PI / 180;
const dir = (degrees: number) => ({ x: Math.sin(degrees * DEG), z: Math.cos(degrees * DEG) });
const heading = (move: { x: number; z: number }) => Math.atan2(move.x, move.z) / DEG;
const STEP = TURN_DEGREES_PER_SECOND / TICKS_PER_SECOND;

describe('转向过渡', () => {
  it('从站着起步：第一步就朝想走的方向，原样返回（W 是干净的 (0, 1)）', () => {
    const steer = createMoveSteer();
    expect(steerToward(steer, 0, 1)).toEqual({ x: 0, z: 1 });
    stopMoveSteer(steer);
    expect(steerToward(steer, -1, 0)).toEqual({ x: -1, z: 0 });
  });

  it('拐 45 度：每步转一小段，几步转到位，之后原样返回；速度不变', () => {
    const steer = createMoveSteer();
    steerToward(steer, 0, 1);
    const want = dir(45);
    const seen: number[] = [];
    let steps = 0;
    for (; steps < 20; steps += 1) {
      const move = steerToward(steer, want.x, want.z);
      expect(Math.hypot(move.x, move.z)).toBeCloseTo(1, 9);
      seen.push(heading(move));
      if (move.x === want.x && move.z === want.z) break;
    }
    // 一直朝目标那边转，没有回头。
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]!).toBeGreaterThan(seen[i - 1]!);
    expect(seen[0]!).toBeCloseTo(STEP, 6);
    expect(steps + 1).toBe(Math.ceil(45 / STEP));
    // 拐 45 度不超过 5 步（83 毫秒），拐 90 度不超过 9 步（150 毫秒）：再慢就“肉”了。
    expect(Math.ceil(45 / STEP)).toBeLessThanOrEqual(5);
    expect(Math.ceil(90 / STEP)).toBeLessThanOrEqual(9);
  });

  it('往左拐就往左转（走近路）', () => {
    const steer = createMoveSteer();
    steerToward(steer, 0, 1);
    const want = dir(-90);
    expect(heading(steerToward(steer, want.x, want.z))).toBeCloseTo(-STEP, 6);
    // 跨过正后方那条线也走近路：朝 170 度时想去 -170 度，只差 20 度。
    expect(angleDelta(170 * DEG, -170 * DEG) / DEG).toBeCloseTo(20, 6);
  });

  it('掉头和 135 度的急拐：不过渡，一步折过去', () => {
    for (const degrees of [135, 180, -135]) {
      const steer = createMoveSteer();
      steerToward(steer, 0, 1);
      const want = dir(degrees);
      expect(steerToward(steer, want.x, want.z)).toEqual(want);
    }
    expect(SNAP_TURN_DEGREES).toBeGreaterThan(90);
    expect(SNAP_TURN_DEGREES).toBeLessThanOrEqual(135);
  });

  it('这一步按了技能键（snap）：不过渡', () => {
    const steer = createMoveSteer();
    steerToward(steer, 0, 1);
    expect(steerToward(steer, -1, 0, true)).toEqual({ x: -1, z: 0 });
    // 之后从新方向接着算。
    expect(steerToward(steer, -1, 0)).toEqual({ x: -1, z: 0 });
  });

  it('长度不是 1 的输入（快到目的地时的减速）：长度原样保留', () => {
    const steer = createMoveSteer();
    steerToward(steer, 0, 0.5);
    const move = steerToward(steer, 0.5, 0);
    expect(Math.hypot(move.x, move.z)).toBeCloseTo(0.5, 9);
  });
});

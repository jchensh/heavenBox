/**
 * 主角放大以后，跟着他身高走的东西也要跟上（模型本身的放大和提亮在 hero-warrior.test.ts 里测）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createMatch } from '../../sim/match.ts';
import type { SimEvent } from '../../sim/types.ts';
import { toHudEvent } from '../hud-bridge.ts';
import { bodyScale, SELF_LOOK, setSelfLook, standsOut } from '../self-look.ts';

afterEach(() => setSelfLook(true));

describe('主角更显眼：身高跟着变的东西', () => {
  it('只有 0 号放大；关掉开关就和别人一样', () => {
    expect([bodyScale(0), bodyScale(1), bodyScale(7)]).toEqual([SELF_LOOK.scale, 1, 1]);
    expect([standsOut(0), standsOut(1)]).toEqual([true, false]);
    setSelfLook(false);
    expect([bodyScale(0), standsOut(0)]).toEqual([1, false]);
  });

  it('伤害数字从头顶冒出来：打在主角身上的按放大后的身高，打在别人身上的不变', () => {
    const state = createMatch({ seed: 7 });
    const heights: number[] = [];
    const project = ((_x: number, y: number) => (heights.push(y), { sx: 0.5, sy: 0.5, dist: 30, front: true, onScreen: true })) as never;
    const hit = (attackerId: number, targetId: number) =>
      toHudEvent({ type: 'attack', attackerKind: 'fighter', attackerId, targetKind: 'fighter', targetId, x: 0, z: 0, damage: 5, skill: false, crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0 } as unknown as SimEvent, state, 1, project, () => 0, () => 1);
    expect(hit(1, 0)).not.toBeNull();
    expect(hit(0, 1)).not.toBeNull();
    expect(heights).toEqual([1.8 * SELF_LOOK.scale, 1.8]);
  });
});

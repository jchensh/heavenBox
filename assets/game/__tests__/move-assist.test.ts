import { describe, expect, it } from 'vitest';
import type { MatchState } from '../../sim/types.ts';
import { ASSIST, assistMove, collectAssistTargets, createMoveAssist, type AssistTarget } from '../move-assist.ts';

const DEG = Math.PI / 180;
/** 离原点 distance 米、偏北 degrees 度（顺着 +X 方向偏）的一件散装备。 */
function lootAt(key: number, degrees: number, distance: number): AssistTarget {
  return { key, x: Math.sin(degrees * DEG) * distance, z: Math.cos(degrees * DEG) * distance, ...ASSIST.loot };
}
const heading = (move: { x: number; z: number }) => Math.atan2(move.x, move.z) / DEG;

describe('对准辅助：选谁、往哪走', () => {
  it('朝它那一边按（差 23 度以内）：直接朝它走，速度不变', () => {
    const assist = createMoveAssist();
    const move = assistMove(assist, 0, 1, 0, 0, [lootAt(7, 15, 6)]);
    expect(heading(move)).toBeCloseTo(15, 6);
    expect(Math.hypot(move.x, move.z)).toBeCloseTo(1, 9);
    expect(assist.key).toBe(7);
  });

  it('8 个方向之间没有死角：任何角度上的东西，按离它最近的那个方向就能对准', () => {
    const keys = [0, 45, 90, 135, 180, -135, -90, -45];
    for (let at = -180; at < 180; at += 2.5) {
      const nearest = keys.reduce((a, b) => (Math.abs(((b - at + 540) % 360) - 180) < Math.abs(((a - at + 540) % 360) - 180) ? b : a));
      const move = assistMove(createMoveAssist(), Math.sin(nearest * DEG), Math.cos(nearest * DEG), 0, 0, [lootAt(1, at, 5)]);
      expect(Math.abs(((heading(move) - at + 540) % 360) - 180)).toBeLessThan(1e-6);
    }
  });

  it('往别处按（差得多）：完全不插手，原样返回', () => {
    const assist = createMoveAssist();
    expect(assistMove(assist, 0, 1, 0, 0, [lootAt(7, 45, 6)])).toEqual({ x: 0, z: 1 });
    expect(assistMove(assist, 0, 1, 0, 0, [lootAt(7, 180, 6)])).toEqual({ x: 0, z: 1 });
    expect(assist.key).toBe(-1);
  });

  it('太远的不管；走到跟前就放手', () => {
    const assist = createMoveAssist();
    expect(assistMove(assist, 0, 1, 0, 0, [lootAt(7, 10, ASSIST.loot.reach + 0.5)])).toEqual({ x: 0, z: 1 });
    expect(assistMove(assist, 0, 1, 0, 0, [lootAt(7, 10, ASSIST.loot.stop - 0.1)])).toEqual({ x: 0, z: 1 });
    expect(heading(assistMove(assist, 0, 1, 0, 0, [lootAt(7, 10, ASSIST.loot.stop + 0.1)]))).toBeCloseTo(10, 6);
  });

  it('两个都合适：选夹角小的；已经在对准的那个有粘性，不会因为差一点点就换', () => {
    const assist = createMoveAssist();
    const a = lootAt(1, 12, 6), b = lootAt(2, -8, 6);
    expect(heading(assistMove(assist, 0, 1, 0, 0, [a, b]))).toBeCloseTo(-8, 6);
    expect(assist.key).toBe(2);
    // b 变成偏 13 度、a 还是 12 度：差 1 度，不换。
    const b2 = lootAt(2, -13, 6);
    expect(heading(assistMove(assist, 0, 1, 0, 0, [a, b2]))).toBeCloseTo(-13, 6);
    // 正对准的那个偏到 30 度（普通的 23 度门槛之外、粘性的 32 度以内）还跟着；再偏就放手。
    const solo = createMoveAssist();
    assistMove(solo, 0, 1, 0, 0, [lootAt(5, 10, 6)]);
    expect(heading(assistMove(solo, 0, 1, 0, 0, [lootAt(5, 30, 6)]))).toBeCloseTo(30, 6);
    expect(assistMove(solo, 0, 1, 0, 0, [lootAt(5, 40, 6)])).toEqual({ x: 0, z: 1 });
    expect(solo.key).toBe(-1);
  });

  it('一路走过去是一条直线，正好走到它跟前', () => {
    const assist = createMoveAssist();
    const target = lootAt(3, 20, 7);
    let x = 0, z = 0, steps = 0;
    for (; steps < 400; steps += 1) {
      const move = assistMove(assist, 0, 1, x, z, [target]);
      if (assist.key === -1) break;
      expect(heading(move)).toBeCloseTo(20, 4);
      x += move.x * 0.1;
      z += move.z * 0.1;
    }
    expect(Math.hypot(target.x - x, target.z - z)).toBeLessThanOrEqual(ASSIST.loot.stop);
    expect(steps).toBeGreaterThan(40);
  });
});

describe('对准辅助：附近有什么', () => {
  const state = {
    fighters: [
      { id: 0, alive: true, x: 0, z: 0 },
      { id: 1, alive: true, x: 0, z: 9 },
      { id: 2, alive: false, x: 3, z: 0 },
      { id: 3, alive: true, x: 0, z: 40 },
    ],
    loot: [
      { id: 0, alive: true, x: 5, z: 0 },
      { id: 1, alive: false, x: 4, z: 0 },
      { id: 2, alive: true, x: 30, z: 0 },
    ],
    bags: [
      { id: 0, alive: true, x: 0, z: -9 },
      { id: 1, alive: false, x: 0, z: -2 },
    ],
    monsters: [{ id: 0, alive: true, x: 1, z: 1 }],
  } as unknown as MatchState;

  it('只收附近活着的散装备、没空的遗物、别的活人；怪不算，自己不算', () => {
    const out: AssistTarget[] = [{ key: 99, x: 0, z: 0, reach: 1, stop: 0 }];
    expect(collectAssistTargets(state, 0, out)).toBe(out);
    expect(out.map((t) => t.key).sort((a, b) => a - b)).toEqual([0, 1e6, 2e6 + 1]);
    expect(out.find((t) => t.key === 2e6 + 1)).toMatchObject({ x: 0, z: 9, ...ASSIST.fighter });
  });

  it('自己死了：什么都不收', () => {
    const dead = { ...state, fighters: [{ id: 0, alive: false, x: 0, z: 0 }, ...state.fighters.slice(1)] } as unknown as MatchState;
    expect(collectAssistTargets(dead, 0, [])).toEqual([]);
  });
});

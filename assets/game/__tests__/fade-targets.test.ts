/**
 * 8 个保护名额的分配和淡入淡出（纯逻辑）：谁先谁后、停多久、换人之前先淡完、名额不够时谁让、镜头跳过去时不播过渡、帧率高低结果一样。
 */
import { describe, expect, it } from 'vitest';
import { FADE_SLOT_COUNT } from '../../materials/tree-fade-names.ts';
import { FADE_SHAPE } from '../fade-cut.ts';
import { FADE_HOLD_SECONDS, FADE_IN_SECONDS, FADE_OUT_SECONDS, FadeTargets, type FadeBody } from '../fade-targets.ts';

const body = (key: number, x = key, z = 0): FadeBody => ({ key, x, y: 0, z, height: 1.8, radius: 1 });
const HERO = body(0);
const DT = 1 / 60;

/** 推进 seconds 秒，每帧 dt 秒。 */
function run(t: FadeTargets, seconds: number, bodies: readonly FadeBody[], options: { dt?: number; primary?: FadeBody; where?: (key: number) => FadeBody | null } = {}): void {
  const dt = options.dt ?? DT;
  const frames = Math.round(seconds / dt);
  for (let i = 0; i < frames; i += 1) t.update(dt, false, options.primary ?? HERO, bodies, bodies.length, options.where ?? (() => null));
}
const strengthOf = (t: FadeTargets, key: number): number => t.slots[t.seatOf(key)]?.strength ?? 0;

describe('0 号名额', () => {
  it('永远是镜头跟着的那个人：第一帧就占上，一直被挡着时 0.12 秒淡入到底，之后不会淡出；写进去的是身体中点和脚底以上的离地线', () => {
    const t = new FadeTargets();
    t.update(DT, false, { ...HERO, x: 3, y: 2, z: 4 }, [], 0, () => null);
    expect(t.slots).toHaveLength(FADE_SLOT_COUNT);
    expect(t.slots[0]).toMatchObject({ key: 0, x: 3, y: 2.9, z: 4, radius: 1, floorY: 2 + FADE_SHAPE.floor });
    expect(t.slots[0]!.strength).toBeCloseTo(DT / FADE_IN_SECONDS, 9);
    run(t, FADE_IN_SECONDS, []);
    expect(t.slots[0]!.strength).toBe(1);
    run(t, 5, []);
    expect(t.slots[0]!.strength).toBe(1);
  });

  it('观战换了人：洞在新的人身上从 0 重新淡入，不会直接跳过去', () => {
    const t = new FadeTargets();
    run(t, 1, []);
    t.update(DT, false, body(5), [], 0, () => null);
    expect(t.slots[0]!.key).toBe(5);
    expect(t.slots[0]!.strength).toBeCloseTo(DT / FADE_IN_SECONDS, 9);
  });

  it('观战换了人：旧的洞不会一帧合上——挪到空着的名额里，从原来的进度马上开始淡出，0.35 秒淡完让出来', () => {
    const t = new FadeTargets();
    run(t, 1, [body(11)]);
    let before = 1;
    const steps = Math.ceil(FADE_OUT_SECONDS / DT);
    for (let i = 1; i <= steps + 1; i += 1) {
      t.update(DT, false, body(5), [body(11)], 1, () => null);
      const now = strengthOf(t, 0);
      expect(now, `第 ${i} 帧`).toBeCloseTo(Math.max(0, 1 - (i * DT) / FADE_OUT_SECONDS), 6);
      expect(before - now).toBeLessThanOrEqual(DT / FADE_OUT_SECONDS + 1e-9);
      before = now;
      // 本来就占着名额的不受影响。
      expect([t.slots[1]!.key, t.slots[1]!.strength]).toEqual([11, 1]);
    }
    expect(t.seatOf(0)).toBe(-1);
    // 旧的人自己又被挡住、还排得上名额：洞就一直开着，不淡出。
    run(t, 1, [], { primary: body(6) });
    t.update(DT, false, body(7), [body(6)], 1, () => null);
    expect(strengthOf(t, 6)).toBe(1);
    // 七个名额全占着时没地方挪：直接收掉，别人的洞不动。
    const full = new FadeTargets(), others = [21, 22, 23, 24, 25, 26, 27].map((k) => body(k));
    run(full, 1, others);
    full.update(DT, false, body(5), others, 7, () => null);
    expect(full.slots.slice(1).map((s) => [s.key, s.strength])).toEqual(others.map((b) => [b.key, 1]));
    // 镜头是跳过去的：不留旧洞。
    const jump = new FadeTargets();
    run(jump, 1, []);
    jump.update(DT, true, body(5), [], 0, () => null);
    expect(jump.slots.slice(1).every((s) => s.key === -1 && s.strength === 0)).toBe(true);
  });

  it('洞开到几成跟着“挡了多少”走：没挡住 = 不开；挡一半开一半；越挡越多按 0.12 秒的速度追；不挡了先停 0.25 秒再淡出，淡到还需要的程度为止', () => {
    const t = new FadeTargets();
    const step = (goal: number, frames = 1, snap = false) => {
      for (let i = 0; i < frames; i += 1) t.update(DT, snap, { ...HERO, goal }, [], 0, () => null);
      return t.slots[0]!.strength;
    };
    expect(step(0, 60)).toBe(0);
    expect(t.slots[0]!.key).toBe(HERO.key);
    expect(step(0.5)).toBeCloseTo(DT / FADE_IN_SECONDS, 9);
    expect(step(0.5, 60)).toBe(0.5);
    expect(step(1, 60)).toBe(1);
    // 露头一小会儿（0.2 秒）又被挡住：一直是 1，树不闪。
    for (let i = 0; i < 5; i += 1) {
      expect(step(0, 12)).toBe(1);
      expect(step(1)).toBe(1);
    }
    expect(step(0.4, Math.round(FADE_HOLD_SECONDS / DT))).toBeCloseTo(1, 6);
    expect(step(0.4)).toBeCloseTo(1 - DT / FADE_OUT_SECONDS, 6);
    expect(step(0.4, 60)).toBe(0.4);
    expect(step(0, 60)).toBe(0);
    // 镜头跳过去：直接到该有的程度。
    expect(step(0.7, 1, true)).toBe(0.7);
    expect(step(0, 1, true)).toBe(0);
  });
});

describe('其余 7 个名额', () => {
  it('按给的先后占号，占上以后不换号；洞跟着人走', () => {
    const t = new FadeTargets();
    run(t, 0.05, [body(11), body(12)]);
    expect([t.slots[1]!.key, t.slots[2]!.key, t.slots[3]!.key]).toEqual([11, 12, -1]);
    // 先后倒过来：号不变（不然洞会在两个人之间来回换参数）。
    run(t, 0.05, [body(12, 50), body(11, 60)]);
    expect([t.slots[1]!.key, t.slots[1]!.x, t.slots[2]!.key, t.slots[2]!.x]).toEqual([11, 60, 12, 50]);
  });

  it('时间：淡入 0.12 秒、不需要以后停 0.25 秒、再用 0.35 秒淡出；每秒 30 / 60 / 144 帧走到同一时刻的进度一样', () => {
    for (const fps of [30, 60, 144]) {
      const t = new FadeTargets();
      const dt = 1 / fps;
      const at = (seconds: number, bodies: readonly FadeBody[]) => {
        // 用整帧走到指定时刻附近，再补一小步对齐。
        const frames = Math.floor(seconds / dt + 1e-9);
        for (let i = 0; i < frames; i += 1) t.update(dt, false, HERO, bodies, bodies.length, () => null);
        t.update(seconds - frames * dt, false, HERO, bodies, bodies.length, () => null);
      };
      at(FADE_IN_SECONDS / 2, [body(7)]);
      expect(strengthOf(t, 7), `${fps} 帧`).toBeCloseTo(0.5, 6);
      at(FADE_IN_SECONDS / 2, [body(7)]);
      expect(strengthOf(t, 7)).toBeCloseTo(1, 6);
      at(FADE_HOLD_SECONDS, []);
      expect(strengthOf(t, 7)).toBeCloseTo(1, 6);
      at(FADE_OUT_SECONDS / 2, []);
      expect(strengthOf(t, 7)).toBeCloseTo(0.5, 6);
      at(FADE_OUT_SECONDS / 2, []);
      expect(t.seatOf(7)).toBe(-1);
    }
  });

  it('露头不到 0.25 秒又被挡住：进度一直是 1，树不闪', () => {
    const t = new FadeTargets();
    run(t, 0.5, [body(7)]);
    for (let i = 0; i < 5; i += 1) {
      run(t, 0.2, []);
      expect(strengthOf(t, 7)).toBe(1);
      run(t, 0.05, [body(7)]);
    }
  });

  it('正在淡出时洞还跟着那个人走；查不到他在哪（死透了、画面外不画了）就停在原地淡完', () => {
    const t = new FadeTargets();
    run(t, 0.5, [body(7, 1)]);
    run(t, 0.4, [], { where: (key) => (key === 7 ? body(7, 9) : null) });
    const seat = t.seatOf(7);
    expect(t.slots[seat]!.x).toBe(9);
    expect(t.slots[seat]!.strength).toBeLessThan(1);
    run(t, 0.05, [], { where: () => null });
    expect(t.slots[seat]!.x).toBe(9);
  });

  it('名额满了：排在前 7 的进得来，被挤掉的马上开始淡出（不再多停），淡到底才换人——中途没有哪个号的进度从非零直接换主', () => {
    const t = new FadeTargets();
    const old = [21, 22, 23, 24, 25, 26, 27].map((k) => body(k));
    run(t, 1, old);
    expect(t.slots.slice(1).map((s) => s.key)).toEqual([21, 22, 23, 24, 25, 26, 27]);
    // 来了一个更重要的 99：27 被挤到第 8。
    const next = [body(99), ...old];
    let before = t.slots.map((s) => ({ key: s.key, strength: s.strength }));
    let waited = 0;
    while (t.seatOf(99) < 0 && waited < 60) {
      t.update(DT, false, HERO, next, next.length, () => null);
      waited += 1;
      t.slots.forEach((slot, i) => {
        if (slot.key !== before[i]!.key && before[i]!.key !== -1) expect(before[i]!.strength).toBeLessThanOrEqual(DT / FADE_OUT_SECONDS + 1e-9);
      });
      before = t.slots.map((s) => ({ key: s.key, strength: s.strength }));
    }
    // 没有多停那 0.25 秒：0.35 秒左右就轮到 99。
    expect(waited * DT).toBeGreaterThan(FADE_OUT_SECONDS - 2 * DT);
    expect(waited * DT).toBeLessThan(FADE_OUT_SECONDS + 3 * DT);
    expect(t.seatOf(99)).toBe(7);
    expect(t.seatOf(27)).toBe(-1);
    // 前面六个一点没受影响。
    for (const k of [21, 22, 23, 24, 25, 26]) expect(strengthOf(t, k)).toBe(1);
  });

  it('镜头跳过去（开局 / 重开 / 展台）：旧的立刻全清，新的直接到位，不播过渡', () => {
    const t = new FadeTargets();
    run(t, 1, [body(31), body(32)]);
    t.update(DT, true, body(3), [body(41)], 1, () => null);
    expect(t.slots.map((s) => [s.key, s.strength])).toEqual([[3, 1], [41, 1], ...Array.from({ length: 6 }, () => [-1, 0])]);
    t.reset();
    expect(t.slots.every((s) => s.key === -1 && s.strength === 0)).toBe(true);
  });
});

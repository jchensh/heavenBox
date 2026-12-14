import { describe, expect, it } from 'vitest';
import { LOOT_KEYS } from '../../sim/config.ts';
import {
  createLatch, createMoveGoal, GOAL_STALL_TICKS, GOAL_STOP_RADIUS, goalMove, KEYS, latchKeys, type MoveGoal, screenMove, setMoveGoal, takeFighterInput,
} from '../player-input.ts';
import { CAMERA_FOV, createCameraRig, stepCamera } from '../royale-camera.ts';
import { createProjector } from '../screen-projection.ts';
import { FakeKeyboard } from './royale-harness.ts';

/** 真实的镜头姿势（跟着原点处的角色）下的投影：用来核对“按键方向 = 屏幕方向”。 */
function realProjector() {
  const rig = createCameraRig();
  stepCamera(rig, 0, 0, 0, 1 / 60, 0);
  return createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
}

function keys(...codes: string[]): FakeKeyboard {
  const keyboard = new FakeKeyboard();
  for (const code of codes) keyboard.down.add(code);
  return keyboard;
}

describe('W/A/S/D：相对屏幕的固定方向', () => {
  it('W 往 +Z（北）走，S 往 -Z 走；D 往 -X 走，A 往 +X 走', () => {
    expect(takeFighterInput(keys('KeyW'), createLatch())).toMatchObject({ moveX: 0, moveZ: 1 });
    expect(takeFighterInput(keys('KeyS'), createLatch())).toMatchObject({ moveX: 0, moveZ: -1 });
    expect(takeFighterInput(keys('KeyD'), createLatch())).toMatchObject({ moveX: -1, moveZ: 0 });
    expect(takeFighterInput(keys('KeyA'), createLatch())).toMatchObject({ moveX: 1, moveZ: 0 });
  });

  it('和画面对得上：按真实镜头投影，D 走出去的点在屏幕右边，A 在左边，W 在上面，S 在下面', () => {
    const project = realProjector();
    const centre = project(0, 0, 0);
    const after = (code: string) => {
      const input = takeFighterInput(keys(code), createLatch());
      return project(input.moveX * 3, 0, input.moveZ * 3);
    };
    expect(after('KeyD').sx).toBeGreaterThan(centre.sx + 0.05);
    expect(after('KeyA').sx).toBeLessThan(centre.sx - 0.05);
    expect(after('KeyW').sy).toBeLessThan(centre.sy - 0.05);
    expect(after('KeyS').sy).toBeGreaterThan(centre.sy + 0.05);
    // 左右走不改变屏幕高度，上下走不改变屏幕左右（镜头没有歪）。
    expect(after('KeyD').sy).toBeCloseTo(centre.sy, 6);
    expect(after('KeyW').sx).toBeCloseTo(centre.sx, 6);
  });

  it('斜着走不会更快（长度不超过 1）', () => {
    const move = screenMove(1, 1);
    expect(Math.hypot(move.x, move.z)).toBeCloseTo(1);
    expect(move.x).toBeLessThan(0);
    expect(move.z).toBeGreaterThan(0);
  });

  it('技能键按一下只生效一步；按住方向键每步都生效', () => {
    const keyboard = new FakeKeyboard();
    const latch = createLatch();
    keyboard.down.add('KeyW');
    keyboard.pressed.add('Space');
    keyboard.pressed.add('KeyQ');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    // 之后又过了一个没有新按键的画面帧，技能键仍然留在 latch 里。
    latchKeys(keyboard, latch);
    const first = takeFighterInput(keyboard, latch);
    expect(first).toEqual({ moveX: 0, moveZ: 1, dash: true, whirlwind: true, interact: false, lootChoice: 'none' });
    const second = takeFighterInput(keyboard, latch);
    expect(second.dash).toBe(false);
    expect(second.whirlwind).toBe(false);
    expect(second.moveZ).toBeCloseTo(1);
  });

  it('没有键盘（无界面）时输入为零', () => {
    expect(takeFighterInput(undefined, createLatch())).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
  });
});

describe('搜刮按键：F 拾取，1 替换，2 分解', () => {
  it('键位取自 config 的 LOOT_KEYS', () => {
    expect(KEYS.interact).toBe(LOOT_KEYS.interact.code);
    expect(KEYS.replace).toBe(LOOT_KEYS.replace.code);
    expect(KEYS.dismantle).toBe(LOOT_KEYS.dismantle.code);
    expect([KEYS.interact, KEYS.replace, KEYS.dismantle]).toEqual(['KeyF', 'Digit1', 'Digit2']);
    // 不和别的键冲突（R 仍然是再来一局）。
    expect(new Set(Object.values(KEYS)).size).toBe(Object.values(KEYS).length);
  });

  it('按一下只生效一个模拟步；隔了几个画面帧才到模拟步也不会丢', () => {
    const keyboard = new FakeKeyboard();
    const latch = createLatch();
    keyboard.pressed.add('KeyF');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    latchKeys(keyboard, latch);
    latchKeys(keyboard, latch);
    expect(takeFighterInput(keyboard, latch)).toMatchObject({ interact: true, lootChoice: 'none' });
    expect(takeFighterInput(keyboard, latch)).toMatchObject({ interact: false, lootChoice: 'none' });
    keyboard.pressed.add('Digit1');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    expect(takeFighterInput(keyboard, latch)).toMatchObject({ interact: false, lootChoice: 'replace' });
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('none');
    keyboard.pressed.add('Digit2');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('dismantle');
    // 按住不放不会连发（justPressed 只在按下那一帧为真）。
    keyboard.down.add('Digit2');
    latchKeys(keyboard, latch);
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('none');
  });

  it('两个模拟步之间先按 1 再按 2：以后按的为准', () => {
    const keyboard = new FakeKeyboard();
    const latch = createLatch();
    keyboard.pressed.add('Digit1');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    keyboard.pressed.add('Digit2');
    latchKeys(keyboard, latch);
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('dismantle');
  });

  it('按 F 会取消“朝指针走”的目的地（不然人接着走，把刚开的窗口关掉）；移动键照常给出方向', () => {
    const goal = goalAt(10, 0);
    const latch = createLatch();
    latch.interact = true;
    const input = takeFighterInput(new FakeKeyboard(), latch, goal, 0, 0);
    expect(input).toMatchObject({ moveX: 0, moveZ: 0, interact: true });
    expect(goal.active).toBe(false);
    // 按着 W 的同时按 F：方向照给（模拟层自己决定这一步不走、窗口先不“上膛”）。
    const held = createLatch();
    held.interact = true;
    expect(takeFighterInput(keys('KeyW'), held)).toMatchObject({ moveX: 0, moveZ: 1, interact: true });
    // 1 / 2 不影响目的地（走路时按到数字键不会停下）。
    const walking = goalAt(10, 0);
    const choice = createLatch();
    choice.lootChoice = 'replace';
    expect(takeFighterInput(new FakeKeyboard(), choice, walking, 0, 0).moveX).toBeCloseTo(1);
    expect(walking.active).toBe(true);
  });
});

/** 一个刚设定好的目的地。 */
function goalAt(x: number, z: number): MoveGoal {
  const goal = createMoveGoal();
  setMoveGoal(goal, x, z);
  return goal;
}

describe('朝指针走（目的地）', () => {
  it('朝目的地的方向走，远处是全速', () => {
    const goal = goalAt(10, 0);
    const move = goalMove(goal, 0, 0);
    expect(move.x).toBeCloseTo(1);
    expect(move.z).toBeCloseTo(0);
    expect(goal.active).toBe(true);
  });

  it('快到了会减速，到了就停下并关掉目的地', () => {
    const goal = goalAt(0.6, 0);
    const slow = goalMove(goal, 0, 0);
    expect(slow.x).toBeGreaterThan(0);
    expect(slow.x).toBeLessThan(1);
    const arrived = goalAt(GOAL_STOP_RADIUS * 0.5, 0);
    expect(goalMove(arrived, 0, 0)).toEqual({ x: 0, z: 0 });
    expect(arrived.active).toBe(false);
  });

  it('键盘优先：按了方向键就按键盘走，并取消目的地', () => {
    const goal = goalAt(10, 0);
    const input = takeFighterInput(keys('KeyW'), createLatch(), goal, 0, 0);
    expect(input).toMatchObject({ moveX: 0, moveZ: 1 });
    expect(goal.active).toBe(false);
  });

  it('没按键盘时朝目的地走；没有目的地就不动', () => {
    const goal = goalAt(0, -8);
    const input = takeFighterInput(new FakeKeyboard(), createLatch(), goal, 0, 0);
    expect(input.moveX).toBeCloseTo(0);
    expect(input.moveZ).toBeCloseTo(-1);
    expect(takeFighterInput(new FakeKeyboard(), createLatch(), createMoveGoal(), 3, 3)).toMatchObject({ moveX: 0, moveZ: 0 });
  });

  it('被挡住走不过去：约半秒没有靠近目的地就自动取消，不会一直顶着障碍跑', () => {
    const goal = goalAt(10, 0);
    // 人被树挡在原地（位置不变）：前 GOAL_STALL_TICKS 步还在尝试，之后停下。
    let steps = 0;
    while (goal.active && steps < 600) {
      const move = goalMove(goal, 0, 0);
      steps += 1;
      if (goal.active) expect(move.x).toBeCloseTo(1);
      else expect(move).toEqual({ x: 0, z: 0 });
    }
    expect(goal.active).toBe(false);
    expect(steps).toBe(GOAL_STALL_TICKS + 1);
    expect(GOAL_STALL_TICKS).toBeLessThanOrEqual(45);
    // 取消后不再给方向。
    expect(goalMove(goal, 0, 0)).toEqual({ x: 0, z: 0 });
  });

  it('被挤得来回晃（没有真的更近）也算卡住；正常走路、慢慢蹭过去都不算', () => {
    const jitter = goalAt(10, 0);
    for (let i = 0; i < GOAL_STALL_TICKS + 5 && jitter.active; i += 1) goalMove(jitter, i % 2 === 0 ? 0 : -0.05, 0);
    expect(jitter.active).toBe(false);
    // 正常走：每步靠近 8 厘米，走很久也不会被取消，直到真的走到。
    const walking = goalAt(10, 0);
    let x = 0;
    for (let i = 0; i < 400 && walking.active; i += 1) {
      goalMove(walking, x, 0);
      x += 0.08;
    }
    expect(walking.active).toBe(false);
    expect(Math.abs(10 - x)).toBeLessThan(GOAL_STOP_RADIUS + 0.2);
    // 沿着障碍慢慢蹭（每步只近 1 厘米）：有进展，不取消。
    const sliding = goalAt(10, 0);
    for (let i = 0; i < 200; i += 1) goalMove(sliding, i * 0.01, 0);
    expect(sliding.active).toBe(true);
  });

  it('按住左键时每帧都重新设定目的地：顶着障碍也不会被取消，松手后才开始计时', () => {
    const goal = goalAt(10, 0);
    for (let i = 0; i < GOAL_STALL_TICKS * 3; i += 1) {
      setMoveGoal(goal, 10, 0);
      goalMove(goal, 0, 0);
    }
    expect(goal.active).toBe(true);
    for (let i = 0; i < GOAL_STALL_TICKS; i += 1) goalMove(goal, 0, 0);
    expect(goal.active).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { MatchDriver } from '../match-driver.ts';
import { ASSIST, type AssistTarget } from '../move-assist.ts';
import { clampMoveFeel, createMoveControl, MOVE_FEEL_DEFAULT, MOVE_FEEL_NAMES, resetMoveControl } from '../move-feel.ts';
import { DIAGONAL_GRACE_TICKS } from '../move-keys.ts';
import { createLatch, latchKeys, takeFighterInput } from '../player-input.ts';
import { FakeKeyboard } from './royale-harness.ts';

const DEG = Math.PI / 180;
const heading = (input: { moveX: number; moveZ: number }) => Math.atan2(input.moveX, input.moveZ) / DEG;

/** 一副键盘 + 记按键的 latch + 手感：press 会过一个画面帧，step 取走一个模拟步的输入。 */
function rig(feel: 0 | 1 | 2, targets?: readonly AssistTarget[]) {
  const keyboard = new FakeKeyboard();
  const latch = createLatch();
  const control = createMoveControl(feel);
  return {
    keyboard, latch, control,
    press(code: string) {
      keyboard.down.add(code);
      keyboard.pressed.add(code);
      latchKeys(keyboard, latch, control);
      keyboard.pressed.clear();
    },
    release(code: string) {
      keyboard.down.delete(code);
    },
    step: (selfX = 0, selfZ = 0) => takeFighterInput(keyboard, latch, undefined, selfX, selfZ, undefined, control, targets),
  };
}

describe('手感档位', () => {
  it('三档，默认值在范围里；坏数据不认', () => {
    expect(MOVE_FEEL_NAMES).toHaveLength(3);
    expect(clampMoveFeel(MOVE_FEEL_DEFAULT)).toBe(MOVE_FEEL_DEFAULT);
    expect(clampMoveFeel(7)).toBe(2);
    expect(clampMoveFeel(-3)).toBe(0);
    expect(clampMoveFeel(Number.NaN)).toBeNull();
    expect(clampMoveFeel('1')).toBeNull();
  });

  it('对局驱动：收到 move-feel 命令就换档，新开一局也沿用；坏数据忽略', () => {
    const driver = new MatchDriver(() => 7);
    expect(driver.moveFeel).toBe(MOVE_FEEL_DEFAULT);
    driver.applyCommand({ type: 'br-command', kind: 'move-feel', value: 0 });
    expect(driver.moveFeel).toBe(0);
    driver.restart();
    expect(driver.moveFeel).toBe(0);
    driver.applyCommand({ type: 'br-command', kind: 'move-feel', value: Number.NaN });
    expect(driver.moveFeel).toBe(0);
    driver.applyCommand({ type: 'br-command', kind: 'move-feel', value: 1 });
    expect(driver.moveFeel).toBe(1);
  });
});

describe('经典档：和老办法一模一样', () => {
  it('相反的键互相抵消；换方向一步折过去；松键没有宽限', () => {
    const r = rig(0);
    r.press('KeyA');
    r.press('KeyD');
    expect(r.step()).toMatchObject({ moveX: 0, moveZ: 0 });
    r.release('KeyA');
    expect(r.step()).toMatchObject({ moveX: -1, moveZ: 0 });
    r.press('KeyW');
    expect(heading(r.step())).toBeCloseTo(-45, 6);
    r.release('KeyD');
    expect(r.step()).toMatchObject({ moveX: 0, moveZ: 1 });
  });
});

describe('顺滑档', () => {
  it('A 没松就按 D：立刻往右，不会顿住', () => {
    const r = rig(1);
    r.press('KeyA');
    expect(r.step()).toMatchObject({ moveX: 1, moveZ: 0 });
    r.press('KeyD');
    // 掉头不过渡。
    expect(r.step()).toMatchObject({ moveX: -1, moveZ: 0 });
  });

  it('直走改斜走：方向一步步转过去，中间每一步都是全速', () => {
    const r = rig(1);
    r.press('KeyW');
    expect(r.step()).toEqual({ moveX: 0, moveZ: 1, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    r.press('KeyD');
    const turning = [r.step(), r.step(), r.step()];
    // D 是世界 -X：角度一步比一步更偏负，最后停在 -45 度。
    expect(heading(turning[0]!)).toBeLessThan(0);
    expect(heading(turning[0]!)).toBeGreaterThan(-45);
    expect(heading(turning[1]!)).toBeLessThan(heading(turning[0]!));
    for (const t of turning) expect(Math.hypot(t.moveX, t.moveZ)).toBeCloseTo(1, 9);
    for (let i = 0; i < 6; i += 1) r.step();
    expect(heading(r.step())).toBeCloseTo(-45, 6);
  });

  it('斜走时两个键一前一后松开：停下前没有变成直走（脸不会歪，原地冲刺不会冲歪）', () => {
    const r = rig(1);
    r.press('KeyW');
    r.press('KeyD');
    for (let i = 0; i < 10; i += 1) r.step();
    r.release('KeyD');
    for (let i = 0; i < DIAGONAL_GRACE_TICKS; i += 1) expect(heading(r.step())).toBeCloseTo(-45, 6);
    r.release('KeyW');
    expect(r.step()).toMatchObject({ moveX: 0, moveZ: 0 });
  });

  it('换方向的同一步按了空格：冲刺方向和按键完全一致，不带过渡', () => {
    const r = rig(1);
    r.press('KeyW');
    r.step();
    r.release('KeyW');
    r.press('KeyD');
    r.press('Space');
    expect(r.step()).toMatchObject({ moveX: -1, moveZ: 0, dash: true });
  });

  it('停下再起步：不过渡；开新局清掉记忆', () => {
    const r = rig(1);
    r.press('KeyW');
    r.step();
    r.release('KeyW');
    expect(r.step()).toMatchObject({ moveX: 0, moveZ: 0 });
    r.press('KeyD');
    expect(r.step()).toMatchObject({ moveX: -1, moveZ: 0 });
    resetMoveControl(r.control);
    expect(r.control.steer.moving).toBe(false);
    expect(r.control.keys.serial).toBe(0);
  });

  it('不对准：有东西在旁边也照按键走', () => {
    const r = rig(1, [{ key: 1, x: 1, z: 5, ...ASSIST.loot }]);
    r.press('KeyW');
    expect(r.step()).toMatchObject({ moveX: 0, moveZ: 1 });
  });
});

describe('顺滑＋对准档', () => {
  it('按 W，东西在偏一点的前方：朝它走；松键后忘掉它', () => {
    const target: AssistTarget = { key: 1, x: 1.5, z: 5, ...ASSIST.loot };
    const r = rig(2, [target]);
    r.press('KeyW');
    expect(heading(r.step())).toBeCloseTo(Math.atan2(1.5, 5) / DEG, 6);
    expect(r.control.assist.key).toBe(1);
    r.release('KeyW');
    r.step();
    expect(r.control.assist.key).toBe(-1);
  });

  it('冲刺跟着对准走（制作人 2026-12-28 定）：按着 W 按空格，朝正对准的目标冲，不是朝正上方', () => {
    // 偏 20 度、6 米处有一个玩家。
    const target: AssistTarget = { key: 2e6 + 1, x: Math.sin(20 * DEG) * 6, z: Math.cos(20 * DEG) * 6, ...ASSIST.fighter };
    const r = rig(2, [target]);
    r.press('KeyW');
    r.step();
    r.press('Space');
    const dash = r.step();
    expect(dash.dash).toBe(true);
    expect(heading(dash)).toBeCloseTo(20, 6);
    // 站着不动，方向键和空格同一步按下：同样朝目标冲。
    const still = rig(2, [target]);
    still.press('KeyW');
    still.press('Space');
    expect(heading(still.step())).toBeCloseTo(20, 6);
    // 同样的局面，顺滑档（不对准）朝正上方冲。
    const plain = rig(1, [target]);
    plain.press('KeyW');
    plain.press('Space');
    expect(plain.step()).toMatchObject({ moveX: 0, moveZ: 1, dash: true });
  });

  it('按技能键的那一步不做转向过渡：刚换方向就按空格，直接朝新方向上对准的目标冲', () => {
    // 目标在屏幕右边偏一点（D = 世界 -X）。
    const target: AssistTarget = { key: 2e6 + 1, x: -6, z: 1, ...ASSIST.fighter };
    const r = rig(2, [target]);
    r.press('KeyW');
    r.step();
    r.release('KeyW');
    r.press('KeyD');
    r.press('Space');
    expect(heading(r.step())).toBeCloseTo(Math.atan2(-6, 1) / DEG, 6);
  });

  it('没有东西：和顺滑档一样', () => {
    const r = rig(2, []);
    r.press('KeyW');
    expect(r.step()).toMatchObject({ moveX: 0, moveZ: 1 });
  });
});

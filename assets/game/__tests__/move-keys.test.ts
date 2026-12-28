import { describe, expect, it } from 'vitest';
import { createMoveKeys, DIAGONAL_GRACE_TICKS, latchMoveKeys, latestAxes, resetMoveKeys, settleAxes } from '../move-keys.ts';
import { FakeKeyboard } from './royale-harness.ts';

/** 按下一个键，并过一个画面帧（justPressed 只在按下那一帧为真）。 */
function press(keyboard: FakeKeyboard, keys: ReturnType<typeof createMoveKeys>, code: string): void {
  keyboard.down.add(code);
  keyboard.pressed.add(code);
  latchMoveKeys(keyboard, keys);
  keyboard.pressed.clear();
}

describe('方向键：相反的键后按的算数', () => {
  it('只按一个键：就是那个方向', () => {
    const keyboard = new FakeKeyboard();
    const keys = createMoveKeys();
    press(keyboard, keys, 'KeyD');
    expect(latestAxes(keyboard, keys)).toEqual({ horizontal: 1, vertical: 0 });
    press(keyboard, keys, 'KeyW');
    expect(latestAxes(keyboard, keys)).toEqual({ horizontal: 1, vertical: 1 });
  });

  it('A 还没松就按了 D：往右走，不会站住；松开 D 又回到往左', () => {
    const keyboard = new FakeKeyboard();
    const keys = createMoveKeys();
    press(keyboard, keys, 'KeyA');
    press(keyboard, keys, 'KeyD');
    expect(latestAxes(keyboard, keys).horizontal).toBe(1);
    keyboard.down.delete('KeyD');
    expect(latestAxes(keyboard, keys).horizontal).toBe(-1);
    // 反过来再按一次 A（A 一直按着，D 重新按下又松开，再按 A 之外的键不影响）。
    press(keyboard, keys, 'KeyD');
    keyboard.down.delete('KeyA');
    press(keyboard, keys, 'KeyA');
    expect(latestAxes(keyboard, keys).horizontal).toBe(-1);
  });

  it('上下同理；分不出先后（没见过按下那一下）才互相抵消', () => {
    const keyboard = new FakeKeyboard();
    const keys = createMoveKeys();
    press(keyboard, keys, 'KeyS');
    press(keyboard, keys, 'KeyW');
    expect(latestAxes(keyboard, keys).vertical).toBe(1);
    const blind = new FakeKeyboard();
    blind.down.add('KeyA');
    blind.down.add('KeyD');
    expect(latestAxes(blind, createMoveKeys())).toEqual({ horizontal: 0, vertical: 0 });
  });

  it('开新局后忘掉先后', () => {
    const keyboard = new FakeKeyboard();
    const keys = createMoveKeys();
    press(keyboard, keys, 'KeyA');
    press(keyboard, keys, 'KeyD');
    resetMoveKeys(keys);
    expect(latestAxes(keyboard, keys).horizontal).toBe(0);
  });
});

describe('斜走松键的宽限', () => {
  it('斜着走，先松一个、宽限内又松另一个：一直是斜向，然后直接停，中间没有变成直走', () => {
    const keys = createMoveKeys();
    expect(settleAxes(keys, 1, 1)).toEqual({ horizontal: 1, vertical: 1 });
    for (let i = 0; i < DIAGONAL_GRACE_TICKS; i += 1) expect(settleAxes(keys, 0, 1)).toEqual({ horizontal: 1, vertical: 1 });
    expect(settleAxes(keys, 0, 0)).toEqual({ horizontal: 0, vertical: 0 });
  });

  it('宽限过了另一个键还按着：改成直走（真想拐弯只晚 50 毫秒）', () => {
    const keys = createMoveKeys();
    settleAxes(keys, -1, 1);
    for (let i = 0; i < DIAGONAL_GRACE_TICKS; i += 1) settleAxes(keys, -1, 0);
    expect(settleAxes(keys, -1, 0)).toEqual({ horizontal: -1, vertical: 0 });
    expect(DIAGONAL_GRACE_TICKS).toBeLessThanOrEqual(4);
  });

  it('只管“斜走少了一个键”：直走改方向、斜走换成另一个斜向、加键都立刻生效', () => {
    const keys = createMoveKeys();
    settleAxes(keys, 0, 1);
    expect(settleAxes(keys, 1, 0)).toEqual({ horizontal: 1, vertical: 0 });
    expect(settleAxes(keys, 1, 1)).toEqual({ horizontal: 1, vertical: 1 });
    expect(settleAxes(keys, -1, 1)).toEqual({ horizontal: -1, vertical: 1 });
    expect(settleAxes(keys, -1, -1)).toEqual({ horizontal: -1, vertical: -1 });
    // 少了一个、另一个还换了方向：不是“松键”，立刻生效。
    expect(settleAxes(keys, 1, 0)).toEqual({ horizontal: 1, vertical: 0 });
  });

  it('宽限中把松掉的键又按回去：还是斜走，宽限重新计', () => {
    const keys = createMoveKeys();
    settleAxes(keys, 1, 1);
    settleAxes(keys, 1, 0);
    settleAxes(keys, 1, 1);
    for (let i = 0; i < DIAGONAL_GRACE_TICKS; i += 1) expect(settleAxes(keys, 1, 0)).toEqual({ horizontal: 1, vertical: 1 });
    expect(settleAxes(keys, 1, 0)).toEqual({ horizontal: 1, vertical: 0 });
  });

  it('这一步按了技能键：不宽限', () => {
    const keys = createMoveKeys();
    settleAxes(keys, 1, 1);
    expect(settleAxes(keys, 0, 1, true)).toEqual({ horizontal: 0, vertical: 1 });
  });
});

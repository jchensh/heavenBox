/**
 * 方向键 → “这一步想往哪边走”（纯函数，可单测）。只管键盘的四个方向键，比老办法（player-input.ts 的 readAxes）多两条：
 *  1. 左右（或上下）同时按着：后按的那个算数。老办法是互相抵消、人站住——
 *     从 A 换到 D 时两个键总会同时按着几十毫秒，人就会原地顿一下。
 *  2. 斜着走时两个键不可能在同一瞬间松开：先松的那个松开以后，再照原来的斜向走 DIAGONAL_GRACE_TICKS 步；
 *     这期间另一个键也松了就直接停下（脸还朝着斜向），没松才真的改成直走。
 *     老办法是最后那一两步变成直走，人停下时脸会歪 45 度，接着原地按空格就冲歪了。
 * 只在“顺滑”手感下用（见 move-feel.ts）；“经典”手感走老办法，一个字节都不变。
 */
import type { KeyReader } from './player-input.ts';

/** 四个方向键。player-input.ts 的 KEYS 引用它，键位只写在这一处。 */
export const MOVE_KEY_CODES = { forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD' } as const;

type MoveKeyName = keyof typeof MOVE_KEY_CODES;
const NAMES: readonly MoveKeyName[] = ['forward', 'back', 'left', 'right'];

/**
 * 斜走松键的宽限：3 步 = 50 毫秒。人“同时”松开两个手指，前后一般差 10～40 毫秒。
 * 代价：真想从斜走改成直走时，晚这么久才开始转（转向本身还有过渡，感觉不出来）。
 */
export const DIAGONAL_GRACE_TICKS = 3;

export interface Axes {
  /** 屏幕右正左负。 */
  horizontal: number;
  /** 屏幕上正下负。 */
  vertical: number;
}

export interface MoveKeys {
  /** 每见到一次“按下”加 1。 */
  serial: number;
  /** 每个方向键最近一次按下时的 serial（0 = 还没见过它按下）。 */
  pressedAt: Record<MoveKeyName, number>;
  /** 上一个模拟步算数的方向（宽限用）。 */
  horizontal: number;
  vertical: number;
  /** 已经宽限了几步。 */
  grace: number;
}

export function createMoveKeys(): MoveKeys {
  return { serial: 0, pressedAt: { forward: 0, back: 0, left: 0, right: 0 }, horizontal: 0, vertical: 0, grace: 0 };
}

/** 开新局：忘掉上一局按过什么。 */
export function resetMoveKeys(keys: MoveKeys): void {
  Object.assign(keys, createMoveKeys());
}

/** 每个画面帧调用：记下这一帧新按下的方向键（谁后按的）。 */
export function latchMoveKeys(keyboard: KeyReader, keys: MoveKeys): void {
  for (const name of NAMES) {
    if (!keyboard.justPressedCode(MOVE_KEY_CODES[name])) continue;
    keys.serial += 1;
    keys.pressedAt[name] = keys.serial;
  }
}

/** 一对相反的键：只按一个就是它；两个都按着，后按的算数（分不出先后才抵消）。 */
function pick(keyboard: KeyReader, keys: MoveKeys, plus: MoveKeyName, minus: MoveKeyName): number {
  const p = keyboard.downCode(MOVE_KEY_CODES[plus]);
  const m = keyboard.downCode(MOVE_KEY_CODES[minus]);
  if (p && m) {
    const a = keys.pressedAt[plus], b = keys.pressedAt[minus];
    return a === b ? 0 : a > b ? 1 : -1;
  }
  return p ? 1 : m ? -1 : 0;
}

/** 当前按住的方向，相反的键后按的算数。 */
export function latestAxes(keyboard: KeyReader, keys: MoveKeys): Axes {
  return { horizontal: pick(keyboard, keys, 'right', 'left'), vertical: pick(keyboard, keys, 'forward', 'back') };
}

/**
 * 每个模拟步调用：加上“斜走松键”的宽限，返回这一步真正算数的方向。
 * urgent = 这一步按了技能键：不宽限，立刻按手上真按着的键算（冲刺不能带着已经松掉的那个键）。
 */
export function settleAxes(keys: MoveKeys, horizontal: number, vertical: number, urgent = false): Axes {
  const wasDiagonal = keys.horizontal !== 0 && keys.vertical !== 0;
  const droppedOne = (horizontal === keys.horizontal && vertical === 0) || (vertical === keys.vertical && horizontal === 0);
  if (!urgent && wasDiagonal && droppedOne && keys.grace < DIAGONAL_GRACE_TICKS) {
    keys.grace += 1;
    return { horizontal: keys.horizontal, vertical: keys.vertical };
  }
  keys.grace = 0;
  keys.horizontal = horizontal;
  keys.vertical = vertical;
  return { horizontal, vertical };
}

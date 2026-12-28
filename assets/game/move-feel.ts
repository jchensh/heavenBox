/**
 * 键盘移动的“手感”档位（试玩对比用，制作人定了以后只留一档）：
 *   0 经典       —— 老办法：8 个方向，换方向一步折过去，相反的键互相抵消。
 *   1 顺滑       —— 相反的键后按的算数、斜走松键有宽限（move-keys.ts），换方向有一小段过渡（move-steer.ts）。
 *   2 顺滑＋对准 —— 在 1 的基础上，朝散装备 / 遗物 / 别的玩家那一边按时自动对准它走直线（move-assist.ts）。
 * 换档：网址加 ?move=0 / 1 / 2（HUD 发 'move-feel' 命令，对局驱动记住，跨局保留）。鼠标按住走不受影响。
 */
import { createMoveAssist, type MoveAssist } from './move-assist.ts';
import { createMoveKeys, resetMoveKeys, type MoveKeys } from './move-keys.ts';
import { createMoveSteer, stopMoveSteer, type MoveSteer } from './move-steer.ts';

export type MoveFeel = 0 | 1 | 2;

export const MOVE_FEEL_NAMES = ['经典', '顺滑', '顺滑＋对准'] as const;
/** 这个分支上默认用最全的一档，方便制作人直接试；想对比就加 ?move=0。 */
export const MOVE_FEEL_DEFAULT: MoveFeel = 2;

/** 取整并限制在 0～2；不是有效数字返回 null（忽略这条命令）。 */
export function clampMoveFeel(value: unknown): MoveFeel | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(2, Math.max(0, Math.round(value))) as MoveFeel;
}

/** 键盘移动要记的全部东西：现在是哪一档，加上三块逻辑各自的记忆。 */
export interface MoveControl {
  feel: MoveFeel;
  keys: MoveKeys;
  steer: MoveSteer;
  assist: MoveAssist;
}

export function createMoveControl(feel: MoveFeel = MOVE_FEEL_DEFAULT): MoveControl {
  return { feel, keys: createMoveKeys(), steer: createMoveSteer(), assist: createMoveAssist() };
}

/** 开新局：记忆清零，档位不变。 */
export function resetMoveControl(control: MoveControl): void {
  resetMoveKeys(control.keys);
  stopMoveSteer(control.steer);
  control.assist.key = -1;
}

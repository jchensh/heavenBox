/**
 * 键盘 / 鼠标 → 模拟输入的换算（纯函数，可单测）。
 *  - W/A/S/D 是相对屏幕的：镜头角度固定，所以 W 永远往屏幕上方（北，+Z）走，D 永远往屏幕右边走；
 *  - 按住鼠标左键 = 朝指针指着的地面走（暗黑式）；松开后会走到最后指的那一点再停；键盘一按就以键盘为准；
 *    松开后如果被树、石头、地图边缘挡住走不过去（约半秒没有靠近目的地），就自动停下，不会一直顶着障碍原地跑；
 *  - 技能键（空格 / Q；有职业时是本职业的空格，和 Q 或大招）是“按下那一下”，画面帧和模拟步不是一一对应的，所以先记在 latch 里，等下一个模拟步取走；
 *    有职业的人手快时，冲刺 / 前摇 / 掠风斩里按的键先在 latch 里留一会儿（最多 KEY_HOLD_TICKS 步，见 keyWait），能用了再交；规则层自己不排队；
 *    对比窗口开着时也留一小会儿（最多 WINDOW_KEY_HOLD_TICKS 步），等方向键来关窗：“方向 + 空格直接冲走”不用两个键卡在同一步；
 *  - 搜刮的三个键（键位取自 config 的 LOOT_KEYS）也是“按下那一下”：F = 拾取，1 = 替换，2 = 分解。
 *    按 F 的那一步会取消“朝指针走”的目的地（否则之前点地板留下的目的地会让人接着走，把刚开的窗口关掉）。
 *    按 F 时左键还按着（按住走过去、不松手就按 F）：根插件 royale.pack.ts 会让这一次“按住”不再设目的地，
 *    直到松开左键——松开后再点地面才算走开。否则下一帧目的地又被设上，窗口一闪就关。
 *    窗口没有“关闭”键：有新的移动输入就关（规则在模拟层）。
 *  - 键盘移动的手感分三档（move-feel.ts）：传了 control 且不是“经典”档时，方向键先过 move-keys（后按的算数、斜走松键宽限），
 *    再过 move-assist（对准附近的东西，只有第 2 档）和 move-steer（换方向有一小段过渡）。不传 control 就是老办法。
 */
import { LOOT_KEYS } from '../sim/config.ts';
import { isCastBusy } from '../sim/index.ts';
import type { Fighter, FighterInput, LootChoice } from '../sim/types.ts';
import { assistMove, type AssistTarget } from './move-assist.ts';
import type { MoveControl } from './move-feel.ts';
import { latchMoveKeys, latestAxes, MOVE_KEY_CODES, settleAxes } from './move-keys.ts';
import { steerToward, stopMoveSteer } from './move-steer.ts';
import { SCREEN_RIGHT, SCREEN_UP } from './royale-camera.ts';

/** 输入快照里键盘的那两个方法（引擎的 InputSnapshot.keyboard 满足它，测试里用假键盘）。 */
export interface KeyReader {
  downCode(code: string): boolean;
  justPressedCode(code: string): boolean;
}

export const KEYS = {
  ...MOVE_KEY_CODES,
  dash: 'Space',
  whirlwind: 'KeyQ',
  restart: 'KeyR',
  interact: LOOT_KEYS.interact.code,
  replace: LOOT_KEYS.replace.code,
  dismantle: LOOT_KEYS.dismantle.code,
} as const;

/** 还没被模拟步取走的“按了一下”。 */
export interface InputLatch {
  dash: boolean;
  whirlwind: boolean;
  /** 空格 / Q 已经留了几步（手快时先留着，见 keyWait）；又按一下就从 0 重新数。 */
  dashHeld: number;
  whirlwindHeld: number;
  restart: boolean;
  /** 按了 F（拾取）。 */
  interact: boolean;
  /** 按了 1（替换）/ 2（分解）；同一帧两个都按，以后按到的为准。 */
  lootChoice: LootChoice;
}

export function createLatch(): InputLatch {
  return { dash: false, whirlwind: false, dashHeld: 0, whirlwindHeld: 0, restart: false, interact: false, lootChoice: 'none' };
}

/** 记着的按键全部作废（选职业时按的、上一局留着的，都不能带到新的一局）。 */
export function clearLatch(latch: InputLatch): void {
  Object.assign(latch, createLatch());
}

/** 每个画面帧调用：把这一帧新按下的键记进 latch（传了 control 就顺便记下方向键谁后按的）。 */
export function latchKeys(keyboard: KeyReader, latch: InputLatch, control?: MoveControl): void {
  if (control !== undefined) latchMoveKeys(keyboard, control.keys);
  if (keyboard.justPressedCode(KEYS.dash)) {
    latch.dash = true;
    latch.dashHeld = 0;
  }
  if (keyboard.justPressedCode(KEYS.whirlwind)) {
    latch.whirlwind = true;
    latch.whirlwindHeld = 0;
  }
  if (keyboard.justPressedCode(KEYS.restart)) latch.restart = true;
  if (keyboard.justPressedCode(KEYS.interact)) latch.interact = true;
  if (keyboard.justPressedCode(KEYS.replace)) latch.lootChoice = 'replace';
  if (keyboard.justPressedCode(KEYS.dismantle)) latch.lootChoice = 'dismantle';
}

/** 当前按住的方向：horizontal 屏幕右正左负，vertical 屏幕上正下负。 */
export function readAxes(keyboard: KeyReader): { horizontal: number; vertical: number } {
  return {
    horizontal: (keyboard.downCode(KEYS.right) ? 1 : 0) - (keyboard.downCode(KEYS.left) ? 1 : 0),
    vertical: (keyboard.downCode(KEYS.forward) ? 1 : 0) - (keyboard.downCode(KEYS.back) ? 1 : 0),
  };
}

/**
 * 屏幕方向 → 世界坐标系下的移动方向（斜着走也不会更快）。
 * 镜头固定看向 +Z：W 得到 (0, +1)；屏幕右边是世界 -X，所以 D 得到 (-1, 0)。
 */
export function screenMove(horizontal: number, vertical: number): { x: number; z: number } {
  let x = SCREEN_RIGHT.x * horizontal + SCREEN_UP.x * vertical;
  let z = SCREEN_RIGHT.z * horizontal + SCREEN_UP.z * vertical;
  const length = Math.hypot(x, z);
  if (length > 1) {
    x /= length;
    z /= length;
  }
  // “+ 0” 把 -0 变成 0（方向乘出来的 -0 进了模拟 / 序列化会很难看）。
  return { x: x + 0, z: z + 0 };
}

/** “朝指针走”的目的地（世界坐标）。active = 还没走到。 */
export interface MoveGoal {
  active: boolean;
  x: number;
  z: number;
  /** 设定目的地以来离它最近到过多少米（判断“卡住”用）。 */
  best: number;
  /** 已经连续多少个模拟步没有比 best 更近。 */
  stalledTicks: number;
}

export function createMoveGoal(): MoveGoal {
  return { active: false, x: 0, z: 0, best: Infinity, stalledTicks: 0 };
}

/** 设定（或更新）目的地，并把“卡住”的计数清零。按住左键时每个画面帧都会调用，所以按住期间不会被判定卡住。 */
export function setMoveGoal(goal: MoveGoal, x: number, z: number): void {
  goal.active = true;
  goal.x = x;
  goal.z = z;
  goal.best = Infinity;
  goal.stalledTicks = 0;
}

/** 取消“朝指针走”。 */
export function clearMoveGoal(goal: MoveGoal): void {
  goal.active = false;
  goal.best = Infinity;
  goal.stalledTicks = 0;
}

/** 离目的地这么近就算到了。 */
export const GOAL_STOP_RADIUS = 0.35;
/** 离目的地这么近开始减速（避免在终点来回抖）。 */
export const GOAL_SLOW_RADIUS = 1.2;

/** 连续这么多个模拟步（约半秒）没有更靠近目的地，就算被挡住了，取消目的地。 */
export const GOAL_STALL_TICKS = 30;
/** 比之前最近的距离至少再近这么多米才算“有进展”（正常走路每步至少前进一两厘米）。 */
const GOAL_PROGRESS_EPSILON = 0.002;

/**
 * 从 (selfX, selfZ) 朝目的地走的方向；到了就把 goal 关掉并返回 (0, 0)。每个模拟步调用一次。
 * 目的地在树 / 石头里、地图外，或者路被挡死时永远走不到：连续 GOAL_STALL_TICKS 步没有靠近就同样关掉。
 */
export function goalMove(goal: MoveGoal, selfX: number, selfZ: number): { x: number; z: number } {
  if (!goal.active) return { x: 0, z: 0 };
  const dx = goal.x - selfX, dz = goal.z - selfZ;
  const distance = Math.hypot(dx, dz);
  if (distance <= GOAL_STOP_RADIUS) {
    clearMoveGoal(goal);
    return { x: 0, z: 0 };
  }
  if (distance < goal.best - GOAL_PROGRESS_EPSILON) {
    goal.best = distance;
    goal.stalledTicks = 0;
  } else {
    goal.stalledTicks += 1;
    if (goal.stalledTicks >= GOAL_STALL_TICKS) {
      clearMoveGoal(goal);
      return { x: 0, z: 0 };
    }
  }
  const k = Math.min(1, distance / GOAL_SLOW_RADIUS) / distance;
  return { x: dx * k, z: dz * k };
}

/** 手快时一个键最多留这么多个模拟步（0.3 秒），过期作废：再久就不像“刚按的那一下”了。 */
export const KEY_HOLD_TICKS = 18;
/** 对比窗口开着时只留这么多步（0.1 秒）：只为了凑齐“方向 + 空格”，两根手指差不了多少；留久了，过一会儿才走开的人会莫名其妙冲出去。 */
export const WINDOW_KEY_HOLD_TICKS = 6;

/** 这一步哪些键交上去会被规则层直接忽略、但马上就能用（那就先留着）。 */
export interface KeyWait {
  /** 空格：正在冲刺、前摇或掠风斩里滑着。 */
  readonly dash: boolean;
  /**
   * Q：正在冲刺。前摇和掠风斩里不留：战意满时连点两下 Q，大招放完会自己再跟一个普通 Q，白白用掉冷却。
   */
  readonly whirlwind: boolean;
  /** 这一步交空格就会冲出去。规则先冲刺、后看 Q，所以同一步的 Q 也会被忽略，要一起留着（连按“空格 空格 Q”时会碰到）。对比窗口开着时说的是关窗那一步能不能冲。 */
  readonly dashStarts: boolean;
  /**
   * 对比窗口：'none' = 没开着；'armed' = 开着，这一步给方向就会关（关了当步就能冲、能放 Q）；
   * 'unarmed' = 开窗时就按着方向、还没松过手，这时给方向规则层不理（免得刚打开就关掉）。
   */
  readonly window: 'none' | 'armed' | 'unarmed';
}

const NO_WAIT: KeyWait = { dash: false, whirlwind: false, dashStarts: false, window: 'none' };

/**
 * 看自己走这一步之前的状态，算哪些键要先留着；tick = 这一步之前的 state.tick。
 * 没有职业的人从来不留（和加职业以前一样）；眩晕、已经淘汰时也不留，按了就作废。
 */
export function keyWait(self: Fighter | undefined, tick: number): KeyWait {
  if (self === undefined || self.classId === null || !self.alive || self.stunTicks > 0) return NO_WAIT;
  const cooled = self.skillCdTicks[0] <= 1;
  if (self.looting !== null) return { dash: false, whirlwind: false, dashStarts: cooled, window: self.looting.moveArmed ? 'armed' : 'unarmed' };
  // 规则每一步开头先把冲刺的剩余步数减 1：现在剩 1，这一步里就已经落地，按什么都有用。
  const dashing = self.dashTicks > 1;
  const busy = isCastBusy(self, tick + 1);
  return { dash: dashing || busy, whirlwind: dashing, dashStarts: !dashing && !busy && cooled, window: 'none' };
}

/**
 * 取走 latch 里的技能键和搜刮键，合成这一步的输入。
 * 键盘有方向就用键盘（并取消“朝指针走”）；否则朝 goal 走；都没有就不动。
 * 这一步按了 F：先取消“朝指针走”，再算移动（键盘方向照常给：模拟层自己决定按 F 的这一步不走）。
 * wait（keyWait 算的）说要先留着的空格 / Q 不交、也不清，下一步再看；其余的取走就清。
 * 对比窗口开着时，空格和 Q 都先留着，等到给方向（窗口会关）的那一步一起交；到期还没给方向就交上去作废，窗口不会因此关掉。
 * control = 键盘移动的手感（不传或“经典”档 = 老办法）；targets = 这一步可以对准的东西（只有“顺滑＋对准”档看它）。
 * 记着技能键（这一步交出去，或者还留着等）的时候：宽限和转向过渡都不做，方向就是这一步想去的方向。
 * “顺滑＋对准”档下对准照常算：正对准着谁，冲刺就朝谁冲（制作人 2026-12-28 定：冲刺跟着对准走，不是只听按键）。
 */
export function takeFighterInput(
  keyboard: KeyReader | undefined, latch: InputLatch, goal?: MoveGoal, selfX = 0, selfZ = 0, wait: KeyWait = NO_WAIT,
  control?: MoveControl, targets?: readonly AssistTarget[],
): FighterInput {
  if (latch.interact && goal !== undefined) clearMoveGoal(goal);
  const smooth = control !== undefined && control.feel !== 0 ? control : undefined;
  const urgent = latch.dash || latch.whirlwind;
  let axes = keyboard === undefined ? { horizontal: 0, vertical: 0 } : smooth !== undefined ? latestAxes(keyboard, smooth.keys) : readAxes(keyboard);
  if (smooth !== undefined) axes = settleAxes(smooth.keys, axes.horizontal, axes.vertical, urgent);
  let move: { x: number; z: number };
  if (axes.horizontal !== 0 || axes.vertical !== 0) {
    if (goal !== undefined) clearMoveGoal(goal);
    move = screenMove(axes.horizontal, axes.vertical);
    if (smooth !== undefined) {
      if (smooth.feel === 2 && targets !== undefined) move = assistMove(smooth.assist, move.x, move.z, selfX, selfZ, targets);
      move = steerToward(smooth.steer, move.x, move.z, urgent);
    }
  } else {
    // 没按方向键：下一次用键盘起步时不过渡，也不记着上次对准的是谁。
    if (control !== undefined) {
      stopMoveSteer(control.steer);
      control.assist.key = -1;
    }
    move = goal === undefined ? { x: 0, z: 0 } : goalMove(goal, selfX, selfZ);
  }
  const moving = move.x !== 0 || move.z !== 0;
  // 窗口这一步还关不掉：空格和 Q 交上去都没用。
  const shut = wait.window === 'unarmed' || (wait.window === 'armed' && !moving);
  const limit = shut ? WINDOW_KEY_HOLD_TICKS : KEY_HOLD_TICKS;
  const holdDash = latch.dash && (wait.dash || shut) && latch.dashHeld < limit;
  const dash = latch.dash && !holdDash;
  const holdWhirlwind = latch.whirlwind && (wait.whirlwind || shut || (dash && wait.dashStarts)) && latch.whirlwindHeld < limit;
  // 按着方向走过去开的窗、手没松就按空格：替他“松一下”方向（窗口开着人本来就不动），下一步的方向就能关窗冲走。
  // 空格还没好就不替：冲不出去，不能只把窗口关了。
  if (wait.window === 'unarmed' && holdDash && wait.dashStarts) move = { x: 0, z: 0 };
  const input: FighterInput = {
    moveX: move.x, moveZ: move.z, dash, whirlwind: latch.whirlwind && !holdWhirlwind, interact: latch.interact, lootChoice: latch.lootChoice,
  };
  latch.dash = holdDash;
  latch.dashHeld = holdDash ? latch.dashHeld + 1 : 0;
  latch.whirlwind = holdWhirlwind;
  latch.whirlwindHeld = holdWhirlwind ? latch.whirlwindHeld + 1 : 0;
  latch.interact = false;
  latch.lootChoice = 'none';
  return input;
}

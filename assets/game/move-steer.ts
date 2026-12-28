/**
 * 转向过渡（纯函数，可单测）：键盘只有 8 个方向，换方向时老办法是一步之内直接折过去，走出来的是一段段折线。
 * 这里让“正在走的方向”按固定的角速度转向“想走的方向”，折角变成一小段圆弧（半径约半米）：
 *  - 从站着起步：不过渡，第一步就朝想走的方向（起步不能拖）；
 *  - 拐得很急（SNAP_TURN_DEGREES 以上，比如掉头）：不过渡，直接折过去（不然会先兜一个圈，躲技能时要命）；
 *  - 这一步按了技能键：不过渡（按下那一刻想去哪就朝哪冲，不带着上一个方向的尾巴）；
 *  - 其余：每步最多转 TURN_DEGREES_PER_SECOND ÷ 60 度。
 * 只改“往哪走”，不改走多快；停下永远是立刻停。规则层（assets/sim）完全不知道这回事：它收到的还是每步一个方向。
 */
import { TICKS_PER_SECOND } from '../sim/config.ts';

/** 转向速度：900 度 / 秒 = 拐 45 度用 3 步（50 毫秒），拐 90 度用 6 步（100 毫秒）。调小更圆滑、更“肉”；调大更跟手、更“硬”。 */
export const TURN_DEGREES_PER_SECOND = 900;
/** 拐这么急（度）或更急就不过渡。键盘的 135 度和掉头都在里面。 */
export const SNAP_TURN_DEGREES = 120;

const TURN_STEP = (TURN_DEGREES_PER_SECOND * Math.PI) / 180 / TICKS_PER_SECOND;
const SNAP_TURN = (SNAP_TURN_DEGREES * Math.PI) / 180;

export interface MoveSteer {
  /** 上一步是不是在用键盘走。 */
  moving: boolean;
  /** 上一步走的方向（模拟层的角度约定：0 = +Z，atan2(x, z)）。 */
  heading: number;
}

export function createMoveSteer(): MoveSteer {
  return { moving: false, heading: 0 };
}

/** 停下了（或改用鼠标走）：下一次用键盘起步时不过渡。 */
export function stopMoveSteer(steer: MoveSteer): void {
  steer.moving = false;
}

/** 从角度 from 转到 to 最近要转多少（-π ～ π）。 */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * 每个模拟步调用：(x, z) = 想走的方向（世界坐标，不能是零），返回这一步真正走的方向（长度不变）。
 * snap = 这一步不过渡。
 */
export function steerToward(steer: MoveSteer, x: number, z: number, snap = false): { x: number; z: number } {
  const wanted = Math.atan2(x, z);
  const diff = steer.moving ? angleDelta(steer.heading, wanted) : 0;
  const turn = Math.abs(diff);
  steer.moving = true;
  // 已经转到位（或者不用过渡）：原样返回想走的方向，不经过 sin / cos，W 得到的就是干干净净的 (0, 1)。
  if (snap || turn <= TURN_STEP || turn >= SNAP_TURN) {
    steer.heading = wanted;
    return { x, z };
  }
  steer.heading += diff > 0 ? TURN_STEP : -TURN_STEP;
  const length = Math.hypot(x, z);
  return { x: Math.sin(steer.heading) * length + 0, z: Math.cos(steer.heading) * length + 0 };
}

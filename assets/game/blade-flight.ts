/**
 * 雾影的雾刃怎么飞（纯函数，不引入引擎）：画飞刃（class-ult-mist.ts）和算“什么时候打到人”（impact.ts 的 hitLag）用同一份，
 * 命中的火花和闪白才会正好在刃尖碰到人的那一刻亮。规则里伤害在放出来那一步就结算了，这里只管画面。
 */
import { CLASSES } from '../sim/config.ts';

const FAN = CLASSES.mist.q.shape as { readonly radius: number; readonly halfAngleDegrees: number };
const HALF = (FAN.halfAngleDegrees * Math.PI) / 180;

/** 几片；隔多少秒甩出一片（从左到右）；一片飞多少秒到边；最外面两片在扇形半角的几成处；刃尖从几米处开始、飞到几米处。 */
export const BLADES = { count: 5, apart: 0.02, seconds: 0.2, spread: 0.8, from: 1.1, to: FAN.radius - 0.05 } as const;
/** 挨打的人身子有多宽（米，半径）：刃尖碰到身子就算到了，不等它飞到人的正中间。 */
const BODY = 0.5;
/** 飞行的快慢：一开始快、后来慢。k = 飞了几成时间，返回飞了几成路；系数见 tipAt。 */
const EVEN = 0.35, EASE = 1 - EVEN;

/** 第 i 片朝哪边（弧度，相对放的方向；正的在他左手边）。 */
export const bladeAngle = (i: number): number => BLADES.spread * (1 - (2 * i) / (BLADES.count - 1)) * HALF;
/** 一片飞了 k（0～1）成时间时，刃尖离放的人几米。 */
export const tipAt = (k: number): number => BLADES.from + (BLADES.to - BLADES.from) * (EVEN * k + EASE * (1 - (1 - k) * (1 - k)));

/** 离放的人 distance 米、偏 angle 弧度的人，放出来以后多少秒被刃尖碰到。 */
export function bladeDelay(distance: number, angle: number): number {
  const s = Math.min(1, Math.max(0, (distance - BODY - BLADES.from) / (BLADES.to - BLADES.from)));
  // 解 tipAt(k) = 离他身子的距离：EASE·k² − (EVEN + 2·EASE)·k + s = 0，取 0～1 里的那个根。
  const b = EVEN + 2 * EASE, k = (b - Math.sqrt(Math.max(0, b * b - 4 * EASE * s))) / (2 * EASE);
  // 他在第几片的方向上（两片之间就取中间）；比最左边还靠左的算第一片，比最右边还靠右的算最后一片。
  const nth = Math.min(BLADES.count - 1, Math.max(0, ((1 - angle / (BLADES.spread * HALF)) / 2) * (BLADES.count - 1)));
  return nth * BLADES.apart + k * BLADES.seconds;
}

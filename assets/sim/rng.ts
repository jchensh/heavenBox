/**
 * 种子随机数（mulberry32）。
 * 状态就是一个 32 位无符号整数，放在 MatchState.rngState 里，所以整局可以存档/回放/联机同步。
 * 模拟里禁止用 Math.random，一律走这里。
 */

/** 任何带 rngState 字段的对象都能当随机数源（MatchState 本身就是）。 */
export interface RngHolder {
  rngState: number;
}

/** 把任意种子搅成一个分布均匀的 32 位初始状态。 */
export function seedToState(seed: number): number {
  let h = (Math.floor(seed) ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** 取一个 [0, 1) 的随机数，并推进状态。 */
export function nextFloat(h: RngHolder): number {
  let t = (h.rngState + 0x6d2b79f5) >>> 0;
  h.rngState = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** [min, max) 的随机小数。 */
export function nextRange(h: RngHolder, min: number, max: number): number {
  return min + (max - min) * nextFloat(h);
}

/** [0, n) 的随机整数。 */
export function nextInt(h: RngHolder, n: number): number {
  return Math.floor(nextFloat(h) * n);
}

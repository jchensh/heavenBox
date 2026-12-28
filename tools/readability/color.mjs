// 颜色换算（纯计算）：屏幕上的 sRGB（0～255）→ CIE L*a*b*（D65）。L* 是“人眼觉得有多亮”，0 黑 100 白，差 1 级大致是刚能看出来的差别。
// 和隔壁 RTS 的量法脚本（meas.py）是同一套公式，量出来的数能直接比。

const LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const labF = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/** sRGB 一个通道（0～255 的整数）→ 线性光（0～1）。 */
export function srgbToLinear(value) {
  return LINEAR[Math.max(0, Math.min(255, Math.round(value)))];
}

/** 只要亮度：sRGB → L*（0～100）。 */
export function lightness(r, g, b) {
  return 116 * labF(0.2126729 * LINEAR[r] + 0.7151522 * LINEAR[g] + 0.072175 * LINEAR[b]) - 16;
}

/** sRGB → [L*, a*, b*]。out 给了就写进去（省得每个像素新建数组）。 */
export function rgbToLab(r, g, b, out = [0, 0, 0]) {
  const lr = LINEAR[r], lg = LINEAR[g], lb = LINEAR[b];
  const fx = labF((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = labF(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = labF((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  out[0] = 116 * fy - 16;
  out[1] = 500 * (fx - fy);
  out[2] = 200 * (fy - fz);
  return out;
}

/** “近白”：很亮（L* 超过 80）而且几乎没有颜色（彩度不到 15）。高光炸成一片白、细节糊掉的就是这种像素。 */
export const NEAR_WHITE_L = 80;
export const NEAR_WHITE_CHROMA = 15;
export function isNearWhite(lab) {
  return lab[0] > NEAR_WHITE_L && Math.hypot(lab[1], lab[2]) < NEAR_WHITE_CHROMA;
}

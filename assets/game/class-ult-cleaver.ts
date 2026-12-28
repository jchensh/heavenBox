/**
 * 裁锋的特效。同一句话说两遍：一下，砸下去，停住。时间以放出来那一步为 0。
 *   裁决斩（Q）  尘土往脚下收 → 一条方头的钢白刀光铺到 6 米 → 两边扬土、几颗小石子 → 地上一道墨色细裂纹，不烧红
 *   终裁（大招）  身后升起一把平头大剑的剑影 → 停一口气 → 前摇最后 0.08 秒往前砸倒、拉长到正好盖满判定范围，平躺到地上就是放出来结算的那一刻 → 白热一帧、尘墙、石块
 *               → 一道从白热烧到红、再凉成暗褐的裂缝（远的那头先凉）
 * 烧红只在地上的裂缝里：它和烬冠品质的余烬红接近，剑影、刀光和人身上都没有红。
 */
import { CLASSES } from '../sim/config.ts';
import { type UltCanvas } from './class-ult-canvas.ts';
import {
  type Act, clamp01, DUST, DUST_DARK, dustWall, easeIn, easeOut, heatAt, INK, type Layer, lerp, puff, rnd, smooth01, STEEL, stones, straw, window01,
} from './class-ult-common.ts';
import { CELLS } from './class-ult-sheet.ts';
import { type Rgb, shade } from './mesh-kit.ts';

const Q = CLASSES.cleaver.q.shape as { readonly length: number; readonly width: number };
const ULT = CLASSES.cleaver.ult.shape as { readonly length: number; readonly width: number };
/** 剑影立着的时候多高、多宽（米）；升满以后停多少秒那一口气；砸下来用多少秒；立在人身后多远。 */
const SWORD = { tall: 5, wide: 1.5, breath: 0.16, fall: 0.08, behind: 0.7 } as const;
/** 前摇走到几成时剑影升满、开始停那一口气；走到几成时开始往下砸（前摇走完正好平躺在地上）。 */
const DROP = 1 - SWORD.fall / CLASSES.cleaver.ult.windupSeconds, POISED = DROP - SWORD.breath / CLASSES.cleaver.ult.windupSeconds;
/** 裂缝留多少秒。 */
export const CRACK_SECONDS = 2;
const GLINT: Rgb = shade(STEEL, 1.9);
const FLASH: Rgb = shade(STEEL, 3.2);

/** 尘土和草屑沿直线往脚下收：p = 前摇走了几成。 */
function gather(c: UltCanvas, x: number, z: number, dirX: number, dirZ: number, length: number, width: number, p: number, count: number, seed: number): void {
  for (let i = 0; i < count; i += 1) {
    const from = length * (0.3 + 0.7 * rnd(i, seed)), late = 0.35 * rnd(i, seed + 1), k = clamp01((p - late) / (1 - late));
    if (k <= 0 || k >= 1) continue;
    const fwd = lerp(from, 0.35, easeIn(k)), side = (rnd(i, seed + 2) - 0.5) * width * (1 - 0.75 * k), px = x + fwd * dirX + side * dirZ, pz = z + fwd * dirZ - side * dirX;
    const alpha = 0.75 * window01(k, 0, 0.2, 0.8, 1);
    if (i % 3 === 0) puff(c, i, px, pz, 0.15, 0.55 + 0.4 * k, DUST, alpha * 0.6);
    else straw(c, px, c.ground(px, pz) + 0.2, pz, Math.atan2(dirX, dirZ), 0.2 + 0.35 * k, alpha, i % 3 === 1 ? DUST_DARK : DUST);
  }
}

/**
 * 剑影：根在 (x, z)，剑尖朝“上 → 正前方”之间的 angle（0 = 竖着，π/2 = 平躺在前面的地上）。
 * 只画露出地面的那一截：buried = 还埋着几成。立着时宽面对着镜头，砸下来时拧成平躺，刚好铺成判定范围那么宽。
 */
function sword(c: UltCanvas, x: number, z: number, dirX: number, dirZ: number, angle: number, long: number, wide: number, buried: number, color: Rgb, alpha: number): void {
  const up = Math.cos(angle), fwd = Math.sin(angle), flip = dirZ > -0.3 ? 1 : -1, k = smooth01(angle / (Math.PI / 2));
  // 宽度方向：竖着时是屏幕横向，平躺时是判定范围的横向。flip 选转过去的那一边：选对了，砸下来的一路上宽面都对着镜头，不会侧成一条线。
  let wx = lerp(1, dirZ * flip, k), wy = 0, wz = lerp(0, -dirX * flip, k);
  const lean = wx * dirX * fwd + wz * dirZ * fwd;
  wx -= lean * dirX * fwd;
  wy -= lean * up;
  wz -= lean * dirZ * fwd;
  const size = (wide / 2) / (Math.hypot(wx, wy, wz) || 1), steps = 6, base = c.ground(x, z);
  const at = (u: number, side: number): [number, number, number] => {
    const d = long * (u - buried), px = x + dirX * fwd * d + wx * size * side, pz = z + dirZ * fwd * d + wz * size * side;
    return [px, Math.max(base + up * d + wy * size * side, c.ground(px, pz) + 0.18), pz];
  };
  for (let i = 0; i < steps; i += 1) {
    const u0 = lerp(buried, 1, i / steps), u1 = lerp(buried, 1, (i + 1) / steps);
    // 根部淡一点，像是从土里透出来的。
    const a0 = alpha * smooth01(0.25 + (u0 - buried) * 3.5), a1 = alpha * smooth01(0.25 + (u1 - buried) * 3.5);
    c.sheet(CELLS.sword, at(u0, -1), at(u0, 1), at(u1, 1), at(u1, -1), color, a0, u0, u1, color, a1);
  }
}

/** 裁决斩的前摇：只有尘土往回收。 */
export function verdictWindup(c: UltCanvas, layer: Layer, x: number, z: number, dirX: number, dirZ: number, p: number): void {
  if (layer === 'air') gather(c, x, z, dirX, dirZ, Q.length, Q.width, p, 12, 3);
}

/** 终裁的前摇：剑影从身后的地里升起来，升满以后全场停住，剑往后仰一点、边线最亮；最后 0.08 秒往前砸倒，前摇走完那一刻正好盖满判定范围。 */
export function finaleWindup(c: UltCanvas, layer: Layer, x: number, z: number, dirX: number, dirZ: number, p: number): void {
  if (layer === 'ground') return;
  const rise = easeOut(p / POISED), hold = clamp01((p - POISED) / (DROP - POISED)), poised = smooth01(hold * 3), k = easeIn(clamp01((p - DROP) / (1 - DROP)));
  gather(c, x, z, dirX, dirZ, ULT.length, ULT.width, clamp01(p / POISED) * 0.98, p < POISED ? 22 : 0, 7);
  const bx = x - dirX * SWORD.behind, bz = z - dirZ * SWORD.behind;
  sword(
    c, x - dirX * SWORD.behind * (1 - k), z - dirZ * SWORD.behind * (1 - k), dirX, dirZ, lerp(-0.16 * poised, Math.PI / 2, k), lerp(SWORD.tall, ULT.length, k), lerp(SWORD.wide, ULT.width, k),
    1 - rise, shade(STEEL, 1 + 0.5 * poised), lerp(0.2, 0.68, rise) + 0.12 * poised + 0.05 * k,
  );
  // 剑从地里顶出来，根上翻起一圈土；停住以后土也停。
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2, r = 0.5 + 0.5 * rise;
    puff(c, i, bx + Math.sin(a) * r, bz + Math.cos(a) * r * 0.7, 0.2, 0.7 + 0.3 * rise, i % 2 === 0 ? DUST : DUST_DARK, 0.55 * smooth01(p * 5) * (1 - 0.6 * hold));
  }
}

/** 地上的裂缝：先铺墨色的一层；hot 不为空时再铺缝里烧红的芯（0 = 刚砸开，往大了凉）。 */
function crack(c: UltCanvas, x: number, z: number, dirX: number, dirZ: number, length: number, half: number, front: number, ink: number, hot: ((u: number) => number) | null, glow: number): void {
  c.lane(CELLS.crack, x, z, dirX, dirZ, 0.25, length, half, 18, 2, 0.16, (u, out) => {
    out.half = half * smooth01(u * 9 + 0.12);
    out.color = INK;
    out.alpha = ink * smooth01((front - u) * 12) * smooth01((1 - u) * 6 + 0.25);
  });
  if (hot === null || glow <= 0.01) return;
  const tone: [number, number, number][] = [[0, 0, 0], [0, 0, 0]];
  let flip = 0;
  c.lane(CELLS.core, x, z, dirX, dirZ, 0.25, length, half, 18, 2, 0.17, (u, out) => {
    flip = 1 - flip;
    out.half = half * smooth01(u * 9 + 0.12);
    out.color = heatAt(hot(u), tone[flip]!);
    out.alpha = glow * smooth01((front - u) * 12) * (1 - 0.8 * smooth01((hot(u) - 0.75) * 4));
  });
}

/** 一条方头的刀光：front = 铺到几成，slim = 收细到几成（1 = 原样）。底下垫一层墨色，亮的草地上也看得清。 */
function blunt(c: UltCanvas, x: number, z: number, dirX: number, dirZ: number, length: number, half: number, front: number, slim: number, color: Rgb, alpha: number): void {
  c.lane(CELLS.slash, x, z, dirX, dirZ, 0.1, length * front, half * slim, 14, 1, 0.19, (u, out) => {
    out.color = INK;
    out.alpha = alpha * 0.5 * smooth01(u * 5);
  });
  c.lane(CELLS.slash, x, z, dirX, dirZ, 0.1, length * front, half * 0.9 * slim, 14, 1, 0.24, (u, out) => {
    out.color = color;
    out.alpha = alpha * smooth01(u * 6 + 0.2);
  });
}

/** 裁决斩放出来。 */
export function verdict(x: number, z: number, dirX: number, dirZ: number): Act {
  return (c, layer, age) => {
    if (layer === 'ground') {
      crack(c, x, z, dirX, dirZ, Q.length, 0.62, clamp01(age / 0.07) * 1.1, 0.85 * smooth01((0.9 - age) / 0.4), null, 0);
      const fall = clamp01((age - 0.08) / 0.22);
      if (age < 0.3) blunt(c, x, z, dirX, dirZ, Q.length, Q.width * 0.44, Math.max(0.12, easeOut(age / 0.07)), 1 - 0.86 * easeOut(fall), GLINT, 0.95 * (1 - fall * fall));
    } else {
      dustWall(c, x, z, dirX, dirZ, Q.length, 0.3, Q.width * 0.55, 1.05, 7, age - 0.05, 0.45, 0.78, 21);
      stones(c, x, z, dirX, dirZ, Q.length, 4, 0.13, 3.2, age - 0.06, 0.6, 5);
    }
    return age < 0.9;
  };
}

/** 终裁放出来：剑影这时已经平躺在地上了（前摇里砸完的），从白热那一帧接着演。cut() 返回这道裂缝从什么时候起要提前收掉（同屏裂缝太多时，单位是 age；没有就是 Infinity）。 */
export function finale(x: number, z: number, dirX: number, dirZ: number, cut: () => number = () => Infinity): Act {
  return (c, layer, age) => {
    const gone = smooth01((cut() + 0.3 - age) / 0.3);
    if (layer === 'ground') {
      // 芯：0.4 秒里从白热凉到暗红，远的那头先凉；之后跟着整道裂缝一起淡掉。
      crack(c, x, z, dirX, dirZ, ULT.length, 1.15, clamp01(age / 0.03) * 1.2, 0.95 * smooth01((CRACK_SECONDS - age) / 0.9) * gone, (u) => (age / 0.42) * (0.42 + 0.75 * u), 0.95 * smooth01((1.15 - age) / 0.5) * gone);
      if (age < 0.2) blunt(c, x, z, dirX, dirZ, ULT.length, ULT.width / 2, 1, 1 - 0.7 * easeOut(age / 0.2), FLASH, 0.95 * (1 - easeIn(age / 0.2)));
      return age < CRACK_SECONDS;
    }
    if (age < 0.16) sword(c, x, z, dirX, dirZ, Math.PI / 2, ULT.length, ULT.width, 0, GLINT, 0.75 * (1 - age / 0.16));
    dustWall(c, x, z, dirX, dirZ, ULT.length, ULT.width * 0.36, ULT.width * 0.72, 1.55, 12, age, 0.66, 0.85, 40);
    stones(c, x, z, dirX, dirZ, ULT.length, 8, 0.22, 4.6, age, 0.9, 9);
    // 凉下来的时候，缝里冒几点火星。
    for (let i = 0; i < 6; i += 1) {
      const t = (age - 0.25 - 0.9 * rnd(i, 60)) / 0.7;
      if (t <= 0 || t >= 1) continue;
      const u = 0.1 + 0.7 * rnd(i, 61), side = (rnd(i, 62) - 0.5) * 0.5, px = x + dirX * ULT.length * u + dirZ * side, pz = z + dirZ * ULT.length * u - dirX * side;
      c.shard(px + Math.sin(t * 5 + i) * 0.12, c.ground(px, pz) + 0.2 + 0.9 * t, pz, 0.03, 0.06, 0, 0.035, [2.4, 0.75, 0.2], (1 - t) * 0.95 * gone);
    }
    return true;
  };
}

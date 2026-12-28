/**
 * 四个职业的特效共用的东西：颜色、时间曲线、“一个人这一刻的样子”，和几种谁都用得上的小件（扬土、碎石、草屑）。
 *
 * 颜色的规矩（美术说明 6.2 节）：八档品质色和八种队伍色把鲜艳的色相占满了，所以四个职业的强调色都很灰，只出现在地上和空气里，不染到人身上；
 * 每个特效都同时有比地面亮的和比地面暗的部分，从古林的暗绿到王座的焦褐，哪种地面上都看得见。
 */
import { smooth01 } from './class-looks.ts';
import { TAU, type UltCanvas } from './class-ult-canvas.ts';
import { type Cell, CELLS } from './class-ult-sheet.ts';
import { hex, type Rgb, shade } from './mesh-kit.ts';
import { FX, INK as INK_HEX } from './palette.ts';
import { hash2 } from './terrain-mesh.ts';

/** 裁锋：冷钢白；烧红的铁只在地上的裂缝里，由热到冷四个颜色。 */
export const STEEL: Rgb = hex(FX.hitHot);
export const INK: Rgb = hex(INK_HEX);
export const HEAT: readonly Rgb[] = [[3.4, 2.5, 1.35], shade(hex('#b8431a'), 2.6), hex('#4a1a12'), INK];
/** 血契：干血、浪尖（只画细线）、湿亮点。 */
export const BLOOD: Rgb = hex('#5e0d11');
export const BLOOD_DEEP: Rgb = shade(BLOOD, 0.45);
export const CREST: Rgb = hex('#861518');
export const WET: Rgb = hex('#f2e6c9');
/** 逐风：枯草青灰、它的暗影、带起来的草屑。 */
export const WIND: Rgb = shade(hex('#a9bfae'), 1.25);
export const WIND_SHADE: Rgb = shade(hex('#46544c'), 0.6);
export const STRAW: Rgb = hex('#8a7a55');
/** 雾影：石板蓝灰、暗部、冷白的亮边。 */
export const MIST: Rgb = hex('#5d6678');
export const MIST_DARK: Rgb = hex('#2a2e38');
export const MIST_EDGE: Rgb = shade(hex('#c9d3e0'), 1.15);
/** 扬起来的土：亮面和暗面。 */
export const DUST: Rgb = hex('#bcae8d');
export const STONE: Rgb = hex('#8d8271');
export const DUST_DARK: Rgb = hex('#3b2f20');

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** 先快后慢、先慢后快。 */
export const easeOut = (t: number): number => 1 - (1 - clamp01(t)) ** 2;
export const easeIn = (t: number): number => clamp01(t) ** 2;
/** 从 a 到 b 淡入、从 c 到 d 淡出，中间是 1。 */
export const window01 = (t: number, a: number, b: number, c: number, d: number): number => smooth01((t - a) / Math.max(1e-4, b - a)) * smooth01((d - t) / Math.max(1e-4, d - c));
/** 固定的“随机”：第 i 个、第 seed 种用途，永远同一个数（0～1）。不用真随机，拆开看每一帧都能复现。 */
export const rnd = (i: number, seed: number): number => hash2(i + 11, seed * 31 + 7);
export { smooth01 };

/** 四种颜色之间按 t（0～1）走。 */
export function heatAt(t: number, out: [number, number, number]): Rgb {
  const at = clamp01(t) * (HEAT.length - 1), i = Math.min(HEAT.length - 2, Math.floor(at)), k = at - i, a = HEAT[i]!, b = HEAT[i + 1]!;
  for (let c = 0; c < 3; c += 1) out[c] = lerp(a[c]!, b[c]!, k);
  return out;
}

/** 一个人这一刻的样子（画特效要用的那些）。 */
export interface Body {
  readonly id: number;
  /** 脚底在哪、面朝哪（弧度，0 = +Z）、画面上放大几倍。 */
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  /** 这几帧往哪边走（归一化）、多快（米 / 秒）。 */
  moveX: number;
  moveZ: number;
  speed: number;
  /** 上一次普攻过了多少秒。 */
  attackAge: number;
  /** 是不是自己（自己的大片填充淡一些）。 */
  own: boolean;
}

/** 分两层画：先贴地的，再空中的。离镜头太远、同屏太多时只画贴地的那一层。 */
export type Layer = 'ground' | 'air';
/** 放出来以后自己演完的一段：age = 过了多少秒；演完返回 false。 */
export type Act = (c: UltCanvas, layer: Layer, age: number, body: Body) => boolean;

const DUSTS: readonly Cell[] = [CELLS.dust0, CELLS.dust1, CELLS.dust2, CELLS.dust3];
const FOGS: readonly Cell[] = [CELLS.fog0, CELLS.fog1, CELLS.fog2, CELLS.fog3];
export const dustCell = (i: number): Cell => DUSTS[((i % 4) + 4) % 4]!;
export const fogCell = (i: number): Cell => FOGS[((i % 4) + 4) % 4]!;

/** 一团贴着地面鼓起来的土。 */
export function puff(c: UltCanvas, i: number, x: number, z: number, up: number, size: number, color: Rgb, alpha: number, roll = 0): void {
  c.sprite(dustCell(i), x, c.ground(x, z) + up, z, size * 1.25, size, color, alpha, roll, i % 2 === 1);
}

/** 长条两边横着推开的土墙：从离中线 from 米推到 to 米。u = 沿长度的位置决定早晚，近处先起。 */
export function dustWall(c: UltCanvas, x: number, z: number, dirX: number, dirZ: number, length: number, from: number, to: number, size: number, count: number, age: number, seconds: number, strength: number, seed: number): void {
  for (let i = 0; i < count * 2; i += 1) {
    const side = i % 2 === 0 ? 1 : -1, u = (Math.floor(i / 2) + 0.35 + 0.5 * rnd(i, seed)) / count, t = (age - u * 0.05) / (seconds * (0.8 + 0.4 * rnd(i, seed + 1)));
    if (t <= 0 || t >= 1) continue;
    const s = side * lerp(from, to, easeOut(t)) * (0.9 + 0.25 * rnd(i, seed + 2)), fwd = u * length, big = size * lerp(0.55, 1.2, easeOut(t)) * (0.8 + 0.4 * rnd(i, seed + 3));
    const px = x + fwd * dirX + s * dirZ, pz = z + fwd * dirZ - s * dirX, alpha = strength * Math.min(1, t * 10) * (1 - t) ** 1.3;
    puff(c, i, px, pz, big * 0.22, big, i % 3 === 0 ? DUST_DARK : DUST, alpha, (rnd(i, seed + 4) - 0.5) * 0.7);
  }
}

/** 沿长条崩起来的石块：抛出去、落地就停、再淡掉。 */
export function stones(c: UltCanvas, x: number, z: number, dirX: number, dirZ: number, length: number, count: number, size: number, throwUp: number, age: number, seconds: number, seed: number): void {
  if (age <= 0 || age >= seconds) return;
  for (let i = 0; i < count; i += 1) {
    const u = (i + 0.2 + 0.6 * rnd(i, seed)) / count, side = (i % 2 === 0 ? 1 : -1) * (0.3 + age * (0.8 + 1.5 * rnd(i, seed + 1))), rise = throwUp * (0.7 + 0.6 * rnd(i, seed + 2));
    const up = Math.max(0.05, rise * age - 6.5 * age * age), px = x + u * length * dirX + side * dirZ, pz = z + u * length * dirZ - side * dirX, py = c.ground(px, pz) + up;
    const turn = rnd(i, seed + 3) * TAU + age * (up > 0.06 ? 9 : 0), half = size * (0.6 + 0.8 * rnd(i, seed + 4)), alpha = smooth01((seconds - age) / 0.2);
    c.chip(px, py, pz, half, turn, i + seed, DUST_DARK, alpha);
    c.chip(px - half * 0.1, py + half * 0.22, pz, half * 0.62, turn, i + seed, STONE, alpha);
  }
}

/** 一片草屑（细长的菱形，边飞边翻）。 */
export function straw(c: UltCanvas, x: number, y: number, z: number, heading: number, long: number, alpha: number, color: Rgb = STRAW): void {
  c.shard(x, y, z, Math.sin(heading) * long, long * 0.3, Math.cos(heading) * long, long * 0.13, color, alpha);
}

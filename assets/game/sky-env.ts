/**
 * 环境天空图：一张用代码画出来的“午后天空”全景图（不依赖任何图片文件），绑在天光上，给两样东西用：
 *  - 反射：金属盔甲、武器、龙鳞能照出天空——朝天的面偏蓝、朝太阳的一侧有一片暖亮、朝地平线的面有一道暗的林线，
 *    金属不再是“一块均匀的灰”；
 *  - 环境光：影子里的补光也从这张图里算，朝上的面偏冷（天）、朝下的面偏暖（地面反光），和以前的“上冷下暖”一致。
 *
 * 画面是固定俯视，玩家永远看不到天空本身，所以这张图只为反射和环境光服务：分辨率很低（256 × 128），云只是几团低频的亮斑。
 * 图上没有真正的太阳圆盘——太阳的高光由主光自己算（引擎按太阳的视直径算），这里只画太阳周围的一片暖晕，免得重复计算、金属上冒出刺眼的白点。
 *
 * 亮度是“对齐”过的：整张图会被缩放到“朝上的面收到的环境光”正好等于调用方给的目标值（就是原来纯色天光的亮度），
 * 所以换上这张图以后，地面和影子的整体明暗不变，变的只是金属和侧面的细节。
 *
 * 方向约定（和引擎着色器 ibl-shared.wgsl 的 sampleSphericalMap 一致）：横向 u = atan2(z, x) / 2π + 0.5，纵向 v = asin(y) / π + 0.5。
 * 纯函数、确定，可以单测。
 */
import type { EquirectAsset } from '@forgeax/engine/types';
import type { Rgb } from './mesh-kit.ts';

export const SKY_ENV_WIDTH = 256;
export const SKY_ENV_HEIGHT = 128;
/**
 * 数据的第一行是不是“正上方”。引擎直接拿 v 去采样（v = 1 是正上方），贴图的第一行对应 v = 0，所以第一行是正下方。
 * 如果哪天引擎改了约定（表现为：影子里发暖、朝上的面比朝下的面暗），把它改成 true。
 */
export const SKY_ENV_TOP_ROW_FIRST = false;

export interface SkyOptions {
  /** 指向太阳的单位向量（主光方向取反）。 */
  readonly toSun: readonly [number, number, number];
  /** 太阳光的颜色（线性）。 */
  readonly sunColor: Rgb;
  /** 朝上的面要收到的环境光（线性辐亮度，= 原来纯色天光的 颜色 × 强度）的亮度；整张图按它缩放。 */
  readonly upwardLuminance: number;
}

/** 画天空用的颜色（线性，缩放之前的相对值）。 */
const ZENITH: Rgb = [0.16, 0.34, 0.92];
const HORIZON: Rgb = [0.74, 0.8, 0.9];
const CLOUD: Rgb = [1.0, 0.96, 0.9];
/** 地平线上一道远处的树林和山（暗），反射里靠它分出“天”和“地”。 */
const TREELINE: Rgb = [0.035, 0.05, 0.04];
/** 被太阳照亮的地面反上来的光：暖的土色。 */
const GROUND: Rgb = [0.34, 0.29, 0.2];

const lum = (c: Rgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function hash(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 平滑的二维值噪声（0～1）。 */
function noise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), tx = x - ix, ty = y - iy;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** 某个方向上天空（或地面）的相对亮度（缩放之前）。dir 必须是单位向量。 */
export function skyRadiance(dir: readonly [number, number, number], options: Pick<SkyOptions, 'toSun' | 'sunColor'>): Rgb {
  const [x, y, z] = dir;
  if (y < 0) {
    // 地面：贴近地平线的地方接上那道暗的林线，往下是被太阳照亮的土色。
    return mix3(TREELINE, GROUND, smooth(0, 0.22, -y));
  }
  // 天：头顶深蓝，越靠近地平线越亮、越白。
  let color = mix3(ZENITH, HORIZON, Math.pow(1 - y, 3));
  // 太阳周围的暖晕：一大片柔和的（照亮半边天）+ 一小片更亮的（金属上那一片暖光的来源）。没有圆盘。
  const toward = Math.max(0, x * options.toSun[0] + y * options.toSun[1] + z * options.toSun[2]);
  const glow = 0.55 * Math.pow(toward, 5) + 2.6 * Math.pow(toward, 48);
  color = [color[0] + options.sunColor[0] * glow, color[1] + options.sunColor[1] * glow, color[2] + options.sunColor[2] * glow];
  // 云：把方向投到头顶的一张平面上取噪声，低频的几大团；朝太阳的一侧更亮。贴近地平线的地方淡出。
  const px = x / (y + 0.18), pz = z / (y + 0.18);
  const n = noise(px * 1.1 + 3.7, pz * 1.1 - 1.3) * 0.65 + noise(px * 2.7 - 8.1, pz * 2.7 + 5.2) * 0.35;
  const cloud = smooth(0.5, 0.72, n) * smooth(0.02, 0.2, y) * 0.75;
  const lit = 0.85 + 0.9 * Math.pow(toward, 2);
  color = mix3(color, [CLOUD[0] * lit, CLOUD[1] * lit, CLOUD[2] * lit], cloud);
  // 地平线上的林线：从 y = 0 往上几度以内压暗。
  return mix3(TREELINE, color, smooth(0, 0.07, y));
}

/**
 * 整张图（每像素 r g b 三个线性数，行的顺序见 SKY_ENV_TOP_ROW_FIRST），已经按 upwardLuminance 缩放过。
 * 同时返回“朝上的面收到的环境光”的颜色（缩放之后；给测试和调参看冷暖用）。
 */
export function skyField(options: SkyOptions, width = SKY_ENV_WIDTH, height = SKY_ENV_HEIGHT): { data: Float32Array; upward: Rgb } {
  const data = new Float32Array(width * height * 3);
  // 朝上的面收到的环境光 = (1 / π) ∫ 上半球 L · cosθ dω；等角全景图上每个像素的立体角 ∝ cos(仰角)。
  const sum = [0, 0, 0];
  let weight = 0;
  for (let j = 0; j < height; j += 1) {
    const v = (j + 0.5) / height;
    const elevation = ((SKY_ENV_TOP_ROW_FIRST ? 1 - v : v) - 0.5) * Math.PI;
    const y = Math.sin(elevation), r = Math.cos(elevation);
    for (let i = 0; i < width; i += 1) {
      const azimuth = ((i + 0.5) / width - 0.5) * Math.PI * 2;
      const color = skyRadiance([Math.cos(azimuth) * r, y, Math.sin(azimuth) * r], options);
      const k = (j * width + i) * 3;
      data[k] = color[0];
      data[k + 1] = color[1];
      data[k + 2] = color[2];
      if (y > 0) {
        const w = r * y;
        sum[0] += color[0] * w;
        sum[1] += color[1] * w;
        sum[2] += color[2] * w;
        weight += w;
      }
    }
  }
  const upward: Rgb = [sum[0]! / weight, sum[1]! / weight, sum[2]! / weight];
  const scale = options.upwardLuminance / lum(upward);
  for (let k = 0; k < data.length; k += 1) data[k] = data[k]! * scale;
  return { data, upward: [upward[0] * scale, upward[1] * scale, upward[2] * scale] };
}

/** 单精度浮点数 → 半精度（16 位）的位模式。只处理这里会出现的非负有限数；太大的截到半精度的上限。 */
export function toHalf(value: number): number {
  if (!(value > 0)) return 0;
  if (value >= 65504) return 0x7bff;
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = value;
  const bits = u32[0]!;
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  const mantissa = bits & 0x7fffff;
  if (exponent <= 0) {
    // 比半精度的最小规格化数还小：当成非规格化数（这里的天空亮度远大于这个量级，基本走不到）。
    if (exponent < -10) return 0;
    return (mantissa | 0x800000) >>> (14 - exponent);
  }
  // 四舍五入到 10 位尾数；进位进到指数也是对的。
  return ((exponent << 10) | (mantissa >>> 13)) + ((mantissa >>> 12) & 1);
}

/** 引擎的环境图资产（rgba16float，线性）。 */
export function buildSkyEquirect(options: SkyOptions): EquirectAsset {
  const width = SKY_ENV_WIDTH, height = SKY_ENV_HEIGHT;
  const { data } = skyField(options, width, height);
  const half = new Uint16Array(width * height * 4);
  const one = toHalf(1);
  for (let p = 0; p < width * height; p += 1) {
    half[p * 4] = toHalf(data[p * 3]!);
    half[p * 4 + 1] = toHalf(data[p * 3 + 1]!);
    half[p * 4 + 2] = toHalf(data[p * 3 + 2]!);
    half[p * 4 + 3] = one;
  }
  return { kind: 'equirect', width, height, format: 'rgba16float', data: new Uint8Array(half.buffer), colorSpace: 'linear' };
}

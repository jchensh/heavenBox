/**
 * “手绘笔触”细节贴图（程序生成，可平铺，不依赖任何图片文件）。
 * 第 5 轮的手绘写实方向：占位期的网格只有顶点色，大片地面和石头是一整块平涂的颜色，看着像矢量图。
 * 这张贴图是一个“明暗 + 冷暖”的乘子（平均约 0.9），按世界坐标三向投影乘在顶点色上：
 *  - 底：几层低频噪声，做出一块深一块浅的色块；
 *  - 笔触：几千笔短而扁的椭圆（大致朝同一个方向，带随机偏角），每一笔比周围亮一点或暗一点，边缘是软的；
 *  - 冷暖：再用一层低频噪声让亮处略偏暖、暗处略偏冷（手绘里常见的“暖光冷影”）。
 * 颜色本身仍然来自顶点色（palette.ts），这里不带色相，所以地面、石头、树冠可以共用一张。
 * 纯函数、确定（种子固定），可以单测；生成 512² 约几十毫秒。
 */
import type { SamplerAsset, TextureAsset } from '@forgeax/engine/types';

/** 贴图边长（像素，2 的幂）。 */
export const PAINT_TEXTURE_SIZE = 512;
/** 地面上一张贴图铺多少米；摆设（石头、树、废墟）铺多少米。 */
export const PAINT_GROUND_METERS = 7;
export const PAINT_PROP_METERS = 3.2;

/** 采样器：三线性 + 各向异性，重复寻址。 */
export const PAINT_SAMPLER: SamplerAsset = {
  kind: 'sampler',
  magFilter: 'linear',
  minFilter: 'linear',
  mipmapFilter: 'linear',
  addressModeU: 'repeat',
  addressModeV: 'repeat',
  maxAnisotropy: 4,
};

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 可平铺的值噪声：period 个格子铺满一张贴图。 */
function tileNoise(size: number, period: number, seed: number): Float32Array {
  const rand = rng(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const fy = (y / size) * period, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < size; x += 1) {
      const fx = (x / size) * period, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
      const a = grid[(iy % period) * period + (ix % period)]!, b = grid[(iy % period) * period + ((ix + 1) % period)]!;
      const c = grid[((iy + 1) % period) * period + (ix % period)]!, d = grid[((iy + 1) % period) * period + ((ix + 1) % period)]!;
      out[y * size + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
  }
  return out;
}

const linearToSrgbByte = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255);
};

export interface PaintOptions {
  readonly size?: number;
  readonly seed?: number;
  /** 笔触的明暗幅度（线性，0.2 = ±20%）。 */
  readonly contrast?: number;
  /** 笔数。 */
  readonly strokes?: number;
}

/** 生成乘子图（线性值，每像素 3 个数：r g b），给测试和 buildPaintTexture 共用。 */
export function paintField(options: PaintOptions = {}): Float32Array {
  const size = options.size ?? PAINT_TEXTURE_SIZE;
  const seed = options.seed ?? 0x51ed;
  const contrast = options.contrast ?? 0.3;
  const count = options.strokes ?? 2600;
  const n = size * size;
  const value = new Float32Array(n);
  const low = tileNoise(size, 3, seed + 1), mid = tileNoise(size, 7, seed + 2), fine = tileNoise(size, 19, seed + 3);
  for (let i = 0; i < n; i += 1) value[i] = (low[i]! - 0.5) * 0.9 + (mid[i]! - 0.5) * 0.6 + (fine[i]! - 0.5) * 0.25;
  // 笔触：软边的扁椭圆，越界的部分绕回另一边（保证可平铺）。
  const rand = rng(seed + 9);
  const k = size / 512;
  for (let s = 0; s < count; s += 1) {
    const cx = rand() * size, cy = rand() * size;
    const long = (9 + rand() * 22) * k, short = (2.5 + rand() * 5) * k;
    const angle = 0.5 + (rand() - 0.5) * 1.5;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const tone = (rand() - 0.5) * 2 * (0.55 + rand() * 0.45);
    const reach = Math.ceil(long);
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const u = (dx * cos + dy * sin) / long, v = (-dx * sin + dy * cos) / short;
        const d = u * u + v * v;
        if (d >= 1) continue;
        const x = (Math.floor(cx) + dx + size * 4) % size, y = (Math.floor(cy) + dy + size * 4) % size;
        // 一笔盖上去：软边内把原来的值换成这一笔的值（像不透明颜料），不是简单相加。
        const cover = Math.min(1, (1 - d) * 2.2) * 0.7;
        const i = y * size + x;
        value[i] = value[i]! * (1 - cover) + tone * cover;
      }
    }
  }
  const warm = tileNoise(size, 4, seed + 5);
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const v = Math.max(-1, Math.min(1, value[i]!));
    const light = 0.9 + v * contrast;
    // 暖光冷影：亮的笔触略偏暖，暗的略偏冷；再叠一层大块的冷暖漂移。
    const t = v * 0.035 + (warm[i]! - 0.5) * 0.05;
    out[i * 3] = light * (1 + t);
    out[i * 3 + 1] = light;
    out[i * 3 + 2] = light * (1 - t * 1.3);
  }
  return out;
}

/** 生成引擎贴图（RGBA8 sRGB，引擎在 GPU 上生成 mip）。 */
export function buildPaintTexture(options: PaintOptions = {}): TextureAsset {
  const size = options.size ?? PAINT_TEXTURE_SIZE;
  const field = paintField(options);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = linearToSrgbByte(field[i * 3]!);
    data[i * 4 + 1] = linearToSrgbByte(field[i * 3 + 1]!);
    data[i * 4 + 2] = linearToSrgbByte(field[i * 3 + 2]!);
    data[i * 4 + 3] = 255;
  }
  return {
    kind: 'texture',
    shape: { viewDimension: '2d', extent: { width: size, height: size } },
    format: 'rgba8unorm-srgb',
    data,
    colorSpace: 'srgb',
    mips: { kind: 'generate' },
  };
}

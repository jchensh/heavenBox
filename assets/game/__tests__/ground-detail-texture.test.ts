/**
 * 地表细节贴图（../ground-detail-texture.ts）：确定、可平铺、三个通道的平均值是中性的（乘上去不改地面的平均亮度）。
 * 用 128 见方的小图量（图案的尺寸按边长等比缩，性质一样），正式的 512 只核对格式和大小。
 */
import { describe, expect, it } from 'vitest';
import { buildGroundDetailTexture, groundDetailField, SLOPE_RANGE, type GroundDetailField } from '../ground-detail-texture.ts';
import { GROUND_LAYERS, GROUND_LOOK } from '../ground-look.ts';

const SIZE = 128;
const fields = new Map(GROUND_LAYERS.map((layer) => [layer, groundDetailField(layer, SIZE)] as const));
const mean = (values: Float32Array) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** 接缝两边的差，和图里相邻两个像素平常的差（全图平均）比：可平铺的图两者差不多；不可平铺的，接缝处是一道台阶，会大出好几倍。 */
function seamRatio(values: Float32Array, size: number): number {
  let seam = 0, inside = 0;
  for (let k = 0; k < size; k += 1) {
    seam += Math.abs(values[k * size]! - values[k * size + size - 1]!) + Math.abs(values[k]! - values[(size - 1) * size + k]!);
    for (let j = 1; j < size; j += 1) inside += Math.abs(values[k * size + j]! - values[k * size + j - 1]!) + Math.abs(values[j * size + k]! - values[(j - 1) * size + k]!);
  }
  return seam / (inside / (size - 1));
}

describe('地表细节贴图', () => {
  it('四层都是确定的：同样的参数算两遍，逐个数相同；四层互不相同', () => {
    for (const layer of GROUND_LAYERS) {
      const again = groundDetailField(layer, SIZE), first = fields.get(layer)!;
      for (const key of ['slopeX', 'slopeZ', 'height', 'tone'] as const) expect([layer, key, [...again[key]].every((v, i) => v === first[key][i])]).toEqual([layer, key, true]);
    }
    const prints = GROUND_LAYERS.map((layer) => [...fields.get(layer)!.height.subarray(0, 64)].map((v) => v.toFixed(3)).join(','));
    expect(new Set(prints).size).toBe(GROUND_LAYERS.length);
  });

  it('数值都在范围里，没有算坏的：坡度在 ±SLOPE_RANGE 以内，高低和色调在 0～1', () => {
    for (const [layer, f] of fields) {
      for (const v of [...f.slopeX, ...f.slopeZ]) if (!(Math.abs(v) <= SLOPE_RANGE)) throw new Error(`${layer} 的坡度出界：${v}`);
      for (const v of [...f.height, ...f.tone]) if (!(v >= 0 && v <= 1)) throw new Error(`${layer} 的高低 / 色调出界：${v}`);
    }
  });

  it('平均值是中性的：高低和色调平均 0.5（±0.01），两个方向的坡度平均是 0（±0.06 个均方根）——乘上去以后地面的平均亮度不变', () => {
    for (const [layer, f] of fields) {
      expect([layer, 'height', Math.abs(mean(f.height) - 0.5) < 0.01]).toEqual([layer, 'height', true]);
      expect([layer, 'tone', Math.abs(mean(f.tone) - 0.5) < 0.01]).toEqual([layer, 'tone', true]);
      expect([layer, 'slopeX', Math.abs(mean(f.slopeX)) < 0.06]).toEqual([layer, 'slopeX', true]);
      expect([layer, 'slopeZ', Math.abs(mean(f.slopeZ)) < 0.06]).toEqual([layer, 'slopeZ', true]);
    }
  });

  it('坡度合起来的均方根接近 1（削掉太陡的以后在 0.75～1 之间）：着色器里乘上 GROUND_LOOK.bump 就是“坡度的均方根”', () => {
    for (const [layer, f] of fields) {
      const rms = Math.sqrt(f.slopeX.reduce((sum, v, i) => sum + v * v + f.slopeZ[i]! ** 2, 0) / f.slopeX.length);
      expect([layer, rms > 0.75 && rms <= 1.0001]).toEqual([layer, true]);
    }
  });

  it('真的有图案：高低和色调都不是一片平的（标准差大于 0.05）', () => {
    const spread = (values: Float32Array) => Math.sqrt(values.reduce((sum, v) => sum + (v - 0.5) ** 2, 0) / values.length);
    for (const [layer, f] of fields) {
      expect([layer, 'height', spread(f.height) > 0.05]).toEqual([layer, 'height', true]);
      expect([layer, 'tone', spread(f.tone) > 0.05]).toEqual([layer, 'tone', true]);
    }
  });

  it('可平铺：左右、上下接缝两边的差，不比图里相邻像素平常的差大（实测 0.1～1.6 倍，线定在 2 倍；裁下来的那种是 5～11 倍，线定在 3 倍）；从大图上裁下来的一块接不上（对照：这个量法分得出来）', () => {
    for (const [layer, f] of fields) {
      for (const key of ['height', 'tone', 'slopeX', 'slopeZ'] as const) expect([layer, key, seamRatio(f[key], SIZE) < 2]).toEqual([layer, key, true]);
    }
    // 对照：从一张两倍大的图上裁下左上角那一块，它就接不上了——量出来必须大得多，否则上面那条什么也没证明。
    for (const layer of GROUND_LAYERS) {
      const big = groundDetailField(layer, SIZE * 2), crop = new Float32Array(SIZE * SIZE);
      for (let y = 0; y < SIZE; y += 1) crop.set(big.height.subarray(y * SIZE * 2, y * SIZE * 2 + SIZE), y * SIZE);
      expect([layer, seamRatio(crop, SIZE) > 3]).toEqual([layer, true]);
    }
  });

  it('交给引擎的贴图：线性的 RGBA8（不是 sRGB——坡度要能直接取平均）、带逐级缩小、边长照 GROUND_LOOK；平地存成 128', () => {
    const texture = buildGroundDetailTexture('soil', 16);
    expect(texture.format).toBe('rgba8unorm');
    expect(texture.colorSpace).toBe('linear');
    expect(texture.mips).toEqual({ kind: 'generate' });
    expect(texture.shape).toEqual({ viewDimension: '2d', extent: { width: 16, height: 16 } });
    expect((texture.data as Uint8Array).length).toBe(16 * 16 * 4);
    // 四张正式贴图一共搬给显卡多少（engine-settings.test.ts 的账里按这个数算）。
    expect(GROUND_LOOK.textureSize).toBe(512);
    expect(GROUND_LAYERS.length * GROUND_LOOK.textureSize ** 2 * 4).toBe(4 * 1024 * 1024);
  });
});

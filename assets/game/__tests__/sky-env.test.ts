/** 环境天空图（sky-env.ts）的纯计算部分：方向、亮度对齐、半精度编码。好不好看只能看截图。 */
import { describe, expect, it } from 'vitest';
import { LOOK, SUN_DIRECTION } from '../environment.ts';
import { LIGHT } from '../palette.ts';
import { buildSkyEquirect, SKY_ENV_HEIGHT, SKY_ENV_TOP_ROW_FIRST, SKY_ENV_WIDTH, skyField, skyRadiance, toHalf } from '../sky-env.ts';

const lum = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const options = {
  toSun: [-SUN_DIRECTION[0], -SUN_DIRECTION[1], -SUN_DIRECTION[2]] as [number, number, number],
  sunColor: [...LIGHT.sunColor] as [number, number, number],
  upwardLuminance: lum(LIGHT.skyColor) * LOOK.skyIntensity,
};

/** 半精度的位模式 → 数值（只给测试用）。 */
function fromHalf(h: number): number {
  const e = (h >> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return m * 2 ** -24;
  return (1 + m / 1024) * 2 ** (e - 15);
}

describe('环境天空图', () => {
  it('头顶是蓝的，朝太阳的方向更亮更暖，脚下是暖的土色', () => {
    const up = skyRadiance([0, 1, 0], options);
    expect(up[2]).toBeGreaterThan(up[0] * 2);
    const sun = skyRadiance(options.toSun, options);
    const away = skyRadiance([-options.toSun[0], options.toSun[1], -options.toSun[2]], options);
    expect(lum(sun)).toBeGreaterThan(lum(away) * 2);
    expect(sun[0] / sun[2]).toBeGreaterThan(away[0] / away[2]);
    const down = skyRadiance([0, -1, 0], options);
    expect(down[0]).toBeGreaterThan(down[2]);
  });
  it('朝上的面收到的环境光：亮度对齐到纯色天光，颜色偏冷（蓝 > 红）', () => {
    const { upward } = skyField(options, 64, 32);
    expect(lum(upward)).toBeCloseTo(options.upwardLuminance, 4);
    expect(upward[2]).toBeGreaterThan(upward[0] * 1.15);
  });
  it('数据的行序和约定一致：正上方那一行是蓝的', () => {
    const { data } = skyField(options, 64, 32);
    const row = SKY_ENV_TOP_ROW_FIRST ? 0 : 31;
    const k = (row * 64 + 10) * 3;
    expect(data[k + 2]!).toBeGreaterThan(data[k]! * 2);
  });
  it('半精度编码：常用的数来回一趟误差不到千分之一', () => {
    for (const v of [0.001, 0.02, 0.18, 0.5, 1, 1.7, 3.3, 12.5]) expect(fromHalf(toHalf(v)) / v).toBeCloseTo(1, 3);
    expect(toHalf(0)).toBe(0);
    expect(toHalf(1)).toBe(0x3c00);
    expect(toHalf(1e9)).toBe(0x7bff);
  });
  it('资产的尺寸和格式', () => {
    const asset = buildSkyEquirect(options);
    expect(asset.kind).toBe('equirect');
    expect(asset.format).toBe('rgba16float');
    expect(asset.data.length).toBe(SKY_ENV_WIDTH * SKY_ENV_HEIGHT * 8);
  });
});

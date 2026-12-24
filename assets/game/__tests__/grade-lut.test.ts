/**
 * 全图统一的调色表和远处的薄雾：好不好看只能看截图，这里守“暖光冷影的方向没反、鲜艳的颜色没被带偏、主角身上没有雾”。
 */
import { describe, expect, it } from 'vitest';
import { HAZE, hazeAt } from '../environment.ts';
import { buildGradeLut, grade, GRADE_LUT_SIZE } from '../grade-lut.ts';
import type { Rgb } from '../mesh-kit.ts';
import { RARITY_COLORS } from '../../sim/config.ts';
import { TEAM_COLORS } from '../palette.ts';

const srgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Rgb;
const hue = ([r, g, b]: Rgb): number => (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;

describe('暖光冷影', () => {
  it('灰的亮处偏暖、暗处偏冷；纯黑纯白不动；越亮的灰调完还是越亮', () => {
    const light = grade([0.7, 0.7, 0.7]), dark = grade([0.18, 0.18, 0.18]);
    expect(light[0]).toBeGreaterThan(light[2] + 0.03);
    expect(dark[2]).toBeGreaterThan(dark[0] + 0.03);
    expect(grade([0, 0, 0])).toEqual([0, 0, 0]);
    for (const v of grade([1, 1, 1])) expect(v).toBeCloseTo(1, 6);
    let last = -1;
    for (let i = 0; i <= 64; i += 1) {
      const [r, g, b] = grade([i / 64, i / 64, i / 64]), y = 0.299 * r + 0.587 * g + 0.114 * b;
      expect(y).toBeGreaterThan(last);
      last = y;
    }
  });

  it('队伍色和品质色调完还是那个颜色：色相偏不到 9 度', () => {
    for (const c of [...TEAM_COLORS, ...RARITY_COLORS]) {
      const from = srgb(c);
      if (Math.max(...from) - Math.min(...from) < 0.3) continue;
      const turn = Math.abs(((hue(grade(from)) - hue(from) + 540) % 360) - 180);
      expect(turn, c).toBeLessThan(9);
    }
  });

  it('表的格式是引擎收的那一种，角上的两格是纯黑和纯白', () => {
    const lut = buildGradeLut() as unknown as { format: string; colorSpace: string; data: Uint8Array; shape: { extent: unknown } };
    expect([lut.format, lut.colorSpace, lut.data.byteLength]).toEqual(['rgba16float', 'linear', GRADE_LUT_SIZE ** 3 * 8]);
    const half = new Uint16Array(lut.data.buffer);
    expect([...half.slice(0, 4)]).toEqual([0, 0, 0, 0x3c00]);
    expect([...half.slice(-4)].every((v) => Math.abs(v - 0x3c00) <= 1)).toBe(true);
  });
});

describe('远处的薄雾', () => {
  it('主角和画面下半没有雾，画面最上沿最多盖住一成半；滚轮拉远拉近都一样', () => {
    for (const distance of [21, 36, 48]) {
      expect(hazeAt(distance, distance)).toBe(0);
      expect(hazeAt(distance * 0.87, distance)).toBe(0);
      expect(hazeAt(distance * 1.25, distance)).toBeGreaterThan(0.04);
      expect(hazeAt(distance * 1.25, distance)).toBeLessThan(0.15);
    }
    expect(HAZE.near).toBeGreaterThan(1.05);
  });
});

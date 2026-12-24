import { describe, expect, it } from 'vitest';
import { canvasPixels, followScreenPixels } from '../canvas-sharpness.ts';

describe('画满屏幕的真实像素', () => {
  it('系统缩放 125% 的 2560×1440 屏：网页只有 2048×1152，画出来要是 2560×1440；读不到像素比就按 1', () => {
    expect(canvasPixels(2048, 1152, 1.25)).toEqual([2560, 1440]);
    expect(canvasPixels(1920, 1080, 1)).toEqual([1920, 1080]);
    expect(canvasPixels(800, 600, Number.NaN)).toEqual([800, 600]);
  });

  it('宽和高两个上限一起写；没变不重复写；换了像素比会跟上；停下以后不再看', () => {
    const wrote: string[] = [];
    const canvas = { clientWidth: 2048, clientHeight: 1152, setAttribute: (n: string, v: string) => void wrote.push(`${n.includes('width') ? 'w' : 'h'}${v}`) };
    let tick = () => {}, cleared = false;
    const win = { devicePixelRatio: 1.25, setInterval: (fn: () => void) => ((tick = fn), 7), clearInterval: () => void (cleared = true) };
    const stop = followScreenPixels(canvas, win);
    expect(wrote).toEqual(['w2560', 'h1440']);
    tick();
    expect(wrote).toHaveLength(2);
    win.devicePixelRatio = 1;
    tick();
    expect(wrote.slice(2)).toEqual(['w2048', 'h1152']);
    stop();
    expect(cleared).toBe(true);
    expect(() => followScreenPixels(null, win)()).not.toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { parseUrlOptions } from '../url-options.ts';

describe('网址调试参数', () => {
  it('默认都关', () => {
    expect(parseUrlOptions('')).toEqual({ auto: false, speed: null, move: null });
    expect(parseUrlOptions('?foo=1')).toEqual({ auto: false, speed: null, move: null });
  });
  it('auto 只认 1', () => {
    expect(parseUrlOptions('?auto=1').auto).toBe(true);
    expect(parseUrlOptions('?auto=0').auto).toBe(false);
    expect(parseUrlOptions('?auto=true').auto).toBe(false);
  });
  it('speed 限制在 1～16，不是数字就忽略', () => {
    expect(parseUrlOptions('?speed=8').speed).toBe(8);
    expect(parseUrlOptions('?speed=0').speed).toBe(1);
    expect(parseUrlOptions('?speed=100').speed).toBe(16);
    expect(parseUrlOptions('?speed=2.5').speed).toBe(2.5);
    expect(parseUrlOptions('?speed=abc').speed).toBeNull();
    expect(parseUrlOptions('?speed=').speed).toBeNull();
    expect(parseUrlOptions('?auto=1&speed=4')).toEqual({ auto: true, speed: 4, move: null });
  });
  it('move 只认 0 / 1 / 2', () => {
    expect(parseUrlOptions('?move=0').move).toBe(0);
    expect(parseUrlOptions('?move=1').move).toBe(1);
    expect(parseUrlOptions('?move=2').move).toBe(2);
    expect(parseUrlOptions('?move=3').move).toBeNull();
    expect(parseUrlOptions('?move=abc').move).toBeNull();
    expect(parseUrlOptions('?move=').move).toBeNull();
  });
});

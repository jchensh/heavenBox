/** “自动分解”设置：选项文字、截断、本地存储的读写（坏了也不报错）。 */
import { describe, expect, it } from 'vitest';
import {
  AUTO_DISMANTLE_STORAGE_KEY, autoDismantleLabel, autoDismantleOptions, autoDismantleSummary, clampAutoDismantle, loadAutoDismantle, saveAutoDismantle,
  type StorageLike,
} from '../auto-dismantle-setting.ts';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k]! : null), setItem: (k, v) => { data[k] = v; } };
}
const broken: StorageLike = {
  getItem() { throw new Error('denied'); },
  setItem() { throw new Error('quota'); },
};

describe('自动分解：选项', () => {
  it('0 = 关，其余是“低于 某品质”，一共 8 个（0～7）', () => {
    expect(autoDismantleOptions().map((o) => o.label)).toEqual([
      '关', '低于 翠铜', '低于 霜银', '低于 紫晶', '低于 辉金', '低于 龙血', '低于 星陨', '低于 烬冠',
    ]);
    expect(autoDismantleOptions().map((o) => o.below)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(autoDismantleOptions()[0]!.rarity).toBe(-1);
    expect(autoDismantleLabel(3)).toBe('低于 紫晶');
    expect(autoDismantleSummary(0)).toBe('自动分解：关');
    expect(autoDismantleSummary(2)).toBe('自动分解：低于 霜银');
  });
  it('截成 0～7 的整数；坏数据当“关”', () => {
    expect(clampAutoDismantle(9)).toBe(7);
    expect(clampAutoDismantle(-2)).toBe(0);
    expect(clampAutoDismantle(2.6)).toBe(3);
    expect(clampAutoDismantle(Number.NaN)).toBe(0);
    expect(clampAutoDismantle('3')).toBe(0);
    expect(clampAutoDismantle(undefined)).toBe(0);
  });
});

describe('自动分解：记在本地', () => {
  it('存了再读是同一个值', () => {
    const storage = memoryStorage();
    expect(loadAutoDismantle(storage)).toBeNull();
    expect(saveAutoDismantle(storage, 3)).toBe(true);
    expect(storage.data[AUTO_DISMANTLE_STORAGE_KEY]).toBe('3');
    expect(loadAutoDismantle(storage)).toBe(3);
    saveAutoDismantle(storage, 0);
    expect(loadAutoDismantle(storage)).toBe(0);
  });
  it('存的值超范围会被截回来；不是数字当没存过', () => {
    expect(loadAutoDismantle(memoryStorage({ [AUTO_DISMANTLE_STORAGE_KEY]: '42' }))).toBe(7);
    expect(loadAutoDismantle(memoryStorage({ [AUTO_DISMANTLE_STORAGE_KEY]: 'abc' }))).toBeNull();
    expect(loadAutoDismantle(memoryStorage({ [AUTO_DISMANTLE_STORAGE_KEY]: '' }))).toBeNull();
  });
  it('没有存储 / 存储一碰就抛错：不报错，读到 null，存返回 false', () => {
    expect(loadAutoDismantle(null)).toBeNull();
    expect(loadAutoDismantle(undefined)).toBeNull();
    expect(saveAutoDismantle(null, 3)).toBe(false);
    expect(loadAutoDismantle(broken)).toBeNull();
    expect(saveAutoDismantle(broken, 3)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { powerRank, powerRankText } from '../power-rank.ts';

describe('战力排名', () => {
  it('只剩自己：1/1', () => {
    expect(powerRank(300, [])).toEqual({ rank: 1, total: 1 });
  });
  it('数比我强的人：每 3 个数一组 [x, z, 战力]', () => {
    const others = [10, 20, 500, -30, 40, 200, 0, 0, 900];
    expect(powerRank(400, others)).toEqual({ rank: 3, total: 4 });
    expect(powerRank(1000, others)).toEqual({ rank: 1, total: 4 });
    expect(powerRank(100, others)).toEqual({ rank: 4, total: 4 });
  });
  it('并列取靠前的名次；坐标很大也不会被当成战力', () => {
    expect(powerRank(500, [999, 999, 500, 999, 999, 500])).toEqual({ rank: 1, total: 3 });
  });
  it('数组不完整时忽略残缺的那组', () => {
    expect(powerRank(100, [1, 2, 300, 4, 5])).toEqual({ rank: 2, total: 2 });
  });
  it('文字', () => {
    expect(powerRankText({ rank: 3, total: 8 })).toBe('战力排名 3/8');
  });
});

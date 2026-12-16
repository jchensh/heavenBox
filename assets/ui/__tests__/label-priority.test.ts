import { describe, expect, it } from 'vitest';
import {
  FIGHTER_LABEL_MAX, MONSTER_LABEL_MAX, monsterPriority, monsterShowsName, selectLabels, THREAT_RATIO, threatOf,
} from '../label-priority.ts';
import { BOSS_TIER } from '../../sim/config.ts';
import { makeLabel } from './fixtures.ts';

const monster = (id: number, over: Parameters<typeof makeLabel>[0] = {}) => makeLabel({ kind: 'monster', id, name: '棘妖', power: 1, ...over });

describe('危险 / 可击杀', () => {
  it(`对方战力超过我的 ${THREAT_RATIO} 倍 = 危险；我超过对方 ${THREAT_RATIO} 倍 = 可击杀；中间不标`, () => {
    expect(threatOf(1000, 1301)).toBe('danger');
    expect(threatOf(1000, 1300)).toBeNull();
    expect(threatOf(1000, 1000)).toBeNull();
    expect(threatOf(1000, 770)).toBeNull();
    expect(threatOf(1000, 769)).toBe('prey');
  });
  it('战力为 0 也不出错', () => {
    expect(threatOf(0, 0)).toBeNull();
    expect(threatOf(0, 500)).toBe('danger');
  });
});

describe('怪物标签的详略', () => {
  it('小怪和精英不带名字（只有血条）；首领 / 当前目标带名字', () => {
    expect(monsterShowsName({ power: 1, targeted: false })).toBe(false);
    expect(monsterShowsName({ power: 2, targeted: false })).toBe(false);
    expect(monsterShowsName({ power: 2, targeted: true })).toBe(true);
    expect(monsterShowsName({ power: 3, targeted: false })).toBe(false);
    expect(monsterShowsName({ power: 3, targeted: true })).toBe(true);
    // 新加的两档（烬鳞龙裔 / 烬冠禁卫）也是只有血条的精英；只有首领不选中也带名字。
    expect(monsterShowsName({ power: 4, targeted: false })).toBe(false);
    expect(monsterShowsName({ power: 5, targeted: false })).toBe(false);
    expect(monsterShowsName({ power: BOSS_TIER, targeted: false })).toBe(true);
  });
  it('内环一屏全是精英：留下的标签里只有当前目标和首领带名字', () => {
    const orcs = Array.from({ length: 30 }, (_, i) => monster(i, { name: '灰疤兽人', power: 3, sx: 0.5 + i * 0.01 }));
    orcs[7] = { ...orcs[7]!, targeted: true };
    orcs.push(monster(99, { name: '烬冠古龙', power: BOSS_TIER, sx: 0.9 }));
    const out = selectLabels(orcs);
    expect(out).toHaveLength(MONSTER_LABEL_MAX);
    expect(out.filter(monsterShowsName).map((l) => l.id)).toEqual([7, 99]);
  });
  it('精英太多放不下时：档位高的先留（禁卫 > 龙裔 > 兽人），同档再看离画面中心的远近', () => {
    const crowd = [
      ...Array.from({ length: 10 }, (_, i) => monster(i, { name: '灰疤兽人', power: 3, sx: 0.5 + i * 0.001 })),
      ...Array.from({ length: 6 }, (_, i) => monster(100 + i, { name: '烬鳞龙裔', power: 4, sx: 0.8 + i * 0.001 })),
      ...Array.from({ length: 4 }, (_, i) => monster(200 + i, { name: '烬冠禁卫', power: 5, sx: 0.95 + i * 0.001 })),
      monster(300, { name: '棘妖', power: 1, sx: 0.5, hpFraction: 0.2 }),
    ];
    const out = selectLabels(crowd);
    expect(out).toHaveLength(MONSTER_LABEL_MAX);
    expect(out.map((l) => l.id)).toEqual([200, 201, 202, 203, 100, 101, 102, 103, 104, 105, 0, 1, 2, 3]);
    // 小怪之间不看档位，还是只看远近
    const small = selectLabels([monster(1, { power: 2, sx: 0.9 }), monster(2, { power: 1, sx: 0.5 })]);
    expect(small.map((l) => l.id)).toEqual([2, 1]);
  });
  it('优先级：目标 > 首领 > 精英 > 掉过血的 > 满血小怪', () => {
    expect(monsterPriority({ power: 1, targeted: true, hpFraction: 1 })).toBe(0);
    expect(monsterPriority({ power: BOSS_TIER, targeted: false, hpFraction: 1 })).toBe(1);
    expect(monsterPriority({ power: 5, targeted: false, hpFraction: 1 })).toBe(2);
    expect(monsterPriority({ power: 3, targeted: false, hpFraction: 1 })).toBe(2);
    expect(monsterPriority({ power: 1, targeted: false, hpFraction: 0.4 })).toBe(3);
    expect(monsterPriority({ power: 2, targeted: false, hpFraction: 1 })).toBe(4);
  });
});

describe('挑哪些标签来画', () => {
  it('不超过上限时全留：玩家在前，怪物在后', () => {
    const out = selectLabels([monster(1), makeLabel({ id: 2 }), monster(3)]);
    expect(out.map((l) => `${l.kind}:${l.id}`)).toEqual(['fighter:2', 'monster:1', 'monster:3']);
  });
  it(`怪太多：最多 ${MONSTER_LABEL_MAX} 个，目标和首领一定留，离画面中心近的优先`, () => {
    const crowd = Array.from({ length: 40 }, (_, i) => monster(i, { sx: 0.5 + (i + 1) * 0.01, sy: 0.5 }));
    crowd.push(monster(100, { sx: 0.99, sy: 0.99, targeted: true }));
    crowd.push(monster(101, { sx: 0.01, sy: 0.01, power: BOSS_TIER, name: '烬冠古龙' }));
    crowd.push(monster(102, { sx: 0.98, sy: 0.5, hpFraction: 0.5 }));
    const out = selectLabels(crowd);
    expect(out).toHaveLength(MONSTER_LABEL_MAX);
    expect(out.slice(0, 3).map((l) => l.id)).toEqual([100, 101, 102]);
    expect(out.slice(3).map((l) => l.id)).toEqual(Array.from({ length: MONSTER_LABEL_MAX - 3 }, (_, i) => i));
  });
  it(`玩家最多 ${FIGHTER_LABEL_MAX} 个，不会被怪物挤掉`, () => {
    const fighters = Array.from({ length: 12 }, (_, i) => makeLabel({ id: i, sx: 0.5 + i * 0.02 }));
    const monsters = Array.from({ length: 30 }, (_, i) => monster(i));
    const out = selectLabels([...monsters, ...fighters]);
    expect(out.filter((l) => l.kind === 'fighter')).toHaveLength(FIGHTER_LABEL_MAX);
    expect(out.filter((l) => l.kind === 'monster')).toHaveLength(MONSTER_LABEL_MAX);
    expect(out[0]).toMatchObject({ kind: 'fighter', id: 0 });
  });
  it('不改传进来的数组；上限可以调', () => {
    const input = [monster(2, { sx: 0.9 }), monster(1, { sx: 0.5 })];
    const out = selectLabels(input, 8, 1);
    expect(out.map((l) => l.id)).toEqual([1]);
    expect(input.map((l) => l.id)).toEqual([2, 1]);
  });
});

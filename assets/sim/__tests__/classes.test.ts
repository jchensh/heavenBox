/** 职业的纯函数：分职业、流派等级、战力认职业、技能打在哪。 */
import { describe, expect, it } from 'vitest';
import { assignClasses, emptyClassState, hasMainAffix, nextCast, skillConfig, skillReaches, styleTier } from '../classes.ts';
import { AFFIXES, CLASS_IDS, CLASS_MECHANICS, CLASS_SYSTEM, CLASSES, FIGHTER_COUNT, SHOWDOWN } from '../config.ts';
import { computePower, computeStats, powerAfterReplace, previewReplace } from '../gear.ts';
import { createMatch } from '../match.ts';
import type { ClassId, Gear } from '../types.ts';
import { makeItem } from './helpers.ts';

const BARE: Gear = [null, null, null, null];
const count = (list: readonly ClassId[]) => CLASS_IDS.map((id) => list.filter((c) => c === id).length);

describe('分职业', () => {
  it('没人自己选：8 个人每个职业正好 2 个，同一个种子结果一样，不同种子会变', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const a = assignClasses(seed, FIGHTER_COUNT);
      expect(count(a)).toEqual([2, 2, 2, 2]);
      expect(assignClasses(seed, FIGHTER_COUNT)).toEqual(a);
      seen.add(a.join());
    }
    expect(seen.size).toBeGreaterThan(30);
  });

  it('自己选的一定给，其余照样凑成每个职业 2 个', () => {
    for (const pick of CLASS_IDS) {
      const a = assignClasses(9, FIGHTER_COUNT, [pick]);
      expect(a[0]).toBe(pick);
      expect(count(a)).toEqual([2, 2, 2, 2]);
    }
    // 三个人选了同一个（以后联机）：不拦，其余人不再分到它。
    const three = assignClasses(9, FIGHTER_COUNT, ['gale', 'gale', 'gale']);
    expect(three.filter((c) => c === 'gale')).toHaveLength(3);
    expect(three.every((c) => CLASS_IDS.includes(c))).toBe(true);
  });

  it('开局：不要职业时谁都没有；要的时候都有，而且出生点、怪物、随机数和没有职业时一样', () => {
    const plain = createMatch({ seed: 42 });
    expect(plain.fighters.every((f) => f.classId === null)).toBe(true);
    const classed = createMatch({ seed: 42, classes: 'auto', humanClasses: ['mist'] });
    expect(classed.fighters[0]!.classId).toBe('mist');
    expect(classed.fighters.every((f) => f.classId !== null)).toBe(true);
    expect(classed.rngState).toBe(plain.rngState);
    expect(classed.monsters).toEqual(plain.monsters);
    expect(classed.fighters.map((f) => [f.x, f.z])).toEqual(plain.fighters.map((f) => [f.x, f.z]));
    // 初始加成开局就在。
    const f = classed.fighters[0]!;
    expect(f.stats.dodge).toBeCloseTo(CLASSES.mist.base.affix, 6);
    expect(f.hp).toBe(f.stats.maxHp);
  });
});

describe('属性、流派等级和战力', () => {
  it('四个职业的初始加成都算进属性，主词条和装备的加在一起再截上限', () => {
    for (const id of CLASS_IDS) {
      const c = CLASSES[id];
      const plain = computeStats(BARE, 0);
      const s = computeStats(BARE, 0, id);
      expect(s[c.mainAffix]).toBeCloseTo(c.base.affix, 6);
      expect(s.atk).toBe(Math.round(plain.atk * (1 + c.base.atk)));
      expect(s.maxHp).toBe(Math.round(plain.maxHp * (1 + c.base.maxHp)));
      expect(s.speed).toBeCloseTo(plain.speed * (1 + c.base.speed), 2);
      const over: Gear = [makeItem('weapon', 7, [{ kind: c.mainAffix, value: 0.9 }]), null, null, null];
      expect(computeStats(over, 0, id)[c.mainAffix]).toBe(AFFIXES[c.mainAffix].cap);
    }
  });

  it('两道门槛都在上限以内，开局不到第一道', () => {
    for (const id of CLASS_IDS) {
      const c = CLASSES[id];
      expect(c.base.affix).toBeLessThan(c.tierAt[0]);
      expect(c.tierAt[0]).toBeLessThan(c.tierAt[1]);
      expect(c.tierAt[1]).toBeLessThan(AFFIXES[c.mainAffix].cap);
      expect(styleTier(computeStats(BARE, 0, id), id)).toBe(0);
    }
  });

  it('战力认职业：同一件暴击武器，裁锋看着比雾影值钱；掉出门槛的换装会被算成亏', () => {
    const s = createMatch({ seed: 1, humanCount: 8, classes: 'auto', humanClasses: ['cleaver', 'mist'] });
    const [cleaver, mist] = [s.fighters[0]!, s.fighters[1]!];
    const critSword = makeItem('weapon', 4, [{ kind: 'crit', value: 0.05 }]);
    expect(powerAfterReplace(cleaver, critSword) - cleaver.power).toBeGreaterThan(powerAfterReplace(mist, critSword) - mist.power);
    // 身上的暴击刚好过一级门槛；换上一把攻击略高、没有暴击的：没有职业时算涨，裁锋算跌。
    cleaver.gear[0] = makeItem('weapon', 4, [{ kind: 'crit', value: 0.1 }]);
    const plainSword = makeItem('weapon', 4, []);
    plainSword.main.atk += 40;
    const before = computeStats(cleaver.gear, 0, 'cleaver');
    expect(styleTier(before, 'cleaver')).toBe(1);
    const preview = previewReplace(cleaver, plainSword);
    expect(preview.powerAfter).toBeLessThan(preview.powerBefore);
    expect(computePower(computeStats([plainSword, null, null, null], 0))).toBeGreaterThan(computePower(computeStats(cleaver.gear, 0)));
  });

  it('认得出带主词条的装备', () => {
    const item = makeItem('helmet', 3, [{ kind: 'dodge', value: 0.03 }]);
    expect(hasMainAffix(item, 'mist')).toBe(true);
    expect(hasMainAffix(item, 'cleaver')).toBe(false);
    expect(hasMainAffix(item, null)).toBe(false);
  });
});

describe('现在按 Q 会放哪个', () => {
  it('没职业没有；冷却好了是 Q；战意满了、到了骑士才是大招，而且不看 Q 的冷却；前摇中不能再放', () => {
    const s = createMatch({ seed: 1, humanCount: 1, classes: 'auto', humanClasses: ['cleaver'] });
    const f = s.fighters[0]!;
    expect(nextCast(f)?.id).toBe('verdict');
    f.skillCdTicks[1] = 30;
    expect(nextCast(f)).toBeNull();
    f.cls.fury = CLASS_SYSTEM.furyMax;
    expect(nextCast(f)).toBeNull();
    f.realmLevel = CLASS_SYSTEM.ultRealmLevel;
    expect(nextCast(f)?.id).toBe('finale');
    f.cls.cast = { skill: 'finale', ult: true, dirX: 0, dirZ: 1, ticks: 5, totalTicks: 36 };
    expect(nextCast(f)).toBeNull();
    expect(nextCast(createMatch({ seed: 1 }).fighters[0]!)).toBeNull();
  });
});

describe('技能打在哪', () => {
  const hit = (id: Parameters<typeof skillConfig>[0], tx: number, tz: number, r = 0.5, dx = 0, dz = 1) => skillReaches(skillConfig(id), 0, 0, dx, dz, tx, tz, r);
  it('直线：前方长方形，算上目标的半径；背后和两侧打不到', () => {
    expect(hit('verdict', 0, 6.4)).toBe(true);
    expect(hit('verdict', 0, 6.6)).toBe(false);
    expect(hit('verdict', 1.6, 3)).toBe(true);
    expect(hit('verdict', 1.8, 3)).toBe(false);
    expect(hit('verdict', 0, -1)).toBe(false);
    // 转 90 度：朝 +X 放。
    expect(hit('verdict', 5, 0, 0.5, 1, 0)).toBe(true);
    expect(hit('verdict', 0, 5, 0.5, 1, 0)).toBe(false);
  });
  it('圆：四面都一样', () => {
    for (const [x, z] of [[5.4, 0], [0, -5.4], [-3.8, 3.8]] as const) expect(hit('whirl', x, z)).toBe(true);
    expect(hit('whirl', 5.6, 0)).toBe(false);
  });
  it('扇形：左右各 45 度，蹭到边也算；背后不算', () => {
    expect(hit('mist-blade', 0, 6.4)).toBe(true);
    expect(hit('mist-blade', 3, 3.2)).toBe(true);
    expect(hit('mist-blade', 3.5, 3)).toBe(true);
    expect(hit('mist-blade', 5, 1)).toBe(false);
    expect(hit('mist-blade', 0, -2)).toBe(false);
    expect(hit('mist-blade', 0.2, -0.2)).toBe(true);
  });
  it('给自己加状态的大招不直接打人', () => {
    expect(hit('long-gale', 0, 1)).toBe(false);
    expect(hit('thousand-mist', 0, 0)).toBe(false);
  });
});

describe('数值之间的约束', () => {
  it('Q 和大招各有唯一的编号，前摇都看得见；大招前摇不比 Q 短', () => {
    const ids = CLASS_IDS.flatMap((id) => [CLASSES[id].q.id, CLASSES[id].ult.id]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of CLASS_IDS) {
      const { q, ult } = CLASSES[id];
      expect(q.windupSeconds).toBeGreaterThanOrEqual(0.2);
      expect(ult.windupSeconds).toBeGreaterThanOrEqual(q.windupSeconds);
      expect(q.ult).toBe(false);
      expect(ult.ult).toBe(true);
    }
  });
  it('减速叠满以后仍然比决战的风暴快：不会被风暴追上', () => {
    const slowest = Math.max(...CLASS_IDS.map((id) => CLASSES[id].q.slowFraction));
    expect(7 * (1 - slowest) * 1).toBeGreaterThan(SHOWDOWN.stormMaxSpeed * 0.9);
  });
  it('机制表按流派等级写满三档', () => {
    expect(CLASS_MECHANICS.opening.critMultiplier).toHaveLength(3);
    expect(CLASS_MECHANICS.blood.shieldFraction[0]).toBe(0);
    expect(emptyClassState('gale').dashCharges).toBe(2);
    expect(emptyClassState(null).dashCharges).toBe(1);
  });
});

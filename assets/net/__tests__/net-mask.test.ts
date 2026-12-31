/**
 * 遮的规则（net-mask.ts）一条条看：每一档各给什么、粗略版怎么算、事件怎么过滤；
 * 还有“以后把位置改成只给附近”时要走的那条路（absent）：第一版用不到，但代码和测试都得在。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, SLOTS } from '../../sim/config.ts';
import { baseItem } from '../../sim/items.ts';
import type { Fighter, Item, Loot, LootBag, LootingState, MatchState, Rarity, SimEvent, Stats } from '../../sim/types.ts';
import { type EventViewer, NEUTRAL_STATS, cloneValue, filterEvents, hpPercent, lookItem, projectBag, projectFighter, projectGlobals, projectLoot, projectMap, projectMonster, shieldPercent, tierOf } from '../net-mask.ts';
import { applyTick, createReplica } from '../net-replica.ts';
import { createTickShare, createViewerSync } from '../net-sync.ts';
import { ABSENT, FAR, NEAR, SELF, createBaseline, createTiers, eyeOf, projectView, updateTiers } from '../net-view.ts';
import { type ViewPolicy, NEAR_LOOT_DETAIL, VIEW_POLICY } from '../net-view-policy.ts';
import { firstDiff, newMatch, runTo, stepScripted, wire } from './net-fixtures.ts';

const item = (slot: Item['slot'], rarity: number, uid: number): Item => ({
  uid, slot, rarity: rarity as Rarity, main: { maxHp: 11, atk: 22, def: 33, speed: 0.4 }, affixes: [{ kind: 'crit', value: 0.05 }, { kind: 'dodge', value: 0.03 }], score: 777,
});

/** 一个什么都有的角色：穿着带词条的装备、在搜刮、在前摇、带盾带减益。 */
function richFighter(state: MatchState, id: number): Fighter {
  const f = state.fighters[id]!;
  f.gear = [item('weapon', 5, 41), null, item('armor', 2, 42), item('boots', 7, 43)];
  f.stats.maxHp = 2500;
  f.hp = 1234.5;
  f.exp = 321;
  f.kills = 2;
  f.attackCdTicks = 17;
  f.skillCdTicks = [120, 345];
  f.stunTicks = 33;
  f.dashTicks = 4;
  f.dashDx = 0.6;
  f.dashDz = -0.8;
  f.targetKind = 'monster';
  f.targetId = 12;
  f.lastAttackTick = 95;
  f.looting = { sourceKind: 'bag', sourceId: 2, itemUid: 43, windowOpenTick: 80, itemTick: 90, decideTick: 102, moveArmed: true, lastHitTick: 99, handled: 1 };
  f.cls.fury = 77;
  f.cls.cast = { skill: 'verdict', ult: false, dirX: 1, dirZ: 0, ticks: 9, totalTicks: 21 };
  f.cls.shield = 300;
  f.cls.tideTicks = 55;
  f.cls.woundTicks = 120;
  f.cls.slowTicks = 0;
  f.cls.lastSkill = 'verdict';
  f.cls.lastSkillTick = 96;
  f.cls.dashTouched = [3, -2];
  f.brain.goalX = 123;
  f.goal = 'flee';
  f.isBot = true;
  return f;
}

describe('角色的三档', () => {
  const state = newMatch(21);
  state.tick = 100;
  const f = richFighter(state, 4);

  it('近：画面要用的都在；血量是百分比配最大生命 100；装备只剩部位和品质；冷却、属性、战意、在看哪一件都是中性值', () => {
    const seen = projectFighter(f, 'near', state.tick);
    expect(seen).toMatchObject({
      id: 4, name: f.name, classId: f.classId, alive: true, x: f.x, z: f.z, yaw: f.yaw, power: f.power, realmLevel: f.realmLevel,
      hp: 49, stunTicks: 1, dashTicks: 1, dashDx: 0.6, dashDz: -0.8, targetKind: 'monster', targetId: 12, lastAttackTick: 95,
      exp: 0, kills: 0, attackCdTicks: 0, skillCdTicks: [0, 0], isBot: false, goal: 'human',
    });
    expect(seen.stats).toEqual(NEUTRAL_STATS);
    expect(seen.gear).toEqual([baseItem('weapon', 5), null, baseItem('armor', 2), baseItem('boots', 7)]);
    for (const g of seen.gear) if (g !== null) expect(g).toMatchObject({ uid: 0, affixes: [] });
    expect(seen.cls).toMatchObject({ fury: 0, cast: f.cls.cast, shield: 12, tideTicks: 55, woundTicks: 1, slowTicks: 0, lastSkill: 'verdict', lastSkillTick: 96, dashTouched: [] });
    // 在搜刮：只是个空壳，加上“刚挨打”的那一步（一步之前挨的打，还在闪）。
    expect(seen.looting).toEqual({ sourceKind: 'loot', sourceId: -1, itemUid: 0, windowOpenTick: 0, itemTick: 0, decideTick: 0, moveArmed: false, lastHitTick: 99, handled: 0 });
    expect(seen.brain.goalX).toBe(0);
    // 血条的比例：1234.5 / 2500 = 49.38% → 49%（四舍五入，和头顶血条自己的取整一样）。
    expect(seen.hp / seen.stats.maxHp).toBe(0.49);
  });

  it('远：只有全图公开的（位置给到 0.1 米），别的全是中性值', () => {
    const seen = projectFighter(f, 'far', state.tick);
    expect(seen).toMatchObject({ id: 4, name: f.name, classId: f.classId, alive: true, power: f.power, realmLevel: f.realmLevel, deathTick: -1, rank: 0, killedBy: '' });
    expect(seen.x).toBe(Math.round(f.x * 10) / 10);
    expect(seen.z).toBe(Math.round(f.z * 10) / 10);
    expect(seen).toMatchObject({ yaw: 0, moveSpeed: 0, hp: 100, stunTicks: 0, dashTicks: 0, targetKind: 'none', targetId: -1, lastAttackTick: -1, looting: null, gear: [null, null, null, null] });
    expect(seen.cls).toMatchObject({ cast: null, shield: 0, tideTicks: 0, woundTicks: 0, lastSkill: '' });
    // 和这个人身上别的任何数都无关：换一个完全不同的角色，只要公开的那几样相同，结果就相同。
    const other = cloneValue(f);
    Object.assign(other, { hp: 1, yaw: 2, gear: [null, null, null, null], looting: null, stunTicks: 0 });
    expect(projectFighter(other, 'far', state.tick)).toEqual(seen);
    expect(projectFighter(f, 'absent', state.tick)).toEqual(seen);
  });

  it('血量百分比：四舍五入到 1%；没血 0，还有血至少 1；“满血”和“差不到半个百分点”是同一格', () => {
    expect(hpPercent(1000, 1000)).toBe(100);
    expect(hpPercent(1200, 1000)).toBe(100);
    // 少 0.01 点血、少 0.4%：别人看到的都还是 100（以前少一丁点就变 99，等于告诉别人“这只怪被碰过”）。
    expect(hpPercent(999.99, 1000)).toBe(100);
    expect(hpPercent(996, 1000)).toBe(100);
    expect(hpPercent(995, 1000)).toBe(100);
    expect(hpPercent(994.9, 1000)).toBe(99);
    expect(hpPercent(59.99, 60)).toBe(100);
    expect(hpPercent(981, 1000)).toBe(98);
    expect(hpPercent(985, 1000)).toBe(99);
    expect(hpPercent(500.01, 1000)).toBe(50);
    expect(hpPercent(4, 1000)).toBe(1);
    expect(hpPercent(0.001, 1000)).toBe(1);
    // 每一格都至少有半个百分点宽：把 0～100% 细细扫一遍，相邻两次变化之间至少隔 0.5%。
    let last = hpPercent(0.0001, 1000);
    let lastAt = 0;
    for (let hp = 0.25; hp <= 1000; hp += 0.25) {
      const p = hpPercent(hp, 1000);
      if (p === last) continue;
      expect(p).toBe(last + 1);
      if (last > 1) expect(hp - lastAt).toBeGreaterThanOrEqual(10 - 0.25);
      last = p;
      lastAt = hp;
    }
    expect(last).toBe(100);
    // 画面算出来的血条比例和真实的差不超过半个百分点（快没血时至少显示 1%）。
    for (const hp of [1, 7, 33.3, 250, 499, 777.7, 994, 999]) expect(Math.abs(hpPercent(hp, 1000) / 100 - hp / 1000)).toBeLessThanOrEqual(0.0091);
    expect(hpPercent(0, 1000)).toBe(0);
    expect(hpPercent(-5, 1000)).toBe(0);
    expect(hpPercent(NaN, 1000)).toBe(0);
    expect(hpPercent(5, 0)).toBe(100);
    expect(shieldPercent(0, 1000)).toBe(0);
    expect(shieldPercent(123, 1000)).toBe(12);
    expect(shieldPercent(4, 1000)).toBe(0);
    expect(shieldPercent(-1, 1000)).toBe(0);
  });

  it('标准件 = 规则层的 baseItem，每种只有一份，而且改不动', () => {
    for (const slot of SLOTS) for (let r = 0; r < 8; r++) expect(lookItem(slot, r)).toEqual(baseItem(slot, r as Rarity, 0));
    expect(lookItem('helmet', 3)).toBe(lookItem('helmet', 3));
    expect(Object.isFrozen(lookItem('helmet', 3))).toBe(true);
    expect(Object.isFrozen(lookItem('helmet', 3).main)).toBe(true);
    expect(() => { (NEUTRAL_STATS as Stats).atk = 5; }).toThrow();
  });
});

describe('怪', () => {
  const state = newMatch(22);
  const baseline = createBaseline(state, 1);
  runTo(state, 300);

  it('近：朝向、动作、血条；攻击力、营地、冷却、追的是谁都不给', () => {
    const m = cloneValue(state.monsters[10]!);
    Object.assign(m, { hp: m.maxHp * 0.333, targetFighterId: 5, stunTicks: 40, attackCdTicks: 12, returning: true, lastAttackTick: 250, yaw: 1.25, moveSpeed: 3.5 });
    const seen = projectMonster(m, 'near');
    expect(seen).toMatchObject({ id: 10, tier: m.tier, alive: true, x: m.x, z: m.z, yaw: 1.25, moveSpeed: 3.5, hp: 33, maxHp: 100, speed: m.speed, radius: m.radius, lastAttackTick: 250 });
    expect(seen).toMatchObject({ atk: 0, homeX: 0, homeZ: 0, targetFighterId: 0, returning: false, attackCdTicks: 0, stunTicks: 1, stunImmuneTicks: 0 });
    expect(projectMonster({ ...m, targetFighterId: -1, stunTicks: 0 }, 'near')).toMatchObject({ targetFighterId: -1, stunTicks: 0 });
  });

  it('远：就是开局那条记录，只换掉死活、代数和（0.1 米的）位置；没动过的怪和开局记录只差位置取整', () => {
    const m = cloneValue(state.monsters[10]!);
    Object.assign(m, { hp: 1, yaw: 3, moveSpeed: 9, lastAttackTick: 222, x: m.x + 7.777, alive: false, deathTick: 280 });
    const seen = projectMonster(m, 'far', baseline.monsters[10]);
    const start = baseline.monsters[10]!;
    expect(seen).toEqual({ ...start, alive: false, x: Math.round(m.x * 10) / 10, z: Math.round(m.z * 10) / 10 });
    expect(seen.deathTick).toBe(-1);
    expect(seen.hp).toBe(100);
  });

  it('首领：传哪一档都按近给；巢穴位置公开（普通怪的营地不给）', () => {
    const boss = state.monsters[state.monsters.length - 1]!;
    expect(boss.tier).toBe(BOSS_TIER);
    const seen = projectMonster(boss, 'far', baseline.monsters[boss.id]);
    expect(seen).toEqual(projectMonster(boss, 'near'));
    expect(seen).toMatchObject({ x: boss.x, z: boss.z, yaw: boss.yaw, homeX: boss.homeX, homeZ: boss.homeZ, generation: 1, atk: 0, maxHp: 100 });
    const normal = state.monsters.find((m) => m.homeX !== 0)!;
    expect(projectMonster(normal, 'near').homeX).toBe(0);
  });
});

describe('散装备和遗物', () => {
  const loot: Loot = { id: 7, alive: true, x: 12.5, z: -3.25, item: item('helmet', 6, 501) };
  const bag: LootBag = { id: 3, alive: true, x: 1, z: 2, ownerId: 5, ownerName: '托尔格', items: [item('weapon', 2, 601), item('armor', 6, 602), item('boots', 4, 603)] };

  it('散装备：远近都只有位置、部位、品质；到跟前才是整件；absent = 不存在', () => {
    for (const tier of ['far', 'near'] as const) expect(projectLoot(loot, tier)).toEqual({ id: 7, alive: true, x: 12.5, z: -3.25, item: baseItem('helmet', 6) });
    expect(projectLoot(loot, 'self')).toEqual(loot);
    expect(projectLoot(loot, 'self').item).not.toBe(loot.item);
    expect(projectLoot(loot, 'absent')).toEqual({ id: 7, alive: false, x: 0, z: 0, item: baseItem('weapon', 0) });
  });

  it('遗物：远 = 几件 + 最好的品质；近 = 每件的品质；到跟前 = 最上面那件和自己正在看的那件是整件；absent = 空包', () => {
    expect(projectBag(bag, 'far')).toEqual({ id: 3, alive: true, x: 1, z: 2, ownerId: 5, ownerName: '托尔格', items: [baseItem('weapon', 6), baseItem('weapon', 6), baseItem('weapon', 6)] });
    expect(projectBag(bag, 'near').items).toEqual([baseItem('weapon', 2), baseItem('armor', 6), baseItem('boots', 4)]);
    expect(projectBag(bag, 'self').items).toEqual([bag.items[0], baseItem('armor', 6), baseItem('boots', 4)]);
    const looking: LootingState = { sourceKind: 'bag', sourceId: 3, itemUid: 603, windowOpenTick: 1, itemTick: 1, decideTick: 1, moveArmed: true, lastHitTick: -1, handled: 0 };
    expect(projectBag(bag, 'self', looking).items).toEqual([bag.items[0], baseItem('armor', 6), bag.items[2]]);
    // 在看的是别的包 / 散装备：不算。
    expect(projectBag(bag, 'self', { ...looking, sourceId: 4 }).items[2]).toEqual(baseItem('boots', 4));
    expect(projectBag(bag, 'self', { ...looking, sourceKind: 'loot' }).items[2]).toEqual(baseItem('boots', 4));
    // 近处的人就算传了“在看”，也不会多给。
    expect(projectBag(bag, 'near', looking).items).toEqual([baseItem('weapon', 2), baseItem('armor', 6), baseItem('boots', 4)]);
    expect(projectBag(bag, 'absent', looking)).toEqual({ id: 3, alive: false, x: 0, z: 0, ownerId: -1, ownerName: '', items: [] });
  });

  it('档位：走到够得着的距离加半米以内、或者正在搜刮它，才是 self；自己倒下了就没有“跟前”', () => {
    const state = newMatch(23);
    const own = state.fighters[0]!;
    const eye = eyeOf(0, 16 / 9);
    state.loot.push({ ...loot, id: 0, x: own.x + NEAR_LOOT_DETAIL - 0.1, z: own.z }, { ...loot, id: 1, x: own.x + NEAR_LOOT_DETAIL + 0.3, z: own.z }, { ...loot, id: 2, x: own.x + 4.4, z: own.z });
    state.bags.push({ ...bag, id: 0, x: own.x, z: own.z + 2 }, { ...bag, id: 1, x: own.x + 20, z: own.z }, { ...bag, id: 2, x: own.x + 200, z: own.z });
    const tiers = createTiers(state, 0);
    updateTiers(tiers, state, eye);
    expect(tiers.loot).toEqual([SELF, FAR, FAR]);
    expect(tiers.bags).toEqual([SELF, NEAR, FAR]);
    // 已经是 self 的，要再远 1 米才收回。
    state.loot[0]!.x = own.x + NEAR_LOOT_DETAIL + 0.3;
    updateTiers(tiers, state, eye);
    expect(tiers.loot).toEqual([SELF, FAR, FAR]);
    state.loot[0]!.x = own.x + NEAR_LOOT_DETAIL + 1.1;
    updateTiers(tiers, state, eye);
    expect(tiers.loot).toEqual([FAR, FAR, FAR]);
    // 正在搜刮 4.4 米外的那一件（被挤开了，窗口还开着）：照样是整件。
    own.looting = { sourceKind: 'loot', sourceId: 2, itemUid: 501, windowOpenTick: 1, itemTick: 1, decideTick: 1, moveArmed: true, lastHitTick: -1, handled: 0 };
    updateTiers(tiers, state, eye);
    expect(tiers.loot).toEqual([FAR, FAR, SELF]);
    // 倒下：什么都只是公开的那一档。
    own.alive = false;
    own.deathTick = state.tick;
    updateTiers(tiers, state, eye);
    expect(tiers.loot).toEqual([FAR, FAR, FAR]);
    expect(tiers.bags[0]).toBe(NEAR);
  });
});

describe('角色和怪按距离定档', () => {
  it('updateTiers 和 tierOf 是同一条规则：进视野按半径，已经在近处的要出了外圈才算远；自己永远是 self，首领永远是 near', () => {
    const state = newMatch(26);
    const eye = eyeOf(0, 16 / 9);
    const own = state.fighters[0]!;
    const boss = state.monsters[state.monsters.length - 1]!;
    const tiers = createTiers(state, 0);
    // 把 1～7 号角色和前 7 只怪摆在视野边上的各个距离，来回挪几轮。
    const offsets = [-6, -0.01, 0.01, 2, 3.99, 4.01, 9];
    for (let round = 0; round < 6; round++) {
      const before = { fighters: tiers.fighters.slice(), monsters: tiers.monsters.slice() };
      for (let i = 0; i < 7; i++) {
        const d = eye.enter + offsets[(i + round * 3) % offsets.length]!;
        const angle = i * 0.9 + round;
        Object.assign(state.fighters[i + 1]!, { x: own.x + Math.sin(angle) * d, z: own.z + Math.cos(angle) * d });
        Object.assign(state.monsters[i]!, { x: own.x - Math.sin(angle) * d, z: own.z - Math.cos(angle) * d });
      }
      updateTiers(tiers, state, eye);
      expect(tiers.fighters[0]).toBe(SELF);
      expect(tiers.monsters[boss.id]).toBe(NEAR);
      for (let i = 0; i < 7; i++) {
        const f = state.fighters[i + 1]!;
        const m = state.monsters[i]!;
        const name = (code: number) => (code >= NEAR ? 'near' : 'far');
        expect(name(tiers.fighters[f.id]!)).toBe(tierOf((f.x - own.x) ** 2 + (f.z - own.z) ** 2, name(before.fighters[f.id]!), eye.enter, eye.leave));
        expect(name(tiers.monsters[m.id]!)).toBe(tierOf((m.x - own.x) ** 2 + (m.z - own.z) ** 2, name(before.monsters[m.id]!), eye.enter, eye.leave));
      }
    }
    // 两种结果都出现过（不然等于没测）。
    expect(new Set(Array.from(tiers.fighters)).size).toBeGreaterThan(2);
  });
});

describe('全局和地图', () => {
  it('种子换成对局编号，随机数状态和装备编号是 0，出生点是空的；圈和决战原样', () => {
    const state = newMatch(24);
    runTo(state, 50);
    const g = projectGlobals(state, 9001);
    expect(g).toEqual({ seed: 9001, tick: 50, phase: 'running', winnerId: -1, nextItemUid: 0, circle: state.circle, showdown: null, rngState: 0 });
    expect(g.circle).not.toBe(state.circle);
    const map = projectMap(state.map, 9001);
    expect(map.seed).toBe(9001);
    expect(map.spawnPoints).toEqual([]);
    expect(map.obstacles).toBe(state.map.obstacles);
    expect(map.radius).toBe(state.map.radius);
    expect(map.terrain).toBe('world');
  });
});

describe('事件过滤', () => {
  const state = newMatch(25);
  /** 4 号看得见 1 号角色和 10 号怪，看不见 2 号角色和 20 号怪。 */
  const viewer: EventViewer = { seat: 4, seesFighter: (id) => id === 4 || id === 1, seesMonster: (id) => id === 10 };
  const flags = { crit: true, dodged: false, combo: false, counter: false, stun: false };
  const attack = (attackerKind: 'fighter' | 'monster', attackerId: number, targetKind: 'fighter' | 'monster', targetId: number, lifesteal = 0): SimEvent =>
    ({ type: 'attack', attackerKind, attackerId, targetKind, targetId, damage: 321, x: 1, z: 2, skill: false, ...flags, lifesteal });
  const one = (e: SimEvent) => filterEvents([e], state, viewer);
  const stats = state.fighters[0]!.stats;
  const gem = item('weapon', 6, 900);

  it('出手：自己打的原样；打自己的带伤害、对方吸了多少只留有没有；看得见的别人只有动作（伤害 0，吸血只留有没有）；看不见的不发', () => {
    expect(one(attack('fighter', 4, 'monster', 20, 55))).toEqual([attack('fighter', 4, 'monster', 20, 55)]);
    expect(one(attack('fighter', 4, 'fighter', 2, 55))).toEqual([attack('fighter', 4, 'fighter', 2, 55)]);
    expect(one(attack('monster', 20, 'fighter', 4))).toEqual([attack('monster', 20, 'fighter', 4)]);
    // 挨了 2 号一下：伤害 321 照给；他吸了 19 点（19 ÷ 321 就是他的吸血属性）只给“吸了”。
    expect(one(attack('fighter', 2, 'fighter', 4, 19))).toEqual([{ ...attack('fighter', 2, 'fighter', 4), lifesteal: 1 }]);
    expect(one(attack('fighter', 1, 'fighter', 4, 0.4))).toEqual([{ ...attack('fighter', 1, 'fighter', 4), lifesteal: 1 }]);
    expect(one(attack('fighter', 1, 'fighter', 4, 0))).toEqual([attack('fighter', 1, 'fighter', 4, 0)]);
    expect(one(attack('fighter', 1, 'fighter', 2, 55))).toEqual([{ ...attack('fighter', 1, 'fighter', 2), damage: 0, lifesteal: 1 }]);
    expect(one(attack('fighter', 2, 'monster', 10))).toEqual([{ ...attack('fighter', 2, 'monster', 10), damage: 0, lifesteal: 0 }]);
    expect(one(attack('fighter', 2, 'monster', 20))).toEqual([]);
    expect(one(attack('monster', 20, 'fighter', 2))).toEqual([]);
  });

  it('技能、冲刺、前摇、职业机制：看得见那个人才发', () => {
    const near: SimEvent[] = [
      { type: 'whirlwind', fighterId: 1, x: 0, z: 0 }, { type: 'dash', fighterId: 1, x: 0, z: 0 },
      { type: 'cast-start', fighterId: 1, skill: 'skim', ult: false, x: 0, z: 0, dirX: 1, dirZ: 0, seconds: 0.2 },
      { type: 'cast-release', fighterId: 1, skill: 'skim', ult: false, x: 0, z: 0, dirX: 1, dirZ: 0 },
      { type: 'class-proc', fighterId: 1, proc: 'gust', x: 0, z: 0 },
    ];
    expect(filterEvents(near, state, viewer)).toEqual(near);
    expect(filterEvents(near.map((e) => ({ ...e, fighterId: 2 }) as SimEvent), state, viewer)).toEqual([]);
  });

  it('只给当事人的：搜刮窗口、取消前摇、大招就绪、流派档位', () => {
    const mine: SimEvent[] = [
      { type: 'loot-open', fighterId: 4, sourceKind: 'loot', sourceId: 1, itemUid: 5, first: true },
      { type: 'loot-dismantle', fighterId: 4, sourceKind: 'loot', sourceId: 1, item: gem, exp: 9, auto: false },
      { type: 'loot-taken-by-other', fighterId: 4, byFighterId: 1, item: gem },
      { type: 'loot-close', fighterId: 4, reason: 'moved' },
      { type: 'cast-cancel', fighterId: 4, skill: 'skim', ult: false },
      { type: 'ult-ready', fighterId: 4 },
      { type: 'style-tier', fighterId: 4, from: 0, to: 1 },
    ];
    expect(filterEvents(mine, state, viewer)).toEqual(mine);
    // 别人的（哪怕就站在旁边）一条都不发。
    expect(filterEvents(mine.map((e) => ({ ...e, fighterId: 1 }) as SimEvent), state, viewer)).toEqual([]);
  });

  it('换装备、升阶位：自己的原样；看得见的别人只剩外观', () => {
    const replace: SimEvent = { type: 'loot-replace', fighterId: 4, sourceKind: 'bag', sourceId: 3, item: gem, replaced: item('weapon', 1, 5), expGained: 12, powerBefore: 500, powerAfter: 650, statsBefore: stats, statsAfter: stats };
    expect(one(replace)).toEqual([replace]);
    expect(one({ ...replace, fighterId: 1 })).toEqual([{
      type: 'loot-replace', fighterId: 1, sourceKind: 'loot', sourceId: -1, item: baseItem('weapon', 6), replaced: null, expGained: 0, powerBefore: 0, powerAfter: 1, statsBefore: NEUTRAL_STATS, statsAfter: NEUTRAL_STATS,
    }]);
    expect((one({ ...replace, fighterId: 1, powerAfter: 400 })[0] as { powerAfter: number }).powerAfter).toBe(0);
    expect(one({ ...replace, fighterId: 2 })).toEqual([]);
    const realm: SimEvent = { type: 'realm-up', fighterId: 4, level: 3, major: true, powerBefore: 500, powerAfter: 650, statsBefore: stats, statsAfter: stats, x: 5, z: 6 };
    expect(one(realm)).toEqual([realm]);
    expect(one({ ...realm, fighterId: 1 })).toEqual([{ type: 'realm-up', fighterId: 1, level: 3, major: true, powerBefore: 0, powerAfter: 0, statsBefore: NEUTRAL_STATS, statsAfter: NEUTRAL_STATS, x: 5, z: 6 }]);
    expect(one({ ...realm, fighterId: 2 })).toEqual([]);
  });

  it('倒下：全员都知道是谁、被谁；看不见的人拿到的位置只有远处本来就公开的精度（0.1 米），不带遗物编号', () => {
    const death: SimEvent = { type: 'fighter-death', fighterId: 1, killerKind: 'fighter', killerId: 2, killerName: '赛琳', rank: 5, x: 30.123456, z: -40.987654, bagId: 2 };
    expect(one(death)).toEqual([death]);
    // 不能填 (0, 0)：画面会照这个位置放一团倒地的烟，填 0 就放到了地图正中（首领的王座那里）。
    expect(one({ ...death, fighterId: 2 })).toEqual([{ ...death, fighterId: 2, x: 30.1, z: -41, bagId: -1 }]);
    expect(one({ ...death, fighterId: 4 })).toEqual([{ ...death, fighterId: 4 }]);
    // 和远处那个人的记录里给的位置是同一个取法。
    const far = projectFighter({ ...state.fighters[2]!, x: 30.123456, z: -40.987654 }, 'far', 0);
    expect([far.x, far.z]).toEqual([30.1, -41]);
    // 以后字段表把角色的位置改成“只给附近”（远处不给）：这里跟着变回 0，不会漏。
    const foggy: ViewPolicy = { ...VIEW_POLICY, fighter: VIEW_POLICY.fighter.map((r) => (r.path === 'x' || r.path === 'z' ? { path: r.path, tier: 'near' as const, why: r.why } : r)) };
    expect(filterEvents([{ ...death, fighterId: 2 }], state, viewer, foggy)).toEqual([{ ...death, fighterId: 2, x: 0, z: 0, bagId: -1 }]);
  });

  it('怪倒下：看得见的、自己打死的才发；首领全员都发', () => {
    const dead: SimEvent = { type: 'monster-death', monsterId: 10, tier: 2, killerFighterId: 2, x: 1, z: 1 };
    expect(one(dead)).toEqual([dead]);
    expect(one({ ...dead, monsterId: 20 })).toEqual([]);
    expect(one({ ...dead, monsterId: 20, killerFighterId: 4 })).toEqual([{ ...dead, monsterId: 20, killerFighterId: 4 }]);
    expect(one({ ...dead, monsterId: 1592, tier: BOSS_TIER })).toEqual([{ ...dead, monsterId: 1592, tier: BOSS_TIER }]);
  });

  it('掉落：只告诉打死怪的人，而且只带部位和品质；遗物掉落的明细、余烬从不发', () => {
    const drop: SimEvent = { type: 'loot-drop', lootId: 9, item: gem, x: 3, z: 4, killerFighterId: 4 };
    expect(one(drop)).toEqual([{ ...drop, item: baseItem('weapon', 6) }]);
    expect(one({ ...drop, killerFighterId: 1 })).toEqual([]);
    expect(one({ type: 'bag-drop', bagId: 1, ownerId: 4, itemCount: 3, bestRarity: 5, x: 0, z: 0 })).toEqual([]);
    expect(one({ type: 'exp-gain', fighterId: 4, amount: 5, source: 'dismantle', exp: 50, realmLevel: 1 })).toEqual([]);
  });

  it('全场的：首领出现、缩圈、决战、结束；认不出来的事件不发', () => {
    const global: SimEvent[] = [
      { type: 'boss-spawn', monsterId: 1592, generation: 2, x: 0, z: 0, maxHp: 9, atk: 9 },
      { type: 'circle-shrink-start', phase: 1, toRadius: 200 }, { type: 'circle-shrink-end', phase: 1, radius: 200 },
      { type: 'showdown', stage: 'warning', fighterIds: [1, 2], radius: 50, toRadius: 20, seconds: 10 },
      { type: 'match-end', winnerId: 2 },
    ];
    expect(filterEvents(global, state, viewer)).toEqual(global);
    expect(one({ type: 'future-thing', secret: 1 } as unknown as SimEvent)).toEqual([]);
  });

  it('不改原来的事件', () => {
    const e = attack('fighter', 1, 'fighter', 2, 55);
    const copy = cloneValue(e);
    one(e);
    expect(e).toEqual(copy);
  });
});

describe('以后要把位置改成“只给附近”时：改表就行（absent 这条路）', () => {
  /** 一张改过的表：散装备和遗物的一切（连位置）都只给附近的人；怪的位置远处不给。 */
  const hide = (rows: ViewPolicy['loot'], names: readonly string[]) => rows.map((r) => (names.includes(r.path) ? { ...r, tier: r.tier === 'far' ? 'near' as const : r.tier, coarse: r.coarse === undefined ? undefined : { near: r.coarse.near ?? r.coarse.far } } : r));
  const foggy: ViewPolicy = {
    ...VIEW_POLICY,
    loot: hide(VIEW_POLICY.loot, ['alive', 'x', 'z', 'item']),
    bag: hide(VIEW_POLICY.bag, ['alive', 'x', 'z', 'ownerId', 'ownerName', 'items']),
    monster: VIEW_POLICY.monster.map((r) => (r.path === 'x' || r.path === 'z' ? { path: r.path, tier: 'near' as const, why: r.why } : r)),
  };

  it('视野外的散装备和遗物看起来不存在；走近了才出现；复制品仍然每一步等于定义', { timeout: 60_000 }, () => {
    const state = newMatch(20261231);
    const baseline = createBaseline(state, 6, foggy);
    runTo(state, 3000);
    const seat = 0;
    const eye = eyeOf(seat, 16 / 9);
    const sync = createViewerSync({ seat, aspect: 16 / 9, baseline, farRefreshTicks: { fighter: 1, monster: 1 } });
    let share = createTickShare(state, baseline);
    const base = wire(sync.begin(state, share));
    const replica = createReplica(base, foggy);
    const tiers = createTiers(state, seat);
    updateTiers(tiers, state, eye, 0, foggy);
    expect(firstDiff({ ...replica, events: [] }, { ...projectView(state, tiers, seat, baseline), events: [] })).toBe('');

    const everAbsent = new Set<number>();
    const appeared = new Set<number>();
    for (let t = 0; t < 2400; t++) {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
      expect(applyTick(replica, wire(sync.tick(state, share)))).toBeNull();
      updateTiers(tiers, state, eye, 0, foggy);
      if (t % 20 === 0 || t > 2380) {
        const want = projectView(state, tiers, seat, baseline);
        if (firstDiff(replica, want) !== '') throw new Error(`第 ${state.tick} 步：${firstDiff(replica, want)}`);
      }
      const own = state.fighters[seat]!;
      for (let i = 0; i < state.loot.length; i++) {
        const real = state.loot[i]!;
        const seen = replica.loot[i]!;
        if (tiers.loot[i] === ABSENT) {
          everAbsent.add(i);
          // 不存在：不是“停在某处”，而是没有（画面层第一次见到活的才会记它的位置）。
          if (seen.alive || seen.x !== 0 || seen.z !== 0 || seen.item.rarity !== 0) throw new Error(`第 ${state.tick} 步：视野外的散装备 ${i} 露出来了`);
          if (Math.hypot(real.x - own.x, real.z - own.z) <= eye.enter) throw new Error(`第 ${state.tick} 步：散装备 ${i} 明明在视野里却不存在`);
        } else if (everAbsent.has(i) && seen.alive) {
          appeared.add(i);
          if (seen.x !== real.x || seen.item.rarity !== real.item.rarity) throw new Error(`第 ${state.tick} 步：散装备 ${i} 出现时位置不对`);
        }
      }
    }
    expect(replica.loot.length).toBe(state.loot.length);
    expect(everAbsent.size).toBeGreaterThan(20);
    expect(appeared.size).toBeGreaterThan(0);
    // 怪：远处的位置不再更新（停在开局的位置），死活照旧公开。
    const farMonster = state.monsters.find((m) => tiers.monsters[m.id] === FAR && m.alive && (m.x !== baseline.monsters[m.id]!.x || m.z !== baseline.monsters[m.id]!.z));
    if (farMonster !== undefined) expect(replica.monsters[farMonster.id]).toMatchObject({ x: baseline.monsters[farMonster.id]!.x, z: baseline.monsters[farMonster.id]!.z, alive: true });
    // 底稿里也没有视野外的掉落。
    expect(base.loot.filter((l) => l.alive).every((l) => Math.hypot(l.x - base.fighters[seat]!.x, l.z - base.fighters[seat]!.z) <= eye.leave)).toBe(true);
  });
});

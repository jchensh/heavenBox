/**
 * 掉落：怪物掉散件（品质按档位）、玩家死亡掉遗物；以及“没有任何自动拾取”。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, MONSTER_TIERS, RARITY_COUNT, SLOTS, TICKS_PER_SECOND } from '../config.ts';
import { killFighter } from '../damage.ts';
import { baseItem } from '../items.ts';
import { dropFighterBag, dropItem, dropMonsterLoot } from '../loot.ts';
import { createMatch, stepMatch } from '../match.ts';
import { arena, equipBase, inp, placeLoot } from './helpers.ts';

describe('没有自动拾取', () => {
  it('从掉落物上走过去、站在上面不动：装备、余烬、战力都不变，东西还在地上', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const loot = placeLoot(state, f.x + 6, f.z, baseItem('weapon', 7, 1));
    // 往前走 12 米（穿过掉落物），再走回来站在它上面 2 秒。
    for (let i = 0; i < 100; i++) stepMatch(state, [inp({ moveX: 1 })]);
    expect(f.x).toBeGreaterThan(loot.x + 3);
    while (f.x > loot.x) stepMatch(state, [inp({ moveX: -1 })]);
    for (let i = 0; i < 2 * TICKS_PER_SECOND; i++) stepMatch(state, [inp()]);
    expect(Math.hypot(f.x - loot.x, f.z - loot.z)).toBeLessThan(0.5);
    expect(loot.alive).toBe(true);
    expect(f.gear).toEqual([null, null, null, null]);
    expect(f.exp).toBe(0);
    expect(f.power).toBe(300);
    expect(f.looting).toBeNull();
  });

  it('站在遗物上也一样', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const victim = state.fighters[1]!;
    equipBase(victim, 'weapon', 5, 1);
    victim.x = f.x + 1;
    victim.z = f.z;
    killFighter(state, victim, 'circle', -1);
    for (let i = 0; i < 2 * TICKS_PER_SECOND; i++) stepMatch(state, [inp()]);
    expect(state.bags[0]!.items.length).toBe(1);
    expect(f.gear).toEqual([null, null, null, null]);
    expect(f.power).toBe(300);
  });
});

describe('怪物掉落', () => {
  it('dropItem：散在尸体周围，id 等于下标，事件里带完整装备和击杀者', () => {
    const state = createMatch({ seed: 4, humanCount: 0 });
    for (let i = 0; i < 20; i++) {
      state.events.length = 0;
      const item = baseItem(SLOTS[i % 4]!, 2, 100 + i);
      const loot = dropItem(state, 10, 5, item, 3);
      expect(loot).toBe(state.loot[i]);
      expect(loot).toMatchObject({ id: i, alive: true, item });
      const d = Math.hypot(loot.x - 10, loot.z - 5);
      expect(d).toBeGreaterThan(0.5);
      expect(d).toBeLessThan(4.5);
      expect(state.events).toEqual([{ type: 'loot-drop', lootId: i, item, x: loot.x, z: loot.z, killerFighterId: 3 }]);
    }
  });

  it('掉率和品质分布符合配置（每档杀几千只统计）；件数对；装备是掷出来的完整数据', () => {
    const state = createMatch({ seed: 4, humanCount: 0 });
    const lines: string[] = [];
    for (const cfg of MONSTER_TIERS) {
      const m = state.monsters.find((x) => x.tier === cfg.tier)!;
      const counts = Array.from({ length: RARITY_COUNT }, () => 0);
      let dropped = 0;
      const kills = cfg.tier === BOSS_TIER ? 2000 : 5000;
      for (let i = 0; i < kills; i++) {
        const before = state.loot.length;
        dropMonsterLoot(state, m, 2);
        const n = state.loot.length - before;
        expect(n === 0 || n === cfg.dropCount).toBe(true);
        if (n > 0) dropped++;
        for (let k = before; k < state.loot.length; k++) {
          const item = state.loot[k]!.item;
          counts[item.rarity]!++;
          expect(cfg.dropRarityWeights[item.rarity]!).toBeGreaterThan(0);
          expect(item.uid).toBeGreaterThan(0);
          expect(item.score).toBeGreaterThan(0);
        }
      }
      const total = counts.reduce((a, b) => a + b, 0);
      expect(dropped / kills).toBeGreaterThan(cfg.dropChance - 0.03);
      expect(dropped / kills).toBeLessThan(cfg.dropChance + 0.03);
      for (let r = 0; r < RARITY_COUNT; r++) {
        const share = counts[r]! / total;
        const w = cfg.dropRarityWeights[r]!;
        expect(Math.abs(share - w), `${cfg.name} 品质 ${r}`).toBeLessThan(0.02 + w * 0.1);
      }
      lines.push(`${cfg.name}：掉率 ${((dropped / kills) * 100).toFixed(1)}%，品质 ${counts.map((c) => ((c / total) * 100).toFixed(1) + '%').join(' / ')}`);
    }
    console.log('\n实测掉落（粗铁 … 烬冠）：\n' + lines.join('\n') + '\n');
    // 四个部位一样常见。
    const slots = SLOTS.map((s) => state.loot.filter((l) => l.item.slot === s).length / state.loot.length);
    for (const share of slots) expect(Math.abs(share - 0.25)).toBeLessThan(0.02);
    // uid 不重复。
    expect(new Set(state.loot.map((l) => l.item.uid)).size).toBe(state.loot.length);
  });

  it('配置自洽：掉率在 0～1，品质权重 8 项且和为 1，越靠内的怪掉得越好，最高两档很稀有', () => {
    let prevAvg = -1;
    for (const cfg of MONSTER_TIERS) {
      expect(cfg.dropChance).toBeGreaterThan(0);
      expect(cfg.dropChance).toBeLessThanOrEqual(1);
      expect(cfg.dropRarityWeights.length).toBe(RARITY_COUNT);
      expect(cfg.dropRarityWeights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      const avg = cfg.dropRarityWeights.reduce((a, w, r) => a + w * r, 0);
      expect(avg).toBeGreaterThan(prevAvg);
      prevAvg = avg;
    }
    expect(MONSTER_TIERS.length).toBe(BOSS_TIER);
    const [slime, wolf, gargoyle, dragonkin, guard, boss] = MONSTER_TIERS.map((c) => c.dropRarityWeights);
    // 最外环只出低档；第二环最高到辉金；星陨 / 烬冠只有里面三环（极小概率）和首领出。
    expect(slime!.slice(3).every((w) => w === 0)).toBe(true);
    expect(wolf!.slice(5).every((w) => w === 0)).toBe(true);
    expect(gargoyle![6]! + gargoyle![7]!).toBeLessThan(0.02);
    // 新的两档：比上一档好一截，但最高两档仍然是“百里挑一”，而且每件的概率不到首领的三分之一（首领才值得打）。
    expect(dragonkin![6]! + dragonkin![7]!).toBeLessThan(0.02);
    expect(guard![6]! + guard![7]!).toBeLessThan(0.03);
    expect(dragonkin![6]! + dragonkin![7]!).toBeGreaterThan(gargoyle![6]! + gargoyle![7]!);
    expect(guard![6]! + guard![7]!).toBeGreaterThan(dragonkin![6]! + dragonkin![7]!);
    expect(guard![6]! + guard![7]!).toBeLessThan((boss![6]! + boss![7]!) / 3);
    // 烬鳞龙裔不出粗铁 / 翠铜，辉金以上超过六成；烬冠禁卫不出霜银以下，龙血以上过半。
    expect(dragonkin!.slice(0, 2).every((w) => w === 0)).toBe(true);
    expect(dragonkin!.slice(4).reduce((a, b) => a + b, 0)).toBeGreaterThan(0.6);
    expect(guard!.slice(0, 3).every((w) => w === 0)).toBe(true);
    expect(guard!.slice(5).reduce((a, b) => a + b, 0)).toBeGreaterThan(0.5);
    expect(boss![6]! + boss![7]!).toBeLessThan(0.25);
    expect(boss![7]!).toBeLessThanOrEqual(0.05);
    expect(boss!.slice(0, 4).every((w) => w === 0)).toBe(true);
    // 普通怪越往里掉率越高；原来三档的掉率和权重这一轮没有动（产品要求）。
    for (let t = 1; t < BOSS_TIER - 1; t++) expect(MONSTER_TIERS[t]!.dropChance).toBeGreaterThan(MONSTER_TIERS[t - 1]!.dropChance);
    expect(MONSTER_TIERS.slice(0, 3).map((c) => c.dropChance)).toEqual([0.24, 0.28, 0.36]);
    expect(slime).toEqual([0.7, 0.27, 0.03, 0, 0, 0, 0, 0]);
    expect(wolf).toEqual([0.1, 0.42, 0.36, 0.11, 0.01, 0, 0, 0]);
    expect(gargoyle).toEqual([0, 0.04, 0.18, 0.4, 0.2925, 0.083, 0.004, 0.0005]);
  });
});

describe('遗物', () => {
  it('dropFighterBag：身上有的装备按 武器、头盔、铠甲、靴子 的顺序进包，身上清空，属性和战力不重算', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const boots = equipBase(f, 'boots', 2, 11);
    const weapon = equipBase(f, 'weapon', 6, 12);
    const armor = equipBase(f, 'armor', 4, 13);
    const power = f.power;
    const stats = { ...f.stats };
    const id = dropFighterBag(state, f);
    expect(id).toBe(0);
    const bag = state.bags[0]!;
    expect(bag.items).toEqual([weapon, armor, boots]);
    expect(bag).toMatchObject({ id: 0, alive: true, x: f.x, z: f.z, ownerId: 0, ownerName: f.name });
    expect(f.gear).toEqual([null, null, null, null]);
    expect(f.power).toBe(power);
    expect(f.stats).toEqual(stats);
    expect(state.events).toEqual([{ type: 'bag-drop', bagId: 0, ownerId: 0, itemCount: 3, bestRarity: 6, x: bag.x, z: bag.z }]);
    // 再掉一次：身上已经没东西了，不建包。
    expect(dropFighterBag(state, f)).toBe(-1);
    expect(state.bags.length).toBe(1);
  });

  it('凋零风暴毒死的人也掉遗物；包不会放进障碍物里', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const o = state.map.obstacles[0]!;
    f.x = o.x;
    f.z = o.z;
    equipBase(f, 'helmet', 3, 1);
    killFighter(state, f, 'circle', -1);
    const bag = state.bags[0]!;
    expect(bag.items.length).toBe(1);
    expect(Math.hypot(bag.x - o.x, bag.z - o.z)).toBeGreaterThanOrEqual(o.r + 0.5);
    expect(state.events.map((e) => e.type)).toEqual(['fighter-death', 'bag-drop']);
  });
});

import { describe, expect, it } from 'vitest';
import { LOOT_PICKUP_RADIUS, MONSTER_TIERS } from '../config.ts';
import { dropItem, dropMonsterLoot } from '../loot.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { MatchState, Rarity, Slot } from '../types.ts';

function quietState(): MatchState {
  const state = createMatch({ seed: 21, humanCount: 8 });
  for (const m of state.monsters) m.alive = false;
  const f = state.fighters[0]!;
  f.x = 15;
  f.z = 0;
  return state;
}

/** 直接在指定位置放一件掉落物（不走随机散落）。 */
function placeLoot(state: MatchState, x: number, z: number, slot: Slot, rarity: Rarity): number {
  const id = state.loot.length;
  state.loot.push({ id, alive: true, x, z, item: { slot, rarity } });
  return id;
}

describe('拾取规则', () => {
  it('空部位：走近就捡起并穿上', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    const id = placeLoot(state, f.x + 1, f.z, 'weapon', 0);
    stepMatch(state, []);
    expect(state.loot[id]!.alive).toBe(false);
    expect(f.gear[0]).toBe(0);
    expect(f.stats.atk).toBe(70);
    expect(f.power).toBe(340);
    const e = state.events.find((ev) => ev.type === 'loot-pickup');
    expect(e).toMatchObject({ lootId: id, fighterId: 0, replaced: -1, item: { slot: 'weapon', rarity: 0 } });
  });

  it('拾取事件带上换装前后的战力和属性（是拷贝，之后再换装不会跟着变）', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, 'weapon', 0);
    stepMatch(state, []);
    const e = state.events.find((ev) => ev.type === 'loot-pickup');
    if (e === undefined || e.type !== 'loot-pickup') throw new Error('没有拾取事件');
    expect(e.equipped).toBe(true);
    expect(e.powerBefore).toBe(300);
    expect(e.powerAfter).toBe(340);
    expect(e.statsBefore).toEqual({ maxHp: 1000, atk: 50, def: 0, speed: 7 });
    expect(e.statsAfter).toEqual({ maxHp: 1000, atk: 70, def: 0, speed: 7 });
    expect(e.statsAfter).not.toBe(f.stats);
    expect(e.statsBefore).not.toBe(f.stats);
    // 事件里的数字是当时的快照：之后再捡一件铠甲，这份快照不变。
    const snapshot = JSON.parse(JSON.stringify(e));
    placeLoot(state, f.x, f.z + 1, 'armor', 2);
    // 注意：stepMatch 会清空 state.events，但已经拿到手的事件对象本身不会被改。
    stepMatch(state, []);
    expect(e).toEqual(snapshot);
    const e2 = state.events.find((ev) => ev.type === 'loot-pickup');
    if (e2 === undefined || e2.type !== 'loot-pickup') throw new Error('没有第二次拾取事件');
    expect(e2.replaced).toBe(-1);
    expect(e2.powerBefore).toBe(340);
    expect(e2.powerAfter).toBe(f.power);
    expect(e2.powerAfter).toBeGreaterThan(e2.powerBefore);
    expect(e2.statsAfter.def - e2.statsBefore.def).toBe(45);
    expect(e2.statsAfter.maxHp - e2.statsBefore.maxHp).toBe(350);
    expect(e2.statsAfter).toEqual(f.stats);
  });

  it('换上更好的同部位装备：事件里的前后差值就是两档品质的差', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, 'boots', 0);
    stepMatch(state, []);
    placeLoot(state, f.x + 1, f.z, 'boots', 3);
    stepMatch(state, []);
    const e = state.events.find((ev) => ev.type === 'loot-pickup');
    if (e === undefined || e.type !== 'loot-pickup') throw new Error('没有拾取事件');
    expect(e.replaced).toBe(0);
    expect(e.equipped).toBe(true);
    expect(e.statsAfter.speed - e.statsBefore.speed).toBeCloseTo(1.0, 6);
    expect(e.statsAfter.maxHp - e.statsBefore.maxHp).toBe(450);
    expect(e.powerAfter - e.powerBefore).toBe(140);
  });

  it('品质相同或更低：不捡，留在地上', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    f.gear[0] = 1;
    const same = placeLoot(state, f.x + 1, f.z, 'weapon', 1);
    const worse = placeLoot(state, f.x - 1, f.z, 'weapon', 0);
    for (let i = 0; i < 10; i++) stepMatch(state, []);
    expect(state.loot[same]!.alive).toBe(true);
    expect(state.loot[worse]!.alive).toBe(true);
    expect(f.gear[0]).toBe(1);
  });

  it('品质更高：换上，并报告被换下的品质', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    f.gear[0] = 1;
    const id = placeLoot(state, f.x, f.z + 1, 'weapon', 3);
    stepMatch(state, []);
    expect(state.loot[id]!.alive).toBe(false);
    expect(f.gear[0]).toBe(3);
    const e = state.events.find((ev) => ev.type === 'loot-pickup');
    expect(e).toMatchObject({ replaced: 1 });
  });

  it('离得太远不会捡', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    const id = placeLoot(state, f.x + LOOT_PICKUP_RADIUS + 0.2, f.z, 'helmet', 2);
    for (let i = 0; i < 10; i++) stepMatch(state, []);
    expect(state.loot[id]!.alive).toBe(true);
    expect(f.gear[1]).toBe(-1);
  });

  it('死人不会捡东西', () => {
    const state = quietState();
    const f = state.fighters[0]!;
    f.alive = false;
    const id = placeLoot(state, f.x, f.z, 'helmet', 2);
    stepMatch(state, []);
    expect(state.loot[id]!.alive).toBe(true);
  });
});

describe('掉落', () => {
  it('掉落物散在尸体周围，id 等于下标，并发出事件', () => {
    const state = quietState();
    for (let i = 0; i < 50; i++) dropItem(state, 100, 50, 'armor', 2);
    expect(state.loot.length).toBe(50);
    state.loot.forEach((l, i) => {
      expect(l.id).toBe(i);
      expect(Math.hypot(l.x - 100, l.z - 50)).toBeLessThan(12);
      // 不会掉进障碍物里。
      for (const o of state.map.obstacles) {
        expect(Math.hypot(l.x - o.x, l.z - o.z)).toBeGreaterThanOrEqual(o.r + 0.5);
      }
    });
    expect(state.events.filter((e) => e.type === 'loot-drop').length).toBe(50);
  });

  it('怪物按档位的概率掉落：掉的话件数对、品质只出现在权重 > 0 的档；不掉就什么都没有', () => {
    const state = quietState();
    for (const m of state.monsters) {
      const before = state.loot.length;
      dropMonsterLoot(state, m);
      const cfg = MONSTER_TIERS[m.tier - 1]!;
      const dropped = state.loot.length - before;
      expect(dropped === 0 || dropped === cfg.dropCount).toBe(true);
      if (cfg.dropChance >= 1) expect(dropped).toBe(cfg.dropCount);
      for (let i = before; i < state.loot.length; i++) {
        expect(cfg.dropRarityWeights[state.loot[i]!.item.rarity]).toBeGreaterThan(0);
      }
    }
  });

  it('掉率和品质分布符合配置（每档杀 4000 只统计）', () => {
    const state = quietState();
    for (const cfg of MONSTER_TIERS) {
      if (cfg.tier === 4) continue;
      const m = state.monsters.find((c) => c.tier === cfg.tier)!;
      const N = 4000;
      let drops = 0;
      const byRarity = [0, 0, 0, 0];
      for (let i = 0; i < N; i++) {
        const before = state.loot.length;
        dropMonsterLoot(state, m);
        if (state.loot.length > before) drops++;
        for (let k = before; k < state.loot.length; k++) byRarity[state.loot[k]!.item.rarity]!++;
      }
      expect(drops / N).toBeGreaterThan(cfg.dropChance - 0.03);
      expect(drops / N).toBeLessThan(cfg.dropChance + 0.03);
      const items = byRarity.reduce((a, b) => a + b, 0);
      for (let r = 0; r < 4; r++) {
        expect(Math.abs(byRarity[r]! / items - cfg.dropRarityWeights[r]!)).toBeLessThan(0.05);
      }
    }
  });

  it('配置自洽：掉率在 0～1，品质权重和为 1，越靠内的怪掉得越好', () => {
    let prevAvg = -1;
    for (const cfg of MONSTER_TIERS) {
      expect(cfg.dropChance).toBeGreaterThan(0);
      expect(cfg.dropChance).toBeLessThanOrEqual(1);
      expect(cfg.dropRarityWeights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      const avg = cfg.dropRarityWeights.reduce((a, w, r) => a + w * r, 0);
      expect(avg).toBeGreaterThan(prevAvg);
      prevAvg = avg;
    }
  });
});

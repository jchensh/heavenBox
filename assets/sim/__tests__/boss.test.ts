/**
 * 首领换代（烬冠古龙）：每次被打死后，等【下一次缩圈缩完】在中心再来一只，一代比一代强、掉得一代比一代好。
 * 规则在 monsters.ts 的 respawnBossAfterShrink，数值在 config.ts 的 BOSS_GENERATION。
 */
import { describe, expect, it } from 'vitest';
import { botCanKill } from '../bots.ts';
import {
  BOSS_GENERATION,
  BOSS_TIER,
  BOT_BOSS_MIN_POWER_PER_GENERATION,
  CIRCLE_PHASES,
  MONSTER_TIERS,
  monsterTierSlot,
  NORMAL_MONSTER_TIER_COUNT,
  RARITY_COUNT,
  SHRINK_DURATION_SECONDS,
  TICKS_PER_SECOND,
} from '../config.ts';
import { dropMonsterLoot } from '../loot.ts';
import { createMatch, stepMatch } from '../match.ts';
import { setMonsterGridEnabled } from '../monster-grid.ts';
import { bossDropCount, bossDropRarityWeights, bossGenerationStats, bossMonster, bossRespawnTicks, respawnBossAfterShrink } from '../monsters.ts';
import type { MatchState, Monster, SimEvent } from '../types.ts';
import { equipFullSet } from './helpers.ts';

const BOSS = MONSTER_TIERS[BOSS_TIER - 1]!;
/** 第 i 轮缩圈（从 0 数）缩完的那一步。 */
const shrinkEndTick = (i: number) => (CIRCLE_PHASES[i]!.startSecond + SHRINK_DURATION_SECONDS) * TICKS_PER_SECOND;

type BossSpawn = Extract<SimEvent, { type: 'boss-spawn' }>;
const spawnsOf = (state: MatchState) => state.events.filter((e): e is BossSpawn => e.type === 'boss-spawn');

/**
 * 一局只剩首领的场地：8 个不动的真人围着中心站一圈（离中心 16 米：在首领的警戒距离外，互相也够不着），
 * 其他怪全部清掉。圈一直缩到 24 米（第 6 轮）他们都还在安全区里，所以比赛不会提前结束。
 */
function bossArena(seed = 21): { state: MatchState; boss: Monster } {
  const state = createMatch({ seed, humanCount: 8 });
  const boss = bossMonster(state)!;
  for (const m of state.monsters) if (m !== boss) m.alive = false;
  state.fighters.forEach((f, i) => {
    const a = (i / state.fighters.length) * Math.PI * 2;
    f.x = Math.sin(a) * 16;
    f.z = Math.cos(a) * 16;
  });
  return { state, boss };
}

/** 直接把首领标成“这一步刚死”（不掉东西）。 */
function slay(state: MatchState, boss: Monster): void {
  boss.alive = false;
  boss.hp = 0;
  boss.deathTick = state.tick;
  boss.targetFighterId = -1;
}

/** 跑到第 tick 步（含），把途中所有的 boss-spawn 事件连同发生的步数收集起来。 */
function runTo(state: MatchState, tick: number, out: { tick: number; e: BossSpawn }[] = []): { tick: number; e: BossSpawn }[] {
  while (state.tick < tick && state.phase === 'running') {
    stepMatch(state, []);
    for (const e of spawnsOf(state)) out.push({ tick: state.tick, e });
  }
  return out;
}

describe('首领每一代的数值（纯函数）', () => {
  it('第 1 代就是配置里的数值；之后每一代的血和攻击都严格变高', () => {
    expect(bossGenerationStats(1)).toEqual({ maxHp: BOSS.maxHp, atk: BOSS.atk });
    expect(BOSS_GENERATION.hpMultiplier).toBeGreaterThan(1);
    expect(BOSS_GENERATION.atkMultiplier).toBeGreaterThan(1);
    const lines: string[] = [];
    for (let g = 1; g <= 7; g++) {
      const now = bossGenerationStats(g);
      if (g > 1) {
        const prev = bossGenerationStats(g - 1);
        expect(now.maxHp / prev.maxHp).toBeCloseTo(BOSS_GENERATION.hpMultiplier, 2);
        expect(now.atk / prev.atk).toBeCloseTo(BOSS_GENERATION.atkMultiplier, 1);
        expect(now.maxHp).toBeGreaterThan(prev.maxHp);
        expect(now.atk).toBeGreaterThan(prev.atk);
      }
      const w = bossDropRarityWeights(g);
      lines.push(
        `第 ${g} 代：血 ${now.maxHp}，攻击 ${now.atk}，掉 ${bossDropCount(g)} 件，每件 辉金 / 龙血 / 星陨 / 烬冠 = ` +
          [4, 5, 6, 7].map((r) => (w[r]! * 100).toFixed(1) + '%').join(' / '),
      );
    }
    console.log('\n首领各代：\n' + lines.join('\n') + '\n');
    // 乱传的代数（0、负数、小数、NaN）按第 1 代 / 向下取整算，不会算出怪数字。
    expect(bossGenerationStats(0)).toEqual(bossGenerationStats(1));
    expect(bossGenerationStats(Number.NaN)).toEqual(bossGenerationStats(1));
    expect(bossGenerationStats(2.9)).toEqual(bossGenerationStats(2));
  });

  it('掉落一代比一代好：件数变多（封顶），品质权重往高档挪（封顶），权重永远 8 项、和为 1、不出辉金以下', () => {
    expect(bossDropCount(1)).toBe(BOSS.dropCount);
    expect([...bossDropRarityWeights(1)]).toEqual([...BOSS.dropRarityWeights]);
    const mean = (w: readonly number[]) => w.reduce((a, x, r) => a + x * r, 0);
    const maxStep = BOSS_GENERATION.rarityShiftMaxSteps;
    for (let g = 1; g <= 9; g++) {
      const w = bossDropRarityWeights(g);
      expect(w.length).toBe(RARITY_COUNT);
      expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      expect(w.slice(0, 4).every((x) => x === 0)).toBe(true);
      expect(bossDropCount(g)).toBeLessThanOrEqual(BOSS_GENERATION.dropCountMax);
      if (g === 1) continue;
      const prev = bossDropRarityWeights(g - 1);
      // 每件的期望件数 × 品质：只要还没封顶，下一代一定严格更好。
      const better = bossDropCount(g) * mean(w) - bossDropCount(g - 1) * mean(prev);
      if (g - 1 <= maxStep) {
        expect(mean(w)).toBeGreaterThan(mean(prev));
        expect(w[6]! + w[7]!).toBeGreaterThan(prev[6]! + prev[7]!);
        expect(w[7]!).toBeGreaterThan(prev[7]!);
        expect(w[4]!).toBeLessThan(prev[4]!);
        expect(better).toBeGreaterThan(0);
      } else {
        // 封顶以后不再变（再往后只是更能打）。
        expect([...w]).toEqual([...prev]);
        expect(bossDropCount(g)).toBe(bossDropCount(g - 1));
      }
    }
    // 件数：5、6、7、8，然后一直是 8。
    expect([1, 2, 3, 4, 5, 6, 7].map(bossDropCount)).toEqual([5, 6, 7, 8, 8, 8, 8]);
    // 封顶封得住：最好的一代也还是龙血 / 星陨为主，烬冠不到四分之一（不会满地烬冠）。
    const top = bossDropRarityWeights(99);
    expect(top[7]!).toBeLessThan(0.25);
    expect(top[5]! + top[6]!).toBeGreaterThan(0.5);
  });

  it('真的掷出来也是这样：每一代各杀 3000 次，件数对、平均品质逐代上升、封顶后持平', () => {
    const state = createMatch({ seed: 4, humanCount: 0 });
    const boss = bossMonster(state)!;
    const means: number[] = [];
    for (let g = 1; g <= 6; g++) {
      boss.generation = g;
      const counts = Array.from({ length: RARITY_COUNT }, () => 0);
      const kills = 3000;
      for (let i = 0; i < kills; i++) {
        const before = state.loot.length;
        dropMonsterLoot(state, boss, 0);
        expect(state.loot.length - before).toBe(bossDropCount(g));
        for (let k = before; k < state.loot.length; k++) counts[state.loot[k]!.item.rarity]!++;
      }
      const total = counts.reduce((a, b) => a + b, 0);
      const w = bossDropRarityWeights(g);
      for (let r = 0; r < RARITY_COUNT; r++) {
        expect(Math.abs(counts[r]! / total - w[r]!), `第 ${g} 代 品质 ${r}`).toBeLessThan(0.015);
        if (r < 4) expect(counts[r]).toBe(0);
      }
      means.push(counts.reduce((a, c, r) => a + c * r, 0) / total);
    }
    for (let g = 2; g <= 1 + BOSS_GENERATION.rarityShiftMaxSteps; g++) expect(means[g - 1]!).toBeGreaterThan(means[g - 2]! + 0.1);
    expect(Math.abs(means[5]! - means[4]!)).toBeLessThan(0.03);
  });
});

describe('“哪一档是首领”和按档位查表', () => {
  it('首领是最高的一档、全图一只、最后一个 id；普通怪 5 档', () => {
    expect(BOSS_TIER).toBe(MONSTER_TIERS.length);
    expect(NORMAL_MONSTER_TIER_COUNT).toBe(BOSS_TIER - 1);
    expect(BOSS.tier).toBe(BOSS_TIER);
    expect(BOSS.count).toBe(1);
    const state = createMatch({ seed: 3, humanCount: 0 });
    expect(bossMonster(state)).toBe(state.monsters[state.monsters.length - 1]);
    expect(state.monsters.filter((m) => m.tier === BOSS_TIER)).toEqual([bossMonster(state)]);
    state.monsters.length = 0;
    expect(bossMonster(state)).toBeUndefined();
  });

  it('monsterTierSlot：首领永远用最后一格；表还没给新档位加格子时，新档位先用最后一格普通怪', () => {
    // 4 格的旧表（三档小怪 + 首领）。
    expect([1, 2, 3, 4, 5, BOSS_TIER].map((t) => monsterTierSlot(t, 4))).toEqual([0, 1, 2, 2, 2, 3]);
    // 6 格的新表：就是 tier - 1。
    expect([1, 2, 3, 4, 5, BOSS_TIER].map((t) => monsterTierSlot(t, 6))).toEqual([0, 1, 2, 3, 4, 5]);
    // 越界的档位夹到两头；只有一格的表永远是 0。
    expect(monsterTierSlot(0, 6)).toBe(0);
    expect(monsterTierSlot(-3, 4)).toBe(0);
    expect(monsterTierSlot(9, 4)).toBe(3);
    expect(monsterTierSlot(2.4, 6)).toBe(1);
    expect(monsterTierSlot(5, 1)).toBe(0);
  });

  it('bossRespawnTicks：活着是 -1；死了 = 离下一次缩完还有几步；最后一轮（缩到 0）之前死的没有下一代', () => {
    const { state, boss } = bossArena();
    expect(bossRespawnTicks(state)).toBe(-1);
    runTo(state, 600);
    slay(state, boss);
    expect(bossRespawnTicks(state)).toBe(shrinkEndTick(0) - 600);
    runTo(state, shrinkEndTick(0) - 1);
    expect(bossRespawnTicks(state)).toBe(1);
    runTo(state, shrinkEndTick(0));
    expect(boss.alive).toBe(true);
    expect(bossRespawnTicks(state)).toBe(-1);
    // 正好在缩完的那一步死的：等下一轮。
    slay(state, boss);
    expect(bossRespawnTicks(state)).toBe(shrinkEndTick(1) - shrinkEndTick(0));
    // 第 6 轮缩完以后才死的：只剩最后一轮（缩到 0），不会再有了。
    state.tick = shrinkEndTick(5) + 10;
    boss.deathTick = state.tick;
    expect(bossRespawnTicks(state)).toBe(-1);
  });
});

describe('首领换代的时机', () => {
  it('缩圈缩完之前不会出现；缩完的那一步出现一次：同一个 id、第 2 代、满血、在地图正中心', () => {
    const { state, boss } = bossArena();
    const id = boss.id;
    expect(id).toBe(state.monsters.length - 1);
    expect(boss.generation).toBe(1);
    runTo(state, 60);
    slay(state, boss);
    const end = shrinkEndTick(0);
    // 一直到缩完的前一步：还是死的，一条 boss-spawn 都没有（包括整个缩圈过程中）。
    const before = runTo(state, end - 1);
    expect(before).toEqual([]);
    expect(boss.alive).toBe(false);
    expect(boss.generation).toBe(1);
    expect(state.circle.shrinking).toBe(true);
    // 缩完的这一步。
    stepMatch(state, []);
    expect(state.tick).toBe(end);
    const types = state.events.map((e) => e.type);
    expect(types).toContain('circle-shrink-end');
    expect(types.indexOf('boss-spawn')).toBeGreaterThan(types.indexOf('circle-shrink-end'));
    const stats = bossGenerationStats(2);
    expect(spawnsOf(state)).toEqual([{ type: 'boss-spawn', monsterId: id, generation: 2, x: 0, z: 0, maxHp: stats.maxHp, atk: stats.atk }]);
    expect(bossMonster(state)).toBe(boss);
    expect(state.monsters[state.monsters.length - 1]).toBe(boss);
    expect(boss).toMatchObject({
      id, tier: BOSS_TIER, generation: 2, alive: true, x: 0, z: 0, homeX: 0, homeZ: 0, hp: stats.maxHp, maxHp: stats.maxHp, atk: stats.atk,
      targetFighterId: -1, returning: false, deathTick: -1, stunTicks: 0, stunImmuneTicks: 0, speed: BOSS.speed, radius: BOSS.radius,
    });
    // 之后不会再冒出第二只：下一步、以及一直到下一轮缩完之前都没有新的事件（它还活着）。
    expect(runTo(state, shrinkEndTick(1) + 60)).toEqual([]);
    expect(boss.generation).toBe(2);
    expect(state.monsters.filter((m) => m.tier === BOSS_TIER).length).toBe(1);
  });

  it('首领活着的时候缩圈缩完：什么都不发生；这一轮也不“欠账”——之后才死的要等下一轮缩完', () => {
    const { state, boss } = bossArena();
    const spawns = runTo(state, shrinkEndTick(0) + 1);
    expect(spawns).toEqual([]);
    expect(boss.alive).toBe(true);
    expect(boss.generation).toBe(1);
    // 第一轮刚缩完就把它打死：要等到第二轮缩完。
    slay(state, boss);
    expect(runTo(state, shrinkEndTick(1) - 1)).toEqual([]);
    expect(boss.alive).toBe(false);
    const got = runTo(state, shrinkEndTick(1));
    expect(got.map((s) => [s.tick, s.e.generation])).toEqual([[shrinkEndTick(1), 2]]);
  });

  it('正好死在缩完的那一步：不算“之前死的”，等下一轮', () => {
    const { state, boss } = bossArena();
    const end = shrinkEndTick(0);
    runTo(state, end - 1);
    // 假装它是在下一步（缩完的那一步）的出手阶段被打死的。
    boss.alive = false;
    boss.hp = 0;
    boss.deathTick = end;
    stepMatch(state, []);
    expect(state.events.some((e) => e.type === 'circle-shrink-end')).toBe(true);
    expect(spawnsOf(state)).toEqual([]);
    expect(boss.alive).toBe(false);
    const got = runTo(state, shrinkEndTick(1));
    expect(got.map((s) => [s.tick, s.e.generation])).toEqual([[shrinkEndTick(1), 2]]);
  });

  it('每一轮缩圈正好一只：出来就打死，依次在第 1～6 轮缩完时出现第 2～7 代；最后一轮（缩到 0）不再出', () => {
    const { state, boss } = bossArena();
    runTo(state, 30);
    slay(state, boss);
    const spawns: { tick: number; e: BossSpawn }[] = [];
    // 跑到第 6 轮缩完之后；每出来一只，下一步就打死。
    const stop = shrinkEndTick(5) + 120;
    while (state.tick < stop && state.phase === 'running') {
      stepMatch(state, []);
      const got = spawnsOf(state);
      for (const e of got) spawns.push({ tick: state.tick, e });
      if (got.length > 0) {
        // 属性和事件一致，而且就是这一代该有的数值。
        expect(boss.alive).toBe(true);
        expect({ maxHp: boss.maxHp, atk: boss.atk }).toEqual(bossGenerationStats(boss.generation));
        expect(boss.hp).toBe(boss.maxHp);
        slay(state, boss);
      }
    }
    expect(state.phase).toBe('running');
    expect(spawns.map((s) => s.tick)).toEqual([0, 1, 2, 3, 4, 5].map(shrinkEndTick));
    expect(spawns.map((s) => s.e.generation)).toEqual([2, 3, 4, 5, 6, 7]);
    // 一代比一代强。
    for (let i = 1; i < spawns.length; i++) {
      expect(spawns[i]!.e.maxHp).toBeGreaterThan(spawns[i - 1]!.e.maxHp);
      expect(spawns[i]!.e.atk).toBeGreaterThan(spawns[i - 1]!.e.atk);
    }
    expect(boss.generation).toBe(7);
    // 最后一轮缩到 0：不再出。（这个场地里的人这时都在凋零风暴里，比赛多半在缩完之前就结束了，所以这两行多半走不到那一步；
    //  “安全区半径为 0 不生成”由下一条用例直接测。）
    const last = runTo(state, shrinkEndTick(6) + 5);
    expect(last).toEqual([]);
    expect(boss.generation).toBe(7);
  });

  it('首领死后再也没有缩圈了：直接调换代函数也不会生成（安全区半径为 0）；首领活着时调也不会', () => {
    const { state, boss } = bossArena();
    runTo(state, 10);
    expect(respawnBossAfterShrink(state)).toBe(false);
    slay(state, boss);
    stepMatch(state, []);
    state.circle.radius = 0;
    expect(respawnBossAfterShrink(state)).toBe(false);
    expect(boss.alive).toBe(false);
    expect(boss.generation).toBe(1);
    // 对照：有安全区就会生成。
    state.circle.radius = 100;
    state.events.length = 0;
    expect(respawnBossAfterShrink(state)).toBe(true);
    expect(boss.generation).toBe(2);
    expect(spawnsOf(state).length).toBe(1);
  });

  it('地图中心在安全区外：改在安全区的圆心出现', () => {
    const { state, boss } = bossArena();
    runTo(state, 10);
    slay(state, boss);
    stepMatch(state, []);
    // 现在的规则圈固定向地图中心缩，这种情况不会自然出现；这里手动把圈挪开，守住“以后圈不居中了”也是对的。
    state.circle.cx = 120;
    state.circle.cz = -40;
    state.circle.radius = 50;
    state.events.length = 0;
    expect(respawnBossAfterShrink(state)).toBe(true);
    expect(Math.hypot(boss.x - 120, boss.z + 40)).toBeLessThan(6);
    expect(Math.hypot(boss.x - state.circle.cx, boss.z - state.circle.cz)).toBeLessThan(state.circle.radius);
    expect(boss.homeX).toBe(boss.x);
    expect(boss.homeZ).toBe(boss.z);
    expect(spawnsOf(state)[0]).toMatchObject({ generation: 2, x: boss.x, z: boss.z });
  });

  it('新的一代真的会打人、也真的能被打死：掉的件数和品质是这一代的', () => {
    const { state, boss } = bossArena();
    runTo(state, 10);
    slay(state, boss);
    runTo(state, shrinkEndTick(0));
    slay(state, boss);
    runTo(state, shrinkEndTick(1));
    expect(boss.generation).toBe(3);
    // 0 号穿一身烬冠 + 领主高阶走过去打。
    const f = state.fighters[0]!;
    equipFullSet(f, 7, 8);
    f.x = boss.x + 3;
    f.z = boss.z;
    let hurt = false;
    let drops = 0;
    let minRarity = 99;
    for (let i = 0; i < 90 * TICKS_PER_SECOND && boss.alive && f.alive; i++) {
      stepMatch(state, [{ moveX: 0, moveZ: 0, dash: false, whirlwind: true, interact: false, lootChoice: 'none' }]);
      for (const e of state.events) {
        if (e.type === 'attack' && e.attackerKind === 'monster' && e.attackerId === boss.id && e.damage > 0) hurt = true;
        if (e.type === 'loot-drop') {
          drops++;
          if (e.item.rarity < minRarity) minRarity = e.item.rarity;
        }
        if (e.type === 'monster-death') expect(e).toMatchObject({ monsterId: boss.id, tier: BOSS_TIER, killerFighterId: 0 });
      }
    }
    expect(hurt).toBe(true);
    expect(boss.alive).toBe(false);
    // 死的那一刻代数还没变（要到下一代出现才加 1）。
    expect(boss.generation).toBe(3);
    expect(drops).toBe(bossDropCount(3));
    expect(drops).toBeGreaterThan(BOSS.dropCount);
    expect(minRarity).toBeGreaterThanOrEqual(4);
  });
});

describe('首领换代：存档与确定性', () => {
  /** 全 AI 跑到“首领死了、正等着下一轮缩圈”的某一步。 */
  function runUntilBossDeadWaiting(seed: number): MatchState {
    const state = createMatch({ seed, humanCount: 0 });
    let guard = 0;
    while (state.phase === 'running' && guard++ < 60 * 60 * 14) {
      stepMatch(state, []);
      const boss = bossMonster(state)!;
      // 死了至少 5 秒、离下一次缩完还有 5 秒以上：正处在“等”的状态中间。
      if (!boss.alive && state.tick - boss.deathTick > 300 && state.circle.phase < CIRCLE_PHASES.length - 1) {
        const next = [0, 1, 2, 3, 4, 5].map(shrinkEndTick).find((t) => t > state.tick + 300);
        if (next !== undefined) break;
      }
    }
    return state;
  }

  it.each([2025, 7, 42])('seed %i：首领死了、等缩圈的时候存档 → 读档接着跑，新首领照样按时出现，之后完全一致', (seed) => {
    const original = runUntilBossDeadWaiting(seed);
    expect(original.phase).toBe('running');
    const boss = bossMonster(original)!;
    expect(boss.alive).toBe(false);
    const generation = boss.generation;
    const restored = JSON.parse(JSON.stringify(original)) as MatchState;
    expect(restored).toEqual(original);
    expect(bossMonster(restored)!.generation).toBe(generation);
    const a: string[] = [];
    const b: string[] = [];
    let steps = 0;
    while (original.phase === 'running' && steps < 60 * 60 * 16) {
      stepMatch(original, []);
      stepMatch(restored, []);
      steps++;
      for (const e of spawnsOf(original)) a.push(`${original.tick}:${e.generation}:${e.maxHp}:${e.atk}`);
      for (const e of spawnsOf(restored)) b.push(`${restored.tick}:${e.generation}:${e.maxHp}:${e.atk}`);
      if (steps % 500 === 0) expect(JSON.stringify(restored) === JSON.stringify(original), `第 ${steps} 步`).toBe(true);
    }
    expect(original.phase).toBe('finished');
    expect(JSON.stringify(restored)).toBe(JSON.stringify(original));
    // 存档之后至少真的出过一只新首领（不然这条什么都没测到），而且两边一模一样。
    expect(a.length).toBeGreaterThanOrEqual(1);
    expect(a[0]!.split(':')[1]).toBe(String(generation + 1));
    expect(b).toEqual(a);
  });

  it('同一个种子跑两遍：每一代首领出现的步数、数值、最后的状态都一样；不同种子打死首领的时间不一样', () => {
    const trace = (seed: number) => {
      const state = createMatch({ seed, humanCount: 0 });
      const log: string[] = [];
      while (state.phase === 'running' && state.tick < 60 * 60 * 16) {
        stepMatch(state, []);
        for (const e of state.events) {
          if (e.type === 'boss-spawn') log.push(`spawn@${state.tick} g${e.generation} hp${e.maxHp} atk${e.atk}`);
          if (e.type === 'monster-death' && e.tier === BOSS_TIER) log.push(`death@${state.tick} g${state.monsters[e.monsterId]!.generation} by${e.killerFighterId}`);
        }
      }
      return { log, final: JSON.stringify(state) };
    };
    const a = trace(77);
    const b = trace(77);
    const c = trace(78);
    console.log('seed 77 的首领：' + a.log.join(' | '));
    expect(a.log.filter((l) => l.startsWith('spawn')).length).toBeGreaterThanOrEqual(1);
    expect(b.log).toEqual(a.log);
    expect(b.final).toBe(a.final);
    expect(c.log).not.toEqual(a.log);
    // 要整整跑三局，单独跑也要 5 秒上下，正卡在默认的 5 秒上限上：机器一忙就超时，所以放宽。
  }, 30_000);

  it('怪物网格开着和关着，换代那一步前后的结果完全一致', () => {
    const run = (grid: boolean): string[] => {
      setMonsterGridEnabled(grid);
      try {
        const { state, boss } = bossArena(5);
        // 让两个人站到中心：新首领正好出现在他们脚下，下一步要互相挤开、被它盯上。
        state.fighters[0]!.x = 0.4;
        state.fighters[0]!.z = 0;
        state.fighters[1]!.x = -1.2;
        state.fighters[1]!.z = 0.8;
        runTo(state, 30);
        slay(state, boss);
        const shots: string[] = [];
        const end = shrinkEndTick(0);
        runTo(state, end - 2);
        for (let i = 0; i < 240; i++) {
          stepMatch(state, []);
          shots.push(JSON.stringify(state));
        }
        expect(boss.generation).toBe(2);
        return shots;
      } finally {
        setMonsterGridEnabled(true);
      }
    };
    const on = run(true);
    const off = run(false);
    expect(on.length).toBe(off.length);
    for (let i = 0; i < on.length; i++) expect(on[i] === off[i], `第 ${i} 步`).toBe(true);
  }, 30_000);
});

describe('AI 面对更强的一代：重新估算，不盲目硬上', () => {
  /** 一个一身龙血（骑士高阶）的 AI 站在首领旁边，别的怪和人都清开；首领设成第 generation 代。 */
  function botAndBoss(generation: number): { state: MatchState; boss: Monster } {
    const state = createMatch({ seed: 9, humanCount: 7 });
    const boss = bossMonster(state)!;
    for (const m of state.monsters) if (m !== boss) m.alive = false;
    const stats = bossGenerationStats(generation);
    Object.assign(boss, { generation, maxHp: stats.maxHp, hp: stats.maxHp, atk: stats.atk });
    state.fighters.forEach((f, i) => {
      f.x = -150 + i * 12;
      f.z = 120;
    });
    const bot = state.fighters[7]!;
    expect(bot.isBot).toBe(true);
    equipFullSet(bot, 5, 5);
    bot.x = 20;
    bot.z = 0;
    return { state, boss };
  }

  it('botCanKill 用的是这一代的真实血量和攻击：一身龙血打得过第 1 代，打不过第 4 代', () => {
    const first = botAndBoss(1);
    expect(botCanKill(first.state, first.state.fighters[7]!, first.boss)).toBe(true);
    const fourth = botAndBoss(4);
    expect(botCanKill(fourth.state, fourth.state.fighters[7]!, fourth.boss)).toBe(false);
    expect(BOT_BOSS_MIN_POWER_PER_GENERATION).toBeGreaterThan(0);
  });

  it('整段行为：第 1 代它会上去打；换成第 4 代，20 秒里它一下都不碰、也不会被打死', () => {
    const easy = botAndBoss(1);
    for (let i = 0; i < 20 * TICKS_PER_SECOND && easy.boss.alive; i++) stepMatch(easy.state, []);
    expect(easy.boss.hp).toBeLessThan(easy.boss.maxHp);

    const hard = botAndBoss(4);
    const bot = hard.state.fighters[7]!;
    for (let i = 0; i < 20 * TICKS_PER_SECOND; i++) {
      stepMatch(hard.state, []);
      expect(bot.goal === 'farm' && bot.brain.goalId === hard.boss.id).toBe(false);
    }
    expect(hard.boss.hp).toBe(hard.boss.maxHp);
    expect(bot.alive).toBe(true);
    expect(bot.hp).toBe(bot.stats.maxHp);
  });
});

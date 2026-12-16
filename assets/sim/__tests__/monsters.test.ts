import { describe, expect, it } from 'vitest';
import {
  ATTACK_RANGE,
  BOSS_TIER,
  FIGHTER_COUNT,
  FIGHTER_RADIUS,
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_ATTACK_RANGE,
  MONSTER_LEASH_RADIUS,
  MONSTER_TIERS,
} from '../config.ts';
import { createMatch, stepMatch } from '../match.ts';
import {
  CAMP_MIN_SPACING,
  CAMP_SPACING_FLOOR,
  CAMP_SPAWN_CLEARANCE,
  campMemberCounts,
  spawnMonsters,
  type CampCenter,
} from '../monsters.ts';
import { nextInt, seedToState } from '../rng.ts';
import type { FighterInput } from '../types.ts';

describe('怪物生成', () => {
  const state = createMatch({ seed: 8, humanCount: 0 });

  it('数量和属性按配置，首领在正中心', () => {
    for (const cfg of MONSTER_TIERS) {
      const list = state.monsters.filter((m) => m.tier === cfg.tier);
      expect(list.length).toBe(cfg.count);
      for (const m of list) {
        expect(m.maxHp).toBe(cfg.maxHp);
        expect(m.hp).toBe(cfg.maxHp);
        expect(m.atk).toBe(cfg.atk);
      }
    }
    const boss = state.monsters[state.monsters.length - 1]!;
    expect(boss.tier).toBe(BOSS_TIER);
    for (const m of state.monsters) expect(m.generation).toBe(1);
    expect(boss.x).toBe(0);
    expect(boss.z).toBe(0);
    state.monsters.forEach((m, i) => expect(m.id).toBe(i));
  });

  it('越强的怪越靠中心（按环带分布），而且不贴着出生点', () => {
    for (const m of state.monsters) {
      const cfg = MONSTER_TIERS[m.tier - 1]!;
      const d = Math.hypot(m.x, m.z) / MAP_RADIUS;
      expect(d).toBeGreaterThanOrEqual(cfg.ringInner - 0.03);
      expect(d).toBeLessThanOrEqual(cfg.ringOuter + 0.03);
      for (const sp of state.map.spawnPoints) {
        expect(Math.hypot(m.x - sp.x, m.z - sp.z)).toBeGreaterThan(MONSTER_AGGRO_RADIUS + 5);
      }
    }
  });
});

/**
 * 怪物窝的摆放（密度加到 4.5 倍、分成五条环带后每一环都不宽裕）：多个种子下五档逐窝检查，并把实测的窝间距打印出来。
 * 窝中心不存在对局状态里，所以这里按 createMatch 的做法重放一遍随机数（先洗 8 个出生位，再生成怪物），
 * 并核对重放出来的怪物和 createMatch 的完全一样——createMatch 的随机数顺序改了的话这条会先挂，提醒同步改这里。
 */
describe('怪物窝的摆放：多个种子', () => {
  const SEEDS = Array.from({ length: 60 }, (_, i) => (i < 40 ? i + 1 : (i - 39) * 7919 + 13));
  const layouts = SEEDS.map((seed) => {
    const state = createMatch({ seed, humanCount: 0 });
    const replay = createMatch({ seed, humanCount: 0 });
    replay.monsters = [];
    replay.rngState = seedToState(seed);
    for (let i = FIGHTER_COUNT - 1; i > 0; i--) nextInt(replay, i + 1);
    const camps: CampCenter[] = [];
    spawnMonsters(replay, camps);
    // 每个窝到最近的另一个窝（不分档位）的距离。
    const nearest = camps.map((a, i) => {
      let best = Infinity;
      for (let k = 0; k < camps.length; k++) {
        if (k === i) continue;
        const d = Math.hypot(a.x - camps[k]!.x, a.z - camps[k]!.z);
        if (d < best) best = d;
      }
      return best;
    });
    return { seed, state, replay, camps, nearest };
  });

  it('重放出来的怪物和 createMatch 的一模一样（下面几条检查的就是真实对局的窝）', () => {
    for (const l of layouts) {
      expect(l.replay.monsters, `seed ${l.seed}`).toEqual(l.state.monsters);
      expect(l.replay.rngState).toBe(l.state.rngState);
      expect(l.camps.length).toBe(MONSTER_TIERS.reduce((a, c) => a + campMemberCounts(c.tier).length, 0));
    }
  });

  it(`任何窝离出生点都不小于 ${CAMP_SPAWN_CLEARANCE} 米；每只怪离出生点都在警戒距离之外`, () => {
    let minCamp = Infinity;
    let minMonster = Infinity;
    for (const l of layouts) {
      for (const sp of l.state.map.spawnPoints) {
        for (const c of l.camps) {
          if (c.tier === BOSS_TIER) continue;
          const d = Math.hypot(c.x - sp.x, c.z - sp.z);
          if (d < minCamp) minCamp = d;
          expect(d, `seed ${l.seed}`).toBeGreaterThanOrEqual(CAMP_SPAWN_CLEARANCE);
        }
        for (const m of l.state.monsters) {
          const d = Math.hypot(m.x - sp.x, m.z - sp.z);
          if (d < minMonster) minMonster = d;
          expect(d, `seed ${l.seed} 怪 ${m.id}`).toBeGreaterThan(MONSTER_AGGRO_RADIUS + 5);
        }
      }
    }
    console.log(`${layouts.length} 个种子：窝中心离出生点最近 ${minCamp.toFixed(1)} 米，单只怪离出生点最近 ${minMonster.toFixed(1)} 米（警戒距离 ${MONSTER_AGGRO_RADIUS} 米）`);
  });

  it('每一档的窝都在自己的环带里，首领在正中心', () => {
    for (const l of layouts) {
      for (const c of l.camps) {
        const cfg = MONSTER_TIERS[c.tier - 1]!;
        const d = Math.hypot(c.x, c.z);
        if (cfg.ringOuter <= 0) {
          expect(d).toBe(0);
          continue;
        }
        expect(d, `seed ${l.seed} 档 ${c.tier}`).toBeGreaterThanOrEqual(cfg.ringInner * MAP_RADIUS - 1e-6);
        expect(d, `seed ${l.seed} 档 ${c.tier}`).toBeLessThanOrEqual(Math.min(cfg.ringOuter * MAP_RADIUS, MAP_RADIUS - 8) + 1e-6);
      }
    }
  });

  it(`窝间距：硬下限 ${CAMP_SPACING_FLOOR} 米一定保证；当前配置下每个窝都摆得下 ${CAMP_MIN_SPACING} 米`, () => {
    const lines: string[] = [];
    let relaxed = 0;
    for (const cfg of MONSTER_TIERS) {
      const all: number[] = [];
      const perSeedMedian: number[] = [];
      for (const l of layouts) {
        const mine = l.nearest.filter((_, i) => l.camps[i]!.tier === cfg.tier).sort((a, b) => a - b);
        all.push(...mine);
        perSeedMedian.push(mine[Math.floor(mine.length / 2)]!);
        for (const d of mine) {
          expect(d, `seed ${l.seed} 档 ${cfg.tier}`).toBeGreaterThanOrEqual(CAMP_SPACING_FLOOR);
          if (d < CAMP_MIN_SPACING) relaxed++;
        }
      }
      all.sort((a, b) => a - b);
      perSeedMedian.sort((a, b) => a - b);
      lines.push(
        `${cfg.name.padEnd(5)} ${String(campMemberCounts(cfg.tier).length).padStart(3)} 窝/局 | 最近的另一窝：最小 ${all[0]!.toFixed(1)} 米，` +
          `中位 ${all[Math.floor(all.length / 2)]!.toFixed(1)} 米，最大 ${all[all.length - 1]!.toFixed(1)} 米 | ` +
          `各局中位数的范围 ${perSeedMedian[0]!.toFixed(1)}～${perSeedMedian[perSeedMedian.length - 1]!.toFixed(1)} 米`,
      );
    }
    console.log(`\n窝间距（${layouts.length} 个种子，窝中心到最近的另一个窝，不分档位）：\n` + lines.join('\n') + `\n间距不足 ${CAMP_MIN_SPACING} 米（走了放宽）的窝：${relaxed} 个\n`);
    // 当前的怪物数量下 16 米是摆得下的：一个都不该放宽。以后再加怪导致这条挂了，先看上面打印的表再决定。
    // 第 5 轮（五档 + 首领，1593 只）60 个种子实测，“最近的另一窝”的 最小 / 中位 / 最大（米）：
    //   棘妖 127 窝 16.0 / 21.5 / 59.5；荒牙狼 117 窝 16.0 / 18.7 / 35.1；灰疤兽人 72 窝 16.0 / 17.7 / 31.6；
    //   烬鳞龙裔 24 窝 16.0 / 17.5 / 27.1；烬冠禁卫 10 窝 16.0 / 17.6 / 25.6；首领离最近的窝 21.1～27.0。走放宽的 0 个。
    for (const cfg of MONSTER_TIERS) expect(campMemberCounts(cfg.tier).length, cfg.name).toBeGreaterThan(0);
    expect(MONSTER_TIERS.map((cfg) => campMemberCounts(cfg.tier).length)).toEqual([127, 117, 72, 24, 10, 1]);
    expect(relaxed).toBe(0);
  });

  it('同一个种子摆两次，结果完全一样', () => {
    for (const seed of [3, 17, 4242]) {
      expect(createMatch({ seed, humanCount: 0 }).monsters).toEqual(createMatch({ seed, humanCount: 0 }).monsters);
    }
  });
});

describe('怪物仇恨与拴绳', () => {
  it('靠近会被盯上；追出太远就放弃，跑回家并回满血', () => {
    const state = createMatch({ seed: 8, humanCount: 8 });
    const f = state.fighters[0]!;
    // 找离 0 号出生点最近的一只棘妖。
    let m = state.monsters[0]!;
    for (const c of state.monsters) {
      if (c.tier === 1 && Math.hypot(c.x - f.x, c.z - f.z) < Math.hypot(m.x - f.x, m.z - f.z)) m = c;
    }
    // 只留这一只怪，其他人挪到地图另一头：不然 0 号带着怪跑过同出生点的另一个人身边时，那个人会顺手把怪打死
    //（怪物窝的摆法一变，这只怪和出生点的相对位置就变了，以前只是碰巧没路过）。
    for (const c of state.monsters) if (c !== m) c.alive = false;
    for (const o of state.fighters) {
      if (o === f) continue;
      o.x = -f.x + o.id * 6;
      o.z = -f.z;
    }
    // 站在警戒范围外：不会被盯上。
    const away = { x: f.x - m.x, z: f.z - m.z };
    const len = Math.hypot(away.x, away.z);
    away.x /= len;
    away.z /= len;
    f.x = m.x + away.x * (MONSTER_AGGRO_RADIUS + 2);
    f.z = m.z + away.z * (MONSTER_AGGRO_RADIUS + 2);
    for (let i = 0; i < 30; i++) stepMatch(state, []);
    expect(m.targetFighterId).toBe(-1);

    // 走进警戒范围：被盯上并追过来。
    f.x = m.x + away.x * (MONSTER_AGGRO_RADIUS - 3);
    f.z = m.z + away.z * (MONSTER_AGGRO_RADIUS - 3);
    stepMatch(state, []);
    expect(m.targetFighterId).toBe(0);
    m.hp = 50;

    // 玩家一直往外跑，怪追出去。记录它离家最远跑了多远。
    const run: FighterInput = { moveX: away.x, moveZ: away.z, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
    let maxFromHome = 0;
    let sawReturning = false;
    for (let i = 0; i < 60 * 40; i++) {
      stepMatch(state, [run]);
      maxFromHome = Math.max(maxFromHome, Math.hypot(m.x - m.homeX, m.z - m.homeZ));
      if (m.returning) sawReturning = true;
      if (sawReturning && !m.returning) break;
    }
    expect(sawReturning).toBe(true);
    expect(maxFromHome).toBeGreaterThan(MONSTER_LEASH_RADIUS * 0.5);
    expect(maxFromHome).toBeLessThanOrEqual(MONSTER_LEASH_RADIUS + 0.5);
    // 到家：位置回到原点、满血、没有目标。
    expect(m.returning).toBe(false);
    expect(m.x).toBe(m.homeX);
    expect(m.z).toBe(m.homeZ);
    expect(m.hp).toBe(m.maxHp);
    expect(m.targetFighterId).toBe(-1);
  });

  it('目标死了就回家', () => {
    const state = createMatch({ seed: 8, humanCount: 8 });
    const f = state.fighters[0]!;
    const m = state.monsters.find((c) => c.tier === 2)!;
    f.x = m.x + 6;
    f.z = m.z;
    for (let i = 0; i < 30; i++) stepMatch(state, []);
    expect(m.targetFighterId).toBe(0);
    f.hp = 1;
    for (let i = 0; i < 60 * 30 && f.alive; i++) stepMatch(state, []);
    expect(f.alive).toBe(false);
    expect(f.killedBy).toBe('荒牙狼');
    for (let i = 0; i < 60 * 10; i++) stepMatch(state, []);
    expect(m.targetFighterId).toBe(-1);
    expect(m.returning).toBe(false);
    expect(m.hp).toBe(m.maxHp);
    expect(Math.hypot(m.x - m.homeX, m.z - m.homeZ)).toBeLessThan(0.01);
  });
});

describe('怪物不能被白嫖（放风筝）', () => {
  it('怪物的攻击距离不短于玩家的普攻距离', () => {
    expect(MONSTER_ATTACK_RANGE).toBeGreaterThanOrEqual(ATTACK_RANGE);
  });

  it.each([2, 3, 4, 5, BOSS_TIER] as const)('卡着自己的普攻距离绕圈打 %i 档怪：怪照样打得到人', (tier) => {
    const state = createMatch({ seed: 21, humanCount: 8 });
    const f = state.fighters[0]!;
    const m = state.monsters.find((c) => c.tier === tier)!;
    // 只留这一只怪；其他人原地不动（离得很远）。
    for (const c of state.monsters) if (c !== m) c.alive = false;
    // 给足血量，保证能看到“打满全程挨了多少下”。
    f.stats.maxHp = 1e6;
    f.hp = 1e6;
    f.x = m.x + 8;
    f.z = m.z;
    const fighterReach = FIGHTER_RADIUS + m.radius + ATTACK_RANGE;
    const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: true, interact: false, lootChoice: 'none' };
    let hitsTaken = 0;
    let hitsDealt = 0;
    for (let i = 0; i < 60 * 60 && m.alive; i++) {
      // 放风筝脚本：尽量站在“我刚好够得着”的最外沿，绕着怪的家转圈，永远不站着不动。
      const dx = f.x - m.x;
      const dz = f.z - m.z;
      const d = Math.hypot(dx, dz) || 1;
      const hx = f.x - m.homeX;
      const hz = f.z - m.homeZ;
      const h = Math.hypot(hx, hz) || 1;
      if (d > fighterReach - 0.1) {
        input.moveX = -dx / d;
        input.moveZ = -dz / d;
      } else if (d < fighterReach - 0.5) {
        input.moveX = dx / d;
        input.moveZ = dz / d;
      } else {
        input.moveX = -hz / h;
        input.moveZ = hx / h;
      }
      stepMatch(state, [input]);
      for (const e of state.events) {
        if (e.type !== 'attack') continue;
        if (e.attackerKind === 'monster' && e.targetId === 0) hitsTaken++;
        if (e.attackerKind === 'fighter' && e.attackerId === 0 && !e.skill) hitsDealt++;
      }
    }
    const cfg = MONSTER_TIERS[tier - 1]!;
    expect(hitsDealt).toBeGreaterThan(0);
    // 我每出 N 刀，怪按它自己的攻击间隔也该还手差不多 N × (我的间隔 ÷ 它的间隔) 下；至少要有一半。
    expect(hitsTaken).toBeGreaterThanOrEqual(Math.floor((hitsDealt / cfg.attackIntervalSeconds) * 0.5));
    expect(hitsTaken).toBeGreaterThan(0);
  });
});

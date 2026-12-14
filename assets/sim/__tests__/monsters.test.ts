import { describe, expect, it } from 'vitest';
import {
  ATTACK_RANGE,
  FIGHTER_RADIUS,
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_ATTACK_RANGE,
  MONSTER_LEASH_RADIUS,
  MONSTER_TIERS,
} from '../config.ts';
import { createMatch, stepMatch } from '../match.ts';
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
    expect(boss.tier).toBe(4);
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

describe('怪物仇恨与拴绳', () => {
  it('靠近会被盯上；追出太远就放弃，跑回家并回满血', () => {
    const state = createMatch({ seed: 8, humanCount: 8 });
    const f = state.fighters[0]!;
    // 找离 0 号出生点最近的一只棘妖。
    let m = state.monsters[0]!;
    for (const c of state.monsters) {
      if (c.tier === 1 && Math.hypot(c.x - f.x, c.z - f.z) < Math.hypot(m.x - f.x, m.z - f.z)) m = c;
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

  it.each([2, 3, 4] as const)('卡着自己的普攻距离绕圈打 %i 档怪：怪照样打得到人', (tier) => {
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

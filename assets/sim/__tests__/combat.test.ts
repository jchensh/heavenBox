import { describe, expect, it } from 'vitest';
import { ATTACK_INTERVAL_SECONDS, MELEE_CLEAVE, SKILL_DASH, SKILL_WHIRLWIND, TICKS_PER_SECOND } from '../config.ts';
import { expectedDamage, killFighter, rollDamage } from '../damage.ts';
import { refreshFighterStats } from '../gear.ts';
import { createMatch, NO_INPUT, stepMatch } from '../match.ts';
import type { FighterInput, MatchState } from '../types.ts';

/** 全是真人（都不动）的一局，并把 0 号和 1 号摆到地图上一块空地里面对面站着。 */
function duelState(gap = 2): MatchState {
  const state = createMatch({ seed: 11, humanCount: 8 });
  // 中心首领场地边上没有障碍物；把首领和其他怪都清掉，免得干扰。
  for (const m of state.monsters) m.alive = false;
  const a = state.fighters[0]!;
  const b = state.fighters[1]!;
  a.x = 20;
  a.z = 0;
  b.x = 20 + gap;
  b.z = 0;
  return state;
}

describe('伤害公式', () => {
  it('期望伤害 = 攻击 × 100 / (100 + 防御)', () => {
    expect(expectedDamage(100, 0)).toBe(100);
    expect(expectedDamage(100, 100)).toBe(50);
    expect(expectedDamage(180, 70)).toBeCloseTo(105.88, 2);
  });

  it('实际伤害在期望值的 ±10% 以内，是整数，至少为 1', () => {
    const state = createMatch({ seed: 3, humanCount: 8 });
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < 2000; i++) {
      const d = rollDamage(state, 100, 100);
      expect(Number.isInteger(d)).toBe(true);
      min = Math.min(min, d);
      max = Math.max(max, d);
    }
    expect(min).toBe(45);
    expect(max).toBe(55);
    expect(rollDamage(state, 0.1, 1000)).toBe(1);
  });
});

describe('自动普攻', () => {
  it('范围内有人就自动互砍，每次间隔 1 秒', () => {
    const state = duelState();
    stepMatch(state, []);
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    expect(a.targetKind).toBe('fighter');
    expect(a.targetId).toBe(1);
    const firstHit = 1000 - b.hp;
    expect(firstHit).toBeGreaterThanOrEqual(45);
    expect(firstHit).toBeLessThanOrEqual(55);
    expect(a.hp).toBeLessThan(1000);
    expect(state.events.filter((e) => e.type === 'attack').length).toBe(2);
    // 冷却期间不会再出手。
    const hpAfterFirst = b.hp;
    for (let i = 0; i < ATTACK_INTERVAL_SECONDS * TICKS_PER_SECOND - 1; i++) stepMatch(state, []);
    expect(b.hp).toBe(hpAfterFirst);
    stepMatch(state, []);
    expect(b.hp).toBeLessThan(hpAfterFirst);
  });

  it('够不着就不打', () => {
    const state = duelState(8);
    for (let i = 0; i < 120; i++) stepMatch(state, []);
    expect(state.fighters[0]!.hp).toBe(1000);
    expect(state.fighters[0]!.targetKind).toBe('none');
  });

  it('防御会减伤', () => {
    const state = duelState();
    const b = state.fighters[1]!;
    b.gear = [-1, -1, 3, -1];
    refreshFighterStats(b);
    const before = b.hp;
    stepMatch(state, []);
    const hit = before - b.hp;
    // 50 × 100 / 170 ≈ 29.4，±10%
    expect(hit).toBeGreaterThanOrEqual(26);
    expect(hit).toBeLessThanOrEqual(33);
  });
});

describe('技能', () => {
  it('冲刺：约 0.25 秒内位移 9 米，期间免疫伤害，之后进入冷却', () => {
    const state = duelState();
    const b = state.fighters[1]!;
    const dashInput: FighterInput = { moveX: 1, moveZ: 0, dash: true, whirlwind: false };
    const startX = b.x;
    stepMatch(state, [NO_INPUT, dashInput]);
    expect(state.events.some((e) => e.type === 'dash' && e.fighterId === 1)).toBe(true);
    expect(b.dashTicks).toBeGreaterThan(0);
    // 0 号本来这一步会砍到 1 号，但 1 号在冲刺，没掉血。
    expect(b.hp).toBe(1000);
    for (let i = 0; i < SKILL_DASH.durationSeconds * TICKS_PER_SECOND; i++) stepMatch(state, [NO_INPUT, NO_INPUT]);
    expect(b.dashTicks).toBe(0);
    expect(b.x - startX).toBeCloseTo(SKILL_DASH.distance, 5);
    expect(b.hp).toBe(1000);
    expect(b.skillCdTicks[0]).toBeGreaterThan(5 * TICKS_PER_SECOND);
    // 冷却中再按没用。
    const x = b.x;
    stepMatch(state, [NO_INPUT, { moveX: 0, moveZ: 0, dash: true, whirlwind: false }]);
    expect(b.x).toBe(x);
  });

  it('冲刺免疫覆盖全部冲刺步数：位移的每一步都打不到，冲完的下一步才会挨打', () => {
    const state = duelState();
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    const dashTicks = Math.round(SKILL_DASH.durationSeconds * TICKS_PER_SECOND);
    const dash: FighterInput = { moveX: 1, moveZ: 0, dash: true, whirlwind: false };
    let movedTicks = 0;
    let firstHitStep = -1;
    for (let step = 0; step < dashTicks + 5 && firstHitStep < 0; step++) {
      // 攻击者每一步都被摆到 2 米外，并且普攻随时可出手。
      a.x = b.x - 2;
      a.z = b.z;
      a.attackCdTicks = 0;
      const beforeX = b.x;
      stepMatch(state, [NO_INPUT, step === 0 ? dash : NO_INPUT]);
      if (b.x !== beforeX) {
        movedTicks++;
        // 还在冲刺位移的这一步一定没掉血。
        expect(b.hp).toBe(1000);
      }
      if (b.hp < 1000) firstHitStep = step;
    }
    expect(movedTicks).toBe(dashTicks);
    // 第 0～14 步在冲刺，第 15 步（冲完后的第一步）才挨到第一刀。
    expect(firstHitStep).toBe(dashTicks);
  });

  it('旋风斩：打到周围一圈所有敌人，伤害是攻击力的 2.5 倍', () => {
    const state = duelState(4);
    const c = state.fighters[2]!;
    c.x = 20;
    c.z = 4;
    const far = state.fighters[3]!;
    far.x = 20;
    far.z = -9;
    const a = state.fighters[0]!;
    stepMatch(state, [{ moveX: 0, moveZ: 0, dash: false, whirlwind: true }]);
    expect(state.events.some((e) => e.type === 'whirlwind' && e.fighterId === 0)).toBe(true);
    const expected = 50 * SKILL_WHIRLWIND.damageMultiplier;
    for (const id of [1, 2]) {
      const hit = 1000 - state.fighters[id]!.hp;
      expect(hit).toBeGreaterThanOrEqual(Math.floor(expected * 0.9));
      expect(hit).toBeLessThanOrEqual(Math.ceil(expected * 1.1));
    }
    expect(far.hp).toBe(1000);
    expect(a.lastWhirlwindTick).toBe(1);
    expect(a.skillCdTicks[1]).toBe(SKILL_WHIRLWIND.cooldownSeconds * TICKS_PER_SECOND);
  });
});

describe('普攻顺劈（只对怪物）', () => {
  /** 0 号站在 (20,0)，把几只史莱姆摆到指定位置（其余怪都清掉），血量调高方便数刀数。 */
  function cleaveState(spots: readonly (readonly [number, number])[]): MatchState {
    const state = duelState(60);
    const slimes = state.monsters.filter((m) => m.tier === 1).slice(0, spots.length);
    slimes.forEach((m, i) => {
      m.alive = true;
      m.x = 20 + spots[i]![0];
      m.z = spots[i]![1];
      m.homeX = m.x;
      m.homeZ = m.z;
      m.hp = 100000;
      m.maxHp = 100000;
    });
    return state;
  }
  function monsterHits(state: MatchState): number[] {
    const ids: number[] = [];
    for (const e of state.events) {
      if (e.type === 'attack' && e.attackerKind === 'fighter' && e.attackerId === 0 && e.targetKind === 'monster') {
        expect(e.skill).toBe(false);
        ids.push(e.targetId);
      }
    }
    return ids;
  }

  it('一刀最多砍中 MELEE_CLEAVE.maxTargets 只：主目标 + 身前最近的几只', () => {
    // 身前（+Z 方向）挤着 5 只。
    const state = cleaveState([[0, 2], [0.9, 1.9], [-0.9, 1.9], [1.6, 1.4], [-1.6, 1.4]]);
    stepMatch(state, []);
    const hit = monsterHits(state);
    expect(hit.length).toBe(MELEE_CLEAVE.maxTargets);
    expect(new Set(hit).size).toBe(hit.length);
    // 主目标（最近的那只）一定在里面，而且排第一。
    expect(hit[0]).toBe(state.fighters[0]!.targetId);
    // 冷却只算一次。
    expect(state.fighters[0]!.attackCdTicks).toBe(ATTACK_INTERVAL_SECONDS * TICKS_PER_SECOND);
  });

  it('身后的怪砍不到', () => {
    // 主目标在正前方，另一只在正后方（都在普攻距离内）。
    const state = cleaveState([[0, 1.8], [0, -2.2]]);
    stepMatch(state, []);
    const hit = monsterHits(state);
    expect(hit.length).toBe(1);
    expect(hit[0]).toBe(state.fighters[0]!.targetId);
  });

  it('够不着的怪砍不到', () => {
    const state = cleaveState([[0, 2], [0, 6]]);
    stepMatch(state, []);
    expect(monsterHits(state).length).toBe(1);
  });

  it('打玩家不带顺劈：旁边站着别人也只打一个', () => {
    const state = duelState(2);
    const c = state.fighters[2]!;
    c.x = 21;
    c.z = 1.5;
    stepMatch(state, []);
    const hits = state.events.filter(
      (e) => e.type === 'attack' && e.attackerKind === 'fighter' && e.attackerId === 0 && e.targetKind === 'fighter',
    );
    expect(hits.length).toBe(1);
  });
});

describe('击杀与死亡', () => {
  it('打死人：击杀数 +1、回 30% 血、死者名次正确并掉出全部装备', () => {
    const state = duelState();
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    b.gear = [1, 2, -1, 3];
    refreshFighterStats(b);
    b.hp = 1;
    a.hp = 500;
    stepMatch(state, []);
    expect(b.alive).toBe(false);
    expect(b.rank).toBe(8);
    expect(b.killedBy).toBe(a.name);
    expect(b.deathTick).toBe(1);
    expect(a.kills).toBe(1);
    // 500 + 30% × 1000，再减去 1 号临死前可能砍到的一刀（他拿着绿武器，攻击 95，最多 105）。
    expect(a.hp).toBeGreaterThanOrEqual(800 - 105);
    const death = state.events.find((e) => e.type === 'fighter-death');
    expect(death).toMatchObject({ fighterId: 1, killerKind: 'fighter', killerId: 0, rank: 8 });
    const drops = state.events.filter((e) => e.type === 'loot-drop');
    expect(drops.length).toBe(3);
    expect(b.gear).toEqual([-1, -1, -1, -1]);
    for (const d of drops) {
      if (d.type !== 'loot-drop') continue;
      expect(Math.hypot(d.x - b.x, d.z - b.z)).toBeLessThan(4);
    }
  });

  it('只剩一人时比赛结束，他是第 1 名', () => {
    const state = duelState();
    for (let i = 2; i < 8; i++) killFighter(state, state.fighters[i]!, 'circle', -1);
    expect(state.phase).toBe('running');
    expect(state.fighters[7]!.rank).toBe(3);
    state.fighters[1]!.hp = 1;
    stepMatch(state, []);
    expect(state.phase).toBe('finished');
    expect(state.winnerId).toBe(0);
    expect(state.fighters[0]!.rank).toBe(1);
    expect(state.fighters[1]!.rank).toBe(2);
    expect(state.events.some((e) => e.type === 'match-end' && e.winnerId === 0)).toBe(true);
    // 结束后再推进：不再变化，事件清空。
    const tick = state.tick;
    stepMatch(state, []);
    expect(state.tick).toBe(tick);
    expect(state.events.length).toBe(0);
  });
});

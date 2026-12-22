/**
 * 自动普攻选目标的规矩：打怪的时候不会莫名其妙跟旁边的人打起来。
 *  1. 正在交手的人（刚打过我 / 我刚打过他）优先；
 *  2. 否则身边有怪就打怪，旁边站着别的玩家也不理他；
 *  3. 身边只有别的玩家：真人站定了才出第一刀，跑动中擦肩而过不出手；AI 只打自己决定要打的人。
 */
import { describe, expect, it } from 'vitest';
import { ATTACK_RANGE, FIGHTER_HOSTILE_SECONDS, FIGHTER_RADIUS, TICKS_PER_SECOND } from '../config.ts';
import { createMatch, NO_INPUT, stepMatch } from '../match.ts';
import type { FighterInput, MatchState, Monster } from '../types.ts';
import { keepFarBystander } from './helpers.ts';

const REACH = FIGHTER_RADIUS * 2 + ATTACK_RANGE;

/**
 * 两个真人（0 号、1 号）并排站着，都够得着对方；可选在 0 号另一边放一只打不死的棘妖（0 号够得着，1 号够不着）。
 * 其他人和怪都清掉。
 */
function scene(withMonster: boolean): { state: MatchState; slime: Monster } {
  const state = createMatch({ seed: 11, humanCount: 8 });
  const slime = state.monsters.find((m) => m.tier === 1)!;
  for (const m of state.monsters) m.alive = false;
  for (const f of state.fighters) if (f.id > 1) f.alive = false;
  keepFarBystander(state);
  const a = state.fighters[0]!;
  const b = state.fighters[1]!;
  a.x = 20;
  a.z = 0;
  b.x = 20 + REACH - 0.5;
  b.z = 0;
  if (withMonster) {
    slime.alive = true;
    slime.x = 20 - 2;
    slime.z = 0;
    slime.homeX = slime.x;
    slime.homeZ = slime.z;
    slime.hp = 100000;
    slime.maxHp = 100000;
    slime.atk = 0.001;
  }
  return { state, slime };
}

function countHits(state: MatchState, attackerId: number, targetKind: 'fighter' | 'monster'): number {
  let n = 0;
  for (const e of state.events) {
    if (e.type === 'attack' && e.attackerKind === 'fighter' && e.attackerId === attackerId && e.targetKind === targetKind) n++;
  }
  return n;
}

describe('自动普攻选目标', () => {
  it('身边有怪、旁边站着没交过手的玩家：只打怪，不打人', () => {
    const { state } = scene(true);
    let onMonster = 0;
    let onFighter = 0;
    for (let i = 0; i < 5 * TICKS_PER_SECOND; i++) {
      // 1 号每一步都被按住不出手（把它的普攻冷却顶着），只看 0 号怎么选。
      state.fighters[1]!.attackCdTicks = 10;
      stepMatch(state, []);
      onMonster += countHits(state, 0, 'monster');
      onFighter += countHits(state, 0, 'fighter');
    }
    expect(onMonster).toBe(5);
    expect(onFighter).toBe(0);
    expect(state.fighters[0]!.targetKind).toBe('monster');
  });

  it('被旁边的玩家打了：立刻转过去还手，哪怕身边有怪', () => {
    const { state } = scene(true);
    // 1 号身边没有怪，站定了 → 会打 0 号；0 号挨打后应该放下怪去打 1 号。
    for (let i = 0; i < 3 * TICKS_PER_SECOND; i++) stepMatch(state, []);
    expect(state.fighters[0]!.lastAttackerId).toBe(1);
    expect(state.fighters[0]!.targetKind).toBe('fighter');
    expect(state.fighters[0]!.targetId).toBe(1);
    expect(state.fighters[1]!.hp).toBeLessThan(state.fighters[1]!.stats.maxHp);
  });

  it('交手停下来超过 FIGHTER_HOSTILE_SECONDS 秒：又回去打怪', () => {
    const { state } = scene(true);
    for (let i = 0; i < 2 * TICKS_PER_SECOND; i++) stepMatch(state, []);
    expect(state.fighters[0]!.targetKind).toBe('fighter');
    // 把 1 号挪远（够不着了），等“交战中”过期后再挪回来、并且按住它不出手。
    const b = state.fighters[1]!;
    b.x = 60;
    for (let i = 0; i < (FIGHTER_HOSTILE_SECONDS + 1) * TICKS_PER_SECOND; i++) stepMatch(state, []);
    b.x = 20 + REACH - 0.5;
    let onFighter = 0;
    for (let i = 0; i < 3 * TICKS_PER_SECOND; i++) {
      b.attackCdTicks = 10;
      stepMatch(state, []);
      onFighter += countHits(state, 0, 'fighter');
    }
    expect(onFighter).toBe(0);
    expect(state.fighters[0]!.targetKind).toBe('monster');
  });

  it('身边没有怪：真人站在别人身边会自动打他（想打人就走过去站定）', () => {
    const { state } = scene(false);
    stepMatch(state, []);
    expect(state.fighters[0]!.targetKind).toBe('fighter');
    expect(countHits(state, 0, 'fighter')).toBe(1);
  });

  it('跑动中擦肩而过不会出手；一旦交上手，边追边打也可以', () => {
    const { state } = scene(false);
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    const run: FighterInput = { moveX: 0, moveZ: 1, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
    // 两个人并排一起往北跑（一直在对方的普攻距离内）：谁也不打谁。
    let hits = 0;
    for (let i = 0; i < 2 * TICKS_PER_SECOND; i++) {
      stepMatch(state, [run, run]);
      hits += countHits(state, 0, 'fighter') + countHits(state, 1, 'fighter');
    }
    expect(hits).toBe(0);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(REACH);
    // 0 号停一下 → 出第一刀；之后两人接着跑，0 号也能继续打（已经交上手了）。
    stepMatch(state, [NO_INPUT, run]);
    expect(countHits(state, 0, 'fighter')).toBe(1);
    b.z = a.z;
    let more = 0;
    for (let i = 0; i < 2 * TICKS_PER_SECOND; i++) {
      stepMatch(state, [run, run]);
      more += countHits(state, 0, 'fighter');
    }
    expect(more).toBeGreaterThanOrEqual(1);
  });

  it('清怪的钢刃回旋扫到旁边的玩家：之后还是接着打怪，不会转去追着他砍', () => {
    const { state } = scene(true);
    const b = state.fighters[1]!;
    let onFighter = 0;
    let onMonster = 0;
    for (let i = 0; i < 4 * TICKS_PER_SECOND; i++) {
      b.attackCdTicks = 10;
      stepMatch(state, [{ moveX: 0, moveZ: 0, dash: false, whirlwind: i === 0, interact: false, lootChoice: 'none' }]);
      for (const e of state.events) {
        if (e.type !== 'attack' || e.attackerId !== 0 || e.attackerKind !== 'fighter' || e.skill) continue;
        if (e.targetKind === 'fighter') onFighter++;
        else onMonster++;
      }
    }
    // 钢刃回旋确实扫到了 1 号。
    expect(b.lastAttackerId).toBe(0);
    expect(b.lastAttackerHits).toBe(1);
    expect(onFighter).toBe(0);
    expect(onMonster).toBe(4);
  });

  it('AI 不会因为“碰巧站得近”就出手：没决定打人时，身边的玩家不是它的目标', () => {
    const state = createMatch({ seed: 11, humanCount: 0 });
    for (const m of state.monsters) m.alive = false;
    for (const f of state.fighters) if (f.id > 1) f.alive = false;
    keepFarBystander(state);
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    let hits = 0;
    for (let i = 0; i < 3 * TICKS_PER_SECOND; i++) {
      // 每一步都把两个 AI 按在一起（它们自己会想走开）。
      a.x = 20;
      a.z = 0;
      b.x = 20 + REACH - 0.5;
      b.z = 0;
      stepMatch(state, []);
      hits += countHits(state, 0, 'fighter') + countHits(state, 1, 'fighter');
      expect(a.targetKind).not.toBe('fighter');
      expect(b.targetKind).not.toBe('fighter');
    }
    expect(hits).toBe(0);
  });

  it('被玩家打到会记下“谁、第几步、连着几下”；换人或隔太久就从 1 重新数', () => {
    const { state } = scene(false);
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    expect(b.lastAttackerId).toBe(-1);
    expect(b.lastAttackerHits).toBe(0);
    for (let i = 0; i < 2 * TICKS_PER_SECOND + 1; i++) stepMatch(state, []);
    expect(b.lastAttackerId).toBe(0);
    expect(b.lastAttackerHits).toBe(3);
    expect(a.lastAttackerId).toBe(1);
    // 分开，过了“交战中”的时限再打：重新从 1 数。
    b.x = 60;
    for (let i = 0; i < (FIGHTER_HOSTILE_SECONDS + 1) * TICKS_PER_SECOND; i++) stepMatch(state, []);
    b.x = 20 + REACH - 0.5;
    stepMatch(state, []);
    expect(b.lastAttackerHits).toBe(1);
  });
});

/**
 * AI 行为测试：不该出现“没打算打、却莫名其妙打起来”的开局。
 */
import { describe, expect, it } from 'vitest';
import {
  ATTACK_RANGE,
  BOT_PEACE_SECONDS,
  BOT_PROVOKE_HITS,
  BOT_TIER_MIN_POWER,
  FIGHTER_RADIUS,
  SPAWN_PAIR_GAP,
  TICKS_PER_SECOND,
} from '../config.ts';
import { refreshFighterStats } from '../gear.ts';
import { createMatch, NO_INPUT, stepMatch } from '../match.ts';
import { campRange } from '../monsters.ts';
import type { EquippedRarity, FighterInput, MatchState } from '../types.ts';

const PEACE_TICKS = BOT_PEACE_SECONDS * TICKS_PER_SECOND;

/**
 * 跑前 seconds 秒，返回第一次“玩家打玩家”的描述（没有则为空串）。
 * 开局发育期（BOT_PEACE_SECONDS）里 AI 不主动找人打，所以这段时间不管谁先捡到装备，都不该有人打人。
 */
function firstPvpHit(seed: number, humanCount: number, seconds: number): string {
  const state = createMatch({ seed, humanCount });
  while (state.tick < seconds * TICKS_PER_SECOND && state.phase === 'running') {
    stepMatch(state, [NO_INPUT]);
    for (const e of state.events) {
      if (e.type === 'attack' && e.attackerKind === 'fighter' && e.targetKind === 'fighter') {
        const a = state.fighters[e.attackerId]!;
        return `seed ${seed} 第 ${state.tick} 步 #${a.id}(goal=${a.goal}) 打了 #${e.targetId}，skill=${e.skill}`;
      }
    }
  }
  return '';
}

describe('AI 开局不会误伤同出生点的邻居', () => {
  it('同一出生点的两人确实在旋风斩范围内（前提）', () => {
    expect(SPAWN_PAIR_GAP).toBeLessThan(10);
  });

  it('旁边是挂机的真人：开局发育期（前 60 秒）不会有人打人', () => {
    expect(BOT_PEACE_SECONDS).toBeGreaterThanOrEqual(60);
    for (let seed = 30; seed <= 41; seed++) expect(firstPvpHit(seed, 1, BOT_PEACE_SECONDS)).toBe('');
  });

  it('全 AI：开局发育期（前 60 秒）不会有人打人', () => {
    for (const seed of [11, 12, 14, 19, 303, 5555, 7777, 808]) expect(firstPvpHit(seed, 0, BOT_PEACE_SECONDS)).toBe('');
  });

  /** 两个 AI 面对面站在旋风斩范围内、普攻范围外（其他人和怪都清掉），返回 1 秒内谁放了旋风斩。 */
  function whirlwindCasters(rarityOfBot0: EquippedRarity): number[] {
    const state = createMatch({ seed: 11, humanCount: 0 });
    // 跳过开局发育期（那段时间 AI 不主动打人）。
    state.tick = PEACE_TICKS;
    for (const m of state.monsters) m.alive = false;
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    for (const f of state.fighters) if (f !== a && f !== b) f.alive = false;
    a.x = 20;
    a.z = 0;
    b.x = 24.5;
    b.z = 0;
    for (let s = 0; s < 4; s++) a.gear[s] = rarityOfBot0;
    refreshFighterStats(a);
    a.hp = a.stats.maxHp;
    const casters: number[] = [];
    for (let i = 0; i < TICKS_PER_SECOND; i++) {
      stepMatch(state, []);
      for (const e of state.events) if (e.type === 'whirlwind') casters.push(e.fighterId);
    }
    return casters;
  }

  it('战力相同、没决定开打：站在旋风斩范围内也不会放旋风斩', () => {
    expect(whirlwindCasters(-1)).toEqual([]);
  });

  it('战力碾压、决定开打：会对他放旋风斩', () => {
    expect(whirlwindCasters(3)).toContain(0);
  });

  it('清怪时旁边站着不想打的人：先不放旋风斩，免得把他卷进来', () => {
    const state = createMatch({ seed: 11, humanCount: 0 });
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    for (const f of state.fighters) if (f !== a && f !== b) f.alive = false;
    // 只留一窝史莱姆，摆在 0 号身边；1 号站在旋风斩范围内、普攻范围外。
    const slimes = state.monsters.filter((m) => m.tier === 1).slice(0, 3);
    for (const m of state.monsters) if (!slimes.includes(m)) m.alive = false;
    a.x = 20;
    a.z = 0;
    b.x = 24.5;
    b.z = 0;
    slimes.forEach((m, i) => {
      m.x = 18.4;
      m.z = (i - 1) * 1.3;
      m.homeX = m.x;
      m.homeZ = m.z;
      m.hp = 5000;
      m.maxHp = 5000;
      m.targetFighterId = 0;
    });
    let whirlwinds = 0;
    let pvpHits = 0;
    for (let i = 0; i < 2 * TICKS_PER_SECOND; i++) {
      // 1 号每一步都被按回原地（当成一个站着不动的路人）。
      b.x = 24.5;
      b.z = 0;
      stepMatch(state, []);
      for (const e of state.events) {
        if (e.type === 'whirlwind' && e.fighterId === 0) whirlwinds++;
        if (e.type === 'attack' && e.attackerKind === 'fighter' && e.attackerId === 0 && e.targetKind === 'fighter') pvpHits++;
      }
    }
    expect(whirlwinds).toBe(0);
    expect(pvpHits).toBe(0);
  });
});

describe('AI 按“外圈 → 中圈 → 内圈”的节奏打怪', () => {
  it('战力不够时不会去挑内圈的怪（缩圈还没逼过来之前）', () => {
    for (const seed of [3, 8, 15]) {
      const state = createMatch({ seed, humanCount: 0 });
      // 第一次缩圈开始之前：谁去打了哪一档的怪、当时战力多少。
      while (state.tick < 115 * TICKS_PER_SECOND && state.phase === 'running') {
        stepMatch(state, []);
        for (const f of state.fighters) {
          if (!f.alive || f.goal !== 'farm') continue;
          const m = state.monsters[f.brain.goalId];
          if (m === undefined || !m.alive || m.targetFighterId === f.id) continue;
          // 主动去找（还没被它盯上）的怪，战力必须够这一档的门槛。
          expect(f.power).toBeGreaterThanOrEqual(BOT_TIER_MIN_POWER[m.tier - 1]!);
        }
      }
    }
  });
});

/** 一个真人（0 号）和一个 AI（1 号）面对面，别的人和怪都清掉；可以指定从第几步开始。 */
function humanAndBot(startTick = PEACE_TICKS): MatchState {
  const state = createMatch({ seed: 11, humanCount: 1 });
  state.tick = startTick;
  for (const m of state.monsters) m.alive = false;
  for (const f of state.fighters) if (f.id > 1) f.alive = false;
  const human = state.fighters[0]!;
  const bot = state.fighters[1]!;
  human.x = 20;
  human.z = 0;
  bot.x = 20 + FIGHTER_RADIUS * 2 + ATTACK_RANGE - 0.4;
  bot.z = 0;
  bot.brain.nextThinkTick = startTick + 1;
  return state;
}

describe('真人蹭到 AI 一下，AI 不会跟他拼命', () => {
  it('前提：要连着挨 2 下以上才算“真要打我”', () => {
    expect(BOT_PROVOKE_HITS).toBeGreaterThanOrEqual(2);
  });

  it('战力相同的真人站在 AI 身边打了它一下：AI 让开，不还手、不放旋风斩', () => {
    const state = humanAndBot();
    const human = state.fighters[0]!;
    const bot = state.fighters[1]!;
    let humanHits = 0;
    let botHits = 0;
    let whirlwinds = 0;
    for (let i = 0; i < 6 * TICKS_PER_SECOND; i++) {
      stepMatch(state, [NO_INPUT]);
      for (const e of state.events) {
        if (e.type === 'whirlwind') whirlwinds++;
        if (e.type !== 'attack' || e.targetKind !== 'fighter') continue;
        if (e.attackerId === 0) humanHits++;
        else botHits++;
      }
    }
    expect(humanHits).toBe(1);
    expect(botHits).toBe(0);
    expect(whirlwinds).toBe(0);
    expect(bot.goal).not.toBe('fight');
    // AI 已经走开了（离真人远远超过普攻距离）。
    expect(Math.hypot(bot.x - human.x, bot.z - human.z)).toBeGreaterThan(6);
  });

  it('真人追着打（连着打到第 2 下）：势均力敌的 AI 会还手', () => {
    const state = humanAndBot();
    const human = state.fighters[0]!;
    const bot = state.fighters[1]!;
    const chase: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false };
    let botHits = 0;
    for (let i = 0; i < 8 * TICKS_PER_SECOND; i++) {
      // 每一步把 AI 按回真人身边（相当于真人一直贴着它）；真人站着自动普攻。
      bot.x = human.x + FIGHTER_RADIUS * 2 + ATTACK_RANGE - 0.4;
      bot.z = human.z;
      stepMatch(state, [chase]);
      for (const e of state.events) {
        if (e.type === 'attack' && e.targetKind === 'fighter' && e.targetId === 0 && e.attackerId === 1) botHits++;
      }
    }
    expect(bot.lastAttackerHits).toBeGreaterThanOrEqual(BOT_PROVOKE_HITS);
    expect(bot.goal).toBe('fight');
    expect(botHits).toBeGreaterThan(0);
  });

  it('开局发育期：战力碾压的 AI 也不主动打人；过了发育期才会', () => {
    for (const [startTick, expectFight] of [[0, false], [PEACE_TICKS, true]] as const) {
      const state = humanAndBot(startTick);
      const human = state.fighters[0]!;
      const bot = state.fighters[1]!;
      // 真人站在 AI 普攻够不着、但看得见的地方，一动不动。
      human.x = bot.x - 8;
      for (let s = 0; s < 4; s++) bot.gear[s] = 3;
      refreshFighterStats(bot);
      bot.hp = bot.stats.maxHp;
      let botHits = 0;
      for (let i = 0; i < 4 * TICKS_PER_SECOND; i++) {
        stepMatch(state, [NO_INPUT]);
        for (const e of state.events) {
          if (e.type === 'attack' && e.targetKind === 'fighter' && e.targetId === 0) botHits++;
        }
      }
      expect(botHits > 0).toBe(expectFight);
    }
  });
});

describe('AI 给真人留怪', () => {
  it('开局真人直奔最近的一窝怪：走到的时候，没有 AI 在打这一窝', () => {
    const range = { start: 0, end: 0 };
    let untouched = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const state = createMatch({ seed, humanCount: 1 });
      const human = state.fighters[0]!;
      let nearest = state.monsters[0]!;
      for (const m of state.monsters) {
        if (Math.hypot(m.x - human.x, m.z - human.z) < Math.hypot(nearest.x - human.x, nearest.z - human.z)) nearest = m;
      }
      campRange(nearest.id, nearest.tier, range);
      const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false };
      // 一路走过去，直到离这窝怪 12 米（马上要被它们发现）。
      for (let i = 0; i < 30 * TICKS_PER_SECOND; i++) {
        const dx = nearest.x - human.x;
        const dz = nearest.z - human.z;
        const d = Math.hypot(dx, dz);
        if (d < 12) break;
        input.moveX = dx / d;
        input.moveZ = dz / d;
        stepMatch(state, [input]);
      }
      expect(Math.hypot(nearest.x - human.x, nearest.z - human.z), `seed ${seed} 没走到`).toBeLessThan(13);
      // AI 主动选的目标不能是这一窝（已经被这窝怪盯上的不算：那是它路过时被怪追上了，只能打）。
      let taken = false;
      for (const f of state.fighters) {
        if (!f.isBot || f.goal !== 'farm') continue;
        const inCamp = f.brain.goalId >= range.start && f.brain.goalId < range.end;
        if (!inCamp) continue;
        taken = true;
        let chasedByCamp = false;
        for (let i = range.start; i < range.end; i++) if (state.monsters[i]!.targetFighterId === f.id) chasedByCamp = true;
        expect(chasedByCamp, `seed ${seed}：${f.name} 主动来抢这一窝`).toBe(true);
      }
      let alive = 0;
      for (let i = range.start; i < range.end; i++) if (state.monsters[i]!.alive) alive++;
      if (!taken && alive === range.end - range.start) untouched++;
    }
    console.log(`真人走到最近那窝怪时，整窝原封不动的有 ${untouched}/20 局`);
    expect(untouched).toBeGreaterThanOrEqual(16);
  });
});

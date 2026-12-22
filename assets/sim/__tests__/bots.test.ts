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
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_TIERS,
  SPAWN_PAIR_GAP,
  TICKS_PER_SECOND,
} from '../config.ts';
import { botCanKill } from '../bots.ts';
import { createMatch, NO_INPUT, stepMatch } from '../match.ts';
import { campRange } from '../monsters.ts';
import type { EquippedRarity, FighterInput, MatchState, Monster } from '../types.ts';
import { equipFullSet, keepFarBystander } from './helpers.ts';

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
  it('同一出生点的两人确实在钢刃回旋范围内（前提）', () => {
    expect(SPAWN_PAIR_GAP).toBeLessThan(10);
  });

  it('旁边是挂机的真人：开局发育期（前 60 秒）不会有人打人', () => {
    expect(BOT_PEACE_SECONDS).toBeGreaterThanOrEqual(60);
    for (let seed = 30; seed <= 41; seed++) expect(firstPvpHit(seed, 1, BOT_PEACE_SECONDS)).toBe('');
  });

  it('全 AI：开局发育期（前 60 秒）不会有人打人', () => {
    for (const seed of [11, 12, 14, 19, 303, 5555, 7777, 808]) expect(firstPvpHit(seed, 0, BOT_PEACE_SECONDS)).toBe('');
  });

  /** 两个 AI 面对面站在钢刃回旋范围内、普攻范围外（其他人和怪都清掉），返回 1 秒内谁放了钢刃回旋。 */
  function whirlwindCasters(rarityOfBot0: EquippedRarity): number[] {
    const state = createMatch({ seed: 11, humanCount: 0 });
    // 跳过开局发育期（那段时间 AI 不主动打人）。
    state.tick = PEACE_TICKS;
    for (const m of state.monsters) m.alive = false;
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    for (const f of state.fighters) if (f !== a && f !== b) f.alive = false;
    keepFarBystander(state);
    a.x = 20;
    a.z = 0;
    b.x = 24.5;
    b.z = 0;
    equipFullSet(a, rarityOfBot0);
    const casters: number[] = [];
    for (let i = 0; i < TICKS_PER_SECOND; i++) {
      stepMatch(state, []);
      for (const e of state.events) if (e.type === 'whirlwind') casters.push(e.fighterId);
    }
    return casters;
  }

  it('战力相同、没决定开打：站在钢刃回旋范围内也不会放钢刃回旋', () => {
    expect(whirlwindCasters(-1)).toEqual([]);
  });

  it('战力碾压、决定开打：会对他放钢刃回旋', () => {
    expect(whirlwindCasters(3)).toContain(0);
  });

  it('清怪时旁边站着不想打的人：先不放钢刃回旋，免得把他卷进来', () => {
    const state = createMatch({ seed: 11, humanCount: 0 });
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    for (const f of state.fighters) if (f !== a && f !== b) f.alive = false;
    keepFarBystander(state);
    // 只留一窝棘妖，摆在 0 号身边；1 号站在钢刃回旋范围内、普攻范围外。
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
          // 已经盯上我的怪不算“主动去找”；刚放弃追我、正在回家的怪也不算（AI 下一次“想”就会换目标）。
          if (m === undefined || !m.alive || m.targetFighterId === f.id || m.returning) continue;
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
  keepFarBystander(state);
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

  it('战力相同的真人站在 AI 身边打了它一下：AI 让开，不还手、不放钢刃回旋', () => {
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
    const chase: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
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
      equipFullSet(bot, 5);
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
      const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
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

/**
 * 怪物密度变成三倍以后，两窝之间常常只隔十几米。AI 估“打不打得过”时要把会一起上来的邻窝也算进去，
 * 逃跑时也不能一头扎进别的怪窝里（以前只算目标自己那一窝、逃跑只看背离威胁的方向）。
 */
describe('AI 会把隔壁的怪窝算进危险里', () => {
  /** 一个 AI（0 号，一身霜银 + 扈从高阶）和两窝灰疤兽人：A 窝摆在 (60, 0) 一带，B 窝摆在 A 窝东边 gap 米处；其余的人和怪都清掉。 */
  function twoCamps(gap: number): { state: MatchState; campA: Monster[]; campB: Monster[] } {
    const state = createMatch({ seed: 11, humanCount: 0 });
    const range = { start: 0, end: 0 };
    const orcs = state.monsters.filter((m) => m.tier === 3);
    campRange(orcs[0]!.id, 3, range);
    const campA = state.monsters.slice(range.start, range.end);
    campRange(range.end, 3, range);
    const campB = state.monsters.slice(range.start, range.end);
    for (const m of state.monsters) if (!campA.includes(m) && !campB.includes(m)) m.alive = false;
    const place = (camp: Monster[], cx: number): void => {
      camp.forEach((m, i) => {
        m.x = cx + (i % 2) * 2;
        m.z = (i - 1) * 2;
        m.homeX = m.x;
        m.homeZ = m.z;
      });
    };
    place(campA, 60);
    place(campB, 60 + gap);
    const f = state.fighters[0]!;
    for (const o of state.fighters) if (o !== f) o.alive = false;
    equipFullSet(f, 2, 2);
    // 站在 A 窝西边，够不着也惊动不了任何怪。
    f.x = 40;
    f.z = 0;
    return { state, campA, campB };
  }

  it('前提：这身装备打一窝灰疤兽人是打得过的', () => {
    const { state, campA } = twoCamps(200);
    expect(botCanKill(state, state.fighters[0]!, campA[0]!)).toBe(true);
  });

  it('邻窝就在警戒距离内（打起来一定会被引来）：算成打不过', () => {
    // B 窝贴在 A 窝东边 6 米：打 A 窝最东边那只时，B 窝的怪离我不到警戒距离。
    const { state, campA } = twoCamps(6);
    const f = state.fighters[0]!;
    const target = campA.reduce((a, b) => (b.x > a.x ? b : a));
    expect(botCanKill(state, f, target)).toBe(false);
  });

  it('邻窝离得够远（打起来惊动不了）：照样打得过', () => {
    const { state, campA } = twoCamps(MONSTER_AGGRO_RADIUS * 2 + 12);
    const f = state.fighters[0]!;
    for (const m of campA) expect(botCanKill(state, f, m)).toBe(true);
  });

  it('别的窝已经盯上我了（不管它们现在离目标多远）：也算进去', () => {
    const { state, campA, campB } = twoCamps(200);
    const f = state.fighters[0]!;
    // B 窝正从我身后追过来（离 A 窝很远，但已经盯上我）。
    campB.forEach((m, i) => {
      m.x = f.x - 8;
      m.z = (i - 1) * 2;
      m.targetFighterId = f.id;
    });
    expect(botCanKill(state, f, campA[0]!)).toBe(false);
    // 它们盯的是别人的话，和我无关。
    for (const m of campB) m.targetFighterId = 3;
    expect(botCanKill(state, f, campA[0]!)).toBe(true);
  });

  it('估算只看“这一步”的怪：存档读回来、或者网格没建的时候（直接调用），结果一样', () => {
    const { state, campA } = twoCamps(6);
    const f = state.fighters[0]!;
    const target = campA.reduce((a, b) => (b.x > a.x ? b : a));
    const before = botCanKill(state, f, target);
    const copy = JSON.parse(JSON.stringify(state)) as MatchState;
    expect(botCanKill(copy, copy.fighters[0]!, copy.monsters[target.id]!)).toBe(before);
  });

  it('残血被怪追着逃跑：不会直直穿过正后方的另一窝怪（绕开它跑）', () => {
    const state = createMatch({ seed: 11, humanCount: 0 });
    const range = { start: 0, end: 0 };
    const wolves = state.monsters.filter((m) => m.tier === 2);
    campRange(wolves[0]!.id, 2, range);
    const chasers = state.monsters.slice(range.start, range.end);
    campRange(range.end, 2, range);
    const idle = state.monsters.slice(range.start, range.end);
    for (const m of state.monsters) if (!chasers.includes(m) && !idle.includes(m)) m.alive = false;
    const f = state.fighters[0]!;
    for (const o of state.fighters) if (o !== f) o.alive = false;
    equipFullSet(f, 1, 1);
    f.x = 100;
    f.z = 0;
    // 残血（低于逃跑线），西边贴着一窝正在打我的狼。
    f.hp = f.stats.maxHp * 0.2;
    chasers.forEach((m, i) => {
      m.x = 97;
      m.z = (i - 2) * 1.5;
      m.homeX = m.x;
      m.homeZ = m.z;
      m.targetFighterId = f.id;
      // 这个测试只看往哪跑：追我的狼先别出手。
      m.attackCdTicks = 9999;
    });
    // 正东 16 米（背离威胁的方向上）是另一窝还在待机的狼。
    idle.forEach((m, i) => {
      m.x = 116 + (i % 2) * 2;
      m.z = (i - 2) * 1.5;
      m.homeX = m.x;
      m.homeZ = m.z;
    });
    f.brain.nextThinkTick = 1;
    let pulled = false;
    let sawFlee = false;
    for (let i = 0; i < 4 * TICKS_PER_SECOND; i++) {
      stepMatch(state, []);
      if (f.goal === 'flee') sawFlee = true;
      for (const m of idle) if (m.targetFighterId === f.id) pulled = true;
    }
    expect(sawFlee).toBe(true);
    expect(f.alive).toBe(true);
    expect(pulled).toBe(false);
    // 确实跑开了（不是站着没动），而且是往东边那一侧绕过去的（没有回头冲进追兵里）。
    expect(Math.hypot(f.x - 100, f.z)).toBeGreaterThan(8);
    expect(f.x).toBeGreaterThan(97);
  });
});

/**
 * 第 5 轮（五档普通怪）以后实测出现过：被怪追着跑的 AI 一路往圆心逃，沿途惹上越来越强的怪，
 * 最后死在自己根本打不了的环带里（追兵是往里走时惹来的，在身后 = 外侧，“背离追兵”正好指向圆心）。
 * 现在逃跑挑方向时：被怪追着就不往更里面跑；惊动的怪按“有多疼”算，不是一只算 1；被人追也不越过自己战力够得上的最里一环。
 */
describe('AI 逃跑不会越跑越往里', () => {
  /** 只留 0 号 AI（一身粗铁 + 扈从初阶，残血）站在 (150, 0)，和指定的几窝怪；别的人和怪都清掉。 */
  function fleeScene(camps: readonly Monster[][]): MatchState {
    const state = camps[0]![0] !== undefined ? stateOf.get(camps[0]![0])! : createMatch({ seed: 11, humanCount: 0 });
    const keep = new Set(camps.flat());
    for (const m of state.monsters) if (!keep.has(m)) m.alive = false;
    const f = state.fighters[0]!;
    for (const o of state.fighters) if (o !== f) o.alive = false;
    equipFullSet(f, 1, 1);
    f.x = 150;
    f.z = 0;
    f.hp = f.stats.maxHp * 0.2;
    f.brain.nextThinkTick = 1;
    return state;
  }
  const stateOf = new Map<Monster, MatchState>();
  /** 新开一局，按档位取出前 n 窝怪。 */
  function takeCamps(tiers: readonly number[]): Monster[][] {
    const state = createMatch({ seed: 11, humanCount: 0 });
    const range = { start: 0, end: 0 };
    const next = new Map<number, number>();
    return tiers.map((tier) => {
      const from = next.get(tier) ?? state.monsters.find((m) => m.tier === tier)!.id;
      campRange(from, tier as Monster['tier'], range);
      next.set(tier, range.end);
      const camp = state.monsters.slice(range.start, range.end);
      for (const m of camp) stateOf.set(m, state);
      return camp;
    });
  }
  function put(m: Monster, x: number, z: number): void {
    m.x = x;
    m.z = z;
    m.homeX = x;
    m.homeZ = z;
  }

  it('追兵在外侧（背离它们 = 朝圆心）：横着甩开，不往里扎', () => {
    const [chasers] = takeCamps([2]) as [Monster[]];
    const state = fleeScene([chasers]);
    const f = state.fighters[0]!;
    // 东边（外侧）贴着一窝正在追我的狼；这个测试只看往哪跑，先别让它们出手。
    chasers.forEach((m, i) => {
      put(m, 153, (i - 2) * 1.5);
      m.targetFighterId = f.id;
      m.attackCdTicks = 9999;
    });
    let minR = Infinity;
    let sawFlee = false;
    for (let i = 0; i < 6 * TICKS_PER_SECOND; i++) {
      stepMatch(state, []);
      if (f.goal === 'flee') sawFlee = true;
      const r = Math.hypot(f.x, f.z);
      if (r < minR) minR = r;
    }
    expect(sawFlee).toBe(true);
    expect(f.alive).toBe(true);
    // 确实跑开了，而且全程没有比出发点靠里多少（直直往里跑的话 6 秒能扎进去四十来米）。
    expect(Math.hypot(f.x - 150, f.z)).toBeGreaterThan(10);
    expect(minR).toBeGreaterThan(150 - 10);
  });

  it('每条路都会惊动怪：宁可惊动一大窝棘妖，也不去惊动两只烬鳞龙裔', () => {
    const [chasers, dragonkin, thornsA, thornsB] = takeCamps([2, 4, 1, 1]) as [Monster[], Monster[], Monster[], Monster[]];
    const state = fleeScene([chasers, dragonkin, thornsA, thornsB]);
    const f = state.fighters[0]!;
    // 西边（里侧）贴着追我的狼，所以“背离威胁”是正东。
    chasers.forEach((m, i) => {
      put(m, 147, (i - 2) * 1.5);
      m.targetFighterId = f.id;
      m.attackCdTicks = 9999;
    });
    // 正东 17 米：两只待机的烬鳞龙裔（只数少，但一只顶一窝）。多出来的不要。
    dragonkin.forEach((m, i) => {
      if (i >= 2) m.alive = false;
      else put(m, 167, i === 0 ? -1.5 : 1.5);
    });
    // 东北、东南各一窝待机的棘妖（只数多，但不疼）：往两侧偏的路都会惊动它们。
    thornsA.forEach((m, i) => put(m, 157 + (i % 2), 12.5 + (i >> 1)));
    thornsB.forEach((m, i) => put(m, 157 + (i % 2), -12.5 - (i >> 1)));
    for (const m of [...thornsA, ...thornsB]) m.attackCdTicks = 9999;
    expect(thornsA.length + thornsB.length).toBeGreaterThan(2 * 2);
    // 只看刚决定逃跑时挑的方向（之后被惊动的棘妖也成了追兵，“背离威胁”的方向就变了）。
    stepMatch(state, []);
    stepMatch(state, []);
    expect(f.goal).toBe('flee');
    const gx = f.brain.goalX - f.x;
    const gz = f.brain.goalZ - f.z;
    // 逃跑的这一程（我 → 目标点）离两只龙裔都在警戒距离以外：没有照直往东跑。
    for (const m of dragonkin.slice(0, 2)) {
      const len = Math.hypot(gx, gz);
      const along = Math.max(0, Math.min(len, ((m.x - f.x) * gx + (m.z - f.z) * gz) / len));
      const d = Math.hypot(m.x - f.x - (gx / len) * along, m.z - f.z - (gz / len) * along);
      expect(d).toBeGreaterThan(MONSTER_AGGRO_RADIUS);
    }
    // 是往东边那一侧偏开的（没有回头冲进追兵里）。
    expect(gx).toBeGreaterThan(0);
  });

  it('被打不过的人追：也不会越过自己战力够得上的最里一环（光身的人不往狼群里逃）', () => {
    const state = createMatch({ seed: 11, humanCount: 1 });
    state.tick = PEACE_TICKS;
    for (const m of state.monsters) m.alive = false;
    for (const o of state.fighters) if (o.id > 1) o.alive = false;
    keepFarBystander(state);
    const human = state.fighters[0]!;
    const bot = state.fighters[1]!;
    equipFullSet(human, 5, 4);
    // 光身（战力不到打荒牙狼的门槛）：最里只该待在棘妖那一环。
    expect(bot.power).toBeLessThan(BOT_TIER_MIN_POWER[1]!);
    const ringInner = MONSTER_TIERS[0]!.ringInner * MAP_RADIUS;
    // AI 站在棘妖环带内沿外 2 米，真人在它外侧 6 米：背离他 = 朝圆心、直接越过内沿。
    bot.x = ringInner + 2;
    bot.z = 0;
    human.x = ringInner + 8;
    human.z = 0;
    bot.brain.nextThinkTick = state.tick + 1;
    let minR = Infinity;
    let sawFlee = false;
    for (let i = 0; i < 3 * TICKS_PER_SECOND; i++) {
      stepMatch(state, [NO_INPUT]);
      if (bot.goal === 'flee') sawFlee = true;
      const r = Math.hypot(bot.x, bot.z);
      if (r < minR) minR = r;
    }
    expect(sawFlee).toBe(true);
    // 跑开了（离真人比开始时远），但没有往里扎（直直往里跑的话会越过内沿十几米）。
    expect(Math.hypot(bot.x - human.x, bot.z - human.z)).toBeGreaterThan(10);
    expect(minR).toBeGreaterThan(ringInner - 6);
  });
});

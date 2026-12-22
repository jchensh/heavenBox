/** 王冠决战：只剩两名存活者时的预告、收圈、怪物让路和 AI 的反应（规则在 showdown.ts，数值在 config.ts 的 SHOWDOWN）。 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, FIGHTER_BASE, FIGHTER_HOSTILE_SECONDS, SHOWDOWN, TICKS_PER_SECOND } from '../config.ts';
import { selectTarget } from '../combat.ts';
import { countAlive } from '../damage.ts';
import { createMatch, stepMatch } from '../match.ts';
import { bossMonster, bossRespawnTicks } from '../monsters.ts';
import type { MatchState, Rarity, ShowdownStage, SimEvent } from '../types.ts';
import { arena, equipFullSet, keepFarBystander } from './helpers.ts';

const secs = (n: number): number => Math.round(n * TICKS_PER_SECOND);

type ShowdownEvent = Extract<SimEvent, { type: 'showdown' }>;

/** 只留 0、1 两个人活着，圈的半径改成 radius；没有怪。真人不给输入就站着不动。 */
function twoLeft(radius: number, seed = 11): MatchState {
  const state = arena(seed);
  for (const f of state.fighters) if (f.id > 1) f.alive = false;
  state.circle.radius = radius;
  state.circle.fromRadius = radius;
  // 站在圆心两边：离得够远不会互相自动攻击，圈缩到 0 以前也不会挨风暴。
  state.fighters[0]!.x = -8;
  state.fighters[0]!.z = 0;
  state.fighters[1]!.x = 8;
  state.fighters[1]!.z = 0;
  return state;
}

/** 一直走到决战结束或满 seconds 秒，收集所有 showdown 事件和每步的半径。 */
function runStorm(state: MatchState, seconds: number) {
  const events: ShowdownEvent[] = [];
  const radii: number[] = [state.circle.radius];
  const otherCircleEvents: string[] = [];
  for (let i = 0; i < secs(seconds) && state.phase === 'running'; i++) {
    // 只看圈，不看人：血一直回满，免得风暴把人打死提前结束。
    for (const f of state.fighters) if (f.alive) f.hp = f.stats.maxHp;
    stepMatch(state, []);
    radii.push(state.circle.radius);
    for (const e of state.events) {
      if (e.type === 'showdown') events.push(e);
      else if (e.type === 'circle-shrink-start' || e.type === 'circle-shrink-end' || e.type === 'boss-spawn') otherCircleEvents.push(e.type);
    }
  }
  return { events, radii, otherCircleEvents };
}

describe('王冠决战：什么时候开始', () => {
  it('还剩 3 个人不开始，剩 2 个人的下一步就开始预告', () => {
    const state = arena();
    for (const f of state.fighters) if (f.id > 2) f.alive = false;
    stepMatch(state, []);
    expect(countAlive(state)).toBe(3);
    expect(state.showdown).toBeNull();
    state.fighters[2]!.alive = false;
    stepMatch(state, []);
    expect(state.showdown).toMatchObject({ stage: 'warning', fighterIds: [0, 1], startTick: state.tick });
    expect(state.events.filter((e) => e.type === 'showdown')).toHaveLength(1);
  });

  it('风暴已经合拢到 0 的话不再开始', () => {
    const state = twoLeft(90);
    state.tick = secs(880);
    state.circle.radius = 0;
    stepMatch(state, []);
    expect(state.showdown).toBeNull();
  });
});

describe('王冠决战：圈怎么收', () => {
  it('预告期风暴不动；然后收拢 → 停住 → 合拢到 0，每一步的时长和事件都对得上', () => {
    const state = twoLeft(90);
    // 首领刚死：平时缩圈缩完它就会换代回来，决战里不许。
    bossMonster(state)!.deathTick = 0;
    const { events, radii, otherCircleEvents } = runStorm(state, 100);
    const stages: ShowdownStage[] = ['warning', 'shrink', 'hold', 'close', 'closed'];
    expect(events.map((e) => e.stage)).toEqual(stages);
    expect(events.map((e) => e.toRadius)).toEqual([SHOWDOWN.arenaRadius, SHOWDOWN.arenaRadius, 0, 0, 0]);
    expect(events[0]!.seconds).toBeCloseTo(SHOWDOWN.warningSeconds, 5);
    expect(events[0]!.radius).toBe(90);
    expect(events[2]!.radius).toBeCloseTo(SHOWDOWN.arenaRadius, 9);
    expect(events[2]!.seconds).toBeCloseTo(SHOWDOWN.holdSeconds, 5);
    expect(events[3]!.seconds).toBeCloseTo(SHOWDOWN.closeSeconds, 5);
    expect(events[4]!.seconds).toBe(0);
    // 预告整整 10 秒里半径一点没变。
    for (let i = 0; i <= secs(SHOWDOWN.warningSeconds); i++) expect(radii[i]).toBe(90);
    // 之后只会变小，最后到 0。
    for (let i = 1; i < radii.length; i++) expect(radii[i]!).toBeLessThanOrEqual(radii[i - 1]!);
    expect(radii[radii.length - 1]).toBe(0);
    // 平时的缩圈播报和首领换代都不再出现。
    expect(otherCircleEvents).toEqual([]);
  });

  it('不管从多大的圈开始，风暴都比最慢的人走得慢：一直往里走就不会被追上', () => {
    expect(SHOWDOWN.stormMaxSpeed).toBeLessThan(FIGHTER_BASE.speed);
    for (const radius of [300, 240, 186, 135, 90, 54, 24]) {
      const state = twoLeft(radius);
      const { radii, events } = runStorm(state, SHOWDOWN.warningSeconds + 80);
      const hold = events.findIndex((e) => e.stage === 'hold');
      expect(hold, `半径 ${radius}`).toBeGreaterThan(0);
      let fastest = 0;
      for (let i = 1; i < radii.length && radii[i]! > SHOWDOWN.arenaRadius + 1e-6; i++) {
        fastest = Math.max(fastest, (radii[i - 1]! - radii[i]!) * TICKS_PER_SECOND);
      }
      expect(fastest, `半径 ${radius}`).toBeLessThanOrEqual(SHOWDOWN.stormMaxSpeed + 1e-6);
      expect(events[1]!.seconds, `半径 ${radius}`).toBeGreaterThanOrEqual(SHOWDOWN.shrinkMinSeconds - 1e-9);
    }
  });

  it('开始时圈已经比决战场小：不会变大，按原来的大小停住再合拢', () => {
    const state = twoLeft(12);
    const { radii, events } = runStorm(state, 100);
    expect(events[0]!.toRadius).toBe(12);
    expect(Math.max(...radii)).toBe(12);
    expect(radii[radii.length - 1]).toBe(0);
  });

  it('圈外伤害只升不降：比当时那一轮低就用那一轮的', () => {
    const low = twoLeft(90);
    low.circle.damagePercentPerSecond = 1;
    const high = twoLeft(90);
    high.circle.damagePercentPerSecond = 12;
    const seen: number[][] = [[], []];
    for (let i = 0; i < secs(90); i++) {
      [low, high].forEach((state, k) => {
        for (const f of state.fighters) if (f.alive) f.hp = f.stats.maxHp;
        stepMatch(state, []);
        const list = seen[k]!;
        if (list[list.length - 1] !== state.circle.damagePercentPerSecond) list.push(state.circle.damagePercentPerSecond);
      });
    }
    expect(seen[0]).toEqual([1, SHOWDOWN.shrinkDamagePercent, SHOWDOWN.closeDamagePercent, SHOWDOWN.closedDamagePercent]);
    expect(seen[1]).toEqual([12, SHOWDOWN.closedDamagePercent]);
  });
});

describe('王冠决战：怪物让路', () => {
  /** 往下走 seconds 秒，数首领打中 0 号几下（0 号一直回满血，不会死）。 */
  function bossHits(state: MatchState, seconds: number): number {
    const boss = bossMonster(state)!;
    let hits = 0;
    for (let i = 0; i < secs(seconds); i++) {
      state.fighters[0]!.hp = state.fighters[0]!.stats.maxHp;
      stepMatch(state, []);
      for (const e of state.events) if (e.type === 'attack' && e.attackerKind === 'monster' && e.attackerId === boss.id && e.targetId === 0) hits++;
    }
    return hits;
  }

  it('首领死了不再换代；倒计时为 -1', () => {
    const state = twoLeft(90);
    const boss = bossMonster(state)!;
    boss.deathTick = 0;
    expect(bossRespawnTicks(state)).toBeGreaterThan(0);
    stepMatch(state, []);
    expect(state.showdown).not.toBeNull();
    expect(bossRespawnTicks(state)).toBe(-1);
  });

  it('怪物不再主动找人，但被打了照样还手', () => {
    const state = twoLeft(90);
    const boss = bossMonster(state)!;
    boss.alive = true;
    const near = boss.radius + 5;
    state.fighters[0]!.x = boss.x + near;
    state.fighters[1]!.x = boss.x - near;
    for (let i = 0; i < 120; i++) stepMatch(state, []);
    expect(boss.targetFighterId).toBe(-1);
    // 走近一点站着，自动普攻打到它：它盯上打它的人。
    state.fighters[0]!.x = boss.x + boss.radius + 1.5;
    for (let i = 0; i < 120 && boss.targetFighterId < 0; i++) stepMatch(state, []);
    expect(boss.targetFighterId).toBe(0);
    // 不只是盯上：真的打回来。
    expect(bossHits(state, 5)).toBeGreaterThan(0);
  });

  it('对照：还没到决战时，怪物会主动找上来；已经追着人的，决战开始以后照旧追着打', () => {
    const state = twoLeft(90);
    state.fighters[2]!.alive = true;
    const boss = bossMonster(state)!;
    boss.alive = true;
    state.fighters[0]!.x = boss.x + boss.radius + 5;
    for (let i = 0; i < 30; i++) stepMatch(state, []);
    expect(state.showdown).toBeNull();
    expect(boss.targetFighterId).toBe(0);
    state.fighters[2]!.alive = false;
    stepMatch(state, []);
    expect(state.showdown).not.toBeNull();
    expect(boss.targetFighterId).toBe(0);
    expect(bossHits(state, 5)).toBeGreaterThan(0);
  });
});

describe('王冠决战：自动普攻认准对手', () => {
  it('真人身边同时有怪和对手：预告期照旧打怪，预告过了打对手', () => {
    const state = twoLeft(90);
    const m = state.monsters.find((o) => o.tier !== BOSS_TIER)!;
    const [me, foe] = [state.fighters[0]!, state.fighters[1]!];
    stepMatch(state, []);
    m.alive = true;
    m.x = me.x + 1.2;
    m.z = me.z;
    foe.x = me.x - 2;
    foe.z = me.z;
    selectTarget(state, me);
    expect(me.targetKind).toBe('monster');
    state.showdown!.stage = 'shrink';
    selectTarget(state, me);
    expect([me.targetKind, me.targetId]).toEqual(['fighter', 1]);
  });
});

describe('王冠决战：AI 会响应、愿意交战', () => {
  /** 两个装备一样的 AI，在半径 radius 的圈里各站一处。 */
  function twoBots(radius: number, a: [number, number], b: [number, number], seed = 5): MatchState {
    const state = createMatch({ seed, humanCount: 0 });
    for (const m of state.monsters) m.alive = false;
    for (const f of state.fighters) f.alive = f.id < 2;
    [a, b].forEach(([x, z], i) => {
      const f = state.fighters[i]!;
      equipFullSet(f, 4, 3);
      f.hp = f.stats.maxHp;
      f.x = x;
      f.z = z;
    });
    state.tick = secs(300);
    state.circle.radius = radius;
    state.circle.fromRadius = radius;
    state.circle.phase = 3;
    return state;
  }

  it('预告期两个满血 AI 站在一起也不动手；收到决战场以后一定打起来，并且分出胜负', () => {
    const state = twoBots(90, [40, 0], [43, 0]);
    const start = state.tick;
    let firstHit = -1;
    while (state.phase === 'running' && state.tick < start + secs(120)) {
      stepMatch(state, []);
      if (firstHit < 0 && state.events.some((e) => e.type === 'attack' && e.attackerKind === 'fighter' && e.targetKind === 'fighter')) {
        firstHit = (state.tick - start) / TICKS_PER_SECOND;
      }
    }
    expect(firstHit).toBeGreaterThan(SHOWDOWN.warningSeconds);
    expect(firstHit).toBeLessThan(SHOWDOWN.warningSeconds + SHOWDOWN.shrinkMinSeconds + 5);
    expect(state.phase).toBe('finished');
    expect((state.tick - start) / TICKS_PER_SECOND).toBeLessThan(90);
  });

  it('一强一弱、贴脸站着：强的那个也要等预告过完、对峙一阵（第 22 秒起）才动手；平时这种局面几秒就打起来', () => {
    /** 从开局到第一次有人打中人过了几秒。 */
    const firstHit = (state: MatchState): number => {
      const start = state.tick;
      while (state.phase === 'running' && state.tick < start + secs(60)) {
        stepMatch(state, []);
        if (state.events.some((e) => e.type === 'attack' && e.attackerKind === 'fighter' && e.targetKind === 'fighter')) return (state.tick - start) / TICKS_PER_SECOND;
      }
      return Infinity;
    };
    const uneven = (): MatchState => {
      const state = twoBots(90, [40, 0], [43, 0]);
      [[6, 5], [3, 2]].forEach(([rarity, realm], i) => {
        const f = state.fighters[i]!;
        equipFullSet(f, rarity as Rarity, realm!);
        f.hp = f.stats.maxHp;
      });
      return state;
    };
    const duel = firstHit(uneven());
    expect(duel).toBeGreaterThan(21);
    expect(duel).toBeLessThan(SHOWDOWN.warningSeconds + SHOWDOWN.shrinkMinSeconds + 5);
    // 对照：远处还有第三个人，就不是决战。
    const usual = uneven();
    keepFarBystander(usual);
    expect(firstHit(usual)).toBeLessThan(10);
  });

  it('首领趴在决战场正中间：两个 AI 从头打到尾，谁也不去招惹它', () => {
    for (const seed of [5, 6, 7, 8]) {
      const state = twoBots(90, [40, 0], [-40, 5], seed);
      const boss = bossMonster(state)!;
      boss.alive = true;
      let hits = 0;
      const start = state.tick;
      while (state.phase === 'running' && state.tick < start + secs(120)) {
        stepMatch(state, []);
        for (const e of state.events) if (e.type === 'attack' && e.attackerKind === 'fighter' && e.targetKind === 'monster') hits++;
      }
      expect(state.phase, `种子 ${seed}`).toBe('finished');
      expect(hits, `种子 ${seed}`).toBe(0);
    }
  });

  it('站在大圈两头的 AI 会自己走进决战场，路上不被风暴追上', () => {
    for (const seed of [5, 6, 7, 8]) {
      const angle = seed * 0.9;
      const r = 180;
      const p = (k: number): [number, number] => [Math.sin(angle) * r * k, Math.cos(angle) * r * k];
      const state = twoBots(186, p(1), p(-1), seed);
      const outside = [0, 0];
      while (state.phase === 'running' && (state.showdown === null || state.showdown.stage === 'warning' || state.showdown.stage === 'shrink')) {
        stepMatch(state, []);
        for (let i = 0; i < 2; i++) if (state.fighters[i]!.alive && state.fighters[i]!.outsideCircle) outside[i]!++;
      }
      expect(outside, `种子 ${seed} 在风暴里待的步数`).toEqual([0, 0]);
      for (let i = 0; i < 2; i++) {
        const f = state.fighters[i]!;
        if (f.alive) expect(Math.hypot(f.x, f.z), `种子 ${seed} 的 ${i} 号`).toBeLessThan(SHOWDOWN.arenaRadius);
      }
    }
  });

  it('预告期真人先动手，AI 会还手，不会站着挨打', () => {
    const state = twoBots(90, [40, 0], [43, 0]);
    const [me, bot] = [state.fighters[0]!, state.fighters[1]!];
    me.isBot = false;
    // 刚刚还在交手（最近互相打中过），所以真人的自动普攻认得他。
    me.lastAttackerId = bot.id;
    me.lastAttackerTick = state.tick;
    let botHits = 0;
    for (let i = 0; i < secs(FIGHTER_HOSTILE_SECONDS + 3); i++) {
      // 真人一直贴着 AI。
      me.x = bot.x - 2;
      me.z = bot.z;
      stepMatch(state, []);
      for (const e of state.events) if (e.type === 'attack' && e.attackerKind === 'fighter' && e.attackerId === bot.id && e.targetKind === 'fighter') botHits++;
    }
    expect(state.showdown!.stage).toBe('warning');
    expect(botHits).toBeGreaterThan(0);
  });
});

describe('王冠决战：完整对局', () => {
  it('几局全 AI 对局：决战都在 90 秒内分出胜负；中途存成 JSON 再读回来，接着跑的结果一模一样', () => {
    for (const seed of [77, 78, 79]) {
      const state = createMatch({ seed, humanCount: 0 });
      while (state.phase === 'running' && state.showdown === null) stepMatch(state, []);
      const start = state.tick;
      for (let i = 0; i < secs(15) && state.phase === 'running'; i++) stepMatch(state, []);
      const copy = JSON.parse(JSON.stringify(state)) as MatchState;
      expect(copy).toEqual(state);
      while (state.phase === 'running') {
        stepMatch(state, []);
        stepMatch(copy, []);
      }
      expect(JSON.stringify(copy) === JSON.stringify(state), `种子 ${seed}`).toBe(true);
      expect((state.tick - start) / TICKS_PER_SECOND, `种子 ${seed}`).toBeLessThanOrEqual(90);
    }
  });
});

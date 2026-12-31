/**
 * 事件的过滤（net-mask.ts 的 filterEvents）对照期望表（event-expect.ts）：
 *  - 整局、每一步、八个座位：每条事件他收到的样子 = 期望表说的样子（该不发的不发，该抹的抹成固定值）；
 *  - 真实对局里每种事件有哪些字段，和期望表里登记的一样（规则层给事件加了字段，这里会红，逼着回来决定给谁）；
 *  - 审查查出来的三处单独再钉一遍：首领的出手不能发给看不见它的人；挨打的人拿不到对方吸了多少血；
 *    远处有人倒下，位置不能是 (0, 0)（画面会在地图正中放一团烟）。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER } from '../../sim/config.ts';
import type { SimEvent } from '../../sim/types.ts';
import { filterEvents } from '../net-mask.ts';
import { type ViewerTiers, NEAR, createTiers, eventViewerOf, eyeOf, updateTiers } from '../net-view.ts';
import { type Relation, RULES, expectedEvent, relationOf, shapeOf, sightOf } from './event-expect.ts';
import { firstDiff, newMatch, same, stepScripted } from './net-fixtures.ts';

const ASPECTS = [16 / 9, 2.4, 1.3, 16 / 10];

/** 不是每一局都会出现的事件种类：各备一条手写的样本，用来核对字段。 */
const RARE: SimEvent[] = [
  { type: 'cast-cancel', fighterId: 1, skill: 'skim', ult: false },
  { type: 'loot-taken-by-other', fighterId: 1, byFighterId: 2, item: { uid: 5, slot: 'helmet', rarity: 3, main: { maxHp: 1, atk: 2, def: 3, speed: 0.1 }, affixes: [{ kind: 'crit', value: 0.05 }], score: 9 } },
  { type: 'boss-spawn', monsterId: 1592, generation: 2, x: 0, z: 0, maxHp: 6300, atk: 234 },
];

describe('整局对照期望表', () => {
  const state = newMatch(20261231);
  const eyes = [0, 1, 2, 3, 4, 5, 6, 7].map((seat) => eyeOf(seat, ASPECTS[seat % ASPECTS.length]!));
  const tiers = eyes.map((eye) => createTiers(state, eye.seat));
  const counts = new Map<string, number>();
  const shapes = new Map<string, Set<string>>();
  const heads = new Map<string, Set<string>>();
  const boss = { far: 0, farSent: 0, near: 0, unsure: 0 };
  const struck = { events: 0, exactLifesteal: 0 };
  const deaths = { far: 0, atCentre: 0 };
  let problem = '';
  let compared = 0;
  let ran = false;

  /** 整局只走一遍；每条测试开头都调（单独挑一条跑也成立）。 */
  const run = (): void => {
    if (ran) return;
    ran = true;
    while (state.phase === 'running' && state.tick < 54000 && problem === '') {
      stepScripted(state);
      for (const eye of eyes) updateTiers(tiers[eye.seat]!, state, eye);
      const events = state.events;
      if (events.length === 0) continue;
      const bossId = state.monsters.length - 1;
      for (const e of events) {
        let shape = shapes.get(e.type);
        if (shape === undefined) shapes.set(e.type, (shape = new Set<string>()));
        shapeOf(e, '', shape);
        let head = heads.get(e.type);
        if (head === undefined) heads.set(e.type, (head = new Set<string>()));
        for (const key of Object.keys(e)) if (key !== 'type') head.add(key);
      }
      for (const eye of eyes) {
        const seat = eye.seat;
        const viewer = eventViewerOf(seat, tiers[seat]!);
        const sight = sightOf(state, tiers[seat]!, seat, eye);
        const whole = filterEvents(events, state, viewer);
        const pieces: SimEvent[] = [];
        for (const e of events) {
          const got = filterEvents([e], state, viewer);
          pieces.push(...got);
          const relation = relationOf(e, sight);
          const bossSide = e.type === 'attack' && ((e.attackerKind === 'monster' && e.attackerId === bossId) || (e.targetKind === 'monster' && e.targetId === bossId));
          if (relation === 'unsure') {
            if (bossSide) boss.unsure++;
            continue;
          }
          counts.set(`${e.type} ${relation}`, (counts.get(`${e.type} ${relation}`) ?? 0) + 1);
          const want = expectedEvent(e, relation);
          compared++;
          if (want === null ? got.length !== 0 : got.length !== 1 || !same(got[0], want)) {
            problem = `第 ${state.tick} 步 ${seat} 号，${e.type}（${relation}）：应该是 ${JSON.stringify(want)}，实际是 ${JSON.stringify(got)}`;
            return;
          }
          if (bossSide) {
            if (relation === 'far') {
              boss.far++;
              if (got.length > 0) boss.farSent++;
            } else if (relation === 'near') boss.near++;
          }
          if (e.type === 'attack' && relation === 'hit' && e.lifesteal > 0) {
            struck.events++;
            if ((got[0] as { lifesteal: number }).lifesteal !== 1) struck.exactLifesteal++;
          }
          if (e.type === 'fighter-death' && relation === 'far') {
            deaths.far++;
            const sent = got[0] as { x: number; z: number };
            if (sent.x === 0 && sent.z === 0 && Math.hypot(e.x, e.z) > 1) deaths.atCentre++;
          }
        }
        // 整批过滤 = 一条条过滤再接起来（先后不变）。
        if (!same(whole, pieces)) {
          problem = `第 ${state.tick} 步 ${seat} 号：整批过滤和逐条过滤不一样 → ${firstDiff(whole, pieces)}`;
          return;
        }
      }
    }
  };

  it('每一步、八个座位、每条事件：收到的样子和期望表一样', { timeout: 120_000 }, () => {
    run();
    expect(problem).toBe('');
    expect(state.phase).toBe('finished');
    const table = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`).join('，');
    process.stdout.write(`[net-events] 整局 ${state.tick} 步 × 8 人，对过 ${compared} 条：${table}\n`);
    // 这一局确实走到了表里要紧的格子（不然等于没查）。
    const need: [SimEvent['type'], Relation][] = [
      ['attack', 'own'], ['attack', 'hit'], ['attack', 'near'], ['attack', 'far'],
      ['fighter-death', 'far'], ['fighter-death', 'near'], ['monster-death', 'own'], ['monster-death', 'far'],
      ['loot-drop', 'own'], ['loot-drop', 'far'], ['loot-replace', 'own'], ['loot-replace', 'far'], ['realm-up', 'own'],
      ['cast-start', 'near'], ['cast-start', 'far'], ['cast-release', 'own'], ['class-proc', 'far'], ['loot-open', 'own'], ['loot-open', 'far'],
      ['circle-shrink-start', 'all'], ['match-end', 'all'], ['exp-gain', 'far'], ['bag-drop', 'far'],
    ];
    for (const [type, relation] of need) expect(counts.get(`${type} ${relation}`) ?? 0, `${type} ${relation}`).toBeGreaterThan(0);
  });

  it('首领的出手：首领不在他视野里、打的 / 被打的人也不在，就不发（以前发给了全图）', { timeout: 120_000 }, () => {
    run();
    process.stdout.write(`[net-events] 和首领有关的出手：他两边都看不见 ${boss.far} 次（发出去 ${boss.farSent} 次），看得见一边 ${boss.near} 次，卡在缓冲带 ${boss.unsure} 次\n`);
    expect(boss.far).toBeGreaterThan(100);
    expect(boss.farSent).toBe(0);
    expect(boss.near).toBeGreaterThan(0);
  });

  it('挨打的人：伤害照给，对方吸了多少血只留“有没有”', { timeout: 120_000 }, () => {
    run();
    expect(struck.events).toBeGreaterThan(10);
    expect(struck.exactLifesteal).toBe(0);
  });

  it('远处有人倒下：位置是 0.1 米精度的真实位置，不是地图正中', { timeout: 120_000 }, () => {
    run();
    expect(deaths.far).toBeGreaterThan(5);
    expect(deaths.atCentre).toBe(0);
  });

  it('真实对局里每种事件的字段，和期望表登记的一样', { timeout: 120_000 }, () => {
    run();
    // 这一局没出现的事件种类：用下面手写的样本顶上（样本是带类型的，规则层给它加了字段，样本就编译不过）。
    for (const e of RARE) {
      if (shapes.has(e.type)) continue;
      shapes.set(e.type, shapeOf(e));
      heads.set(e.type, new Set(Object.keys(e).filter((key) => key !== 'type')));
    }
    expect((Object.keys(RULES) as SimEvent['type'][]).filter((type) => !shapes.has(type))).toEqual([]);
    for (const [type, seen] of shapes) {
      const rule = RULES[type as SimEvent['type']];
      expect(rule, `期望表里没有 ${type}`).toBeDefined();
      const pinned = new Set(rule.keys);
      // 出现过的每个字段（展开到叶子）都登记了。
      expect([...seen].filter((k) => !pinned.has(k)), `${type} 多了没登记的字段`).toEqual([]);
      // 顶层字段两边完全一样（登记了却没有的 = 规则层删了字段）。
      const top = new Set(rule.keys.map((k) => k.split(/[.[]/)[0]!));
      expect([...heads.get(type)!].sort(), `${type} 的顶层字段`).toEqual([...top].sort());
      // “决定发给谁”的字段、不是原样给的字段，都是它真有的字段。
      for (const key of rule.who) expect(top.has(key), `${type}.who ${key}`).toBe(true);
      for (const shown of [rule.own, rule.hit, rule.near, rule.far]) for (const key of Object.keys(shown ?? {})) expect(top.has(key), `${type} ${key}`).toBe(true);
    }
  });
});


describe('首领在不在视野里：记录永远按近处发，事件照实算', () => {
  const state = newMatch(31);
  const boss = state.monsters[state.monsters.length - 1]!;
  const seat = 0;
  const own = state.fighters[seat]!;
  const other = state.fighters[5]!;
  const eye = eyeOf(seat, 16 / 9);
  const flags = { crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0 };
  const bossHits: SimEvent = { type: 'attack', attackerKind: 'monster', attackerId: boss.id, targetKind: 'fighter', targetId: other.id, damage: 200, x: 1, z: 2, skill: false, ...flags };
  const hitsBoss: SimEvent = { type: 'attack', attackerKind: 'fighter', attackerId: other.id, targetKind: 'monster', targetId: boss.id, damage: 90, x: 0, z: 0, skill: false, ...flags, lifesteal: 5 };
  const place = (ownAt: number, otherAt: number): ViewerTiers => {
    Object.assign(own, { x: boss.x + ownAt, z: boss.z });
    Object.assign(other, { x: boss.x + otherAt, z: boss.z });
    const tiers = createTiers(state, seat);
    updateTiers(tiers, state, eye);
    return tiers;
  };

  it('离首领 250 米、被打的人也在 250 米外：两种出手都不发；首领的记录照样是近处的样子', () => {
    const tiers = place(250, -3);
    expect(tiers.monsters[boss.id]).toBe(NEAR);
    expect(tiers.bossInView).toBe(false);
    expect(tiers.fighters[other.id]).toBeLessThan(NEAR);
    expect(filterEvents([bossHits, hitsBoss], state, eventViewerOf(seat, tiers))).toEqual([]);
  });

  it('首领在视野里：发，不带伤害', () => {
    const tiers = place(eye.enter - 1, -3);
    expect(tiers.bossInView).toBe(true);
    expect(filterEvents([bossHits, hitsBoss], state, eventViewerOf(seat, tiers))).toEqual([{ ...bossHits, damage: 0 }, { ...hitsBoss, damage: 0, lifesteal: 1 }]);
  });

  it('首领不在视野里，但被打的人在：发（那个人身上的动作看得见）', () => {
    const tiers = place(eye.leave + 30, eye.leave + 28);
    expect(tiers.bossInView).toBe(false);
    expect(tiers.fighters[other.id]).toBe(NEAR);
    expect(filterEvents([bossHits], state, eventViewerOf(seat, tiers))).toEqual([{ ...bossHits, damage: 0 }]);
  });

  it('进出有缓冲：进来按半径，出去要再远 4 米', () => {
    const tiers = place(eye.enter + 1, 300);
    expect(tiers.bossInView).toBe(false);
    own.x = boss.x + eye.enter - 0.5;
    updateTiers(tiers, state, eye);
    expect(tiers.bossInView).toBe(true);
    own.x = boss.x + eye.enter + 3;
    updateTiers(tiers, state, eye);
    expect(tiers.bossInView).toBe(true);
    own.x = boss.x + eye.leave + 0.5;
    updateTiers(tiers, state, eye);
    expect(tiers.bossInView).toBe(false);
    // 自己打首领 / 被首领打：不管远近都是自己的事。
    const mine: SimEvent = { ...bossHits, targetId: seat };
    expect(filterEvents([mine], state, eventViewerOf(seat, tiers))).toEqual([mine]);
  });
});

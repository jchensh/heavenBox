/** 展台第 16 档“职业”（showcase-class.ts）：节拍里该演的都演到、状态和事件对得上、真规则接上以后不会重复放、整机里跑得起来。画面要截图看。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLASS_IDS, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { skillConfig, skillReaches } from '../../sim/classes.ts';
import { createMatch, NO_INPUT, stepMatch } from '../../sim/match.ts';
import type { MatchState, SimEvent } from '../../sim/types.ts';
import { CLASS_BRAWL_SPOT, CLASS_DRILL_SPOT, CLASS_LINEUP_SPOT, CLASS_SECONDS, CLASS_SPOTS, classAhead, classSpot, classSkillTimes, classStageName, SLOW_CAST } from '../showcase-class.ts';
import { CLASS_STAGE, Showcase, showcaseDistance } from '../showcase.ts';
import { setUltSheetSource } from '../class-ult-sheet.ts';
import { disposeHarnesses, install } from './royale-harness.ts';
import { memorySheetSource } from './ult-fixtures.ts';

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  disposeHarnesses();
  setUltSheetSource(null);
  vi.restoreAllMocks();
});

/** 走完一轮：每一步先走规则，再摆展台（和根插件一样的先后）；看每一步的状态和事件。 */
function play(spot: number, seconds: number, look: (state: MatchState, events: readonly SimEvent[], t: number) => void): MatchState {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const state = createMatch({ seed: 5 }), showcase = new Showcase();
  showcase.arrange(state, CLASS_STAGE, spot);
  const start = state.tick;
  for (let i = 0; i < seconds * TICKS_PER_SECOND; i += 1) {
    stepMatch(state, [NO_INPUT]);
    showcase.pin(state.tick);
    look(state, showcase.fxEvents(state), (state.tick - start) / TICKS_PER_SECOND);
  }
  return state;
}

describe('单个职业的一轮', () => {
  it.each([0, 1, 2, 3])('spot=%d：空格 → Q 前摇、放出 → 大招前摇、放出、持续 → 机制触发，一样不少', (spot) => {
    const id = CLASS_IDS[spot]!, c = CLASSES[id], seen: string[] = [], hurt = new Map<string, number>();
    let casting = 0, aura = 0, lowest = Infinity;
    const state = play(spot, CLASS_SECONDS - 0.1, (s, events) => {
      const hero = s.fighters[0]!, enemy = s.fighters[1]!;
      expect([hero.classId, enemy.classId === id, hero.hp === hero.stats.maxHp, enemy.hp === enemy.stats.maxHp]).toEqual([id, false, true, true]);
      if (hero.cls.cast !== null) {
        casting += 1;
        lowest = Math.min(lowest, hero.cls.cast.ticks);
      }
      if (hero.cls.tideTicks + hero.cls.galeTicks + hero.cls.mistTicks > 0) aura += 1;
      for (const e of events) {
        if (e.type === 'attack') {
          if (e.skill) hurt.set(hero.cls.lastSkill, (hurt.get(hero.cls.lastSkill) ?? 0) + 1);
        } else seen.push(e.type === 'class-proc' ? e.proc : 'skill' in e ? `${e.type} ${e.skill}` : e.type);
      }
    });
    const cast = (skill: string): string[] => [`cast-start ${skill}`, `cast-release ${skill}`, ...(skill === 'whirl' ? ['whirlwind'] : [])];
    const procs = { cleaver: ['opening'], bloodpact: [], gale: ['gust'], mist: ['evade', 'riposte'] }[id];
    expect(seen).toEqual(['dash', ...cast(c.q.id), ...cast(c.ult.id), ...procs]);
    expect(casting / TICKS_PER_SECOND).toBeCloseTo((c.q.windupSeconds + c.ult.windupSeconds) * SLOW_CAST, 0);
    // 前摇的步数不走到 1：真规则接上以后，下一步减到 0 会自己放出来，就放两遍了。
    expect(lowest).toBeGreaterThanOrEqual(2);
    expect(aura / TICKS_PER_SECOND).toBeCloseTo(c.ult.durationSeconds, 1);
    // 敌人站在每个伤人技能打得到的地方；赤潮每一跳都打。
    expect(hurt.get(c.q.id) ?? 0).toBeGreaterThanOrEqual(2);
    if (id === 'bloodpact') expect(hurt.get('crimson-tide')! / 8).toBeGreaterThanOrEqual(2);
    expect(state.phase).toBe('running');
  });

  it('时间表：放大招时人在原位，几段不重叠；阶段名换一次报一次', () => {
    for (const id of CLASS_IDS) {
      const [q, ult] = classSkillTimes(id), c = CLASSES[id];
      expect(classAhead(id, 0)).toBe(-c.dash.distance);
      expect(classAhead(id, 1 + c.dash.durationSeconds)).toBeCloseTo(0, 6);
      expect(classAhead(id, ult!.from)).toBe(0);
      expect(q!.release + q!.cfg.durationSeconds).toBeLessThan(ult!.from);
      expect(ult!.release + ult!.cfg.durationSeconds).toBeLessThanOrEqual(12);
      expect(classStageName(id, ult!.from + 0.1)).toBe(`大招·${c.ult.name}，前摇`);
    }
    expect(classAhead('gale', 4.5)).toBe(8);
    expect(showcaseDistance(CLASS_STAGE)).toBe(26);
  });
});

it('四个职业并排：主角在中间，四人各一个职业、背对镜头，跑一会儿再转一圈', () => {
  const yaws = new Set<number>(), speeds = new Set<number>();
  const state = play(CLASS_LINEUP_SPOT, 12, (s, events, t) => {
    expect(events).toEqual([]);
    if (t < 5.5) expect(s.fighters[0]!.yaw).toBe(0);
    yaws.add(Math.round(s.fighters[2]!.yaw));
    speeds.add(s.fighters[2]!.moveSpeed);
  });
  expect(state.fighters.slice(0, 4).map((f) => f.classId)).toEqual([...CLASS_IDS]);
  expect(yaws.size).toBeGreaterThanOrEqual(6);
  expect([...speeds].sort()).toEqual([0, 7]);
  const xs = state.fighters.slice(0, 4).map((f) => f.x).sort((a, b) => a - b);
  for (let i = 1; i < 4; i += 1) expect(xs[i]! - xs[i - 1]!).toBeCloseTo(2.7, 6);
});

it('敌人挨个放四种 Q：每一种都朝着主角、都罩得住主角', () => {
  const seen = new Set<string>();
  play(CLASS_DRILL_SPOT, 13, (s) => {
    const [hero, enemy] = s.fighters as [typeof s.fighters[0], typeof s.fighters[0]], cast = enemy!.cls.cast;
    if (cast === null) return;
    seen.add(cast.skill);
    expect(CLASSES[enemy!.classId!].q.id).toBe(cast.skill);
    expect(skillReaches(skillConfig(cast.skill), enemy!.x, enemy!.z, cast.dirX, cast.dirZ, hero!.x, hero!.z, 0)).toBe(true);
  });
  expect([...seen]).toEqual(CLASS_IDS.map((id) => CLASSES[id].q.id));
});

it('八个人围成一圈：同一步放大招、同一步放 Q，逐风开着大招时在跑', () => {
  const releases = new Map<string, Set<number>>(), speeds = new Set<number>();
  play(CLASS_BRAWL_SPOT, 8.5, (s, events, t) => {
    for (const e of events) if (e.type === 'cast-release') releases.set(e.skill, (releases.get(e.skill) ?? new Set()).add(e.fighterId));
    if (t > 2 && t < 5) speeds.add(Math.round(s.fighters[2]!.moveSpeed));
  });
  expect([...releases.keys()].sort()).toEqual(CLASS_IDS.flatMap((id) => [CLASSES[id].q.id, CLASSES[id].ult.id]).sort());
  for (const who of releases.values()) expect(who.size).toBe(2);
  expect([...speeds].every((v) => v > 4)).toBe(true);
});

it('7 号起把四个职业搬到另外三种地面上：每种地面四个，演的还是同一套', () => {
  const seen = Array.from({ length: CLASS_SPOTS }, (_, spot) => classSpot(spot));
  expect(seen.slice(0, 7).every((s, i) => s.act === i && s.ring === 1)).toBe(true);
  expect(seen.slice(7).map((s) => `${s.ring}-${s.act}`)).toEqual([0, 2, 3].flatMap((ring) => [0, 1, 2, 3].map((act) => `${ring}-${act}`)));
});

it('整机：每个站位都跑得起来、不报错；实体只多出职业这一份（24 + 8 以内）、材质只多 1 个，换回平常的一局收干净', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  setUltSheetSource(memorySheetSource);
  const h = install();
  await h.frame(3);
  const plain = h.read().meshEntities, material = h.read().materials;
  for (const spot of [0, 1, 2, 3, CLASS_LINEUP_SPOT, CLASS_DRILL_SPOT, CLASS_BRAWL_SPOT, 7, 11, 15]) {
    h.send({ type: 'br-debug', kind: 'showcase', stage: CLASS_STAGE, spot } as never);
    await h.frame(60 * 9);
    expect(h.read().meshEntities, `spot=${spot}`).toBeGreaterThan(plain);
    expect(h.read().meshEntities - plain, `spot=${spot}`).toBeLessThanOrEqual(24 + 8);
    expect(h.read().materials).toBe(material + 1);
  }
  expect(h.read().fxEmitted['puff']).toBeGreaterThan(0);
  h.send({ type: 'br-command', kind: 'restart' });
  await h.frame(3);
  // 职业的那 32 个全还掉（总图和它的材质留着下一局用）。
  expect(h.read().meshEntities - plain).toBeLessThanOrEqual(0);
});

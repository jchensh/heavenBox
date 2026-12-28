/** 职业技能的动作（clip-map.ts 的 skillAction / class-motion.ts）：前摇拉伸到命中帧、放出来按原速收招、片段没到货时的退路、没有职业的人一点不变。 */
import { Transform } from '@forgeax/engine/scene';
import { describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import type { ClassSkillId } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { skillFacts, whirlTick } from '../class-motion.ts';
import { type AnimFacts, buildClipTable, ClipDriver, pickAnimState, SKILL_MOVES, SKILL_STATES, WHIRL_SPIN_SECONDS, whirlTurn, whirlTwist } from '../clip-map.ts';
import { createHold, IMPACT, requestHold } from '../impact.ts';
import { createMaterials } from '../materials.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass, release, startCast } from './class-fixtures.ts';

const DT = 1 / 60;
const NOW_CLIPS = [{ name: 'idle', duration: 2 }, { name: 'run', duration: 0.6 }, { name: 'attack_1', duration: 0.5 }, { name: 'skill_whirl', duration: 0.6 }];
const FULL_CLIPS = [...NOW_CLIPS, { name: 'skill_dash', duration: 0.25 }, { name: 'skill_cleave', duration: 0.9 }, { name: 'skill_sweep', duration: 0.7 }, { name: 'skill_cast', duration: 0.8 }];
/** 现在的模型（没有技能片段）/ 动作线交货以后。 */
const now = buildClipTable(NOW_CLIPS), full = buildClipTable(FULL_CLIPS);
const CALM: AnimFacts = { deadFor: -1, stunned: false, looting: false, whirlAge: 9, attackAge: 9, hitAge: 9, dashing: false, moveSpeed: 0 };
const SKILLS = CLASS_IDS.flatMap((id) => [CLASSES[id].q.id, CLASSES[id].ult.id]);
const MOVING = SKILLS.filter((id) => id !== 'whirl');

describe('时间轴', () => {
  it.each(MOVING)('%s：前摇里从头播到命中帧，放出来那一刻正好在命中帧，之后按原速走，播完让位', (id) => {
    const { state, hit } = SKILL_MOVES[id], length = full.clips[full.byState[state][0]!]!.duration;
    const at = (windup: number, age: number) => pickAnimState({ ...CALM, skill: { id, windup, age } }, full);
    expect([0, 0.5, 1].map((w) => at(w, 0).age)).toEqual([0, hit / 2, hit]);
    expect(at(0.5, 0).state).toBe(state);
    expect(at(-1, 0.1).age).toBeCloseTo(hit + 0.1, 9);
    expect(at(-1, length - hit - 0.01).state).toBe(state);
    expect(at(-1, length - hit + 0.01).state).toBe('idle');
  });

  it('从规则状态一帧一帧读：144 帧的画面里，动作时间一直往前、没有跳，放出来那一刻落在命中帧上', () => {
    const state = createMatch({ seed: 7 }), f = giveClass(state.fighters[0]!, 'cleaver'), hold = createHold();
    state.tick = 600;
    startCast(f, 'finale', 0, 1);
    const total = f.cls.cast!.totalTicks, releaseTick = 600 + total, { hit } = SKILL_MOVES.finale;
    let last = -1;
    for (let time = 600; time < releaseTick + 30; time += 60 / 144) {
      // 画面时间 time（步）落在上一步和这一步之间。
      const tick = Math.floor(time) + 1, lag = tick - time;
      if (tick <= releaseTick - 1) f.cls.cast = { skill: 'finale', ult: true, dirX: 0, dirZ: 1, ticks: releaseTick - tick, totalTicks: total };
      else if (f.cls.cast !== null) {
        state.tick = releaseTick;
        release(state, f, 'finale');
      }
      const choice = pickAnimState({ ...CALM, skill: skillFacts(f, lag, time / TICKS_PER_SECOND, hold, time / TICKS_PER_SECOND) }, full);
      expect(choice.state).toBe('cleave');
      expect(choice.age).toBeGreaterThanOrEqual(last - 1e-9);
      expect(choice.age - last).toBeLessThan(last < 0 ? 2 : 0.02);
      expect(choice.age).toBeCloseTo(time <= releaseTick ? hit * ((time - 600) / total) : hit + (time - releaseTick) / TICKS_PER_SECOND, 6);
      last = choice.age;
    }
  });

  it('钢刃回旋：前摇里身子往反方向拧，放出来 0.1 秒内松开，同时整个人转满一圈；动作停在挥到正前方的姿势，转完再收招', () => {
    const wind = [0, 0.5, 1].map((windup) => whirlTwist({ id: 'whirl', windup, age: 0 }));
    expect(wind[0]).toBe(0);
    expect(wind[1]).toBeLessThan(-0.3);
    expect(wind[2]).toBeLessThan(wind[1]!);
    const loose = [0, 0.05, 0.1, 3].map((age) => whirlTwist({ id: 'whirl', windup: -1, age }));
    expect(loose[0]).toBe(wind[2]);
    expect(loose[1]).toBeGreaterThan(loose[0]!);
    expect(loose.slice(2)).toEqual([0, 0]);
    for (const id of MOVING) expect(whirlTwist({ id, windup: 0.7, age: 0 })).toBe(0);
    expect(whirlTwist(null)).toBe(0);
    // 从拧着的角度接着转，一直朝同一边，转完正好一圈，之后不再动。
    const turns = Array.from({ length: 40 }, (_, i) => whirlTurn(i / 60));
    expect(turns[0]).toBe(wind[2]);
    for (let i = 1; i < 40; i += 1) i <= 15 ? expect(turns[i]!).toBeGreaterThan(turns[i - 1]!) : expect(turns[i]).toBe(Math.PI * 2);
    expect(whirlTurn(-0.01)).toBe(0);
    // 2026-12-28 起血契不再播 skill_whirl（那是横在空中的回旋踢，和刀光对不上），改播横扫：前摇挥到命中帧，转圈时停着，转完从命中帧往后收。
    const at = (windup: number, age: number, over: Partial<AnimFacts> = {}) => pickAnimState({ ...CALM, whirlAge: windup < 0 ? age : 9, skill: { id: 'whirl', windup, age }, ...over }, full);
    const { state, hit } = SKILL_MOVES.whirl, length = 0.7;
    expect([at(0.5, 0), at(-1, 0), at(-1, 0.1), at(-1, WHIRL_SPIN_SECONDS)].map((c) => [c.state, c.age])).toEqual([[state, hit / 2], [state, hit], [state, hit], [state, hit]]);
    expect(at(-1, WHIRL_SPIN_SECONDS + 0.1).age).toBeCloseTo(hit + 0.1, 9);
    expect(at(-1, WHIRL_SPIN_SECONDS + length - hit + 0.01).state).toBe('idle');
  });

  it('钢刃回旋转圈的那 0.25 秒不被普攻和突进打断；之后可以打断，但不会掉进回旋踢；没有职业的人照旧播回旋踢；模型没有横扫片段时也照旧', () => {
    const at = (age: number, over: Partial<AnimFacts>, table = full) => pickAnimState({ ...CALM, whirlAge: age, skill: { id: 'whirl', windup: -1, age }, ...over }, table).state;
    expect([at(0.1, { attackAge: 0.05 }), at(0.1, { dashing: true })]).toEqual(['sweep', 'sweep']);
    expect([at(0.35, { attackAge: 0.05 }), at(0.35, { dashing: true })]).toEqual(['attack', 'dash']);
    expect(at(0.1, { stunned: true })).toBe('stun');
    expect(pickAnimState({ ...CALM, whirlAge: 0.1 }, full)).toEqual({ state: 'whirlwind', age: 0.1, base: 'idle' });
    expect(at(0.1, {}, now)).toBe('whirlwind');
  });

  it('收招会被接着来的突进和普攻打断；前摇不会；倒地、眩晕永远优先', () => {
    const skill = { id: 'verdict', windup: -1, age: 0.3 } as const;
    const pick = (over: Partial<AnimFacts>) => pickAnimState({ ...CALM, skill, ...over }, full).state;
    expect(pick({ dashing: true })).toBe('dash');
    expect(pick({ attackAge: 0.05 })).toBe('attack');
    // 放技能那一步自己也会记“出手”，那不算新的一刀。
    expect(pick({ attackAge: 0.3 })).toBe('cleave');
    expect(pick({ attackAge: 0.05, skill: { id: 'verdict', windup: 0.5, age: 0 } })).toBe('cleave');
    expect(pick({ stunned: true })).toBe('stun');
    expect(pick({ deadFor: 0.1 })).toBe('death');
  });

  it('“顿”住时停在命中的姿势上：放出来以后的时间扣掉停住的，前摇不扣', () => {
    const state = createMatch({ seed: 7 }), f = giveClass(state.fighters[0]!, 'mist'), hold = createHold();
    state.tick = 600;
    release(state, f, 'mist-blade');
    requestHold(hold, 10, IMPACT.hold.whirl, IMPACT.hold.castContact);
    const age = (after: number): number => skillFacts(f, 0, 10 + after, hold, 10 + after)!.age;
    expect(age(0.02)).toBeCloseTo(0.02, 9);
    expect(age(IMPACT.hold.castContact + IMPACT.hold.whirl)).toBeCloseTo(IMPACT.hold.castContact, 9);
    startCast(f, 'mist-blade', 0, 1, 0.4);
    expect(skillFacts(f, 0, 10.05, hold, 10.05)!.windup).toBeCloseTo(0.4, 1);
    // 比赛结束时还没放出来的前摇当作没有，不会一直举着剑。
    expect(skillFacts(f, 0, 99, hold, 99, true)!.windup).toBe(-1);
  });
});

describe('片段没到货时的退路', () => {
  it('直劈 / 横扫借普攻：前摇停在普攻开头的预备姿势，放出来那一刻劈下去；施法保持站 / 跑；都不报错', () => {
    for (const id of MOVING) {
      const cast = SKILL_MOVES[id].state === 'cast';
      const at = (windup: number, age: number, moveSpeed = 0) => pickAnimState({ ...CALM, moveSpeed, skill: { id, windup, age } }, now);
      expect(at(0.9, 0).state).toBe(cast ? 'idle' : 'attack');
      expect(at(0.9, 0, 7).state).toBe(cast ? 'run' : 'attack');
      if (cast) continue;
      expect(at(1, 0).age).toBeCloseTo(0.05, 9);
      expect(at(-1, 0.2).age).toBeCloseTo(0.25, 9);
      expect(at(-1, 0.5).state).toBe('idle');
    }
    // 连普攻都没有的模型：站着，不报错。
    const bare = buildClipTable([{ name: 'idle', duration: 2 }]);
    for (const id of SKILLS) expect(pickAnimState({ ...CALM, skill: { id, windup: 0.5, age: 0 } }, bare).state).toBe('idle');
    // 直接把技能状态塞给驱动也走得通退路。
    for (const state of SKILL_STATES) {
      const result = new ClipDriver(now).step({ state, age: 0.1, base: 'idle' }, DT);
      expect(now.clips[result.clip]!.name).toBe(state === 'cast' ? 'idle' : 'attack_1');
    }
  });

  it('片段一到货就用上：同样的状态换一张表，播的就是新片段；边跑边放时腿继续跑', () => {
    for (const id of MOVING) {
      const { state } = SKILL_MOVES[id], driver = new ClipDriver(full);
      const choice = pickAnimState({ ...CALM, moveSpeed: 7, skill: { id, windup: 0.5, age: 0 } }, full);
      const result = driver.step(choice, DT, 1, 0, ['attack', 'hit', ...SKILL_STATES]);
      expect([full.clips[result.clip]!.name, full.clips[result.under]!.name]).toEqual([`skill_${state}`, 'run']);
    }
  });
});

describe('没有职业的人', () => {
  it('不管技能状态里写着什么，都读不出职业技能；回旋照旧看 lastWhirlwindTick', () => {
    const state = createMatch({ seed: 7 }), f = state.fighters[0]!;
    f.lastWhirlwindTick = 600;
    release(state, f, 'verdict');
    f.lastWhirlwindTick = 600;
    expect([f.classId, skillFacts(f, 0, 10, createHold(), 10), whirlTick(f)]).toEqual([null, null, 600]);
    // 有职业的人放别的技能也写 lastWhirlwindTick，但不该转圈。
    giveClass(f, 'cleaver');
    expect(whirlTick(f)).toBe(-1);
    for (const lastSkill of ['verdict', 'whirl'] as ClassSkillId[]) {
      f.cls.lastSkill = lastSkill;
      expect(whirlTick(f)).toBe(lastSkill === 'whirl' ? 600 : -1);
    }
  });

  it('占位木偶：有职业的人前摇时剑举着不动、回旋前身子反着拧，放出来就劈；没有职业的人逐项不变', () => {
    const { world, assets } = assetWorld();
    const materials = createMaterials(assets), actors = new ActorView(world, assets, materials, createHeightField());
    const state = createMatch({ seed: 7 });
    state.tick = 600;
    actors.beginMatch(state);
    const [plain, cleaver, blood] = [state.fighters[1]!, giveClass(state.fighters[2]!, 'cleaver'), giveClass(state.fighters[3]!, 'bloodpact')];
    for (const f of [plain, cleaver, blood]) f.yaw = 0;
    const frame = (n: number) => {
      for (let i = 0; i < n; i += 1) actors.update(state, 1, DT, 10 + i * DT, 0);
      const arm = (id: number) => world.get(actors.fighters[id]!.parts[actors.fighters[id]!.index['armR']!]!, Transform).unwrap().quat;
      const turn = (id: number) => 2 * Math.atan2(world.get(actors.fighters[id]!.root, Transform).unwrap().quat[1]!, world.get(actors.fighters[id]!.root, Transform).unwrap().quat[3]!);
      return { arm: [1, 2, 3].map((id) => 2 * Math.atan2(arm(id)[0]!, arm(id)[3]!)), turn: [1, 2, 3].map(turn) };
    };
    const calm = frame(60);
    startCast(cleaver, 'verdict', 0, 1, 0.5);
    startCast(blood, 'whirl', 0, 1, 1);
    const wind = frame(2);
    expect(wind.arm[0]).toBeCloseTo(calm.arm[0]!, 1);
    expect(wind.arm[1]).toBeLessThan(-2);
    expect(wind.turn[0]).toBeCloseTo(calm.turn[0]!, 3);
    expect(wind.turn[2]).toBeLessThan(calm.turn[2]! - 0.8);
    actors.dispose();
    materials.dispose();
    assets.dispose();
  });
});

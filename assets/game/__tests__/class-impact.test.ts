/** 职业技能归进三档打击反馈（impact.ts）、放出来那一下的特效（fx.ts / class-strike.ts）和闪光灯（glow-lights.ts）：该重的重、不重复、不漏放。 */
import { PointLight } from '@forgeax/engine/render';
import type { World } from '@forgeax/engine/ecs';
import { afterEach, describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES } from '../../sim/config.ts';
import { skillConfig } from '../../sim/classes.ts';
import { createMatch } from '../../sim/match.ts';
import type { ClassId, ClassSkillId, MatchState, SimEvent } from '../../sim/types.ts';
import { CameraPunch, createHold, IMPACT, Impacts, requestHold, skillWeight } from '../impact.ts';
import { STRIKES } from '../class-strike.ts';
import { FxView } from '../fx.ts';
import { GlowLights } from '../glow-lights.ts';
import { createMaterials } from '../materials.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { covers, giveClass, release, startCast, tones } from './class-fixtures.ts';
import { attackEvent } from './loot-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

const hit = (over: object) => attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: 5, damage: 5, skill: true, ...over });
const { hold: HOLD, shake: SHAKE } = IMPACT;

/** 主角放一个技能、一次打中三只怪，看反馈。 */
function impacts(id: ClassId | null) {
  const state = createMatch({ seed: 7 }), f = giveClass(state.fighters[0]!, id), log: string[] = [], holds = new Map<string, ReturnType<typeof createHold>>(), delays: number[] = [];
  state.tick = 600;
  let now = 1;
  const out = new Impacts({
    hold: (kind, who, seconds, delay) => {
      const key = `${kind}${who}`;
      if (!holds.has(key)) holds.set(key, createHold());
      requestHold(holds.get(key)!, now, seconds, delay);
      delays.push(delay);
      log.push(`hold ${key} ${seconds}`);
    },
    shake: (size) => void log.push(`shake ${size}`),
    punch: () => void log.push('punch'),
    pulse: () => void log.push('pulse'),
  });
  return {
    state, f, holds, delays,
    at: (time: number) => void (now = time),
    send: (...events: SimEvent[]): string[] => {
      log.length = 0;
      for (const event of events) out.onEvent(event, now, state);
      return [...log];
    },
  };
}
const three = [hit({ targetId: 5 }), hit({ targetId: 6 }), hit({ targetId: 7 })];

describe('三档', () => {
  it('四个 Q：第二档；一次打中三只怪，出手的人也只顿一次', () => {
    for (const id of CLASS_IDS) {
      const { state, f, send, holds, delays } = impacts(id), q = CLASSES[id].q.id;
      const log = send(release(state, f, q), ...three);
      expect(new Set(log)).toEqual(new Set([`hold fighter0 ${HOLD.whirl}`, `hold monster5 ${HOLD.whirl}`, `hold monster6 ${HOLD.whirl}`, `hold monster7 ${HOLD.whirl}`, `shake ${SHAKE.whirl[0]}`]));
      expect(holds.get('fighter0')!.seconds).toBe(HOLD.whirl);
      // 有前摇动作的已经蓄到命中帧，马上停；钢刃回旋的动作从放出来才开始，要等它转到位。
      expect(new Set(delays)).toEqual(new Set([q === 'whirl' ? HOLD.contact : HOLD.castContact]));
    }
  });

  it('四个大招放出来那一下：最重一档，没打中人也有；别人的大招不关主角的事，打中主角才有', () => {
    for (const id of CLASS_IDS) {
      const { state, f, send } = impacts(id);
      expect(send(release(state, f, CLASSES[id].ult.id))).toEqual([`hold fighter0 ${HOLD.kill}`, `shake ${SHAKE.kill[0]}`, 'punch']);
      expect(send(...three)).toContain(`hold monster6 ${HOLD.kill}`);
      const enemy = giveClass(state.fighters[1]!, id);
      expect(send(release(state, enemy, CLASSES[id].ult.id))).toEqual([]);
      expect(send(hit({ attackerId: 1, targetKind: 'fighter', targetId: 0, crit: true }))).toEqual([`hold fighter1 ${HOLD.kill}`, `hold fighter0 ${HOLD.kill}`, `shake ${SHAKE.hurt[0]}`]);
    }
  });

  it('赤潮后面的每一跳：什么都不加，暴击了也不加；跳到一半放钢刃回旋，回旋那一下照样是第二档', () => {
    const { state, f, send } = impacts('bloodpact');
    release(state, f, 'crimson-tide');
    for (let k = 1; k < 8; k += 1) {
      state.tick += 30;
      expect(send(hit({ crit: k % 2 === 0 }), hit({ targetId: 6 }))).toEqual([]);
    }
    expect(send(release(state, f, 'whirl'), hit({}))).toContain(`shake ${SHAKE.whirl[0]}`);
    state.tick += 30;
    expect(send(hit({}))).toEqual([]);
  });

  it('必暴 / 满层风势 / 反隙：和暴击一样重；落空不顿；打在主角身上也有感觉；别人打别人没有', () => {
    const { state, f, send, holds } = impacts('gale');
    f.targetKind = 'monster';
    f.targetId = 5;
    const proc = (fighterId: number, kind: 'opening' | 'gust' | 'riposte' | 'evade'): SimEvent => ({ type: 'class-proc', fighterId, proc: kind, x: 0, z: 0 });
    for (const kind of ['opening', 'gust', 'riposte'] as const) expect(send(proc(0, kind))).toEqual([`hold fighter0 ${HOLD.crit}`, `hold monster5 ${HOLD.crit}`, `shake ${SHAKE.crit[0]}`]);
    expect(send(proc(0, 'evade'))).toEqual([]);
    // 必暴的那一下自己也是暴击：两条事件都来，还是只顿一次、一样长。
    holds.clear();
    send(hit({ skill: false, crit: true }), proc(0, 'opening'));
    expect(holds.get('fighter0')!.seconds).toBe(HOLD.crit);
    const enemy = state.fighters[1]!;
    Object.assign(enemy, { targetKind: 'fighter', targetId: 0 });
    expect(send(proc(1, 'gust'))).toEqual([`hold fighter1 ${HOLD.crit}`, `hold fighter0 ${HOLD.crit}`, `shake ${SHAKE.hurt[0]}`]);
    enemy.targetId = 3;
    expect(send(proc(1, 'gust'))).toEqual([]);
  });

  it('空格和开始前摇不顿不抖；没有职业的人放钢刃回旋和以前一样', () => {
    const { state, f, send } = impacts('mist');
    expect(send({ type: 'dash', fighterId: 0, x: 0, z: 0 }, startCast(f, 'mist-blade', 0, 1))).toEqual([]);
    const old = impacts(null);
    expect(old.send(hit({ crit: true }))).toEqual([`hold fighter0 ${HOLD.whirl}`, `hold monster5 ${HOLD.whirl}`, `shake ${SHAKE.whirl[0]}`]);
    expect(old.delays).toEqual([HOLD.contact, HOLD.contact]);
    expect(skillWeight(hit({}), state)).toBe('light');
    expect(new CameraPunch().at(0)).toBe(0);
  });
});

function effects(state: MatchState) {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets), before = liveAssets(), count = materials.count;
  const fx = new FxView(world, assets, materials, createHeightField());
  fx.setAnchors(state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z })));
  cleanups.push(() => {
    fx.dispose();
    expect(liveAssets(), '收摊以后没有漏放的网格').toBe(before);
    expect(materials.count).toBe(count);
    materials.dispose();
    assets.dispose();
  });
  return { world, fx };
}

describe('放出来那一下的特效', () => {
  it('没有职业：不多建一个实体', () => {
    const state = createMatch({ seed: 7 }), { fx } = effects(state), count = fx.meshEntityCount;
    for (const event of [hit({}), { type: 'whirlwind', fighterId: 0, x: 0, z: 0 }, { type: 'dash', fighterId: 1, x: 0, z: 0 }] as SimEvent[]) fx.onEvent(event, 1, state);
    fx.update(1.05);
    expect(fx.meshEntityCount).toBe(count);
  });

  it('钢刃回旋同时发 whirlwind 和 cast-release：只放一遍现有的刃光', () => {
    const state = createMatch({ seed: 7 }), { fx } = effects(state), f = giveClass(state.fighters[0]!, 'bloodpact');
    fx.onEvent(release(state, f, 'whirl'), 1, state);
    fx.onEvent({ type: 'whirlwind', fighterId: 0, x: 0, z: 0 }, 1, state);
    expect([fx.emitted.ring, fx.classStrikes.emitted]).toEqual([1, 0]);
  });

  it('其余七个技能各放一块，播完自己收；剑痕、薄刃、赤潮不超出判定范围；一起放也不超过池子', () => {
    const state = createMatch({ seed: 7 }), { fx } = effects(state);
    const skills = CLASS_IDS.flatMap((id) => [CLASSES[id].q.id, CLASSES[id].ult.id]).filter((id) => id !== 'whirl');
    for (const skill of skills) {
      const f = giveClass(state.fighters[2]!, 'cleaver'), before = fx.classStrikes.emitted, { shape } = skillConfig(skill);
      f.x = f.z = 0;
      fx.onEvent(release(state, f, skill, 0, 1), 5, state);
      const { strikes } = fx.classStrikes as unknown as { strikes: { patch: Parameters<typeof covers>[0]; spec: unknown }[] };
      let seen = 0;
      for (let t = 0.02; t < 1.2; t += 0.02) {
        fx.update(5 + t);
        for (const { patch } of strikes) {
          if (!patch.shown) continue;
          tones(patch).forEach((tone, i) => {
            if (tone.alpha < 0.05 || shape.kind === 'self') return;
            const [x, z] = [patch.positions[i * 3]!, patch.positions[i * 3 + 2]!];
            const far = shape.kind === 'line' || shape.kind === 'rush' ? Math.max(z - shape.length, Math.abs(x) - shape.width / 2, -z) : Math.hypot(x, z) - shape.radius;
            expect(far, skill).toBeLessThan(0.02);
          });
          seen += Math.max(...tones(patch).map((tone) => tone.alpha)) > 0.3 ? 1 : 0;
        }
      }
      expect([fx.classStrikes.emitted - before, fx.classStrikes.shown, seen > 5]).toEqual([1, 0, true]);
    }
    const count = fx.meshEntityCount;
    for (let i = 0; i < 30; i += 1) fx.onEvent(release(state, state.fighters[2]!, skills[i % skills.length]!), 20, state);
    fx.update(20.05);
    expect([fx.classStrikes.shown, fx.meshEntityCount]).toEqual([STRIKES, count]);
    fx.reset();
    expect(fx.classStrikes.shown).toBe(0);
  });

  it('机制触发：四种记号是四张不同的网格，借用暴击星芒的池子，不多占实体；都不大', () => {
    const state = createMatch({ seed: 7 }), { world, fx } = effects(state), count = fx.meshEntityCount;
    const pool = (fx as unknown as { pools: { crit: { slots: { variant: number }[]; meshes: number[] } } }).pools.crit;
    (['opening', 'gust', 'riposte', 'evade'] as const).forEach((proc) => fx.onEvent({ type: 'class-proc', fighterId: 0, proc, x: 0, z: 0 }, 1, state));
    fx.update(1.1);
    expect(pool.slots.slice(0, 4).map((s) => s.variant)).toEqual([1, 2, 3, 4]);
    expect(new Set(pool.meshes).size).toBe(5);
    expect(fx.meshEntityCount).toBe(count);
    expect(world).toBeDefined();
  });

  it('赤潮的每一跳，命中星和普攻一样大；放出来那一下还是技能那么大', () => {
    const state = createMatch({ seed: 7 }), { fx } = effects(state), f = giveClass(state.fighters[0]!, 'bloodpact');
    const spark = (fx as unknown as { pools: { spark: { slots: { size: number }[] } } }).pools.spark.slots;
    const size = (event: SimEvent): number => {
      const i = fx.emitted.spark % spark.length;
      fx.onEvent(event, 1, state);
      return spark[i]!.size;
    };
    release(state, f, 'crimson-tide');
    const [open, plain] = [size(hit({})), size(hit({ skill: false }))];
    state.tick += 30;
    expect([size(hit({})), open > plain]).toEqual([plain, true]);
  });

  it('血影冲沿冲刺方向留一道痕，雾步在起点留一团雾；逐风和裁锋不占那几块', () => {
    const state = createMatch({ seed: 7 }), { fx } = effects(state);
    const dash = (id: ClassId): number => {
      const f = giveClass(state.fighters[4]!, id), before = fx.classStrikes.emitted;
      Object.assign(f, { dashDx: 30, dashDz: 0 });
      fx.onEvent({ type: 'dash', fighterId: 4, x: 1, z: 2 }, 3, state);
      return fx.classStrikes.emitted - before;
    };
    expect(CLASS_IDS.map(dash)).toEqual([0, 1, 0, 1]);
    const { strikes } = fx.classStrikes as unknown as { strikes: { x: number; z: number; dirX: number }[] };
    expect([strikes[0]!.x, strikes[0]!.z, strikes[0]!.dirX]).toEqual([1, 2, 1]);
  });
});

describe('闪光灯', () => {
  it('大招比 Q 亮；钢刃回旋的两条事件只闪一次', () => {
    const { world, assets } = assetWorld(), lights = new GlowLights(world as World, createHeightField()), state = createMatch({ seed: 7 });
    const peaks = (...events: SimEvent[]): number[] => {
      lights.reset();
      for (const event of events) lights.onEvent(event, 1);
      lights.update([], [], 0, 0, 0, 1);
      const { flashSlots } = lights as unknown as { flashSlots: Parameters<World['get']>[0][] };
      return flashSlots.map((e) => world.get(e, PointLight).unwrap().intensity).filter((v) => v > 0);
    };
    const f = giveClass(state.fighters[0]!, 'cleaver'), of = (id: ClassSkillId) => release(state, f, id);
    const [[q], [ult]] = [peaks(of('verdict')), peaks(of('finale'))];
    expect(ult!).toBeGreaterThan(q! * 1.5);
    expect(peaks(of('whirl'), { type: 'whirlwind', fighterId: 0, x: 0, z: 0 })).toHaveLength(1);
    lights.dispose();
    assets.dispose();
  });
});

/** 雾影的雾刃打中人：火花、暴击星、闪白和挨打的动作等刃尖飞到才亮（blade-flight.ts / impact.ts 的 hitLag）。别的攻击、没有职业的人一点不变。 */
import { MeshRenderer } from '@forgeax/engine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import type { MatchState, SimEvent } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { mistBlades } from '../class-ult-mist.ts';
import { UltCanvas } from '../class-ult-canvas.ts';
import type { Body } from '../class-ult-common.ts';
import { FxView } from '../fx.ts';
import { hitLag, IMPACT } from '../impact.ts';
import { createMaterials } from '../materials.ts';
import { MonsterView } from '../monster-view.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass, release } from './class-fixtures.ts';
import { attackEvent } from './loot-fixtures.ts';
import { corners } from './ult-fixtures.ts';

const DT = 1 / 60, FAN = CLASSES.mist.q.shape as { radius: number; halfAngleDegrees: number }, HALF = (FAN.halfAngleDegrees * Math.PI) / 180;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/** 雾影站在原点、朝 yaw，刚放出雾刃，打中 distance 米外、偏 angle 弧度的人。 */
function shot(distance: number, angle: number, yaw = 0.7, over: object = {}): { state: MatchState; event: Extract<SimEvent, { type: 'attack' }>; lag: number } {
  const state = createMatch({ seed: 7 }), f = giveClass(state.fighters[0]!, 'mist');
  state.tick = 600;
  Object.assign(f, { x: 0, z: 0, yaw });
  release(state, f, 'mist-blade', Math.sin(yaw), Math.cos(yaw));
  const event = attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'fighter', targetId: 1, skill: true, x: Math.sin(yaw + angle) * distance, z: Math.cos(yaw + angle) * distance, ...over });
  return { state, event, lag: hitLag(event, state) };
}

function scene(state: MatchState) {
  const { world, assets } = assetWorld(), materials = createMaterials(assets), field = createHeightField();
  const fx = new FxView(world, assets, materials, field), actors = new ActorView(world, assets, materials, field), monsters = new MonsterView(world, assets, materials, field);
  cleanups.push(() => {
    monsters.dispose();
    actors.dispose();
    fx.dispose();
    materials.dispose();
    assets.dispose();
  });
  actors.beginMatch(state);
  monsters.beginMatch(state);
  return { world, assets, materials, field, fx, actors, monsters };
}

describe('什么时候算打中', () => {
  it('和画出来的飞刃对得上：扇形里各处的人，火花亮的时候刃尖正好碰到他（差不到两帧），远的比近的晚，右边的比左边的晚', () => {
    const { world, assets, materials, field } = scene(createMatch({ seed: 7 })), canvas = new UltCanvas(world, assets, materials.glowSoft, field), act = mistBlades(0, 0, Math.sin(0.7), Math.cos(0.7));
    cleanups.push(() => canvas.dispose());
    /** 从哪一刻起，离他身子最近的那片雾刃碰到他（刃尖的外沿飞过他身子的前面）。 */
    const touched = (distance: number, angle: number): number => {
      for (let age = 0; age < 0.4; age += 0.002) {
        canvas.begin(0, 0);
        act(canvas, 'air', age, {} as Body);
        canvas.end();
        // 每片雾刃的前半截是一个四边形，后两个角在刃尖上；看朝着他那个方向（差不到两片之间的夹角）的几片。
        const all = corners(canvas).filter((p) => p.alpha > 0.5 && p.y > 0.2 && Math.abs(Math.atan2(Math.sin(Math.atan2(p.x, p.z) - 0.7 - angle), Math.cos(Math.atan2(p.x, p.z) - 0.7 - angle))) < 0.2);
        if (Math.max(0, ...all.map((p) => Math.hypot(p.x, p.z))) >= distance - 0.5) return age;
      }
      return Infinity;
    };
    for (const distance of [2.5, 4, 5.5]) for (const angle of [0.8, 0.4, 0, -0.4, -0.8].map((k) => k * HALF)) {
      expect(Math.abs(shot(distance, angle).lag - touched(distance, angle)), `${distance} 米、${((angle * 180) / Math.PI).toFixed(0)} 度`).toBeLessThan(2 / 60);
    }
    expect(shot(5.5, 0).lag).toBeGreaterThan(shot(2.5, 0).lag + 0.05);
    expect(shot(4, -0.8 * HALF).lag).toBeGreaterThan(shot(4, 0.8 * HALF).lag + 0.06);
    // 朝哪边放、转没转过半圈都一样。
    expect(shot(4, 0.3, 3.1).lag).toBeCloseTo(shot(4, 0.3, -1).lag, 9);
    // 再远也不超过飞刃自己飞完的时间。
    expect(shot(9, -2).lag).toBeLessThanOrEqual(0.28 + 1e-9);
  });

  it('只有雾刃要等：别的技能、普攻、没有职业的人、怪物打人都当场亮', () => {
    expect(shot(4, 0, 0, { skill: false }).lag).toBe(0);
    expect(shot(4, 0, 0, { attackerKind: 'monster' }).lag).toBe(0);
    for (const id of CLASS_IDS) for (const skill of [CLASSES[id].q.id, CLASSES[id].ult.id]) {
      if (skill === 'mist-blade') continue;
      const { state, event } = shot(4, 0);
      release(state, giveClass(state.fighters[0]!, id), skill);
      expect(hitLag(event, state), skill).toBe(0);
    }
    const { state, event } = shot(4, 0);
    state.fighters[0]!.classId = null;
    expect(hitLag(event, state)).toBe(0);
  });
});

describe('画面都等它', () => {
  it('火花和暴击星：刃尖没到时藏着，到了才亮；人跑开了就亮在他那时候站的地方；没有职业的人当场亮', () => {
    const { state, event, lag } = shot(5, 0, 0, { crit: true }), { fx } = scene(state), anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    const pools = (fx as unknown as { pools: Record<'spark' | 'crit', { slots: { visible: boolean; x: number; z: number }[] }> }).pools, lit = () => [pools.spark, pools.crit].map((p) => p.slots.filter((s) => s.visible).length);
    fx.onEvent(event, 1, state);
    fx.update(1);
    expect(lit()).toEqual([0, 0]);
    Object.assign(anchors[1]!, { x: 1.5, z: 5 });
    fx.update(1 + lag - 0.01);
    expect(lit()).toEqual([0, 0]);
    fx.update(1 + lag + 0.01);
    expect(lit()).toEqual([1, 1]);
    const spark = pools.spark.slots.find((s) => s.visible)!;
    expect([spark.x, spark.z]).toEqual([1.5, 5]);
    state.fighters[0]!.classId = null;
    fx.onEvent(event, 5, state);
    expect(lit()).toEqual([1 + 1, 1 + 1]);
  });

  it('自己倒下时扬的那团尘只在腰腿边：别人的照旧罩到上半身，自己的矮得多、小得多（要看得清自己怎么倒的）', () => {
    const { state } = shot(5, 0, 0, { targetKind: 'monster', targetId: 3 }), { fx } = scene(state), calls: [number, number][] = [];
    const emit = (fx as unknown as { emit: (...a: unknown[]) => void }).emit.bind(fx);
    (fx as unknown as { emit: (...a: unknown[]) => void }).emit = (...a) => {
      if (a[0] === 'puff') calls.push([a[3] as number, (a[5] as { size: number }).size]);
      emit(...a);
    };
    for (const fighterId of [0, 1]) fx.onEvent({ type: 'fighter-death', fighterId, killerKind: 'circle', killerId: -1, killerName: '', rank: 5, bagId: -1, x: 0, z: 0 }, 1, state);
    expect(calls[0]![0]).toBeLessThan(0.4);
    expect(calls[0]![1]).toBeLessThan(calls[1]![1]);
    expect(calls[1]![0]).toBe(0.9);
  });

  it('当场打死的：怪爆开的土和碎屑、玩家倒地的烟团也等刃尖到了才扬起来，和火花同一帧；别人打死的、毒圈毒死的、普攻打死的当场就扬', () => {
    const { state, event, lag } = shot(5, 0, 0, { targetKind: 'monster', targetId: 3 }), { fx } = scene(state), at = { x: event.x, z: event.z };
    const pools = (fx as unknown as { pools: Record<'spark' | 'burst' | 'puff', { slots: { visible: boolean }[] }> }).pools, lit = () => [pools.spark, pools.burst, pools.puff].map((p) => p.slots.filter((s) => s.visible).length);
    const beast = (killerFighterId: number): SimEvent => ({ type: 'monster-death', monsterId: 3, tier: 1, killerFighterId, ...at });
    const man = (killerKind: 'fighter' | 'monster' | 'circle', killerId: number): SimEvent => ({ type: 'fighter-death', fighterId: 1, killerKind, killerId, killerName: '', rank: 5, bagId: -1, ...at });
    for (const e of [event, beast(0), man('fighter', 0)]) fx.onEvent(e, 1, state);
    for (const now of [1, 1 + lag - 0.01]) {
      fx.update(now);
      expect(lit(), `打中后 ${(now - 1).toFixed(3)} 秒`).toEqual([0, 0, 0]);
    }
    fx.update(1 + lag + 0.01);
    expect(lit()).toEqual([1, 1, 1]);
    fx.update(4);
    expect(lit()).toEqual([0, 0, 0]);
    // 同一步里别人打死的、怪打死的、毒圈毒死的，不关雾刃的事。
    for (const e of [beast(2), man('fighter', 2), man('monster', 0), man('circle', 0)]) fx.onEvent(e, 5, state);
    expect(lit()).toEqual([0, 1, 3]);
    // 雾刃放完以后，他再用普攻打死的也当场扬。
    fx.update(8);
    state.tick += 30;
    fx.onEvent(beast(0), 9, state);
    expect(lit()).toEqual([0, 1, 0]);
  });

  it('闪白和挨打的动作：战士和怪都等刃尖到了才开始，闪的长度不变；别的攻击当场闪', () => {
    const { state, event, lag } = shot(5, 0, 0), { world, actors, monsters, materials } = scene(state), foe = state.monsters.find((m) => m.alive)!;
    Object.assign(foe, { x: 0, z: 5 });
    const body = () => world.get((monsters.monsters[foe.id] as unknown as { body: { root: never } }).body.root, MeshRenderer).unwrap().materials[0];
    const frame = (now: number) => {
      state.fighters[1]!.x = 0;
      state.fighters[1]!.z = 5;
      actors.captureBeforeStep(state);
      monsters.captureBeforeStep(state);
      actors.update(state, 1, DT, now, 0);
      monsters.update(state, 1, DT, now, 0, 0);
      const flashing = (actors.fighters[1] as unknown as { flashing: boolean }).flashing;
      expect(body() === materials.flash).toBe(flashing);
      return flashing;
    };
    frame(1);
    const hit = (now: number, over: object = {}) => {
      actors.onEvent({ ...event, ...over }, now);
      monsters.onEvent({ ...event, targetKind: 'monster', targetId: foe.id, ...over }, now);
    };
    hit(2);
    expect(lag).toBeGreaterThan(0.08);
    expect([2, 2 + lag - 0.01, 2 + lag + 0.01, 2 + lag + IMPACT.flash.seconds - 0.01, 2 + lag + IMPACT.flash.seconds + 0.01].map(frame)).toEqual([false, false, true, true, false]);
    expect([actors.fighters[1]!.hitAt, monsters.monsters[foe.id]!.hitAt]).toEqual([2 + lag, 2 + lag]);
    hit(3, { skill: false });
    expect([3, 3 + IMPACT.flash.seconds + 0.01].map(frame)).toEqual([true, false]);
  });
});

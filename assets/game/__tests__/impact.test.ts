/** 打击感（impact.ts）的纯计算：“顿”不跳不漂、三档怎么分、推近和瞬亮、闪光灯先给谁。画面上好不好看要真人看。 */
import type { World } from '@forgeax/engine/ecs';
import { PointLight } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { describe, expect, it } from 'vitest';
import { BOSS_TIER } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import type { SimEvent } from '../../sim/types.ts';
import { buildClipTable, ClipDriver, pickAnimState } from '../clip-map.ts';
import { FLASH_LIGHTS, GlowLights } from '../glow-lights.ts';
import { BreathStart, CameraPunch, createHold, heldAge, heldStep, IMPACT, Impacts, nearness, requestHold, ScreenPulse } from '../impact.ts';
import { cameraOffset, createCameraRig, framedView } from '../royale-camera.ts';
import { createProjector, screenToGround } from '../screen-projection.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { attackEvent } from './loot-fixtures.ts';

const DT = 1 / 60;

describe('顿', () => {
  it('停住时动作一动不动，停完接着播、慢慢追平；全程没有一帧往回走或跳过去', () => {
    const hold = createHold();
    requestHold(hold, 1, IMPACT.hold.kill);
    let last = 0, clock = 0, frozen = 0;
    for (let i = 1; i <= 120; i += 1) {
      const now = 1 + i * (DT / 2), age = heldAge(hold, now, now - 1);
      const step = heldStep(hold, now, DT / 2);
      clock += step;
      // 按“多久以前开始的”算和按“每帧走多少”累加，是同一个进度。
      expect(age).toBeCloseTo(clock, 9);
      expect(age - last).toBeGreaterThanOrEqual(-1e-9);
      expect(age - last).toBeLessThanOrEqual((DT / 2) * (1 + IMPACT.hold.catchUp) + 1e-9);
      if (step < 1e-9) frozen += 1;
      last = age;
    }
    expect(frozen).toBeGreaterThanOrEqual(8);
    expect(last).toBeCloseTo(1, 9);
    // 停着的时候才开始的动作：一直是第 0 秒，绝不会算成负的。
    for (let k = 0; k < 50; k += 1) expect(heldAge(hold, hold.at + 0.01 + k * 0.001, k * 0.001)).toBeGreaterThanOrEqual(0);
    // 没在做的事（负数）和很久以前的事不受影响。
    expect([heldAge(hold, 1.08, -1), heldAge(hold, 1.08, Infinity)]).toEqual([-1, Infinity]);
  });

  it('同一个人两次之间至少隔 0.25 秒；还没停完时只会延长到更重的一档；每一档都来得及在下一次之前追平', () => {
    const hold = createHold();
    requestHold(hold, 1, IMPACT.hold.crit);
    const at = hold.at;
    requestHold(hold, 1, IMPACT.hold.kill);
    requestHold(hold, 1.06, IMPACT.hold.crit);
    expect([hold.at, hold.seconds]).toEqual([at, IMPACT.hold.kill]);
    const end = at + IMPACT.hold.kill;
    requestHold(hold, end + IMPACT.hold.gap - IMPACT.hold.contact - 0.01, IMPACT.hold.kill);
    expect(hold.at).toBe(at);
    requestHold(hold, end + IMPACT.hold.gap - IMPACT.hold.contact + 0.01, IMPACT.hold.kill);
    expect(hold.at).toBeGreaterThanOrEqual(end + IMPACT.hold.gap);
    const { crit, whirl, kill, slam, catchUp, gap } = IMPACT.hold;
    expect(Math.max(crit, whirl, kill, slam) / catchUp).toBeLessThanOrEqual(gap);
  });
});

describe('顿在打中的姿势上', () => {
  const table = buildClipTable([{ name: 'idle', duration: 2 }, { name: 'run', duration: 0.6 }, { name: 'attack_1', duration: 0.5 }, { name: 'skill_whirl', duration: 0.6 }]);
  // [动作, 移动速度, 片段下标]：战士的上半身叠加只管攻击，回旋是整身动作。
  it.each([['attackAge', 0, 2], ['attackAge', 7, 2], ['whirlAge', 0, 3], ['whirlAge', 7, 3]] as const)('%s，速度 %d：停住的每一帧，出手动作都已经淡进来，而且播在命中那一段', (key, moveSpeed, clip) => {
    for (const fps of [50, 60, 144]) {
      for (let phase = 0; phase < 10; phase += 1) {
        const driver = new ClipDriver(table), hold = createHold(), dt = 1 / fps;
        let hitTick = -1, frozen = 0;
        for (let i = 0; i < 60; i += 1) {
          // 和游戏里同一个算法：这一帧规则走到第 tick 步，画面插值在上一步和这一步之间（所以晚一步）。
          const now = 20 + phase * (dt / 10) + i * dt, tick = Math.floor(now * 60 + 1e-9);
          if (hitTick < 0 && i >= 20) {
            hitTick = tick;
            requestHold(hold, now, IMPACT.hold.crit);
          }
          const age = hitTick < 0 ? 9 : heldAge(hold, now, now - (hitTick + 1) / 60), step = heldStep(hold, now, dt);
          driver.step(pickAnimState({ deadFor: -1, stunned: false, looting: false, whirlAge: 9, attackAge: 9, hitAge: 9, dashing: false, moveSpeed, [key]: age }, table), step, 1, 0, ['attack', 'hit']);
          if (hitTick < 0 || step > 1e-9) continue;
          frozen += 1;
          expect(driver.upper[clip]).toBeGreaterThan(0.7);
          expect(driver.times[clip]).toBeGreaterThan(0.03);
          expect(driver.times[clip]).toBeLessThan(0.095);
        }
        expect(frozen).toBeGreaterThan(0);
      }
    }
  });
});

describe('三档怎么分', () => {
  const run = (...events: SimEvent[]) => {
    const state = createMatch({ seed: 7 }), log: string[] = [];
    const impacts = new Impacts({
      hold: (kind, id, seconds) => void log.push(`hold ${kind}${id} ${seconds}`),
      shake: (size) => void log.push(`shake ${size}`),
      punch: () => void log.push('punch'),
      pulse: () => void log.push('pulse'),
    });
    for (const event of events) impacts.onEvent(event, 1, state);
    return { log, impacts, state };
  };
  const hit = (over: object) => attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: 5, damage: 5, ...over });

  it('普通命中什么都不加；别人打别人、被闪开的也不加', () => {
    expect(run(hit({}), hit({ attackerId: 1, crit: true }), hit({ crit: true, dodged: true })).log).toEqual([]);
  });

  it('主角暴击 / 回旋：两边都顿 + 轻震；击杀更重，还推近', () => {
    expect(run(hit({ crit: true })).log).toEqual(['hold fighter0 0.05', 'hold monster5 0.05', 'shake 0.1']);
    expect(run(hit({ skill: true, crit: true })).log).toEqual(['hold fighter0 0.06', 'hold monster5 0.06', 'shake 0.13']);
    expect(run({ type: 'monster-death', monsterId: 5, tier: 1, killerFighterId: 0, x: 0, z: 0 }).log).toEqual(['hold fighter0 0.08', 'hold monster5 0.08', 'shake 0.14', 'punch']);
    expect(run({ type: 'monster-death', monsterId: 5, tier: 1, killerFighterId: 2, x: 0, z: 0 }).log).toEqual([]);
  });

  it('主角挨重击：一下掉 15% 以上只震不顿，暴击又震又顿；都比古龙砸地轻', () => {
    const maxHp = createMatch({ seed: 7 }).fighters[0]!.stats.maxHp;
    const taken = { attackerKind: 'monster', attackerId: 5, targetKind: 'fighter', targetId: 0 };
    expect(run(hit({ ...taken, damage: maxHp * 0.14 })).log).toEqual([]);
    expect(run(hit({ ...taken, damage: maxHp * 0.16 })).log).toEqual(['shake 0.12']);
    expect(run(hit({ ...taken, crit: true })).log).toEqual(['hold monster5 0.05', 'hold fighter0 0.05', 'shake 0.12']);
    const { crit, whirl, kill, hurt, slam } = IMPACT.shake;
    for (const [size] of [crit, whirl, kill, hurt]) expect(size).toBeLessThan(slam[0] * 0.6);
  });

  it('跨大阶位推近 + 瞬亮；小阶位、别人升阶都没有', () => {
    const up = { type: 'realm-up', fighterId: 0, level: 3, major: true } as SimEvent;
    expect(run(up).log).toEqual(['punch', 'pulse']);
    expect(run({ ...up, major: false } as SimEvent, { ...up, fighterId: 1 } as SimEvent).log).toEqual([]);
  });

  it('古龙砸地：刚打中过主角才顿，一次砸地只顿一次', () => {
    const { log, impacts, state } = run();
    const boss = state.monsters.find((m) => m.tier === BOSS_TIER)!;
    impacts.slam(1);
    impacts.onEvent(hit({ attackerKind: 'monster', attackerId: boss.id, targetKind: 'fighter', targetId: 0, damage: 1 }), 2, state);
    impacts.slam(2.1);
    impacts.slam(2.2);
    expect(log).toEqual([`hold monster${boss.id} 0.08`, 'hold fighter0 0.08']);
  });
});

describe('镜头和瞬亮', () => {
  it('推近：0.25 秒内回到原位，最多缩 1.5%，没推完时不重来；不改滚轮的距离', () => {
    const punch = new CameraPunch();
    punch.trigger(1);
    const curve = Array.from({ length: 40 }, (_, i) => {
      if (i === 10) punch.trigger(1 + i * 0.01);
      return punch.at(1 + i * 0.01);
    });
    expect(Math.max(...curve)).toBeCloseTo(IMPACT.punch.size, 4);
    expect([curve[0], ...curve.slice(25)].every((v) => v === 0)).toBe(true);
    const rig = createCameraRig(), goal = rig.distanceGoal;
    const { eye, look } = framedView(rig, [0, 0], IMPACT.punch.size);
    expect(Math.hypot(eye[0] - look[0], eye[1] - look[1], eye[2] - look[2])).toBeCloseTo(Math.hypot(...cameraOffset(goal)) * 0.985, 6);
    expect([rig.distance, rig.distanceGoal]).toEqual([goal, goal]);
  });

  it('推近加抖动时，鼠标点的地面和标签的投影仍然对得上', () => {
    const pose = { ...framedView(createCameraRig(), [0.05, -0.08], IMPACT.punch.size), fovY: Math.PI / 6, aspect: 16 / 9 };
    const at = screenToGround(pose, 0.3, 0.7, 0)!, seen = createProjector(pose)(at.x, 0, at.z)!;
    expect([seen.sx, seen.sy]).toEqual([expect.closeTo(0.3, 5), expect.closeTo(0.7, 5)]);
  });

  it('曝光瞬亮：在 1～1.08 之间，平滑回 1', () => {
    const pulse = new ScreenPulse();
    expect(pulse.at(1)).toBe(1);
    pulse.trigger(1, 0.5, 0.3);
    const curve = Array.from({ length: 40 }, (_, i) => pulse.at(1 + i * 0.01));
    expect(Math.max(...curve)).toBeLessThanOrEqual(1.08);
    expect(Math.max(...curve)).toBeGreaterThan(1.07);
    expect([curve[0], ...curve.slice(31)].every((v) => v === 1)).toBe(true);
    for (let i = 1; i < curve.length; i += 1) expect(Math.abs(curve[i]! - curve[i - 1]!)).toBeLessThan(0.025);
  });

  it('古龙的动静：60 米以外不发；喷火每次只在开始时报一次', () => {
    expect([nearness(0), nearness(30), nearness(60.1)]).toEqual([1, 0.5, null]);
    const breath = new BreathStart();
    expect([null, 0.05, 0.07, 1.1, null, 0.06, 0.08].map((age) => breath.step(age))).toEqual([false, true, false, false, false, true, false]);
    // 被“顿”住时 age 会有极小的抖动，不能当成又喷了一次。
    breath.step(null);
    expect([0.1, 0.1 - 1e-15, 0.1].map((age) => breath.step(age))).toEqual([true, false, false]);
    breath.step(null);
    // 喷到一半才看见的不补。
    expect([null, 0.6].map((age) => breath.step(age))).toEqual([false, false]);
  });
});

describe('闪光灯先给谁', () => {
  it('画面外的不占；别人的占满以后主角的照样亮；离镜头近的顶掉远的', () => {
    const { world, assets } = assetWorld();
    const lights = new GlowLights(world as World, createHeightField());
    const slots = (lights as unknown as { flashSlots: never[] }).flashSlots;
    const lit = () => slots.filter((e) => world.get(e, PointLight).unwrap().intensity > 0).map((e) => world.get(e, Transform).unwrap().pos[0]).sort((a, b) => a! - b!);
    const crit = (x: number, attackerId = 3) => lights.onEvent(attackEvent({ attackerKind: 'fighter', attackerId, targetKind: 'monster', targetId: 5, crit: true, x, z: 0 }), 1);
    const update = () => lights.update([], [], 0, 0, 0, 1);
    update();
    for (let i = 0; i < 10; i += 1) crit(60 + i);
    update();
    expect(lit()).toEqual([]);
    for (let i = 0; i < FLASH_LIGHTS; i += 1) crit(30 + i);
    crit(50);
    crit(10);
    crit(40, 0);
    update();
    expect(lit()).toEqual([10, 30, 31, 32, 33, 40]);
    lights.dispose();
    assets.dispose();
  });
});

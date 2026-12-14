import { describe, expect, it } from 'vitest';
import { createCircle } from '../../sim/circle.ts';
import { createMatch } from '../../sim/match.ts';
import { terrainHeight } from '../../sim/map.ts';
import { MAP_RADIUS } from '../../sim/config.ts';
import { angleDelta, eulerQuat } from '../actor-view.ts';
import { circlePresentation } from '../circle-view.ts';
import { buildHudState, buildLabels, toHudEvent } from '../hud-bridge.ts';
import { clampTimescale, MatchDriver, NO_INPUT } from '../match-driver.ts';
import { attackEvent } from './loot-fixtures.ts';
import { HitCounter } from '../hit-counter.ts';
import {
  CAMERA_FOV, CAMERA_PITCH, CAMERA_YAW_SIM, chooseCameraTarget, createCameraRig, DEFAULT_DISTANCE, MAX_DISTANCE, MIN_DISTANCE,
  resetCamera, SCREEN_RIGHT, SCREEN_UP, SPECTATE_DELAY_TICKS, stepCamera, visibleGroundRadius,
} from '../royale-camera.ts';
import { cameraBasis, createProjector, screenToGround } from '../screen-projection.ts';
import { createHeightField } from '../terrain-mesh.ts';

describe('地形高度场', () => {
  const field = createHeightField();
  it('网格点上的高度就是模拟层的 terrainHeight', () => {
    for (const [x, z] of [[0, 0], [30, -60], [-150, 99], [240, 3]] as const) {
      expect(field.sample(x, z)).toBeCloseTo(terrainHeight(x, z), 4);
    }
  });
  it('格子中间的高度和真值相差很小（脚不会明显悬空或陷地）', () => {
    let worst = 0;
    for (let i = 0; i < 400; i += 1) {
      const x = Math.sin(i * 12.9) * 280, z = Math.cos(i * 7.7) * 280;
      if (Math.hypot(x, z) > MAP_RADIUS - 5) continue;
      worst = Math.max(worst, Math.abs(field.sample(x, z) - terrainHeight(x, z)));
    }
    expect(worst).toBeLessThan(0.15);
  });
  it('地图外是往下掉的悬崖', () => {
    expect(field.sample(MAP_RADIUS + 40, 0)).toBeLessThan(-60);
  });
});

describe('凋零风暴的画法', () => {
  it('开局：墙在地图边上，没有“下一圈”提示以外的异常', () => {
    const view = circlePresentation(createCircle());
    expect(view.wallVisible).toBe(true);
    expect(view.wallRadius).toBe(MAP_RADIUS);
  });
  it('半径缩到 0：墙隐藏，而不是缩放成 0', () => {
    const circle = { ...createCircle(), radius: 0, toRadius: 0 };
    const view = circlePresentation(circle);
    expect(view.wallVisible).toBe(false);
    expect(view.nextVisible).toBe(false);
    expect(view.wallRadius).toBeGreaterThan(0);
  });
  it('最后一圈正在缩（目标 0）：墙还在，不画下一圈提示', () => {
    const view = circlePresentation({ ...createCircle(), radius: 12, toRadius: 0, shrinking: true });
    expect(view.wallVisible).toBe(true);
    expect(view.nextVisible).toBe(false);
  });
});

describe('镜头', () => {
  const follow = (rig: ReturnType<typeof createCameraRig>, x: number, y: number, z: number, frames = 1, wheel = 0) => {
    for (let i = 0; i < frames; i += 1) stepCamera(rig, x, y, z, 1 / 60, i === 0 ? wheel : 0);
  };
  /** 视线的水平朝向（模拟约定：0 = 朝 +Z）和俯角。 */
  const angles = (rig: ReturnType<typeof createCameraRig>) => {
    const dx = rig.look[0] - rig.eye[0], dy = rig.look[1] - rig.eye[1], dz = rig.look[2] - rig.eye[2];
    return { yaw: Math.atan2(dx, dz), pitch: Math.atan2(-dy, Math.hypot(dx, dz)), distance: Math.hypot(dx, dy, dz) };
  };

  it('固定角度：永远看向 +Z（北），俯角约 57°，在目标的南边上方', () => {
    const rig = createCameraRig();
    for (const [x, z] of [[0, 270], [270, 0], [-120, -80], [5, 5]] as const) {
      resetCamera(rig);
      follow(rig, x, 2, z);
      const a = angles(rig);
      expect(a.yaw).toBeCloseTo(CAMERA_YAW_SIM, 9);
      expect(a.pitch).toBeCloseTo(CAMERA_PITCH, 9);
      expect(a.distance).toBeCloseTo(DEFAULT_DISTANCE, 9);
      expect(rig.eye[0]).toBeCloseTo(x, 9);
      expect(rig.eye[2]).toBeLessThan(z);
      expect(rig.eye[1]).toBeGreaterThan(2 + 15);
    }
    // 俯角在 55～60° 之间，视角比较窄（接近等距视图）。
    expect(CAMERA_PITCH).toBeGreaterThanOrEqual((55 * Math.PI) / 180);
    expect(CAMERA_PITCH).toBeLessThanOrEqual((60 * Math.PI) / 180);
    expect(CAMERA_FOV).toBeLessThanOrEqual((45 * Math.PI) / 180);
  });

  it('主角在画面里够大：默认距离下占画面高度 8%～13%（太小就看不清换装），距离仍在 20～24 米', () => {
    const rig = createCameraRig();
    follow(rig, 0, 0, 0);
    const view = createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
    // 主角约 1.9 米高：脚底和头顶在屏幕上的竖直距离。
    const fraction = view(0, 0, 0).sy - view(0, 1.9, 0).sy;
    expect(fraction).toBeGreaterThan(0.08);
    expect(fraction).toBeLessThan(0.13);
    expect(DEFAULT_DISTANCE).toBeGreaterThanOrEqual(20);
    expect(DEFAULT_DISTANCE).toBeLessThanOrEqual(24);
  });

  it('可见范围：画面四角打到地面的点都在 visibleGroundRadius 以内，超宽屏和拉远时范围跟着变大', () => {
    for (const aspect of [4 / 3, 16 / 9, 21 / 9, 32 / 9]) {
      for (const wheel of [-100, 0, 100]) {
        const rig = createCameraRig();
        follow(rig, 40, 3, -25);
        follow(rig, 40, 3, -25, 240, wheel);
        const pose = { eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect };
        const radius = visibleGroundRadius(rig.distance, aspect);
        let farthest = 0;
        for (const [sx, sy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          const hit = screenToGround(pose, sx, sy, 3)!;
          expect(hit).not.toBeNull();
          farthest = Math.max(farthest, Math.hypot(hit.x - 40, hit.z + 25));
        }
        // 四角都在范围内，而且余量不离谱（不会把半张地图都算进来）。
        expect(farthest).toBeLessThan(radius - 3);
        expect(radius).toBeLessThan(farthest + 10);
      }
    }
    expect(visibleGroundRadius(MAX_DISTANCE, 32 / 9)).toBeGreaterThan(visibleGroundRadius(MAX_DISTANCE, 16 / 9));
    expect(visibleGroundRadius(MAX_DISTANCE, 16 / 9)).toBeGreaterThan(visibleGroundRadius(MIN_DISTANCE, 16 / 9));
  });

  it('屏幕方向：镜头的右方是世界 -X，上方的水平分量是 +Z（和 SCREEN_RIGHT / SCREEN_UP 一致）', () => {
    const rig = createCameraRig();
    follow(rig, 30, 0, -40);
    const { right, up } = cameraBasis({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
    expect(right[0]).toBeCloseTo(SCREEN_RIGHT.x, 9);
    expect(right[2]).toBeCloseTo(SCREEN_RIGHT.z, 9);
    expect(up[0]).toBeCloseTo(SCREEN_UP.x, 9);
    expect(up[2]).toBeGreaterThan(0.5);
  });

  it('平滑跟随：目标走开后镜头逐渐追上，追的过程中角度不变', () => {
    const rig = createCameraRig();
    follow(rig, 0, 0, 0);
    follow(rig, 10, 0, 6);
    // 一帧追不上。
    expect(rig.look[0]).toBeGreaterThan(0);
    expect(rig.look[0]).toBeLessThan(5);
    expect(angles(rig).pitch).toBeCloseTo(CAMERA_PITCH, 9);
    expect(angles(rig).yaw).toBeCloseTo(0, 9);
    follow(rig, 10, 0, 6, 120);
    expect(rig.look[0]).toBeCloseTo(10, 3);
    expect(rig.look[2]).toBeCloseTo(6, 3);
  });

  it('滚轮缩放：只在一个小范围里，拉到头就停；缩放不改变角度', () => {
    const rig = createCameraRig();
    follow(rig, 0, 0, 0);
    follow(rig, 0, 0, 0, 240, 100);
    expect(rig.distance).toBeCloseTo(MAX_DISTANCE, 3);
    expect(angles(rig).pitch).toBeCloseTo(CAMERA_PITCH, 9);
    follow(rig, 0, 0, 0, 240, -100);
    expect(rig.distance).toBeCloseTo(MIN_DISTANCE, 3);
    // 一格滚轮只动一点，而且是平滑过渡的。
    resetCamera(rig);
    follow(rig, 0, 0, 0);
    follow(rig, 0, 0, 0, 1, 1);
    expect(rig.distance).toBeGreaterThan(DEFAULT_DISTANCE);
    expect(rig.distance).toBeLessThan(DEFAULT_DISTANCE + 1.5);
    expect(MAX_DISTANCE - MIN_DISTANCE).toBeLessThanOrEqual(12);
    // 重开一局回到默认距离并直接跳到位。
    resetCamera(rig);
    follow(rig, 50, 0, 50);
    expect(rig.distance).toBe(DEFAULT_DISTANCE);
    expect(rig.look[0]).toBe(50);
  });

  it('自己活着跟自己；死了跟凶手；结束跟冠军', () => {
    const state = createMatch({ seed: 7 });
    expect(chooseCameraTarget(state, 0)).toBe(0);
    const self = state.fighters[0]!;
    self.alive = false;
    self.killedBy = state.fighters[3]!.name;
    expect(chooseCameraTarget(state, 0)).toBe(3);
    // 凶手后来也死了：换一个还活着的。
    state.fighters[3]!.alive = false;
    const next = chooseCameraTarget(state, 3);
    expect(state.fighters[next]!.alive).toBe(true);
    state.phase = 'finished';
    state.winnerId = 5;
    expect(chooseCameraTarget(state, next)).toBe(5);
  });
});

describe('镜头：观战换人和角度约定', () => {
  it('自己刚死时镜头先留在自己身上（看完倒地），约 1 秒后才去看凶手', () => {
    const state = createMatch({ seed: 7 });
    state.tick = 1000;
    const self = state.fighters[0]!;
    self.alive = false;
    self.deathTick = 1000;
    self.killedBy = state.fighters[3]!.name;
    expect(chooseCameraTarget(state, 0)).toBe(0);
    state.tick = 1000 + SPECTATE_DELAY_TICKS - 1;
    expect(chooseCameraTarget(state, 0)).toBe(0);
    state.tick = 1000 + SPECTATE_DELAY_TICKS;
    expect(chooseCameraTarget(state, 0)).toBe(3);
  });
  it('正在看的人也死了：先停一会儿，再看杀死他的人；没有凶手就看离他最近的幸存者', () => {
    const state = createMatch({ seed: 7 });
    const [self, a, b, c] = [state.fighters[0]!, state.fighters[3]!, state.fighters[5]!, state.fighters[6]!];
    self.alive = false;
    self.deathTick = 100;
    self.killedBy = a.name;
    state.tick = 2000;
    expect(chooseCameraTarget(state, 3)).toBe(3);
    a.alive = false;
    a.deathTick = 2000;
    a.killedBy = b.name;
    expect(chooseCameraTarget(state, 3)).toBe(3);
    state.tick = 2000 + SPECTATE_DELAY_TICKS;
    expect(chooseCameraTarget(state, 3)).toBe(5);
    // 被怪物 / 凋零风暴杀死（凶手不是玩家）：看离“刚才看的人”最近的，而不是离自己尸体最近的。
    a.killedBy = '凋零风暴';
    for (const f of state.fighters) if (f !== c && f !== b) f.alive = false;
    self.x = 0; self.z = 0;
    a.x = 200; a.z = 0;
    b.x = 10; b.z = 0;
    c.x = 190; c.z = 0;
    expect(chooseCameraTarget(state, 3)).toBe(c.id);
  });
});

describe('动作用的小数学', () => {
  it('eulerQuat 只转身时就是绕 Y 轴的四元数', () => {
    const q = eulerQuat(0, 1.2, 0);
    expect(q[1]).toBeCloseTo(Math.sin(0.6));
    expect(q[3]).toBeCloseTo(Math.cos(0.6));
    expect(Math.hypot(...eulerQuat(0.4, -2, 1.1))).toBeCloseTo(1);
  });
  it('angleDelta 走近路', () => {
    expect(angleDelta(3, -3)).toBeCloseTo(Math.PI * 2 - 6);
    expect(angleDelta(0.1, 0.4)).toBeCloseTo(0.3);
  });
});

describe('对局驱动', () => {
  it('时间加速限制在 1～16 的整数', () => {
    expect(clampTimescale(0)).toBe(1);
    expect(clampTimescale(99)).toBe(16);
    expect(clampTimescale(3.6)).toBe(4);
    expect(clampTimescale(Number.NaN)).toBe(1);
  });
  it('AI 接管只拨 0 号玩家的开关；重开后保持；每局种子不同', () => {
    let n = 0;
    const driver = new MatchDriver(() => 100 + n++);
    expect(driver.state.fighters[0]!.isBot).toBe(false);
    expect(driver.state.fighters.filter((f) => f.isBot).length).toBe(7);
    expect(driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 1 })).toBe(false);
    expect(driver.state.fighters[0]!.isBot).toBe(true);
    const firstSeed = driver.state.seed;
    expect(driver.applyCommand({ type: 'br-command', kind: 'restart' })).toBe(true);
    expect(driver.matchId).toBe(2);
    expect(driver.state.seed).not.toBe(firstSeed);
    expect(driver.state.fighters[0]!.isBot).toBe(true);
    driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 0 });
    expect(driver.state.fighters[0]!.isBot).toBe(false);
  });
  it('加速 4 倍时一个固定步走 4 个模拟步；活着且没结束时不能按 R 重开', () => {
    const driver = new MatchDriver(() => 5);
    driver.applyCommand({ type: 'br-command', kind: 'timescale', value: 4 });
    let before = 0;
    driver.step(NO_INPUT, { beforeStep: () => (before += 1) });
    expect(driver.state.tick).toBe(4);
    expect(before).toBe(4);
    expect(driver.canRestart()).toBe(false);
    driver.state.fighters[0]!.alive = false;
    expect(driver.canRestart()).toBe(true);
  });
});

describe('HUD 消息组装', () => {
  const state = createMatch({ seed: 11 });
  const project = createProjector({ eye: [0, 5, 0], look: [0, 0, -10], fovY: 1, aspect: 16 / 9 });

  it('开局状态：8 人存活、圈 = 地图半径、没有结算', () => {
    const hud = buildHudState(state, 3, 0.5, []);
    expect(hud.type).toBe('br-hud');
    expect(hud.matchId).toBe(3);
    expect(hud.alive).toBe(8);
    expect(hud.total).toBe(8);
    expect(hud.circle.radius).toBe(MAP_RADIUS);
    expect(hud.circle.totalPhases).toBe(7);
    expect(hud.result).toBeNull();
    expect(hud.minimap.fighters.length).toBe(7 * 3);
    expect(hud.minimap.monsters.length % 3).toBe(0);
    expect(hud.self.gear).toEqual([null, null, null, null]);
    // 第 3 轮的新字段：开局都是“空”的初值。
    expect(hud.self.attrs).toEqual({ crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 });
    expect(hud.self).toMatchObject({ exp: 0, realmLevel: 0, realmExpInto: 0, realmProgress: 0, stunned: false, autoDismantleBelow: 0, looting: null, lootPrompt: null });
    expect(hud.self.realmExpSpan).toBeGreaterThan(0);
    expect(hud.lootLabels).toEqual([]);
    expect(hud.minimap.loot).toEqual([]);
    expect(hud.minimap.bags).toEqual([]);
  });

  it('标签：只发画面里的，最多 24 个；玩家排最前，然后是正在打的怪、受伤的怪、其余由近到远', () => {
    // 真实镜头，跟着原点处的 0 号玩家。
    const rig = createCameraRig();
    stepCamera(rig, 0, 0, 0, 1 / 60, 0);
    const view = createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
    const match = createMatch({ seed: 11 });
    const fighters = match.fighters.map((f, i) => ({ x: i === 0 ? 0 : i - 4, y: 0, z: i === 0 ? 0 : 6, model: { height: 2 } }));
    // 怪物：前 60 只在主角周围排成方阵（都在画面里），其余的在很远的地方。
    const monsters = match.monsters.map((m, i) => (i < 60 ? { x: (i % 10) - 4.5, y: 0, z: Math.floor(i / 10) * 1.5 - 3, model: { height: 1 } } : { x: 200 + i, y: 0, z: 200, model: { height: 1 } }));
    // 让一只远一点的怪成为目标，另一只受伤。
    const self = match.fighters[0]!;
    self.targetKind = 'monster';
    self.targetId = 59;
    match.monsters[58]!.hp = match.monsters[58]!.maxHp * 0.5;
    const labels = buildLabels(match, { fighters, monsters }, view, 0);
    expect(labels.length).toBe(24);
    expect(labels.filter((l) => l.kind === 'fighter').length).toBe(7);
    expect(labels.slice(0, 7).every((l) => l.kind === 'fighter')).toBe(true);
    expect(labels[7]).toMatchObject({ kind: 'monster', id: 59, targeted: true });
    expect(labels[8]).toMatchObject({ kind: 'monster', id: 58, hpFraction: 0.5 });
    // 其余的怪：离主角由近到远。
    const rest = labels.slice(9).map((l) => Math.hypot(monsters[l.id]!.x, monsters[l.id]!.z));
    for (let i = 1; i < rest.length; i += 1) expect(rest[i]!).toBeGreaterThanOrEqual(rest[i - 1]!);
    for (const l of labels) {
      expect(l.id === 0 && l.kind === 'fighter').toBe(false);
      expect(l.sx).toBeGreaterThanOrEqual(0);
      expect(l.sx).toBeLessThanOrEqual(1);
      expect(l.sy).toBeGreaterThanOrEqual(0);
      expect(l.sy).toBeLessThanOrEqual(1);
      expect(l.hpFraction).toBeGreaterThan(0);
      // 远处那些（200 米外）一个都不该出现。
      if (l.kind === 'monster') expect(l.id).toBeLessThan(60);
    }
  });

  it('事件翻译：击杀、杀怪（带几刀）、飘字（带战斗标记）、缩圈、技能', () => {
    const at = () => 0;
    const kill = toHudEvent({ type: 'fighter-death', fighterId: 2, killerKind: 'fighter', killerId: 0, killerName: '玩家', rank: 8, x: 0, z: 0, bagId: -1 }, state, 1, project, at);
    expect(kill).toMatchObject({ type: 'br-event', kind: 'kill', selfInvolved: true, byCircle: false, byMonster: false, victim: state.fighters[2]!.name });
    const circleKill = toHudEvent({ type: 'fighter-death', fighterId: 4, killerKind: 'circle', killerId: -1, killerName: '凋零风暴', rank: 7, x: 0, z: 0, bagId: 0 }, state, 1, project, at);
    expect(circleKill).toMatchObject({ kind: 'kill', byCircle: true, selfInvolved: false });
    const dmg = toHudEvent(attackEvent({ damage: 51.6, x: 0, z: -10 }), state, 1, project, at);
    expect(dmg).toMatchObject({ kind: 'damage', amount: 52, dealtBySelf: true, crit: false, dodged: false, combo: false, counter: false, stun: false, heal: 0 });
    // 暴击 + 打晕 + 吸血：标记原样带过去，吸血量取整。
    expect(toHudEvent(attackEvent({ damage: 90, x: 0, z: -10, crit: true, stun: true, lifesteal: 4.4 }), state, 1, project, at)).toMatchObject({
      kind: 'damage', amount: 90, crit: true, stun: true, heal: 4,
    });
    // 自己被闪避掉的一下：数字为 0、带 dodged；连击 / 反击的那一下各带各的标记。
    expect(toHudEvent(attackEvent({ damage: 0, x: 0, z: -10, dodged: true, targetKind: 'fighter', targetId: 3 }), state, 1, project, at)).toMatchObject({ amount: 0, dodged: true, dealtBySelf: true });
    expect(toHudEvent(attackEvent({ x: 0, z: -10, combo: true }), state, 1, project, at)).toMatchObject({ combo: true, counter: false });
    // 别人反击打到自己：是“自己挨的”，吸血是对方的，不算自己的。
    expect(toHudEvent(attackEvent({ attackerId: 3, targetKind: 'fighter', targetId: 0, x: 0, z: -10, counter: true, lifesteal: 12 }), state, 1, project, at)).toMatchObject({
      dealtBySelf: false, counter: true, heal: 0,
    });
    expect(toHudEvent(attackEvent({ attackerKind: 'monster', attackerId: 1, targetKind: 'fighter', targetId: 5, damage: 9, x: 0, z: -10 }), state, 1, project, at)).toBeNull();
    expect(toHudEvent({ type: 'circle-shrink-start', phase: 1, toRadius: 240 }, state, 1, project, at)).toMatchObject({ kind: 'circle', phase: 1, started: true });
    expect(toHudEvent({ type: 'whirlwind', fighterId: 0, x: 0, z: 0 }, state, 1, project, at)).toMatchObject({ kind: 'skill', skill: 1 });
    expect(toHudEvent({ type: 'dash', fighterId: 6, x: 0, z: 0 }, state, 1, project, at)).toBeNull();
  });

  it('杀怪播报：只播自己杀的，hits = 自己打了它几下，屏幕位置在怪身上', () => {
    const at = () => 0;
    const hits = new HitCounter();
    const hit = (attackerId: number, targetId: number, skill = false) =>
      hits.record(attackEvent({ attackerId, targetId, damage: 100, x: 0, z: -10, skill }));
    hit(0, 7);
    hit(0, 7, true);
    hit(3, 7);
    hit(0, 9);
    // 怪物打人、别人打怪都不算。
    hits.record(attackEvent({ attackerKind: 'monster', attackerId: 7, targetKind: 'fighter', targetId: 0, damage: 5 }));
    expect(hits.count(7)).toBe(2);
    const take = (id: number) => hits.take(id);
    const death = { type: 'monster-death', monsterId: 7, tier: 2, killerFighterId: 0, x: 0, z: -10 } as const;
    const event = toHudEvent(death, state, 4, project, at, take);
    expect(event).toMatchObject({ type: 'br-event', matchId: 4, kind: 'monster-kill', tier: 2, hits: 2 });
    const point = project(0, 1.2, -10);
    expect(event).toMatchObject({ sx: Math.round(point.sx * 1000) / 1000, sy: Math.round(point.sy * 1000) / 1000 });
    // 取走后计数清掉；一刀秒 = 1；别人杀的不播；没数到（比如被凋零风暴以外的方式杀死）至少算 1。
    expect(hits.count(7)).toBe(0);
    expect(toHudEvent({ ...death, monsterId: 9, tier: 1 }, state, 4, project, at, take)).toMatchObject({ kind: 'monster-kill', tier: 1, hits: 1 });
    expect(toHudEvent({ ...death, killerFighterId: 3 }, state, 4, project, at, take)).toBeNull();
    expect(toHudEvent({ ...death, monsterId: 55 }, state, 4, project, at, take)).toMatchObject({ hits: 1 });
    hit(0, 12);
    hits.reset();
    expect(hits.count(12)).toBe(0);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCircle } from '../../sim/circle.ts';
import { createMatch } from '../../sim/match.ts';
import { terrainHeight } from '../../sim/map.ts';
import { BOSS_TIER, CIRCLE_PHASES, MAP_RADIUS, MONSTER_TIERS, SHRINK_DURATION_SECONDS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { angleDelta, eulerQuat } from '../actor-view.ts';
import { circlePresentation, EDGE_RANGE } from '../circle-view.ts';
import { hazeAt, LOOK } from '../environment.ts';
import { bossChangeEvent, bossKillEvent, buildHudState, buildLabels, LABEL_LIMIT, toHudEvent } from '../hud-bridge.ts';
import { clampTimescale, MatchDriver, NO_INPUT } from '../match-driver.ts';
import { attackEvent } from './loot-fixtures.ts';
import { HitCounter } from '../hit-counter.ts';
import {
  CAMERA_FOV, CAMERA_PITCH, CAMERA_YAW_SIM, chooseCameraTarget, createCameraRig, DEFAULT_DISTANCE, inGroundView, MAX_DISTANCE, MIN_DISTANCE,
  resetCamera, SCREEN_RIGHT, SCREEN_UP, SPECTATE_DELAY_TICKS, stepCamera, visibleGroundRadius,
} from '../royale-camera.ts';
import { cameraBasis, createProjector, screenToGround, viewGroundCorners } from '../screen-projection.ts';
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

  // 原来的要求是“默认 20～24 米、主角占画面高度 8%～13%”。制作人看过以后要求拉高（“像暗黑 4 或者 RTS”），
  // 所以默认距离改成换视野：看得宽是第一位的，主角变小；想看清换装就把滚轮拉到最近，那里仍然守着原来的 8%～13%。
  it('视野：默认看到的地面宽度是以前（21 米镜头）的 1.6～2 倍；主角默认占画面高度 5% 以上、拉到最近时 8%～13%、拉到最远也不小于 3.5%', () => {
    const at = (distance: number) => {
      const rig = createCameraRig();
      rig.distance = distance;
      rig.distanceGoal = distance;
      follow(rig, 0, 0, 0);
      const pose = { eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 };
      const view = createProjector(pose);
      // 主角约 1.9 米高：脚底和头顶在屏幕上的竖直距离；宽度 = 画面正中那一行，左边缘到右边缘的地面。
      const width = Math.abs(screenToGround(pose, 0, 0.5, 0)!.x - screenToGround(pose, 1, 0.5, 0)!.x);
      return { hero: view(0, 0, 0).sy - view(0, 1.9, 0).sy, width };
    };
    const before = at(21);
    const now = at(DEFAULT_DISTANCE);
    expect(now.width / before.width).toBeGreaterThan(1.6);
    expect(now.width / before.width).toBeLessThan(2);
    expect(now.hero).toBeGreaterThan(0.05);
    const near = at(MIN_DISTANCE);
    expect(near.hero).toBeGreaterThan(0.08);
    expect(near.hero).toBeLessThan(0.13);
    const far = at(MAX_DISTANCE);
    expect(far.width / before.width).toBeGreaterThan(2.1);
    expect(far.hero).toBeGreaterThan(0.035);
  });

  it('inGroundView：画面里的每一点都算在内（不管镜头多远、屏幕多宽）；圆里但在画面上下边缘以外的不算', () => {
    for (const aspect of [4 / 3, 16 / 9, 21 / 9, 32 / 9]) {
      for (const distance of [MIN_DISTANCE, DEFAULT_DISTANCE, MAX_DISTANCE]) {
        const rig = createCameraRig();
        rig.distance = distance;
        rig.distanceGoal = distance;
        follow(rig, 0, 0, 0);
        const pose = { eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect };
        const range = visibleGroundRadius(distance, aspect);
        // 地面比注视点高 2 米 / 低 2 米时也不漏（坡地）。
        for (const y of [-2, 0, 2]) {
          for (let sx = 0; sx <= 1; sx += 0.25) {
            for (let sy = 0; sy <= 1; sy += 0.25) {
              const hit = screenToGround(pose, sx, sy, y)!;
              expect(inGroundView(hit.x, hit.z, range)).toBe(true);
            }
          }
        }
      }
    }
    // 32:9 拉到最远：半径六十多米，但正北 / 正南三十米以外的地面根本不在画面里。
    const wide = visibleGroundRadius(MAX_DISTANCE, 32 / 9);
    expect(wide).toBeGreaterThan(60);
    expect(inGroundView(0, 30, wide)).toBe(false);
    expect(inGroundView(0, -30, wide)).toBe(false);
    expect(inGroundView(50, 10, wide)).toBe(true);
    // 半径照样管用。
    expect(inGroundView(12, 0, 10)).toBe(false);
  });

  it('拉远以后的连带项跟得上：雾不蒙住画面里的地面，阴影铺得到画面最远处，风暴边界的弧盖得住超宽屏', () => {
    const cornerDistance = (aspect: number) => {
      const rig = createCameraRig();
      rig.distance = MAX_DISTANCE;
      rig.distanceGoal = MAX_DISTANCE;
      follow(rig, 0, 0, 0);
      const hit = screenToGround({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect }, 0, 0, 0)!;
      const dx = hit.x - rig.eye[0], dy = -rig.eye[1], dz = hit.z - rig.eye[2];
      const fx = rig.look[0] - rig.eye[0], fy = rig.look[1] - rig.eye[1], fz = rig.look[2] - rig.eye[2];
      // 直线距离（雾按它算）和沿视线方向的深度（阴影按它分级），以及离注视点多远。
      return { line: Math.hypot(dx, dy, dz), depth: (dx * fx + dy * fy + dz * fz) / Math.hypot(fx, fy, fz), fromFocus: Math.hypot(hit.x, hit.z) };
    };
    const normal = cornerDistance(16 / 9);
    expect(hazeAt(normal.line, MAX_DISTANCE)).toBeLessThan(0.2);
    expect(normal.depth + 8).toBeLessThan(LOOK.shadowDistance);
    expect(cornerDistance(32 / 9).fromFocus).toBeLessThan(EDGE_RANGE);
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

  it('滚轮缩放：只在限定的范围里，拉到头就停；缩放不改变角度', () => {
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
    // 每格 3 米（原来 1.5 米、总范围 10 米；现在范围是 27 米，还按原来的步子要滚十八格，太费手）。
    expect(rig.distance).toBeLessThan(DEFAULT_DISTANCE + 3);
    // 从一头滚到另一头不超过 9 格。
    resetCamera(rig);
    follow(rig, 0, 0, 0);
    for (let i = 0; i < 4; i += 1) follow(rig, 0, 0, 0, 240, 1);
    expect(rig.distance).toBeCloseTo(MAX_DISTANCE, 3);
    for (let i = 0; i < 9; i += 1) follow(rig, 0, 0, 0, 240, -1);
    expect(rig.distance).toBeCloseTo(MIN_DISTANCE, 3);
    // 以前的默认距离（21 米）仍然滚得到。
    expect(MIN_DISTANCE).toBeLessThanOrEqual(21);
    expect(MAX_DISTANCE).toBeLessThanOrEqual(50);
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
  it('自己刚死时镜头先留在自己身上（看完倒地），约 1.5 秒后才去看凶手', () => {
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
  it('结算界面 1.3 秒才盖满：镜头换人不能比它早，不然看得见镜头飞走', () => {
    const css = readFileSync(new URL('../../ui/hud.ui.css', import.meta.url), 'utf8'), [, lasts, delay] = /result-in\s+([\d.]+)s[^;]*?\s([\d.]+)s/.exec(css)!;
    expect(Number(delay)).toBeGreaterThanOrEqual(1);
    expect(SPECTATE_DELAY_TICKS / TICKS_PER_SECOND).toBeGreaterThanOrEqual(Number(lasts) + Number(delay));
  });
  it('自己是最后倒下的那个（自己一死比赛就结束）：也先看完自己倒地，再去看冠军；自己夺冠一直看自己', () => {
    const state = createMatch({ seed: 7 }), self = state.fighters[0]!;
    state.tick = 3000;
    state.phase = 'finished';
    state.winnerId = 0;
    expect(chooseCameraTarget(state, 0, 0)).toBe(0);
    state.winnerId = 5;
    self.alive = false;
    self.deathTick = 3000;
    // 比赛结束后 state.tick 不再走，靠 afterEnd 接着算。
    expect([0, 1.4, 1.6].map((afterEnd) => chooseCameraTarget(state, 0, afterEnd))).toEqual([0, 0, 5]);
    // 早就在观战了：结束那一刻照旧马上看冠军。
    self.deathTick = 100;
    state.fighters[3]!.alive = false;
    state.fighters[3]!.deathTick = 3000;
    expect(chooseCameraTarget(state, 3, 0)).toBe(5);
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
  it('小地图的视野框：四个角 = 画面四角落在主角脚下那个高度的地面上，上宽下窄；拉远就变大；没有镜头时不带这个字段', () => {
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    const ground = 3;
    const anchors = {
      fighters: state.fighters.map((f) => ({ x: f.x, y: ground, z: f.z, model: { height: 1.9 } })),
      monsters: state.monsters.map((m) => ({ x: m.x, y: ground, z: m.z, model: { height: 1 } })),
    };
    const viewAt = (distance: number) => {
      const rig = createCameraRig();
      rig.distance = distance;
      rig.distanceGoal = distance;
      stepCamera(rig, self.x, ground, self.z, 1 / 60, 0);
      const pose = { eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 };
      const view = buildHudState(state, 1, 0, buildLabels(state, anchors, createProjector(pose), 0)).minimap.view!;
      expect(view).toHaveLength(8);
      viewGroundCorners(pose, ground)!.forEach((v, i) => expect(view[i]!).toBeCloseTo(v, 0));
      const [lx, lz, rx, rz, brx, brz, blx, blz] = view as [number, number, number, number, number, number, number, number];
      // 上边在北（+Z）、下边在南；屏幕右边是世界 -X；上宽下窄；主角在框里。
      expect(lz).toBeCloseTo(rz, 1);
      expect(blz).toBeCloseTo(brz, 1);
      expect(lz).toBeGreaterThan(self.z);
      expect(blz).toBeLessThan(self.z);
      expect(rx).toBeLessThan(self.x);
      expect(lx).toBeGreaterThan(self.x);
      expect(lx - rx).toBeGreaterThan(blx - brx);
      return lx - rx;
    };
    expect(viewAt(MAX_DISTANCE)).toBeGreaterThan(viewAt(DEFAULT_DISTANCE) * 1.25);
    // 没有镜头（手搭的标签、单测）：不带 view，小地图就不画框。
    expect(buildHudState(state, 1, 0, []).minimap.view).toBeUndefined();
    // 镜头太平、看不到地面：也不带。
    expect(viewGroundCorners({ eye: [0, 5, 0], look: [0, 5, 10], fovY: 1, aspect: 1 }, 0)).toBeNull();
  });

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
    expect(LABEL_LIMIT).toBe(24);
    expect(labels.length).toBe(LABEL_LIMIT);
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

  it('标签：一屏的怪比标签位多得多时，首领和自己正在打的怪也一定发出去（排在其他玩家后面、受伤的怪前面）', () => {
    const rig = createCameraRig();
    stepCamera(rig, 0, 0, 0, 1 / 60, 0);
    const view = createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
    const match = createMatch({ seed: 11 });
    const boss = match.monsters.find((m) => m.tier === BOSS_TIER)!;
    const fighters = match.fighters.map((f, i) => ({ x: i === 0 ? 0 : i - 4, y: 0, z: i === 0 ? 0 : 6, model: { height: 2 } }));
    // 100 只小怪在主角周围排成密密的方阵，全都受了伤（和首领抢“受伤的怪”那一档）；首领和目标都站在方阵外面、比它们都远。
    const crowd = 100;
    const monsters = match.monsters.map((m, i) => {
      if (m.id === boss.id) return { x: 7.5, y: 0, z: 4, model: { height: 3 } };
      if (i === crowd) return { x: -7.5, y: 0, z: 4, model: { height: 1 } };
      if (i < crowd) return { x: (i % 10) * 0.8 - 3.6, y: 0, z: Math.floor(i / 10) * 0.6 - 2.5, model: { height: 1 } };
      return { x: 400 + i, y: 0, z: 400, model: { height: 1 } };
    });
    for (let i = 0; i < crowd; i += 1) match.monsters[i]!.hp = match.monsters[i]!.maxHp * 0.5;
    const self = match.fighters[0]!;
    self.targetKind = 'monster';
    self.targetId = crowd;
    // 首领满血、没被盯上：旧的排法里它排在“其余的怪”里，会被 100 只受伤的小怪挤出 24 个标签位。
    expect(boss.hp).toBe(boss.maxHp);
    const labels = buildLabels(match, { fighters, monsters }, view, 0);
    expect(labels.length).toBe(LABEL_LIMIT);
    expect(labels.slice(0, 7).every((l) => l.kind === 'fighter')).toBe(true);
    expect(labels[7]).toMatchObject({ kind: 'monster', id: crowd, targeted: true });
    expect(labels[8]).toMatchObject({ kind: 'monster', id: boss.id, power: BOSS_TIER, targeted: false, generation: 1 });
    // 后面才是受伤的小怪，由近到远。
    const rest = labels.slice(9);
    expect(rest.every((l) => l.kind === 'monster' && l.id < crowd && l.hpFraction === 0.5)).toBe(true);
    // 首领本身就是目标时只占一个位置（不重复）。
    self.targetId = boss.id;
    const again = buildLabels(match, { fighters, monsters }, view, 0);
    expect(again.filter((l) => l.kind === 'monster' && l.id === boss.id).length).toBe(1);
    expect(again[7]).toMatchObject({ kind: 'monster', id: boss.id, targeted: true });
    // 首领不在画面里（走远了）就不发。
    const away = monsters.map((a, i) => (i === boss.id ? { ...a, x: 300 } : a));
    expect(buildLabels(match, { fighters, monsters: away }, view, 0).some((l) => l.id === boss.id && l.kind === 'monster')).toBe(false);
  });

  it('标签：没有身体的怪（身体池满了没画上，drawn = false）不发标签；五档普通怪的标签带各自的档位和名字', () => {
    const rig = createCameraRig();
    stepCamera(rig, 0, 0, 0, 1 / 60, 0);
    const view = createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
    const match = createMatch({ seed: 11 });
    const fighters = match.fighters.map((f, i) => ({ x: i === 0 ? 0 : 400 + i, y: 0, z: 0, model: { height: 2 } }));
    // 每档挑两只放到主角身边：一只画了（drawn = true），一只没画上（drawn = false）；其余的都在很远的地方。
    const picked = new Map<number, { tier: number; drawn: boolean }>();
    for (let tier = 1; tier <= 5; tier += 1) {
      const pair = match.monsters.filter((m) => m.tier === tier).slice(0, 2);
      picked.set(pair[0]!.id, { tier, drawn: true });
      picked.set(pair[1]!.id, { tier, drawn: false });
    }
    let slot = 0;
    const monsters = match.monsters.map((m, i) => {
      const pick = picked.get(m.id);
      if (pick === undefined) return { x: 400 + i, y: 0, z: 400, model: { height: 1 }, drawn: true };
      slot += 1;
      return { x: slot * 0.9 - 5, y: 0, z: 3, model: { height: 1 }, drawn: pick.drawn };
    });
    const labels = buildLabels(match, { fighters, monsters }, view, 0);
    const shown = labels.filter((l) => l.kind === 'monster');
    expect(shown.length).toBe(5);
    for (const l of shown) {
      const pick = picked.get(l.id)!;
      expect(pick.drawn).toBe(true);
      expect(l.power).toBe(pick.tier);
      expect(l.name).toBe(MONSTER_TIERS[pick.tier - 1]!.name);
      expect(l.generation).toBeUndefined();
    }
    expect(new Set(shown.map((l) => l.name)).size).toBe(5);
    // 不带 drawn 字段的锚点（玩家、手搭的测试数据）照常发。
    const plain = monsters.map(({ drawn: _drawn, ...rest }) => rest);
    expect(buildLabels(match, { fighters, monsters: plain }, view, 0).filter((l) => l.kind === 'monster').length).toBe(10);
  });

  it('首领换代的播报：被打死发一条全场的 boss-kill（第几代、谁杀的、下一代还有几秒），出场发 boss-spawn；两者都要立刻补发一包状态；标签带新的代数', () => {
    const at = () => 0;
    const project = () => ({ sx: 0.5, sy: 0.5, dist: 10, front: true, onScreen: true });
    const state = createMatch({ seed: 13 });
    const boss = state.monsters.at(-1)!;
    expect(boss.tier).toBe(BOSS_TIER);
    // 第 100 秒，3 号玩家打死了第 1 代：下一次缩圈在第 120 秒开始、缩 SHRINK_DURATION_SECONDS 秒。
    state.tick = 100 * TICKS_PER_SECOND;
    boss.alive = false;
    boss.hp = 0;
    boss.deathTick = state.tick;
    const death = { type: 'monster-death', monsterId: boss.id, tier: BOSS_TIER, killerFighterId: 3, x: boss.x, z: boss.z } as const;
    const wait = CIRCLE_PHASES[0]!.startSecond + SHRINK_DURATION_SECONDS - 100;
    expect(bossKillEvent(death, state, 4)).toEqual({
      type: 'br-event', matchId: 4, kind: 'boss-kill', generation: 1, killer: state.fighters[3]!.name, selfInvolved: false, secondsToReturn: wait,
    });
    expect(bossChangeEvent(death)).toBe(true);
    // 别人杀的首领不出 monster-kill（那是自己的连杀计数），所以这条全场播报必须另发。
    expect(toHudEvent(death, state, 4, project, at)).toBeNull();
    // 自己杀的：两条都有。
    const mine = { ...death, killerFighterId: 0 };
    expect(toHudEvent(mine, state, 4, project, at)).toMatchObject({ kind: 'monster-kill', tier: BOSS_TIER });
    expect(bossKillEvent(mine, state, 4)).toMatchObject({ kind: 'boss-kill', selfInvolved: true, killer: state.fighters[0]!.name });
    expect(buildHudState(state, 4, 0, []).boss).toMatchObject({ alive: false, generation: 1, hpFraction: 0, secondsToReturn: wait });
    // 小怪的死不是首领的事。
    const small = { type: 'monster-death', monsterId: 0, tier: 5, killerFighterId: 0, x: 0, z: 0 } as const;
    expect(bossKillEvent(small, state, 4)).toBeNull();
    expect(bossChangeEvent(small)).toBe(false);
    expect(bossKillEvent({ type: 'whirlwind', fighterId: 0, x: 0, z: 0 }, state, 4)).toBeNull();
    // 最后一轮缩圈（缩到 0）开始以后才死的：不会再有下一代。
    const late = createMatch({ seed: 13 });
    const lateBoss = late.monsters.at(-1)!;
    late.tick = (CIRCLE_PHASES.at(-2)!.startSecond + SHRINK_DURATION_SECONDS + 1) * TICKS_PER_SECOND;
    lateBoss.alive = false;
    lateBoss.deathTick = late.tick;
    lateBoss.generation = 4;
    expect(bossKillEvent({ ...death, monsterId: lateBoss.id }, late, 1)).toMatchObject({ generation: 4, secondsToReturn: -1 });
    // 新一代出场：全场播报，带这一代的血和攻击；HudState.boss 和头顶标签都换成新的代数。
    boss.alive = true;
    boss.generation = 2;
    boss.maxHp = 6300;
    boss.hp = 6300;
    boss.deathTick = -1;
    const spawn = { type: 'boss-spawn', monsterId: boss.id, generation: 2, x: boss.x, z: boss.z, maxHp: 6300, atk: 234 } as const;
    expect(toHudEvent(spawn, state, 4, project, at)).toEqual({ type: 'br-event', matchId: 4, kind: 'boss-spawn', generation: 2, maxHp: 6300, atk: 234 });
    expect(bossChangeEvent(spawn)).toBe(true);
    expect(buildHudState(state, 4, 0, []).boss).toMatchObject({ alive: true, generation: 2, hpFraction: 1, secondsToReturn: -1 });
    const fighters = state.fighters.map((f) => ({ x: boss.x + 400 + f.id, y: 0, z: boss.z, model: { height: 2 } }));
    fighters[0] = { x: boss.x, y: 0, z: boss.z - 6, model: { height: 2 } };
    const monsters = state.monsters.map((m) => ({ x: m.id === boss.id ? boss.x : 900, y: 0, z: m.id === boss.id ? boss.z : 900, model: { height: 4 }, drawn: true }));
    const labels = buildLabels(state, { fighters, monsters }, project, 0);
    expect(labels.find((l) => l.kind === 'monster' && l.id === boss.id)).toMatchObject({ power: BOSS_TIER, generation: 2, hpFraction: 1 });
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

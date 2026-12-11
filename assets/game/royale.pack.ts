/**
 * 天宫大逃杀的引擎侧根插件（forge.json#roots.engine 指向它的 plugin/engine 输出）。
 * 它只做“接线”：建场景和各个画面模块，注册 4 个系统，把模拟（assets/sim）和画面、输入、HUD 连起来。
 *
 *   画面帧 Update ：读键盘鼠标（技能键先记下来；按住左键 = 朝指针指的地面走；滚轮缩放）
 *   固定步 FixedUpdate（每秒 60 次）：处理 HUD 命令 → 把输入交给模拟走一步（加速时走多步）→ 事件分发给特效和 HUD
 *   画面帧 Update ：按模拟状态摆角色 / 掉落 / 毒圈 / 特效，更新镜头
 *   画面帧 Update ：约每秒 15 次把 HUD 状态发给前端
 *
 * 镜头是暗黑式的固定俯视（royale-camera.ts）：不锁鼠标、不转镜头，指针永远自由，HUD 按钮随时能点。
 * 规则一条都不在这里：全部在 assets/sim，数值在 assets/sim/config.ts。
 */
import type {} from '@forgeax/engine/app';
import { defineSystem, FixedTime, FixedUpdate, Time, Update } from '@forgeax/engine/ecs';
import { INPUT_SNAPSHOT_RESOURCE_KEY, InputFrameStartScan, type InputSnapshot } from '@forgeax/engine/input';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { PropagateTransforms, setTransformLookAt } from '@forgeax/engine/scene';
import { ok } from '@forgeax/engine/types';
import { isHudCommand, type HudCommand } from '../shared/royale-protocol.ts';
import type { SimEvent } from '../sim/types.ts';
import { ActorView } from './actor-view.ts';
import { CircleView } from './circle-view.ts';
import { createEnvironment } from './environment.ts';
import { FxView } from './fx.ts';
import { HitCounter } from './hit-counter.ts';
import { buildHudState, buildLabels, toHudEvent } from './hud-bridge.ts';
import { createLandmark } from './landmark.ts';
import { LootView } from './loot-view.ts';
import { createMaterials } from './materials.ts';
import { MatchDriver } from './match-driver.ts';
import { MonsterView } from './monster-view.ts';
import { clearMoveGoal, createLatch, createMoveGoal, latchKeys, setMoveGoal, takeFighterInput, type KeyReader } from './player-input.ts';
import { PowerAuraView } from './power-aura.ts';
import { CAMERA_FOV, CAMERA_YAW_SIM, chooseCameraTarget, createCameraRig, resetCamera, stepCamera, visibleGroundRadius } from './royale-camera.ts';
import { createScenery, type SceneryView } from './scenery.ts';
import { createProjector, screenToGround, type CameraPose, type Projector } from './screen-projection.ts';
import { createHeightField, createTerrain } from './terrain-mesh.ts';

/** HUD 状态的发送间隔（秒）：约每秒 15 次。 */
const HUD_INTERVAL = 1 / 15;

export interface RoyaleConfig {
  /** 固定第一局的种子（测试用）；不给就用当前时间。 */
  readonly seed?: number;
}

export const royale: Plugin.Object<RoyaleConfig | undefined> = {
  name: 'tiangong-royale/game',
  inject: ['world', 'gameHost', 'assets'],
  apply(ctx, config) {
    const host = ctx.gameHost;
    if (host === undefined) throw new Error('天宫大逃杀需要 GameHost');
    const assets = ctx.assets;
    if (assets === undefined) throw new Error('天宫大逃杀需要资产注册表');
    const world = ctx.world;
    world.bindAssets(assets).unwrap();
    // 没有前端（无界面测试）时 port 为空：照常开局，只是不发 HUD 消息。
    const port = host.port;

    ctx.effect(function* () {
      let disposed = false;
      yield () => {
        disposed = true;
      };

      // ── 对局：种子来自模拟之外（时间 + 局数），模拟内部保持确定。
      let seedCounter = 0;
      const baseSeed = config?.seed ?? Date.now();
      const driver = new MatchDriver(() => (baseSeed + seedCounter++ * 7919) >>> 0);

      // ── 场景和画面模块（建的顺序 = 拆的逆序）。
      const environment = createEnvironment(world);
      yield () => environment.dispose();
      const materials = createMaterials(assets);
      yield () => materials.dispose();
      const field = createHeightField();
      const terrain = createTerrain(world, assets, materials.ground, field);
      yield () => terrain.dispose();
      const landmark = createLandmark(world, assets, materials, field);
      yield () => landmark.dispose();
      let scenery: SceneryView = createScenery(world, assets, materials.scenery, field, driver.state.map.obstacles);
      yield () => scenery.dispose();
      const actors = new ActorView(world, assets, materials, field);
      yield () => actors.dispose();
      const monsters = new MonsterView(world, assets, materials, field);
      yield () => monsters.dispose();
      const auras = new PowerAuraView(world, assets, materials);
      yield () => auras.dispose();
      const loot = new LootView(world, assets, materials, field);
      yield () => loot.dispose();
      const circle = new CircleView(world, assets, materials);
      yield () => circle.dispose();
      const fx = new FxView(world, assets, materials, field);
      yield () => fx.dispose();
      // 刀光的方向和“跟着人走”的特效要知道角色在画面上的位置。
      fx.setAnchors(actors.fighters);

      const rig = createCameraRig();
      const latch = createLatch();
      /** “朝指针走”的目的地（按住 / 点一下左键设定）。 */
      const goal = createMoveGoal();
      /** 数自己打了每只怪几下（HUD 的“一刀秒”）。 */
      const hits = new HitCounter();
      let wheel = 0;
      let lastHud = -Infinity;
      /** 比赛结束那一刻的画面时间（秒）；没结束为 -1。结束后动作靠它接着播。 */
      let finishedAt = -1;
      /** 这一帧镜头的位置和视角：投影头顶标签、把指针换算成地面上的点都用它。 */
      let pose: CameraPose = { eye: [...rig.eye], look: [...rig.look], fovY: CAMERA_FOV, aspect: 16 / 9 };
      let project: Projector = createProjector(pose);
      /** 这一帧画面里的地面离镜头焦点最远多少米（随镜头距离和画面宽高比变）：怪物更新和头顶标签的范围。 */
      let viewRange = visibleGroundRadius(rig.distance, pose.aspect);

      const post = (message: unknown) => {
        if (port !== undefined && !disposed) port.postMessage(message);
      };

      /** 新的一局开始后，让画面跟上：重建摆设、复位角色和镜头。 */
      const enterMatch = (rebuildScenery: boolean) => {
        const state = driver.state;
        if (rebuildScenery) {
          scenery.dispose();
          scenery = createScenery(world, assets, materials.scenery, field, state.map.obstacles);
        }
        actors.beginMatch(state);
        monsters.beginMatch(state);
        loot.reset();
        fx.reset();
        hits.reset();
        clearMoveGoal(goal);
        rig.targetId = 0;
        resetCamera(rig);
        lastHud = -Infinity;
        finishedAt = -1;
      };
      enterMatch(false);

      // ── 前端 → 引擎的命令：先排队，到固定步里再执行。
      const pending: HudCommand[] = [];
      if (port !== undefined) {
        const onMessage = (event: MessageEvent) => {
          if (isHudCommand(event.data)) pending.push(event.data);
        };
        port.addEventListener('message', onMessage);
        port.start();
        yield () => port.removeEventListener('message', onMessage);
      }

      // 指针永远自由：引擎默认“点一下画面就锁定鼠标”（给鼠标转镜头的游戏用），这里一次性关掉。
      // 固定俯视镜头不需要转，HUD 上的按钮（再来一局等）随时能点。
      host.setPointerLockAllowed?.(false);

      const keyboard = (): KeyReader | undefined =>
        world.hasResource(INPUT_SNAPSHOT_RESOURCE_KEY) ? world.getResource<InputSnapshot>(INPUT_SNAPSHOT_RESOURCE_KEY).keyboard : undefined;

      // 1) 每个画面帧：读输入。技能键是“按一下”，先记着，等下一个固定步取走。
      const inputSystem = defineSystem({
        name: 'royale-input',
        after: [InputFrameStartScan],
        before: [FixedUpdate],
        queries: [],
        fn: () => {
          if (!world.hasResource(INPUT_SNAPSHOT_RESOURCE_KEY)) return;
          const input = world.getResource<InputSnapshot>(INPUT_SNAPSHOT_RESOURCE_KEY);
          latchKeys(input.keyboard, latch);
          const mouse = input.mouse as InputSnapshot['mouse'] | undefined;
          if (mouse === undefined) return;
          wheel += mouse.wheelDelta;
          // 按住左键：把指针位置（画布像素）换成屏幕比例，再沿视线打到主角脚下那个高度的平面上。
          const position = mouse.position;
          if (typeof mouse.button !== 'function' || !mouse.button(0) || position === undefined) return;
          const self = driver.state.fighters[0];
          if (self === undefined || !self.alive || driver.autopilot || driver.state.phase !== 'running') return;
          const size = host.drawingBufferSize?.();
          if (size === undefined || size.width <= 0 || size.height <= 0) return;
          const hit = screenToGround(pose, position.x / size.width, position.y / size.height, actors.fighters[0]?.y ?? 0);
          if (hit === null) return;
          setMoveGoal(goal, hit.x, hit.z);
        },
      });
      world.addSystem(Update, inputSystem).unwrap();
      yield () => world.removeSystem(Update, inputSystem).unwrap();

      // 2) 每个固定步：命令 → 模拟 → 事件。
      const onSimEvent = (event: SimEvent) => {
        const now = world.getResource(Time).elapsed;
        actors.onEvent(event, now);
        monsters.onEvent(event, now);
        fx.onEvent(event, now, driver.state);
        hits.record(event);
        if (port === undefined) return;
        const message = toHudEvent(event, driver.state, driver.matchId, project, field.sample, (id) => hits.take(id));
        if (message !== null) post(message);
        // 怪物会原地复活并沿用同一个 id：不管是谁杀的，死了就清掉计数，免得复活后“几刀”多算。
        if (event.type === 'monster-death') hits.take(event.monsterId);
      };
      const simSystem = defineSystem({
        name: 'royale-sim',
        queries: [],
        fn: () => {
          let restarted = false;
          for (const command of pending.splice(0)) restarted = driver.applyCommand(command) || restarted;
          if (latch.restart) {
            latch.restart = false;
            if (driver.canRestart()) {
              driver.restart();
              restarted = true;
            }
          }
          if (restarted) enterMatch(true);
          const self = driver.state.fighters[0];
          driver.step(takeFighterInput(keyboard(), latch, goal, self?.x ?? 0, self?.z ?? 0), {
            beforeStep: (state) => {
              actors.captureBeforeStep(state);
              monsters.captureBeforeStep(state);
            },
            onEvent: onSimEvent,
          });
        },
      });
      world.addSystem(FixedUpdate, simSystem).unwrap();
      yield () => world.removeSystem(FixedUpdate, simSystem).unwrap();

      // 3) 每个画面帧：按模拟状态摆画面，更新镜头。
      const viewSystem = defineSystem({
        name: 'royale-view',
        after: [FixedUpdate, inputSystem],
        before: [PropagateTransforms],
        queries: [],
        fn: () => {
          const time = world.getResource(Time);
          const fixed = world.getResource(FixedTime);
          const state = driver.state;
          // 比赛结束后模拟不再走：位置用最后一步的，动作时间改由画面时钟接着往前走。
          const running = state.phase === 'running';
          const alpha = running ? Math.min(1, Math.max(0, fixed.overstep / fixed.delta)) : 1;
          if (running) finishedAt = -1;
          else if (finishedAt < 0) finishedAt = time.elapsed;
          const afterEnd = running ? 0 : time.elapsed - finishedAt;
          rig.targetId = chooseCameraTarget(state, rig.targetId);
          const focus = state.fighters[rig.targetId] ?? state.fighters[0]!;
          const size = host.drawingBufferSize?.();
          const aspect = size !== undefined && size.height > 0 ? size.width / size.height : 16 / 9;
          // 用滚轮想要的距离和当前距离里较大的那个：拉远的过程中不会有怪在画面边上晚一拍才出现。
          viewRange = visibleGroundRadius(Math.max(rig.distance, rig.distanceGoal), aspect);
          actors.update(state, alpha, time.delta, time.elapsed, afterEnd);
          monsters.update(state, alpha, time.delta, time.elapsed, focus.x, focus.z, afterEnd, viewRange);
          auras.update(state, actors.fighters, time.elapsed);
          loot.update(state.loot, focus.x, focus.z, time.elapsed);
          circle.update(state.circle, time.elapsed);
          fx.update(time.elapsed);
          landmark.update(time.elapsed);
          const target = actors.fighters[rig.targetId] ?? actors.fighters[0]!;
          stepCamera(rig, target.x, target.y, target.z, time.delta, wheel);
          wheel = 0;
          setTransformLookAt(world, environment.camera, rig.eye, rig.look).unwrap();
          pose = { eye: [rig.eye[0], rig.eye[1], rig.eye[2]], look: [rig.look[0], rig.look[1], rig.look[2]], fovY: CAMERA_FOV, aspect };
          project = createProjector(pose);
        },
      });
      world.addSystem(Update, viewSystem).unwrap();
      yield () => world.removeSystem(Update, viewSystem).unwrap();

      // 4) 约每秒 15 次：整包 HUD 状态。
      const hudSystem = defineSystem({
        name: 'royale-hud',
        after: [viewSystem],
        queries: [],
        fn: () => {
          if (port === undefined) return;
          const elapsed = world.getResource(Time).elapsed;
          if (elapsed - lastHud < HUD_INTERVAL) return;
          lastHud = elapsed;
          const state = driver.state;
          post(buildHudState(state, driver.matchId, CAMERA_YAW_SIM, buildLabels(state, { fighters: actors.fighters, monsters: monsters.monsters }, project, rig.targetId, viewRange)));
        },
      });
      world.addSystem(Update, hudSystem).unwrap();
      yield () => world.removeSystem(Update, hudSystem).unwrap();

      // 给测试和 `project play` 读的状态摘要。
      const unregister = host.gameProjection?.registerRead({
        id: 'royale.match',
        title: '对局状态',
        description: '当前这一局的摘要：步数、阶段、存活人数、自己的血量 / 战力 / 位置、圈的半径、镜头跟着谁和镜头距离、是否允许锁定鼠标（固定为否）、是否正在朝指针走、比赛结束后过了几秒、怪物总数和这一帧更新了几只，以及画面实体和材质的数量。',
        read: () => {
          const state = driver.state;
          const self = state.fighters[0]!;
          let alive = 0;
          for (const f of state.fighters) if (f.alive) alive += 1;
          return {
            matchId: driver.matchId,
            seed: state.seed,
            tick: state.tick,
            phase: state.phase,
            alive,
            winnerId: state.winnerId,
            autopilot: driver.autopilot,
            timescale: driver.timescale,
            self: { alive: self.alive, hp: self.hp, maxHp: self.stats.maxHp, power: self.power, x: self.x, z: self.z, rank: self.rank },
            circleRadius: state.circle.radius,
            cameraTarget: rig.targetId,
            cameraYaw: CAMERA_YAW_SIM,
            cameraDistance: rig.distance,
            cameraEye: [rig.eye[0], rig.eye[1], rig.eye[2]],
            cameraLook: [rig.look[0], rig.look[1], rig.look[2]],
            pointerLockAllowed: false,
            moveGoal: goal.active ? { x: goal.x, z: goal.z } : null,
            selfAuraTier: auras.tierOf(0),
            monsters: state.monsters.length,
            monsterWrites: monsters.lastWrites,
            viewRange,
            fxEmitted: { ...fx.emitted },
            secondsSinceFinish: finishedAt < 0 ? 0 : world.getResource(Time).elapsed - finishedAt,
            meshEntities:
              terrain.entities.length + scenery.entities.length + landmark.entities.length + actors.meshEntityCount +
              monsters.meshEntityCount + auras.meshEntityCount + loot.meshEntityCount + circle.meshEntityCount + fx.meshEntityCount,
            materials: materials.count,
          };
        },
      });
      if (unregister !== undefined) yield unregister;
    }, 'tiangong-royale/game');
  },
};

export default definePack({
  schemaVersion: '2.0.0',
  // 必须写：否则构建会悄悄丢掉 kind:'plugin' 的输出，游戏根本不会运行。
  plugins: true,
  packageId: definePackageId('019fb7ce-5a00-7000-8000-000000000000'),
  build: () =>
    ok({
      'plugin/engine': { kind: 'plugin', module: { specifier: './royale.pack.ts', export: 'royale' } },
    }),
});

/**
 * 烬冠之争的引擎侧根插件（forge.json#roots.engine 指向它的 plugin/engine 输出）。
 * 它只做“接线”：建场景和各个画面模块，注册 4 个系统，把模拟（assets/sim）和画面、输入、HUD 连起来。
 *
 *   画面帧 Update ：读键盘鼠标（技能键、F / 1 / 2 先记下来；按住左键 = 朝指针指的地面走；滚轮缩放）
 *   固定步 FixedUpdate（每秒 60 次）：处理 HUD 命令 → 把输入交给模拟走一步（加速时走多步）→ 事件分发给特效和 HUD
 *                                    → 自己的对比窗口 / 阶位这一步变了，就立刻补发一包 HUD 状态（窗口要跟手）
 *   画面帧 Update ：按模拟状态摆角色 / 散件 / 遗物 / 状态标记 / 凋零风暴 / 特效，更新镜头
 *   画面帧 Update ：约每秒 15 次把 HUD 状态发给前端
 *
 * 第 3 轮（手动搜刮）：没有自动拾取。F / 1 / 2 和 HUD 上的点击都变成自己（单机是 0 号玩家，联机时是几号见 self-id.ts）的输入交给模拟（见 match-driver.ts），
 * 这里不判断“能不能捡、换不换”——只负责把输入送进去、把结果画出来。
 *
 * 职业（config.classes = true）：加载完先停在选职业界面，画面照常画、模拟不走；HUD 发来 select-class 才开打（见 match-driver.ts）。
 *
 * 局域网对战（HUD 发来 net-join 以后；docs/lan-versus.md）：规则在服务器上算，固定步改成
 *   处理 HUD 命令 → driver.syncNet()（连接和会话看一眼表；复制品换了 / 没了就让画面重新进场）→ 读输入 → driver.step()（发操作、打服务器发来的几步）
 * 后面的事件分发、摆画面、发 HUD 状态和单机是同一套代码，只是读的状态换成了复制品。镜头跟谁由服务器说了算，每一包 HUD 状态都带房间（net）。
 * 单机的调试入口（按 R 重开、展台、风景、定种子、量数用的暂停、加速、AI 代打）在对战里都不生效。
 *
 * 镜头是暗黑式的固定俯视（royale-camera.ts）：不锁鼠标、不转镜头，指针永远自由，HUD 按钮随时能点。
 * 规则一条都不在这里：全部在 assets/sim，数值在 assets/sim/config.ts。
 */
import { AnimationPlayback } from '@forgeax/engine/animation';
import type {} from '@forgeax/engine/app';
import { defineSystem, FixedTime, FixedUpdate, Time, Update } from '@forgeax/engine/ecs';
import { INPUT_SNAPSHOT_RESOURCE_KEY, InputFrameStartScan, type InputSnapshot } from '@forgeax/engine/input';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { PropagateTransforms, setTransformLookAt } from '@forgeax/engine/scene';
import { ok } from '@forgeax/engine/types';
import type { ImpactMessage } from '../shared/impact-message.ts';
import { isMinimapTerrainRequest } from '../shared/minimap-terrain-message.ts';
import { netTokenMessage } from '../shared/net-token-message.ts';
import { isGroundDetailMessage } from '../shared/ground-detail-message.ts';
import { isHudCommand, type HudCommand } from '../shared/royale-protocol.ts';
import { isLightLabMessage, type LightLabMessage } from '../shared/light-lab-message.ts';
import { isProbeRequest, type ProbeReport, type ProbeRequest } from '../shared/probe-message.ts';
import { isShowcaseMessage } from '../shared/showcase-message.ts';
import { isTerrainTourMessage } from '../shared/terrain-tour-message.ts';
import { TICKS_PER_SECOND } from '../sim/config.ts';
import { bossMonster, isCastBusy, lootReach, worldRing } from '../sim/index.ts';
import type { SimEvent } from '../sim/types.ts';
import { ActorView } from './actor-view.ts';
import { BagView } from './bag-view.ts';
import { buildCrossingsKit } from './bridge-kit.ts';
import { createBudgetWatch } from './budget-watch.ts';
import { CircleView } from './circle-view.ts';
import { ClassView } from './class-view.ts';
import { createCloudSea } from './cloud-sea.ts';
import { createCloudShadow } from './cloud-shadow.ts';
import { buildEmberScarKit } from './ember-scar.ts';
import { createEnvProps } from './env-props.ts';
import { createEnvironment } from './environment.ts';
import { DragonFire } from './dragon-fire.ts';
import { FxView } from './fx.ts';
import { GlowLights } from './glow-lights.ts';
import { createGroundDetail } from './ground-material-view.ts';
import { groundWeights } from './ground-weights.ts';
import { HitCounter } from './hit-counter.ts';
import { bossChangeEvent, bossKillEvent, buildHudState, buildLabels, selfLootEvent, toHudEvent } from './hud-bridge.ts';
import { selfClassEvent } from './hud-class.ts';
import { buildLootLabels } from './hud-loot.ts';
import { BreathStart, CameraPunch, IMPACT, Impacts, nearness, ScreenPulse } from './impact.ts';
import { createLandmark } from './landmark.ts';
import { buildLedgeKit } from './ledge-kit.ts';
import { LootHighlight, type ReachMark } from './loot-highlight.ts';
import { LootView, NO_LOOT_FOCUS, type LootFocus } from './loot-view.ts';
import { createMaterials } from './materials.ts';
import { acquireModelRegistry } from './model-registry.ts';
import { MatchDriver } from './match-driver.ts';
import type { NetEnv } from './net-client.ts';
import { minimapTerrainMessage } from './minimap-terrain.ts';
import { MonsterView } from './monster-view.ts';
import { clearLatch, clearMoveGoal, createLatch, createMoveGoal, keyWait, latchKeys, setMoveGoal, takeFighterInput, type KeyReader } from './player-input.ts';
import { collectAssistTargets, type AssistTarget } from './move-assist.ts';
import { createMoveControl, resetMoveControl } from './move-feel.ts';
import { PowerAuraView } from './power-aura.ts';
import { buildProbeItems } from './probe-report.ts';
import { CAMERA_FOV, CAMERA_YAW_SIM, type CameraShake, chooseCameraTarget, createCameraRig, framedView, JUMP_DISTANCE, MAX_DISTANCE, MIN_DISTANCE, resetCamera, shakeOffset, startShake, stepCamera, visibleGroundRadius } from './royale-camera.ts';
import { COVER_LOOK_NAMES, COVER_STAGE, DRAGON_STAGE, MOTION_STAGE, Showcase, showcaseDistance, type CoverLook } from './showcase.ts';
import { createProjector, screenToGround, type CameraPose, type Projector } from './screen-projection.ts';
import { selfId } from './self-id.ts';
import { bodyScale } from './self-look.ts';
import { StatusView } from './status-view.ts';
import { spawnStaticKit } from './static-kit.ts';
import { createTerrain } from './terrain-mesh.ts';
import { TerrainTour } from './terrain-tour.ts';
import { ThroneMood } from './throne-mood.ts';
import { TreeFade } from './tree-fade.ts';
import { createWaterView } from './water-view.ts';
import { WORLD_STYLE } from './world-decor.ts';
import { createWorldField } from './world-field.ts';
import { worldGroundColor } from './world-ground.ts';

/** HUD 状态的发送间隔（秒）：约每秒 15 次。 */
const HUD_INTERVAL = 1 / 15;
/**
 * 两条硬预算：全场带网格的实体、材质（含美术模型占的）。这是帧率的保险，不要为了“装得下”去调大。
 * 怪物不按总数占实体：每档一个身体池（monster-view.ts 的 MONSTER_BODY_POOL，五档普通怪），所以怪物数量翻倍也不影响这里。
 * 首领换代也不多占：还是那 3 个实体换网格，出场特效借用 fx.ts 现成的池子。
 *
 * 材质 2026-12-25 从 60 提到 93（制作人 2026-12-24 放宽过：美术资产上限可以突破，底线是最挤的混战不低于 50 帧）。多出来的 33 个，32 个是四个职业的装束、1 个是职业技能的特效总图：
 * 每个职业自带金属、镶边 2 个，共 8 个；会发光的镶边原来全场共用一种材质，最多 6 个，现在每个职业各有一种，8 个人每个职业 2 个时最多 30 个，多 24 个。
 * 那一刻实测 83 个（class-dress-session.test.ts；2026-12-28 雾影的斗篷换成自己的布，多 1 个），剩下 10 个留给散件和遗物——它们全到货要 11 个，到时候再定是调上限还是省一个。人还是那 8 个、每人画的块数差不多，真机上改前改后交替量过，王座全套平均 52.1 → 52.5 帧，没有变慢（见 assets/models/README.md 第 6 节）。
 * 带网格的实体没动：每人只带自己职业的那几件，最坏 832。
 */
export const MESH_ENTITY_BUDGET = 900;
export const MATERIAL_BUDGET = 93;

export interface RoyaleConfig {
  /** true = 开职业系统：先停在选职业界面，选完才开打（正式运行由本文件末尾的 definePack 传 true）；不给 = 没有职业，加载完就开打（多数测试）。 */
  readonly classes?: boolean;
  /** 固定第一局的种子（测试用）；不给就用当前时间。 */
  readonly seed?: number;
  /** 只给测试用：把对局驱动交出去，测试可以直接往这一局的模拟状态里摆掉落物（正式运行不传）。 */
  readonly debugDriver?: (driver: MatchDriver) => void;
  /** 只给测试用：局域网对战的连接要用的假 WebSocket / 假地址 / 假表（正式运行不传，用引擎线程里真的那些；没进对战时用不到）。 */
  readonly net?: NetEnv;
}

export const royale: Plugin.Object<RoyaleConfig | undefined> = {
  name: 'tiangong-royale/game',
  inject: ['world', 'gameHost', 'assets'],
  apply(ctx, config) {
    const host = ctx.gameHost;
    if (host === undefined) throw new Error('烬冠之争需要 GameHost');
    const assets = ctx.assets;
    if (assets === undefined) throw new Error('烬冠之争需要资产注册表');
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
      /** 比光影效果时固定的种子（?seed=N）；null = 照常。 */
      let fixedSeed: number | null = null;
      const driver = new MatchDriver(() => fixedSeed ?? (baseSeed + seedCounter++ * 7919) >>> 0, undefined, config?.classes, config?.net);
      config?.debugDriver?.(driver);
      // 局域网对战的连接跟着插件一起关（单机没有连接，这一行什么都不做）。
      yield () => driver.dispose();

      // ── 场景和画面模块（建的顺序 = 拆的逆序）。
      const environment = createEnvironment(world, assets);
      yield () => environment.dispose();
      const materials = createMaterials(assets);
      yield () => materials.dispose();
      // 世界地形：有高低、有河有湖。field = 人踩的那一层（桥上是桥面），field.ground = 露着的地面，field.cover = 从天上看的那一层（水面盖住河床）。
      const field = createWorldField();
      // 顶点上顺带写着“这里是什么地表”（草 / 土 / 碎石 / 岩面各几成、有多湿）：地面细节材质照它叠细节，旧材质不读它。
      const terrain = createTerrain(world, assets, materials.ground, field, worldGroundColor, groundWeights);
      yield () => terrain.dispose();
      // 桥、浅滩和岩坎拼成一张网格，只占 1 个实体。
      const crossings = spawnStaticKit(world, assets, materials.scenery, buildLedgeKit(buildCrossingsKit()));
      yield () => crossings.dispose();
      const embers = spawnStaticKit(world, assets, materials.glow, buildEmberScarKit(field.ground), true);
      yield () => embers.dispose();
      const water = createWaterView(world, assets, materials.glowSoft, field);
      yield () => water.dispose();
      const landmark = createLandmark(world, assets, materials, field);
      yield () => landmark.dispose();
      // 地面细节：材质从资源包加载，好了就把地形和王庭的石板地换过去、旧的地面材质还掉（总数不变）；加载不出来就什么都不换（见 ground-material-view.ts）。
      const groundDetail = createGroundDetail(assets, {
        paint: materials.paint,
        apply: (material) => {
          terrain.setMaterial(material);
          landmark.setFloorMaterial(material);
        },
        retire: () => materials.retireGround(),
        revive: () => materials.reviveGround(),
      });
      yield () => groundDetail.dispose();
      const clouds = createCloudSea(world, assets, materials.scenery);
      yield () => clouds.dispose();
      // 场景摆设的总管：障碍、地面装饰和地标的立体构件。环境套件（env.*）到货的部分用美术模型画，其余用代码拼的占位（见 env-props.ts）。
      const props = createEnvProps(world, assets, materials.scenery, field.ground, driver.state.map.obstacles, landmark, WORLD_STYLE);
      yield () => props.dispose();
      /** 树挡住人时变半透明：这一帧要露出来的是谁（见 tree-fade.ts）。 */
      const treeFade = new TreeFade(props);
      const actors = new ActorView(world, assets, materials, field);
      yield () => actors.dispose();
      const monsters = new MonsterView(world, assets, materials, field);
      yield () => monsters.dispose();
      const auras = new PowerAuraView(world, assets, materials, field);
      yield () => auras.dispose();
      const loot = new LootView(world, assets, materials, field);
      yield () => loot.dispose();
      const bags = new BagView(world, assets, materials, field);
      yield () => bags.dispose();
      const highlight = new LootHighlight(world, assets, materials, field);
      yield () => highlight.dispose();
      const status = new StatusView(world, assets, materials);
      yield () => status.dispose();
      const circle = new CircleView(world, assets, materials, field.cover);
      yield () => circle.dispose();
      const fx = new FxView(world, assets, materials, field);
      yield () => fx.dispose();
      // 职业的预警、技能特效和背饰（见 class-view.ts）。
      const classView = new ClassView(world, assets, materials, field);
      yield () => classView.dispose();
      // 古龙喷的火：1 个实体，借公共的半透明发光材质（见 dragon-fire.ts）。
      const fire = new DragonFire(world, assets, materials.glowSoft);
      yield () => fire.dispose();
      // 光照气氛：飘过地面的云影、发光体打出来的小光源（都不带网格，不占网格和材质的预算）。
      const cloudShadow = createCloudShadow(world, assets);
      yield () => cloudShadow.dispose();
      const glowLights = new GlowLights(world, field);
      yield () => glowLights.dispose();
      // 王座山顶的光影：热雾、光束、火星、裂纹光晕（见 throne-mood.ts）。
      const throneMood = new ThroneMood(world, assets, materials.glowAdd, field, environment.sun);
      yield () => throneMood.dispose();
      // 模型登记处（和各画面模块共用同一个）：只为了把美术模型占的实体和材质算进预算。
      const models = acquireModelRegistry(world, assets);
      yield () => models.release();
      /** 全部材质：公共的 + 美术模型的（自带的和染色的）+ 树木淡化的（每个带树的套件 1 个）+ 水面和职业特效的（各 1 个）+ 地面细节的（换上以后 1 个，同时公共的少 1 个）。 */
      const materialCount = () => materials.count + models.registry.materialCount + props.materialCount + water.materialCount + classView.materialCount + groundDetail.materialCount;
      const budget = () => ({
        meshEntities:
          terrain.entities.length + crossings.entities.length + embers.entities.length + water.entities.length + props.meshEntityCount + landmark.entities.length + clouds.entities.length + actors.meshEntityCount +
          monsters.meshEntityCount + auras.meshEntityCount + loot.meshEntityCount + bags.meshEntityCount + highlight.meshEntityCount +
          status.meshEntityCount + circle.meshEntityCount + fx.meshEntityCount + classView.meshEntityCount + fire.meshEntityCount + throneMood.meshEntityCount + models.registry.meshEntityCount,
        materials: materialCount(),
      });
      const budgetWatch = createBudgetWatch({ meshEntities: MESH_ENTITY_BUDGET, materials: MATERIAL_BUDGET });
      // 刀光的方向和“跟着人走”的特效要知道角色在画面上的位置。
      fx.setAnchors(actors.fighters);

      const rig = createCameraRig();
      /** 打击感（见 impact.ts）：镜头抖动、推近、曝光瞬亮，和谁的动作“顿”一下。 */
      const shake: CameraShake = { at: -9, seconds: 1, size: 0 };
      const punch = new CameraPunch();
      const pulse = new ScreenPulse();
      const breathStart = new BreathStart();
      const elapsedNow = () => world.getResource(Time).elapsed;
      const impacts = new Impacts({
        hold: (kind, id, seconds, delay) => (kind === 'fighter' ? actors : monsters).hold(id, elapsedNow(), seconds, delay),
        shake: (size, seconds) => startShake(shake, elapsedNow(), size, seconds, 0),
        punch: () => punch.trigger(elapsedNow()),
        pulse: (size, seconds) => pulse.trigger(elapsedNow(), size, seconds),
      });
      /** 展台调试模式（?showcase=N，默认关）：见 showcase.ts。 */
      const showcase = new Showcase();
      /** 还没摆出来的那一次（第几档、第几个站位）；null = 没有。 */
      let showcaseWanted: { readonly stage: number; readonly spot: number } | null = null;
      /** 看风景调试模式（?tour=K，默认关）：见 terrain-tour.ts。 */
      const tour = new TerrainTour();
      let tourWanted = -1;
      /** 比光影效果的调试消息（?seed=N&light=…）；null = 没有。 */
      let labWanted: LightLabMessage | null = null;
      /**
       * 量画面的调试模式（?probe=1，默认关，见 shared/probe-message.ts）：开了以后每帧把画面里的对象在屏幕的哪里报给 HUD；
       * probeDistance 不是 null 时镜头固定在那么多米（滚轮和展台各档自己的距离都不算数）。只读状态、只动镜头距离，不碰规则。
       * probeHold = 量数工具截图的那一下让对局停住：这几个固定步不走规则、不摆展台，位置全停在上一步（动作和特效照常播），松开接着走。
       */
      let probeWanted: ProbeRequest | null = null;
      let probeOn = false;
      let probeDistance: number | null = null;
      let probeFrame = 0;
      let probeHold = false;
      /** 展台第 10 档上一帧用的是哪种画法（换的时候在控制台留一行，截图才知道拍到的是哪一种）。 */
      let coverLook: CoverLook = 'on';
      const latch = createLatch();
      /** “朝指针走”的目的地（按住 / 点一下左键设定）。 */
      const goal = createMoveGoal();
      /** 键盘移动的手感（档位跟着对局驱动走，见 move-feel.ts）和这一步可以对准的东西（每步重填，不新建数组）。 */
      const moveControl = createMoveControl(driver.moveFeel);
      const assistTargets: AssistTarget[] = [];
      /** 这一帧鼠标左键是不是按着（不管指针在哪）。 */
      let mouseDown = false;
      /**
       * 按着左键走过去、不松手就按了 F 开窗：这一次“按住”不再算移动，直到松开左键（或窗口没了）。
       * 不这样的话，下一帧还按着的左键会重新设目的地，模拟层把它当成新的移动输入，窗口一闪就关。
       */
      let holdBlocked = false;
      /** 选职业时按下的左键（点卡片的那一下）还没松开：开打以后也不算“朝指针走”，直到松开。 */
      let cardPress = false;
      /** 数自己打了每只怪几下（HUD 的“一刀秒”）。 */
      const hits = new HitCounter();
      let wheel = 0;
      let lastHud = -Infinity;
      /** 这个固定步里自己的对比窗口 / 阶位变了：步子走完立刻补发一包 HUD 状态。 */
      let hudDirty = false;
      /** 上一个固定步结束时，对比窗口是不是已经过了防误触时间（按钮可点）。 */
      let lootReady = false;
      /** 这一帧“按 F 会先处理的那一件”（或窗口里正在看的那一件）：散件 / 遗物的高亮和地面提示圈用。 */
      let lootFocus: LootFocus = NO_LOOT_FOCUS;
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
        if (rebuildScenery) props.beginMatch(state.map.obstacles);
        showcase.reset();
        tour.reset();
        treeFade.reset();
        actors.beginMatch(state);
        monsters.beginMatch(state);
        loot.reset();
        bags.reset();
        highlight.reset();
        status.reset();
        lootFocus = NO_LOOT_FOCUS;
        hudDirty = false;
        lootReady = false;
        fx.reset();
        classView.beginMatch(state);
        glowLights.reset();
        impacts.reset();
        punch.reset();
        pulse.reset();
        shake.at = -9;
        hits.reset();
        clearMoveGoal(goal);
        // 上一局留着没用掉的空格 / Q 不带进新的一局。
        clearLatch(latch);
        resetMoveControl(moveControl);
        holdBlocked = false;
        // “自己”是几号只在两局之间换（self-id.ts）：镜头从这里起跟新的自己；按身份建的模型和背饰下一帧自己重建。
        rig.targetId = selfId();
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
          else if (isShowcaseMessage(event.data)) showcaseWanted = { stage: event.data.stage, spot: event.data.spot ?? 0 };
          else if (isTerrainTourMessage(event.data)) tourWanted = event.data.spot;
          else if (isProbeRequest(event.data)) probeWanted = event.data;
          else if (isGroundDetailMessage(event.data)) {
            groundDetail.setOld(event.data.old === true);
            groundDetail.setStrength(event.data.strength);
          }
          else if (isLightLabMessage(event.data)) labWanted = event.data;
          else if (isMinimapTerrainRequest(event.data)) post(minimapTerrainMessage());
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
          latchKeys(input.keyboard, latch, moveControl);
          const mouse = input.mouse as InputSnapshot['mouse'] | undefined;
          if (mouse === undefined) return;
          wheel += mouse.wheelDelta;
          // 按住左键：把指针位置（画布像素）换成屏幕比例，再沿视线打到主角脚下那个高度的平面上。
          const position = mouse.position;
          mouseDown = typeof mouse.button === 'function' && mouse.button(0);
          if (!mouseDown) holdBlocked = cardPress = false;
          else if (driver.selecting) cardPress = true;
          if (!mouseDown || cardPress || position === undefined) return;
          const self = driver.state.fighters[selfId()];
          if (self === undefined || !self.alive || driver.autopilot || driver.state.phase !== 'running') return;
          // 开窗时就按着的这一次“按住”不算移动：松开再点才是走开（关窗）。窗口已经没了（处理完 / 没开成）就照常走。
          // 局域网对战里窗口要晚几步才在自己这边显出来：F 发出去、结果还没回来的那几步也照“窗口开着”办（单机永远是 false）。
          if (holdBlocked) {
            if (self.looting !== null || driver.netPressPending('interact')) return;
            holdBlocked = false;
          }
          // 指针停在 HUD 能点的区域上（对比窗口的按钮等）：这一下是点界面，不是“朝指针走”。
          if (driver.uiPointerOver) return;
          const size = host.drawingBufferSize?.();
          if (size === undefined || size.width <= 0 || size.height <= 0) return;
          const hit = screenToGround(pose, position.x / size.width, position.y / size.height, actors.fighters[selfId()]?.y ?? 0);
          if (hit === null) return;
          setMoveGoal(goal, hit.x, hit.z);
        },
      });
      world.addSystem(Update, inputSystem).unwrap();
      yield () => world.removeSystem(Update, inputSystem).unwrap();

      /** 发一整包 HUD 状态（投影用上一帧镜头的；标签位置差一帧看不出来）。 */
      const postHud = () => {
        if (port === undefined) return;
        lastHud = world.getResource(Time).elapsed;
        const state = driver.state;
        post(
          buildHudState(
            state, driver.matchId, CAMERA_YAW_SIM,
            buildLabels(state, { fighters: actors.fighters, monsters: monsters.monsters }, project, rig.targetId, viewRange),
            (reach) => buildLootLabels(state, reach, project, field.sample),
            driver.classSelect,
            driver.hudNet,
          ),
        );
      };

      // 2) 每个固定步：命令 → 模拟 → 事件。
      const onSimEvent = (event: SimEvent) => {
        const now = world.getResource(Time).elapsed;
        actors.onEvent(event, now);
        monsters.onEvent(event, now);
        fx.onEvent(event, now, driver.state);
        classView.onEvent(event, now, driver.state);
        glowLights.onEvent(event, now);
        // 时间加速（调试 / 代打）时事件太密，画面会一直抖、动作一直停，不放。
        if (driver.timescale === 1) impacts.onEvent(event, now, driver.state);
        hits.record(event);
        // 首领死了 / 新一代出现了：HudState.boss 变了，也马上补发一包；自己的前摇、大招和流派等级变了同理。
        if (selfLootEvent(event) || bossChangeEvent(event) || selfClassEvent(event)) hudDirty = true;
        if (port === undefined) return;
        const message = toHudEvent(event, driver.state, driver.matchId, project, field.sample, (id) => hits.take(id));
        if (message !== null) post(message);
        // 首领被打死：不管谁杀的，再多发一条全场播报（自己杀的那条 monster-kill 照发，连杀计数要用）。
        const bossKill = bossKillEvent(event, driver.state, driver.matchId);
        if (bossKill !== null) post(bossKill);
        // 怪物会原地复活并沿用同一个 id：不管是谁杀的，死了就清掉计数，免得复活后“几刀”多算。
        if (event.type === 'monster-death') hits.take(event.monsterId);
      };
      /**
       * 局域网对战里落后太多、一口气追上时（切走窗口几秒再回来 / 网络卡了半秒以上），中间那些步的播报类事件：
       * 特效、震屏、闪白、飘字都不放（不然几秒钟的动静挤在一帧里），只把该让玩家知道的那一行字交给 HUD。单机不会走到这里。
       */
      const onMissedEvent = (event: SimEvent) => {
        hudDirty = true;
        if (event.type === 'monster-death') hits.take(event.monsterId);
        if (port === undefined) return;
        const message = toHudEvent(event, driver.state, driver.matchId, project, field.sample, (id) => hits.take(id));
        if (message !== null) post(message);
        const bossKill = bossKillEvent(event, driver.state, driver.matchId);
        if (bossKill !== null) post(bossKill);
      };
      /** 已经交给 HUD 的口令（局域网对战；见 shared/net-token-message.ts）。 */
      let tokenPosted = '';
      const simSystem = defineSystem({
        name: 'royale-sim',
        queries: [],
        fn: () => {
          let restarted = false;
          const seedBefore = driver.state.seed;
          if (driver.selecting) {
            // 选职业时按的键全部作废（连同确认用的那一下），不然选完第一步人就冲出去了。
            clearLatch(latch);
            // 展台和看风景（调试）要世界在走：不等人选，随便分一个。对战里没有这两样。
            if ((showcaseWanted !== null || tourWanted >= 0) && !driver.networked) pending.push({ type: 'br-command', kind: 'select-class', classId: 'auto' });
          }
          for (const command of pending.splice(0)) restarted = driver.applyCommand(command) || restarted;
          if (driver.networked) {
            // 局域网对战：按 R 重开、展台、风景、量数用的暂停都不生效（这些会改对局状态或者让时间停下，对战里状态是服务器的）。
            latch.restart = false;
            showcaseWanted = null;
            tourWanted = -1;
            probeHold = false;
          }
          if (latch.restart) {
            latch.restart = false;
            if (driver.canRestart()) {
              driver.restart();
              restarted = true;
            }
          }
          if (labWanted !== null) {
            throneMood.setParts(labWanted.parts);
            environment.setMood(throneMood.has('mood'));
            // 定种子重开只在单机里有：对战里地图是服务器定的，只换光影的开关。
            if (labWanted.seed !== null && !driver.networked) {
              fixedSeed = labWanted.seed;
              driver.restart();
              restarted = true;
            }
            labWanted = null;
          }
          // 选完职业是同一个种子重开：地图没变，摆设不用重建。lastHud 被清掉了，这一帧末尾就会发出新的一包。
          // 局域网对战：连接和会话看一眼表；服务器发了新的底稿（开打 / 重连接上）或者回到了房间，画面同样重新进场（单机这一行返回 null）。
          const netChange = driver.syncNet();
          if (netChange !== null) enterMatch(netChange.rebuildScenery);
          else if (restarted) enterMatch(driver.state.seed !== seedBefore);
          // 服务器给了口令（或者换了一个）：交给页面存起来，刷新页面以后还认得回自己的座位（单机永远是 null）。
          const netToken = driver.netToken;
          if (netToken !== null && netToken !== tokenPosted) {
            tokenPosted = netToken;
            post(netTokenMessage(netToken));
          }
          if (showcaseWanted !== null) {
            // 展台：把展品摆到主角身边，镜头拉到这一档规定的距离，直接跳过去。
            showcase.arrange(driver.state, showcaseWanted.stage, showcaseWanted.spot);
            rig.distanceGoal = rig.distance = showcaseDistance(showcaseWanted.stage);
            showcaseWanted = null;
            actors.beginMatch(driver.state);
            rig.snap = true;
          }
          if (tourWanted >= 0) {
            const spot = tour.arrange(driver.state, tourWanted);
            tourWanted = -1;
            rig.distanceGoal = rig.distance = spot.distance;
            environment.setFog(spot.clear !== true);
            actors.beginMatch(driver.state);
            rig.snap = true;
          }
          if (probeWanted !== null) {
            probeOn = true;
            probeDistance = probeWanted.distance === null ? null : Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, probeWanted.distance));
            probeHold = probeWanted.hold === true && !driver.networked;
            probeWanted = null;
          }
          // 停住：这一步什么都不走（按下的键留着，松开以后照常处理）。
          if (probeHold) return;
          const self = driver.state.fighters[selfId()];
          // HUD 上点了“按 F 拾取”：和按 F 一样，先取消“朝指针走”的目的地。
          if (driver.interactPending) clearMoveGoal(goal);
          // 这一步要送出“拾取”而左键还按着：这一次按住从现在起不再设目的地（见 holdBlocked）。
          if ((latch.interact || driver.interactPending) && mouseDown) holdBlocked = true;
          // 前摇里站定、掠风斩把人带远了，都不算“被挡住走不过去”：放完从停下的地方重新量距离，接着走。
          if (self !== undefined && isCastBusy(self, driver.state.tick)) {
            goal.stalledTicks = 0;
            goal.best = Infinity;
          }
          moveControl.feel = driver.moveFeel;
          if (moveControl.feel === 2) collectAssistTargets(driver.state, selfId(), assistTargets);
          // 局域网对战里自己的状态是晚几步的复制品：刚按的空格 / Q 还没显出来的那几步，netKeyWait 照“正在冲刺 / 正在前摇”办（单机原样返回）。
          const wait = driver.netKeyWait(self, keyWait(self, driver.state.tick));
          driver.step(takeFighterInput(keyboard(), latch, goal, self?.x ?? 0, self?.z ?? 0, wait, moveControl, assistTargets), {
            beforeStep: (state) => {
              actors.captureBeforeStep(state);
              monsters.captureBeforeStep(state);
            },
            onEvent: onSimEvent,
            onSkippedEvent: onMissedEvent,
            // 局域网对战里一口气追上：中间那些步里自己的出手没数进去、普通怪死了（还会沿用同一个编号复活）也没清，
            // “这只怪我打了几下”已经不准了，从最后一步起重新数（单机永远不会走到这里）。
            onCatchUp: () => hits.reset(),
          });
          // 首领出场前的预兆（地面上一圈圈往外长的红环）：只读模拟状态。
          fx.bossOmen(driver.state, world.getResource(Time).elapsed);
          if (tour.active) tour.pin();
          if (showcase.active) {
            showcase.pin(driver.state.tick);
            const now = world.getResource(Time).elapsed;
            for (const event of showcase.fxEvents(driver.state)) {
              fx.onEvent(event, now, driver.state);
              classView.onEvent(event, now, driver.state);
              // 怪物动作那一档：挨打的假事件也要让怪自己知道，它才会播挨打。别的档的假事件只给特效看（对象是随手写的 0 号怪）。
              if (showcase.stage === MOTION_STAGE || showcase.stage === DRAGON_STAGE) monsters.onEvent(event, now);
            }
            monsters.arrivalOverride = showcase.arrival;
          }
          // 窗口要跟手：这一步开窗 / 换了一件 / 关窗 / 升了阶位，不等每秒 15 次的节拍，马上发。
          // 防误触时间刚过（按钮从灰变亮）的那一步也补发一包，不然按钮会晚几帧才亮。
          const looting = driver.state.fighters[selfId()]?.looting ?? null;
          const ready = looting !== null && driver.state.tick >= looting.decideTick;
          if (ready && !lootReady) hudDirty = true;
          lootReady = ready;
          if (hudDirty) {
            hudDirty = false;
            postHud();
          }
        },
      });
      world.addSystem(FixedUpdate, simSystem).unwrap();
      yield () => world.removeSystem(FixedUpdate, simSystem).unwrap();

      // 3) 每个画面帧：按模拟状态摆画面，更新镜头。
      const viewSystem = defineSystem({
        name: 'royale-view',
        after: [FixedUpdate, inputSystem],
        // 必须排在引擎算骨骼（AnimationPlayback）之前：一个动作淡完退场的那一帧，model-instance.ts 会先把全身骨骼摆回初始姿势，
        // 再由引擎把还在播的动作写上去。顺序反了的话，引擎先写、这里后摆，画出来的就是双臂张开的初始姿势——每次换动作都闪一帧
        //（2026-12-22 以前没写这一条，战士和怪都在闪；守在 model-session.test.ts）。
        before: [AnimationPlayback, PropagateTransforms],
        queries: [],
        fn: () => {
          const time = world.getResource(Time);
          const fixed = world.getResource(FixedTime);
          const state = driver.state;
          // 接了美术模型以后，每隔几秒核一次预算；超了在控制台留一行警告（无界面截图的记录里看得到），只报一次。
          // 材质数现在会上下浮动（品质染色 / 首领热度按使用借还），所以每帧记峰值、核对时比峰值；
          // “接了美术模型”看槽位而不是此刻场上有没有模型实例：战士槽位失效、实例全拆掉时正是材质最容易超的时候（见 budget-watch.ts）。
          const over = budgetWatch.frame(materialCount(), () => ({ meshEntities: budget().meshEntities, hasModels: models.registry.hasModelSlots }));
          if (over !== null) {
            console.warn(`[budget] 超出预算：带网格的实体 ${over.meshEntities} / ${MESH_ENTITY_BUDGET}，材质（这几秒里的峰值）${over.materials} / ${MATERIAL_BUDGET}（此刻美术模型占实体 ${models.registry.meshEntityCount}、材质 ${models.registry.materialCount}）。处理办法见 docs/asset-list.md 第 7 节。`);
          }
          // 模型的染色网格（队伍色 / 装备金属色写在网格副本的顶点色里）：槽位就绪后分帧预建，每帧最多 2 份，不在战斗中第一次用到时才现建。
          // 建完时登记处会在控制台留一行“[models] 顶点色染色：网格 N 份，退回 M 处”。没有要建的时候这一行什么也不做。
          models.registry.pumpTintPrebuild();
          // 环境套件：加载状态变了（到货 / 失效）才换装；平时这一行只是查 5 个槽位的状态。
          props.refresh();
          // 比赛结束后模拟不再走：位置用最后一步的，动作时间改由画面时钟接着往前走。
          const running = state.phase === 'running';
          // 局域网对战里上一个固定步没有新的一步可打（netStarved）：停在最新的位置上，不然同一段路会被从头再插一遍（单机永远是 false）。
          const alpha = running && !driver.selecting && !probeHold && !driver.netStarved ? Math.min(1, Math.max(0, fixed.overstep / fixed.delta)) : 1;
          if (running) finishedAt = -1;
          else if (finishedAt < 0) finishedAt = time.elapsed;
          const afterEnd = running ? 0 : time.elapsed - finishedAt;
          const watching = rig.targetId;
          // 局域网对战：镜头跟谁由服务器说了算（它就是按那个人周围发细节的）；单机 netFocus 是 null，照原来的规则选。
          rig.targetId = driver.netFocus ?? chooseCameraTarget(state, watching, afterEnd);
          const focus = state.fighters[rig.targetId] ?? state.fighters[selfId()]!;
          if (rig.targetId !== watching && Math.hypot(focus.x - rig.look[0], focus.z - rig.look[2]) > JUMP_DISTANCE) rig.snap = true;
          const size = host.drawingBufferSize?.();
          const aspect = size !== undefined && size.height > 0 ? size.width / size.height : 16 / 9;
          // 局域网对战：窗口变了形状要告诉服务器（它按宽高比算这个人能看多远）；单机什么都不做。
          if (size !== undefined && size.height > 0) driver.reportAspect(aspect);
          // 量画面的调试模式要求固定镜头距离时，每帧钉住（展台、重开都会改距离，钉在这里最省事）。
          if (probeDistance !== null) rig.distanceGoal = rig.distance = probeDistance;
          // 用滚轮想要的距离和当前距离里较大的那个：拉远的过程中不会有怪在画面边上晚一拍才出现。
          viewRange = visibleGroundRadius(Math.max(rig.distance, rig.distanceGoal), aspect);
          actors.update(state, alpha, time.delta, time.elapsed, afterEnd);
          monsters.warmUp(focus.x, field.ground.sample(focus.x, focus.z), focus.z);
          monsters.update(state, alpha, time.delta, time.elapsed, focus.x, focus.z, afterEnd, viewRange);
          for (const cue of monsters.takeBossCues()) {
            fx.bossCue(cue, time.elapsed);
            if (throneMood.has('fire')) glowLights.bossCue(cue, time.elapsed);
            const [size, seconds] = IMPACT.shake[cue.kind], away = Math.hypot(cue.x - focus.x, cue.z - focus.z), near = nearness(away);
            startShake(shake, time.elapsed, size, seconds, away);
            if (cue.kind === 'slam') impacts.slam(time.elapsed);
            if (near === null) continue;
            if (cue.kind === 'land') pulse.trigger(time.elapsed, IMPACT.pulse.land[0] * near, IMPACT.pulse.land[1]);
            post({ type: 'br-impact', kind: cue.kind, near } satisfies ImpactMessage);
          }
          const breath = monsters.breath;
          if (breathStart.step(breath?.age ?? null) && breath !== null) {
            const near = nearness(Math.hypot(breath.at[0] - focus.x, breath.at[2] - focus.z));
            if (near !== null) post({ type: 'br-impact', kind: 'breath', near } satisfies ImpactMessage);
          }
          fire.update(monsters.breath);
          auras.update(state, actors.fighters, time.elapsed);
          // 高亮“现在按 F 会先处理的那一件”；窗口开着时高亮窗口里正在看的那一件。AI 代打 / 死了 / 结束了不画。
          const self = state.fighters[selfId()];
          let mark: ReachMark | null = null;
          lootFocus = NO_LOOT_FOCUS;
          if (self !== undefined && self.alive && running && !driver.autopilot && !driver.selecting) {
            if (self.looting !== null) lootFocus = { kind: self.looting.sourceKind, id: self.looting.sourceId };
            else {
              const nearest = lootReach(state, self).nearest;
              if (nearest !== null) lootFocus = { kind: nearest.sourceKind, id: nearest.sourceId };
            }
            const source = lootFocus.kind === 'loot' ? state.loot[lootFocus.id] : lootFocus.kind === 'bag' ? state.bags[lootFocus.id] : undefined;
            if (source !== undefined && source.alive) mark = { x: source.x, z: source.z, bag: lootFocus.kind === 'bag' };
          }
          loot.update(state.loot, focus.x, focus.z, time.elapsed, lootFocus);
          bags.update(state.bags, time.elapsed, lootFocus);
          highlight.update(mark, time.elapsed);
          status.update(state, actors.fighters, monsters.monsters, time.elapsed, focus.x, focus.z, viewRange);
          circle.update(state.circle, time.elapsed, focus.x, focus.z);
          fx.update(time.elapsed);
          classView.update(state, actors.fighters, time.elapsed, (state.tick - 1 + alpha) / TICKS_PER_SECOND + afterEnd, focus);
          landmark.update(time.elapsed, focus.x, focus.z);
          clouds.update(time.elapsed);
          const target = actors.fighters[rig.targetId] ?? actors.fighters[selfId()]!;
          environment.setPulse(pulse.at(time.elapsed));
          environment.update(target.x, target.z, time.delta, rig.distance);
          cloudShadow.update(time.elapsed);
          glowLights.update(state.loot, state.bags, target.x, target.y, target.z, time.elapsed, throneMood.has('fire') ? monsters.breath : null);
          throneMood.update(time.elapsed, target.x, target.z);
          // 镜头这一帧是不是跳过去的（stepCamera 会清掉这个标记，先记下来）。
          const jumped = rig.snap;
          stepCamera(rig, target.x, target.y, target.z, time.delta, wheel);
          wheel = 0;
          pose = { ...framedView(rig, shakeOffset(shake, time.elapsed), punch.at(time.elapsed)), fovY: CAMERA_FOV, aspect };
          setTransformLookAt(world, environment.camera, pose.eye, pose.look).unwrap();
          project = createProjector(pose);
          // 量画面的调试模式：用这一帧的镜头和这一帧摆好的位置报，和画出来的是同一帧。
          if (probeOn) {
            post({
              type: 'br-probe', frame: ++probeFrame, tick: state.tick, distance: rig.distance,
              items: buildProbeItems(state, { fighters: actors.fighters, monsters: monsters.monsters }, {
                project, groundAt: field.sample, ringAt: worldRing, focusX: target.x, focusZ: target.z, range: viewRange, bodyScale,
              }),
            } satisfies ProbeReport);
          }
          // 树挡住人就变半透明：要用这一帧镜头的真实位置，所以放在镜头之后。展台第 10 档会轮流关掉它做对比，平时一直开着。
          const look = showcase.coverLook(state.tick);
          if (look !== coverLook && showcase.stage === COVER_STAGE) console.info(`[showcase] 树后面，现在的画法：${COVER_LOOK_NAMES[look]}（第 ${state.tick} 步）`);
          coverLook = look;
          props.showFadeMaterials(look !== 'imported');
          treeFade.enabled = look === 'on';
          treeFade.update({
            state, fighters: actors.fighters, monsters: monsters.monsters, targetId: rig.targetId,
            loot: mark === null || lootFocus.kind === 'none' ? null : { kind: lootFocus.kind, id: lootFocus.id, x: mark.x, y: field.sample(mark.x, mark.z), z: mark.z },
            eye: rig.eye, project, dt: time.delta, snap: jumped,
          });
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
          postHud();
        },
      });
      world.addSystem(Update, hudSystem).unwrap();
      yield () => world.removeSystem(Update, hudSystem).unwrap();

      // 给测试和 `project play` 读的状态摘要。
      const unregister = host.gameProjection?.registerRead({
        id: 'royale.match',
        title: '对局状态',
        description: '当前这一局的摘要：是不是停在选职业界面、步数、阶段、存活人数、自己的职业 / 流派等级 / 战意 / 正在前摇的技能、自己的血量 / 战力 / 位置 / 余烬 / 阶位 / 身上四件的品质 / 是否眩晕 / 自动分解门槛 / 对比窗口里正在看哪一件、圈的半径、镜头跟着谁和镜头距离、是否允许锁定鼠标（固定为否）、是否正在朝指针走、开窗时按着的左键是否暂不算移动、指针是否停在 HUD 能点的区域上、地上的散件和遗物（活着几个、画了几个、遗物上几颗宝石）、按 F 会先处理哪一件和提示圈是否显示、画了几个眩晕 / 搜刮标记、各种特效累计放了几次、比赛结束后过了几秒、怪物总数和这一帧更新了几只、怪物身体池（占了几个实体、这一帧画了几只、有几只因为池子满了没画、这一局每档同一帧最多想画几只、累计没画上多少“怪 × 帧”）、首领（活没活、第几代、有没有画出来、预兆和出场特效各放了几次），以及画面实体和材质的数量、环境套件接上了哪几个、有多少障碍和地面小件由美术模型画、实例实体和占位块各占几个实体。',
        read: () => {
          const state = driver.state;
          const self = state.fighters[selfId()]!;
          let alive = 0;
          for (const f of state.fighters) if (f.alive) alive += 1;
          let lootAlive = 0;
          for (const l of state.loot) if (l.alive) lootAlive += 1;
          let bagsAlive = 0;
          let bagItems = 0;
          for (const b of state.bags) {
            if (!b.alive) continue;
            bagsAlive += 1;
            bagItems += b.items.length;
          }
          return {
            matchId: driver.matchId,
            seed: state.seed,
            tick: state.tick,
            phase: state.phase,
            alive,
            winnerId: state.winnerId,
            autopilot: driver.autopilot,
            timescale: driver.timescale,
            classSelect: driver.selecting,
            self: {
              alive: self.alive, hp: self.hp, maxHp: self.stats.maxHp, power: self.power, x: self.x, z: self.z, rank: self.rank,
              exp: self.exp, realmLevel: self.realmLevel,
              gear: self.gear.map((item) => (item === null ? -1 : item.rarity)),
              stunned: self.stunTicks > 0,
              autoDismantleBelow: self.autoDismantleBelow,
              looting: self.looting === null ? null : { sourceKind: self.looting.sourceKind, sourceId: self.looting.sourceId, itemUid: self.looting.itemUid, handled: self.looting.handled },
              classId: self.classId, styleTier: self.cls.tier, fury: self.cls.fury,
              casting: self.cls.cast === null ? null : { skill: self.cls.cast.skill, ticks: self.cls.cast.ticks },
            },
            autoDismantleSetting: driver.autoDismantleBelow,
            uiPointerOver: driver.uiPointerOver,
            loot: { total: state.loot.length, alive: lootAlive, shown: loot.shown },
            bags: { total: state.bags.length, alive: bagsAlive, items: bagItems, shown: bags.shown, gemsShown: bags.gemsShown },
            lootFocus: { kind: lootFocus.kind, id: lootFocus.id },
            reachMarkShown: highlight.shown,
            status: { stunnedFighters: status.stunnedFighters, stunnedMonsters: status.stunnedMonsters, lootingFighters: status.lootingFighters },
            circleRadius: state.circle.radius,
            cameraTarget: rig.targetId,
            cameraYaw: CAMERA_YAW_SIM,
            cameraDistance: rig.distance,
            cameraEye: [rig.eye[0], rig.eye[1], rig.eye[2]],
            cameraLook: [rig.look[0], rig.look[1], rig.look[2]],
            pointerLockAllowed: false,
            moveGoal: goal.active ? { x: goal.x, z: goal.z } : null,
            moveFeel: driver.moveFeel,
            mouseHoldBlocked: holdBlocked,
            selfAuraTier: auras.tierOf(selfId()),
            monsters: state.monsters.length,
            monsterWrites: monsters.lastWrites,
            monsterBodies: { meshEntities: monsters.meshEntityCount, shown: monsters.lastShown, overflow: monsters.lastOverflow, peakWanted: [...monsters.peakWanted], totalOverflow: monsters.totalOverflow },
            boss: (() => {
              const boss = bossMonster(state);
              return { alive: boss?.alive ?? false, generation: boss?.generation ?? 0, drawn: boss !== undefined && monsters.bodyOf(boss.id) !== null, ...fx.bossFx };
            })(),
            viewRange,
            fxEmitted: { ...fx.emitted },
            secondsSinceFinish: finishedAt < 0 ? 0 : world.getResource(Time).elapsed - finishedAt,
            // 含美术模型的实体和材质（怪物的占位身体是池子，被模型顶替时还回池子，池子本身一直算数）。
            ...budget(),
            modelInstances: models.registry.instanceCount,
            // 环境套件：接上了哪几个、这一局多少个障碍 / 多少件地面小件由美术模型画、用了几个实例实体、一共画了多少处、占位块还剩几个实体。
            // 实例实体和占位块都已经算在上面的 meshEntities 里（props.meshEntityCount = 两者之和）；分开报出来，整机测试才能逐项对上那条预算。
            envProps: {
              kits: [...props.kitSlots], claimedObstacles: props.claimedObstacles, claimedDecor: props.claimedDecor,
              instanceEntities: props.instanceEntityCount, instances: props.instanceCount, placeholderEntities: props.placeholderEntities.length,
            },
            // 树挡住人就变半透明：哪几个套件的树会淡化、一共多少棵、这一帧有几个人被挡住（不含镜头跟着的人）、8 个名额各给了谁（-1 = 空着）和淡入淡出的进度。
            treeFade: { kits: [...props.fadeSlots], trees: props.fadeOccluders.count, wanted: treeFade.lastWanted, slots: treeFade.slots.map(({ key, strength }) => ({ key, strength })) },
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
      'plugin/engine': { kind: 'plugin', module: { specifier: './royale.pack.ts', export: 'royale' }, config: { classes: true } },
    }),
});

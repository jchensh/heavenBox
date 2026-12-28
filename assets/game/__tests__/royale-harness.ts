/**
 * 测试辅助（不是测试文件）：直接调用根插件（royale.pack.ts）的 apply，把它装进一个没有渲染器的 World，
 * 用 Node 的 MessageChannel 充当 GameHost.port，假键盘 / 假鼠标充当输入，再用 gameProjection 的只读接口读对局摘要。
 * dispose 时核对插件拆完后没有漏放的网格 / 材质句柄。
 *
 * 这不是引擎真正的启动流程，下面这些是“替身”，只有真机运行（forgeax_run_current_game + 无界面截图）才能证明：
 *  - ctx 是手搭的：effect() 是这里自己写的简化版（按相反顺序执行清理函数），没有经过引擎的插件运行时和 inject 解析；
 *  - gameHost 只有 port / gameProjection / setPointerLockAllowed（只记录调用）/ drawingBufferSize（默认 1600×900，install 的 canvas 可以换成别的比例，比如 32:9）；
 *  - 输入快照只有假键盘和假鼠标，没有真实的浏览器事件；指针位置直接按画布像素（1600×900）给。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import { INPUT_SNAPSHOT_RESOURCE_KEY, type InputSnapshot } from '@forgeax/engine/input';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { isHudMessage, type HudCommand, type HudEvent, type HudState } from '../../shared/royale-protocol.ts';
import type { ClassId, ClassSkillId } from '../../sim/types.ts';
import type { MatchDriver } from '../match-driver.ts';
import { royale, type RoyaleConfig } from '../royale.pack.ts';
import { setWaterMaterialSource, type WaterMaterialSource } from '../water-view.ts';
import { setGroundMaterialSource, type GroundMaterialSource } from '../ground-material-view.ts';
import { memoryGroundSource, TEST_GROUND_TEXTURE_SIZE } from './ground-fixtures.ts';
import { assetWorld, type AssetWorld } from './asset-world.ts';
import { memoryWaterSource } from './water-fixtures.ts';

export const DT = 1 / 60;

export interface RoyaleRead {
  matchId: number;
  seed: number;
  tick: number;
  phase: 'running' | 'finished';
  alive: number;
  winnerId: number;
  autopilot: boolean;
  timescale: number;
  /** 停在选职业界面。 */
  classSelect: boolean;
  self: {
    alive: boolean; hp: number; maxHp: number; power: number; x: number; z: number; rank: number;
    exp: number; realmLevel: number;
    /** 身上四件的品质（-1 = 没穿）。 */
    gear: number[];
    stunned: boolean;
    autoDismantleBelow: number;
    looting: { sourceKind: 'loot' | 'bag'; sourceId: number; itemUid: number; handled: number } | null;
    /** 职业、流派等级、战意、正在前摇的技能（没有职业：null / 0 / 0 / null）。 */
    classId: ClassId | null;
    styleTier: number;
    fury: number;
    casting: { skill: ClassSkillId; ticks: number } | null;
  };
  /** 玩家设置的自动分解门槛（驱动里记着的，跨局保留）。 */
  autoDismantleSetting: number;
  uiPointerOver: boolean;
  loot: { total: number; alive: number; shown: number };
  bags: { total: number; alive: number; items: number; shown: number; gemsShown: number };
  lootFocus: { kind: 'none' | 'loot' | 'bag'; id: number };
  reachMarkShown: boolean;
  status: { stunnedFighters: number; stunnedMonsters: number; lootingFighters: number };
  circleRadius: number;
  cameraTarget: number;
  /** 镜头水平朝向（模拟层约定，固定为 0 = 看向 +Z）。 */
  cameraYaw: number;
  cameraDistance: number;
  cameraEye: [number, number, number];
  cameraLook: [number, number, number];
  pointerLockAllowed: boolean;
  /** “朝指针走”的目的地；没有为 null。 */
  moveGoal: { x: number; z: number } | null;
  /** 键盘移动的手感档位（0 经典 / 1 顺滑 / 2 顺滑＋对准）。 */
  moveFeel: number;
  /** 开窗时就按着的左键：这一次按住暂不算移动（松开后复位）。 */
  mouseHoldBlocked: boolean;
  selfAuraTier: number;
  monsters: number;
  monsterWrites: number;
  /** 这一帧“画面里”的半径（米）：怪物更新和头顶标签的范围。 */
  viewRange: number;
  /** 怪物身体池：占了几个网格实体、这一帧画了几只、有几只在画面里但池子满了没画；这一局每档同一帧最多想画几只（下标 = 档位 - 1）、累计没画上多少“怪 × 帧”。 */
  monsterBodies: { meshEntities: number; shown: number; overflow: number; peakWanted: number[]; totalOverflow: number };
  /** 首领：活没活、第几代、这一帧有没有画出来、出场前的预兆 / 出场特效各放了几次。 */
  boss: { alive: boolean; generation: number; drawn: boolean; omens: number; spawns: number };
  fxEmitted: Record<string, number>;
  secondsSinceFinish: number;
  meshEntities: number;
  modelInstances: number;
  materials: number;
  /**
   * 环境套件：接上了哪几个槽位、多少个障碍 / 多少件地面小件由美术模型画、用了几个实例实体、一共画了多少处、占位块（摆设块 + 装饰块）还剩几个实体。
   * 实例实体和占位块都含在 meshEntities 里。
   */
  envProps: { kits: string[]; claimedObstacles: number; claimedDecor: number; instanceEntities: number; instances: number; placeholderEntities: number };
  /** 树挡住人就变半透明：哪几个套件的树会淡化、一共多少棵、这一帧有几个人被挡住（不含镜头跟着的人）、8 个名额各给了谁（tree-fade.ts 的 bodyKey，-1 = 空着）和进度。 */
  treeFade: { kits: string[]; trees: number; wanted: number; slots: { key: number; strength: number }[] };
}

/** 测试里的键盘：down = 按住的键，pressed = 这一帧刚按下的键（每帧清空）。 */
export class FakeKeyboard {
  readonly down = new Set<string>();
  readonly pressed = new Set<string>();
  downCode(code: string): boolean {
    return this.down.has(code);
  }
  justPressedCode(code: string): boolean {
    return this.pressed.has(code);
  }
}

/**
 * 测试里的鼠标：movementDelta / wheelDelta 是“这一帧”的量，每帧结束清零；
 * position = 指针在画布上的像素位置（没有指针时为 undefined）；buttons = 按住的键（0 左 1 中 2 右）。
 */
export class FakeMouse {
  pointerLocked = false;
  readonly movementDelta = { x: 0, y: 0 };
  wheelDelta = 0;
  position: { x: number; y: number } | undefined = undefined;
  readonly buttons = new Set<number>();
  button(i: number): boolean {
    return this.buttons.has(i);
  }
}

export interface Harness {
  world: World;
  assets: AssetRegistry;
  front: MessagePort | null;
  keyboard: FakeKeyboard;
  mouse: FakeMouse;
  /** 插件每次调用 gameHost.setPointerLockAllowed 传的值，按先后顺序。 */
  lockCalls: boolean[];
  read: () => RoyaleRead;
  /** 根插件里的对局驱动（经只给测试用的 debugDriver 配置拿到）：测试用它往这一局里摆掉落物。 */
  driver: MatchDriver;
  messages: unknown[];
  send: (command: HudCommand) => void;
  frame: (n?: number) => Promise<void>;
  dispose: () => void;
}

const harnesses: Harness[] = [];

/** 在 afterEach 里调用：拆掉本文件装过的所有插件实例。 */
export function disposeHarnesses(): void {
  let first: unknown = null;
  for (const h of harnesses.splice(0)) {
    try {
      h.dispose();
    } catch (error) {
      first ??= error;
    }
  }
  if (first !== null) throw first;
}

/** 让 MessageChannel 把排队的消息送到（Node 里是宏任务）。 */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * base：用调用方先准备好的 World（比如先装上引擎的场景 / 动画插件——要在测试里真的加载带骨骼和动画的模型时需要，
 * 见 hero-session.test.ts）。不传就新建一个空的。
 */
export function install(options: { port?: boolean; config?: RoyaleConfig; canvas?: { width: number; height: number }; base?: AssetWorld; water?: WaterMaterialSource; ground?: GroundMaterialSource } = {}): Harness {
  const { world, assets, liveAssets } = options.base ?? assetWorld();
  const keyboard = new FakeKeyboard();
  const mouse = new FakeMouse();
  const lockCalls: boolean[] = [];
  world.insertResource(INPUT_SNAPSHOT_RESOURCE_KEY, { keyboard, mouse } as unknown as InputSnapshot);
  const channel = options.port === false ? null : new MessageChannel();
  const front = channel?.port2 ?? null;
  const messages: unknown[] = [];
  front?.on('message', (data: unknown) => messages.push(data));
  let reader: (() => unknown) | null = null;
  const cleanups: (() => void)[] = [];
  const ctx = {
    world,
    assets,
    gameHost: {
      port: channel?.port1,
      setPointerLockAllowed: (allowed: boolean) => void lockCalls.push(allowed),
      drawingBufferSize: () => options.canvas ?? { width: 1600, height: 900 },
      gameProjection: {
        registerRead(entry: { read: () => unknown }) {
          reader = entry.read;
          return () => {
            reader = null;
          };
        },
      },
    },
    effect(gen: () => Generator<(() => void) | undefined, void, unknown>) {
      const it = gen();
      for (let r = it.next(); !r.done; r = it.next()) if (typeof r.value === 'function') cleanups.push(r.value);
    },
  };
  setWaterMaterialSource(options.water ?? memoryWaterSource);
  // 地面细节材质同理：测试里没有资源包，用现建的顶替（贴图用很小的）。
  setGroundMaterialSource(options.ground ?? memoryGroundSource, TEST_GROUND_TEXTURE_SIZE);
  let driver: MatchDriver | null = null;
  (royale.apply as unknown as (c: typeof ctx, config: RoyaleConfig) => void)(ctx, {
    ...(options.config ?? { seed: 20261211 }),
    debugDriver: (d) => {
      driver = d;
    },
  });
  if (driver === null) throw new Error('根插件没有交出对局驱动');
  const harness: Harness = {
    world,
    assets,
    front,
    keyboard,
    mouse,
    lockCalls,
    messages,
    read: () => reader!() as RoyaleRead,
    driver,
    send: (command) => front?.postMessage(command),
    async frame(n = 1) {
      // 先让前端刚发的命令送达（引擎在下一个固定步执行）。
      await flush();
      for (let i = 0; i < n; i += 1) {
        world.update(DT).unwrap();
        keyboard.pressed.clear();
        mouse.movementDelta.x = 0;
        mouse.movementDelta.y = 0;
        mouse.wheelDelta = 0;
        if (i % 30 === 29) await flush();
      }
      await flush();
    },
    dispose() {
      for (const fn of cleanups.splice(0).reverse()) fn();
      const leaked = liveAssets();
      channel?.port1.close();
      front?.close();
      assets.dispose();
      if (leaked !== 0) throw new Error(`根插件拆除后还有 ${leaked} 个资产句柄没有释放`);
    },
  };
  harnesses.push(harness);
  return harness;
}

export const hudStates = (h: Harness): HudState[] => h.messages.filter((m): m is HudState => isHudMessage(m) && m.type === 'br-hud');
export const hudEvents = (h: Harness): HudEvent[] => h.messages.filter((m): m is HudEvent => isHudMessage(m) && m.type === 'br-event');

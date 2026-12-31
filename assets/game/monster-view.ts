/**
 * 怪物的画面。怪物成群（一局一千五百多只：五档普通怪 + 首领）、一两刀就死，所以这里的目标是“便宜 + 打击感”。
 *
 * 实体不再“每只怪一个”，而是每档一个“身体池”（MONSTER_BODY_POOL）：
 *  - 每只怪只有一条很轻的记录（MonsterPuppet：位置、朝向、挨打时间……，不带实体）；
 *  - 带网格的“身体”（MonsterBody）每档只建池子那么多个，开局建好、整场复用；
 *  - 每帧把身体发给“镜头范围内、活着或正在爆开”的怪；一档里要画的比池子多时，离镜头焦点近的优先（自己正在打的那只永远排第一），
 *    其余的这一帧不画——没画的怪 drawn = false，头顶标签和眩晕星也跟着不画（hud-bridge.ts / status-view.ts 会看这个标记）；
 *  - 怪走出画面 / 死透了 / 被美术模型接管了，身体立刻收回池子给别的怪用；
 *  - 首领不走池子：每只首领自己有一套身体（身体 + 光环 + 脚下的软阴影圆片），所以只要在画面里就一定画。
 *    首领会换代（死后等下一次缩圈缩完，同一个 id 以更强的一代回来）：还是那一套实体，只按“第几代”换网格（越往后烧得越红、火光越亮）
 *    并整体放大（见 bossLookLevel / bossScale），不新建实体、不新建材质。
 *    首领换成美术模型以后（assets/models/monsters/ember_dragon.glb），同一套“第几代 → 多大、多热”的算法照样生效：
 *    这里把倍数、热度级别和出场时长传给模型层（bossModelLook → model-monster-layer.ts），头顶标签的高度也在这里按倍数抬高。
 * 这样带网格的实体数量只和池子大小有关，和全图怪物总数无关（全场“带网格的实体”预算见 royale.pack.ts）。
 *
 *  - 省：站着不动的怪摆好一次就不再写；画面外的怪完全不写，走近时补写一次；
 *  - 挨打：每一下都闪白 + 身体“压扁 → 拉长 → 弹回”；
 *  - 死亡：0.24 秒的“爆开”——先拍扁鼓胀，再往上一抽缩没，同时由 fx.ts 放一团烟；
 *  - 重生：从 0 弹到 1.15 倍再回到 1（0.2 秒）；
 *  - 动作只动整体：棘妖弹跳（落地压扁、腾空拉长）、狼跑动时前后伸缩、扑咬前先往后坐一下、
 *    灰疤兽人、烬鳞龙裔、烬冠禁卫和首领走一步沉一下、慢慢抬起再快速砸下——都用整体的位移 / 倾斜 / 挤压拉伸做，不单独转手脚。
 *    挤压拉伸保持体积（竖向乘 s 时横向乘 1/√s，见 toon-motion.ts）。
 *  - 第 5 轮：全部是哑光的 actor 材质；挤压拉伸只保留三成（STRETCH_KEEP），首领的火光不转、只做很轻的呼吸。
 * 这里只读模拟，绝不改它。怪物数量读 state.monsters，不写死。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { BOSS_TIER, monsterTierSlot, TICKS_PER_SECOND } from '../sim/config.ts';
import { bossMonster, bossRespawnTicks } from '../sim/index.ts';
import type { MatchState, Monster, SimEvent } from '../sim/types.ts';
import { angleDelta, eulerQuat } from './actor-view.ts';
import { BLOB_SHADOW_LIFT, blobShadowKit, groundTilt } from './blob-shadow.ts';
import { createHold, flashEnd, heldAge, heldStep, hitLag, type Hold, requestHold } from './impact.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import { BODY_WARM_FRAMES, FLASH_WARM_FRAMES, MonsterModelLayer, WARM_DEPTH, WARM_SCALE, type BossBreath, type BossCue, type BossModelLook } from './model-monster-layer.ts';
import { buildBoss } from './monster-boss.ts';
import { buildMergedMonsterModels, mergeModel, type MonsterModel } from './monster-models.ts';
import { inGroundView } from './royale-camera.ts';
import { selfId } from './self-id.ts';
import type { HeightField } from './terrain-mesh.ts';
import { popIn, smoothstep as smooth } from './toon-motion.ts';

/**
 * 离镜头焦点超过这么远的怪物不更新画面。这是没传 range 时的默认值；
 * 游戏里每帧传的是按当前镜头距离和画面宽高比算出来的可见范围（royale-camera.ts 的 visibleGroundRadius），超宽屏会自动变大。
 * 除了这个半径，还要落在画面上下边缘以内的那条横带子里才算“画面里”（royale-camera.ts 的 inGroundView）。
 */
export const MONSTER_VIEW_RANGE = 40;
/** 死亡“爆开”动作的时长（秒）。 */
export const MONSTER_POP_SECONDS = 0.24;
/** 挨打后鼓一下的时长（秒）；闪白的时长在 impact.ts。 */
const HIT_PUNCH_SECONDS = 0.16;
/** 挤压拉伸保留多少（1 = 第 4 轮的卡通弹性）。 */
const STRETCH_KEEP = 0.3;
/** 重生时“弹出来”的时长（秒）。 */
export const MONSTER_SPAWN_POP_SECONDS = 0.2;
/** 首领脚下软阴影圆片的半径（米）。 */
const BOSS_SHADOW_RADIUS = 2.7;
/**
 * 首领“出场”的时长（秒）：新的一代（或刚进画面的重生首领）从地里拔起来，比小怪的 0.2 秒长得多，配合 fx.ts 的出场特效。
 */
export const BOSS_SPAWN_POP_SECONDS = 0.7;
/**
 * 首领按“第几代”的外观：一共这么多级“热度”（第 1 代是 0 级，之后每代升一级，到顶为止）；
 * 每一代整体放大 BOSS_SCALE_STEP，最多放大到 BOSS_SCALE_MAX 倍（规则里的碰撞半径不变，只是看起来更大；封顶是为了不盖住整个王座）。
 */
export const BOSS_LOOK_LEVELS = 5;
/** 首领离画面边多少米以内也照画（翅膀张开时伸出去的那一截）。 */
export const BOSS_VIEW_MARGIN = 10;
export const BOSS_SCALE_STEP = 0.08;
export const BOSS_SCALE_MAX = 1.4;
/** 第几代 → 用第几级热度的网格（0 ～ BOSS_LOOK_LEVELS - 1）。 */
export function bossLookLevel(generation: number): number {
  const g = Number.isFinite(generation) ? Math.round(generation) : 1;
  return Math.min(BOSS_LOOK_LEVELS - 1, Math.max(0, g - 1));
}
/** 第几代 → 整体放大多少倍（第 1 代是 1）。 */
export function bossScale(generation: number): number {
  const g = Number.isFinite(generation) ? Math.round(generation) : 1;
  return Math.min(BOSS_SCALE_MAX, 1 + BOSS_SCALE_STEP * Math.max(0, g - 1));
}
/**
 * 每档普通怪（棘妖 / 荒牙狼 / 灰疤兽人 / 烬鳞龙裔 / 烬冠禁卫）的身体池大小 = 这一档同时最多画多少只。表里没有的档位（首领）不走池子，每只一套。
 * 怎么定的（第 5 轮密度：729 / 527 / 252 / 60 / 24 只，窝间距 ≥ 16 米；镜头拉高到最远 48 米、2026-12-23 换上世界地形以后都重新量过）。
 * 量的是“以某一点为镜头焦点，画面范围里（可见半径 + 上下边缘的横带子，见 royale-camera.ts 的 inGroundView）这一档有几只”，取峰值：
 *   开局静态（12 个种子，以每只怪为焦点，royale-session.test 的“池子实测”那条会重新量并打印）：
 *     16:9 最远镜头：棘妖 34 / 狼 32 / 兽人 27 / 龙裔 17 / 禁卫 16 只，五档合计最多 34 只；
 *     32:9 最远镜头：48 / 50 / 47 / 28 / 17 只，合计最多 53 只。
 *   打起来（旧地图上量的，12 局全 AI 对局，以每个活着的人为焦点，含刚死还在爆开的）：16:9 最多 27 / 32 / 27 / 14 / 12，32:9 最多 46 / 47 / 42 / 23 / 13——
 *   怪越打越少，所以比开局的静态峰值低。
 * 每档按 16:9 静态峰值的 1.25 倍以上、并且不小于 32:9 的静态峰值来留（测试守着这两条，另有一条打完一整局的测试要求 32:9 拉到最远也一只不漏）；
 * 烬冠禁卫全图只有 24 只，池子直接给满，这一档永远不会不够。棘妖从 64 减到 60、龙裔从 24 加到 28，合计不变。
 * 真超了也不会出错：近的优先，远的那几只这一帧不画（连头顶标签和眩晕星一起不画）。
 * 五档合计 220 个实体（每只怪 1 个的话要 1592 个）。池子是全场“带网格的实体”预算（royale.pack.ts，900）里的一块，
 * 不能为了“更保险”随手加大：加之前先看 royale-session.test 的预算那条还剩多少。
 */
export const MONSTER_BODY_POOL: readonly number[] = [60, 60, 48, 28, 24];
/** 已经拿着身体的怪在“谁离得近”的比较里占这么多米的便宜：两只怪离得差不多时不会每帧来回抢同一个身体。 */
const KEEP_BODY_BIAS = 2;

/** 一个带网格的“身体”：池子里的一格（首领是自己专用的一套）。 */
export interface MonsterBody {
  readonly root: EntityHandle;
  /** 首领的光环实体；其他怪物为 null。 */
  readonly glow: EntityHandle | null;
  /** 首领脚下的软阴影圆片（不挂在身体下面：身体会倾斜、挤压，圆片要一直贴着地）；其他怪物为 null。 */
  readonly shadow: EntityHandle | null;
  /** 身体平时用的材质（闪白结束后换回它）。 */
  readonly material: MaterialHandle;
  /** 首领现在挂着第几级热度的网格（见 bossLookLevel）；其他怪物恒为 0。 */
  look: number;
  shown: boolean;
  flashing: boolean;
}

/** 一只怪在画面层的记录（下标 = 怪物 id）。不带实体；正在被画的时候 body 指向它借到的身体。 */
export interface MonsterPuppet {
  /** 这只怪的模型（头顶标签读它的 height）。首领换代后会换成那一代的（更高）。 */
  model: MonsterModel;
  /** 它属于哪个身体池（下标 = 档位 - 1）。 */
  readonly pool: number;
  /**
   * 上一帧这只怪有没有被画出来（占位身体或美术模型）。false = 画面外 / 死透 / 这一档的池子满了没轮到它：
   * 头顶标签和眩晕星看到 false 就不画，免得标签飘在一只看不见的怪头上。
   */
  drawn: boolean;
  /** 这只怪现在用着的身体；没在画（画面外 / 死透 / 池子满了 / 由美术模型画）时为 null。 */
  body: MonsterBody | null;
  /** 插值用：上一步的位置。 */
  prevX: number;
  prevZ: number;
  /** 画面上的朝向（朝模拟的朝向平滑追过去）。 */
  yaw: number;
  /** 走路循环的相位。 */
  stride: number;
  /** 最近一次挨打的画面时间（秒）。 */
  hitAt: number;
  /** 闪白从什么时候到什么时候（画面时间，秒；雾刃打中的要等刃尖飞到才开始）；正在“顿”的那一下（impact.ts）。 */
  flashFrom: number;
  flashUntil: number;
  readonly hold: Hold;
  /** 上一帧是不是活着；最近一次重生的画面时间（秒），用来播“弹出来”。 */
  wasAlive: boolean;
  bornAt: number;
  /** 这一帧画面上的位置（给头顶标签用）。 */
  x: number;
  y: number;
  z: number;
  /** 已经摆成静止姿势，没变化就不用再写。 */
  resting: boolean;
  /** 因为太远跳过了更新：画面上的位置过期了，走近后要先补写一次。 */
  stale: boolean;
  /** 刚拿到身体（或新的一局）：第一帧直接摆到位，不做插值。 */
  fresh: boolean;
}

interface BodyPool {
  readonly source: Uploaded;
  /** 池子里的全部身体，和其中没人用的。 */
  readonly all: MonsterBody[];
  readonly free: MonsterBody[];
  /** 这一帧想要身体的怪（id）。 */
  readonly wanted: number[];
}

interface Uploaded {
  readonly model: MonsterModel;
  readonly body: AssetHandle<'mesh'>;
  readonly glow: AssetHandle<'mesh'> | null;
  readonly material: MaterialHandle;
}

export class MonsterView {
  /** 每只怪一条记录（下标 = 怪物 id）：头顶标签和状态标记读它的 x / y / z。 */
  readonly monsters: MonsterPuppet[] = [];
  private readonly meshes: AssetHandle<'mesh'>[] = [];
  private readonly models: Uploaded[];
  /** 每档一个身体池（下标 = 档位 - 1）。 */
  private readonly pools: BodyPool[];
  /** 首领各级热度的网格（下标 = bossLookLevel；0 级就是 models 里的那个，其余用到时才建）。 */
  private readonly bossLooks: (Uploaded | undefined)[] = [];
  /** 首领各代的模型记录（只是把头顶标签的高度按放大倍数抬高）。 */
  private readonly bossModels = new Map<number, MonsterModel>();
  /** 首领由美术模型画的时候，各代的记录（同样只是抬高头顶标签；键 = 放大倍数 × 1000）。不建任何网格。 */
  private readonly bossModelLabels = new Map<number, MonsterModel>();
  /** 普通怪由美术模型画的时候用的记录（下标 = 档位 - 1）：只是头顶标签换成模型自己的高度，见 tierModelLabel。 */
  private readonly tierModelLabels: MonsterModel[] = [];
  /** 传给模型层的“首领这一代的外观”（每帧重填同一个对象，不新建）。 */
  private readonly bossLookScratch: BossModelLook = { scale: 1, level: 0, levels: BOSS_LOOK_LEVELS, spawnSeconds: BOSS_SPAWN_POP_SECONDS, arriveIn: -1, arriveX: 0, arriveZ: 0 };
  private readonly shadowMesh: AssetHandle<'mesh'>;
  /** 排“谁离镜头近”用的分数（下标 = 怪物 id，越小越优先）。 */
  private rank = new Float64Array(0);
  /** 正在画的这一局（算“雾刃的刃尖什么时候飞到”要看出手的人站在哪）。 */
  private match: MatchState | null = null;
  /** 带网格的实体数量（给预算检查用）：只和身体池大小有关，不随怪物总数涨。 */
  meshEntityCount = 0;
  /** 占位身体的闪白还要预热几帧（见 warmUp）。 */
  private warmLeft = BODY_WARM_FRAMES + FLASH_WARM_FRAMES;
  /** 上一帧画了几只怪（占位身体，不含美术模型画的）。 */
  lastShown = 0;
  /** 上一帧有几只怪在画面里、但因为那一档的池子满了没画（正常应该是 0；给测试和调试看池子够不够）。 */
  lastOverflow = 0;
  /** 这一局到现在，每档同一帧里“想画的”最多有过几只（下标 = 档位 - 1，含池子满了没画上的；给测试和调试看池子留的余量）。 */
  readonly peakWanted: number[] = [];
  /** 这一局到现在，一共有多少“怪 × 帧”因为池子满了没画（正常应该是 0）。 */
  totalOverflow = 0;
  /** 上一帧实际写了多少只怪的 Transform（给测试和调试看“省写”有没有生效）。 */
  lastWrites = 0;
  /** 美术模型层：assets/models 里有某一档怪的模型时，镜头附近的那一档怪由它来画；没有时什么也不做。见 model-monster-layer.ts。 */
  readonly tierModels: MonsterModelLayer;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    private readonly materials: RoyaleMaterials,
    private readonly field: HeightField,
  ) {
    this.models = buildMergedMonsterModels().map((model) => {
      const body = assets.createOwned(model.body.toMeshAsset()).unwrap();
      const glow = model.glow === undefined ? null : assets.createOwned(model.glow.kit.toMeshAsset()).unwrap();
      this.meshes.push(body);
      if (glow !== null) this.meshes.push(glow);
      return { model, body, glow, material: model.material === 'toy' ? materials.toy : materials.actor };
    });
    this.shadowMesh = assets.createOwned(blobShadowKit().toMeshAsset()).unwrap();
    this.meshes.push(this.shadowMesh);
    this.pools = this.models.map((source) => ({ source, all: [], free: [], wanted: [] }));
    this.bossLooks[0] = this.models[this.models.length - 1];
    this.tierModels = new MonsterModelLayer(world, assets, field);
  }

  /** 档位 → 池子的下标（= 档位 - 1；首领永远是最后一个，超出范围的档位按最近的一档算）。 */
  private poolIndex(tier: number): number {
    return monsterTierSlot(tier, this.models.length);
  }

  /** 这只怪现在用着的身体（没在画时为 null）。测试和调试用。 */
  bodyOf(monsterId: number): MonsterBody | null {
    return this.monsters[monsterId]?.body ?? null;
  }

  /** 首领某一级热度的网格（第一次用到时才建，之后一直留到 dispose）。 */
  private bossLook(level: number): Uploaded {
    let look = this.bossLooks[level];
    if (look === undefined) {
      const base = this.bossLooks[0]!;
      const model = mergeModel(buildBoss(level / Math.max(1, BOSS_LOOK_LEVELS - 1)));
      const body = this.assets.createOwned(model.body.toMeshAsset()).unwrap();
      const glow = model.glow === undefined ? null : this.assets.createOwned(model.glow.kit.toMeshAsset()).unwrap();
      this.meshes.push(body);
      if (glow !== null) this.meshes.push(glow);
      look = { model, body, glow, material: base.material };
      this.bossLooks[level] = look;
    }
    return look;
  }

  /**
   * 让首领的身体跟上它现在是第几代：热度级别变了就换网格（身体 + 火光），头顶标签的高度按放大倍数抬高。
   * 还是那几个实体，所以换代不会多出实体，也不会留下上一代的身体。返回这一代的放大倍数。
   */
  private dressBoss(m: Monster, p: MonsterPuppet, body: MonsterBody): number {
    const level = bossLookLevel(m.generation);
    const scale = bossScale(m.generation);
    if (body.look !== level) {
      const look = this.bossLook(level);
      body.look = level;
      this.world.set(body.root, MeshFilter, { assetHandle: look.body }).unwrap();
      if (body.glow !== null && look.glow !== null) this.world.set(body.glow, MeshFilter, { assetHandle: look.glow }).unwrap();
    }
    const key = Math.round(scale * 1000) * 10 + level;
    let model = this.bossModels.get(key);
    if (model === undefined) {
      const base = this.bossLook(level).model;
      model = { ...base, height: base.height * scale };
      this.bossModels.set(key, model);
    }
    p.model = model;
    return scale;
  }

  /** 首领这一代的外观，给美术模型用（和占位首领同一套算法：bossScale / bossLookLevel）。 */
  private bossModelLook(m: Monster, state: MatchState, deadFor: number): BossModelLook {
    const look = this.bossLookScratch;
    const ahead = this.arrivalOverride ?? this.arrivalOf(state);
    look.arriveIn = m.alive ? -1 : ahead.seconds;
    look.arriveX = ahead.x;
    look.arriveZ = ahead.z;
    // 上一代倒完、下一代正在飞来：大小和热度已经按下一代的来（倒地那几秒还是上一代的）。
    const next = !m.alive && look.arriveIn >= 0 && look.arriveIn < 3 && deadFor > 3.8;
    look.scale = bossScale(m.generation + (next ? 1 : 0));
    look.level = bossLookLevel(m.generation + (next ? 1 : 0));
    return look;
  }

  /** 展台用：不看缩圈的时间表，直接说下一代几秒后到、落在哪（null = 按规则）。 */
  arrivalOverride: { readonly seconds: number; readonly x: number; readonly z: number } | null = null;
  private readonly arrival = { seconds: -1, x: 0, z: 0 };
  /** 下一代首领还有几秒出现、出现在哪（和规则层、和 fx.ts 的预兆同一个算法：老家还在安全区里就在老家，否则在安全区的圆心）。 */
  private arrivalOf(state: MatchState): { readonly seconds: number; readonly x: number; readonly z: number } {
    const out = this.arrival, ticks = bossRespawnTicks(state), boss = bossMonster(state);
    out.seconds = ticks < 0 || boss === undefined ? -1 : ticks / TICKS_PER_SECOND;
    if (boss === undefined) return out;
    const c = state.circle, inside = (boss.homeX - c.cx) ** 2 + (boss.homeZ - c.cz) ** 2 <= c.radius * c.radius;
    out.x = inside ? boss.homeX : c.cx;
    out.z = inside ? boss.homeZ : c.cz;
    return out;
  }

  /** 首领这一帧在喷火吗（给 dragon-fire.ts）；取走首领这一帧做的几件大事（给特效和镜头）。 */
  get breath(): BossBreath | null {
    return this.tierModels.breath;
  }
  takeBossCues(): readonly BossCue[] {
    return this.tierModels.takeCues();
  }

  /**
   * 首领由美术模型画时的头顶标签高度：清单里写的 labelHeight（没写就用占位首领的 4.4 米）× 这一代的放大倍数。
   * 只换记录里的 height，不碰任何实体，也不建各级热度的占位网格。
   */
  private bossModelLabel(scale: number): MonsterModel {
    const key = Math.round(scale * 1000);
    let model = this.bossModelLabels.get(key);
    if (model === undefined) {
      const base = this.bossLooks[0]!.model;
      model = { ...base, height: (this.tierModels.labelHeight(BOSS_TIER) ?? base.height) * scale };
      this.bossModelLabels.set(key, model);
    }
    return model;
  }

  /** 普通怪由美术模型画时的头顶标签：清单里写了 labelHeight 的按它（兽人、狼的模型比占位造型矮大半米），没写的照旧用占位造型的高度。 */
  private tierModelLabel(tier: number): MonsterModel {
    const k = this.poolIndex(tier);
    let model = this.tierModelLabels[k];
    if (model === undefined) {
      const base = this.models[k]!.model;
      model = { ...base, height: this.tierModels.labelHeight(tier) ?? base.height };
      this.tierModelLabels[k] = model;
    }
    return model;
  }

  /** 某一档的身体池现在有多少个身体（测试用）。 */
  poolSize(tier: number): number {
    return this.pools[this.poolIndex(tier)]!.all.length;
  }

  /**
   * 新的一局：按这局的怪物表重建记录，身体全部收回池子并藏起来，池子大小按这局的怪物表对齐
   * （每档 = min(池子上限, 这一档的怪物数)；首领没有上限，每只一套）。
   */
  beginMatch(state: MatchState): void {
    this.match = state;
    this.tierModels.reset();
    // 身体可能还停在上一局的位置、还显示着甚至闪着白：全部收回藏好，等新一局的怪进了画面再发出去。
    // 不这样做的话，上一局的模型会作为“幽灵”留在原地。
    for (const p of this.monsters) this.release(p);
    const counts = this.pools.map(() => 0);
    for (const m of state.monsters) counts[this.poolIndex(m.tier)]! += 1;
    this.pools.forEach((pool, k) => {
      const size = Math.min(MONSTER_BODY_POOL[k] ?? Infinity, counts[k]!);
      while (pool.all.length < size) {
        const body = this.spawn(pool.source);
        pool.all.push(body);
        pool.free.push(body);
      }
      while (pool.all.length > size) {
        const body = pool.all.pop()!;
        pool.free.splice(pool.free.indexOf(body), 1);
        this.despawn(body);
      }
    });
    this.monsters.length = 0;
    for (const m of state.monsters) {
      this.monsters.push({
        model: this.pools[this.poolIndex(m.tier)]!.source.model, pool: this.poolIndex(m.tier), drawn: false, body: null, prevX: m.x, prevZ: m.z, yaw: m.yaw, stride: 0, hitAt: -9, flashFrom: -9, flashUntil: -9, hold: createHold(),
        wasAlive: true, bornAt: -9, x: m.x, y: this.field.sample(m.x, m.z), z: m.z, resting: false, stale: false, fresh: true,
      });
    }
    if (this.rank.length < state.monsters.length) this.rank = new Float64Array(state.monsters.length);
    this.lastWrites = 0;
    this.lastShown = 0;
    this.lastOverflow = 0;
    this.totalOverflow = 0;
    this.peakWanted.length = 0;
    for (let k = 0; k < this.pools.length; k += 1) this.peakWanted.push(0);
  }

  /** 模拟走一步之前调用：记下这一步之前的位置，画面在两步之间插值。 */
  captureBeforeStep(state: MatchState): void {
    this.match = state;
    const count = Math.min(this.monsters.length, state.monsters.length);
    for (let i = 0; i < count; i += 1) {
      const m = state.monsters[i]!, p = this.monsters[i]!;
      p.prevX = m.x;
      p.prevZ = m.z;
    }
  }

  /** 模拟事件：哪只怪挨打了就闪白 + 鼓一下。 */
  onEvent(event: SimEvent, now: number): void {
    if (event.type !== 'attack' || event.targetKind !== 'monster' || event.dodged) return;
    const p = this.monsters[event.targetId];
    if (p === undefined) return;
    const at = now + (this.match === null ? 0 : hitLag(event, this.match));
    p.hitAt = at;
    p.flashFrom = at;
    p.flashUntil = flashEnd(at, event.crit);
  }

  /** 这只怪的动作和朝向“顿”一下（见 impact.ts 的 requestHold）。 */
  hold(id: number, now: number, seconds: number, delay: number): void {
    const p = this.monsters[id];
    if (p !== undefined) requestHold(p.hold, now, seconds, delay);
  }

  /** 每帧在 update 之前调：把每种怪平时的样子和闪白的样子在 (x, y, z) 的地底下先画一遍，免得第一次露面时整个画面定住（见 model-monster-layer.ts 的 BODY_WARM_FRAMES）。 */
  warmUp(x: number, y: number, z: number): void {
    this.tierModels.warmUp(x, y, z);
    // 占位身体挨打闪白用的是另一个材质（怪太多、模型名额用满时才会见到），也先画一遍。
    // 只是借池子里最后才会轮到的那个空闲身体露个面，不从池子里拿走：真有怪要用它，updateOne 会照常摆位置、换材质。
    if (this.warmLeft <= 0) return;
    const body = this.pools[0]?.free[0];
    if (body === undefined) return;
    this.warmLeft -= 1;
    this.show(body, this.warmLeft > 0);
    this.flash(body, this.warmLeft > 0);
    this.world.set(body.root, Transform, { pos: this.warmLeft > 0 ? [x, y - WARM_DEPTH, z] : [0, -500, 0], scale: [WARM_SCALE, WARM_SCALE, WARM_SCALE] }).unwrap();
  }

  /**
   * 每帧调用。alpha = 离下一步还差多少（0～1），dt = 这一帧的秒数，now = 画面时间（秒），
   * (focusX, focusZ) = 镜头盯着的位置，afterEnd = 比赛结束后又过了多少秒（没结束传 0），
   * range = 离焦点多远以内算“画面里”（米）；圆里但在画面上下边缘以外的（见 inGroundView）也不算。
   *
   * 分两遍：第一遍扫全部怪（每只只做几次比较），定下这一帧哪些怪要画，不画的把身体收回池子；
   * 第二遍按档位发身体（池子不够时近的优先；自己（self-id.ts）正在打的那只排在最前，它的身体不会被抢走）并摆姿势。
   */
  update(state: MatchState, alpha: number, dt: number, now: number, focusX: number, focusZ: number, afterEnd = 0, range = MONSTER_VIEW_RANGE): void {
    const frozen = state.phase !== 'running';
    const simTime = (state.tick - 1 + alpha) / TICKS_PER_SECOND + afterEnd;
    this.lastWrites = 0;
    this.lastShown = 0;
    this.lastOverflow = 0;
    const rank = this.rank;
    for (const pool of this.pools) pool.wanted.length = 0;
    const count = Math.min(this.monsters.length, state.monsters.length);
    // 自己正在打的那只怪：池子再挤也要画（它头上还挂着血条）。
    const self = state.fighters[selfId()];
    const targetId = self !== undefined && self.alive && self.targetKind === 'monster' ? self.targetId : -1;
    /** 第 i 只怪这一帧不由美术模型画：记下要不要占位身体（要的进 wanted，第二遍再发）。inView = 在不在画面里。 */
    const placeholder = (i: number, inView: boolean): void => {
      const m = state.monsters[i]!, p = this.monsters[i]!;
      p.drawn = false;
      // 刚从美术模型交还回来的：头顶标签的高度换回占位造型的（首领的在 dressBoss 里换）。
      if (m.tier < BOSS_TIER) p.model = this.models[p.pool]!.model;
      // 死了又活过来 = 重生：记下时间，摆姿势时播“弹出来”。
      if (m.alive && !p.wasAlive) p.bornAt = now;
      p.wasAlive = m.alive;
      const distSq = (m.x - focusX) ** 2 + (m.z - focusZ) ** 2;
      // 要画的：画面里活着的，和画面里正在爆开的。死透了、死在画面外、走出画面的都不画。
      const popping = !m.alive && m.deathTick >= 0 && simTime - m.deathTick / TICKS_PER_SECOND <= MONSTER_POP_SECONDS;
      if (!inView || !(m.alive || popping)) {
        this.park(m, p);
        return;
      }
      rank[i] = i === targetId ? -1 : p.body === null ? distSq : Math.max(0, Math.sqrt(distSq) - KEEP_BODY_BIAS) ** 2;
      this.pools[p.pool]!.wanted.push(i);
    };
    for (let i = 0; i < count; i += 1) {
      const m = state.monsters[i]!, p = this.monsters[i]!;
      // 有美术模型的怪由模型层来画：占位身体不用了，还给池子。没有模型时这一行什么也不做，照旧走下面的占位画法。
      // 首领多传一份“这一代的外观”（多大、多热、出场多久），模型层照着放大、换材质、播出场。
      const bossLook = m.tier >= BOSS_TIER ? this.bossModelLook(m, state, m.deathTick < 0 ? Infinity : simTime - m.deathTick / TICKS_PER_SECOND) : undefined;
      const coming = bossLook !== undefined && !m.alive && bossLook.arriveIn >= 0;
      // 在圆里、但在画面上下边缘以外的怪谁也不用画：传给模型层的范围改成 0，它就会把占着的模型让出来给画面里的怪。
      // 首领翼展十几米：身子出了画面边，翅膀还在画面里，所以多留一圈（BOSS_VIEW_MARGIN）；镜头在画面边上来回时它也不会一下子冒出来。
      const dx = (coming ? bossLook.arriveX : m.x) - focusX, dz = (coming ? bossLook.arriveZ : m.z) - focusZ;
      const reach = bossLook === undefined ? range : range + BOSS_VIEW_MARGIN;
      const inView = bossLook === undefined ? inGroundView(dx, dz, range) : inGroundView(dx, Math.sign(dz) * Math.max(0, Math.abs(dz) - BOSS_VIEW_MARGIN), reach);
      if (this.tierModels.drive(m, p, alpha, dt, now, simTime, frozen, focusX, focusZ, inView ? reach : 0, bossLook)) {
        this.release(p);
        p.drawn = true;
        // 头顶标签跟着这一代的个头抬高（占位画法里这一步在 dressBoss 做，模型接管后走不到那里）。
        p.model = bossLook === undefined ? this.tierModelLabel(m.tier) : this.bossModelLabel(bossLook.scale);
        // 它的模型是从另一只怪手里换来的，而那只这一帧已经处理过了（编号在前）：当帧就给那只排上占位身体，不然它会空一帧、闪一下。
        // 编号在后的还没轮到，走到它时自己会排。
        const evicted = this.tierModels.evicted;
        if (evicted >= 0 && evicted < i) placeholder(evicted, true);
        continue;
      }
      placeholder(i, inView);
    }
    for (let k = 0; k < this.pools.length; k += 1) {
      const pool = this.pools[k]!;
      const wanted = pool.wanted;
      if (wanted.length > (this.peakWanted[k] ?? 0)) this.peakWanted[k] = wanted.length;
      if (wanted.length > pool.all.length) {
        // 这一档要画的比池子多：按离焦点的距离排，近的留下，远的那几只这一帧不画（已经拿着身体的也要让出来）。
        wanted.sort((a, b) => rank[a]! - rank[b]! || a - b);
        this.lastOverflow += wanted.length - pool.all.length;
        for (let k = pool.all.length; k < wanted.length; k += 1) {
          const m = state.monsters[wanted[k]!]!, p = this.monsters[wanted[k]!]!;
          this.park(m, p);
          // 它还在画面里，头顶标签可能还要用它的位置：高度也跟上。
          p.y = this.field.sample(m.x, m.z);
        }
        wanted.length = pool.all.length;
      }
      for (const id of wanted) {
        const p = this.monsters[id]!;
        if (p.body === null) {
          // 上面已经把不画的都收回来了，所以这里一定拿得到。
          p.body = pool.free.pop()!;
          p.fresh = true;
        }
        p.drawn = true;
        this.updateOne(state.monsters[id]!, p, p.body, alpha, dt, now, simTime, frozen);
      }
      this.lastShown += wanted.length;
    }
    this.totalOverflow += this.lastOverflow;
  }

  dispose(): void {
    this.tierModels.dispose();
    this.monsters.length = 0;
    for (const pool of this.pools) {
      for (const body of pool.all.splice(0)) this.despawn(body);
      pool.free.length = 0;
    }
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }

  /** 这只怪这一帧不画：身体还给池子；记录里的位置跟着模拟走（头顶标签 / 状态标记还会读），并记一笔“位置过期”。 */
  private park(m: Monster, p: MonsterPuppet): void {
    this.release(p);
    p.x = m.x;
    p.z = m.z;
    p.stale = true;
  }

  /** 把这只怪用着的身体藏好、还给池子（没有就什么也不做）。 */
  private release(p: MonsterPuppet): void {
    const body = p.body;
    if (body === null) return;
    p.body = null;
    p.resting = false;
    this.show(body, false);
    this.flash(body, false);
    this.pools[p.pool]!.free.push(body);
  }

  private spawn(source: Uploaded): MonsterBody {
    const world = this.world;
    const root = world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0] } },
        { component: MeshFilter, data: { assetHandle: source.body } },
        { component: MeshRenderer, data: { materials: [source.material] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: true, receive: true } },
      )
      .unwrap();
    let glow: EntityHandle | null = null;
    let shadow: EntityHandle | null = null;
    if (source.glow !== null && source.model.glow !== undefined) {
      const pivot = source.model.glow.pivot;
      glow = world
        .spawn(
          { component: Transform, data: { pos: [pivot[0], pivot[1], pivot[2]] } },
          { component: ChildOf, data: { parent: root } },
          { component: MeshFilter, data: { assetHandle: source.glow } },
          { component: MeshRenderer, data: { materials: [this.materials.glow] } },
          // 写“跟随父级”：写成 visible 会盖过隐藏的根，死了就藏不住了。
          { component: Visibility, data: { state: VisibilityStateValue.inherited } },
          { component: ShadowParticipation, data: { cast: false, receive: false } },
        )
        .unwrap();
      // 有光环的就是首领：个头大、站在焦岩的王座石台上，脚下垫一个软阴影圆片把它“压”在地上。
      shadow = world
        .spawn(
          { component: Transform, data: { pos: [0, -500, 0], scale: [BOSS_SHADOW_RADIUS, 1, BOSS_SHADOW_RADIUS] } },
          { component: MeshFilter, data: { assetHandle: this.shadowMesh } },
          { component: MeshRenderer, data: { materials: [this.materials.blobShadow] } },
          { component: Visibility, data: { state: VisibilityStateValue.hidden } },
          { component: ShadowParticipation, data: { cast: false, receive: false } },
        )
        .unwrap();
    }
    this.meshEntityCount += 1 + (glow === null ? 0 : 1) + (shadow === null ? 0 : 1);
    return { root, glow, shadow, material: source.material, look: 0, shown: false, flashing: false };
  }

  private despawn(p: MonsterBody): void {
    // 删根实体会连带删掉挂在它下面的光环；软阴影不挂在根下面，要单独删。
    this.world.despawn(p.root).unwrap();
    if (p.shadow !== null) this.world.despawn(p.shadow).unwrap();
    this.meshEntityCount -= 1 + (p.glow === null ? 0 : 1) + (p.shadow === null ? 0 : 1);
  }

  private show(p: MonsterBody, shown: boolean): void {
    if (p.shown === shown) return;
    p.shown = shown;
    const state = shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden;
    this.world.set(p.root, Visibility, { state }).unwrap();
    if (p.shadow !== null) this.world.set(p.shadow, Visibility, { state }).unwrap();
  }

  private flash(p: MonsterBody, on: boolean): void {
    if (on === p.flashing) return;
    p.flashing = on;
    this.world.set(p.root, MeshRenderer, { materials: [on ? this.materials.flash : p.material] }).unwrap();
  }

  /** 给一只“这一帧要画、已经拿到身体”的怪摆姿势。 */
  private updateOne(m: Monster, p: MonsterPuppet, body: MonsterBody, alpha: number, frame: number, now: number, simTime: number, frozen: boolean): void {
    const dt = heldStep(p.hold, now, frame);
    const deadFor = m.alive ? -1 : simTime - m.deathTick / TICKS_PER_SECOND;
    const bornAge = now - p.bornAt;
    // 首领：先让身体跟上这一代的样子（网格、大小、标签高度）；出场也比小怪慢。
    const isBoss = body.glow !== null;
    const size = isBoss ? this.dressBoss(m, p, body) : 1;
    const spawnPop = isBoss ? BOSS_SPAWN_POP_SECONDS : MONSTER_SPAWN_POP_SECONDS;
    const attackAge = heldAge(p.hold, now, m.lastAttackTick < 0 ? 9 : simTime - m.lastAttackTick / TICKS_PER_SECOND);
    const hitAge = now - p.hitAt;
    const moveSpeed = frozen ? 0 : m.moveSpeed;
    const rig = p.model.rig;
    const idle = m.alive && moveSpeed === 0 && attackAge > 0.6 && hitAge > HIT_PUNCH_SECONDS + 0.05 && bornAge > spawnPop + 0.05;
    // 站着也要一直动的：棘妖（晃）和头顶有光环的首领（光环转）。
    const alwaysMoving = rig === 'slime' || isBoss;
    if (idle && p.resting && !p.stale && !p.fresh && !alwaysMoving) return;

    const jumped = p.fresh || p.stale || Math.hypot(m.x - p.prevX, m.z - p.prevZ) > 12;
    p.x = jumped ? m.x : p.prevX + (m.x - p.prevX) * alpha;
    p.z = jumped ? m.z : p.prevZ + (m.z - p.prevZ) * alpha;
    p.y = this.field.sample(p.x, p.z);
    p.yaw = jumped ? m.yaw : p.yaw + angleDelta(p.yaw, m.yaw) * (1 - Math.exp(-16 * dt));
    if (!frozen) p.stride += moveSpeed * dt * 1.5;
    p.fresh = false;
    p.stale = false;
    this.show(body, true);
    this.flash(body, deadFor >= 0 || (now >= p.flashFrom && now < p.flashUntil));

    const run = Math.min(1, moveSpeed / Math.max(1, m.speed));
    // stretch = 保持体积的竖向拉伸（< 1 压扁变宽，> 1 拉长变瘦）；sx / sy / sz 是在它之上额外乘的。
    let stretch = 1;
    let sx = 1, sy = 1, sz = 1;
    let lift = 0, forward = 0, pitch = 0, roll = 0;
    if (rig === 'slime') {
      // 弹跳：落地压到 0.75（变宽），腾空拉到 1.25（变瘦）；站着时只是轻轻地晃。
      const wobble = Math.sin(now * (3 + run * 6) + m.id * 1.7);
      stretch *= 1 + wobble * (0.06 + run * 0.19);
      lift = Math.max(0, wobble) * run * 0.12;
      pitch = 0.12 * run;
      roll = wobble * 0.1 * run;
      if (attackAge >= 0 && attackAge < 0.3) {
        // 扑：整团往前抻长再弹回。
        const lunge = Math.sin((attackAge / 0.3) * Math.PI);
        stretch *= 1 - lunge * 0.22;
        sz *= 1 + lunge * 0.5;
        forward = lunge * 0.22;
      }
    } else if (rig === 'quadruped') {
      // 跑：上下颠 + 左右晃 + 身体前后伸缩 ±8%。
      const gait = Math.sin(p.stride * 1.3);
      lift = Math.abs(gait) * 0.12 * run;
      roll = gait * 0.07 * run;
      sz *= 1 + gait * 0.08 * run;
      stretch *= 1 - gait * 0.04 * run;
      if (attackAge >= 0 && attackAge < 0.34) {
        // 扑咬：先往后坐一下（压低），再抬起前半身往前蹿。
        const sit = attackAge < 0.09 ? smooth(attackAge / 0.09) : 1 - smooth((attackAge - 0.09) / 0.06);
        const lunge = attackAge < 0.09 ? 0 : Math.sin(((attackAge - 0.09) / 0.25) * Math.PI);
        stretch *= 1 - sit * 0.16;
        sz *= 1 + lunge * 0.16;
        lift += lunge * 0.26;
        pitch = sit * 0.1 - lunge * 0.4;
        forward = lunge * 0.65 - sit * 0.18;
      }
    } else {
      // 巨人（灰疤兽人 / 烬鳞龙裔 / 烬冠禁卫 / 首领）：慢、重。走路左右摇，每一步落地时身体沉一下再弹回。
      const gait = Math.sin(p.stride * 0.55);
      const step = Math.abs(gait);
      roll = gait * 0.07 * run;
      lift = step * 0.08 * run;
      stretch *= 1 - (1 - step) * 0.06 * run;
      if (attackAge >= 0 && attackAge < 0.5) {
        if (attackAge < 0.3) {
          // 抬手慢：慢慢后仰、拔高。
          const wind = smooth(attackAge / 0.3);
          pitch = -0.3 * wind;
          stretch *= 1 + 0.08 * wind;
        } else {
          // 砸下快：一下子前倾到底、压扁，再弹回。
          const settle = 1 - smooth((attackAge - 0.3) / 0.2);
          pitch = 0.46 * settle;
          stretch *= 1 - 0.16 * settle;
        }
      }
    }
    // 挨打：整个鼓一下，同时“压扁 → 拉长 → 回正”。
    if (hitAge >= 0 && hitAge < HIT_PUNCH_SECONDS) {
      const u = hitAge / HIT_PUNCH_SECONDS;
      const puff = 1 + 0.05 * (1 - u);
      stretch *= u < 0.4 ? 0.74 + 0.41 * (u / 0.4) : 1.15 - 0.15 * smooth((u - 0.4) / 0.6);
      sx *= puff;
      sy *= puff;
      sz *= puff;
    }
    // 重生：从 0 弹到 1.15 倍再回到 1（首领的新一代用同一条曲线，只是慢得多）。
    if (deadFor < 0 && bornAge >= 0 && bornAge < spawnPop) {
      const k = Math.max(0.02, popIn(bornAge / spawnPop));
      sx *= k;
      sy *= k;
      sz *= k;
    }
    // 死亡：先拍扁鼓胀，再往上一抽、缩没。
    let fade = 1;
    if (deadFor >= 0) {
      const t = deadFor / MONSTER_POP_SECONDS;
      stretch = 1;
      if (t < 0.4) {
        const k = smooth(t / 0.4);
        sx = sz = 1 + 0.45 * k;
        sy = 1 - 0.4 * k;
      } else {
        const k = smooth((t - 0.4) / 0.6);
        fade = 1 - k * 0.97;
        sx = sz = 1.45 * fade;
        sy = (0.6 + 0.9 * k) * fade;
      }
      pitch = 0;
      roll = 0;
      lift = 0;
      forward = 0;
    }
    // 写实比例下挤压拉伸只保留一小部分（第 4 轮是卡通的弹性）；死亡那一下不走这里。
    stretch = 1 + (stretch - 1) * STRETCH_KEEP;
    const wide = 1 / Math.sqrt(Math.max(0.05, stretch));
    // size = 首领这一代的放大倍数（其他怪是 1）：整只一起放大，往前蹿 / 抬起的距离也跟着放大。
    sx *= wide * size;
    sy *= stretch * size;
    sz *= wide * size;
    forward *= size;
    lift *= size;
    this.world
      .set(body.root, Transform, {
        pos: [p.x + Math.sin(p.yaw) * forward, p.y + lift, p.z + Math.cos(p.yaw) * forward],
        quat: eulerQuat(pitch, p.yaw, roll),
        scale: [sx, sy, sz],
      })
      .unwrap();
    this.lastWrites += 1;
    p.resting = idle;
    if (body.glow !== null && p.model.glow !== undefined) {
      const pivot = p.model.glow.pivot;
      // 火光跟着身体，不转；只有很轻的明暗呼吸（整体略微胀缩）。
      const breathe = 1 + Math.sin(now * 2.2) * 0.012;
      this.world.set(body.glow, Transform, { pos: [pivot[0], pivot[1], pivot[2]], quat: [0, 0, 0, 1], scale: [breathe, breathe, breathe] }).unwrap();
    }
    if (body.shadow !== null) {
      const r = BOSS_SHADOW_RADIUS * fade * size;
      this.world.set(body.shadow, Transform, { pos: [p.x, p.y + BLOB_SHADOW_LIFT, p.z], quat: groundTilt(this.field, p.x, p.z, 1.5), scale: [r, 1, r] }).unwrap();
    }
  }
}

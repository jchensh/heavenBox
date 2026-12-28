/**
 * 怪物的美术模型层：某一档怪的槽位有模型时，镜头附近的这一档怪改用美术模型；没有时什么也不做。
 * monster-view.ts 在处理每只怪的最开头调一次 drive：返回 true = 这只怪这一帧由美术模型画（它自己那套占位画法整段跳过，占位身体还给身体池）。
 *
 * 怪很多（一局一千五百多只），带骨骼的模型每个都要几十个实体，所以：
 *  - 只给“镜头看得见的、活着或正在倒下的”怪配模型，走远 / 死透了就把模型收回池子给别的怪用；
 *  - 每一档最多同时摆 maxInstances 个（manifest.ts 里填），超出的那几只继续用占位模型——宁可混着显示，也不掉帧。
 *    池子满了时近的优先：走近了的怪把离镜头最远那只的模型换过来用，免得脚边正在打的那只反而是占位样子。
 *  - 档位 → 槽位按 MONSTER_TIER_SLOTS（下标 = 档位 - 1，五档普通怪 + 首领）：每档只认自己的槽位，
 *    所以棘妖的模型只画棘妖；哪一档的模型没到货或者加载失败，那一档就一直走占位画法。
 * 位置插值、朝向追赶和占位画法用同一套算法，头顶标签读的 p.x / p.y / p.z 照常更新。只读规则状态，绝不改它。
 *
 * 首领（烬冠古龙）会换代，这一层也要跟上（以前只有占位首领会变，换成美术模型后每一代都长一个样）。
 * monster-view.ts 按“第几代”算好 BossModelLook 传进来，这里照着做三件事：
 *  - 整体放大（和占位首领同一个倍数，同样封顶）；
 *  - 出场：新的一代在画面里出现时，从很小长到这一代的大小（“从地里拔起来”，和占位首领同一条曲线、同样的时长）；
 *  - 烧得更旺：把模型自带的材质复制一份，自发光调亮、底色往烧红的铁色靠（bossHeatValues）。
 *    第 1 代用模型原样，不建材质；之后每一级热度是 1 个材质，记在材质预算里。热度材质是向登记处“借”的（按使用计数）：
 *    换到新的一级时借新的、还旧的，模型收回池子（首领死透了 / 走出镜头 / 新的一局）时也还。
 *    场上只有一只首领，所以同一刻最多留着 1 个热度材质（以前是建过的全留着，最多 levels - 1 = 4 个）。
 * 古龙第 3 版（2026-12-23）起还有三件事，都只是画面：下一代出现前的最后几秒从天上飞下来（arrive，代替“从地里拔起来”），
 * 落地后、和每次刚盯上人时吼一声（roar），喷火 / 砸地 / 落地 / 怒吼的时刻报给特效和镜头（breath / takeCues）。
 * 倒地：播完 death 再躺 MONSTER_DEATH_LINGER 秒，模型收回藏好；下一代出现时再拿出来，动作从头播。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import type { AssetHandle } from '@forgeax/engine/types';
import { monsterTierSlot, TICKS_PER_SECOND } from '../sim/config.ts';
import type { Monster } from '../sim/types.ts';
import { oneShotSeconds, pickAnimState, type AnimChoice, type ClipTable } from './clip-map.ts';
import { boneWorldPoint } from './bone-world.ts';
import { createHold, heldAge, heldStep, type Hold } from './impact.ts';
import type { Rgb, Vec3 } from './mesh-kit.ts';
import { turnToward, type ModelInstance, type NodeMesh } from './model-instance.ts';
import { acquireModelRegistry, type MaterialBaseValues, type ModelRegistryLease } from './model-registry.ts';
import { MONSTER_TIER_SLOTS, type ModelSlotId } from './model-slots.ts';
import type { HeightField } from './terrain-mesh.ts';
import { popIn } from './toon-motion.ts';

/** 倒地动作播完后再躺多久才消失（秒）。 */
export const MONSTER_DEATH_LINGER = 0.6;
/** 池子满了时，新来的怪要比占着模型的那只近这么多米才换（不留余量的话，两只离得差不多的怪会每帧来回抢）。 */
export const MODEL_SWAP_MARGIN = 5;
/**
 * 预热：每种怪拿一个备用的模型，缩到很小，在镜头正下方的地底下先画 BODY_WARM_FRAMES 帧平时的样子，再画 FLASH_WARM_FRAMES 帧挨打闪白的样子。
 * 两样的网格不同，要各编一套着色器。引擎画一帧之前，画面里只要有一样东西的着色器或贴图没好，就把整帧扣住不画（游戏和血条照走）：
 *  - 不预热平时的样子：第一次走近兽人、禁卫、古龙时，整个画面定住 0.3～1.2 秒，机器忙时更久（制作人 2026-12-28 报的“往中心走画面卡住、血条和人分离”；
 *    棘妖和狼一开局就在画面里，所以只有越往里的怪越明显）；
 *  - 不预热闪白的样子：第一次挨打时卡一下。
 * 以后加新的怪、新的材质、新的光影，只要它不是一开局就在画面里，都要这样先露一次面；体积热雾的在 throne-mood.ts。
 */
export const BODY_WARM_FRAMES = 120;
export const FLASH_WARM_FRAMES = 60;
export const WARM_SCALE = 0.02;
export const WARM_DEPTH = 4;

/**
 * 首领这一代的外观（monster-view.ts 按 Monster.generation 算好传进来；普通怪不传）。
 * 倍数和级别的算法只有一份，在 monster-view.ts（bossScale / bossLookLevel），占位首领和美术模型共用。
 */
export interface BossModelLook {
  /** 整体放大多少倍（第 1 代是 1）。 */
  scale: number;
  /** 第几级热度（0 = 模型原样）和一共几级。 */
  level: number;
  levels: number;
  /** 出场（从很小长到这一代的大小）要多少秒。 */
  spawnSeconds: number;
  /** 首领死着的时候：离下一代出现还有多少秒、出现在哪；不会再来为 -1。模型有 arrive 动作时，最后那几秒播“从天而降”（上面的 scale / level 那时已经是下一代的）。 */
  arriveIn: number;
  arriveX: number;
  arriveZ: number;
}

/** 首领盯上人就吼一声：两次怒吼至少隔这么多秒（出了追击范围又回来，不会一直吼）。 */
export const BOSS_ROAR_COOLDOWN = 12;
/** 喷火那段动作里，火从第几秒喷到第几秒（嘴张开到合上；第 0.07 秒伤害已经结算）。 */
export const BREATH_FROM = 0.05;
export const BREATH_TO = 1.12;
/** 停喷以后火要多久收干净（秒）。 */
export const BREATH_FADE = 0.14;
/** 人立拍地：前爪第几秒砸到地上；从天而降：后脚第几秒着地。画面在这一刻放震荡波、抖一下镜头。 */
export const SLAM_AT = 0.085;
export const LAND_AT = 2.05;

/** 首领做了一件“有分量”的事：给特效和镜头用，只影响画面。 */
export interface BossCue {
  readonly kind: 'slam' | 'land' | 'roar';
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly scale: number;
}
/** 首领正在喷火：嘴在哪、朝哪喷（单位向量）、喷了多久。 */
export interface BossBreath {
  readonly at: Vec3;
  readonly dir: Vec3;
  readonly age: number;
  readonly scale: number;
}

/** 首领最热的那一级：自发光亮度 = 模型自带的 ×(1 + 这个数)。画面是 HDR 的，越亮泛光越明显。 */
export const BOSS_HEAT_EMISSIVE = 1.5;
/** 首领最热的那一级：底色（会和贴图相乘）从白色往这个颜色靠 BOSS_HEAT_TINT_MIX 这么多（线性色，偏烧红的铁）。 */
export const BOSS_HEAT_TINT: Rgb = [1, 0.5, 0.36];
export const BOSS_HEAT_TINT_MIX = 0.55;

/**
 * 纯函数：首领某一级热度的材质要改哪几个数。heat = 0～1（0 = 原样）；base = 模型自带的数值。
 * 只做乘法：贴图、法线、粗糙度都不动，所以鳞片的细节还在，只是整体更红、火光更亮。
 * 模型没有自发光（文件里没写 emissive）时只改底色。
 */
export function bossHeatValues(base: MaterialBaseValues, heat: number): Record<string, unknown> {
  const h = Math.min(1, Math.max(0, Number.isFinite(heat) ? heat : 0));
  const k = h * BOSS_HEAT_TINT_MIX;
  const color = base.baseColor ?? [1, 1, 1, 1];
  const values: Record<string, unknown> = {
    baseColor: [0, 1, 2].map((i) => (color[i] ?? 1) * (1 + (BOSS_HEAT_TINT[i]! - 1) * k)).concat(color[3] ?? 1),
  };
  if (base.emissive !== undefined) values['emissiveIntensity'] = (base.emissiveIntensity ?? 1) * (1 + BOSS_HEAT_EMISSIVE * h);
  return values;
}

/** monster-view 的怪物记录里，这一层要用到的那几项（占位身体由 monster-view 自己收回，这里不碰实体）。 */
export interface MonsterPuppetLike {
  prevX: number;
  prevZ: number;
  yaw: number;
  hitAt: number;
  /** 闪白从什么时候到什么时候；正在“顿”的那一下（impact.ts）。不给 = 没有。 */
  readonly flashFrom?: number;
  readonly flashUntil?: number;
  readonly hold?: Hold;
  wasAlive: boolean;
  /** 最近一次“死了又活过来”的画面时间（秒）：首领的出场动画从这一刻算起。 */
  bornAt: number;
  x: number;
  y: number;
  z: number;
  stale: boolean;
}

interface Entry {
  readonly instance: ModelInstance;
  fresh: boolean;
  attackTick: number;
  attackCount: number;
  /** 用着它的那只怪离镜头焦点多远（米）；正在倒地的填 -1（倒到一半不能换走）。 */
  away: number;
  /** 这个实例现在挂着第几级热度的材质（0 = 模型自带的；只有首领会变）。大于 0 = 正借着那一级的变体材质。 */
  heat: number;
  /** 首领：最近一次开始怒吼的时间、上一帧有没有盯着人、正在（或刚刚）从天而降、已经报过的那几件事（见 BossCue）。 */
  roarAt: number;
  hadTarget: boolean;
  flew: boolean;
  cue: string;
}

const NO_HOLD = createHold();

interface Pool {
  readonly slotId: ModelSlotId;
  readonly free: Entry[];
  readonly used: Map<number, Entry>;
  total: number;
}

const smooth = (t: number): number => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};

export class MonsterModelLayer {
  private readonly lease: ModelRegistryLease;
  private readonly pools = new Map<ModelSlotId, Pool>();
  /** 最近一次 drive 里，模型被换走的那只怪的编号（-1 = 没有）。monster-view.ts 读它，好让那只怪当帧就换上占位身体。 */
  evicted = -1;
  /** 首领这一帧有没有在喷火（dragon-fire.ts 读）；和这一帧发生的几件事（royale.pack.ts 每帧取走）。 */
  breath: BossBreath | null = null;
  private cues: BossCue[] = [];
  /** 预热用着的模型（每种怪一个，还要画几帧）；画完还给池子，记录留着免得重来。 */
  private readonly warming = new Map<ModelSlotId, { readonly entry: Entry; left: number }>();

  constructor(
    private readonly world: World,
    assets: AssetRegistry,
    private readonly field: HeightField,
  ) {
    this.lease = acquireModelRegistry(world, assets);
  }

  /** 现在有几只怪在用美术模型（测试 / 调试用）。 */
  get count(): number {
    let n = 0;
    for (const pool of this.pools.values()) n += pool.used.size;
    return n;
  }

  instanceOf(tier: number, monsterId: number): ModelInstance | null {
    return this.pools.get(MONSTER_TIER_SLOTS[monsterTierSlot(tier, MONSTER_TIER_SLOTS.length)]!)?.used.get(monsterId)?.instance ?? null;
  }

  /** 这一档的模型头顶标签该挂多高（清单里的 labelHeight）；没写就是 null = 沿用占位造型的高度。 */
  labelHeight(tier: number): number | null {
    return this.lease.registry.resolved(MONSTER_TIER_SLOTS[monsterTierSlot(tier, MONSTER_TIER_SLOTS.length)]!)?.labelHeight ?? null;
  }

  /** 取走这一帧首领做的事。 */
  takeCues(): readonly BossCue[] {
    return this.cues.length === 0 ? this.cues : this.cues.splice(0);
  }

  /** 新的一局：模型全部收回池子（怪的编号和档位会重排）。 */
  reset(): void {
    this.breath = null;
    this.cues.length = 0;
    for (const pool of this.pools.values()) {
      for (const entry of pool.used.values()) this.park(pool, entry);
      pool.used.clear();
    }
  }

  private park(pool: Pool, entry: Entry): void {
    entry.instance.setShown(false);
    // 藏起来的首领不需要热度材质：换回自带的、把借的还掉；下次拿出来时 heat 是 0，会按那时的级别重新借。
    this.undressHeat(pool.slotId, entry, true);
    pool.free.push(entry);
  }

  private poolOf(slotId: ModelSlotId): Pool {
    let pool = this.pools.get(slotId);
    if (pool === undefined) {
      pool = { slotId, free: [], used: new Map(), total: 0 };
      this.pools.set(slotId, pool);
    }
    return pool;
  }

  /** 池子没满就新建一个模型（算进池子的总数）；满了 / 建不出来返回 undefined。 */
  private grow(pool: Pool, max: number): Entry | undefined {
    if (pool.total >= max) return undefined;
    const instance = this.lease.registry.create(pool.slotId);
    if (instance === null) return undefined;
    pool.total += 1;
    return { instance, fresh: true, attackTick: -1, attackCount: 0, away: 0, heat: 0, roarAt: -99, hadTarget: false, flew: false, cue: '' };
  }

  /** 闪白时这个节点换上的网格。 */
  private flashMesh(slotId: ModelSlotId, node: string, source: NodeMesh): AssetHandle<'mesh'> | null {
    const { variant, tints } = this.lease.registry.flashPlan(slotId, source.slots);
    return this.lease.registry.tintedMesh(slotId, node, source, variant, tints);
  }

  /** 每帧调一次，(x, y, z) = 镜头正在看的地面。见 BODY_WARM_FRAMES；六种怪都画完以后什么也不做。 */
  warmUp(x: number, y: number, z: number): void {
    const registry = this.lease.registry;
    for (const slotId of MONSTER_TIER_SLOTS) {
      if (!registry.ready(slotId)) continue;
      let warm = this.warming.get(slotId);
      if (warm === undefined) {
        // 借的是池子里的名额，所以同屏最多几个模型、占多少实体都不变。
        const pool = this.poolOf(slotId);
        const entry = pool.free.pop() ?? this.grow(pool, registry.resolved(slotId)!.maxInstances);
        if (entry === undefined) continue;
        registry.prebuildFlash(slotId, entry.instance);
        warm = { entry, left: BODY_WARM_FRAMES + FLASH_WARM_FRAMES };
        this.warming.set(slotId, warm);
      }
      if (warm.left <= 0) continue;
      const { instance } = warm.entry;
      // 轮到画闪白的样子，提亮的网格还在排队预建：先接着画平时的样子，等它建好。
      if (warm.left === FLASH_WARM_FRAMES + 1 && registry.tintPrebuildPending > 0) continue;
      warm.left -= 1;
      if (warm.left <= 0) {
        this.park(this.poolOf(slotId), warm.entry);
        continue;
      }
      if (!instance.isShown) {
        // 摆成站着的姿势就行，不用一直算动作。
        instance.driver?.step({ state: 'idle', age: -1, base: 'idle' }, 0);
        instance.applyAnimation();
      }
      if (warm.left <= FLASH_WARM_FRAMES) instance.setFlash((node, source) => this.flashMesh(slotId, node, source));
      instance.setShown(true);
      instance.place(x, y - WARM_DEPTH, z, 0, 0, WARM_SCALE);
    }
  }

  /** 池子满了：把离镜头最远的那只怪的模型让出来（它改用占位模型，编号记在 evicted）。没有比 away 远出 MODEL_SWAP_MARGIN 米的就不让，返回 undefined。 */
  private takeFarthest(pool: Pool, away: number): Entry | undefined {
    let id = -1, farthest = away + MODEL_SWAP_MARGIN;
    for (const [other, entry] of pool.used) if (entry.away > farthest) [id, farthest] = [other, entry.away];
    if (id < 0) return undefined;
    this.park(pool, pool.used.get(id)!);
    pool.used.delete(id);
    this.evicted = id;
    return pool.free.pop();
  }

  /** 槽位中途失效（某个实例建不出来）：这一档已经建好的模型全部拆掉，交还给占位画法。不拆的话，摆出来的那几个会定在原地，和占位身体叠着画。 */
  private retire(slotId: ModelSlotId): void {
    const pool = this.pools.get(slotId);
    if (pool === undefined) return;
    this.pools.delete(slotId);
    // 正在预热的那个不在池子里，单独拆。
    const warm = this.warming.get(slotId);
    this.warming.delete(slotId);
    if (warm !== undefined && warm.left > 0) warm.entry.instance.dispose();
    for (const entry of [...pool.used.values(), ...pool.free]) {
      this.undressHeat(slotId, entry, false);
      entry.instance.dispose();
    }
  }

  /**
   * 每帧每只怪调一次，参数和 monster-view 的 updateOne 一样。
   * 返回 true = 由美术模型画（调用方要把占位身体收回池子）；false = 照旧走占位画法。
   * boss = 首领这一代的外观（只有首领传；见 BossModelLook）。
   */
  drive(m: Monster, p: MonsterPuppetLike, alpha: number, dt: number, now: number, simTime: number, frozen: boolean, focusX: number, focusZ: number, range: number, boss?: BossModelLook): boolean {
    const slotId = MONSTER_TIER_SLOTS[monsterTierSlot(m.tier, MONSTER_TIER_SLOTS.length)]!;
    const registry = this.lease.registry;
    this.evicted = -1;
    if (boss !== undefined) this.breath = null;
    if (!registry.ready(slotId)) {
      this.retire(slotId);
      return false;
    }
    const slot = registry.resolved(slotId)!;
    const table = registry.clipTable(slotId)!;
    const pool = this.poolOf(slotId);
    let entry = pool.used.get(m.id);
    const deadFor = m.alive ? -1 : m.deathTick < 0 ? Infinity : simTime - m.deathTick / TICKS_PER_SECOND;
    // 下一代首领快到了：规则层里它还死着，画面上先从天上飞下来，正好在它出现的那一步落稳。上一代还没倒完的（两件事挨得太近）就不飞了。
    const dying = deadFor >= 0 && deadFor <= oneShotSeconds(table, 'death') + MONSTER_DEATH_LINGER;
    const flight = oneShotSeconds(table, 'arrive');
    const arriving = boss !== undefined && !m.alive && !dying && boss.arriveIn >= 0 && boss.arriveIn < flight;
    const away = arriving ? Math.hypot(boss.arriveX - focusX, boss.arriveZ - focusZ) : Math.hypot(m.x - focusX, m.z - focusZ);
    const near = away < range;
    // 走远了 / 死透了：模型还给池子，这只怪交回 monster-view（它会按自己的规则决定画不画占位身体）。
    if (!near || (deadFor >= 0 && !dying && !arriving)) {
      if (entry !== undefined) {
        pool.used.delete(m.id);
        this.park(pool, entry);
      }
      return false;
    }
    if (entry === undefined) {
      // 已经死了的不再新配模型（倒地动作只给本来就在用模型的怪播）。
      if (!m.alive && !arriving) return false;
      entry = pool.free.pop() ?? this.grow(pool, slot.maxInstances);
      entry ??= this.takeFarthest(pool, away);
      if (entry === undefined) return false;
      entry.fresh = true;
      entry.instance.driver?.reset();
      entry.roarAt = -99;
      entry.hadTarget = m.targetFighterId >= 0;
      entry.flew = false;
      pool.used.set(m.id, entry);
    }
    entry.away = m.alive ? away : -1;
    // 告诉 monster-view“占位画法的位置是过期的”（以后交还时它会从头摆一遍）；占位身体由它在 drive 返回 true 后收回。
    p.stale = true;
    // 死了又活过来（首领的新一代、小怪重生）并且是在画面里：记下时间，首领据此播出场。
    // 在画面外活过来的由 monster-view 记（那时这里已经提前返回了），等镜头过去时早就过了出场的时间，不会再播。
    if (m.alive && !p.wasAlive) p.bornAt = now;
    p.wasAlive = m.alive;

    const jumped = entry.fresh || Math.hypot(m.x - p.prevX, m.z - p.prevZ) > 12;
    p.x = arriving ? boss.arriveX : jumped ? m.x : p.prevX + (m.x - p.prevX) * alpha;
    p.z = arriving ? boss.arriveZ : jumped ? m.z : p.prevZ + (m.z - p.prevZ) * alpha;
    p.y = this.field.sample(p.x, p.z);
    // 动作这一帧该走多少秒：“顿”住时是 0，动作和朝向都停着，位置照走。
    const hold = p.hold ?? NO_HOLD, step = heldStep(hold, now, dt), shownDeadFor = heldAge(hold, now, deadFor);
    p.yaw = jumped ? m.yaw : turnToward(p.yaw, m.yaw, step);
    entry.fresh = false;

    if (m.lastAttackTick !== entry.attackTick) {
      entry.attackTick = m.lastAttackTick;
      entry.attackCount += 1;
    }
    if (boss !== undefined) {
      if (arriving) entry.flew = true;
      else if (m.alive && !frozen) {
        // 刚落地，或者刚盯上人（离上一次够久）：吼一声。
        if ((entry.flew && p.bornAt === now) || (m.targetFighterId >= 0 && !entry.hadTarget && now - entry.roarAt > BOSS_ROAR_COOLDOWN)) entry.roarAt = now;
        entry.hadTarget = m.targetFighterId >= 0;
      } else if (dying) entry.flew = false;
    }
    const moveSpeed = frozen ? 0 : m.moveSpeed;
    const choice = pickAnimState(
      {
        deadFor: shownDeadFor,
        stunned: m.alive && !frozen && m.stunTicks > 0,
        looting: false,
        whirlAge: 9,
        attackAge: heldAge(hold, now, m.lastAttackTick < 0 ? 9 : simTime - m.lastAttackTick / TICKS_PER_SECOND),
        hitAge: heldAge(hold, now, now - p.hitAt),
        dashing: false,
        roarAge: m.alive ? heldAge(hold, now, now - entry.roarAt) : -1,
        arriveAge: arriving ? flight - boss.arriveIn : -1,
        moveSpeed,
      },
      table,
    );
    const instance = entry.instance;
    let tilt = 0;
    if (instance.driver !== null) {
      const result = instance.driver.step(choice, step, Math.min(1.8, Math.max(0.5, moveSpeed / slot.runSpeed)), entry.attackCount, instance.overlayStates);
      instance.applyAnimation();
      if (result.codeTilt) tilt = -smooth(shownDeadFor / 0.3) * 1.5;
    } else if (choice.state === 'death') {
      tilt = -smooth(shownDeadFor / 0.3) * 1.5;
    }
    let size = 1;
    if (boss !== undefined) {
      // 首领：这一代的大小；刚出场的那一小会儿从很小长上来（先冲到 1.15 倍再落回，和占位首领同一条曲线）。
      size = boss.scale;
      const bornAge = now - p.bornAt;
      if (m.alive && bornAge >= 0 && bornAge < boss.spawnSeconds && !entry.flew) size *= Math.max(0.02, popIn(bornAge / boss.spawnSeconds));
      if (entry.heat !== boss.level) this.dressHeat(slotId, entry, boss);
    }
    instance.setFlash(now >= (p.flashFrom ?? -9) && now < (p.flashUntil ?? 0) ? (node, source) => this.flashMesh(slotId, node, source) : null);
    instance.setShown(true);
    instance.place(p.x, p.y, p.z, p.yaw, tilt, size);
    if (boss !== undefined) this.bossActs(entry, table, choice, p, size);
    return true;
  }

  /** 首领这一帧在喷火吗、有没有刚砸地 / 刚落地 / 刚开口吼（每件事只报一次）。只看动作放到哪了，不碰规则。 */
  private bossActs(entry: Entry, table: ClipTable, choice: AnimChoice, p: MonsterPuppetLike, scale: number): void {
    const { state, age } = choice;
    const list = table.byState[state];
    const clip = list.length === 0 ? '' : table.clips[list[(state === 'attack' ? entry.attackCount : 0) % list.length]!]!.name;
    const kind = clip === 'attack_slam' && age >= SLAM_AT ? 'slam' : state === 'arrive' && age >= LAND_AT ? 'land' : state === 'roar' && clip !== '' && age >= 0.35 ? 'roar' : null;
    const key = kind === null ? '' : `${kind}${kind === 'slam' ? entry.attackTick : kind === 'roar' ? entry.roarAt : 0}`;
    // 出手 / 落地之后很久才第一次看到（镜头刚转过来）的不补。
    if (kind !== null && key !== entry.cue && age < (kind === 'slam' ? SLAM_AT : kind === 'land' ? LAND_AT : 0.35) + 0.3) this.cues.push({ kind, x: p.x, z: p.z, yaw: p.yaw, scale });
    if (kind !== null || state === 'idle' || state === 'run') entry.cue = key;
    if (clip !== 'attack_breath' || age < BREATH_FROM || age > BREATH_TO + BREATH_FADE) return;
    const world = this.world;
    const jaw = entry.instance.nodes.get('jaw'), head = entry.instance.nodes.get('head');
    if (jaw === undefined || head === undefined) return;
    // 上颚尖和下颚尖的中间就是嘴；嘴角（下颌骨的根）指向它的方向就是喷的方向。骨骼自己的 +Y 顺着骨头。
    const hinge = boneWorldPoint(world, jaw, [0, 0, 0]), low = boneWorldPoint(world, jaw, [0, 0.8, 0]), high = boneWorldPoint(world, head, [0, 0.8, 0]);
    const at: Vec3 = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2];
    const d: Vec3 = [at[0] - hinge[0], at[1] - hinge[1], at[2] - hinge[2]];
    // 不许往天上喷，也不许直直地喷进脚下的地里：往下 4～20 度。
    const flat = Math.hypot(d[0], d[2]) || 1, pitch = Math.min(-0.07, Math.max(-0.35, Math.atan2(d[1], flat)));
    this.breath = { at, dir: [(d[0] / flat) * Math.cos(pitch), Math.sin(pitch), (d[2] / flat) * Math.cos(pitch)], age, scale };
  }

  /**
   * 给首领的模型换上这一级热度的材质（0 级 = 换回模型自带的）。只在级别变了的时候调一次。
   * 材质建不出来（比如文件里的材质读不到）就保持原样，不影响别的。
   */
  private dressHeat(slotId: ModelSlotId, entry: Entry, boss: BossModelLook): void {
    const registry = this.lease.registry;
    const heat = boss.level / Math.max(1, boss.levels - 1);
    const old = entry.heat;
    for (const name of Object.keys(registry.resolved(slotId)?.materials ?? {})) {
      // 先借新的一级、挂上，再还旧的一级：网格上挂着的始终是还没归还的材质。
      const handle = boss.level <= 0 ? null : registry.acquireVariant(slotId, name, `boss-heat-${boss.level}`, (base) => bossHeatValues(base, heat));
      // 留一行日志（每换一次级别走到这里一次）：无界面截图的控制台记录里能看出“首领没有变红”是不是因为材质没建出来。
      if (boss.level > 0 && handle === null) console.warn(`[models] ${slotId}：第 ${boss.level} 级热度的材质（${name}）没建出来，首领保持模型原来的颜色`);
      entry.instance.setMaterial(name, handle);
      if (old > 0) registry.releaseVariant(slotId, name, `boss-heat-${old}`);
    }
    entry.heat = boss.level;
  }

  /** 把借着的热度材质还掉。reset = 同时把网格上的材质换回模型自带的（实例还要继续用时）；实例马上要拆就不用换。 */
  private undressHeat(slotId: ModelSlotId, entry: Entry, reset: boolean): void {
    if (entry.heat <= 0) return;
    const registry = this.lease.registry;
    for (const name of Object.keys(registry.resolved(slotId)?.materials ?? {})) {
      if (reset) entry.instance.setMaterial(name, null);
      registry.releaseVariant(slotId, name, `boss-heat-${entry.heat}`);
    }
    entry.heat = 0;
  }

  dispose(): void {
    for (const slotId of [...this.pools.keys()]) this.retire(slotId);
    this.lease.release();
  }
}

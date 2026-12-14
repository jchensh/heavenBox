/**
 * 怪物的美术模型层：某一档怪的槽位有模型时，镜头附近的这一档怪改用美术模型；没有时什么也不做。
 * monster-view.ts 在处理每只怪的最开头调一次 drive：返回 true = 这只怪这一帧由美术模型画（它自己那套占位画法整段跳过）。
 *
 * 怪很多（一局三百多只），带骨骼的模型每个都要几十个实体，所以：
 *  - 只给“镜头看得见的、活着或正在倒下的”怪配模型，走远 / 死透了就把模型收回池子给别的怪用；
 *  - 每一档最多同时摆 maxInstances 个（manifest.ts 里填），超出的那几只继续用占位模型——宁可混着显示，也不掉帧。
 * 位置插值、朝向追赶和占位画法用同一套算法，头顶标签读的 p.x / p.y / p.z 照常更新。只读规则状态，绝不改它。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { TICKS_PER_SECOND } from '../sim/config.ts';
import type { Monster } from '../sim/types.ts';
import { oneShotSeconds, pickAnimState } from './clip-map.ts';
import { turnToward, type ModelInstance } from './model-instance.ts';
import { acquireModelRegistry, type ModelRegistryLease } from './model-registry.ts';
import { MONSTER_TIER_SLOTS, type ModelSlotId } from './model-slots.ts';
import type { HeightField } from './terrain-mesh.ts';

/** 倒地动作播完后再躺多久才消失（秒）。 */
export const MONSTER_DEATH_LINGER = 0.6;

/** monster-view 的木偶里，这一层要用到的那几项。 */
export interface MonsterPuppetLike {
  readonly root: EntityHandle;
  readonly shadow: EntityHandle | null;
  shown: boolean;
  prevX: number;
  prevZ: number;
  yaw: number;
  hitAt: number;
  wasAlive: boolean;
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
}

interface Pool {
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
    return this.pools.get(MONSTER_TIER_SLOTS[tier - 1]!)?.used.get(monsterId)?.instance ?? null;
  }

  /** 新的一局：模型全部收回池子（怪的编号和档位会重排）。 */
  reset(): void {
    for (const pool of this.pools.values()) {
      for (const entry of pool.used.values()) this.park(pool, entry);
      pool.used.clear();
    }
  }

  private park(pool: Pool, entry: Entry): void {
    entry.instance.setShown(false);
    pool.free.push(entry);
  }

  /**
   * 每帧每只怪调一次，参数和 monster-view 的 updateOne 一样。
   * 返回 true = 由美术模型画（占位模型已藏起来）；false = 照旧走占位画法。
   */
  drive(m: Monster, p: MonsterPuppetLike, alpha: number, dt: number, now: number, simTime: number, frozen: boolean, focusX: number, focusZ: number, range: number): boolean {
    const slotId = MONSTER_TIER_SLOTS[Math.min(MONSTER_TIER_SLOTS.length, Math.max(1, m.tier)) - 1]!;
    const registry = this.lease.registry;
    if (!registry.ready(slotId)) return false;
    const slot = registry.resolved(slotId)!;
    const table = registry.clipTable(slotId)!;
    let pool = this.pools.get(slotId);
    if (pool === undefined) {
      pool = { free: [], used: new Map(), total: 0 };
      this.pools.set(slotId, pool);
    }
    let entry = pool.used.get(m.id);
    const deadFor = m.alive ? -1 : m.deathTick < 0 ? Infinity : simTime - m.deathTick / TICKS_PER_SECOND;
    const near = Math.hypot(m.x - focusX, m.z - focusZ) < range;
    // 走远了 / 死透了：模型还给池子，这只怪交回 monster-view（它会按自己的规则把占位模型藏好）。
    if (!near || deadFor > oneShotSeconds(table, 'death') + MONSTER_DEATH_LINGER) {
      if (entry !== undefined) {
        pool.used.delete(m.id);
        this.park(pool, entry);
      }
      return false;
    }
    if (entry === undefined) {
      // 已经死了的不再新配模型（倒地动作只给本来就在用模型的怪播）。
      if (!m.alive) return false;
      entry = pool.free.pop();
      if (entry === undefined && pool.total < slot.maxInstances) {
        const instance = registry.create(slotId);
        if (instance !== null) {
          pool.total += 1;
          entry = { instance, fresh: true, attackTick: -1, attackCount: 0 };
        }
      }
      if (entry === undefined) return false;
      entry.fresh = true;
      entry.instance.driver?.reset();
      pool.used.set(m.id, entry);
    }
    // 占位模型藏起来，并告诉 monster-view“它现在是藏着的、位置是过期的”（以后交还时它会从头摆一遍）。
    if (p.shown) {
      this.world.set(p.root, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
      if (p.shadow !== null) this.world.set(p.shadow, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
      p.shown = false;
    }
    p.stale = true;
    p.wasAlive = m.alive;

    const jumped = entry.fresh || Math.hypot(m.x - p.prevX, m.z - p.prevZ) > 12;
    p.x = jumped ? m.x : p.prevX + (m.x - p.prevX) * alpha;
    p.z = jumped ? m.z : p.prevZ + (m.z - p.prevZ) * alpha;
    p.y = this.field.sample(p.x, p.z);
    p.yaw = jumped ? m.yaw : turnToward(p.yaw, m.yaw, dt);
    entry.fresh = false;

    if (m.lastAttackTick !== entry.attackTick) {
      entry.attackTick = m.lastAttackTick;
      entry.attackCount += 1;
    }
    const moveSpeed = frozen ? 0 : m.moveSpeed;
    const choice = pickAnimState(
      {
        deadFor,
        stunned: m.alive && !frozen && m.stunTicks > 0,
        looting: false,
        whirlAge: 9,
        attackAge: m.lastAttackTick < 0 ? 9 : simTime - m.lastAttackTick / TICKS_PER_SECOND,
        hitAge: now - p.hitAt,
        dashing: false,
        moveSpeed,
      },
      table,
    );
    const instance = entry.instance;
    let tilt = 0;
    if (instance.driver !== null) {
      const result = instance.driver.step(choice, dt, Math.min(1.8, Math.max(0.5, moveSpeed / slot.runSpeed)), entry.attackCount, instance.overlayStates);
      instance.applyAnimation();
      if (result.codeTilt) tilt = -smooth(deadFor / 0.3) * 1.5;
    } else if (choice.state === 'death') {
      tilt = -smooth(deadFor / 0.3) * 1.5;
    }
    instance.setShown(true);
    instance.place(p.x, p.y, p.z, p.yaw, tilt);
    return true;
  }

  dispose(): void {
    for (const pool of this.pools.values()) {
      for (const entry of pool.used.values()) entry.instance.dispose();
      for (const entry of pool.free) entry.instance.dispose();
    }
    this.pools.clear();
    this.lease.release();
  }
}

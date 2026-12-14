/**
 * 战士的美术模型层：槽位 character.hero 有模型时，每个战士改用美术模型，占位木偶藏起来；没有时什么也不做。
 * actor-view.ts 每帧对每个战士调一次 drive（在它算完位置之后），其余逻辑（位置插值、镜头、标签、脚下软阴影）仍然归 actor-view。
 *
 * 这一层负责：
 *  - 模型跟着战士的位置和朝向走；死了播完倒地动作再躺一会儿才消失；
 *  - 从规则状态选动画（站 / 跑 / 砍 / 受击 / 倒地 / 突进 / 回旋斩 / 搜刮 / 眩晕，缺片段时的退路见 clip-map.ts）；
 *    边跑边砍 / 边跑边挨打时腿继续跑、上半身播攻击 / 受击（清单里的 overlay，见 model-instance.ts 的遮罩）；
 *    攻击片段从“出手那一刻”（规则层结算伤害的同一拍）开始播，所以片段的命中帧必须在最开头（docs/asset-list.md 3.2）；
 *  - 队伍色：team_cloth 材质染成这个战士的队伍色；
 *  - 装备：四个部位各按品质显示对应那一套的节点（没穿就全藏），金属 / 镶边按品质染色，烬冠档慢慢轮换颜色。
 * 只读规则状态，绝不改它。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { TICKS_PER_SECOND } from '../sim/config.ts';
import type { Fighter } from '../sim/types.ts';
import { oneShotSeconds, pickAnimState } from './clip-map.ts';
import type { ModelInstance } from './model-instance.ts';
import { acquireModelRegistry, type ModelRegistryLease } from './model-registry.ts';
import { GEAR_SLOT_KEYS, gearNodeFor, gearNodeNames, type ModelSlotId } from './model-slots.ts';
import { gearRarity, wornRarity } from './rarity-look.ts';

const SLOT: ModelSlotId = 'character.hero';
/** 倒地动作播完后再躺多久才消失（秒）。 */
export const HERO_DEATH_LINGER = 1.0;

/** actor-view 的木偶里，这一层要用到的那几项。 */
export interface HeroPuppetLike {
  readonly root: EntityHandle;
  shown: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly hitAt: number;
}

interface Hero {
  readonly instance: ModelInstance;
  /** 上一帧看到的占位木偶：换了木偶、或它又被显示出来时要重新藏。 */
  root: EntityHandle | null;
  placeholderShown: boolean | null;
  /** 四个部位现在显示的节点和染的颜色档。 */
  readonly node: (string | null)[];
  readonly tint: number[];
  attackTick: number;
  attackCount: number;
}

const smooth = (t: number): number => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};

export class HeroModelLayer {
  private readonly lease: ModelRegistryLease;
  private readonly heroes = new Map<number, Hero>();

  constructor(
    private readonly world: World,
    assets: AssetRegistry,
  ) {
    this.lease = acquireModelRegistry(world, assets);
  }

  /** 现在有几个战士在用美术模型（测试 / 调试用）。 */
  get count(): number {
    return this.heroes.size;
  }

  instanceOf(fighterId: number): ModelInstance | null {
    return this.heroes.get(fighterId)?.instance ?? null;
  }

  /**
   * 每帧每个战士调一次。返回 true = 这个战士由美术模型画（占位木偶已藏起来）；false = 没有模型，照旧画占位木偶。
   * dt = 这一帧的秒数，now = 画面时间，simTime = 规则时间（秒），frozen = 比赛已结束。
   */
  drive(f: Fighter, p: HeroPuppetLike, dt: number, now: number, simTime: number, frozen: boolean): boolean {
    const registry = this.lease.registry;
    if (!registry.ready(SLOT)) return false;
    const slot = registry.resolved(SLOT)!;
    const table = registry.clipTable(SLOT)!;
    let hero = this.heroes.get(f.id);
    if (hero === undefined) {
      const instance = registry.create(SLOT);
      if (instance === null) return false;
      hero = { instance, root: null, placeholderShown: null, node: GEAR_SLOT_KEYS.map(() => null), tint: GEAR_SLOT_KEYS.map(() => -9), attackTick: -1, attackCount: 0 };
      this.heroes.set(f.id, hero);
      if (slot.gear !== null) for (const name of gearNodeNames(slot.gear)) instance.setNodeVisible(name, false);
      for (const rule of slot.tints) if (rule.by === 'team') instance.setMaterial(rule.material, registry.tint(SLOT, rule.material, 'team', f.id));
    }
    const instance = hero.instance;

    // 把占位木偶藏起来（actor-view 每次把它重新显示出来，这里就再藏一次）。
    if (hero.root !== p.root) {
      hero.root = p.root;
      hero.placeholderShown = null;
    }
    if (p.shown && hero.placeholderShown !== true) this.world.set(p.root, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
    hero.placeholderShown = p.shown;

    const deadFor = f.alive ? -1 : f.deathTick < 0 ? Infinity : simTime - f.deathTick / TICKS_PER_SECOND;
    if (deadFor > oneShotSeconds(table, 'death') + HERO_DEATH_LINGER) {
      instance.setShown(false);
      return true;
    }

    // 装备：活着的时候才跟着换（死后装备进了遗物，倒地期间保持死前的样子）。
    if (f.alive && slot.gear !== null) {
      for (let s = 0; s < GEAR_SLOT_KEYS.length; s += 1) {
        const rarity = gearRarity(f.gear, s);
        const node = gearNodeFor(slot.gear, GEAR_SLOT_KEYS[s]!, rarity, (name) => instance.hasNode(name));
        const tint = rarity < 0 ? -1 : wornRarity(rarity, now, s);
        if (node !== hero.node[s]) {
          if (hero.node[s] !== null) instance.setNodeVisible(hero.node[s]!, false);
          if (node !== null) instance.setNodeVisible(node, true);
          hero.node[s] = node;
          hero.tint[s] = -9;
        }
        if (node !== null && tint !== hero.tint[s]) {
          hero.tint[s] = tint;
          for (const rule of slot.tints) if (rule.by !== 'team') instance.setMaterial(rule.material, registry.tint(SLOT, rule.material, rule.by, tint), node);
        }
      }
    }

    const attackAge = f.lastAttackTick < 0 ? 9 : simTime - f.lastAttackTick / TICKS_PER_SECOND;
    const whirlAge = f.lastWhirlwindTick < 0 ? 9 : simTime - f.lastWhirlwindTick / TICKS_PER_SECOND;
    if (f.lastAttackTick !== hero.attackTick) {
      hero.attackTick = f.lastAttackTick;
      hero.attackCount += 1;
    }
    const live = deadFor < 0 && !frozen;
    const moveSpeed = frozen ? 0 : f.moveSpeed;
    const choice = pickAnimState(
      { deadFor, stunned: live && f.stunTicks > 0, looting: live && f.looting !== null, whirlAge, attackAge, hitAge: now - p.hitAt, dashing: live && f.dashTicks > 0, moveSpeed },
      table,
    );
    let spin = 0;
    let tilt = 0;
    if (instance.driver !== null) {
      const result = instance.driver.step(choice, dt, Math.min(1.8, Math.max(0.5, moveSpeed / slot.runSpeed)), hero.attackCount, instance.overlayStates);
      instance.applyAnimation();
      // 文件里没有对应片段时的退路：回旋斩由代码转两圈，倒地由代码向后放倒。
      if (result.codeSpin) spin = smooth(whirlAge / 0.5) * Math.PI * 4;
      if (result.codeTilt) tilt = -smooth(deadFor / 0.4) * 1.5;
    } else {
      if (choice.state === 'whirlwind') spin = smooth(whirlAge / 0.5) * Math.PI * 4;
      if (choice.state === 'death') tilt = -smooth(deadFor / 0.4) * 1.5;
    }
    instance.setShown(true);
    instance.place(p.x, p.y, p.z, p.yaw + spin, tilt);
    return true;
  }

  dispose(): void {
    for (const hero of this.heroes.values()) hero.instance.dispose();
    this.heroes.clear();
    this.lease.release();
  }
}

/**
 * 战士的美术模型层：槽位 character.hero 有模型时，每个战士改用美术模型，占位木偶藏起来（actor-view.ts 随后把它的部件实体删掉，不占预算）；没有时什么也不做。
 * actor-view.ts 每帧对每个战士调一次 drive（在它算完位置之后），其余逻辑（位置插值、镜头、标签、脚下软阴影）仍然归 actor-view。
 *
 * 这一层负责：
 *  - 模型跟着战士的位置和朝向走；死了播完倒地动作再躺一会儿才消失；
 *  - 从规则状态选动画（站 / 跑 / 砍 / 受击 / 倒地 / 突进 / 回旋斩 / 搜刮 / 眩晕，缺片段时的退路见 clip-map.ts）；
 *    边跑边砍 / 边跑边挨打时腿继续跑、上半身播攻击 / 受击（清单里的 overlay，见 model-instance.ts 的遮罩）；
 *    攻击片段从“出手那一刻”（规则层结算伤害的同一拍）开始播，所以片段的命中帧必须在最开头（docs/asset-list.md 3.2）；
 *  - 队伍色：team_cloth 材质（裙片、盾）染成这个战士的队伍色，8 个人 8 种颜色，玩家自己（0 号）也染；
 *  - 装备：四个部位各按品质显示对应那一套的节点（没穿就全藏；该用的那一套文件里还没有就退到低一套），金属 / 镶边按品质染色，烬冠档慢慢轮换颜色；
 *    品质色材质是向登记处“借”的（按使用计数）：穿上 / 轮到这一档时借，换下 / 轮走 / 人消失 / 模型拆掉时还。
 *    全场没人穿的那一档，材质当场归还，不占材质预算；再有人穿时重新建一份（颜色一样）。队伍色 8 个全程都在用，不走这一套；
 *  - “变强了”鼓一下：换上更强的装备 / 升阶位时，actor-view 算好的放大倍数（powerPopScale）也乘到模型上。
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
  /**
   * 四个部位现在显示的节点和染的颜色档。
   * tint[s] ≥ 0 = 这个部位正借着那一档的品质色材质（金属 + 镶边各一份），挂在 node[s] 上；-9 = 没借。
   * 借和还必须成对：只通过下面的 dress / undress / strip / releaseGear 改这两项。
   */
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
   * dt = 这一帧的秒数，now = 画面时间，simTime = 规则时间（秒），frozen = 比赛已结束，
   * pop = “变强了”鼓一下的放大倍数（actor-view 的 powerPopScale，平时是 1；只在活着时用，倒地的人不鼓）。
   */
  drive(f: Fighter, p: HeroPuppetLike, dt: number, now: number, simTime: number, frozen: boolean, pop = 1): boolean {
    const registry = this.lease.registry;
    if (!registry.ready(SLOT)) {
      // 槽位中途失效（比如某个实例建不出来，整个槽位被标成 failed）：这个战士已经摆出来的模型实例拆掉，交还给占位木偶。
      // 拆掉而不是藏起来：藏着的实例照样占“带网格的实体”预算（每人 6 个），而这时木偶的部件又全部建回来了。
      // 槽位以后要是恢复了，下一帧会重新建实例，装备和队伍色按那时身上穿的重新摆。
      // 这个战士借着的品质色材质随实例一起还掉（没别人穿这一档的话当场归还）。
      // （模型自带的材质和 8 个队伍色由登记处管，到登记处拆除时才归还——这种少见的情况下材质数会超过预算，只在控制台提示。）
      const gone = this.heroes.get(f.id);
      if (gone !== undefined) {
        this.releaseGear(gone);
        gone.instance.dispose();
        this.heroes.delete(f.id);
      }
      return false;
    }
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
      // 躺够了，人消失：身上借着的品质色这时才还（躺着期间一直保持死前的样子）。
      // 装备节点一并藏回去、换回自带材质，实例回到“刚建好、什么都没穿”的状态；重开一局时按新身上穿的重新摆。
      this.strip(hero);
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
          // 换了节点（脱下 / 换了一套造型）：旧节点上借的那一档先还掉。
          this.undress(hero, s);
          if (node !== null) instance.setNodeVisible(node, true);
          hero.node[s] = node;
        }
        // 换了品质 / 烬冠档轮到下一种颜色：借新的一档、还旧的一档（dress 里先换后还）。
        if (node !== null && tint !== hero.tint[s]) this.dress(hero, s, tint);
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
    instance.place(p.x, p.y, p.z, p.yaw + spin, tilt, deadFor < 0 ? pop : 1);
    return true;
  }

  /**
   * 给第 s 个部位（已经显示着的节点 hero.node[s]）换上第 tint 档的品质色。
   * 顺序很要紧：先借新的、挂到网格上，再还旧的——任何时候网格上挂着的都是还没归还的材质。
   * 烬冠档每 0.67 秒轮一次颜色，就是在这里每次借 2 个、还 2 个（金属 + 镶边）。不做“晚一点再还”：
   * 一来建一个染色材质只是复制一份参数，这个频率花不了什么；二来留着不还的话，一个穿烬冠的人就会把 6 档颜色（12 个材质）长期占住，回收就白做了。
   */
  private dress(hero: Hero, s: number, tint: number): void {
    const registry = this.lease.registry;
    const node = hero.node[s] ?? null;
    if (node === null) return;
    const old = hero.tint[s]!;
    for (const rule of registry.resolved(SLOT)?.tints ?? []) {
      if (rule.by !== 'rarity-metal' && rule.by !== 'rarity-trim') continue;
      hero.instance.setMaterial(rule.material, registry.acquireTint(SLOT, rule.material, rule.by, tint), node);
      if (old >= 0) registry.releaseTint(SLOT, rule.material, rule.by, old);
    }
    hero.tint[s] = tint;
  }

  /** 第 s 个部位把借着的品质色还掉：先把节点上的材质换回模型自带的（节点这时是藏着的 / 马上要藏，看不出来），再还。没借就什么也不做。 */
  private undress(hero: Hero, s: number): void {
    const old = hero.tint[s]!;
    if (old < 0) return;
    const registry = this.lease.registry;
    const node = hero.node[s] ?? null;
    for (const rule of registry.resolved(SLOT)?.tints ?? []) {
      if (rule.by !== 'rarity-metal' && rule.by !== 'rarity-trim') continue;
      if (node !== null) hero.instance.setMaterial(rule.material, null, node);
      registry.releaseTint(SLOT, rule.material, rule.by, old);
    }
    hero.tint[s] = -9;
  }

  /** 四个部位全部脱掉（节点藏起来、材质换回自带的、借的品质色全还）：人消失时用。已经脱光了再调什么也不做。 */
  private strip(hero: Hero): void {
    for (let s = 0; s < GEAR_SLOT_KEYS.length; s += 1) {
      const node = hero.node[s] ?? null;
      if (node === null) continue;
      hero.instance.setNodeVisible(node, false);
      this.undress(hero, s);
      hero.node[s] = null;
    }
  }

  /** 实例马上要拆掉时用：只还材质，不再去动实体。 */
  private releaseGear(hero: Hero): void {
    const registry = this.lease.registry;
    for (let s = 0; s < GEAR_SLOT_KEYS.length; s += 1) {
      const old = hero.tint[s]!;
      if (old < 0) continue;
      for (const rule of registry.resolved(SLOT)?.tints ?? []) if (rule.by === 'rarity-metal' || rule.by === 'rarity-trim') registry.releaseTint(SLOT, rule.material, rule.by, old);
      hero.tint[s] = -9;
    }
  }

  /** 现在一共有几个“部位”借着品质色材质（测试 / 调试用；每个部位借金属 + 镶边各一份）。 */
  get dressedSlots(): number {
    let n = 0;
    for (const hero of this.heroes.values()) for (const tint of hero.tint) if (tint >= 0) n += 1;
    return n;
  }

  dispose(): void {
    for (const hero of this.heroes.values()) {
      this.releaseGear(hero);
      hero.instance.dispose();
    }
    this.heroes.clear();
    this.lease.release();
  }
}

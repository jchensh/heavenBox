/**
 * 战士的美术模型层：槽位 character.hero 有模型时，每个战士改用美术模型，占位木偶藏起来（actor-view.ts 随后把它的部件实体删掉，不占预算）；没有时什么也不做。
 * actor-view.ts 每帧对每个战士调一次 drive（在它算完位置之后），其余逻辑（位置插值、镜头、标签、脚下软阴影）仍然归 actor-view。
 *
 * 这一层负责：
 *  - 模型跟着战士的位置和朝向走；死了播完倒地动作再躺一会儿才消失；
 *  - 从规则状态选动画（站 / 跑 / 砍 / 受击 / 倒地 / 突进 / 回旋斩 / 搜刮 / 眩晕，缺片段时的退路见 clip-map.ts）；
 *    边跑边砍 / 边跑边挨打时腿继续跑、上半身播攻击 / 受击（清单里的 overlay，见 model-instance.ts 的遮罩）；
 *    攻击片段从“出手那一刻”（规则层结算伤害的同一拍）开始播，所以片段的命中帧必须在最开头（docs/asset-list.md 3.2）；
 *    职业技能有前摇：前摇里播到命中帧为止，放出来那一刻正好打下去（clip-map.ts 的 skillAction）；血契的钢刃回旋放出来以后整个人转一圈；
 *  - 队伍色：team_cloth 材质（裙片、盾、职业的标志件；雾影的斗篷是它自己那块 team_cloth_mist）染成这个战士的队伍色，8 个人 8 种颜色，玩家自己（单机是 0 号，联机见 self-id.ts）也染；
 *  - 装备：四个部位各按品质显示对应那一套的节点（没穿就全藏；该用的那一套文件里还没有就退到低一套），金属 / 镶边按品质染色，烬冠档慢慢轮换颜色；
 *  - 职业：有职业的人穿自己职业的武器、头盔、铠甲，标志件和武器一直显示（没装备武器就画成旧铁色），不带盾；规则在清单的 classes（model-slots.ts 的 ClassDressRule）。
 *    别的职业的节点整个收起来（model-instance.ts 的 stowNodes），不占实体；换了职业当帧重新配。文件里没有职业节点时，和没有职业的人一样；
 *  - 染色怎么落到画面上（登记处的 tintPlan 定）：队伍色、装备金属色、不发光的镶边色（第 0 档）写在网格副本的顶点色里——
 *    节点换上“这一队 / 这一档”的那份网格，材质用模型自带的，不占材质预算；网格副本由登记处留着（建了就留到拆除，换色只是换网格句柄）。
 *    会发光的镶边（第 1 档以上）还得靠材质：这种染色材质是向登记处“借”的（按使用计数）——穿上 / 轮到这一档时借，换下 / 轮走 / 人消失 / 模型拆掉时还；
 *    全场没人穿的那一档当场归还，再有人穿时重新建一份（颜色一样）。
 *    顶点色的网格建不出来时（登记处会在控制台报一次）整件退回材质染色：队伍色用常驻的 tint()，金属和镶边各借一份；
 *  - 挨打闪白：换上提亮的网格副本，闪完换回（材质不动）；“顿”住时动作停在原处（时长都在 impact.ts）；
 *  - “变强了”鼓一下：换上更强的装备 / 升阶位时，actor-view 算好的放大倍数（powerPopScale）也乘到模型上。
 * 只读规则状态，绝不改它。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { TICKS_PER_SECOND } from '../sim/config.ts';
import type { AssetHandle } from '@forgeax/engine/types';
import type { ClassId, Fighter } from '../sim/types.ts';
import { type BackMount, restMount } from './class-mount.ts';
import { skillFacts, whirlTick } from './class-motion.ts';
import { type AnimState, oneShotSeconds, pickAnimState, SKILL_STATES, whirlTurn, whirlTwist } from './clip-map.ts';
import { RAINBOW_RARITY } from '../sim/config.ts';
import type { ModelInstance, NodeMesh } from './model-instance.ts';
import { acquireModelRegistry, type ModelRegistryLease } from './model-registry.ts';
import { barePlan, type NodeTintPlan } from './model-vertex-tint.ts';
import { dressNodeFor, GEAR_SLOT_KEYS, type ModelSlotId, type ResolvedSlot, type TintSource, wardrobeOf } from './model-slots.ts';
import { createHold, heldAge, type Hold } from './impact.ts';
import { gearRarity, wornRarity } from './rarity-look.ts';
import { selfId } from './self-id.ts';
import { bodyScale, brighten, standsOut } from './self-look.ts';

const SLOT: ModelSlotId = 'character.hero';
/** 背后的挂点骨骼（docs/asset-list.md 3.2）。 */
const BACK_SOCKET = 'socket_back';
/** 身上的装备会染到的品质档：0～6（烬冠是在 1～6 档之间轮换，没有第 7 档）。 */
const WORN_RARITIES = Array.from({ length: RAINBOW_RARITY }, (_, r) => r);
/** 倒地动作播完后再躺多久才消失（秒）。 */
export const HERO_DEATH_LINGER = 1.0;

/**
 * 调试开关（默认关）：同屏对照“顶点色染色”和“材质染色”两条路画出来是不是一样。
 * 打开后：单号战士（1、3、5、7）整个人走以前的材质染色，双号战士走顶点色；并且每一对（0 和 1、2 和 3……）用同一个队伍色（双号那个人的），
 * 所以同一张截图里相邻两个人的裙片和盾应该是同一个颜色、同样的明暗——不一样就是顶点色这条路画得不对。
 * 只为截图核对用：打开时单号的人会多占材质（队伍色 4 个 + 金属 / 镶边照旧每档各一个），材质账和正常时不一样。
 * 截完图必须改回 false（hero-warrior.test 里有一条断言守着默认值）。
 */
let tintCompare = false;
/** 现在对照开关开没开。 */
export function heroTintCompare(): boolean {
  return tintCompare;
}
/** 只给测试用：开 / 关对照开关（只影响之后新建的战士模型实例）。 */
export function setHeroTintCompare(on: boolean): void {
  tintCompare = on;
}

/** 借着的一份染色材质（还的时候按这三项去还）。 */
interface Borrow {
  readonly material: string;
  readonly by: TintSource;
  readonly index: number;
}

/** actor-view 的木偶里，这一层要用到的那几项。 */
export interface HeroPuppetLike {
  readonly root: EntityHandle;
  shown: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly hitAt: number;
  /** 闪白从什么时候到什么时候（画面时间，秒）；正在“顿”的那一下（impact.ts）。不给 = 没有。 */
  readonly flashFrom?: number;
  readonly flashUntil?: number;
  readonly hold?: Hold;
  /** 画面离“规则这一步走完”还差多少步（0～1）。不给 = 0。 */
  readonly lag?: number;
}

const NO_HOLD = createHold();

interface Hero {
  readonly instance: ModelInstance;
  /** 上一帧看到的占位木偶：换了木偶、或它又被显示出来时要重新藏。 */
  root: EntityHandle | null;
  placeholderShown: boolean | null;
  /** 这个人染第几队的颜色（平时 = 战士 id；对照开关打开时一对人共用双号那个人的）。 */
  readonly team: number;
  /** 是不是玩家自己：身上整个提亮（self-look.ts）。 */
  readonly self: boolean;
  /** 建这个实例时他是不是“自己”（self-id.ts）：提亮是建的时候定的，联机时两局之间自己换了号，对不上就拆掉重建（见 drive）。 */
  readonly own: boolean;
  /** 身上这一套是按哪个职业配的（null = 没有职业；undefined = 刚建好，还没配）。下面两项跟着它变，只由 outfit 改。 */
  classId: ClassId | null | undefined;
  /** 穿了才显示的装备节点（职业武器不在里面：没装备也显示）。 */
  gearNodes: ReadonlySet<string>;
  /** 没装备也显示的装备节点（职业武器）：没装备时画成旧铁色。 */
  bareNodes: ReadonlySet<string>;
  /** 有标志件的人身上带队伍布的节点（标志件、裙片）：主角提亮时这几处少提一点（self-look.ts）。 */
  clothNodes: ReadonlySet<string>;
  /** 有没有自己职业的标志件（有的话不画代码拼的背饰）。 */
  signed: boolean;
  /** 这个人是不是整个走材质染色（只有对照开关打开时的单号战士是 true）。 */
  readonly materialOnly: boolean;
  /**
   * 四个部位现在显示的节点和染的颜色档。
   * tint[s] ≥ 0 = 这个部位正染着那一档的品质色（挂在 node[s] 上）；-1 = 显示着但没装备（职业武器）；-9 = 没显示。
   * borrowed[s] = 这个部位此刻借着哪几份染色材质（会发光的镶边 1 份；退回材质染色时金属 + 镶边 2 份；全走顶点色时是空的）。
   * 借和还必须成对：只通过下面的 dress / undress / strip / releaseGear 改这三项。
   */
  readonly node: (string | null)[];
  readonly tint: number[];
  readonly borrowed: Borrow[][];
  attackTick: number;
  attackCount: number;
  /** 哪些状态可以只播上半身：清单里写的，再加三种职业技能（边跑边放时腿继续跑）；模型不能叠加时是空的。 */
  readonly overlay: readonly AnimState[];
  /** 背饰挂在哪根骨骼上；这个模型没有 socket_back 为 null。 */
  readonly back: BackMount | null;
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

  /** 这个战士的模型自带职业标志件（斗篷、兜帽……）：不用再画代码拼的背饰。 */
  signed(fighterId: number): boolean {
    return this.heroes.get(fighterId)?.signed ?? false;
  }

  /** 这个战士的背饰该挂在哪根骨骼上；没在用美术模型、或模型没有这个挂点返回 null。 */
  backOf(fighterId: number): BackMount | null {
    return this.heroes.get(fighterId)?.back ?? null;
  }

  /**
   * 每帧每个战士调一次。返回 true = 这个战士由美术模型画（占位木偶已藏起来）；false = 没有模型，照旧画占位木偶。
   * dt = 这一帧动作该走多少秒（“顿”住时是 0，actor-view 算好的），now = 画面时间，simTime = 规则时间（秒），frozen = 比赛已结束，
   * pop = “变强了”鼓一下的放大倍数（actor-view 的 powerPopScale，平时是 1；只在活着时用，倒地的人不鼓）。
   */
  drive(f: Fighter, p: HeroPuppetLike, dt: number, now: number, simTime: number, frozen: boolean, pop = 1): boolean {
    const registry = this.lease.registry;
    if (!registry.ready(SLOT)) {
      // 槽位中途失效（比如某个实例建不出来，整个槽位被标成 failed）：这个战士已经摆出来的模型实例拆掉，交还给占位木偶。
      // 拆掉而不是藏起来：藏着的实例照样占“带网格的实体”预算（每人 6 个），而这时木偶的部件又全部建回来了。
      // 槽位以后要是恢复了，下一帧会重新建实例，装备和队伍色按那时身上穿的重新摆。
      // 这个战士借着的品质色材质随实例一起还掉（没别人穿这一档的话当场归还）。
      const gone = this.heroes.get(f.id);
      if (gone !== undefined) {
        this.releaseGear(gone);
        gone.instance.dispose();
        this.heroes.delete(f.id);
      }
      // 最后一个实例也拆了：模型自带的 4 个材质跟着还掉，不然加上建回来的木偶材质会超预算（没真的失效、或早就还过了，这一句什么也不做）。
      if (this.heroes.size === 0) registry.retireFailed(SLOT);
      return false;
    }
    const slot = registry.resolved(SLOT)!;
    const table = registry.clipTable(SLOT)!;
    let hero = this.heroes.get(f.id);
    // “自己”换了号（只会在两局之间换）：原来的主角和新的主角都按新的身份重建——提亮的网格、预建的那一套都是建实例时定的。
    // 和上面槽位失效走同一条路：借着的品质色先还，实例拆掉，下面马上建新的。单机永远是 0 号，这里从不进来。
    if (hero !== undefined && hero.own !== (f.id === selfId())) {
      this.releaseGear(hero);
      hero.instance.dispose();
      this.heroes.delete(f.id);
      hero = undefined;
    }
    if (hero === undefined) {
      const instance = registry.create(SLOT);
      if (instance === null) return false;
      const socket = instance.nodes.get(BACK_SOCKET);
      hero = {
        instance, root: null, placeholderShown: null, classId: undefined, gearNodes: new Set(), bareNodes: new Set(), clothNodes: new Set(), signed: false,
        team: tintCompare ? f.id - (f.id % 2) : f.id, materialOnly: tintCompare && f.id % 2 === 1, self: standsOut(f.id) && !tintCompare, own: f.id === selfId(),
        node: GEAR_SLOT_KEYS.map(() => null), tint: GEAR_SLOT_KEYS.map(() => -9), borrowed: GEAR_SLOT_KEYS.map(() => []), attackTick: -1, attackCount: 0,
        overlay: instance.overlayStates.length > 0 ? [...instance.overlayStates, ...SKILL_STATES] : [],
        back: socket === undefined ? null : restMount(this.world, socket, instance.root),
      };
      this.heroes.set(f.id, hero);
    }
    const instance = hero.instance;
    if (hero.classId !== f.classId) this.outfit(hero, slot, f.classId, f.id);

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
    if (f.alive) {
      for (let s = 0; s < GEAR_SLOT_KEYS.length; s += 1) {
        const rarity = gearRarity(f.gear, s);
        const node = dressNodeFor(slot, f.classId, GEAR_SLOT_KEYS[s]!, rarity, (name) => instance.hasNode(name));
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

    // 挨打闪白：开始和结束各换一次网格。放在换装后面，刚穿上的那一件也一起闪。
    instance.setFlash(now >= (p.flashFrom ?? -9) && now < (p.flashUntil ?? 0) ? (node, source) => this.flashMesh(node, source, hero!) : null);

    // “顿”住的时间从动作的进度里扣掉（人消失的时间在上面，按原来的算）。
    const hold = p.hold ?? NO_HOLD;
    const shownDeadFor = heldAge(hold, now, deadFor);
    const attackAge = heldAge(hold, now, f.lastAttackTick < 0 ? 9 : simTime - f.lastAttackTick / TICKS_PER_SECOND);
    const whirlwind = whirlTick(f), skill = skillFacts(f, p.lag ?? 0, simTime, hold, now, frozen);
    const whirlAge = heldAge(hold, now, whirlwind < 0 ? 9 : simTime - whirlwind / TICKS_PER_SECOND);
    if (f.lastAttackTick !== hero.attackTick) {
      hero.attackTick = f.lastAttackTick;
      hero.attackCount += 1;
    }
    const live = deadFor < 0 && !frozen;
    const moveSpeed = frozen ? 0 : f.moveSpeed;
    const choice = pickAnimState(
      { deadFor: shownDeadFor, stunned: live && f.stunTicks > 0, looting: live && f.looting !== null, whirlAge, attackAge, hitAge: heldAge(hold, now, now - p.hitAt), dashing: live && f.dashTicks > 0, moveSpeed, skill },
      table,
    );
    // 放大的人步子也大：腿按放大后的步幅算快慢，脚才不打滑。
    const size = bodyScale(f.id);
    // 血契的钢刃回旋：放出来以后整个人转一圈，和刀光同一个方向、同样快。用真实经过的时间，不扣“顿”；转到一半死了、晕了也转完，不会一帧跳回去。
    const turning = f.classId !== null && whirlwind >= 0 && table.byState.sweep.length > 0;
    let spin = deadFor < 0 && !(turning && skill?.windup === -1) ? whirlTwist(skill) : 0;
    if (turning) spin += whirlTurn(simTime - whirlwind / TICKS_PER_SECOND) % (Math.PI * 2);
    let tilt = 0;
    if (instance.driver !== null) {
      const result = instance.driver.step(choice, dt, Math.min(1.8, Math.max(0.5, moveSpeed / (slot.runSpeed * size))), hero.attackCount, hero.overlay);
      instance.applyAnimation();
      // 文件里没有对应片段时的退路：回旋斩由代码转两圈，倒地由代码向后放倒。
      if (result.codeSpin) spin += smooth(whirlAge / 0.5) * Math.PI * 4;
      if (result.codeTilt) tilt = -smooth(shownDeadFor / 0.4) * 1.5;
    } else {
      if (choice.state === 'whirlwind') spin += smooth(whirlAge / 0.5) * Math.PI * 4;
      if (choice.state === 'death') tilt = -smooth(shownDeadFor / 0.4) * 1.5;
    }
    instance.setShown(true);
    instance.place(p.x, p.y, p.z, p.yaw + spin, tilt, (deadFor < 0 ? pop : 1) * size);
    return true;
  }

  /**
   * 按职业配一套：用不上的节点收起来，该一直显示的染好颜色，装备先全部藏着（随后按身上穿的一件件摆）。刚建好、或换了职业时调。
   * 先脱光（借着的染色材质还掉）再收节点：收起来的节点上不能还挂着借来的东西。
   */
  private outfit(hero: Hero, slot: ResolvedSlot, classId: ClassId | null, fighterId: number): void {
    const registry = this.lease.registry, { instance } = hero;
    this.strip(hero);
    const { unused, worn, bare, sign } = wardrobeOf(slot, classId, (name) => instance.hasNode(name));
    instance.stowNodes(unused);
    hero.classId = classId;
    hero.gearNodes = worn;
    hero.bareNodes = bare;
    hero.signed = sign !== null;
    for (const name of worn) instance.setNodeVisible(name, false);
    // 队伍色：凡是带队伍布材质的节点都染上（之后不变）。自己全身都要提亮，身体也写一遍（装备等穿上时再写）。
    const steady = new Set<string>();
    for (const rule of slot.tints) if (rule.by === 'team') for (const name of instance.nodesWithMaterial(rule.material)) steady.add(name);
    hero.clothNodes = new Set(sign === null ? [] : steady);
    if (hero.self) for (const name of instance.meshNodeNames()) if (!worn.has(name) && !bare.has(name)) steady.add(name);
    for (const name of steady) this.paint(hero, name, -1);
    // 这个人会用到的染色网格和闪白网格排进预建的队（自己再加提亮的那一份），换装备、挨打时不用在战斗里现建。几个人要同一份时只建一份。
    const also = hero.self ? (plan: NodeTintPlan, node: string) => brighten(plan, hero.clothNodes.has(node)) : undefined;
    // 同一个人当“自己”和当别人各排一次（自己多一套提亮的）：联机时两局之间自己可能换成他。
    registry.prebuildTintedMeshes(SLOT, instance, { who: `${fighterId}|${classId ?? ''}${hero.own ? '|own' : ''}`, team: hero.team, rarities: WORN_RARITIES, also });
    registry.prebuildFlash(SLOT, instance, also);
  }

  /**
   * 把节点 node 画成“这个人的队伍色 + 第 rarity 档品质色”的样子（rarity < 0 = 没穿：按品质染的材质位换回原样；一直拿在手上的职业武器是旧铁色）。
   * 能用顶点色的材质位：节点换上带颜色的网格副本、材质用自带的；必须靠材质的（会发光的镶边）：挂上借来的染色材质。
   * 网格副本建不出来（或者这个人被对照开关指定走材质）：整个节点退回材质染色。
   * 返回这次新借的染色材质（调用方记下来，以后按它去还）；队伍色退回材质时用的是常驻的 tint()，不用还，不在返回值里。
   * 这里只借不还：调用方要在这之后再把旧的还掉——任何时候网格上挂着的都是还没归还的材质。
   */
  private paint(hero: Hero, node: string, rarity: number): Borrow[] {
    const registry = this.lease.registry;
    const instance = hero.instance;
    const source = instance.nodeMesh(node);
    if (source === null) return [];
    const bare = rarity < 0 && hero.bareNodes.has(node);
    let plan = bare ? barePlan(registry.resolved(SLOT)!.tints, source.slots) : registry.tintPlan(SLOT, source.slots, hero.team, rarity, hero.materialOnly);
    // 没穿的装备节点是藏着的，不用提亮。
    if (hero.self && (rarity >= 0 || !hero.gearNodes.has(node))) plan = brighten(plan, hero.clothNodes.has(node));
    let mesh = plan.colored ? registry.tintedMesh(SLOT, node, source, plan.variant, plan.tints) : null;
    if (plan.colored && mesh === null) {
      plan = registry.tintPlan(SLOT, source.slots, hero.team, rarity, true);
      mesh = null;
    }
    const borrowed: Borrow[] = [];
    instance.setNodeMesh(node, mesh);
    source.slots.forEach((name, i) => {
      const rule = plan.viaMaterial[i] ?? null;
      if (rule === null) {
        instance.setMaterial(name, null, node);
      } else if (rule.by === 'team') {
        instance.setMaterial(name, registry.tint(SLOT, name, 'team', hero.team), node);
      } else {
        instance.setMaterial(name, registry.acquireTint(SLOT, name, rule.by, rarity), node);
        borrowed.push({ material: name, by: rule.by, index: rarity });
      }
    });
    return borrowed;
  }

  /** 闪白时这个节点换上的网格：主角平时就更亮，闪的那一份也按同样的倍数更亮。 */
  private flashMesh(node: string, source: NodeMesh, hero: Hero): AssetHandle<'mesh'> | null {
    const registry = this.lease.registry;
    const plan = registry.flashPlan(SLOT, source.slots, node);
    const { variant, tints } = hero.self ? brighten(plan, hero.clothNodes.has(node)) : plan;
    return registry.tintedMesh(SLOT, node, source, variant, tints);
  }

  /** 把一批借着的染色材质还掉。 */
  private giveBack(borrowed: Borrow[]): void {
    const registry = this.lease.registry;
    for (const b of borrowed.splice(0)) registry.releaseTint(SLOT, b.material, b.by, b.index);
  }

  /**
   * 给第 s 个部位（已经显示着的节点 hero.node[s]）换上第 tint 档的品质色。
   * 顺序很要紧：先把新的挂上（换网格、借新材质），再还旧的——任何时候网格上挂着的都是还没归还的材质。
   * 烬冠档每 0.67 秒轮一次颜色：金属色只是换一份现成的网格；镶边在这里每次借 1 个、还 1 个。不做“晚一点再还”：
   * 一来建一个染色材质只是复制一份参数，这个频率花不了什么；二来留着不还的话，一个穿烬冠的人就会把 6 档镶边长期占住，回收就白做了。
   */
  private dress(hero: Hero, s: number, tint: number): void {
    const node = hero.node[s] ?? null;
    if (node === null) return;
    const fresh = this.paint(hero, node, tint);
    this.giveBack(hero.borrowed[s]!);
    hero.borrowed[s]!.push(...fresh);
    hero.tint[s] = tint;
  }

  /** 第 s 个部位把品质色脱掉：先把节点换回原样（自带的网格和材质；节点这时是藏着的 / 马上要藏，看不出来），再把借着的材质还掉。没染就不用换。 */
  private undress(hero: Hero, s: number): void {
    const node = hero.node[s] ?? null;
    // paint 按“没穿”画：按品质染的材质位全部换回自带的；借的是空的。
    if (hero.tint[s]! >= 0 && node !== null) this.paint(hero, node, -1);
    this.giveBack(hero.borrowed[s]!);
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
    for (let s = 0; s < GEAR_SLOT_KEYS.length; s += 1) {
      this.giveBack(hero.borrowed[s]!);
      hero.tint[s] = -9;
    }
  }

  /** 现在一共有几个“部位”染着品质色（测试 / 调试用）。 */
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

/**
 * 玩家角色（真人和 AI）的“木偶”：每个角色一个根实体 + 若干部件实体，开场建好、整场复用（死了只是隐藏）。
 * 怪物不在这里（数量多，用更省的一体式画法，见 monster-view.ts）。
 * 每帧读模拟状态：
 *  - 位置在上一步和这一步之间插值（模拟每秒 60 步，画面帧率可能不同），脚踩在地形上；
 *  - 按移动速度、出手时间、冲刺、钢刃回旋、死亡时间摆出手脚动作（全是程序动画，没有动画资源）。
 *    第 5 轮（写实比例）：站着轻轻呼吸、跑起来略有起伏、挥砍有预备和收招、挨打上身向后一顿、死的时候倒下缩没。
 *    第 4 轮的挤压拉伸只保留四分之一（STRETCH_KEEP），仍然加在躯干上、保持体积（见 toon-motion.ts）；
 *    根实体的缩放只留给“变强了鼓一下”和死亡；
 *  - 每个角色脚下垫一个软阴影圆片（单独 1 个实体，贴着坡面躺，不跟着身体倾斜）；
 *  - 装备变了就换外观，而且要“从高处一眼看得出”：材质按 8 档品质变色发光（烬冠档是一身彩虹：每个部件一个颜色，一起轮换），武器随品质变大，
 *    霜银以上的铠甲长出肩甲、辉金以上的头盔长出盔缨、星陨以上的铠甲背后多一个光轮（见 actor-models.ts 的 showFrom / grow）；
 *  - 替换上更强的装备、升阶位时整个人“鼓”一下（配合 fx.ts 的光柱和 power-aura.ts 的光环）；跨大阶位鼓得更大更久；
 *  - 搜刮中（开着对比窗口）：蹲下、低头、双手往前伸——一眼看得出“这个人现在不能动也不还手”；
 *  - 眩晕中：站不稳地左右摇晃、垂着手（头顶的星星在 status-view.ts）；
 *  - 挨打时身体闪白一下。
 * 战士有美术模型时（model-hero-layer.ts 接管），占位木偶“退役”：14 个部件实体直接删掉，只留根实体和脚下的软阴影；
 * 8 个都退役后，只给占位木偶用的 17 个材质也还掉（materials.ts 的 setFighterMaterials）。这样美术模型才装得进“网格实体 ≤ 900、材质 ≤ 60”。
 * 模型中途用不了了（加载失败不会走到这一步；这里指已经用上之后又失效）就原样建回来。
 * 这里只读模拟，绝不改它。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { SKILL_DASH, TICKS_PER_SECOND } from '../sim/config.ts';
import type { Fighter, MatchState, SimEvent } from '../sim/types.ts';
import { buildHumanoid, type ActorModel, type PartDef } from './actor-models.ts';
import { BLOB_SHADOW_LIFT, blobShadowKit, groundTilt } from './blob-shadow.ts';
import type { BackMount } from './class-mount.ts';
import { skillFacts, whirlTick } from './class-motion.ts';
import { WHIRL_SPIN_SECONDS, whirlTwist } from './clip-map.ts';
import { clearHold, createHold, flashEnd, heldAge, heldStep, hitLag, type Hold, requestHold } from './impact.ts';
import { FIGHTER_COLORS, type MaterialHandle, type RoyaleMaterials } from './materials.ts';
import { hex, MeshKit } from './mesh-kit.ts';
import { HeroModelLayer } from './model-hero-layer.ts';
import { gearRarity, lookLevel, WORN_RAINBOW_OFFSET, wornRarity } from './rarity-look.ts';
import { bodyScale } from './self-look.ts';
import type { HeightField } from './terrain-mesh.ts';
import {
  ARM_REST, flinchStretch, GEAR_BUMP_SECONDS, gearBump, smoothstep as smooth, squash, strikeAngle, strikeLean, strikeStretch, STRIKE_SECONDS,
} from './toon-motion.ts';

type Quat = [number, number, number, number];

/** 先绕 X（俯仰）再绕 Z（侧摆），最后绕 Y（转身）的四元数。 */
export function eulerQuat(rx: number, ry: number, rz: number): Quat {
  const cx = Math.cos(rx / 2), sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2), sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2), sz = Math.sin(rz / 2);
  // q = qy * qx * qz
  const ax = sx * cz, ay = -sx * sz, az = cx * sz, aw = cx * cz;
  return [cy * ax + sy * az, cy * ay + sy * aw, cy * az - sy * ax, cy * aw - sy * ay];
}

/** 角度差，折到 -π～π。 */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

interface Puppet {
  readonly model: ActorModel;
  /** 这个木偶的部件用的网格（和 model.parts 一一对应；退役后重建部件时要用）。 */
  readonly meshes: readonly AssetHandle<'mesh'>[];
  readonly root: EntityHandle;
  /** 部件实体，和 model.parts 一一对应。退役（retired）期间是空的。 */
  readonly parts: EntityHandle[];
  /** 已经由美术模型代替：部件实体删掉了，下面那些摆部件的逻辑全部跳过。 */
  retired: boolean;
  readonly index: Record<string, number>;
  /** 脚下的软阴影圆片（不挂在根下面）。 */
  readonly shadow: EntityHandle;
  shown: boolean;
  /** 插值用：上一步的位置。 */
  prevX: number;
  prevZ: number;
  /** 画面上的朝向（朝模拟的朝向平滑追过去）。 */
  yaw: number;
  /** 走路循环的相位。 */
  stride: number;
  /** 闪白从什么时候到什么时候（秒；雾刃打中的要等刃尖飞到才开始）；当前是否处于闪白。 */
  flashFrom: number;
  flashUntil: number;
  flashing: boolean;
  /** 已经显示出来的装备品质（和模拟不一样时才换材质）：0 = 还没摆过，否则 = 品质 + 2。 */
  gear: number[];
  /** 每个装备部件正用着哪一档的品质色材质（烬冠档会轮换；-9 = 还没设过）。 */
  tint: number[];
  /** 每个部件按品质该有的大小，和它最近一次换装的画面时间（之后的一小段时间里这个部件单独“鼓一下”；-9 = 没在鼓）。 */
  partScale: number[];
  bumpAt: number[];
  /** 最近一次挨打的画面时间（秒）：之后的 0.12 秒里身体压扁再拉长。 */
  hitAt: number;
  /** 正在“顿”的那一下（impact.ts）：动作和朝向停住，位置照走。 */
  readonly hold: Hold;
  /** 这一帧画面上的位置（给镜头和头顶标签用）。 */
  x: number;
  y: number;
  z: number;
  /** 最近一次“变强了”的画面时间（秒）：之后的一小段时间里整个人放大再弹回。 */
  popAt: number;
  /** 这一次“鼓一下”的强度（1 = 普通；跨大阶位更大）。 */
  popPower: number;
  /** 这一帧的画面离“规则这一步走完”还差多少步（0～1）。 */
  lag: number;
  /** 职业的背饰挂在哪（class-view.ts 用）：有美术模型时是它背后的骨骼，没有就是根（rootBack）；模型自带职业标志件时是 null（不用画背饰）。 */
  back: BackMount | null;
  readonly rootBack: BackMount;
  /** 蹲下（搜刮）和摇晃（眩晕）的程度 0～1，平滑过渡。 */
  crouch: number;
  daze: number;
  fresh: boolean;
}

const DEATH_SECONDS = 0.7;
/** 挨打后“压扁 → 拉长 → 回正”的时长（秒）。 */
const FLINCH_SECONDS = 0.12;
/** 站着呼吸的频率（次 / 秒）。 */
const IDLE_HZ = 1.6;
/** 脚下软阴影圆片的半径（米）。 */
const SHADOW_RADIUS = 0.5;
/** 占位木偶的背饰挂点：离地多高、在身后多远（米）。 */
const ROOT_BACK = [0, 1.36, -0.16] as const;
/** 写实比例下躯干的挤压拉伸只保留这么一点（第 4 轮是 1 = 卡通的弹性；现在只剩呼吸和发力时很轻的起伏）。 */
const STRETCH_KEEP = 0.25;

/** 死亡时整个人的大小：先鼓一下（1.12 倍），倒地后缩没。deadFor = 死了多少秒。 */
export function deathScale(deadFor: number): number {
  if (deadFor < 0) return 1;
  if (deadFor < 0.14) return 1 + 0.03 * Math.sin((deadFor / 0.14) * Math.PI);
  return 1 - 0.95 * smooth((deadFor - 0.42) / (DEATH_SECONDS - 0.42));
}
/** 换上更强装备时“鼓一下”的时长（秒）和幅度。 */
export const POWER_POP_SECONDS = 0.45;
const POWER_POP_SCALE = 0.12;

/** 跨大阶位时“鼓一下”的强度倍数（幅度和时长都乘它）。 */
export const MAJOR_REALM_POP = 1.8;

/** “鼓一下”的缩放：0 → 峰值 → 0 的一个包，age = 距离触发过了多少秒；power = 强度（幅度和时长都按它放大）。 */
export function powerPopScale(age: number, power = 1): number {
  const seconds = POWER_POP_SECONDS * power;
  if (age < 0 || age >= seconds) return 1;
  return 1 + POWER_POP_SCALE * power * Math.sin((age / seconds) * Math.PI);
}

export class ActorView {
  readonly fighters: Puppet[] = [];
  private readonly meshes: AssetHandle<'mesh'>[] = [];
  private readonly humanoid: { model: ActorModel; meshes: AssetHandle<'mesh'>[] };
  /** 每一队自己的那几张网格：部件下标 → 各队的（队伍布的颜色写在顶点色里，8 队共用 1 个白色材质；网格不占材质预算）。 */
  private readonly teamMeshes = new Map<number, AssetHandle<'mesh'>[]>();
  private readonly shadowMesh: AssetHandle<'mesh'>;
  /** 根实体 + 部件实体的总数、其中带网格的数量（给预算检查用）。 */
  entityCount = 0;
  meshEntityCount = 0;
  /** 比赛已经结束：模拟不再走，移动速度一律当 0（否则冠军会原地小跑）。 */
  private frozen = false;
  /** 正在画的这一局（事件里只有编号，算“刃尖什么时候飞到”要看出手的人站在哪）。 */
  private match: MatchState | null = null;
  /** 美术模型层：assets/models 里有战士模型时接管显示（占位木偶藏起来），没有时什么也不做。见 model-hero-layer.ts。 */
  readonly heroModels: HeroModelLayer;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    private readonly materials: RoyaleMaterials,
    private readonly field: HeightField,
  ) {
    const upload = (model: ActorModel) => {
      const meshes = model.parts.map((p) => assets.createOwned(p.kit.toMeshAsset()).unwrap());
      this.meshes.push(...meshes);
      return { model, meshes };
    };
    this.humanoid = upload(buildHumanoid());
    this.humanoid.model.parts.forEach((def, i) => {
      if (def.material !== 'identity') return;
      const meshes = FIGHTER_COLORS.map((color) => {
        const kit = new MeshKit();
        kit.append(def.kit);
        return assets.createOwned(kit.tintRgba(hex(color)).toMeshAsset()).unwrap();
      });
      this.meshes.push(...meshes);
      this.teamMeshes.set(i, meshes);
    });
    this.shadowMesh = assets.createOwned(blobShadowKit().toMeshAsset()).unwrap();
    this.meshes.push(this.shadowMesh);
    this.heroModels = new HeroModelLayer(world, assets);
  }

  /** 现在有几个占位木偶退役了（部件实体已删，由美术模型代替）。测试 / 调试用。 */
  get retiredPuppets(): number {
    let n = 0;
    for (const p of this.fighters) if (p.retired) n += 1;
    return n;
  }

  /** 新的一局：按这局的人数补齐木偶，全部回到初始姿势。 */
  beginMatch(state: MatchState): void {
    this.match = state;
    while (this.fighters.length < state.fighters.length) {
      // 新木偶要用占位战士的材质：之前因为全员换成美术模型而还掉了的话先建回来（它换上模型后会再还掉）。
      this.materials.setFighterMaterials(true);
      this.fighters.push(this.spawnPuppet(this.humanoid, this.fighters.length));
    }
    for (const p of this.fighters.splice(state.fighters.length)) this.despawnPuppet(p);
    const reset = (p: Puppet, a: { x: number; z: number; yaw: number }) => {
      p.prevX = a.x;
      p.prevZ = a.z;
      p.yaw = a.yaw;
      p.stride = 0;
      p.flashFrom = p.flashUntil = 0;
      p.hitAt = -9;
      clearHold(p.hold);
      // 装备外观从头摆一遍（开局那一下不算“换装”，不鼓）。
      p.gear.fill(0);
      p.tint.fill(-9);
      p.bumpAt.fill(-9);
      p.popAt = -9;
      p.popPower = 1;
      p.crouch = 0;
      p.daze = 0;
      p.fresh = true;
      // 上一局可能停在出手 / 半步的姿势上（world.set 只改写到的部件），所以每个部件都摆回原位。退役的木偶没有部件。
      if (p.retired) return;
      p.model.parts.forEach((def, i) => {
        this.world.set(p.parts[i]!, Transform, { pos: [def.pivot[0], def.pivot[1], def.pivot[2]], quat: [0, 0, 0, 1], scale: [1, 1, 1] }).unwrap();
      });
    };
    state.fighters.forEach((f, i) => reset(this.fighters[i]!, f));
  }

  /** 模拟走一步之前调用：记下这一步之前的位置，画面在两步之间插值。 */
  captureBeforeStep(state: MatchState): void {
    this.match = state;
    for (let i = 0; i < this.fighters.length; i += 1) {
      const f = state.fighters[i]!, p = this.fighters[i]!;
      p.prevX = f.x;
      p.prevZ = f.z;
    }
  }

  /** 模拟事件：谁挨打了就闪白（被闪避掉的不闪）；谁替换上了更强的装备、升了阶位就“鼓一下”。 */
  onEvent(event: SimEvent, now: number): void {
    if (event.type === 'attack') {
      if (event.targetKind !== 'fighter' || event.dodged) return;
      const p = this.fighters[event.targetId];
      if (p === undefined) return;
      const at = now + (this.match === null ? 0 : hitLag(event, this.match));
      p.flashFrom = at;
      p.flashUntil = flashEnd(at, event.crit);
      p.hitAt = at;
    } else if (event.type === 'loot-replace') {
      if (!(event.powerAfter > event.powerBefore)) return;
      const p = this.fighters[event.fighterId];
      if (p === undefined) return;
      p.popAt = now;
      p.popPower = 1;
    } else if (event.type === 'realm-up') {
      const p = this.fighters[event.fighterId];
      if (p === undefined) return;
      p.popAt = now;
      p.popPower = event.major ? MAJOR_REALM_POP : 1;
    }
  }

  /** 这个人的动作和朝向“顿”一下（见 impact.ts 的 requestHold）。 */
  hold(id: number, now: number, seconds: number, delay: number): void {
    const p = this.fighters[id];
    if (p !== undefined) requestHold(p.hold, now, seconds, delay);
  }

  /**
   * 每帧调用。alpha = 离下一步还差多少（0～1），dt = 这一帧的秒数，now = 画面时间（秒），
   * afterEnd = 比赛结束后又过了多少秒（没结束传 0）：模拟停了，但倒地、收剑这些动作要接着播完，
   * 否则结算画面上亚军会一直站着、冠军会一直举着剑。
   */
  update(state: MatchState, alpha: number, dt: number, now: number, afterEnd = 0): void {
    this.frozen = state.phase !== 'running';
    const simTime = (state.tick - 1 + alpha) / TICKS_PER_SECOND + afterEnd;
    for (let i = 0; i < this.fighters.length; i += 1) this.updateFighter(state.fighters[i]!, this.fighters[i]!, alpha, dt, now, simTime);
  }

  dispose(): void {
    this.heroModels.dispose();
    for (const p of this.fighters.splice(0)) this.despawnPuppet(p);
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }

  private materialFor(def: PartDef): MaterialHandle {
    if (def.material === 'gear') return this.gearMaterial(def, -1);
    if (def.material === 'identity') return this.materials.identity[0]!;
    if (def.material === 'glow') return this.materials.glow;
    if (def.material === 'toy') return this.materials.toy;
    return this.materials.actor;
  }

  /** 装备部件在某个品质下用哪个材质（武器有自己更亮的一套）。 */
  private gearMaterial(def: PartDef, rarity: number): MaterialHandle {
    const table = def.slot === 0 ? this.materials.weapon : this.materials.gear;
    return table[Math.min(table.length - 1, Math.max(0, rarity + 1))]!;
  }

  private spawnPuppet(source: { model: ActorModel; meshes: AssetHandle<'mesh'>[] }, fighterId: number): Puppet {
    const world = this.world;
    const root = world
      .spawn({ component: Transform, data: { pos: [0, -500, 0] } }, { component: Visibility, data: { state: VisibilityStateValue.hidden } })
      .unwrap();
    const parts: EntityHandle[] = [];
    const index: Record<string, number> = {};
    source.model.parts.forEach((def, i) => {
      index[def.name] = i;
    });
    const shadow = world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0], scale: [SHADOW_RADIUS, 1, SHADOW_RADIUS] } },
        { component: MeshFilter, data: { assetHandle: this.shadowMesh } },
        { component: MeshRenderer, data: { materials: [this.materials.blobShadow] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: false, receive: false } },
      )
      .unwrap();
    // 根实体 + 软阴影；部件由 spawnParts 建（并记自己的数）。
    this.entityCount += 2;
    this.meshEntityCount += 1;
    const rootBack: BackMount = { parent: root, pos: ROOT_BACK, quat: [0, 0, 0, 1], scale: 1 };
    const puppet: Puppet = {
      model: source.model, meshes: source.meshes, root, parts, retired: false, index, shadow, shown: false, prevX: 0, prevZ: 0, yaw: 0, stride: 0,
      flashFrom: 0, flashUntil: 0, flashing: false, gear: source.model.parts.map(() => 0), tint: source.model.parts.map(() => -9), partScale: source.model.parts.map(() => 1), bumpAt: source.model.parts.map(() => -9),
      hitAt: -9, hold: createHold(), x: 0, y: 0, z: 0, popAt: -9, popPower: 1, lag: 0, back: rootBack, rootBack, crouch: 0, daze: 0, fresh: true,
    };
    this.spawnParts(puppet, fighterId);
    return puppet;
  }

  /** 建一个木偶的全部部件实体（开场建一次；退役后要退回占位木偶时再建一次）。 */
  private spawnParts(p: Puppet, fighterId: number): void {
    const world = this.world;
    p.model.parts.forEach((def, i) => {
      const parent = def.parent === '' ? p.root : p.parts[p.index[def.parent]!]!;
      p.parts.push(
        world
          .spawn(
            { component: Transform, data: { pos: [def.pivot[0], def.pivot[1], def.pivot[2]] } },
            { component: ChildOf, data: { parent } },
            { component: MeshFilter, data: { assetHandle: this.teamMeshes.get(i)?.[Math.max(0, fighterId) % FIGHTER_COLORS.length] ?? p.meshes[i]! } },
            { component: MeshRenderer, data: { materials: [this.materialFor(def)] } },
            // 部件一律写“跟随父级”：写成 visible 会盖过隐藏的根，死人就藏不住了。
            { component: Visibility, data: { state: VisibilityStateValue.inherited } },
            { component: ShadowParticipation, data: { cast: def.material !== 'glow', receive: true } },
          )
          .unwrap(),
      );
    });
    this.entityCount += p.parts.length;
    this.meshEntityCount += p.parts.length;
  }

  /**
   * 退役：这个战士已经由美术模型画了，占位木偶的部件实体删掉（不只是藏起来——藏着的实体照样占“网格实体 ≤ 900”的名额）。
   * 根实体和脚下的软阴影留着（镜头、标签、特效读的位置都记在木偶上，软阴影美术模型也要用）。
   * 8 个都退役后，只给占位木偶用的 17 个材质也还掉。
   */
  private retirePuppet(p: Puppet): void {
    if (p.retired) return;
    // 只删直接挂在根下面的那几个：挂在它们下面的（头、手臂、武器……）会连带删掉。
    p.model.parts.forEach((def, i) => {
      if (def.parent === '') this.world.despawn(p.parts[i]!).unwrap();
    });
    this.entityCount -= p.parts.length;
    this.meshEntityCount -= p.parts.length;
    p.parts.length = 0;
    p.retired = true;
    if (this.fighters.every((other) => other.retired)) this.materials.setFighterMaterials(false);
  }

  /** 退役的反操作：美术模型用不了了，把占位木偶原样建回来（装备外观从头摆一遍）。 */
  private restorePuppet(p: Puppet, fighterId: number): void {
    if (!p.retired) return;
    this.materials.setFighterMaterials(true);
    p.retired = false;
    this.spawnParts(p, fighterId);
    p.gear.fill(0);
    p.tint.fill(-9);
    p.partScale.fill(1);
    p.bumpAt.fill(-9);
    p.flashing = false;
    // 根实体被美术模型那一层藏过：按现在该不该显示重新写一遍。
    this.world.set(p.root, Visibility, { state: p.shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  /** 摆脚下的软阴影：贴着坡面，跟着“鼓一下”和死亡缩放。 */
  private placeShadow(p: Puppet, pop: number): void {
    const shadow = SHADOW_RADIUS * pop;
    this.world.set(p.shadow, Transform, { pos: [p.x, p.y + BLOB_SHADOW_LIFT, p.z], quat: groundTilt(this.field, p.x, p.z), scale: [shadow, 1, shadow] }).unwrap();
  }

  private despawnPuppet(p: Puppet): void {
    // 删根实体会连带删掉挂在它下面的部件；软阴影不挂在根下面，要单独删。
    this.world.despawn(p.root).unwrap();
    this.world.despawn(p.shadow).unwrap();
    this.entityCount -= 2 + p.parts.length;
    this.meshEntityCount -= 1 + p.parts.length;
  }

  private show(p: Puppet, shown: boolean): void {
    if (p.shown === shown) return;
    p.shown = shown;
    const state = shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden;
    this.world.set(p.root, Visibility, { state }).unwrap();
    this.world.set(p.shadow, Visibility, { state }).unwrap();
  }

  private pose(p: Puppet, name: string, rx: number, ry = 0, rz = 0, lift = 0): void {
    const i = p.index[name];
    if (i === undefined) return;
    const pivot = p.model.parts[i]!.pivot;
    this.world.set(p.parts[i]!, Transform, { pos: [pivot[0], pivot[1] + lift, pivot[2]], quat: eulerQuat(rx, ry, rz) }).unwrap();
  }

  private flash(p: Puppet, now: number): void {
    const on = now >= p.flashFrom && now < p.flashUntil;
    if (on === p.flashing) return;
    p.flashing = on;
    p.model.parts.forEach((def, i) => {
      if (def.material !== 'actor') return;
      this.world.set(p.parts[i]!, MeshRenderer, { materials: [on ? this.materials.flash : this.materials.actor] }).unwrap();
    });
  }

  /** 共用：插值位置、平滑转身、推进步伐相位。返回是否还需要继续画（死透了返回 false）。 */
  private place(p: Puppet, a: { alive: boolean; x: number; z: number; yaw: number; moveSpeed: number; deathTick: number }, alpha: number, dt: number, simTime: number): number {
    const deadFor = a.alive ? -1 : simTime - a.deathTick / TICKS_PER_SECOND;
    if (!a.alive && (a.deathTick < 0 || deadFor > DEATH_SECONDS)) {
      this.show(p, false);
      p.x = a.x;
      p.z = a.z;
      p.y = this.field.sample(a.x, a.z);
      return -2;
    }
    const jumped = p.fresh || Math.hypot(a.x - p.prevX, a.z - p.prevZ) > 12;
    p.x = jumped ? a.x : p.prevX + (a.x - p.prevX) * alpha;
    p.z = jumped ? a.z : p.prevZ + (a.z - p.prevZ) * alpha;
    p.y = this.field.sample(p.x, p.z);
    p.yaw = jumped ? a.yaw : p.yaw + angleDelta(p.yaw, a.yaw) * (1 - Math.exp(-16 * dt));
    if (!this.frozen) p.stride += a.moveSpeed * dt * 1.5;
    p.fresh = false;
    this.show(p, true);
    return deadFor;
  }

  private updateFighter(f: Fighter, p: Puppet, alpha: number, frame: number, now: number, simTime: number): void {
    // 动作这一帧该走多少秒：“顿”住时是 0（位置不受影响，照样按规则插值）。
    const dt = heldStep(p.hold, now, frame);
    p.lag = 1 - alpha;
    const facing = p.yaw, deadFor = this.place(p, f, alpha, dt, simTime);
    // 血契的钢刃回旋：转圈的那 0.25 秒里，面朝的方向停在放出来那一刻，转完再平滑转到走的方向。规则在下一步就把朝向改成走路的方向了，
    // 跟着改的话斧刃会甩开刀光（刀光的方向在放出来时就定了，朝反方向跑时差到 176 度）。
    if (f.classId !== null && f.cls.lastSkill === 'whirl' && simTime - f.lastWhirlwindTick / TICKS_PER_SECOND < WHIRL_SPIN_SECONDS) p.yaw = facing;
    // 有美术模型时由它来画这个战士：占位木偶退役（部件实体删掉，只留根和软阴影）；没有时这几行什么也不做。
    // “变强了”鼓一下的倍数也交给它（占位木偶是在下面写根实体的缩放；模型有自己的根实体）。
    const modelled = this.heroModels.drive(f, p, dt, now, simTime, this.frozen, powerPopScale(now - p.popAt, p.popPower));
    if (modelled && !p.retired) this.retirePuppet(p);
    else if (!modelled && p.retired) this.restorePuppet(p, f.id);
    p.back = modelled && this.heroModels.signed(f.id) ? null : ((modelled ? this.heroModels.backOf(f.id) : null) ?? p.rootBack);
    if (deadFor === -2) return;
    if (p.retired) {
      // 身体归美术模型那一层管，这里只剩软阴影要摆。
      this.placeShadow(p, (deadFor >= 0 ? deathScale(deadFor) : powerPopScale(now - p.popAt, p.popPower)) * bodyScale(f.id));
      return;
    }
    const world = this.world;
    // 装备：和上次显示的不一样才换（材质 + 是否显示 + 大小）。
    // 死了以后装备进了遗物（gear 全空）：倒地动作期间保持死前的外观，不要一死就变回布衣。
    p.model.parts.forEach((def, i) => {
      if (def.slot === undefined || deadFor >= 0) return;
      const rarity = gearRarity(f.gear, def.slot);
      // 烬冠档：每个部件各取一个品质色、整体慢慢轮换（一身同时好几种颜色）；其他档就是它自己的品质色。
      const tint = wornRarity(rarity, now, WORN_RAINBOW_OFFSET[def.name] ?? 0);
      if (rarity >= 0 && p.gear[i] === rarity + 2 && p.tint[i] !== tint) {
        p.tint[i] = tint;
        world.set(p.parts[i]!, MeshRenderer, { materials: [this.gearMaterial(def, tint)] }).unwrap();
      }
      if (p.gear[i] !== rarity + 2) {
        // 开局第一次摆（0）不算换装；之后每次换都让这个部件单独“鼓一下”。躯干的缩放归挤压拉伸管，不在这里鼓。
        const swapped = p.gear[i] !== 0 && def.name !== 'torso';
        p.gear[i] = rarity + 2;
        p.tint[i] = rarity < 0 ? -1 : tint;
        world.set(p.parts[i]!, MeshRenderer, { materials: [this.gearMaterial(def, rarity < 0 ? -1 : tint)] }).unwrap();
        if (def.showFrom !== undefined) {
          world.set(p.parts[i]!, Visibility, { state: rarity < def.showFrom ? VisibilityStateValue.hidden : VisibilityStateValue.inherited }).unwrap();
        }
        p.partScale[i] = def.grow === undefined ? 1 : 1 + def.grow * lookLevel(rarity);
        p.bumpAt[i] = swapped ? now : -9;
        if (def.grow !== undefined || swapped) {
          const k = p.partScale[i]!;
          world.set(p.parts[i]!, Transform, { scale: [k, k, k] }).unwrap();
        }
      } else if (p.bumpAt[i]! > -9) {
        const age = now - p.bumpAt[i]!;
        if (age >= GEAR_BUMP_SECONDS) p.bumpAt[i] = -9;
        const k = p.partScale[i]! * gearBump(age);
        world.set(p.parts[i]!, Transform, { scale: [k, k, k] }).unwrap();
      }
    });
    this.flash(p, now);

    const run = this.frozen ? 0 : Math.min(1, f.moveSpeed / 6);
    const step = Math.sin(p.stride);
    const swing = step * run * 0.75;
    const skill = skillFacts(f, p.lag, simTime, p.hold, now, this.frozen), whirlwind = whirlTick(f);
    // 职业技能的前摇：借普攻的预备姿势，剑举着不动，放出来再劈。
    const winding = skill !== null && skill.windup >= 0 && skill.id !== 'whirl';
    const attackAge = winding ? 0 : heldAge(p.hold, now, f.lastAttackTick < 0 ? 9 : simTime - f.lastAttackTick / TICKS_PER_SECOND);
    const whirlAge = heldAge(p.hold, now, whirlwind < 0 ? 9 : simTime - whirlwind / TICKS_PER_SECOND);
    const dashing = f.dashTicks > 0 && !this.frozen ? 1 : 0;
    const whirl = whirlAge >= 0 && whirlAge < 0.5 ? 1 : 0;
    const striking = attackAge >= 0 && attackAge < STRIKE_SECONDS;

    // 根：位置 + 朝向；钢刃回旋时整个人转两圈；死亡时先鼓一下，再向后倒下、缩没。
    let yaw = p.yaw + (deadFor < 0 ? whirlTwist(skill) : 0);
    let tilt = 0;
    let sink = 0;
    if (whirl) yaw += smooth(whirlAge / 0.5) * Math.PI * 4;
    if (deadFor >= 0) {
      tilt = -smooth(deadFor / 0.4) * 1.5;
      sink = smooth((deadFor - 0.35) / 0.35) * 0.25;
    }
    // 搜刮 / 眩晕的姿势平滑进出（比赛结束后保持当时的姿势）。
    const ease = 1 - Math.exp(-14 * dt);
    const live = deadFor < 0 && !this.frozen;
    p.crouch += ((live && f.looting !== null ? 1 : 0) - p.crouch) * (this.frozen ? 0 : ease);
    p.daze += ((live && f.stunTicks > 0 ? 1 : 0) - p.daze) * (this.frozen ? 0 : ease);
    const crouch = deadFor >= 0 ? 0 : p.crouch;
    const daze = deadFor >= 0 ? 0 : p.daze;
    const sway = Math.sin(now * 9 + f.id) * 0.22 * daze;
    const pop = (deadFor >= 0 ? deathScale(deadFor) : powerPopScale(now - p.popAt, p.popPower)) * bodyScale(f.id);
    world
      .set(p.root, Transform, { pos: [p.x, p.y - sink - crouch * 0.27, p.z], quat: eulerQuat(tilt + daze * 0.08, yaw, sway), scale: [pop, pop, pop] })
      .unwrap();
    this.placeShadow(p, pop);
    if (deadFor >= 0) return;

    // 躯干的竖向拉伸（保持体积）：呼吸、跑步的一弹一弹、挥砍的预备和伸展、挨打、眩晕、蹲下都乘在一起。
    const calm = (1 - run) * (1 - crouch) * (1 - dashing);
    const breath = Math.sin(now * Math.PI * 2 * IDLE_HZ + f.id * 1.3);
    const hitAge = now - p.hitAt;
    const flinch = hitAge >= 0 && hitAge < FLINCH_SECONDS ? hitAge / FLINCH_SECONDS : 1;
    let stretch = 1 + 0.03 * breath * calm;
    stretch *= 1 - 0.06 * run * Math.cos(p.stride * 2);
    if (striking && !whirl) stretch *= strikeStretch(attackAge);
    stretch *= flinchStretch(flinch);
    stretch *= 1 + 0.05 * Math.sin(now * 9 + f.id) * daze;
    stretch *= 1 - 0.1 * crouch + 0.06 * dashing - 0.07 * whirl;
    stretch = 1 + (stretch - 1) * STRETCH_KEEP;
    const lean = striking && !whirl ? strikeLean(attackAge) : 0;
    const knock = flinch < 1 ? -0.22 * (1 - flinch) : 0;
    const bob = Math.abs(step) * 0.035 * run + 0.008 * breath * calm;
    const torso = p.index['torso'];
    if (torso !== undefined) {
      const pivot = p.model.parts[torso]!.pivot;
      world
        .set(p.parts[torso]!, Transform, {
          pos: [pivot[0], pivot[1] + bob - dashing * 0.08, pivot[2]],
          quat: eulerQuat(0.21 * run + dashing * 0.55 + crouch * 0.6 + lean + knock, 0, 0),
          scale: squash(stretch),
        })
        .unwrap();
    }
    // 蹲下时腿的关节相对身体往上提（身体整个沉下去了，腿往前折），所以是“蛙蹲”而不是把脚插进地里。
    const hip = crouch * 0.11;
    this.pose(p, 'legL', dashing ? -0.9 : swing - crouch * 1.0, 0, 0, hip);
    this.pose(p, 'legR', dashing ? 0.7 : -swing - crouch * 0.75, 0, 0, hip);
    this.pose(p, 'cape', 0.04 + run * 0.26 + dashing * 0.4 + Math.sin(now * 3 + f.id) * 0.02 * (0.4 + run) - crouch * 0.1 + lean * 0.3);
    // 头：比身体慢半拍地起伏；跑的时候和身体反着点头；挥砍时跟着甩一下。
    const nod = Math.sin(now * Math.PI * 2 * IDLE_HZ + f.id * 1.3 - Math.PI / 2) * 0.012 * calm;
    this.pose(
      p, 'head',
      -0.1 * run + 0.06 * run * Math.sin(p.stride * 2 + 0.6) + crouch * 0.35 + daze * 0.3 - lean * 0.45 - knock * 0.5,
      0, Math.sin(now * 11 + f.id) * 0.25 * daze, nod,
    );
    if (crouch > 0.5) {
      // 搜刮：双手往前下方伸，轮流翻找。
      const rummage = Math.sin(now * 8 + f.id) * 0.25;
      this.pose(p, 'armL', -1.05 + rummage);
      this.pose(p, 'armR', -1.05 - rummage);
    } else if (daze > 0.5) {
      // 眩晕：垂着手跟着身体晃。
      this.pose(p, 'armL', 0.15, 0, -0.25 - sway);
      this.pose(p, 'armR', 0.15, 0, 0.25 - sway);
    } else if (whirl) {
      // 双臂平举，剑随身体扫一圈。
      this.pose(p, 'armL', 0, 0, -1.45);
      this.pose(p, 'armR', 0, 0, 1.45);
    } else if (striking) {
      // 预备（举着的手再往后拉）→ 劈下 → 甩过头再弹回；左手反方向摆出去保持平衡。
      this.pose(p, 'armR', strikeAngle(attackAge), 0, 0.1);
      this.pose(p, 'armL', 0.5 * Math.sin((attackAge / STRIKE_SECONDS) * Math.PI) - swing * 0.6, 0, -0.3);
    } else {
      // 平时双臂微微外张；跑起来前后摆（左手 ±50°；右手拿着大剑，摆得小一些）。
      const sigh = 0.03 * breath * calm;
      this.pose(p, 'armL', dashing ? 0.9 : -swing * 1.15, 0, -0.16 - sigh);
      this.pose(p, 'armR', dashing ? 0.9 : swing * 0.5 + ARM_REST, 0, 0.16 + sigh);
    }
  }
}

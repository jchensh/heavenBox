/**
 * 玩家角色（真人和 AI）的“木偶”：每个角色一个根实体 + 若干部件实体，开场建好、整场复用（死了只是隐藏）。
 * 怪物不在这里（数量多，用更省的一体式画法，见 monster-view.ts）。
 * 每帧读模拟状态：
 *  - 位置在上一步和这一步之间插值（模拟每秒 60 步，画面帧率可能不同），脚踩在地形上；
 *  - 按移动速度、出手时间、冲刺、旋风斩、死亡时间摆出手脚动作（全是程序动画，没有动画资源）；
 *  - 装备变了就换外观，而且要“从高处一眼看得出”：材质按品质变色发光，武器随品质变大，
 *    绿装以上的铠甲长出肩甲、蓝装以上的头盔长出盔缨（见 actor-models.ts 的 showFrom / grow）；
 *  - 换上更强的装备时整个人“鼓”一下（配合 fx.ts 的光柱和 power-aura.ts 的光环）；
 *  - 挨打时身体闪白一下。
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
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import type { HeightField } from './terrain-mesh.ts';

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

const smooth = (t: number) => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};

interface Puppet {
  readonly model: ActorModel;
  readonly root: EntityHandle;
  readonly parts: EntityHandle[];
  readonly index: Record<string, number>;
  shown: boolean;
  /** 插值用：上一步的位置。 */
  prevX: number;
  prevZ: number;
  /** 画面上的朝向（朝模拟的朝向平滑追过去）。 */
  yaw: number;
  /** 走路循环的相位。 */
  stride: number;
  /** 闪白结束的时间（秒）；当前是否处于闪白。 */
  flashUntil: number;
  flashing: boolean;
  /** 已经显示出来的装备品质（和模拟不一样时才换材质）。 */
  gear: number[];
  /** 这一帧画面上的位置（给镜头和头顶标签用）。 */
  x: number;
  y: number;
  z: number;
  /** 最近一次“变强了”的画面时间（秒）：之后的一小段时间里整个人放大再弹回。 */
  popAt: number;
  fresh: boolean;
}

const DEATH_SECONDS = 0.7;
/** 换上更强装备时“鼓一下”的时长（秒）和幅度。 */
export const POWER_POP_SECONDS = 0.45;
const POWER_POP_SCALE = 0.3;

/** “鼓一下”的缩放：0 → 峰值 → 0 的一个包，age = 距离触发过了多少秒。 */
export function powerPopScale(age: number): number {
  if (age < 0 || age >= POWER_POP_SECONDS) return 1;
  return 1 + POWER_POP_SCALE * Math.sin((age / POWER_POP_SECONDS) * Math.PI);
}

export class ActorView {
  readonly fighters: Puppet[] = [];
  private readonly meshes: AssetHandle<'mesh'>[] = [];
  private readonly humanoid: { model: ActorModel; meshes: AssetHandle<'mesh'>[] };
  /** 根实体 + 部件实体的总数、其中带网格的数量（给预算检查用）。 */
  entityCount = 0;
  meshEntityCount = 0;
  /** 比赛已经结束：模拟不再走，移动速度一律当 0（否则冠军会原地小跑）。 */
  private frozen = false;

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
  }

  /** 新的一局：按这局的人数补齐木偶，全部回到初始姿势。 */
  beginMatch(state: MatchState): void {
    while (this.fighters.length < state.fighters.length) {
      this.fighters.push(this.spawnPuppet(this.humanoid, this.fighters.length));
    }
    for (const p of this.fighters.splice(state.fighters.length)) this.despawnPuppet(p);
    const reset = (p: Puppet, a: { x: number; z: number; yaw: number }) => {
      p.prevX = a.x;
      p.prevZ = a.z;
      p.yaw = a.yaw;
      p.stride = 0;
      p.flashUntil = 0;
      p.popAt = -9;
      p.fresh = true;
      // 上一局可能停在出手 / 半步的姿势上（world.set 只改写到的部件），所以每个部件都摆回原位。
      p.model.parts.forEach((def, i) => {
        this.world.set(p.parts[i]!, Transform, { pos: [def.pivot[0], def.pivot[1], def.pivot[2]], quat: [0, 0, 0, 1] }).unwrap();
      });
    };
    state.fighters.forEach((f, i) => reset(this.fighters[i]!, f));
  }

  /** 模拟走一步之前调用：记下这一步之前的位置，画面在两步之间插值。 */
  captureBeforeStep(state: MatchState): void {
    for (let i = 0; i < this.fighters.length; i += 1) {
      const f = state.fighters[i]!, p = this.fighters[i]!;
      p.prevX = f.x;
      p.prevZ = f.z;
    }
  }

  /** 模拟事件：谁挨打了就闪白；谁换上了更强的装备就“鼓一下”。 */
  onEvent(event: SimEvent, now: number): void {
    if (event.type === 'attack') {
      if (event.targetKind !== 'fighter') return;
      const p = this.fighters[event.targetId];
      if (p !== undefined) p.flashUntil = now + 0.1;
    } else if (event.type === 'loot-pickup' && event.equipped && event.powerAfter > event.powerBefore) {
      const p = this.fighters[event.fighterId];
      if (p !== undefined) p.popAt = now;
    }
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
    for (const p of this.fighters.splice(0)) this.despawnPuppet(p);
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }

  private materialFor(def: PartDef, fighterId: number): MaterialHandle {
    if (def.material === 'gear') return this.gearMaterial(def, -1);
    if (def.material === 'identity') return this.materials.identity[Math.max(0, fighterId) % this.materials.identity.length]!;
    if (def.material === 'glow') return this.materials.glow;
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
      const parent = def.parent === '' ? root : parts[index[def.parent]!]!;
      parts.push(
        world
          .spawn(
            { component: Transform, data: { pos: [def.pivot[0], def.pivot[1], def.pivot[2]] } },
            { component: ChildOf, data: { parent } },
            { component: MeshFilter, data: { assetHandle: source.meshes[i]! } },
            { component: MeshRenderer, data: { materials: [this.materialFor(def, fighterId)] } },
            // 部件一律写“跟随父级”：写成 visible 会盖过隐藏的根，死人就藏不住了。
            { component: Visibility, data: { state: VisibilityStateValue.inherited } },
            { component: ShadowParticipation, data: { cast: def.material !== 'glow', receive: true } },
          )
          .unwrap(),
      );
      index[def.name] = i;
    });
    this.entityCount += 1 + parts.length;
    this.meshEntityCount += parts.length;
    return {
      model: source.model, root, parts, index, shown: false, prevX: 0, prevZ: 0, yaw: 0, stride: 0,
      flashUntil: 0, flashing: false, gear: source.model.parts.map(() => 0), x: 0, y: 0, z: 0, popAt: -9, fresh: true,
    };
  }

  private despawnPuppet(p: Puppet): void {
    // 删根实体会连带删掉挂在它下面的部件。
    this.world.despawn(p.root).unwrap();
    this.entityCount -= 1 + p.parts.length;
    this.meshEntityCount -= p.parts.length;
  }

  private show(p: Puppet, shown: boolean): void {
    if (p.shown === shown) return;
    p.shown = shown;
    this.world.set(p.root, Visibility, { state: shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  private pose(p: Puppet, name: string, rx: number, ry = 0, rz = 0, lift = 0): void {
    const i = p.index[name];
    if (i === undefined) return;
    const pivot = p.model.parts[i]!.pivot;
    this.world.set(p.parts[i]!, Transform, { pos: [pivot[0], pivot[1] + lift, pivot[2]], quat: eulerQuat(rx, ry, rz) }).unwrap();
  }

  private flash(p: Puppet, now: number): void {
    const on = now < p.flashUntil;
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

  private updateFighter(f: Fighter, p: Puppet, alpha: number, dt: number, now: number, simTime: number): void {
    const deadFor = this.place(p, f, alpha, dt, simTime);
    if (deadFor === -2) return;
    const world = this.world;
    // 装备：和上次显示的不一样才换（材质 + 是否显示 + 大小）。
    p.model.parts.forEach((def, i) => {
      if (def.slot === undefined) return;
      const rarity = f.gear[def.slot] ?? -1;
      if (p.gear[i] === rarity + 2) return;
      p.gear[i] = rarity + 2;
      world.set(p.parts[i]!, MeshRenderer, { materials: [this.gearMaterial(def, rarity)] }).unwrap();
      if (def.showFrom !== undefined) {
        world.set(p.parts[i]!, Visibility, { state: rarity < def.showFrom ? VisibilityStateValue.hidden : VisibilityStateValue.inherited }).unwrap();
      }
      if (def.grow !== undefined) {
        const k = 1 + def.grow * rarity;
        world.set(p.parts[i]!, Transform, { scale: [k, k, k] }).unwrap();
      }
    });
    this.flash(p, now);

    const run = this.frozen ? 0 : Math.min(1, f.moveSpeed / 6);
    const swing = Math.sin(p.stride) * run * 0.75;
    const attackAge = f.lastAttackTick < 0 ? 9 : simTime - f.lastAttackTick / TICKS_PER_SECOND;
    const whirlAge = f.lastWhirlwindTick < 0 ? 9 : simTime - f.lastWhirlwindTick / TICKS_PER_SECOND;
    const dashing = f.dashTicks > 0 && !this.frozen ? 1 : 0;
    const whirl = whirlAge >= 0 && whirlAge < 0.5 ? 1 : 0;

    // 根：位置 + 朝向；旋风斩时整个人转两圈；死亡时向后倒下并下沉。
    let yaw = p.yaw;
    let tilt = 0;
    let sink = 0;
    if (whirl) yaw += smooth(whirlAge / 0.5) * Math.PI * 4;
    if (deadFor >= 0) {
      tilt = -smooth(deadFor / 0.4) * 1.5;
      sink = smooth((deadFor - 0.35) / 0.35) * 0.6;
    }
    const pop = deadFor >= 0 ? 1 : powerPopScale(now - p.popAt);
    world.set(p.root, Transform, { pos: [p.x, p.y - sink, p.z], quat: eulerQuat(tilt, yaw, 0), scale: [pop, pop, pop] }).unwrap();
    if (deadFor >= 0) return;

    const bob = Math.abs(Math.sin(p.stride)) * 0.06 * run;
    this.pose(p, 'torso', 0.1 * run + dashing * 0.55, 0, 0, bob - dashing * 0.15);
    this.pose(p, 'legL', dashing ? -0.9 : swing);
    this.pose(p, 'legR', dashing ? 0.7 : -swing);
    this.pose(p, 'cape', 0.12 + run * 0.6 + dashing * 0.6 + Math.sin(now * 5 + f.id) * 0.05);
    this.pose(p, 'head', -0.08 * run);
    if (whirl) {
      // 双臂平举，剑随身体扫一圈。
      this.pose(p, 'armL', 0, 0, -1.45);
      this.pose(p, 'armR', 0, 0, 1.45);
    } else if (attackAge >= 0 && attackAge < 0.42) {
      // 举剑过头 → 劈下 → 收回。
      const strike = attackAge < 0.28 ? -2.6 + smooth(attackAge / 0.28) * 2.2 : -0.4 * (1 - smooth((attackAge - 0.28) / 0.14));
      this.pose(p, 'armR', strike);
      this.pose(p, 'armL', -swing * 0.6 + 0.2);
    } else {
      this.pose(p, 'armL', dashing ? 0.9 : -swing * 0.8);
      this.pose(p, 'armR', dashing ? 0.9 : swing * 0.8 - 0.15);
    }
  }
}

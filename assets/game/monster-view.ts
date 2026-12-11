/**
 * 怪物的画面：每只怪 1 个网格实体（首领多 1 个光环），开场按这一局的怪物表建好、整场复用（死了只是隐藏）。
 * 这一版怪物成群（一局三百多只）、一两刀就死，所以这里的目标是“便宜 + 打击感”：
 *  - 省：站着不动的怪摆好一次就不再写；离镜头焦点很远（画面外）的怪完全不写，走近时补写一次；死透的隐藏；
 *  - 挨打：每一下都闪白 + 身体鼓一下（放大再弹回）；
 *  - 死亡：0.24 秒的“爆开”——先压扁鼓胀再瞬间缩没，同时由 fx.ts 放一圈碎片；
 *  - 动作只动整体：史莱姆弹跳、狼扑咬、石像魔砸地都用整体的位移 / 倾斜 / 压扁拉长做，不单独转手脚。
 * 这里只读模拟，绝不改它。怪物数量读 state.monsters，不写死。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { TICKS_PER_SECOND } from '../sim/config.ts';
import type { MatchState, Monster, SimEvent } from '../sim/types.ts';
import { angleDelta, eulerQuat } from './actor-view.ts';
import type { RoyaleMaterials } from './materials.ts';
import { buildMergedMonsterModels, type MonsterModel } from './monster-models.ts';
import type { HeightField } from './terrain-mesh.ts';

/**
 * 离镜头焦点超过这么远的怪物不更新画面。这是没传 range 时的默认值；
 * 游戏里每帧传的是按当前镜头距离和画面宽高比算出来的可见范围（royale-camera.ts 的 visibleGroundRadius），超宽屏会自动变大。
 */
export const MONSTER_VIEW_RANGE = 40;
/** 死亡“爆开”动作的时长（秒）。 */
export const MONSTER_POP_SECONDS = 0.24;
/** 挨打后闪白 / 鼓一下的时长（秒）。 */
const HIT_FLASH_SECONDS = 0.09;
const HIT_PUNCH_SECONDS = 0.16;

const smooth = (t: number) => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};

export interface MonsterPuppet {
  readonly model: MonsterModel;
  readonly root: EntityHandle;
  /** 首领的光环实体；其他怪物为 null。 */
  readonly glow: EntityHandle | null;
  shown: boolean;
  /** 插值用：上一步的位置。 */
  prevX: number;
  prevZ: number;
  /** 画面上的朝向（朝模拟的朝向平滑追过去）。 */
  yaw: number;
  /** 走路循环的相位。 */
  stride: number;
  /** 最近一次挨打的画面时间（秒）。 */
  hitAt: number;
  flashing: boolean;
  /** 这一帧画面上的位置（给头顶标签用）。 */
  x: number;
  y: number;
  z: number;
  /** 已经摆成静止姿势，没变化就不用再写。 */
  resting: boolean;
  /** 因为太远跳过了更新：实体还停在旧位置，走近后要先补写一次。 */
  stale: boolean;
  fresh: boolean;
}

interface Uploaded {
  readonly model: MonsterModel;
  readonly body: AssetHandle<'mesh'>;
  readonly glow: AssetHandle<'mesh'> | null;
}

export class MonsterView {
  readonly monsters: MonsterPuppet[] = [];
  private readonly meshes: AssetHandle<'mesh'>[] = [];
  private readonly models: Uploaded[];
  /** 带网格的实体数量（给预算检查用）。 */
  meshEntityCount = 0;
  /** 上一帧实际写了多少只怪的 Transform（给测试和调试看“省写”有没有生效）。 */
  lastWrites = 0;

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
      return { model, body, glow };
    });
  }

  private modelFor(tier: number): Uploaded {
    return this.models[Math.min(this.models.length, Math.max(1, tier)) - 1]!;
  }

  /** 新的一局：按这局的怪物表补齐 / 换掉木偶，全部回到初始状态。 */
  beginMatch(state: MatchState): void {
    for (let i = 0; i < state.monsters.length; i += 1) {
      const wanted = this.modelFor(state.monsters[i]!.tier);
      const existing = this.monsters[i];
      if (existing !== undefined && existing.model === wanted.model) continue;
      if (existing !== undefined) this.despawn(existing);
      this.monsters[i] = this.spawn(wanted);
    }
    for (const p of this.monsters.splice(state.monsters.length)) this.despawn(p);
    state.monsters.forEach((m, i) => {
      const p = this.monsters[i]!;
      p.prevX = m.x;
      p.prevZ = m.z;
      p.x = m.x;
      p.z = m.z;
      p.y = this.field.sample(m.x, m.z);
      p.yaw = m.yaw;
      p.stride = 0;
      p.hitAt = -9;
      p.fresh = true;
      p.resting = false;
      p.stale = false;
      // 复用的木偶还停在上一局的位置、可能还显示着：先藏起来，等它进了画面再由 update 摆好并显示。
      // 不这样做的话，新一局里离镜头很远的怪不会被更新，上一局的模型就会作为“幽灵”留在原地。
      this.show(p, false);
      this.flash(p, false);
    });
  }

  /** 模拟走一步之前调用：记下这一步之前的位置，画面在两步之间插值。 */
  captureBeforeStep(state: MatchState): void {
    const count = Math.min(this.monsters.length, state.monsters.length);
    for (let i = 0; i < count; i += 1) {
      const m = state.monsters[i]!, p = this.monsters[i]!;
      p.prevX = m.x;
      p.prevZ = m.z;
    }
  }

  /** 模拟事件：哪只怪挨打了就闪白 + 鼓一下。 */
  onEvent(event: SimEvent, now: number): void {
    if (event.type !== 'attack' || event.targetKind !== 'monster') return;
    const p = this.monsters[event.targetId];
    if (p !== undefined) p.hitAt = now;
  }

  /**
   * 每帧调用。alpha = 离下一步还差多少（0～1），dt = 这一帧的秒数，now = 画面时间（秒），
   * (focusX, focusZ) = 镜头盯着的位置，afterEnd = 比赛结束后又过了多少秒（没结束传 0），
   * range = 离焦点多远以内算“画面里”（米）。
   */
  update(state: MatchState, alpha: number, dt: number, now: number, focusX: number, focusZ: number, afterEnd = 0, range = MONSTER_VIEW_RANGE): void {
    const frozen = state.phase !== 'running';
    const simTime = (state.tick - 1 + alpha) / TICKS_PER_SECOND + afterEnd;
    this.lastWrites = 0;
    const count = Math.min(this.monsters.length, state.monsters.length);
    for (let i = 0; i < count; i += 1) this.updateOne(state.monsters[i]!, this.monsters[i]!, alpha, dt, now, simTime, frozen, focusX, focusZ, range);
  }

  dispose(): void {
    for (const p of this.monsters.splice(0)) this.despawn(p);
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }

  private spawn(source: Uploaded): MonsterPuppet {
    const world = this.world;
    const root = world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0] } },
        { component: MeshFilter, data: { assetHandle: source.body } },
        { component: MeshRenderer, data: { materials: [this.materials.actor] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: true, receive: true } },
      )
      .unwrap();
    let glow: EntityHandle | null = null;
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
    }
    this.meshEntityCount += glow === null ? 1 : 2;
    return {
      model: source.model, root, glow, shown: false, prevX: 0, prevZ: 0, yaw: 0, stride: 0, hitAt: -9, flashing: false,
      x: 0, y: 0, z: 0, resting: false, stale: false, fresh: true,
    };
  }

  private despawn(p: MonsterPuppet): void {
    // 删根实体会连带删掉挂在它下面的光环。
    this.world.despawn(p.root).unwrap();
    this.meshEntityCount -= p.glow === null ? 1 : 2;
  }

  private show(p: MonsterPuppet, shown: boolean): void {
    if (p.shown === shown) return;
    p.shown = shown;
    this.world.set(p.root, Visibility, { state: shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  private flash(p: MonsterPuppet, on: boolean): void {
    if (on === p.flashing) return;
    p.flashing = on;
    this.world.set(p.root, MeshRenderer, { materials: [on ? this.materials.flash : this.materials.actor] }).unwrap();
  }

  private updateOne(m: Monster, p: MonsterPuppet, alpha: number, dt: number, now: number, simTime: number, frozen: boolean, focusX: number, focusZ: number, range: number): void {
    const deadFor = m.alive ? -1 : simTime - m.deathTick / TICKS_PER_SECOND;
    const near = Math.hypot(m.x - focusX, m.z - focusZ) < range;
    // 死透了，或者死在画面外：直接隐藏。
    if (!m.alive && (m.deathTick < 0 || deadFor > MONSTER_POP_SECONDS || !near)) {
      this.show(p, false);
      this.flash(p, false);
      p.x = m.x;
      p.z = m.z;
      return;
    }
    // 画面外的活怪：不写，记一笔“位置过期”。
    if (!near) {
      p.stale = true;
      p.x = m.x;
      p.z = m.z;
      return;
    }
    const attackAge = m.lastAttackTick < 0 ? 9 : simTime - m.lastAttackTick / TICKS_PER_SECOND;
    const hitAge = now - p.hitAt;
    const moveSpeed = frozen ? 0 : m.moveSpeed;
    const rig = p.model.rig;
    const idle = m.alive && moveSpeed === 0 && attackAge > 0.6 && hitAge > HIT_PUNCH_SECONDS + 0.05;
    // 站着也要一直动的：史莱姆（晃）和头顶有光环的首领（光环转）。
    const alwaysMoving = rig === 'slime' || p.glow !== null;
    if (idle && p.resting && !p.stale && !p.fresh && !alwaysMoving) return;

    const jumped = p.fresh || p.stale || Math.hypot(m.x - p.prevX, m.z - p.prevZ) > 12;
    p.x = jumped ? m.x : p.prevX + (m.x - p.prevX) * alpha;
    p.z = jumped ? m.z : p.prevZ + (m.z - p.prevZ) * alpha;
    p.y = this.field.sample(p.x, p.z);
    p.yaw = jumped ? m.yaw : p.yaw + angleDelta(p.yaw, m.yaw) * (1 - Math.exp(-16 * dt));
    if (!frozen) p.stride += moveSpeed * dt * 1.5;
    p.fresh = false;
    p.stale = false;
    this.show(p, true);
    this.flash(p, deadFor >= 0 || hitAge < HIT_FLASH_SECONDS);

    const run = Math.min(1, moveSpeed / Math.max(1, m.speed));
    let sx = 1, sy = 1, sz = 1;
    let lift = 0, forward = 0, pitch = 0, roll = 0;
    if (rig === 'slime') {
      const wobble = Math.sin(now * (3 + run * 6) + m.id * 1.7);
      const lunge = attackAge >= 0 && attackAge < 0.3 ? Math.sin((attackAge / 0.3) * Math.PI) : 0;
      sy *= 1 + wobble * (0.07 + run * 0.14) - lunge * 0.25;
      sx *= 1 - wobble * (0.04 + run * 0.07);
      sz *= 1 - wobble * (0.04 + run * 0.07) + lunge * 0.5;
      lift = Math.max(0, wobble) * run * 0.3;
    } else if (rig === 'quadruped') {
      // 跑：上下颠 + 左右晃；扑咬：前半身抬起往前蹿。
      const gait = Math.sin(p.stride * 1.3);
      const lunge = attackAge >= 0 && attackAge < 0.3 ? Math.sin((attackAge / 0.3) * Math.PI) : 0;
      lift = Math.abs(gait) * 0.1 * run + lunge * 0.25;
      roll = gait * 0.07 * run;
      pitch = -lunge * 0.4;
      forward = lunge * 0.6;
    } else {
      // 巨人：走路左右摇；出手先后仰，再整个身子砸下去。
      const gait = Math.sin(p.stride * 0.55);
      roll = gait * 0.07 * run;
      lift = Math.abs(gait) * 0.08 * run;
      if (attackAge >= 0 && attackAge < 0.5) {
        pitch = attackAge < 0.28 ? -0.28 * smooth(attackAge / 0.28) : 0.42 * (1 - smooth((attackAge - 0.28) / 0.22));
      }
    }
    // 挨打：鼓一下再弹回。
    if (hitAge >= 0 && hitAge < HIT_PUNCH_SECONDS) {
      const k = 1 + 0.22 * (1 - hitAge / HIT_PUNCH_SECONDS);
      sx *= k;
      sy *= k;
      sz *= k;
    }
    // 死亡：先压扁鼓胀（像被拍扁），再瞬间缩没。
    if (deadFor >= 0) {
      const t = deadFor / MONSTER_POP_SECONDS;
      if (t < 0.35) {
        const k = smooth(t / 0.35);
        sx *= 1 + 0.5 * k;
        sz *= 1 + 0.5 * k;
        sy *= 1 - 0.5 * k;
      } else {
        const k = 1 - smooth((t - 0.35) / 0.65) * 0.96;
        sx *= 1.5 * k;
        sz *= 1.5 * k;
        sy *= 0.5 * k;
      }
      pitch = 0;
      roll = 0;
    }
    this.world
      .set(p.root, Transform, {
        pos: [p.x + Math.sin(p.yaw) * forward, p.y + lift, p.z + Math.cos(p.yaw) * forward],
        quat: eulerQuat(pitch, p.yaw, roll),
        scale: [sx, sy, sz],
      })
      .unwrap();
    this.lastWrites += 1;
    p.resting = idle;
    if (p.glow !== null && p.model.glow !== undefined) {
      const pivot = p.model.glow.pivot;
      this.world.set(p.glow, Transform, { pos: [pivot[0], pivot[1] + Math.sin(now * 2) * 0.1, pivot[2]], quat: eulerQuat(0, now * 0.8, 0) }).unwrap();
    }
  }
}

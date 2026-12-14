/**
 * 怪物的画面：每只怪 1 个网格实体（首领多 1 个光环 + 1 个脚下的软阴影圆片），开场按这一局的怪物表建好、整场复用（死了只是隐藏）。
 * 这一版怪物成群（一局三百多只）、一两刀就死，所以这里的目标是“便宜 + 打击感”：
 *  - 省：站着不动的怪摆好一次就不再写；离镜头焦点很远（画面外）的怪完全不写，走近时补写一次；死透的隐藏；
 *  - 挨打：每一下都闪白 + 身体“压扁 → 拉长 → 弹回”；
 *  - 死亡：0.24 秒的“爆开”——先拍扁鼓胀，再往上一抽缩没，同时由 fx.ts 放一团烟；
 *  - 重生：从 0 弹到 1.15 倍再回到 1（0.2 秒）；
 *  - 动作只动整体：棘妖弹跳（落地压扁、腾空拉长）、狼跑动时前后伸缩、扑咬前先往后坐一下、
 *    灰疤兽人和首领走一步沉一下、慢慢抬起再快速砸下——都用整体的位移 / 倾斜 / 挤压拉伸做，不单独转手脚。
 *    挤压拉伸保持体积（竖向乘 s 时横向乘 1/√s，见 toon-motion.ts）。
 *  - 第 5 轮：四档都是哑光的 actor 材质；挤压拉伸只保留三成（STRETCH_KEEP），首领的火光不转、只做很轻的呼吸。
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
import { BLOB_SHADOW_LIFT, blobShadowKit, groundTilt } from './blob-shadow.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import { MonsterModelLayer } from './model-monster-layer.ts';
import { buildMergedMonsterModels, type MonsterModel } from './monster-models.ts';
import type { HeightField } from './terrain-mesh.ts';
import { popIn, smoothstep as smooth } from './toon-motion.ts';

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
/** 挤压拉伸保留多少（1 = 第 4 轮的卡通弹性）。 */
const STRETCH_KEEP = 0.3;
/** 重生时“弹出来”的时长（秒）。 */
export const MONSTER_SPAWN_POP_SECONDS = 0.2;
/** 首领脚下软阴影圆片的半径（米）。 */
const BOSS_SHADOW_RADIUS = 2.7;

export interface MonsterPuppet {
  readonly model: MonsterModel;
  readonly root: EntityHandle;
  /** 首领的光环实体；其他怪物为 null。 */
  readonly glow: EntityHandle | null;
  /** 首领脚下的软阴影圆片（不挂在身体下面：身体会倾斜、挤压，圆片要一直贴着地）；其他怪物为 null。 */
  readonly shadow: EntityHandle | null;
  /** 身体平时用的材质（闪白结束后换回它）。 */
  readonly material: MaterialHandle;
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
  /** 上一帧是不是活着；最近一次重生的画面时间（秒），用来播“弹出来”。 */
  wasAlive: boolean;
  bornAt: number;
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
  readonly material: MaterialHandle;
}

export class MonsterView {
  readonly monsters: MonsterPuppet[] = [];
  private readonly meshes: AssetHandle<'mesh'>[] = [];
  private readonly models: Uploaded[];
  private readonly shadowMesh: AssetHandle<'mesh'>;
  /** 带网格的实体数量（给预算检查用）。 */
  meshEntityCount = 0;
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
    this.tierModels = new MonsterModelLayer(world, assets, field);
  }

  private modelFor(tier: number): Uploaded {
    return this.models[Math.min(this.models.length, Math.max(1, tier)) - 1]!;
  }

  /** 新的一局：按这局的怪物表补齐 / 换掉木偶，全部回到初始状态。 */
  beginMatch(state: MatchState): void {
    this.tierModels.reset();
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
      p.wasAlive = true;
      p.bornAt = -9;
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
    this.tierModels.dispose();
    for (const p of this.monsters.splice(0)) this.despawn(p);
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }

  private spawn(source: Uploaded): MonsterPuppet {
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
    return {
      model: source.model, root, glow, shadow, material: source.material, shown: false, prevX: 0, prevZ: 0, yaw: 0, stride: 0, hitAt: -9,
      wasAlive: true, bornAt: -9, flashing: false, x: 0, y: 0, z: 0, resting: false, stale: false, fresh: true,
    };
  }

  private despawn(p: MonsterPuppet): void {
    // 删根实体会连带删掉挂在它下面的光环；软阴影不挂在根下面，要单独删。
    this.world.despawn(p.root).unwrap();
    if (p.shadow !== null) this.world.despawn(p.shadow).unwrap();
    this.meshEntityCount -= 1 + (p.glow === null ? 0 : 1) + (p.shadow === null ? 0 : 1);
  }

  private show(p: MonsterPuppet, shown: boolean): void {
    if (p.shown === shown) return;
    p.shown = shown;
    const state = shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden;
    this.world.set(p.root, Visibility, { state }).unwrap();
    if (p.shadow !== null) this.world.set(p.shadow, Visibility, { state }).unwrap();
  }

  private flash(p: MonsterPuppet, on: boolean): void {
    if (on === p.flashing) return;
    p.flashing = on;
    this.world.set(p.root, MeshRenderer, { materials: [on ? this.materials.flash : p.material] }).unwrap();
  }

  private updateOne(m: Monster, p: MonsterPuppet, alpha: number, dt: number, now: number, simTime: number, frozen: boolean, focusX: number, focusZ: number, range: number): void {
    // 有美术模型的怪由模型层来画（占位模型被它藏起来）；没有模型时这一行什么也不做，照旧走下面的占位画法。
    if (this.tierModels.drive(m, p, alpha, dt, now, simTime, frozen, focusX, focusZ, range)) return;
    const deadFor = m.alive ? -1 : simTime - m.deathTick / TICKS_PER_SECOND;
    // 死了又活过来 = 重生：记下时间，下面播“弹出来”。
    if (m.alive && !p.wasAlive) p.bornAt = now;
    p.wasAlive = m.alive;
    const bornAge = now - p.bornAt;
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
    const idle = m.alive && moveSpeed === 0 && attackAge > 0.6 && hitAge > HIT_PUNCH_SECONDS + 0.05 && bornAge > MONSTER_SPAWN_POP_SECONDS + 0.05;
    // 站着也要一直动的：棘妖（晃）和头顶有光环的首领（光环转）。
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
      // 巨人（灰疤兽人 / 首领）：慢、重。走路左右摇，每一步落地时身体沉一下再弹回。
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
    // 重生：从 0 弹到 1.15 倍再回到 1。
    if (deadFor < 0 && bornAge >= 0 && bornAge < MONSTER_SPAWN_POP_SECONDS) {
      const k = Math.max(0.02, popIn(bornAge / MONSTER_SPAWN_POP_SECONDS));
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
    sx *= wide;
    sy *= stretch;
    sz *= wide;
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
      // 火光跟着身体，不转；只有很轻的明暗呼吸（整体略微胀缩）。
      const breathe = 1 + Math.sin(now * 2.2) * 0.012;
      this.world.set(p.glow, Transform, { pos: [pivot[0], pivot[1], pivot[2]], quat: [0, 0, 0, 1], scale: [breathe, breathe, breathe] }).unwrap();
    }
    if (p.shadow !== null) {
      const r = BOSS_SHADOW_RADIUS * fade;
      this.world.set(p.shadow, Transform, { pos: [p.x, p.y + BLOB_SHADOW_LIFT, p.z], quat: groundTilt(this.field, p.x, p.z, 1.5), scale: [r, 1, r] }).unwrap();
    }
  }
}

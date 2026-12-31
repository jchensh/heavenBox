/**
 * 职业的画面：前摇的地面预警、赤潮的伤害范围、技能特效（交给 class-ult.ts）、每个职业的背饰。机制触发的小记号归 fx.ts 管。
 * 预警和伤害范围不靠贴图：特效的总图加载不出来时，“哪里不能站”照样看得见。
 *
 * 预警和圈全部照着规则状态画，不靠事件记账：预警 = 这个人 cls.cast 里有东西，圈 = tideTicks 还没走完。
 * 所以被晕、死亡、换局、时间加速都不用单独处理，也不会有哪一次忘了收。
 * 每人固定四块：一块预警、一块圈、一件背饰、一张特效画布，8 个人 32 个实体；一个有职业的人都没有时一个也不建。材质只多 1 个（特效总图的）。
 * 背饰只是替身：战士模型里有这个职业的标志件（sign_…）时就不画，两样不会同时出现，所以现在实际是 24 个。
 * 只读模拟状态，不写规则。根插件 royale.pack.ts 只和 ClassView 打交道。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import { CLASSES, TICKS_PER_SECOND } from '../sim/config.ts';
import { skillConfig } from '../sim/classes.ts';
import type { ClassId, Fighter, MatchState, SimEvent } from '../sim/types.ts';
import { type BackMount, mulQuat } from './class-mount.ts';
import { backKit, backSway } from './class-back.ts';
import { CAST_LOOK, castEdge, castPaint, TIDE_RIM, smooth01, tideFront, tidePaint } from './class-looks.ts';
import { GroundPatch, type PatchField, type PatchShape, shapeLayout, shapeReach } from './class-patch.ts';
import { ClassUlts, OVER_FADE } from './class-ult.ts';
import type { FxAnchor } from './fx.ts';
import type { RoyaleMaterials } from './materials.ts';
import { selfId } from './self-id.ts';
import { bodyScale, SELF_LOOK, standsOut } from './self-look.ts';

/** 每个角色这一帧画在哪（下标 = 玩家 id，y 是脚底）。back = 背饰挂在哪（actor-view.ts 每帧给）；null = 模型自带职业标志件，不画背饰。 */
export type ClassAnchor = FxAnchor & { readonly yaw: number; readonly shown: boolean; readonly back?: BackMount | null };

interface Back {
  readonly entity: EntityHandle;
  readonly parent: EntityHandle;
  readonly id: ClassId;
  /** 建的时候这个人是不是自己（自己的背饰提亮过）：联机时两局之间“自己”换了号（self-id.ts），对不上就重建。 */
  readonly own: boolean;
}

interface Slot {
  readonly cast: GroundPatch;
  readonly aura: GroundPatch;
  back: Back | null;
}

const TIDE = CLASSES.bloodpact.ult;

export class ClassView {
  private readonly slots: Slot[] = [];
  /** 技能特效（赤潮、剑影、风带、分身……），见 class-ult.ts。 */
  readonly ults: ClassUlts;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    private readonly materials: RoyaleMaterials,
    private readonly field: PatchField,
  ) {
    this.ults = new ClassUlts(world, assets, field);
  }

  /** 一共占几个带网格的实体（算进 royale.pack.ts 的预算）。 */
  get meshEntityCount(): number {
    return this.slots.reduce((sum, s) => sum + 2 + (s.back === null ? 0 : 1), 0) + this.ults.meshEntityCount;
  }
  /** 自己建了几个材质：特效总图加载好了 = 1，其余借公共的。 */
  get materialCount(): number {
    return this.ults.materialCount;
  }

  /** 这一帧显示着几块预警、几个圈、几件背饰（测试和调试用）。 */
  get shown(): { readonly casts: number; readonly auras: number; readonly backs: number } {
    const count = (is: (s: Slot) => boolean): number => this.slots.filter(is).length;
    return { casts: count((s) => s.cast.shown), auras: count((s) => s.aura.shown), backs: count((s) => s.back !== null) };
  }

  /** 某个人的预警 / 圈（测试量形状用）。 */
  patchesOf(id: number): { readonly cast: GroundPatch; readonly aura: GroundPatch } | null {
    return this.slots[id] ?? null;
  }
  backOf(id: number): EntityHandle | null {
    return this.slots[id]?.back?.entity ?? null;
  }

  /** 新的一局：收起所有预警和圈；这一局没人有职业就把实体全还掉。背饰在下一次 update 里按新的职业换。 */
  beginMatch(state: MatchState): void {
    this.ults.reset();
    if (state.fighters.every((f) => f.classId === null)) {
      this.dropAll();
      this.ults.clear();
    } else this.ensure(state);
    for (const s of this.slots) {
      s.cast.hide();
      s.aura.hide();
    }
  }

  /** 放出来、打中、打空、冲刺：交给特效。预警、圈和背饰都照状态画，不看事件。 */
  onEvent(event: SimEvent, now: number, state: MatchState): void {
    this.ults.onEvent(event, now, state);
  }

  /** 每帧。anchors = 每个角色这一帧画在哪（下标 = 玩家 id）；simTime = 规则时间（秒，带插值）；focus = 镜头对着谁（特效先画近的，不给就是自己，见 self-id.ts）。 */
  update(state: MatchState, anchors: readonly ClassAnchor[], now: number, simTime: number, focus?: { readonly x: number; readonly z: number }): void {
    this.ensure(state);
    // 画面比规则晚不到一步：离“这一步走完”还差多少步（0～1）。比赛结束后 simTime 会一直往前走，按 0 算。
    const lag = Math.min(1, Math.max(0, state.tick - simTime * TICKS_PER_SECOND));
    // 比赛结束了，活着的人开着的大招还剩多浓（1 → 0）。
    const running = state.phase === 'running', keep = running ? 1 : 1 - smooth01((simTime - state.tick / TICKS_PER_SECOND) / OVER_FADE);
    this.slots.forEach((slot, i) => {
      const f = state.fighters[i], at = anchors[i];
      const live = f !== undefined && at !== undefined && f.alive && at.shown;
      if (live && running) this.drawCast(slot, f, at, lag);
      else slot.cast.hide();
      if (live && keep > 0) this.drawTide(slot, f, at, lag, keep);
      else slot.aura.hide();
      this.dressBack(slot, i, f?.classId ?? null, at?.back ?? null);
      if (slot.back !== null) this.swayBack(slot.back, at!.back!, state.phase === 'running' ? f!.moveSpeed : 0, now);
    });
    this.ults.update(state, anchors, now, lag, focus?.x, focus?.z, keep);
  }

  private drawCast(slot: Slot, f: Fighter, at: ClassAnchor, lag: number): void {
    const { cast } = f.cls;
    if (cast === null) return slot.cast.hide();
    const { shape } = skillConfig(cast.skill), threat = f.id !== selfId();
    const progress = Math.min(1, Math.max(0, 1 - (cast.ticks + lag) / Math.max(1, cast.totalTicks)));
    // 不打人的大招没有判定范围：只在脚边收一个淡淡的小圈，谁放都一样，免得被当成要躲的东西。
    const real: PatchShape = shape.kind === 'self' ? { kind: 'circle', radius: CAST_LOOK.selfRadius * bodyScale(f.id) } : shape;
    const scary = threat && shape.kind !== 'self', front = progress * shapeReach(real);
    slot.cast.draw(at.x, at.z, cast.dirX, cast.dirZ, shapeLayout(real, castEdge(scary, cast.ult), front), castPaint(scary, cast.ult, front));
  }

  /** 赤潮的伤害范围：一条边线和很淡的底，跟着人走。旋臂、浪和血珠是特效，盖在它上面。 */
  private drawTide(slot: Slot, f: Fighter, at: ClassAnchor, lag: number, keep: number): void {
    if (f.cls.tideTicks <= 0) return slot.aura.hide();
    const left = (f.cls.tideTicks + lag) / TICKS_PER_SECOND, age = Math.max(0, TIDE.durationSeconds - left), shape = TIDE.shape as PatchShape;
    slot.aura.draw(at.x, at.z, 0, 1, shapeLayout(shape, TIDE_RIM, tideFront(age)), tidePaint(age, Math.min(left, CAST_LOOK.fadeOut * keep), f.id !== selfId()));
  }

  /** 背饰直接挂在身体上（有骨骼挂点就挂骨骼），跟着动作、放大、倒地和隐藏走，不用每帧算位置。换职业、换身体（占位木偶 ↔ 美术模型）、“自己”换了号时重新挂。 */
  private dressBack(slot: Slot, fighterId: number, id: ClassId | null, mount: BackMount | null): void {
    const own = fighterId === selfId();
    if (slot.back !== null && slot.back.id === id && slot.back.parent === mount?.parent && slot.back.own === own) return;
    this.undressBack(slot);
    if (id === null || mount === null) return;
    const kit = backKit(id);
    // 主角全身提亮，背饰也一样，不然背上一块是黑的。
    if (standsOut(fighterId)) kit.tint(SELF_LOOK.gain);
    const mesh = this.assets.createOwned(kit.toMeshAsset()).unwrap();
    const entity = this.world
      .spawn(
        { component: Transform, data: { pos: [...mount.pos], quat: [...mount.quat], scale: [mount.scale, mount.scale, mount.scale] } },
        { component: ChildOf, data: { parent: mount.parent } },
        { component: MeshFilter, data: { assetHandle: mesh } },
        // 不蒙皮的公共材质：不能借战士文件里那几个（蒙皮和不蒙皮不能共用一个材质，见 docs/feedback.md 2026-12-16）。
        { component: MeshRenderer, data: { materials: [this.materials.actor] } },
        { component: Visibility, data: { state: VisibilityStateValue.inherited } },
        { component: ShadowParticipation, data: { cast: true, receive: true } },
      )
      .unwrap();
    this.assets.release(mesh).unwrap();
    slot.back = { entity, parent: mount.parent, id, own };
  }

  private undressBack(slot: Slot): void {
    // 身体拆掉时挂在上面的背饰已经跟着没了，这时不用再删。
    if (slot.back !== null && this.world.get(slot.back.entity, Transform).ok) this.world.despawn(slot.back.entity).unwrap();
    slot.back = null;
  }

  private swayBack(back: Back, mount: BackMount, moveSpeed: number, now: number): void {
    const lean = backSway(back.id, moveSpeed, now);
    if (lean === 0) return;
    this.world.set(back.entity, Transform, { quat: mulQuat(mount.quat, [Math.sin(lean / 2), 0, 0, Math.cos(lean / 2)]) }).unwrap();
  }

  /** 有人有职业时才建预警和圈的实体，按这局的人数补齐。展台会在开局以后才给人职业，所以每帧都看一眼。 */
  private ensure(state: MatchState): void {
    if (state.fighters.every((f) => f.classId === null)) return;
    this.ults.prepare(state.fighters.length);
    if (this.slots.length === state.fighters.length) return;
    const patch = (): GroundPatch => new GroundPatch(this.world, this.assets, this.materials.glowSoft, this.field);
    while (this.slots.length < state.fighters.length) this.slots.push({ cast: patch(), aura: patch(), back: null });
    for (const slot of this.slots.splice(state.fighters.length)) this.drop(slot);
  }

  private drop(slot: Slot): void {
    this.undressBack(slot);
    slot.cast.dispose();
    slot.aura.dispose();
  }

  private dropAll(): void {
    for (const slot of this.slots.splice(0)) this.drop(slot);
  }

  dispose(): void {
    this.dropAll();
    this.ults.dispose();
  }
}

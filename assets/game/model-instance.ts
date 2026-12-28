/**
 * 摆进场景里的一个美术模型（一个战士、一只怪、一套环境件的模板……）。
 *
 * 实体结构：
 *   root（位置 / 朝向 / 显隐由游戏每帧写；动画播放器也挂在它上面）
 *    └ mount（清单里登记的固定缩放 / 转向 / 平移）
 *       └ 引擎实例化出来的模型（节点、骨骼、网格，全是普通实体）
 *
 * 能做的事：摆位置、显示 / 隐藏、按名字显示 / 隐藏某个节点（换装；装备节点都是蒙皮网格，包括武器）、给某个材质换成染过色的那一份、
 * 把某个节点的网格换成带顶点色的副本（队伍色 / 装备金属色，见 model-vertex-tint.ts）、把用不上的节点整个收起来（别的职业的装束）、
 * 把 clip-map.ts 算出来的“每个片段的时间和权重”写给引擎的动画播放器。
 * 这里不决定“该播什么、该穿什么”，那是各个画面模块（model-hero-layer.ts 等）的事。
 */
import { AnimationPlayer, AnimationTargetId, bindAnimationTargets, defineAnimationMask } from '@forgeax/engine/animation';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { ChildOf, collectSubtree, Name, Transform } from '@forgeax/engine/scene';
import { Skin } from '@forgeax/engine/skinning';
import type { AssetHandle } from '@forgeax/engine/types';
import { ClipDriver, type ClipTable } from './clip-map.ts';
import type { ResolvedSlot, OverlayState } from './model-slots.ts';

type MaterialHandle = AssetHandle<'material'>;

/** 一个已经加载好的模型文件：场景、动画片段、材质（都是引擎的资产句柄）。 */
export interface LoadedModel {
  readonly scene: AssetHandle<'scene'>;
  readonly clips: readonly { readonly name: string; readonly duration: number; readonly handle: AssetHandle<'animation-clip'> }[];
  /** 材质名 → 模型自带的材质。 */
  readonly materials: ReadonlyMap<string, MaterialHandle>;
  /** 实例化之后的补充步骤（只有测试用的内存加载器需要：它要自己把蒙皮绑上）。 */
  readonly finish?: (world: World, nodes: ReadonlyMap<string, EntityHandle>) => void;
  /** 归还全部句柄。 */
  release(): void;
}

interface MeshNode {
  readonly entity: EntityHandle;
  readonly name: string;
  readonly mesh: AssetHandle<'mesh'>;
  /** 这个网格的材质位名字（= glb 里的材质名）。 */
  readonly slots: readonly string[];
  /** 每个材质位现在用的替换材质（null = 用模型自带的）。 */
  readonly overrides: (MaterialHandle | null)[];
  /** 现在换上的网格副本（带顶点色的那一份；null = 用模型自带的网格）。 */
  meshOverride: AssetHandle<'mesh'> | null;
  /** 正在闪白时盖在最上面的那份提亮的网格（null = 没在闪）。和上面那一份分开记：闪的时候照样能换装，闪完露出来的就是现在该穿的。 */
  flash: AssetHandle<'mesh'> | null;
  /** 收起来了（见 stowNodes）：网格、材质、蒙皮都摘掉了，拿出来时照 skin 装回去；null = 正用着。 */
  stowed: { readonly skin: SkinData | null } | null;
}

interface SkinData {
  readonly skeleton: AssetHandle<'skeleton'>;
  readonly joints: readonly EntityHandle[];
  readonly affinePoint: boolean;
}

/** 一个节点上的网格和它的材质位（给“只借用网格”的用法：地上的散件、环境套件）。 */
export interface NodeMesh {
  readonly mesh: AssetHandle<'mesh'>;
  readonly slots: readonly string[];
}

const HIDDEN_Y = -500;
const NO_OVERLAY: readonly OverlayState[] = [];
const MIXED_SKIN_WARNED = new Set<string>();

function yawQuat(yaw: number, pitch = 0): [number, number, number, number] {
  // 先俯仰（绕 X）再转身（绕 Y）。
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  const cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2);
  return [cy * sx, sy * cx, -sy * sx, cy * cx];
}

/** 画面上的朝向朝目标朝向平滑追过去（和占位模型同一个手感）。 */
export function turnToward(current: number, target: number, dt: number): number {
  let d = (target - current) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return current + d * (1 - Math.exp(-16 * dt));
}

export class ModelInstance {
  readonly root: EntityHandle;
  /** 节点名 → 实体（重名时取先遇到的那个）。 */
  readonly nodes = new Map<string, EntityHandle>();
  readonly driver: ClipDriver | null;
  /** 这个实例一共有多少实体（预算统计用；其中带网格的见 meshEntityCount）。 */
  readonly entityCount: number;
  /** 建的时候没做成的事（比如动画没绑上），给人看的。 */
  readonly issues: string[] = [];
  private readonly meshNodes: MeshNode[] = [];
  /** 会被动画驱动的实体（骨骼等）和它们的初始姿势。 */
  private readonly rest: { readonly entity: EntityHandle; readonly pos: number[]; readonly quat: number[]; readonly scale: number[] }[] = [];
  /** 上一帧哪些片段的权重大于 0（按位记）。 */
  private activeClips = 0;
  private readonly nodeShown = new Map<string, boolean>();
  /** 上半身 / 下半身的动画遮罩（槽位写了 overlay、并且骨架里找得到那根根骨骼时才有；0 = 没有）。 */
  private upperMask = 0;
  private lowerMask = 0;
  /** 上半身的骨骼（做“两半各占多少”的过渡遮罩用）。 */
  private upperTargets: readonly string[] = [];
  /** 现在写给引擎的遮罩：每个片段一个（0 = 不遮）；空 = 全部不遮。 */
  private masks: readonly number[] = [];
  private shown = false;
  private flashing = false;
  private disposed = false;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    readonly slot: ResolvedSlot,
    private readonly model: LoadedModel,
    table: ClipTable,
    private readonly onDispose: (instance: ModelInstance) => void,
  ) {
    this.root = world
      .spawn({ component: Transform, data: { pos: [0, HIDDEN_Y, 0] } }, { component: Visibility, data: { state: VisibilityStateValue.hidden } })
      .unwrap();
    try {
      const mount = world
        .spawn(
          { component: Transform, data: { pos: [slot.offset[0], slot.offset[1], slot.offset[2]], quat: yawQuat(slot.yaw), scale: [slot.scale, slot.scale, slot.scale] } },
          { component: ChildOf, data: { parent: this.root } },
          { component: Visibility, data: { state: VisibilityStateValue.inherited } },
        )
        .unwrap();
      const sceneRoot = assets.instantiate(model.scene, world, mount);
      if (!sceneRoot.ok) throw new Error(`实例化失败：${String((sceneRoot.error as { code?: unknown }).code ?? sceneRoot.error)}`);
      const subtree = [...collectSubtree(world, sceneRoot.value)] as EntityHandle[];
      const targets: EntityHandle[] = [];
      for (const entity of subtree) {
        const name = world.get(entity, Name);
        const label = name.ok ? String((name.value as { value: unknown }).value) : '';
        if (label !== '' && !this.nodes.has(label)) this.nodes.set(label, entity);
        // 每个实体都写上“显隐跟随父级”：隐藏 root 或某个装备节点时，下面挂的东西要一起藏住。
        if (!world.hasComponent(entity, Visibility)) world.addComponent(entity, { component: Visibility, data: { state: VisibilityStateValue.inherited } }).unwrap();
        if (world.hasComponent(entity, AnimationTargetId)) {
          targets.push(entity);
          const t = world.get(entity, Transform).unwrap();
          this.rest.push({ entity, pos: [...t.pos], quat: [...t.quat], scale: [...t.scale] });
        }
        if (!world.hasComponent(entity, MeshFilter)) continue;
        const mesh = (world.get(entity, MeshFilter).unwrap() as { assetHandle: AssetHandle<'mesh'> }).assetHandle;
        const read = assets.read(mesh, ['materialSlots'] as never) as { ok: boolean; value?: { materialSlots?: readonly { slotName?: string }[] } };
        const slots = read.ok ? (read.value?.materialSlots ?? []).map((s) => s.slotName ?? '') : [];
        this.meshNodes.push({ entity, name: label, mesh, slots, overrides: slots.map(() => null), meshOverride: null, flash: null, stowed: null });
        if (!world.hasComponent(entity, ShadowParticipation)) {
          world.addComponent(entity, { component: ShadowParticipation, data: { cast: slot.castShadow, receive: true } }).unwrap();
        }
      }
      model.finish?.(world, this.nodes);
      this.checkSkinnedMaterials();
      this.entityCount = 2 + subtree.length;

      let driver: ClipDriver | null = null;
      if (model.clips.length > 0) {
        const zeros = model.clips.map(() => 0);
        const added = world.addComponent(this.root, {
          component: AnimationPlayer,
          data: { clips: model.clips.map((c) => c.handle), times: [...zeros], weights: [...zeros], speeds: [...zeros] },
        });
        const bound = added.ok ? bindAnimationTargets(world, this.root, targets) : added;
        if (bound.ok) driver = new ClipDriver(table);
        else this.issues.push(`动画没绑上：${String((bound.error as { code?: unknown }).code ?? bound.error)}`);
        if (driver !== null && slot.overlay !== null) this.buildOverlayMasks(slot.overlay.root);
      }
      this.driver = driver;
    } catch (error) {
      world.despawn(this.root).unwrap();
      throw error;
    }
  }

  /** 文件里有没有这个节点（收起来的也算有）。 */
  hasNode(name: string): boolean {
    return this.nodes.has(name);
  }

  /** 现在带网格的实体有多少（预算统计用）：藏着的装备也算，收起来的不算。 */
  get meshEntityCount(): number {
    return this.meshNodes.reduce((n, m) => n + (m.stowed === null ? 1 : 0), 0);
  }

  /**
   * 把用不上的网格节点收起来：unused 说了算，不在里面的拿出来。拿出来的是刚建好时的样子（自带的网格和材质、显示着），染色要重新做。
   *
   * 为什么不是藏着就行：藏着的实体引擎虽然不画，但照样在场景数据里占一行，它的网格、材质和贴图也照样搬给显卡，还占“带网格的实体”预算。
   * 战士文件里有四个职业的装束，一个人只穿一套，全留着的话 8 个人要多一百多个。收起来 = 摘掉网格、材质、蒙皮三个组件，只剩一个空节点。
   * 收之前，挂在上面的借来的染色材质要先还掉（和换装一样，由调用方管）。
   */
  stowNodes(unused: ReadonlySet<string>): void {
    if (this.disposed) return;
    const world = this.world;
    for (const m of this.meshNodes) {
      if (unused.has(m.name) === (m.stowed !== null)) continue;
      if (m.stowed === null) {
        const skin = world.hasComponent(m.entity, Skin) ? world.get(m.entity, Skin).unwrap() : null;
        // 骨骼列表要抄一份：组件摘掉以后原来那块内存就归引擎了。
        m.stowed = { skin: skin === null ? null : { skeleton: skin.skeleton, joints: [...skin.joints] as EntityHandle[], affinePoint: skin.affinePoint } };
        m.overrides.fill(null);
        m.meshOverride = null;
        m.flash = null;
        this.setNodeVisible(m.name, false);
        world.removeComponent(m.entity, MeshRenderer).unwrap();
        world.removeComponent(m.entity, MeshFilter).unwrap();
        if (skin !== null) world.removeComponent(m.entity, Skin).unwrap();
      } else {
        const { skin } = m.stowed;
        m.stowed = null;
        if (skin !== null) world.addComponent(m.entity, { component: Skin, data: { ...skin, joints: [...skin.joints] } }).unwrap();
        world.addComponent(m.entity, { component: MeshFilter, data: { assetHandle: m.mesh } }).unwrap();
        world.addComponent(m.entity, { component: MeshRenderer, data: { materials: [] } }).unwrap();
        this.setNodeVisible(m.name, true);
      }
    }
  }

  /**
   * 引擎的规矩：一个材质要么给蒙皮网格用、要么给不蒙皮的网格用（导入时按“谁在用它”定着色器）。
   * 同一个材质两边都用了的话，不蒙皮的那几个节点画不出来，控制台每帧刷 material-skin-attr-missing。
   * 这里在建实例时查一遍，把原因写进 issues 和控制台（每个文件只报一次），免得只看到“武器不见了”。
   */
  private checkSkinnedMaterials(): void {
    const use = new Map<string, { skinned: string[]; rigid: string[] }>();
    for (const m of this.meshNodes) {
      const skinned = this.world.hasComponent(m.entity, Skin);
      for (const name of m.slots) {
        const entry = use.get(name) ?? { skinned: [], rigid: [] };
        (skinned ? entry.skinned : entry.rigid).push(m.name);
        use.set(name, entry);
      }
    }
    for (const [name, entry] of use) {
      if (entry.skinned.length === 0 || entry.rigid.length === 0) continue;
      const issue = `材质 ${name} 同时用在蒙皮的网格（${entry.skinned.join('、')}）和不蒙皮的网格（${entry.rigid.join('、')}）上：不蒙皮的那几个画不出来，请把它们也蒙皮（100% 绑到一根骨骼）或换一个材质`;
      this.issues.push(issue);
      if (!MIXED_SKIN_WARNED.has(`${this.slot.file}|${name}`)) {
        MIXED_SKIN_WARNED.add(`${this.slot.file}|${name}`);
        console.warn(`[models] ${this.slot.file}：${issue}`);
      }
    }
  }

  /** 这个模型能不能做上半身叠加，能的话是哪些状态（传给 ClipDriver.step）。 */
  get overlayStates(): readonly OverlayState[] {
    return this.upperMask !== 0 && this.slot.overlay !== null ? this.slot.overlay.states : NO_OVERLAY;
  }

  /** 上半身 = root 这根骨骼和它下面所有会被动画驱动的骨骼；其余的都算下半身。找不到 root 就不建（退回整身播）。 */
  private buildOverlayMasks(rootName: string): void {
    const world = this.world;
    const rootBone = this.nodes.get(rootName);
    if (rootBone === undefined) {
      this.issues.push(`找不到骨骼 ${rootName}：上半身叠加不生效`);
      return;
    }
    const upper: { targetId: string; weight: number }[] = [];
    for (const entity of collectSubtree(world, rootBone) as Iterable<EntityHandle>) {
      if (!world.hasComponent(entity, AnimationTargetId)) continue;
      upper.push({ targetId: String((world.get(entity, AnimationTargetId).unwrap() as { value: unknown }).value), weight: 1 });
    }
    if (upper.length === 0) return;
    const up = defineAnimationMask(upper as never, 0);
    const low = defineAnimationMask(upper.map((t) => ({ ...t, weight: 0 })) as never, 1);
    if (!up.ok || !low.ok) {
      this.issues.push('上半身遮罩建不出来：上半身叠加不生效');
      return;
    }
    this.upperMask = world.allocSharedRef('AnimationMask', up.value) as unknown as number;
    this.lowerMask = world.allocSharedRef('AnimationMask', low.value) as unknown as number;
    this.upperTargets = upper.map((t) => t.targetId);
  }

  /**
   * 片段 i 这一帧该用哪个遮罩。引擎里一个片段只有一个权重，每根骨骼再乘上遮罩里的数；驱动给的是“下半身占多少、上半身占多少”，
   * 权重写的是大的那个（clip-map.ts），小的那一半在遮罩里打折。两半一样 = 不遮（0）。
   * 两半都有、又不一样多的情况只出现在过渡的那几帧（比如打到一半停下，攻击片段的上半身已经满了、下半身正在淡入）：现做一个，记进 fresh，写进播放器以后就还掉。
   */
  private maskFor(i: number, fresh: number[]): number {
    const lower = this.driver!.lower[i]!, upper = this.driver!.upper[i]!;
    if (lower === upper) return 0;
    if (lower === 0) return this.upperMask;
    if (upper === 0) return this.lowerMask;
    const most = Math.max(lower, upper);
    const mask = defineAnimationMask(this.upperTargets.map((targetId) => ({ targetId, weight: upper / most })) as never, lower / most);
    if (!mask.ok) return 0;
    const handle = this.world.allocSharedRef('AnimationMask', mask.value) as unknown as number;
    fresh.push(handle);
    return handle;
  }

  /** 显示 / 隐藏整个模型（隐藏时同时挪到地下，双保险）。 */
  setShown(shown: boolean): void {
    if (this.disposed || shown === this.shown) return;
    this.shown = shown;
    this.world.set(this.root, Visibility, { state: shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    if (shown) return;
    // 藏起来就不闪了：怪的模型马上会给别的怪用，不能带着上一只的白。
    this.setFlash(null);
    this.world.set(this.root, Transform, { pos: [0, HIDDEN_Y, 0] }).unwrap();
    // 藏着的模型不用再算动作：权重不清零的话，引擎每帧照样把它全身骨骼算一遍。怪物的模型用完是留在池子里备用的，
    // 六种怪的池子都摆满（105 个）又都藏着时，白算的这一份每帧要 3 毫秒左右（2026-12-22 在测试里量的），清零以后是 0.2 毫秒。
    // 再拿出来用时 applyAnimation 会重新写权重。
    if (this.driver !== null) this.world.set(this.root, AnimationPlayer, { weights: this.driver.weights.map(() => 0) }).unwrap();
  }

  get isShown(): boolean {
    return this.shown;
  }

  /** 摆位置。yaw = 朝向（弧度，0 = 朝 +Z）；pitch = 向后放倒多少（弧度，倒地的退路用）；scale = 额外的整体缩放。 */
  place(x: number, y: number, z: number, yaw: number, pitch = 0, scale = 1): void {
    if (this.disposed) return;
    this.world.set(this.root, Transform, { pos: [x, y, z], quat: yawQuat(yaw, pitch), scale: [scale, scale, scale] }).unwrap();
  }

  /** 按名字显示 / 隐藏一个节点（和它下面挂的东西）。节点不存在返回 false。 */
  setNodeVisible(name: string, visible: boolean): boolean {
    const entity = this.nodes.get(name);
    if (entity === undefined || this.disposed) return false;
    if (this.nodeShown.get(name) === visible) return true;
    this.nodeShown.set(name, visible);
    this.world.set(entity, Visibility, { state: visible ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    return true;
  }

  /**
   * 把名叫 material 的材质换成 handle（传 null = 换回模型自带的）。node 不传 = 整个模型里所有用到它的网格；
   * 传了 = 只换那个节点上的（同一个 gear_metal，武器和头盔可以是不同品质的颜色）。返回换了几个网格。
   */
  setMaterial(material: string, handle: MaterialHandle | null, node?: string): number {
    if (this.disposed) return 0;
    let changed = 0;
    for (const m of this.meshNodes) {
      if (m.stowed !== null || (node !== undefined && m.name !== node)) continue;
      const index = m.slots.indexOf(material);
      if (index < 0 || m.overrides[index] === handle) continue;
      m.overrides[index] = handle;
      if (this.writeMaterials(m, material)) changed += 1;
    }
    return changed;
  }

  /**
   * 把这个网格节点的材质列表按现在的状态重写一遍（换材质、换网格之后都要调）。
   * 什么都没换（没有替换材质，网格也是自带的）时写空列表 = 让引擎用网格自带的材质；
   * 否则写完整的一列：引擎的“替换材质”是按材质位排的，没替换的位置填模型自带的那个。
   * 换了网格副本时也显式填——副本上“默认用哪个材质”的绑定在正式资源包上没验证过，不去依赖它。
   * 返回 false = 写不了（多材质位的节点有的位置找不到自带材质）。what 只用在报错的文字里。
   */
  private writeMaterials(m: MeshNode, what: string): boolean {
    if (m.meshOverride === null && m.flash === null && m.overrides.every((o) => o === null)) {
      this.world.set(m.entity, MeshRenderer, { materials: [] }).unwrap();
      return true;
    }
    const list: MaterialHandle[] = [];
    let complete = true;
    for (let i = 0; i < m.slots.length; i += 1) {
      const use = m.overrides[i] ?? this.model.materials.get(m.slots[i]!);
      if (use === undefined) complete = false;
      else list.push(use);
    }
    if (complete) {
      this.world.set(m.entity, MeshRenderer, { materials: list }).unwrap();
      return true;
    }
    if (m.slots.length > 1) {
      this.issues.push(`节点 ${m.name} 有的材质位找不到自带材质，没法只换 ${what}`);
      return false;
    }
    // 只有一个材质位、又找不到自带材质：有替换材质就用它，没有就交给引擎用网格自带的绑定。
    const only = m.overrides[0] ?? null;
    this.world.set(m.entity, MeshRenderer, { materials: only === null ? [] : [only] }).unwrap();
    return true;
  }

  /**
   * 把名叫 node 的节点的网格换成 mesh（带顶点色的副本，见 model-registry.ts 的 tintedMesh）；传 null = 换回模型自带的网格。
   * 蒙皮不受影响：骨架绑在实体上，不跟网格走；副本的蒙皮数据和原网格逐值相同。返回 false = 没有这个网格节点（或者它收起来了）。
   */
  setNodeMesh(node: string, mesh: AssetHandle<'mesh'> | null): boolean {
    if (this.disposed) return false;
    let found = false;
    for (const m of this.meshNodes) {
      if (m.name !== node || m.stowed !== null) continue;
      found = true;
      if (m.meshOverride === mesh) continue;
      m.meshOverride = mesh;
      this.world.set(m.entity, MeshFilter, { assetHandle: m.flash ?? mesh ?? m.mesh }).unwrap();
      this.writeMaterials(m, '网格');
    }
    return found;
  }

  /**
   * 闪白：pick 给出每个显示着的节点该换上哪份提亮的网格（返回 null = 这个节点不闪）；传 null = 闪完，换回现在该穿的那一份。
   * 只在开始和结束时各写一次；材质不动，所以借来的染色材质不用还、也不会还错。藏着的节点不闪（收起来的也是藏着的）。
   */
  setFlash(pick: ((node: string, source: NodeMesh) => AssetHandle<'mesh'> | null) | null): void {
    if (this.disposed || (pick !== null) === this.flashing) return;
    this.flashing = pick !== null;
    for (const m of this.meshNodes) {
      const mesh = pick === null || this.nodeShown.get(m.name) === false ? null : pick(m.name, m);
      if (m.flash === mesh) continue;
      m.flash = mesh;
      this.world.set(m.entity, MeshFilter, { assetHandle: mesh ?? m.meshOverride ?? m.mesh }).unwrap();
      this.writeMaterials(m, '闪白');
    }
  }

  get isFlashing(): boolean {
    return this.flashing;
  }

  /** 用到名叫 material 的材质的网格节点（按名字，不含收起来的；染队伍色时用它找“哪些节点上有队伍布”）。 */
  nodesWithMaterial(material: string): string[] {
    return this.meshNodes.filter((m) => m.stowed === null && m.slots.includes(material)).map((m) => m.name);
  }

  /** 一个节点上模型自带的网格和它的材质位（借给别的实体用，或者拿去做带顶点色的副本；不是现在换上的那份副本）。 */
  nodeMesh(name: string): NodeMesh | null {
    const m = this.meshNodes.find((n) => n.name === name);
    return m === undefined ? null : { mesh: m.mesh, slots: m.slots };
  }

  /** 现在带网格的节点名（不含收起来的）。 */
  meshNodeNames(): string[] {
    return this.meshNodes.filter((m) => m.stowed === null).map((m) => m.name);
  }

  /**
   * 把动画驱动这一帧算好的时间和权重写给引擎。
   * 引擎的规矩是“片段里没有关键帧的骨骼保持原样”：如果 attack 动了手、idle 没给手打关键帧，
   * 切回 idle 以后手会停在挥出去的姿势上。所以每当有片段退场（权重回到 0），先把所有骨骼摆回初始姿势，
   * 还在播的片段随后会把它们管的骨骼重新写上。
   */
  applyAnimation(): void {
    if (this.disposed || this.driver === null) return;
    let active = 0;
    for (let i = 0; i < this.driver.weights.length && i < 31; i += 1) if (this.driver.weights[i]! > 0) active |= 1 << i;
    if ((this.activeClips & ~active) !== 0) {
      for (const r of this.rest) this.world.set(r.entity, Transform, { pos: r.pos, quat: r.quat, scale: r.scale }).unwrap();
    }
    this.activeClips = active;
    // 遮罩跟着权重走：一个片段的上半身或下半身还没淡完，它的遮罩就还在。（以前是叠加一结束就当帧全撤掉，这时 run 和攻击片段都还有权重，
    // 上半身一下子变成两个动作的平均，武器会闪出去一两米再回来。）
    const fresh: number[] = [];
    let masks: readonly number[] = [];
    if (this.upperMask !== 0) {
      masks = this.driver.weights.map((_, i) => this.maskFor(i, fresh));
      if (masks.every((m) => m === 0)) masks = [];
    }
    if (masks.length !== this.masks.length || masks.some((m, i) => m !== this.masks[i])) {
      this.masks = masks;
      this.world.set(this.root, AnimationPlayer, { masks } as never).unwrap();
    }
    // 现做的遮罩已经由播放器拿着一份引用，这里那一份当场还掉：下一帧换上新的，旧的就自动没了。
    for (const mask of fresh) this.world.sharedRefs.release(mask as never);
    this.world.set(this.root, AnimationPlayer, { times: this.driver.times, weights: this.driver.weights }).unwrap();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // 删 root 会连带删掉它下面的整棵树。
    this.world.despawn(this.root).unwrap();
    // 遮罩是按引用计数的：这里还掉建的时候拿的那一份（播放器手里的那份随实体一起还了）。
    for (const mask of [this.upperMask, this.lowerMask]) if (mask !== 0) this.world.sharedRefs.release(mask as never);
    this.upperMask = 0;
    this.lowerMask = 0;
    this.onDispose(this);
  }
}

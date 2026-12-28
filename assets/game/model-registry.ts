/**
 * 模型登记处：管“哪个槽位有美术模型、加载到哪一步了”，并负责把模型摆进场景、做染色材质。
 *
 * 流程：
 *   清单（assets/models/manifest.ts）+ 已导入索引（assets/models/imported.generated.ts）
 *     → resolveSlot：这个槽位有没有文件
 *     → 有：后台按资产编号加载场景 / 动画 / 材质（引擎的 assets.load，走构建时烘好的资源包）
 *     → 加载完：status 变成 ready，各画面模块下一帧起改用美术模型
 *     → 没有 / 加载失败：status 是 placeholder / failed，各画面模块继续用程序生成的占位模型
 *
 * 染色有两条路（见 tintPlan）：能用顶点色的（队伍色、装备金属色、不发光的镶边色）给节点的网格做一份带颜色的副本，材质用模型自带的，不占材质预算；
 * 必须改自发光的（会发光的镶边）才复制一份材质。前一条的账本和判定在 model-vertex-tint.ts。
 *
 * 一个资产注册表只有一个登记处，角色 / 怪物 / 散件几个画面模块共用（acquireModelRegistry，按引用计数拆除）。
 * 测试可以换掉“加载器”（ModelSource）：不经过资源包，直接从 glb 字节在内存里建资产。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import { Skin } from '@forgeax/engine/skinning';
import type { AssetHandle } from '@forgeax/engine/types';
import { IMPORTED_MODELS } from '../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../models/manifest.ts';
import { buildClipTable, type ClipTable } from './clip-map.ts';
import { FIGHTER_COLORS, GEAR_RARITY_MIX, RARITY_LINEAR, STEEL, WEAPON_GLOW } from './materials.ts';
import { hex, mix, type Rgb } from './mesh-kit.ts';
import type { SlotTint } from './mesh-tint.ts';
import { ModelInstance, type LoadedModel, type NodeMesh } from './model-instance.ts';
import { MODEL_SLOT_IDS, nodeTints, resolveSlot, type ImportedIndex, type ModelManifest, type ModelSlotId, type ResolvedSlot, type TintRule, type TintSource } from './model-slots.ts';
import { flashPlan, VertexTintBook, type NodeTintPlan, type TintBlock, type TintedMeshJob } from './model-vertex-tint.ts';

type MaterialHandle = AssetHandle<'material'>;

export type LoadResult = { readonly ok: true; readonly value: LoadedModel } | { readonly ok: false; readonly error: string };

/** “怎么把一个槽位的文件变成引擎里的资产”。正式运行用 createCatalogModelSource；测试用内存版。 */
export interface ModelSource {
  load(slot: ResolvedSlot): Promise<LoadResult>;
}

/**
 * placeholder = 没有文件（用占位模型）；loading = 正在加载（先用占位模型）；
 * ready = 美术模型可用；failed = 有文件但加载失败（用占位模型，原因见 error）。
 */
export type SlotStatus = 'placeholder' | 'loading' | 'ready' | 'failed';

interface SlotState {
  readonly resolved: ResolvedSlot | null;
  status: SlotStatus;
  error: string;
  model: LoadedModel | null;
  table: ClipTable | null;
  /** 只借网格用的隐藏模板（散件 / 环境套件）。 */
  template: ModelInstance | null;
}

const errorCode = (error: unknown): string => String((error as { code?: unknown } | null)?.code ?? error);

/** 正式的加载器：按资产编号从资源包里加载（场景会连带加载它引用的网格、贴图、骨架）。 */
export function createCatalogModelSource(assets: AssetRegistry): ModelSource {
  return {
    async load(slot) {
      const held: number[] = [];
      const fail = (what: string, error: unknown): LoadResult => {
        for (const handle of held.splice(0)) assets.release(handle);
        return { ok: false, error: `${what}：${errorCode(error)}` };
      };
      try {
        // 注意：这里的 load 不要加 usage: 'render'（包括以后为了省内存想给某些槽位加的时候）。
        // 不带这个选项，引擎会把场景引用的网格标成“保留一份数据在这边”，assets.read 才读得出顶点——
        // 队伍色 / 装备金属色的顶点色染色（model-vertex-tint.ts）就靠它读原网格、做带颜色的副本。
        // 加了以后网格数据整个交给渲染那一头，read / copy 一律报 asset-cpu-data-unavailable，染色会悄悄退回“每种颜色一个材质”，材质预算就不够了
        //（控制台会有一行 [models] 顶点色染色不可用…，以及“退回 N 处”不为 0）。
        // 要染色的槽位（战士、散件、遗物）一定不能加；完全不染色的槽位（环境套件）真要加，也请单独给它们走另一个加载函数，别改这一行。
        const scene = await assets.load(slot.scene, 'scene');
        if (!scene.ok) return fail('场景加载失败', scene.error);
        held.push(scene.value);
        const clips: { name: string; duration: number; handle: AssetHandle<'animation-clip'> }[] = [];
        for (const [name, guid] of Object.entries(slot.clips)) {
          const clip = await assets.load(guid, 'animation-clip');
          if (!clip.ok) return fail(`动画 ${name} 加载失败`, clip.error);
          held.push(clip.value);
          const read = assets.read(clip.value, ['duration'] as never) as { ok: boolean; value?: { duration?: number } };
          clips.push({ name, duration: read.ok ? Number(read.value?.duration ?? 0) : 0, handle: clip.value });
        }
        const materials = new Map<string, MaterialHandle>();
        for (const [name, guid] of Object.entries(slot.materials)) {
          const material = await assets.load(guid, 'material');
          if (!material.ok) return fail(`材质 ${name} 加载失败`, material.error);
          held.push(material.value);
          materials.set(name, material.value);
        }
        return {
          ok: true,
          value: {
            scene: scene.value,
            clips,
            materials,
            release() {
              for (const handle of held.splice(0)) assets.release(handle);
            },
          },
        };
      } catch (error) {
        return fail('加载时出错', error);
      }
    },
  };
}

/**
 * 让这个 World 认识“蒙皮”组件（带骨骼的模型要用）。引擎默认不装它，原本要在插件列表里加 skinningPlugin()；
 * 那个插件做的就是这一件事，所以这里直接登记，不用改根插件。返回撤销函数。已经登记过就什么也不做。
 */
export function ensureModelComponents(world: World): () => void {
  if (world.components.resolve('Skin') !== undefined) return () => {};
  const lease = world.components.register(Skin);
  return lease.ok ? () => lease.value.dispose() : () => {};
}

export interface ModelRegistryOptions {
  readonly manifest?: ModelManifest;
  readonly imported?: ImportedIndex;
  /** 加载器，或“给我资产注册表、我给你加载器”的函数。 */
  readonly source?: ModelSource | ((assets: AssetRegistry) => ModelSource);
}

let override: ModelRegistryOptions | null = null;
/**
 * 只给测试用：之后新建的登记处改用这套清单 / 索引 / 加载器（传 null 恢复默认）。
 * 根插件是在测试夹具内部建资产注册表的，测试没法提前把登记处建好，所以留这个口子。
 */
export function setModelRegistryOverride(options: ModelRegistryOptions | null): void {
  override = options;
}

/** 模型自带材质里，做“变体”时会参考的那几个数值（文件里没写的就是 undefined）。 */
export interface MaterialBaseValues {
  readonly baseColor?: readonly number[];
  readonly emissive?: readonly number[];
  readonly emissiveIntensity?: number;
}

export interface SlotStatusRow {
  readonly id: ModelSlotId;
  readonly file: string;
  readonly status: SlotStatus;
  readonly error: string;
  readonly issues: readonly string[];
}

/**
 * 账本上的一条染色 / 变体材质。
 * pinned = 常驻（tint() / variant() 建的：地上散件会发光的镶边；顶点色染色走不通时退回来的队伍色），到登记处拆除时才归还；
 * refs = 现在有几处“借着用”（acquireTint / acquireVariant 借、releaseTint / releaseVariant 还）。
 * 不常驻的，借用数回到 0 就立刻归还并从账本上删掉，下次有人要再重新建。
 * handle 为 null = 建不出来（模型里没有这个材质 / 复制失败），照样记数，免得借和还对不上。
 */
interface TintEntry {
  readonly handle: MaterialHandle | null;
  refs: number;
  pinned: boolean;
}

export class ModelRegistry {
  private readonly slots = new Map<ModelSlotId, SlotState>();
  private readonly instances = new Set<ModelInstance>();
  private readonly tints = new Map<string, TintEntry>();
  /** 顶点色染色的账本（带颜色的网格副本）。 */
  private readonly vertexTints: VertexTintBook;
  /** 已经排过预建的（槽位 | 给谁排的），每样只排一次。 */
  private readonly prebuilt = new Set<string>();
  private readonly releaseComponents: () => void;
  private disposed = false;
  /** 全部槽位都有了结果（ready / failed / placeholder）时完成。测试用它等加载。 */
  readonly settled: Promise<void>;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    options: ModelRegistryOptions = {},
  ) {
    const manifest = options.manifest ?? MODEL_MANIFEST;
    const imported = options.imported ?? IMPORTED_MODELS;
    const source = typeof options.source === 'function' ? options.source(assets) : (options.source ?? createCatalogModelSource(assets));
    this.vertexTints = new VertexTintBook(assets, (id, material) => this.baseMaterial(id, material), tintColor);
    let needed = false;
    for (const id of MODEL_SLOT_IDS) {
      const resolved = resolveSlot(id, manifest, imported);
      needed ||= resolved !== null;
      this.slots.set(id, { resolved, status: resolved === null ? 'placeholder' : 'loading', error: '', model: null, table: null, template: null });
    }
    // 一个模型都没有时不去动 World（默认情况下这个模块完全没有副作用）。
    this.releaseComponents = needed ? ensureModelComponents(world) : () => {};
    this.settled = needed ? this.loadAll(source) : Promise.resolve();
  }

  private async loadAll(source: ModelSource): Promise<void> {
    for (const state of this.slots.values()) {
      if (state.resolved === null) continue;
      let result: LoadResult;
      try {
        result = await source.load(state.resolved);
      } catch (error) {
        result = { ok: false, error: errorCode(error) };
      }
      if (this.disposed) {
        if (result.ok) result.value.release();
        continue;
      }
      if (!result.ok) {
        state.status = 'failed';
        state.error = result.error;
        // 留一行日志：无界面截图的控制台记录里能看到哪个模型没加载出来、为什么（画面上会继续用占位模型）。
        console.warn(`[models] ${state.resolved.id} 加载失败，继续用占位模型：${state.resolved.file} — ${result.error}`);
        continue;
      }
      state.model = result.value;
      state.table = buildClipTable(result.value.clips.map((c) => ({ name: c.name, duration: c.duration })), state.resolved.clipOverrides);
      state.status = 'ready';
      console.info(`[models] ${state.resolved.id} 已加载：${state.resolved.file}（动画 ${result.value.clips.length} 个，材质 ${result.value.materials.size} 个）`);
    }
  }

  status(id: ModelSlotId): SlotStatus {
    return this.slots.get(id)?.status ?? 'placeholder';
  }

  ready(id: ModelSlotId): boolean {
    return this.slots.get(id)?.status === 'ready';
  }

  resolved(id: ModelSlotId): ResolvedSlot | null {
    return this.slots.get(id)?.resolved ?? null;
  }

  clipTable(id: ModelSlotId): ClipTable | null {
    return this.slots.get(id)?.table ?? null;
  }

  report(): SlotStatusRow[] {
    return MODEL_SLOT_IDS.map((id) => {
      const s = this.slots.get(id)!;
      return { id, file: s.resolved?.file ?? '', status: s.status, error: s.error, issues: s.resolved?.issues ?? [] };
    });
  }

  /**
   * 有没有接了美术模型的槽位（正在加载 / 已就绪 / 加载或实例化失败都算；全是占位、或登记处已拆除时是 false）。
   * 根插件用它决定要不要核预算：不能看“此刻场上有没有模型实例”——槽位失效、实例全拆掉时，自带材质和队伍色还留在这里。
   */
  get hasModelSlots(): boolean {
    if (this.disposed) return false;
    for (const state of this.slots.values()) if (state.status !== 'placeholder') return true;
    return false;
  }

  /** 摆一个新的模型实例（先是隐藏的）。槽位没准备好、或实例化失败（槽位随即标成 failed）返回 null。 */
  create(id: ModelSlotId): ModelInstance | null {
    const state = this.slots.get(id);
    if (this.disposed || state === undefined || state.status !== 'ready' || state.model === null || state.resolved === null || state.table === null) return null;
    try {
      const instance = new ModelInstance(this.world, this.assets, state.resolved, state.model, state.table, (gone) => this.instances.delete(gone));
      this.instances.add(instance);
      return instance;
    } catch (error) {
      state.status = 'failed';
      state.error = error instanceof Error ? error.message : errorCode(error);
      // 加载时已经报过“已加载”了，这里不说一声的话，控制台上看不出这个槽位后来退回了占位模型。整个槽位只会走到这里一次。
      console.warn(`[models] ${id} 的模型实例建不出来，整个槽位改用占位模型：${state.resolved.file} — ${state.error}`);
      return null;
    }
  }

  /**
   * 槽位失效（某个实例建不出来）以后，把它的模型整个还掉：自带材质、场景、动画，连同按它染出来的材质和网格。槽位没失效、或还有实例在，就什么也不做。
   * 只能由“确定没人再用这个槽位的材质和网格”的那一层来调，现在只有战士那一层（实例全拆了就没人用了）。登记处不能自己拿“没有实例”当“没人用”：
   * 环境套件读完节点就把实例拆了，材质却还挂在场景上。
   * 为什么要还：战士失效时占位木偶的 17 个材质会建回来，模型自带的 4 个没人用了还占着，白吃名额（这种情况的材质数由 all-kits-session.test.ts 守着）。
   */
  retireFailed(id: ModelSlotId): void {
    const state = this.slots.get(id);
    if (this.disposed || state === undefined || state.status !== 'failed' || state.model === null || this.instancesOf(id).length > 0) return;
    for (const [key, entry] of this.tints) {
      if (!key.startsWith(`${id}|`)) continue;
      if (entry.handle !== null) this.assets.release(entry.handle);
      this.tints.delete(key);
    }
    this.vertexTints.forget(id);
    state.model.release();
    state.model = null;
  }

  /** 这个槽位的隐藏模板：只为了按节点名借网格用（散件、环境套件）。 */
  template(id: ModelSlotId): ModelInstance | null {
    const state = this.slots.get(id);
    if (state === undefined) return null;
    state.template ??= this.create(id);
    return state.template;
  }

  /** 模型自带的某个材质（没有返回 null）。 */
  baseMaterial(id: ModelSlotId, material: string): MaterialHandle | null {
    return this.slots.get(id)?.model?.materials.get(material) ?? null;
  }

  private static tintKey(id: ModelSlotId, material: string, by: TintSource, index: number): string {
    return `${id}|${material}|${by}|${index}`;
  }
  private static variantKey(id: ModelSlotId, material: string, key: string): string {
    return `${id}|${material}|variant|${key}`;
  }

  /** 真的去建一个染色材质（不记账）。建不出来返回 null。 */
  private makeTint(id: ModelSlotId, material: string, by: TintSource, index: number): MaterialHandle | null {
    const base = this.slots.get(id)?.model?.materials.get(material);
    if (base === undefined || this.disposed) return null;
    const copy = this.assets.copy(base);
    if (!copy.ok) return null;
    const color = tintColor(by, index);
    const values: Record<string, unknown> = { baseColor: [color[0], color[1], color[2], 1] };
    if (by === 'rarity-trim') {
      values['emissive'] = [color[0], color[1], color[2]];
      values['emissiveIntensity'] = WEAPON_GLOW[Math.min(WEAPON_GLOW.length - 1, Math.max(0, index))]!;
    }
    const updated = this.assets.update(copy.value, { values } as never);
    if (updated.ok) return copy.value;
    this.assets.release(copy.value);
    return null;
  }

  /** 真的去建一个变体材质（不记账）。建不出来返回 null。 */
  private makeVariant(id: ModelSlotId, material: string, edit: (base: MaterialBaseValues) => Record<string, unknown>): MaterialHandle | null {
    const base = this.slots.get(id)?.model?.materials.get(material);
    if (base === undefined || this.disposed) return null;
    const read = this.assets.read(base as never) as { ok: boolean; value?: { values?: MaterialBaseValues } };
    const copy = this.assets.copy(base);
    if (!copy.ok) return null;
    const updated = this.assets.update(copy.value, { values: edit(read.ok ? (read.value?.values ?? {}) : {}) } as never);
    if (updated.ok) return copy.value;
    this.assets.release(copy.value);
    return null;
  }

  /** 常驻地拿：账本上没有就建，并标成常驻。 */
  private pin(key: string, make: () => MaterialHandle | null): MaterialHandle | null {
    let entry = this.tints.get(key);
    if (entry === undefined) {
      entry = { handle: make(), refs: 0, pinned: true };
      this.tints.set(key, entry);
    }
    entry.pinned = true;
    return entry.handle;
  }

  /** 借一次：账本上没有就建，借用数 +1。登记处已经拆除时什么也不记，返回 null。 */
  private borrow(key: string, make: () => MaterialHandle | null): MaterialHandle | null {
    if (this.disposed) return null;
    let entry = this.tints.get(key);
    if (entry === undefined) {
      entry = { handle: make(), refs: 0, pinned: false };
      this.tints.set(key, entry);
    }
    entry.refs += 1;
    return entry.handle;
  }

  /** 还一次：借用数 -1；回到 0 且不是常驻的，材质立刻归还给引擎、从账本上删掉。账本上没有 / 已经是 0 就什么也不做（多还一次不会出事）。 */
  private giveBack(key: string): void {
    const entry = this.tints.get(key);
    if (entry === undefined || entry.refs <= 0) return;
    entry.refs -= 1;
    if (entry.refs > 0 || entry.pinned) return;
    if (entry.handle !== null) this.assets.release(entry.handle);
    this.tints.delete(key);
  }

  /**
   * 染过色的材质（常驻）：复制模型自带的那个材质（贴图照旧），把底色换成要染的颜色（底色会和贴图相乘）。
   * index = 队伍编号（team）或品质 0～7（rarity-*）。同样的参数只建一次，建了就一直留到登记处拆除。模型里没有这个材质返回 null。
   * 给没法知道什么时候不用了的地方用（地上散件会发光的镶边），以及顶点色染色走不通时的退路（队伍色）。
   * 能用顶点色的染色（队伍色、金属色、不发光的镶边）正常情况下根本不建材质：先问 tintPlan，用 tintedMesh。
   * 战士身上的镶边染色不要用这个：用 acquireTint / releaseTint（没人穿的那一档会归还，腾出材质预算）。只想查一下不想建：peekTint。
   */
  tint(id: ModelSlotId, material: string, by: TintSource, index: number): MaterialHandle | null {
    return this.pin(ModelRegistry.tintKey(id, material, by, index), () => this.makeTint(id, material, by, index));
  }

  /**
   * 借一个染色材质（按使用计数）：参数和 tint 一样；没有就建，借用数 +1。用完必须调一次 releaseTint（参数相同）。
   * 最后一个使用者还掉的那一刻，材质立刻归还给引擎（不占材质预算了），下次再有人借时重新建一份——颜色一样，但句柄是新的，
   * 所以调用方不能把句柄存起来以后再用：要先把网格上的材质换掉 / 换回自带的，再 releaseTint。
   */
  acquireTint(id: ModelSlotId, material: string, by: TintSource, index: number): MaterialHandle | null {
    return this.borrow(ModelRegistry.tintKey(id, material, by, index), () => this.makeTint(id, material, by, index));
  }

  /** 还一个 acquireTint 借的染色材质（参数相同）。 */
  releaseTint(id: ModelSlotId, material: string, by: TintSource, index: number): void {
    this.giveBack(ModelRegistry.tintKey(id, material, by, index));
  }

  /** 只查不建、不加借用数：这个染色材质现在在不在（不在 / 建不出来都返回 null）。测试和调试用它来核对“网格上挂的是不是这一档”。 */
  peekTint(id: ModelSlotId, material: string, by: TintSource, index: number): MaterialHandle | null {
    return this.tints.get(ModelRegistry.tintKey(id, material, by, index))?.handle ?? null;
  }

  /** 这个染色材质现在被借着几处（常驻的不算在内；测试 / 调试用）。 */
  tintRefs(id: ModelSlotId, material: string, by: TintSource, index: number): number {
    return this.tints.get(ModelRegistry.tintKey(id, material, by, index))?.refs ?? 0;
  }

  /**
   * 模型自带材质的“变体”（常驻）：复制一份（贴图照旧），在自带数值的基础上改几个数。
   * edit 拿到的是模型自带的底色 / 自发光数值，返回要改的那几项。key 相同只建一次，建了就一直留到登记处拆除。
   * 和染色材质记在同一本账上：算进 materialCount（材质预算）。模型里没有这个材质 / 复制失败返回 null。
   * 首领的热度材质不用这个，用 acquireVariant / releaseVariant（只留正在用的那一级）。
   */
  variant(id: ModelSlotId, material: string, key: string, edit: (base: MaterialBaseValues) => Record<string, unknown>): MaterialHandle | null {
    return this.pin(ModelRegistry.variantKey(id, material, key), () => this.makeVariant(id, material, edit));
  }

  /**
   * 借一个变体材质（按使用计数，规矩和 acquireTint 一样）——
   * 比如首领一代比一代烧得旺（自发光加亮、底色往烧红的铁色靠，见 model-monster-layer.ts 的 bossHeatValues）：
   * 场上只有一只首领，同一刻只用得到一级热度，换代时借新的一级、还旧的一级，材质预算里只占 1 个而不是 4 个。
   * 用完必须调一次 releaseVariant（id / material / key 相同）。
   */
  acquireVariant(id: ModelSlotId, material: string, key: string, edit: (base: MaterialBaseValues) => Record<string, unknown>): MaterialHandle | null {
    return this.borrow(ModelRegistry.variantKey(id, material, key), () => this.makeVariant(id, material, edit));
  }

  /** 还一个 acquireVariant 借的变体材质。 */
  releaseVariant(id: ModelSlotId, material: string, key: string): void {
    this.giveBack(ModelRegistry.variantKey(id, material, key));
  }

  /** 只查不建、不加借用数：这个变体材质现在在不在。 */
  peekVariant(id: ModelSlotId, material: string, key: string): MaterialHandle | null {
    return this.tints.get(ModelRegistry.variantKey(id, material, key))?.handle ?? null;
  }

  // ── 顶点色染色：颜色写进网格副本的顶点色，材质用模型自带的（不占材质预算）。判定和账本在 model-vertex-tint.ts。

  /** 这个材质能不能用顶点色染：自带底色是纯白才行（模型里没有这个材质返回 false）。 */
  vertexTintable(id: ModelSlotId, material: string): boolean {
    return this.vertexTints.tintable(id, material);
  }

  /**
   * 这条染色规则在第 index 档下是不是仍然必须另建材质：底色不是纯白；或者是镶边（rarity-trim）并且这一档要发光 / 自带材质本身带自发光。
   * 队伍色和金属色只要底色是白的就不用（它们不动自发光）。
   */
  tintNeedsMaterial(id: ModelSlotId, rule: TintRule, index: number): boolean {
    return this.vertexTints.needsMaterial(id, rule, index);
  }

  /**
   * 一个节点（slots = 它各材质位的名字）在“第 team 队、第 rarity 档品质”下怎么染（rarity < 0 = 没穿，按品质染的材质位不染）：
   * plan.tints = 每个材质位写什么顶点色（交给 tintedMesh）；plan.viaMaterial = 哪几个材质位仍要挂染色材质（tint / acquireTint）；其余的用自带材质。
   * materialOnly = true：不用顶点色，凡是要染的材质位全部走材质（顶点色网格建不出来时的退路，和以前的做法一样）。
   */
  tintPlan(id: ModelSlotId, slots: readonly string[], team: number, rarity: number, materialOnly = false): NodeTintPlan {
    const rules = this.slots.get(id)?.resolved?.tints ?? [];
    const plan = this.vertexTints.plan(id, rules, slots, team, rarity);
    if (!materialOnly) return plan;
    const viaMaterial = slots.map((name) => {
      const rule = rules.find((r) => r.material === name);
      return rule === undefined || (rule.by === 'team' ? team : rarity) < 0 ? null : rule;
    });
    return { variant: plan.variant, tints: slots.map(() => null), viaMaterial, colored: false, tinted: plan.tinted };
  }

  /**
   * 节点 node（source = 它自带的网格，ModelInstance.nodeMesh 给的）按 variant 这种染法的网格副本：没有就现建，建了就留到登记处拆除。
   * variant 和 tints 用 tintPlan 给的。句柄一直有效，可以存着、跨帧比较。建不出来返回 null（记一笔 vertexTintFallbacks，调用方退回材质染色）。
   */
  tintedMesh(id: ModelSlotId, node: string, source: NodeMesh, variant: string, tints: readonly SlotTint[]): AssetHandle<'mesh'> | null {
    if (this.disposed) return null;
    return this.vertexTints.mesh(id, node, source, variant, tints);
  }

  /** 只查不建：这份染色网格在不在（测试 / 调试用）。 */
  peekTintedMesh(id: ModelSlotId, node: string, variant: string): AssetHandle<'mesh'> | null {
    return this.vertexTints.peek(id, node, variant);
  }

  /** 现在一共留着多少份染色网格（只读的参考数：网格不计入材质预算，也不设上限）。 */
  get tintedMeshCount(): number {
    return this.vertexTints.count;
  }

  /** 有多少处染色网格没建成、退回了材质染色。应该是 0；不是 0 说明省材质的这条路没走通（原因看控制台的 [models] 顶点色染色不可用…）。 */
  get vertexTintFallbacks(): number {
    return this.vertexTints.fallbacks;
  }

  /**
   * 不合规格、走不了顶点色的染色材质（自带底色不是纯白 / 镶边自带自发光 / 读不出来），按发现的先后。应该是空的。
   * 这种材质在判定那一步就改走材质染色了，不经过“建网格失败”，所以 vertexTintFallbacks 看不出来；每个材质在控制台警告过一次。
   */
  get vertexTintBlocked(): readonly TintBlock[] {
    return this.vertexTints.blocked;
  }

  /** 排着队还没预建的染色网格份数。 */
  get tintPrebuildPending(): number {
    return this.vertexTints.pending;
  }

  /**
   * 把这个模型实例会用到的染色网格排进预建的队（只看它现在带着网格的节点：别的职业的装束收起来了，不排）。
   * who = 给谁排的，同一个 who 只排一次；不写 = 整个槽位只排一次。几个人要的是同一份时只建一份。
   * team = 队伍色只要这一队的；rarities = 品质色要哪几档（战士身上是 0～6：烬冠在 1～6 之间轮换；地上的散件是 0～7）。
   * also = 同一种染法还要再备一份别的样子（主角提亮的那一份，见 self-look.ts）。
   * 排进去的由 pumpTintPrebuild 每帧建一两份；排队期间有人先要用，tintedMesh 会当场建，不用等。返回排了几份。
   */
  prebuildTintedMeshes(id: ModelSlotId, instance: ModelInstance, options: { readonly who?: string; readonly team?: number; readonly rarities?: readonly number[]; readonly also?: ((plan: NodeTintPlan, node: string) => NodeTintPlan) | undefined }): number {
    const slot = this.slots.get(id)?.resolved ?? null, who = `${id}|${options.who ?? ''}`;
    if (this.disposed || slot === null || slot.tints.length === 0 || this.prebuilt.has(who)) return 0;
    this.prebuilt.add(who);
    const jobs: TintedMeshJob[] = [];
    for (const node of instance.meshNodeNames()) {
      const source = instance.nodeMesh(node);
      if (source === null) continue;
      const rules = nodeTints(slot, node);
      const byTeam = source.slots.some((name) => rules.some((r) => r.material === name && r.by === 'team'));
      const byRarity = source.slots.some((name) => rules.some((r) => r.material === name && r.by !== 'team'));
      // 同一个节点上又有队伍色又有品质色的（现在没有这样的模型）组合太多，不预建，用到时现建。
      if (byTeam === byRarity) continue;
      for (const rarity of byRarity ? (options.rarities ?? []) : [-1]) {
        const plan = this.vertexTints.plan(id, rules, source.slots, options.team ?? 0, rarity);
        if (!plan.colored) continue;
        for (const p of options.also === undefined ? [plan] : [plan, options.also(plan, node)]) jobs.push({ id, node, source, variant: p.variant, tints: p.tints });
      }
    }
    this.vertexTints.enqueue(jobs);
    return jobs.length;
  }

  /** 挨打闪白：一个节点（slots = 它的材质位）提亮成什么样（交给 tintedMesh，规矩和染色网格一样）。node = 节点名，战士要给：标志件的金属不按品质染，闪法也不同。 */
  flashPlan(id: ModelSlotId, slots: readonly string[], node = ''): NodeTintPlan {
    const slot = this.slots.get(id)?.resolved ?? null;
    return flashPlan(id, slot === null ? [] : nodeTints(slot, node), slots);
  }

  /** 把这个实例闪白用的网格排进预建的队，免得第一次挨打时现建。also = 再备一份别的样子（主角更亮的那一份）。 */
  prebuildFlash(id: ModelSlotId, instance: ModelInstance, also?: (plan: NodeTintPlan, node: string) => NodeTintPlan): void {
    const jobs: TintedMeshJob[] = [];
    for (const node of instance.meshNodeNames()) {
      const source = instance.nodeMesh(node);
      if (source === null) continue;
      const plan = this.flashPlan(id, source.slots, node);
      for (const p of also === undefined ? [plan] : [plan, also(plan, node)]) jobs.push({ id, node, source, variant: p.variant, tints: p.tints });
    }
    this.vertexTints.enqueue(jobs, false);
  }

  /** 建好了多少份闪白用的网格（不算在 tintedMeshCount 里）。 */
  get flashMeshCount(): number {
    return this.vertexTints.flashCount;
  }

  /** 预建最多 max 份排着队的染色网格。根插件每帧调一次；队排空时在控制台留一行“[models] 顶点色染色：网格 N 份，退回 M 处”。 */
  pumpTintPrebuild(max = 2): number {
    return this.vertexTints.pump(max);
  }

  /** 现在场景里有多少模型实例 / 它们一共多少带网格的实体 / 多少实体 / 此刻留着多少染色材质（预算统计用；根插件的 meshEntities / materials 已经把它们加进去了）。 */
  get instanceCount(): number {
    return this.instances.size;
  }
  /** 某个槽位现在摆在场景里的全部实例，按建的先后（测试 / 调试用）。 */
  instancesOf(id: ModelSlotId): ModelInstance[] {
    return [...this.instances].filter((instance) => instance.slot.id === id);
  }
  get meshEntityCount(): number {
    let n = 0;
    for (const i of this.instances) n += i.meshEntityCount;
    return n;
  }
  get entityCount(): number {
    let n = 0;
    for (const i of this.instances) n += i.entityCount;
    return n;
  }
  /** 此刻账本上的染色 / 变体材质一共几个（常驻的 + 正被借着的；已经归还的不算）。 */
  get tintMaterialCount(): number {
    let n = 0;
    for (const entry of this.tints.values()) if (entry.handle !== null) n += 1;
    return n;
  }
  /** 上面这个数里，“按使用计数”借出去的占几个（战士身上的品质色、首领的热度材质）；没人用了就会回到 0。 */
  get borrowedMaterialCount(): number {
    let n = 0;
    for (const entry of this.tints.values()) if (entry.handle !== null && !entry.pinned) n += 1;
    return n;
  }
  /** 上面这个数里，“变体”材质（variant()：比如首领一代比一代烧得旺）占几个；剩下的是染色材质（队伍色 + 品质色）。 */
  get variantMaterialCount(): number {
    let n = 0;
    for (const [key, entry] of this.tints) if (entry.handle !== null && key.includes('|variant|')) n += 1;
    return n;
  }
  /** 已加载的模型文件自带的材质一共多少个（每个文件各算各的）。 */
  get baseMaterialCount(): number {
    let n = 0;
    for (const state of this.slots.values()) n += state.model?.materials.size ?? 0;
    return n;
  }
  /** 模型这条线一共占了多少个材质（自带的 + 染色复制出来的）。根插件把它并进“材质 ≤ 60”的统计。 */
  get materialCount(): number {
    return this.baseMaterialCount + this.tintMaterialCount;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const instance of [...this.instances]) instance.dispose();
    // 账本上剩下的（常驻的，和还没来得及还的借用）一次全部归还；之后再有人 release 会发现账本上没有，什么也不做。
    for (const entry of this.tints.values()) if (entry.handle !== null) this.assets.release(entry.handle);
    this.tints.clear();
    // 染色网格：实例已经拆完，没有实体挂着它们了。
    this.vertexTints.dispose();
    this.prebuilt.clear();
    for (const state of this.slots.values()) {
      state.template = null;
      state.model?.release();
      state.model = null;
      if (state.status === 'ready' || state.status === 'loading') state.status = 'placeholder';
    }
    this.releaseComponents();
  }
}

/** 染色用的颜色（线性）。 */
export function tintColor(by: TintSource, index: number): Rgb {
  const team = hex(FIGHTER_COLORS[((index % FIGHTER_COLORS.length) + FIGHTER_COLORS.length) % FIGHTER_COLORS.length]!);
  if (by === 'team') return team;
  const rarity = RARITY_LINEAR[Math.min(RARITY_LINEAR.length - 1, Math.max(0, index))]!;
  return by === 'rarity-metal' ? mix(STEEL, rarity, GEAR_RARITY_MIX) : rarity;
}

interface Shared {
  readonly registry: ModelRegistry;
  refs: number;
}
const shared = new WeakMap<AssetRegistry, Shared>();

export interface ModelRegistryLease {
  readonly registry: ModelRegistry;
  release(): void;
}

/**
 * 取这个资产注册表对应的登记处（没有就建）。用完调 release；最后一个使用者 release 时才真正拆除。
 * options 只在第一次建的时候起作用（测试先用自己的清单 / 加载器取一次，画面模块之后取到的就是同一个）。
 */
export function acquireModelRegistry(world: World, assets: AssetRegistry, options?: ModelRegistryOptions): ModelRegistryLease {
  let entry = shared.get(assets);
  if (entry === undefined) {
    entry = { registry: new ModelRegistry(world, assets, options ?? override ?? undefined), refs: 0 };
    shared.set(assets, entry);
  }
  entry.refs += 1;
  const mine = entry;
  let released = false;
  return {
    registry: mine.registry,
    release() {
      if (released) return;
      released = true;
      mine.refs -= 1;
      if (mine.refs > 0) return;
      mine.registry.dispose();
      if (shared.get(assets) === mine) shared.delete(assets);
    },
  };
}

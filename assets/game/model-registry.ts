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
import { ModelInstance, type LoadedModel } from './model-instance.ts';
import { MODEL_SLOT_IDS, resolveSlot, type ImportedIndex, type ModelManifest, type ModelSlotId, type ResolvedSlot, type TintSource } from './model-slots.ts';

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

export interface SlotStatusRow {
  readonly id: ModelSlotId;
  readonly file: string;
  readonly status: SlotStatus;
  readonly error: string;
  readonly issues: readonly string[];
}

export class ModelRegistry {
  private readonly slots = new Map<ModelSlotId, SlotState>();
  private readonly instances = new Set<ModelInstance>();
  private readonly tints = new Map<string, MaterialHandle | null>();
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
      return null;
    }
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

  /**
   * 染过色的材质：复制模型自带的那个材质（贴图照旧），把底色换成要染的颜色（底色会和贴图相乘）。
   * index = 队伍编号（team）或品质 0～7（rarity-*）。同样的参数只建一次。模型里没有这个材质返回 null。
   */
  tint(id: ModelSlotId, material: string, by: TintSource, index: number): MaterialHandle | null {
    const key = `${id}|${material}|${by}|${index}`;
    const cached = this.tints.get(key);
    if (cached !== undefined) return cached;
    const base = this.slots.get(id)?.model?.materials.get(material);
    let made: MaterialHandle | null = null;
    if (base !== undefined && !this.disposed) {
      const copy = this.assets.copy(base);
      if (copy.ok) {
        const color = tintColor(by, index);
        const values: Record<string, unknown> = { baseColor: [color[0], color[1], color[2], 1] };
        if (by === 'rarity-trim') {
          values['emissive'] = [color[0], color[1], color[2]];
          values['emissiveIntensity'] = WEAPON_GLOW[Math.min(WEAPON_GLOW.length - 1, Math.max(0, index))]!;
        }
        const updated = this.assets.update(copy.value, { values } as never);
        if (updated.ok) made = copy.value;
        else this.assets.release(copy.value);
      }
    }
    this.tints.set(key, made);
    return made;
  }

  /** 现在场景里有多少模型实例 / 它们一共多少带网格的实体 / 多少实体 / 建了多少染色材质（预算统计用；根插件的 meshEntities / materials 已经把它们加进去了）。 */
  get instanceCount(): number {
    return this.instances.size;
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
  get tintMaterialCount(): number {
    let n = 0;
    for (const handle of this.tints.values()) if (handle !== null) n += 1;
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
    for (const handle of this.tints.values()) if (handle !== null) this.assets.release(handle);
    this.tints.clear();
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
  if (by === 'team') return hex(FIGHTER_COLORS[((index % FIGHTER_COLORS.length) + FIGHTER_COLORS.length) % FIGHTER_COLORS.length]!);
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

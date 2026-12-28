/**
 * 树木淡化材质的“仓库”：加载构建好的那一个，给每个带树的套件各配一份，每帧把 8 个保护点写进去，最后归还。
 *
 * 一份材质怎么来的：
 *  1. 从资源包里加载 assets/materials/tree-fade.pack.ts 构建好的那一个（着色器已经编好）；
 *  2. 套件到货时复制一份，把三张贴图换成这个套件自带材质正用着的那三张，底色、粗糙度、裁剪线也照抄——所以没开洞的地方和原来看不出差别；
 *  3. 全部配完就把第 1 步那一个还掉。于是材质数恰好是“每个带树的套件 1 个”，没有多余的。
 *
 * 什么时候用不了：资源包里加载不出来（或迟迟没有结果）、套件的贴图不是同一套、自带材质有这里没照抄的东西（比如自发光贴图、调过的法线强度）。
 * 用不了就让树继续用套件自带的材质——只是不会淡化，树绝不会因此消失；控制台留一行 [fade]。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { FADE_FOCUS_NAMES, FADE_GATE_NAMES, FADE_TEXTURE_NAMES } from '../materials/tree-fade-names.ts';
import { TREE_FADE_MATERIAL_GUID } from '../materials/tree-fade-material.ts';
import type { KitNodes } from './env-kit-nodes.ts';
import { canopyValues } from './canopy-look.ts';
import { buildSprayTexture, SPRAY_SAMPLER } from './leaf-spray-texture.ts';
import { fadeRule, type EnvSlotId } from './env-rules.ts';
import { FADE_SHAPE, type FadePoint } from './fade-cut.ts';
import type { MaterialHandle } from './materials.ts';

export type FadeLoad = { readonly ok: true; readonly value: MaterialHandle } | { readonly ok: false; readonly error: unknown };
/** 从哪里拿构建好的那一个材质。正式运行按资产编号从资源包加载；测试里没有资源包，换成自己现建的。 */
export type FadeMaterialSource = (assets: AssetRegistry) => Promise<FadeLoad>;

const catalogSource: FadeMaterialSource = async (assets) => await assets.load(TREE_FADE_MATERIAL_GUID, 'material');
let override: FadeMaterialSource | null = null;
/** 只给测试用：换掉材质的来源（null = 恢复正式的）。 */
export function setFadeMaterialSource(source: FadeMaterialSource | null): void {
  override = source;
}

type Values = Record<string, unknown>;
/** 套件自带材质里要照抄的外观。 */
interface Look {
  readonly textures: Values;
  readonly baseColor: readonly number[];
  readonly metallic: number;
  readonly roughness: number;
  readonly occlusionStrength: number;
  readonly alphaCut: number;
}

/**
 * 这些外观淡化材质的着色器一律按“没调过”画。套件把哪一项调成了别的值，换上淡化材质就会走样，所以整个套件不换。
 * 数值是引擎标准材质的默认值；现在的四个套件一项都没调过。
 */
const NEUTRAL: Readonly<Record<string, unknown>> = {
  normalScale: [1, 1], specular: 1, specularColor: [1, 1, 1], ior: 1.5, clearcoat: 0, sheenColor: [0, 0, 0], transmission: 0, diffuseTransmission: 0,
  anisotropyStrength: 0, iridescence: 0, alphaHash: 0, alphaToCoverage: 0, scatterMask: 0,
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** 读出一组材质共同的外观；对不上（或有照抄不了的东西）返回一句原因。 */
function readLook(assets: AssetRegistry, materials: readonly MaterialHandle[]): Look | string {
  let look: Look | null = null;
  for (const handle of materials) {
    const read = assets.read(handle, ['values'] as never) as { ok: boolean; value?: { values?: Values } };
    const values = read.ok ? read.value?.values : undefined;
    if (values === undefined) return '自带材质读不出来';
    const orm = values['metallicRoughnessTexture'], occlusion = values['occlusionTexture'];
    const extra = Object.keys(values).filter((name) => name.endsWith('Texture') && name !== 'occlusionTexture' && !(FADE_TEXTURE_NAMES as readonly string[]).includes(name) && values[name] != null);
    if (extra.length > 0) return `自带材质用了淡化材质没有的贴图（${extra.join('、')}）`;
    if (occlusion != null && !same(occlusion, orm)) return '自带材质的遮蔽图和金属粗糙度图不是同一张';
    const emissive = values['emissive'];
    if (Array.isArray(emissive) && emissive.some((v) => v !== 0)) return '自带材质会自发光，淡化材质不会';
    const tuned = Object.keys(NEUTRAL).filter((name) => values[name] != null && !same(values[name], NEUTRAL[name]));
    if (tuned.length > 0) return `自带材质调过淡化材质不认的外观（${tuned.join('、')}）`;
    const next: Look = {
      // 套件没有的贴图不写：留着构建时给的那张中性小图，效果就是“没有这张贴图”。
      textures: Object.fromEntries(FADE_TEXTURE_NAMES.flatMap((name) => (values[name] == null ? [] : [[name, values[name]]]))),
      baseColor: Array.isArray(values['baseColor']) ? (values['baseColor'] as number[]) : [1, 1, 1, 1],
      metallic: num(values['metallic'], 1),
      roughness: num(values['roughness'], 1),
      occlusionStrength: occlusion == null ? 0 : num(values['occlusionStrength'], 1),
      alphaCut: num(values['alphaCutoff'], 0),
    };
    if (look === null) {
      look = next;
      continue;
    }
    for (const field of ['textures', 'baseColor', 'metallic', 'roughness', 'occlusionStrength'] as const) {
      if (!same(look[field], next[field])) return `树干和树冠的材质不是同一套（${field === 'textures' ? '贴图' : field} 不一样），一个淡化材质代替不了`;
    }
    // 裁剪线不一样没关系：树干那张不透明、树冠那张要裁边，合用一份时按要裁的那条线（树干用到的贴图区域本来就是全不透明的）。
    look = { ...look, alphaCut: Math.max(look.alphaCut, next.alphaCut) };
  }
  return look ?? '没有要淡化的节点';
}

export class FadeMaterials {
  private root: MaterialHandle | null = null;
  private state: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  private disposed = false;
  private readonly kits = new Map<EnvSlotId, MaterialHandle>();
  /** 每帧要写的 12 组数，反复用同一批数组（引擎写入时会自己抄一份）。 */
  private readonly focus = FADE_FOCUS_NAMES.map(() => [0, 0, 0, 0]);
  private readonly gate = FADE_GATE_NAMES.map(() => [0, 0, 0, 0]);
  private readonly values: Readonly<Record<string, number[]>> = Object.fromEntries([
    ...FADE_FOCUS_NAMES.map((name, i) => [name, this.focus[i]!]),
    ...FADE_GATE_NAMES.map((name, i) => [name, this.gate[i]!]),
  ]);

  constructor(private readonly assets: AssetRegistry) {}

  /** 现在占多少个材质（根插件把它并进“材质 ≤ 60”的统计）。 */
  get count(): number {
    return this.kits.size + (this.root === null ? 0 : 1);
  }
  /** 正在加载，还没有结果。 */
  get pending(): boolean {
    return this.state === 'loading';
  }
  /** 哪些套件已经配上了淡化材质。 */
  get slots(): readonly EnvSlotId[] {
    return [...this.kits.keys()];
  }
  /** 某个套件的淡化材质（没配返回 null）。 */
  of(slot: EnvSlotId): MaterialHandle | null {
    return this.kits.get(slot) ?? null;
  }

  /** 开始加载（有带树的套件要用时才调；已经在加载、已经有了、或者失败过就什么也不做）。 */
  request(): void {
    if (this.state !== 'idle' || this.disposed) return;
    this.state = 'loading';
    const fail = (error: unknown) => this.giveUp(String((error as { code?: unknown } | null)?.code ?? error));
    (override ?? catalogSource)(this.assets).then(
      (result) => {
        if (!result.ok) return fail(result.error);
        // 等它的时候已经拆了，或者等太久放弃了：来晚的这一个当场归还。
        if (this.disposed || this.state !== 'loading') {
          this.assets.release(result.value);
          return;
        }
        this.root = result.value;
        this.state = 'ready';
      },
      fail,
    );
  }

  /** 不等了：当成加载失败（真的失败了，或者总管等得太久）。树用自带的材质，控制台留一行，之后不再重试。 */
  giveUp(reason: string): void {
    if (this.state !== 'loading') return;
    this.state = 'failed';
    if (this.disposed) return;
    console.warn(`[fade] 树木淡化材质加载不出来（${reason}）：树照常显示，只是挡住人时不会变半透明。`);
  }

  /**
   * 给一个到货的套件配一份，返回这个套件要淡化的节点该用的材质；规则表没登记它、或者配不出来返回 null（那就继续用自带的）。
   * 返回的材质由这里拿着：实体都放开它以后调 drop（套件失效）或 dispose。
   */
  adopt(kit: KitNodes): MaterialHandle | null {
    const rule = fadeRule(kit.slot);
    if (rule === null || this.root === null || this.disposed) return null;
    const materials = rule.nodes.flatMap((name) => kit.nodes.get(name)?.materials ?? []);
    if (materials.length === 0) return null;
    const refuse = (reason: string): null => {
      console.warn(`[fade] ${kit.slot}：${reason}。这个套件的树照常显示，只是挡住人时不会变半透明。`);
      return null;
    };
    const look = readLook(this.assets, materials);
    if (typeof look === 'string') return refuse(look);
    const copy = this.assets.copy(this.root);
    if (!copy.ok) return refuse(`淡化材质复制不出来（${copy.error.code}）`);
    const { textures, ...factors } = look;
    const canopy = canopyValues(kit.slot);
    const dressed = this.assets.update(copy.value, {
      values: {
        ...textures, ...factors,
        ...(rule.metallic === undefined ? {} : { metallic: rule.metallic }),
        fadeShape: [FADE_SHAPE.soft, FADE_SHAPE.minOpacity, FADE_SHAPE.aheadStart, FADE_SHAPE.aheadEnd],
        fadeRise: FADE_SHAPE.rise,
        ...canopy,
        ...(Object.keys(canopy).length === 0 ? {} : { sprayTexture: this.sprayBinding() }),
        // 此刻正开着的洞也带上：write 只在数值变了时才写，新来的这一份不带的话会漏掉。
        ...this.values,
      },
    } as never);
    if (!dressed.ok) {
      this.assets.release(copy.value);
      return refuse(`套件的贴图换不上去（${dressed.error.code}）`);
    }
    this.drop(kit.slot);
    this.kits.set(kit.slot, copy.value);
    return copy.value;
  }

  /** 枝叶图案：第一次有套件要用时现画一张，拆除时归还。 */
  private spray: { texture: unknown; sampler: unknown } | null = null;
  private sprayBinding(): { texture: unknown; sampler: unknown } {
    this.spray ??= { texture: this.assets.createOwned(buildSprayTexture()).unwrap(), sampler: this.assets.create(SPRAY_SAMPLER).unwrap() };
    return this.spray;
  }

  /** 这一轮到货的都配完了：把构建好的那一个还掉（以后又有套件到货时再加载一次，它就在本地，很快）。 */
  settle(): void {
    if (this.root === null) return;
    this.assets.release(this.root);
    this.root = null;
    this.state = 'idle';
  }

  /** 套件失效：归还它那一份。 */
  drop(slot: EnvSlotId): void {
    const handle = this.kits.get(slot);
    if (handle === undefined) return;
    this.kits.delete(slot);
    this.assets.release(handle);
  }

  /** 把这一帧的保护点写进每一份材质。和上一帧完全一样时不写（人没动时每帧白传一遍没有意义）。 */
  write(points: readonly FadePoint[]): void {
    let changed = false;
    const put = (row: number[], at: number, value: number) => {
      if (row[at] === value) return;
      row[at] = value;
      changed = true;
    };
    for (let i = 0; i < this.focus.length; i += 1) {
      const point = points[i];
      const strength = point?.strength ?? 0;
      const gate = this.gate[i >> 1]!, at = (i & 1) * 2;
      put(gate, at + 1, strength);
      // 不起作用的名额不管位置：省得一只早就没事的怪走来走去也算“有变化”。
      if (point === undefined || strength <= 0) continue;
      put(gate, at, point.floorY);
      const focus = this.focus[i]!;
      put(focus, 0, point.x);
      put(focus, 1, point.y);
      put(focus, 2, point.z);
      put(focus, 3, point.radius);
    }
    if (!changed) return;
    for (const handle of this.kits.values()) this.assets.update(handle, { values: this.values } as never).unwrap();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.root !== null) this.assets.release(this.root);
    this.root = null;
    for (const slot of [...this.kits.keys()]) this.drop(slot);
    if (this.spray !== null) {
      this.assets.release(this.spray.texture as never);
      this.assets.release(this.spray.sampler as never);
      this.spray = null;
    }
  }
}

/**
 * 模型的“顶点色染色”账本：队伍色、装备金属色、不发光的镶边色不再各复制一份材质，
 * 而是给节点的网格做一份带顶点色的副本（mesh-tint.ts），材质继续用模型自带的那一个。模型登记处（model-registry.ts）持有一本，对外的入口都在登记处上。
 *
 * 这里管四件事：
 *  1. 判定：哪个材质能用顶点色染（自带底色是纯白）、哪条染色规则仍然必须另建材质（会发光的镶边）；
 *  2. 计划：一个节点在“第几队、第几档品质”下，每个材质位写什么顶点色、哪几个材质位还要借染色材质；
 *  3. 账本：染色网格按“槽位 | 节点 | 变体”只建一次，建了就留到登记处拆除——不做借还：
 *     网格不计入材质预算；烬冠档每 0.67 秒轮一次颜色，反复重建一份要一两毫秒；也没有“还早了旧句柄作废”的问题；
 *  4. 预建：槽位就绪后把会用到的变体排进队，每帧建一两份（根插件每帧调 pump），不等到战斗中第一次用到才现建；
 *     队排空时在控制台留一行“网格几份、退回几处”，无界面截图的记录里一眼看得到这条路通没通。
 *
 * 建不出来（读不出网格数据 / 两个材质位共用顶点 / 引擎拒收）时记一笔“退回”、只警告一次，调用方退回原来的材质染色——
 * 画面仍然对，只是那一处要多占材质。退回数必须是 0 才算这条省材质的路真的生效（材质预算有余量，超不了，所以不看这个数发现不了）。
 *
 * 还有一种“走不了顶点色”不是建网格失败，而是模型文件本身不合规格：染色的材质自带底色不是纯白、镶边材质自带自发光、材质读不出来。
 * 这时判定那一步就直接改走材质染色，根本不会去建网格，所以上面的“退回”数不会动——这里另记一本（blocked）：
 * 每个这样的材质在控制台警告一次（说清楚是哪个文件的哪个材质、要多占多少材质、请美术怎么改），预建完成的那行汇总里也带上个数。
 * 不合规格的材质数必须是 0，“全部模型接完材质还剩几个”的账才成立。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { AssetHandle } from '@forgeax/engine/types';
import { IMPACT } from './impact.ts';
import { WEAPON_GLOW } from './materials.ts';
import { hex, type Rgb } from './mesh-kit.ts';
import { tintMeshBySlot, type SlotTint } from './mesh-tint.ts';
import type { NodeMesh } from './model-instance.ts';
import type { ModelSlotId, TintRule, TintSource } from './model-slots.ts';

type MaterialHandle = AssetHandle<'material'>;
type MeshHandle = AssetHandle<'mesh'>;

/** 一个节点怎么染：variant = 这种染法的名字（账本的键）；tints = 每个材质位的顶点色；viaMaterial = 每个材质位仍要借染色材质的那条规则（null = 用自带材质）。 */
export interface NodeTintPlan {
  readonly variant: string;
  readonly tints: readonly SlotTint[];
  readonly viaMaterial: readonly (TintRule | null)[];
  /** 有没有哪个材质位真的要写顶点色（没有的话不用建网格副本）。 */
  readonly colored: boolean;
  /** 这个节点有没有任何要染色的材质位。 */
  readonly tinted: boolean;
}

/** 闪白网格的变体名：都从它开头（主角那一份后面还有 .self / .cloth）。 */
const FLASH_VARIANT = 'flash';

/**
 * 挨打闪白的那一份网格怎么写顶点色：整个乘上偏暖的亮色，贴图细节还在。
 * 不分队伍和品质（每个节点只多一份网格）：队伍布和装备的贴图是浅色的、平时靠染色压暗，所以这里另外乘 pale。
 */
export function flashPlan(id: ModelSlotId, rules: readonly TintRule[], slots: readonly string[]): NodeTintPlan {
  const { pale, soft } = IMPACT.flash, k = soft[id] ?? 1, gain = IMPACT.flash.gain.map((v) => v * k) as unknown as Rgb;
  return {
    variant: FLASH_VARIANT,
    tints: slots.map((name): Rgb => (rules.some((r) => r.material === name) ? [gain[0] * pale, gain[1] * pale, gain[2] * pale] : gain)),
    viaMaterial: slots.map(() => null),
    colored: true,
    tinted: true,
  };
}

/**
 * 没装备武器时，手上那把职业武器的颜色：磨旧的铁。
 * 武器的贴图是给品质色乘的浅钢灰，原样画会比装备了还亮，像把新的；所以钢面压暗、偏褐，镶边压成同一个调子，不像开了刃的新家伙。
 */
export const BARE_IRON: Readonly<Record<Exclude<TintSource, 'team'>, Rgb>> = { 'rarity-metal': hex('#756d62'), 'rarity-trim': hex('#8a8175') };

/** 没装备的职业武器怎么写顶点色（不占材质，所有人共用一份网格）。 */
export function barePlan(rules: readonly TintRule[], slots: readonly string[]): NodeTintPlan {
  const tints = slots.map((name): SlotTint => {
    const by = rules.find((rule) => rule.material === name)?.by ?? 'team';
    return by === 'team' ? null : BARE_IRON[by];
  });
  return { variant: 'bare', tints, viaMaterial: slots.map(() => null), colored: true, tinted: true };
}

/** 排队预建的一份染色网格。 */
export interface TintedMeshJob {
  readonly id: ModelSlotId;
  readonly node: string;
  readonly source: NodeMesh;
  readonly variant: string;
  readonly tints: readonly SlotTint[];
}

/**
 * 为什么一个材质不能（完全）用顶点色染：
 *  - not-white：自带底色不是纯白——按它染的每一队 / 每一档都要另建一份材质；
 *  - self-emissive：镶边材质自带自发光——本来不占材质的第 0 档也要另建一份（多占 1 个）；
 *  - unreadable：模型里没有这个材质，或者读不出它的数值——同样全部改走材质染色。
 */
export type TintBlockReason = 'not-white' | 'self-emissive' | 'unreadable';

/** 一个不合规格的染色材质。 */
export interface TintBlock {
  readonly id: ModelSlotId;
  readonly material: string;
  readonly reason: TintBlockReason;
}

const BLOCK_TEXT: Readonly<Record<TintBlockReason, string>> = {
  'not-white': '自带底色不是纯白，不能用顶点色染色：按它染的每一队 / 每一档都要另建一份材质（会多占材质预算）。请美术把这个材质的底色改回纯白（颜色画在贴图里）',
  'self-emissive': '是镶边材质却自带自发光，第 0 档不能用顶点色染色：本来不占材质的这一档也要另建一份材质（多占 1 个）。请美术把这个材质的自发光去掉（发光由程序按品质加）',
  unreadable: '在模型里找不到或读不出数值，不能用顶点色染色：按它染的全部改走材质染色（会多占材质预算）',
};

interface BaseFacts {
  /** 自带底色是不是纯白（文件里没写底色也算白）。 */
  readonly white: boolean;
  /** 自带的自发光（颜色 × 强度）是不是不为 0。 */
  readonly glows: boolean;
}

export class VertexTintBook {
  private readonly meshes = new Map<string, MeshHandle | null>();
  private readonly facts = new Map<string, BaseFacts>();
  private readonly queue: TintedMeshJob[] = [];
  /** 正排着队的键（同一份不排两次）。 */
  private readonly waiting = new Set<string>();
  /** 不合规格、走不了顶点色的染色材质（键 = 槽位|材质）。 */
  private readonly blocks = new Map<string, TintBlock>();
  private failed = 0;
  private warned = false;
  /** 排过队、还没报过“预建完成”那一行。 */
  private reportDue = false;
  private disposed = false;

  constructor(
    private readonly assets: AssetRegistry,
    /** 模型自带的某个材质（没有返回 null）。 */
    private readonly baseMaterial: (id: ModelSlotId, material: string) => MaterialHandle | null,
    /** 染色用的颜色（登记处的 tintColor）。 */
    private readonly color: (by: TintSource, index: number) => Rgb,
  ) {}

  private factsOf(id: ModelSlotId, material: string): BaseFacts | null {
    const key = `${id}|${material}`;
    const cached = this.facts.get(key);
    if (cached !== undefined) return cached;
    const base = this.baseMaterial(id, material);
    if (base === null) return null;
    const read = this.assets.read(base as never) as { ok: boolean; value?: { values?: { baseColor?: readonly number[]; emissive?: readonly number[]; emissiveIntensity?: number } } };
    if (!read.ok) return null;
    const values = read.value?.values ?? {};
    // 文件里没写底色 = 引擎的默认值白色；没写自发光 = 黑；没写强度 = 1。
    const color = values.baseColor ?? [1, 1, 1, 1];
    const emissive = values.emissive ?? [0, 0, 0];
    const intensity = values.emissiveIntensity ?? 1;
    const result: BaseFacts = {
      white: [0, 1, 2, 3].every((k) => (color[k] ?? 1) === 1),
      // “不发光”= 颜色 × 强度三个分量全是 0。不能只看强度：战士文件的材质是“颜色 [0,0,0]、强度 1”。
      glows: [0, 1, 2].some((k) => (emissive[k] ?? 0) * intensity !== 0),
    };
    this.facts.set(key, result);
    return result;
  }

  /** 这个材质能不能用顶点色染：自带底色必须是纯白（不是白的话“白 × 顶点色”和“把底色换成染色”乘出来不一样）。模型里没有这个材质返回 false。 */
  tintable(id: ModelSlotId, material: string): boolean {
    return this.factsOf(id, material)?.white ?? false;
  }

  /**
   * 这条染色规则在第 index 档下是不是仍然必须另建一份材质（true = 走原来的材质染色）。
   *  - 底色不是纯白：顶点色乘不出同样的颜色；
   *  - 镶边（rarity-trim）：这一档要发光（WEAPON_GLOW[档] > 0），或者自带材质本身带自发光
   *   （材质染色会把自发光改成“品质色 × 这一档的强度”，0 档就是关掉；自发光不乘顶点色，所以只能靠材质）。
   * 队伍色和金属色不动自发光：自带材质有没有自发光都一样，用顶点色就行。
   */
  needsMaterial(id: ModelSlotId, rule: TintRule, index: number): boolean {
    const facts = this.factsOf(id, rule.material);
    if (facts === null) return this.block(id, rule.material, 'unreadable');
    if (!facts.white) return this.block(id, rule.material, 'not-white');
    if (rule.by !== 'rarity-trim') return false;
    // 自带自发光的镶边：哪一档都得另建材质。先记一笔（不管这次问的是第几档），再回答。
    if (facts.glows) return this.block(id, rule.material, 'self-emissive');
    // 这一档要发光：按设计就该另建材质，不算不合规格。
    return WEAPON_GLOW[Math.min(WEAPON_GLOW.length - 1, Math.max(0, index))]! > 0;
  }

  /**
   * 记一笔“这个材质不合规格、走不了顶点色”，每个材质只在控制台警告一次。永远返回 true（= 仍然必须另建材质），方便上面直接 return。
   * 登记处拆除以后模型已经还掉了，这时读不出材质是正常的，不记。
   */
  private block(id: ModelSlotId, material: string, reason: TintBlockReason): true {
    const key = `${id}|${material}`;
    if (this.disposed || this.blocks.has(key)) return true;
    this.blocks.set(key, { id, material, reason });
    console.warn(`[models] ${id} 的材质 ${material} ${BLOCK_TEXT[reason]}。`);
    return true;
  }

  /** 不合规格、走不了顶点色的染色材质（按发现的先后）。应该是空的；不是空的说明“每个模型占几个材质”的账要按材质染色重算。 */
  get blocked(): readonly TintBlock[] {
    return [...this.blocks.values()];
  }

  /**
   * 一个节点（slots = 它的材质位名字）在“第 team 队、第 rarity 档品质”下怎么染。rarity < 0 = 没穿，按品质染的材质位不染。
   * 变体名只包含这个节点用得到的那几项（只有队伍布的节点是 t3，只有装备材质的节点是 r5），所以不同队伍的人穿同一档装备共用同一份网格。
   */
  plan(id: ModelSlotId, rules: readonly TintRule[], slots: readonly string[], team: number, rarity: number): NodeTintPlan {
    const tints: SlotTint[] = [];
    const viaMaterial: (TintRule | null)[] = [];
    let usesTeam = false, usesRarity = false, colored = false, tinted = false;
    for (const name of slots) {
      const rule = rules.find((r) => r.material === name);
      const index = rule === undefined ? -1 : rule.by === 'team' ? team : rarity;
      if (rule === undefined || index < 0) {
        tints.push(null);
        viaMaterial.push(null);
        continue;
      }
      tinted = true;
      if (rule.by === 'team') usesTeam = true;
      else usesRarity = true;
      if (this.needsMaterial(id, rule, index)) {
        tints.push(null);
        viaMaterial.push(rule);
      } else {
        tints.push(this.color(rule.by, index));
        viaMaterial.push(null);
        colored = true;
      }
    }
    const variant = [usesTeam ? `t${team}` : '', usesRarity ? `r${rarity}` : ''].filter((part) => part !== '').join('.');
    return { variant, tints, viaMaterial, colored, tinted };
  }

  private static key(id: ModelSlotId, node: string, variant: string): string {
    return `${id}|mesh|${node}|${variant}`;
  }

  /**
   * 这个节点这种染法的网格副本：账本上有就直接给，没有就现建一份记上。建不出来返回 null（同样记上，不会反复重试）。
   * 返回的句柄一直有效到登记处拆除，可以放心存着、跨帧比较（和借来的染色材质不一样）。
   */
  mesh(id: ModelSlotId, node: string, source: NodeMesh, variant: string, tints: readonly SlotTint[]): MeshHandle | null {
    const key = VertexTintBook.key(id, node, variant);
    const cached = this.meshes.get(key);
    if (cached !== undefined) return cached;
    if (this.disposed) return null;
    const built = this.build(source, tints);
    if (typeof built === 'string') {
      this.failed += 1;
      if (!this.warned) {
        this.warned = true;
        console.warn(`[models] 顶点色染色不可用，退回材质染色（会多占材质）：${id} 的 ${node}（${variant}）— ${built}`);
      }
      this.meshes.set(key, null);
      return null;
    }
    this.meshes.set(key, built);
    return built;
  }

  private build(source: NodeMesh, tints: readonly SlotTint[]): MeshHandle | string {
    // read 给的是一份和资产脱钩的拷贝；每个变体各读一次，这样每份副本的索引 / 顶点缓冲都是自己的，可以整个交给引擎（createOwned）。
    const read = this.assets.read(source.mesh as never) as { ok: boolean; value?: unknown; error?: { code?: unknown } };
    if (!read.ok || read.value === undefined) return `读不出网格数据（${String(read.error?.code ?? 'unknown')}）`;
    const tinted = tintMeshBySlot(read.value as never, tints);
    if (!tinted.ok) return tinted.error;
    const created = this.assets.createOwned(tinted.value) as { ok: boolean; value?: MeshHandle; error?: { code?: unknown } };
    if (!created.ok || created.value === undefined) return `引擎拒收带顶点色的网格（${String(created.error?.code ?? 'unknown')}）`;
    return created.value;
  }

  /** 只查不建：账本上这份网格在不在（不在 / 建不出来都返回 null）。 */
  peek(id: ModelSlotId, node: string, variant: string): MeshHandle | null {
    return this.meshes.get(VertexTintBook.key(id, node, variant)) ?? null;
  }

  private tally(flash: boolean): number {
    let n = 0;
    for (const [key, handle] of this.meshes) if (handle !== null && key.includes(`|${FLASH_VARIANT}`) === flash) n += 1;
    return n;
  }
  /** 账本上建成了多少份染色网格（不含闪白的）/ 多少份闪白用的提亮网格。 */
  get count(): number {
    return this.tally(false);
  }
  get flashCount(): number {
    return this.tally(true);
  }

  /** 有多少处没建成、退回了材质染色。 */
  get fallbacks(): number {
    return this.failed;
  }

  /** 排队等着预建的还有几份。 */
  get pending(): number {
    return this.queue.length;
  }

  /**
   * 把一批会用到的染色网格排进预建的队（已经建过 / 排着队的跳过）。
   * 一份都没有也照样记“该报一次汇总”：一个要染色的槽位排出来是空的，正说明它的材质全都走不了顶点色，这种时候最需要那一行。
   * report = false：闪白用的，不算染色，不用报。
   */
  enqueue(jobs: readonly TintedMeshJob[], report = true): void {
    if (this.disposed) return;
    for (const job of jobs) {
      const key = VertexTintBook.key(job.id, job.node, job.variant);
      if (this.meshes.has(key) || this.waiting.has(key)) continue;
      this.waiting.add(key);
      this.queue.push(job);
    }
    this.reportDue ||= report;
  }

  /**
   * 预建最多 max 份（根插件每帧调一次；分帧是为了不在某一帧里一口气建几十份网格）。返回这次真的新建了几份。
   * 队排空的那一次在控制台留一行日志。
   */
  pump(max = 2): number {
    if (this.disposed) return 0;
    let built = 0;
    while (built < max && this.queue.length > 0) {
      const job = this.queue.shift()!, key = VertexTintBook.key(job.id, job.node, job.variant);
      this.waiting.delete(key);
      if (this.meshes.has(key)) continue;
      this.mesh(job.id, job.node, job.source, job.variant, job.tints);
      built += 1;
    }
    if (this.queue.length === 0 && this.reportDue) {
      this.reportDue = false;
      const blocked = this.blocks.size === 0 ? '' : `；不合规格、改走材质染色的材质 ${this.blocks.size} 个（${[...this.blocks.values()].map((b) => `${b.id} 的 ${b.material}`).join('、')}）`;
      console.info(`[models] 顶点色染色：网格 ${this.count} 份，退回 ${this.failed} 处${blocked}`);
    }
    return built;
  }

  /** 一个槽位不用了（模型要还掉）：它的染色网格全部归还，还排着队没建的也不建了（原网格马上就没了，建不出来）。调之前它的实例必须已经拆完。 */
  forget(id: ModelSlotId): void {
    const keep = this.queue.filter((job) => job.id !== id);
    this.queue.length = 0;
    this.waiting.clear();
    this.enqueue(keep, false);
    for (const [key, handle] of this.meshes) {
      if (!key.startsWith(`${id}|`)) continue;
      if (handle !== null) this.assets.release(handle);
      this.meshes.delete(key);
    }
    for (const key of [...this.facts.keys()]) if (key.startsWith(`${id}|`)) this.facts.delete(key);
  }

  /** 全部归还（登记处拆除时调；调之前模型实例必须已经拆完，网格上没人挂着了）。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue.length = 0;
    this.waiting.clear();
    for (const handle of this.meshes.values()) if (handle !== null) this.assets.release(handle);
    this.meshes.clear();
    this.facts.clear();
    this.blocks.clear();
  }
}

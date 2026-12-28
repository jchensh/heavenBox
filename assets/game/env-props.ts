/**
 * 场景摆设的“总管”：障碍（树 / 石头 / 废墟）、地面装饰、龙眠王座地标的立体构件，哪些用美术套件画、哪些用代码拼的占位画，都从这里出。
 *
 * 它拿着四样东西：
 *  - 占位摆设（scenery.ts：按块合并的占位树 / 石头 / 废墟 + 地面装饰）；
 *  - 占位地标（landmark.ts，根插件建好传进来；这里只告诉它“哪几座构件不用画了”）；
 *  - 环境套件里取出来的节点（env-kit-nodes.ts）；
 *  - 实例化后端（env-instances.ts：一种摆设一个实体）。
 *
 * 规划分四块，各是一个纯函数，结果在这里合起来（同一种节点的矩阵并成一批）：
 *  - 树和石头（env-plan-obstacles.ts）；废墟配方（env-plan-ruins.ts）；地标（env-plan-landmark.ts）；小件（env-plan-decor.ts）。
 *
 * 过程：
 *  1. 开局：一个套件都还没加载完，全部是占位——和没有这条线时完全一样；
 *  2. 每帧 refresh()：看一眼五个环境槽位的状态。没变就返回（换装完成以后、或者一个套件都没有时，每帧的开销就是查 5 次表）；
 *     还有槽位在加载也先不动——等全部有了结果再换，只换一次，不是到一个换一次；
 *  3. 换装：取新就绪的套件的节点 → 重新规划 → 实例实体对上新的批次 → 占位按新的接管表重建（只重建变了的部分）→ 地标拿掉被接管的构件。
 *     其中占位装饰块（小件换了主的那十来块）不在这一帧里重画，而是摊到后面十几帧、每帧一块——一口气重画要三四百毫秒；
 *  4. 重开一局 beginMatch()：按现在到货的情况重新规划；实例实体留着只换矩阵，占位照旧整套重建（地标和障碍无关，结果不变）；
 *  5. 槽位失效（加载失败、实例化失败）：按没到货处理，那一部分回到占位。
 *
 * 退回占位的粒度是“每种摆设的每一处”：缺节点、太高放不进、原点出界、废墟部件放不进碰撞圆、地标构件会挡住首领场地，都只影响那一处
 *（废墟是那一组部件顶替的段落），原因在控制台留一行 [env]（每个节点每种原因只报一次）。
 * 预算：meshEntityCount = 占位块的实体 + 实例实体，根插件把它算进“带网格的实体 ≤ 900”（地标的实体由根插件自己数）；
 * 套件自带的材质由模型登记处算进材质那一条；这里只多出“每个带树的套件 1 个淡化材质”（materialCount），根插件也要算进去。
 *
 * 挡住人时淡化（fade-materials.ts）：套件里登记过的节点（env-rules.ts 的 FADE_RULES）换装时直接换上淡化材质，和换装是同一帧——
 * 所以要等淡化材质也有了结果才换装，不会先用自带材质亮相、打着打着再换一次。淡化材质加载失败，或者套件都到齐了它还迟迟没有结果
 *（最多再等 FADE_WAIT_MS），就用自带的，照样换装——少一个效果可以，不能让整张地图的模型都等着它。
 * 代码拼的占位树不淡化：它们和石头、废墟拼在同一块网格里、共用公共材质，而每种树都会有美术模型，不值得为过渡状态再改那一个材质。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import type { Obstacle } from '../sim/types.ts';
import { checkInstanceTransforms, type NodeLookup } from './env-fit.ts';
import { EnvInstances } from './env-instances.ts';
import { readKitNodes, type KitNode, type KitNodes } from './env-kit-nodes.ts';
import { planDecorProps } from './env-plan-decor.ts';
import { planLandmark } from './env-plan-landmark.ts';
import { mergeBatches, mergeReports, planObstacles, type FitReport, type PlanContext, type PropBatch, type SceneryClaims } from './env-plan-obstacles.ts';
import { planRuins } from './env-plan-ruins.ts';
import { ENV_ENTITY_CAP, ENV_SLOTS, FADE_RULES, isFadeNode, type EnvSlotId } from './env-rules.ts';
import type { FadePoint } from './fade-cut.ts';
import { FadeMaterials } from './fade-materials.ts';
import type { SampleSpot } from './first-sight.ts';
import { buildFadeOccluders, NO_OCCLUDERS, type FadeOccluders } from './fade-occluders.ts';
import { planDecor, type DecorItem } from './ground-decor.ts';
import type { LandmarkPartId } from './landmark-layout.ts';
import type { MaterialHandle } from './materials.ts';
import { acquireModelRegistry } from './model-registry.ts';
import { createScenery, RUIN_NO_SLAB, type SceneryView } from './scenery.ts';
import { groundRing, type HeightField } from './terrain-mesh.ts';

export interface EnvProps {
  /** 这条线现在占多少个带网格的实体（占位块 + 实例实体）。 */
  readonly meshEntityCount: number;
  /** 这条线自己新建了多少个材质（每个带树的套件 1 个淡化材质；套件自带的由模型登记处数）。 */
  readonly materialCount: number;
  /** 其中占位块（摆设块 + 装饰块）的实体，按建的先后。 */
  readonly placeholderEntities: readonly EntityHandle[];
  /** 其中实例实体有几个（= 现在有几种摆设在用美术模型）。 */
  readonly instanceEntityCount: number;
  /** 这一局有多少个障碍由美术模型画（废墟只要有一个段落换了就算）/ 一共画了多少处实例（障碍、废墟部件、地标构件、小件都算）。 */
  readonly claimedObstacles: number;
  readonly instanceCount: number;
  /** 这一局有多少件地面装饰由美术模型画。 */
  readonly claimedDecor: number;
  /** 地标的哪些占位构件已经由美术模型画了。 */
  readonly landmarkParts: ReadonlySet<LandmarkPartId>;
  /** 现在的接管表（测试 / 调试用）。 */
  readonly claims: SceneryClaims;
  /** 已经取到节点的套件。 */
  readonly kitSlots: readonly EnvSlotId[];
  /** 最近一次规划的账（测试 / 调试用）。 */
  readonly reports: readonly FitReport[];
  /** 换装（套件到货 / 失效后重排）一共发生了几次、最近一次那一帧用了多少毫秒（不含摊到后面几帧的装饰块重画）。 */
  readonly swaps: number;
  readonly lastSwapMs: number;
  /** 换装以后还有几块占位装饰等着重画（每帧重画一块，见 refresh）。 */
  readonly pendingRebuilds: number;
  /** 哪些套件的树配上了淡化材质。 */
  readonly fadeSlots: readonly EnvSlotId[];
  /** 这一局会挡住人的树（给“谁被挡住了”的判断用；换装和重开时重算）。 */
  readonly fadeOccluders: FadeOccluders;
  /** 把这一帧要露出来的人写进淡化材质（每帧调一次；没有套件时什么也不做）。 */
  writeFade(points: readonly FadePoint[]): void;
  /** 只给展台对比画面用：false = 树暂时换回套件自带的材质，true = 换上淡化材质（平时一直是 true）。 */
  showFadeMaterials(on: boolean): void;
  /** 某种摆设的实例实体（没有返回 null；测试 / 调试用）。 */
  instanceEntity(slot: EnvSlotId, node: string): EntityHandle | null;
  /** 新的一局：按这一局的障碍重新摆。 */
  beginMatch(obstacles: readonly Obstacle[]): void;
  /** 每帧调一次：套件的加载状态变了才动手。 */
  refresh(): void;
  dispose(): void;
}

const now = (): number => globalThis.performance?.now() ?? 0;

/** 套件都到齐以后，最多再等淡化材质多少毫秒。它比套件小得多，又和套件同时开始下载，正常情况下早就到了。 */
export const FADE_WAIT_MS = 5000;

const REASONS: readonly (readonly [keyof Pick<FitReport, 'missing' | 'tooTall' | 'badOrigin' | 'degenerate' | 'noRoom' | 'blocked'>, string])[] = [
  ['missing', '文件里没有这个节点（或它读不出来）'],
  ['tooTall', '太高：缩到限高以内以后占地比碰撞圆小太多'],
  ['badOrigin', '原点不在它自己的包围盒水平范围之内，或者离树干底部的中心太远（树的原点要放在树干底部的中心；导出前请保留位置、只应用旋转和缩放）'],
  ['degenerate', '包围盒无效'],
  ['noRoom', '太大：缩到六成也放不进废墟的碰撞圆'],
  ['blocked', '会伸进首领场地或挡住场地里的地面：缩到下限也不行'],
];

/** 一次规划的全部结果（四个规划器合起来）。 */
interface EnvPlan {
  readonly batches: readonly PropBatch[];
  readonly claims: SceneryClaims;
  readonly landmark: ReadonlySet<LandmarkPartId>;
  readonly reports: readonly FitReport[];
}

/** 地貌：哪里是哪一环（决定用哪个套件的树和石头）、地面小件怎么撒。 */
export interface GroundStyle {
  readonly ring: (x: number, z: number) => number;
  readonly planDecor: (field: HeightField, obstacles: readonly Obstacle[]) => DecorItem[];
  /** 废墟由美术模型画时，地基上还画不画代码拼的那块铜绿屋面板。 */
  readonly ruinSlab: boolean;
}
/** 旧地图的四个正圆环带（测试用；游戏里传 world-decor.ts 的 WORLD_STYLE）。 */
export const CLASSIC_STYLE: GroundStyle = { ring: groundRing, planDecor, ruinSlab: true };

/** 占位地标里总管要用到的那一个入口（landmark.ts 的 LandmarkView）。 */
export interface LandmarkClaimTarget {
  applyClaims(skip: ReadonlySet<LandmarkPartId>): void;
}

/**
 * sampleSpot = 镜头现在盯着的那块地面：每种摆设在那底下埋一个看不见的小样（见 first-sight.ts）；不传 = 不埋（只管规划的测试用）。
 * landmark = 占位地标（根插件建的那一个）：环境套件接管了哪几座立体构件，就让它不画哪几座。不传 = 这里不管地标（只管障碍和装饰的测试用）。
 */
export function createEnvProps(
  world: World,
  assets: AssetRegistry,
  material: MaterialHandle,
  field: HeightField,
  firstObstacles: readonly Obstacle[],
  landmark: LandmarkClaimTarget | null = null,
  style: GroundStyle = CLASSIC_STYLE,
  sampleSpot: () => SampleSpot | null = () => null,
): EnvProps {
  const models = acquireModelRegistry(world, assets);
  const registry = models.registry;
  const backend = new EnvInstances(world);
  const kits = new Map<EnvSlotId, KitNodes>();
  const fades = new FadeMaterials(assets);
  /** 换上淡化材质的节点原来用的自带材质（键 = 槽位|节点）：展台对比画面时要换回去。 */
  const imported = new Map<string, readonly MaterialHandle[]>();
  let fadeShown = true;
  /** 从什么时候开始只差淡化材质了（毫秒；-1 = 没在等）。 */
  let fadeWaitFrom = -1;
  /** 矩阵核对没过的节点（不该发生；发生了就整种退回占位）。 */
  const broken = new Set<string>();
  /** 已经在控制台报过的（节点 | 原因）。 */
  const warned = new Set<string>();
  let obstacles = firstObstacles;
  /** 这张地图的地面装饰规划（哪里放什么）：小件的规划器要看它，画占位装饰也用它，一局只算一次。 */
  let decorItems: readonly DecorItem[] = style.planDecor(field, obstacles);
  let disposed = false;
  let swaps = 0;
  let lastSwapMs = 0;

  const node = (slot: EnvSlotId, name: string): KitNode | null => (broken.has(`${slot}|${name}`) ? null : (kits.get(slot)?.nodes.get(name) ?? null));
  const lookup: NodeLookup = (slot, name) => node(slot, name)?.info ?? null;

  /** 四个规划器各跑一遍，合成一份。 */
  const planAll = (ctx: PlanContext): EnvPlan => {
    const trees = planObstacles(obstacles, ctx);
    const ruins = planRuins(obstacles, ctx);
    const throne = landmark === null ? null : planLandmark(ctx);
    const decor = planDecorProps(decorItems, ctx);
    // 树石的 0 / 1 和废墟的段落位掩码各占各的格子，叠在一起就是整张障碍接管表。
    const claims = new Uint8Array(trees.claims.obstacles);
    for (let i = 0; i < claims.length; i += 1) claims[i] = claims[i]! | ruins.masks[i]! | (!style.ruinSlab && ruins.masks[i] !== 0 ? RUIN_NO_SLAB : 0);
    return {
      batches: mergeBatches([trees.batches, ruins.batches, throne?.batches ?? [], decor.batches]),
      claims: { obstacles: claims, decor: decor.claims },
      landmark: throne?.parts ?? new Set<LandmarkPartId>(),
      reports: mergeReports([trees.reports, ruins.reports, throne?.reports ?? [], decor.reports]),
    };
  };

  /** 按现在到货的套件规划；有批次的矩阵核对不过，就把那个节点记成坏的、重新规划（最多重来“节点种数”次）。 */
  const plan = (): EnvPlan => {
    for (let attempt = 0; attempt <= ENV_ENTITY_CAP; attempt += 1) {
      const result = planAll({ lookup, sample: field.sample, ring: style.ring });
      let bad = false;
      for (const batch of result.batches) {
        const problem = checkInstanceTransforms(batch.transforms);
        if (problem === null) continue;
        bad = true;
        broken.add(`${batch.slot}|${batch.node}`);
        console.warn(`[env] ${batch.slot} 的 ${batch.node} 算出来的实例矩阵不合格（${problem}）：这种摆设继续用占位。`);
      }
      if (!bad) return result;
    }
    return planAll({ lookup: () => null, sample: field.sample, ring: style.ring });
  };

  /** 退回占位的原因，每个节点每种原因只在控制台报一次（只报已经到货的套件：没到货的套件全是占位，不用说）。 */
  const report = (reports: readonly FitReport[]) => {
    for (const row of reports) {
      if (!kits.has(row.slot)) continue;
      for (const [reason, text] of REASONS) {
        const count = row[reason];
        const key = `${row.slot}|${row.node}|${reason}`;
        if (count === 0 || warned.has(key)) continue;
        warned.add(key);
        console.warn(`[env] ${row.slot} 的 ${row.node}：${text}。这一局选中它的 ${count} 处继续用占位模型。`);
      }
    }
  };

  /** 有带树的套件正要到货：先把淡化材质准备好。 */
  const prepareFade = () => {
    if (FADE_RULES.some(({ slot }) => !kits.has(slot) && (registry.status(slot) === 'loading' || registry.ready(slot)))) fades.request();
  };
  /** 把一个刚取出来的套件里登记过的节点换上淡化材质（全部材质位都用它）；配不出来就原样返回。 */
  const dressKit = (kit: KitNodes): KitNodes => {
    const material = fades.adopt(kit);
    if (material === null) return kit;
    const nodes = new Map<string, KitNode>();
    for (const [name, each] of kit.nodes) {
      const fade = isFadeNode(kit.slot, name);
      if (fade) imported.set(`${kit.slot}|${name}`, each.materials);
      nodes.set(name, fade ? { ...each, materials: each.materials.map(() => material) } : each);
    }
    return { ...kit, nodes };
  };
  /** 按 fadeShown 给已经建好的树挂淡化材质或自带材质。 */
  const paintFade = () => {
    for (const [key, materials] of imported) {
      const [slot, name] = key.split('|') as [EnvSlotId, string];
      const fade = fades.of(slot);
      if (fade !== null) backend.paint(slot, name, fadeShown ? materials.map(() => fade) : materials);
    }
  };
  prepareFade();

  let current = plan();
  let scenery: SceneryView = createScenery(world, assets, material, field, obstacles, current.claims, decorItems);
  landmark?.applyClaims(current.landmark);
  /** 一栏接管表里有几格不是 0。 */
  const count = (mask: Uint8Array | null | undefined): number => {
    let n = 0;
    if (mask) for (let i = 0; i < mask.length; i += 1) if (mask[i] !== 0) n += 1;
    return n;
  };
  let claimed = count(current.claims.obstacles);
  let claimedDecor = count(current.claims.decor);
  let occluders: FadeOccluders = NO_OCCLUDERS;

  /** 把实例实体、占位摆设和占位地标对上 next 这份规划。rebuildAll = 占位整套重建（换了地图）。 */
  const apply = (next: EnvPlan, rebuildAll: boolean) => {
    backend.sync(next.batches, node, sampleSpot());
    // 新建的实体挂的是淡化材质；展台正在看自带材质的话换回去。
    if (!fadeShown) paintFade();
    if (rebuildAll) {
      scenery.dispose();
      scenery = createScenery(world, assets, material, field, obstacles, next.claims, decorItems);
    } else {
      // 装饰块摊开重画（之后每帧 refresh 里画一块）。
      scenery.setClaims(next.claims, true);
    }
    landmark?.applyClaims(next.landmark);
    current = next;
    claimed = count(next.claims.obstacles);
    claimedDecor = count(next.claims.decor);
    // 只有换上了淡化材质的套件才需要判断“谁被它的树挡住了”。
    occluders = fades.slots.length === 0 ? NO_OCCLUDERS : buildFadeOccluders(next.batches.filter((batch) => fades.of(batch.slot) !== null), lookup);
    report(next.reports);
  };

  const signature = (): string => ENV_SLOTS.map((slot) => registry.status(slot)).join(',');
  // 开局时的状态记成“全是占位”：有套件在加载的话，等它们有了结果，签名自然会变。
  let seen = ENV_SLOTS.map(() => 'placeholder').join(',');

  return {
    get meshEntityCount() {
      return scenery.entities.length + backend.entityCount;
    },
    get materialCount() {
      return fades.count;
    },
    get fadeSlots() {
      return fades.slots;
    },
    get fadeOccluders() {
      return occluders;
    },
    writeFade(points) {
      if (!disposed) fades.write(points);
    },
    showFadeMaterials(on) {
      if (disposed || on === fadeShown) return;
      fadeShown = on;
      paintFade();
    },
    get placeholderEntities() {
      return scenery.entities;
    },
    get instanceEntityCount() {
      return backend.entityCount;
    },
    get claimedObstacles() {
      return claimed;
    },
    get instanceCount() {
      return backend.instanceCount;
    },
    get claimedDecor() {
      return claimedDecor;
    },
    get landmarkParts() {
      return current.landmark;
    },
    get claims() {
      return current.claims;
    },
    get kitSlots() {
      return [...kits.keys()];
    },
    get reports() {
      return current.reports;
    },
    get swaps() {
      return swaps;
    },
    get lastSwapMs() {
      return lastSwapMs;
    },
    get pendingRebuilds() {
      return scenery.pending;
    },
    instanceEntity(slot, name) {
      return backend.entityOf(slot, name);
    },
    beginMatch(next) {
      if (disposed) return;
      obstacles = next;
      decorItems = style.planDecor(field, obstacles);
      apply(plan(), true);
    },
    refresh() {
      if (disposed) return;
      // 上一次换装留下的装饰块：每帧重画一块。
      scenery.step();
      const state = signature();
      if (state === seen) return;
      prepareFade();
      // 还有套件（或给它们的树用的淡化材质）在加载：等全部有了结果再换（只换一次）。
      if (ENV_SLOTS.some((slot) => registry.status(slot) === 'loading')) return;
      if (fades.pending) {
        if (fadeWaitFrom < 0) fadeWaitFrom = now();
        if (now() - fadeWaitFrom < FADE_WAIT_MS) return;
        fades.giveUp(`等了 ${FADE_WAIT_MS / 1000} 秒还没有结果`);
      }
      fadeWaitFrom = -1;
      const started = now();
      const arrived: string[] = [];
      for (const slot of ENV_SLOTS) {
        const ready = registry.ready(slot);
        const have = kits.get(slot);
        if (ready && have === undefined) {
          const kit = readKitNodes(world, assets, registry, slot);
          if (kit === null) continue;
          kits.set(slot, dressKit(kit));
          arrived.push(`${slot}（节点 ${[...kit.nodes.keys()].join('、') || '无'}）`);
          for (const note of kit.notes) console.info(`[env] ${slot}：${note}`);
        } else if (!ready && have !== undefined) {
          // 失效：先让实例实体放开这个套件的网格和材质，再归还引用。
          kits.delete(slot);
          backend.sync(current.batches.filter((batch) => batch.slot !== slot), node);
          for (const name of have.nodes.keys()) imported.delete(`${slot}|${name}`);
          fades.drop(slot);
          have.release();
          console.warn(`[env] ${slot} 用不了了（${registry.status(slot)}）：它负责的摆设退回占位模型。`);
        }
      }
      // 到货的都配完了：公用的那一个淡化材质可以还了。
      fades.settle();
      // 取节点时实例化可能失败（登记处会把槽位标成 failed），所以签名在取完以后再记。
      seen = signature();
      apply(plan(), false);
      swaps += 1;
      lastSwapMs = now() - started;
      if (arrived.length > 0 || kits.size > 0) {
        console.info(
          `[env] 环境套件已接上：${arrived.join('；') || '（没有新的）'}。这一局用美术模型的：障碍 ${claimed} 个（树、石头，和换了至少一个段落的废墟）、` +
            `地面小件 ${claimedDecor} 件、地标构件 ${current.landmark.size} 座；一共 ${backend.entityCount} 种摆设、${backend.instanceCount} 处，其余用占位。换装用时 ${lastSwapMs.toFixed(1)} 毫秒` +
            `${scenery.pending > 0 ? `（另有 ${scenery.pending} 块占位装饰摊到后面 ${scenery.pending} 帧里重画，每帧一块）` : ''}。`,
        );
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // 顺序：先删实例实体（它们挂着套件的网格和淡化材质），再归还材质和网格引用，最后还登记处的租约。
      backend.dispose();
      fades.dispose();
      imported.clear();
      for (const kit of kits.values()) kit.release();
      kits.clear();
      scenery.dispose();
      models.release();
    },
  };
}

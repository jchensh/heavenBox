/**
 * 模型“槽位”的定义和解析（纯函数，不碰引擎，可单测）。
 *
 * 槽位 = 游戏里一个“要用模型的位置”（战士、六种怪、遗物、散件、五套环境件）。
 * 每个槽位在 assets/models/manifest.ts 里登记“该用哪个文件、怎么摆、动画叫什么、哪些材质要染色”；
 * 美术把文件放进 assets/models/ 并跑一次 `node tools/models-sync.mjs` 之后，
 * assets/models/imported.generated.ts 里就有了这个文件的资产编号——两边都齐了，这个槽位才算“有模型”，
 * 否则继续用程序生成的占位模型（resolveSlot 返回 null）。
 */
import type { ClassId } from '../sim/types.ts';
import type { AnimState } from './clip-map.ts';
import { envRuleNodes, isEnvSlot } from './env-rules.ts';

/** 全部槽位。文件名约定见 docs/asset-list.md 第 2.1 节。 */
export const MODEL_SLOT_IDS = [
  'character.hero',
  'monster.thornling',
  'monster.fangwolf',
  'monster.orc_brute',
  'monster.ember_dragonkin',
  'monster.ember_guard',
  'monster.ember_dragon',
  'prop.relic_pack',
  'prop.loot_gear',
  'env.forest_kit',
  'env.plains_kit',
  'env.ruins_kit',
  'env.throne_landmark',
  'env.cliff_kit',
] as const;
export type ModelSlotId = (typeof MODEL_SLOT_IDS)[number];

/**
 * 怪物档位 → 槽位，下标 = 档位 - 1：五档普通怪 + 首领（永远是最后一个）。
 * 每一档只认自己的槽位（2026-12-22 起六档都有模型了）：哪一档的文件拿掉了、加载不出来，就只有那一档退回占位造型，
 * 不去借相邻档位的，否则会把一种怪画成另一种。
 */
export const MONSTER_TIER_SLOTS: readonly ModelSlotId[] = [
  'monster.thornling', 'monster.fangwolf', 'monster.orc_brute', 'monster.ember_dragonkin', 'monster.ember_guard', 'monster.ember_dragon',
];

/** 装备部位，顺序和规则层的 SLOTS 一致（武器 / 头盔 / 铠甲 / 靴子）。 */
export const GEAR_SLOT_KEYS = ['weapon', 'helmet', 'armor', 'boots'] as const;
export type GearSlotKey = (typeof GEAR_SLOT_KEYS)[number];

/**
 * 染色方式：
 *  - team         乘上 8 种队伍色之一（罩袍、披风、盾面）；
 *  - rarity-metal 乘上“钢灰掺品质色”（装备的金属主体）；
 *  - rarity-trim  乘上纯品质色，并按品质带一点自发光（镶边、宝石）。
 */
export type TintSource = 'team' | 'rarity-metal' | 'rarity-trim';

export interface TintRule {
  /** glb 里的材质名（如 team_cloth）。 */
  readonly material: string;
  readonly by: TintSource;
}

/** 装备“几套造型 × 8 档品质”的显示规则。 */
export interface GearRule {
  /** 造型套的后缀，从低到高（如 ['a', 'b', 'c']）。 */
  readonly sets: readonly string[];
  /** 每一套从哪一档品质开始用（和 sets 等长，如 [0, 3, 6]）。 */
  readonly setFromRarity: readonly number[];
  /** 每个部位的节点名模板，{set} 会换成套的后缀（如 weapon_{set}）。 */
  readonly nodes: Readonly<Record<GearSlotKey, string>>;
}

/**
 * 按职业换装（只有战士用）：有职业的人穿自己职业的那一套，靠剪影认得出是谁。
 * 下面几个名字里的 {class} 会换成职业 id（如 sign_{class} → sign_cleaver）。
 * 文件里缺哪个节点，就只有那一处照“没有职业”的办法画（装备退回甲乙丙套，标志件退回代码拼的背饰），不会整个人出错。
 */
export interface ClassDressRule {
  readonly ids: readonly ClassId[];
  /** 标志件（斗篷、兜帽……）：一直显示。只染队伍色；它上面的皮革和旧钢颜色画在贴图里，不按品质染。 */
  readonly sign: string;
  /** 标志件的布不用公共的队伍布、自带一块的职业：职业 → 材质名。一样染队伍色；文件里没有这个材质就当没写（那份文件的标志件用的还是公共的布）。 */
  readonly cloth?: Readonly<Partial<Record<ClassId, string>>>;
  /** 顶替甲乙丙套的部位。没写的部位（靴子）四个职业共用原来的。 */
  readonly gear: Readonly<Partial<Record<GearSlotKey, string>>>;
  /** 上面这些部位里，没装备也显示的（武器）：不染品质色，压成旧铁色（model-vertex-tint.ts 的 BARE_IRON）。 */
  readonly always: readonly GearSlotKey[];
  /** 职业自己的材质怎么染（材质名同样用 {class}）；文件里有这个职业时才加进槽位的染色规则。 */
  readonly tints: readonly TintRule[];
  /** 左臂的盾：有职业的人不显示，列在 keepShield 里的职业除外；没有职业的人照旧显示。 */
  readonly shield: string;
  readonly keepShield: readonly ClassId[];
}

/**
 * 上半身叠加：边跑边砍 / 边跑边挨打时，腿继续播 run，root 这根骨骼和它下面的全部骨骼播 attack / hit。
 * 不写 = 不叠加（攻击和受击都是整身动作，移动中出手时腿会停在片段的站姿上滑一小段）。
 */
/** 可以只播上半身的状态（roar 只有古龙有）。 */
export type OverlayState = 'attack' | 'hit' | 'roar';

export interface OverlayRule {
  /** 上半身的根骨骼名（它和它的全部子骨骼算“上半身”），如 spine。 */
  readonly root: string;
  /** 哪些状态走叠加。 */
  readonly states: readonly OverlayState[];
}

/** manifest.ts 里一个槽位的登记项。只有 file 必填。 */
export interface ModelSlotDef {
  /** 模型文件，相对 assets/models/（如 characters/hero_warrior.glb）。 */
  readonly file: string;
  /** 写 false 可以临时停用（文件在也不用），默认 true。 */
  readonly enabled?: boolean;
  /** 整体缩放（模型按米做的话是 1）。 */
  readonly scale?: number;
  /** 绕竖轴多转多少度（模型脸朝 +Z 的话是 0；朝 -Z 导出的填 180）。 */
  readonly yawDeg?: number;
  /** 整体平移（米）：原点不在脚底时用它补。 */
  readonly offset?: readonly [number, number, number];
  /** run 动画是按多快的移动速度做的（米 / 秒）；游戏按实际速度调播放速度。 */
  readonly runSpeed?: number;
  /** 动画状态 → 片段名（可以写多个，轮换着播）。不写的状态用 clip-map.ts 的默认名。 */
  readonly clips?: Readonly<Partial<Record<AnimState, readonly string[]>>>;
  /** 哪些材质要染色。 */
  readonly tints?: readonly TintRule[];
  /** 装备件的显示规则（战士和地上的散件用）。 */
  readonly gear?: GearRule;
  /** 按职业换装（见 ClassDressRule；只有战士写）。 */
  readonly classes?: ClassDressRule;
  /** 上半身叠加（见 OverlayRule）。 */
  readonly overlay?: OverlayRule;
  /** 同时最多摆多少个（怪物用：超过的继续用占位模型）。 */
  readonly maxInstances?: number;
  /** 头顶血条 / 名字离脚底多高（米，怪物用）。不写 = 沿用占位造型的高度；模型比占位造型矮很多时要写，不然血条飘在半空。 */
  readonly labelHeight?: number;
  /** 投不投影子，默认 true。 */
  readonly castShadow?: boolean;
}

export interface ModelManifest {
  readonly version: 1;
  readonly debug: {
    /**
     * 调试开关（默认关）：打开后 8 个战士改用 probeFile 这个测试模型，用来验证整条模型管线。
     * 只有打开时 probeFile 才算“清单点了名”、入库工具才会导入它（见 manifestFiles）；平时不入库，理由和下面的环境试验套件一样。
     */
    readonly probeAsHero: boolean;
    /** 测试模型的文件（相对 assets/models/）。只是“开关打开时用哪个文件”，写在这里不等于入库。 */
    readonly probeFile: string;
    /**
     * 调试开关打开时，战士槽位里要换掉的几项。测试小人是按正式约定做的（米、骨骼小写、有 team_cloth、run 按 7 米 / 秒），
     * 而清单里战士槽位可能带着“迁就现在这版正式文件”的写法（比如慢跑步幅的 runSpeed），那些不能套到测试小人身上。
     */
    readonly probeSlot?: Partial<Omit<ModelSlotDef, 'file'>>;
    /**
     * 调试开关（默认空 = 关）：列在这里的环境套件槽位，改用 envProbeFiles 里给它配的试验套件（代码生成的假套件，见 tools/make-env-probe-glb.mjs），
     * 用来在正式套件到货之前验证“场景摆设读美术模型”。验证完请改回空。只对 env.* 槽位、并且 envProbeFiles 里有它的才起作用。
     */
    readonly envProbe?: readonly ModelSlotId[];
    /**
     * 槽位 → 试验套件文件（相对 assets/models/）。只是“哪个槽位配哪个文件”的对照表：
     * 槽位列进了 envProbe，它的试验文件才算“清单点了名”、入库工具才会导入它（见 manifestFiles）。
     * 平时不入库是故意的：入了库的模型每次构建都会被烘进游戏包，试验套件带来的两种新材质会让构建多花约 30 秒（实测），
     * 而预览工具（forgeax_run_current_game）“构建 + 起预览”一共只给 150 秒。
     */
    readonly envProbeFiles?: Readonly<Partial<Record<ModelSlotId, string>>>;
  };
  readonly slots: Readonly<Record<ModelSlotId, ModelSlotDef>>;
}

/** imported.generated.ts 里一个已导入文件的登记（由 tools/models-sync.mjs 生成，不要手改）。 */
export interface ImportedModel {
  readonly importer: string;
  /** 场景资产编号：加载它再“实例化”，就得到整个模型。 */
  readonly scene: string;
  /** 动画片段名 → 资产编号。 */
  readonly clips: Readonly<Record<string, string>>;
  /** 材质名 → 资产编号。 */
  readonly materials: Readonly<Record<string, string>>;
  /** 文件里所有节点的名字。 */
  readonly nodes: readonly string[];
}
export type ImportedIndex = Readonly<Record<string, ImportedModel>>;

/** 解析好的槽位：缺省值都补上了，可以直接拿去加载。 */
export interface ResolvedSlot {
  readonly id: ModelSlotId;
  readonly file: string;
  readonly scene: string;
  readonly scale: number;
  /** 弧度。 */
  readonly yaw: number;
  readonly offset: readonly [number, number, number];
  readonly runSpeed: number;
  readonly clipOverrides: Readonly<Partial<Record<AnimState, readonly string[]>>>;
  readonly clips: Readonly<Record<string, string>>;
  readonly materials: Readonly<Record<string, string>>;
  readonly nodes: readonly string[];
  readonly tints: readonly TintRule[];
  readonly gear: GearRule | null;
  readonly classes: ClassDressRule | null;
  readonly overlay: OverlayRule | null;
  readonly maxInstances: number;
  /** null = 沿用占位造型的高度。 */
  readonly labelHeight: number | null;
  readonly castShadow: boolean;
  /** 能用但不完整的地方（缺动画、缺节点、缺材质），给人看的。 */
  readonly issues: readonly string[];
}

/** 把 {set} 换成套的后缀。 */
export function gearNodeName(rule: GearRule, slot: GearSlotKey, set: string): string {
  return rule.nodes[slot].replaceAll('{set}', set);
}

/** 规则里提到的全部装备节点名。 */
export function gearNodeNames(rule: GearRule): string[] {
  const out: string[] = [];
  for (const slot of GEAR_SLOT_KEYS) for (const set of rule.sets) out.push(gearNodeName(rule, slot, set));
  return out;
}

/**
 * 某个部位在某一档品质下该显示哪个节点；没穿（rarity < 0）返回 null。
 * 该用的那一套如果文件里还没有（美术先交了甲套），就往低的套退；都没有返回 null。
 */
export function gearNodeFor(rule: GearRule, slot: GearSlotKey, rarity: number, hasNode: (name: string) => boolean): string | null {
  if (rarity < 0) return null;
  let index = 0;
  for (let i = 0; i < rule.sets.length; i += 1) if (rarity >= (rule.setFromRarity[i] ?? Infinity)) index = i;
  for (let i = index; i >= 0; i -= 1) {
    const name = gearNodeName(rule, slot, rule.sets[i]!);
    if (hasNode(name)) return name;
  }
  return null;
}

// ── 按职业换装 ─────────────────────────

/** 把 {class} 换成职业 id。 */
export const classNodeName = (template: string, id: ClassId): string => template.replaceAll('{class}', id);

/** 一个职业在文件里该有的全部节点：标志件 + 顶替的部位。 */
export function classNodeNames(rule: ClassDressRule, id: ClassId): string[] {
  return [rule.sign, ...Object.values(rule.gear)].map((template) => classNodeName(template, id));
}

type Dressed = Pick<ResolvedSlot, 'gear' | 'classes'>;
type HasNode = (name: string) => boolean;

/** 某个部位顶替甲乙丙套的职业节点；没有职业、这个部位不换、或文件里没有，都是 null。 */
function classGearNode({ classes }: Dressed, id: ClassId | null, slot: GearSlotKey, hasNode: HasNode): string | null {
  const template = classes?.gear[slot];
  if (id === null || template === undefined) return null;
  const name = classNodeName(template, id);
  return hasNode(name) ? name : null;
}

/** 某个职业的人，某个部位在某一档品质下该显示哪个节点（rarity < 0 = 没穿）；不显示为 null。 */
export function dressNodeFor(slot: Dressed, id: ClassId | null, key: GearSlotKey, rarity: number, hasNode: HasNode): string | null {
  const own = classGearNode(slot, id, key, hasNode);
  if (own !== null) return rarity >= 0 || slot.classes!.always.includes(key) ? own : null;
  return slot.gear === null ? null : gearNodeFor(slot.gear, key, rarity, hasNode);
}

/** 一个人的衣柜：哪些节点跟他有关。 */
export interface Wardrobe {
  /** 用不上的：别的职业的、被自己职业那一套顶替掉的甲乙丙套、不带的盾。 */
  readonly unused: ReadonlySet<string>;
  /** 穿了才显示的。 */
  readonly worn: ReadonlySet<string>;
  /** 自己职业的部位里没装备也显示的（武器）：没装备时画成旧铁色。 */
  readonly bare: ReadonlySet<string>;
  /** 自己职业的标志件；没有职业、或文件里没有为 null。 */
  readonly sign: string | null;
}

export function wardrobeOf(slot: Dressed, id: ClassId | null, hasNode: HasNode): Wardrobe {
  const unused = new Set<string>(), worn = new Set<string>(), bare = new Set<string>(), { gear, classes } = slot;
  for (const key of GEAR_SLOT_KEYS) {
    const own = classGearNode(slot, id, key, hasNode);
    if (gear !== null) for (const set of gear.sets) (own === null ? worn : unused).add(gearNodeName(gear, key, set));
    if (own !== null) (classes!.always.includes(key) ? bare : worn).add(own);
  }
  if (classes === null) return { unused, worn, bare, sign: null };
  for (const other of classes.ids) if (other !== id) for (const name of classNodeNames(classes, other)) unused.add(name);
  if (id !== null && !classes.keepShield.includes(id)) unused.add(classes.shield);
  const sign = id === null ? null : classNodeName(classes.sign, id);
  return { unused, worn, bare, sign: sign !== null && hasNode(sign) ? sign : null };
}

/** 这个节点用哪几条染色规则：标志件只认队伍色，别的节点用全部。 */
export function nodeTints({ tints, classes }: Pick<ResolvedSlot, 'tints' | 'classes'>, node: string): readonly TintRule[] {
  return classes !== null && classes.ids.some((id) => classNodeName(classes.sign, id) === node) ? tints.filter((rule) => rule.by === 'team') : tints;
}

/** 文件里到货了哪几个职业（有一个节点就算）：它们的染色规则，和缺的东西。 */
function resolveClasses(rule: ClassDressRule, nodes: ReadonlySet<string>, materials: Readonly<Record<string, string>>): { tints: TintRule[]; issues: string[] } {
  const tints: TintRule[] = [], issues: string[] = [];
  const here = rule.ids.filter((id) => classNodeNames(rule, id).some((name) => nodes.has(name)));
  if (here.length === 0) return { tints, issues: ['缺职业装束（四个职业的节点一个都没有：先用甲套和代码拼的背饰）'] };
  for (const id of rule.ids) {
    if (!here.includes(id)) {
      issues.push(`缺职业 ${id} 的装束`);
      continue;
    }
    for (const name of classNodeNames(rule, id)) if (!nodes.has(name)) issues.push(`缺职业节点 ${name}`);
    const cloth = rule.cloth?.[id];
    if (cloth !== undefined && materials[cloth] !== undefined) tints.push({ material: cloth, by: 'team' });
    for (const { material, by } of rule.tints) {
      const name = classNodeName(material, id);
      if (materials[name] === undefined) issues.push(`缺材质 ${name}（这一块不会染色）`);
      else tints.push({ material: name, by });
    }
  }
  if (!nodes.has(rule.shield)) issues.push(`缺节点 ${rule.shield}（盾没有单独拆出来，有职业的人也会带着它）`);
  return { tints, issues };
}

/** 这个槽位现在该用哪个文件（调试开关打开时，战士槽位换成测试模型；列在 debug.envProbe 里的环境套件槽位换成它的试验套件）。 */
export function slotFile(id: ModelSlotId, manifest: ModelManifest): string {
  if (id === 'character.hero' && manifest.debug.probeAsHero) return manifest.debug.probeFile;
  if (isEnvSlot(id) && manifest.debug.envProbe?.includes(id) === true) {
    const probe = manifest.debug.envProbeFiles?.[id];
    if (probe !== undefined) return probe;
  }
  return manifest.slots[id].file;
}

/** 这个槽位现在按哪份登记来摆（调试开关打开时，战士槽位先套上 debug.probeSlot 里的那几项）。 */
export function slotDef(id: ModelSlotId, manifest: ModelManifest): ModelSlotDef {
  const def = manifest.slots[id];
  if (id === 'character.hero' && manifest.debug.probeAsHero && manifest.debug.probeSlot !== undefined) return { ...def, ...manifest.debug.probeSlot };
  return def;
}

/** 解析一个槽位；返回 null = 没有可用的模型，用占位模型。 */
export function resolveSlot(id: ModelSlotId, manifest: ModelManifest, imported: ImportedIndex): ResolvedSlot | null {
  if (manifest.slots[id] === undefined) return null;
  const def = slotDef(id, manifest);
  if (def.enabled === false) return null;
  const file = slotFile(id, manifest);
  const model = imported[file];
  if (model === undefined || model.scene === '') return null;
  const issues: string[] = [];
  const nodes = new Set(model.nodes);
  for (const rule of def.tints ?? []) {
    if (model.materials[rule.material] === undefined) issues.push(`缺材质 ${rule.material}（这一块不会染色）`);
  }
  if (def.gear !== undefined) {
    if (def.gear.sets.length !== def.gear.setFromRarity.length) issues.push('gear.sets 和 gear.setFromRarity 长度不一样');
    for (const name of gearNodeNames(def.gear)) if (!nodes.has(name)) issues.push(`缺装备节点 ${name}`);
  }
  const dress = def.classes === undefined ? null : resolveClasses(def.classes, nodes, model.materials);
  issues.push(...(dress?.issues ?? []));
  if (def.overlay !== undefined && model.nodes.length > 0 && !nodes.has(def.overlay.root)) issues.push(`缺骨骼 ${def.overlay.root}（上半身叠加不生效，攻击 / 受击按整身播）`);
  for (const [state, names] of Object.entries(def.clips ?? {})) {
    for (const name of names ?? []) if (model.clips[name] === undefined) issues.push(`${state} 指定的动画 ${name} 不在文件里`);
  }
  // 环境套件：规则表（env-rules.ts）现在要用的节点，文件里没有的逐个列出来（只有选中它的那些摆设会继续用占位，别的不受影响）。
  if (isEnvSlot(id)) for (const name of envRuleNodes(id)) if (!nodes.has(name)) issues.push(`缺摆设节点 ${name}`);
  return {
    id,
    file,
    scene: model.scene,
    scale: def.scale ?? 1,
    yaw: ((def.yawDeg ?? 0) * Math.PI) / 180,
    offset: def.offset ?? [0, 0, 0],
    runSpeed: def.runSpeed ?? 5,
    clipOverrides: def.clips ?? {},
    clips: model.clips,
    materials: model.materials,
    nodes: model.nodes,
    tints: [...(def.tints ?? []), ...(dress?.tints ?? [])],
    gear: def.gear ?? null,
    classes: def.classes ?? null,
    overlay: def.overlay ?? null,
    maxInstances: def.maxInstances ?? 64,
    labelHeight: def.labelHeight ?? null,
    castShadow: def.castShadow ?? true,
    issues,
  };
}

export interface SlotReportRow {
  readonly id: ModelSlotId;
  readonly file: string;
  /** model = 用美术模型；placeholder = 用占位模型。 */
  readonly use: 'model' | 'placeholder';
  readonly reason: string;
  readonly issues: readonly string[];
}

/** 全部槽位现在的情况（给测试、调试和 tools/models-sync.mjs 的输出对照用）。 */
export function slotReport(manifest: ModelManifest, imported: ImportedIndex): SlotReportRow[] {
  return MODEL_SLOT_IDS.map((id) => {
    const def = slotDef(id, manifest);
    const file = slotFile(id, manifest);
    const resolved = resolveSlot(id, manifest, imported);
    if (resolved !== null) return { id, file, use: 'model' as const, reason: '文件已导入', issues: resolved.issues };
    const reason = def.enabled === false ? 'manifest 里 enabled = false' : imported[file] === undefined ? '文件还没放进来（或还没跑 models-sync）' : '文件里没有场景';
    return { id, file, use: 'placeholder' as const, reason, issues: [] };
  });
}

// ── 入库工具（tools/models-sync.mjs）用的规则：哪些文件该导入、哪些要跳过 ─────────────────────────

/**
 * 试验区：assets/models/_test/ 下放的是美术原件、返工中间稿、对照件，很多不合规（引擎会拒收），也不该被烘进游戏包。
 * 入库工具默认不碰这里面的文件，除非它被“点了名”（见 planModelSync）。
 */
export const MODEL_TRIAL_DIR = '_test/';

/**
 * 清单里点了名的文件：各槽位的 file，加上“开关打开了的”调试件——
 * debug.probeAsHero 为 true 时的测试小人（debug.probeFile），和 debug.envProbe 里列着的槽位在 debug.envProbeFiles 里配的环境试验套件。
 * 开关关着的调试件不算点名（平时不入库：入了库的模型每次构建都会被烘进游戏包，见 manifest.ts 里开关旁边的说明）。
 * 都是相对 assets/models/ 的路径。
 */
export function manifestFiles(manifest: ModelManifest): string[] {
  const files = new Set<string>();
  if (manifest.debug.probeAsHero) files.add(manifest.debug.probeFile);
  for (const id of manifest.debug.envProbe ?? []) {
    const file = isEnvSlot(id) ? manifest.debug.envProbeFiles?.[id] : undefined;
    if (file !== undefined) files.add(file);
  }
  for (const id of MODEL_SLOT_IDS) {
    const def = manifest.slots[id];
    if (def !== undefined) files.add(def.file);
  }
  return [...files].sort();
}

/**
 * 导入登记文件（.meta.json）里“过期的覆盖项”：sourceOverrides 里有、但 subAssets 里已经没有的那些键。
 *
 * 怎么来的：覆盖同名模型重新导入时，引擎把旧登记里的 sourceOverrides 原样带过来，只更新现在还在的网格。
 * 新文件里网格改了名字（例如战士第 1 版的网格没名字，键是 "mesh"；第 2 版是 "mesh:body" 等 6 个），旧键就成了没人认领的孤儿。
 * 后果：`forgeax asset import` 照样报成功，但构建时引擎的资源扫描器会把整个登记文件判为不合格
 *（pack-malformed-meta / unknown-source-key），这个模型的全部资产进不了游戏包。
 * 入库工具（tools/models-sync.mjs）导入完会用它清掉孤儿键；--check 时有孤儿键就报失败。
 */
export function staleSourceOverrideKeys(meta: { readonly sourceOverrides?: Readonly<Record<string, unknown>> | null; readonly subAssets?: readonly { readonly sourceKey?: string }[] | null }): string[] {
  const overrides = meta.sourceOverrides;
  if (overrides === undefined || overrides === null || typeof overrides !== 'object') return [];
  const declared = new Set<string>();
  for (const sub of meta.subAssets ?? []) if (typeof sub.sourceKey === 'string') declared.add(sub.sourceKey);
  return Object.keys(overrides).filter((key) => !declared.has(key)).sort();
}

/** assets/models/ 下的一个模型文件现在的情况（路径相对 assets/models/，用正斜杠）。 */
export interface ModelSyncCandidate {
  readonly file: string;
  /** 旁边有没有 .meta.json（= 以前导入过）。 */
  readonly hasMeta: boolean;
  /** 模型文件比 .meta.json 新（= 导入之后又被覆盖过）。没有 meta 时这一项不看。 */
  readonly newerThanMeta: boolean;
}

export interface ModelSyncPlan {
  /** 这一次要（重新）导入的文件。 */
  readonly toImport: readonly string[];
  /** 试验区里没被点名、所以不碰的文件（不生成 .meta.json，不进索引）。 */
  readonly skippedTrial: readonly string[];
}

/**
 * 入库工具这一次该导入哪些文件。
 *
 * 正式文件夹（characters/ monsters/ props/ env/ …）里的文件：没导入过，或者导入之后又被覆盖过，就导入；all = 不管新旧全部重来。
 * 试验区（_test/）里的文件只有被点了名才算数，点名有三种：
 *   ① 清单里写着它（某个槽位的 file，或开关打开了的调试件：debug.probeAsHero 打开时的 debug.probeFile、debug.envProbe 里列着的环境试验套件，见 manifestFiles）；
 *   ② 运行工具时在命令行里写了它（named）；
 *   ③ 它以前就导入过（旁边已经有 .meta.json）。
 * 没被点名的试验件一律跳过——否则美术交来一个新模型、照着说明跑一次工具，试验区里十几个原件会被一起入库、烘进游戏包。
 */
export function planModelSync(
  candidates: readonly ModelSyncCandidate[],
  manifest: ModelManifest,
  options: { readonly all?: boolean; readonly named?: readonly string[] } = {},
): ModelSyncPlan {
  const pinned = new Set<string>([...manifestFiles(manifest), ...(options.named ?? [])]);
  const toImport: string[] = [];
  const skippedTrial: string[] = [];
  for (const c of candidates) {
    if (c.file.startsWith(MODEL_TRIAL_DIR) && !c.hasMeta && !pinned.has(c.file)) {
      skippedTrial.push(c.file);
      continue;
    }
    if (options.all === true || !c.hasMeta || c.newerThanMeta) toImport.push(c.file);
  }
  return { toImport: toImport.sort(), skippedTrial: skippedTrial.sort() };
}

/**
 * 入库工具打算导入、但从来没导入过（旁边没有 .meta.json）的文件：`--check` 看到这种文件就报不通过（退出码 1）。
 *
 * 为什么单拎出来：索引（imported.generated.ts）是照磁盘上的 .meta.json 生成的，这种文件还没有 .meta.json，
 * 所以“索引和磁盘一致”那条比对发现不了它——打开了调试开关（debug.probeAsHero / debug.envProbe）却忘了跑入库工具、
 * 或者美术把新模型放进了正式文件夹还没入库，都是这种情况：游戏里对应的槽位会悄悄退回占位模型。
 * “模型比 .meta.json 新”的不算在内：刚克隆仓库时文件时间是乱的，拿它当失败会误报；它仍然列在 wouldImport 里。
 */
export function neverImported(candidates: readonly ModelSyncCandidate[], plan: ModelSyncPlan): string[] {
  const hasMeta = new Map(candidates.map((c) => [c.file, c.hasMeta] as const));
  return plan.toImport.filter((file) => hasMeta.get(file) !== true);
}

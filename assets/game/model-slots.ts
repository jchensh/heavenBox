/**
 * 模型“槽位”的定义和解析（纯函数，不碰引擎，可单测）。
 *
 * 槽位 = 游戏里一个“要用模型的位置”（战士、四种怪、遗物、散件、五套环境件）。
 * 每个槽位在 assets/models/manifest.ts 里登记“该用哪个文件、怎么摆、动画叫什么、哪些材质要染色”；
 * 美术把文件放进 assets/models/ 并跑一次 `node tools/models-sync.mjs` 之后，
 * assets/models/imported.generated.ts 里就有了这个文件的资产编号——两边都齐了，这个槽位才算“有模型”，
 * 否则继续用程序生成的占位模型（resolveSlot 返回 null）。
 */
import type { AnimState } from './clip-map.ts';

/** 全部槽位。文件名约定见 docs/asset-list.md 第 2.1 节。 */
export const MODEL_SLOT_IDS = [
  'character.hero',
  'monster.thornling',
  'monster.fangwolf',
  'monster.orc_brute',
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

/** 怪物档位（1～4）→ 槽位。 */
export const MONSTER_TIER_SLOTS: readonly ModelSlotId[] = ['monster.thornling', 'monster.fangwolf', 'monster.orc_brute', 'monster.ember_dragon'];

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
 * 上半身叠加：边跑边砍 / 边跑边挨打时，腿继续播 run，root 这根骨骼和它下面的全部骨骼播 attack / hit。
 * 不写 = 不叠加（攻击和受击都是整身动作，移动中出手时腿会停在片段的站姿上滑一小段）。
 */
export interface OverlayRule {
  /** 上半身的根骨骼名（它和它的全部子骨骼算“上半身”），如 spine。 */
  readonly root: string;
  /** 哪些状态走叠加。 */
  readonly states: readonly ('attack' | 'hit')[];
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
  /** 上半身叠加（见 OverlayRule）。 */
  readonly overlay?: OverlayRule;
  /** 同时最多摆多少个（怪物用：超过的继续用占位模型）。 */
  readonly maxInstances?: number;
  /** 投不投影子，默认 true。 */
  readonly castShadow?: boolean;
}

export interface ModelManifest {
  readonly version: 1;
  readonly debug: {
    /** 调试开关（默认关）：打开后 8 个战士改用 probeFile 这个测试模型，用来验证整条模型管线。 */
    readonly probeAsHero: boolean;
    readonly probeFile: string;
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
  readonly overlay: OverlayRule | null;
  readonly maxInstances: number;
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

/** 这个槽位现在该用哪个文件（调试开关打开时，战士槽位换成测试模型）。 */
export function slotFile(id: ModelSlotId, manifest: ModelManifest): string {
  if (id === 'character.hero' && manifest.debug.probeAsHero) return manifest.debug.probeFile;
  return manifest.slots[id].file;
}

/** 解析一个槽位；返回 null = 没有可用的模型，用占位模型。 */
export function resolveSlot(id: ModelSlotId, manifest: ModelManifest, imported: ImportedIndex): ResolvedSlot | null {
  const def = manifest.slots[id];
  if (def === undefined || def.enabled === false) return null;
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
  if (def.overlay !== undefined && model.nodes.length > 0 && !nodes.has(def.overlay.root)) issues.push(`缺骨骼 ${def.overlay.root}（上半身叠加不生效，攻击 / 受击按整身播）`);
  for (const [state, names] of Object.entries(def.clips ?? {})) {
    for (const name of names ?? []) if (model.clips[name] === undefined) issues.push(`${state} 指定的动画 ${name} 不在文件里`);
  }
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
    tints: def.tints ?? [],
    gear: def.gear ?? null,
    overlay: def.overlay ?? null,
    maxInstances: def.maxInstances ?? 64,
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
    const def = manifest.slots[id];
    const file = slotFile(id, manifest);
    const resolved = resolveSlot(id, manifest, imported);
    if (resolved !== null) return { id, file, use: 'model' as const, reason: '文件已导入', issues: resolved.issues };
    const reason = def.enabled === false ? 'manifest 里 enabled = false' : imported[file] === undefined ? '文件还没放进来（或还没跑 models-sync）' : '文件里没有场景';
    return { id, file, use: 'placeholder' as const, reason, issues: [] };
  });
}

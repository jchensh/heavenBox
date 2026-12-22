/**
 * 测试辅助（不是测试文件）：引入项目根目录 tools/ 下的环境试验套件生成器（tools/make-env-probe-glb.mjs）。
 * 它是 .mjs、没有类型声明，tsconfig 也没开 allowJs，不能静态 import；所以按文件地址动态引入，类型在这里手写。
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import type { EnvSlotId } from '../env-rules.ts';
import type { ImportedIndex } from '../model-slots.ts';

/** 套件内容里的一个节点（见 tools/lib/glb-builder.mjs 文件头）。 */
export interface ProbeNode {
  name: string;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  children?: number[];
  mesh?: { name: string; parts: { material: number; boxes: { c: number[]; s: number[]; uv?: number[] }[] }[] };
}
export interface ProbeKit {
  generator: string;
  scene: string;
  images: unknown[];
  materials: Record<string, unknown>[];
  nodes: ProbeNode[];
  roots: number[];
}
export interface ProbeTools {
  readonly ENV_PROBE_FILES: Readonly<Record<string, string>>;
  /** 一个试验套件的 glb 字节；shiftOak = 把 oak_a 的顶点整体挪这么多（米）。 */
  buildEnvProbeGlb(kit: string, options?: { shiftOak?: readonly [number, number, number] }): Uint8Array;
  /** 一个试验套件的内容（可以改了再交给 buildStaticGlb）。 */
  envProbeKit(kit: string, options?: { shiftOak?: readonly [number, number, number] }): ProbeKit;
  buildStaticGlb(kit: ProbeKit): Uint8Array;
}

export async function loadProbeTools(): Promise<ProbeTools> {
  const url = pathToFileURL(resolve('tools/make-env-probe-glb.mjs')).href;
  return (await import(/* @vite-ignore */ url)) as ProbeTools;
}

/** 四个试验套件的文件（相对 assets/models/）。 */
export const ENV_PROBE_FOREST = '_test/env_probe_forest.glb';
export const ENV_PROBE_PLAINS = '_test/env_probe_plains.glb';
export const ENV_PROBE_RUINS = '_test/env_probe_ruins.glb';
export const ENV_PROBE_THRONE = '_test/env_probe_throne.glb';

/** 槽位 → 试验套件的名字（tools/env-probe-kits.mjs 里的键）和文件。 */
export const ENV_PROBES = {
  'env.forest_kit': { kit: 'forest', file: ENV_PROBE_FOREST },
  'env.plains_kit': { kit: 'plains', file: ENV_PROBE_PLAINS },
  'env.ruins_kit': { kit: 'ruins', file: ENV_PROBE_RUINS },
  'env.throne_landmark': { kit: 'throne', file: ENV_PROBE_THRONE },
} as const;

/** 试验套件文件里的节点和材质（env-probe-files.test.ts 核对过文件里确实是这些）。 */
const PROBE_CONTENT: Readonly<Record<string, { nodes: readonly string[]; materials: readonly string[] }>> = {
  [ENV_PROBE_FOREST]: { nodes: ['oak_a', 'oak_c', 'mossrock_a', 'mossrock_b', 'props_group', 'bush_a', 'scratch_thing', 'fern_a', 'mushrooms_a'], materials: ['forest', 'forest_leaf'] },
  [ENV_PROBE_PLAINS]: { nodes: ['birch_a', 'birch_b', 'cairn_a', 'menhir_a'], materials: ['plains', 'plains_leaf'] },
  [ENV_PROBE_RUINS]: {
    nodes: ['wall_straight_a', 'wall_corner_a', 'tower_base_a', 'pillar_whole_a', 'pillar_broken_a', 'banner_a', 'brazier_a', 'frostpine_a', 'frostpine_b', 'rubble_a', 'rubble_b'],
    materials: ['ruins', 'ruins_leaf', 'ruins_cloth'],
  },
  [ENV_PROBE_THRONE]: { nodes: ['arch_ring_segment', 'throne', 'hoard', 'obelisk', 'floor_cracks'], materials: ['throne', 'throne_glow'] },
};

/** 正式环境套件放在哪个文件夹（相对 assets/models/；清单里五个 env.* 槽位的 file 都在这下面）。 */
export const ENV_KIT_DIR = 'env/';

/**
 * 一份“一个正式环境套件都没到货”的索引：真的索引去掉 env/ 下的文件（2026-12-22 起真的索引里有古林、原野、废堡、王座四套）。
 * 要守“没有环境套件时全部是占位、和接这条线之前一模一样”的测试，和用试验套件的测试，都从它起步——
 * 明确地把正式套件拿掉，而不是靠“磁盘上碰巧没有文件”或“测试里碰巧加载不出来”。
 * 接着正式套件的真实现状另有测试钉着：forest-kit / plains-kit / ruins-kit / throne-kit.test.ts（逐个节点的尺寸和摆放）、all-kits-session.test.ts（整机的两条预算）。
 */
export function importedWithoutEnvKits(base: ImportedIndex = IMPORTED_MODELS): ImportedIndex {
  return Object.fromEntries(Object.entries(base).filter(([file]) => !file.startsWith(ENV_KIT_DIR)));
}

/**
 * 一份“只有这几套正式套件到了货”的索引：角色照旧，env/ 下只留 slots 列着的。
 * 量某一套自己的数（逐套件测试）、或者量“只接古林一套”那本账（forest-session.test.ts）时用它；索引里没有这套的话直接报错，免得测试空跑。
 */
export function importedWithOnlyEnvKits(slots: readonly EnvSlotId[], base: ImportedIndex = IMPORTED_MODELS): ImportedIndex {
  const out: Record<string, ImportedIndex[string]> = { ...importedWithoutEnvKits(base) };
  for (const slot of slots) {
    const file = MODEL_MANIFEST.slots[slot].file;
    const entry = base[file];
    if (entry === undefined) throw new Error(`${slot} 的正式文件 ${file} 不在索引里（还没入库？）`);
    out[file] = entry;
  }
  return out;
}

/**
 * 一份“这几个试验套件已经入库”的索引（真的索引里平时没有它们：开关关着时不入库，见 assets/models/manifest.ts 里开关旁边的说明）。
 * 正式环境套件不在里面（见 importedWithoutEnvKits）：没打开试验开关的环境槽位在这份索引下就是“没到货”，全部占位。
 * 资产编号是随手写的：用内存加载器（glb-memory-source.ts）的测试只按文件名找字节，不看编号。
 */
export function importedWithEnvProbes(files: readonly string[] = Object.keys(PROBE_CONTENT)): ImportedIndex {
  const out: Record<string, ImportedIndex[string]> = { ...importedWithoutEnvKits() };
  files.forEach((file, f) => {
    const content = PROBE_CONTENT[file];
    if (content === undefined) throw new Error(`没有这个试验套件：${file}`);
    const id = (n: number) => `01a27dac-ffab-7d47-9eec-2019069${String(55000 + f * 100 + n)}`;
    out[file] = { importer: 'gltf', scene: id(0), clips: {}, materials: Object.fromEntries(content.materials.map((name, i) => [name, id(i + 1)])), nodes: content.nodes };
  });
  return out;
}

/** 只有古林试验套件入了库的索引。 */
export function importedWithForestProbe(): ImportedIndex {
  return importedWithEnvProbes([ENV_PROBE_FOREST]);
}

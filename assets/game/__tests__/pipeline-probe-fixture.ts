/**
 * 测试辅助（不是测试文件）：一份“假装测试小人已经入库”的索引。
 *
 * 为什么要假装：测试小人 assets/models/_test/pipeline_probe.glb 平时不入库（清单的 debug.probeAsHero 关着时，磁盘上没有它的 .meta.json，
 * 索引 assets/models/imported.generated.ts 里也没有它——入了库每次构建都要多烘它，见 assets/models/manifest.ts 里开关旁边的说明）。
 * 但模型管线的几十条测试（model-pipeline.test.ts）要拿它当“一个真的带骨骼、带动画、带材质的模型”来用，所以这里给它们一份带着它的索引。
 *
 * 这份索引不是随手写的，是 2026-12-22 把它从库里拿出来之前原样存下来的两样东西：
 *  - pipeline-probe.import-record.json：当时引擎 `forgeax asset import` 生成的登记文件（_test/pipeline_probe.glb.meta.json）的逐字节拷贝。
 *    故意不叫 .meta.json：引擎构建时会把所有 *.meta.json 当成“要烘进游戏包的资产登记”来扫。
 *  - 下面的 PIPELINE_PROBE_ENTRY：当时索引里它那一行，原样照抄（资产编号、动画 / 材质的键、节点名）。
 * model-pipeline.test.ts 的“索引和真实文件对得上”那一组测试守着三方一致：这一行 ↔ 存下来的登记文件 ↔ 磁盘上的 glb（用引擎的解析器现读）。
 *
 * 什么时候要更新：改了 tools/make-probe-glb.mjs（节点 / 材质 / 动画的名字或数量变了）之后，那一组测试会失败。
 * 这时把开关打开真的入一次库（步骤见 manifest.ts），把新生成的 .meta.json 拷过来盖掉 pipeline-probe.import-record.json、
 * 把新索引里它那一行抄到下面，再按关掉的步骤收拾干净。重新入库的资产编号会是新的（引擎按时间生成），这是正常的。
 */
import { readFileSync } from 'node:fs';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import type { ImportedIndex, ImportedModel } from '../model-slots.ts';

/** 测试小人的文件（相对 assets/models/）。 */
export const PIPELINE_PROBE = '_test/pipeline_probe.glb';
/** 存下来的那份登记文件在哪。 */
export const PIPELINE_PROBE_RECORD_PATH = 'assets/game/__tests__/pipeline-probe.import-record.json';

/** 2026-12-22 从 assets/models/imported.generated.ts 里原样抄下来的那一行。 */
export const PIPELINE_PROBE_ENTRY: ImportedModel = {"importer":"gltf","scene":"01a2742e-dc37-7991-834c-47bbbbc42a09","clips":{"attack_1":"01a2742e-dc38-7553-beec-7e1147aaacd9","idle":"01a2742e-dc38-7553-beec-7e0f7ed1bd1e","run":"01a2742e-dc38-7553-beec-7e1084464cda"},"materials":{"body":"01a2742e-dc37-7991-834c-47b8995d1094","gear_metal":"01a2742e-dc37-7991-834c-47ba2d013963","gear_trim":"01a2748a-70e3-715e-a5ae-c52556f4eed6","team_cloth":"01a2742e-dc37-7991-834c-47b931bc8c95"},"nodes":["rig_probe","hips","spine","head","socket_weapon_r","leg_l","leg_r","body","team","helmet_a","weapon_a"]};

/** 登记文件里测试用得到的那几项（完整内容见引擎的 external-asset-package 格式）。 */
export interface ProbeImportRecord {
  readonly importer: string;
  readonly source: string;
  readonly importSettings: { readonly defaultSceneIndex?: number; readonly diagnostics: { readonly nodeNames: readonly string[] } };
  readonly subAssets: readonly { readonly kind: string; readonly name?: string; readonly guid: string; readonly sourceIndex?: number; readonly sourceKey?: string }[];
}

/** 读存下来的那份登记文件。 */
export function readProbeImportRecord(): ProbeImportRecord & Record<string, unknown> {
  return JSON.parse(readFileSync(PIPELINE_PROBE_RECORD_PATH, 'utf8')) as ProbeImportRecord & Record<string, unknown>;
}

/**
 * “测试小人已经入库”的索引 = 现在真的索引 + 存下来的测试小人那一行。
 * 开关临时打开、真的入了库的那段时间也用存下来的这一行（那时真索引里的资产编号是新的，但用内存加载器的测试只按文件名找字节，不看编号）。
 */
export function importedWithPipelineProbe(base: ImportedIndex = IMPORTED_MODELS): ImportedIndex {
  return { ...base, [PIPELINE_PROBE]: PIPELINE_PROBE_ENTRY };
}

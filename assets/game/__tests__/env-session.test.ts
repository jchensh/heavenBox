/**
 * 整机测试（真的根插件，没有渲染器）：环境套件接进来以后两条硬预算的账——“占位那一头”和试验套件。
 * 2026-12-22 起古林、原野、废堡、王座四套正式套件已经入库（断崖还没有）。这个文件守的是“没有正式套件时”的保证，所以这里的每一局用的都是
 * 明确拿掉了正式环境套件的索引（env-probe-tools.ts 的 importedWithoutEnvKits / importedWithEnvProbes），不靠磁盘上有没有文件；
 * 接着四套正式套件的真实现状在 all-kits-session.test.ts（只接古林的那本账在 forest-session.test.ts）。
 *  - 没有环境套件（索引里拿掉正式套件，开关关着）：根插件里换成“总管”以后，带网格的实体和材质的数量跟以前一样，环境这条线一个实体都不多；
 *    真的默认清单在测试环境里（没有资源包，正式套件加载不出来）也是同样的数——加载失败就是全部占位；
 *  - 打开古林试验套件：实体正好多“用上的节点种数”（这里 6 个：障碍 3 种 + 小件 3 种），材质只多套件自带的 2 个；重开一局不涨；拆除不漏资产（夹具核对）；
 *  - 四个试验套件全开：实体正好多 24 个、占位地标少 2 个，材质多 9 个，都在预算以内。
 * 战士和六种怪的槽位在这里都停用（全用占位，见 character-slots.ts），免得它们的数混进来——它们和环境套件的账互不相干，各自的整机测试在 hero-session.test.ts。
 *
 * 实体数这里一律写等式，不写“不超过”：根插件算预算时要是把实例实体漏掉（或者多算一遍），只有等式拦得住——
 * “不超过默认 + 6”对“一个都没算”照样成立。做法是拿一局“全部占位”的对照局（installWith([])：没有正式套件、开关关着）走到同一步（同种子、没有输入，所以别的东西一个不差），
 * 再逐项对：带网格的实体 = 对照局的 − 对照局的占位块 + 这一局的占位块 + 实例实体（接了地标再减让出去的 2 个）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { ENTITIES_RESERVED_AFTER_ENV, ENTITIES_WORST_BEFORE_ENV, ENV_ENTITY_CAP } from '../env-rules.ts';
import { ENV_SLOTS } from '../env-rules.ts';
import { acquireModelRegistry, setModelRegistryOverride } from '../model-registry.ts';
import type { ModelManifest } from '../model-slots.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { assetWorld } from './asset-world.ts';
import { manifestWithoutCharacters } from './character-slots.ts';
import { ENV_KIT_DIR, ENV_PROBES, importedWithEnvProbes } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { disposeHarnesses, install, type Harness, type RoyaleRead } from './royale-harness.ts';

const SEED = 20261221;
/** 全部占位、什么都没接管时，环境这条线的读数：摆设 16 块 + 装饰 16 块。 */
const ALL_PLACEHOLDER = { kits: [], claimedObstacles: 0, claimedDecor: 0, instanceEntities: 0, instances: 0, placeholderEntities: 32 };

// 这里每个测试都要装两遍整机（对照局 + 接了套件的那一局）、等套件加载、再重开一局：空闲时单跑三四秒，全量并行或机器忙时会超过默认的 5 秒。
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  setModelRegistryOverride(null);
  disposeHarnesses();
});

/** 清单：角色槽位全部停用；envProbe = 打开哪些环境试验套件。 */
function manifestWith(envProbe: ModelManifest['debug']['envProbe']): ModelManifest {
  return { ...manifestWithoutCharacters(), debug: { ...MODEL_MANIFEST.debug, envProbe } };
}

/**
 * 装一局：索引 = 真的索引拿掉正式环境套件 + “假装已经入库”的四个试验套件；envProbe = 打开哪几个。
 * installWith([]) 就是明确的“一个环境套件都没有”：五个环境槽位都指向正式文件，而索引里没有它们——全部占位。
 */
async function installWith(envProbe: ModelManifest['debug']['envProbe']): Promise<Harness> {
  const files: Record<string, Uint8Array> = {};
  for (const probe of Object.values(ENV_PROBES)) files[probe.file] = new Uint8Array(readFileSync(`assets/models/${probe.file}`));
  const imported = importedWithEnvProbes();
  // 这份索引里没有正式环境套件（不然开关关着的槽位会去加载它）。
  expect(Object.keys(imported).filter((file) => file.startsWith(ENV_KIT_DIR))).toEqual([]);
  setModelRegistryOverride({ manifest: manifestWith(envProbe), imported, source: (assets) => createGlbMemorySource(assets, files) });
  const base = assetWorld();
  await createWorldContext(base.world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  return install({ base, config: { seed: SEED } });
}

/** 把对照局走到和 h 同一步（两边同种子、都没有输入，走到同一步时除了环境这条线，别的东西一模一样）。 */
async function catchUp(plain: Harness, h: Harness): Promise<void> {
  const behind = h.read().tick - plain.read().tick;
  expect(behind).toBeGreaterThanOrEqual(0);
  if (behind > 0) await plain.frame(behind);
  expect(plain.read().tick).toBe(h.read().tick);
}

/** 两边一起重开一局，各走 3 帧。 */
async function restartBoth(plain: Harness, h: Harness): Promise<void> {
  for (const each of [plain, h]) {
    each.driver.state.phase = 'finished';
    each.send({ type: 'br-command', kind: 'restart' });
    await each.frame(3);
  }
  expect(plain.read().tick).toBe(h.read().tick);
}

/** 这一局的模型登记处里，五个环境槽位各是什么状态（借一下马上还）。 */
function envSlotStatuses(h: Harness): string[] {
  const lease = acquireModelRegistry(h.world, h.assets);
  const statuses = ENV_SLOTS.map((slot) => lease.registry.status(slot));
  lease.release();
  return statuses;
}

/** 除了环境这条线（占位块 + 实例实体）以外，别的带网格的实体一共多少。 */
const others = (read: RoyaleRead): number => read.meshEntities - read.envProps.placeholderEntities - read.envProps.instanceEntities;

describe('环境套件和两条硬预算', () => {
  it('没有环境套件（索引里拿掉正式套件、开关关着）：整机里环境这条线没有接上任何套件、没有实例实体，实体和材质的数和全部占位时一样；真的默认清单在测试环境里加载不出正式套件，也是同样的数', async () => {
    expect(MODEL_MANIFEST.debug.envProbe).toEqual([]);
    // 真的默认清单和真的索引（不换登记处）：测试环境里没有资源包，角色槽位和四套正式环境套件都加载不出来——加载失败就是全部占位（断崖没有文件，状态是“占位”而不是“失败”）。
    //（这一局不是“没有套件”，而是“套件加载失败”；它和下面明确没有套件的那一局数要完全一样。）
    const plain = install({ config: { seed: SEED } });
    await plain.frame(3);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await plain.frame(3);
    const base = plain.read();
    expect(base.envProps).toEqual(ALL_PLACEHOLDER);
    expect(envSlotStatuses(plain)).toEqual(['failed', 'failed', 'failed', 'failed', 'placeholder']);
    // 同一张地图、角色槽位停用、索引里没有正式环境套件、开关关着：五个环境槽位都是“没有模型”（不是加载失败），数完全一样。
    const off = await installWith([]);
    await off.frame(3);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await off.frame(3);
    expect(envSlotStatuses(off)).toEqual(ENV_SLOTS.map(() => 'placeholder'));
    await catchUp(plain, off);
    const read = off.read();
    expect(read.envProps).toEqual(ALL_PLACEHOLDER);
    expect(read.meshEntities).toBe(plain.read().meshEntities);
    expect(read.materials).toBe(base.materials);
    // 全部占位时的材质数：任务“再省一批材质”之后是 42，占位战士的 8 个队伍色并成 1 个以后是 35，2026-12-23 世界地形的水面加 1 个是 36。
    expect(read.materials).toBe(36);
    expect(read.modelInstances).toBe(0);
  });

  it('打开古林试验套件：加载完成前和默认一样；换装后实体 = 默认 + 6 个实例实体 − 1 个空掉的占位块，材质 = 默认 + 套件自带的 2 个；重开一局还是这个数；不超预算', async () => {
    const plain = await installWith([]);
    // 一帧都没走时的数（怪物的身体池、散件图标要走过一帧才摆出来，所以和走过几帧以后的数分开记）。
    const fresh = plain.read();
    const h = await installWith(['env.forest_kit']);
    // 刚装上：套件还没加载完（内存加载器是异步的），全是占位，和默认一样。
    const first = h.read();
    expect(first.envProps).toEqual(ALL_PLACEHOLDER);
    expect([first.meshEntities, first.materials]).toEqual([fresh.meshEntities, fresh.materials]);
    for (let i = 0; i < 200 && h.read().envProps.kits.length === 0; i += 1) {
      await h.frame(1);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    // 换装以后占位装饰块是每帧重画一块的（最多 16 块）：多走几帧等它画完再数。
    await h.frame(20);
    await catchUp(plain, h);
    const base = plain.read();
    const read = h.read();
    expect(base.envProps).toEqual(ALL_PLACEHOLDER);
    expect(read.envProps.kits).toEqual(['env.forest_kit']);
    // 用上的节点 6 种（障碍：oak_a / oak_c / mossrock_a；小件：bush_a / fern_a / mushrooms_a）：6 个实例实体。
    expect(read.envProps.instanceEntities).toBe(6);
    expect(read.envProps.claimedObstacles).toBeGreaterThan(60);
    // 小件：外环的灌木约 700 丛里三分之二、蘑菇约 450 簇。
    expect(read.envProps.claimedDecor).toBeGreaterThan(700);
    // 古林这几种都是“一处障碍 / 一件小件 = 一处实例”：实例数正好 = 接管的障碍 + 接管的小件。
    expect(read.envProps.instances).toBe(read.envProps.claimedObstacles + read.envProps.claimedDecor);
    // 带网格的实体，逐项对上：环境以外的一个不差；占位块只会减不会增（世界地形的这张地图上空了 1 块，旧地图上一块没空）；再加 6 个实例实体。
    //（根插件算预算时要是漏掉实例实体，others() 会比对照局少 6；多算一遍则多 6。）
    expect(others(read)).toBe(others(base));
    expect(read.envProps.placeholderEntities).toBe(32 - 1);
    expect(read.meshEntities).toBe(base.meshEntities + 6 - 1);
    // 材质：只多套件自带的 forest / forest_leaf；程序这边没有复制、没有染色。
    expect(read.materials).toBe(base.materials + 2);
    // 模型登记处那边没有留下实例（取完节点就拆了）。
    expect(read.modelInstances).toBe(0);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 最坏情况的账：环境这条线新增的实体不超过上限，774 + 上限 + 后面还要到货的 76 ≤ 900。
    expect(read.envProps.instanceEntities).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);

    // 重开一局（新地图）：实例实体还是 6 个，实体还是对照局 + 6 − 空掉的占位块（哪张地图空几块不一定），材质不变。
    await restartBoth(plain, h);
    const again = h.read(), baseAgain = plain.read();
    expect(again.matchId).toBe(read.matchId + 1);
    expect(again.envProps.kits).toEqual(['env.forest_kit']);
    expect(again.envProps.instanceEntities).toBe(6);
    expect(again.envProps.claimedObstacles).toBeGreaterThan(60);
    expect(again.envProps.instances).toBe(again.envProps.claimedObstacles + again.envProps.claimedDecor);
    expect(again.materials).toBe(read.materials);
    expect(others(again)).toBe(others(baseAgain));
    expect(again.envProps.placeholderEntities).toBeLessThanOrEqual(32);
    expect(again.meshEntities).toBe(baseAgain.meshEntities + 6 - (32 - again.envProps.placeholderEntities));
    // 拆除后不漏资产：由 afterEach 里夹具的 dispose 核对。
  });

  it('四个试验套件全开（古林、原野、废堡、王座）：实例实体 24 个、占位地标从 5 个实体变成 3 个，实体正好是默认 + 24 − 2 − 3 个空掉的占位块，材质多 9 个；都在预算以内；重开一局还是这个数', async () => {
    const plain = await installWith([]);
    const h = await installWith(['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark']);
    for (let i = 0; i < 400 && h.read().envProps.kits.length < 4; i += 1) {
      await h.frame(1);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    await h.frame(20);
    await catchUp(plain, h);
    const base = plain.read();
    const read = h.read();
    // 四个套件是等全部有了结果才一起换的（只换一次）。
    expect(read.envProps.kits).toEqual(['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark']);
    // 古林 6 + 原野 3 + 废堡 11 + 王座 4。
    expect(read.envProps.instanceEntities).toBe(24);
    expect(read.envProps.instanceEntities).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    // 带网格的实体，逐项对上：环境以外的只少 2 个占位地标实体（立体构件和它的发光件全让给了模型）；占位块空了 3 块（旧地图上一块没空）；再加 24 个实例实体。
    expect(others(read)).toBe(others(base) - 2);
    expect(read.envProps.placeholderEntities).toBe(32 - 3);
    expect(read.meshEntities).toBe(base.meshEntities + 24 - 2 - 3);
    // 材质：只多四个套件自带的 2 + 2 + 3 + 2 = 9 个；全部占位时是 36，加上 9 是 45，在 60 以内。
    expect(read.materials).toBe(base.materials + 9);
    expect(read.materials).toBe(45);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.modelInstances).toBe(0);
    // 重开一局：实例实体还是 24 个，实体还是对照局 + 24 − 2 − 空掉的占位块，材质不变。
    await restartBoth(plain, h);
    const again = h.read(), baseAgain = plain.read();
    expect(again.matchId).toBe(read.matchId + 1);
    expect(again.envProps.instanceEntities).toBe(24);
    expect(again.materials).toBe(read.materials);
    expect(others(again)).toBe(others(baseAgain) - 2);
    expect(again.envProps.placeholderEntities).toBeLessThanOrEqual(32);
    expect(again.meshEntities).toBe(baseAgain.meshEntities + 24 - 2 - (32 - again.envProps.placeholderEntities));
  });
});

/**
 * 整机测试（真的根插件，没有渲染器）：**真实现状**的两条硬预算——战士、棘妖、古龙，加上 2026-12-22 接进来的古林套件（env/forest_kit.glb）。
 * 用的是真的清单和真的索引（一个字都不改），四个正式文件的字节由内存加载器读进来（不解贴图、不经过资源包），其余和正式运行走同一条路。
 *
 * 和另外两个整机测试的分工：
 *  - hero-session.test.ts 量的是“环境套件之前”的账（索引里拿掉正式环境套件）：材质开局 24、最坏 31；实体开局 666、最坏 757；
 *  - env-session.test.ts 守的是“占位那一头”和四个试验套件；
 *  - 这里把古林接上以后的数钉死，并且和上面那本账逐项对上：
 *      材质 = 之前的 + 套件自带的 2 个（forest / forest_leaf）+ 橡树的淡化材质 1 个 → 开局 27、最坏 34 / 60；
 *      实体 = 之前的 + 9 个实例实体（古林用上的 9 种摆设）− 空掉的占位块 → 这张地图上开局 666 + 9 − 3 = 672、最坏 757 + 9 − 3 = 763 / 900。
 *    “空掉的占位块”：一块摆设块里的东西全让给了模型时，那一块不建实体（哪张地图空几块不一定，所以最坏按“一块都不空”算是 766）。
 * 2026-12-22 材质从 26 / 33 变成 27 / 34：树挡住人就变半透明，每个带树的套件多 1 个淡化材质（fade-materials.ts）；实体一个不多。
 * 正式运行时那个材质从资源包加载，这里没有资源包，用同一份图纸现建一个顶替（fade-fixtures.ts 的 memoryFadeSource）——不顶替的话它会加载失败、树退回自带材质，数就少 1 个，不是真实现状。
 * 实体数一律写等式，做法和 env-session.test.ts 一样：拿一局“没有环境套件”的对照局走到同一步，逐项对。
 *
 * 证明不了的：真机上按资产编号从资源包加载、贴图、帧率、画面的样子（靠构建 + 无界面截图）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { ENTITIES_RESERVED_AFTER_ENV, ENTITIES_WORST_BEFORE_ENV, ENV_ENTITY_CAP, ENV_SLOTS, envRuleNodes } from '../env-rules.ts';
import { acquireModelRegistry, setModelRegistryOverride, type ModelRegistry } from '../model-registry.ts';
import { MODEL_SLOT_IDS, MONSTER_TIER_SLOTS } from '../model-slots.ts';
import { setFadeMaterialSource } from '../fade-materials.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS } from '../showcase.ts';
import { assetWorld } from './asset-world.ts';
import { importedWithoutEnvKits } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { wear } from './loot-fixtures.ts';
import { memoryFadeSource } from './fade-fixtures.ts';
import { disposeHarnesses, install, type Harness, type RoyaleRead } from './royale-harness.ts';

const HERO = 'characters/hero_warrior.glb';
const THORNLING = 'monsters/thornling.glb';
const DRAGON = 'monsters/ember_dragon.glb';
const FOREST = 'env/forest_kit.glb';
/** 现在接了正式模型的槽位。 */
const DELIVERED = ['character.hero', 'monster.thornling', 'monster.ember_dragon', 'env.forest_kit'] as const;
/** 古林套件用上的节点种数 = 它占的实例实体数（oak ×3、mossrock ×2、bush、fern ×2、mushrooms）。 */
const FOREST_ENTITIES = 9;
/** 古林套件自带的材质（forest / forest_leaf）。 */
const FOREST_MATERIALS = 2;
/** 橡树的淡化材质：树干和树冠合用 1 个。 */
const FADE_MATERIALS = 1;
/** “环境套件之前”的材质账（hero-session.test.ts 钉的）：开局 24；镶边染色同一刻最多 6 个、首领热度最多 1 个，最坏 31。 */
const MATERIALS_BEFORE_ENV = 24;
const RARITY_TINTS_MAX = 6;
const BOSS_HEAT_MAX = 1;
/** 六种怪的模型池全部摆满是多少个实例（和 hero-session.test.ts 同一个算法）。 */
const MONSTER_MODEL_RESERVE = MONSTER_TIER_SLOTS.reduce((sum, id) => sum + (MODEL_MANIFEST.slots[id].maxInstances ?? 64), 0);
/** 这一刻“带网格的实体”的最坏情况：把此刻摆着的怪物模型换成“六种怪的模型池全满”。 */
const entitiesWorstAt = (read: { meshEntities: number; modelInstances: number }): number => read.meshEntities - (read.modelInstances - 8) + MONSTER_MODEL_RESERVE;
/** 除了环境这条线（占位块 + 实例实体）以外，别的带网格的实体一共多少。 */
const others = (read: RoyaleRead): number => read.meshEntities - read.envProps.placeholderEntities - read.envProps.instanceEntities;
/** 全部占位时环境这条线的读数：摆设 16 块 + 装饰 16 块。 */
const ALL_PLACEHOLDER = { kits: [], claimedObstacles: 0, claimedDecor: 0, instanceEntities: 0, instances: 0, placeholderEntities: 32 };
/** 这张地图（夹具默认的种子 20261211）上，古林接上以后空掉的占位块数。 */
const FREED_BLOCKS = 3;

const bytes = (file: string): Uint8Array => new Uint8Array(readFileSync(`assets/models/${file}`));

// 每个测试都要装两遍整机、解析 12 MB 的套件、等模型加载。
vi.setConfig({ testTimeout: 240_000 });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  setModelRegistryOverride(null);
  setFadeMaterialSource(null);
  disposeHarnesses();
});

/**
 * 装一局（真的清单；三个角色模型都读进来）：
 *  - forest = true：真的索引 + 古林套件的字节——就是现在游戏里的样子；
 *  - forest = false：对照局，索引里拿掉正式环境套件——“环境套件之前”。
 * 等到 8 个战士都换成模型、（接了古林的）换装完成、占位装饰块重画完为止。
 */
async function installReal(forest: boolean): Promise<Harness> {
  const files: Record<string, Uint8Array> = { [HERO]: bytes(HERO), [THORNLING]: bytes(THORNLING), [DRAGON]: bytes(DRAGON) };
  if (forest) files[FOREST] = bytes(FOREST);
  setModelRegistryOverride({ imported: forest ? IMPORTED_MODELS : importedWithoutEnvKits(), source: (assets) => createGlbMemorySource(assets, files) });
  setFadeMaterialSource(memoryFadeSource);
  const base = assetWorld();
  await createWorldContext(base.world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const h = install({ base });
  for (let i = 0; i < 600 && (h.read().modelInstances < 8 || (forest && h.read().envProps.kits.length === 0)); i += 1) {
    await h.frame(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  // 换装以后占位装饰块是每帧重画一块的（最多 16 块）。
  await h.frame(20);
  return h;
}

/** 两局走到同一步（同种子、都没有输入：走到同一步时除了环境这条线，别的东西一模一样）。 */
async function sameTick(a: Harness, b: Harness): Promise<void> {
  const gap = a.read().tick - b.read().tick;
  if (gap > 0) await b.frame(gap);
  if (gap < 0) await a.frame(-gap);
  expect(a.read().tick).toBe(b.read().tick);
}

/** 根插件用的那个模型登记处（测试结束时还掉）。 */
function registryOf(h: Harness): ModelRegistry {
  const lease = acquireModelRegistry(h.world, h.assets);
  cleanups.push(() => lease.release());
  return lease.registry;
}

describe('真实现状的预算：战士、棘妖、古龙和古林套件都用美术模型', () => {
  it('开局：古林接上 9 种摆设；材质 27 / 60（之前的 24 + 套件自带的 2 + 淡化材质 1）、最坏 34；带网格的实体 = 之前的 + 9 个实例实体 − 3 块空掉的占位块，最坏 763 / 900；重开一局不涨；环境上限那条等式照旧成立', async () => {
    const plain = await installReal(false);
    const h = await installReal(true);
    await sameTick(plain, h);
    const base = plain.read(), read = h.read();
    const registry = registryOf(h);
    // 四个正式文件都加载出来了，其余槽位是占位（没有一个加载失败）。
    expect(MODEL_SLOT_IDS.filter((id) => registry.status(id) === 'ready')).toEqual([...DELIVERED]);
    expect(MODEL_SLOT_IDS.filter((id) => registry.status(id) !== 'ready').map((id) => registry.status(id))).toEqual(MODEL_SLOT_IDS.filter((id) => !(DELIVERED as readonly string[]).includes(id)).map(() => 'placeholder'));
    // 对照局：环境全是占位。
    expect(base.envProps).toEqual(ALL_PLACEHOLDER);
    expect(ENV_SLOTS.map((slot) => registryOf(plain).status(slot))).toEqual(ENV_SLOTS.map(() => 'placeholder'));

    // ── 古林这条线：只接上了古林；规则表要用的 9 种节点各一个实例实体。
    expect(envRuleNodes('env.forest_kit')).toHaveLength(FOREST_ENTITIES);
    expect(read.envProps.kits).toEqual(['env.forest_kit']);
    expect(read.envProps.instanceEntities).toBe(FOREST_ENTITIES);
    // 这张地图上由模型画的：古林的树和石头 172 个、小件（灌木 / 蕨 / 蘑菇）1164 件；一处障碍 / 一件小件 = 一处实例。
    expect([read.envProps.claimedObstacles, read.envProps.claimedDecor]).toEqual([172, 1164]);
    expect(read.envProps.instances).toBe(read.envProps.claimedObstacles + read.envProps.claimedDecor);
    // 占位块：32 块里空了 3 块（那几块摆设块里只有古林的树和石头，全让给了模型）。
    expect(read.envProps.placeholderEntities).toBe(32 - FREED_BLOCKS);

    // ── 材质：多套件自带的 2 个，加橡树的淡化材质 1 个；没有别的。
    expect(base.materials).toBe(MATERIALS_BEFORE_ENV);
    expect(read.materials).toBe(base.materials + FOREST_MATERIALS + FADE_MATERIALS);
    expect(read.materials).toBe(27);
    const materialsWorst = read.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX;
    expect(materialsWorst).toBe(34);
    expect(materialsWorst).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 顶点色染色照旧一处没退回；套件的材质不在染色账上。
    expect([registry.vertexTintFallbacks, registry.vertexTintBlocked, registry.tintMaterialCount]).toEqual([0, [], 0]);
    expect(registry.baseMaterialCount).toBe(4 + 1 + 1 + FOREST_MATERIALS);

    // ── 带网格的实体，逐项对上：环境以外的一个不差；占位块少 3 块；再加 9 个实例实体。
    //（根插件算预算时要是漏掉实例实体，others() 会比对照局少 9；多算一遍则多 9。）
    expect(read.modelInstances).toBe(base.modelInstances);
    expect(others(read)).toBe(others(base));
    expect(read.meshEntities).toBe(base.meshEntities + FOREST_ENTITIES - FREED_BLOCKS);
    // 最坏情况（怪物模型池全满）：之前是 757，现在是 757 + 9 − 3 = 763；别的地图一块都不空时是 766。
    expect(entitiesWorstAt(base)).toBe(ENTITIES_WORST_BEFORE_ENV);
    expect(entitiesWorstAt(read)).toBe(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES - FREED_BLOCKS);
    expect(entitiesWorstAt(read)).toBe(763);
    expect(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES).toBe(766);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);

    // ── 环境上限那条账（env-rules.ts）：古林的 9 个算在 44 的上限里，还剩 35 个给原野 / 废堡 / 王座 / 断崖；
    //    757 + 44 + 后面还要到货的 76 = 877 ≤ 900 这条等式不变，古林接上并没有动它。
    expect(read.envProps.instanceEntities).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    expect(ENV_ENTITY_CAP - FOREST_ENTITIES).toBe(35);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBe(877);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    console.log(
      `[预算·真实现状：战士 / 棘妖 / 古龙 / 古林套件] 开局：带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}（没有环境套件时 ${base.meshEntities}；实例实体 ${read.envProps.instanceEntities} 个、占位块 ${read.envProps.placeholderEntities} 块；` +
        `怪物模型池全满时 ${entitiesWorstAt(read)}），材质 ${read.materials} / ${MATERIAL_BUDGET}（没有环境套件时 ${base.materials}；最坏 ${materialsWorst}）；模型画的障碍 ${read.envProps.claimedObstacles} 个、小件 ${read.envProps.claimedDecor} 件`,
    );

    // ── 重开一局（新地图）：实例实体还是 9 个，材质不变，实体还是“对照局 + 9 − 空掉的占位块”。
    for (const each of [plain, h]) {
      each.driver.state.phase = 'finished';
      each.send({ type: 'br-command', kind: 'restart' });
      await each.frame(20);
    }
    await sameTick(plain, h);
    const again = h.read(), baseAgain = plain.read();
    expect([again.matchId, baseAgain.matchId]).toEqual([read.matchId + 1, base.matchId + 1]);
    expect(again.envProps.kits).toEqual(['env.forest_kit']);
    expect(again.envProps.instanceEntities).toBe(FOREST_ENTITIES);
    expect(again.envProps.instances).toBe(again.envProps.claimedObstacles + again.envProps.claimedDecor);
    expect(again.envProps.claimedObstacles).toBeGreaterThan(100);
    expect(again.materials).toBe(read.materials);
    expect(baseAgain.envProps).toEqual(ALL_PLACEHOLDER);
    const freedAgain = 32 - again.envProps.placeholderEntities;
    expect(freedAgain).toBeGreaterThanOrEqual(0);
    expect(others(again)).toBe(others(baseAgain));
    expect(again.meshEntities).toBe(baseAgain.meshEntities + FOREST_ENTITIES - freedAgain);
    expect(entitiesWorstAt(again)).toBe(entitiesWorstAt(baseAgain) + FOREST_ENTITIES - freedAgain);
    expect(entitiesWorstAt(again)).toBeLessThanOrEqual(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES);
    expect(registry.baseMaterialCount).toBe(4 + 1 + 1 + FOREST_MATERIALS);
  });

  it('最坏情况（实测）：同一刻 7 档品质的装备都有人穿着、首领烧着热度——材质 34 / 60，余量 26；带网格的实体最坏 763 / 900；重开后回到开局的数', async () => {
    const h = await installReal(true);
    const registry = registryOf(h);
    const start = h.read();
    expect(start.materials).toBe(27);
    const worstAtStart = entitiesWorstAt(start);
    expect(worstAtStart).toBe(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES - FREED_BLOCKS);
    // 和 hero-session.test.ts 的“最坏情况”同一个摆法：借展台把首领的 6 代轮一遍，同时让 5～7 号战士穿上展台上没有的那几档。
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    await h.frame(3);
    const state = h.driver.state;
    const dress = () => {
      const alive = state.fighters.filter((f) => f.id >= 4 && f.alive);
      expect(alive.length).toBeGreaterThan(0);
      const pick = (i: number) => alive[i % alive.length]!;
      wear(state, pick(0), 'weapon', 0);
      wear(state, pick(0), 'helmet', 2);
      wear(state, pick(1), 'armor', 3);
      wear(state, pick(2), 'boots', 5);
    };
    let peakMaterials = 0, peakEntities = 0, peakWorstEntities = 0, peakTints = 0;
    const frames = (BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS + 2) * TICKS_PER_SECOND;
    for (let i = 0; i < frames; i += 20) {
      await h.frame(19);
      dress();
      await h.frame(1);
      const read = h.read();
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakWorstEntities = Math.max(peakWorstEntities, entitiesWorstAt(read));
      peakTints = Math.max(peakTints, registry.tintMaterialCount);
      // 环境这条线在一局里不变：9 个实例实体、29 块占位。
      expect([read.envProps.instanceEntities, read.envProps.placeholderEntities]).toEqual([FOREST_ENTITIES, 32 - FREED_BLOCKS]);
    }
    // 材质：开局 27 + 6 个镶边染色 + 1 个首领热度 = 34，一个不多。
    expect(peakTints).toBe(RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBe(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBe(34);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 实体：展台把散件、遗物、六种怪和首领都摆出来了，最坏（怪物模型池全满）也还是开局那个数。
    expect(peakWorstEntities).toBe(worstAtStart);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect([registry.vertexTintFallbacks, registry.vertexTintBlocked]).toEqual([0, []]);
    console.log(`[预算·真实现状·最坏情况实测] 材质 ${peakMaterials} / ${MATERIAL_BUDGET}（余量 ${MATERIAL_BUDGET - peakMaterials}）；这时带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}，怪物模型池全满时 ${peakWorstEntities}`);
    // 重开一局：借的材质全部归还，回到开局的 27；古林的实例实体还是 9 个。
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(20);
    const again = h.read();
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
    expect(again.materials).toBe(start.materials);
    expect([again.envProps.kits, again.envProps.instanceEntities]).toEqual([['env.forest_kit'], FOREST_ENTITIES]);
  });

  it('AI 接管 + 16 倍速打完一整局：不报错；材质全程不超过 34、带网格的实体最坏全程就是 763；重开后回到开局的数', async () => {
    const h = await installReal(true);
    const registry = registryOf(h);
    const start = h.read();
    const worstAtStart = entitiesWorstAt(start);
    expect([start.materials, worstAtStart]).toEqual([27, ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES - FREED_BLOCKS]);
    h.send({ type: 'br-command', kind: 'autopilot', value: 1 });
    h.send({ type: 'br-command', kind: 'timescale', value: 16 });
    await h.frame(2);
    let peakEntities = 0, peakMaterials = 0, peakWorstEntities = worstAtStart, samples = 0;
    for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 4) {
      await h.frame(4);
      const read = h.read();
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakWorstEntities = Math.max(peakWorstEntities, entitiesWorstAt(read));
      // 材质 = 开局 + 此刻借着的（镶边染色 + 首领热度）；环境这条线一局里不变。
      expect(read.materials).toBe(start.materials + registry.borrowedMaterialCount);
      expect([read.envProps.instanceEntities, read.envProps.placeholderEntities]).toEqual([FOREST_ENTITIES, 32 - FREED_BLOCKS]);
      samples += 1;
    }
    const end = h.read();
    expect(end.phase).toBe('finished');
    expect(samples).toBeGreaterThan(50);
    expect(peakMaterials).toBeLessThanOrEqual(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 对局中多出来的实体全是镜头附近新摆出来的怪物模型（已含在“模型池全满”里）：整局的最坏就是开局那个数。
    expect(peakWorstEntities).toBe(worstAtStart);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    console.log(`[预算·真实现状·一整局] 峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}（怪物模型池全满时 ${peakWorstEntities}），材质 ${peakMaterials} / ${MATERIAL_BUDGET}（开局 ${start.materials}）；采样 ${samples} 次`);
    h.send({ type: 'br-command', kind: 'timescale', value: 1 });
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(20);
    const again = h.read();
    expect([again.phase, again.alive]).toEqual(['running', 8]);
    expect(again.materials).toBe(start.materials);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
    expect([again.envProps.kits, again.envProps.instanceEntities]).toEqual([['env.forest_kit'], FOREST_ENTITIES]);
    expect(again.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
  });
});

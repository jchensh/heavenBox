/**
 * 整机测试（真的根插件，没有渲染器）：环境套件**只接古林一套**时两条硬预算的账——战士、六种怪，加上古林套件（env/forest_kit.glb）。
 * 2026-12-22 下午原野、废堡、王座三套也接进来以后，这已经不是游戏里现在的样子（现在的样子在 all-kits-session.test.ts）；
 * 留着它是因为它把“一套套件到底多占多少”量得最细：每一项都和“环境套件之前”的账逐项对上，四套一起接时出了差错，先看这里红不红。
 * 索引里只留古林这一套正式环境套件（importedWithOnlyEnvKits），八个正式文件的字节由内存加载器读进来（不解贴图、不经过资源包），其余和正式运行走同一条路。
 *
 * 和另外三个整机测试的分工：
 *  - hero-session.test.ts 量的是“环境套件之前”的账（索引里拿掉正式环境套件）：材质开局 29、最坏 36；实体开局约 677（随近处有几只怪变）、最坏 772；
 *  - env-session.test.ts 守的是“占位那一头”和四个试验套件；
 *  - all-kits-session.test.ts 是真实现状：四套全接；
 *  - 这里把古林接上以后的数钉死，并且和第一本账逐项对上：
 *      材质 = 之前的 + 套件自带的 2 个（forest / forest_leaf）+ 橡树的淡化材质 1 个 → 开局 32、最坏 39 / 60；
 *      实体 = 之前的 + 9 个实例实体（古林用上的 9 种摆设）− 空掉的占位块 → 这张地图上最坏 772 + 9 − 3 = 778 / 900。
 *    （2026-12-23 换上世界地形：水面多 1 个材质，桥和岩坎、焦土裂纹、水面多 3 个实体，所以比原来的 31 / 38、775 都多出这些；接管的树石和小件的数也按新地图重量。）
 *    “空掉的占位块”：一块摆设块里的东西全让给了模型时，那一块不建实体（哪张地图空几块不一定，所以最坏按“一块都不空”算是 781）。
 * 淡化材质：树挡住人就变半透明，每个带树的套件多 1 个（fade-materials.ts）；实体一个不多。
 * 实体数一律写等式，做法和 env-session.test.ts 一样：拿一局“没有环境套件”的对照局走到同一步，逐项对。
 *
 * 证明不了的：真机上按资产编号从资源包加载、贴图、帧率、画面的样子（靠构建 + 无界面截图）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { ENTITIES_RESERVED_AFTER_ENV, ENTITIES_WORST_BEFORE_ENV, ENV_ENTITY_CAP, ENV_SLOTS, envRuleNodes, type EnvSlotId } from '../env-rules.ts';
import { MODEL_SLOT_IDS } from '../model-slots.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS } from '../showcase.ts';
import { CHARACTER_SLOTS } from './character-slots.ts';
import {
  ALL_PLACEHOLDER, BOSS_HEAT_MAX, CHARACTER_MATERIALS, entitiesWorstAt, installReal, MATERIALS_BEFORE_ENV, others, RARITY_TINTS_MAX, registryOf, releaseRegistries, restartTogether, sameTick, wearMissingTiers,
} from './real-session-tools.ts';
import { disposeHarnesses } from './royale-harness.ts';

/** 这本账里只接古林这一套。 */
const FOREST_ONLY: readonly EnvSlotId[] = ['env.forest_kit'];
/** 这本账里接了正式模型的槽位。 */
const DELIVERED = [...CHARACTER_SLOTS, ...FOREST_ONLY] as const;
/** 古林套件用上的节点种数 = 它占的实例实体数（oak ×3、mossrock ×2、bush、fern ×2、mushrooms）。 */
const FOREST_ENTITIES = 9;
/** 古林套件自带的材质（forest / forest_leaf）。 */
const FOREST_MATERIALS = 2;
/** 橡树的淡化材质：树干和树冠合用 1 个。 */
const FADE_MATERIALS = 1;
/** 这张地图（夹具默认的种子 20261211）上，古林接上以后空掉的占位块数。 */
const FREED_BLOCKS = 3;

// 每个测试都要装一两遍整机、解析 12 MB 的套件、等模型加载。
vi.setConfig({ testTimeout: 240_000 });
afterEach(() => {
  releaseRegistries();
  disposeHarnesses();
});

describe('只接古林一套时的预算：战士、六种怪和古林套件都用美术模型', () => {
  it('开局：古林接上 9 种摆设；材质 32 / 60（之前的 29 + 套件自带的 2 + 淡化材质 1）、最坏 39；带网格的实体 = 之前的 + 9 个实例实体 − 3 块空掉的占位块，最坏 778 / 900；重开一局不涨；环境上限那条等式照旧成立', async () => {
    const plain = await installReal([]);
    const h = await installReal(FOREST_ONLY);
    await sameTick(plain, h);
    const base = plain.read(), read = h.read();
    const registry = registryOf(h);
    // 八个正式文件都加载出来了，其余槽位是占位（没有一个加载失败）。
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
    expect([read.envProps.claimedObstacles, read.envProps.claimedDecor]).toEqual([235, 1107]);
    expect(read.envProps.instances).toBe(read.envProps.claimedObstacles + read.envProps.claimedDecor);
    // 占位块：32 块里空了 3 块（那几块摆设块里只有古林的树和石头，全让给了模型）。
    expect(read.envProps.placeholderEntities).toBe(32 - FREED_BLOCKS);

    // ── 材质：多套件自带的 2 个，加橡树的淡化材质 1 个；没有别的。
    expect(base.materials).toBe(MATERIALS_BEFORE_ENV);
    expect(read.materials).toBe(base.materials + FOREST_MATERIALS + FADE_MATERIALS);
    expect(read.materials).toBe(32);
    const materialsWorst = read.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX;
    expect(materialsWorst).toBe(39);
    expect(materialsWorst).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 顶点色染色照旧一处没退回；套件的材质不在染色账上。
    expect([registry.vertexTintFallbacks, registry.vertexTintBlocked, registry.tintMaterialCount]).toEqual([0, [], 0]);
    expect(registry.baseMaterialCount).toBe(CHARACTER_MATERIALS + FOREST_MATERIALS);

    // ── 带网格的实体，逐项对上：环境以外的一个不差；占位块少 3 块；再加 9 个实例实体。
    //（根插件算预算时要是漏掉实例实体，others() 会比对照局少 9；多算一遍则多 9。）
    expect(read.modelInstances).toBe(base.modelInstances);
    expect(others(read)).toBe(others(base));
    expect(read.meshEntities).toBe(base.meshEntities + FOREST_ENTITIES - FREED_BLOCKS);
    // 最坏情况（怪物模型池全满）：之前是 772，现在是 772 + 9 − 3 = 778；别的地图一块都不空时是 781。
    expect(entitiesWorstAt(base)).toBe(ENTITIES_WORST_BEFORE_ENV);
    expect(entitiesWorstAt(read)).toBe(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES - FREED_BLOCKS);
    expect(entitiesWorstAt(read)).toBe(778);
    expect(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES).toBe(781);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);

    // ── 环境上限那条账（env-rules.ts）：古林的 9 个算在 44 的上限里，还剩 35 个给别的套件（原野 3、废堡 12、王座 4，见 all-kits-session.test.ts）；
    //    772 + 44 + 后面还要到货的 76 = 892 ≤ 900 这条等式不变，古林接上并没有动它。
    expect(read.envProps.instanceEntities).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    expect(ENV_ENTITY_CAP - FOREST_ENTITIES).toBe(35);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBe(892);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    console.log(
      `[预算·只接古林] 开局：带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}（没有环境套件时 ${base.meshEntities}；实例实体 ${read.envProps.instanceEntities} 个、占位块 ${read.envProps.placeholderEntities} 块；` +
        `怪物模型池全满时 ${entitiesWorstAt(read)}），材质 ${read.materials} / ${MATERIAL_BUDGET}（没有环境套件时 ${base.materials}；最坏 ${materialsWorst}）；模型画的障碍 ${read.envProps.claimedObstacles} 个、小件 ${read.envProps.claimedDecor} 件`,
    );

    // ── 重开一局（新地图）：实例实体还是 9 个，材质不变，实体还是“对照局 + 9 − 空掉的占位块”。
    await restartTogether(plain, h);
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
    expect(registry.baseMaterialCount).toBe(CHARACTER_MATERIALS + FOREST_MATERIALS);
  });

  it('最坏情况（实测）：同一刻 7 档品质的装备都有人穿着、首领烧着热度——材质 39 / 60，余量 21；带网格的实体最坏 778 / 900；重开后回到开局的数', async () => {
    const h = await installReal(FOREST_ONLY);
    const registry = registryOf(h);
    const start = h.read();
    expect(start.materials).toBe(32);
    const worstAtStart = entitiesWorstAt(start);
    expect(worstAtStart).toBe(ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES - FREED_BLOCKS);
    // 和 hero-session.test.ts 的“最坏情况”同一个摆法：借展台把首领的 6 代轮一遍，同时让 5～7 号战士穿上展台上没有的那几档。
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    await h.frame(3);
    let peakMaterials = 0, peakEntities = 0, peakWorstEntities = 0, peakTints = 0;
    const frames = (BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS + 2) * TICKS_PER_SECOND;
    for (let i = 0; i < frames; i += 20) {
      await h.frame(19);
      wearMissingTiers(h);
      await h.frame(1);
      const read = h.read();
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakWorstEntities = Math.max(peakWorstEntities, entitiesWorstAt(read));
      peakTints = Math.max(peakTints, registry.tintMaterialCount);
      // 环境这条线在一局里不变：9 个实例实体、29 块占位。
      expect([read.envProps.instanceEntities, read.envProps.placeholderEntities]).toEqual([FOREST_ENTITIES, 32 - FREED_BLOCKS]);
    }
    // 材质：开局 31 + 6 个镶边染色 + 1 个首领热度 = 38，一个不多。
    expect(peakTints).toBe(RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBe(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBe(39);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 实体：展台把散件、遗物、六种怪和首领都摆出来了，最坏（怪物模型池全满）也还是开局那个数。
    expect(peakWorstEntities).toBe(worstAtStart);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect([registry.vertexTintFallbacks, registry.vertexTintBlocked]).toEqual([0, []]);
    console.log(`[预算·只接古林·最坏情况实测] 材质 ${peakMaterials} / ${MATERIAL_BUDGET}（余量 ${MATERIAL_BUDGET - peakMaterials}）；这时带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}，怪物模型池全满时 ${peakWorstEntities}`);
    // 重开一局：借的材质全部归还，回到开局的 31；古林的实例实体还是 9 个。
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(20);
    const again = h.read();
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
    expect(again.materials).toBe(start.materials);
    expect([again.envProps.kits, again.envProps.instanceEntities]).toEqual([['env.forest_kit'], FOREST_ENTITIES]);
  });

  it('AI 接管 + 16 倍速打完一整局：不报错；材质全程不超过 39、带网格的实体最坏全程就是 778；重开后回到开局的数', async () => {
    const h = await installReal(FOREST_ONLY);
    const registry = registryOf(h);
    const start = h.read();
    const worstAtStart = entitiesWorstAt(start);
    expect([start.materials, worstAtStart]).toEqual([32, ENTITIES_WORST_BEFORE_ENV + FOREST_ENTITIES - FREED_BLOCKS]);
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
    console.log(`[预算·只接古林·一整局] 峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}（怪物模型池全满时 ${peakWorstEntities}），材质 ${peakMaterials} / ${MATERIAL_BUDGET}（开局 ${start.materials}）；采样 ${samples} 次`);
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

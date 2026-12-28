/**
 * 整机测试（真的根插件，没有渲染器）：**真实现状**的两条硬预算——战士、六种怪，加上古林、原野、废堡、王座四套正式环境套件。
 * 三本账的分工（每一对数是“开局 / 最坏”）：
 *  - hero-session.test.ts：“环境套件之前”，材质 38 / 45、实体约 685 / 782（ENV_ENTITY_CAP 那条等式的起点）；
 *  - forest-session.test.ts：只接古林，材质 41 / 48、实体最坏 788；
 *  - 这里：四套全接，材质 = 38 + 套件自带的 9 + 淡化材质 4 → 开局 51、最坏 58（上限 93）；实体 = 之前的 + 28 个实例实体 − 2 个占位地标 − 空掉的占位块 → 这张地图最坏 782 + 28 − 2 − 5 = 803（上限 900）。
 *    （2026-12-28 战士第 5 版以前是 50 / 57：雾影的斗篷多 1 个材质。）
 *    （2026-12-25 战士第 4 版以前是 42 / 49、795：战士文件多了四个职业的 8 个材质，盾拆成单独的节点每人多 1 个实体。这里的人都没有职业；每个职业 2 个人的那本账在 class-dress-session.test.ts。）
 *    （2026-12-23 换上世界地形以前是 41 / 48、791：水面多 1 个材质，桥和岩坎、焦土裂纹、水面多 3 个实体，这张地图多空出 1 个占位块。）
 *    实体的“开局”随近处有几只怪变（上面几个数都是近处 10 只时量的），所以测试里钉的是等式和“最坏”（六种怪的模型池全满）。
 * 淡化材质 4 个：树（和王座的残拱）挡住人时变半透明，每个有这种摆设的套件各 1 个——古林的橡树、原野的桦树、废堡的霜松、王座的残拱（FADE_RULES）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { ENTITIES_RESERVED_AFTER_ENV, ENTITIES_WORST_BEFORE_ENV, ENV_ENTITY_CAP, envRuleNodes, FADE_RULES, type EnvSlotId } from '../env-rules.ts';
import { MODEL_SLOT_IDS } from '../model-slots.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS } from '../showcase.ts';
import { ENV_KIT_DIR } from './env-probe-tools.ts';
import { CHARACTER_SLOTS } from './character-slots.ts';
import {
  ALL_PLACEHOLDER, BOSS_HEAT_MAX, CHARACTER_MATERIALS, entitiesWorstAt, installReal, MATERIALS_BEFORE_ENV, others, RARITY_TINTS_MAX, registryOf, releaseRegistries, restartTogether, sameTick, WATER_MATERIALS, wearMissingTiers,
} from './real-session-tools.ts';
import { disposeHarnesses } from './royale-harness.ts';

const KITS: readonly EnvSlotId[] = ['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark'];
const DELIVERED = [...CHARACTER_SLOTS, ...KITS];
/** 用上的摆设种数 = 实例实体数：古林 9 + 原野 3 + 废堡 12 + 王座 4。 */
const KIT_ENTITIES = 28;
/** 四套自带的材质：古林 2 + 原野 2 + 废堡 3 + 王座 2。 */
const KIT_MATERIALS = 9;
/** 淡化材质：FADE_RULES 里列着的套件各 1 个，四套都在。 */
const FADE_MATERIALS = 4;
/** 最坏时的材质：上面这些 + 同一刻最多 6 种镶边染色 + 首领热度 1 个。 */
const MATERIALS_WORST = MATERIALS_BEFORE_ENV + KIT_MATERIALS + FADE_MATERIALS + RARITY_TINTS_MAX + BOSS_HEAT_MAX;
/**
 * 战士模型建不出来、8 个人都退回占位木偶时：公共材质 35（木偶的 17 个都在）+ 水面 1 + 六种怪 6 + 四套环境件 + 淡化。
 * 木偶的材质 2026-12-22 以前是 24 个：四种新怪到货后照旧算是 42 + 6 + 9 + 4 = 61、首领烧着热度时 62，超过上限，
 * 所以把披风的 8 个队伍色搬进了网格的顶点色（materials.ts 的 identity），省 7 个。
 */
const HERO_FAILED_MATERIALS = 35 + WATER_MATERIALS + 6 + KIT_MATERIALS + FADE_MATERIALS;
/** 12 个地标构件全让给模型以后，占位地标从 5 个实体变 3 个。 */
const LANDMARK_FREED = 2;
/** 这张地图（夹具默认的种子 20261211）上空掉的占位块。 */
const FREED_BLOCKS = 5;
const WORST_HERE = ENTITIES_WORST_BEFORE_ENV + KIT_ENTITIES - LANDMARK_FREED - FREED_BLOCKS;
/** 别的地图一块都不空时。 */
const WORST_ANY_MAP = ENTITIES_WORST_BEFORE_ENV + KIT_ENTITIES - LANDMARK_FREED;

vi.setConfig({ testTimeout: 240_000 });
afterEach(() => {
  releaseRegistries();
  disposeHarnesses();
});

describe('真实现状的预算：战士、六种怪和四套正式环境套件', () => {
  it('开局：材质 51（38 + 9 + 4）、最坏 58；实体 = 之前的 + 28 − 2 − 5；最坏 803 / 900（任何地图不超过 808）；重开一局不涨；环境上限那条等式照旧成立', async () => {
    // 真的索引里入了库的正式环境套件正好是这四套——少一套，下面的数就不是“真实现状”。
    expect(Object.keys(IMPORTED_MODELS).filter((file) => file.startsWith(ENV_KIT_DIR)).sort()).toEqual(['env/forest_kit.glb', 'env/plains_kit.glb', 'env/ruins_kit.glb', 'env/throne_landmark.glb']);
    const plain = await installReal([]), h = await installReal(KITS);
    await sameTick(plain, h);
    const base = plain.read(), read = h.read(), registry = registryOf(h);
    expect(MODEL_SLOT_IDS.filter((id) => registry.status(id) === 'ready')).toEqual(DELIVERED);
    expect(MODEL_SLOT_IDS.filter((id) => !DELIVERED.includes(id)).every((id) => registry.status(id) === 'placeholder')).toBe(true);
    expect(base.envProps).toEqual(ALL_PLACEHOLDER);

    // ── 四套都接上；395 个障碍全部由模型画（废墟六个段落全换）；一处障碍可以是好几处实例（废墟部件），再加 12 座地标构件。
    expect(KITS.reduce((n, slot) => n + envRuleNodes(slot).length, 0)).toBe(KIT_ENTITIES);
    expect(read.envProps).toEqual({ kits: KITS, claimedObstacles: h.driver.state.map.obstacles.length, claimedDecor: 1107, instanceEntities: KIT_ENTITIES, instances: 1708, placeholderEntities: 32 - FREED_BLOCKS });

    // ── 材质。
    expect(base.materials).toBe(MATERIALS_BEFORE_ENV);
    expect(read.materials).toBe(MATERIALS_BEFORE_ENV + KIT_MATERIALS + FADE_MATERIALS);
    expect(new Set(FADE_RULES.map((rule) => rule.slot)).size).toBe(FADE_MATERIALS);
    expect(registry.baseMaterialCount).toBe(CHARACTER_MATERIALS + KIT_MATERIALS);
    expect([registry.vertexTintFallbacks, registry.vertexTintBlocked, registry.tintMaterialCount]).toEqual([0, [], 0]);
    const materialsWorst = read.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX;
    expect([materialsWorst, MATERIALS_WORST]).toEqual([58, 58]);
    expect(materialsWorst).toBeLessThanOrEqual(MATERIAL_BUDGET);

    // ── 带网格的实体，逐项对上。
    expect(others(read)).toBe(others(base) - LANDMARK_FREED);
    expect(read.meshEntities).toBe(base.meshEntities + KIT_ENTITIES - LANDMARK_FREED - FREED_BLOCKS);
    expect(entitiesWorstAt(base)).toBe(ENTITIES_WORST_BEFORE_ENV);
    expect([entitiesWorstAt(read), WORST_HERE]).toEqual([803, 803]);
    expect(WORST_ANY_MAP).toBe(808);
    expect(WORST_ANY_MAP).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);

    // ── 按清单全部交付时还会再来的材质：散件 9（自带 2 + 会发光的镶边 7 档，常驻）、遗物 2（docs/asset-list.md 第 7 节）——全到货时比上限多 1 个（2026-12-28 雾影的布占掉的；到货时再定是调上限还是省一个）。
    // 2026-12-23 以前这里还有断崖套件的 1 个：岩坎改成程序拼的（用公共材质），那个名额给了水面，断崖套件不再排队。
    // 上限里另外 25 个是四个职业各自会发光的镶边（4 × 6 档）和技能特效的总图 1，那本账在 class-dress-session.test.ts。
    expect(materialsWorst + 9 + 2).toBe(MATERIAL_BUDGET + 1 - 25);

    // ── 环境上限：28 个算在 44 里，还剩 16 个给关着的节点；782 + 44 + 28 = 854 ≤ 900。
    expect(ENV_ENTITY_CAP - KIT_ENTITIES).toBe(16);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBe(854);
    console.log(`[预算·真实现状：角色七个 + 环境四套] 开局：带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}（没有环境套件时 ${base.meshEntities}；最坏 ${entitiesWorstAt(read)}），材质 ${read.materials} / ${MATERIAL_BUDGET}（最坏 ${materialsWorst}）`);

    await restartTogether(plain, h);
    const again = h.read(), baseAgain = plain.read();
    expect([again.envProps.kits, again.envProps.instanceEntities, again.materials]).toEqual([KITS, KIT_ENTITIES, read.materials]);
    expect(others(again)).toBe(others(baseAgain) - LANDMARK_FREED);
    expect(again.meshEntities).toBe(baseAgain.meshEntities + KIT_ENTITIES - LANDMARK_FREED - (32 - again.envProps.placeholderEntities));
    expect(entitiesWorstAt(again)).toBeLessThanOrEqual(WORST_ANY_MAP);
  });

  it('最坏情况（实测）：7 档品质都有人穿着、首领烧着热度——材质 58 / 93；实体最坏还是开局那个数；重开后回到开局的数', async () => {
    const h = await installReal(KITS), registry = registryOf(h), start = h.read();
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    await h.frame(3);
    let peakMaterials = 0, peakEntities = 0, peakWorst = 0;
    for (let i = 0; i < (BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS + 2) * TICKS_PER_SECOND; i += 20) {
      await h.frame(19);
      wearMissingTiers(h);
      await h.frame(1);
      const read = h.read();
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakWorst = Math.max(peakWorst, entitiesWorstAt(read));
      expect([read.envProps.instanceEntities, read.envProps.placeholderEntities]).toEqual([KIT_ENTITIES, 32 - FREED_BLOCKS]);
    }
    expect(peakMaterials).toBe(MATERIALS_WORST);
    expect(peakWorst).toBe(WORST_HERE);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect([registry.vertexTintFallbacks, registry.vertexTintBlocked]).toEqual([0, []]);
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(20);
    expect([h.read().materials, registry.borrowedMaterialCount]).toEqual([start.materials, 0]);
  });

  it('战士模型建不出来（第 1 个 / 第 4 个实例出错，整个槽位失效）：占位木偶的 17 个材质都在，模型自带的 13 个还掉——材质 55、首领烧着热度时 56 / 93，不报超预算；重开一局不涨', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const nth of [1, 4]) {
      const h = await installReal(KITS, nth), registry = registryOf(h);
      // 等过一轮预算核对。
      await h.frame(6 * TICKS_PER_SECOND);
      expect([registry.status('character.hero'), registry.instancesOf('character.hero').length, h.read().envProps.kits], `第 ${nth} 个`).toEqual(['failed', 0, KITS]);
      // 战士的一样不剩：自带材质、染色网格、排着队的预建。剩下的自带材质 = 六种怪各 1 + 四套环境件 9。
      expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.tintedMeshCount, registry.tintPrebuildPending]).toEqual([6 + KIT_MATERIALS, 0, 0, 0]);
      expect(h.read().materials).toBe(HERO_FAILED_MATERIALS);
      // 首领换着代烧（热度材质最多 1 个）。
      h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
      let peak = 0;
      for (let i = 0; i < (BOSS_LOOK_SECONDS * 2 + 2) * TICKS_PER_SECOND; i += 20) {
        await h.frame(20);
        peak = Math.max(peak, h.read().materials);
      }
      expect(peak).toBe(HERO_FAILED_MATERIALS + BOSS_HEAT_MAX);
      expect(peak).toBeLessThanOrEqual(MATERIAL_BUDGET);
      h.send({ type: 'br-command', kind: 'restart' });
      await h.frame(20);
      expect(h.read().materials).toBe(HERO_FAILED_MATERIALS);
    }
    expect(warn.mock.calls.map((args) => String(args[0])).filter((line) => line.includes('[budget]') || line.includes('顶点色'))).toEqual([]);
    warn.mockRestore();
  });

  it('AI 接管 + 16 倍速打完一整局：不报错；材质不超过 58、实体最坏全程就是 803', async () => {
    const h = await installReal(KITS), registry = registryOf(h), start = h.read();
    h.send({ type: 'br-command', kind: 'autopilot', value: 1 });
    h.send({ type: 'br-command', kind: 'timescale', value: 16 });
    await h.frame(2);
    let peakEntities = 0, peakMaterials = 0, peakWorst = 0, samples = 0;
    for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 4) {
      await h.frame(4);
      const read = h.read();
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakWorst = Math.max(peakWorst, entitiesWorstAt(read));
      expect(read.materials).toBe(start.materials + registry.borrowedMaterialCount);
      samples += 1;
    }
    expect([h.read().phase, samples > 50]).toEqual(['finished', true]);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIALS_WORST);
    expect(peakWorst).toBe(WORST_HERE);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    console.log(`[预算·真实现状·一整局] 峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}（最坏 ${peakWorst}），材质 ${peakMaterials} / ${MATERIAL_BUDGET}；采样 ${samples} 次`);
  });
});

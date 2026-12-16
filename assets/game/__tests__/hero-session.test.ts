/**
 * 整机测试（真的根插件，没有渲染器）：战士（第 2 版：身体 + 队伍布 + 甲套装备）、棘妖和首领古龙都用上美术模型以后，
 * 两条硬预算（网格实体 ≤ 900、材质 ≤ 60）的实测数，以及战士模型在整机里的换装 / 染色 / “鼓一下”。
 *
 * 别的整机测试（royale-session.test.ts 等）里模型是加载不出来的（测试环境没有构建出来的资源包），量到的是“全部占位模型”的数；
 * 这里用内存加载器把 assets/models 下三个正式文件的字节直接读进来（不解贴图、不经过资源包），其余和正式运行走同一条路。
 * 证明不了的：真机上按资产编号从资源包加载、帧率、画面的样子。
 *
 * 材质这条预算：28 个公共材质 + 战士文件自带 4 个 + 8 个队伍色 + 棘妖 1 + 古龙 1 = 42 个是常驻的；
 * 另外两样是“按使用借”的，没人用了当场归还（model-registry.ts 的 acquireTint / acquireVariant）：
 *  - 品质染色：此刻有人穿着几档就留几档 × 2（金属 / 镶边）。理论上限仍是 7 档 × 2 = 14 个（两个人就能把 0～6 档同时穿齐），
 *    但只在“此刻”成立——以前是整局出现过的档全留着，打到后期必然 14 个；现在一整局 AI 对局实测峰值见下面的测试打印。
 *  - 首领的热度材质：场上只有一只首领，只留正在用的那一级，最多 1 个（以前建过的 4 级全留着）。
 * 所以理论最坏 = 42 + 14 + 1 = 57 / 60，余量 3（以前是 60 / 60）。下面“最坏情况”那个测试把这 57 个真的摆出来数了一遍。
 * 余量仍然很小：再接带材质的新模型（狼、兽人、散件、遗物）之前要先算账（见 docs/asset-list.md 第 7 节）；上限不能调大。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle } from '@forgeax/engine/ecs';
import { MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { LOOT_HUMAN_DECISION_GUARD_SECONDS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { POWER_POP_SECONDS } from '../actor-view.ts';
import type { ModelInstance } from '../model-instance.ts';
import { acquireModelRegistry, setModelRegistryOverride, type ModelRegistry } from '../model-registry.ts';
import { MONSTER_TIER_SLOTS, resolveSlot } from '../model-slots.ts';
import { BOSS_LOOK_LEVELS } from '../monster-view.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS } from '../showcase.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { placeLoot, quiet, wear } from './loot-fixtures.ts';
import { disposeHarnesses, hudEvents, install, type Harness } from './royale-harness.ts';

const HERO = 'characters/hero_warrior.glb';
const THORNLING = 'monsters/thornling.glb';
const DRAGON = 'monsters/ember_dragon.glb';
const GEAR_NODES = ['weapon_a', 'helmet_a', 'armor_a', 'boots_a'];
/** 每个战士模型有几个带网格的节点（身体、队伍布、4 件装备；藏着的装备也算）。 */
const HERO_MESH_NODES = 6;
/** 战士文件自带的材质数（body / team_cloth / gear_metal / gear_trim）。 */
const HERO_MATERIALS = 4;
/** 品质染色同一刻最多留多少个：身上的装备只会用第 0～6 档的颜色（烬冠档是在 1～6 档之间轮换），每档金属 + 镶边各一个。 */
const RARITY_TINTS_MAX = 7 * 2;
/** 首领的热度材质同一刻最多留多少个：只有一只首领、模型只有 1 个材质，只留正在用的那一级。 */
const BOSS_HEAT_MAX = 1;
const DRAGON_MATERIAL = Object.keys(resolveSlot('monster.ember_dragon', MODEL_MANIFEST, IMPORTED_MODELS)!.materials)[0]!;
/** 此刻账本上留着哪几档品质染色（只查不建）。 */
const liveRarityTiers = (registry: ModelRegistry): number[] => [0, 1, 2, 3, 4, 5, 6, 7].filter((k) => registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', k) !== null);
/** 此刻账本上留着首领的哪几级热度材质。 */
const liveHeatLevels = (registry: ModelRegistry): number[] => {
  const levels: number[] = [];
  for (let level = 1; level < BOSS_LOOK_LEVELS; level += 1) if (registry.peekVariant('monster.ember_dragon', DRAGON_MATERIAL, `boss-heat-${level}`) !== null) levels.push(level);
  return levels;
};
const bytes = (file: string): Uint8Array => new Uint8Array(readFileSync(`assets/models/${file}`));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  setModelRegistryOverride(null);
  disposeHarnesses();
});

/** 装一局，战士、棘妖和古龙的模型用内存加载器读进来；等到 8 个战士都换成模型为止。 */
async function installWithModels(): Promise<Harness> {
  const files = { [HERO]: bytes(HERO), [THORNLING]: bytes(THORNLING), [DRAGON]: bytes(DRAGON) };
  setModelRegistryOverride({ source: (assets) => createGlbMemorySource(assets, files) });
  // 真机上引擎自带场景 / 动画插件；测试夹具的空 World 没有，带骨骼和动画的模型建不出来，所以这里先装上。
  const base = assetWorld();
  await createWorldContext(base.world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const h = install({ base });
  for (let i = 0; i < 400 && h.read().modelInstances < 8; i += 1) {
    await h.frame(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  return h;
}

/** 根插件用的那个模型登记处（同一个资产注册表只有一个，这里再借一次；测试结束时还掉）。 */
function registryOf(h: Harness): ModelRegistry {
  const lease = acquireModelRegistry(h.world, h.assets);
  cleanups.push(() => lease.release());
  return lease.registry;
}

/** 某个战士的模型实例：按“队伍布上染的是谁的队伍色”认人。 */
function heroInstance(h: Harness, registry: ModelRegistry, fighterId: number): ModelInstance {
  const cloth = registry.tint('character.hero', 'team_cloth', 'team', fighterId);
  const found = registry.instancesOf('character.hero').filter((instance) => [...h.world.get(instance.nodes.get('team')!, MeshRenderer).unwrap().materials][0] === cloth);
  if (found.length !== 1) throw new Error(`${fighterId} 号战士的模型找到了 ${found.length} 个`);
  return found[0]!;
}

const hidden = (h: Harness, entity: EntityHandle) => h.world.get(entity, Visibility).unwrap().state === VisibilityStateValue.hidden;
const materialsOf = (h: Harness, entity: EntityHandle) => [...h.world.get(entity, MeshRenderer).unwrap().materials] as number[];
const scaleOf = (h: Harness, entity: EntityHandle) => [...h.world.get(entity, Transform).unwrap().scale][0]!;
/**
 * 此刻战士模型上“真挂着”的是哪几档品质色：只看显示着的装备节点，拿节点上的 [金属, 镶边] 两个材质去对账本上每一档的那一对。
 * 这是从画面这头数的，不经过借还的账本——用来核对“账本上留着的档 = 真有人穿着的档”（没人穿了还留着 = 没回收）。
 * 节点显示着、挂的却不是任何一档的材质（比如已经归还的句柄），算 -1，核对时会对不上。
 */
function mountedRarityTiers(h: Harness, registry: ModelRegistry): number[] {
  const pairs = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', k), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', k)]);
  const tiers = new Set<number>();
  for (const instance of registry.instancesOf('character.hero')) {
    for (const name of GEAR_NODES) {
      const node = instance.nodes.get(name)!;
      if (hidden(h, node)) continue;
      const [metal, trim] = materialsOf(h, node);
      tiers.add(pairs.findIndex((pair) => pair[0] !== null && pair[0] === metal && pair[1] === trim));
    }
  }
  return [...tiers].sort((x, y) => x - y);
}
const GUARD_FRAMES = Math.round(LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND) + 2;

describe('预算：战士、棘妖和首领古龙用美术模型时', () => {
  it('开局：两条预算都不超；比全部占位模型时少 64 个网格实体、少 10 个材质（镜头附近的怪物模型另算）；最坏情况算下来实体 757 / 900、材质 57 / 60', async () => {
    // 先量一遍“全部占位模型”的数（模型加载不出来）。
    const plain = install();
    await plain.frame(5);
    const base = plain.read();
    expect(base.modelInstances).toBe(0);

    const h = await installWithModels();
    await h.frame(5);
    const read = h.read();
    // 8 个战士都是模型；镜头附近的棘妖也换成了模型（开局不一定有，所以单独数）。首领在地图中心，开局不在镜头里，它的模型还没摆出来。
    expect(read.modelInstances).toBeGreaterThanOrEqual(8);
    const monsterModels = read.modelInstances - 8;
    // 网格实体：占位木偶的 8 × 14 个部件删掉了（软阴影留着），换成 8 × 6 个模型实体（身体、队伍布、4 件装备——没穿的装备只是藏着，照样占名额）；
    // 每只怪物模型（棘妖、古龙）都是 1 个实体。
    expect(read.meshEntities).toBe(base.meshEntities - 8 * 14 + 8 * HERO_MESH_NODES + monsterModels);
    // 材质：52 个公共材质里只给占位战士用的 24 个还掉了；战士模型自带 4 个 + 8 个人各一个队伍色（玩家自己也染）；棘妖模型自带 1 个；古龙模型自带 1 个。
    // 开局谁都没有装备，品质染色一个都还没建（穿到了才建）。
    expect(read.materials).toBe(base.materials - 24 + HERO_MATERIALS + 8 + 1 + 1);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 材质的最坏情况：同一刻 0～6 档品质的装备都有人穿着（7 档 × 2 = 14 个染色；没人穿的档会归还，所以只算“此刻”）
    // + 首领正烧着某一级热度（只留正在用的那一级，1 个；以前是建过的 4 级全留着）。
    // 42 + 14 + 1 = 57，余量 3；下面“最坏情况”那个测试把它们真的摆出来数了一遍，数字一样。
    const materialsWorst = read.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX;
    expect(materialsWorst).toBe(57);
    expect(materialsWorst).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 实体的最坏情况：六种怪的模型池全部摆满（40 + 24 + 12 + 8 + 8 + 1 = 93 个实例，按每个 1 个网格实体算——棘妖和古龙是这样；别的怪到货后要再量）。
    const reserve = MONSTER_TIER_SLOTS.reduce((sum, id) => sum + (MODEL_MANIFEST.slots[id].maxInstances ?? 64), 0);
    const entitiesWorst = read.meshEntities - monsterModels + reserve;
    expect(entitiesWorst).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    console.log(
      `[预算·战士第 2 版 / 棘妖 / 古龙用美术模型] 开局：带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}（全部占位时 ${base.meshEntities}；模型实例 ${read.modelInstances} 个，其中怪物 ${monsterModels} 只；` +
        `怪物模型池全满时 ${entitiesWorst}），材质 ${read.materials} / ${MATERIAL_BUDGET}（全部占位时 ${base.materials}；同一刻 7 档品质染色都有人穿、首领烧着一级热度时 ${materialsWorst}，余量 ${MATERIAL_BUDGET - materialsWorst}）`,
    );
  });

  it('AI 接管 + 16 倍速打完一整局（有人倒地、有人换装、重开）：不报错，两条预算全程不超', async () => {
    const h = await installWithModels();
    const registry = registryOf(h);
    await h.frame(5);
    const start = h.read();
    // 开局：谁都没装备、首领没摆出来——借着的材质是 0。
    expect(registry.borrowedMaterialCount).toBe(0);
    h.send({ type: 'br-command', kind: 'autopilot', value: 1 });
    h.send({ type: 'br-command', kind: 'timescale', value: 16 });
    await h.frame(2);
    let peakEntities = 0, peakMaterials = 0, peakInstances = 0, peakGearShown = 0, peakRarityTints = 0, peakBossHeat = 0, samples = 0, sumRarityTints = 0, recycledSamples = 0;
    // 整局里出现过哪几档品质染色 / 哪几级首领热度（以前“建了就留着”，这些全都会留到终局：用来算以前会是多少）。
    const everTiers = new Set<number>(), everHeat = new Set<number>();
    // 每 4 帧采一次样（16 倍速下约 1 秒规则时间）：烬冠档 0.67 秒轮一次，采得稀了会漏掉峰值。
    for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 4) {
      await h.frame(4);
      const read = h.read();
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakInstances = Math.max(peakInstances, read.modelInstances);
      const tiers = liveRarityTiers(registry), heat = liveHeatLevels(registry);
      for (const tier of tiers) everTiers.add(tier);
      for (const level of heat) everHeat.add(level);
      // 账对得上：借着的 = 2 × 此刻留着的档数 + 首领热度；首领热度最多 1 个；总数 = 开局 + 借着的。
      expect(registry.variantMaterialCount).toBe(heat.length);
      expect(heat.length).toBeLessThanOrEqual(BOSS_HEAT_MAX);
      expect(registry.borrowedMaterialCount).toBe(2 * tiers.length + heat.length);
      expect(registry.tintMaterialCount).toBe(8 + registry.borrowedMaterialCount);
      expect(read.materials).toBe(start.materials + registry.borrowedMaterialCount);
      // 真的回收了：账本上留着的档，正好就是此刻战士模型上挂着的那几档——没人穿的一档都不多留。
      //（上面几条只是账本自己对自己；这一条是拿画面上的节点去对账本，回收要是偷懒“攒着不还”，这里就对不上。）
      const mounted = mountedRarityTiers(h, registry);
      expect(tiers).toEqual(mounted);
      if (2 * tiers.length < 2 * everTiers.size) recycledSamples += 1;
      peakRarityTints = Math.max(peakRarityTints, 2 * tiers.length);
      peakBossHeat = Math.max(peakBossHeat, heat.length);
      sumRarityTints += 2 * tiers.length;
      samples += 1;
      if (i % 60 !== 0) continue;
      // 这一刻 8 个战士模型上一共显示着几件装备（AI 捡到装备穿上了，模型上就该显示出来）。
      let shown = 0;
      for (const instance of registry.instancesOf('character.hero')) {
        if (!instance.isShown) continue;
        for (const name of GEAR_NODES) if (!hidden(h, instance.nodes.get(name)!)) shown += 1;
      }
      peakGearShown = Math.max(peakGearShown, shown);
    }
    const end = h.read();
    expect(end.phase).toBe('finished');
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 战士的 8 个模型实例整场都在（死了只是藏起来）；其余是棘妖的模型池和首领的那 1 个。
    expect(peakInstances).toBeGreaterThanOrEqual(8);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    // 打了一整局，肯定有人穿上过装备：模型上真的显示出来了，品质染色也建了（至少一档：金属 + 镶边）。
    expect(peakGearShown).toBeGreaterThan(4);
    expect(peakRarityTints).toBeGreaterThanOrEqual(2);
    expect(peakRarityTints).toBeLessThanOrEqual(RARITY_TINTS_MAX);
    expect(peakMaterials).toBeLessThanOrEqual(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    // 以前（建了就留着）终局时会是多少：开局 + 整局出现过的每一档 × 2 + 出现过的每一级热度。现在的峰值不会比它高。
    const oldEnd = start.materials + 2 * everTiers.size + everHeat.size;
    expect(peakMaterials).toBeLessThanOrEqual(oldEnd);
    // 整局里确实有过“出现过的档比此刻留着的多”的时候（有人换下 / 倒地消失后那一档归还了）：不然这一局根本没考到回收。
    expect(recycledSamples).toBeGreaterThan(0);
    // 终局这一刻：留着的品质染色就是还活着 / 还躺着的人身上那几档。
    const endTiers = liveRarityTiers(registry);
    expect(endTiers).toEqual(mountedRarityTiers(h, registry));
    expect(end.materials).toBe(start.materials + 2 * endTiers.length + liveHeatLevels(registry).length);
    console.log(
      `[预算·战士第 2 版 / 棘妖 / 古龙用美术模型] 一整局的峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}，材质 ${peakMaterials} / ${MATERIAL_BUDGET}（开局 ${start.materials}，余量 ${MATERIAL_BUDGET - peakMaterials}），模型实例 ${peakInstances} 个；` +
        `同一刻最多有 ${peakGearShown} 件装备显示在战士模型上；品质染色峰值 ${peakRarityTints} 个、平均 ${(sumRarityTints / Math.max(1, samples)).toFixed(1)} 个（采样 ${samples} 次），首领热度峰值 ${peakBossHeat} 个；` +
        `终局时材质 ${end.materials}（留着第 ${endTiers.join('、') || '—'} 档）。整局出现过第 ${[...everTiers].sort().join('、')} 档品质色、第 ${[...everHeat].sort().join('、') || '—'} 级热度——不回收的话终局会是 ${oldEnd} 个`,
    );
    // 重开一局：模型继续用，数字回到开局的水平（上一局借的品质染色和首领热度全部归还，一个不留）。
    h.send({ type: 'br-command', kind: 'timescale', value: 1 });
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(10);
    const again = h.read();
    expect(again.phase).toBe('running');
    expect(again.alive).toBe(8);
    expect(again.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(again.materials).toBe(start.materials);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount, registry.variantMaterialCount]).toEqual([8, 0, 0]);
    expect(liveRarityTiers(registry)).toEqual([]);
    // 新的一局谁都没有装备：8 个模型都显示着，装备节点全部藏回去了。
    for (const instance of registry.instancesOf('character.hero')) {
      expect(instance.isShown).toBe(true);
      for (const name of GEAR_NODES) expect(hidden(h, instance.nodes.get(name)!)).toBe(true);
    }
  }, 180_000);

  it('展台 showcase=4（龙眠王座）：首领 6 代轮一遍、展台上的人穿着霜银 / 辉金 / 星陨 / 烬冠——两条预算全程不超', async () => {
    const h = await installWithModels();
    const registry = registryOf(h);
    await h.frame(5);
    const before = h.read();
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    await h.frame(3);
    let peakEntities = 0, peakMaterials = 0, peakInstances = 0, peakTiers = 0, minTiers = 99;
    const generations = new Set<number>();
    const everTiers = new Set<number>(), everHeat = new Set<number>();
    // 首领每 4 秒换一代的样子，6 代一共 24 秒；多跑 2 秒保证每一代都画到了。
    const frames = (BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS + 2) * TICKS_PER_SECOND;
    for (let i = 0; i < frames; i += 20) {
      await h.frame(20);
      const read = h.read();
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakInstances = Math.max(peakInstances, read.modelInstances);
      const tiers = liveRarityTiers(registry), heat = liveHeatLevels(registry);
      for (const tier of tiers) everTiers.add(tier);
      for (const level of heat) everHeat.add(level);
      peakTiers = Math.max(peakTiers, tiers.length);
      minTiers = Math.min(minTiers, tiers.length);
      // 首领的热度材质任何一刻最多 1 个；总数 = 开局 + 此刻留着的品质染色 + 热度。
      expect(heat.length).toBeLessThanOrEqual(BOSS_HEAT_MAX);
      expect(read.materials).toBe(before.materials + 2 * tiers.length + heat.length);
      // 首领是由美术模型画的（read.boss.drawn 说的是占位身体，这时是 false）：看它的模型实例是不是显示着。
      const dragon = registry.instancesOf('monster.ember_dragon');
      if (read.boss.alive && dragon.length === 1 && dragon[0]!.isShown) generations.add(read.boss.generation);
    }
    expect([...generations].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 首领的模型摆出来了，4 级热度都烧到过（一级一级换，不是同时留着）；
    // 展台上 0～3 号战士穿着第 6 / 7 / 4 / 1 档，烬冠那一身同一刻用 1～6 档里连着的 4 种颜色再整体轮换，所以 1～6 档都轮到过，
    // 但同一刻留着的只有“6、4、1 这三档 ∪ 烬冠此刻的 4 档”= 4～6 档（8～12 个），不再是 12 个全留着。
    expect(peakInstances).toBeGreaterThanOrEqual(8 + 1);
    //（展台上其余的人是照常在打的 AI，可能自己捡到一件粗铁，所以第 0 档也可能出现：上限按 7 档算。）
    expect([...everTiers].sort()).toEqual(expect.arrayContaining([1, 2, 3, 4, 5, 6]));
    expect([...everHeat].sort()).toEqual([1, 2, 3, 4]);
    expect(minTiers).toBeGreaterThanOrEqual(4);
    expect(peakTiers).toBeLessThanOrEqual(7);
    expect(peakMaterials).toBeGreaterThanOrEqual(before.materials + 2 * 4 + BOSS_HEAT_MAX);
    expect(peakMaterials).toBeLessThanOrEqual(before.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    // 展台上的战士：0 号（星陨）、1 号（烬冠）、2 号（辉金）、3 号（翠铜）四件都显示，4 号什么都没穿。
    for (const id of [0, 1, 2, 3, 4]) {
      const instance = heroInstance(h, registry, id);
      expect(instance.isShown).toBe(true);
      for (const name of GEAR_NODES) expect(hidden(h, instance.nodes.get(name)!)).toBe(id === 4);
    }
    console.log(
      `[预算·展台 showcase=4，首领 6 代轮一遍] 峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}，材质 ${peakMaterials} / ${MATERIAL_BUDGET}，模型实例 ${peakInstances} 个（开局 ${before.meshEntities} / ${before.materials}）；` +
        `同一刻留着的品质染色 ${2 * minTiers}～${2 * peakTiers} 个、首领热度最多 ${BOSS_HEAT_MAX} 个（不回收的话是 12 + ${BOSS_LOOK_LEVELS - 1} 个全留着）`,
    );
  }, 180_000);

  it('最坏情况（实测）：同一刻 7 档品质的装备都有人穿着、首领烧着热度——材质 57 / 60，余量 3；脱掉 / 首领换回原样后回落', async () => {
    const h = await installWithModels();
    const registry = registryOf(h);
    await h.frame(5);
    const start = h.read();
    // 借展台把首领的 6 代轮一遍（4 级热度挨个烧一遍），同时让 5～7 号战士穿上展台上没有的那几档（第 0、2、3、5 档）：
    // 这样 0～6 档每一档都一直有人穿着，是品质染色“同一刻”的最坏情况。
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    await h.frame(3);
    const state = h.driver.state;
    // 5～7 号是照常在打的 AI，会自己换装 / 倒地，所以每次采样前把这几件重新穿一遍（穿在还活着的人身上）。
    const dress = () => {
      const alive = state.fighters.filter((f) => f.id >= 4 && f.alive);
      expect(alive.length).toBeGreaterThan(0);
      const pick = (i: number) => alive[i % alive.length]!;
      wear(state, pick(0), 'weapon', 0);
      wear(state, pick(0), 'helmet', 2);
      wear(state, pick(1), 'armor', 3);
      wear(state, pick(2), 'boots', 5);
    };
    let peakMaterials = 0, peakEntities = 0, peakTints = 0;
    const everHeat = new Set<number>();
    const frames = (BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS + 2) * TICKS_PER_SECOND;
    for (let i = 0; i < frames; i += 20) {
      await h.frame(19);
      dress();
      await h.frame(1);
      peakMaterials = Math.max(peakMaterials, h.read().materials);
      peakEntities = Math.max(peakEntities, h.read().meshEntities);
      peakTints = Math.max(peakTints, registry.tintMaterialCount);
      const heat = liveHeatLevels(registry);
      for (const level of heat) everHeat.add(level);
      // 0～6 档一直都有人穿着：14 个品质染色一个不少；首领的热度任何一刻最多 1 个。
      expect(liveRarityTiers(registry)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(registry.variantMaterialCount).toBe(heat.length);
      expect(heat.length).toBeLessThanOrEqual(BOSS_HEAT_MAX);
    }
    // 4 级热度都烧到过，但从来没有同时留着两级。
    expect([...everHeat].sort()).toEqual([1, 2, 3, 4]);
    // 染色材质的峰值：8 个队伍色 + 14 个品质染色 + 1 个首领热度 = 23，一个不多（以前是 26）。
    expect(peakTints).toBe(8 + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    // 文件自带的：战士 4 + 棘妖 1 + 古龙 1。
    expect(registry.baseMaterialCount).toBe(HERO_MATERIALS + 1 + 1);
    expect(peakMaterials).toBe(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBe(57);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    // 再穿什么都不会更多：烬冠档只在第 1～6 档的颜色之间轮换，没有“第 7 档”的染色。
    for (const slot of ['weapon', 'helmet', 'armor', 'boots'] as const) wear(state, state.fighters[6]!, slot, 7);
    for (let i = 0; i < 5 * TICKS_PER_SECOND; i += 10) {
      await h.frame(10);
      expect(h.read().materials).toBeLessThanOrEqual(peakMaterials);
      expect(liveRarityTiers(registry).length).toBeLessThanOrEqual(7);
    }
    console.log(`[预算·最坏情况实测] 材质 ${peakMaterials} / ${MATERIAL_BUDGET}（公共 ${start.materials - registry.baseMaterialCount - 8} + 模型自带 ${registry.baseMaterialCount} + 队伍色 8 + 品质染色 ${RARITY_TINTS_MAX} + 首领热度 ${BOSS_HEAT_MAX}），余量 ${MATERIAL_BUDGET - peakMaterials}；这时带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}`);
    // 全场脱光：14 个品质染色全部归还，只剩首领此刻那一级热度（如果它正烧着）。
    for (const f of state.fighters) f.gear = [null, null, null, null];
    await h.frame(3);
    expect(liveRarityTiers(registry)).toEqual([]);
    expect(h.read().materials).toBe(start.materials + liveHeatLevels(registry).length);
    // 重开一局：首领的模型收回，热度材质也归还——回到开局的数。
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(10);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8, 0]);
    expect(h.read().materials).toBe(start.materials);
  }, 180_000);
});

describe('整机：战士模型的换装、染色和“鼓一下”', () => {
  it('真实的拾取流程（F 开窗、1 替换）：剑、头盔、铠甲、靴子一件件穿上，模型上对应的节点显示出来并染成那一档；换一把更好的剑就换颜色；每次变强整个人鼓一下；重开后全部脱掉', async () => {
    const h = await installWithModels();
    const registry = registryOf(h);
    await h.frame(2);
    const self = quiet(h.driver.state);
    await h.frame(2);
    const state = h.driver.state;
    const model = heroInstance(h, registry, 0);
    const node = (name: string) => model.nodes.get(name)!;
    // 只查不建（peekTint）：这一档此刻没人穿就是 [null, null]。
    const tints = (rarity: number) => [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    // 开局：身体和队伍布显示着，4 件装备都藏着；队伍布染的是 0 号（玩家自己）的队伍色。
    expect(model.isShown).toBe(true);
    expect(hidden(h, node('body'))).toBe(false);
    expect(hidden(h, node('team'))).toBe(false);
    for (const name of GEAR_NODES) expect(hidden(h, node(name))).toBe(true);
    expect(scaleOf(h, model.root)).toBe(1);
    const materialsAtStart = h.read().materials;

    /** 在手边放一件，按 F 开窗，等防误触时间过去，按 1 替换。返回替换后那一帧模型根实体的放大倍数。 */
    const pickUp = async (slot: 'weapon' | 'helmet' | 'armor' | 'boots', rarity: number): Promise<number> => {
      placeLoot(state, self.x + 0.8, self.z, slot, rarity);
      await h.frame(4);
      h.keyboard.pressed.add('KeyF');
      await h.frame(1);
      expect(h.read().self.looting).not.toBeNull();
      await h.frame(GUARD_FRAMES);
      h.keyboard.pressed.add('Digit1');
      await h.frame(1);
      // 手边只有这一件：替换完窗口随即关掉，所以“替换”是倒数第二条播报。
      expect(hudEvents(h).filter((e) => e.kind === 'loot-replace').at(-1)).toMatchObject({ slot, rarity });
      expect(h.read().self.gear[['weapon', 'helmet', 'armor', 'boots'].indexOf(slot)]).toBe(rarity);
      // 再走几帧（“鼓一下”正在半途）。
      await h.frame(6);
      const scale = scaleOf(h, model.root);
      // 等窗口关掉、鼓完。
      await h.frame(Math.ceil(POWER_POP_SECONDS * 60) + 10);
      return scale;
    };

    const plan: [slot: 'weapon' | 'helmet' | 'armor' | 'boots', rarity: number][] = [['weapon', 1], ['helmet', 3], ['armor', 0], ['boots', 6]];
    const pops: number[] = [];
    for (let i = 0; i < plan.length; i += 1) {
      pops.push(await pickUp(plan[i]![0], plan[i]![1]));
      // 穿到第 i 件：前 i + 1 个节点显示，后面的还藏着；每件是它自己那一档的颜色（品质 3、6 也显示甲套的造型）。
      GEAR_NODES.forEach((name, k) => {
        expect(hidden(h, node(name))).toBe(k > i);
        if (k <= i) expect(materialsOf(h, node(name))).toEqual(tints(plan[k]![1]));
        if (k <= i) expect(tints(plan[k]![1])).not.toContain(null);
      });
      expect(scaleOf(h, model.root)).toBe(1);
    }
    expect(h.read().self.gear).toEqual([1, 3, 0, 6]);
    // 每次都变强了：模型整个人放大过（峰值 1.12 倍，这里量的是半途）。
    for (const pop of pops) {
      expect(pop).toBeGreaterThan(1.03);
      expect(pop).toBeLessThanOrEqual(1.12 + 1e-6);
    }
    // 用到了 4 档品质：多建了 4 ×（金属 + 镶边）= 8 个染色材质。
    expect(h.read().materials).toBe(materialsAtStart + 8);
    // 换一把更好的剑（翠铜 → 龙血）：还是 weapon_a 这个节点，颜色换成第 5 档；别的三件不变。
    expect(await pickUp('weapon', 5)).toBeGreaterThan(1.03);
    expect(h.read().self.gear).toEqual([5, 3, 0, 6]);
    expect(hidden(h, node('weapon_a'))).toBe(false);
    expect(materialsOf(h, node('weapon_a'))).toEqual(tints(5));
    expect(materialsOf(h, node('helmet_a'))).toEqual(tints(3));
    expect(materialsOf(h, node('armor_a'))).toEqual(tints(0));
    expect(materialsOf(h, node('boots_a'))).toEqual(tints(6));
    for (const rarity of [5, 3, 0, 6]) expect(tints(rarity)).not.toContain(null);
    // 换下来的第 1 档没人穿了，当场归还：还是 4 档 × 2 = 8 个（以前会涨到 10 个）。
    expect(tints(1)).toEqual([null, null]);
    expect(h.read().materials).toBe(materialsAtStart + 8);
    // 别的战士没捡到东西：身上什么都不显示，也没有跟着鼓。
    const other = heroInstance(h, registry, 3);
    for (const name of GEAR_NODES) expect(hidden(h, other.nodes.get(name)!)).toBe(true);
    expect(scaleOf(h, other.root)).toBe(1);
    expect(model.issues).toEqual([]);
    // 预算没破。
    expect(h.read().meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(h.read().materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 重开一局（玩家还活着，用命令重开）：装备全部脱掉，队伍布还是自己的颜色；借过的品质染色全部归还，材质数回到开局。
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(5);
    expect(h.read().self.gear).toEqual([-1, -1, -1, -1]);
    const again = heroInstance(h, registry, 0);
    expect(again).toBe(model);
    expect(again.isShown).toBe(true);
    for (const name of GEAR_NODES) expect(hidden(h, again.nodes.get(name)!)).toBe(true);
    expect(h.read().materials).toBe(materialsAtStart);
    expect(registry.borrowedMaterialCount).toBe(0);
  }, 60_000);
});

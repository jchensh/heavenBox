/**
 * 整机测试（真的根插件，没有渲染器）：战士（第 5 版；这里的人都没有职业，露着的是身体 + 裙片 + 盾 + 甲套装备）和六种怪都用上美术模型以后，
 * 两条硬预算（网格实体 ≤ 900、材质 ≤ 93）的实测数，以及战士模型在整机里的换装 / 染色 / “鼓一下”。
 *
 * 别的整机测试（royale-session.test.ts 等）里模型是加载不出来的（测试环境没有构建出来的资源包），量到的是“全部占位模型”的数；
 * 这里用内存加载器把 assets/models 下七个正式文件的字节直接读进来（不解贴图、不经过资源包），其余和正式运行走同一条路。
 * 证明不了的：真机上按资产编号从资源包加载、帧率、画面的样子。
 *
 * 这里量的是“环境套件之前”的账（env-rules.ts 的 ENTITIES_WORST_BEFORE_ENV = 782 就是这里钉的）：2026-12-22 起古林、原野、废堡、王座四套正式环境套件已经入库，
 * 所以这里装机时明确用一份拿掉了正式环境套件的索引（importedWithoutEnvKits），五个环境槽位全是占位——不靠“测试里没给它字节、碰巧加载不出来”。
 * 四套都接着的真实现状（材质开局 51、最坏 58；实体在这里的数上加 28 个实例实体、减去不用再建的占位）在 all-kits-session.test.ts；只接古林的那本账在 forest-session.test.ts。
 *
 * 材质这条预算：18 个公共材质 + 水面 1 个 + 战士文件自带 13 个 + 六种怪各 1 个 = 38 个是常驻的
 *（队伍色、装备金属色、第 0 档的镶边色不再是材质：写在网格副本的顶点色里，见 model-vertex-tint.ts；品质光 8 个材质并成了 1 个，见 beam-tint.ts）；
 * 另外两样是“按使用借”的，没人用了当场归还（model-registry.ts 的 acquireTint / acquireVariant）：
 *  - 镶边染色：只有会发光的镶边（第 1 档以上）还要另建材质，此刻有人穿着几档（第 1～6 档；烬冠是在这几档之间轮换）就留几个，上限 6 个。
 *  - 首领的热度材质：场上只有一只首领，只留正在用的那一级，最多 1 个。
 * 所以理论最坏 = 38 + 6 + 1 = 45 / 93。下面“最坏情况”那个测试把这 45 个真的摆出来数了一遍。
 * （2026-12-28 战士第 5 版以前是 37 / 44：雾影的斗篷换成带细褶的贴图，多 1 个材质 team_cloth_mist；实体没变，飘带的骨骼不带网格。）
 * （2026-12-25 战士第 4 版以前是 29 / 36、774：文件多了四个职业的 8 个材质；盾从队伍布里拆成单独的节点，每人多 1 个实体。有职业的人的账在 class-dress-session.test.ts。）
 * （2026-12-22 狼、兽人、龙裔、禁卫到货：每个文件正好 1 个材质，24 / 31 → 28 / 35；网格实体按“每只 1 个”早就留着名额，只因为把兽人 / 龙裔 / 禁卫的上限从 12 / 8 / 8 提到 20 / 10 / 10 多了 12 个，757 → 769。）
 * 余量给环境套件（自带 9 + 淡化 4 → 58，all-kits-session.test.ts 实测）、四个职业会发光的镶边（24）和还没到货的模型：
 * 散件 9（自带 2 + 会发光的镶边 7 档，常驻）、遗物 2（docs/asset-list.md 第 7 节的规格），再加职业技能的特效总图 1，全到货时是 94——比上限多 1 个（制作人允许美术资产突破上限，散件和遗物到货时再定是调上限还是省一个）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { LOOT_HUMAN_DECISION_GUARD_SECONDS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { POWER_POP_SECONDS } from '../actor-view.ts';
import { ENTITIES_WORST_BEFORE_ENV } from '../env-rules.ts';
import type { ModelInstance } from '../model-instance.ts';
import { acquireModelRegistry, setModelRegistryOverride, type ModelRegistry } from '../model-registry.ts';
import { MONSTER_TIER_SLOTS, resolveSlot } from '../model-slots.ts';
import { BOSS_LOOK_LEVELS } from '../monster-view.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS } from '../showcase.ts';
import { assetWorld } from './asset-world.ts';
import { importedWithoutEnvKits } from './env-probe-tools.ts';
import { expectGearLook, gearTierOf } from './gear-look.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { placeLoot, quiet, wear } from './loot-fixtures.ts';
import { disposeHarnesses, hudEvents, install, type Harness } from './royale-harness.ts';
import { SELF_LOOK, standsOut } from '../self-look.ts';

const HERO = 'characters/hero_warrior.glb';
/** 六种怪的文件（2026-12-22 起全部到货）。 */
const MONSTERS = MONSTER_TIER_SLOTS.map((id) => MODEL_MANIFEST.slots[id].file);
/** 六种怪的文件自带的材质：每种正好 1 个。 */
const MONSTER_MATERIALS = 6;
const GEAR_NODES = ['weapon_a', 'helmet_a', 'armor_a', 'boots_a'];
/** 没有职业的战士有几个带网格的节点（身体、裙片、盾、4 件装备；藏着的装备也算，四个职业的 16 个收起来了不算）。 */
const HERO_MESH_NODES = 7;
/** 战士文件自带的材质数（body / team_cloth / gear_metal / gear_trim，四个职业各自的 gear_metal_ / gear_trim_，和雾影斗篷的 team_cloth_mist）。 */
const HERO_MATERIALS = 13;
/**
 * 镶边染色同一刻最多留多少个：身上的装备只会用第 0～6 档的颜色（烬冠档是在 1～6 档之间轮换），
 * 其中只有会发光的镶边（第 1～6 档）要另建材质，每档 1 个；金属色和第 0 档的镶边色在网格的顶点色里，不占材质。
 */
const RARITY_TINTS_MAX = 6;
/** 染色网格一共多少份：8 份裙片 + 8 份盾 + 4 件装备 × 7 档（第 0～6 档），再加主角提亮的那一套（身体、他的裙片和盾、4 件 × 7 档，见 self-look.ts）。根插件在战士槽位就绪后分帧预建。 */
const TINTED_MESHES = 8 * 2 + 4 * 7 + (1 + 2 + 4 * 7);
/** 首领的热度材质同一刻最多留多少个：只有一只首领、模型只有 1 个材质，只留正在用的那一级。 */
const BOSS_HEAT_MAX = 1;
const DRAGON_MATERIAL = Object.keys(resolveSlot('monster.ember_dragon', MODEL_MANIFEST, IMPORTED_MODELS)!.materials)[0]!;
/** 此刻账本上留着哪几档镶边染色（只查不建）。金属色不建材质：账本上一档都不该有（有的话这里会把它算成第 100 + k 档，下面的核对就对不上）。 */
const liveRarityTiers = (registry: ModelRegistry): number[] => [
  ...[0, 1, 2, 3, 4, 5, 6, 7].filter((k) => registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', k) !== null),
  ...[0, 1, 2, 3, 4, 5, 6, 7].filter((k) => registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', k) !== null).map((k) => 100 + k),
];
/** 此刻账本上留着首领的哪几级热度材质。 */
const liveHeatLevels = (registry: ModelRegistry): number[] => {
  const levels: number[] = [];
  for (let level = 1; level < BOSS_LOOK_LEVELS; level += 1) if (registry.peekVariant('monster.ember_dragon', DRAGON_MATERIAL, `boss-heat-${level}`) !== null) levels.push(level);
  return levels;
};
const bytes = (file: string): Uint8Array => new Uint8Array(readFileSync(`assets/models/${file}`));
/** 六种怪的模型池全部摆满是多少个实例（40 + 24 + 20 + 10 + 10 + 1 = 105；每个正好 1 个网格实体：六个文件都量过，见 new-monsters.test.ts 和 ember-dragon.test.ts）。 */
const MONSTER_MODEL_RESERVE = MONSTER_TIER_SLOTS.reduce((sum, id) => sum + (MODEL_MANIFEST.slots[id].maxInstances ?? 64), 0);
/**
 * 这一刻“带网格的实体”的最坏情况：把此刻摆着的怪物模型（模型实例里除了 8 个战士以外的）换成“六种怪的模型池全满”。
 * 开局算出来就是 env-rules.ts 的 ENTITIES_WORST_BEFORE_ENV。对局中实体数会比开局多几个（整局峰值 674 对开局 666），
 * 多出来的全是镜头附近新摆出来的怪物模型——已经含在“模型池全满”里了，所以按这个算法整局、展台都不会超过开局那个数（下面几个测试逐次采样守着）。
 */
const entitiesWorstAt = (read: { meshEntities: number; modelInstances: number }): number => read.meshEntities - (read.modelInstances - 8) + MONSTER_MODEL_RESERVE;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  setModelRegistryOverride(null);
  disposeHarnesses();
});

/** 装一局，战士和六种怪的模型用内存加载器读进来（索引里拿掉正式环境套件：环境全是占位）；等到 8 个战士都换成模型、六种怪也都读完为止。 */
async function installWithModels(): Promise<Harness> {
  const files = Object.fromEntries([HERO, ...MONSTERS].map((file) => [file, bytes(file)]));
  setModelRegistryOverride({ imported: importedWithoutEnvKits(), source: (assets) => createGlbMemorySource(assets, files) });
  // 真机上引擎自带场景 / 动画插件；测试夹具的空 World 没有，带骨骼和动画的模型建不出来，所以这里先装上。
  const base = assetWorld();
  await createWorldContext(base.world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const h = install({ base });
  for (let i = 0; i < 400 && h.read().modelInstances < 8; i += 1) {
    await h.frame(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  // 槽位是一个接一个读的，战士排第一：不等后面几种怪读完，材质数会偏少。
  await registryOf(h).settled;
  return h;
}

/** 根插件用的那个模型登记处（同一个资产注册表只有一个，这里再借一次；测试结束时还掉）。 */
function registryOf(h: Harness): ModelRegistry {
  const lease = acquireModelRegistry(h.world, h.assets);
  cleanups.push(() => lease.release());
  return lease.registry;
}

/** 某个战士的模型实例：按“队伍布上染的是谁的队伍色”认人——队伍色在网格里，所以看队伍布节点挂的是不是这一队的那份染色网格。 */
function heroInstance(h: Harness, registry: ModelRegistry, fighterId: number): ModelInstance {
  const cloth = registry.peekTintedMesh('character.hero', 'team', `t${fighterId}${standsOut(fighterId) ? '.self' : ''}`);
  if (cloth === null) throw new Error(`${fighterId} 号队伍色的染色网格还没建`);
  const found = registry.instancesOf('character.hero').filter((instance) => (h.world.get(instance.nodes.get('team')!, MeshFilter).unwrap() as { assetHandle: number }).assetHandle === cloth);
  if (found.length !== 1) throw new Error(`${fighterId} 号战士的模型找到了 ${found.length} 个`);
  return found[0]!;
}

const hidden = (h: Harness, entity: EntityHandle) => h.world.get(entity, Visibility).unwrap().state === VisibilityStateValue.hidden;
const materialsOf = (h: Harness, entity: EntityHandle) => [...h.world.get(entity, MeshRenderer).unwrap().materials] as number[];
/** 主角比平时又鼓了多少（他平时就放大着，见 self-look.ts；模型写的是单精度，所以取 6 位）。 */
const bodyScaleOf = (h: Harness, entity: EntityHandle) => Number((scaleOf(h, entity) / SELF_LOOK.scale).toFixed(6));
const scaleOf = (h: Harness, entity: EntityHandle) => [...h.world.get(entity, Transform).unwrap().scale][0]!;
/**
 * 此刻战士模型上“真挂着”的是哪几档品质色（第 0～6 档）：只看显示着的装备节点，按节点网格里金属位的顶点色认档，
 * 并且逐个核对这个节点确实是那一档的整套样子（网格是那一档的副本；镶边第 1 档以上挂的是账本上还在的那份染色材质，见 gear-look.ts）。
 * 这是从画面这头数的，不经过借还的账本——用来核对“账本上留着的档 = 真有人穿着的档”（没人穿了还留着 = 没回收）。
 * 节点显示着、却认不出是哪一档（比如网格没换上），算 -1，核对时会对不上；挂着已经归还的材质，expectGearLook 会直接报错。
 */
function mountedRarityTiers(h: Harness, registry: ModelRegistry): number[] {
  const context = { world: h.world, assets: h.assets, registry };
  const tiers = new Set<number>();
  for (const instance of registry.instancesOf('character.hero')) {
    // 正在挨打闪白的先收掉（下一帧还在闪的话游戏会重新盖上）：要核的是闪完露出来的那一份，顺便守着“闪完原样还回”。
    instance.setFlash(null);
    for (const name of GEAR_NODES) {
      const node = instance.nodes.get(name)!;
      if (hidden(h, node)) continue;
      const tier = gearTierOf(context, instance, name);
      if (tier >= 0) expectGearLook(context, instance, name, tier);
      tiers.add(tier);
    }
  }
  return [...tiers].sort((x, y) => x - y);
}
/** 上面这些档里，要另建镶边染色材质的那几档（第 1 档以上）：账本上留着的应该正好是它们。 */
const glowingTiers = (tiers: readonly number[]): number[] => tiers.filter((tier) => tier !== 0);
const GUARD_FRAMES = Math.round(LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND) + 2;

describe('预算：战士和六种怪用美术模型时（环境套件之前的账：索引里拿掉了正式环境套件）', () => {
  it('开局：两条预算都不超；比全部占位模型时少 56 个网格实体、多 1 个材质（镜头附近的怪物模型另算）；最坏情况算下来实体 782 / 900、材质 45 / 93', async () => {
    // 先量一遍“全部占位模型”的数（模型加载不出来）。
    const plain = install();
    await plain.frame(5);
    const base = plain.read();
    expect(base.modelInstances).toBe(0);

    const h = await installWithModels();
    await h.frame(5);
    const read = h.read();
    // 这一局是“环境套件之前”：没有接任何环境套件，环境这条线只有 32 块占位（摆设 16 + 装饰 16）。
    expect(read.envProps).toEqual({ kits: [], claimedObstacles: 0, claimedDecor: 0, instanceEntities: 0, instances: 0, placeholderEntities: 32 });
    // 8 个战士都是模型；镜头附近的怪也换成了模型（开局不一定有，所以单独数）。首领在地图中心，开局不在镜头里，它的模型还没摆出来。
    expect(read.modelInstances).toBeGreaterThanOrEqual(8);
    const monsterModels = read.modelInstances - 8;
    // 网格实体：占位木偶的 8 × 14 个部件删掉了（软阴影留着），换成 8 × 7 个模型实体（身体、裙片、盾、4 件装备——没穿的装备只是藏着，照样占名额）；
    // 每只怪物模型都是 1 个实体。
    expect(read.meshEntities).toBe(base.meshEntities - 8 * 14 + 8 * HERO_MESH_NODES + monsterModels);
    // 材质：35 个公共材质里只给占位战士用的 17 个还掉了；战士模型自带 13 个（8 个人的队伍色在网格里，不占材质）；六种怪的模型各自带 1 个。
    // 开局谁都没有装备，镶边染色一个都还没建（穿到会发光的那一档才借）。
    // 2026-12-23 世界地形的水面占 1 个：35 → 36、28 → 29、最坏 35 → 36；网格实体多 3 个（桥和岩坎、焦土裂纹、水面）。
    expect(base.materials).toBe(36);
    expect(read.materials).toBe(base.materials - 17 + HERO_MATERIALS + MONSTER_MATERIALS);
    expect(read.materials).toBe(38);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 顶点色染色这条路走通了：没有一处退回材质染色（退回了材质数也不会超预算，所以要单独看这个数）。
    const registry = registryOf(h);
    expect(registry.vertexTintFallbacks).toBe(0);
    // 七个正式文件里没有“不合规格、走不了顶点色”的染色材质（底色不是纯白 / 镶边自带自发光）：有的话会悄悄改走材质染色，上面那个退回数看不出来。
    expect(registry.vertexTintBlocked).toEqual([]);
    expect(registry.tintMaterialCount).toBe(0);
    // 材质的最坏情况：同一刻第 1～6 档品质的装备都有人穿着（6 个镶边染色；没人穿的档会归还，所以只算“此刻”）
    // + 首领正烧着某一级热度（只留正在用的那一级，1 个）。
    // 38 + 6 + 1 = 45；下面“最坏情况”那个测试把它们真的摆出来数了一遍，数字一样。
    const materialsWorst = read.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX;
    expect(materialsWorst).toBe(45);
    expect(materialsWorst).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 实体的最坏情况：六种怪的模型池全部摆满（40 + 24 + 20 + 10 + 10 + 1 = 105 个实例，每个正好 1 个网格实体）。
    expect(MONSTER_MODEL_RESERVE).toBe(105);
    const entitiesWorst = entitiesWorstAt(read);
    expect(entitiesWorst).toBe(read.meshEntities - monsterModels + MONSTER_MODEL_RESERVE);
    // 钉死：环境套件那条账（env-rules.ts：这个数 + 环境上限 + 后面还要到货的 ≤ 900）用的就是这个常量。
    // 以后战士 / 怪物模型的实体数变了，这里会红——先改 env-rules.ts 的常量，再看那条等式还成不成立。
    expect(entitiesWorst).toBe(ENTITIES_WORST_BEFORE_ENV);
    expect(entitiesWorst).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    console.log(
      `[预算·战士第 5 版 / 六种怪用美术模型] 开局：带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}（全部占位时 ${base.meshEntities}；模型实例 ${read.modelInstances} 个，其中怪物 ${monsterModels} 只；` +
        `怪物模型池全满时 ${entitiesWorst}），材质 ${read.materials} / ${MATERIAL_BUDGET}（全部占位时 ${base.materials}；同一刻第 1～6 档的镶边都有人穿、首领烧着一级热度时 ${materialsWorst}，余量 ${MATERIAL_BUDGET - materialsWorst}）`,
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
    // 整局里“最坏实体数”（怪物模型池按全满算）的峰值。
    let peakWorstEntities = entitiesWorstAt(start);
    // 整局里出现过哪几档镶边染色 / 哪几级首领热度（要是“建了就留着”，这些全都会留到终局：用来算不回收会是多少）。
    const everTiers = new Set<number>(), everHeat = new Set<number>();
    // 整局里战士身上真挂过哪几档（含不占材质的第 0 档）。
    const everMounted = new Set<number>();
    // 每 4 帧采一次样（16 倍速下约 1 秒规则时间）：烬冠档 0.67 秒轮一次，采得稀了会漏掉峰值。
    for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 4) {
      await h.frame(4);
      const read = h.read();
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakWorstEntities = Math.max(peakWorstEntities, entitiesWorstAt(read));
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakInstances = Math.max(peakInstances, read.modelInstances);
      const tiers = liveRarityTiers(registry), heat = liveHeatLevels(registry);
      for (const tier of tiers) everTiers.add(tier);
      for (const level of heat) everHeat.add(level);
      // 账对得上：借着的 = 此刻留着的镶边档数 + 首领热度；首领热度最多 1 个；没有常驻的染色材质；总数 = 开局 + 借着的。
      expect(registry.variantMaterialCount).toBe(heat.length);
      expect(heat.length).toBeLessThanOrEqual(BOSS_HEAT_MAX);
      expect(registry.borrowedMaterialCount).toBe(tiers.length + heat.length);
      expect(registry.tintMaterialCount).toBe(registry.borrowedMaterialCount);
      expect(read.materials).toBe(start.materials + registry.borrowedMaterialCount);
      // 真的回收了：账本上留着的档，正好就是此刻战士模型上挂着的那几档里要另建材质的（第 1 档以上）——没人穿的一档都不多留。
      //（上面几条只是账本自己对自己；这一条是拿画面上的节点去对账本，回收要是偷懒“攒着不还”，这里就对不上。）
      const mounted = mountedRarityTiers(h, registry);
      expect(mounted).not.toContain(-1);
      expect(tiers).toEqual(glowingTiers(mounted));
      for (const tier of mounted) everMounted.add(tier);
      if (tiers.length < everTiers.size) recycledSamples += 1;
      peakRarityTints = Math.max(peakRarityTints, tiers.length);
      peakBossHeat = Math.max(peakBossHeat, heat.length);
      sumRarityTints += tiers.length;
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
    // 实体的最坏情况：对局中多出来的实体全是怪物模型（已含在“模型池全满”里），所以整局的峰值就是开局那个数，一个不多。
    expect(entitiesWorstAt(start)).toBe(ENTITIES_WORST_BEFORE_ENV);
    expect(peakWorstEntities).toBe(ENTITIES_WORST_BEFORE_ENV);
    // 战士的 8 个模型实例整场都在（死了只是藏起来）；其余是各种怪的模型池和首领的那 1 个。
    expect(peakInstances).toBeGreaterThanOrEqual(8);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    // 打了一整局，肯定有人穿上过装备：模型上真的显示出来了，会发光的镶边也借过（至少一档）。
    expect(peakGearShown).toBeGreaterThan(4);
    expect(peakRarityTints).toBeGreaterThanOrEqual(1);
    expect(peakRarityTints).toBeLessThanOrEqual(RARITY_TINTS_MAX);
    expect(peakMaterials).toBeLessThanOrEqual(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    // 染色网格：根插件分帧预建的 66 份（8 队 + 4 件 × 7 档，再加主角提亮的身体、队伍布和 4 件 × 7 档）早就建完了，整局一份没多、一处没退回。
    expect([registry.tintedMeshCount, registry.vertexTintFallbacks, registry.tintPrebuildPending]).toEqual([TINTED_MESHES, 0, 0]);
    // 不回收（建了就留着）的话终局时会是多少：开局 + 整局出现过的每一档镶边 + 出现过的每一级热度。现在的峰值不会比它高。
    const oldEnd = start.materials + everTiers.size + everHeat.size;
    expect(peakMaterials).toBeLessThanOrEqual(oldEnd);
    // 整局里确实有过“出现过的档比此刻留着的多”的时候（有人换下 / 倒地消失后那一档归还了）：不然这一局根本没考到回收。
    expect(recycledSamples).toBeGreaterThan(0);
    // 终局这一刻：留着的品质染色就是还活着 / 还躺着的人身上那几档。
    const endTiers = liveRarityTiers(registry);
    expect(endTiers).toEqual(glowingTiers(mountedRarityTiers(h, registry)));
    expect(end.materials).toBe(start.materials + endTiers.length + liveHeatLevels(registry).length);
    console.log(
      `[预算·战士第 5 版 / 六种怪用美术模型] 一整局的峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}，材质 ${peakMaterials} / ${MATERIAL_BUDGET}（开局 ${start.materials}，余量 ${MATERIAL_BUDGET - peakMaterials}），模型实例 ${peakInstances} 个；` +
        `同一刻最多有 ${peakGearShown} 件装备显示在战士模型上；镶边染色峰值 ${peakRarityTints} 个、平均 ${(sumRarityTints / Math.max(1, samples)).toFixed(1)} 个（采样 ${samples} 次），首领热度峰值 ${peakBossHeat} 个；` +
        `终局时材质 ${end.materials}（留着第 ${endTiers.join('、') || '—'} 档）。整局战士身上挂过第 ${[...everMounted].sort().join('、')} 档品质色，其中借过镶边染色的是第 ${[...everTiers].sort().join('、')} 档，首领烧过第 ${[...everHeat].sort().join('、') || '—'} 级热度——不回收的话终局会是 ${oldEnd} 个；` +
        `染色网格 ${registry.tintedMeshCount} 份，退回材质染色 ${registry.vertexTintFallbacks} 处`,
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
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount, registry.variantMaterialCount]).toEqual([0, 0, 0]);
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
    let peakEntities = 0, peakMaterials = 0, peakInstances = 0, peakTiers = 0, minTiers = 99, peakWorstEntities = 0;
    const generations = new Set<number>();
    const everTiers = new Set<number>(), everHeat = new Set<number>();
    // 首领每 4 秒换一代的样子，6 代一共 24 秒；多跑 2 秒保证每一代都画到了。
    const frames = (BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS + 2) * TICKS_PER_SECOND;
    for (let i = 0; i < frames; i += 20) {
      await h.frame(20);
      const read = h.read();
      peakEntities = Math.max(peakEntities, read.meshEntities);
      peakWorstEntities = Math.max(peakWorstEntities, entitiesWorstAt(read));
      peakMaterials = Math.max(peakMaterials, read.materials);
      peakInstances = Math.max(peakInstances, read.modelInstances);
      const tiers = liveRarityTiers(registry), heat = liveHeatLevels(registry);
      for (const tier of tiers) everTiers.add(tier);
      for (const level of heat) everHeat.add(level);
      peakTiers = Math.max(peakTiers, tiers.length);
      minTiers = Math.min(minTiers, tiers.length);
      // 首领的热度材质任何一刻最多 1 个；总数 = 开局 + 此刻留着的镶边染色 + 热度。
      expect(heat.length).toBeLessThanOrEqual(BOSS_HEAT_MAX);
      expect(read.materials).toBe(before.materials + tiers.length + heat.length);
      // 账本上留着的镶边档 = 此刻战士身上真挂着的、要发光的那几档。
      expect(tiers).toEqual(glowingTiers(mountedRarityTiers(h, registry)));
      // 首领是由美术模型画的（read.boss.drawn 说的是占位身体，这时是 false）：看它的模型实例是不是显示着。
      const dragon = registry.instancesOf('monster.ember_dragon');
      if (read.boss.alive && dragon.length === 1 && dragon[0]!.isShown) generations.add(read.boss.generation);
    }
    expect([...generations].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    // 实体的最坏情况（怪物模型池按全满算）：展台把散件、遗物、六种怪和首领都摆出来了，也还是开局那个数。
    expect(peakWorstEntities).toBe(ENTITIES_WORST_BEFORE_ENV);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 首领的模型摆出来了，4 级热度都烧到过（一级一级换，不是同时留着）；
    // 展台上 0～3 号战士穿着第 6 / 7 / 4 / 1 档，烬冠那一身同一刻用 1～6 档里连着的 4 种颜色再整体轮换，所以 1～6 档都轮到过，
    // 但同一刻留着的只有“6、4、1 这三档 ∪ 烬冠此刻的 4 档”= 4～6 档，每档 1 个镶边染色（4～6 个），不是 6 档全留着。
    expect(peakInstances).toBeGreaterThanOrEqual(8 + 1);
    //（展台上其余的人是照常在打的 AI，可能自己捡到一件粗铁；第 0 档的镶边不发光、不占材质，所以账本上只会有第 1～6 档。）
    expect([...everTiers].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...everHeat].sort()).toEqual([1, 2, 3, 4]);
    expect(minTiers).toBeGreaterThanOrEqual(4);
    expect(peakTiers).toBeLessThanOrEqual(RARITY_TINTS_MAX);
    expect(peakMaterials).toBeGreaterThanOrEqual(before.materials + 4 + BOSS_HEAT_MAX);
    expect(peakMaterials).toBeLessThanOrEqual(before.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    // 展台上的战士：0 号（星陨）、1 号（烬冠）、2 号（辉金）、3 号（翠铜）四件都显示，4 号什么都没穿。
    for (const id of [0, 1, 2, 3, 4]) {
      const instance = heroInstance(h, registry, id);
      expect(instance.isShown).toBe(true);
      for (const name of GEAR_NODES) expect(hidden(h, instance.nodes.get(name)!)).toBe(id === 4);
    }
    console.log(
      `[预算·展台 showcase=4，首领 6 代轮一遍] 峰值：带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}，材质 ${peakMaterials} / ${MATERIAL_BUDGET}，模型实例 ${peakInstances} 个（开局 ${before.meshEntities} / ${before.materials}）；` +
        `同一刻留着的镶边染色 ${minTiers}～${peakTiers} 个、首领热度最多 ${BOSS_HEAT_MAX} 个（不回收的话是 6 + ${BOSS_LOOK_LEVELS - 1} 个全留着）`,
    );
  }, 180_000);

  it('最坏情况（实测）：同一刻 7 档品质的装备都有人穿着、首领烧着热度——材质 45 / 93；脱掉 / 首领换回原样后回落', async () => {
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
      // 0～6 档一直都有人穿着（从战士身上挂的网格数出来的）：第 1～6 档的 6 个镶边染色一个不少、一个不多；首领的热度任何一刻最多 1 个。
      expect(mountedRarityTiers(h, registry)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(liveRarityTiers(registry)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(registry.variantMaterialCount).toBe(heat.length);
      expect(heat.length).toBeLessThanOrEqual(BOSS_HEAT_MAX);
    }
    // 4 级热度都烧到过，但从来没有同时留着两级。
    expect([...everHeat].sort()).toEqual([1, 2, 3, 4]);
    // 染色 / 变体材质的峰值：6 个镶边染色 + 1 个首领热度 = 7，一个不多（上一轮是 8 个队伍色 + 14 个品质染色 + 1 = 23）。
    expect(peakTints).toBe(RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    // 文件自带的：战士 13 + 六种怪各 1。
    expect(registry.baseMaterialCount).toBe(HERO_MATERIALS + MONSTER_MATERIALS);
    expect(peakMaterials).toBe(start.materials + RARITY_TINTS_MAX + BOSS_HEAT_MAX);
    expect(peakMaterials).toBe(45);
    // 顶点色染色全程没有退回；染色网格就是预建的那 75 份。
    expect([registry.tintedMeshCount, registry.vertexTintFallbacks]).toEqual([TINTED_MESHES, 0]);
    expect(registry.vertexTintBlocked).toEqual([]);
    expect(peakMaterials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    expect(peakEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    // 再穿什么都不会更多：烬冠档只在第 1～6 档的颜色之间轮换，没有“第 7 档”的染色。
    for (const slot of ['weapon', 'helmet', 'armor', 'boots'] as const) wear(state, state.fighters[6]!, slot, 7);
    for (let i = 0; i < 5 * TICKS_PER_SECOND; i += 10) {
      await h.frame(10);
      expect(h.read().materials).toBeLessThanOrEqual(peakMaterials);
      expect(liveRarityTiers(registry).length).toBeLessThanOrEqual(RARITY_TINTS_MAX);
    }
    console.log(`[预算·最坏情况实测] 材质 ${peakMaterials} / ${MATERIAL_BUDGET}（公共 ${start.materials - registry.baseMaterialCount} + 模型自带 ${registry.baseMaterialCount} + 镶边染色 ${RARITY_TINTS_MAX} + 首领热度 ${BOSS_HEAT_MAX}；队伍色和金属色在 ${registry.tintedMeshCount} 份染色网格里，不占材质），余量 ${MATERIAL_BUDGET - peakMaterials}；这时带网格的实体 ${peakEntities} / ${MESH_ENTITY_BUDGET}`);
    // 全场脱光：6 个镶边染色全部归还，只剩首领此刻那一级热度（如果它正烧着）。
    for (const f of state.fighters) f.gear = [null, null, null, null];
    await h.frame(3);
    expect(liveRarityTiers(registry)).toEqual([]);
    expect(h.read().materials).toBe(start.materials + liveHeatLevels(registry).length);
    // 重开一局：首领的模型收回，热度材质也归还——回到开局的数。
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(10);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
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
    // 只查不建（peekTint）：这一档此刻没人穿就是 [null, null]；金属那一个永远是 null（金属色在网格里，不建材质）。
    const tints = (rarity: number) => [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    /** 这个节点现在是不是第 rarity 档的整套样子（网格、顶点色、材质，见 gear-look.ts）。 */
    const expectGear = (name: string, rarity: number) => expectGearLook({ world: h.world, assets: h.assets, registry }, model, name, rarity);
    // 开局：身体和队伍布显示着，4 件装备都藏着；队伍布染的是 0 号（玩家自己）的队伍色。
    expect(model.isShown).toBe(true);
    expect(hidden(h, node('body'))).toBe(false);
    expect(hidden(h, node('team'))).toBe(false);
    for (const name of GEAR_NODES) expect(hidden(h, node(name))).toBe(true);
    expect(bodyScaleOf(h, model.root)).toBe(1);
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
      const scale = bodyScaleOf(h, model.root);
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
        if (k <= i) expectGear(name, plan[k]![1]);
        // 会发光的那几档（第 1 档以上）镶边染色在账本上；第 0 档不建。
        if (k <= i) expect(tints(plan[k]![1])).toEqual([null, plan[k]![1] > 0 ? expect.any(Number) : null]);
      });
      expect(bodyScaleOf(h, model.root)).toBe(1);
    }
    expect(h.read().self.gear).toEqual([1, 3, 0, 6]);
    // 每次都变强了：模型整个人放大过（峰值 1.12 倍，这里量的是半途）。
    for (const pop of pops) {
      expect(pop).toBeGreaterThan(1.03);
      expect(pop).toBeLessThanOrEqual(1.12 + 1e-6);
    }
    // 用到了第 1、3、0、6 四档品质：其中三档的镶边要发光，多了 3 个镶边染色材质（金属色和第 0 档在网格里，不占材质）。
    expect(h.read().materials).toBe(materialsAtStart + 3);
    // 换一把更好的剑（翠铜 → 龙血）：还是 weapon_a 这个节点，颜色换成第 5 档；别的三件不变。
    expect(await pickUp('weapon', 5)).toBeGreaterThan(1.03);
    expect(h.read().self.gear).toEqual([5, 3, 0, 6]);
    expect(hidden(h, node('weapon_a'))).toBe(false);
    expectGear('weapon_a', 5);
    expectGear('helmet_a', 3);
    expectGear('armor_a', 0);
    expectGear('boots_a', 6);
    for (const rarity of [5, 3, 6]) expect(tints(rarity)).toEqual([null, expect.any(Number)]);
    expect(tints(0)).toEqual([null, null]);
    // 换下来的第 1 档没人穿了，它的镶边染色当场归还：还是 3 个（不回收的话会涨到 4 个）。
    expect(tints(1)).toEqual([null, null]);
    expect(h.read().materials).toBe(materialsAtStart + 3);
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

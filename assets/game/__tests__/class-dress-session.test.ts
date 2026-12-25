/**
 * 整机（真的根插件，没有渲染器）+ 六种怪 + 四套正式环境件 + 带四个职业装束的战士（假的第 4 版，class-dress-fixture.ts）：
 * 8 个人每个职业 2 个时，两条硬预算的账。别的几本账（all-kits / hero / forest-session）里的人都没有职业。
 *
 * 实体：每人 7 个（身体、裙片、靴子、标志件、武器、头盔、铠甲），比第 3 版没有职业的人多 1 个；预警和脚下圈每人 2 个，技能特效的池子 8 个。
 *   别的职业的 12 个节点、甲套的 3 个、盾都收起来了，不算；要是只藏着不收，每人会多 16 个，8 个人 128 个，就超 900 了。
 * 材质：每个职业自带 2 个；会发光的镶边原来全场共用一种材质，最多 6 档 6 个，现在是“公共那份（靴子）+ 四个职业各一份”，最坏每份 6 档都有人穿 = 30 个。
 */
import { afterEach, expect, it, vi } from 'vitest';
import { CLASS_IDS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { ENTITIES_WORST_BEFORE_ENV, type EnvSlotId } from '../env-rules.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { BOSS_LOOK_SECONDS } from '../showcase.ts';
import { giveClass } from './class-fixtures.ts';
import { heroWithClasses } from './class-dress-fixture.ts';
import { quiet, wear } from './loot-fixtures.ts';
import { BOSS_HEAT_MAX, entitiesWorstAt, installReal, MATERIALS_BEFORE_ENV, RARITY_TINTS_MAX, registryOf, releaseRegistries } from './real-session-tools.ts';
import { disposeHarnesses, type Harness } from './royale-harness.ts';

const KITS: readonly EnvSlotId[] = ['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark'];
/** 四套环境件 + 淡化的材质；实例实体 28 减去让出来的占位（地标 2、这张地图上空掉的 5 块），见 all-kits-session.test.ts。 */
const ENV_MATERIALS = 9 + 4, ENV_ENTITIES = 28 - 2, FREED_BLOCKS = 5;
/** 四个职业的金属和镶边。 */
const CLASS_MATERIALS = CLASS_IDS.length * 2;
/** 会发光的镶边：公共的（靴子）+ 每个职业一份，各最多 6 档。 */
const TRIMS_MAX = (1 + CLASS_IDS.length) * RARITY_TINTS_MAX;
const MATERIALS_START = MATERIALS_BEFORE_ENV + ENV_MATERIALS + CLASS_MATERIALS, MATERIALS_WORST = MATERIALS_START + TRIMS_MAX + BOSS_HEAT_MAX;
/** 每人多 1 个节点 + 预警和脚下圈 2 个；技能特效的池子 8 个（第一次有人放技能时才建）。 */
const CLASS_ENTITIES = 8 * (1 + 2), STRIKE_POOL = 8;
const ENTITIES_ANY_MAP = ENTITIES_WORST_BEFORE_ENV + ENV_ENTITIES + CLASS_ENTITIES + STRIKE_POOL;

vi.setConfig({ testTimeout: 240_000 });
afterEach(() => {
  releaseRegistries();
  disposeHarnesses();
  vi.restoreAllMocks();
});

const deal = (h: Harness): void => h.driver.state.fighters.forEach((f, i) => void (f.classId === null && giveClass(f, CLASS_IDS[i % CLASS_IDS.length]!)));
/** 同职业的两个人把第 1～6 档穿齐，靴子也凑齐 6 档：镶边染色最多的穿法。 */
function wearWorst(h: Harness): void {
  const { state } = h.driver;
  state.fighters.forEach((f, i) => (['weapon', 'helmet', 'armor'] as const).forEach((slot, k) => wear(state, f, slot, (i < 4 ? 1 : 4) + k)));
  state.fighters.forEach((f, i) => wear(state, f, 'boots', 1 + (i % 6)));
}

it('最坏情况（实测）：每个职业 2 个人、五种镶边的 6 档都有人穿、首领烧着热度——材质 81；重开一局全还掉', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const h = await installReal(KITS, 0, heroWithClasses()), registry = registryOf(h);
  quiet(h.driver.state);
  deal(h);
  await h.frame(3);
  expect(h.read().materials).toBe(MATERIALS_START);
  expect(registry.instancesOf('character.hero').map((model) => model.meshEntityCount)).toEqual(Array.from({ length: 8 }, () => 7));
  expect(entitiesWorstAt(h.read())).toBe(ENTITIES_ANY_MAP - FREED_BLOCKS - STRIKE_POOL);

  h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
  let peakMaterials = 0;
  for (let i = 0; i < (BOSS_LOOK_SECONDS * 2 + 2) * TICKS_PER_SECOND; i += 20) {
    await h.frame(19);
    deal(h);
    wearWorst(h);
    await h.frame(1);
    expect(h.driver.state.fighters.every((f) => f.alive)).toBe(true);
    expect(registry.tintMaterialCount - registry.variantMaterialCount).toBe(TRIMS_MAX);
    peakMaterials = Math.max(peakMaterials, h.read().materials);
  }
  expect([peakMaterials, MATERIALS_WORST]).toEqual([81, 81]);
  // 上限里还给没到货的散件（自带 2 + 会发光的镶边 7）和遗物（2）留着名额，正好用满。
  expect(MATERIALS_WORST + 9 + 2).toBe(MATERIAL_BUDGET);
  expect([registry.vertexTintFallbacks, registry.vertexTintBlocked, registry.tintPrebuildPending]).toEqual([0, [], 0]);
  expect(warn.mock.calls.map((args) => String(args[0])).filter((line) => line.includes('[budget]') || line.includes('顶点色'))).toEqual([]);

  h.send({ type: 'br-command', kind: 'restart' });
  await h.frame(20);
  expect([h.read().materials, registry.borrowedMaterialCount]).toEqual([MATERIALS_START, 0]);
});

it('AI 接管 + 16 倍速打完一整局：不报错；实体这张地图最坏 827、任何地图不超过 832，没有一刻多出代码拼的背饰', async () => {
  const h = await installReal(KITS, 0, heroWithClasses()), registry = registryOf(h);
  deal(h);
  h.send({ type: 'br-command', kind: 'autopilot', value: 1 });
  h.send({ type: 'br-command', kind: 'timescale', value: 16 });
  await h.frame(3);
  let peak = 0, peakWorst = 0, sum = 0, samples = 0;
  for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 4) {
    await h.frame(4);
    const read = h.read();
    expect(read.materials).toBe(MATERIALS_START + registry.borrowedMaterialCount);
    peakWorst = Math.max(peakWorst, entitiesWorstAt(read));
    peak = Math.max(peak, read.materials);
    sum += read.materials;
    samples += 1;
  }
  expect([h.read().phase, samples > 50]).toEqual(['finished', true]);
  expect(peak).toBeLessThanOrEqual(MATERIALS_WORST);
  expect([peakWorst, ENTITIES_ANY_MAP]).toEqual([827, 832]);
  expect(peakWorst).toBe(ENTITIES_ANY_MAP - FREED_BLOCKS);
  expect(ENTITIES_ANY_MAP).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
  expect([registry.vertexTintFallbacks, registry.vertexTintBlocked]).toEqual([0, []]);
  console.log(`[预算·每个职业 2 个人·一整局] 材质开局 ${MATERIALS_START}、峰值 ${peak}、平均 ${(sum / samples).toFixed(1)} / ${MATERIAL_BUDGET}（最坏 ${MATERIALS_WORST}）；带网格的实体最坏 ${ENTITIES_ANY_MAP - FREED_BLOCKS} / ${MESH_ENTITY_BUDGET}；采样 ${samples} 次`);
});

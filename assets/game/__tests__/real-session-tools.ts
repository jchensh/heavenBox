/**
 * 测试辅助（不是测试文件）：整机 + 正式模型（战士、六种怪 + 指定的几套正式环境套件）的两本预算账共用的东西：
 * forest-session.test.ts（只接古林）和 all-kits-session.test.ts（真实现状：四套全接）都从这里起步。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import type { EnvSlotId } from '../env-rules.ts';
import { setFadeMaterialSource } from '../fade-materials.ts';
import { acquireModelRegistry, setModelRegistryOverride, type ModelRegistry, type ModelSource } from '../model-registry.ts';
import { MONSTER_TIER_SLOTS } from '../model-slots.ts';
import { assetWorld } from './asset-world.ts';
import { CHARACTER_SLOTS } from './character-slots.ts';
import { HERO_FILE, importedWithHero } from './class-dress-fixture.ts';
import { importedWithOnlyEnvKits } from './env-probe-tools.ts';
import { memoryFadeSource } from './fade-fixtures.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { wear } from './loot-fixtures.ts';
import { install, type Harness, type RoyaleRead } from './royale-harness.ts';

const CHARACTERS = CHARACTER_SLOTS.map((id) => MODEL_MANIFEST.slots[id].file);
export const modelBytes = (file: string): Uint8Array => new Uint8Array(readFileSync(`assets/models/${file}`));

/** 角色文件自带的材质：战士 4 个，六种怪各 1 个。 */
export const CHARACTER_MATERIALS = 4 + 6;
/** 水面自己的 1 个材质（2026-12-23 世界地形加的，用的是原来留给断崖套件的那个名额）。 */
export const WATER_MATERIALS = 1;
/** “环境套件之前”的材质账（hero-session.test.ts 钉的）：公共 18 + 水面 1 + 角色自带 10 = 开局 29；镶边染色同一刻最多 6 个、首领热度最多 1 个，最坏 36。 */
export const MATERIALS_BEFORE_ENV = 18 + WATER_MATERIALS + CHARACTER_MATERIALS;
export const RARITY_TINTS_MAX = 6;
export const BOSS_HEAT_MAX = 1;
/** 六种怪的模型池全部摆满是多少个实例。 */
export const MONSTER_MODEL_RESERVE = MONSTER_TIER_SLOTS.reduce((sum, id) => sum + (MODEL_MANIFEST.slots[id].maxInstances ?? 64), 0);
/** 这一刻“带网格的实体”的最坏情况：把此刻摆着的怪物模型换成“六种怪的模型池全满”。 */
export const entitiesWorstAt = (read: { meshEntities: number; modelInstances: number }): number => read.meshEntities - (read.modelInstances - 8) + MONSTER_MODEL_RESERVE;
/** 除了环境这条线（占位块 + 实例实体）以外，别的带网格的实体一共多少（含占位地标）。 */
export const others = (read: RoyaleRead): number => read.meshEntities - read.envProps.placeholderEntities - read.envProps.instanceEntities;
/** 全部占位时环境这条线的读数：摆设 16 块 + 装饰 16 块。 */
export const ALL_PLACEHOLDER = { kits: [], claimedObstacles: 0, claimedDecor: 0, instanceEntities: 0, instances: 0, placeholderEntities: 32 };

/**
 * 套一层加载器：战士模型的第 nth 个实例在建的时候真的抛错（从 1 数），登记处走它自己的“实例建不出来、整个槽位失效”那条路。
 * 环境套件等 kitsGate 开了才给：正式运行时文件是一个接一个下载的，战士排第一个，它失效的时候十几兆的环境套件一个都还没到；
 * 这里的文件全在内存里，不拦一下就会同一帧到齐，量到的是正式运行时没有的那一帧。
 */
function failHeroAt(inner: ModelSource, nth: number, kitsGate: Promise<void>): ModelSource {
  return {
    async load(slot) {
      if (slot.id.startsWith('env.')) await kitsGate;
      const result = await inner.load(slot);
      if (!result.ok || slot.id !== 'character.hero') return result;
      const { finish } = result.value;
      let built = 0;
      return {
        ok: true,
        value: {
          ...result.value,
          finish(world, nodes) {
            built += 1;
            if (built >= nth) throw new Error('测试：这个战士实例建不出来');
            finish?.(world, nodes);
          },
        },
      };
    },
  };
}

/**
 * 装一局：真的清单 + 七个角色模型 + 只有 kits 这几套正式环境套件到了货（[] = “环境套件之前”的对照局）。等到全部加载、换装、占位装饰块重画完。
 * heroFailsAt = 让战士模型的第几个实例建不出来（不写 = 都正常）：这时等到槽位失效为止。
 * hero = 战士换用这份字节（带四个职业装束的那一份，见 class-dress-fixture.ts）；不写 = 正式文件。
 */
export async function installReal(kits: readonly EnvSlotId[], heroFailsAt = 0, hero: Uint8Array | null = null): Promise<Harness> {
  const files = Object.fromEntries([...CHARACTERS, ...kits.map((slot) => MODEL_MANIFEST.slots[slot].file)].map((file) => [file, modelBytes(file)]));
  if (hero !== null) files[HERO_FILE] = hero;
  let openKits = (): void => {};
  const kitsGate = new Promise<void>((resolve) => (openKits = resolve));
  setModelRegistryOverride({
    imported: hero === null ? importedWithOnlyEnvKits(kits) : importedWithHero(hero, importedWithOnlyEnvKits(kits)),
    source: (assets) => {
      const source = createGlbMemorySource(assets, files);
      return heroFailsAt > 0 ? failHeroAt(source, heroFailsAt, kitsGate) : source;
    },
  });
  // 淡化材质正式运行时从资源包加载；这里没有资源包，用同一份图纸现建一个顶替——不顶替它会加载失败、树退回自带材质，材质数就偏少，不是真实现状。
  setFadeMaterialSource(memoryFadeSource);
  const base = assetWorld();
  await createWorldContext(base.world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const h = install({ base });
  const heroDone = () => (heroFailsAt > 0 ? registryOf(h).status('character.hero') === 'failed' : h.read().modelInstances >= 8);
  for (let i = 0; i < 600 && (!heroDone() || h.read().envProps.kits.length < kits.length); i += 1) {
    // 槽位是在上一帧里失效的：再走这一帧，木偶建回来、模型的材质还掉，然后环境套件才到。
    const failed = heroFailsAt > 0 && heroDone();
    await h.frame(1);
    if (failed) openKits();
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  // 没有环境套件的对照局里，战士一就绪上面的循环就停了，后面几种怪可能还在读：等全部槽位都有了结果，材质数才对得上。
  await registryOf(h).settled;
  // 换装以后占位装饰块是每帧重画一块的（最多 16 块）。
  await h.frame(20);
  return h;
}

/** 两局走到同一步（同种子、都没有输入：走到同一步时除了环境这条线，别的东西一模一样）。 */
export async function sameTick(a: Harness, b: Harness): Promise<void> {
  const gap = a.read().tick - b.read().tick;
  if (gap > 0) await b.frame(gap);
  if (gap < 0) await a.frame(-gap);
  expect(a.read().tick).toBe(b.read().tick);
}

/** 两边一起重开一局并走到同一步。 */
export async function restartTogether(...sessions: readonly Harness[]): Promise<void> {
  for (const each of sessions) {
    each.driver.state.phase = 'finished';
    each.send({ type: 'br-command', kind: 'restart' });
    await each.frame(20);
  }
  if (sessions.length === 2) await sameTick(sessions[0]!, sessions[1]!);
}

const leases: (() => void)[] = [];
/** 根插件用的那个模型登记处；测试的 afterEach 里先调 releaseRegistries() 再 disposeHarnesses()。 */
export function registryOf(h: Harness): ModelRegistry {
  const lease = acquireModelRegistry(h.world, h.assets);
  leases.push(() => lease.release());
  return lease.registry;
}
export function releaseRegistries(): void {
  for (const fn of leases.splice(0).reverse()) fn();
  setModelRegistryOverride(null);
  setFadeMaterialSource(null);
}

/** 让 4～7 号里还活着的人穿上展台上没有的那几档（品质 0 / 2 / 3 / 5），和展台合起来凑满 7 档。 */
export function wearMissingTiers(h: Harness): void {
  const state = h.driver.state;
  const alive = state.fighters.filter((f) => f.id >= 4 && f.alive);
  expect(alive.length).toBeGreaterThan(0);
  const pick = (i: number) => alive[i % alive.length]!;
  wear(state, pick(0), 'weapon', 0);
  wear(state, pick(0), 'helmet', 2);
  wear(state, pick(1), 'armor', 3);
  wear(state, pick(2), 'boots', 5);
}

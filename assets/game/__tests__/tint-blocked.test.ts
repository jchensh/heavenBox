/**
 * 模型文件“不合规格、走不了顶点色染色”时不能悄悄发生（model-vertex-tint.ts 的 blocked 那本账）。
 *
 * 省材质的前提是：要染色的材质自带底色纯白、镶边材质不带自发光。不满足的那个材质会在“判定”那一步直接改走材质染色
 *（每队 / 每档另建一份材质）——画面是对的，但材质数会无声地多出一截，“全部模型接完还剩几个材质”的账就不成立了；
 * 而且这条路不经过“建网格失败”，vertexTintFallbacks 仍然是 0，以前控制台也一行都没有。
 * 这里守着：每个不合规格的材质在控制台警告一次（说清是哪个槽位的哪个材质）、登记处的 vertexTintBlocked 列得出来、
 * 预建完成的那行汇总带上个数（就算一份网格都排不出来，那一行也照样打）；正式的战士文件一个都没有。
 *
 * “不合规格的文件”是把正式战士文件的字节读进来、只改 JSON 块里那个材质的数值造出来的（glb-patch.ts），加载走的是和别的运行时测试一样的内存加载器。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMatch } from '../../sim/match.ts';
import type { Slot } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { patchGlbMaterial } from './glb-patch.ts';
import { newItem } from './loot-fixtures.ts';
import { setSelfLook } from '../self-look.ts';

// 这个文件核对的是染色规则本身：关掉主角的放大和提亮，0 号和别人一样（那一层在 hero-warrior.test.ts 里测）。
setSelfLook(false);

const HERO = 'characters/hero_warrior.glb';
const SLOT = 'character.hero';
const GEAR_SLOTS: readonly Slot[] = ['weapon', 'helmet', 'armor', 'boots'];
const DT = 1 / 60;
const heroBytes = (): Uint8Array => new Uint8Array(readFileSync(`assets/models/${HERO}`));
/** 不是纯白的底色（美术给金属材质带了一点暖色）。 */
const WARM = [0.8, 0.7, 0.6, 1];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.restoreAllMocks();
});

/**
 * 8 个战士用 bytes 这份战士文件；i 号战士四件装备都穿第 i 档（0～7，7 = 烬冠）。走 60 帧，每帧泵一次预建（根插件就是这样做的）。
 * 返回登记处，和这期间控制台的 [models] 警告 / 提示。
 */
async function dressedHeroes(bytes: Uint8Array) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  // 清单用正式的那一份；只给战士文件的字节（棘妖和古龙在这里加载不出来，退回占位，和这里要看的无关）。
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, { [HERO]: bytes }) });
  const materials = createMaterials(assets);
  const actors = new ActorView(world, assets, materials, createHeightField());
  cleanups.push(() => {
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  const state = createMatch({ seed: 7 });
  state.tick = 600;
  state.fighters.forEach((f, i) => {
    f.gear = GEAR_SLOTS.map((slot) => newItem(state, slot, i)) as typeof f.gear;
  });
  actors.beginMatch(state);
  const registry = lease.registry;
  await registry.settled;
  expect(registry.ready(SLOT)).toBe(true);
  for (let frame = 0; frame < 60; frame += 1) {
    actors.update(state, 1, DT, frame * DT, 0);
    world.update(DT).unwrap();
    registry.pumpTintPrebuild();
  }
  expect(actors.heroModels.count).toBe(8);
  const lines = (spy: typeof warn) => spy.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[models]'));
  return {
    registry,
    /** “不合规格”的警告（不含加载失败那两行）。 */
    blockedWarnings: lines(warn).filter((line) => line.includes('顶点色')),
    /** 预建完成的汇总行。 */
    summaries: lines(info).filter((line) => line.includes('顶点色染色：')),
  };
}

describe('染色材质不合规格时要报出来（不能悄悄多占材质）', () => {
  it('正式的战士文件：一个不合规格的材质都没有，没有警告；汇总行就是“网格 44 份，退回 0 处”，镶边染色 6 个', async () => {
    const { registry, blockedWarnings, summaries } = await dressedHeroes(heroBytes());
    expect(registry.vertexTintBlocked).toEqual([]);
    expect(blockedWarnings).toEqual([]);
    // 8 份裙片 + 8 份盾（第 4 版起两个节点）+ 4 件装备 × 7 档 = 44。
    expect(summaries).toEqual(['[models] 顶点色染色：网格 44 份，退回 0 处']);
    // 0～7 档都有人穿：只有会发光的镶边（第 1～6 档；烬冠在这几档之间轮换）各占 1 个材质。
    expect([registry.tintMaterialCount, registry.vertexTintFallbacks, registry.tintedMeshCount]).toEqual([6, 0, 44]);
  });

  it('规则点名的材质在模型里根本没有（读不出数值）：同样算不合规格，警告一次、列出来', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { registry } = await dressedHeroes(heroBytes());
    expect(registry.vertexTintBlocked).toEqual([]);
    const before = warn.mock.calls.length;
    expect(registry.tintNeedsMaterial(SLOT, { material: 'no_such_material', by: 'team' }, 0)).toBe(true);
    expect(registry.tintNeedsMaterial(SLOT, { material: 'no_such_material', by: 'team' }, 3)).toBe(true);
    expect(registry.vertexTintBlocked).toEqual([{ id: SLOT, material: 'no_such_material', reason: 'unreadable' }]);
    const lines = warn.mock.calls.slice(before).map((call) => String(call[0]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('character.hero 的材质 no_such_material');
    expect(lines[0]).toContain('不能用顶点色染色');
  });

  it('金属材质的底色不是纯白：染色材质从 6 个变成 13 个——控制台警告一次并点名这个材质，vertexTintBlocked 列出它，汇总行带上；“退回”数仍是 0（它数的是另一回事）', async () => {
    const { registry, blockedWarnings, summaries } = await dressedHeroes(patchGlbMaterial(heroBytes(), 'gear_metal', { baseColor: WARM }));
    expect(registry.vertexTintable(SLOT, 'gear_metal')).toBe(false);
    expect(registry.vertexTintBlocked).toEqual([{ id: SLOT, material: 'gear_metal', reason: 'not-white' }]);
    // 8 个人、四件装备、60 帧里问了几百次，只警告一次。
    expect(blockedWarnings).toHaveLength(1);
    expect(blockedWarnings[0]).toContain('character.hero 的材质 gear_metal');
    expect(blockedWarnings[0]).toContain('底色不是纯白');
    expect(blockedWarnings[0]).toContain('多占材质预算');
    // 多出来的材质：金属第 0～6 档各 1 个（7 个）+ 原来就有的镶边 6 个。
    expect(registry.tintMaterialCount).toBe(7 + 6);
    for (let r = 0; r < 7; r += 1) expect(registry.peekTint(SLOT, 'gear_metal', 'rarity-metal', r), `金属第 ${r} 档`).not.toBeNull();
    // 这不是“建网格失败”，所以退回数不动——只看它发现不了这种情况，要看 vertexTintBlocked。
    expect(registry.vertexTintFallbacks).toBe(0);
    // 染色网格只剩 8 份裙片、8 份盾 + 4 件装备的第 0 档（镶边第 0 档仍然写在顶点色里）。
    expect(registry.tintedMeshCount).toBe(8 + 8 + 4);
    expect(summaries).toEqual(['[models] 顶点色染色：网格 20 份，退回 0 处；不合规格、改走材质染色的材质 1 个（character.hero 的 gear_metal）']);
  });

  it('三个染色材质的底色都不是纯白：一份染色网格都排不出来，汇总行照样打（网格 0 份、3 个材质不合规格）；三个材质各警告一次', async () => {
    let bytes = heroBytes();
    for (const name of ['team_cloth', 'gear_metal', 'gear_trim']) bytes = patchGlbMaterial(bytes, name, { baseColor: WARM });
    const { registry, blockedWarnings, summaries } = await dressedHeroes(bytes);
    expect(registry.vertexTintBlocked.map((b) => [b.material, b.reason]).sort()).toEqual([['gear_metal', 'not-white'], ['gear_trim', 'not-white'], ['team_cloth', 'not-white']]);
    expect(blockedWarnings).toHaveLength(3);
    expect([registry.tintedMeshCount, registry.vertexTintFallbacks, registry.tintPrebuildPending]).toEqual([0, 0, 0]);
    // 回到了“每队 / 每档一个材质”：队伍色 8 + 金属 7 + 镶边 7（第 0 档也要了）。
    expect(registry.tintMaterialCount).toBe(8 + 7 + 7);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toContain('网格 0 份，退回 0 处；不合规格、改走材质染色的材质 3 个');
    for (const name of ['team_cloth', 'gear_metal', 'gear_trim']) expect(summaries[0]).toContain(`character.hero 的 ${name}`);
  });

  it('镶边材质自带自发光：第 0 档也要另建材质（多 1 个）——同样警告一次、列出来；金属和队伍色不受影响', async () => {
    const { registry, blockedWarnings, summaries } = await dressedHeroes(patchGlbMaterial(heroBytes(), 'gear_trim', { emissive: [0.2, 0.1, 0] }));
    expect(registry.vertexTintBlocked).toEqual([{ id: SLOT, material: 'gear_trim', reason: 'self-emissive' }]);
    expect(blockedWarnings).toHaveLength(1);
    expect(blockedWarnings[0]).toContain('character.hero 的材质 gear_trim');
    expect(blockedWarnings[0]).toContain('自带自发光');
    // 镶边第 0～6 档各 1 个。
    expect(registry.tintMaterialCount).toBe(7);
    expect(registry.peekTint(SLOT, 'gear_trim', 'rarity-trim', 0)).not.toBeNull();
    for (let r = 0; r < 7; r += 1) expect(registry.peekTint(SLOT, 'gear_metal', 'rarity-metal', r)).toBeNull();
    // 金属色照样在网格里：8 份裙片、8 份盾 + 4 件 × 7 档。
    expect([registry.tintedMeshCount, registry.vertexTintFallbacks]).toEqual([44, 0]);
    expect(summaries).toEqual(['[models] 顶点色染色：网格 44 份，退回 0 处；不合规格、改走材质染色的材质 1 个（character.hero 的 gear_trim）']);
  });
});

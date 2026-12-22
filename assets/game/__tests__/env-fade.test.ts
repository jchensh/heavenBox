/**
 * 总管（env-props.ts）怎么把淡化材质用到树上：换装那一帧直接挂上、只挂登记过的树、展台能来回换、套件失效时跟着归还、淡化材质没加载完就不换装。
 * 用的是真的古林套件的字节（env/forest_kit.glb）；整机里的样子在 tree-fade-session.test.ts / forest-session.test.ts。
 */
import { MeshRenderer } from '@forgeax/engine/render';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import { readKitNodes } from '../env-kit-nodes.ts';
import { FADE_WAIT_MS } from '../env-props.ts';
import type { FadePoint } from '../fade-cut.ts';
import { setFadeMaterialSource } from '../fade-materials.ts';
import { cleanupKitWorlds, KIT_SEED, propsWorld, settle, transformsOf } from './env-kit-world.ts';
import { FOREST_FILE, materialValues, memoryFadeSource } from './fade-fixtures.ts';

// 每个测试都要解析一遍 12 MB 的 glb。
vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  setFadeMaterialSource(null);
  cleanupKitWorlds();
});
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const SLOT = 'env.forest_kit';
const forestBytes = (): Uint8Array => new Uint8Array(readFileSync(`assets/models/${FOREST_FILE}`));
const mute = () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  return vi.spyOn(console, 'warn').mockImplementation(() => {});
};

/** 搭场景、等套件和淡化材质都有结果、换装完。 */
async function dressed() {
  const warn = mute();
  setFadeMaterialSource(memoryFadeSource);
  const ctx = await propsWorld({ bytes: forestBytes() });
  await ctx.registry.settled;
  await tick();
  ctx.props.refresh();
  settle(ctx.props);
  const materialsOf = (node: string) => [...(ctx.world.get(ctx.props.instanceEntity(SLOT, node)!, MeshRenderer).unwrap() as unknown as { materials: ArrayLike<number> }).materials as unknown as number[]];
  return { ...ctx, materialsOf, fadeLines: () => warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[fade]')) };
}

/** 套件自带的材质（登记处拿着的那几个）。 */
function ownMaterials(ctx: Pick<Awaited<ReturnType<typeof propsWorld>>, 'world' | 'assets' | 'registry'>): number[] {
  const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, SLOT)!;
  const own = [...new Set([...kit.nodes.values()].flatMap((node) => node.materials.map(Number)))];
  kit.release();
  return own;
}

describe('换装时给树换上淡化材质', () => {
  it('橡树的每个材质位都是同一个淡化材质；石头和灌木还是套件自带的；材质恰好多 1 个；树的矩阵和不淡化时一样', async () => {
    mute();
    setFadeMaterialSource(async () => ({ ok: false, error: { code: 'asset-not-found' } }));
    const plain = await propsWorld({ bytes: forestBytes() });
    await plain.registry.settled;
    await tick();
    plain.props.refresh();
    expect([plain.props.kitSlots, plain.props.fadeSlots, plain.props.materialCount, plain.props.fadeOccluders.count]).toEqual([[SLOT], [], 0, 0]);
    const plainOaks = transformsOf(plain.world, plain.props.instanceEntity(SLOT, 'oak_a')!).slice();
    vi.restoreAllMocks();

    const ctx = await dressed();
    const { world, props, materialsOf, fadeLines } = ctx;
    expect([props.kitSlots, props.fadeSlots, props.materialCount]).toEqual([[SLOT], [SLOT], 1]);
    const own = ownMaterials(ctx);
    const oak = materialsOf('oak_a');
    expect(new Set(oak).size).toBe(1);
    expect(own).not.toContain(oak[0]);
    expect(materialsOf('oak_c').every((material) => material === oak[0])).toBe(true);
    for (const node of ['mossrock_a', 'bush_a']) for (const material of materialsOf(node)) expect(own, node).toContain(material);
    expect(transformsOf(world, props.instanceEntity(SLOT, 'oak_a')!)).toEqual(plainOaks);
    expect([props.meshEntityCount, props.instanceEntityCount]).toEqual([plain.props.meshEntityCount, plain.props.instanceEntityCount]);
    // “谁会挡人”的表里正好是这几批橡树。
    const oaks = ['oak_a', 'oak_b', 'oak_c'].reduce((sum, node) => {
      const entity = props.instanceEntity(SLOT, node);
      return sum + (entity === null ? 0 : transformsOf(world, entity).length / 16);
    }, 0);
    expect(props.fadeOccluders.count).toBe(oaks);
    expect(fadeLines()).toEqual([]);
  });

  it('树干和树冠的外观对不上的套件（方块试验套件：两个材质的粗糙度不一样）：照常换装，树用自带材质，留一行原因', async () => {
    const warn = mute();
    setFadeMaterialSource(memoryFadeSource);
    const { registry, props } = await propsWorld();
    await registry.settled;
    await tick();
    props.refresh();
    expect([props.kitSlots, props.fadeSlots, props.materialCount, props.fadeOccluders.count]).toEqual([[SLOT], [], 0, 0]);
    const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[fade]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('roughness');
  });

  it('淡化材质还没加载完：套件到了也先不换装（不会先亮相一套再换一套）；有了结果的下一帧一次换好', async () => {
    mute();
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    setFadeMaterialSource(async (assets) => {
      await gate;
      return memoryFadeSource(assets);
    });
    const { registry, props } = await propsWorld({ bytes: forestBytes() });
    await registry.settled;
    await tick();
    for (let i = 0; i < 3; i += 1) props.refresh();
    expect([props.swaps, props.kitSlots, props.instanceEntityCount]).toEqual([0, [], 0]);
    open();
    await tick();
    await tick();
    props.refresh();
    expect([props.swaps, props.kitSlots, props.fadeSlots]).toEqual([1, [SLOT], [SLOT]]);
  });

  it('淡化材质一直没有结果：套件都到齐以后最多再等 5 秒，树就用自带材质照常接上，留一行 [fade]；它后来又到了也不半路换', async () => {
    const warn = mute();
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    setFadeMaterialSource(async (assets) => {
      await gate;
      return memoryFadeSource(assets);
    });
    const { registry, props } = await propsWorld({ bytes: forestBytes() });
    // 套件自己还在加载的时间不算进这 5 秒：那段时间本来就没有东西可换。
    let clock = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    props.refresh();
    clock += FADE_WAIT_MS * 3;
    await registry.settled;
    await tick();
    const lines = () => warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[fade]'));
    props.refresh();
    clock += FADE_WAIT_MS - 1;
    props.refresh();
    expect([props.swaps, props.kitSlots, lines()]).toEqual([0, [], []]);
    clock += 1;
    props.refresh();
    expect([props.swaps, props.kitSlots, props.fadeSlots, props.materialCount, props.fadeOccluders.count]).toEqual([1, [SLOT], [], 0, 0]);
    expect(props.instanceEntity(SLOT, 'oak_a')).not.toBeNull();
    expect(lines()).toEqual([expect.stringContaining('等了 5 秒')]);
    open();
    await tick();
    await tick();
    for (let i = 0; i < 3; i += 1) props.refresh();
    expect([props.swaps, props.fadeSlots, props.materialCount, lines().length]).toEqual([1, [], 0, 1]);
  });

  it('写洞：数值进了树正用着的那个材质；重开一局树换了地方、材质还是那一个；展台换回自带材质再换回来，挂的东西跟着变', async () => {
    const ctx = await dressed();
    const { assets, props, materialsOf } = ctx;
    const fade = materialsOf('oak_a')[0]!;
    const point: FadePoint = { x: 1, y: 2, z: 3, radius: 1.5, floorY: 0.5, strength: 1 };
    props.writeFade([point]);
    expect(materialValues(assets, fade as never)['focus0']).toEqual([1, 2, 3, 1.5]);
    const before = props.fadeOccluders;
    props.beginMatch(generateMap(KIT_SEED + 1).obstacles);
    expect(props.fadeOccluders).not.toBe(before);
    expect([props.materialCount, materialsOf('oak_a')[0]]).toEqual([1, fade]);
    const own = ownMaterials(ctx);
    props.showFadeMaterials(false);
    for (const node of ['oak_a', 'oak_c']) for (const material of materialsOf(node)) expect(own).toContain(material);
    // 正看着自带材质时重开一局：新摆的树也还是自带材质。
    props.beginMatch(generateMap(KIT_SEED).obstacles);
    expect(own).toContain(materialsOf('oak_a')[0]);
    props.showFadeMaterials(true);
    expect(materialsOf('oak_a').every((material) => material === fade)).toBe(true);
  });

  it('套件中途用不了了：树退回占位，淡化材质跟着归还，“谁会挡人”的表清空；拆除时句柄一个不漏（收尾核对）', async () => {
    const { assets, registry, props, materialsOf } = await dressed();
    const fade = materialsOf('oak_a')[0]!;
    // 让槽位真的失效：某次实例化失败，登记处把它标成 failed（做法和 env-kit.test.ts 一样）。
    const status = registry.status.bind(registry), ready = registry.ready.bind(registry);
    registry.status = (id) => (id === SLOT ? 'failed' : status(id));
    registry.ready = (id) => (id === SLOT ? false : ready(id));
    props.refresh();
    expect([props.kitSlots, props.fadeSlots, props.materialCount, props.fadeOccluders.count]).toEqual([[], [], 0, 0]);
    expect(assets.validate(fade as never).ok).toBe(false);
    props.writeFade([]);
    // 槽位恢复：重新换装，重新配一份。
    registry.status = status;
    registry.ready = ready;
    props.refresh();
    await tick();
    props.refresh();
    expect([props.kitSlots, props.fadeSlots, props.materialCount]).toEqual([[SLOT], [SLOT], 1]);
  });
});

/**
 * 树木淡化材质的仓库（fade-materials.ts）：给每个套件配一份、照抄套件的外观、每帧写数值、出错时退回自带材质、全部归还。
 * 用的是真的引擎资产登记处；没有渲染器，画面的样子靠真机截图确认。
 */
import { toMaterialAsset } from '@forgeax/engine/gltf';
import { Materials } from '@forgeax/engine/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FADE_FOCUS_NAMES } from '../../materials/tree-fade-names.ts';
import type { KitNodes } from '../env-kit-nodes.ts';
import type { EnvSlotId } from '../env-rules.ts';
import { FADE_SHAPE, type FadePoint } from '../fade-cut.ts';
import { FadeMaterials, setFadeMaterialSource } from '../fade-materials.ts';
import type { MaterialHandle } from '../materials.ts';
import { assetWorld } from './asset-world.ts';
import { materialValues, memoryFadeSource, testTexture } from './fade-fixtures.ts';

afterEach(() => {
  setFadeMaterialSource(null);
  vi.restoreAllMocks();
});
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 搭一个注册表 + 仓库；done() 拆掉并核对没有漏放的句柄。 */
function setup(source: Parameters<typeof setFadeMaterialSource>[0] = memoryFadeSource) {
  setFadeMaterialSource(source);
  const { assets, liveAssets } = assetWorld();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const fades = new FadeMaterials(assets);
  const undo: (() => void)[] = [];
  const texture = (r: number, srgb = false) => {
    const map = testTexture(assets, [r, r, r, 255], srgb);
    undo.push(map.release);
    return map.value;
  };
  const material = (values: Record<string, unknown>): MaterialHandle => {
    const handle = assets.create(Materials.standard(values as never)).unwrap() as MaterialHandle;
    undo.push(() => assets.release(handle).unwrap());
    return handle;
  };
  /** 一个假套件：节点名 → 各材质位的材质。 */
  const kit = (slot: EnvSlotId, nodes: Record<string, readonly MaterialHandle[]>): KitNodes =>
    ({ slot, notes: [], release() {}, nodes: new Map(Object.entries(nodes).map(([name, materials]) => [name, { name, materials }])) }) as unknown as KitNodes;
  const done = () => {
    fades.dispose();
    for (const fn of undo.splice(0).reverse()) fn();
    expect(liveAssets()).toBe(0);
    assets.dispose();
  };
  return { assets, liveAssets, fades, warn, texture, material, kit, done, lines: () => warn.mock.calls.map((call) => String(call[0])) };
}
type Ctx = ReturnType<typeof setup>;
/** 一套树的材质：树干不透明、树冠带裁剪，共用三张贴图。 */
function treeLook(ctx: Ctx, extra: Record<string, unknown> = {}) {
  const base = ctx.texture(10, true), orm = ctx.texture(20), normal = ctx.texture(30);
  const shared = { baseColor: [1, 0.9, 0.8, 1], metallic: 1, roughness: 0.7, baseColorTexture: base, metallicRoughnessTexture: orm, occlusionTexture: orm, normalTexture: normal, ...extra };
  return { base, orm, normal, trunk: ctx.material(shared), leaf: ctx.material({ ...shared, alphaCutoff: 0.5 }) };
}

describe('给套件配材质', () => {
  it('一个套件只多 1 个材质：三张贴图、底色、粗糙度、裁剪线照抄自带材质的；原来那一个用完就还；自带材质没被动过', async () => {
    const ctx = setup();
    const { assets, fades } = ctx;
    const look = treeLook(ctx);
    const before = JSON.stringify([materialValues(assets, look.trunk), materialValues(assets, look.leaf)]);
    expect([fades.count, fades.pending, fades.slots]).toEqual([0, false, []]);
    fades.request();
    fades.request();
    expect(fades.pending).toBe(true);
    await tick();
    expect([fades.count, fades.pending]).toEqual([1, false]);
    const handle = fades.adopt(ctx.kit('env.forest_kit', { oak_a: [look.trunk, look.leaf], oak_c: [look.leaf], mossrock_a: [look.trunk] }))!;
    expect(handle).not.toBeNull();
    fades.settle();
    expect([fades.count, fades.slots, fades.of('env.forest_kit')]).toEqual([1, ['env.forest_kit'], handle]);
    const values = materialValues(assets, handle);
    expect(values).toMatchObject({
      baseColorTexture: look.base, metallicRoughnessTexture: look.orm, normalTexture: look.normal,
      baseColor: [1, 0.9, 0.8, 1], metallic: 1, roughness: 0.7, occlusionStrength: 1, alphaCut: 0.5,
      fadeShape: [FADE_SHAPE.soft, FADE_SHAPE.minOpacity, FADE_SHAPE.aheadStart, FADE_SHAPE.aheadEnd], fadeRise: FADE_SHAPE.rise,
    });
    expect(JSON.stringify([materialValues(assets, look.trunk), materialValues(assets, look.leaf)])).toBe(before);
    expect(ctx.lines()).toEqual([]);
    ctx.done();
  });

  it('桦树那一行写了金属度 0：贴图照抄，金属度归零；两个套件各一份，互不相干；套件失效只还它自己那一份', async () => {
    const ctx = setup();
    const { assets, fades } = ctx;
    fades.request();
    await tick();
    const oak = treeLook(ctx), birch = treeLook(ctx);
    const a = fades.adopt(ctx.kit('env.forest_kit', { oak_b: [oak.leaf] }))!, b = fades.adopt(ctx.kit('env.plains_kit', { birch_a: [birch.trunk, birch.leaf] }))!;
    fades.settle();
    expect([materialValues(assets, a)['metallic'], materialValues(assets, b)['metallic']]).toEqual([1, 0]);
    expect(materialValues(assets, b)['baseColorTexture']).toEqual(birch.base);
    expect(a).not.toBe(b);
    expect(fades.count).toBe(2);
    fades.drop('env.plains_kit');
    expect([fades.count, fades.of('env.plains_kit'), assets.validate(b).ok, assets.validate(a).ok]).toEqual([1, null, false, true]);
    // 还掉以后又有套件到货：重新加载一次原件，照样能配。
    fades.request();
    await tick();
    expect(fades.adopt(ctx.kit('env.plains_kit', { birch_b: [birch.leaf] }))).not.toBeNull();
    fades.settle();
    expect(fades.count).toBe(2);
    ctx.done();
  });

  it('套件没有贴图（测试夹具、纯色套件）：留着中性的小图，等于没有贴图；不报错', async () => {
    const ctx = setup();
    ctx.fades.request();
    await tick();
    const plain = ctx.material({ baseColor: [0.2, 0.5, 0.1, 1], metallic: 0, roughness: 0.9 });
    const handle = ctx.fades.adopt(ctx.kit('env.ruins_kit', { frostpine_a: [plain] }))!;
    expect(materialValues(ctx.assets, handle)).toMatchObject({ baseColor: [0.2, 0.5, 0.1, 1], metallic: 0, roughness: 0.9, occlusionStrength: 0, alphaCut: 0 });
    expect(ctx.lines()).toEqual([]);
    ctx.done();
  });

  it('照抄不了的套件不配，树继续用自带材质，每个留一行原因：贴图不是同一套 / 会自发光 / 有别的贴图 / 遮蔽图是另一张', async () => {
    const ctx = setup();
    const { fades } = ctx;
    fades.request();
    await tick();
    const one = treeLook(ctx), two = treeLook(ctx);
    expect(fades.adopt(ctx.kit('env.forest_kit', { oak_a: [one.trunk, two.leaf] }))).toBeNull();
    expect(fades.adopt(ctx.kit('env.plains_kit', { birch_a: [treeLook(ctx, { emissive: [1, 0.2, 0] }).trunk] }))).toBeNull();
    expect(fades.adopt(ctx.kit('env.ruins_kit', { frostpine_a: [treeLook(ctx, { emissiveTexture: one.base }).trunk] }))).toBeNull();
    expect(fades.adopt(ctx.kit('env.throne_landmark', { arch_ring_segment: [treeLook(ctx, { occlusionTexture: one.normal }).trunk] }))).toBeNull();
    // 没登记淡化规则的套件、一个登记的节点都没有的套件：什么也不说，也不配。
    expect(fades.adopt(ctx.kit('env.cliff_kit', { anything: [one.trunk] }))).toBeNull();
    expect(fades.adopt(ctx.kit('env.forest_kit', { mossrock_a: [one.trunk] }))).toBeNull();
    fades.settle();
    expect(fades.count).toBe(0);
    const lines = ctx.lines();
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(line).toMatch(/^\[fade\] env\./);
    expect(lines[0]).toContain('不是同一套');
    expect(lines[1]).toContain('自发光');
    expect(lines[2]).toContain('emissiveTexture');
    expect(lines[3]).toContain('遮蔽图');
    ctx.done();
  });
});

describe('自带材质调过淡化材质不认的外观', () => {
  it('法线强度、高光、清漆这些被调过的套件不换（换了就走样），留一行写明是哪一项；写着默认值的照样换', async () => {
    const ctx = setup();
    const { fades } = ctx;
    fades.request();
    await tick();
    const tuned: readonly (readonly [string, Record<string, unknown>])[] = [
      ['normalScale', { normalScale: [0.4, 0.4] }], ['specular', { specular: 0.2 }], ['specularColor', { specularColor: [1, 0.5, 0.5] }],
    ];
    for (const [name, extra] of tuned) {
      expect(fades.adopt(ctx.kit('env.forest_kit', { oak_a: [treeLook(ctx, extra).trunk] })), name).toBeNull();
      expect(ctx.lines().at(-1)).toMatch(new RegExp(`^\\[fade\\] env\\.forest_kit：.*${name}`));
    }
    // 清漆、叶子透光这几项，引擎只在“从 glb 导入”那条路上才写进材质，而且要构建时烘过才建得出来：这里用引擎自己的导入转换算出数值，假装读到的就是它。
    const imported: readonly (readonly [string, Record<string, unknown>])[] = [['clearcoat', { clearcoatFactor: 1 }], ['diffuseTransmission', { diffuseTransmissionFactor: 0.5 }]];
    for (const [name, extra] of imported) {
      const { values } = toMaterialAsset({ name, baseColorFactor: [1, 1, 1, 1], metallicFactor: 1, roughnessFactor: 0.7, ...extra } as never) as unknown as { values: Record<string, unknown> };
      expect(Object.keys(values)).toContain(name);
      const read = vi.spyOn(ctx.assets, 'read').mockImplementation((() => ({ ok: true, value: { values } })) as never);
      expect(fades.adopt(ctx.kit('env.forest_kit', { oak_a: [treeLook(ctx).trunk] })), name).toBeNull();
      read.mockRestore();
      expect(ctx.lines().at(-1)).toMatch(new RegExp(`^\\[fade\\] env\\.forest_kit：.*${name}`));
    }
    const refused = tuned.length + imported.length;
    expect(ctx.lines()).toHaveLength(refused);
    expect(fades.adopt(ctx.kit('env.forest_kit', { oak_a: [treeLook(ctx, { normalScale: [1, 1], specular: 1, specularColor: [1, 1, 1] }).trunk] }))).not.toBeNull();
    expect(ctx.lines()).toHaveLength(refused);
    ctx.done();
  });
});

describe('加载不出来', () => {
  it('一直没有结果、总管等不下去了（giveUp）：当成失败，留一行；之后它就算来了也当场归还，不会半路换上', async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const ctx = setup(async (assets) => {
      await gate;
      return memoryFadeSource(assets);
    });
    const { fades } = ctx;
    fades.giveUp('还没开始加载，不该有反应');
    fades.request();
    fades.giveUp('等太久');
    fades.giveUp('等太久');
    expect([fades.pending, fades.count]).toEqual([false, 0]);
    expect(ctx.lines()).toEqual([expect.stringContaining('等太久')]);
    open();
    await tick();
    await tick();
    fades.request();
    expect([fades.pending, fades.count, fades.adopt(ctx.kit('env.forest_kit', { oak_a: [treeLook(ctx).trunk] }))]).toEqual([false, 0, null]);
    ctx.done();
  });

  it('报错、抛异常、没有资源包：都只留一行 [fade]，之后不再重试；配不出材质，也没有漏放', async () => {
    for (const source of [async () => ({ ok: false as const, error: { code: 'asset-not-found' } }), async () => { throw new Error('网断了'); }, null]) {
      const ctx = setup(source);
      ctx.fades.request();
      await tick();
      expect(ctx.fades.pending).toBe(false);
      ctx.fades.request();
      await tick();
      expect(ctx.fades.adopt(ctx.kit('env.forest_kit', { oak_a: [treeLook(ctx).trunk] }))).toBeNull();
      ctx.fades.write([]);
      expect(ctx.lines()).toHaveLength(1);
      expect(ctx.lines()[0]).toMatch(/^\[fade\] 树木淡化材质加载不出来/);
      expect(ctx.fades.count).toBe(0);
      ctx.done();
      vi.restoreAllMocks();
    }
  });

  it('加载到一半就拆了：加载回来的那一个当场归还，不留句柄', async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const ctx = setup(async (assets) => {
      await gate;
      return memoryFadeSource(assets);
    });
    ctx.fades.request();
    ctx.fades.dispose();
    open();
    await tick();
    await tick();
    expect(ctx.lines()).toEqual([]);
    ctx.done();
  });
});

describe('每帧写数值', () => {
  const point = (i: number, strength = 1): FadePoint => ({ x: i, y: i + 0.5, z: -i, radius: 1 + i / 10, floorY: i / 2, strength });

  it('8 个保护点原样写进每一份材质；和上一帧一样就不写；不起作用的只清进度；贴图和外观不受影响', async () => {
    const ctx = setup();
    const { assets, fades } = ctx;
    fades.request();
    await tick();
    const look = treeLook(ctx);
    const handles = [fades.adopt(ctx.kit('env.forest_kit', { oak_a: [look.leaf] }))!, fades.adopt(ctx.kit('env.ruins_kit', { frostpine_b: [look.leaf] }))!];
    fades.settle();
    const update = vi.spyOn(assets, 'update');
    const points = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => point(i, i / 8));
    fades.write(points);
    expect(update).toHaveBeenCalledTimes(2);
    for (const handle of handles) {
      const values = materialValues(assets, handle);
      FADE_FOCUS_NAMES.forEach((name, i) => expect(values[name]).toEqual([i + 1, i + 1.5, -i - 1, 1 + (i + 1) / 10]));
      expect(values['gate01']).toEqual([0.5, 1 / 8, 1, 2 / 8]);
      expect(values['gate67']).toEqual([3.5, 7 / 8, 4, 1]);
      expect(values['baseColorTexture']).toEqual(look.base);
      expect(values['roughness']).toBe(0.7);
    }
    fades.write(points);
    expect(update).toHaveBeenCalledTimes(2);
    // 2 号不起作用了，但人还在走：第一帧把进度清零，之后他怎么走都不再写。
    const off = (x: number) => points.map((p, i) => (i === 1 ? { ...p, x, strength: 0 } : p));
    fades.write(off(100));
    fades.write(off(200));
    expect(update).toHaveBeenCalledTimes(4);
    expect(materialValues(assets, handles[0]!)['gate01']).toEqual([0.5, 1 / 8, 1, 0]);
    expect(materialValues(assets, handles[0]!)['focus1']).toEqual([2, 2.5, -2, 1.2]);
    // 一个点都不给 = 全部关掉。
    fades.write([]);
    expect(['gate01', 'gate23', 'gate45', 'gate67'].map((name) => (materialValues(assets, handles[1]!)[name] as number[]).filter((_, i) => i % 2 === 1))).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
    // 后到的套件一配上就带着此刻正开着的洞，不用等下一次变化。
    fades.write(points);
    fades.request();
    await tick();
    const late = fades.adopt(ctx.kit('env.plains_kit', { birch_a: [look.leaf] }))!;
    fades.settle();
    expect(materialValues(assets, late)['focus3']).toEqual([4, 4.5, -4, 1.4]);
    ctx.done();
  });
});

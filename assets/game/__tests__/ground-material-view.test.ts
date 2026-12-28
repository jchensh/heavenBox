/**
 * 地面细节材质的装卸（../ground-material-view.ts）：加载好了就把地形和王庭的石板地换过去、旧的地面材质还掉（材质总数不变）；
 * 加载不出来就什么都不换，画面和加细节以前一样，控制台留一行 [ground]。
 * 另外核对三处的名字对得上：ground-look.ts 的数 → 材质参数（ground-material.ts）→ 着色器（ground.wgsl）。
 */
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { MeshFilter, MeshRenderer } from '@forgeax/engine/render';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GROUND_MATERIAL_GUID, GROUND_NUMBER_DEFAULTS, GROUND_PACKAGE_ID, GROUND_TEXTURE_NAMES, GROUND_VECTOR_DEFAULTS, groundMaterial } from '../../materials/ground-material.ts';
import { TREE_FADE_PACKAGE_ID } from '../../materials/tree-fade-material.ts';
import { WATER_PACKAGE_ID } from '../../materials/water-material.ts';
import { SLOPE_RANGE } from '../ground-detail-texture.ts';
import { GROUND_LOOK } from '../ground-look.ts';
import { createGroundDetail, groundValues, setGroundMaterialSource, type GroundMaterialSource } from '../ground-material-view.ts';
import { groundWeights } from '../ground-weights.ts';
import { createLandmark } from '../landmark.ts';
import { createMaterials, type MaterialHandle } from '../materials.ts';
import { createHeightField, createTerrain } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { materialValues } from './fade-fixtures.ts';
import { isGroundDetailMessage, parseGroundDetail } from '../../shared/ground-detail-message.ts';
import { failingGroundSource, memoryGroundSource, TEST_GROUND_TEXTURE_SIZE } from './ground-fixtures.ts';
import { disposeHarnesses, install } from './royale-harness.ts';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const field = createHeightField();

/** 和根插件一样接线的一小套：公共材质、地形、地标、地面细节。 */
function setup(source: GroundMaterialSource) {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const terrain = createTerrain(world, assets, materials.ground, field, undefined, groundWeights);
  const landmark = createLandmark(world, assets, materials, field);
  const calls: string[] = [];
  setGroundMaterialSource(source, TEST_GROUND_TEXTURE_SIZE);
  const ground = createGroundDetail(assets, {
    paint: materials.paint,
    apply: (material) => {
      calls.push('apply');
      terrain.setMaterial(material);
      landmark.setFloorMaterial(material);
    },
    retire: () => {
      calls.push('retire');
      materials.retireGround();
    },
    revive: () => {
      calls.push('revive');
      return materials.reviveGround();
    },
  });
  const used = () => new Set([...terrain.entities, landmark.entities[0]!].map((e) => world.get(e, MeshRenderer).unwrap().materials[0] as number));
  /** 拆掉这一套（注册表先留着）。 */
  const teardown = () => {
    ground.dispose();
    landmark.dispose();
    terrain.dispose();
    materials.dispose();
  };
  /** 还有几个句柄没放；数完把注册表也关掉。 */
  const leaks = () => {
    const leaked = liveAssets();
    assets.dispose();
    return leaked;
  };
  const dispose = () => {
    teardown();
    return leaks();
  };
  return { world, assets, materials, terrain, landmark, ground, calls, used, teardown, leaks, dispose };
}

afterEach(() => {
  disposeHarnesses();
  setGroundMaterialSource(null);
  vi.restoreAllMocks();
});

describe('地面细节材质：换上去', () => {
  it('加载好以后：地形 25 块和石板地都换成细节材质，旧的地面材质还掉——公共材质 35 → 34，细节材质 0 → 1，总数不变', async () => {
    const s = setup(memoryGroundSource);
    // 还没到：全都挂着旧材质。
    expect(s.used()).toEqual(new Set([s.materials.ground as number]));
    expect([s.materials.count, s.ground.materialCount, s.ground.settled, s.materials.groundLive]).toEqual([35, 0, false, true]);
    await tick();
    expect(s.calls).toEqual(['apply', 'retire']);
    expect([s.materials.count, s.ground.materialCount, s.ground.settled, s.materials.groundLive]).toEqual([34, 1, true, false]);
    const used = s.used();
    expect(used.size).toBe(1);
    expect(used.has(s.materials.ground as number)).toBe(false);
    // 旧句柄真的作废了；别的公共材质都还在。
    expect(s.assets.validate(s.materials.ground).ok).toBe(false);
    for (const handle of [s.materials.scenery, s.materials.actor, s.materials.glow, s.materials.wall]) expect(s.assets.validate(handle).ok).toBe(true);
    // 再还一次什么也不做。
    s.materials.retireGround();
    expect(s.materials.count).toBe(34);
    expect(s.dispose()).toBe(0);
  });

  it('换上去的材质：笔触图就是公共材质用的那一张，四层细节各是一张自己的贴图，数值就是 ground-look.ts 算出来的那一套', async () => {
    const s = setup(memoryGroundSource);
    await tick();
    const handle = [...s.used()][0]! as unknown as MaterialHandle;
    const values = materialValues(s.assets, handle) as Record<string, { texture?: number; sampler?: number } & number & number[]>;
    expect(values.paintMap!.texture).toBe(s.materials.paint.texture);
    const maps = GROUND_TEXTURE_NAMES.map((name) => values[name]!.texture);
    expect(new Set(maps).size).toBe(5);
    for (const name of GROUND_TEXTURE_NAMES) expect(values[name]!.sampler).toBe(s.materials.paint.sampler);
    for (const [name, want] of Object.entries(groundValues())) {
      const got = values[name] as unknown as number | number[];
      const list = (v: number | number[]) => (typeof v === 'number' ? [v] : [...v]);
      expect([name, list(got).map((v) => +v.toFixed(5))]).toEqual([name, list(want).map((v) => +v.toFixed(5))]);
    }
    expect(s.dispose()).toBe(0);
  });

  it('加载不出来：什么都不换，材质数和以前一样（35 + 0），控制台留一行 [ground]', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup(failingGroundSource);
    await tick();
    expect(s.calls).toEqual([]);
    expect(s.used()).toEqual(new Set([s.materials.ground as number]));
    expect([s.materials.count, s.ground.materialCount, s.ground.settled, s.materials.groundLive]).toEqual([35, 0, true, true]);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([expect.stringMatching(/^\[ground\] 地面细节材质加载不出来（asset-not-found）/)]);
    expect(s.dispose()).toBe(0);
  });

  it('来源直接抛错、或者材质来晚了（已经拆了）：不换、不漏句柄；拆了以后不再往控制台写', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const thrown = setup(async () => {
      throw new Error('boom');
    });
    await tick();
    expect(thrown.calls).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(thrown.dispose()).toBe(0);
    // 来晚了：先拆，材质才到——当场归还，不去碰已经拆掉的地形。
    const late = setup(memoryGroundSource);
    const count = late.materials.count;
    late.teardown();
    await tick();
    expect(late.calls).toEqual([]);
    expect(count).toBe(35);
    expect(late.leaks()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('整机里也一样：换上细节材质和走退路，材质总数、带网格的实体数完全相同', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const swapped = install({ port: false });
    await swapped.frame(3);
    const a = swapped.read();
    swapped.dispose();
    const fallback = install({ port: false, ground: failingGroundSource });
    await fallback.frame(3);
    const b = fallback.read();
    expect([a.materials, a.meshEntities]).toEqual([b.materials, b.meshEntities]);
  });
});

describe('对比用的调试开关 ?ground=0～1（默认关）', () => {
  it('网址不带 ground= 就什么都不发；带了 0～1 的数才发；写错的一律当没写', () => {
    expect(parseGroundDetail('')).toBeNull();
    expect(parseGroundDetail('?showcase=1&seed=11')).toBeNull();
    expect(parseGroundDetail('?ground=0')).toEqual({ type: 'br-debug', kind: 'ground-detail', strength: 0 });
    expect(parseGroundDetail('?auto=1&ground=0.5')).toEqual({ type: 'br-debug', kind: 'ground-detail', strength: 0.5 });
    expect(parseGroundDetail('?ground=old')).toEqual({ type: 'br-debug', kind: 'ground-detail', strength: 1, old: true });
    expect(isGroundDetailMessage({ type: 'br-debug', kind: 'ground-detail', strength: 1, old: true })).toBe(true);
    expect(isGroundDetailMessage({ type: 'br-debug', kind: 'ground-detail', strength: 1, old: 'yes' })).toBe(false);
    for (const bad of ['?ground=', '?ground=abc', '?ground=-1', '?ground=2', '?ground=NaN']) expect([bad, parseGroundDetail(bad)]).toEqual([bad, null]);
    expect(isGroundDetailMessage({ type: 'br-debug', kind: 'ground-detail', strength: 1 })).toBe(true);
    for (const bad of [null, {}, { type: 'br-debug', kind: 'probe', distance: null }, { type: 'br-debug', kind: 'ground-detail', strength: 3 }, { type: 'br-debug', kind: 'ground-detail' }]) expect(isGroundDetailMessage(bad)).toBe(false);
  });

  it('调到 0：材质的总开关写成 0（画出来就是加细节以前的样子），别的数不动；调回 1 恢复；材质还没到时先记着，到了照样生效', async () => {
    const s = setup(memoryGroundSource);
    s.ground.setStrength(0.25);
    await tick();
    const handle = [...s.used()][0]! as unknown as MaterialHandle;
    const detail = () => (materialValues(s.assets, handle) as { detail: number }).detail;
    expect(detail()).toBeCloseTo(GROUND_LOOK.detail * 0.25, 6);
    s.ground.setStrength(0);
    expect(detail()).toBe(0);
    expect((materialValues(s.assets, handle) as { bump: number[] }).bump[0]).toBeCloseTo(GROUND_LOOK.bump[0] * SLOPE_RANGE, 5);
    s.ground.setStrength(1);
    expect(detail()).toBeCloseTo(GROUND_LOOK.detail, 6);
    expect(s.dispose()).toBe(0);
  });

  it('换回旧画法（?ground=old）：旧的地面材质原样再建一份，地形和石板地挂回去；再换回来，旧的又还掉。开着时材质多 1 个（细节材质留着没还）', async () => {
    const s = setup(memoryGroundSource);
    await tick();
    const detail = [...s.used()][0]!;
    expect([s.materials.count, s.ground.materialCount]).toEqual([34, 1]);
    s.ground.setOld(true);
    expect(s.calls).toEqual(['apply', 'retire', 'revive', 'apply']);
    expect(s.used()).toEqual(new Set([s.materials.ground as number]));
    expect([s.materials.count, s.ground.materialCount, s.materials.groundLive]).toEqual([35, 1, true]);
    // 再建的这一个和原来的参数一模一样：粗糙度 0.95、乘的是同一张笔触图。
    const old = materialValues(s.assets, s.materials.ground) as { roughness: number; baseColorTexture: { texture: number } };
    expect([old.roughness, old.baseColorTexture.texture]).toEqual([0.95, s.materials.paint.texture]);
    s.ground.setOld(true);
    expect(s.calls).toHaveLength(4);
    s.ground.setOld(false);
    expect(s.used()).toEqual(new Set([detail]));
    expect([s.materials.count, s.ground.materialCount, s.materials.groundLive]).toEqual([34, 1, false]);
    expect(s.dispose()).toBe(0);
  });

  it('材质还没到就点了旧画法：到了也不换（地形一直挂着旧的，旧的不还）；之后点回来才换', async () => {
    const s = setup(memoryGroundSource);
    s.ground.setOld(true);
    await tick();
    expect(s.calls).toEqual([]);
    expect(s.used()).toEqual(new Set([s.materials.ground as number]));
    expect([s.materials.count, s.ground.materialCount]).toEqual([35, 1]);
    s.ground.setOld(false);
    expect(s.calls).toEqual(['apply', 'retire']);
    expect([s.materials.count, s.ground.materialCount]).toEqual([34, 1]);
    expect(s.dispose()).toBe(0);
  });

  it('整机里：不发消息时细节照常；HUD 发来 ground-detail 消息，引擎照办，不报错', async () => {
    const h = install();
    await h.frame(2);
    const before = h.read().materials;
    h.front!.postMessage({ type: 'br-debug', kind: 'ground-detail', strength: 0 });
    await h.frame(2);
    expect(h.read().materials).toBe(before);
    // 旧画法：调试时多 1 个；关掉就回去。
    h.front!.postMessage({ type: 'br-debug', kind: 'ground-detail', strength: 1, old: true });
    await h.frame(2);
    expect(h.read().materials).toBe(before + 1);
    h.front!.postMessage({ type: 'br-debug', kind: 'ground-detail', strength: 1 });
    await h.frame(2);
    expect(h.read().materials).toBe(before);
  });
});

describe('地面网格带的权重', () => {
  it('不传权重时网格和以前一样：贴图坐标全是 0、没有第 1、2 组；传了以后每个顶点多带五个数，位置、法线、颜色一个不变', () => {
    const { world, assets } = assetWorld();
    const materials = createMaterials(assets);
    const read = (extra: boolean) => {
      const terrain = createTerrain(world, assets, materials.ground, field, undefined, extra ? groundWeights : undefined);
      const mesh = assets.read(world.get(terrain.entities[12]!, MeshFilter).unwrap().assetHandle as never).unwrap();
      const channels = meshAttributeChannels(mesh as never) as Record<string, Float32Array | undefined>;
      terrain.dispose();
      return channels;
    };
    const plain = read(false), rich = read(true);
    expect(plain.uv!.every((v) => v === 0)).toBe(true);
    expect([plain.uv1, plain.uv2]).toEqual([undefined, undefined]);
    for (const key of ['position', 'normal', 'color'] as const) expect([key, [...rich[key]!].every((v, i) => v === plain[key]![i])]).toEqual([key, true]);
    // 第 12 块是正中那一块：每个顶点的五个数就是那一处的权重（四层加起来是 1）；颜色的透明度仍然是 1（旧材质画出来不受影响）。
    const position = rich.position!;
    for (const v of [0, 57, 1234, position.length / 3 - 1]) {
      const want = groundWeights(position[v * 3]!, position[v * 3 + 2]!);
      const got = [rich.uv![v * 2]!, rich.uv![v * 2 + 1]!, rich.uv1![v * 2]!, rich.uv1![v * 2 + 1]!, rich.uv2![v * 2]!];
      got.forEach((value, i) => expect(value).toBeCloseTo(want[i]!, 5));
      expect(rich.color![v * 4 + 3]).toBe(1);
    }
    materials.dispose();
  });
});

describe('三处的名字对得上', () => {
  const shader = readFileSync(new URL('../../materials/ground.wgsl', import.meta.url), 'utf8');

  it('ground-look.ts 算出来的每一个数，材质的参数清单里都有同名同长度的一项，反过来也是', () => {
    const values = groundValues();
    const declared = { ...GROUND_NUMBER_DEFAULTS, ...GROUND_VECTOR_DEFAULTS } as Record<string, number | readonly number[]>;
    expect(Object.keys(values).sort()).toEqual(Object.keys(declared).sort());
    for (const [name, value] of Object.entries(values)) expect([name, typeof value === 'number' ? 1 : value.length]).toEqual([name, typeof declared[name] === 'number' ? 1 : (declared[name] as readonly number[]).length]);
    // 图纸本身：五张贴图 + 这些数，默认值是“什么细节都不加”。
    const flat = { texture: 1, sampler: 2 } as never;
    const asset = groundMaterial({ paintMap: flat, grassMap: flat, soilMap: flat, stoneMap: flat, rockMap: flat }) as unknown as { parameters: { name: string; type: string }[] };
    // 引擎自己还会补一批标准材质的参数（高光、影子怎么算之类），所以只核“我们的都在、类型对”。
    const types = new Map(asset.parameters.map((p) => [p.name, p.type]));
    for (const [name, value] of Object.entries(declared)) expect([name, types.get(name)]).toEqual([name, typeof value === 'number' ? 'f32' : 'vec4']);
    for (const name of GROUND_TEXTURE_NAMES) expect([name, types.get(name)]).toEqual([name, 'texture']);
    expect([GROUND_NUMBER_DEFAULTS.detail, GROUND_NUMBER_DEFAULTS.paintKeep, GROUND_NUMBER_DEFAULTS.baseRoughness]).toEqual([0, 1, 0.95]);
  });

  it('着色器里用到的参数和贴图，名字都在清单里；清单里的每一项着色器也都用了', () => {
    const code = shader.replace(/\/\/.*$/gm, '');
    const used = new Set([...code.matchAll(/\bmaterial\.(\w+)/g)].map((m) => m[1]!));
    expect([...used].sort()).toEqual(Object.keys({ ...GROUND_NUMBER_DEFAULTS, ...GROUND_VECTOR_DEFAULTS }).sort());
    const imports = /#import forgeax_material::parameters::\{([^}]+)\}/.exec(shader)![1]!.split(',').map((name) => name.trim());
    expect(imports.sort()).toEqual(['material', ...GROUND_TEXTURE_NAMES.flatMap((name) => [name, `${name}_sampler`])].sort());
    expect(shader).toContain('#define_import_path royale::ground_surface');
  });

  it('参数名不是着色器语言的保留字（2026-12-28 踩到的：有个参数叫 macro，构建照样成功，运行时着色器报错，整个画面黑掉）', () => {
    // WGSL 规范里的保留字（不是关键字，但也不许当名字用）。
    const reserved = new Set(
      ('NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent noncopyable noperspective null nullptr of operator package packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std subroutine super target template this thread_local throw trait try type typedef typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield ' +
        'alias break case const const_assert continue continuing default diagnostic discard else enable false fn for if let loop override requires return struct switch true var while').split(' '),
    );
    const names = [...Object.keys(GROUND_NUMBER_DEFAULTS), ...Object.keys(GROUND_VECTOR_DEFAULTS), ...GROUND_TEXTURE_NAMES];
    expect(names.filter((name) => reserved.has(name))).toEqual([]);
    // 着色器里自己起的名字（let / var / fn 后面的）也不能是。
    const code = shader.replace(/\/\/.*$/gm, '');
    const own = [...code.matchAll(/\b(?:let|var|fn)\s+(\w+)/g)].map((m) => m[1]!);
    expect(own.length).toBeGreaterThan(30);
    expect(own.filter((name) => reserved.has(name))).toEqual([]);
  });

  it('写进材质的数：坡度倍数带着贴图的编码范围，铺贴是“一米几张”，转角是 cos / sin；总开关可以整体调小，不会超过 1', () => {
    const values = groundValues() as Record<string, number[]> & { detail: number };
    expect(values.bump![0]).toBeCloseTo(GROUND_LOOK.bump[0] * SLOPE_RANGE, 9);
    expect(values.tiles![2]).toBeCloseTo(1 / GROUND_LOOK.meters[2], 9);
    expect(Math.hypot(values.turnA![2]!, values.turnA![3]!)).toBeCloseTo(1, 9);
    expect(values.turnA!.slice(0, 2)).toEqual([1, 0]);
    expect(groundValues(GROUND_LOOK, 0).detail).toBe(0);
    expect(groundValues(GROUND_LOOK, 5).detail).toBe(1);
    // 四层的铺贴尺寸互不成倍数（叠在一起看不出同一个周期）。
    const meters = [...GROUND_LOOK.meters];
    for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) expect(Math.abs((meters[j]! / meters[i]!) % 1) > 0.05 || Math.abs((meters[i]! / meters[j]!) % 1) > 0.05).toBe(true);
    // 湿处不能太光（轮廓光离视线近，太光会整片泛冷光）；坡度封顶不超过 0.5。
    expect(GROUND_LOOK.wet.roughness).toBeGreaterThanOrEqual(0.55);
    expect(Math.min(...GROUND_LOOK.roughness)).toBeGreaterThanOrEqual(0.75);
    expect(GROUND_LOOK.maxSlope).toBeLessThanOrEqual(0.5);
  });

  it('资源包的编号是新的，和水面、树木淡化的不撞', () => {
    expect(new Set([GROUND_PACKAGE_ID, WATER_PACKAGE_ID, TREE_FADE_PACKAGE_ID]).size).toBe(3);
    expect(GROUND_MATERIAL_GUID).toMatch(/^[0-9a-f-]{36}$/);
  });
});

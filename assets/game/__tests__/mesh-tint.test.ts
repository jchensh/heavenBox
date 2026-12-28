/**
 * 按材质位写顶点色（mesh-tint.ts 的 tintMeshBySlot）：纯数据的测试，不建实体、不经过资产注册表。
 * 用的是真的模型文件（正式的战士文件、管线测试小人）里的蒙皮网格，用引擎自己的 glTF 解析器转成网格数据。
 * 守的是“带色副本除了多出顶点色以外，和原网格一模一样”——蒙皮的骨骼号和权重、分段、材质位一个都不能丢，否则换上去的战士会塌掉或者画不出来。
 *
 * 正式资源包里的网格是压缩过的（法线 + 切线压成一个 32 位数，蒙皮权重是 16 位整数），内存里解析出来的是没压缩的浮点数；
 * 所以另外用引擎的打包函数造一张“压缩切线 + 整型权重”的网格来测，覆盖正式包会走到的那条路。
 */
import { meshAttributeChannels, packInterleavedVertexAttributes, packMeshTangentFrame32 } from '@forgeax/engine/geometry';
import { meshIrToMeshAsset, parseGlb } from '@forgeax/engine/gltf';
import type { MeshAsset } from '@forgeax/engine/types';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MeshKit, type Rgb } from '../mesh-kit.ts';
import { tintMeshBySlot } from '../mesh-tint.ts';

const HERO = 'assets/models/characters/hero_warrior.glb';
const PROBE = 'assets/models/_test/pipeline_probe.glb';
/** 四个职业各自的 4 个网格（第 4 版，2026-12-25）。 */
const CLASS_MESHES = ['cleaver', 'bloodpact', 'gale', 'mist'].flatMap((id) => ['sign', 'weapon', 'helmet', 'armor'].map((part) => `${part}_${id}`));

type Channels = Record<string, Float32Array | Uint16Array | Uint8Array | Uint32Array | undefined>;
const channelsOf = (mesh: MeshAsset): Channels => meshAttributeChannels(mesh) as unknown as Channels;

/** 把一个 glb 文件里的网格按节点名读出来（和测试用的内存加载器同一种转法）。 */
async function loadMeshes(path: string): Promise<Map<string, MeshAsset>> {
  const bytes = readFileSync(path);
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, path);
  if (!parsed.ok) throw new Error('解析失败');
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const doc = parsed.value as any;
  const nameByIndex = new Map<number, string>();
  doc.materials.forEach((material: any, i: number) => {
    if (typeof material.name === 'string') nameByIndex.set(i, material.name);
  });
  const primitives = new Map<number, any[]>();
  for (const prim of doc.meshes) primitives.set(prim.meshIndex, [...(primitives.get(prim.meshIndex) ?? []), prim]);
  const out = new Map<string, MeshAsset>();
  for (const node of doc.nodes) {
    if (node.meshIndex === null || node.meshIndex === undefined || !primitives.has(node.meshIndex)) continue;
    const mesh = meshIrToMeshAsset(primitives.get(node.meshIndex)!, { nameByIndex });
    if (!mesh.ok) throw new Error(`网格 ${String(node.name)} 转换失败`);
    out.set(String(node.name), mesh.value as MeshAsset);
  }
  return out;
}

const f = Math.fround;
const RED: Rgb = [0.9, 0.1, 0.2];
const BLUE: Rgb = [0.05, 0.3, 1.25];

/** 核对：副本除了顶点色，别的顶点数据、索引、分段、材质位都和原网格一样。 */
function expectSameExceptColor(tinted: MeshAsset, source: MeshAsset): void {
  const a = channelsOf(tinted), b = channelsOf(source);
  expect(Object.keys(a).filter((key) => key !== 'color').sort()).toEqual(Object.keys(b).filter((key) => key !== 'color').sort());
  for (const key of Object.keys(b)) {
    if (key === 'color') continue;
    // 类型也要一样（比如蒙皮权重是 16 位整数的话，副本里还得是 16 位整数）。
    expect(a[key]!.constructor, key).toBe(b[key]!.constructor);
    expect([...a[key]!], key).toEqual([...b[key]!]);
  }
  expect([...tinted.indices!]).toEqual([...source.indices!]);
  expect(tinted.submeshes).toEqual(source.submeshes);
  expect(tinted.materialSlots).toEqual(source.materialSlots);
  expect(tinted.aabb).toEqual(source.aabb);
}

/** 每个材质位用到的顶点。 */
function verticesBySlot(mesh: MeshAsset): Set<number>[] {
  const out = mesh.materialSlots!.map(() => new Set<number>());
  for (const sub of mesh.submeshes) for (let i = sub.indexOffset; i < sub.indexOffset + sub.indexCount; i += 1) out[sub.materialSlot ?? 0]!.add(mesh.indices![i]!);
  return out;
}

describe('按材质位写顶点色（tintMeshBySlot）', () => {
  it('正式的战士文件：23 个蒙皮网格（公共 7 + 四个职业各 4）都能做带色副本——位置、法线、贴图坐标、切线、骨骼号、权重、索引、分段、材质位逐值不变，只多出顶点色；原网格没被改', async () => {
    const meshes = await loadMeshes(HERO);
    expect([...meshes.keys()].sort()).toEqual(['armor_a', 'body', 'boots_a', 'helmet_a', 'shield', 'team', 'weapon_a', ...CLASS_MESHES].sort());
    for (const [name, mesh] of meshes) {
      const before = channelsOf(mesh);
      expect(before['color'], name).toBeUndefined();
      expect(before['skinIndex'], name).toBeDefined();
      expect(before['skinWeight'], name).toBeDefined();
      const result = tintMeshBySlot(mesh, mesh.materialSlots!.map(() => RED));
      expect(result.ok, name).toBe(true);
      if (!result.ok) continue;
      expectSameExceptColor(result.value, mesh);
      const color = channelsOf(result.value)['color'] as Float32Array;
      expect(color.length).toBe((before['position'] as Float32Array).length / 3 * 4);
      // 原网格还是没有顶点色（没有就地改）。
      expect(channelsOf(mesh)['color']).toBeUndefined();
    }
  });

  it('两个材质位各上各的颜色（金属 / 镶边）：属于哪个材质位的顶点就是哪个颜色，透明度都是 1；null = 那个材质位不染（白）', async () => {
    const meshes = await loadMeshes(HERO);
    for (const name of ['weapon_a', 'helmet_a', 'armor_a', 'boots_a', ...CLASS_MESHES]) {
      const mesh = meshes.get(name)!, [part, set] = name.split('_') as [string, string], tail = set === 'a' ? '' : `_${set}`;
      // 标志件是“队伍布（雾影用自己那一块）+ 职业的金属”，别的装备都是“金属 + 镶边”。
      expect(mesh.materialSlots!.map((s) => s.slotName)).toEqual(part === 'sign' ? [set === 'mist' ? 'team_cloth_mist' : 'team_cloth', `gear_metal${tail}`] : [`gear_metal${tail}`, `gear_trim${tail}`]);
      const slots = verticesBySlot(mesh);
      // 美术导出的两个材质位不共用顶点。
      for (const vertex of slots[0]!) expect(slots[1]!.has(vertex)).toBe(false);
      const both = tintMeshBySlot(mesh, [RED, BLUE]);
      const metalOnly = tintMeshBySlot(mesh, [RED, null]);
      expect(both.ok && metalOnly.ok).toBe(true);
      if (!both.ok || !metalOnly.ok) continue;
      const colorBoth = channelsOf(both.value)['color'] as Float32Array, colorMetal = channelsOf(metalOnly.value)['color'] as Float32Array;
      const at = (color: Float32Array, vertex: number) => [...color.subarray(vertex * 4, vertex * 4 + 4)];
      for (const vertex of slots[0]!) {
        expect(at(colorBoth, vertex)).toEqual([f(RED[0]), f(RED[1]), f(RED[2]), 1]);
        expect(at(colorMetal, vertex)).toEqual([f(RED[0]), f(RED[1]), f(RED[2]), 1]);
      }
      for (const vertex of slots[1]!) {
        expect(at(colorBoth, vertex)).toEqual([f(BLUE[0]), f(BLUE[1]), f(BLUE[2]), 1]);
        expect(at(colorMetal, vertex)).toEqual([1, 1, 1, 1]);
      }
      // 没给颜色的材质位（数组短了）也按不染算。
      const short = tintMeshBySlot(mesh, [RED]);
      expect(short.ok && [...(channelsOf(short.value)['color'] as Float32Array)]).toEqual([...colorMetal]);
    }
  });

  it('管线测试小人的网格同样能做（它的武器和头盔也是“金属 + 镶边”两个材质位）', async () => {
    const meshes = await loadMeshes(PROBE);
    for (const name of ['weapon_a', 'helmet_a', 'team', 'body']) {
      const mesh = meshes.get(name)!;
      const result = tintMeshBySlot(mesh, mesh.materialSlots!.map((_, i) => (i === 0 ? RED : BLUE)));
      expect(result.ok, name).toBe(true);
      if (result.ok) expectSameExceptColor(result.value, mesh);
    }
  });

  it('原网格已经有顶点色：是“原来的 × 新的”（float32 相乘），透明度不动；不是整个盖掉', () => {
    const kit = new MeshKit();
    kit.tri([0, 0, 0], [1, 0, 0], [0, 0, 1], [0.5, 0.25, 0.8], [0, 1, 0], 0.4);
    kit.tri([0, 1, 0], [1, 1, 0], [0, 1, 1], [0.3, 0.9, 0.1], [0, 1, 0], 0.7);
    const mesh = kit.toMeshAsset();
    const result = tintMeshBySlot(mesh, [BLUE]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const before = channelsOf(mesh)['color'] as Float32Array, after = channelsOf(result.value)['color'] as Float32Array;
    for (let i = 0; i < before.length; i += 4) {
      for (let k = 0; k < 3; k += 1) expect(after[i + k]).toBe(f(f(before[i + k]!) * f(BLUE[k]!)));
      expect(after[i + 3]).toBe(before[i + 3]);
    }
    // 和 MeshKit.tintRgba（品质光用的那条路）算出来的逐位相同：两条路是同一个乘法。
    const viaKit = new MeshKit();
    viaKit.tri([0, 0, 0], [1, 0, 0], [0, 0, 1], [0.5, 0.25, 0.8], [0, 1, 0], 0.4);
    viaKit.tri([0, 1, 0], [1, 1, 0], [0, 1, 1], [0.3, 0.9, 0.1], [0, 1, 0], 0.7);
    expect([...after]).toEqual([...new Float32Array(viaKit.tintRgba(BLUE, 1).colors)]);
    expectSameExceptColor(result.value, mesh);
  });

  it('同一个顶点被两个要染不同颜色的材质位共用：做不了，报失败（不悄悄染错）；两边颜色一样、或者都不染，就没问题', () => {
    const kit = new MeshKit();
    // 两个三角形共用 0、1 号顶点。
    for (const p of [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]] as const) kit.vert(p, [0, 1, 0], [1, 1, 1]);
    kit.indices.push(0, 1, 2, 1, 0, 3);
    const base = kit.toMeshAsset();
    const shared = {
      ...base,
      submeshes: [
        { ...base.submeshes[0]!, indexOffset: 0, indexCount: 3, materialSlot: 0 },
        { ...base.submeshes[0]!, indexOffset: 3, indexCount: 3, materialSlot: 1 },
      ],
      materialSlots: [{ slotName: 'gear_metal' }, { slotName: 'gear_trim' }],
    } as unknown as MeshAsset;
    const clash = tintMeshBySlot(shared, [RED, BLUE]);
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.error).toContain('共用');
    expect(tintMeshBySlot(shared, [RED, null]).ok).toBe(false);
    expect(tintMeshBySlot(shared, [RED, RED]).ok).toBe(true);
    expect(tintMeshBySlot(shared, [null, null]).ok).toBe(true);
  });

  it('压缩过的蒙皮网格（法线 + 切线压成一个 32 位数、蒙皮权重是 16 位整数，正式资源包里是这种）：照样能做，骨骼号和整型权重原样保留，分段和材质位不丢', async () => {
    const source = (await loadMeshes(HERO)).get('weapon_a')!;
    const channels = channelsOf(source);
    const count = (channels['position'] as Float32Array).length / 3;
    // 权重从浮点数改成 16 位整数（0～65535 表示 0～1），再用引擎的打包函数重新排成顶点数据。
    const weights = Uint16Array.from(channels['skinWeight'] as Float32Array, (w) => Math.round(w * 65535));
    const attributes = { ...channels, skinWeight: weights } as never;
    const packed = packInterleavedVertexAttributes(attributes, count);
    expect(packed.ok).toBe(true);
    if (!packed.ok) return;
    const integer = { ...source, attributeStorage: undefined, vertices: packed.value.vertices, attributes } as unknown as MeshAsset;
    // 再把法线 + 切线压成一个 32 位数。
    const framed = packMeshTangentFrame32(integer);
    expect(framed.ok).toBe(true);
    if (!framed.ok) return;
    const compressed = framed.value as MeshAsset;
    expect(compressed.attributes.tangentFrame).toBeDefined();
    expect(compressed.attributes.normal).toBeUndefined();
    expect(channelsOf(compressed)['skinWeight']).toBeInstanceOf(Uint16Array);

    const result = tintMeshBySlot(compressed, [RED, BLUE]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const before = channelsOf(compressed), after = channelsOf(result.value);
    // 骨骼号、权重：类型和数值都不变（还是 16 位整数）。
    expect(after['skinIndex']!.constructor).toBe(before['skinIndex']!.constructor);
    expect([...after['skinIndex']!]).toEqual([...before['skinIndex']!]);
    expect(after['skinWeight']).toBeInstanceOf(Uint16Array);
    expect([...after['skinWeight']!]).toEqual([...before['skinWeight']!]);
    // 位置、贴图坐标不变；法线和切线等于从压缩值解出来的方向（副本里可以是解开的浮点数，方向一样）。
    for (const key of ['position', 'uv', 'normal', 'tangent']) expect([...after[key]!], key).toEqual([...before[key]!]);
    expect([...result.value.indices!]).toEqual([...compressed.indices!]);
    expect(result.value.submeshes).toEqual(compressed.submeshes);
    expect(result.value.materialSlots).toEqual(compressed.materialSlots);
    // 颜色按材质位上对了。
    const slots = verticesBySlot(compressed);
    const color = after['color'] as Float32Array;
    for (const vertex of slots[0]!) expect([...color.subarray(vertex * 4, vertex * 4 + 4)]).toEqual([f(RED[0]), f(RED[1]), f(RED[2]), 1]);
    for (const vertex of slots[1]!) expect([...color.subarray(vertex * 4, vertex * 4 + 4)]).toEqual([f(BLUE[0]), f(BLUE[1]), f(BLUE[2]), 1]);
  });

  it('读不出位置数据的网格：报失败，不抛错', () => {
    const broken = { kind: 'mesh', vertices: new Float32Array(0), indices: new Uint16Array(0), attributes: {}, submeshes: [], materialSlots: [] } as unknown as MeshAsset;
    const result = tintMeshBySlot(broken, [RED]);
    expect(result.ok).toBe(false);
  });
});

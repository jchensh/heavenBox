/**
 * 环境试验套件的文件本身（assets/models/_test/env_probe_{forest,plains,ruins,throne}.glb）：
 * 用引擎自己的 glTF 解析器读它们，节点名、材质、贴图坐标、裁切材质、故意埋的那几个不规范都在；磁盘上的字节就是生成器现在生成的字节。
 * 文件是怎么来的、埋了什么，见 tools/env-probe-kits.mjs。程序怎么兜住这些不规范，在 env-kit.test.ts 里测。
 */
import { meshIrToMeshAsset, parseGlb, toMaterialAsset } from '@forgeax/engine/gltf';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { envRuleNodes } from '../env-rules.ts';
import { ENV_PROBE_PLAINS, ENV_PROBE_RUINS, ENV_PROBE_THRONE, ENV_PROBES, importedWithEnvProbes, importedWithForestProbe, loadProbeTools } from './env-probe-tools.ts';

const FOREST = '_test/env_probe_forest.glb';
const read = (file: string): Uint8Array => new Uint8Array(readFileSync(`assets/models/${file}`));


/* eslint-disable @typescript-eslint/no-explicit-any */
async function parse(bytes: Uint8Array): Promise<any> {
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, FOREST);
  if (!parsed.ok) throw new Error(`解析失败：${String((parsed.error as { code?: unknown }).code)}`);
  return parsed.value;
}

/** 解开生成器写的 PNG（8 位 RGBA、每行不做过滤），返回像素（每 4 个数一个）。 */
function pngPixels(png: Uint8Array): Uint8Array {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const size = view.getUint32(16);
  const parts: Uint8Array[] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const row = y * (1 + size * 4);
    if (raw[row] !== 0) throw new Error('这一行用了过滤，这个小解码器读不了');
    out.set(raw.subarray(row + 1, row + 1 + size * 4), y * size * 4);
  }
  return out;
}

describe('环境试验套件（古林）的文件', () => {
  it('清单给古林槽位配的就是这个文件；生成器做了古林、原野、废堡、王座四个（断崖推迟了，没有）；磁盘上的字节和生成器生成的逐字节相同', async () => {
    const tools = await loadProbeTools();
    expect(tools.ENV_PROBE_FILES).toEqual({ forest: FOREST, plains: ENV_PROBE_PLAINS, ruins: ENV_PROBE_RUINS, throne: ENV_PROBE_THRONE });
    expect(MODEL_MANIFEST.debug.envProbeFiles).toEqual({ 'env.forest_kit': FOREST, 'env.plains_kit': ENV_PROBE_PLAINS, 'env.ruins_kit': ENV_PROBE_RUINS, 'env.throne_landmark': ENV_PROBE_THRONE });
    const built = tools.buildEnvProbeGlb('forest');
    expect(Buffer.compare(Buffer.from(built), Buffer.from(read(FOREST)))).toBe(0);
    // 同样的输入永远得到同样的字节。
    expect(Buffer.compare(Buffer.from(tools.buildEnvProbeGlb('forest')), Buffer.from(built))).toBe(0);
    // 只给测试用的选项真的会改变输出（不是摆设）。
    expect(Buffer.compare(Buffer.from(tools.buildEnvProbeGlb('forest', { shiftOak: [12, 0, 0] })), Buffer.from(built))).not.toBe(0);
    expect(() => tools.buildEnvProbeGlb('cliff')).toThrow('没有这个试验套件');
    expect(() => tools.buildEnvProbeGlb('toString')).toThrow('没有这个试验套件');
  });

  it('开关关着的时候（默认）：试验套件没有入库——磁盘上没有它的 .meta.json，索引里也没有它', () => {
    // 这一条守的是“上屏验证完要收拾干净”：入了库的模型每次构建都会被烘进游戏包。实测（2026-12-22）试验套件带来的两种新材质
    // 让构建多花约 30 秒，整个构建从 130 秒涨到 165 秒，超过预览工具（forgeax_run_current_game）“构建 + 起预览”一共 150 秒的上限，预览就起不来了。
    // 收拾的办法见 assets/models/manifest.ts 里开关旁边的说明：改回空 → 删 .meta.json → 再跑一次 node tools/models-sync.mjs。
    expect(MODEL_MANIFEST.debug.envProbe).toEqual([]);
    const leftovers = readdirSync('assets/models/_test').filter((name) => /^env_probe_.*\.meta\.json$/.test(name));
    expect(leftovers).toEqual([]);
    expect(Object.keys(IMPORTED_MODELS).filter((file) => file.includes('env_probe_'))).toEqual([]);
    for (const probe of Object.values(ENV_PROBES)) expect(existsSync(`assets/models/${probe.file}`), probe.file).toBe(true);
  });

  it('节点：8 个带网格的 + 1 个空的分组；每个网格、每个材质都有唯一的名字', async () => {
    const doc = await parse(read(FOREST));
    const names: string[] = doc.nodes.map((n: any) => n.name);
    expect(names).toEqual(['oak_a', 'oak_c', 'mossrock_a', 'mossrock_b', 'props_group', 'bush_a', 'scratch_thing', 'fern_a', 'mushrooms_a']);
    // 别的测试用的那份“假装已经入库”的索引（env-probe-tools.ts）里写的节点和材质，和文件里的一样。
    const pretend = importedWithForestProbe()[FOREST]!;
    expect([...pretend.nodes]).toEqual(names);
    expect(Object.keys(pretend.materials)).toEqual(doc.materials.map((m: any) => m.name));
    expect(Object.keys(pretend.clips)).toEqual([]);
    expect(doc.nodes.filter((n: any) => n.meshIndex !== null).map((n: any) => n.name)).toEqual(['oak_a', 'oak_c', 'mossrock_a', 'mossrock_b', 'bush_a', 'scratch_thing', 'fern_a', 'mushrooms_a']);
    // 入库时网格按“mesh:<网格名>”认：没名字或重名会互相顶掉。
    const meshNames = new Map<number, string>();
    for (const prim of doc.meshes) meshNames.set(prim.meshIndex, prim.name);
    expect([...meshNames.values()]).toEqual(['oak_a', 'oak_c', 'mossrock_a', 'mossrock_b', 'bush_a', 'scratch_thing', 'fern_a', 'mushrooms_a']);
    expect(new Set(meshNames.values()).size).toBe(8);
    expect(doc.materials.map((m: any) => m.name)).toEqual(['forest', 'forest_leaf']);
    // 没有骨骼、没有动画。
    expect([doc.skeletons.length, doc.animationClips.length]).toEqual([0, 0]);
  });

  it('每个图元都带法线和贴图坐标；转成引擎网格以后有包围盒和自动算出来的切线', async () => {
    const doc = await parse(read(FOREST));
    const byMesh = new Map<number, any[]>();
    for (const prim of doc.meshes) {
      expect(prim.normals.length).toBe(prim.positions.length);
      expect(prim.texcoord0.length).toBe((prim.positions.length / 3) * 2);
      byMesh.set(prim.meshIndex, [...(byMesh.get(prim.meshIndex) ?? []), prim]);
    }
    const nameByIndex = new Map<number, string>([[0, 'forest'], [1, 'forest_leaf']]);
    for (const prims of byMesh.values()) {
      const mesh = meshIrToMeshAsset(prims, { nameByIndex }).unwrap() as any;
      expect(mesh.aabb).toHaveLength(6);
      expect(Object.keys(mesh.attributes)).toEqual(['position', 'normal', 'uv', 'tangent']);
    }
  });

  it('材质：forest 带底色贴图和法线贴图（法线贴图不是平的）；forest_leaf 是透明度裁切 + 双面，影子通道也是双面', async () => {
    const doc = await parse(read(FOREST));
    const [forest, leaf] = doc.materials;
    expect(forest.baseColorTexture).toEqual({ texture: 0, sampler: 0 });
    expect(forest.normalTexture).toEqual({ texture: 1, sampler: 0 });
    expect(forest.alphaMode ?? 'OPAQUE').toBe('OPAQUE');
    expect(leaf).toMatchObject({ alphaMode: 'MASK', alphaCutoff: 0.5, doubleSided: true, baseColorTexture: { texture: 2, sampler: 0 } });
    expect(doc.images).toHaveLength(3);
    for (const image of doc.images) expect(image.mimeType).toBe('image/png');
    const asset = toMaterialAsset(leaf) as any;
    const passes: any[] = asset.passes;
    expect(passes.map((p) => p.name)).toEqual(['Forward', 'Deferred', 'ShadowCaster']);
    // 裁切材质排在不透明之后（2450），三个通道都不剔背面。
    expect(passes.every((p) => p.renderState.cullMode === 'none')).toBe(true);
    expect(passes[0].renderState.queue).toBe(2450);
    expect(asset.parameters.find((p: any) => p.name === 'alphaCutoff')).toBeDefined();
    // 法线贴图不是平的：解开 PNG 看，至少有两种不同的法线方向，而且都不是正对外的 (128, 128, 255)。
    const normals = pngPixels(doc.images[1].source.bytes.value as Uint8Array);
    const kinds = new Set<string>();
    for (let i = 0; i < normals.length; i += 4) kinds.add(`${normals[i]},${normals[i + 1]},${normals[i + 2]}`);
    expect(kinds.size).toBe(4);
    expect(kinds.has('128,128,255')).toBe(false);
    // 树叶贴图：一半的格子是镂空的（透明度 0），其余不透明。
    const leaves = pngPixels(doc.images[2].source.bytes.value as Uint8Array);
    let holes = 0;
    for (let i = 3; i < leaves.length; i += 4) {
      expect([0, 255]).toContain(leaves[i]);
      if (leaves[i] === 0) holes += 1;
    }
    expect(holes).toBe(leaves.length / 4 / 2);
  });

  it('故意埋的不规范都在文件里', async () => {
    const doc = await parse(read(FOREST));
    const node = (name: string) => doc.nodes.find((n: any) => n.name === name);
    const box = (name: string) => {
      const index = node(name).meshIndex;
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const prim of doc.meshes.filter((p: any) => p.meshIndex === index)) {
        for (let i = 0; i < prim.positions.length; i += 1) {
          min[i % 3] = Math.min(min[i % 3]!, prim.positions[i]);
          max[i % 3] = Math.max(max[i % 3]!, prim.positions[i]);
        }
      }
      return { min, max };
    };
    const prims = (name: string) => doc.meshes.filter((p: any) => p.meshIndex === node(name).meshIndex);
    // 节点带平移：各件在文件里排成一排。
    expect(node('oak_a').transform.translation).toEqual([10, 0, 0]);
    expect(node('mossrock_b').transform.translation).toEqual([40, 0, 0]);
    // 缺节点：规则表要 oak_b，文件里没有。
    expect(envRuleNodes('env.forest_kit')).toContain('oak_b');
    expect(node('oak_b')).toBeUndefined();
    // 一个网格两个材质：橡树 = 树干（forest）+ 树叶（forest_leaf）。
    expect(prims('oak_a').map((p: any) => p.materialIndex)).toEqual([0, 1]);
    expect(prims('oak_c').map((p: any) => p.materialIndex)).toEqual([0, 1]);
    // 橡树的原点在底部中心、树干连板根的四角离中心 0.7 米（规格的占地半径）；oak_a 4.75 米，oak_c 6 米（超过 5 米限高）。
    expect(box('oak_a').min[1]).toBe(0);
    expect(box('oak_a').max[1]).toBeCloseTo(4.75, 5);
    expect(box('oak_c').max[1]).toBeCloseTo(6, 5);
    const trunk = prims('oak_a')[0];
    let reach = 0;
    for (let i = 0; i < trunk.positions.length; i += 3) reach = Math.max(reach, Math.hypot(trunk.positions[i], trunk.positions[i + 2]));
    expect(reach).toBeCloseTo(0.7, 3);
    // 苔石 a：节点带旋转和缩放，顶点整体偏在 (3, 0, 1) 一带（原点在包围盒外面）。
    expect(node('mossrock_a').transform.scale).toEqual([2, 2, 2]);
    expect(node('mossrock_a').transform.rotation).toEqual([0, expect.closeTo(Math.SQRT1_2, 9), 0, expect.closeTo(Math.SQRT1_2, 9)]);
    expect(box('mossrock_a').min[0]).toBeGreaterThan(2);
    expect(box('mossrock_a').min[2]).toBeGreaterThan(0.4);
    // 苔石 b：6 米高、1.2 米见方的尖柱。
    expect(box('mossrock_b')).toEqual({ min: [expect.closeTo(-0.6, 5), 0, expect.closeTo(-0.6, 5)], max: [expect.closeTo(0.6, 5), 6, expect.closeTo(0.6, 5)] });
    // 灌木：原点在几何中心；不是顶层节点（挂在 props_group 下面）。
    expect(box('bush_a').min[1]).toBeCloseTo(-0.35, 5);
    expect(box('bush_a').max[1]).toBeCloseTo(0.35, 5);
    expect(node('props_group').children).toEqual([doc.nodes.indexOf(node('bush_a'))]);
    expect(node('props_group').meshIndex).toBeNull();
    // 规则表不认识的节点。
    expect(node('scratch_thing').meshIndex).not.toBeNull();
    expect(envRuleNodes('env.forest_kit')).not.toContain('scratch_thing');
    // 小件：蕨 1.4 米高（超过小件的 1 米限高）；规则表要 fern_b，文件里没有；蘑菇不到 0.4 米。
    expect(box('fern_a').max[1]).toBeCloseTo(1.4, 5);
    expect(envRuleNodes('env.forest_kit')).toContain('fern_b');
    expect(node('fern_b')).toBeUndefined();
    expect(box('mushrooms_a').max[1]).toBeLessThan(0.4);
    expect(box('mushrooms_a').min[1]).toBe(0);
  });
});

describe('环境试验套件（原野 / 废堡 / 王座）的文件', () => {
  const load = async (file: string) => {
    const bytes = read(file);
    const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, file);
    if (!parsed.ok) throw new Error(`解析失败：${String((parsed.error as { code?: unknown }).code)}`);
    const doc = parsed.value as any;
    const node = (name: string) => doc.nodes.find((n: any) => n.name === name);
    const prims = (name: string) => doc.meshes.filter((p: any) => p.meshIndex === node(name).meshIndex);
    const box = (name: string) => {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const prim of prims(name)) {
        for (let i = 0; i < prim.positions.length; i += 1) {
          min[i % 3] = Math.min(min[i % 3]!, prim.positions[i]);
          max[i % 3] = Math.max(max[i % 3]!, prim.positions[i]);
        }
      }
      return { min, max };
    };
    return { doc, node, prims, box };
  };

  it('每个文件：磁盘上的字节和生成器生成的逐字节相同；节点和材质的名字就是“假装已入库”的那份索引里写的；每个网格、材质名字唯一；每个图元带法线和贴图坐标', async () => {
    const tools = await loadProbeTools();
    const pretend = importedWithEnvProbes();
    for (const probe of Object.values(ENV_PROBES)) {
      expect(Buffer.compare(Buffer.from(tools.buildEnvProbeGlb(probe.kit)), Buffer.from(read(probe.file))), probe.file).toBe(0);
      const { doc } = await load(probe.file);
      expect(doc.nodes.map((n: any) => n.name), probe.file).toEqual([...pretend[probe.file]!.nodes]);
      expect(doc.materials.map((m: any) => m.name), probe.file).toEqual(Object.keys(pretend[probe.file]!.materials));
      const meshNames = new Map<number, string>();
      for (const prim of doc.meshes) {
        meshNames.set(prim.meshIndex, prim.name);
        expect(prim.normals.length).toBe(prim.positions.length);
        expect(prim.texcoord0.length).toBe((prim.positions.length / 3) * 2);
      }
      expect(new Set(meshNames.values()).size).toBe(meshNames.size);
      expect([...meshNames.values()].every((name) => typeof name === 'string' && name.length > 0)).toBe(true);
      expect(new Set(doc.materials.map((m: any) => m.name)).size).toBe(doc.materials.length);
      // 主材质带底色和（不是平的）法线贴图；没有骨骼、没有动画。
      expect(doc.materials[0].baseColorTexture).toBeDefined();
      expect(doc.materials[0].normalTexture).toBeDefined();
      expect([doc.skeletons.length, doc.animationClips.length]).toEqual([0, 0]);
    }
    // 四个文件的材质名互不相同（照规格：forest / plains / ruins / throne 各自的）。
    const all = Object.values(ENV_PROBES).flatMap((probe) => Object.keys(pretend[probe.file]!.materials));
    expect(all).toEqual(['forest', 'forest_leaf', 'plains', 'plains_leaf', 'ruins', 'ruins_leaf', 'ruins_cloth', 'throne', 'throne_glow']);
  });

  it('原野：两款 4 米高的桦树（树干 + 裁切双面的树叶）、石冢；多带一个规则表里关着的立石', async () => {
    const { doc, box, prims } = await load(ENV_PROBE_PLAINS);
    expect(box('birch_a').max[1]).toBeCloseTo(4, 5);
    expect(box('birch_b').max[1]).toBeCloseTo(4, 5);
    expect(prims('birch_a').map((p: any) => p.materialIndex)).toEqual([0, 1]);
    expect(doc.materials[1]).toMatchObject({ name: 'plains_leaf', alphaMode: 'MASK', doubleSided: true });
    expect(box('cairn_a').max[1]).toBeCloseTo(1.9, 5);
    expect(envRuleNodes('env.plains_kit')).toEqual(['birch_a', 'birch_b', 'cairn_a']);
    expect(box('menhir_a').max[1]).toBeCloseTo(3, 5);
  });

  it('废堡：故意没有 arch_a；整柱 5.5 米高（超过废墟部件的限高）；火盆的顶点整体偏了 (5, 0, 2)；旗是旗杆 + 裁切双面的旗面；断墙沿 X 长 4 米', async () => {
    const { doc, node, box, prims } = await load(ENV_PROBE_RUINS);
    expect(envRuleNodes('env.ruins_kit')).toContain('arch_a');
    expect(node('arch_a')).toBeUndefined();
    // 规则表要用的另外 11 个节点文件里都有。
    for (const name of envRuleNodes('env.ruins_kit').filter((n) => n !== 'arch_a')) expect(node(name), name).toBeDefined();
    expect(box('pillar_whole_a').max[1]).toBeCloseTo(5.5, 5);
    expect(box('brazier_a').min[0]).toBeGreaterThan(4);
    expect(box('brazier_a').min[2]).toBeGreaterThan(1);
    expect(prims('banner_a').map((p: any) => p.materialIndex)).toEqual([0, 2]);
    expect(doc.materials[2]).toMatchObject({ name: 'ruins_cloth', alphaMode: 'MASK', doubleSided: true });
    expect(doc.materials[1]).toMatchObject({ name: 'ruins_leaf', alphaMode: 'MASK', doubleSided: true });
    expect([box('wall_straight_a').min[0], box('wall_straight_a').max[0]]).toEqual([-2, 2]);
    expect(box('wall_straight_a').max[1]).toBeCloseTo(3.2, 5);
    // 转角：包围盒 1.6 米见方、以原点为中心；塔基 3.5 米见方（四角离中心约 2.5 米 = 直径 5 米）、高 3 米。
    expect([box('wall_corner_a').min[0], box('wall_corner_a').max[0], box('wall_corner_a').min[2], box('wall_corner_a').max[2]]).toEqual([expect.closeTo(-0.8, 5), expect.closeTo(0.8, 5), expect.closeTo(-0.8, 5), expect.closeTo(0.8, 5)]);
    expect(Math.hypot(box('tower_base_a').max[0]!, box('tower_base_a').max[2]!)).toBeCloseTo(2.47, 1);
    expect(box('tower_base_a').max[1]).toBeCloseTo(3, 5);
    expect(box('frostpine_a').max[1]).toBeCloseTo(4.5, 5);
    // 各件在文件里排成一排（节点带平移）。
    expect(node('rubble_b').transform.translation[0]).toBeGreaterThan(50);
  });

  it('王座：断拱 9 米、王座 6 米、宝藏堆 1.2 米、方尖碑 5 米；王座和方尖碑带发光件（throne_glow 有自发光）；多带一个规则表里关着的 floor_cracks', async () => {
    const { doc, box, prims } = await load(ENV_PROBE_THRONE);
    expect(box('arch_ring_segment').max[1]).toBeCloseTo(9, 5);
    expect(box('throne').max[1]).toBeCloseTo(6, 5);
    expect(box('hoard').max[1]).toBeCloseTo(1.2, 5);
    expect(box('obelisk').max[1]).toBeCloseTo(5, 5);
    // 宝藏堆四角离中心约 2.5 米（直径 5 米）。
    expect(Math.hypot(box('hoard').max[0]!, box('hoard').max[2]!)).toBeCloseTo(2.47, 1);
    expect(prims('throne').map((p: any) => p.materialIndex)).toEqual([0, 1]);
    expect(prims('obelisk').map((p: any) => p.materialIndex)).toEqual([0, 1]);
    expect(prims('hoard').map((p: any) => p.materialIndex)).toEqual([0]);
    expect(doc.materials[1].name).toBe('throne_glow');
    expect([...doc.materials[1].emissiveFactor].some((v: number) => v > 0)).toBe(true);
    expect(envRuleNodes('env.throne_landmark')).toEqual(['throne', 'hoard', 'arch_ring_segment', 'obelisk']);
    expect(box('floor_cracks').max[1]).toBeLessThan(0.05);
  });
});

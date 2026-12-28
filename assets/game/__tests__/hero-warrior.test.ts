/**
 * 人类战士（assets/models/characters/hero_warrior.glb）的专门测试。
 * 第 2 版（2026-12-16 接入）是在 Blender 里做的：合规的身体 + 队伍布（裙片和盾）+ 甲套装备 4 件（短剑 / 头盔 / 铠甲 / 靴子）；
 * 第 3 版（2026-12-25）只在第 2 版后面接了 4 段职业动作（突进 / 直劈 / 横扫 / 施法），别的一个字节没动。
 * 第 4 版（2026-12-25）在第 3 版后面接了四个职业的装束（每个职业：标志件 / 武器 / 头盔 / 铠甲 4 个节点、2 个材质、一套 1024 图集），
 * 并把队伍布里的盾拆成单独的节点 shield；身体、甲套装备、骨架、10 段动作一个字节没动。
 * 第 5 版（2026-12-28）在第 4 版后面接了逐风两条飘带自己的 6 根骨骼（每条 3 节，挂在 spine2 下）和它们在 10 段动作里的转动，
 * 雾影的斗篷换成带细褶的贴图（多 1 个材质 team_cloth_mist）；旧的 32 根骨骼、旧的动作曲线、网格的形状一个字节没动。
 * 现在的文件就是 assets/models/_test/hero_warrior_v5.glb 原样拷过来的（报告见同目录的 hero_warrior_v2 ～ v5.report.md）。
 * 这里把“现在到底是什么样”钉住：换成下一版文件时这里会有测试失败，正好逐条重新核对。
 *
 * 六层：
 *  1. 文件本身：节点 / 材质 / 贴图 / 骨骼的名字和数量、三角面数、谁挂在哪根骨骼上——全部对照 docs/asset-list.md 的约定；
 *  2. 清单 / 索引（纯数据）：槽位用上了这个文件，四个职业的装束都在，缺的只剩乙套、丙套的 8 个装备节点；10 段动作的名字和时长；
 *  3. 运行时（真的引擎 World，没有渲染器）：用引擎自己的蒙皮算法（骨骼世界矩阵 × 逆绑定矩阵，再按权重混合——
 *     和显卡上做的是同一个算式）把顶点算出来，核对身高 1.8 米、脚踩在地上、脸朝移动方向；8 个人的队伍布各染各的颜色；
 *     装备穿上 / 脱下时节点显示 / 隐藏、按品质染色；“变强了”整个人鼓一下；模型用不了时占位木偶回来；剑跟着右手的挂点走；
 *  4. 动作的实测值：跑步的步幅（决定脚滑不滑）、出手的方向、落不落地（回旋斩、倒地）；
 *  5. 4 段职业动作：命中那一刻剑在哪、根骨骼动没动、踩住的脚滑没滑、首尾接不接得上（直接从文件里的动作数据算）；
 *  6. 四个职业的装束穿在身上：站着、跑着时标志件和武器在哪、拖不拖地、有没有飘走。换装规则本身在 class-dress.test.ts。
 *  7. 逐风的飘带：倒地后贴着地面和身体、不再竖着；站着和跑着真的在飘、循环接得上；边跑边打时跟着上半身，不会甩到身前。
 *
 * 这里证明不了的：画面上实际的样子（贴图、染色后的明暗、法线、衬甲从铠甲里露出来多少）、帧率、动作好不好看。要靠构建后截图 / 真人看。
 * 加载用的是 glb-memory-source.ts 的内存加载器（不解贴图、不经过资源包）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { MeshFilter, MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { createMatch } from '../../sim/match.ts';
import { CLASS_IDS } from '../../sim/config.ts';
import type { ClassId, MatchState, Slot } from '../../sim/types.ts';
import { ActorView, MAJOR_REALM_POP, POWER_POP_SECONDS, powerPopScale } from '../actor-view.ts';
import { createBudgetWatch } from '../budget-watch.ts';
import { buildClipTable, ClipDriver, missingStates, oneShotSeconds } from '../clip-map.ts';
import { createMaterials } from '../materials.ts';
import { HERO_LABEL_HEIGHT } from '../hero-model.ts';
import { HERO_DEATH_LINGER, heroTintCompare } from '../model-hero-layer.ts';
import type { ModelInstance } from '../model-instance.ts';
import { acquireModelRegistry, tintColor } from '../model-registry.ts';
import { resolveSlot, slotReport } from '../model-slots.ts';
import { wornRarity } from '../rarity-look.ts';
import { SELF_LOOK, setSelfLook } from '../self-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { newItem } from './loot-fixtures.ts';
import { expectGearLook, gearTierOf } from './gear-look.ts';
import { giveClass } from './class-fixtures.ts';
import { asVertexColor, nodeSlotColors } from './node-colors.ts';
import { measureSkinned, skinnedVertex, type SkinnedDoc } from './skin-measure.ts';

const HERO = 'characters/hero_warrior.glb';
const HERO_PATH = `assets/models/${HERO}`;
/** 约定的名字（docs/asset-list.md 3.2）：没有职业的人带着的 7 个带网格的节点、公共的 4 个材质、4 根挂点骨骼。 */
const MESH_NODES = ['armor_a', 'body', 'boots_a', 'helmet_a', 'shield', 'team', 'weapon_a'];
/** 四个职业的装束：每个职业 4 个节点、2 个材质。 */
const PARTS = ['sign', 'weapon', 'helmet', 'armor'];
const CLASS_NODES = CLASS_IDS.flatMap((id) => PARTS.map((part) => `${part}_${id}`));
const CLASS_MATERIALS = CLASS_IDS.flatMap((id) => [`gear_metal_${id}`, `gear_trim_${id}`]);
const GEAR_NODES = ['weapon_a', 'helmet_a', 'armor_a', 'boots_a'];
const MATERIALS = ['body', 'gear_metal', 'gear_trim', 'team_cloth'];
/** 雾影的斗篷自己的那块布（贴图里画着细褶；底色一样是近白的中性灰，照样靠顶点色染队伍色）。 */
const MIST_CLOTH = 'team_cloth_mist';
const ALL_MATERIALS = [...MATERIALS, ...CLASS_MATERIALS, MIST_CLOTH];
/** 逐风两条飘带自己的骨骼：左右各 3 节，第 1 节挂在 spine2 下，后一节挂在前一节下。 */
const RIBBONS = ['l', 'r'].flatMap((side) => [1, 2, 3].map((k) => `ribbon_${side}${k}`));
const SOCKETS = ['socket_back', 'socket_head', 'socket_shield_l', 'socket_weapon_r'];
/** 不穿装备时看得见的部分。 */
const BARE = ['body', 'team', 'shield'];
const GEAR_SLOTS: readonly Slot[] = ['weapon', 'helmet', 'armor', 'boots'];
/** 三角面上限（规格 2.4）和这一版的实际数。 */
const TRIANGLE_CAPS: Record<string, number> = { body: 5000, team: 700, shield: 500, weapon_a: 600, helmet_a: 900, armor_a: 2500, boots_a: 800 };
const TRIANGLES: Record<string, number> = { body: 4576, team: 144, shield: 424, weapon_a: 506, helmet_a: 760, armor_a: 2114, boots_a: 740 };
/** 职业装束：标志件 / 武器 / 头盔 / 铠甲的上限和实际数。 */
const CLASS_CAPS = [2200, 900, 900, 2500];
const CLASS_TRIANGLES: Record<ClassId, readonly number[]> = { cleaver: [1857, 295, 643, 2072], bloodpact: [2120, 895, 890, 2439], gale: [1512, 840, 464, 1434], mist: [2128, 204, 390, 988] };
const DT = 1 / 60;
const heroBytes = (): Uint8Array => new Uint8Array(readFileSync(HERO_PATH));

const cleanups: (() => void)[] = [];
// 这个文件量的是模型原本的尺寸和颜色：先关掉“主角放大、提亮”（最后一组单独测它）。
beforeEach(() => setSelfLook(false));
afterEach(() => {
  setSelfLook(true);
  for (const fn of cleanups.splice(0).reverse()) fn();
});

interface GltfTextureRef { index: number }
interface GltfJson {
  asset: { generator?: string };
  extensionsUsed?: string[];
  scenes: { name?: string; nodes: number[] }[];
  nodes: { name?: string; mesh?: number; skin?: number; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[] }[];
  meshes: { name?: string; primitives: { attributes: Record<string, number>; indices: number; material: number }[] }[];
  accessors: { count: number }[];
  skins: { name?: string; joints: number[] }[];
  images: { name?: string; mimeType?: string; bufferView: number }[];
  bufferViews: { byteOffset?: number }[];
  samplers: { name?: string }[];
  textures: { source: number; sampler?: number }[];
  materials: {
    name: string; doubleSided?: boolean; alphaMode?: string; emissiveFactor?: number[]; emissiveTexture?: unknown;
    normalTexture?: GltfTextureRef; occlusionTexture?: GltfTextureRef;
    pbrMetallicRoughness: { baseColorFactor?: number[]; baseColorTexture?: GltfTextureRef; metallicRoughnessTexture?: GltfTextureRef };
  }[];
}

/** glb 的 JSON 块（文件头 12 字节 + 块头 8 字节之后）。 */
function glbJson(bytes: Uint8Array): GltfJson {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
}

interface HeroDoc extends SkinnedDoc {
  nodes: { name: string }[];
  materials: { name: string }[];
  animationClips: { name: string; duration: number }[];
  meshes: { name: string; meshIndex: number; materialIndex: number; positions: Float32Array; joints0: Uint16Array; weights0: Float32Array; indices: Uint16Array | Uint32Array }[];
}

async function parseHero(): Promise<HeroDoc> {
  const bytes = heroBytes();
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, HERO);
  if (!parsed.ok) throw new Error(`解析失败：${String((parsed.error as { code?: unknown }).code)}`);
  return parsed.value as unknown as HeroDoc;
}

const jointName = (doc: HeroDoc, j: number): string => doc.skeletons[0]!.jointPaths[j]!.split('/').pop()!;

describe('文件本身', () => {
  it('就是 _test/hero_warrior_v5.glb 原样拷过来的（原件还在的话逐字节相同）', () => {
    const source = 'assets/models/_test/hero_warrior_v5.glb';
    if (!existsSync(source)) return;
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    expect(sha(HERO_PATH)).toBe(sha(source));
  });

  it('第 4 版和第 3 版比只多了职业装束：旧的二进制数据原样在前、逐字节相同；骨架、10 段动作、身体、甲套装备、旧材质和贴图一项没变，只有队伍布那块网格拆成了裙片和盾（两份原件都还在的话）', () => {
    const source = 'assets/models/_test/hero_warrior_v3.glb', next = 'assets/models/_test/hero_warrior_v4.glb';
    if (!existsSync(source) || !existsSync(next)) return;
    const old = new Uint8Array(readFileSync(source)), now = new Uint8Array(readFileSync(next));
    // 二进制块 = 文件头 12 + JSON 块头 8 + JSON + 二进制块头 8 之后。
    const bin = (bytes: Uint8Array) => bytes.subarray(28 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true));
    expect(bin(now).length).toBeGreaterThan(bin(old).length);
    expect(Buffer.compare(bin(now).subarray(0, bin(old).length), bin(old))).toBe(0);
    const a = glbJson(old) as unknown as Record<string, unknown[]>, b = glbJson(now) as unknown as Record<string, unknown[]>;
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    const grown = ['nodes', 'meshes', 'materials', 'textures', 'images', 'accessors', 'bufferViews'];
    // 旧的东西里只有两处动过：骨架根节点的名单后面多了新节点；team 这块网格换成只有裙片的。先把这两处换回旧的再比，它们自己在下面单独核。
    const at = (rows: unknown[], name: string): number => (rows as { name?: string }[]).findIndex((row) => row.name === name);
    const rig = at(a.nodes!, 'hero_warrior_rig'), team = at(a.meshes!, 'team');
    const children = (rows: unknown[]): number[] => (rows[rig] as { children: number[] }).children;
    expect(children(b.nodes!)).toEqual([...children(a.nodes!), ...b.nodes!.slice(a.nodes!.length).map((_, i) => a.nodes!.length + i)]);
    const swap = (rows: unknown[], old: unknown[], i: number): unknown[] => rows.map((row, k) => (k === i ? old[i] : row));
    const patched: Record<string, unknown[]> = { ...b, nodes: swap(b.nodes!, a.nodes!, rig), meshes: swap(b.meshes!, a.meshes!, team) };
    for (const key of Object.keys(a).filter((k) => k !== 'buffers')) expect(grown.includes(key) ? patched[key]!.slice(0, a[key]!.length) : b[key], key).toEqual(a[key]);
    expect(b.nodes!.slice(a.nodes!.length).map((n) => (n as { name: string }).name)).toEqual(['shield', ...CLASS_NODES]);
    expect(b.materials!.slice(a.materials!.length).map((m) => (m as { name: string }).name)).toEqual(CLASS_MATERIALS);
    // 裙片 + 盾的三角面正好是原来那一块。
    const count = (doc: GltfJson, name: string): number => doc.meshes.find((m) => m.name === name)!.primitives.reduce((sum, p) => sum + doc.accessors[p.indices]!.count / 3, 0);
    expect(count(glbJson(now), 'team') + count(glbJson(now), 'shield')).toBe(count(glbJson(old), 'team'));
  });

  it('第 5 版和第 4 版比：旧的二进制数据原样在前、逐字节相同；旧的 32 根骨骼、逆绑定矩阵、每段动作的 96 条旧曲线一项没变；新的只有 6 根飘带骨骼、它们的转动、飘带的权重和雾影斗篷的贴图（第 4 版还在的话）', () => {
    const source = 'assets/models/_test/hero_warrior_v4.glb';
    if (!existsSync(source)) return;
    interface Clip { name: string; channels: { sampler: number; target: { node: number; path: string } }[]; samplers: { input: number; output: number; interpolation?: string }[] }
    type Doc = Omit<GltfJson, 'skins' | 'accessors' | 'bufferViews'> & {
      animations: Clip[]; skins: { name?: string; joints: number[]; inverseBindMatrices: number }[];
      accessors: { bufferView: number; count: number; type: string }[]; bufferViews: { byteOffset?: number; byteLength: number }[];
    };
    const old = new Uint8Array(readFileSync(source)), now = heroBytes();
    const bin = (bytes: Uint8Array) => bytes.subarray(28 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true));
    expect(bin(now).length).toBeGreaterThan(bin(old).length);
    expect(Buffer.compare(bin(now).subarray(0, bin(old).length), bin(old))).toBe(0);
    const a = glbJson(old) as unknown as Doc, b = glbJson(now) as unknown as Doc;
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    expect([b.asset, b.scenes, b.samplers]).toEqual([a.asset, a.scenes, a.samplers]);
    // 往末尾加的那几张表：旧的行一项没变，只有点了名的几行动过（下面单独核）。
    const changed = (x: readonly unknown[], y: readonly unknown[]): number[] => x.flatMap((row, i) => (JSON.stringify(row) === JSON.stringify(y[i]) ? [] : [i]));
    for (const key of ['accessors', 'bufferViews', 'images', 'textures', 'materials'] as const) expect(changed(a[key], b[key]), key).toEqual([]);
    // 骨骼：旧的里面只有 spine2 的子节点名单后面多了两条飘带的第 1 节。
    const names = b.nodes.map((n) => n.name!), spine2 = names.indexOf('spine2');
    expect(changed(a.nodes, b.nodes)).toEqual([spine2]);
    expect(b.nodes[spine2]).toEqual({ ...a.nodes[spine2]!, children: [...a.nodes[spine2]!.children!, names.indexOf('ribbon_l1'), names.indexOf('ribbon_r1')] });
    expect(names.slice(a.nodes.length)).toEqual(RIBBONS);
    // 蒙皮：旧骨骼的先后不变（所以旧网格里的骨骼序号照样对），新的排在后面；逆绑定矩阵前 32 个逐字节相同。
    const bytesOf = (doc: Doc, bytes: Uint8Array, accessor: number) => { const v = doc.bufferViews[doc.accessors[accessor]!.bufferView]!; return bin(bytes).subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength); };
    expect(b.skins).toEqual([{ ...a.skins[0]!, joints: [...a.skins[0]!.joints, ...RIBBONS.map((n) => names.indexOf(n))], inverseBindMatrices: b.skins[0]!.inverseBindMatrices }]);
    const before = bytesOf(a, old, a.skins[0]!.inverseBindMatrices), after = bytesOf(b, now, b.skins[0]!.inverseBindMatrices);
    expect([before.length, after.length]).toEqual([32 * 64, 38 * 64]);
    expect(Buffer.compare(after.subarray(0, before.length), before)).toBe(0);
    // 动作：每段旧的 96 条曲线原样在前，后面正好是 6 根新骨骼的转动，用同一条时间轴。
    expect(b.animations.map((c) => c.name)).toEqual(a.animations.map((c) => c.name));
    b.animations.forEach((clip, i) => {
      const was = a.animations[i]!, n = was.channels.length;
      expect([n, was.samplers.length]).toEqual([96, 96]);
      expect(clip.channels.slice(0, n), clip.name).toEqual(was.channels);
      expect(clip.samplers.slice(0, n), clip.name).toEqual(was.samplers);
      expect(clip.channels.slice(n).map((c) => [names[c.target.node], c.target.path]), clip.name).toEqual(RIBBONS.map((name) => [name, 'rotation']));
      for (const sampler of clip.samplers.slice(n)) {
        expect(sampler.input).toBe(was.samplers[0]!.input);
        expect(b.accessors[sampler.output]).toMatchObject({ count: b.accessors[sampler.input]!.count, type: 'VEC4' });
      }
    });
    // 网格：只有两件标志件的布换了几段数据——逐风换骨骼序号和权重，雾影换贴图坐标和材质；形状、法线、三角面还是原来那几段。
    const mesh = (doc: Doc, name: string) => doc.meshes.find((m) => m.name === name)!;
    expect(changed(a.meshes, b.meshes).map((i) => b.meshes[i]!.name)).toEqual(['sign_gale', 'sign_mist']);
    for (const [name, moved, material] of [['sign_gale', ['JOINTS_0', 'WEIGHTS_0'], 'team_cloth'], ['sign_mist', ['TEXCOORD_0'], MIST_CLOTH]] as const) {
      const [cloth, metal] = mesh(a, name).primitives, [nextCloth, nextMetal] = mesh(b, name).primitives;
      expect(nextMetal).toEqual(metal);
      expect(nextCloth!.indices).toBe(cloth!.indices);
      expect(b.materials[nextCloth!.material]!.name).toBe(material);
      expect(Object.keys(cloth!.attributes).filter((k) => nextCloth!.attributes[k] !== cloth!.attributes[k]).sort()).toEqual([...moved].sort());
    }
  });

  it('结构：一个有名字的顶层节点，下面是 23 个蒙皮网格节点和骨架；节点、贴图、采样器都有名字且不重名（否则引擎拒绝导入）；没有用扩展', () => {
    const json = glbJson(heroBytes());
    expect(json.extensionsUsed ?? []).toEqual([]);
    expect(json.scenes).toHaveLength(1);
    expect(json.scenes[0]!.nodes).toHaveLength(1);
    const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
    expect(top.name).toBe('hero_warrior_rig');
    const children = top.children!.map((i) => json.nodes[i]!);
    expect(children.map((n) => n.name).sort()).toEqual([...MESH_NODES, ...CLASS_NODES, 'root'].sort());
    // 62 个节点 = 顶层 1 + 网格 23（公共 7 + 职业 16）+ 骨骼 38（其中飘带 6）；一副骨架。
    expect(json.nodes).toHaveLength(62);
    expect(json.skins).toHaveLength(1);
    expect(json.skins[0]!.joints).toHaveLength(38);
    for (const list of [json.nodes, json.images, json.samplers]) {
      expect(list.every((item) => typeof item.name === 'string' && item.name !== '')).toBe(true);
      expect(new Set(list.map((item) => item.name)).size).toBe(list.length);
    }
    // 名字只用小写字母、数字、下划线（规格 2.5）；骨骼和网格节点不重名（程序按名字找节点，重名时只认先遇到的）。
    expect(json.nodes.every((n) => /^[a-z0-9_]+$/.test(n.name!))).toBe(true);
    // 顶层节点和 23 个网格节点都没有自己的位移 / 旋转 / 缩放（引擎的蒙皮不看网格节点自己的变换，写了会对不上）。
    for (const node of [top, ...children.filter((n) => n.mesh !== undefined)]) {
      expect(node.matrix).toBeUndefined();
      expect(node.translation ?? [0, 0, 0]).toEqual([0, 0, 0]);
      expect(node.rotation ?? [0, 0, 0, 1]).toEqual([0, 0, 0, 1]);
      expect(node.scale ?? [1, 1, 1]).toEqual([1, 1, 1]);
    }
    // 23 个网格节点：全部蒙皮到同一副骨架；节点名 = 网格名（资产编号按网格名记）。
    const meshNodes = json.nodes.filter((n) => n.mesh !== undefined);
    expect(meshNodes.map((n) => n.name).sort()).toEqual([...MESH_NODES, ...CLASS_NODES].sort());
    for (const node of meshNodes) {
      expect(node.skin).toBe(0);
      expect(json.meshes[node.mesh!]!.name).toBe(node.name);
    }
  });

  it('材质：正好是约定的 13 个（公共 4 个 + 每个职业的金属和镶边 + 雾影斗篷的布）；没有自发光、底色倍数是 1；只有两种队伍布是双面；装备的两个材质共用一套图集', () => {
    const json = glbJson(heroBytes());
    expect(json.materials.map((m) => m.name).sort()).toEqual([...ALL_MATERIALS].sort());
    for (const material of json.materials) {
      // 染色是“把底色换成要染的颜色去乘贴图”，镶边的微光是程序加的：文件里写了自发光或压暗的底色都会让颜色不对。
      expect(material.emissiveTexture).toBeUndefined();
      expect(material.emissiveFactor ?? [0, 0, 0]).toEqual([0, 0, 0]);
      expect(material.pbrMetallicRoughness.baseColorFactor ?? [1, 1, 1, 1]).toEqual([1, 1, 1, 1]);
      expect(material.alphaMode ?? 'OPAQUE').toBe('OPAQUE');
      expect(material.doubleSided === true).toBe(material.name.startsWith('team_cloth'));
      // 三张图：底色、法线、ORM；遮蔽和“金属度 / 粗糙度”读的是同一张 ORM。
      const pbr = material.pbrMetallicRoughness;
      expect(pbr.baseColorTexture).toBeDefined();
      expect(material.normalTexture).toBeDefined();
      expect(pbr.metallicRoughnessTexture).toBeDefined();
      expect(material.occlusionTexture?.index).toBe(pbr.metallicRoughnessTexture!.index);
    }
    // 24 张贴图 = 身体 / 装备 / 队伍布、四个职业和雾影的布各 3 张，都是内嵌的 PNG；全文件只有 1 个采样器。
    expect(json.images.map((i) => i.name).sort()).toEqual(
      ['body', 'gear', 'team', ...CLASS_IDS, 'cloth_mist'].flatMap((set) => ['basecolor', 'normal', 'orm'].map((kind) => `hero_${set}_${kind}`)).sort(),
    );
    expect(json.images.every((i) => i.mimeType === 'image/png')).toBe(true);
    expect(json.samplers.map((s) => s.name)).toEqual(['hero_sampler']);
    const imageOf = (ref: GltfTextureRef | undefined) => json.images[json.textures[ref!.index]!.source]!.name;
    const by = Object.fromEntries(json.materials.map((m) => [m.name, [imageOf(m.pbrMetallicRoughness.baseColorTexture), imageOf(m.normalTexture), imageOf(m.pbrMetallicRoughness.metallicRoughnessTexture)]]));
    expect(by).toEqual({
      body: ['hero_body_basecolor', 'hero_body_normal', 'hero_body_orm'],
      team_cloth: ['hero_team_basecolor', 'hero_team_normal', 'hero_team_orm'],
      [MIST_CLOTH]: ['hero_cloth_mist_basecolor', 'hero_cloth_mist_normal', 'hero_cloth_mist_orm'],
      gear_metal: ['hero_gear_basecolor', 'hero_gear_normal', 'hero_gear_orm'],
      gear_trim: ['hero_gear_basecolor', 'hero_gear_normal', 'hero_gear_orm'],
      ...Object.fromEntries(CLASS_IDS.flatMap((id) => ['gear_metal', 'gear_trim'].map((kind) => [`${kind}_${id}`, ['basecolor', 'normal', 'orm'].map((map) => `hero_${id}_${map}`)]))),
    });
    // 职业的图集都是 1024 见方、8 位（PNG 的文件头里写着）。
    const bytes = heroBytes(), head = new DataView(bytes.buffer, bytes.byteOffset), bin = 28 + head.getUint32(12, true);
    for (const image of json.images.filter((i) => CLASS_IDS.some((id) => i.name!.startsWith(`hero_${id}_`)))) {
      const start = bin + (json.bufferViews[image.bufferView]!.byteOffset ?? 0);
      expect([head.getUint32(start + 16), head.getUint32(start + 20), bytes[start + 24]], image.name).toEqual([1024, 1024, 8]);
    }
    // 雾影的布 512 见方，和公共的队伍布一样大。
    for (const image of json.images.filter((i) => /^hero_(cloth_mist|team)_/.test(i.name!))) {
      const start = bin + (json.bufferViews[image.bufferView]!.byteOffset ?? 0);
      expect([head.getUint32(start + 16), head.getUint32(start + 20), bytes[start + 24]], image.name).toEqual([512, 512, 8]);
    }
  });

  it('网格：身体 1 个材质、裙片和盾各 1 个、装备都是“金属 + 镶边”、标志件是“队伍布 + 金属”；三角面数都在规格上限以内（甲套全穿上 9,264 / 11,000；有职业的人最多 11,804）；没有顶点色', () => {
    const json = glbJson(heroBytes());
    const materialsOf: Record<string, string[]> = {};
    const triangles: Record<string, number> = {};
    for (const mesh of json.meshes) {
      materialsOf[mesh.name!] = mesh.primitives.map((p) => json.materials[p.material]!.name);
      triangles[mesh.name!] = mesh.primitives.reduce((sum, p) => sum + json.accessors[p.indices]!.count / 3, 0);
      // 只有位置、法线、一套贴图坐标、骨骼序号和权重。带顶点色（COLOR_0）的话会被乘进底色，染色就不准了。
      for (const p of mesh.primitives) expect(Object.keys(p.attributes).sort()).toEqual(['JOINTS_0', 'NORMAL', 'POSITION', 'TEXCOORD_0', 'WEIGHTS_0']);
    }
    expect(materialsOf).toEqual({
      body: ['body'], team: ['team_cloth'], shield: ['team_cloth'],
      weapon_a: ['gear_metal', 'gear_trim'], helmet_a: ['gear_metal', 'gear_trim'], armor_a: ['gear_metal', 'gear_trim'], boots_a: ['gear_metal', 'gear_trim'],
      ...Object.fromEntries(CLASS_IDS.flatMap((id) => PARTS.map((part) => [`${part}_${id}`, part === 'sign' ? [id === 'mist' ? MIST_CLOTH : 'team_cloth', `gear_metal_${id}`] : [`gear_metal_${id}`, `gear_trim_${id}`]]))),
    });
    const classTriangles = Object.fromEntries(CLASS_IDS.flatMap((id) => PARTS.map((part, k) => [`${part}_${id}`, CLASS_TRIANGLES[id][k]!])));
    expect(triangles).toEqual({ ...TRIANGLES, ...classTriangles });
    for (const [name, count] of Object.entries(TRIANGLES)) expect(count).toBeLessThanOrEqual(TRIANGLE_CAPS[name]!);
    for (const id of CLASS_IDS) CLASS_TRIANGLES[id].forEach((count, k) => expect(count, `${PARTS[k]!}_${id}`).toBeLessThanOrEqual(CLASS_CAPS[k]!));
    expect(Object.values(TRIANGLES).reduce((a, b) => a + b, 0)).toBe(9264);
    // 有职业的人全穿上：身体 + 裙片 + 靴子 + 自己职业的 4 件。
    const dressed = CLASS_IDS.map((id) => TRIANGLES['body']! + TRIANGLES['team']! + TRIANGLES['boots_a']! + CLASS_TRIANGLES[id].reduce((a, b) => a + b, 0));
    expect(dressed).toEqual([10327, 11804, 9710, 9170]);
    expect(Object.values(TRIANGLE_CAPS).reduce((a, b) => a + b, 0)).toBe(11000);
  });

  it('骨架：38 根骨骼（上限 45），全部小写；spine 下面是躯干、头、两条手臂、4 根挂点骨骼和逐风的 6 根飘带骨骼，胯和腿不在它下面（所以边跑边砍时腿能继续跑）', async () => {
    const doc = await parseHero();
    const skeleton = doc.skeletons[0]!;
    expect(doc.skeletons).toHaveLength(1);
    expect(skeleton.jointCount).toBe(38);
    expect(skeleton.jointCount).toBeLessThanOrEqual(45);
    const names = skeleton.jointPaths.map((p) => p.split('/').pop()!);
    expect(names.every((n) => /^[a-z0-9_]+$/.test(n))).toBe(true);
    expect(new Set(names).size).toBe(38);
    // 骨骼名和网格节点名没有撞的。
    expect(names.filter((n) => MESH_NODES.includes(n))).toEqual([]);
    // 上半身 = spine 自己和它下面的全部骨骼：26 根。飘带也在里面：边跑边打时它跟着扭动的上身走自己那段动作（归下半身的话会照 run 的样子甩到身前，见最后一组）。
    const upper = skeleton.jointPaths.filter((p) => p.includes('/spine')).map((p) => p.split('/').pop()!);
    expect(upper.sort()).toEqual([
      'head', 'head_end', 'leftarm', 'leftforearm', 'lefthand', 'lefthand_end', 'leftshoulder', 'neck', 'rightarm', 'rightforearm', 'righthand', 'righthand_end', 'rightshoulder',
      'socket_back', 'socket_head', 'socket_shield_l', 'socket_weapon_r', 'spine', 'spine1', 'spine2', ...RIBBONS,
    ].sort());
    const lower = skeleton.jointPaths.filter((p) => !p.includes('/spine')).map((p) => p.split('/').pop()!);
    expect(lower.sort()).toEqual(['hips', 'leftfoot', 'leftleg', 'lefttoebase', 'lefttoebase_end', 'leftupleg', 'rightfoot', 'rightleg', 'righttoebase', 'righttoebase_end', 'rightupleg', 'root']);
    // spine 是胯上面的第一根；4 根挂点骨骼各挂在该挂的地方：右手掌、左前臂、头、背。
    const parentOf = (name: string) => skeleton.jointPaths.find((p) => p.endsWith(`/${name}`))!.split('/').at(-2);
    expect(parentOf('spine')).toBe('hips');
    expect(SOCKETS.map(parentOf)).toEqual(['spine2', 'head', 'leftforearm', 'righthand']);
    expect(RIBBONS.map(parentOf)).toEqual(['spine2', 'ribbon_l1', 'ribbon_l2', 'spine2', 'ribbon_r1', 'ribbon_r2']);
  });

  it('蒙皮：每个顶点最多 4 根骨骼、权重之和是 1；剑 100% 挂在右手挂点上、头盔 100% 挂在头的挂点上、盾 100% 挂在左前臂的挂点上；铠甲和靴子跟着身体的骨骼', async () => {
    const doc = await parseHero();
    // 公共的 11 个图元（身体、裙片、盾各 1，四件装备各 2），7,924 个顶点；后面是四个职业的 16 件，各 2 个图元。
    const common = doc.meshes.filter((m) => MESH_NODES.includes(m.name));
    expect(common.map((m) => m.name).sort()).toEqual(['armor_a', 'armor_a', 'body', 'boots_a', 'boots_a', 'helmet_a', 'helmet_a', 'shield', 'team', 'weapon_a', 'weapon_a']);
    expect(common.reduce((sum, m) => sum + m.positions.length / 3, 0)).toBe(7924);
    expect(doc.meshes.filter((m) => !common.includes(m)).map((m) => m.name)).toEqual(CLASS_NODES.flatMap((name) => [name, name]));
    /** 每个节点：有多少顶点、其中 100% 挂在一根骨骼上的各有多少（按骨骼名）、一共用到了哪些骨骼。 */
    const stats: Record<string, { vertices: number; rigid: Record<string, number>; joints: Set<string> }> = {};
    for (const mesh of doc.meshes) {
      const s = (stats[mesh.name] ??= { vertices: 0, rigid: {}, joints: new Set() });
      for (let v = 0; v < mesh.positions.length / 3; v += 1) {
        s.vertices += 1;
        let sum = 0;
        for (let k = 0; k < 4; k += 1) {
          const w = mesh.weights0[v * 4 + k]!;
          expect(w).toBeGreaterThanOrEqual(0);
          sum += w;
          if (w > 0) s.joints.add(jointName(doc, mesh.joints0[v * 4 + k]!));
          if (w > 0.9999) s.rigid[jointName(doc, mesh.joints0[v * 4 + k]!)] = (s.rigid[jointName(doc, mesh.joints0[v * 4 + k]!)] ?? 0) + 1;
        }
        expect(Math.abs(sum - 1)).toBeLessThan(1e-4);
      }
    }
    expect(stats['weapon_a']!.rigid).toEqual({ socket_weapon_r: stats['weapon_a']!.vertices });
    expect(stats['helmet_a']!.rigid).toEqual({ socket_head: stats['helmet_a']!.vertices });
    // 盾 527 个顶点，整块跟左前臂的挂点；裙片 226 个顶点，只跟胯和大腿。
    expect(stats['shield']).toMatchObject({ vertices: 527, rigid: { socket_shield_l: 527 } });
    expect(stats['team']!.vertices).toBe(226);
    expect([...stats['team']!.joints].sort()).toEqual(['hips', 'leftupleg', 'rightupleg']);
    // 四个职业：右手的武器 100% 跟右手挂点，左手的（血契的爪甲、逐风和雾影的左刃）跟左手（爪甲还跟一点左前臂）；头盔跟头，雾影那串叶片还顺着兜帽尾巴跟到胸；
    // 标志件和铠甲跟躯干、肩和上臂，谁也不碰挂点骨骼。
    const joints = (part: string) => Object.fromEntries(CLASS_IDS.map((id) => [id, [...stats[`${part}_${id}`]!.joints].sort()]));
    expect(joints('weapon')).toEqual({ cleaver: ['socket_weapon_r'], bloodpact: ['leftforearm', 'lefthand', 'socket_weapon_r'], gale: ['lefthand', 'socket_weapon_r'], mist: ['lefthand', 'socket_weapon_r'] });
    expect(joints('helmet')).toEqual({ cleaver: ['socket_head'], bloodpact: ['socket_head'], gale: ['socket_head'], mist: ['head', 'spine2'] });
    for (const id of CLASS_IDS) {
      expect(stats[`weapon_${id}`]!.rigid['socket_weapon_r'], id).toBeGreaterThan(100);
      for (const part of ['sign', 'armor']) {
        expect(stats[`${part}_${id}`]!.joints.has('spine2'), `${part}_${id}`).toBe(true);
        expect([...stats[`${part}_${id}`]!.joints].filter((j) => j.startsWith('socket_') || /foot|toebase|leg$/.test(j) && !j.endsWith('upleg')), `${part}_${id}`).toEqual([]);
      }
    }
    // 飘带的骨骼只有逐风的标志件用；每条 301 个顶点只跟自己那 3 节。
    for (const [name, s] of Object.entries(stats)) expect([...s.joints].filter((j) => j.startsWith('ribbon_')).sort(), name).toEqual(name === 'sign_gale' ? RIBBONS : []);
    const cloth = doc.meshes.find((m) => m.name === 'sign_gale')!;
    const owners = Array.from({ length: cloth.positions.length / 3 }, (_, v) => [0, 1, 2, 3].filter((k) => cloth.weights0[v * 4 + k]! > 0).map((k) => jointName(doc, cloth.joints0[v * 4 + k]!)));
    for (const side of ['ribbon_l', 'ribbon_r']) {
      const mine = owners.filter((list) => list.some((j) => j.startsWith(side)));
      expect([mine.length, mine.every((list) => list.every((j) => j.startsWith(side)))]).toEqual([301, true]);
    }
    // 铠甲、靴子、身体都不碰挂点骨骼；靴子只跟腿和脚。
    for (const name of ['armor_a', 'boots_a', 'body']) expect([...stats[name]!.joints].filter((j) => j.startsWith('socket_'))).toEqual([]);
    expect([...stats['boots_a']!.joints].every((j) => /leg|foot|toebase/.test(j))).toBe(true);
    expect([...stats['armor_a']!.joints]).toEqual(expect.arrayContaining(['hips', 'spine', 'spine1', 'spine2', 'leftshoulder', 'rightshoulder', 'leftarm', 'rightarm']));
  });
});

describe('清单和索引', () => {
  it('战士槽位用上了这个文件；要染色的材质、甲套的 4 个装备节点、挂点骨骼、上半身叠加的根骨骼、四个职业的装束和单独的盾都在——缺的只剩乙套、丙套的 8 个装备节点', () => {
    const row = slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === 'character.hero')!;
    expect(row).toMatchObject({ use: 'model', file: HERO, reason: '文件已导入' });
    // 没有“缺材质”、没有“缺骨骼”。乙套 / 丙套还没做：品质 3 以上的装备先显示甲套（见下面“装备”那几个测试）。
    expect(row.issues).toEqual(['weapon', 'helmet', 'armor', 'boots'].flatMap((slot) => ['b', 'c'].map((set) => `缺装备节点 ${slot}_${set}`)));
    const slot = resolveSlot('character.hero', MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect(slot.overlay).toEqual({ root: 'spine', states: ['attack', 'hit'] });
    expect(slot.nodes).toContain('spine');
    expect(slot.nodes).not.toContain('Spine');
    expect(Object.keys(slot.materials).sort()).toEqual([...ALL_MATERIALS].sort());
    expect(slot.tints).toEqual([{ material: 'team_cloth', by: 'team' }, ...['', ...CLASS_IDS.map((id) => `_${id}`)].flatMap((tail) => [...(tail === '_mist' ? [{ material: MIST_CLOTH, by: 'team' }] : []), { material: `gear_metal${tail}`, by: 'rarity-metal' }, { material: `gear_trim${tail}`, by: 'rarity-trim' }])]);
    // 摆法：文件按约定做的（米、脸朝 +Z、原点在脚底），清单里不用缩放、不用转、不用平移。
    expect([slot.scale, slot.yaw, slot.offset]).toEqual([1, 0, [0, 0, 0]]);
    expect(MODEL_MANIFEST.slots['character.hero'].scale).toBeUndefined();
    expect(slot.nodes.filter((n) => n.startsWith('socket_')).sort()).toEqual(SOCKETS);
    expect(slot.nodes.filter((n) => /^(sign|weapon|helmet|armor|boots)_/.test(n)).sort()).toEqual([...GEAR_NODES, ...CLASS_NODES].sort());
    expect(slot.nodes).toEqual(expect.arrayContaining(['body', 'team', 'shield', 'hero_warrior_rig']));
    // 三套造型的规则没变（和地上的散件共用）；乙套、丙套做进文件以后自动生效。
    expect(slot.gear).toEqual({ sets: ['a', 'b', 'c'], setFromRarity: [0, 3, 6], nodes: { weapon: 'weapon_{set}', helmet: 'helmet_{set}', armor: 'armor_{set}', boots: 'boots_{set}' } });
  });

  it('10 段动作的名字和时长等于规格；突进播自己的 skill_dash；搜刮 / 眩晕没有片段，走退路', async () => {
    const slot = resolveSlot('character.hero', MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect(Object.keys(slot.clips).sort()).toEqual(['attack_1', 'death', 'hit', 'idle', 'run', 'skill_cast', 'skill_cleave', 'skill_dash', 'skill_sweep', 'skill_whirl']);
    expect(slot.clipOverrides).toEqual({});
    const doc = await parseHero();
    const durations = Object.fromEntries(doc.animationClips.map((c) => [c.name, Math.round(c.duration * 1000) / 1000]));
    expect(durations).toEqual({ idle: 2, run: 0.6, attack_1: 0.5, skill_whirl: 0.6, hit: 0.3, death: 1.2, skill_dash: 0.25, skill_cleave: 0.9, skill_sweep: 0.7, skill_cast: 0.8 });
    // 索引里的片段名、节点名和文件里的一致。
    expect(Object.keys(slot.clips).sort()).toEqual(doc.animationClips.map((c) => c.name).sort());
    expect([...slot.nodes].sort()).toEqual(doc.nodes.map((n) => n.name).sort());
    const table = buildClipTable(doc.animationClips.map((c) => ({ name: c.name, duration: c.duration })), slot.clipOverrides);
    const names = (state: keyof typeof table.byState) => table.byState[state].map((i) => table.clips[i]!.name);
    expect([names('idle'), names('run'), names('attack'), names('hit'), names('death'), names('whirlwind'), names('dash')]).toEqual([['idle'], ['run'], ['attack_1'], ['hit'], ['death'], ['skill_whirl'], ['skill_dash']]);
    expect(missingStates(table)).toEqual(['loot', 'stun', 'roar', 'arrive']);
    expect(oneShotSeconds(table, 'death')).toBeCloseTo(1.2, 3);
    // 突进播自己的片段；退路：搜刮 / 眩晕播 idle；回旋斩和倒地都有自己的片段，不用代码转圈 / 放倒。
    const driver = new ClipDriver(table);
    const nameOf = (i: number) => (i < 0 ? null : table.clips[i]!.name);
    expect(nameOf(driver.step({ state: 'dash', age: 0.1, base: 'run' }, DT).clip)).toBe('skill_dash');
    expect(nameOf(driver.step({ state: 'loot', age: -1, base: 'idle' }, DT).clip)).toBe('idle');
    expect(nameOf(driver.step({ state: 'stun', age: -1, base: 'idle' }, DT).clip)).toBe('idle');
    const whirl = driver.step({ state: 'whirlwind', age: 0.1, base: 'idle' }, DT);
    expect([nameOf(whirl.clip), whirl.codeSpin]).toEqual(['skill_whirl', false]);
    const death = driver.step({ state: 'death', age: 0.1, base: 'idle' }, DT);
    expect([nameOf(death.clip), death.codeTilt]).toEqual(['death', false]);
  });
});

// ── 运行时：用引擎的蒙皮算式把顶点算出来（算式在 skin-measure.ts）。

async function heroWorld(prepare: (state: MatchState) => void = () => {}) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  // 清单用的是正式的那一份（不开调试开关）；只给战士文件的字节，棘妖和古龙在这里加载不出来（退回占位，不影响战士）。
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, { [HERO]: heroBytes() }) });
  const materials = createMaterials(assets);
  const field = createHeightField();
  const actors = new ActorView(world, assets, materials, field);
  cleanups.push(() => {
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  const doc = await parseHero();
  const state = createMatch({ seed: 7 });
  state.tick = 600;
  prepare(state);
  actors.beginMatch(state);
  await lease.registry.settled;
  const frame = (now: number) => {
    actors.update(state, 1, DT, now, 0);
    world.update(DT).unwrap();
  };
  /** 按引擎的蒙皮算式算出这个战士现在的顶点范围。only = 只量哪几个节点（默认：不穿装备时看得见的身体 + 队伍布）。 */
  const measure = (id: number, only: readonly string[] = BARE) => measureSkinned(world, actors.heroModels.instanceOf(id)!, doc, actors.fighters[id]!.x, actors.fighters[id]!.z, only);
  const materialsOf = (entity: EntityHandle) => [...world.get(entity, MeshRenderer).unwrap().materials] as number[];
  const hidden = (entity: EntityHandle) => world.get(entity, Visibility).unwrap().state === VisibilityStateValue.hidden;
  const scaleOf = (entity: EntityHandle) => [...world.get(entity, Transform).unwrap().scale] as number[];
  const wear = (id: number, slot: Slot, rarity: number) => {
    state.fighters[id]!.gear[GEAR_SLOTS.indexOf(slot)] = newItem(state, slot, rarity);
  };
  const registry = lease.registry;
  const meshOf = (entity: EntityHandle) => (world.get(entity, MeshFilter).unwrap() as { assetHandle: number }).assetHandle;
  const valuesOf = (handle: number | null) => (assets.read(handle as never).unwrap() as { values: { baseColor: number[]; emissive?: number[]; emissiveIntensity?: number } }).values;
  /** 核对一个装备节点现在是不是“第 tier 档”的样子（看节点上真挂着的网格、顶点色和材质，细则见 gear-look.ts）。 */
  const expectGear = (model: ModelInstance, name: string, tier: number): void => expectGearLook({ world, assets, registry }, model, name, tier);
  /** 一个装备节点的金属位现在染的是第几档（看顶点色；对不上任何一档返回 -1）。 */
  const tierOfNode = (model: ModelInstance, name: string): number => gearTierOf({ world, assets, registry }, model, name);
  return { world, assets, materials, registry, actors, state, doc, frame, measure, materialsOf, meshOf, valuesOf, expectGear, tierOfNode, hidden, scaleOf, wear, liveAssets };
}

/** 剑尖：weapon_a 的顶点里离右手挂点最远的那一个（图元序号 + 顶点序号），和它到挂点的距离。 */
function findSwordTip(world: Parameters<typeof skinnedVertex>[0], instance: ModelInstance, doc: HeroDoc, socket: [number, number, number]): { primitive: number; vertex: number; length: number } {
  let best = { primitive: -1, vertex: -1, length: 0 };
  doc.meshes.forEach((mesh, primitive) => {
    if (mesh.name !== 'weapon_a') return;
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
      const p = skinnedVertex(world, instance, doc, vertex, primitive);
      const length = Math.hypot(p[0] - socket[0], p[1] - socket[1], p[2] - socket[2]);
      if (length > best.length) best = { primitive, vertex, length };
    }
  });
  return best;
}

describe('运行时：没有职业的战士（身体、裙片、盾和甲套装备）', () => {
  it('8 个战士都换成这个模型：每人 7 个带网格的实体（身体、裙片、盾、4 件装备；四个职业的 16 个节点收起来了，不算）；占位木偶和它的 17 个材质退役；上半身叠加可用', async () => {
    const { actors, registry, materials, frame } = await heroWorld();
    expect(registry.report().find((r) => r.id === 'character.hero')).toMatchObject({ status: 'ready', file: HERO, error: '' });
    frame(1);
    expect(actors.heroModels.count).toBe(8);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    const model = actors.heroModels.instanceOf(0)!;
    // issues 空 = 动画绑上了、上半身遮罩建出来了、没有“同一个材质又蒙皮又不蒙皮”的节点。
    for (let id = 0; id < 8; id += 1) expect(actors.heroModels.instanceOf(id)!.issues).toEqual([]);
    expect(model.meshNodeNames().sort()).toEqual(MESH_NODES);
    expect(model.driver).not.toBeNull();
    expect(model.overlayStates).toEqual(['attack', 'hit']);
    for (const name of [...SOCKETS, 'spine', 'hips', 'root']) expect(model.hasNode(name)).toBe(true);
    // 预算（战士这一块）：模型 8 × 7 = 56 个实体（藏着的装备也算）+ 8 个软阴影；占位木偶是 8 ×（14 个部件 + 1 个软阴影）= 120。
    expect(registry.meshEntityCount).toBe(56);
    expect(actors.meshEntityCount).toBe(8);
    expect(actors.retiredPuppets).toBe(8);
    // 材质：公共的 35 个里退役 17 个剩 18；模型只占自带的 13 个（公共 4 + 四个职业各 2 + 雾影的布）——队伍色不再是材质（写在网格副本的顶点色里）。
    // 开局没人有装备，镶边染色一个都还没建（穿到会发光的那一档才借）。
    expect(materials.count).toBe(18);
    expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.materialCount]).toEqual([13, 0, 13]);
    // 染色网格：这时只有 8 份裙片和 8 份盾（装备的还在预建的队里，没人泵它——这个夹具没有根插件）；没有一处退回材质染色。
    expect([registry.tintedMeshCount, registry.vertexTintFallbacks]).toEqual([16, 0]);
    // 自带材质的底色都是纯白，所以都能用顶点色染（判定函数不能把它们判错，否则会悄悄全部退回材质染色）。
    for (const name of ALL_MATERIALS) expect(registry.vertexTintable('character.hero', name)).toBe(true);
    expect(registry.vertexTintable('character.hero', 'no_such_material')).toBe(false);
    // 队伍色和金属色永远不用另建材质；镶边只有第 0 档（不发光）不用，第 1 档起要。
    for (let k = 0; k < 8; k += 1) {
      expect(registry.tintNeedsMaterial('character.hero', { material: 'team_cloth', by: 'team' }, k)).toBe(false);
      expect(registry.tintNeedsMaterial('character.hero', { material: 'gear_metal', by: 'rarity-metal' }, k)).toBe(false);
      expect(registry.tintNeedsMaterial('character.hero', { material: 'gear_trim', by: 'rarity-trim' }, k)).toBe(k > 0);
    }
    // 排着队的预建泵完：8 份裙片 + 8 份盾 + 4 件装备 × 7 档 = 44 份，一处退回都没有；每次最多建 2 份；再泵不会多建。
    expect(registry.tintPrebuildPending).toBeGreaterThan(0);
    for (let i = 0; i < 40 && registry.tintPrebuildPending > 0; i += 1) expect(registry.pumpTintPrebuild()).toBeLessThanOrEqual(2);
    expect([registry.tintedMeshCount, registry.vertexTintFallbacks, registry.tintPrebuildPending]).toEqual([44, 0, 0]);
    expect(registry.pumpTintPrebuild()).toBe(0);
    for (const name of GEAR_NODES) for (let k = 0; k < 7; k += 1) expect(registry.peekTintedMesh('character.hero', name, `r${k}`)).not.toBeNull();
    // 烬冠是在 1～6 档之间轮换，没有“第 7 档”的网格。
    for (const name of GEAR_NODES) expect(registry.peekTintedMesh('character.hero', name, 'r7')).toBeNull();
    // 网格不占材质：泵完以后材质数没变。
    expect(registry.materialCount).toBe(13);
    // 调试用的“同屏对照”开关默认是关的（截完图必须改回来）。
    expect(heroTintCompare()).toBe(false);
  });

  it('身高和落地：不穿装备站着时头顶离地 1.80 米、脚底贴地；全穿上以后头盔顶到 1.84 米、靴底比脚底低不到 1 厘米；头顶标签的高度够用', async () => {
    const { frame, measure, wear, actors } = await heroWorld((state) => {
      for (const f of state.fighters) f.yaw = 0;
    });
    for (const slot of GEAR_SLOTS) wear(5, slot, 2);
    for (let i = 0; i < 20; i += 1) frame(1 + i * DT);
    for (const id of [0, 5]) {
      const p = actors.fighters[id]!;
      const bare = measure(id);
      expect(bare.maxY - p.y).toBeGreaterThan(1.78);
      expect(bare.maxY - p.y).toBeLessThan(1.82);
      expect(Math.abs(bare.minY - p.y)).toBeLessThan(0.005);
      // 5 号穿着全套：量全部 7 个节点。
      const all = measure(id, MESH_NODES);
      expect(all.count).toBe(7924);
      expect(all.maxY - p.y).toBeGreaterThan(1.82);
      expect(all.maxY - p.y).toBeLessThan(1.86);
      expect(all.minY - p.y).toBeGreaterThan(-0.012);
      expect(all.minY - p.y).toBeLessThan(0);
      expect(HERO_LABEL_HEIGHT).toBeGreaterThan(all.maxY - p.y + 0.2);
      // 人没有被摆歪 / 摆偏：身体的水平范围以战士的位置为中心，离中轴最远不到 0.75 米（T 字站的话会是 0.9）。
      expect(all.reach).toBeLessThan(0.75);
      if (id === 5) console.log(`[战士] 站姿：不穿装备头顶 ${(bare.maxY - p.y).toFixed(3)} 米、最低点 ${((bare.minY - p.y) * 100).toFixed(2)} 厘米；全套甲套头顶 ${(all.maxY - p.y).toFixed(3)} 米、最低点 ${((all.minY - p.y) * 100).toFixed(2)} 厘米`);
    }
  });

  it('朝向：模型的脚尖和脸朝战士的移动方向（模拟层约定 yaw = 0 朝 +Z，前进方向 = (sin yaw, cos yaw)）；左手（拿盾的）在左边、剑在右边', async () => {
    const yaws = [0, Math.PI / 2, Math.PI, -2.2, 0.7, 0, 0, 0];
    const { actors, frame, measure, wear, world, doc } = await heroWorld((state) => state.fighters.forEach((f, i) => (f.yaw = yaws[i]!)));
    for (let id = 0; id < 5; id += 1) wear(id, 'weapon', 0);
    for (let i = 0; i < 20; i += 1) frame(1 + i * DT);
    for (let id = 0; id < 5; id += 1) {
      const m = measure(id);
      const forward = [Math.sin(yaws[id]!), Math.cos(yaws[id]!)] as const;
      // 朝前走时，自己的左边 = 上 × 前 = (cos yaw, -sin yaw)。
      const left = [Math.cos(yaws[id]!), -Math.sin(yaws[id]!)] as const;
      // 两只脚“脚踝 → 脚尖”的水平方向取平均（站姿是外八字，单看一只脚会偏）。
      let tx = 0, tz = 0;
      for (const side of ['left', 'right']) {
        const ankle = m.bone(`${side}foot`), toe = m.bone(`${side}toebase_end`);
        tx += toe[0] - ankle[0];
        tz += toe[2] - ankle[2];
      }
      const length = Math.hypot(tx, tz);
      expect(length).toBeGreaterThan(0.2);
      expect((tx * forward[0] + tz * forward[1]) / length).toBeGreaterThan(0.9);
      const lh = m.bone('lefthand'), rh = m.bone('righthand');
      expect((lh[0] - rh[0]) * left[0] + (lh[2] - rh[2]) * left[1]).toBeGreaterThan(0.4);
      // 盾的挂点在左边，剑的挂点在右边。
      const shield = m.bone('socket_shield_l'), sword = m.bone('socket_weapon_r'), hips = m.bone('hips');
      expect((shield[0] - hips[0]) * left[0] + (shield[2] - hips[2]) * left[1]).toBeGreaterThan(0.15);
      expect((sword[0] - hips[0]) * left[0] + (sword[2] - hips[2]) * left[1]).toBeLessThan(-0.15);
      // 头在胯的正上方（没有因为缩放 / 朝向摆歪）。
      const head = m.bone('head');
      expect(Math.hypot(head[0] - hips[0], head[2] - hips[2])).toBeLessThan(0.08);
      expect(head[1] - hips[1]).toBeGreaterThan(0.55);
      // 剑的网格真的在右手那一侧（不是只有骨骼在）：站姿时剑从右手斜着指向身前，整把剑在中线右边 34 厘米到左边 7 厘米之间。
      const blade = measureSkinned(world, actors.heroModels.instanceOf(id)!, doc, actors.fighters[id]!.x, actors.fighters[id]!.z, ['weapon_a']).along(left[0], left[1]);
      expect(blade[0]).toBeLessThan(-0.25);
      expect(blade[1]).toBeLessThan(0.12);
      expect((blade[0] + blade[1]) / 2).toBeLessThan(-0.1);
    }
  });

  it('队伍色：8 个战士的队伍布（裙片 + 盾）各染各的颜色，玩家自己（0 号）也染；身体不染；没穿装备时 4 个装备节点都藏着', async () => {
    const { world, actors, registry, assets, frame, materialsOf, meshOf, valuesOf, hidden } = await heroWorld();
    frame(1);
    const seen = new Set<number>();
    for (let id = 0; id < 8; id += 1) {
      const model = actors.heroModels.instanceOf(id)!;
      const team = model.nodes.get('team')!;
      // 队伍色在网格里：节点挂的是“第 id 队”的那份带色副本，材质是模型自带的 team_cloth（底色白），不为队伍色建材质。
      expect(materialsOf(team)).toEqual([registry.baseMaterial('character.hero', 'team_cloth')]);
      expect(registry.peekTint('character.hero', 'team_cloth', 'team', id)).toBeNull();
      expect(meshOf(team)).toBe(registry.peekTintedMesh('character.hero', 'team', `t${id}`));
      expect(meshOf(team)).not.toBe(model.nodeMesh('team')!.mesh);
      seen.add(meshOf(team));
      // 顶点色逐位等于这一队的队伍色（透明度 1）；乘上自带材质的白底色，就是以前染色材质的底色。
      expect(nodeSlotColors(world, assets, team)).toEqual([{ slot: 'team_cloth', color: asVertexColor(tintColor('team', id)) }]);
      expect(valuesOf(materialsOf(team)[0]!).baseColor).toEqual([1, 1, 1, 1]);
      // 身体不染色：没有替换材质，用的是文件自带的 body。
      expect(materialsOf(model.nodes.get('body')!)).toEqual([]);
      expect(hidden(model.nodes.get('body')!)).toBe(false);
      expect(hidden(model.nodes.get('team')!)).toBe(false);
      for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(true);
    }
    expect(seen.size).toBe(8);
    // 8 种颜色两两不重样（线性空间里最接近的一对也差 0.1 以上）。
    const colors = [0, 1, 2, 3, 4, 5, 6, 7].map((id) => tintColor('team', id));
    let closest = Infinity;
    for (let a = 0; a < 8; a += 1) for (let b = a + 1; b < 8; b += 1) closest = Math.min(closest, Math.hypot(colors[a]![0] - colors[b]![0], colors[a]![1] - colors[b]![1], colors[a]![2] - colors[b]![2]));
    expect(closest).toBeGreaterThan(0.1);
  });

  it('装备：四个部位各自穿上就显示、脱下就藏；金属位和镶边位按这一件的品质染色，换品质就换颜色；同一个人身上四件可以是四种品质', async () => {
    const { actors, state, registry, frame, materialsOf, meshOf, valuesOf, expectGear, hidden, wear } = await heroWorld();
    const f = state.fighters[0]!;
    frame(1);
    const model = actors.heroModels.instanceOf(0)!;
    const node = (name: string) => model.nodes.get(name)!;
    // 只查不建（peekTint）：这一档此刻没人穿的话是 [null, null]，不会因为“查一下”就多建材质、多记一次借用。
    // 金属那一个现在永远是 null / 0：金属色在网格的顶点色里，不建材质；镶边只有第 1 档以上（要发光）才借。
    const tints = (rarity: number) => [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    const refs = (rarity: number) => [registry.tintRefs('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.tintRefs('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    expect(registry.tintMaterialCount).toBe(0);
    expect(tints(2)).toEqual([null, null]);
    let now = 1;
    // 一件一件穿上：只有穿上的那个节点显示出来，别的不受影响。
    const rarities = [2, 0, 1, 2];
    GEAR_SLOTS.forEach((slot, s) => {
      wear(0, slot, rarities[s]!);
      frame((now += 0.1));
      GEAR_NODES.forEach((name, i) => expect(hidden(node(name))).toBe(i > s));
      expectGear(model, GEAR_NODES[s]!, rarities[s]!);
    });
    // 镶边染色“穿到了才借”：用到了 0、1、2 三档，其中第 1、2 档的镶边要发光 → 2 个；第 0 档和全部金属色都在网格里，不占材质。别的战士没装备，不多建。
    expect(registry.tintMaterialCount).toBe(2);
    // 按使用计数：第 2 档的镶边有两件在用（武器、靴子），第 1 档一件；第 0 档和金属一份都不借。
    expect([refs(2), refs(0), refs(1)]).toEqual([[0, 2], [0, 0], [0, 1]]);
    expect(actors.heroModels.dressedSlots).toBe(4);
    expect(model.issues).toEqual([]);
    // 四件各是各的颜色（同一个 gear_metal 材质名，按节点各挂各的网格）。
    GEAR_NODES.forEach((name, s) => expectGear(model, name, rarities[s]!));
    // 别人不受影响：1 号还是什么都没穿。
    for (const name of GEAR_NODES) expect(hidden(actors.heroModels.instanceOf(1)!.nodes.get(name)!)).toBe(true);
    // 换品质：同一个节点，材质换成新那一档的。
    wear(0, 'helmet', 5);
    frame((now += 0.1));
    expect(hidden(node('helmet_a'))).toBe(false);
    expectGear(model, 'helmet_a', 5);
    expect(tints(5)).toEqual([null, expect.any(Number)]);
    expectGear(model, 'weapon_a', 2);
    // 头盔从第 0 档换成第 5 档：现在有人穿的是第 2、5、1 档，镶边染色 3 个（第 0 档本来就不占材质）。
    expect(tints(0)).toEqual([null, null]);
    expect(refs(0)).toEqual([0, 0]);
    expect(registry.tintMaterialCount).toBe(3);
    const read = valuesOf;
    const trim = tints(5)[1]!;
    // 金属色（expectGear 已经逐位核过顶点色）乘的是自带材质的白底色；镶边的底色是这一档的品质色。
    expect(read(materialsOf(node('helmet_a'))[0]!).baseColor).toEqual([1, 1, 1, 1]);
    expect(read(trim).baseColor.slice(0, 3)).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    // 镶边按品质带一点自发光（程序加的，文件里没有自发光贴图）；金属不发光。
    expect(read(trim).emissive).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trim).emissiveIntensity).toBeGreaterThan(0.2);
    const metalBase = read(registry.baseMaterial('character.hero', 'gear_metal'));
    expect((metalBase.emissiveIntensity ?? 0) * Math.max(0, ...(metalBase.emissive ?? [0]))).toBeLessThan(0.01);
    // 一件一件脱掉：藏回去；脱一件，镶边染色就按“还有哪几档（第 1 档以上）有人穿”回落（武器 2、头盔 5、铠甲 1、靴子 2）。
    const leftAfter = [3, 2, 1, 0];
    GEAR_SLOTS.forEach((_, s) => {
      f.gear[s] = null;
      frame((now += 0.1));
      GEAR_NODES.forEach((name, i) => expect(hidden(node(name))).toBe(i <= s));
      expect(registry.tintMaterialCount).toBe(leftAfter[s]);
      // 脱下的节点换回了模型自带的网格和材质（不留着已经归还的句柄）。
      expect(materialsOf(node(GEAR_NODES[s]!))).toEqual([]);
      expect(meshOf(node(GEAR_NODES[s]!))).toBe(model.nodeMesh(GEAR_NODES[s]!)!.mesh);
    });
    // 全脱光：染色材质一个不剩，借用数全部回到 0。
    expect(registry.borrowedMaterialCount).toBe(0);
    expect(actors.heroModels.dressedSlots).toBe(0);
    for (let rarity = 0; rarity < 8; rarity += 1) {
      expect(tints(rarity)).toEqual([null, null]);
      expect(refs(rarity)).toEqual([0, 0]);
    }
    // 归还以后再穿上同一档：镶边染色重新建一份，颜色和自发光照样是对的；只多 1 个。
    wear(0, 'weapon', 5);
    frame((now += 0.1));
    expect(hidden(node('weapon_a'))).toBe(false);
    const trimAgain = tints(5)[1]!;
    expect(trimAgain).not.toBeNull();
    expectGear(model, 'weapon_a', 5);
    expect(materialsOf(node('weapon_a'))[1]).toBe(trimAgain);
    expect(read(trimAgain).baseColor.slice(0, 3)).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trimAgain).emissive).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trimAgain).emissiveIntensity).toBeGreaterThan(0.2);
    expect(registry.tintMaterialCount).toBe(1);
    // 另一个人也穿第 5 档：共用同一份，不多建；先穿的人脱了，材质还在（后穿的人还在用），不会变粉。
    wear(1, 'helmet', 5);
    frame((now += 0.1));
    expect(registry.tintMaterialCount).toBe(1);
    expect(refs(5)).toEqual([0, 2]);
    f.gear[0] = null;
    frame((now += 0.1));
    expect(refs(5)).toEqual([0, 1]);
    expect(tints(5)).toEqual([null, trimAgain]);
    expectGear(actors.heroModels.instanceOf(1)!, 'helmet_a', 5);
    expect(materialsOf(actors.heroModels.instanceOf(1)!.nodes.get('helmet_a')!)[1]).toBe(trimAgain);
    // 两个人各有各的头盔节点，但同一个节点、同一档用的是登记处留着的同一份网格（不按人复制）。
    wear(0, 'helmet', 5);
    frame((now += 0.1));
    expect(meshOf(node('helmet_a'))).toBe(meshOf(actors.heroModels.instanceOf(1)!.nodes.get('helmet_a')!));
  });

  it('装备：乙套 / 丙套还没做，品质 3～7 的装备显示甲套的造型（不会什么都不显示），颜色是它自己那一档的；烬冠档在几种品质色之间轮换；死后保持死前的样子', async () => {
    const { actors, state, registry, frame, materialsOf, expectGear, tierOfNode, hidden, wear } = await heroWorld();
    const f = state.fighters[0]!;
    frame(1);
    const model = actors.heroModels.instanceOf(0)!;
    const other = actors.heroModels.instanceOf(1)!;
    for (const name of ['weapon_b', 'weapon_c', 'helmet_b', 'armor_c', 'boots_b']) expect(model.hasNode(name)).toBe(false);
    let now = 1;
    for (let rarity = 3; rarity <= 6; rarity += 1) {
      GEAR_SLOTS.forEach((slot) => wear(0, slot, rarity));
      frame((now += 0.1));
      for (const name of GEAR_NODES) {
        expect(hidden(model.nodes.get(name)!)).toBe(false);
        expectGear(model, name, rarity);
        expect(tierOfNode(model, name)).toBe(rarity);
      }
      // 一身都是同一档：只留这一档的 1 个镶边染色，上一档的已经归还。
      expect(registry.tintMaterialCount).toBe(1);
    }
    // 烬冠（7）：四件各取一种品质色，整体慢慢轮换；永远不用第 7 档自己的颜色，所以镶边染色最多第 1～6 档各 1 个 = 6 个。
    GEAR_SLOTS.forEach((slot) => wear(0, slot, 7));
    const colors = new Set<number>();
    for (let t = 0; t < 8; t += 1) {
      frame(10 + t);
      // 四件各自的镶边染色材质（烬冠只轮第 1～6 档，都要发光，所以四件都有）。
      const worn = GEAR_NODES.map((name) => materialsOf(model.nodes.get(name)!)[1]!);
      for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(false);
      // 同一刻四件不是同一种颜色。
      expect(new Set(worn).size).toBe(4);
      const tiers = GEAR_NODES.map((name) => tierOfNode(model, name));
      expect(new Set(tiers).size).toBe(4);
      for (const tier of tiers) colors.add(tier);
      // 轮换时借新的、还旧的：任何一刻只留着身上正在用的 4 档各 1 个镶边染色（金属色只是换一份现成的网格）。
      expect(registry.tintMaterialCount).toBe(4);
      // 每个节点挂的都是它那一档的网格，镶边材质都是账本上还在的（没有挂着已经归还的）。
      GEAR_NODES.forEach((name, s) => expectGear(model, name, tiers[s]!));
    }
    // 8 秒里 1～6 档的颜色都轮到过；永远不用第 0 档和第 7 档自己的颜色。
    expect([...colors].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 7)).toBeNull();
    expect(registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', 7)).toBeNull();
    for (const name of GEAR_NODES) expect(registry.peekTintedMesh('character.hero', name, 'r7')).toBeNull();
    // 1 号穿一双第 0 档的靴子（不占材质）和一顶第 6 档的头盔（借 1 个镶边染色）。
    // 第 19 秒 0 号身上轮到的是第 2、3、4、5 档，和第 6 档不重。
    wear(1, 'boots', 0);
    wear(1, 'helmet', 6);
    frame(19);
    expect(GEAR_NODES.map((name) => tierOfNode(model, name)).sort()).toEqual([2, 3, 4, 5]);
    expectGear(other, 'boots_a', 0);
    expectGear(other, 'helmet_a', 6);
    // 0 号身上此刻的 4 档镶边 + 1 号头盔的第 6 档镶边；1 号靴子的第 0 档不占。
    expect(registry.tintMaterialCount).toBe(4 + 1);
    // 死了：装备进了遗物，但倒地期间身上的装备还在，颜色停在死的那一刻（材质一个都没还）。
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    frame(19.1);
    for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(false);
    const frozen = GEAR_NODES.map((name) => tierOfNode(model, name));
    expect(frozen).not.toContain(-1);
    state.tick += 30;
    frame(21);
    expect(model.isShown).toBe(true);
    expect(GEAR_NODES.map((name) => tierOfNode(model, name))).toEqual(frozen);
    GEAR_NODES.forEach((name, s) => expectGear(model, name, frozen[s]!));
    expect(registry.tintMaterialCount).toBe(4 + 1);
    // 倒地动作播完（1.2 秒）+ 再躺 1 秒：人消失，身上借的 4 个镶边染色这时才归还；只剩 1 号头盔的 1 个。
    state.tick += Math.round((1.2 + HERO_DEATH_LINGER) * 60);
    frame(24);
    expect(model.isShown).toBe(false);
    expect(registry.tintMaterialCount).toBe(1);
    expect(actors.heroModels.dressedSlots).toBe(2);
    for (const name of GEAR_NODES) expect(materialsOf(model.nodes.get(name)!)).toEqual([]);
    // 消失以后再过多少帧都不会重复归还（1 号的那一档还在，身上的样子也没被带坏）。
    frame(25);
    frame(26);
    expect(registry.tintRefs('character.hero', 'gear_trim', 'rarity-trim', 6)).toBe(1);
    expect(registry.tintRefs('character.hero', 'gear_metal', 'rarity-metal', 0)).toBe(0);
    expect(registry.tintMaterialCount).toBe(1);
    expectGear(other, 'boots_a', 0);
    expectGear(other, 'helmet_a', 6);
    // 活过来（新的一局）什么都没穿：藏起来。
    f.alive = true;
    f.deathTick = -1;
    frame(26.1);
    expect(model.isShown).toBe(true);
    for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(true);
    // 死着还没消失的时候就重开（倒地期间直接活过来）：装备同样脱掉、材质同样归还。
    GEAR_SLOTS.forEach((slot) => wear(0, slot, 3));
    frame(26.2);
    expect(registry.tintMaterialCount).toBe(1 + 1);
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    frame(26.3);
    expect(registry.tintMaterialCount).toBe(1 + 1);
    f.alive = true;
    f.deathTick = -1;
    frame(26.4);
    for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(true);
    expect(registry.tintMaterialCount).toBe(1);
  });

  it('镶边染色按使用回收：8 个人各 4 个部位随便穿，此刻留着的染色材质永远 = 此刻有人穿的“第 1 档以上”的档数（金属色和第 0 档在网格里，不占材质），上限 6；全场同穿烬冠只要 4 个；全脱光 / 拆除后归零', async () => {
    const { actors, state, registry, frame, expectGear, hidden, wear, liveAssets } = await heroWorld();
    frame(1);
    // 开局谁都没穿：这时还有效的资产句柄数记下来当底数（公共材质、模型、8 份裙片和 8 份盾的染色网格……）。
    expect(registry.borrowedMaterialCount).toBe(0);
    const bareAssets = liveAssets();
    // 染色网格是“建了就留着”的（不借还），穿到新的一档会多一份网格资产：核对句柄数时把这部分单独扣掉。
    const bareMeshes = registry.tintedMeshCount;
    expect(bareMeshes).toBe(16);
    /** 此刻 8 个人身上正在用的品质色档（烬冠按这一刻轮到的颜色算）。 */
    const wornTiers = (now: number): Set<number> => {
      const tiers = new Set<number>();
      for (const f of state.fighters) for (let s = 0; s < 4; s += 1) if (f.gear[s] != null) tiers.add(wornRarity(f.gear[s]!.rarity, now, s));
      return tiers;
    };
    /** 走一帧并核对：染色材质数 = 此刻有人穿的第 1 档以上的档数；每个显示着的装备节点挂的正是它那一档、而且颜色是对的。返回这个数。 */
    const check = (now: number): number => {
      frame(now);
      const tiers = wornTiers(now);
      // 要另建材质的只有会发光的镶边：第 1 档以上，每档 1 个。
      const glowing = [...tiers].filter((tier) => tier > 0).length;
      expect(registry.borrowedMaterialCount).toBe(glowing);
      expect(registry.tintMaterialCount).toBe(glowing);
      // 引擎那一头也真的还了：还有效的资产句柄数 = 什么都没穿时的数 + 此刻借着的材质 + 这期间新建的染色网格。
      //（上面两条数的是登记处的账本；要是归还时只删了账本、忘了把材质还给引擎，账本照样对得上，只有这一条会多出来。）
      expect(liveAssets()).toBe(bareAssets + glowing + (registry.tintedMeshCount - bareMeshes));
      // 染色网格只有固定的那么多种：8 份裙片 + 8 份盾 + 4 件装备 × 7 档，再怎么穿也不会超过 44 份；没有一处退回材质染色。
      expect(registry.tintedMeshCount).toBeLessThanOrEqual(44);
      expect(registry.vertexTintFallbacks).toBe(0);
      let dressed = 0;
      state.fighters.forEach((f, id) => {
        const model = actors.heroModels.instanceOf(id)!;
        GEAR_NODES.forEach((name, s) => {
          const entity = model.nodes.get(name)!;
          expect(hidden(entity)).toBe(f.gear[s] == null);
          if (f.gear[s] == null) return;
          dressed += 1;
          const tier = wornRarity(f.gear[s]!.rarity, now, s);
          expectGear(model, name, tier);
        });
      });
      expect(actors.heroModels.dressedSlots).toBe(dressed);
      return glowing;
    };
    const strip = () => {
      for (const f of state.fighters) f.gear = [null, null, null, null];
    };
    let now = 2;
    // ① 全场 32 件都是同一档：只要 1 个镶边染色；都是第 0 档（不发光）时 1 个都不要。
    for (let rarity = 0; rarity <= 6; rarity += 1) {
      for (let id = 0; id < 8; id += 1) GEAR_SLOTS.forEach((slot) => wear(id, slot, rarity));
      expect(check((now += 0.37))).toBe(rarity === 0 ? 0 : 1);
    }
    // ② 全场 32 件都是烬冠：四个部位各取一种颜色、8 个人同步轮换，所以任何一刻只用到 4 档 = 4 个。
    for (let id = 0; id < 8; id += 1) GEAR_SLOTS.forEach((slot) => wear(id, slot, 7));
    for (let i = 0; i < 24; i += 1) expect(check((now += 0.21))).toBe(4);
    // ③ 理论最坏：0～6 档同时都有人穿（两个人就凑得齐），再加一身烬冠——第 1～6 档各 1 个 = 6 个，到顶；再怎么穿也不会更多。
    strip();
    [0, 1, 2, 3].forEach((rarity, s) => wear(0, GEAR_SLOTS[s]!, rarity));
    [4, 5, 6, 7].forEach((rarity, s) => wear(1, GEAR_SLOTS[s]!, rarity));
    GEAR_SLOTS.forEach((slot) => wear(2, slot, 7));
    for (let i = 0; i < 12; i += 1) expect(check((now += 0.21))).toBe(6);
    // ④ 随机遍历：每一轮给 32 个部位各随机换一档（-1 = 脱掉），共 400 轮；时间一直往前走，烬冠档会跟着轮换。
    let seed = 20261216;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let peak = 0;
    const histogram = new Map<number, number>();
    for (let round = 0; round < 400; round += 1) {
      // 前 200 轮每个部位全换；后 200 轮每轮只换两三件（更像真实对局里的换装），其余保持。
      const changes = round < 200 ? 32 : 1 + Math.floor(random() * 3);
      for (let k = 0; k < changes; k += 1) {
        const id = round < 200 ? k >> 2 : Math.floor(random() * 8), s = round < 200 ? k & 3 : Math.floor(random() * 4);
        const rarity = Math.floor(random() * 9) - 1;
        if (rarity < 0) state.fighters[id]!.gear[s] = null;
        else wear(id, GEAR_SLOTS[s]!, rarity);
      }
      const count = check((now += 0.05 + random() * 0.9));
      peak = Math.max(peak, count);
      histogram.set(count, (histogram.get(count) ?? 0) + 1);
    }
    // 上限的算式：身上的装备只会用第 0～6 档的颜色（烬冠是在 1～6 档里轮），其中只有第 1～6 档的镶边要另建材质 → 最多 6 个。
    expect(peak).toBeLessThanOrEqual(6);
    // 8 份裙片、8 份盾和 4 件装备 × 7 档的网格这时全都建过了，一份不多。
    expect(registry.tintedMeshCount).toBe(44);
    console.log(`[镶边染色回收] 随机穿 400 轮：染色材质峰值 ${peak} 个（上限 6）；染色网格 ${registry.tintedMeshCount} 份；各数量出现的轮数 ${[...histogram].sort((a, b) => a[0] - b[0]).map(([n, c]) => `${n}个×${c}`).join('、')}`);
    // ⑤ 全脱光：一个不剩，每一档的借用数都是 0（没有漏记、没有多还）。
    strip();
    expect(check((now += 0.5))).toBe(0);
    for (let tier = 0; tier < 8; tier += 1) {
      expect(registry.tintRefs('character.hero', 'gear_metal', 'rarity-metal', tier)).toBe(0);
      expect(registry.tintRefs('character.hero', 'gear_trim', 'rarity-trim', tier)).toBe(0);
    }
    // ⑥ 穿着东西直接拆除战士这一层（退出对局）：借着的全部归还，登记处一个染色材质都不剩。
    // 这一身把 0～7 档都穿上了：第 1～6 档的镶边全在用，正好是上限 6 个。
    for (let id = 0; id < 8; id += 1) GEAR_SLOTS.forEach((slot, s) => wear(id, slot, (id + s) % 8));
    expect(check((now += 0.5))).toBe(6);
    actors.dispose();
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount, registry.instanceCount]).toEqual([0, 0, 0]);
    // 引擎那一头：借过的染色材质一个都没留下（比什么都没穿时还少的，是 8 个模型实例自己的资产；染色网格由登记处留着，单独扣掉）。
    expect(liveAssets() - (registry.tintedMeshCount - bareMeshes)).toBeLessThanOrEqual(bareAssets);
    // 再拆一次不会重复归还（夹具收尾时还会调一次 dispose；资产句柄有没有漏 / 多还由 afterEach 的 liveAssets() 核对——它把 copy 出来的染色材质和染色网格也数在内）。
    actors.dispose();
    expect(registry.tintMaterialCount).toBe(0);
    // 这一条每一轮都从画面这头把 32 个装备节点的网格、顶点色、材质逐个核一遍（400 多轮），单独跑约 2 秒；全量测试并行跑时机器忙，给足时间。
  }, 30_000);

  it('“变强了”鼓一下：换上更强的装备 / 升阶位时，模型整个人放大再弹回（和占位木偶同一条曲线）；跨大阶位鼓得更大；倒地的人不鼓', async () => {
    const { actors, state, frame, scaleOf, measure } = await heroWorld((s) => {
      for (const f of s.fighters) f.yaw = 0;
    });
    let now = 1;
    for (let i = 0; i < 12; i += 1) frame((now += DT));
    const model = actors.heroModels.instanceOf(0)!, other = actors.heroModels.instanceOf(1)!;
    expect(scaleOf(model.root)).toEqual([1, 1, 1]);
    const restTop = measure(0).maxY - actors.fighters[0]!.y;
    // 换上更强的装备（规则层的 loot-replace 事件，战力变高了才鼓）。
    const popAt = now;
    actors.onEvent({ type: 'loot-replace', fighterId: 0, powerBefore: 10, powerAfter: 20 } as never, popAt);
    let peak = 1, peakTop = 0;
    for (let i = 0; i < Math.ceil(POWER_POP_SECONDS / DT) - 1; i += 1) {
      frame((now += DT));
      const scale = scaleOf(model.root);
      expect(scale[0]).toBeCloseTo(powerPopScale(now - popAt), 5);
      expect([scale[1], scale[2]]).toEqual([scale[0], scale[0]]);
      expect(scale[0]).toBeGreaterThan(1);
      if (scale[0]! > peak) [peak, peakTop] = [scale[0]!, measure(0).maxY - actors.fighters[0]!.y];
      // 别人不跟着鼓。
      expect(scaleOf(other.root)).toEqual([1, 1, 1]);
    }
    expect(peak).toBeGreaterThan(1.11);
    expect(peak).toBeLessThanOrEqual(1.12 + 1e-6);
    // 蒙皮出来的顶点真的变高了（脚底不动，从地面往上长）：1.80 米 → 2 米出头。
    expect(peakTop / restTop).toBeCloseTo(peak, 2);
    expect(Math.abs(measure(0).minY - actors.fighters[0]!.y)).toBeLessThan(0.01);
    for (let i = 0; i < 4; i += 1) frame((now += DT));
    expect(scaleOf(model.root)).toEqual([1, 1, 1]);
    // 战力没变高的替换不鼓。
    actors.onEvent({ type: 'loot-replace', fighterId: 0, powerBefore: 20, powerAfter: 20 } as never, now);
    frame((now += 0.1));
    expect(scaleOf(model.root)).toEqual([1, 1, 1]);
    // 升阶位：普通的鼓到 1.12，跨大阶位更大、更久。
    actors.onEvent({ type: 'realm-up', fighterId: 0, major: true } as never, now);
    frame((now += (POWER_POP_SECONDS * MAJOR_REALM_POP) / 2));
    expect(scaleOf(model.root)[0]).toBeCloseTo(1 + 0.12 * MAJOR_REALM_POP, 2);
    // 倒地的人不鼓（倒地动作按原大小播）。
    const f = state.fighters[1]!;
    f.alive = false;
    f.deathTick = state.tick;
    actors.onEvent({ type: 'realm-up', fighterId: 1, major: false } as never, now);
    state.tick += 6;
    frame((now += 0.1));
    expect(other.isShown).toBe(true);
    expect(scaleOf(other.root)).toEqual([1, 1, 1]);
  });

  it('模型中途用不了了（槽位失效）：8 个模型实例全部拆掉、不再占预算，占位木偶原样建回来（部件、材质、身上的装备）——模型和木偶不会同时显示；槽位恢复后模型重新建出来，装备和队伍色还在', async () => {
    const { actors, state, frame, registry, materials, materialsOf, meshOf, expectGear, hidden, wear, world } = await heroWorld();
    wear(2, 'weapon', 3);
    frame(1);
    expect(actors.retiredPuppets).toBe(8);
    expect(materials.fighterMaterialsLive).toBe(false);
    const model = actors.heroModels.instanceOf(2)!;
    expect(hidden(model.nodes.get('weapon_a')!)).toBe(false);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    expect(registry.meshEntityCount).toBe(8 * 7);
    // 2 号的剑是第 3 档：借着 1 个镶边染色（金属色在网格里）。
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([1, 1]);
    expectGear(model, 'weapon_a', 3);
    // 让槽位真的失效（真实情况：某个实例建不出来，登记处把整个槽位标成 failed，ready() 从此返回 false）。
    // 只在登记处这一头做手脚，模型层（HeroModelLayer.drive）走的是它自己真正的“槽位失效”分支。
    const ready = registry.ready.bind(registry);
    registry.ready = (id) => (id === 'character.hero' ? false : ready(id));
    frame(1.1);
    // 模型这一头：8 个实例全部拆掉（不是藏起来），56 个带网格的实体不再占预算。
    expect(actors.heroModels.count).toBe(0);
    expect(actors.heroModels.instanceOf(2)).toBeNull();
    expect(registry.instancesOf('character.hero')).toHaveLength(0);
    expect(registry.meshEntityCount).toBe(0);
    expect(world.get(model.root, Transform).ok).toBe(false);
    // 实例拆掉时身上借的镶边染色一起还了（染色网格由登记处留着，不占材质）。
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
    expect(registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 3)).toBeNull();
    expect(registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', 3)).toBeNull();
    // 木偶这一头：
    expect(actors.retiredPuppets).toBe(0);
    expect(actors.meshEntityCount).toBe(8 * 15);
    expect(materials.fighterMaterialsLive).toBe(true);
    expect(materials.count).toBe(35);
    // 这是材质最多的时候（场上一个模型实例都没有，木偶的材质却全建回来了）：公共 35 个（木偶的 17 个都在）+ 登记处还留着的自带 13 个 = 48。
    // 这里只是把 ready() 换成了假的（好让后面能恢复），槽位其实没失效，所以自带的 13 个还留着；真的失效时它们会还掉（登记处的 retireFailed），
    // 不然白占 13 个名额——整机上这种情况的数由 all-kits-session.test.ts 守着。
    expect(registry.instanceCount).toBe(0);
    expect(registry.hasModelSlots).toBe(true);
    expect(materials.count + registry.materialCount).toBe(35 + 13);
    const watch = createBudgetWatch({ meshEntities: 900, materials: 93 }, 1);
    expect(watch.frame(materials.count + registry.materialCount, () => ({ meshEntities: actors.meshEntityCount, hasModels: registry.hasModelSlots }))).toBeNull();
    // 根插件核预算看的是“有没有接了模型的槽位”（hasModelSlots），不是 instanceCount：场上没有实例时照样在核（budget-watch.ts）。
    // 拿一个比现在的数小 1 的上限来证明——真超了的话这时会报，报的就是这 48 个。
    const tight = createBudgetWatch({ meshEntities: 900, materials: 47 }, 1);
    expect(tight.frame(materials.count + registry.materialCount, () => ({ meshEntities: actors.meshEntityCount, hasModels: registry.hasModelSlots }))).toEqual({ meshEntities: 8 * 15, materials: 48 });
    const p = actors.fighters[2]!;
    expect(p.parts.length).toBe(14);
    expect(hidden(p.root)).toBe(false);
    expect(materialsOf(p.parts[p.index['weapon']!]!)).toEqual([materials.weapon[3 + 1]]);
    // 槽位又能用了：木偶再次退役，17 个占位材质再次还掉；模型重新建出来（是新的实例），装备和队伍色按现在身上穿的重新摆好。
    registry.ready = ready;
    frame(1.2);
    expect(actors.retiredPuppets).toBe(8);
    expect(actors.meshEntityCount).toBe(8);
    expect(materials.count).toBe(18);
    expect(p.parts.length).toBe(0);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    expect(registry.meshEntityCount).toBe(8 * 7);
    const rebuilt = actors.heroModels.instanceOf(2)!;
    expect(rebuilt).not.toBe(model);
    expect(rebuilt.isShown).toBe(true);
    expect(hidden(rebuilt.nodes.get('weapon_a')!)).toBe(false);
    expect(hidden(rebuilt.nodes.get('helmet_a')!)).toBe(true);
    // 队伍布：还是 2 号队伍色的那份网格（登记处留着的同一份），材质是自带的。
    expect(materialsOf(rebuilt.nodes.get('team')!)).toEqual([registry.baseMaterial('character.hero', 'team_cloth')]);
    expect(meshOf(rebuilt.nodes.get('team')!)).toBe(registry.peekTintedMesh('character.hero', 'team', 't2'));
    expect(registry.peekTintedMesh('character.hero', 'team', 't2')).not.toBeNull();
    expectGear(rebuilt, 'weapon_a', 3);
    expect(materialsOf(rebuilt.nodes.get('weapon_a')!)).not.toContain(null);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([1, 1]);
    // 新的一局：退役的木偶没有部件可摆，不报错；模型照常显示，上一局的装备脱掉了。
    const next = createMatch({ seed: 9 });
    actors.beginMatch(next);
    actors.update(next, 1, DT, 2, 0);
    world.update(DT).unwrap();
    expect(actors.retiredPuppets).toBe(8);
    expect(rebuilt.isShown).toBe(true);
    expect(hidden(rebuilt.nodes.get('weapon_a')!)).toBe(true);
    void state;
  });

  it('倒地：播自己的 death 片段（不由代码放倒），播完再躺 1 秒后消失；软阴影不留在原地', async () => {
    const { actors, state, frame, world } = await heroWorld();
    frame(1);
    const f = state.fighters[1]!, p = actors.fighters[1]!;
    const model = actors.heroModels.instanceOf(1)!;
    f.alive = false;
    f.deathTick = state.tick;
    state.tick += 30;
    frame(1.5);
    expect(model.isShown).toBe(true);
    // 根实体没有被代码向后放倒（竖直分量 = 1 - 2(x² + z²)，站直是 1）。
    const quat = [...world.get(model.root, Transform).unwrap().quat] as number[];
    expect(1 - 2 * (quat[0]! ** 2 + quat[2]! ** 2)).toBeCloseTo(1, 5);
    state.tick += Math.round((1.2 + HERO_DEATH_LINGER) * 60);
    frame(4);
    expect(model.isShown).toBe(false);
    expect(p.shown).toBe(false);
  });

  it('剑跟着右手的挂点走：站着、跑着、出手时，剑尖到挂点的距离始终不变（剑是硬的，长约 0.75 米），而剑尖在世界里确实在动', async () => {
    const { actors, state, frame, wear, world, doc } = await heroWorld((s) => {
      for (const f of s.fighters) f.yaw = 0;
    });
    wear(0, 'weapon', 1);
    let now = 1;
    for (let i = 0; i < 12; i += 1) frame((now += DT));
    const model = actors.heroModels.instanceOf(0)!;
    const p = actors.fighters[0]!;
    const socket = () => measureSkinned(world, model, doc, p.x, p.z, ['weapon_a']).bone('socket_weapon_r');
    const tip = findSwordTip(world, model, doc, socket());
    // 握把中心在挂点上，剑尖离挂点约 0.75 米（剑全长 0.90 米）。
    expect(tip.length).toBeGreaterThan(0.7);
    expect(tip.length).toBeLessThan(0.8);
    const seen: [number, number, number][] = [];
    const follow = (frames: number, each: () => void = () => {}) => {
      for (let i = 0; i < frames; i += 1) {
        each();
        frame((now += DT));
        const at = skinnedVertex(world, model, doc, tip.vertex, tip.primitive), hand = socket();
        expect(Math.hypot(at[0] - hand[0], at[1] - hand[1], at[2] - hand[2])).toBeCloseTo(tip.length, 4);
        seen.push([at[0] - p.x, at[1] - p.y, at[2] - p.z]);
      }
    };
    follow(20);
    state.fighters[0]!.moveSpeed = 7;
    follow(36);
    state.fighters[0]!.moveSpeed = 0;
    state.fighters[0]!.lastAttackTick = state.tick;
    follow(30, () => (state.tick += 1));
    // 剑尖没有停在绑定姿势上：这 86 帧里它在三个方向上都走了几十厘米。
    for (const axis of [0, 1, 2]) expect(Math.max(...seen.map((s) => s[axis]!)) - Math.min(...seen.map((s) => s[axis]!))).toBeGreaterThan(0.3);
  });
});

// ── 躯干拧不拧：直接从文件里的动作数据算（每一段、每一个关键帧），不经过游戏运行时。

type Quat = [number, number, number, number];
const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qconj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const qrot = (q: Quat, v: readonly number[]): [number, number, number] => {
  const r = qmul(qmul(q, [v[0]!, v[1]!, v[2]!, 0]), qconj(q));
  return [r[0], r[1], r[2]];
};
const qangle = (q: Quat): number => (2 * Math.atan2(Math.hypot(q[0], q[1], q[2]), Math.abs(q[3])) * 180) / Math.PI;

interface ClipDoc {
  nodes: { name: string; children: number[]; transform: { translation: number[]; rotation: number[] } }[];
  animationClips: { name: string; channels: { targetNodeIndex: number; property: string; sampler: { input: Float32Array; output: Float32Array } }[] }[];
}

/** 躯干这条链上相邻两根骨头的搭配（名字一律小写；第 1 版文件里是首字母大写的同名骨头）。 */
const TORSO_PAIRS: readonly (readonly [string, string])[] = [
  ['hips', 'spine'], ['spine', 'spine1'], ['spine1', 'spine2'], ['spine2', 'neck'], ['neck', 'head'], ['spine2', 'leftshoulder'], ['spine2', 'rightshoulder'],
];

interface BonePose {
  readonly rot: Quat[];
  readonly pos: [number, number, number][];
}

/** 直接从 glb 的动作数据摆骨头：每段动作的关键帧时刻，和第 k 个关键帧里每根骨头在世界里的旋转 / 位置（缩放都是 1）。 */
async function clipRig(path: string) {
  const bytes = new Uint8Array(readFileSync(path));
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, path);
  if (!parsed.ok) throw new Error(`解析失败：${path}`);
  const doc = parsed.value as unknown as ClipDoc;
  const parent = new Map<number, number>();
  doc.nodes.forEach((n, i) => n.children.forEach((c) => parent.set(c, i)));
  const order: number[] = [];
  const visit = (i: number) => {
    order.push(i);
    doc.nodes[i]!.children.forEach(visit);
  };
  doc.nodes.forEach((_, i) => {
    if (!parent.has(i)) visit(i);
  });
  const index = new Map(doc.nodes.map((n, i) => [n.name.toLowerCase(), i] as const));
  const pose = (rotation: (i: number) => Quat, translation: (i: number) => readonly number[]): BonePose => {
    const rot: Quat[] = [], pos: [number, number, number][] = [];
    for (const i of order) {
      const up = parent.get(i);
      if (up === undefined) {
        rot[i] = rotation(i);
        pos[i] = [translation(i)[0]!, translation(i)[1]!, translation(i)[2]!];
      } else {
        rot[i] = qmul(rot[up]!, rotation(i));
        const t = qrot(rot[up]!, translation(i));
        pos[i] = [pos[up]![0] + t[0], pos[up]![1] + t[1], pos[up]![2] + t[2]];
      }
    }
    return { rot, pos };
  };
  const rest = pose((i) => doc.nodes[i]!.transform.rotation as Quat, (i) => doc.nodes[i]!.transform.translation);
  const clips = new Map(doc.animationClips.map((clip) => {
    const rotations = new Map<number, Float32Array>(), translations = new Map<number, Float32Array>();
    let times = new Float32Array(0);
    for (const ch of clip.channels) {
      if (ch.property === 'rotation') rotations.set(ch.targetNodeIndex, ch.sampler.output);
      if (ch.property === 'translation') translations.set(ch.targetNodeIndex, ch.sampler.output);
      if (ch.sampler.input.length > times.length) times = ch.sampler.input as Float32Array<ArrayBuffer>;
    }
    const at = (k: number): BonePose => {
      const key = (out: Float32Array, size: number) => [...out.subarray(Math.min(k, out.length / size - 1) * size, Math.min(k, out.length / size - 1) * size + size)];
      return pose(
        (i) => (rotations.has(i) ? (key(rotations.get(i)!, 4) as Quat) : (doc.nodes[i]!.transform.rotation as Quat)),
        (i) => (translations.has(i) ? key(translations.get(i)!, 3) : doc.nodes[i]!.transform.translation),
      );
    };
    return [clip.name, { times, at }] as const;
  }));
  return { index, rest, clips };
}

/**
 * 一个 glb 里每段动作的“躯干拧了多少”：
 *  twist[片段] = 全部关键帧、全部相邻躯干骨里，两根骨头相对绑定姿势转过的角度之差的最大值（度；0 = 两根骨头一起动，像一整块）；
 *  shoulders[片段] = 两个肩关节（上臂的根）之间的最小距离 ÷ 绑定姿势里的距离（1 = 肩宽没变；胸被翻面时两肩会缩到一半）。
 */
async function torsoTwist(path: string): Promise<{ twist: Record<string, number>; worstPair: Record<string, string>; shoulders: Record<string, number> }> {
  const { index, rest, clips } = await clipRig(path);
  const width = (p: [number, number, number][]) => Math.hypot(...[0, 1, 2].map((k) => p[index.get('leftarm')!]![k]! - p[index.get('rightarm')!]![k]!));
  const twist: Record<string, number> = {}, worstPair: Record<string, string> = {}, shoulders: Record<string, number> = {};
  for (const [name, clip] of clips) {
    twist[name] = 0;
    shoulders[name] = Infinity;
    for (let k = 0; k < clip.times.length; k += 1) {
      const now = clip.at(k);
      // 一根骨头相对绑定姿势转了多少（世界空间）。
      const delta = (bone: string): Quat => qmul(now.rot[index.get(bone)!]!, qconj(rest.rot[index.get(bone)!]!));
      for (const [a, b] of TORSO_PAIRS) {
        const angle = qangle(qmul(qconj(delta(a)), delta(b)));
        if (angle > twist[name]!) {
          twist[name] = angle;
          worstPair[name] = `${a}>${b} 第 ${k} 帧`;
        }
      }
      shoulders[name] = Math.min(shoulders[name]!, width(now.pos) / width(rest.pos));
    }
  }
  return { twist, worstPair, shoulders };
}

describe('躯干不拧成麻花（逐帧，直接从动作数据算）', () => {
  it('10 段动作的每一个关键帧：相邻两根躯干骨（胯→腰→胸→脖子→头、胸→两肩）相对转角不超过 35 度，两肩的间距不缩（复核前的那一版里胸那根骨头是被翻了面的：110～180 度）', async () => {
    const now = await torsoTwist(HERO_PATH);
    const fmt = (r: Record<string, number>, digits: number) => Object.entries(r).map(([k, v]) => `${k} ${v.toFixed(digits)}`).join('、');
    console.log(`[战士] 相邻躯干骨最大相对转角（度）：${fmt(now.twist, 0)}；最糟的是 ${JSON.stringify(now.worstPair)}`);
    console.log(`[战士] 两肩间距最小缩到绑定姿势的：${fmt(now.shoulders, 2)}`);
    expect(Object.keys(now.twist).sort()).toEqual(['attack_1', 'death', 'hit', 'idle', 'run', 'skill_cast', 'skill_cleave', 'skill_dash', 'skill_sweep', 'skill_whirl']);
    // 实测：idle 21、run 8、attack_1 29、skill_whirl 25、hit 34、death 29、skill_dash 13、skill_cleave 31、skill_sweep 29、skill_cast 22（最大的是“脖子→头”：挨打时头甩到一边）。
    // 复核前的那一版（同一把尺子量）：run 180、skill_whirl 179、death 177、hit 167、attack_1 160——胸被翻面，腰拧成一个点，铠甲跟着塌。
    for (const clip of Object.keys(now.twist)) expect(now.twist[clip]!, clip).toBeLessThan(35);
    expect(now.twist['run']!).toBeLessThan(12);
    // 两肩：胸被翻面时两个肩关节会缩到绑定间距的一半左右（复核前 skill_whirl 0.36、attack_1 0.47、death 0.53、hit 0.57、run 0.96）；现在全程 1.01。
    for (const clip of Object.keys(now.shoulders)) expect(now.shoulders[clip]!, clip).toBeGreaterThan(0.97);
  });
});

describe('4 段职业动作（直接从动作数据算；战士朝 +Z，左边是 +X）', () => {
  const NEW = ['skill_dash', 'skill_cleave', 'skill_sweep', 'skill_cast'] as const;
  /** 剑尖在剑的挂点坐标系里：沿 +Y 0.748 米（weapon_a 的顶点量出来的）。 */
  const TIP = 0.748;

  async function study() {
    const rig = await clipRig(HERO_PATH);
    const bone = (pose: BonePose, name: string) => pose.pos[rig.index.get(name)!]!;
    const tip = (pose: BonePose): [number, number, number] => {
      const hand = bone(pose, 'socket_weapon_r'), along = qrot(pose.rot[rig.index.get('socket_weapon_r')!]!, [0, TIP, 0]);
      return [hand[0] + along[0], hand[1] + along[1], hand[2] + along[2]];
    };
    const frames = (name: string) => {
      const clip = rig.clips.get(name)!;
      return [...clip.times].map((t, k) => ({ t, pose: clip.at(k) }));
    };
    /** 正好落在这一刻的关键帧（命中时刻都卡在关键帧上，不靠插值）。 */
    const at = (name: string, t: number) => {
      const hit = frames(name).find((f) => Math.abs(f.t - t) < 1e-4);
      if (!hit) throw new Error(`${name} 在 ${t} 秒没有关键帧`);
      return hit.pose;
    };
    /** 两个姿势差多少：全部骨头里最大的转角（度）和最大的位置差（米）。 */
    const gap = (a: BonePose, b: BonePose) => ({
      turn: Math.max(...a.rot.map((q, i) => qangle(qmul(qconj(q), b.rot[i]!)))),
      move: Math.max(...a.pos.map((p, i) => Math.hypot(p[0] - b.pos[i]![0], p[1] - b.pos[i]![1], p[2] - b.pos[i]![2]))),
    });
    return { rig, bone, tip, frames, at, gap };
  }

  it('根骨骼从头到尾一动不动（位移都归规则层）；直劈 / 横扫 / 施法的首尾就是 idle 的站姿，突进的首尾就是 run 里的一帧', async () => {
    const { bone, frames, at, gap, rig } = await study();
    const idle = at('idle', 0), run = frames('run');
    for (const name of NEW) {
      const list = frames(name), root = rig.index.get('root')!;
      for (const { pose } of list) {
        expect(gap({ rot: [pose.rot[root]!], pos: [bone(pose, 'root')] }, { rot: [list[0]!.pose.rot[root]!], pos: [bone(list[0]!.pose, 'root')] }).move, name).toBeLessThan(1e-6);
        expect(qangle(qmul(qconj(pose.rot[root]!), list[0]!.pose.rot[root]!)), name).toBeLessThan(0.01);
      }
      for (const end of [list[0]!.pose, list.at(-1)!.pose]) {
        const nearest = (name === 'skill_dash' ? run.map((f) => f.pose) : [idle]).map((p) => gap({ rot: end.rot.filter((_, i) => i !== root), pos: end.pos.filter((_, i) => i !== root) }, { rot: p.rot.filter((_, i) => i !== root), pos: p.pos.filter((_, i) => i !== root) }));
        expect(Math.min(...nearest.map((g) => g.turn)), name).toBeLessThan(0.1);
        expect(Math.min(...nearest.map((g) => g.move)), name).toBeLessThan(0.001);
      }
    }
  });

  it('踩住的脚不滑：脚尖贴着地的时候，一帧（1/60 秒）挪不到 2 毫米（突进是腾空掠过去的，不算）', async () => {
    const { bone, frames, at } = await study();
    const idle = at('idle', 0);
    for (const name of NEW.slice(1)) {
      const list = frames(name);
      for (const side of ['lefttoebase', 'righttoebase']) {
        const ground = bone(idle, side)[1];
        let planted = 0;
        for (let k = 1; k < list.length; k += 1) {
          const a = bone(list[k - 1]!.pose, side), b = bone(list[k]!.pose, side);
          if (Math.max(a[1], b[1]) - ground > 0.003) continue;
          planted += 1;
          expect(Math.hypot(a[0] - b[0], a[2] - b[2]), `${name} ${side} 第 ${k} 帧`).toBeLessThan(0.002);
        }
        // 每只脚将近一半以上的时间踩着地（跨步时才抬起来）。
        expect(planted / list.length, `${name} ${side}`).toBeGreaterThan(0.45);
      }
    }
  });

  it('skill_cleave：剑先举过头翻到身后，第 0.35 秒正好劈到最低点——在身前 1.3 米以外、离地 40 厘米以下，左右不偏', async () => {
    const { tip, frames, at } = await study();
    const path = frames('skill_cleave').map((f) => ({ t: f.t, tip: tip(f.pose) }));
    const windup = path.filter((f) => f.t < 0.35);
    expect(Math.max(...windup.map((f) => f.tip[1]))).toBeGreaterThan(2.2);
    expect(Math.min(...windup.map((f) => f.tip[2]))).toBeLessThan(-1);
    const hit = tip(at('skill_cleave', 0.35));
    expect(hit[1]).toBeCloseTo(Math.min(...path.map((f) => f.tip[1])), 6);
    expect(hit[1]).toBeGreaterThan(0.1);
    expect(hit[1]).toBeLessThan(0.4);
    expect(hit[2]).toBeGreaterThan(1.3);
    expect(Math.abs(hit[0])).toBeLessThan(0.25);
  });

  it('skill_sweep：剑先收到右后方，第 0.25 秒扫过正前方（偏离不到 10 度、腰到胸的高度），再带到左边', async () => {
    const { bone, tip, frames, at } = await study();
    const bearing = (pose: BonePose) => {
      const p = tip(pose), hips = bone(pose, 'hips');
      return (Math.atan2(p[0] - hips[0], p[2] - hips[2]) * 180) / Math.PI;
    };
    const windup = tip(at('skill_sweep', 0.15));
    expect(windup[0]).toBeLessThan(-0.6);
    expect(windup[2]).toBeLessThan(-0.8);
    const pose = at('skill_sweep', 0.25), hit = tip(pose);
    expect(Math.abs(bearing(pose))).toBeLessThan(10);
    expect(hit[2]).toBeGreaterThan(1.3);
    expect(hit[1]).toBeGreaterThan(0.9);
    expect(hit[1]).toBeLessThan(1.3);
    expect(tip(at('skill_sweep', 0.35))[0]).toBeGreaterThan(1);
    // 命中前后剑一直在往左扫，没有停顿也没有往回走。
    const swing = frames('skill_sweep').filter((f) => f.t > 0.18 && f.t < 0.34).map((f) => bearing(f.pose));
    for (let k = 1; k < swing.length; k += 1) expect(swing[k]!).toBeGreaterThan(swing[k - 1]!);
  });

  it('skill_cast：先蹲下收拢，第 0.3 秒两臂张到最开、胸挺起来；skill_dash：0.05 秒起整个人压低 20 厘米以上往前探', async () => {
    const { bone, at, frames } = await study();
    const span = (pose: BonePose) => Math.hypot(...[0, 1, 2].map((k) => bone(pose, 'lefthand')[k]! - bone(pose, 'righthand')[k]!));
    const gather = at('skill_cast', 0.2), burst = at('skill_cast', 0.3);
    expect(span(gather)).toBeLessThan(0.55);
    expect(span(burst)).toBeGreaterThan(1.15);
    expect(span(burst)).toBeGreaterThan(Math.max(...frames('skill_cast').map((f) => span(f.pose))) - 0.03);
    expect(bone(burst, 'head')[1] - bone(gather, 'head')[1]).toBeGreaterThan(0.12);
    const run = frames('run').map((f) => bone(f.pose, 'head'));
    for (const { pose } of frames('skill_dash').filter((f) => f.t > 0.049 && f.t < 0.17)) {
      expect(bone(pose, 'head')[1]).toBeLessThan(Math.min(...run.map((p) => p[1])) - 0.2);
      expect(bone(pose, 'head')[2]).toBeGreaterThan(Math.max(...run.map((p) => p[2])) + 0.2);
    }
  });
});

describe('跑步的步幅（实测）', () => {
  it('run 按原速播时，鞋底踩在地上的那一块往后蹬的平均速度 = 清单里的 runSpeed（两个完整循环、两只脚、整个着地段）；战士基础移速 7 米 / 秒时腿按 1.63 倍播，脚和地面对得上', async () => {
    const slot = resolveSlot('character.hero', MODEL_MANIFEST, IMPORTED_MODELS)!;
    const { actors, state, frame, world, doc } = await heroWorld((s) => {
      for (const f of s.fighters) f.yaw = 0;
    });
    // 以 runSpeed 的速度移动 = 动画按 1 倍速播。战士朝 +Z，所以“往后蹬”就是鞋底的 z 在变小（模型原地播，量的是脚相对身体的速度）。
    state.fighters[2]!.moveSpeed = slot.runSpeed;
    let now = 1;
    for (let i = 0; i < 12; i += 1) frame((now += DT));
    // 鞋底 = 身体网格里绑定姿势下离地不到 3 厘米的顶点，按左右分成两只脚（左脚在 +X）。
    const body = doc.meshes.findIndex((m) => m.name === 'body');
    const soles: [number[], number[]] = [[], []];
    for (let v = 0; v < doc.meshes[body]!.positions.length / 3; v += 1) {
      if (doc.meshes[body]!.positions[v * 3 + 1]! < 0.03) soles[doc.meshes[body]!.positions[v * 3]! > 0 ? 0 : 1].push(v);
    }
    expect(Math.min(soles[0].length, soles[1].length)).toBeGreaterThan(30);
    const model = actors.heroModels.instanceOf(2)!, p = actors.fighters[2]!;
    /** 每帧：两只脚每个鞋底顶点的 [离地高度, 前后位置]。 */
    const rows: [number, number][][][] = [];
    for (let i = 0; i < 73; i += 1) {
      frame((now += DT));
      rows.push(soles.map((list) => list.map((v) => {
        const at = skinnedVertex(world, model, doc, v, body);
        return [at[1] - p.y, at[2] - p.z] as [number, number];
      })));
    }
    // 着地的那只脚 = 鞋底最低点更低、并且离地不到 2 厘米的那只。它的鞋底里“前后两帧都贴着地（离地不到 1.5 厘米）”的那些顶点往后走的速度，
    // 就是“这一帧不滑的话人该走多快”。整个着地段都算（刚落地时快、快离地时慢），取平均。
    // 以前量的是脚踝、只取它最低的那十来帧（3.8）；脚踝在脚掌滚动时比着地点走得慢，所以偏低。
    // 复核时用“整只脚所有顶点的平均”量出 3.1：抬起来的脚跟也算了进去，更偏低。直接从 glb 用 120 帧 / 秒采样量着地的那一块：4.28。
    const lowOf = (foot: [number, number][]) => Math.min(...foot.map((v) => v[0]));
    const planted = rows.map((r) => {
      const side = lowOf(r[0]!) <= lowOf(r[1]!) ? 0 : 1;
      return lowOf(r[side]!) < 0.02 ? side : -1;
    });
    const speeds: number[] = [], bySide = [0, 0];
    for (let i = 1; i < rows.length; i += 1) {
      const side = planted[i]!;
      if (side < 0 || planted[i - 1] !== side) continue;
      const a = rows[i - 1]![side]!, b = rows[i]![side]!;
      const touching = a.map((_, k) => k).filter((k) => a[k]![0] < 0.015 && b[k]![0] < 0.015);
      if (touching.length === 0) continue;
      speeds.push(touching.reduce((sum, k) => sum + (a[k]![1] - b[k]![1]) / DT, 0) / touching.length);
      bySide[side]! += 1;
    }
    // 两个循环 72 个帧间隔里，绝大部分时间有一只脚在地上（两步之间腾空各 1～2 帧），左右脚各占一半左右。
    expect(speeds.length).toBeGreaterThan(55);
    expect(Math.min(...bySide)).toBeGreaterThan(24);
    const natural = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    console.log(`[战士] run 的步幅：鞋底着地的那一块对地平均 ${natural.toFixed(2)} 米 / 秒（${speeds.length} 个帧间隔，左脚 ${bySide[0]}、右脚 ${bySide[1]}；最慢 ${Math.min(...speeds).toFixed(2)}、最快 ${Math.max(...speeds).toFixed(2)}；清单 runSpeed ${slot.runSpeed}）`);
    expect(natural).toBeGreaterThan(4.15);
    expect(natural).toBeLessThan(4.5);
    // 着地段里速度很不匀：刚落地接近 5 米 / 秒，快离地时不到 1 米 / 秒——所以不管 runSpeed 填多少，脚都会有一点滑。
    expect(Math.max(...speeds)).toBeGreaterThan(4.5);
    expect(Math.min(...speeds)).toBeLessThan(1.5);
    expect(Math.abs(slot.runSpeed - natural) / natural).toBeLessThan(0.05);
    // 战士的基础移速是 7 米 / 秒：播放倍数 = 7 ÷ runSpeed = 1.63（没有碰到上限 1.8），鞋底的对地速度 = natural × 1.63，和人的速度差不到 4%。
    const base = state.fighters[2]!.stats.speed;
    expect(base).toBe(7);
    const rate = Math.min(1.8, Math.max(0.5, base / slot.runSpeed));
    expect(rate).toBeGreaterThan(1.55);
    expect(rate).toBeLessThan(1.7);
    const slip = 1 - (natural * rate) / base;
    expect(Math.abs(slip)).toBeLessThan(0.04);
    // 穿上加移速的装备（按 8.7 米 / 秒算）：倍数被上限 1.8 卡住，脚比地面慢一成左右。
    const fastSlip = 1 - (natural * Math.min(1.8, 8.7 / slot.runSpeed)) / 8.7;
    expect(fastSlip).toBeGreaterThan(0.06);
    expect(fastSlip).toBeLessThan(0.15);
    console.log(`[战士] 战士基础移速 ${base} 米 / 秒 → 播放 ${rate.toFixed(2)} 倍，脚比地面慢 ${(slip * 100).toFixed(1)}%（负数 = 快）；最快 8.7 米 / 秒时慢 ${(fastSlip * 100).toFixed(0)}%`);
  });
});

describe('出手的方向（实测）', () => {
  it('attack_1：出手后 0.1 秒内右手往前送出 30 厘米以上，剑尖在身前 0.8 米以外；原地砍时剑尖从正前方扫向左前方，边跑边砍时从右前方扫回正前方——两种情况命中那一刻（头 0.1 秒）偏离正前方都不到 20 度', async () => {
    const { actors, state, frame, measure, wear, world, doc } = await heroWorld((s) => {
      for (const f of s.fighters) f.yaw = 0;
    });
    wear(0, 'weapon', 0);
    wear(3, 'weapon', 0);
    let now = 1;
    for (let i = 0; i < 12; i += 1) frame((now += DT));
    const tipOf = (id: number) => findSwordTip(world, actors.heroModels.instanceOf(id)!, doc, measure(id).bone('socket_weapon_r'));
    const tips = { 0: tipOf(0), 3: tipOf(3) } as const;
    /** 这一帧：剑尖相对胯的 [往左多少, 离地多高, 往前多少]，右手相对胯的 [往右多少, 往前多少]，剑尖偏离正前方多少度（正 = 偏左）。战士朝 +Z，所以前面是 +Z、左边是 +X。 */
    const sample = (id: 0 | 3) => {
      const hips = measure(id).bone('hips'), hand = measure(id).bone('righthand');
      const at = skinnedVertex(world, actors.heroModels.instanceOf(id)!, doc, tips[id].vertex, tips[id].primitive);
      const tip = [at[0] - hips[0], at[1] - actors.fighters[id]!.y, at[2] - hips[2]] as const;
      return { tip, hand: [hips[0] - hand[0], hand[2] - hips[2]] as const, bearing: (Math.atan2(tip[0], tip[2]) * 180) / Math.PI };
    };
    const rest = sample(0);
    // ① 站着出手（整身播 attack_1），从出手那一拍起量 0.3 秒。
    state.fighters[0]!.lastAttackTick = state.tick;
    const seen: ReturnType<typeof sample>[] = [];
    for (let i = 0; i < 18; i += 1) {
      state.tick += 1;
      frame((now += DT));
      seen.push(sample(0));
    }
    const early = seen.slice(0, 6);
    // 命中的姿势在片段最开头（规则层在出手那一拍就结算伤害）：0.1 秒内右手往前送到 50 厘米以外（站姿时不到 12 厘米）。
    expect(rest.hand[1]).toBeLessThan(0.12);
    expect(Math.max(...early.map((s) => s.hand[1]))).toBeGreaterThan(0.5);
    // 剑尖全程在身前 0.8 米以外（敌人就在正前方）。
    expect(Math.min(...seen.map((s) => s.tip[2]))).toBeGreaterThan(0.8);
    // 命中那一刻（头 0.1 秒）剑尖从正前方（站姿带来的偏右几度）扫到偏左 19 度；之后最远到左前方 22 度（离中线 35 厘米），再收回正前方。
    expect(Math.min(...early.map((s) => s.bearing))).toBeGreaterThan(-8);
    expect(Math.max(...early.map((s) => s.bearing))).toBeLessThan(20);
    expect(Math.max(...seen.map((s) => s.bearing))).toBeGreaterThan(20);
    expect(Math.max(...seen.map((s) => s.bearing))).toBeLessThan(24);
    expect(Math.min(...seen.map((s) => s.bearing))).toBeGreaterThan(-8);
    expect(Math.max(...seen.map((s) => Math.abs(s.tip[0])))).toBeLessThan(0.37);
    // 并且是“扫”过去的：0.1 秒以后才到最左边，同时剑尖从离地 0.76 米抬到 1.05 米以上。
    const side = seen.map((s) => s.tip[0]);
    const leftMost = side.indexOf(Math.max(...side));
    expect(leftMost).toBeGreaterThan(5);
    expect(Math.max(...seen.map((s) => s.tip[1])) - seen[0]!.tip[1]).toBeGreaterThan(0.3);
    // ② 边跑边砍（3 号）：腿和胯继续播 run，只有 spine 以上播 attack_1。run 的胯比站姿的胯朝右偏约 21 度，上半身跟着偏，
    //    所以同一段出手动作落点偏右；动作里给上半身朝左补了 24 度，把“原地”和“边跑”的落点一左一右对半分。
    //    复核前那一版：原地 -14～+10 度，边跑边砍 -37～-22 度（明显砍在右前方）。
    state.fighters[3]!.moveSpeed = 7;
    for (let i = 0; i < 20; i += 1) frame((now += DT));
    state.fighters[3]!.lastAttackTick = state.tick;
    const running: ReturnType<typeof sample>[] = [];
    for (let i = 0; i < 18; i += 1) {
      state.tick += 1;
      frame((now += DT));
      running.push(sample(3));
    }
    const runEarly = running.slice(0, 6);
    // 命中那一刻（头 0.1 秒）：剑尖在右前方 13 度以内，往正前方扫（复核前是右前方 22～37 度）。具体数字随出手时腿跑到哪一步略有出入。
    // 2026-12-22 起上半身换成出手动作有 1/15 秒的淡入（以前是一帧换掉）：头两拍还在从提剑的位置（右前方 27 度）过来，量到 -17.5、-16.4 度，
    // 所以整段的下限从 -15 改成 -18；从第 3 拍起照旧守 -15（量到 -12.8），第 4 拍起完全换好了，守得更紧（量到 -6.5，和没有淡入时一样）。
    expect(Math.min(...runEarly.map((s) => s.bearing))).toBeGreaterThan(-18);
    expect(Math.min(...runEarly.slice(2).map((s) => s.bearing))).toBeGreaterThan(-15);
    expect(Math.min(...runEarly.slice(3).map((s) => s.bearing))).toBeGreaterThan(-8);
    expect(Math.max(...runEarly.map((s) => s.bearing))).toBeLessThan(3);
    expect(runEarly.at(-1)!.bearing).toBeGreaterThan(runEarly[0]!.bearing + 6);
    // 之后扫到正前方（-2 度），再收回跑步时提剑的位置（右前方 24～28 度：剑本来就提在身体右侧）。
    expect(Math.max(...running.map((s) => s.bearing))).toBeGreaterThan(-4);
    expect(Math.max(...running.map((s) => s.bearing))).toBeLessThan(3);
    expect(Math.min(...running.map((s) => s.bearing))).toBeGreaterThan(-30);
    expect(Math.min(...running.map((s) => s.tip[2]))).toBeGreaterThan(0.74);
    const cm = (v: number) => (v * 100).toFixed(0);
    const deg = (list: ReturnType<typeof sample>[]) => `${Math.min(...list.map((s) => s.bearing)).toFixed(0)}～${Math.max(...list.map((s) => s.bearing)).toFixed(0)} 度`;
    console.log(
      `[战士] attack_1 原地：站姿时剑尖在身前 ${cm(rest.tip[2])} 厘米、离地 ${cm(rest.tip[1])} 厘米；出手后 0.3 秒内剑尖在身前 ${cm(Math.min(...seen.map((s) => s.tip[2])))}～${cm(Math.max(...seen.map((s) => s.tip[2])))} 厘米，` +
        `偏离正前方 ${deg(seen)}（头 0.1 秒 ${deg(early)}；正 = 偏左），最左离中线 ${cm(side[leftMost]!)} 厘米（第 ${leftMost + 1} 帧），离地 ${cm(Math.min(...seen.map((s) => s.tip[1])))}～${cm(Math.max(...seen.map((s) => s.tip[1])))} 厘米；` +
        `右手最远在身体右侧 ${cm(Math.max(...seen.map((s) => s.hand[0])))} 厘米、身前 ${cm(Math.max(...seen.map((s) => s.hand[1])))} 厘米`,
    );
    console.log(`[战士] attack_1 边跑边砍：出手后 0.3 秒内剑尖偏离正前方 ${deg(running)}（头 0.1 秒 ${deg(runEarly)}），在身前 ${cm(Math.min(...running.map((s) => s.tip[2])))}～${cm(Math.max(...running.map((s) => s.tip[2])))} 厘米`);
  });
});

describe('动作落不落地（实测）', () => {
  it('跑步每一步都落地；回旋斩先跳起来再落回地面、不再陷进地里 13 厘米；倒地最后整个人平趴在地上（胯和脚都落下来，不再架空）；穿着靴子时靴底比脚底再低 1～3 厘米', async () => {
    const { actors, state, frame, measure, wear } = await heroWorld((s) => {
      for (const f of s.fighters) f.yaw = 0;
    });
    // 5、6、7 号穿着全套（量靴底），2、3、4 号不穿（量脚底）。
    for (const id of [5, 6, 7]) for (const slot of GEAR_SLOTS) wear(id, slot, 1);
    let now = 1;
    frame(now);
    /** 每帧量：不穿装备的那个人的最低点 / 最高点，穿着全套的那个人的靴底（sole）和全部节点的最低点（worn）（都相对各自脚下的地面）。 */
    const track = (bare: number, geared: number, frames: number, skip: number, each: () => void = () => {}) => {
      const low: number[] = [], high: number[] = [], sole: number[] = [], worn: number[] = [];
      for (let i = 0; i < frames; i += 1) {
        each();
        frame((now += DT));
        if (i < skip) continue;
        const m = measure(bare);
        low.push(m.minY - actors.fighters[bare]!.y);
        high.push(m.maxY - actors.fighters[bare]!.y);
        sole.push(measure(geared, ['boots_a']).minY - actors.fighters[geared]!.y);
        worn.push(measure(geared, MESH_NODES).minY - actors.fighters[geared]!.y);
      }
      return { low, high, sole, worn };
    };
    // 跑（2 号和 5 号）：过了 0.1 秒的过渡以后量一个完整循环（0.6 秒 = 36 帧）：每一步脚都落到地面（±1 厘米），两步之间腾空不到 10 厘米。
    state.fighters[2]!.moveSpeed = 7;
    state.fighters[5]!.moveSpeed = 7;
    const run = track(2, 5, 46, 10);
    expect(Math.abs(Math.min(...run.low))).toBeLessThan(0.01);
    expect(Math.max(...run.low)).toBeLessThan(0.1);
    expect(Math.min(...run.sole)).toBeGreaterThan(-0.03);
    // 站着、跑着、放技能时，全身最低的就是靴底（别的装备不会比靴底更低）。
    expect(Math.min(...run.worn)).toBeCloseTo(Math.min(...run.sole), 6);
    // 回旋斩（3 号和 6 号）：从出手那一拍起播 0.6 秒。先跳起来（最低点离地 24 厘米），再落回地面。
    // 第 1 版落地后会陷进地里 13 厘米；现在只有起跳的头一帧（从站姿过渡进来）低 4 厘米，落地那几帧低 1 厘米左右，最后站稳在地面上。
    state.fighters[3]!.lastWhirlwindTick = state.tick;
    state.fighters[6]!.lastWhirlwindTick = state.tick;
    const whirl = track(3, 6, 36, 0, () => (state.tick += 1));
    expect(Math.max(...whirl.low)).toBeGreaterThan(0.2);
    expect(Math.max(...whirl.low)).toBeLessThan(0.28);
    expect(Math.min(...whirl.low)).toBeGreaterThan(-0.045);
    expect(Math.min(...whirl.low.slice(1))).toBeGreaterThan(-0.02);
    expect(Math.abs(whirl.low.at(-1)!)).toBeLessThan(0.005);
    expect(Math.min(...whirl.sole)).toBeGreaterThan(-0.05);
    expect(Math.min(...whirl.worn)).toBeCloseTo(Math.min(...whirl.sole), 6);
    // 倒地（4 号和 7 号）：1.2 秒的片段播完，人平趴在地上——先跪下，再向前扑倒，腿伸直、两臂摊开、剑和盾平放。
    // 第 1 版是悬在离地 48 厘米的空中；复核前的那一版最低点贴了地，但胯骨还架在 34 厘米高、两只脚翘在 48～57 厘米高。
    // 中途有 1 帧脚尖会扎进地里 3 厘米多（穿靴子时 6 厘米）：文件里右脚尖的骨骼在第 14、15 个关键帧之间一下子转了 166 度，是动作数据的毛病。
    for (const id of [4, 7]) {
      state.fighters[id]!.alive = false;
      state.fighters[id]!.deathTick = state.tick;
    }
    const death = track(4, 7, 80, 0, () => (state.tick += 1));
    expect(Math.min(...death.low)).toBeGreaterThan(-0.04);
    expect(death.low.filter((v) => v < -0.02).length).toBeLessThanOrEqual(1);
    expect(Math.max(...death.low)).toBeLessThan(0.01);
    expect(Math.abs(death.low.at(-1)!)).toBeLessThan(0.005);
    // 最后一帧：全身最高点 0.38 米（肩胛 / 脚跟），胯骨和两个脚踝都落到离地 0.20 米（人平趴时这几个关节本来就在身体厚度的中间）。
    expect(death.high.at(-1)!).toBeLessThan(0.42);
    expect(death.high.at(-1)!).toBeGreaterThan(0.34);
    const lying = measure(4);
    const boneHeight = (name: string) => lying.bone(name)[1] - actors.fighters[4]!.y;
    for (const name of ['hips', 'spine2', 'head', 'leftfoot', 'rightfoot', 'leftleg', 'rightleg']) {
      expect(boneHeight(name), name).toBeGreaterThan(0.15);
      expect(boneHeight(name), name).toBeLessThan(0.26);
    }
    // 靴子：中途和以前一样（那 1 帧脚尖扎地），最后靴子离地 11 厘米左右（脚背绷着，脚尖没有戳进地里）。
    expect(Math.min(...death.sole)).toBeGreaterThan(-0.065);
    expect(death.sole.filter((v) => v < -0.035).length).toBeLessThanOrEqual(1);
    expect(death.sole.at(-1)!).toBeGreaterThan(0.08);
    expect(death.sole.at(-1)!).toBeLessThan(0.14);
    // 穿着全套趴下时，铠甲前片比身体鼓出来的那 4 厘米压进地面（在身体底下，从上面看不见）；
    // 对地是按“不穿装备的身体贴地”做的——反过来按铠甲对地，不穿铠甲的人就会悬空 4 厘米。
    expect(Math.min(...death.worn)).toBeGreaterThan(-0.065);
    expect(death.worn.at(-1)!).toBeGreaterThan(-0.048);
    expect(death.worn.at(-1)!).toBeLessThan(-0.032);
    // 剑（7 号穿着全套）：倒下的全过程剑身不扎进地里，最后平放在离地 3 厘米处。
    const sword = measure(7, ['weapon_a']).minY - actors.fighters[7]!.y;
    expect(sword).toBeGreaterThan(0.01);
    expect(sword).toBeLessThan(0.05);
    const cm = (v: number) => (v * 100).toFixed(1);
    console.log(
      `[战士] 全身最低点（厘米；括号里是穿着全套时的靴底）：跑步 ${cm(Math.min(...run.low))}～${cm(Math.max(...run.low))}（${cm(Math.min(...run.sole))}）；` +
        `回旋斩 ${cm(Math.min(...whirl.low))}～${cm(Math.max(...whirl.low))}（${cm(Math.min(...whirl.sole))}），最后一帧 ${cm(whirl.low.at(-1)!)}；` +
        `倒地 ${cm(Math.min(...death.low))}～${cm(Math.max(...death.low))}（${cm(Math.min(...death.sole))}），最后一帧最低 ${cm(death.low.at(-1)!)}、最高 ${cm(death.high.at(-1)!)}、` +
        `胯骨 ${cm(boneHeight('hips'))}、左右脚踝 ${cm(boneHeight('leftfoot'))} / ${cm(boneHeight('rightfoot'))}、靴底 ${cm(death.sole.at(-1)!)}、穿全套时最低（铠甲前片）${cm(death.worn.at(-1)!)}、剑 ${cm(sword)}`,
    );
  });
});

describe('主角更显眼（self-look.ts）', () => {
  it('只有 0 号放大、全身提亮；别人原样；不多占材质，没有一处退回；换装备时提亮的那一份早就备好了', async () => {
    setSelfLook(true);
    const { actors, registry, frame, wear, scaleOf, world, assets } = await heroWorld();
    for (const id of [0, 1]) wear(id, 'weapon', 0);
    let now = 1;
    for (let i = 0; i < 5; i += 1) frame((now += DT));
    const own = actors.heroModels.instanceOf(0)!, other = actors.heroModels.instanceOf(1)!;
    expect(scaleOf(own.root)).toEqual(Array(3).fill(Math.fround(SELF_LOOK.scale)));
    expect(scaleOf(other.root)).toEqual([1, 1, 1]);
    // 身体没有染色：提亮的就是 gain 本身，别人的没有顶点色。
    const colors = (model: ModelInstance, node: string) => nodeSlotColors(world, assets, model.nodes.get(node)!);
    for (const { color } of colors(own, 'body')) expect(color).toEqual(asVertexColor(SELF_LOOK.gain));
    for (const { color } of colors(other, 'body')) expect(color === null || color.every((v) => v === 1)).toBe(true);
    // 武器：同一档品质，自己的每个材质位都是别人的 gain 倍。
    const plain = colors(other, 'weapon_a');
    colors(own, 'weapon_a').forEach(({ slot, color }, i) => {
      expect(slot).toBe(plain[i]!.slot);
      for (let k = 0; k < 3; k += 1) expect(color![k]! / (plain[i]!.color?.[k] ?? 1)).toBeCloseTo(SELF_LOOK.gain[k]!, 4);
    });
    expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.vertexTintFallbacks]).toEqual([13, 0, 0]);
    for (let i = 0; i < 80 && registry.tintPrebuildPending > 0; i += 1) registry.pumpTintPrebuild();
    for (const name of GEAR_NODES) for (let k = 0; k < 7; k += 1) expect(registry.peekTintedMesh('character.hero', name, `r${k}.self`)).not.toBeNull();
    const built = registry.tintedMeshCount;
    for (const slot of GEAR_SLOTS) wear(0, slot, 4);
    frame((now += DT));
    expect(registry.tintedMeshCount).toBe(built);
  });
});

describe('四个职业的装束穿在身上', () => {
  /** 0～3 号各一个职业、穿着全套，脸朝 +Z；站着和跑一整圈，逐帧记标志件和武器的范围（相对脚底的中心）。 */
  async function wornBy(moveSpeed: number) {
    const { state, frame, measure, wear, actors, registry } = await heroWorld((s) => {
      s.fighters.forEach((f, i) => {
        f.yaw = 0;
        f.moveSpeed = moveSpeed;
        giveClass(f, CLASS_IDS[i % 4]!);
      });
    });
    for (let id = 0; id < 4; id += 1) for (const slot of GEAR_SLOTS) wear(id, slot, 3);
    let now = 1;
    for (let i = 0; i < 30; i += 1) frame((now += DT));
    const rows = CLASS_IDS.map(() => ({ sign: [9, -9, 9], weapon: [9, -9, 9], helmet: [9, -9, 9], armor: [9, -9, 9] }) as Record<string, number[]>);
    for (let i = 0; i < 40; i += 4) {
      for (let k = 0; k < 4; k += 1) frame((now += DT));
      CLASS_IDS.forEach((id, k) => {
        for (const part of PARTS) {
          const p = actors.fighters[k]!, box = measure(k, [`${part}_${id}`]), row = rows[k]![part]!;
          row[0] = Math.min(row[0]!, box.minY - p.y);
          row[1] = Math.max(row[1]!, box.maxY - p.y);
          row[2] = Math.min(row[2]!, box.minZ - p.z);
        }
      });
    }
    expect([registry.vertexTintFallbacks, state.fighters.length]).toEqual([0, 8]);
    return Object.fromEntries(CLASS_IDS.map((id, k) => [id, rows[k]!])) as Record<ClassId, Record<string, number[]>>;
  }

  it('站着和跑着：标志件挂在身上不拖地，武器握在手里不碰地', async () => {
    // 标志件的下沿最低到哪、往身后最远到哪（米；站着和跑着里更低 / 更远的那一次）。量出来是 0.89 / 0.24 / 0.67 / 0.64 和 0.38 / 0.54 / 1.19 / 0.56（逐风的飘带自己会飘，跑起来往后伸得更远）。
    const hem: Record<ClassId, number> = { cleaver: 0.85, bloodpact: 0.22, gale: 0.64, mist: 0.6 }, back: Record<ClassId, number> = { cleaver: 0.42, bloodpact: 0.58, gale: 1.24, mist: 0.6 };
    for (const [pose, rows] of [['站着', await wornBy(0)], ['跑着', await wornBy(7)]] as const) {
      for (const id of CLASS_IDS) {
        const { sign, weapon, helmet, armor } = rows[id] as Record<string, [number, number, number]>, who = `${id} ${pose}`;
        // 血契的披风最长，也离地 20 厘米以上；逐风的飘带往后伸 1 米出头，别的都贴着背。
        expect(sign[0], who).toBeGreaterThan(hem[id]);
        expect(-sign[2], who).toBeLessThan(back[id]);
        expect(-sign[2] > 1, who).toBe(id === 'gale');
        // 武器在手上（腰的高度附近），刃尖离地 40 厘米以上。
        expect(weapon[0], who).toBeGreaterThan(0.4);
        expect(weapon[1], who).toBeLessThan(1.25);
        // 头盔在头上，铠甲在躯干上：没有哪一件飘走或者掉到脚边。头顶标签挂在 HERO_LABEL_HEIGHT，不会被盖住。
        expect(helmet[0], who).toBeGreaterThan(id === 'mist' ? 1.18 : 1.3);
        expect(helmet[1], who).toBeLessThan(HERO_LABEL_HEIGHT - 0.2);
        expect(sign[1], who).toBeLessThan(HERO_LABEL_HEIGHT - 0.2);
        expect(armor[0], who).toBeGreaterThan(0.5);
        expect(armor[1], who).toBeLessThan(1.65);
      }
    }
  });
});

describe('逐风的飘带（第 5 版：每条 3 节自己的骨骼）', () => {
  /** 飘带的点：sign_gale 布那一块里只跟 ribbon_ 骨骼的顶点（两条 × 301 个）；tails = 每条最末端的那个点。 */
  function ribbonPoints(doc: HeroDoc) {
    const primitive = doc.meshes.findIndex((m) => m.name === 'sign_gale'), mesh = doc.meshes[primitive]!;
    const owner = (v: number) => jointName(doc, mesh.joints0[v * 4]!);
    const all = Array.from({ length: mesh.positions.length / 3 }, (_, v) => v).filter((v) => owner(v).startsWith('ribbon_'));
    const far = (side: string) => all.filter((v) => owner(v).startsWith(side)).reduce((best, v) => (mesh.positions[v * 3 + 2]! < mesh.positions[best * 3 + 2]! ? v : best));
    // 隔 4 个取一个就够看出高低了，全算太慢。
    return { primitive, some: all.filter((_, i) => i % 4 === 0), tails: [far('ribbon_l'), far('ribbon_r')] as const };
  }
  /** 0 号是逐风，脸朝 +Z。at = 飘带上某个点相对战士脚底的位置。 */
  async function gale(prepare: (f: MatchState['fighters'][number]) => void = () => {}) {
    const all = await heroWorld((s) => {
      s.fighters[0]!.yaw = 0;
      giveClass(s.fighters[0]!, 'gale');
      prepare(s.fighters[0]!);
    });
    const points = ribbonPoints(all.doc), p = all.actors.fighters[0]!;
    const at = (v: number) => { const [x, y, z] = skinnedVertex(all.world, all.actors.heroModels.instanceOf(0)!, all.doc, v, points.primitive); return [x - p.x, y - p.y, z - p.z] as const; };
    let now = 1;
    const step = (frames: number, ticks = 0) => { for (let i = 0; i < frames; i += 1) { all.state.tick += ticks; all.frame((now += DT)); } };
    step(20);
    return { ...all, points, at, step };
  }

  it('倒地：飘带跟着落下来，最后贴着身体和地面（第 4 版会竖到离地 1.2 米），躺着的那一秒也不动；不钻到地底下', async () => {
    const { state, points, at, step } = await gale();
    const f = state.fighters[0]!;
    f.alive = false;
    f.deathTick = state.tick;
    const heights = () => points.some.map((v) => at(v)[1]);
    let lowest = 9;
    for (let i = 0; i < 12; i += 1) {
      step(6, 1);
      lowest = Math.min(lowest, ...heights());
    }
    const lying = heights();
    // 根部系在后颈，趴着时后颈离地约 0.4 米；一大半的点低于 0.2 米，末端贴地。
    expect(Math.max(...lying)).toBeLessThan(0.45);
    expect(lying.filter((y) => y < 0.2).length / lying.length).toBeGreaterThan(0.45);
    for (const v of points.tails) expect(at(v)[1]).toBeLessThan(0.05);
    expect(lowest).toBeGreaterThan(-0.03);
    step(40, 1);
    heights().forEach((y, i) => expect(y).toBeCloseTo(lying[i]!, 5));
  });

  it('站着和跑着：飘带真的在飘，跑起来抬得更高；都往身后去，不碰地', async () => {
    const range = async (moveSpeed: number) => {
      const { points, at, step } = await gale((f) => (f.moveSpeed = moveSpeed));
      const seen: (readonly [number, number, number])[][] = [[], []];
      for (let i = 0; i < 40; i += 1) {
        step(3);
        points.tails.forEach((v, k) => seen[k]!.push(at(v)));
      }
      return seen.map((path) => ({
        low: Math.min(...path.map((q) => q[1])), front: Math.max(...path.map((q) => q[2])), mean: path.reduce((sum, q) => sum + q[1], 0) / path.length,
        swing: Math.max(...[0, 1, 2].map((k) => Math.max(...path.map((q) => q[k]!)) - Math.min(...path.map((q) => q[k]!)))),
      }));
    };
    const idle = await range(0), run = await range(7);
    for (const k of [0, 1]) {
      expect(idle[k]!.swing).toBeGreaterThan(0.08);
      expect(run[k]!.swing).toBeGreaterThan(0.12);
      expect(Math.max(idle[k]!.swing, run[k]!.swing)).toBeLessThan(0.5);
      expect(run[k]!.mean).toBeGreaterThan(idle[k]!.mean + 0.1);
      expect(idle[k]!.low).toBeGreaterThan(0.6);
      expect(Math.max(idle[k]!.front, run[k]!.front)).toBeLessThan(-0.5);
    }
  });

  it('循环和衔接：站和跑的首尾是同一个姿势；直劈 / 横扫 / 施法从站姿开始、回到站姿；每两个关键帧之间哪一节都转不过 40 度（倒地最猛，别的不到 30 度）', async () => {
    const { index, clips } = await clipRig(HERO_PATH);
    const local = (name: string, k: number) => { const pose = clips.get(name)!.at(k); return RIBBONS.map((bone, i) => qmul(qconj(pose.rot[index.get(i % 3 === 0 ? 'spine2' : RIBBONS[i - 1]!)!]!), pose.rot[index.get(bone)!]!)); };
    const apart = (a: Quat[], b: Quat[]) => Math.max(...a.map((q, i) => { const d = qangle(qmul(qconj(q), b[i]!)); return Math.min(d, 360 - d); }));
    const last = (name: string) => clips.get(name)!.times.length - 1;
    for (const name of ['idle', 'run']) expect(apart(local(name, 0), local(name, last(name))), name).toBeLessThan(0.1);
    for (const name of ['skill_cleave', 'skill_sweep', 'skill_cast']) for (const k of [0, last(name)]) expect(apart(local(name, k), local('idle', 0)), name).toBeLessThan(0.1);
    for (const [name, clip] of clips) {
      for (let k = 1; k < clip.times.length; k += 1) expect(apart(local(name, k - 1), local(name, k)), `${name} 第 ${k} 帧`).toBeLessThan(name === 'death' ? 40 : 30);
    }
  });

  it('边跑边打：飘带跟上半身走，出手的这半秒一直在身后，尾巴不高过后颈，也没有哪一帧跳出去', async () => {
    const { state, points, at, step } = await gale((f) => (f.moveSpeed = 7));
    state.fighters[0]!.lastAttackTick = state.tick;
    let before = points.tails.map(at);
    for (let i = 0; i < 40; i += 1) {
      step(1, 1);
      const now = points.tails.map(at);
      now.forEach((q, k) => {
        expect(q[2], `第 ${i} 帧`).toBeLessThan(-0.4);
        expect(q[1], `第 ${i} 帧`).toBeLessThan(1.4);
        expect(Math.hypot(...q.map((v, a) => v - before[k]![a]!)), `第 ${i} 帧`).toBeLessThan(0.3);
      });
      before = now;
    }
  });
});

/**
 * 人类战士第 2 版（assets/models/characters/hero_warrior.glb，2026-12-16 接入）的专门测试。
 * 这个文件是在 Blender 里做的：合规的身体 + 队伍布（裙片和盾）+ 甲套装备 4 件（短剑 / 头盔 / 铠甲 / 靴子），
 * 就是 assets/models/_test/hero_warrior_v2.glb 原样拷过来的（美术侧的报告见同目录的 hero_warrior_v2.report.md）。
 * 这里把“现在到底是什么样”钉住：换成下一版文件时这里会有测试失败，正好逐条重新核对。
 *
 * 四层：
 *  1. 文件本身：节点 / 材质 / 贴图 / 骨骼的名字和数量、三角面数、谁挂在哪根骨骼上——全部对照 docs/asset-list.md 的约定；
 *  2. 清单 / 索引（纯数据）：槽位用上了这个文件，缺的只剩乙套、丙套的 8 个装备节点；6 段动作的名字和时长；
 *  3. 运行时（真的引擎 World，没有渲染器）：用引擎自己的蒙皮算法（骨骼世界矩阵 × 逆绑定矩阵，再按权重混合——
 *     和显卡上做的是同一个算式）把顶点算出来，核对身高 1.8 米、脚踩在地上、脸朝移动方向；8 个人的队伍布各染各的颜色；
 *     装备穿上 / 脱下时节点显示 / 隐藏、按品质染色；“变强了”整个人鼓一下；模型用不了时占位木偶回来；剑跟着右手的挂点走；
 *  4. 动作的实测值：跑步的步幅（决定脚滑不滑）、出手的方向、落不落地（回旋斩、倒地）。
 *
 * 这里证明不了的：画面上实际的样子（贴图、染色后的明暗、法线、衬甲从铠甲里露出来多少）、帧率、动作好不好看。要靠构建后截图 / 真人看。
 * 加载用的是 glb-memory-source.ts 的内存加载器（不解贴图、不经过资源包）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { createMatch } from '../../sim/match.ts';
import type { MatchState, Slot } from '../../sim/types.ts';
import { ActorView, MAJOR_REALM_POP, POWER_POP_SECONDS, powerPopScale } from '../actor-view.ts';
import { createBudgetWatch } from '../budget-watch.ts';
import { buildClipTable, ClipDriver, missingStates, oneShotSeconds } from '../clip-map.ts';
import { createMaterials } from '../materials.ts';
import { HERO_LABEL_HEIGHT } from '../hero-model.ts';
import { HERO_DEATH_LINGER } from '../model-hero-layer.ts';
import type { ModelInstance } from '../model-instance.ts';
import { acquireModelRegistry, tintColor } from '../model-registry.ts';
import { resolveSlot, slotReport } from '../model-slots.ts';
import { wornRarity } from '../rarity-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { newItem } from './loot-fixtures.ts';
import { measureSkinned, skinnedVertex, type SkinnedDoc } from './skin-measure.ts';

const HERO = 'characters/hero_warrior.glb';
const HERO_PATH = `assets/models/${HERO}`;
/** 约定的名字（docs/asset-list.md 3.2）：6 个带网格的节点、4 个材质、4 根挂点骨骼。 */
const MESH_NODES = ['armor_a', 'body', 'boots_a', 'helmet_a', 'team', 'weapon_a'];
const GEAR_NODES = ['weapon_a', 'helmet_a', 'armor_a', 'boots_a'];
const MATERIALS = ['body', 'gear_metal', 'gear_trim', 'team_cloth'];
const SOCKETS = ['socket_back', 'socket_head', 'socket_shield_l', 'socket_weapon_r'];
/** 不穿装备时看得见的部分。 */
const BARE = ['body', 'team'];
const GEAR_SLOTS: readonly Slot[] = ['weapon', 'helmet', 'armor', 'boots'];
/** 三角面上限（规格 2.4）和这一版的实际数。 */
const TRIANGLE_CAPS: Record<string, number> = { body: 5000, team: 1200, weapon_a: 600, helmet_a: 900, armor_a: 2500, boots_a: 800 };
const TRIANGLES: Record<string, number> = { body: 4576, team: 568, weapon_a: 506, helmet_a: 760, armor_a: 2114, boots_a: 740 };
const DT = 1 / 60;
const heroBytes = (): Uint8Array => new Uint8Array(readFileSync(HERO_PATH));

const cleanups: (() => void)[] = [];
afterEach(() => {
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
  images: { name?: string; mimeType?: string }[];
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

describe('文件本身（Blender 导出的第 2 版）', () => {
  it('就是 _test/hero_warrior_v2.glb 原样拷过来的（原件还在的话逐字节相同）', () => {
    const source = 'assets/models/_test/hero_warrior_v2.glb';
    if (!existsSync(source)) return;
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    expect(sha(HERO_PATH)).toBe(sha(source));
  });

  it('结构：一个有名字的顶层节点，下面是 6 个蒙皮网格节点和骨架；节点、贴图、采样器都有名字且不重名（否则引擎拒绝导入）；没有用扩展', () => {
    const json = glbJson(heroBytes());
    expect(json.extensionsUsed ?? []).toEqual([]);
    expect(json.scenes).toHaveLength(1);
    expect(json.scenes[0]!.nodes).toHaveLength(1);
    const top = json.nodes[json.scenes[0]!.nodes[0]!]!;
    expect(top.name).toBe('hero_warrior_rig');
    const children = top.children!.map((i) => json.nodes[i]!);
    expect(children.map((n) => n.name).sort()).toEqual([...MESH_NODES, 'root'].sort());
    // 39 个节点 = 顶层 1 + 网格 6 + 骨骼 32；一副骨架。
    expect(json.nodes).toHaveLength(39);
    expect(json.skins).toHaveLength(1);
    expect(json.skins[0]!.joints).toHaveLength(32);
    for (const list of [json.nodes, json.images, json.samplers]) {
      expect(list.every((item) => typeof item.name === 'string' && item.name !== '')).toBe(true);
      expect(new Set(list.map((item) => item.name)).size).toBe(list.length);
    }
    // 名字只用小写字母、数字、下划线（规格 2.5）；骨骼和网格节点不重名（程序按名字找节点，重名时只认先遇到的）。
    expect(json.nodes.every((n) => /^[a-z0-9_]+$/.test(n.name!))).toBe(true);
    // 顶层节点和 6 个网格节点都没有自己的位移 / 旋转 / 缩放（引擎的蒙皮不看网格节点自己的变换，写了会对不上）。
    for (const node of [top, ...children.filter((n) => n.mesh !== undefined)]) {
      expect(node.matrix).toBeUndefined();
      expect(node.translation ?? [0, 0, 0]).toEqual([0, 0, 0]);
      expect(node.rotation ?? [0, 0, 0, 1]).toEqual([0, 0, 0, 1]);
      expect(node.scale ?? [1, 1, 1]).toEqual([1, 1, 1]);
    }
    // 6 个网格节点：全部蒙皮到同一副骨架；节点名 = 网格名（资产编号按网格名记）。
    const meshNodes = json.nodes.filter((n) => n.mesh !== undefined);
    expect(meshNodes.map((n) => n.name).sort()).toEqual(MESH_NODES);
    for (const node of meshNodes) {
      expect(node.skin).toBe(0);
      expect(json.meshes[node.mesh!]!.name).toBe(node.name);
    }
  });

  it('材质：正好是约定的 4 个（body / team_cloth / gear_metal / gear_trim）；没有自发光、底色倍数是 1；只有队伍布是双面；装备的两个材质共用一套图集', () => {
    const json = glbJson(heroBytes());
    expect(json.materials.map((m) => m.name).sort()).toEqual(MATERIALS);
    for (const material of json.materials) {
      // 染色是“把底色换成要染的颜色去乘贴图”，镶边的微光是程序加的：文件里写了自发光或压暗的底色都会让颜色不对。
      expect(material.emissiveTexture).toBeUndefined();
      expect(material.emissiveFactor ?? [0, 0, 0]).toEqual([0, 0, 0]);
      expect(material.pbrMetallicRoughness.baseColorFactor ?? [1, 1, 1, 1]).toEqual([1, 1, 1, 1]);
      expect(material.alphaMode ?? 'OPAQUE').toBe('OPAQUE');
      expect(material.doubleSided === true).toBe(material.name === 'team_cloth');
      // 三张图：底色、法线、ORM；遮蔽和“金属度 / 粗糙度”读的是同一张 ORM。
      const pbr = material.pbrMetallicRoughness;
      expect(pbr.baseColorTexture).toBeDefined();
      expect(material.normalTexture).toBeDefined();
      expect(pbr.metallicRoughnessTexture).toBeDefined();
      expect(material.occlusionTexture?.index).toBe(pbr.metallicRoughnessTexture!.index);
    }
    // 9 张贴图 = 身体 / 装备 / 队伍布各 3 张，都是内嵌的 PNG；全文件只有 1 个采样器。
    expect(json.images.map((i) => i.name).sort()).toEqual(
      ['body', 'gear', 'team'].flatMap((set) => ['basecolor', 'normal', 'orm'].map((kind) => `hero_${set}_${kind}`)).sort(),
    );
    expect(json.images.every((i) => i.mimeType === 'image/png')).toBe(true);
    expect(json.samplers.map((s) => s.name)).toEqual(['hero_sampler']);
    const imageOf = (ref: GltfTextureRef | undefined) => json.images[json.textures[ref!.index]!.source]!.name;
    const by = Object.fromEntries(json.materials.map((m) => [m.name, [imageOf(m.pbrMetallicRoughness.baseColorTexture), imageOf(m.normalTexture), imageOf(m.pbrMetallicRoughness.metallicRoughnessTexture)]]));
    expect(by).toEqual({
      body: ['hero_body_basecolor', 'hero_body_normal', 'hero_body_orm'],
      team_cloth: ['hero_team_basecolor', 'hero_team_normal', 'hero_team_orm'],
      gear_metal: ['hero_gear_basecolor', 'hero_gear_normal', 'hero_gear_orm'],
      gear_trim: ['hero_gear_basecolor', 'hero_gear_normal', 'hero_gear_orm'],
    });
  });

  it('网格：身体 1 个材质、队伍布 1 个、四件装备各“金属 + 镶边”两个；三角面数都在规格上限以内（全穿上 9,264 / 11,000）；没有顶点色', () => {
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
      body: ['body'], team: ['team_cloth'],
      weapon_a: ['gear_metal', 'gear_trim'], helmet_a: ['gear_metal', 'gear_trim'], armor_a: ['gear_metal', 'gear_trim'], boots_a: ['gear_metal', 'gear_trim'],
    });
    expect(triangles).toEqual(TRIANGLES);
    for (const [name, count] of Object.entries(triangles)) expect(count).toBeLessThanOrEqual(TRIANGLE_CAPS[name]!);
    expect(Object.values(triangles).reduce((a, b) => a + b, 0)).toBe(9264);
    expect(Object.values(TRIANGLE_CAPS).reduce((a, b) => a + b, 0)).toBe(11000);
  });

  it('骨架：32 根骨骼（上限 45），全部小写；spine 下面是躯干、头、两条手臂和 4 根挂点骨骼，胯和腿不在它下面（所以边跑边砍时腿能继续跑）', async () => {
    const doc = await parseHero();
    const skeleton = doc.skeletons[0]!;
    expect(doc.skeletons).toHaveLength(1);
    expect(skeleton.jointCount).toBe(32);
    expect(skeleton.jointCount).toBeLessThanOrEqual(45);
    const names = skeleton.jointPaths.map((p) => p.split('/').pop()!);
    expect(names.every((n) => /^[a-z0-9_]+$/.test(n))).toBe(true);
    expect(new Set(names).size).toBe(32);
    // 骨骼名和网格节点名没有撞的。
    expect(names.filter((n) => MESH_NODES.includes(n))).toEqual([]);
    // 上半身 = spine 自己和它下面的全部骨骼：20 根。
    const upper = skeleton.jointPaths.filter((p) => p.includes('/spine')).map((p) => p.split('/').pop()!);
    expect(upper.sort()).toEqual([
      'head', 'head_end', 'leftarm', 'leftforearm', 'lefthand', 'lefthand_end', 'leftshoulder', 'neck', 'rightarm', 'rightforearm', 'righthand', 'righthand_end', 'rightshoulder',
      'socket_back', 'socket_head', 'socket_shield_l', 'socket_weapon_r', 'spine', 'spine1', 'spine2',
    ]);
    const lower = skeleton.jointPaths.filter((p) => !p.includes('/spine')).map((p) => p.split('/').pop()!);
    expect(lower.sort()).toEqual(['hips', 'leftfoot', 'leftleg', 'lefttoebase', 'lefttoebase_end', 'leftupleg', 'rightfoot', 'rightleg', 'righttoebase', 'righttoebase_end', 'rightupleg', 'root']);
    // spine 是胯上面的第一根；4 根挂点骨骼各挂在该挂的地方：右手掌、左前臂、头、背。
    const parentOf = (name: string) => skeleton.jointPaths.find((p) => p.endsWith(`/${name}`))!.split('/').at(-2);
    expect(parentOf('spine')).toBe('hips');
    expect(SOCKETS.map(parentOf)).toEqual(['spine2', 'head', 'leftforearm', 'righthand']);
  });

  it('蒙皮：每个顶点最多 4 根骨骼、权重之和是 1；剑 100% 挂在右手挂点上、头盔 100% 挂在头的挂点上、盾 100% 挂在左前臂的挂点上；铠甲和靴子跟着身体的骨骼', async () => {
    const doc = await parseHero();
    // 10 个图元（身体 1、队伍布 1、四件装备各 2），7,924 个顶点。
    expect(doc.meshes.map((m) => m.name)).toEqual(['armor_a', 'armor_a', 'body', 'boots_a', 'boots_a', 'helmet_a', 'helmet_a', 'team', 'weapon_a', 'weapon_a']);
    expect(doc.meshes.reduce((sum, m) => sum + m.positions.length / 3, 0)).toBe(7924);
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
    // 队伍布 = 盾（527 个顶点，整块跟左前臂的挂点）+ 裙片（其余 226 个顶点，跟胯和腿）。
    expect(stats['team']!.vertices).toBe(753);
    expect(stats['team']!.rigid['socket_shield_l']).toBe(527);
    expect([...stats['team']!.joints].some((j) => j === 'hips' || j.endsWith('upleg'))).toBe(true);
    // 铠甲、靴子、身体都不碰挂点骨骼；靴子只跟腿和脚。
    for (const name of ['armor_a', 'boots_a', 'body']) expect([...stats[name]!.joints].filter((j) => j.startsWith('socket_'))).toEqual([]);
    expect([...stats['boots_a']!.joints].every((j) => /leg|foot|toebase/.test(j))).toBe(true);
    expect([...stats['armor_a']!.joints]).toEqual(expect.arrayContaining(['hips', 'spine', 'spine1', 'spine2', 'leftshoulder', 'rightshoulder', 'leftarm', 'rightarm']));
  });
});

describe('清单和索引', () => {
  it('战士槽位用上了这个文件；三种染色材质、甲套的 4 个装备节点、挂点骨骼、上半身叠加的根骨骼都在——缺的只剩乙套、丙套的 8 个装备节点', () => {
    const row = slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === 'character.hero')!;
    expect(row).toMatchObject({ use: 'model', file: HERO, reason: '文件已导入' });
    // 没有“缺材质”、没有“缺骨骼”。乙套 / 丙套还没做：品质 3 以上的装备先显示甲套（见下面“装备”那几个测试）。
    expect(row.issues).toEqual(['weapon', 'helmet', 'armor', 'boots'].flatMap((slot) => ['b', 'c'].map((set) => `缺装备节点 ${slot}_${set}`)));
    const slot = resolveSlot('character.hero', MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect(slot.overlay).toEqual({ root: 'spine', states: ['attack', 'hit'] });
    expect(slot.nodes).toContain('spine');
    expect(slot.nodes).not.toContain('Spine');
    expect(Object.keys(slot.materials).sort()).toEqual(MATERIALS);
    expect(slot.tints).toEqual([{ material: 'team_cloth', by: 'team' }, { material: 'gear_metal', by: 'rarity-metal' }, { material: 'gear_trim', by: 'rarity-trim' }]);
    // 摆法：文件按约定做的（米、脸朝 +Z、原点在脚底），清单里不用缩放、不用转、不用平移。
    expect([slot.scale, slot.yaw, slot.offset]).toEqual([1, 0, [0, 0, 0]]);
    expect(MODEL_MANIFEST.slots['character.hero'].scale).toBeUndefined();
    expect(slot.nodes.filter((n) => n.startsWith('socket_')).sort()).toEqual(SOCKETS);
    expect(slot.nodes.filter((n) => /^(weapon|helmet|armor|boots)_/.test(n)).sort()).toEqual([...GEAR_NODES].sort());
    expect(slot.nodes).toEqual(expect.arrayContaining(['body', 'team', 'hero_warrior_rig']));
    // 三套造型的规则没变（和地上的散件共用）；乙套、丙套做进文件以后自动生效。
    expect(slot.gear).toEqual({ sets: ['a', 'b', 'c'], setFromRarity: [0, 3, 6], nodes: { weapon: 'weapon_{set}', helmet: 'helmet_{set}', armor: 'armor_{set}', boots: 'boots_{set}' } });
  });

  it('6 段动作的名字全部对得上默认名，时长等于规格；突进 / 搜刮 / 眩晕没有片段，走退路', async () => {
    const slot = resolveSlot('character.hero', MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect(Object.keys(slot.clips).sort()).toEqual(['attack_1', 'death', 'hit', 'idle', 'run', 'skill_whirl']);
    expect(slot.clipOverrides).toEqual({});
    const doc = await parseHero();
    const durations = Object.fromEntries(doc.animationClips.map((c) => [c.name, Math.round(c.duration * 1000) / 1000]));
    expect(durations).toEqual({ idle: 2, run: 0.6, attack_1: 0.5, skill_whirl: 0.6, hit: 0.3, death: 1.2 });
    // 索引里的片段名、节点名和文件里的一致。
    expect(Object.keys(slot.clips).sort()).toEqual(doc.animationClips.map((c) => c.name).sort());
    expect([...slot.nodes].sort()).toEqual(doc.nodes.map((n) => n.name).sort());
    const table = buildClipTable(doc.animationClips.map((c) => ({ name: c.name, duration: c.duration })), slot.clipOverrides);
    const names = (state: keyof typeof table.byState) => table.byState[state].map((i) => table.clips[i]!.name);
    expect([names('idle'), names('run'), names('attack'), names('hit'), names('death'), names('whirlwind')]).toEqual([['idle'], ['run'], ['attack_1'], ['hit'], ['death'], ['skill_whirl']]);
    expect(missingStates(table)).toEqual(['dash', 'loot', 'stun']);
    expect(oneShotSeconds(table, 'death')).toBeCloseTo(1.2, 3);
    // 退路：突进播 run，搜刮 / 眩晕播 idle；回旋斩和倒地都有自己的片段，不用代码转圈 / 放倒。
    const driver = new ClipDriver(table);
    const nameOf = (i: number) => (i < 0 ? null : table.clips[i]!.name);
    expect(nameOf(driver.step({ state: 'dash', age: 0.1, base: 'run' }, DT).clip)).toBe('run');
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
  return { world, assets, materials, registry: lease.registry, actors, state, doc, frame, measure, materialsOf, hidden, scaleOf, wear, liveAssets };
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

describe('运行时：战士用 hero_warrior 第 2 版', () => {
  it('8 个战士都换成这个模型：每人 6 个带网格的实体（身体、队伍布、4 件装备）；占位木偶和它的 24 个材质退役；上半身叠加可用', async () => {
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
    // 预算（战士这一块）：模型 8 × 6 = 48 个实体（藏着的装备也算）+ 8 个软阴影；占位木偶是 8 ×（14 个部件 + 1 个软阴影）= 120。
    expect(registry.meshEntityCount).toBe(48);
    expect(actors.meshEntityCount).toBe(8);
    expect(actors.retiredPuppets).toBe(8);
    // 材质：公共的 52 个里退役 24 个剩 28；模型自带 4 个 + 8 个队伍色 = 12。开局没人有装备，品质染色一个都还没建（穿到了才建）。
    expect(materials.count).toBe(28);
    expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.materialCount]).toEqual([4, 8, 12]);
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
      // 5 号穿着全套：量全部 6 个节点。
      const all = measure(id, MESH_NODES);
      expect(all.count).toBe(7924);
      expect(all.maxY - p.y).toBeGreaterThan(1.82);
      expect(all.maxY - p.y).toBeLessThan(1.86);
      expect(all.minY - p.y).toBeGreaterThan(-0.012);
      expect(all.minY - p.y).toBeLessThan(0);
      expect(HERO_LABEL_HEIGHT).toBeGreaterThan(all.maxY - p.y + 0.2);
      // 人没有被摆歪 / 摆偏：身体的水平范围以战士的位置为中心，离中轴最远不到 0.75 米（T 字站的话会是 0.9）。
      expect(all.reach).toBeLessThan(0.75);
      if (id === 5) console.log(`[战士第 2 版] 站姿：不穿装备头顶 ${(bare.maxY - p.y).toFixed(3)} 米、最低点 ${((bare.minY - p.y) * 100).toFixed(2)} 厘米；全套甲套头顶 ${(all.maxY - p.y).toFixed(3)} 米、最低点 ${((all.minY - p.y) * 100).toFixed(2)} 厘米`);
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
    const { actors, registry, assets, frame, materialsOf, hidden } = await heroWorld();
    frame(1);
    const seen = new Set<number>();
    for (let id = 0; id < 8; id += 1) {
      const model = actors.heroModels.instanceOf(id)!;
      const cloth = materialsOf(model.nodes.get('team')!);
      expect(cloth).toEqual([registry.tint('character.hero', 'team_cloth', 'team', id)]);
      seen.add(cloth[0]!);
      const values = (assets.read(cloth[0] as never).unwrap() as { values: { baseColor: number[]; emissiveIntensity?: number; emissive?: number[] } }).values;
      expect(values.baseColor.slice(0, 3)).toEqual(tintColor('team', id).map((c) => expect.closeTo(c, 5)));
      expect(values.baseColor[3]).toBe(1);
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
    const { actors, state, registry, assets, frame, materialsOf, hidden, wear } = await heroWorld();
    const f = state.fighters[0]!;
    frame(1);
    const model = actors.heroModels.instanceOf(0)!;
    const node = (name: string) => model.nodes.get(name)!;
    // 只查不建（peekTint）：这一档此刻没人穿的话是 [null, null]，不会因为“查一下”就多建材质、多记一次借用。
    const tints = (rarity: number) => [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    const refs = (rarity: number) => [registry.tintRefs('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.tintRefs('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    expect(registry.tintMaterialCount).toBe(8);
    expect(tints(2)).toEqual([null, null]);
    let now = 1;
    // 一件一件穿上：只有穿上的那个节点显示出来，别的不受影响。
    const rarities = [2, 0, 1, 2];
    GEAR_SLOTS.forEach((slot, s) => {
      wear(0, slot, rarities[s]!);
      frame((now += 0.1));
      GEAR_NODES.forEach((name, i) => expect(hidden(node(name))).toBe(i > s));
      expect(materialsOf(node(GEAR_NODES[s]!))).toEqual(tints(rarities[s]!));
      expect(tints(rarities[s]!)).not.toContain(null);
    });
    // 品质染色“穿到了才建”：用到了 0、1、2 三档 → 3 ×（金属 + 镶边）= 6 个；别的战士没装备，不多建。
    expect(registry.tintMaterialCount).toBe(8 + 6);
    // 按使用计数：第 2 档有两件在穿（武器、靴子），第 0、1 档各一件。
    expect([refs(2), refs(0), refs(1)]).toEqual([[2, 2], [1, 1], [1, 1]]);
    expect(actors.heroModels.dressedSlots).toBe(4);
    expect(model.issues).toEqual([]);
    // 四件各是各的颜色（同一个 gear_metal 材质名，按节点换）。
    GEAR_NODES.forEach((name, s) => expect(materialsOf(node(name))).toEqual(tints(rarities[s]!)));
    // 别人不受影响：1 号还是什么都没穿。
    for (const name of GEAR_NODES) expect(hidden(actors.heroModels.instanceOf(1)!.nodes.get(name)!)).toBe(true);
    // 换品质：同一个节点，材质换成新那一档的。
    wear(0, 'helmet', 5);
    frame((now += 0.1));
    expect(hidden(node('helmet_a'))).toBe(false);
    expect(materialsOf(node('helmet_a'))).toEqual(tints(5));
    expect(tints(5)).not.toContain(null);
    expect(materialsOf(node('weapon_a'))).toEqual(tints(2));
    // 头盔从第 0 档换成第 5 档：第 0 档没人穿了，它的两个材质当场归还——还是 3 档 × 2 = 6 个，没有涨到 8 个。
    expect(tints(0)).toEqual([null, null]);
    expect(refs(0)).toEqual([0, 0]);
    expect(registry.tintMaterialCount).toBe(8 + 6);
    const read = (handle: number | null) => (assets.read(handle as never).unwrap() as { values: { baseColor: number[]; emissive?: number[]; emissiveIntensity?: number } }).values;
    const [metal, trim] = tints(5);
    expect(read(metal).baseColor.slice(0, 3)).toEqual(tintColor('rarity-metal', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trim).baseColor.slice(0, 3)).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    // 镶边按品质带一点自发光（程序加的，文件里没有自发光贴图）；金属不发光。
    expect(read(trim).emissive).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trim).emissiveIntensity).toBeGreaterThan(0.2);
    expect((read(metal).emissiveIntensity ?? 0) * Math.max(0, ...(read(metal).emissive ?? [0]))).toBeLessThan(0.01);
    // 一件一件脱掉：藏回去；脱一件，材质数就按“还有哪几档有人穿”回落（武器 2、头盔 5、铠甲 1、靴子 2）。
    const leftAfter = [8 + 6, 8 + 4, 8 + 2, 8];
    GEAR_SLOTS.forEach((_, s) => {
      f.gear[s] = null;
      frame((now += 0.1));
      GEAR_NODES.forEach((name, i) => expect(hidden(node(name))).toBe(i <= s));
      expect(registry.tintMaterialCount).toBe(leftAfter[s]);
      // 脱下的节点换回了模型自带的材质（不留着已经归还的句柄）。
      expect(materialsOf(node(GEAR_NODES[s]!))).toEqual([]);
    });
    // 全脱光：品质染色一个不剩，借用数全部回到 0；只剩 8 个队伍色。
    expect(registry.borrowedMaterialCount).toBe(0);
    expect(actors.heroModels.dressedSlots).toBe(0);
    for (let rarity = 0; rarity < 8; rarity += 1) {
      expect(tints(rarity)).toEqual([null, null]);
      expect(refs(rarity)).toEqual([0, 0]);
    }
    // 归还以后再穿上同一档：重新建一份，颜色和自发光照样是对的；只多 2 个。
    wear(0, 'weapon', 5);
    frame((now += 0.1));
    expect(hidden(node('weapon_a'))).toBe(false);
    const [metalAgain, trimAgain] = tints(5);
    expect([metalAgain, trimAgain]).not.toContain(null);
    expect(materialsOf(node('weapon_a'))).toEqual([metalAgain, trimAgain]);
    expect(read(metalAgain).baseColor.slice(0, 3)).toEqual(tintColor('rarity-metal', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trimAgain).baseColor.slice(0, 3)).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trimAgain).emissive).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trimAgain).emissiveIntensity).toBeGreaterThan(0.2);
    expect(registry.tintMaterialCount).toBe(8 + 2);
    // 另一个人也穿第 5 档：共用同一份，不多建；先穿的人脱了，材质还在（后穿的人还在用），不会变粉。
    wear(1, 'helmet', 5);
    frame((now += 0.1));
    expect(registry.tintMaterialCount).toBe(8 + 2);
    expect(refs(5)).toEqual([2, 2]);
    f.gear[0] = null;
    frame((now += 0.1));
    expect(refs(5)).toEqual([1, 1]);
    expect(tints(5)).toEqual([metalAgain, trimAgain]);
    expect(materialsOf(actors.heroModels.instanceOf(1)!.nodes.get('helmet_a')!)).toEqual([metalAgain, trimAgain]);
    expect(read(metalAgain).baseColor.slice(0, 3)).toEqual(tintColor('rarity-metal', 5).map((c) => expect.closeTo(c, 5)));
  });

  it('装备：乙套 / 丙套还没做，品质 3～7 的装备显示甲套的造型（不会什么都不显示），颜色是它自己那一档的；烬冠档在几种品质色之间轮换；死后保持死前的样子', async () => {
    const { actors, state, registry, assets, frame, materialsOf, hidden, wear } = await heroWorld();
    const f = state.fighters[0]!;
    frame(1);
    const model = actors.heroModels.instanceOf(0)!;
    /** 这个金属材质染的是第几档品质色（读它的底色去对；对不上返回 -1）。同一档归还后再借，拿到的是新句柄（旧的作废），所以认颜色、不认句柄。 */
    const tierOf = (handle: number): number => {
      const color = (assets.read(handle as never).unwrap() as { values: { baseColor: number[] } }).values.baseColor;
      return [0, 1, 2, 3, 4, 5, 6, 7].findIndex((k) => tintColor('rarity-metal', k).every((c, i) => Math.abs(c - color[i]!) < 1e-5));
    };
    for (const name of ['weapon_b', 'weapon_c', 'helmet_b', 'armor_c', 'boots_b']) expect(model.hasNode(name)).toBe(false);
    let now = 1;
    for (let rarity = 3; rarity <= 6; rarity += 1) {
      GEAR_SLOTS.forEach((slot) => wear(0, slot, rarity));
      frame((now += 0.1));
      for (const name of GEAR_NODES) {
        expect(hidden(model.nodes.get(name)!)).toBe(false);
        expect(materialsOf(model.nodes.get(name)!)).toEqual([registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', rarity)]);
        expect(tierOf(materialsOf(model.nodes.get(name)!)[0]!)).toBe(rarity);
      }
      // 一身都是同一档：只留这一档的 2 个，上一档的已经归还。
      expect(registry.tintMaterialCount).toBe(8 + 2);
    }
    // 烬冠（7）：四件各取一种品质色，整体慢慢轮换；永远不用第 7 档自己的颜色，所以品质染色最多 7 档 × 2 = 14 个。
    GEAR_SLOTS.forEach((slot) => wear(0, slot, 7));
    const colors = new Set<number>();
    for (let t = 0; t < 8; t += 1) {
      frame(10 + t);
      const worn = GEAR_NODES.map((name) => materialsOf(model.nodes.get(name)!)[0]!);
      for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(false);
      // 同一刻四件不是同一种颜色。
      expect(new Set(worn).size).toBe(4);
      const tiers = worn.map(tierOf);
      expect(new Set(tiers).size).toBe(4);
      for (const tier of tiers) colors.add(tier);
      // 轮换时借新的、还旧的：任何一刻只留着身上正在用的 4 档 × 2 = 8 个（以前是轮过的 6 档 12 个全留着）。
      expect(registry.tintMaterialCount).toBe(8 + 4 * 2);
      // 网格上挂的每一个都是账本上还在的材质（没有挂着已经归还的）。
      GEAR_NODES.forEach((name, s) => expect(materialsOf(model.nodes.get(name)!)).toEqual([registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', tiers[s]!), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', tiers[s]!)]));
    }
    // 8 秒里 1～6 档的颜色都轮到过；永远不用第 0 档和第 7 档自己的颜色。
    expect([...colors].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 7)).toBeNull();
    wear(1, 'boots', 0);
    frame(19);
    // 队伍色 8 + 0 号身上此刻的 4 档 × 2 + 1 号靴子的第 0 档 × 2。
    expect(registry.tintMaterialCount).toBe(8 + 4 * 2 + 2);
    // 死了：装备进了遗物，但倒地期间身上的装备还在，颜色停在死的那一刻（材质一个都没还）。
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    frame(19.1);
    for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(false);
    const frozen = GEAR_NODES.map((name) => tierOf(materialsOf(model.nodes.get(name)!)[0]!));
    state.tick += 30;
    frame(21);
    expect(model.isShown).toBe(true);
    expect(GEAR_NODES.map((name) => tierOf(materialsOf(model.nodes.get(name)!)[0]!))).toEqual(frozen);
    expect(registry.tintMaterialCount).toBe(8 + 4 * 2 + 2);
    // 倒地动作播完（1.2 秒）+ 再躺 1 秒：人消失，身上借的 8 个材质这时才归还；只剩 1 号靴子的 2 个。
    state.tick += Math.round((1.2 + HERO_DEATH_LINGER) * 60);
    frame(24);
    expect(model.isShown).toBe(false);
    expect(registry.tintMaterialCount).toBe(8 + 2);
    expect(actors.heroModels.dressedSlots).toBe(1);
    for (const name of GEAR_NODES) expect(materialsOf(model.nodes.get(name)!)).toEqual([]);
    // 消失以后再过多少帧都不会重复归还（1 号的那一档还在）。
    frame(25);
    frame(26);
    expect(registry.tintRefs('character.hero', 'gear_metal', 'rarity-metal', 0)).toBe(1);
    expect(registry.tintMaterialCount).toBe(8 + 2);
    // 活过来（新的一局）什么都没穿：藏起来。
    f.alive = true;
    f.deathTick = -1;
    frame(26.1);
    expect(model.isShown).toBe(true);
    for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(true);
    // 死着还没消失的时候就重开（倒地期间直接活过来）：装备同样脱掉、材质同样归还。
    GEAR_SLOTS.forEach((slot) => wear(0, slot, 3));
    frame(26.2);
    expect(registry.tintMaterialCount).toBe(8 + 2 + 2);
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    frame(26.3);
    expect(registry.tintMaterialCount).toBe(8 + 2 + 2);
    f.alive = true;
    f.deathTick = -1;
    frame(26.4);
    for (const name of GEAR_NODES) expect(hidden(model.nodes.get(name)!)).toBe(true);
    expect(registry.tintMaterialCount).toBe(8 + 2);
  });

  it('品质染色按使用回收：8 个人各 4 个部位随便穿，此刻留着的品质染色永远 = 2 × 此刻有人穿的档数，上限 2 × 7 = 14；全场同穿烬冠只要 8 个；全脱光 / 拆除后归零', async () => {
    const { actors, state, registry, assets, frame, materialsOf, hidden, wear, liveAssets } = await heroWorld();
    frame(1);
    // 开局谁都没穿：这时还有效的资产句柄数记下来当底数（公共材质、模型、8 个队伍色……）。
    expect(registry.borrowedMaterialCount).toBe(0);
    const bareAssets = liveAssets();
    const read = (handle: number) => (assets.read(handle as never).unwrap() as { values: { baseColor: number[] } }).values.baseColor;
    /** 此刻 8 个人身上正在用的品质色档（烬冠按这一刻轮到的颜色算）。 */
    const wornTiers = (now: number): Set<number> => {
      const tiers = new Set<number>();
      for (const f of state.fighters) for (let s = 0; s < 4; s += 1) if (f.gear[s] != null) tiers.add(wornRarity(f.gear[s]!.rarity, now, s));
      return tiers;
    };
    /** 走一帧并核对：材质数 = 8 个队伍色 + 2 × 档数；每个显示着的装备节点挂的正是它那一档、而且颜色是对的。 */
    const check = (now: number): number => {
      frame(now);
      const tiers = wornTiers(now);
      expect(registry.borrowedMaterialCount).toBe(2 * tiers.size);
      expect(registry.tintMaterialCount).toBe(8 + 2 * tiers.size);
      // 引擎那一头也真的还了：还有效的资产句柄数 = 什么都没穿时的数 + 2 × 档数。
      //（上面两条数的是登记处的账本；要是归还时只删了账本、忘了把材质还给引擎，账本照样对得上，只有这一条会多出来。）
      expect(liveAssets()).toBe(bareAssets + 2 * tiers.size);
      let dressed = 0;
      state.fighters.forEach((f, id) => {
        const model = actors.heroModels.instanceOf(id)!;
        GEAR_NODES.forEach((name, s) => {
          const entity = model.nodes.get(name)!;
          expect(hidden(entity)).toBe(f.gear[s] == null);
          if (f.gear[s] == null) return;
          dressed += 1;
          const tier = wornRarity(f.gear[s]!.rarity, now, s);
          const [metal, trim] = materialsOf(entity);
          expect([metal, trim]).toEqual([registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', tier), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', tier)]);
          expect(read(metal!).slice(0, 3)).toEqual(tintColor('rarity-metal', tier).map((c) => expect.closeTo(c, 5)));
          expect(read(trim!).slice(0, 3)).toEqual(tintColor('rarity-trim', tier).map((c) => expect.closeTo(c, 5)));
        });
      });
      expect(actors.heroModels.dressedSlots).toBe(dressed);
      return 2 * tiers.size;
    };
    const strip = () => {
      for (const f of state.fighters) f.gear = [null, null, null, null];
    };
    let now = 2;
    // ① 全场 32 件都是同一档：只要 2 个。
    for (let rarity = 0; rarity <= 6; rarity += 1) {
      for (let id = 0; id < 8; id += 1) GEAR_SLOTS.forEach((slot) => wear(id, slot, rarity));
      expect(check((now += 0.37))).toBe(2);
    }
    // ② 全场 32 件都是烬冠：四个部位各取一种颜色、8 个人同步轮换，所以任何一刻只用到 4 档 = 8 个（以前轮过的 6 档 12 个全留着）。
    for (let id = 0; id < 8; id += 1) GEAR_SLOTS.forEach((slot) => wear(id, slot, 7));
    for (let i = 0; i < 24; i += 1) expect(check((now += 0.21))).toBe(8);
    // ③ 理论最坏：0～6 档同时都有人穿（两个人就凑得齐），再加一身烬冠——7 档 × 2 = 14 个，到顶；再怎么穿也不会更多。
    strip();
    [0, 1, 2, 3].forEach((rarity, s) => wear(0, GEAR_SLOTS[s]!, rarity));
    [4, 5, 6, 7].forEach((rarity, s) => wear(1, GEAR_SLOTS[s]!, rarity));
    GEAR_SLOTS.forEach((slot) => wear(2, slot, 7));
    for (let i = 0; i < 12; i += 1) expect(check((now += 0.21))).toBe(14);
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
    // 上限的算式：身上的装备只会用第 0～6 档的颜色（烬冠是在 1～6 档里轮），每档金属 + 镶边各 1 个 → 最多 7 × 2 = 14。
    expect(peak).toBeLessThanOrEqual(7 * 2);
    console.log(`[品质染色回收] 随机穿 400 轮：品质染色峰值 ${peak} 个（上限 14）；各数量出现的轮数 ${[...histogram].sort((a, b) => a[0] - b[0]).map(([n, c]) => `${n}个×${c}`).join('、')}`);
    // ⑤ 全脱光：一个不剩，每一档的借用数都是 0（没有漏记、没有多还）。
    strip();
    expect(check((now += 0.5))).toBe(0);
    for (let tier = 0; tier < 8; tier += 1) {
      expect(registry.tintRefs('character.hero', 'gear_metal', 'rarity-metal', tier)).toBe(0);
      expect(registry.tintRefs('character.hero', 'gear_trim', 'rarity-trim', tier)).toBe(0);
    }
    // ⑥ 穿着东西直接拆除战士这一层（退出对局）：借着的全部归还，登记处只剩 8 个常驻的队伍色。
    for (let id = 0; id < 8; id += 1) GEAR_SLOTS.forEach((slot, s) => wear(id, slot, (id + s) % 8));
    expect(check((now += 0.5))).toBeGreaterThanOrEqual(12);
    actors.dispose();
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount, registry.instanceCount]).toEqual([8, 0, 0]);
    // 引擎那一头：借过的品质色一个都没留下（比什么都没穿时还少的，是 8 个模型实例自己的资产）。
    expect(liveAssets()).toBeLessThanOrEqual(bareAssets);
    // 再拆一次不会重复归还（夹具收尾时还会调一次 dispose；资产句柄有没有漏 / 多还由 afterEach 的 liveAssets() 核对——它把 copy 出来的染色材质也数在内）。
    actors.dispose();
    expect(registry.tintMaterialCount).toBe(8);
  });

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
    const { actors, state, frame, registry, materials, materialsOf, hidden, wear, world } = await heroWorld();
    wear(2, 'weapon', 3);
    frame(1);
    expect(actors.retiredPuppets).toBe(8);
    expect(materials.fighterMaterialsLive).toBe(false);
    const model = actors.heroModels.instanceOf(2)!;
    expect(hidden(model.nodes.get('weapon_a')!)).toBe(false);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    expect(registry.meshEntityCount).toBe(8 * 6);
    // 2 号的剑是第 3 档：借着金属 + 镶边 2 个。
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8 + 2, 2]);
    // 让槽位真的失效（真实情况：某个实例建不出来，登记处把整个槽位标成 failed，ready() 从此返回 false）。
    // 只在登记处这一头做手脚，模型层（HeroModelLayer.drive）走的是它自己真正的“槽位失效”分支。
    const ready = registry.ready.bind(registry);
    registry.ready = (id) => (id === 'character.hero' ? false : ready(id));
    frame(1.1);
    // 模型这一头：8 个实例全部拆掉（不是藏起来），48 个带网格的实体不再占预算。
    expect(actors.heroModels.count).toBe(0);
    expect(actors.heroModels.instanceOf(2)).toBeNull();
    expect(registry.instancesOf('character.hero')).toHaveLength(0);
    expect(registry.meshEntityCount).toBe(0);
    expect(world.get(model.root, Transform).ok).toBe(false);
    // 实例拆掉时身上借的品质色一起还了（队伍色是常驻的，还在）。
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8, 0]);
    expect(registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 3)).toBeNull();
    // 木偶这一头：
    expect(actors.retiredPuppets).toBe(0);
    expect(actors.meshEntityCount).toBe(8 * 15);
    expect(materials.fighterMaterialsLive).toBe(true);
    expect(materials.count).toBe(52);
    // 这正是“材质真会超预算、场上却一个模型实例都没有”的时候：木偶的 52 个 + 登记处还留着的自带 4 个和 8 个队伍色 = 64 > 60。
    // 根插件核预算看的是“有没有接了模型的槽位”（hasModelSlots），不是 instanceCount，所以这时照样会报（budget-watch.ts）。
    expect(registry.instanceCount).toBe(0);
    expect(registry.hasModelSlots).toBe(true);
    expect(materials.count + registry.materialCount).toBe(52 + 4 + 8);
    const watch = createBudgetWatch({ meshEntities: 900, materials: 60 }, 1);
    expect(watch.frame(materials.count + registry.materialCount, () => ({ meshEntities: actors.meshEntityCount, hasModels: registry.hasModelSlots }))).toEqual({ meshEntities: 8 * 15, materials: 64 });
    const p = actors.fighters[2]!;
    expect(p.parts.length).toBe(14);
    expect(hidden(p.root)).toBe(false);
    expect(materialsOf(p.parts[p.index['weapon']!]!)).toEqual([materials.weapon[3 + 1]]);
    // 槽位又能用了：木偶再次退役，24 个占位材质再次还掉；模型重新建出来（是新的实例），装备和队伍色按现在身上穿的重新摆好。
    registry.ready = ready;
    frame(1.2);
    expect(actors.retiredPuppets).toBe(8);
    expect(actors.meshEntityCount).toBe(8);
    expect(materials.count).toBe(28);
    expect(p.parts.length).toBe(0);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    expect(registry.meshEntityCount).toBe(8 * 6);
    const rebuilt = actors.heroModels.instanceOf(2)!;
    expect(rebuilt).not.toBe(model);
    expect(rebuilt.isShown).toBe(true);
    expect(hidden(rebuilt.nodes.get('weapon_a')!)).toBe(false);
    expect(hidden(rebuilt.nodes.get('helmet_a')!)).toBe(true);
    expect(materialsOf(rebuilt.nodes.get('team')!)).toEqual([registry.tint('character.hero', 'team_cloth', 'team', 2)]);
    expect(materialsOf(rebuilt.nodes.get('weapon_a')!)).toEqual([registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 3), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', 3)]);
    expect(materialsOf(rebuilt.nodes.get('weapon_a')!)).not.toContain(null);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8 + 2, 2]);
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

/**
 * 一个 glb 里每段动作的“躯干拧了多少”：
 *  twist[片段] = 全部关键帧、全部相邻躯干骨里，两根骨头相对绑定姿势转过的角度之差的最大值（度；0 = 两根骨头一起动，像一整块）；
 *  shoulders[片段] = 两个肩关节（上臂的根）之间的最小距离 ÷ 绑定姿势里的距离（1 = 肩宽没变；胸被翻面时两肩会缩到一半）。
 */
async function torsoTwist(path: string): Promise<{ twist: Record<string, number>; worstPair: Record<string, string>; shoulders: Record<string, number> }> {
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
  /** 给定每个节点自己的旋转 / 位移，算出世界里的旋转和位置（缩放都是 1）。 */
  const pose = (rotation: (i: number) => Quat, translation: (i: number) => readonly number[]) => {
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
  const width = (p: [number, number, number][]) => Math.hypot(...[0, 1, 2].map((k) => p[index.get('leftarm')!]![k]! - p[index.get('rightarm')!]![k]!));
  const twist: Record<string, number> = {}, worstPair: Record<string, string> = {}, shoulders: Record<string, number> = {};
  for (const clip of doc.animationClips) {
    const rotations = new Map<number, Float32Array>(), translations = new Map<number, Float32Array>();
    let keys = 0;
    for (const ch of clip.channels) {
      if (ch.property === 'rotation') rotations.set(ch.targetNodeIndex, ch.sampler.output);
      if (ch.property === 'translation') translations.set(ch.targetNodeIndex, ch.sampler.output);
      keys = Math.max(keys, ch.sampler.input.length);
    }
    twist[clip.name] = 0;
    shoulders[clip.name] = Infinity;
    for (let k = 0; k < keys; k += 1) {
      const at = (out: Float32Array, size: number) => [...out.subarray(Math.min(k, out.length / size - 1) * size, Math.min(k, out.length / size - 1) * size + size)];
      const now = pose(
        (i) => (rotations.has(i) ? (at(rotations.get(i)!, 4) as Quat) : (doc.nodes[i]!.transform.rotation as Quat)),
        (i) => (translations.has(i) ? at(translations.get(i)!, 3) : doc.nodes[i]!.transform.translation),
      );
      // 一根骨头相对绑定姿势转了多少（世界空间）。
      const delta = (name: string): Quat => qmul(now.rot[index.get(name)!]!, qconj(rest.rot[index.get(name)!]!));
      for (const [a, b] of TORSO_PAIRS) {
        const angle = qangle(qmul(qconj(delta(a)), delta(b)));
        if (angle > twist[clip.name]!) {
          twist[clip.name] = angle;
          worstPair[clip.name] = `${a}>${b} 第 ${k} 帧`;
        }
      }
      shoulders[clip.name] = Math.min(shoulders[clip.name]!, width(now.pos) / width(rest.pos));
    }
  }
  return { twist, worstPair, shoulders };
}

describe('躯干不拧成麻花（逐帧，直接从动作数据算）', () => {
  it('6 段动作的每一个关键帧：相邻两根躯干骨（胯→腰→胸→脖子→头、胸→两肩）相对转角不超过 35 度，两肩的间距不缩（复核前的那一版里胸那根骨头是被翻了面的：110～180 度）', async () => {
    const now = await torsoTwist(HERO_PATH);
    const fmt = (r: Record<string, number>, digits: number) => Object.entries(r).map(([k, v]) => `${k} ${v.toFixed(digits)}`).join('、');
    console.log(`[战士第 2 版] 相邻躯干骨最大相对转角（度）：${fmt(now.twist, 0)}；最糟的是 ${JSON.stringify(now.worstPair)}`);
    console.log(`[战士第 2 版] 两肩间距最小缩到绑定姿势的：${fmt(now.shoulders, 2)}`);
    expect(Object.keys(now.twist).sort()).toEqual(['attack_1', 'death', 'hit', 'idle', 'run', 'skill_whirl']);
    // 实测：idle 21、run 8、attack_1 29、skill_whirl 25、hit 34、death 29（最大的是“脖子→头”：挨打时头甩到一边）。
    // 复核前的那一版（同一把尺子量）：run 180、skill_whirl 179、death 177、hit 167、attack_1 160——胸被翻面，腰拧成一个点，铠甲跟着塌。
    for (const clip of Object.keys(now.twist)) expect(now.twist[clip]!, clip).toBeLessThan(35);
    expect(now.twist['run']!).toBeLessThan(12);
    // 两肩：胸被翻面时两个肩关节会缩到绑定间距的一半左右（复核前 skill_whirl 0.36、attack_1 0.47、death 0.53、hit 0.57、run 0.96）；现在全程 1.01。
    for (const clip of Object.keys(now.shoulders)) expect(now.shoulders[clip]!, clip).toBeGreaterThan(0.97);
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
    console.log(`[战士第 2 版] run 的步幅：鞋底着地的那一块对地平均 ${natural.toFixed(2)} 米 / 秒（${speeds.length} 个帧间隔，左脚 ${bySide[0]}、右脚 ${bySide[1]}；最慢 ${Math.min(...speeds).toFixed(2)}、最快 ${Math.max(...speeds).toFixed(2)}；清单 runSpeed ${slot.runSpeed}）`);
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
    console.log(`[战士第 2 版] 战士基础移速 ${base} 米 / 秒 → 播放 ${rate.toFixed(2)} 倍，脚比地面慢 ${(slip * 100).toFixed(1)}%（负数 = 快）；最快 8.7 米 / 秒时慢 ${(fastSlip * 100).toFixed(0)}%`);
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
    expect(Math.min(...runEarly.map((s) => s.bearing))).toBeGreaterThan(-15);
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
      `[战士第 2 版] attack_1 原地：站姿时剑尖在身前 ${cm(rest.tip[2])} 厘米、离地 ${cm(rest.tip[1])} 厘米；出手后 0.3 秒内剑尖在身前 ${cm(Math.min(...seen.map((s) => s.tip[2])))}～${cm(Math.max(...seen.map((s) => s.tip[2])))} 厘米，` +
        `偏离正前方 ${deg(seen)}（头 0.1 秒 ${deg(early)}；正 = 偏左），最左离中线 ${cm(side[leftMost]!)} 厘米（第 ${leftMost + 1} 帧），离地 ${cm(Math.min(...seen.map((s) => s.tip[1])))}～${cm(Math.max(...seen.map((s) => s.tip[1])))} 厘米；` +
        `右手最远在身体右侧 ${cm(Math.max(...seen.map((s) => s.hand[0])))} 厘米、身前 ${cm(Math.max(...seen.map((s) => s.hand[1])))} 厘米`,
    );
    console.log(`[战士第 2 版] attack_1 边跑边砍：出手后 0.3 秒内剑尖偏离正前方 ${deg(running)}（头 0.1 秒 ${deg(runEarly)}），在身前 ${cm(Math.min(...running.map((s) => s.tip[2])))}～${cm(Math.max(...running.map((s) => s.tip[2])))} 厘米`);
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
      `[战士第 2 版] 全身最低点（厘米；括号里是穿着全套时的靴底）：跑步 ${cm(Math.min(...run.low))}～${cm(Math.max(...run.low))}（${cm(Math.min(...run.sole))}）；` +
        `回旋斩 ${cm(Math.min(...whirl.low))}～${cm(Math.max(...whirl.low))}（${cm(Math.min(...whirl.sole))}），最后一帧 ${cm(whirl.low.at(-1)!)}；` +
        `倒地 ${cm(Math.min(...death.low))}～${cm(Math.max(...death.low))}（${cm(Math.min(...death.sole))}），最后一帧最低 ${cm(death.low.at(-1)!)}、最高 ${cm(death.high.at(-1)!)}、` +
        `胯骨 ${cm(boneHeight('hips'))}、左右脚踝 ${cm(boneHeight('leftfoot'))} / ${cm(boneHeight('rightfoot'))}、靴底 ${cm(death.sole.at(-1)!)}、穿全套时最低（铠甲前片）${cm(death.worn.at(-1)!)}、剑 ${cm(sword)}`,
    );
  });
});

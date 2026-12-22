/**
 * 古林套件第 1 版（正式文件 assets/models/env/forest_kit.glb，2026-12-22 接入，就是 _test/forest_kit_v1.glb 原样拷过来的）。
 * 只装这一套来量（索引里拿掉原野、废堡、王座），免得别的套件的摆设混进来；那三套各有自己的 *-kit.test.ts。
 * 用正式文件的字节走游戏自己的“取节点 → 量尺寸 → 规划 → 实例实体”那条路（env-kit-nodes / env-fit / env-plan-* / env-props），
 * 把这一版**实测**的数钉死：每个节点用没用上、量出来多大、原点离树干底部多远、摆进地图时放大缩小几倍、有没有因为限高被压小。
 *
 * 这些数是给美术侧对照用的（见报告里的节点量数表）。美术换了新版本的文件，这里会红——那是提醒：把新文件重新量一遍，
 * 把下面 MEASURED 这张表改成新量到的数（表里每个数都是程序量出来的，不是规格）。规则表（env-rules.ts）没变而这里红了，说明文件变了。
 *
 * 这里证明不了的（要靠真机构建 + 无界面截图）：贴图、法线、树叶裁切、影子、帧耗时，和从资源包按资产编号加载
 *（这里用的是 glb-memory-source.ts 的内存加载器，不解贴图）。占位那一头（没有套件时和以前一模一样）在 env-kit.test.ts / scenery-golden.test.ts。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin, ShadowParticipation } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { generateMap } from '../../sim/map.ts';
import { fitNode, nodeMetrics, TRUNK_BAND, TRUNK_OFFSET_MAX } from '../env-fit.ts';
import { readKitNodes, type KitNodes } from '../env-kit-nodes.ts';
import { decorSize, pickDecorRule, planDecorProps } from '../env-plan-decor.ts';
import { obstacleYaw, pickObstacleRule, planObstacles, type FitReport } from '../env-plan-obstacles.ts';
import { createEnvProps } from '../env-props.ts';
import { DECOR_MAX_HEIGHT, DECOR_MIN_FILL, ENV_NODES, envNodeDef, envNodeEnabled, envRuleNodes, PROP_MAX_HEIGHT } from '../env-rules.ts';
import { planDecor } from '../ground-decor.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { resolveSlot, slotReport, type ModelManifest } from '../model-slots.ts';
import { groundRing } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { cleanupKitWorlds, kitField, meshPositions, onKitCleanup, settle, watchWarnings } from './env-kit-world.ts';
import { importedWithOnlyEnvKits } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';

const SLOT = 'env.forest_kit';
const FILE = 'env/forest_kit.glb';
const PATH = `assets/models/${FILE}`;
/** 这一版文件（美术交来的 forest_kit_v1.glb）。 */
const VERSION = { bytes: 12_624_212, sha256: '7463c57f10853a039bf4c5fd4ecb0b2d6a449a497474deae84e58d343b21cced' };
const SEEDS = [20261214, 20261221, 20261211, 7] as const;
const field = kitField;

/** 规则表现在用的 9 个节点（按规则表的先后）和关着的 2 个。 */
const USED = ['oak_a', 'oak_b', 'oak_c', 'mossrock_a', 'mossrock_b', 'bush_a', 'fern_a', 'fern_b', 'mushrooms_a'] as const;
const OFF = ['log_a', 'waystone_a'] as const;
const OAKS = ['oak_a', 'oak_b', 'oak_c'] as const;

/**
 * 实测（2026-12-22，这一版文件）：每个节点 1 倍大小时的宽（x）× 高 × 深（z）、占地半径（树是手填的 0.7；其余是离包围盒水平中心最远的顶点）、
 * “最底下 6% 高度那一截”的水平中心离原点多远（树靠它判断原点是不是在树干底下，判定线 0.7 × 0.5 + 0.02 = 0.37 米）。单位都是米。
 */
const MEASURED: Readonly<Record<(typeof USED)[number], { size: readonly [number, number, number]; footprint: number; baseOffset: number; materials: readonly string[] }>> = {
  oak_a: { size: [5.07, 5.0, 3.09], footprint: 0.7, baseOffset: 0.02, materials: ['forest', 'forest_leaf'] },
  oak_b: { size: [5.51, 4.8, 3.07], footprint: 0.7, baseOffset: 0.0, materials: ['forest', 'forest_leaf'] },
  oak_c: { size: [4.43, 4.5, 2.66], footprint: 0.7, baseOffset: 0.0, materials: ['forest', 'forest_leaf'] },
  mossrock_a: { size: [2.0, 1.23, 1.83], footprint: 1.17, baseOffset: 0.01, materials: ['forest'] },
  mossrock_b: { size: [2.5, 0.73, 2.46], footprint: 1.59, baseOffset: 0.08, materials: ['forest'] },
  bush_a: { size: [1.72, 1.0, 0.85], footprint: 0.87, baseOffset: 0.08, materials: ['forest_leaf'] },
  fern_a: { size: [1.14, 0.8, 1.14], footprint: 0.62, baseOffset: 0.04, materials: ['forest_leaf'] },
  fern_b: { size: [1.04, 0.5, 0.98], footprint: 0.53, baseOffset: 0.06, materials: ['forest_leaf'] },
  mushrooms_a: { size: [0.46, 0.4, 0.38], footprint: 0.24, baseOffset: 0.0, materials: ['forest'] },
};

/**
 * 实测：三棵橡树 1 倍大小时几个高度上的“离原点最远的水平距离”（米）——
 *  roots  = 离地 0.3 米以内（板根铺开多远）；
 *  trunk  = 离地 0.6～1 米（树干最细的那一段有多粗；手填的占地 0.7 米对的就是它）；
 *  canopy = 离地 2～3 米（树冠最宽的那一圈）；
 *  leafFrom = 树冠从离地多高开始（往上第一次比树干那一段宽出一倍的高度，按 0.5 米一档量）。
 */
const OAK_PROFILE: Readonly<Record<(typeof OAKS)[number], { roots: number; trunk: number; canopy: number; leafFrom: number }>> = {
  oak_a: { roots: 1.85, trunk: 0.56, canopy: 2.6, leafFrom: 1 },
  oak_b: { roots: 1.9, trunk: 0.82, canopy: 2.78, leafFrom: 1 },
  oak_c: { roots: 1.72, trunk: 0.72, canopy: 2.23, leafFrom: 1 },
};

// 每个测试都要解析一遍 12 MB 的 glb；“总管”那个还要拼几遍整张地图的占位场景。
vi.setConfig({ testTimeout: 60_000 });
afterEach(cleanupKitWorlds);

const fileBytes = (): Uint8Array => new Uint8Array(readFileSync(PATH));

/** 真的引擎 World（没有渲染器）+ 真的清单和真的索引（三个角色槽位停用，免得它们加载失败的日志混进来）+ 正式古林套件的字节。 */
async function forestWorld() {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const off = (id: 'character.hero' | 'monster.thornling' | 'monster.ember_dragon') => ({ ...MODEL_MANIFEST.slots[id], enabled: false });
  const manifest: ModelManifest = {
    ...MODEL_MANIFEST,
    slots: { ...MODEL_MANIFEST.slots, 'character.hero': off('character.hero'), 'monster.thornling': off('monster.thornling'), 'monster.ember_dragon': off('monster.ember_dragon') },
  };
  const lease = acquireModelRegistry(world, assets, { manifest, imported: importedWithOnlyEnvKits([SLOT]), source: createGlbMemorySource(assets, { [FILE]: fileBytes() }) });
  const materials = createMaterials(assets);
  onKitCleanup(() => {
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  return { world, assets, registry: lease.registry, materials };
}

/** 取节点（测试结束时归还）。 */
async function forestKit() {
  const ctx = await forestWorld();
  await ctx.registry.settled;
  expect(ctx.registry.status(SLOT)).toBe('ready');
  const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, SLOT)!;
  onKitCleanup(() => kit.release());
  return { ...ctx, kit };
}

/** 一组点里，高度在 [lo, hi) 米之间的那些离原点最远的水平距离（没有点返回 0）。 */
function reachBetween(positions: Float32Array, lo: number, hi: number): number {
  let far = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1]!;
    if (y >= lo && y < hi) far = Math.max(far, Math.hypot(positions[i]!, positions[i + 2]!));
  }
  return far;
}

const lookupOf = (kit: KitNodes) => (slot: string, node: string) => (slot === SLOT ? (kit.nodes.get(node)?.info ?? null) : null);
const failures = (row: FitReport): number => row.missing + row.tooTall + row.badOrigin + row.degenerate + row.noRoom + row.blocked;

describe('古林套件第 1 版：文件和入库', () => {
  it('就是美术交来的那一版（字节数和 sha256）；索引里有它的 11 个节点和 2 个材质；槽位用美术模型，规则表要用的节点一个不缺', () => {
    const bytes = readFileSync(PATH);
    expect([bytes.byteLength, createHash('sha256').update(bytes).digest('hex')]).toEqual([VERSION.bytes, VERSION.sha256]);
    const row = IMPORTED_MODELS[FILE]!;
    expect(row.nodes).toEqual(['oak_a', 'oak_b', 'oak_c', 'fern_a', 'fern_b', 'bush_a', 'mossrock_a', 'mossrock_b', 'log_a', 'mushrooms_a', 'waystone_a']);
    expect(Object.keys(row.materials)).toEqual(['forest', 'forest_leaf']);
    expect(row.clips).toEqual({});
    // 清单没有为它开任何调试开关；槽位用的是正式文件。
    expect(MODEL_MANIFEST.debug.envProbe).toEqual([]);
    expect(MODEL_MANIFEST.slots[SLOT]).toEqual({ file: FILE });
    const resolved = resolveSlot(SLOT, MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect([resolved.file, resolved.scale, resolved.yaw, resolved.issues]).toEqual([FILE, 1, 0, []]);
    expect(slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === SLOT)).toMatchObject({ use: 'model', file: FILE, issues: [] });
    // 规则表：用 9 个、关着 2 个（倒木和界碑，制作人确认先放下），文件里的 11 个节点正好是这两拨。
    expect(envRuleNodes(SLOT)).toEqual([...USED]);
    expect(ENV_NODES.filter((def) => def.slot === SLOT && def.enabled === false).map((def) => def.node)).toEqual([...OFF]);
    expect([...row.nodes].sort()).toEqual([...USED, ...OFF].sort());
  });

  it('文件里的东西（直接读 glb 的 JSON）：11 个顶层节点都不带位移 / 旋转 / 缩放；2 个材质（forest 不透明、forest_leaf 是 MASK 0.5，都是双面）；3 张 PNG；8328 个三角形', () => {
    const bytes = readFileSync(PATH);
    const jsonLength = bytes.readUInt32LE(12);
    const doc = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
    expect(doc.scenes[doc.scene ?? 0].nodes).toHaveLength(11);
    for (const node of doc.nodes) expect([node.name, node.translation, node.rotation, node.scale, node.matrix, node.children]).toEqual([node.name, undefined, undefined, undefined, undefined, undefined]);
    expect(doc.materials.map((m: any) => [m.name, m.alphaMode ?? 'OPAQUE', m.alphaCutoff ?? null, m.doubleSided === true])).toEqual([['forest', 'OPAQUE', null, true], ['forest_leaf', 'MASK', 0.5, true]]);
    // 两个材质用的是同一套三张图（底色 / 法线 / ORM）。
    for (const m of doc.materials) expect([m.pbrMetallicRoughness.baseColorTexture.index, m.normalTexture.index, m.pbrMetallicRoughness.metallicRoughnessTexture.index]).toEqual([0, 1, 2]);
    expect(doc.images.map((image: any) => image.mimeType)).toEqual(['image/png', 'image/png', 'image/png']);
    expect(doc.extensionsRequired ?? []).toEqual([]);
    let triangles = 0;
    const parts: Record<string, string[]> = {};
    for (const node of doc.nodes) {
      parts[node.name] = doc.meshes[node.mesh].primitives.map((p: any) => {
        triangles += doc.accessors[p.indices].count / 3;
        return doc.materials[p.material].name as string;
      });
    }
    expect(triangles).toBe(8328);
    // 橡树：一个网格两个图元（树干 forest + 树叶 forest_leaf）；其余每件一个图元。
    for (const oak of OAKS) expect(parts[oak]).toEqual(['forest', 'forest_leaf']);
    for (const name of USED) expect(parts[name]).toEqual([...MEASURED[name].materials]);
  });
});

describe('古林套件第 1 版：逐个节点的量数（游戏自己的取节点和量尺寸）', () => {
  it('规则表要用的 9 个节点全部取到，都是按真实顶点量的；倒木和界碑只提示一句“现在不用”；取完不留实例，材质只多套件自带的 2 个', async () => {
    const { registry, kit } = await forestKit();
    expect([...kit.nodes.keys()]).toEqual([...USED]);
    expect(kit.notes).toEqual(['规则表（env-rules.ts）现在不用的节点：log_a、waystone_a（忽略）']);
    for (const name of USED) {
      const node = kit.nodes.get(name)!;
      expect([name, node.measured, node.slots]).toEqual([name, true, [...MEASURED[name].materials]]);
      // 节点不带旋转缩放，清单也没写 scale / yawDeg：量的时候什么都没乘。
      expect(node.info.rs).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    }
    expect([registry.instanceCount, registry.meshEntityCount, registry.entityCount]).toEqual([0, 0, 0]);
    expect([registry.baseMaterialCount, registry.materialCount]).toEqual([2, 2]);
  });

  it('尺寸表：每个节点的宽 × 高 × 深、占地半径、最底下那一截的中心离原点多远，和实测表一样；9 个节点都量得出来（没有一个被判“原点不对”或“包围盒无效”）', async () => {
    const { kit } = await forestKit();
    for (const name of USED) {
      const info = kit.nodes.get(name)!.info;
      const def = envNodeDef(SLOT, name)!;
      const metrics = nodeMetrics(def, info);
      expect([name, metrics.ok]).toEqual([name, true]);
      if (!metrics.ok) continue;
      const want = MEASURED[name];
      const size = [info.max[0] - info.min[0], info.max[1] - info.min[1], info.max[2] - info.min[2]];
      size.forEach((v, axis) => expect(v, `${name} 的第 ${axis} 个尺寸`).toBeCloseTo(want.size[axis]!, 2));
      expect(metrics.value.footprint, `${name} 的占地半径`).toBeCloseTo(want.footprint, 2);
      expect(metrics.value.height, `${name} 的高`).toBeCloseTo(want.size[1], 2);
      // 原点都在底部（最低点在 y = 0）。
      expect(Math.abs(metrics.value.minY), `${name} 的最低点`).toBeLessThan(1e-4);
      expect(info.base).toBeDefined();
      expect(Math.hypot(info.base![0], info.base![1]), `${name} 最底下那一截的中心离原点`).toBeCloseTo(want.baseOffset, 2);
      // 限高：障碍 5 米、小件 1 米。1 倍大小时没有一件超过自己的限高（灌木正好 1.00 米）。
      expect(metrics.value.height).toBeLessThanOrEqual((def.maxHeight ?? PROP_MAX_HEIGHT) + 1e-4);
    }
    expect([PROP_MAX_HEIGHT, DECOR_MAX_HEIGHT]).toEqual([5, 1]);
  });

  it('三棵橡树没有被拒收：树干底部的中心离原点 0.02 / 0.00 / 0.00 米，判定线是 0.37 米（手填占地 0.7 的一半再加 2 厘米容差）；原点也在包围盒水平范围以内', async () => {
    const { kit } = await forestKit();
    const limit = 0.7 * TRUNK_OFFSET_MAX + 0.02;
    expect([TRUNK_BAND, TRUNK_OFFSET_MAX, limit]).toEqual([0.06, 0.5, 0.37]);
    const offsets: number[] = [];
    for (const oak of OAKS) {
      const info = kit.nodes.get(oak)!.info;
      const def = envNodeDef(SLOT, oak)!;
      expect(def.footprint).toBe(0.7);
      expect(nodeMetrics(def, info)).toMatchObject({ ok: true, value: { footprint: 0.7, centerX: 0, centerZ: 0 } });
      const offset = Math.hypot(info.base![0], info.base![1]);
      offsets.push(offset);
      expect(offset).toBeLessThan(limit);
      // 离判定线还很远：最大的一棵也不到判定线的一成。
      expect(offset).toBeLessThan(limit * 0.1);
      expect(info.min[0] < 0 && info.max[0] > 0 && info.min[2] < 0 && info.max[2] > 0).toBe(true);
    }
    expect(offsets.map((v) => Number(v.toFixed(2)))).toEqual([0.02, 0, 0]);
  });

  it('橡树的侧影（实测，给美术和制作人看的数）：板根铺开 1.7～1.9 米、树干最细处半径 0.56～0.82 米、树冠从离地 1 米起、最宽处离树干 2.2～2.8 米', async () => {
    const { assets, kit } = await forestKit();
    for (const oak of OAKS) {
      const positions = meshPositions(assets, kit.nodes.get(oak)!.mesh as number);
      const want = OAK_PROFILE[oak];
      const trunk = reachBetween(positions, 0.6, 1);
      expect(reachBetween(positions, 0, 0.3), `${oak} 的板根`).toBeCloseTo(want.roots, 2);
      expect(trunk, `${oak} 的树干`).toBeCloseTo(want.trunk, 2);
      expect(reachBetween(positions, 2, 3), `${oak} 的树冠`).toBeCloseTo(want.canopy, 2);
      // 树冠从多高开始：从 1 米往上每 0.5 米一档，第一档比树干那一段宽出一倍的就是。
      let leafFrom = -1;
      for (let lo = 1; lo < 5 && leafFrom < 0; lo += 0.5) if (reachBetween(positions, lo, lo + 0.5) > trunk * 2) leafFrom = lo;
      expect(leafFrom, `${oak} 的树冠从多高开始`).toBe(want.leafFrom);
      // 手填的占地 0.7 米对的是树干（0.56～0.82）：板根（1.7～1.9）和树冠（2.2～2.8）都比它大得多——板根有一米多在碰撞圆外面，人可以踩上去；
      // 树冠最低处只有 1 米高（人高 1.8 米）、伸出碰撞圆两米：人可以走到树冠底下 / 里面。这是这一版模型的样子，不是程序量错了。
      expect(want.roots).toBeGreaterThan(0.7 * 2.4);
      expect(want.canopy).toBeGreaterThan(0.7 * 3);
    }
  });
});

describe('古林套件第 1 版：摆进地图（规划器）', () => {
  it('四张地图上：选中这 9 个节点的每一处都摆上了，没有一处退回占位；树按碰撞圆等比缩放 0.72～1.11 倍、425 棵里 177 棵被 5 米限高压住；石头和小件没有一处被限高压小', async () => {
    const { kit } = await forestKit();
    const lookup = lookupOf(kit);
    const scales = new Map<string, { min: number; max: number; tallest: number; lowest: number; placed: number; capped: number }>();
    const note = (node: string, k: number, height: number, capped: boolean) => {
      const row = scales.get(node) ?? { min: Infinity, max: -Infinity, tallest: -Infinity, lowest: Infinity, placed: 0, capped: 0 };
      row.min = Math.min(row.min, k);
      row.max = Math.max(row.max, k);
      row.tallest = Math.max(row.tallest, height);
      row.lowest = Math.min(row.lowest, height);
      row.placed += 1;
      if (capped) row.capped += 1;
      scales.set(node, row);
    };
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const ctx = { lookup, sample: field.sample, ring: groundRing };
      // 规划器自己的账：每个节点的“退回占位”各栏都是 0。
      const plan = planObstacles(obstacles, ctx);
      const items = planDecor(field, obstacles);
      const decor = planDecorProps(items, ctx);
      const rows = [...plan.reports, ...decor.reports].filter((row) => row.slot === SLOT);
      expect(rows.map((row) => row.node).sort()).toEqual([...USED].sort());
      for (const row of rows) expect([seed, row.node, failures(row)]).toEqual([seed, row.node, 0]);
      // 古林（外环）的每一棵树、每一块石头都由模型画；别的环带一处都没接管（这里只装了古林这一套）。
      obstacles.forEach((o, index) => {
        const mine = o.kind !== 'ruin' && groundRing(o.x, o.z) === 0;
        expect(plan.claims.obstacles[index]).toBe(mine ? 1 : 0);
      });
      // 逐处核对缩放：树 = min(碰撞半径 ÷ 0.7, 5 ÷ 树高)；石头 = 0.95 × 碰撞半径 ÷ 占地半径。
      let placedObstacles = 0;
      for (const o of obstacles) {
        const rule = pickObstacleRule(o, groundRing(o.x, o.z));
        if (rule === null || rule.slot !== SLOT) continue;
        placedObstacles += 1;
        const def = envNodeDef(SLOT, rule.node)!;
        const info = lookup(SLOT, rule.node)!;
        const metrics = nodeMetrics(def, info);
        const fit = fitNode({ def, info, x: o.x, z: o.z, yaw: obstacleYaw(o), target: rule.fill * o.r, minFootprint: rule.minFill * o.r, sample: field.sample });
        if (!fit.ok || !metrics.ok) throw new Error(`${rule.node} 在 (${o.x}, ${o.z}) 没摆上`);
        const wanted = (rule.fill * o.r) / metrics.value.footprint, cap = PROP_MAX_HEIGHT / metrics.value.height;
        expect(fit.value.scale).toBeCloseTo(Math.min(wanted, cap), 9);
        const height = fit.value.top - fit.value.bottom;
        expect(height).toBeLessThanOrEqual(PROP_MAX_HEIGHT + 1e-9);
        note(rule.node, fit.value.scale, height, wanted > cap + 1e-9);
        // 树不埋、石头埋 0.1 米；落脚点取占地圆周上最低的地面，所以不会悬空。
        expect(fit.value.bottom).toBeCloseTo(fit.value.ground - (o.kind === 'tree' ? 0 : 0.1), 9);
      }
      expect(placedObstacles).toBe(plan.claims.obstacles.reduce((n, v) => n + v, 0));
      // 小件：占地对到占位那一处的大小，限高 1 米。
      let placedDecor = 0;
      for (const item of items) {
        const rule = pickDecorRule(item);
        if (rule === null || rule.slot !== SLOT) continue;
        placedDecor += 1;
        const def = envNodeDef(SLOT, rule.node)!;
        const info = lookup(SLOT, rule.node)!;
        const metrics = nodeMetrics(def, info);
        const target = rule.size * decorSize(item);
        const fit = fitNode({ def, info, x: item.x, z: item.z, yaw: 0, target, minFootprint: target * DECOR_MIN_FILL, sample: field.sample });
        if (!fit.ok || !metrics.ok) throw new Error(`${rule.node} 在 (${item.x}, ${item.z}) 没摆上`);
        const wanted = target / metrics.value.footprint, cap = DECOR_MAX_HEIGHT / metrics.value.height;
        expect(fit.value.scale).toBeCloseTo(Math.min(wanted, cap), 9);
        note(rule.node, fit.value.scale, fit.value.top - fit.value.bottom, wanted > cap + 1e-9);
      }
      expect(placedDecor).toBe(decor.claims!.reduce((n, v) => n + v, 0));
      expect(placedDecor).toBeGreaterThan(1000);
    }
    const range = (node: string) => {
      const row = scales.get(node)!;
      return [Number(row.min.toFixed(2)), Number(row.max.toFixed(2))];
    };
    const heights = (node: string) => {
      const row = scales.get(node)!;
      return [Number(row.lowest.toFixed(2)), Number(row.tallest.toFixed(2))];
    };
    // 树：碰撞半径 0.5～0.9 米 ÷ 手填占地 0.7 = 0.71～1.29 倍，再被 5 米限高卡住（oak_a 高 5.00 → 最多 1 倍；oak_b 4.80 → 1.04；oak_c 4.50 → 1.11）。
    expect(range('oak_a')).toEqual([0.72, 1]);
    expect(range('oak_b')).toEqual([0.72, 1.04]);
    expect(range('oak_c')).toEqual([0.72, 1.11]);
    // 缩放后的树高 3.2～5.0 米（碰撞半径最小的那几棵最矮）。
    expect(heights('oak_a')).toEqual([3.58, 5]);
    expect(heights('oak_b')).toEqual([3.44, 5]);
    expect(heights('oak_c')).toEqual([3.23, 5]);
    // 被限高压住的（碰撞半径大于 0.7 × 上限倍数的那些），四张地图合起来 [摆了几棵, 其中几棵被压]：oak_a 172 棵里 92 棵（53%）、oak_b 127 棵里 55 棵（43%）、oak_c 126 棵里 30 棵（24%）。
    // 压住以后占地 0.70～0.78 米，仍然不小于碰撞半径的 78%（下限是 60%），所以没有一棵退回占位。
    expect(OAKS.map((oak) => [scales.get(oak)!.placed, scales.get(oak)!.capped])).toEqual([[172, 92], [127, 55], [126, 30]]);
    // 石头：0.95 × 碰撞半径（1.2～2.6 米）÷ 占地半径。苔石 a 放大到 0.97～2.08 倍（高 1.2～2.57 米）；苔石 b 0.72～1.54 倍（高 0.53～1.12 米）。都不到 5 米，没有被压。
    expect(range('mossrock_a')).toEqual([0.97, 2.08]);
    expect(range('mossrock_b')).toEqual([0.72, 1.54]);
    expect(heights('mossrock_a')).toEqual([1.2, 2.57]);
    expect(heights('mossrock_b')).toEqual([0.53, 1.12]);
    // 小件：灌木缩到 0.52～0.83 倍（高 0.52～0.83 米）；两种蕨 0.73～1.16 / 0.85～1.36 倍；
    // 蘑菇簇 0.81～1.21 倍（高 0.32～0.48 米）：规则表里的目标占地就是模型自己的 0.24 米，所以是美术原尺寸上下两成的随机大小（制作人 2026-12-22 定；之前照占位蘑菇的 0.42 米摆，放大到 1.41～2.11 倍）。
    expect(range('bush_a')).toEqual([0.52, 0.83]);
    expect(range('fern_a')).toEqual([0.73, 1.16]);
    expect(range('fern_b')).toEqual([0.85, 1.36]);
    expect(range('mushrooms_a')).toEqual([0.81, 1.21]);
    expect(heights('bush_a')).toEqual([0.52, 0.83]);
    expect(heights('fern_a')).toEqual([0.59, 0.93]);
    expect(heights('fern_b')).toEqual([0.42, 0.68]);
    expect(heights('mushrooms_a')).toEqual([0.32, 0.48]);
    for (const name of ['mossrock_a', 'mossrock_b', 'bush_a', 'fern_a', 'fern_b', 'mushrooms_a']) expect([name, scales.get(name)!.capped]).toEqual([name, 0]);
  });
});

describe('古林套件第 1 版：总管（env-props）把它接进场景', () => {
  it('换装后 9 种摆设各一个实例实体（倒木、界碑没有）；古林的树和石头全部由模型画，别的环带照旧占位；控制台没有一条 [env] 警告；树和石头投影子、小件不投；重开一局还是 9 个', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials } = await forestWorld();
    const seed = SEEDS[0];
    const obstacles = generateMap(seed).obstacles;
    const props = createEnvProps(world, assets, materials.scenery, field, obstacles, null);
    onKitCleanup(() => props.dispose());
    // 加载完成前：全部占位。
    expect([props.instanceEntityCount, props.claimedObstacles, props.claimedDecor, props.meshEntityCount]).toEqual([0, 0, 0, 32]);
    await registry.settled;
    props.refresh();
    settle(props);
    expect(props.kitSlots).toEqual([SLOT]);
    expect(props.swaps).toBe(1);
    expect(props.instanceEntityCount).toBe(USED.length);
    for (const name of USED) expect([name, props.instanceEntity(SLOT, name) !== null]).toEqual([name, true]);
    for (const name of OFF) expect([name, envNodeEnabled(SLOT, name), props.instanceEntity(SLOT, name)]).toEqual([name, false, null]);
    // 账：每个节点都摆了、没有一处退回占位。
    const rows = props.reports.filter((row) => row.slot === SLOT);
    expect(rows.map((row) => row.node)).toEqual([...USED]);
    for (const row of rows) {
      expect(row.placed).toBeGreaterThan(0);
      expect([row.node, failures(row)]).toEqual([row.node, 0]);
    }
    // 别的环带的套件这里没装：它们的节点在账上只有“缺”（那一处继续用占位），不报警告（没到货的套件不用说）。
    expect(props.reports.filter((row) => row.slot !== SLOT).every((row) => row.placed === 0)).toBe(true);
    expect(warnings()).toEqual([]);
    // 接管表：古林（外环）的树和石头 = 1，其余 = 0；一处实例对应一个障碍或一件小件。
    let forestObstacles = 0;
    obstacles.forEach((o, index) => {
      const mine = o.kind !== 'ruin' && groundRing(o.x, o.z) === 0;
      if (mine) forestObstacles += 1;
      expect(props.claims.obstacles[index]).toBe(mine ? 1 : 0);
    });
    expect(props.claimedObstacles).toBe(forestObstacles);
    expect(props.instanceCount).toBe(props.claimedObstacles + props.claimedDecor);
    expect(rows.reduce((n, row) => n + row.placed, 0)).toBe(props.instanceCount);
    // 占位块：这张地图上有 1 块摆设块空了（那一块里只有古林的树和石头，全让给了模型，空块不建实体），32 → 31；加上 9 个实例实体。
    expect(props.placeholderEntities).toHaveLength(31);
    expect(props.meshEntityCount).toBe(31 + USED.length);
    // 影子：按节点登记的来（树、石头投；小件不投）。
    for (const name of USED) {
      const entity = props.instanceEntity(SLOT, name)!;
      expect(world.get(entity, ShadowParticipation).unwrap(), name).toMatchObject({ cast: envNodeDef(SLOT, name)!.castShadow, receive: true });
    }
    expect(USED.filter((name) => envNodeDef(SLOT, name)!.castShadow)).toEqual(['oak_a', 'oak_b', 'oak_c', 'mossrock_a', 'mossrock_b']);
    // 材质：套件自带的 2 个，程序这边没有复制、没有染色。
    expect([registry.baseMaterialCount, registry.materialCount, registry.instanceCount]).toEqual([2, 2, 0]);
    // 重开一局（换一张地图）：实例实体还是那 9 个（只换矩阵），不涨。
    const before = USED.map((name) => props.instanceEntity(SLOT, name));
    props.beginMatch(generateMap(SEEDS[1]).obstacles);
    settle(props);
    expect(props.instanceEntityCount).toBe(USED.length);
    expect(USED.map((name) => props.instanceEntity(SLOT, name))).toEqual(before);
    // 占位块只会比全部占位时的 32 块少、不会多（少几块看这张地图有几块只剩古林的东西）。
    expect(props.placeholderEntities.length).toBeLessThanOrEqual(32);
    expect(props.meshEntityCount).toBe(props.placeholderEntities.length + USED.length);
    expect([registry.baseMaterialCount, registry.materialCount]).toEqual([2, 2]);
    expect(props.reports.filter((row) => row.slot === SLOT).every((row) => failures(row) === 0 && row.placed > 0)).toBe(true);
    expect(warnings()).toEqual([]);
  });
});

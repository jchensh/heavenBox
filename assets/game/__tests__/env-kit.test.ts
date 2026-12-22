/**
 * 场景摆设读美术套件的运行时（真的引擎 World，没有渲染器）：用古林试验套件（assets/models/_test/env_probe_forest.glb）+ 内存加载器，
 * 走一遍“加载 → 取节点 → 规划 → 实例实体 + 占位摆设”的整条路，并逐个核对试验套件里故意埋的不规范有没有兜住。
 *
 * 这里证明不了的（要靠真机构建 + 无界面截图）：Instances 组件在渲染器里的样子、影子、树叶镂空、贴图、帧耗时，
 * 以及从资源包按资产编号加载（这里用的是 glb-memory-source.ts 的内存加载器，不解贴图）。
 */
import type { World } from '@forgeax/engine/ecs';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { Instances, MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, Transform } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { checkInstanceTransforms, groundUnder } from '../env-fit.ts';
import { EnvInstances } from '../env-instances.ts';
import { measurePoints, nodeRotationScale, readKitNodes } from '../env-kit-nodes.ts';
import { pickDecorRule } from '../env-plan-decor.ts';
import { pickObstacleRule, type PropBatch } from '../env-plan-obstacles.ts';
import type { EnvProps } from '../env-props.ts';
import { drawDecor, planDecor } from '../ground-decor.ts';
import { buildSceneryKits } from '../scenery.ts';
import { groundRing } from '../terrain-mesh.ts';
import { applyMatrix } from './env-fixtures.ts';
import { cleanupKitWorlds, KIT_SEED, kitField, kitWorld, meshPositions, onKitCleanup, propsWorld, settle, transformsOf, watchWarnings } from './env-kit-world.ts';
import { loadProbeTools } from './env-probe-tools.ts';
import { entityFingerprint } from './scenery-golden-scenes.ts';

const SEED = KIT_SEED;
/** 改动之前录的占位场景样本（scenery-golden.test.ts 用的同一份）。 */
const golden = JSON.parse(readFileSync('assets/game/__tests__/scenery-golden.baseline.json', 'utf8')) as Record<string, string>;
const field = kitField;

// 这个文件里的测试每个都要拼一两遍整张地图的占位场景（一遍约 0.7 秒，重开对局那个要拼五遍），全量并行跑时会超过默认的 5 秒。
vi.setConfig({ testTimeout: 30_000 });

// 搭场景的那几个函数（kitWorld / propsWorld / watchWarnings ……）搬到了 env-kit-world.ts，别的环境套件测试也用。
const cleanups = { push: onKitCleanup };
afterEach(cleanupKitWorlds);

/** 每个障碍该用的节点（只看规则，不看到没到货）。 */
const nodeOf = (o: Obstacle): string | null => pickObstacleRule(o, groundRing(o.x, o.z))?.node ?? null;

/** 某种摆设的实体上，每一处实例对应哪个障碍（实例按障碍表的先后排）。wanted = 哪些障碍该在这个实体上。 */
function instanceRows(world: World, props: EnvProps, node: string, obstacles: readonly Obstacle[], wanted: (o: Obstacle, index: number) => boolean): { o: Obstacle; matrix: number[] }[] {
  const entity = props.instanceEntity('env.forest_kit', node);
  if (entity === null) throw new Error(`${node} 没有实例实体`);
  const transforms = transformsOf(world, entity);
  const list = obstacles.filter((o, index) => nodeOf(o) === node && groundRing(o.x, o.z) === 0 && wanted(o, index));
  expect(transforms.length).toBe(list.length * 16);
  return list.map((o, i) => ({ o, matrix: [...transforms.subarray(i * 16, i * 16 + 16)] }));
}

/** 现在的占位实体和改动之前录的样本一样（摆设 16 块 + 装饰 16 块，逐顶点）。 */
function expectGoldenPlaceholders(world: World, assets: AssetRegistry, props: EnvProps, scenery: number): void {
  const names = new Map<number, string>([[scenery, 'scenery']]);
  expect(props.placeholderEntities.length).toBe(Number(golden[`scenery/seed${SEED}/entities`]));
  props.placeholderEntities.forEach((entity, i) => {
    expect(`${i} = ${entityFingerprint(world, assets, entity, names)}`).toBe(`${i} = ${golden[`scenery/seed${SEED}/entity${i}`]}`);
  });
}

describe('从套件里取节点（env-kit-nodes）', () => {
  it('规则表要用的 9 个古林节点里，文件里有的 7 个都取到了；取完实例就拆掉，不占实体；网格句柄另外拿住了一份', async () => {
    const ctx = await kitWorld();
    await ctx.registry.settled;
    expect(ctx.registry.status('env.forest_kit')).toBe('ready');
    const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')!;
    cleanups.push(() => kit.release());
    // 规则表要用的是橡树 3、苔石 2、灌木 1、蕨 2、蘑菇 1；试验套件里故意没有 oak_b 和 fern_b。
    expect([...kit.nodes.keys()]).toEqual(['oak_a', 'oak_c', 'mossrock_a', 'mossrock_b', 'bush_a', 'fern_a', 'mushrooms_a']);
    // 没有常驻模板：登记处那边一个实例、一个实体都没留下；套件自带的 2 个材质算进了材质账。
    expect([ctx.registry.instanceCount, ctx.registry.meshEntityCount, ctx.registry.entityCount]).toEqual([0, 0, 0]);
    expect([ctx.registry.baseMaterialCount, ctx.registry.materialCount]).toEqual([2, 2]);
    // 规则表不认识 / 现在不用的节点：提示一句，不取。灌木挂在分组下面（不是顶层节点）：照用，提示一句。
    //（分组只带平移、没有旋转缩放，所以灌木的尺寸不受影响；父节点带旋转缩放的情况在 env-kit-parents.test.ts。）
    expect(kit.notes).toEqual(['规则表（env-rules.ts）现在不用的节点：scratch_thing（忽略）', '节点 bush_a 不是顶层节点（挂在别的节点下面）：父节点没有旋转缩放，照常用（父节点的平移不算）']);
    for (const node of kit.nodes.values()) {
      expect(ctx.assets.validate(node.mesh).ok).toBe(true);
      expect(node.measured).toBe(true);
      expect(node.materials).not.toContain(null);
    }
    // 一个网格两个材质：橡树 = 树干 + 树叶，材质就是套件自带的那两个（不复制、不染色）。
    const forest = ctx.registry.baseMaterial('env.forest_kit', 'forest'), leaf = ctx.registry.baseMaterial('env.forest_kit', 'forest_leaf');
    expect(kit.nodes.get('oak_a')!.slots).toEqual(['forest', 'forest_leaf']);
    expect(kit.nodes.get('oak_a')!.materials).toEqual([forest, leaf]);
    expect(kit.nodes.get('mossrock_a')!.materials).toEqual([forest]);
    // 归还以后句柄数回到“只有登记处拿着”的样子（漏没漏由收尾的 liveAssets() 核对）。
    kit.release();
    kit.release();
  });

  it('尺寸：节点的平移不算；节点的旋转缩放乘进去；按真实顶点量包围盒和占地', async () => {
    const ctx = await kitWorld();
    await ctx.registry.settled;
    const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')!;
    cleanups.push(() => kit.release());
    const near = (values: readonly number[]) => values.map((v) => expect.closeTo(v, 5));
    // 橡树 a（文件里摆在 x = 10）：包围盒仍然以它自己的原点为中心。
    const oak = kit.nodes.get('oak_a')!.info;
    expect([...oak.min, ...oak.max]).toEqual(near([-1.6, 0, -1.5, 1.6, 4.75, 1.5]));
    expect(oak.rs).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(kit.nodes.get('oak_c')!.info.max[1]).toBeCloseTo(6, 5);
    // 苔石 a：模型坐标里 x 2.35～3.65、z 0.5～1.5、高 0.925；节点放大 2 倍、绕竖轴转 90°（+Z 转向 +X，+X 转向 -Z）。
    const rock = kit.nodes.get('mossrock_a')!.info;
    expect(rock.rs).toEqual(near([0, 0, -2, 0, 2, 0, 2, 0, 0]));
    expect([...rock.min, ...rock.max]).toEqual(near([1, 0, -7.3, 3, 1.85, -4.7]));
    // 占地：离包围盒水平中心最远的顶点（方块的角）。
    expect(rock.reach).toBeCloseTo(Math.hypot(1, 1.3), 5);
    expect(kit.nodes.get('mossrock_b')!.info.reach).toBeCloseTo(Math.hypot(0.6, 0.6), 5);
  });

  it('清单里槽位的 scale / yawDeg 乘到每个节点上（整个文件做大了 / 转了时用）', async () => {
    const ctx = await kitWorld({ slot: { scale: 0.5, yawDeg: 90 } });
    await ctx.registry.settled;
    const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')!;
    cleanups.push(() => kit.release());
    const near = (values: readonly number[]) => values.map((v) => expect.closeTo(v, 5));
    // 橡树 a：缩一半、转 90°——x 方向（原来 ±1.6）和 z 方向（原来 ±1.5）互换，高 4.75 → 2.375。
    const oak = kit.nodes.get('oak_a')!.info;
    expect(oak.rs).toEqual(near([0, 0, -0.5, 0, 0.5, 0, 0.5, 0, 0]));
    expect([...oak.min, ...oak.max]).toEqual(near([-0.75, 0, -0.8, 0.75, 2.375, 0.8]));
    // 苔石 a：节点自己的 2 倍和 90° 再乘上文件的 0.5 倍和 90°。
    expect(kit.nodes.get('mossrock_a')!.info.rs).toEqual(near([-1, 0, 0, 0, 1, 0, 0, 0, -1]));
    expect(kit.nodes.get('mossrock_a')!.info.reach).toBeCloseTo(Math.hypot(1, 1.3) / 2, 5);
    // 纯函数本身。
    expect(nodeRotationScale([0, 0, 0, 1], [1, 2, 3], 2, 0)).toEqual([2, 0, 0, 0, 4, 0, 0, 0, 6]);
    expect(measurePoints([1, 0, 0, 3, 2, 4], [1, 0, 0, 0, 1, 0, 0, 0, 1])).toEqual({ min: [1, 0, 0], max: [3, 2, 4], reach: Math.hypot(1, 2) });
    expect(measurePoints([], [1, 0, 0, 0, 1, 0, 0, 0, 1])).toBeNull();
  });

  it('节点不是顶层（挂在分组下面）：照用，父节点的缩放乘进去、平移不算，并提示一句', async () => {
    const tools = await loadProbeTools();
    const kitSpec = tools.envProbeKit('forest');
    // 把 oak_c 从顶层挪到 props_group 下面（分组带着 50 米的平移；再给它加上 3 倍缩放：画出来的树就该是 3 倍大，尺寸要照这个量）。
    const group = kitSpec.nodes.find((n) => n.name === 'props_group')!;
    const oakC = kitSpec.nodes.findIndex((n) => n.name === 'oak_c');
    group.children = [...(group.children ?? []), oakC];
    group.scale = [3, 3, 3];
    kitSpec.roots = kitSpec.roots.filter((index) => index !== oakC);
    const ctx = await kitWorld({ bytes: tools.buildStaticGlb(kitSpec) });
    await ctx.registry.settled;
    const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')!;
    cleanups.push(() => kit.release());
    expect(kit.notes).toContain('节点 oak_c 不是顶层节点（挂在别的节点下面）：父节点带着旋转 / 缩放，已经乘进去了（父节点的平移不算）');
    expect(kit.nodes.get('oak_c')!.info.rs).toEqual([3, 0, 0, 0, 3, 0, 0, 0, 3]);
    // 6 米高的树放大 3 倍是 18 米；50 米的平移没有进包围盒（水平方向仍然以它自己的原点为中心）。
    expect(kit.nodes.get('oak_c')!.info.max[1]).toBeCloseTo(18, 4);
    expect(kit.nodes.get('oak_c')!.info.min[0]).toBeCloseTo(-kit.nodes.get('oak_c')!.info.max[0], 4);
    // 同一个分组下面的灌木也跟着大了 3 倍。
    expect(kit.nodes.get('bush_a')!.info.rs).toEqual([3, 0, 0, 0, 3, 0, 0, 0, 3]);
    // 文件里本来就挂在分组下面的灌木也提示了一句：一共两句。
    expect(kit.notes.filter((n) => n.includes('不是顶层'))).toHaveLength(2);
  });

  it('槽位没就绪（还在加载 / 加载失败 / 根本没有文件）：取不到', async () => {
    const ctx = await kitWorld({ bytes: null });
    expect(readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')).toBeNull();
    await ctx.registry.settled;
    expect(ctx.registry.status('env.forest_kit')).toBe('failed');
    expect(readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')).toBeNull();
    expect(readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.plains_kit')).toBeNull();
  });
});

describe('总管（env-props）：古林试验套件接进场景', () => {
  it('加载完成之前：和没有这条线时完全一样（占位实体逐顶点等于改动前的样本，没有实例实体）', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { world, assets, registry, materials, props } = await propsWorld({ gate });
    expect(registry.status('env.forest_kit')).toBe('loading');
    for (let i = 0; i < 5; i += 1) props.refresh();
    expect([props.instanceEntityCount, props.claimedObstacles, props.swaps]).toEqual([0, 0, 0]);
    expect(props.meshEntityCount).toBe(32);
    expectGoldenPlaceholders(world, assets, props, materials.scenery as number);
    open();
    await registry.settled;
  });

  it('加载完成后的那一帧换装：外环选中 oak_a / oak_c / mossrock_a 的障碍改由 3 个实例实体画，占位摆设块里不再有它们；外环的灌木和蘑菇改由另外 3 个实例实体画，装饰块里不再有它们', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials, props, obstacles } = await propsWorld();
    const before = [...props.placeholderEntities];
    const materialsBefore = materials.count;
    await registry.settled;
    props.refresh();
    expect(props.kitSlots).toEqual(['env.forest_kit']);
    expect(props.swaps).toBe(1);
    // 换装那一帧：摆设块已经换成新的了；装饰块还是原来那 16 个实体——里面有灌木 / 蘑菇换了主的那些块排着队，之后每帧重画一块
    //（一口气重画十几块要三四百毫秒）。外环占了地图的 12 块以上，所以排队的不少于 12 块。
    const queued = props.pendingRebuilds;
    expect(queued).toBeGreaterThanOrEqual(12);
    expect(queued).toBeLessThanOrEqual(16);
    expect(props.placeholderEntities.slice(-16)).toEqual(before.slice(16));
    for (const entity of before.slice(0, 16)) expect(world.get(entity, Transform).ok).toBe(false);
    props.refresh();
    expect(props.pendingRebuilds).toBe(queued - 1);
    expect(props.placeholderEntities.slice(-16).filter((entity, i) => entity !== before[16 + i])).toHaveLength(1);
    expect(settle(props)).toBe(queued - 1);
    // 再调多少次都不会再换。
    for (let i = 0; i < 5; i += 1) props.refresh();
    expect(props.swaps).toBe(1);

    // ── 实体账：一种用上的节点一个实体（mossrock_b 全部退回占位，所以没有它的实体；oak_b、fern_b 文件里没有）。
    // 障碍 3 种（oak_a / oak_c / mossrock_a）+ 小件 3 种（bush_a / fern_a / mushrooms_a）= 6 个。
    expect(props.instanceEntityCount).toBe(6);
    for (const node of ['oak_a', 'oak_c', 'mossrock_a', 'bush_a', 'fern_a', 'mushrooms_a']) expect(props.instanceEntity('env.forest_kit', node)).not.toBeNull();
    for (const node of ['oak_b', 'mossrock_b', 'fern_b', 'scratch_thing']) expect(props.instanceEntity('env.forest_kit', node)).toBeNull();
    expect(props.meshEntityCount).toBe(props.placeholderEntities.length + 6);
    expect(props.placeholderEntities.length).toBeLessThanOrEqual(32);
    // 登记处那边不多占实体（没有常驻模板）；材质只多套件自带的 2 个，程序这边一个都没建。
    expect([registry.instanceCount, registry.meshEntityCount]).toEqual([0, 0]);
    expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.materialCount]).toEqual([2, 0, 2]);
    expect(materials.count).toBe(materialsBefore);

    // ── 接管表：外环里选中这三个节点的树 / 石头由模型画，其余（别的环带、废墟、oak_b、mossrock_b）还是占位。
    const expected = obstacles.map((o) => (groundRing(o.x, o.z) === 0 && ['oak_a', 'oak_c', 'mossrock_a'].includes(nodeOf(o) ?? '') ? 1 : 0));
    const claimedCount = expected.reduce((n: number, v) => n + v, 0);
    expect(props.claimedObstacles).toBe(claimedCount);
    expect([...props.claims.obstacles]).toEqual(expected);
    expect(claimedCount).toBeGreaterThan(60);
    // 小件：外环的灌木里选中 bush_a / fern_a 的、外环的蘑菇，由模型画；选中 fern_b 的灌木（文件里没有）还是占位。
    const decorItems = planDecor(field, obstacles);
    const expectedDecor = decorItems.map((item) => (['bush_a', 'fern_a', 'mushrooms_a'].includes(pickDecorRule(item)?.node ?? '') ? 1 : 0));
    const decorCount = expectedDecor.reduce((n: number, v) => n + v, 0);
    expect(props.claimedDecor).toBe(decorCount);
    expect([...props.claims.decor!]).toEqual(expectedDecor);
    expect(decorCount).toBeGreaterThan(700);
    // 一共画了多少处实例 = 接管的障碍 + 接管的小件。
    expect(props.instanceCount).toBe(claimedCount + decorCount);
    // 占位摆设块 = 按这张接管表重拼出来的（逐顶点）；装饰块 = 少画被接管的那些灌木和蘑菇以后重拼出来的（逐顶点）。
    const kits = buildSceneryKits(field, obstacles, { obstacles: Uint8Array.from(expected) }).filter((kit) => kit.triangleCount > 0);
    const propBlocks = props.placeholderEntities.length - 16;
    expect(propBlocks).toBe(kits.length);
    kits.forEach((kit, i) => {
      expect(meshPositions(assets, world.get(props.placeholderEntities[i]!, MeshFilter).unwrap().assetHandle as number)).toEqual(new Float32Array(kit.positions));
    });
    const decorKits = drawDecor(field, decorItems, Uint8Array.from(expectedDecor)).filter((kit) => kit.triangleCount > 0);
    expect(props.placeholderEntities.length - propBlocks).toBe(decorKits.length);
    decorKits.forEach((kit, i) => {
      expect(meshPositions(assets, world.get(props.placeholderEntities[propBlocks + i]!, MeshFilter).unwrap().assetHandle as number)).toEqual(new Float32Array(kit.positions));
    });
    // 旧的摆设块实体都删掉了；装饰块里重画过的那些（排过队的）旧实体也删掉了，没排队的（里面没有换主的装饰）还是原来的实体。
    for (const entity of before.slice(0, 16)) expect(world.get(entity, Transform).ok).toBe(false);
    const keptDecor = before.slice(16).filter((entity) => world.get(entity, Transform).ok);
    expect(keptDecor).toHaveLength(16 - queued);
    for (const entity of keptDecor) expect(props.placeholderEntities).toContain(entity);
    // 全部障碍一个不多一个不少：占位块里三角形少掉的，正好是被接管的那些障碍的。
    const all = buildSceneryKits(field, obstacles).reduce((n, kit) => n + kit.triangleCount, 0);
    const claimedOnly = buildSceneryKits(field, obstacles.filter((_, i) => expected[i] === 1)).reduce((n, kit) => n + kit.triangleCount, 0);
    expect(kits.reduce((n, kit) => n + kit.triangleCount, 0)).toBe(all - claimedOnly);

    // ── 实例实体的组件：网格是节点的网格，材质是套件自带的（橡树两个材质位，仍然只是 1 个实体），不是静态的；树和石头投影子，小件不投。
    const forest = registry.baseMaterial('env.forest_kit', 'forest'), leaf = registry.baseMaterial('env.forest_kit', 'forest_leaf');
    const wantedMaterials: Record<string, unknown[]> = { oak_a: [forest, leaf], oak_c: [forest, leaf], mossrock_a: [forest], bush_a: [leaf], fern_a: [leaf], mushrooms_a: [forest] };
    for (const node of ['oak_a', 'oak_c', 'mossrock_a', 'bush_a', 'fern_a', 'mushrooms_a']) {
      const entity = props.instanceEntity('env.forest_kit', node)!;
      expect([...world.get(entity, MeshRenderer).unwrap().materials]).toEqual(wantedMaterials[node]);
      expect(world.get(entity, ShadowParticipation).unwrap()).toMatchObject({ cast: ['oak_a', 'oak_c', 'mossrock_a'].includes(node), receive: true });
      expect([...world.get(entity, Transform).unwrap().pos]).toEqual([0, 0, 0]);
      expect(world.hasComponent(entity, Mobility)).toBe(false);
      const transforms = transformsOf(world, entity);
      expect(transforms.length % 16).toBe(0);
      expect(checkInstanceTransforms(transforms)).toBeNull();
    }

    // ── 逐个不规范。
    const rule = (o: Obstacle, index: number) => expected[index] === 1 && o.kind !== 'ruin';
    // 节点带平移（oak_a 在文件里摆在 x = 10）：平移被忽略，树的原点就在障碍的圆心上，最低点落地。
    const oakA = instanceRows(world, props, 'oak_a', obstacles, rule);
    expect(oakA.length).toBeGreaterThan(10);
    for (const { o, matrix } of oakA) {
      const [x, y, z] = applyMatrix(matrix, [0, 0, 0]);
      expect([x, z]).toEqual([expect.closeTo(o.x, 3), expect.closeTo(o.z, 3)]);
      const k = Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!);
      // 树干连板根的占地 0.7 米 → 放大到正好是碰撞圆；4.75 米高的树最多放大到 5 米（1.05 倍）。
      expect(k).toBeCloseTo(Math.min(o.r / 0.7, 5 / 4.75), 4);
      expect(y).toBeCloseTo(groundUnder(field.sample, o.x, o.z, 0.7 * k), 3);
    }
    // 超高但缩得进（oak_c 6 米）：等比缩到 5 米以内，照样用模型。
    const oakC = instanceRows(world, props, 'oak_c', obstacles, rule);
    expect(oakC.length).toBeGreaterThan(10);
    for (const { o, matrix } of oakC) {
      const k = Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!);
      expect(k).toBeCloseTo(Math.min(o.r / 0.7, 5 / 6), 4);
      expect(6 * k).toBeLessThanOrEqual(5 + 1e-4);
      expect((0.7 * k) / o.r).toBeGreaterThanOrEqual(0.6);
    }
    // 节点带旋转缩放 + 顶点带偏移（mossrock_a）：按包围盒中心回正——把网格的每个顶点乘上实例矩阵，
    // 全都落在障碍的碰撞圆的 95% 以内、最远的正好在 95% 上；最低点在地面以下 0.1 米（半埋）。
    const rockA = instanceRows(world, props, 'mossrock_a', obstacles, rule);
    expect(rockA.length).toBeGreaterThan(10);
    const rockMesh = meshPositions(assets, world.get(props.instanceEntity('env.forest_kit', 'mossrock_a')!, MeshFilter).unwrap().assetHandle as number);
    for (const { o, matrix } of rockA) {
      let far = 0, low = Infinity, high = -Infinity;
      for (let i = 0; i < rockMesh.length; i += 3) {
        const p = applyMatrix(matrix, [rockMesh[i]!, rockMesh[i + 1]!, rockMesh[i + 2]!]);
        far = Math.max(far, Math.hypot(p[0] - o.x, p[2] - o.z));
        low = Math.min(low, p[1]);
        high = Math.max(high, p[1]);
      }
      expect(far / o.r).toBeCloseTo(0.95, 3);
      expect(low).toBeCloseTo(groundUnder(field.sample, o.x, o.z, 0.95 * o.r) - 0.1, 3);
      expect(high - low).toBeLessThanOrEqual(5);
    }
    // 超高缩不进（mossrock_b）和缺节点（oak_b）：选中它们的障碍全部留给占位，各在控制台报一次。
    const lostRocks = obstacles.filter((o) => groundRing(o.x, o.z) === 0 && nodeOf(o) === 'mossrock_b').length;
    const lostOaks = obstacles.filter((o) => groundRing(o.x, o.z) === 0 && nodeOf(o) === 'oak_b').length;
    expect(lostRocks).toBeGreaterThan(10);
    expect(lostOaks).toBeGreaterThan(10);
    expect(props.reports.find((r) => r.node === 'mossrock_b')).toMatchObject({ placed: 0, tooTall: lostRocks, missing: 0 });
    expect(props.reports.find((r) => r.node === 'oak_b')).toMatchObject({ placed: 0, missing: lostOaks });
    expect(props.reports.filter((r) => r.slot === 'env.forest_kit').reduce((n, r) => n + r.badOrigin + r.degenerate, 0)).toBe(0);
    const lines = warnings();
    expect(lines.filter((line) => line.includes('mossrock_b') && line.includes('太高'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('oak_b') && line.includes('没有这个节点'))).toHaveLength(1);
    // 小件里缺的 fern_b 同样只报一次。
    expect(lines.filter((line) => line.includes('fern_b') && line.includes('没有这个节点'))).toHaveLength(1);
    // 没到货的套件（原野、废堡）全是占位，不报。
    expect(lines).toHaveLength(3);

    // ── 小件的不规范。
    const decorRows = (node: string) => {
      const transforms = transformsOf(world, props.instanceEntity('env.forest_kit', node)!);
      const list = decorItems.filter((item) => pickDecorRule(item)?.node === node);
      expect(transforms.length).toBe(list.length * 16);
      return list.map((item, i) => ({ item, matrix: [...transforms.subarray(i * 16, i * 16 + 16)] }));
    };
    const vertexSpan = (node: string, matrix: number[]) => {
      const mesh = meshPositions(assets, world.get(props.instanceEntity('env.forest_kit', node)!, MeshFilter).unwrap().assetHandle as number);
      let low = Infinity, high = -Infinity, cx = 0, cz = 0;
      for (let i = 0; i < mesh.length; i += 3) {
        const p = applyMatrix(matrix, [mesh[i]!, mesh[i + 1]!, mesh[i + 2]!]);
        low = Math.min(low, p[1]);
        high = Math.max(high, p[1]);
        cx += p[0] / (mesh.length / 3);
        cz += p[2] / (mesh.length / 3);
      }
      return { low, high, cx, cz };
    };
    // 原点在几何中心、又挂在分组下面的灌木（bush_a）：按最低点落地（埋 3 厘米），不漂在半空；位置就是占位那一丛的位置。
    const bushes = decorRows('bush_a');
    expect(bushes.length).toBeGreaterThan(150);
    for (const { item, matrix } of bushes.slice(0, 60)) {
      const span = vertexSpan('bush_a', matrix);
      expect(span.low).toBeLessThanOrEqual(field.sample(item.x, item.z) - 0.03 + 1e-4);
      expect(span.low).toBeGreaterThan(field.sample(item.x, item.z) - 0.3);
      expect([span.cx, span.cz]).toEqual([expect.closeTo(item.x, 3), expect.closeTo(item.z, 3)]);
      expect(span.high - span.low).toBeLessThanOrEqual(1 + 1e-4);
    }
    // 做高了的蕨（fern_a 1.4 米）：压到 1 米以内，照样用模型。
    const ferns = decorRows('fern_a');
    expect(ferns.length).toBeGreaterThan(150);
    let squeezed = 0;
    for (const { matrix } of ferns) {
      const k = Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!);
      expect(1.4 * k).toBeLessThanOrEqual(1 + 1e-4);
      if (Math.abs(1.4 * k - 1) < 1e-4) squeezed += 1;
    }
    expect(squeezed).toBeGreaterThan(0);
    expect(decorRows('mushrooms_a').length).toBeGreaterThan(400);
    expect(props.reports.find((r) => r.node === 'fern_b')).toMatchObject({ placed: 0, missing: decorItems.filter((item) => pickDecorRule(item)?.node === 'fern_b').length });
  });

  it('重开一局（换地图）：实例实体还是那 6 个、只换矩阵，占位整套重建；再开回原来的地图，占位摆设块和第一次换装后逐顶点相同', async () => {
    watchWarnings();
    const { world, assets, registry, props, obstacles } = await propsWorld();
    await registry.settled;
    props.refresh();
    settle(props);
    const entities = ['oak_a', 'oak_c', 'mossrock_a'].map((node) => props.instanceEntity('env.forest_kit', node)!);
    const firstTransforms = entities.map((e) => [...transformsOf(world, e)]);
    const blocks = () => props.placeholderEntities.map((e) => [...meshPositions(assets, world.get(e, MeshFilter).unwrap().assetHandle as number)]);
    const firstBlocks = blocks();
    const firstCount = props.meshEntityCount;
    for (const seed of [7, 777, 123456]) {
      const next = generateMap(seed).obstacles;
      const old = [...props.placeholderEntities];
      props.beginMatch(next);
      // 上一局的占位实体（摆设块和装饰块）全部删掉了，不攒着；重开是整套当场重建，不排队。
      for (const entity of old) expect(world.get(entity, Transform).ok).toBe(false);
      expect(props.pendingRebuilds).toBe(0);
      // 实例实体数不涨（障碍 3 种 + 小件 3 种），还是同一批实体。
      expect(props.instanceEntityCount).toBe(6);
      expect(['oak_a', 'oak_c', 'mossrock_a'].map((node) => props.instanceEntity('env.forest_kit', node))).toEqual(entities);
      const wanted = next.filter((o) => groundRing(o.x, o.z) === 0 && ['oak_a', 'oak_c', 'mossrock_a'].includes(nodeOf(o) ?? '')).length;
      expect(props.claimedObstacles).toBe(wanted);
      expect(entities.reduce((n, e) => n + transformsOf(world, e).length / 16, 0)).toBe(wanted);
      expect(props.meshEntityCount).toBeLessThanOrEqual(32 + 6);
    }
    props.beginMatch(obstacles);
    expect(entities.map((e) => [...transformsOf(world, e)])).toEqual(firstTransforms);
    expect(blocks()).toEqual(firstBlocks);
    expect(props.meshEntityCount).toBe(firstCount);
    // 重开不算“换装”。
    expect(props.swaps).toBe(1);
  });

  it('加载失败：一直是占位，和改动前的样本逐顶点相同', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials, props } = await propsWorld({ bytes: null });
    await registry.settled;
    expect(registry.status('env.forest_kit')).toBe('failed');
    for (let i = 0; i < 3; i += 1) props.refresh();
    expect([props.instanceEntityCount, props.claimedObstacles, props.kitSlots.length]).toEqual([0, 0, 0]);
    expect(props.meshEntityCount).toBe(32);
    expectGoldenPlaceholders(world, assets, props, materials.scenery as number);
    expect(registry.materialCount).toBe(0);
    // 总管自己不为“没到货”报警（加载失败那一行由登记处报，是 [models] 开头的）。
    expect(warnings()).toEqual([]);
  });

  it('套件中途用不了了（槽位失效）：实例实体删掉，占位摆设回到和改动前的样本逐顶点相同；多拿的网格引用归还', async () => {
    const warnings = watchWarnings();
    const { world, assets, registry, materials, props } = await propsWorld();
    await registry.settled;
    props.refresh();
    settle(props);
    const entities = ['oak_a', 'oak_c', 'mossrock_a'].map((node) => props.instanceEntity('env.forest_kit', node)!);
    const meshes = entities.map((e) => world.get(e, MeshFilter).unwrap().assetHandle as number);
    // 让槽位真的失效（真实情况：某次实例化失败，登记处把槽位标成 failed）。
    const status = registry.status.bind(registry), ready = registry.ready.bind(registry);
    registry.status = (id) => (id === 'env.forest_kit' ? 'failed' : status(id));
    registry.ready = (id) => (id === 'env.forest_kit' ? false : ready(id));
    props.refresh();
    settle(props);
    expect([props.instanceEntityCount, props.claimedObstacles, props.kitSlots.length, props.swaps]).toEqual([0, 0, 0, 2]);
    for (const entity of entities) expect(world.get(entity, Transform).ok).toBe(false);
    expect(props.meshEntityCount).toBe(32);
    expectGoldenPlaceholders(world, assets, props, materials.scenery as number);
    expect(warnings().filter((line) => line.includes('用不了了'))).toHaveLength(1);
    // 网格还活着（登记处的场景资产还拿着它们），只是总管多拿的那一份还掉了；最后漏没漏由收尾的 liveAssets() 核对。
    for (const mesh of meshes) expect(assets.validate(mesh).ok).toBe(true);
    registry.status = status;
    registry.ready = ready;
    // 槽位恢复：重新取节点、重新换装。
    props.refresh();
    expect([props.instanceEntityCount, props.kitSlots.length, props.swaps]).toEqual([6, 1, 3]);
  });

  it('手填占地的节点（橡树）顶点带着十几米的偏移、原点跑到了包围盒外面：这个节点判为不可用，选中它的树全部用占位，并在控制台说明原因（只报一次）', async () => {
    const warnings = watchWarnings();
    const tools = await loadProbeTools();
    const { registry, props, obstacles } = await propsWorld({ bytes: tools.buildEnvProbeGlb('forest', { shiftOak: [12, 0, 0] }) });
    await registry.settled;
    props.refresh();
    // oak_a 没有实体；oak_c 和 mossrock_a 不受影响（另外 3 个是小件：灌木、蕨、蘑菇）。
    expect(props.instanceEntity('env.forest_kit', 'oak_a')).toBeNull();
    expect(props.instanceEntityCount).toBe(2 + 3);
    const lost = obstacles.filter((o) => groundRing(o.x, o.z) === 0 && nodeOf(o) === 'oak_a').length;
    expect(props.reports.find((r) => r.node === 'oak_a')).toMatchObject({ placed: 0, badOrigin: lost });
    expect(props.claimedObstacles).toBe(obstacles.filter((o) => groundRing(o.x, o.z) === 0 && ['oak_c', 'mossrock_a'].includes(nodeOf(o) ?? '')).length);
    props.beginMatch(generateMap(7).obstacles);
    const lines = warnings().filter((line) => line.includes('oak_a'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('原点不在它自己的包围盒水平范围之内');
  });

  it('手填占地的节点（橡树）原点还在包围盒里、但不在树干底下（顶点整体偏了 1.2 米，树冠盖得住原点）：同样判为不可用——不然树干会立在碰撞圆外面；只偏 0.2 米的照常用', async () => {
    const warnings = watchWarnings();
    const tools = await loadProbeTools();
    // 偏 1.2 米：包围盒 x 从 −0.4 到 2.8，原点还在里面（以前这样就算合格）；树干底部的中心离原点 1.2 米，碰撞半径才 0.5～0.9 米。
    const off = await propsWorld({ bytes: tools.buildEnvProbeGlb('forest', { shiftOak: [1.2, 0, 0] }) });
    await off.registry.settled;
    const kit = readKitNodes(off.world, off.assets, off.registry, 'env.forest_kit')!;
    cleanups.push(() => kit.release());
    const oak = kit.nodes.get('oak_a')!.info;
    expect(oak.min[0]).toBeLessThan(0);
    expect(oak.max[0]).toBeGreaterThan(0);
    expect([...oak.base!]).toEqual([expect.closeTo(1.2, 5), expect.closeTo(0, 5)]);
    // 没偏的 oak_c：树干底部的中心就在原点。
    expect([...kit.nodes.get('oak_c')!.info.base!]).toEqual([expect.closeTo(0, 5), expect.closeTo(0, 5)]);
    off.props.refresh();
    expect(off.props.instanceEntity('env.forest_kit', 'oak_a')).toBeNull();
    const lost = off.obstacles.filter((o) => groundRing(o.x, o.z) === 0 && nodeOf(o) === 'oak_a').length;
    expect(lost).toBeGreaterThan(0);
    expect(off.props.reports.find((r) => r.node === 'oak_a')).toMatchObject({ placed: 0, badOrigin: lost });
    const lines = warnings().filter((line) => line.includes('oak_a'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('离树干底部的中心太远');
    // 只偏 0.2 米（不到占地半径 0.7 的一半）：照常用模型，树干还在碰撞圆里。
    const near = await propsWorld({ bytes: tools.buildEnvProbeGlb('forest', { shiftOak: [0.2, 0, 0] }) });
    await near.registry.settled;
    near.props.refresh();
    expect(near.props.instanceEntity('env.forest_kit', 'oak_a')).not.toBeNull();
    expect(near.props.reports.find((r) => r.node === 'oak_a')).toMatchObject({ placed: lost, badOrigin: 0 });
  });

  it('拆除：实例实体和占位实体全部删掉，多拿的网格引用归还（资产句柄漏没漏由收尾核对）', async () => {
    watchWarnings();
    const { world, registry, props } = await propsWorld();
    await registry.settled;
    props.refresh();
    const entities = [...props.placeholderEntities, ...['oak_a', 'oak_c', 'mossrock_a'].map((node) => props.instanceEntity('env.forest_kit', node)!)];
    props.dispose();
    for (const entity of entities) expect(world.get(entity, Transform).ok).toBe(false);
    expect([props.instanceEntityCount, props.meshEntityCount]).toEqual([0, 0]);
    // 拆了以后再调什么都不做。
    props.refresh();
    props.beginMatch(generateMap(7).obstacles);
    props.dispose();
    expect(props.meshEntityCount).toBe(0);
  });
});

describe('实例化后端（env-instances）', () => {
  it('写之前核对矩阵：长度不是 16 的倍数、含无效数、缩放为 0 的一律拒收（引擎的 ECS 自己不拦）；这一局用不到的节点删实体，下一局用到再建，网格还在', async () => {
    const ctx = await kitWorld();
    await ctx.registry.settled;
    const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, 'env.forest_kit')!;
    cleanups.push(() => kit.release());
    const backend = new EnvInstances(ctx.world);
    cleanups.push(() => backend.dispose());
    const resolve = (_slot: string, node: string) => kit.nodes.get(node) ?? null;
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const batch = (node: string, transforms: number[]): PropBatch => ({ slot: 'env.forest_kit', node, castShadow: true, transforms: new Float32Array(transforms) });
    expect(() => backend.sync([batch('oak_a', [...identity, 1])], resolve)).toThrow('不是 16 的倍数');
    expect(() => backend.sync([batch('oak_a', identity.map((v, i) => (i === 12 ? Number.NaN : v)))], resolve)).toThrow('无效');
    expect(() => backend.sync([batch('oak_a', identity.map((v, i) => (i === 0 ? 0 : v)))], resolve)).toThrow('缩放是 0');
    expect(() => backend.sync([batch('oak_b', identity)], resolve)).toThrow('没有可用的网格');
    expect(() => backend.sync([batch('oak_a', identity), batch('oak_a', identity)], resolve)).toThrow('出现了两次');
    // 一组里有一批不合格：整组拒收，前面合格的那几批也不会先建出实体来。
    expect(() => backend.sync([batch('oak_a', identity), batch('mossrock_a', [1, 2, 3])], resolve)).toThrow('不是 16 的倍数');
    // 引擎的 ECS 确实不拦（所以上面那道检查不能省）。
    const raw = ctx.world.spawn({ component: Instances, data: { transforms: new Float32Array(17).fill(Number.NaN) } });
    expect(raw.ok).toBe(true);
    ctx.world.despawn(raw.unwrap()).unwrap();
    expect(backend.entityCount).toBe(0);

    backend.sync([batch('oak_a', [...identity, ...identity]), batch('mossrock_a', identity)], resolve);
    expect([backend.entityCount, backend.instanceCount]).toEqual([2, 3]);
    const oak = backend.entityOf('env.forest_kit', 'oak_a')!;
    // 只剩石头：橡树的实体删掉；网格因为取节点时多拿了一份引用，还在。
    backend.sync([batch('mossrock_a', identity)], resolve);
    expect(backend.entityCount).toBe(1);
    expect(ctx.world.get(oak, Transform).ok).toBe(false);
    expect(ctx.assets.validate(kit.nodes.get('oak_a')!.mesh).ok).toBe(true);
    // 又用到橡树：重新建，网格句柄还是那个。
    backend.sync([batch('mossrock_a', identity), batch('oak_a', identity)], resolve);
    expect(backend.entityCount).toBe(2);
    expect(ctx.world.get(backend.entityOf('env.forest_kit', 'oak_a')!, MeshFilter).unwrap().assetHandle).toBe(kit.nodes.get('oak_a')!.mesh);
    // 0 个实例也可以（空数组）。
    backend.sync([batch('oak_a', [])], resolve);
    expect([backend.entityCount, backend.instanceCount]).toEqual([1, 0]);
    backend.dispose();
    expect(backend.entityCount).toBe(0);
  });
});

/**
 * 环境套件的节点外面套着带旋转 / 缩放的父节点时（env-kit-nodes.ts 的 chainRotationScale / parentTurns）：
 * 父节点的旋转缩放要一层层乘进去，摆出来的东西和“没套那一层”的文件一模一样。
 *
 * 这是导出工具最常见的毛病：最外面多一个节点，把“Z 朝上”转成“Y 朝上”（绕 X 轴转 −90°），或者把厘米换成米（缩 0.01）。
 * 以前只认节点自己的旋转缩放，这样的文件整套件会躺倒、大一百倍——而躺倒的树照样量得出尺寸、照样接管占位，控制台只有一行提示。
 *
 * 做法：拿古林试验套件的内容，把每个网格改成“Z 朝上、按厘米”建模，最外面套一个“转 −90°、缩 0.01”的节点，生成一份 glb；
 * 它和原来那份应该摆出一模一样的画面——逐处实例、逐个顶点对世界坐标。
 */
import { MeshFilter } from '@forgeax/engine/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chainRotationScale, lowBandCenter, nodeRotationScale, readKitNodes } from '../env-kit-nodes.ts';
import { applyMatrix } from './env-fixtures.ts';
import { cleanupKitWorlds, kitWorld, meshPositions, onKitCleanup, propsWorld, settle, transformsOf, watchWarnings } from './env-kit-world.ts';
import { loadProbeTools, type ProbeKit, type ProbeTools } from './env-probe-tools.ts';

// 每个测试都要拼一两遍整张地图的占位场景，全量并行跑时会超过默认的 5 秒。
vi.setConfig({ testTimeout: 30_000 });
afterEach(cleanupKitWorlds);

const SLOT = 'env.forest_kit';
/** 绕 X 轴转 −90°：把“Z 朝上”的模型立成“Y 朝上”（模型坐标的 (x, y, z) 变成 (x, z, −y)）。 */
const Z_UP_TO_Y_UP = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
/** 用上的 6 种摆设（试验套件里 mossrock_b 太细太高，本来就不用）。 */
const USED = ['oak_a', 'oak_c', 'mossrock_a', 'bush_a', 'fern_a', 'mushrooms_a'];

/**
 * 把古林试验套件改成“导出工具套了一层”的样子：每个网格按 Z 朝上、厘米建模（顶点 ×100、Y 和 Z 对调），
 * 节点自己的旋转也换到 Z 朝上的坐标里，最外面套一个“转 −90°、缩 0.01”的 RootNode。画出来应该和原来完全一样。
 */
function wrapped(tools: ProbeTools): ProbeKit {
  const kit = tools.envProbeKit('forest');
  for (const node of kit.nodes) {
    if (node.mesh !== undefined) {
      for (const part of node.mesh.parts) {
        for (const box of part.boxes) {
          box.c = [box.c[0]! * 100, -box.c[2]! * 100, box.c[1]! * 100];
          box.s = [box.s[0]! * 100, box.s[2]! * 100, box.s[1]! * 100];
        }
      }
    }
    // 节点自己绕竖轴的旋转：竖轴在 Z 朝上的坐标里是 Z。
    if (node.rotation !== undefined) node.rotation = [node.rotation[0]!, -node.rotation[2]!, node.rotation[1]!, node.rotation[3]!];
  }
  kit.nodes.push({ name: 'RootNode', rotation: [...Z_UP_TO_Y_UP], scale: [0.01, 0.01, 0.01], translation: [7, 8, 9], children: [...kit.roots] });
  kit.roots = [kit.nodes.length - 1];
  return kit;
}

describe('节点外面套着带旋转 / 缩放的父节点', () => {
  it('纯函数：一层父节点都没有时和 nodeRotationScale 逐位相同；有父节点时由里到外乘，最后才是整个文件的缩放和转向', () => {
    const own = { quat: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2] };
    expect(chainRotationScale([], own, 0.5, 0.3)).toEqual(nodeRotationScale(own.quat, own.scale, 0.5, 0.3));
    const near = (values: readonly number[]) => values.map((v) => expect.closeTo(v, 9));
    // 父节点只放大 3 倍：整个矩阵乘 3。
    expect(chainRotationScale([{ quat: [0, 0, 0, 1], scale: [3, 3, 3] }], own, 1, 0)).toEqual(near(nodeRotationScale(own.quat, own.scale, 3, 0)));
    // 父节点把 Z 朝上立成 Y 朝上、缩 0.01：模型坐标里朝上的 (0, 0, 100) 变成世界的 (0, 1, 0)，朝前的 (0, 100, 0) 变成 (0, 0, −1)。
    const up = chainRotationScale([{ quat: Z_UP_TO_Y_UP, scale: [0.01, 0.01, 0.01] }], { quat: [0, 0, 0, 1], scale: [1, 1, 1] }, 1, 0);
    expect(up).toEqual(near([0.01, 0, 0, 0, 0, -0.01, 0, 0.01, 0]));
    // 两层父节点：外层缩 0.5，里层放大 4 倍并绕竖轴转 90°（+Z 转向 +X）——合起来是放大 2 倍、转 90°。顺序是由里到外。
    const two = chainRotationScale([{ quat: [0, 0, 0, 1], scale: [0.5, 0.5, 0.5] }, { quat: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [4, 4, 4] }], { quat: [0, 0, 0, 1], scale: [1, 1, 1] }, 1, 0);
    expect(two).toEqual(near([0, 0, -2, 0, 2, 0, 2, 0, 0]));
    // 父节点带不等比缩放、自己带旋转：先转后压（不是先压后转）——自己的 +Z 转到父节点的 +X 上，再被父节点沿 X 拉长 3 倍。
    const squash = chainRotationScale([{ quat: [0, 0, 0, 1], scale: [3, 1, 1] }], { quat: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 1, 1] }, 1, 0);
    expect(squash).toEqual(near([0, 0, -1, 0, 1, 0, 3, 0, 0]));
  });

  it('取节点：套了“转 −90°、缩 0.01”一层的文件，量出来的尺寸和原来的文件一样（树是立着的、单位是米）；每个节点提示一句“已经乘进去了”', async () => {
    const tools = await loadProbeTools();
    const plain = await kitWorld();
    await plain.registry.settled;
    const plainKit = readKitNodes(plain.world, plain.assets, plain.registry, SLOT)!;
    onKitCleanup(() => plainKit.release());
    const ctx = await kitWorld({ bytes: tools.buildStaticGlb(wrapped(tools)) });
    await ctx.registry.settled;
    const kit = readKitNodes(ctx.world, ctx.assets, ctx.registry, SLOT)!;
    onKitCleanup(() => kit.release());
    expect([...kit.nodes.keys()]).toEqual([...plainKit.nodes.keys()]);
    for (const [name, node] of kit.nodes) {
      const want = plainKit.nodes.get(name)!.info;
      const near = (values: readonly number[]) => values.map((v) => expect.closeTo(v, 4));
      expect([...node.info.min, ...node.info.max], name).toEqual(near([...want.min, ...want.max]));
      expect(node.info.reach, name).toBeCloseTo(want.reach!, 4);
      expect([...node.info.base!], name).toEqual(near([...want.base!]));
      expect(kit.notes, name).toContain(`节点 ${name} 不是顶层节点（挂在别的节点下面）：父节点带着旋转 / 缩放，已经乘进去了（父节点的平移不算）`);
    }
    // 橡树 a 立着：高 4.75 米（不乘父节点的话是躺着的、475 米长）。
    const oak = kit.nodes.get('oak_a')!.info;
    expect(oak.max[1] - oak.min[1]).toBeCloseTo(4.75, 4);
    // 它的旋转缩放就是那一层父节点的：模型坐标里朝上的 Z（厘米）→ 世界的 Y（米）。
    expect(oak.rs).toEqual([0.01, 0, 0, 0, 0, -0.01, 0, 0.01, 0].map((v) => expect.closeTo(v, 7)));
    // 灌木在文件里隔着两层（RootNode → props_group → bush_a）：两层都乘了。
    expect(kit.nodes.get('bush_a')!.info.rs).toEqual([0.01, 0, 0, 0, 0, -0.01, 0, 0.01, 0].map((v) => expect.closeTo(v, 7)));
  });

  it('整条路：套了一层的文件和原来的文件摆出一模一样的场景——接管表相同，每种摆设每一处的每个顶点落在同一个世界位置上', async () => {
    watchWarnings();
    const tools = await loadProbeTools();
    const a = await propsWorld();
    await a.registry.settled;
    a.props.refresh();
    settle(a.props);
    const b = await propsWorld({ bytes: tools.buildStaticGlb(wrapped(tools)) });
    await b.registry.settled;
    b.props.refresh();
    settle(b.props);
    expect(b.props.instanceEntityCount).toBe(6);
    expect([...b.props.claims.obstacles]).toEqual([...a.props.claims.obstacles]);
    expect([...b.props.claims.decor!]).toEqual([...a.props.claims.decor!]);
    expect(b.props.instanceCount).toBe(a.props.instanceCount);
    for (const node of USED) {
      const ea = a.props.instanceEntity(SLOT, node)!, eb = b.props.instanceEntity(SLOT, node)!;
      const ta = transformsOf(a.world, ea), tb = transformsOf(b.world, eb);
      expect(tb.length, node).toBe(ta.length);
      expect(ta.length).toBeGreaterThan(0);
      const va = meshPositions(a.assets, a.world.get(ea, MeshFilter).unwrap().assetHandle as number);
      const vb = meshPositions(b.assets, b.world.get(eb, MeshFilter).unwrap().assetHandle as number);
      expect(vb.length).toBe(va.length);
      // 方块的顶点顺序在两份文件里不一样（坐标轴对调过），所以按“每个顶点都能在另一份里找到同一个位置”来对。头 5 处实例。
      for (let i = 0; i < Math.min(5, ta.length / 16); i += 1) {
        const world = (t: Float32Array, v: Float32Array) => Array.from({ length: v.length / 3 }, (_, j) => applyMatrix(t, [v[j * 3]!, v[j * 3 + 1]!, v[j * 3 + 2]!], i * 16));
        const pa = world(ta, va), pb = world(tb, vb);
        const gap = (p: readonly number[], set: readonly (readonly number[])[]) => Math.min(...set.map((q) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!)));
        for (const p of pb) expect(gap(p, pa), `${node} 第 ${i} 处`).toBeLessThan(2e-3);
        for (const p of pa) expect(gap(p, pb), `${node} 第 ${i} 处`).toBeLessThan(2e-3);
      }
    }
  });

  it('“最底下那一截”的水平中心（树干底部在哪）：取那一截自己的包围盒中心；先乘旋转缩放再量', () => {
    const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    // 一根偏在 x = 2 的“树干”（底面四个点）+ 高处一大片偏向另一侧的“树冠”：只看最底下 6%，中心是树干那里。
    const tree = [1.8, 0, -0.2, 2.2, 0, -0.2, 2.2, 0, 0.2, 1.8, 0, 0.2, -3, 5, -3, 1, 5, 1];
    expect(lowBandCenter(tree, I)).toEqual([2, 0]);
    // 把 6% 放宽到整件：就成了整个包围盒的中心。
    expect(lowBandCenter(tree, I, 1)).toEqual([expect.closeTo(-0.4, 9), expect.closeTo(-1, 9)]);
    // 放大 2 倍、绕竖轴转 90°（+X 转向 −Z）：树干底部到了 (0, −4)。
    expect(lowBandCenter(tree, [0, 0, -2, 0, 2, 0, 2, 0, 0])).toEqual([expect.closeTo(0, 9), expect.closeTo(-4, 9)]);
    expect(lowBandCenter([], I)).toBeNull();
    expect(lowBandCenter([0, 1, 0, 2, 1, 2], I)).toBeNull();
  });
});

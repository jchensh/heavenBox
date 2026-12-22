/**
 * 环境“试验套件”的内容（数据）：方块拼的、按真实尺寸做的假套件，节点名和材质名照 docs/asset-list.md 第 3.5 节。
 * 用途：正式的环境套件到货之前，用它把“入库 → 加载 → 按节点取网格 → 摆到障碍 / 废墟 / 地标 / 小件上”整条路走一遍（自动测试 + 上屏截图）。
 * 由 tools/make-env-probe-glb.mjs 生成文件；这里只描述“文件里有什么”。
 *
 * 一共四个：古林（forest）、原野（plains）、废堡（ruins）、王座（throne）。断崖（cliff）没有做——断崖这一块整个推迟了（见 assets/game/env-rules.ts 文件头）。
 * 里面故意埋了几个“美术文件常见的不规范”，程序都要兜得住（测试里逐个断言）：
 *
 * 古林 env_probe_forest
 *   oak_a          节点带平移（各件在文件里排成一排）→ 平移被忽略，树摆在障碍位置上；一个网格两个材质（树干 forest + 树叶 forest_leaf）
 *   （没有 oak_b）   缺节点 → 只有选中 oak_b 的那些树继续用占位
 *   oak_c          6 米高（超过 5 米限高）→ 等比缩到 5 米以内，照样用模型
 *   mossrock_a     节点带旋转（绕竖轴 90°）和缩放（2 倍），而且顶点整体带着偏移（模型坐标里偏了 (3, 0, 1)）→ 尺寸、朝向正确，按包围盒中心回正
 *   mossrock_b     6 米高的细尖柱 → 缩到 5 米以后占地不到碰撞圆的八成，退回占位并报一次
 *   bush_a         原点在几何中心（不在底部）；并且不是顶层节点（挂在 props_group 下面，分组只带平移）→ 按最低点落地；父节点的平移不算，提示一句
 *                  （父节点带旋转 / 缩放时要乘进去：那种文件由测试临时改这份内容造出来，见 assets/game/__tests__/env-kit-parents.test.ts）
 *   fern_a         1.4 米高（小件的限高是 1 米）→ 等比压到 1 米以内，照样用模型
 *   （没有 fern_b）  缺节点 → 只有选中 fern_b 的那些灌木继续用占位
 *   mushrooms_a    规规矩矩的一簇
 *   scratch_thing  规则表不认识的节点 → 忽略
 *
 * 原野 env_probe_plains
 *   birch_a / birch_b / cairn_a   规规矩矩
 *   menhir_a       规则表里关着的节点（立石先不用）→ 忽略并提示
 *
 * 废堡 env_probe_ruins
 *   （没有 arch_a）  缺节点 → 残垣式废墟的“石拱”那一段继续由程序画，别的段落照常换成部件
 *   pillar_whole_a 5.5 米高（废墟部件的限高是 5 − 地基 0.28 = 4.72 米）→ 压到限高以内
 *   brazier_a      顶点整体带着偏移（偏了 (5, 0, 2)）→ 按包围盒中心回正，火盆还是摆在配方给的位置上
 *   banner_a       一个网格两个材质（旗杆 ruins + 旗面 ruins_cloth，旗面是透明度裁切 + 双面）
 *   其余（断墙、转角、塔基、断柱、霜松两款、碎石堆两款）规规矩矩；碎石堆既顶替内环的石头，又是废墟配方里的碎石
 *
 * 王座 env_probe_throne
 *   arch_ring_segment  9 米高的断拱 → 北边、东西两边的照 1 倍摆；南边两座会挡住首领场地，被自动缩小
 *   obelisk        5 米高、带一圈发光的符文带（throne_glow）→ 南边两座同样被缩小
 *   throne / hoard 规规矩矩；王座靠背上一颗发光的宝石（throne_glow）
 *   floor_cracks   规则表里关着的节点（裂纹继续由程序画）→ 忽略并提示
 *
 * 另外两条是每个节点都要守的（引擎入库的规矩）：每个网格、每个材质都有唯一的名字；每个网格都带法线和贴图坐标。
 * 每个套件的主材质都带一张“不是平的”法线贴图（引擎会按法线 + 贴图坐标自动算切线）；树叶 / 旗面材质是透明度裁切 + 双面（上面有一格一格的镂空）。
 *
 * 选项 shiftOak（只有古林认）：把 oak_a 的顶点整体挪这么多（米）。只给测试用——树是“手填占地”的节点，原点跑到自己的包围盒外面时要判为不可用。
 */
import { encodePng } from './lib/tiny-png.mjs';

/** 贴图上的分区：左半张是树皮 / 木头，右半张是岩石。 */
const BARK = [0, 0, 0.5, 1];
const ROCK = [0.5, 0, 1, 1];
const LEAF = [0, 0, 1, 1];
const SIZE = 16;

/** 底色：左半张两种颜色相间的竖纹，右半张两种颜色的棋盘格上撒一种颜色的小斑。 */
const baseColor = (stripeA, stripeB, rockA, rockB, speck) => encodePng(SIZE, (x, y) => {
  if (x < SIZE / 2) return x % 2 === 0 ? [...stripeA, 255] : [...stripeB, 255];
  return (x * 3 + y * 5) % 7 < 2 ? [...speck, 255] : (x + y) % 2 === 0 ? [...rockA, 255] : [...rockB, 255];
});
/** 法线：每 4 格换一次倾斜方向（一块一块鼓起来的样子），不是平的。 */
const normalMap = () => encodePng(SIZE, (x, y) => {
  const dx = x % 4 < 2 ? 0.35 : -0.35, dy = y % 4 < 2 ? 0.35 : -0.35;
  const l = Math.hypot(dx, dy, 1);
  return [Math.round((dx / l * 0.5 + 0.5) * 255), Math.round((dy / l * 0.5 + 0.5) * 255), Math.round((1 / l * 0.5 + 0.5) * 255), 255];
});
/** 树叶 / 旗面：深浅两种颜色，每 2×2 格一个镂空（透明度 0），棋盘排列。 */
const cutout = (a, b) => encodePng(SIZE, (x, y) => {
  const hole = ((x >> 1) + (y >> 1)) % 2 === 0;
  return (x + y) % 3 === 0 ? [...a, hole ? 0 : 255] : [...b, hole ? 0 : 255];
});

/** 主材质（不透明，带底色和法线贴图）和裁切材质（透明度裁切 + 双面）。 */
const solid = (name, base, normal) => ({ name, pbrMetallicRoughness: { baseColorTexture: { index: base }, metallicFactor: 0, roughnessFactor: 0.9 }, normalTexture: { index: normal } });
const masked = (name, base) => ({ name, pbrMetallicRoughness: { baseColorTexture: { index: base }, metallicFactor: 0, roughnessFactor: 0.8 }, alphaMode: 'MASK', alphaCutoff: 0.5, doubleSided: true });

/** 树干：一圈板根（方块的四角离中心 0.7 米 = 规格里“树干连板根的占地半径”）+ 上面的直干。 */
const trunk = (height, move = (c) => c) => [
  { c: move([0, 0.15, 0]), s: [0.99, 0.3, 0.99], uv: BARK },
  { c: move([0, 0.3 + height / 2, 0]), s: [0.6, height, 0.6], uv: BARK },
];

/** 把一组节点排成一排（每个往 +X 挪 10 米）：美术文件里各件就是这样摆着的，程序不看这个平移。 */
const inRow = (nodes) => nodes.map((node, i) => (node.translation !== undefined || node.children !== undefined ? node : { ...node, translation: [i * 10, 0, 0] }));

function forestKit(options) {
  const shift = options.shiftOak ?? [0, 0, 0];
  const moved = (c) => [c[0] + shift[0], c[1] + shift[1], c[2] + shift[2]];
  return {
    scene: 'env_probe_forest',
    images: [
      { name: 'env_probe_forest_basecolor', png: baseColor([112, 80, 52], [84, 58, 38], [142, 142, 136], [118, 118, 114], [96, 132, 78]) },
      { name: 'env_probe_forest_normal', png: normalMap() },
      { name: 'env_probe_forest_leaf', png: cutout([58, 128, 52], [76, 150, 60]) },
    ],
    materials: [solid('forest', 0, 1), masked('forest_leaf', 2)],
    nodes: [
      {
        // 4.75 米高的橡树：树干到 3.2 米，上面两层树叶。
        name: 'oak_a',
        translation: [10, 0, 0],
        mesh: {
          name: 'oak_a',
          parts: [
            { material: 0, boxes: trunk(2.9, moved) },
            { material: 1, boxes: [{ c: moved([0, 3.4, 0]), s: [3.2, 1.2, 3.0], uv: LEAF }, { c: moved([0.3, 4.3, -0.2]), s: [1.8, 0.9, 1.8], uv: LEAF }] },
          ],
        },
      },
      {
        // 6 米高的橡树（超高）。
        name: 'oak_c',
        translation: [20, 0, 0],
        mesh: {
          name: 'oak_c',
          parts: [
            { material: 0, boxes: trunk(3.9) },
            { material: 1, boxes: [{ c: [0, 4.6, 0], s: [2.8, 1.6, 2.8], uv: LEAF }, { c: [-0.2, 5.6, 0.2], s: [1.6, 0.8, 1.6], uv: LEAF }] },
          ],
        },
      },
      {
        // 苔石：模型坐标里是 1.3 × 0.925 × 1.0 的一块，偏在 (3, 0, 1)；节点放大 2 倍、绕竖轴转 90°。
        name: 'mossrock_a',
        translation: [30, 0, 2],
        rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
        scale: [2, 2, 2],
        mesh: {
          name: 'mossrock_a',
          parts: [{ material: 0, boxes: [{ c: [3, 0.35, 1], s: [1.3, 0.7, 1.0], uv: ROCK }, { c: [3.1, 0.8125, 0.95], s: [0.7, 0.225, 0.6], uv: ROCK }] }],
        },
      },
      {
        // 6 米高、1.2 米见方的尖柱（当石头太细太高）。
        name: 'mossrock_b',
        translation: [40, 0, 0],
        mesh: { name: 'mossrock_b', parts: [{ material: 0, boxes: [{ c: [0, 3, 0], s: [1.2, 6, 1.2], uv: ROCK }] }] },
      },
      { name: 'props_group', translation: [50, 0, 0], children: [5] },
      {
        // 灌木：原点在几何中心。
        name: 'bush_a',
        translation: [0, 0, 3],
        mesh: { name: 'bush_a', parts: [{ material: 1, boxes: [{ c: [0, 0, 0], s: [0.9, 0.7, 0.9], uv: LEAF }] }] },
      },
      {
        name: 'scratch_thing',
        translation: [60, 0, 0],
        mesh: { name: 'scratch_thing', parts: [{ material: 0, boxes: [{ c: [0, 0.5, 0], s: [1, 1, 1], uv: ROCK }] }] },
      },
      {
        // 蕨丛：1.4 米高（超过小件的 1 米限高），下宽上窄的两层叶子。
        name: 'fern_a',
        translation: [70, 0, 0],
        mesh: { name: 'fern_a', parts: [{ material: 1, boxes: [{ c: [0, 0.4, 0], s: [1.0, 0.8, 1.0], uv: LEAF }, { c: [0, 1.1, 0], s: [0.5, 0.6, 0.5], uv: LEAF }] }] },
      },
      {
        // 蘑菇簇：一大一小两朵（柄 + 伞盖）。
        name: 'mushrooms_a',
        translation: [80, 0, 0],
        mesh: {
          name: 'mushrooms_a',
          parts: [{
            material: 0,
            boxes: [
              { c: [-0.08, 0.1, 0], s: [0.1, 0.2, 0.1], uv: ROCK },
              { c: [-0.08, 0.26, 0], s: [0.36, 0.12, 0.36], uv: BARK },
              { c: [0.24, 0.07, 0.1], s: [0.08, 0.14, 0.08], uv: ROCK },
              { c: [0.24, 0.18, 0.1], s: [0.24, 0.08, 0.24], uv: BARK },
            ],
          }],
        },
      },
    ],
    roots: [0, 1, 2, 3, 4, 6, 7, 8],
  };
}

function plainsKit() {
  const nodes = inRow([
    {
      // 4 米高的桦树：细干、竖长的金色叶簇。
      name: 'birch_a',
      mesh: {
        name: 'birch_a',
        parts: [
          { material: 0, boxes: trunk(2.6) },
          { material: 1, boxes: [{ c: [0, 3.0, 0], s: [2.0, 1.6, 2.0], uv: LEAF }, { c: [0.1, 3.75, 0], s: [1.2, 0.5, 1.2], uv: LEAF }] },
        ],
      },
    },
    {
      name: 'birch_b',
      mesh: {
        name: 'birch_b',
        parts: [
          { material: 0, boxes: trunk(2.2) },
          { material: 1, boxes: [{ c: [0.2, 2.7, 0.1], s: [1.6, 1.4, 2.2], uv: LEAF }, { c: [-0.2, 3.6, -0.1], s: [1.4, 0.8, 1.4], uv: LEAF }] },
        ],
      },
    },
    {
      // 石冢：三层越垒越小的石头，宽 3.4 米、高 1.9 米。
      name: 'cairn_a',
      mesh: {
        name: 'cairn_a',
        parts: [{ material: 0, boxes: [{ c: [0, 0.4, 0], s: [3.4, 0.8, 3.0], uv: ROCK }, { c: [0.1, 1.1, 0], s: [2.2, 0.6, 2.0], uv: ROCK }, { c: [0, 1.65, 0.1], s: [1.2, 0.5, 1.0], uv: ROCK }] }],
      },
    },
    {
      // 立石：3 米高的一根（规则表里关着，不会用到）。
      name: 'menhir_a',
      mesh: { name: 'menhir_a', parts: [{ material: 0, boxes: [{ c: [0, 1.5, 0], s: [1.0, 3, 0.8], uv: ROCK }] }] },
    },
  ]);
  return {
    scene: 'env_probe_plains',
    images: [
      { name: 'env_probe_plains_basecolor', png: baseColor([226, 220, 204], [70, 62, 54], [176, 150, 118], [150, 126, 98], [196, 172, 132]) },
      { name: 'env_probe_plains_normal', png: normalMap() },
      { name: 'env_probe_plains_leaf', png: cutout([206, 150, 46], [226, 178, 70]) },
    ],
    materials: [solid('plains', 0, 1), masked('plains_leaf', 2)],
    nodes,
    roots: nodes.map((_, i) => i),
  };
}

function ruinsKit() {
  const pine = (name, height, spread) => ({
    name,
    mesh: {
      name,
      parts: [
        { material: 0, boxes: trunk(height - 0.9) },
        {
          material: 1,
          boxes: [
            { c: [0, height * 0.42, 0], s: [spread, 0.9, spread], uv: LEAF },
            { c: [0, height * 0.64, 0], s: [spread * 0.7, 0.8, spread * 0.7], uv: LEAF },
            { c: [0, height - 0.4, 0], s: [spread * 0.4, 0.8, spread * 0.4], uv: LEAF },
          ],
        },
      ],
    },
  });
  const stone = (name, boxes) => ({ name, mesh: { name, parts: [{ material: 0, boxes: boxes.map(([c, s]) => ({ c, s, uv: ROCK })) }] } });
  const nodes = inRow([
    // 断墙：沿 X 长 4 米、厚 0.6 米，从 3.2 米一段段塌到 1 米。
    stone('wall_straight_a', [[[-1.5, 1.6, 0], [1, 3.2, 0.6]], [[-0.5, 1.3, 0], [1, 2.6, 0.6]], [[0.5, 0.9, 0], [1, 1.8, 0.6]], [[1.5, 0.5, 0], [1, 1.0, 0.6]]]),
    // 转角：拐点在 (0.8, -0.8)，一条臂朝 -X、一条臂朝 +Z，各 1.6 米。
    stone('wall_corner_a', [[[0, 1.4, -0.55], [1.6, 2.8, 0.5]], [[0.55, 1.1, 0.25], [0.5, 2.2, 1.1]]]),
    // 塌掉的塔基：四面高低不一的墙围成 3.5 米见方的一圈（四角离中心 2.5 米），最高 3 米。
    stone('tower_base_a', [[[0, 1.5, 1.5], [3.5, 3, 0.5]], [[0, 1.0, -1.5], [3.5, 2, 0.5]], [[1.5, 1.25, 0], [0.5, 2.5, 2.5]], [[-1.5, 0.75, 0], [0.5, 1.5, 2.5]]]),
    // 整柱：5.5 米高（超过废墟部件的限高 4.72 米）。
    stone('pillar_whole_a', [[[0, 0.15, 0], [1, 0.3, 1]], [[0, 2.9, 0], [0.7, 5.2, 0.7]]]),
    stone('pillar_broken_a', [[[0, 0.15, 0], [1, 0.3, 1]], [[0, 0.95, 0], [0.7, 1.3, 0.7]]]),
    {
      // 旗杆 + 横杆（ruins）和一面破旗（ruins_cloth）。
      name: 'banner_a',
      mesh: {
        name: 'banner_a',
        parts: [
          { material: 0, boxes: [{ c: [0, 2.1, 0], s: [0.14, 4.2, 0.14], uv: BARK }, { c: [0.35, 3.9, 0], s: [0.8, 0.08, 0.08], uv: BARK }] },
          { material: 2, boxes: [{ c: [0.4, 3.1, 0], s: [0.6, 1.5, 0.04], uv: LEAF }] },
        ],
      },
    },
    // 火盆：顶点整体偏了 (5, 0, 2)。
    stone('brazier_a', [[[5, 0.4, 2], [0.5, 0.8, 0.5]], [[5, 0.9, 2], [0.9, 0.2, 0.9]]]),
    pine('frostpine_a', 4.5, 2.6),
    pine('frostpine_b', 4.5, 2.2),
    stone('rubble_a', [[[0, 0.3, 0], [3.6, 0.6, 3.2]], [[0.4, 0.85, -0.2], [1.8, 0.5, 1.6]]]),
    stone('rubble_b', [[[0, 0.25, 0], [3.0, 0.5, 3.4]], [[-0.3, 0.65, 0.4], [1.4, 0.3, 1.5]]]),
  ]);
  return {
    scene: 'env_probe_ruins',
    images: [
      { name: 'env_probe_ruins_basecolor', png: baseColor([96, 72, 50], [70, 52, 36], [198, 190, 172], [170, 162, 146], [134, 148, 128]) },
      { name: 'env_probe_ruins_normal', png: normalMap() },
      { name: 'env_probe_ruins_leaf', png: cutout([72, 104, 122], [96, 130, 146]) },
      { name: 'env_probe_ruins_cloth', png: cutout([150, 40, 44], [176, 58, 56]) },
    ],
    materials: [solid('ruins', 0, 1), masked('ruins_leaf', 2), masked('ruins_cloth', 3)],
    nodes,
    roots: nodes.map((_, i) => i),
  };
}

function throneKit() {
  const part = (material, boxes, uv = ROCK) => ({ material, boxes: boxes.map(([c, s]) => ({ c, s, uv })) });
  const nodes = inRow([
    {
      // 断拱的一段：两根 7 米高的拱墩架一道 2 米厚的横梁，总高 9 米、宽 8.6 米。脸朝 +Z（拱的宽度沿 X）。
      name: 'arch_ring_segment',
      mesh: { name: 'arch_ring_segment', parts: [part(0, [[[-3.4, 3.5, 0], [1.8, 7, 1.8]], [[3.4, 3.5, 0], [1.8, 7, 1.8]], [[0, 8, 0], [8.6, 2, 1.6]]])] },
    },
    {
      // 王座：三级台基 + 座 + 高靠背，总高 6 米；脸朝 +Z（靠背在 -Z 一侧）。靠背朝前的一面嵌一颗发光的宝石。
      name: 'throne',
      mesh: {
        name: 'throne',
        parts: [
          part(0, [[[0, 0.25, 0], [11, 0.5, 4.6]], [[0, 0.75, -0.4], [8.6, 0.5, 3.6]], [[0, 1.25, -0.8], [6.4, 0.5, 2.6]], [[0, 2.0, -0.9], [3.0, 1.0, 1.6]], [[0, 3.75, -1.8], [3.6, 4.5, 0.9]]]),
          part(1, [[[0, 4.3, -1.3], [0.5, 0.7, 0.12]]], BARK),
        ],
      },
    },
    {
      // 宝藏堆：四角离中心 2.5 米（直径 5 米），高 1.2 米。
      name: 'hoard',
      mesh: { name: 'hoard', parts: [part(0, [[[0, 0.3, 0], [3.5, 0.6, 3.5]], [[0.2, 0.8, -0.1], [2, 0.5, 2]], [[0, 1.1, 0.1], [0.9, 0.2, 0.9]]], BARK)] },
    },
    {
      // 方尖碑：5 米高，腰上一圈发光的符文带。
      name: 'obelisk',
      mesh: { name: 'obelisk', parts: [part(0, [[[0, 2.5, 0], [1.2, 5, 1.2]]]), part(1, [[[0, 2.4, 0], [1.26, 0.2, 1.26]]], BARK)] },
    },
    {
      // 焦裂的地面：直径 20 米的一片贴地的裂纹（规则表里关着，不会用到）。
      name: 'floor_cracks',
      mesh: { name: 'floor_cracks', parts: [part(1, [[[0, 0.01, 0], [20, 0.02, 0.3]], [[0, 0.01, 0], [0.3, 0.02, 20]]], BARK)] },
    },
  ]);
  return {
    scene: 'env_probe_throne',
    images: [
      { name: 'env_probe_throne_basecolor', png: baseColor([186, 150, 70], [140, 108, 48], [86, 84, 92], [66, 64, 72], [120, 70, 46]) },
      { name: 'env_probe_throne_normal', png: normalMap() },
    ],
    // throne_glow：和主材质用同一张底色贴图，另外带自发光（橙色）。
    materials: [solid('throne', 0, 1), { ...solid('throne_glow', 0, 1), emissiveFactor: [1, 0.45, 0.1] }],
    nodes,
    roots: nodes.map((_, i) => i),
  };
}

/** 现在做了哪几个试验套件（名字 → 相对 assets/models/ 的文件）。 */
export const ENV_PROBE_FILES = {
  forest: '_test/env_probe_forest.glb',
  plains: '_test/env_probe_plains.glb',
  ruins: '_test/env_probe_ruins.glb',
  throne: '_test/env_probe_throne.glb',
};

const KITS = { forest: forestKit, plains: plainsKit, ruins: ruinsKit, throne: throneKit };

/** 一个试验套件的内容（交给 lib/glb-builder.mjs 的 buildStaticGlb）。 */
export function envProbeKit(kit, options = {}) {
  const build = Object.hasOwn(KITS, kit) ? KITS[kit] : undefined;
  if (build === undefined) throw new Error(`没有这个试验套件：${kit}`);
  return { generator: 'embercrown-env-probe-generator', ...build(options) };
}

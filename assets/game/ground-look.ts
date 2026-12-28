/**
 * 地表细节的全部可调数（纯数据，不引入引擎；着色器 assets/materials/ground.wgsl 里一个数都不写死，全从这里经材质参数送进去）。
 *
 * 细节分四层，每层一张代码生成的贴图（ground-detail-texture.ts）：
 *   grass 草（一绺绺倒伏的草叶、零星落叶和苔斑）· soil 土（土块、细颗粒、小石子）· stone 碎石（一块块带棱面的石头）· rock 岩面（石头的麻面、小坑、局部的裂纹）
 * 哪里用哪一层由地貌决定（RECIPES，经 ground-weights.ts 写进地面网格的顶点），着色器只管照权重混合。
 * 改这里的数不用重编着色器（数是运行时写进材质的），构建走缓存，一分钟左右。
 */

export const GROUND_LAYERS = ['grass', 'soil', 'stone', 'rock'] as const;
export type GroundLayer = (typeof GROUND_LAYERS)[number];

/** 一处地面的配方：四层各占几成（加起来是 1），再加“有多湿”（0～1，只影响反光和一点点压暗）。 */
export interface GroundRecipe {
  readonly grass: number;
  readonly soil: number;
  readonly stone: number;
  readonly rock: number;
  readonly wet: number;
}

const recipe = (grass: number, soil: number, stone: number, rock: number, wet = 0): GroundRecipe => ({ grass, soil, stone, rock, wet });

/**
 * 每种地貌的配方。名字和 world-ground.ts 的 Landforms 对应；盖的先后和各自的浓度也和那边的颜色一样（ground-weights.ts）。
 * 四个环带：古林是草地，原野是干草和裸土各半，废堡是碎石和硬土，王座是岩面。
 */
export const RECIPES = {
  forest: recipe(0.86, 0.14, 0, 0),
  plains: recipe(0.5, 0.5, 0, 0),
  ruins: recipe(0.06, 0.44, 0.5, 0),
  arena: recipe(0, 0, 0, 1),
  /** 焦土：烧硬的地面和灰。 */
  burnt: recipe(0, 0.42, 0, 0.58),
  /** 湿地：泥。 */
  wet: recipe(0.12, 0.88, 0, 0, 1),
  /** 河岸的湿草。 */
  lush: recipe(1, 0, 0, 0, 0.25),
  /** 碎石坡。 */
  scree: recipe(0, 0.12, 0.88, 0),
  /** 河滩卵石 / 湖滨沙。 */
  gravel: recipe(0, 0.2, 0.8, 0, 0.3),
  sand: recipe(0, 1, 0, 0, 0.2),
  /** 水底（盖在水面下，只在浅处透出来）。 */
  bed: recipe(0, 0.7, 0.3, 0, 1),
  /** 地图边上的断崖。 */
  cliff: recipe(0, 0, 0, 1),
} as const satisfies Record<string, GroundRecipe>;

/** 每层四个数的小表：下标同 GROUND_LAYERS。 */
type PerLayer = readonly [number, number, number, number];

export const GROUND_LOOK = {
  /** 贴图边长（像素）。四张 512 见方的线性 RGBA，搬给显卡 4 MiB，连逐级缩小的几层约 5.3 MiB。 */
  textureSize: 512,
  /** 总开关：0 = 完全是加细节以前的样子，1 = 下面的数原样生效。 */
  detail: 1,
  /** 每层一张贴图铺多少米。四个数互不成倍数，叠在一起看不出同一个周期。 */
  meters: [6.1, 5.3, 4.7, 7.3] as PerLayer,
  /** 每层的贴图转多少度再铺（草不转：草叶的走向是画在贴图里的）。 */
  turnDegrees: [0, 37, 71, 19] as PerLayer,
  /** 起伏有多陡（坡度的均方根；0.1 ≈ 6 度）。太阳只有 35 度高，坡度 0.15 就让受光差两成，所以都压得很低。 */
  bump: [0.2, 0.17, 0.23, 0.19] as PerLayer,
  /** 单个像素的坡度最多到多少：再陡整面背光，会出黑点。 */
  maxSlope: 0.45,
  /** 凸处亮、凹处暗：高度每偏离平均 1（贴图里是 ±0.5）颜色差几成。 */
  shade: [0.4, 0.32, 0.44, 0.4] as PerLayer,
  /** 第二张“色调”通道（草：落叶亮、苔斑暗；土：小石子亮；碎石：石面亮、石缝暗；岩面：裂纹和灰斑暗）每偏离 1 颜色差几成。 */
  tone: [0.26, 0.2, 0.32, 0.36] as PerLayer,
  /** 每层的粗糙度（1 = 完全不反光）。草不反光，石头略亮。 */
  roughness: [0.97, 0.94, 0.9, 0.9] as PerLayer,
  /** “色调”通道每偏离 1，粗糙度差多少（负数 = 亮的地方更光滑，比如石面比石缝光）。 */
  gloss: [0.03, -0.06, -0.1, -0.08] as PerLayer,
  /** 湿的地方：粗糙度降到多少（不能太低：轮廓光离视线只有 30 度，再光会整片泛冷光）、颜色压暗几成、只有低处才湿（高度低于多少开始、低于多少湿透）。 */
  wet: { roughness: 0.7, darken: 0.07, from: 0.62, full: 0.34 },
  /** 凹处少接一点天光（只压间接光）。 */
  occlusion: 0.5,
  /** 每层整体补亮多少（倍数 − 1，可以是负的）：起伏让受光面平均暗一点、粗糙度变了反光也跟着变，在这里校回来，四环地面的平均亮度才不变。数是量出来的（tools/readability.mjs）。 */
  lift: [0.03, 0, 0, 0] as PerLayer,
  /** 手绘笔触（原来就有的那张明暗图）在有细节的地方留几成：1 = 原样；小于 1 是把它往平均值收，免得两层明暗叠得太脏。 */
  paintKeep: 0.9,
  /** 离镜头多少米开始淡出、多少米以外完全不算细节（远景只剩大色块，也省掉采样）。最远的镜头是 48 米。 */
  fade: { from: 70, to: 130 },
  /** 坡有多陡就不画细节（法线朝上的分量：低于 flatFrom 完全不画，高于 flatFull 画足）。陡崖上从正上方投下来的图案会被拉长。 */
  steep: { flatFrom: 0.55, flatFull: 0.82 },
  /** 大尺度的深浅变化（借手绘笔触图放大了当噪声）：一格多少米、草地里秃斑最多占几成、细节强弱随它浮动几成。 */
  macro: { meters: 53, turnDegrees: 53, bald: 0.55, vary: 0.3 },
  /** 网格上没带权重的东西（现在只有王庭的石板地）当成什么：岩面。 */
  bare: [0, 0, 0, 1] as PerLayer,
} as const;

export type GroundLook = typeof GROUND_LOOK;

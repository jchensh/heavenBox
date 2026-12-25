/**
 * 环境套件的“规则表”（纯数据 + 几个查表函数）：地图上的哪种障碍 / 摆设，用哪个套件里的哪个节点来画、怎么对齐。
 *
 * 套件 = docs/asset-list.md 第 3.5 节那五个 glb（env.forest_kit / plains_kit / ruins_kit / throne_landmark / cliff_kit），
 * 每个文件里一个顶层节点 = 一种摆设。套件到货并入库后，这里登记过的摆设自动从“代码拼的占位”换成美术模型；
 * 没文件、加载失败、文件里缺某个节点、某个节点尺寸不合用时，只有那一部分继续用占位（粒度到每种摆设）。
 *
 * 这个文件要能被 Node 直接读（入库工具 tools/models-sync.mjs → model-slots.ts → 这里，用来报“缺摆设节点”），所以：
 *  - 不引入引擎，也不引入会引入引擎的文件（terrain-mesh.ts 等）；
 *  - 只用“擦掉类型就是合法 JS”的写法：不用 enum、不用构造函数参数属性、不用 namespace；要引类型一律 import type、路径带 .ts 后缀。
 *
 * 现在生效的：树和石头（env-plan-obstacles.ts）、废墟配方（env-plan-ruins.ts）、龙眠王座地标（env-plan-landmark.ts）、外环的灌木和蘑菇（env-plan-decor.ts）。
 * 断崖（env.cliff_kit）整个推迟：地形的断崖是斜坡，竖直的崖壁模型会埋进地形里，要等断崖套件定稿时连同地形一起设计。
 */

/** 五个环境套件的槽位（和 model-slots.ts 的 MODEL_SLOT_IDS 里那五个 env.* 一致，测试守着）。 */
export const ENV_SLOTS = ['env.forest_kit', 'env.plains_kit', 'env.ruins_kit', 'env.throne_landmark', 'env.cliff_kit'] as const;
export type EnvSlotId = (typeof ENV_SLOTS)[number];

/** 摆设的限高（米）：镜头是固定的高处俯视，高 h 的东西会挡住它北边约 0.65 × h 米的地面（和 scenery.ts 的占位模型同一条规矩）。 */
export const PROP_MAX_HEIGHT = 5;
/** 不挡路的小件的限高（米）：它们没有碰撞，必须矮到一眼看得出“能趟过去”（和 ground-decor.ts 的占位装饰同一条规矩）。 */
export const DECOR_MAX_HEIGHT = 1;
/** 地标（龙眠王座）构件的限高（米）：全场只有一处、在首领场地以外，是唯一允许高过 5 米的东西（和 landmark-layout.ts 的 THRONE_MAX_HEIGHT 是同一个数，测试守着）。 */
export const LANDMARK_MAX_HEIGHT = 10;
/** 废墟地基（程序画的那一圈旧石板台）顶面离地多高（米）。废墟的部件都立在这个面上，所以部件的限高是 PROP_MAX_HEIGHT 减它。 */
export const RUIN_FLOOR = 0.28;
/** 半径小于这个数的废墟是“小废墟”（一根断柱 + 一块方料），不套配方、整个由程序画。规则层现在生成的废墟半径是 3～5 米，都比它大。 */
export const RUIN_SMALL_RADIUS = 1.6;
/** 废墟部件是按多大的废墟建的模（米，docs/asset-list.md 3.5：“废墟约 4 米”）：摆到半径 r 的废墟上时整体乘 r ÷ 这个数。 */
export const RUIN_SPEC_RADIUS = 4;

/**
 * 环境套件这条线最多新增多少个带网格的实体。现在的后端是“一种摆设（一个节点）一个实体”，所以它也是规则表里节点种数的上限。
 * 账（env-rules.test.ts 守着）：接环境套件之前的最坏情况 782 个 + 这个上限 + 后面还要到货的靴子乙丙套 16 个、散件 12 个，合计不能超过 900。
 * 以后要是换后端（比如把实例数大的节点按象限拆成 4 个实体），先按新的实体数改这个数，再看那条等式还成不成立——不要去调大 900。
 */
export const ENV_ENTITY_CAP = 44;
/**
 * 接环境套件之前，带网格的实体的最坏情况：开局的数，把怪物模型换成“六种怪的模型池全满”（666 − 此刻摆着的 2 只 + 105）。
 * 2026-12-22 以前是 757：四种新怪到货后按实测把兽人 / 龙裔 / 禁卫的模型上限从 12 / 8 / 8 提到 20 / 10 / 10（原因写在 manifest.ts），多 12 个。
 * hero-session.test.ts 实测并用等式钉着这个数：开局算出来正好是它，AI 打完一整局逐次采样的峰值也正好是它
 *（对局中多出来的实体全是镜头附近新摆出来的怪物模型，已经含在“模型池全满”里）。战士 / 怪物模型的实体数一变那里就红。
 *
 * “之前”说的是不算环境套件：2026-12-22 正式套件入库以后，hero-session.test.ts 量这个数时用的是一份明确拿掉了正式环境套件的索引。
 * 四个套件都接着的真实现状由 all-kits-session.test.ts 钉着（只接古林的那本账在 forest-session.test.ts），和这里是同一本账：
 *   现在的最坏 = 这个数 + 四个套件用上的节点种数（实例实体，算在上面那个 44 的上限里）− 不用再建的占位（占位块里的东西全让给模型时那一块不建；
 *   地标的立体构件全让给模型时少 2 个）。
 * 所以套件接上以后这个常量不用改；那条等式（这个数 + 上限 44 + 后面还要到货的 28 ≤ 900）也照旧成立。
 *
 * 2026-12-23 换上世界地形后是 772（原来 769）：多了 3 个固定的实体——桥、浅滩和岩坎拼成的 1 张网格，焦土上的裂纹 1 张，水面 1 张。
 * 2026-12-24 王座山顶的光影又多 2 个（火星、裂纹光晕），是 774。
 * 2026-12-25 战士第 4 版把盾从队伍布里拆成单独的节点：每人 6 个变 7 个，8 个人多 8 个，是 782。有职业的人不带盾、多一件标志件，同样是 7 个。
 * 有职业的那一局另外还有预警、脚下圈和技能特效的池子 24 个，合起来那本账在 class-dress-session.test.ts。
 */
export const ENTITIES_WORST_BEFORE_ENV = 782;
/**
 * 环境套件之后还要到货的模型会再占的实体：靴子的乙、丙套 16 个 + 地上的散件 12 个。
 * 2026-12-25 以前这里是 76：乙、丙套按四个部位留了 64 个。现在真实对局里人人有职业，武器、头盔、铠甲穿的是自己职业的那一套，
 * 乙丙套的这三个部位做了也没人穿（会整个收起来，不占实体），只有四个职业共用的靴子还用得上。
 */
export const ENTITIES_RESERVED_AFTER_ENV = 28;

/** 一种摆设 = 套件里一个顶层节点 = 运行时至多一个实体（它的每一处摆放是这个实体的一个“实例”）。 */
export interface EnvNodeDef {
  readonly slot: EnvSlotId;
  /** glb 里的节点名。 */
  readonly node: string;
  /**
   * 1 倍大小时的占地半径（米），用来和规则层的碰撞圆对齐。
   *  - 'bounds'：按模型自己量——先把模型的包围盒水平中心挪到摆放点（原点没放正也不要紧），再取离中心最远的水平距离。石头、碎石堆这类“整个都是实心”的用它；
   *  - 数字：手填。树必须手填“树干连板根”的半径——树冠比碰撞圆大得多，量整棵树的话树会被缩成小树苗。
   *    手填的节点不做回正（树干不在包围盒正中），所以它的原点必须在树干底部的中心（离得太远、或者干脆在包围盒水平范围之外的，判为不可用，见 env-fit.ts）。
   */
  readonly footprint: number | 'bounds';
  /** 落地以后再往地下埋多少米（石头半埋在土里；斜坡上也不容易露出悬空的底）。默认 0。 */
  readonly sink?: number;
  /** 逐件的大小修正（某一件做大 / 做小了时用；整个文件都不对的话改清单里槽位的 scale）。默认 1。 */
  readonly baseScale?: number;
  /** 逐件多转多少度（绕竖轴）。默认 0。 */
  readonly yawDeg?: number;
  /** 这种摆设的限高（米）。默认 PROP_MAX_HEIGHT。 */
  readonly maxHeight?: number;
  /** 投不投影子。影子是按实体设的，所以写在节点上（清单里槽位的 castShadow 对环境套件不起作用）。 */
  readonly castShadow: boolean;
  /** 写 false = 规则留着但先不用（不建实体、不算“缺节点”）。默认 true。 */
  readonly enabled?: boolean;
}

/** 障碍（树 / 石头）换成模型的一条规则：哪个节点、只用于多大的障碍、缩放到碰撞圆的几成。 */
export interface ObstacleRule {
  readonly slot: EnvSlotId;
  readonly node: string;
  /** 只用于碰撞半径在这个范围里的障碍（不写 = 不限）。 */
  readonly rMin?: number;
  readonly rMax?: number;
  /** 目标占地 = fill × 碰撞半径（树 1.0：树干根部正好是碰撞圆；石头 0.95：不鼓出圆外）。 */
  readonly fill: number;
  /** 被限高压小以后，占地低于 minFill × 碰撞半径就不用模型、这一处退回占位（树 0.6、石头 0.8，和 world-look.test.ts 对占位模型的要求一样）。 */
  readonly minFill: number;
}

const TREE = { fill: 1, minFill: 0.6 } as const;
const ROCK = { fill: 0.95, minFill: 0.8 } as const;

/**
 * 全部摆设节点。占地半径按规格（docs/asset-list.md 3.5：树干连板根约 0.7 米）填。古林、原野、废堡、王座四个套件的第 1 版都到货了（2026-12-22），
 * 拿真实模型逐个量过：forest-kit.test.ts、plains-kit.test.ts、ruins-kit.test.ts、throne-kit.test.ts。悬崖套件（env.cliff_kit）还没有。
 * 古林的橡树：三棵橡树离地 0.6～1 米那一段的树干半径是 0.56 / 0.82 / 0.72 米，0.7 对得上；
 * 板根在地面上铺开 1.7～1.9 米，比 0.7 大得多（一米多的板根在碰撞圆外面，人可以踩上去——要不要让美术收窄 / 要不要放大碰撞圆，等制作人定）。
 * 石头埋 0.1 米：占位石头本来就是半埋的，斜坡上取的是占地圆周的最低点，再埋一点才不会在下坡一侧露缝。
 */
export const ENV_NODES: readonly EnvNodeDef[] = [
  // ── 苍翠古林（外环）。
  { slot: 'env.forest_kit', node: 'oak_a', footprint: 0.7, castShadow: true },
  { slot: 'env.forest_kit', node: 'oak_b', footprint: 0.7, castShadow: true },
  { slot: 'env.forest_kit', node: 'oak_c', footprint: 0.7, castShadow: true },
  { slot: 'env.forest_kit', node: 'mossrock_a', footprint: 'bounds', sink: 0.1, castShadow: true },
  { slot: 'env.forest_kit', node: 'mossrock_b', footprint: 'bounds', sink: 0.1, castShadow: true },
  // ── 荒风原野（中环）。
  { slot: 'env.plains_kit', node: 'birch_a', footprint: 0.7, castShadow: true },
  { slot: 'env.plains_kit', node: 'birch_b', footprint: 0.7, castShadow: true },
  { slot: 'env.plains_kit', node: 'cairn_a', footprint: 'bounds', sink: 0.1, castShadow: true },
  // 立石先不用：规格里它高 2.5～3.5 米、又细，按“放大到碰撞圆 + 5 米限高”算，半径 1.2～2.6 的石头障碍大多放不进（占地不到八成）。
  // 等美术定做法（带宽基座，或做成“立石 + 脚下一圈碎石”的组合）再打开；打开时把下面 ROCK_RULES 里它的 rMax 一起核一遍。
  { slot: 'env.plains_kit', node: 'menhir_a', footprint: 'bounds', sink: 0.1, castShadow: true, enabled: false },
  { slot: 'env.plains_kit', node: 'menhir_b', footprint: 'bounds', sink: 0.1, castShadow: true, enabled: false },
  // 古林的小件（不挡路、不投影子；影子太小只会在地上变成噪点，全图一千多处还要在三级阴影里各画一遍）。
  { slot: 'env.forest_kit', node: 'bush_a', footprint: 'bounds', sink: 0.03, maxHeight: DECOR_MAX_HEIGHT, castShadow: false },
  { slot: 'env.forest_kit', node: 'fern_a', footprint: 'bounds', sink: 0.03, maxHeight: DECOR_MAX_HEIGHT, castShadow: false },
  { slot: 'env.forest_kit', node: 'fern_b', footprint: 'bounds', sink: 0.03, maxHeight: DECOR_MAX_HEIGHT, castShadow: false },
  { slot: 'env.forest_kit', node: 'mushrooms_a', footprint: 'bounds', sink: 0.03, maxHeight: DECOR_MAX_HEIGHT, castShadow: false },
  // ── 残垣废堡（内环）。
  { slot: 'env.ruins_kit', node: 'frostpine_a', footprint: 0.7, castShadow: true },
  { slot: 'env.ruins_kit', node: 'frostpine_b', footprint: 0.7, castShadow: true },
  // 碎石堆有两个用处：顶替内环的石头（埋 0.1 米），和当废墟配方里的碎石（立在地基上，不埋，见 env-plan-ruins.ts）。
  { slot: 'env.ruins_kit', node: 'rubble_a', footprint: 'bounds', sink: 0.1, castShadow: true },
  { slot: 'env.ruins_kit', node: 'rubble_b', footprint: 'bounds', sink: 0.1, castShadow: true },
  // 废墟的部件（三个环带的废墟都用它们）：都按包围盒量、按包围盒水平中心摆到配方给的位置上。
  { slot: 'env.ruins_kit', node: 'wall_straight_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'wall_corner_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'arch_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'tower_base_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'pillar_whole_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'pillar_broken_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'banner_a', footprint: 'bounds', castShadow: true },
  { slot: 'env.ruins_kit', node: 'brazier_a', footprint: 'bounds', castShadow: true },
  // ── 龙眠王座（地标，全场一处）。埋 0.3 米：场地外的地面开始有一点起伏，埋一截才不会悬空（占位构件埋的是 0.6 米）。
  // 王座放大到 1.5 倍（高约 9 米，制作人 2026-12-24 定）：再大底座就要碰到宝藏堆、超过地标 10 米的限高。
  { slot: 'env.throne_landmark', node: 'throne', footprint: 'bounds', baseScale: 1.5, sink: 0.3, maxHeight: LANDMARK_MAX_HEIGHT, castShadow: true },
  { slot: 'env.throne_landmark', node: 'hoard', footprint: 'bounds', sink: 0.1, castShadow: true },
  { slot: 'env.throne_landmark', node: 'arch_ring_segment', footprint: 'bounds', sink: 0.3, maxHeight: LANDMARK_MAX_HEIGHT, castShadow: true },
  { slot: 'env.throne_landmark', node: 'obelisk', footprint: 'bounds', sink: 0.3, maxHeight: LANDMARK_MAX_HEIGHT, castShadow: true },
  // ── 先留着、默认关的（要用时把 enabled 去掉，并补上对应的规划器，见文件末尾）。
  // 沿小路摆的倒木 / 界碑 / 栅栏 / 车轮：两三米长、一米多高，看着像障碍却没有碰撞（人能穿过去，AI 也不会绕），要不要摆等制作人定。
  { slot: 'env.forest_kit', node: 'log_a', footprint: 'bounds', maxHeight: 1, castShadow: false, enabled: false },
  { slot: 'env.forest_kit', node: 'waystone_a', footprint: 'bounds', maxHeight: 1, castShadow: false, enabled: false },
  { slot: 'env.plains_kit', node: 'fence_a', footprint: 'bounds', maxHeight: 1, castShadow: false, enabled: false },
  { slot: 'env.plains_kit', node: 'cartwheel_a', footprint: 'bounds', maxHeight: 1, castShadow: false, enabled: false },
  // 高草：美术试验件是实心的毛团，先继续用程序画的枯草。
  { slot: 'env.plains_kit', node: 'tallgrass_a', footprint: 'bounds', sink: 0.03, maxHeight: 1, castShadow: false, enabled: false },
  { slot: 'env.plains_kit', node: 'tallgrass_b', footprint: 'bounds', sink: 0.03, maxHeight: 1, castShadow: false, enabled: false },
  // 王座的焦裂地面：裂纹继续由程序画（landmark.ts 的 buildGroundGlow）。
  { slot: 'env.throne_landmark', node: 'floor_cracks', footprint: 'bounds', maxHeight: 1, castShadow: false, enabled: false },
];

/**
 * 树 → 节点，下标 = 环带（terrain-mesh.ts 的 groundRing：0 外环古林、1 中环原野、2 内环废堡）。
 * 一个环带里有几个候选时，每棵树按自己的坐标固定选一个（见 env-plan-obstacles.ts）。
 */
export const TREE_RULES: readonly (readonly ObstacleRule[])[] = [
  [
    { slot: 'env.forest_kit', node: 'oak_a', ...TREE },
    { slot: 'env.forest_kit', node: 'oak_b', ...TREE },
    { slot: 'env.forest_kit', node: 'oak_c', ...TREE },
  ],
  [
    { slot: 'env.plains_kit', node: 'birch_a', ...TREE },
    { slot: 'env.plains_kit', node: 'birch_b', ...TREE },
  ],
  [
    { slot: 'env.ruins_kit', node: 'frostpine_a', ...TREE },
    { slot: 'env.ruins_kit', node: 'frostpine_b', ...TREE },
  ],
];

/** 石头 → 节点，下标 = 环带。中环首版只用石冢；立石的两条留着（节点现在是关的，打开节点它们才会进候选）。 */
export const ROCK_RULES: readonly (readonly ObstacleRule[])[] = [
  [
    { slot: 'env.forest_kit', node: 'mossrock_a', ...ROCK },
    { slot: 'env.forest_kit', node: 'mossrock_b', ...ROCK },
  ],
  [
    { slot: 'env.plains_kit', node: 'cairn_a', ...ROCK },
    { slot: 'env.plains_kit', node: 'menhir_a', rMax: 1.8, ...ROCK },
    { slot: 'env.plains_kit', node: 'menhir_b', rMax: 1.8, ...ROCK },
  ],
  [
    { slot: 'env.ruins_kit', node: 'rubble_a', ...ROCK },
    { slot: 'env.ruins_kit', node: 'rubble_b', ...ROCK },
  ],
];

// ── 废墟配方 ─────────────────────────────────────────────────────────────────────────────────────

/** 占位废墟（scenery.ts 的 addRuin）画的六个段落；地基圆台和铜绿屋面板一直由程序画，不在这里。顺序 = 接管表里位掩码的位序。 */
export const RUIN_SECTIONS = ['wall', 'corner', 'arch', 'pillar', 'rubble', 'banner'] as const;
export type RuinSection = (typeof RUIN_SECTIONS)[number];
/** 一个段落在接管表位掩码里的那一位（wall = 1、corner = 2、arch = 4、pillar = 8、rubble = 16、banner = 32）。 */
export function ruinSectionBit(section: RuinSection): number {
  return 1 << RUIN_SECTIONS.indexOf(section);
}
/** 六个段落全部被接管时的位掩码。 */
export const RUIN_ALL_SECTIONS = (1 << RUIN_SECTIONS.length) - 1;

/**
 * 废墟配方里的一个部件。
 * 坐标系和占位废墟一样：废墟自己的 +X / +Z（整处废墟再按自己的随机数转一个角度）；一半的废墟左右镜像（高的一头换到另一边）。
 */
export interface RuinPart {
  readonly node: string;
  /** 部件（包围盒水平中心）相对圆心的位置，占碰撞半径的比例；镜像时 x 取反。 */
  readonly at: readonly [number, number];
  /** 绕竖轴转多少度；镜像时取反（左右对称的部件这样就够了）。 */
  readonly yawDeg: number;
  /** 镜像时再多转多少度：自己左右不对称的部件用（转角的两条臂朝 -X 和 +Z，镜像以后要朝 +X 和 +Z，等于再转 90°）。默认 0。 */
  readonly mirrorYawDeg?: number;
  /** 在“规格大小”（r ÷ RUIN_SPEC_RADIUS）之上再乘多少。默认 1。和 fill 二选一。 */
  readonly scale?: number;
  /** 写了就不按规格大小、改成按占地对齐：占地半径 = fill × 碰撞半径（碎石堆这种“做多大都行”的部件用）。 */
  readonly fill?: number;
  /**
   * 往地基里埋多少米。默认 0（正好立在地基顶面上）。ENV_NODES 里的 sink 对废墟部件不起作用：
   * 那是“埋进土里”的量，碎石堆顶替石头时要埋，立在平的地基上时不该埋。
   */
  readonly sink?: number;
  /** 必需的部件缺节点 / 放不进碰撞圆 / 太高时，它所在的这一组整组退回占位。 */
  readonly required?: boolean;
}
/** 一组部件顶替占位废墟的哪几个段落（这一组用不了时，只有这几个段落照旧由程序画）。 */
export interface RuinGroup {
  readonly replaces: readonly RuinSection[];
  readonly parts: readonly RuinPart[];
  /** 只用于碰撞半径不小于这个数的废墟（占位的破旗也是半径 2.4 以上才有）。 */
  readonly rMin?: number;
}
export interface RuinRecipe {
  readonly id: string;
  /** 被选中的权重。 */
  readonly weight: number;
  readonly rMin?: number;
  readonly rMax?: number;
  readonly groups: readonly RuinGroup[];
}

/** 部件被限高 / 碰撞圆压小时，最多压到“想要的大小”的几成；再小就不摆（必需的部件则整组退回占位）。 */
export const RUIN_PART_MIN_SHRINK = 0.6;

// 断柱、碎石、破旗三组，位置照占位废墟的。残垣式三组都用；塔基式只用破旗，另外两组照抄会和塔打架，见下面 TOWER_PILLARS。
const RUIN_PILLARS: RuinGroup = {
  replaces: ['pillar'],
  parts: [
    { node: 'pillar_broken_a', at: [-0.34, -0.02], yawDeg: 0, required: true },
    { node: 'pillar_whole_a', at: [0.3, 0.04], yawDeg: 0 },
  ],
};
/** 废墟里的碎石堆多大（占地半径 ÷ 碰撞半径）。制作人 2026-12-24 定；原来是 0.13 和 0.1，从高处看不清。 */
const RUBBLE_FILL = 0.2;
const RUIN_RUBBLE: RuinGroup = {
  replaces: ['rubble'],
  parts: [
    { node: 'rubble_a', at: [0.52, 0.2], yawDeg: 40, fill: RUBBLE_FILL },
    { node: 'rubble_b', at: [-0.2, -0.16], yawDeg: -70, fill: RUBBLE_FILL },
  ],
};
/**
 * 塔基式自己的断柱和碎石。共用上面那两组的话，柱子和一堆碎石正好落在圆塔的塔身里（塔的占地是一整个圆，不像断墙只占一条边）：
 * 2026-12-22 拿正式套件量过，断柱从塔墙里穿出来一截。这里把它们挪到塔的外面、碰撞圆里空着的那半边。
 */
const TOWER_PILLARS: RuinGroup = {
  replaces: ['pillar'],
  parts: [
    { node: 'pillar_broken_a', at: [0.16, 0.6], yawDeg: 0, required: true },
    { node: 'pillar_whole_a', at: [0.5, 0.46], yawDeg: 0 },
  ],
};
const TOWER_RUBBLE: RuinGroup = {
  replaces: ['rubble'],
  parts: [
    { node: 'rubble_a', at: [0.66, 0.16], yawDeg: 40, fill: RUBBLE_FILL },
    { node: 'rubble_b', at: [-0.44, 0.1], yawDeg: -70, fill: RUBBLE_FILL },
  ],
};
/**
 * 塔基埋进地基多少米：塔身底下有一圈平的裙边，和地基顶面正好在同一个高度上，两个面叠在一起会一闪一闪地互相抢（分不出谁在前面）。
 * 埋两三厘米，裙边就整个藏到地基下面去了。
 */
const TOWER_SINK = 0.025;
const RUIN_BANNER: RuinGroup = { replaces: ['banner'], rMin: 2.4, parts: [{ node: 'banner_a', at: [-0.62, -0.1], yawDeg: 0, required: true }] };

/**
 * 废墟配方（三个环带的废墟都用 env.ruins_kit）。每处废墟按自己的坐标固定选一种（先选、再看到没到货，和树石一样不重抽）。
 *  - 残垣式：一段断墙 + 转角 + 石拱，各顶各的段落；
 *  - 塔基式：一座塌掉的塔基顶掉“断墙 + 转角 + 石拱”三段，旁边一只火盆。
 * 部件的位置是按规格尺寸（断墙长 4、拱宽 4、塔基直径 5，都按半径 4 米的废墟建模）排的，保证整个部件在碰撞圆以内。
 * 正式套件第 1 版（2026-12-22）量过，尺寸和规格差不多，位置不用动，只有塔基式的断柱和碎石要挪（见 TOWER_PILLARS）。
 * 断墙高的一头挨着转角（镜像的废墟里也是），所以不镜像时转 180 度、镜像时不转（制作人 2026-12-24 定）。塔门朝哪边还没定，现在照原样。
 * 约定（docs/asset-list.md 3.5 要补的话）：断墙、拱门的“长 / 宽”沿节点自己的 X 轴；转角的两条臂从拐点朝 -X 和 +Z。
 */
export const RUIN_RECIPES: readonly RuinRecipe[] = [
  {
    id: 'remnant',
    weight: 2,
    groups: [
      { replaces: ['wall'], parts: [{ node: 'wall_straight_a', at: [-0.14, -0.44], yawDeg: 180, mirrorYawDeg: 180, required: true }] },
      { replaces: ['corner'], parts: [{ node: 'wall_corner_a', at: [0.5, -0.22], yawDeg: 0, mirrorYawDeg: 90, required: true }] },
      { replaces: ['arch'], parts: [{ node: 'arch_a', at: [0, 0.4], yawDeg: 0, required: true }] },
      RUIN_PILLARS,
      RUIN_RUBBLE,
      RUIN_BANNER,
    ],
  },
  {
    id: 'tower',
    weight: 1,
    groups: [
      {
        replaces: ['wall', 'corner', 'arch'],
        parts: [
          { node: 'tower_base_a', at: [0.1, -0.26], yawDeg: 0, sink: TOWER_SINK, required: true },
          { node: 'brazier_a', at: [-0.18, 0.42], yawDeg: 0 },
        ],
      },
      TOWER_PILLARS,
      TOWER_RUBBLE,
      RUIN_BANNER,
    ],
  },
];

// ── 地标 ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * 地标的一处摆放：节点、它顶替占位地标里的哪一类构件、摆几份。位置和朝向在 landmark-layout.ts（占位和模型共用同一套常量）。
 * 南半圈的构件会不会挡住首领场地，由 env-plan-landmark.ts 逐座核（先缩、还挡就那一座继续用占位矮墩）。
 */
export interface LandmarkPlacement {
  readonly node: string;
  readonly replaces: 'throne' | 'hoard' | 'arch' | 'obelisk';
  readonly count: number;
}
/** 地标构件被“不挡首领场地”压小时最多压到几成；再小就那一座不用模型。 */
export const LANDMARK_MIN_SHRINK = 0.55;
/** 地标摆放（env.throne_landmark）。宝藏堆按规格只摆一个（占位是左右两小堆，模型接管时两堆一起拿掉）。 */
export const LANDMARK_PLACEMENTS: readonly LandmarkPlacement[] = [
  { node: 'throne', replaces: 'throne', count: 1 },
  { node: 'hoard', replaces: 'hoard', count: 1 },
  { node: 'arch_ring_segment', replaces: 'arch', count: 6 },
  { node: 'obelisk', replaces: 'obelisk', count: 4 },
];

// ── 小件 ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * 不挡路的小件：节点顶替 ground-decor.ts 里哪个环带的哪一类装饰。
 *  - bush / mushrooms / tuft：顶替那个环带里的占位灌木 / 蘑菇 / 草丛，一处换一处；同一类有几个候选时每一处按自己的坐标固定选一个；
 *  - path-side：新增的“沿小路稀疏摆”，没有对应的占位。现在只是把规则留在这里——摆放还没实现（env-plan-decor.ts 里跳过），
 *    而且这几个节点都是关着的（见 ENV_NODES 里的说明）；要用时两处一起做。
 */
export interface DecorRule {
  readonly slot: EnvSlotId;
  readonly node: string;
  readonly replaces: 'bush' | 'mushrooms' | 'tuft' | 'path-side';
  /** 哪个环带（groundRing：0 外环、1 中环、2 内环）。 */
  readonly ring: number;
  /** 占位装饰 1 倍大小时，模型的占地半径该是多少米（每一处再乘上那一处占位自己的大小）。 */
  readonly size: number;
}
/** 小件被 1 米限高压小时，占地低于“想要的”这么多成就不用模型、那一处继续用占位。 */
export const DECOR_MIN_FILL = 0.5;
/** 小件规则。 */
export const DECOR_RULES: readonly DecorRule[] = [
  // 外环灌木（约 700 处）→ 灌木 / 两种蕨；外环蘑菇（约 470 处）→ 蘑菇簇。
  { slot: 'env.forest_kit', node: 'bush_a', replaces: 'bush', ring: 0, size: 0.6 },
  { slot: 'env.forest_kit', node: 'fern_a', replaces: 'bush', ring: 0, size: 0.6 },
  { slot: 'env.forest_kit', node: 'fern_b', replaces: 'bush', ring: 0, size: 0.6 },
  // 蘑菇的 0.24 米就是模型自己的占地（制作人 2026-12-22 定：按美术原尺寸摆）；占位蘑菇是 0.42 米，照它摆的话模型会被放大到 1.4～2.1 倍。
  { slot: 'env.forest_kit', node: 'mushrooms_a', replaces: 'mushrooms', ring: 0, size: 0.24 },
  // 先留着、节点关着的：
  { slot: 'env.plains_kit', node: 'tallgrass_a', replaces: 'tuft', ring: 1, size: 0.35 },
  { slot: 'env.plains_kit', node: 'tallgrass_b', replaces: 'tuft', ring: 1, size: 0.35 },
  { slot: 'env.forest_kit', node: 'log_a', replaces: 'path-side', ring: 0, size: 1.2 },
  { slot: 'env.forest_kit', node: 'waystone_a', replaces: 'path-side', ring: 0, size: 0.4 },
  { slot: 'env.plains_kit', node: 'fence_a', replaces: 'path-side', ring: 1, size: 1.5 },
  { slot: 'env.plains_kit', node: 'cartwheel_a', replaces: 'path-side', ring: 1, size: 0.6 },
];

// ── 挡住人时淡化 ─────────────────────────────────────────────────────────────────────────────────

/**
 * 哪些节点挡住人的时候会变半透明（怎么变见 fade-cut.ts，材质见 fade-materials.ts）。一个套件一行。
 *  - 新套件到货不用写代码：节点在这里登记过，到货那一刻就会换上淡化材质；没登记的节点一直用套件自带的材质。
 *  - 每行恰好多 1 个材质（树干和树冠合用，它们本来就共用一套贴图）；一行里的节点必须用同一套贴图，不然这个套件不换（控制台有一行 [fade]）。
 *  - 只登记“高过人、人又走得到它背后”的东西。石头和残垣实测挡不住人，登记了也只是白算。
 *  - 废墟的塔基会挡人（2026-12-22 拿 3 张地图的 30 座塔算过：站在背后最坏的位置上，四成的塔挡掉半个人以上），但没登记：石头塔变半透明好不好看，
 *    等制作人定。要加的话不多占材质（它和霜松用同一套贴图），但它不是树冠形，得先让一行里的节点能各配各的 shape。
 * shape = 判断“挡没挡住人”时把它当成什么形状：不写 = 树冠（椭球），'box' = 方方正正的一大块（整个包围盒）。
 * metallic = 贴图里的金属度整体乘多少，不写 = 照套件自带材质的。桦树的贴图把树皮和叶子标成了两到四成金属（会发灰发亮），木头不该有金属，直接归零。
 */
export interface FadeRule {
  readonly slot: EnvSlotId;
  readonly nodes: readonly string[];
  readonly shape?: 'box';
  readonly metallic?: number;
}
export const FADE_RULES: readonly FadeRule[] = [
  { slot: 'env.forest_kit', nodes: ['oak_a', 'oak_b', 'oak_c'] },
  { slot: 'env.plains_kit', nodes: ['birch_a', 'birch_b'], metallic: 0 },
  { slot: 'env.ruins_kit', nodes: ['frostpine_a', 'frostpine_b'] },
  // 王座外圈的残拱有 9 米高，身后 7 米内的人都会被挡住。
  { slot: 'env.throne_landmark', nodes: ['arch_ring_segment'], shape: 'box' },
];

/** 查一个套件的淡化规则；没有返回 null。 */
export function fadeRule(slot: EnvSlotId): FadeRule | null {
  return FADE_RULES.find((rule) => rule.slot === slot) ?? null;
}

/** 这个节点挡住人时会不会淡化。 */
export function isFadeNode(slot: EnvSlotId, node: string): boolean {
  return fadeRule(slot)?.nodes.includes(node) === true;
}

const NODE_INDEX = new Map<string, EnvNodeDef>(ENV_NODES.map((def) => [`${def.slot}|${def.node}`, def]));

/** 查一个节点的登记；没登记返回 null。 */
export function envNodeDef(slot: EnvSlotId, node: string): EnvNodeDef | null {
  return NODE_INDEX.get(`${slot}|${node}`) ?? null;
}

/** 这个节点现在用不用（登记了并且没有写 enabled: false）。 */
export function envNodeEnabled(slot: EnvSlotId, node: string): boolean {
  const def = envNodeDef(slot, node);
  return def !== null && def.enabled !== false;
}

/** 是不是环境套件的槽位。 */
export function isEnvSlot(id: string): id is EnvSlotId {
  return (ENV_SLOTS as readonly string[]).includes(id);
}

/**
 * 现在的规则会用到这个套件里的哪些节点（去重，按规则表的先后）。关着的节点不算。
 * 入库工具拿它和文件里实际有的节点对照，列出“缺摆设节点 xxx”；总管拿它决定要从文件里取哪些节点。
 */
export function envRuleNodes(slot: EnvSlotId): string[] {
  const out: string[] = [];
  const add = (ruleSlot: EnvSlotId, node: string) => {
    if (ruleSlot === slot && envNodeEnabled(ruleSlot, node) && !out.includes(node)) out.push(node);
  };
  for (const table of [TREE_RULES, ROCK_RULES]) for (const ring of table) for (const rule of ring) add(rule.slot, rule.node);
  for (const recipe of RUIN_RECIPES) for (const group of recipe.groups) for (const part of group.parts) add('env.ruins_kit', part.node);
  for (const placement of LANDMARK_PLACEMENTS) add('env.throne_landmark', placement.node);
  for (const rule of DECOR_RULES) add(rule.slot, rule.node);
  return out;
}

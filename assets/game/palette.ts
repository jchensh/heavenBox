/**
 * 第 5 轮美术方向（西方史诗奇幻 / 手绘写实）的全套颜色，画面层唯一的颜色来源。
 * 都是 sRGB 十六进制字符串；要线性值时用 mesh-kit.ts 的 hex()。说明和用法见 docs/art-direction.md，名字对照见 docs/theme-bible.md。
 * 这里不引入引擎，也不放品质色：8 档品质色是规则层的契约（sim/config.ts 的 RARITY_COLORS），不在这里改。
 * 界面的颜色不在这里，写在 assets/ui/hud.ui.css。有些键名是旧题材留下的，含义写在各自的注释里。
 *
 * 选色规则（保证看得清）：
 *  - 地面：大地色，饱和度 ≤ 45%、明度 ≤ 55%，而且不发光；发光的东西（品质光柱、风暴墙、符文、龙焰、特效）才允许超过白。
 *  - 角色和怪物比脚下的地面亮一档、饱和一档；每一环的怪物用这一环地面的对比色
 *    （绿林里是枯木色带红花、金色原野上是冷灰蓝、灰石废堡里是灰橄榄带暗红战纹、
 *     王座外围的两圈是橙红的龙裔和黑钢镶金的禁卫、焦岩王座上是暗牛血红配旧骨色）。
 *  - 没有糖果色：最艳的颜色留给宝石色的队伍布料、品质光和魔法。
 *  - 暗部 / 阴影统一用 INK（偏暖的深褐黑），不用纯黑。
 */

/** 暗部、眼睛、软阴影、界面描边：偏暖的深褐黑。 */
export const INK = '#1a1612';
/** 高光 / 眼白 / 牙 / 界面正文：羊皮纸白。 */
export const CREAM = '#f2e6c9';

/** 地面，按环带分（下标 0 外环古林、1 中环原野、2 内环废堡、3 中心王座）。base 是主色，light / dark 是斑块，accent 是点缀（野花、枯草、石缝里的苔、余烬裂纹）。 */
export const GROUND = [
  { name: '外环·苍翠古林', base: '#446234', light: '#5f7d42', dark: '#30492d', accent: '#c9b458' },
  { name: '中环·荒风原野', base: '#8f8446', light: '#aa9a55', dark: '#6f6a3a', accent: '#b5562e' },
  { name: '内环·残垣废堡', base: '#6b6a62', light: '#85837a', dark: '#4f5049', accent: '#5f7d4a' },
  { name: '中心·龙眠王座', base: '#5a4f48', light: '#70635a', dark: '#3d3531', accent: '#ff7a2e' },
] as const;
/**
 * 地面的第二组色斑（下标同 GROUND 的前三环）：和这一环的主色不同色相的两种点缀色（古林的蕨黄绿 / 深苔青，
 * 原野的干草黄 / 裸土褐，废堡的暖砂岩 / 潮湿冷石），让大片地面不是“一个颜色的深浅”。饱和度仍低于角色和掉落物。
 */
export const GROUND_ALT = [
  ['#6c8040', '#33503f'],
  ['#b59a52', '#7a5a3a'],
  ['#7d7468', '#56605a'],
] as const;
/**
 * 世界地形上的地貌（2026-12-23，world-ground.ts 用）：盖在四环主色上面的几种地。每种给“主 / 亮 / 暗”三色，规矩同上：低饱和、不发光。
 * scorched 焦土（被龙焰烧过，暖的炭褐）· wetland 湿地（发黑的泥炭绿）· scree 碎石坡（冷暖之间的风化岩）· meadow 河岸的湿草 · gravel 河滩的卵石 · sand 湖滨的沙 · bed 水底
 */
export const LANDFORM = {
  scorched: ['#40332c', '#55443a', '#241c19'],
  wetland: ['#3f4a30', '#566138', '#2a3126'],
  scree: ['#77706a', '#928a80', '#575049'],
  meadow: ['#4c7038', '#6a8c48', '#355230'],
  gravel: ['#82796a', '#9c927f', '#645c50'],
  sand: ['#a39270', '#b9a985', '#857555'],
  bed: ['#5b5f4a', '#6f705a', '#26342f'],
} as const;
/** 水：浅处、深处、岸边和急流的白沫。 */
export const WATER = { shallow: '#5b9a8c', deep: '#1d5563', foam: '#dfe8e0' } as const;
/** 踩出来的小路（下标同上）：古林里是落叶土路，原野上是踩实的车辙，废堡里是磨亮的旧石板。 */
export const PATH = ['#8a7350', '#7d6a45', '#8d8a80'] as const;

/** 地图外沿的断崖和崖下的雾海：崖顶是风化的暖灰岩，往下是冷褐的崖壁，再沉进蓝黑的深谷；cloud 是崖下的雾（冷灰白，不是卡通白云）。 */
export const CLIFF = { top: '#8a7a62', side: '#5c5148', deep: '#2b2f3a', cloud: '#cfd8de' } as const;

/** 场景摆设。每样给“暗 / 主 / 亮”三个色，网格里按高度从暗渐变到亮。 */
export const PROPS = {
  trunk: ['#3b2a1e', '#5a4130', '#7a5c44'],
  /** 外环：古橡树的深绿树冠。 */
  leafGreen: ['#2a4f2c', '#3f6f38', '#6f9a4a'],
  /** 中环：原野上金褐色的桦树 / 枯叶。 */
  leafAutumn: ['#8a4a1f', '#b8732a', '#d9a13f'],
  /** 内环：废堡里蓝灰色的霜松（冷色，和外环的绿、中环的金褐分开；键名是旧题材留下的）。 */
  leafSpirit: ['#2c3a42', '#465c68', '#7a92a4'],
  rock: ['#4d5157', '#6f747a', '#9a9ea3'],
  rockWarm: ['#6e5a45', '#917859', '#b89c78'],
  /** 废墟 / 王座建筑：风化石灰岩 + 褪色的绯红旗帜 + 氧化铜绿的屋顶 + 旧金（键名是旧题材留下的）。 */
  marble: ['#8f8777', '#b5ac98', '#d8cfb8'],
  pillarRed: ['#5e1f1c', '#84302a', '#a8483a'],
  roofTeal: ['#27434a', '#3a626b', '#5f8a8f'],
  gold: ['#8a6a22', '#c49a3a', '#e8cf7a'],
  /** 铜绿（王座和古龙身上的青铜饰件；键名是旧题材留下的）。 */
  jade: ['#3f6f6a', '#5f9a90', '#a8d6c8'],
  grassTuft: ['#3a5f30', '#5c8440', '#8fae58'],
  flower: ['#b0452f', '#d9b84a', '#efe6cf'],
  /** 符文 / 魔法水晶的青蓝光（发光）。 */
  crystal: ['#2a7f8f', '#4fc3d9', '#c5f1f7'],
  /** 矮灌木（古林）、蘑菇的伞盖（暗红）和伞柄。 */
  bush: ['#2c4a2e', '#44683a', '#6f8f4c'],
  mushroom: ['#7a3324', '#a8503a', '#e6d8b8'],
} as const;

/** 主角 / AI 身上不随装备变的部分（人类战士）。 */
export const HERO = {
  skin: ['#b07a56', '#d2a07a', '#ecc6a0'],
  hair: ['#2a1d16', '#46301f', '#6b4a30'],
  /** 没穿装备时的亚麻衬甲（“品质 -1”）。 */
  cloth: ['#5c4a38', '#7d684e', '#a08a68'],
  pants: ['#33302c', '#4a453e', '#68625a'],
  /** 没有武器时的木棍，也是武器握柄 / 盾牌木板的颜色。 */
  wood: ['#4a3424', '#6b4c33', '#8f6a48'],
  eye: INK,
  /** 脸颊只比皮肤略红（写实比例下不画卡通腮红）。 */
  cheek: '#c9836a',
} as const;

/**
 * 8 个战士的识别色（罩袍 + 披风 + 盔缨 + 盾面，宝石色的染布）：0 号是玩家自己（王室金），1～7 是 AI
 *（绯红、钴蓝、森绿、赭橙、紫罗兰、青碧、桑紫红）。都是不发光的实色，和会发光的品质色靠“亮不亮”区分。
 */
export const TEAM_COLORS = ['#d4a52a', '#a8322d', '#2f5fa8', '#3f7d3a', '#c46a28', '#6b3f96', '#2a8c86', '#a8507a'] as const;

/**
 * 六种怪物（下标 = 档位 - 1：五档普通怪 + 首领；首领永远是最后一个）：
 * body 是“暗 / 主 / 亮”，belly 是肚皮 / 胸口的浅色，accent 是点睛的对比色，glow 是发光部件。
 * 这里是占位造型的颜色（六种怪平时画的都是美术模型，占位只在模型不够用时才出来）。第 4、5 档：龙裔是全场唯一的橙红色，禁卫是全场唯一的“黑钢 + 金”。
 */
export const MONSTERS = [
  { name: '棘妖·枯枝', body: ['#6b4a2e', '#94683f', '#c49a63'], belly: '#d8c08a', accent: '#c2342f', glow: '#f2d06b' },
  { name: '荒牙狼·霜瞳', body: ['#2e3642', '#4a5565', '#7f8c9c'], belly: '#cfd3d6', accent: '#8fd3ff', glow: '#bfe6ff' },
  { name: '灰疤兽人·蛮兵', body: ['#353a2c', '#4f5642', '#6d735c'], belly: '#4a3628', accent: '#7a2a22', glow: '#c9772e' },
  { name: '烬鳞龙裔·矛卫', body: ['#7a2a14', '#b8481e', '#e07a34'], belly: '#d9b070', accent: '#3a2a22', glow: '#ffb347' },
  { name: '烬冠禁卫·黑钢', body: ['#191b22', '#2b2f3a', '#4a505e'], belly: '#5e1f1c', accent: '#d9a93a', glow: '#ff7a2e' },
  { name: '烬冠古龙·埃兹戈拉', body: ['#2a1513', '#4d1d19', '#6f3024'], belly: '#927a52', accent: '#a58a52', glow: '#ff8a2a' },
] as const;

/**
 * 凋零风暴（缩圈）：一堵发灰的风暴紫的雾墙（wall），墙脚的雾更亮一点（wallEdge），墙外的地面被压暗、褪色（outsideTint）；
 * 下一圈的提示线是羊皮纸白。第 5 轮返修：不再是霓虹紫（原来 #8a4dff 是全场最“糖果”的颜色）。
 */
export const CIRCLE = { wall: '#5d4f7c', wallEdge: '#8f88a6', next: '#f2e6c9', outsideTint: '#1d1a26' } as const;

/** 特效的固定用色（和品质无关的那些）：钢火花的暖白、金色暴击、克制的治疗绿。 */
export const FX = {
  hitHot: '#fff1cf',
  hitWarm: '#f2a03a',
  crit: '#ffd35a',
  heal: '#7fd67a',
  dodge: '#b9d7e8',
  counter: '#e0452f',
  dust: '#b8a688',
  stun: '#f2d06b',
  levelUp: '#f0c75e',
} as const;

/** 光照（线性 RGB，不是 sRGB）：午后偏金的主光 + 冷蓝天光 + 暖土色地面反光 + 冷色轮廓光；雾是带一点蓝的灰。数值的依据见 docs/art-direction.md 第 7 节。 */
export const LIGHT = {
  sunColor: [1.0, 0.8, 0.54],
  skyColor: [0.4, 0.58, 0.92],
  bounceColor: [0.62, 0.5, 0.36],
  rimColor: [0.7, 0.8, 1.0],
  fogColor: [0.66, 0.72, 0.78],
  clearColor: [0.42, 0.52, 0.62],
} as const;

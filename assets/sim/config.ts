/**
 * 天宫大逃杀：全部玩法数值（唯一来源）。
 * 纯数据，不依赖引擎；模拟（assets/sim）、画面（assets/game）和 HUD（assets/ui）都从这里读。
 * 改数值只改这个文件。
 */

/** 模拟固定步长：每秒 60 步，和引擎 FixedUpdate 一致。所有“秒”在模拟里都换算成整数步。 */
export const TICKS_PER_SECOND = 60;
export const DT = 1 / TICKS_PER_SECOND;

/** 地图是圆形，圆心在 (0,0)，单位米。 */
export const MAP_RADIUS = 300;

export const FIGHTER_COUNT = 8;
/** 4 个出生点（北/东/南/西），每点 2 人，所以开局就可能打起来；没有保护期。 */
export const SPAWN_POINT_COUNT = 4;
export const SPAWN_RADIUS_FRACTION = 0.9;
/** 同一出生点两人之间的距离（米）。 */
export const SPAWN_PAIR_GAP = 7;

// ───────────────────────── 缩圈 ─────────────────────────

/** 一局硬上限（秒）。到点还有多人存活时，按血量百分比、再按战力判胜。 */
export const MATCH_HARD_LIMIT_SECONDS = 900;
/** 每一轮缩圈过程持续多久（秒）。 */
export const SHRINK_DURATION_SECONDS = 30;

export interface CirclePhaseConfig {
  /** 这一轮从开局第几秒开始缩。 */
  readonly startSecond: number;
  /** 缩完后的安全区半径，占地图半径的比例。 */
  readonly radiusFraction: number;
  /** 这一轮开始后，圈外每秒掉最大生命值的百分之几。 */
  readonly damagePercentPerSecond: number;
}

/** 每 2 分钟缩一次，共 7 次；圈固定向地图中心缩；最后一圈缩到 0。 */
export const CIRCLE_PHASES: readonly CirclePhaseConfig[] = [
  { startSecond: 120, radiusFraction: 0.8, damagePercentPerSecond: 1 },
  { startSecond: 240, radiusFraction: 0.62, damagePercentPerSecond: 2 },
  { startSecond: 360, radiusFraction: 0.45, damagePercentPerSecond: 3 },
  { startSecond: 480, radiusFraction: 0.3, damagePercentPerSecond: 5 },
  { startSecond: 600, radiusFraction: 0.18, damagePercentPerSecond: 7 },
  { startSecond: 720, radiusFraction: 0.08, damagePercentPerSecond: 10 },
  { startSecond: 840, radiusFraction: 0, damagePercentPerSecond: 15 },
];
/** 第一次缩圈之前，圈外（其实就是地图外沿）的伤害。 */
export const INITIAL_CIRCLE_DAMAGE_PERCENT = 1;

// ───────────────────────── 角色 ─────────────────────────

export const FIGHTER_RADIUS = 0.5;
export const FIGHTER_BASE = {
  maxHp: 1000,
  atk: 50,
  def: 0,
  /** 米/秒 */
  speed: 7,
} as const;

/** 自动普攻：范围内有敌人就自动打，每次间隔这么多秒。 */
export const ATTACK_INTERVAL_SECONDS = 1.0;
/** 普攻距离（米，按双方圆心距离减去双方半径算）。 */
export const ATTACK_RANGE = 2.2;
/** 伤害公式：伤害 = 攻击 × 100 / (100 + 防御)，再乘 0.9～1.1 的随机浮动（用种子随机数）。 */
export const DAMAGE_VARIANCE = 0.1;
export const DEF_CONSTANT = 100;

/**
 * 自动普攻选目标的规矩（“打怪的时候不会莫名其妙跟旁边的人打起来”）：
 *  1. 正在交手的人（这么多秒以内他打过我、或者我用普攻打过他）→ 优先打他，边追边打也行；
 *  2. 否则身边有怪 → 打怪（旁边站着别的玩家也不理他；旋风斩顺带扫到他也不会因此转去打他）；
 *  3. 身边没有怪、只有别的玩家 → 站定了才会对他出第一刀（想打人：走到他身边停下）；
 *     只是跑动中擦肩而过不会出手。
 * AI 只打自己决定要打的人，不会因为“碰巧站得近”就出手。
 */
export const FIGHTER_HOSTILE_SECONDS = 5;

/** 脱战回血：这么多秒没受伤、没出手后，每秒回最大生命的百分比。 */
export const REGEN_DELAY_SECONDS = 6;
export const REGEN_PERCENT_PER_SECOND = 2;

/** 每打死一只怪，立刻回最大生命的百分比（割草越快回得越多，打完一窝不用站着干等回血）。 */
export const MONSTER_KILL_HEAL_PERCENT = 1.5;

/** 击杀玩家：击杀者立刻回最大生命的百分比；死者身上的装备全部掉在原地。不额外加战力。 */
export const KILL_HEAL_PERCENT = 30;

/** 战力 = 攻击×2 + 防御×2 + 最大生命÷5 +（移速−基础移速）×50，四舍五入。只由装备决定。 */
export const POWER_WEIGHTS = { atk: 2, def: 2, hpDivisor: 5, speedBonus: 50 } as const;

// ───────────────────────── 技能 ─────────────────────────

export interface SkillConfig {
  readonly name: string;
  readonly key: string;
  readonly cooldownSeconds: number;
}

/** 技能 1：闪避冲刺（空格）。朝移动方向（没在移动就朝面向）快速冲一段，冲刺期间免疫伤害。 */
export const SKILL_DASH = {
  name: '闪避冲刺',
  key: 'Space',
  cooldownSeconds: 6,
  distance: 9,
  durationSeconds: 0.25,
} as const;

/** 技能 2：旋风斩（Q）。对周围一圈敌人造成攻击力倍数的伤害。 */
export const SKILL_WHIRLWIND = {
  name: '旋风斩',
  key: 'KeyQ',
  cooldownSeconds: 12,
  radius: 5,
  damageMultiplier: 2.5,
} as const;

export const SKILLS: readonly SkillConfig[] = [SKILL_DASH, SKILL_WHIRLWIND];

// ───────────────────────── 装备 ─────────────────────────

export const SLOTS = ['weapon', 'helmet', 'armor', 'boots'] as const;
export const SLOT_NAMES = { weapon: '武器', helmet: '头盔', armor: '铠甲', boots: '靴子' } as const;

/** 品质 0～3：白、绿、蓝、紫。 */
export const RARITY_COUNT = 4;
export const RARITY_NAMES = ['白', '绿', '蓝', '紫'] as const;
/** 品质颜色（sRGB 十六进制），画面和 HUD 共用。 */
export const RARITY_COLORS = ['#d9d9d9', '#3ddc5a', '#3d8bff', '#b455ff'] as const;

/** 每个部位在每档品质下加的属性（下标 = 品质）。 */
export const GEAR_TABLE = {
  weapon: { atk: [20, 45, 80, 130] },
  helmet: { maxHp: [200, 450, 800, 1300] },
  armor: { def: [12, 26, 45, 70], maxHp: [100, 200, 350, 550] },
  boots: { speed: [0.3, 0.6, 0.9, 1.3], maxHp: [100, 200, 350, 550] },
} as const;

/** 走到掉落物这么近就自动捡；比身上同部位品质高才会换上（否则留在地上）。 */
export const LOOT_PICKUP_RADIUS = 1.6;

// ───────────────────────── 怪物 ─────────────────────────

export interface MonsterTierConfig {
  readonly tier: 1 | 2 | 3 | 4;
  readonly name: string;
  /** 这一档一共多少只（= 所有窝的只数之和）。 */
  readonly count: number;
  /**
   * 一窝几只：按这个列表循环给每一窝定大小（例如 [6, 5, 7] = 第 1 窝 6 只、第 2 窝 5 只、第 3 窝 7 只、第 4 窝又是 6 只……）。
   * 最后一窝不够数时有几只算几只。
   */
  readonly campSizes: readonly number[];
  /** 这一档怪物分布的环带（占地图半径的比例，内～外）。 */
  readonly ringInner: number;
  readonly ringOuter: number;
  readonly maxHp: number;
  readonly atk: number;
  readonly speed: number;
  readonly radius: number;
  readonly attackIntervalSeconds: number;
  /** 一窝全死光后，过这么多秒整窝在原地重生（0 = 不重生）。重生的条件见 MONSTER_RESPAWN_CLEAR_RADIUS。 */
  readonly respawnSeconds: number;
  /** 每只怪死的时候有多大概率掉东西（0～1）。不掉就什么都没有。 */
  readonly dropChance: number;
  /** 掉的话掉几件。 */
  readonly dropCount: number;
  /** 每件掉落的品质概率（下标 = 品质，和为 1）。 */
  readonly dropRarityWeights: readonly [number, number, number, number];
}

/**
 * 越靠中心怪越强、掉得越好。小怪整窝死光后过一阵会在原地重生（respawnSeconds），首领不重生。
 *
 * 暗黑式“割草”手感：小怪血很薄，装备跟得上的话一两刀一只；
 * 危险感来自“一窝好几只 + 越往里每下越疼”，而不是血厚。
 *   - 史莱姆 60 血：裸装（攻击 50）两刀，捡到任何一把武器（攻击 ≥ 70）就一刀。一窝打下来裸装掉一成血。
 *   - 荒原狼 160 血：绿/蓝武器两刀，紫武器一刀；裸装要 3～4 刀。
 *     一窝 5 只只用普攻硬打：一身白掉两三成血（“穿着上一环的装备进来”的正常代价），一身绿掉 5%，裸装掉六成。
 *   - 石像魔 230 血：蓝/紫武器两刀；裸装要 5～6 刀。
 *     一窝 4 只只用普攻硬打：一身绿掉三成血，一身蓝掉不到一成，一身白掉七成，裸装会死。
 *   - 天宫守卫是真正的首领战：一身紫装也要打 18 秒左右，全绿以下单挑必死。
 * 怪物数量是第一版的三倍、还会重生，所以不是每只都掉装备（dropChance），整局的装备成长节奏才拉得开：
 *   外圈出白装为主（少量绿），中圈出绿装为主（蓝装是极小概率的惊喜），蓝装主要靠内圈，紫装主要靠首领（内圈小概率）。
 * 全图怪物总数不要超过 MONSTER_TOTAL_BUDGET（画面层按这个数预留资源；重生沿用原来的怪，不会超）。
 */
export const MONSTER_TIERS: readonly MonsterTierConfig[] = [
  {
    tier: 1, name: '史莱姆', count: 162, campSizes: [6, 5, 7], ringInner: 0.62, ringOuter: 0.97,
    maxHp: 60, atk: 10, speed: 4.5, radius: 0.6, attackIntervalSeconds: 1.4, respawnSeconds: 40,
    dropChance: 0.18, dropCount: 1, dropRarityWeights: [0.85, 0.15, 0, 0],
  },
  {
    tier: 2, name: '荒原狼', count: 117, campSizes: [4, 5], ringInner: 0.3, ringOuter: 0.62,
    maxHp: 160, atk: 30, speed: 6, radius: 0.7, attackIntervalSeconds: 1.2, respawnSeconds: 60,
    dropChance: 0.22, dropCount: 1, dropRarityWeights: [0.23, 0.75, 0.02, 0],
  },
  {
    tier: 3, name: '石像魔', count: 56, campSizes: [3, 4], ringInner: 0.07, ringOuter: 0.3,
    maxHp: 230, atk: 85, speed: 4.2, radius: 1.1, attackIntervalSeconds: 1.5, respawnSeconds: 90,
    dropChance: 0.3, dropCount: 1, dropRarityWeights: [0, 0.1, 0.86, 0.04],
  },
  {
    tier: 4, name: '天宫守卫', count: 1, campSizes: [1], ringInner: 0, ringOuter: 0,
    maxHp: 4200, atk: 180, speed: 4.8, radius: 2.2, attackIntervalSeconds: 1.8, respawnSeconds: 0,
    dropChance: 1, dropCount: 5, dropRarityWeights: [0, 0, 0.2, 0.8],
  },
];

/**
 * 怪物重生（按窝）：一窝全死光、过了 respawnSeconds 后，还要同时满足两条才重生：
 *  - 这么多米以内没有活着的玩家（比画面层能看见怪的距离 40 米略大，所以不会在眼前凭空冒出来）；
 *  - 窝离毒圈边缘还有 MONSTER_RESPAWN_EDGE_MARGIN 米以上（圈外和马上要被圈吞掉的地方不再重生）。
 * 重生沿用原来的怪（同一个 id 复活），全图怪物总数不会超过开局的数量。
 */
export const MONSTER_RESPAWN_CLEAR_RADIUS = 45;
export const MONSTER_RESPAWN_EDGE_MARGIN = 15;

/** 全图怪物总数的上限（画面层按这个数预留）。MONSTER_TIERS 的 count 之和不能超过它。 */
export const MONSTER_TOTAL_BUDGET = 340;

/**
 * 普攻顺劈（只对怪物生效，打玩家仍然是单体）：
 * 砍中一只怪时，身前这个夹角以内、同样在普攻距离内的其他怪也各挨一刀，一次最多砍中这么多只。
 * 把 maxTargets 改成 1 就等于关掉顺劈。
 */
export const MELEE_CLEAVE = {
  maxTargets: 3,
  /** 以“我 → 主目标”为中线，左右各这么多度。 */
  halfAngleDegrees: 90,
} as const;

/** 怪物发现玩家的距离、追出多远就放弃回家（回家后回满血）。 */
export const MONSTER_AGGRO_RADIUS = 11;
export const MONSTER_LEASH_RADIUS = 28;
/**
 * 怪物的攻击距离（米，同样按圆心距离减去双方半径算）。
 * 必须 ≥ 玩家的 ATTACK_RANGE：否则玩家可以站在“我打得到你、你打不到我”的缝里白嫖怪物。
 */
export const MONSTER_ATTACK_RANGE = 2.4;

// ───────────────────────── 地形与障碍 ─────────────────────────

export const OBSTACLE_COUNTS = { tree: 260, rock: 110, ruin: 28 } as const;
/** 地形起伏的最大高度（米）。只影响画面高度，移动和战斗按平面算。 */
export const TERRAIN_MAX_HEIGHT = 9;

// ───────────────────────── AI 对手 ─────────────────────────

export const BOT_NAMES = ['青龙', '白虎', '朱雀', '玄武', '麒麟', '饕餮', '貔貅'] as const;
/** AI 看得见其他玩家的距离（米）。 */
export const BOT_SIGHT_RADIUS = 32;
/** AI 血量低于这个比例就逃跑。 */
export const BOT_FLEE_HP_FRACTION = 0.3;
/** AI 的战力 ≥ 对手战力 × 这个比例才主动找人打。 */
export const BOT_ENGAGE_POWER_RATIO = 0.9;
/**
 * 开局这么多秒内 AI 不主动找人打架（先各自打怪发育）；被人认真打了照样还手。
 * 这只是 AI 的习惯，不是保护期：真人想在这段时间打人，规则上没有任何限制。
 */
export const BOT_PEACE_SECONDS = 60;
/**
 * 势均力敌的人连着打了 AI 这么多下（两下之间不超过 FIGHTER_HOSTILE_SECONDS），AI 才认定“他是真要打我”并还手；
 * 只挨了一下（多半是路过蹭到的）就自己让开，不会为这一下跟人拼命。
 */
export const BOT_PROVOKE_HITS = 2;
/**
 * AI 的战力达到这个数才去打对应档位的怪（下标 = 档位 - 1），让 AI 按“外圈 → 中圈 → 内圈 → 首领”的节奏成长，
 * 不会刚捡到一把好武器就冲进内圈。参考：裸装 300、全白 459、全绿 642、全蓝 895、全紫 1245。
 * 内圈的门槛（760）比全绿高：中圈几乎不出蓝装，所以 AI 实际上要等第 2 轮缩圈（4 分钟）才进内圈，蓝装也就在那之后才普及。
 * 战力不够也有放行的时候：缩圈已经进行到第（档位 - 1）轮，圈快把人赶进那一环了，这时不再卡战力（但还是要估算打得过才打）。
 */
export const BOT_TIER_MIN_POWER: readonly number[] = [0, 430, 760, 950];

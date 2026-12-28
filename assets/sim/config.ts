/**
 * 烬冠之争：全部玩法数值（唯一来源）。
 * 纯数据，不依赖引擎；模拟（assets/sim）、画面（assets/game）和 HUD（assets/ui）都从这里读。
 * 改数值只改这个文件。
 *
 * 单位约定（第 3 轮起全文件统一）：
 *  - 时间：名字带 Seconds 的是“秒”，模拟里一律换算成整数步（Math.round(秒 × TICKS_PER_SECOND)）；
 *  - 概率 / 比例类的战斗属性（暴击、连击、闪避、眩晕、吸血、反击）：一律是 0～1 的小数（0.05 = 5%）；
 *  - 名字带 Percent 的是 0～100 的百分数（沿用第 1、2 轮的写法，例如 KILL_HEAL_PERCENT、statBonusPercent）；
 *  - 距离：米；速度：米/秒；品质：0～7 的整数下标。
 *
 * 标了【可调】的数是第一版估的，负责模拟层的人可以按测试结果改数值（不改名字和结构）；
 * 没标的是“规则的一部分”，改之前要三层一起商量。
 */
import type { AffixKind, ClassId, ClassSkillId, MonsterTier } from './types.ts';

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

// ───────────────────────── 王冠决战（只剩最后两人） ─────────────────────────

export interface ShowdownConfig {
  /** false = 关掉整条规则，最后两人照平时的缩圈时间表打。 */
  readonly enabled: boolean;
  /** 预告多少秒：风暴停在原地不动，给两人留出回血、收拾战利品、往里走的时间。 */
  readonly warningSeconds: number;
  /** 预告过后，风暴至少用多少秒收拢到决战场（圈本来就小时按这个来，免得一眨眼就收完）。 */
  readonly shrinkMinSeconds: number;
  /** 收拢时风暴最快每秒走多少米（圈大时按这个来，收得更久）。必须小于 FIGHTER_BASE.speed（最慢的人的跑速），这样一直往里走的人永远不会被风暴追上。 */
  readonly stormMaxSpeed: number;
  /** 决战场的半径（米）：风暴收到这么大先停下。圆心仍是地图中心（王座）。 */
  readonly arenaRadius: number;
  /** 风暴在决战场外停多少秒，之后开始最后合拢。 */
  readonly holdSeconds: number;
  /** 从决战场合拢到 0 要多少秒。 */
  readonly closeSeconds: number;
  /** 收拢时 / 最后合拢时 / 完全合拢后，圈外每秒掉最大生命的百分之几（比当时那一轮缩圈的伤害低就用当时的）。 */
  readonly shrinkDamagePercent: number;
  readonly closeDamagePercent: number;
  readonly closedDamagePercent: number;
  /**
   * true = 决战开始后怪物不再主动找人（已经追着人的照旧；谁先动手打它，它照样还手），首领也一样。
   * 决战场在地图中心，路上要穿过禁卫的环带、正中间常常还趴着首领；不让它们让路，就谈不上“走得到的安全路线”。
   */
  readonly monstersStandDown: boolean;
}

/**
 * 王冠决战：只剩两名存活者的那一刻起，平时的缩圈时间表作废，改走这一套：
 *   预告（风暴不动）→ 收拢到决战场 → 停一会儿 → 合拢到 0。
 * 首领不会再换代（还活着的那只照旧）。规则在 showdown.ts，效果的实测对比见 docs/endgame-showdown.md。【可调】
 */
export const SHOWDOWN: ShowdownConfig = {
  enabled: true,
  warningSeconds: 10,
  shrinkMinSeconds: 25,
  stormMaxSpeed: 5,
  arenaRadius: 18,
  holdSeconds: 20,
  closeSeconds: 15,
  shrinkDamagePercent: 5,
  closeDamagePercent: 10,
  closedDamagePercent: 15,
  monstersStandDown: true,
};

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
 *  2. 否则身边有怪 → 打怪（旁边站着别的玩家也不理他；钢刃回旋顺带扫到他也不会因此转去打他）；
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

/** 击杀玩家：击杀者立刻回最大生命的百分比；死者身上的装备装进一个“遗物”掉在原地（见下面“掉落与拾取”）。不额外加战力。 */
export const KILL_HEAL_PERCENT = 30;

/**
 * 战力（唯一的“我有多强”数字）=
 *     攻击×atk + 防御×def + 最大生命÷hpDivisor +（移速 − 基础移速）×speedBonus
 *   + 暴击×crit + 连击×combo + 闪避×dodge + 眩晕×stun + 吸血×lifesteal + 反击×counter
 * 四舍五入成整数。用的是“最终属性”（Stats）：
 *   - 攻击 / 防御 / 最大生命 已经乘过阶位加成，所以阶位自动算进战力；
 *   - 六个战斗属性是 0～1 的小数、已经按上限截断，所以超过上限的词条不再涨战力。
 * 六个属性的权重 = “这项属性加到 1.0（100%）值多少战力”，例如暴击 5% = 0.05 × 600 = 30 战力。【可调】
 * 公式是纯加法：这样一件装备的评分（Item.score）就是它单独贡献的战力，好算也好解释。
 */
export const POWER_WEIGHTS = {
  atk: 2,
  def: 2,
  hpDivisor: 5,
  speedBonus: 50,
  crit: 600,
  combo: 600,
  dodge: 600,
  stun: 700,
  lifesteal: 1200,
  counter: 500,
} as const;

// ───────────────────────── 技能 ─────────────────────────

export interface SkillConfig {
  readonly name: string;
  readonly key: string;
  readonly cooldownSeconds: number;
}

/** 技能 1：迅捷突进（空格）。朝移动方向（没在移动就朝面向）快速冲一段，冲刺期间免疫伤害。 */
export const SKILL_DASH = {
  name: '迅捷突进',
  key: 'Space',
  cooldownSeconds: 6,
  distance: 9,
  durationSeconds: 0.25,
} as const;

/** 技能 2：钢刃回旋（Q）。对周围一圈敌人造成攻击力倍数的伤害。 */
export const SKILL_WHIRLWIND = {
  name: '钢刃回旋',
  key: 'KeyQ',
  cooldownSeconds: 12,
  radius: 5,
  damageMultiplier: 2.5,
} as const;

export const SKILLS: readonly SkillConfig[] = [SKILL_DASH, SKILL_WHIRLWIND];

// ───────────────────────── 职业、流派、大招（2026-12-25 制作人通过） ─────────────────────────

/**
 * 职业系统的公共数值。没有职业的人（Fighter.classId === null）一条都不沾，规则和以前完全一样。
 * 【可调】这一节里除了 perMatch、ultRealmLevel 以外的数都可以按对局统计调。
 */
export const CLASS_SYSTEM = {
  /** 总开关：false = 不管开局怎么要求，谁都没有职业（回到没有职业的玩法）。 */
  enabled: true,
  /** 一局里同一个职业最多几个人（8 个人、4 个职业，正好各 2 个）。 */
  perMatch: 2,
  /** 定向掉落：自己打死的怪掉装备时，本职业主词条被抽中的权重是别的词条的几倍。 */
  favourWeight: 3,
  /** 战力认职业：本职业主词条的权重乘这个数；流派每成型一级再加多少战力（下标 = 流派等级）。 */
  mainPowerFactor: 1.5,
  tierPower: [0, 60, 140],
  /** 大招从第几层阶位起解锁（3 = 骑士·初阶）；之前不攒战意。 */
  ultRealmLevel: 3,
  furyMax: 100,
  /** 打掉别的玩家 1% 最大生命得几点战意；自己被玩家打掉 1% 得几点。 */
  furyPerDealtPercent: 1,
  furyPerTakenPercent: 0.5,
  /** 打死一只怪得几点（下标 = 档位 - 1；首领不按只算，按打掉它 1% 血得几点算）。 */
  furyPerKill: [1.5, 2.5, 3.5, 6, 9, 0],
  furyPerBossPercent: 1,
  /** 从第几层阶位起（6 = 领主·初阶）攒战意的速度乘多少。 */
  furyFastRealmLevel: 6,
  furyFastFactor: 1.25,
  /** 前摇被打断：大招留下几成战意；Q 只进几成冷却。 */
  cancelFuryKeep: 0.5,
  cancelCooldownFactor: 0.5,
  /** 重创：受到的一切治疗乘这个数（吸血、击杀回血、脱战回血、穿人回血都算）。 */
  woundHealFactor: 0.5,
} as const;

/**
 * 技能打在哪（判定都按圆心算，再加目标的半径）：
 *  - line 从脚下朝前的一条长方形；circle 身边一圈；fan 朝前的扇形（左右各 halfAngleDegrees）；
 *  - rush 自己沿着这条线冲过去，路径上的都打到；self 不直接打人，是给自己加一个状态。
 */
export type SkillShape =
  | { readonly kind: 'line'; readonly length: number; readonly width: number }
  | { readonly kind: 'circle'; readonly radius: number }
  | { readonly kind: 'fan'; readonly radius: number; readonly halfAngleDegrees: number }
  | { readonly kind: 'rush'; readonly length: number; readonly width: number }
  | { readonly kind: 'self' };

export interface ClassSkillConfig {
  readonly id: ClassSkillId;
  readonly name: string;
  /** 一句话说明（选职业的卡片、技能提示用）。 */
  readonly text: string;
  readonly ult: boolean;
  /** 冷却（秒）；大招不看冷却看战意，填 0。 */
  readonly cooldownSeconds: number;
  /** 前摇（秒）：这段时间里亮预警、方向锁死、不普攻、不能冲刺。 */
  readonly windupSeconds: number;
  /** 前摇期间移速乘多少（0 = 站定）。 */
  readonly windupMoveFactor: number;
  readonly shape: SkillShape;
  /** 每一下的伤害 = 攻击 × 这个数（self 类的填 0）。 */
  readonly damageMultiplier: number;
  /** 这一下的吸血乘多少。 */
  readonly lifestealFactor: number;
  /** 打中玩家：重创 / 减速多少秒，减速减掉几成移速（0 = 没有）。 */
  readonly woundSeconds: number;
  readonly slowSeconds: number;
  readonly slowFraction: number;
  /** 持续型大招：持续多久（秒）、每隔多久打一下（0 = 不打）。 */
  readonly durationSeconds: number;
  readonly tickSeconds: number;
}

/** 空格。冲刺中照旧免疫攻击、不免疫风暴。 */
export interface ClassDashConfig {
  readonly name: string;
  readonly text: string;
  readonly cooldownSeconds: number;
  readonly distance: number;
  readonly durationSeconds: number;
  /** 能存几次。 */
  readonly charges: number;
}

export interface ClassConfig {
  readonly id: ClassId;
  readonly name: string;
  /** 流派名（“暴击流”）、一句话玩法、怕什么、适合谁。 */
  readonly style: string;
  readonly tagline: string;
  readonly weakness: string;
  readonly fits: string;
  /** 认领哪种词条：定向掉落、战力加权、流派门槛都看它。 */
  readonly mainAffix: AffixKind;
  /** 初始属性：affix 直接加在主词条上（和装备的加在一起算上限）；其余三项是比例，乘在最终属性上。 */
  readonly base: { readonly affix: number; readonly atk: number; readonly maxHp: number; readonly speed: number };
  /** 主词条到多少算流派一级 / 二级，和各自给什么。 */
  readonly tierAt: readonly [number, number];
  readonly tierText: readonly [string, string];
  readonly passive: { readonly name: string; readonly text: string };
  readonly dash: ClassDashConfig;
  readonly q: ClassSkillConfig;
  readonly ult: ClassSkillConfig;
}

export const CLASS_IDS: readonly ClassId[] = ['cleaver', 'bloodpact', 'gale', 'mist'];

/** 四个职业。名字是暂名（2026-12-25），没做过重名检索。数值第一版来自一对一的纸面模型，2026-12-25 按全 AI 整局调过一轮（初始属性和风势倍数）。【可调】 */
export const CLASSES: Readonly<Record<ClassId, ClassConfig>> = {
  cleaver: {
    id: 'cleaver', name: '裁锋', style: '暴击流',
    tagline: '盯住一个人连续砍，第四下必定暴击，再用重斩收掉。',
    weakness: '打不中、追不上人；重斩会被横着走开', fits: '喜欢抓时机、打爆发的玩家',
    mainAffix: 'crit', base: { affix: 0.1, atk: 0.06, maxHp: 0.09, speed: 0 },
    tierAt: [0.2, 0.3], tierText: ['暴击伤害 1.8 倍变 2 倍', '每次暴击让 Q 的冷却少 0.5 秒'],
    passive: { name: '破绽', text: '普攻打中同一个目标，每第 4 下必定暴击' },
    dash: { name: '压步', text: '冲 7 米，1.5 秒内下一次普攻必定暴击', cooldownSeconds: 7, distance: 7, durationSeconds: 0.2, charges: 1 },
    q: {
      id: 'verdict', name: '裁决斩', text: '向前重斩一条直线，让对手 5 秒内治疗减半', ult: false, cooldownSeconds: 12, windupSeconds: 0.35, windupMoveFactor: 0,
      shape: { kind: 'line', length: 6, width: 2.4 }, damageMultiplier: 3, lifestealFactor: 1, woundSeconds: 5, slowSeconds: 0, slowFraction: 0, durationSeconds: 0, tickSeconds: 0,
    },
    ult: {
      id: 'finale', name: '终裁', text: '更长更重的一斩，同样让治疗减半', ult: true, cooldownSeconds: 0, windupSeconds: 0.6, windupMoveFactor: 0,
      shape: { kind: 'line', length: 9, width: 3 }, damageMultiplier: 5, lifestealFactor: 1, woundSeconds: 5, slowSeconds: 0, slowFraction: 0, durationSeconds: 0, tickSeconds: 0,
    },
  },
  bloodpact: {
    id: 'bloodpact', name: '血契', style: '吸血流',
    tagline: '越残血越能吸，站进人堆里打。',
    weakness: '治疗减半的重创、一口气的爆发', fits: '新手，和喜欢正面硬打的玩家',
    mainAffix: 'lifesteal', base: { affix: 0.06, atk: 0, maxHp: 0.07, speed: 0 },
    tierAt: [0.11, 0.16], tierText: ['溢出的吸血变成护盾，最多 7% 生命', '护盾上限变 12%'],
    passive: { name: '血债', text: '血量低于一半时，吸血变成 1.5 倍' },
    dash: { name: '血影冲', text: '冲 8 米，每穿过一个敌人回 3% 生命，最多 3 个', cooldownSeconds: 8, distance: 8, durationSeconds: 0.25, charges: 1 },
    q: {
      id: 'whirl', name: '钢刃回旋', text: '横扫身边一圈，吸血更多，并减速对手', ult: false, cooldownSeconds: 12, windupSeconds: 0.25, windupMoveFactor: 1,
      shape: { kind: 'circle', radius: 5 }, damageMultiplier: 2.5, lifestealFactor: 1.6, woundSeconds: 0, slowSeconds: 2, slowFraction: 0.25, durationSeconds: 0, tickSeconds: 0,
    },
    ult: {
      id: 'crimson-tide', name: '赤潮', text: '4 秒内不断割伤身边所有敌人并大量吸血，自己变慢', ult: true, cooldownSeconds: 0, windupSeconds: 0.5, windupMoveFactor: 0.6,
      shape: { kind: 'circle', radius: 6 }, damageMultiplier: 0.6, lifestealFactor: 1.6, woundSeconds: 0, slowSeconds: 0, slowFraction: 0, durationSeconds: 4, tickSeconds: 0.5,
    },
  },
  gale: {
    id: 'gale', name: '逐风', style: '速度流',
    tagline: '不停地跑，跑满三层风势，下一刀又重又躲不掉。',
    weakness: '减速、狭窄地形、站着不动打', fits: '手快、爱绕圈和拉扯的玩家',
    mainAffix: 'combo', base: { affix: 0.06, atk: 0.12, maxHp: 0, speed: 0.04 },
    tierAt: [0.16, 0.26], tierText: ['风势攒得快 25%', '放完风势还留一层'],
    passive: { name: '风势', text: '每跑 15 米攒一层，满 3 层后下一次普攻伤害 +70%，不能被闪避' },
    dash: { name: '迅捷突进', text: '冲 6 米，能存 2 次', cooldownSeconds: 7, distance: 6, durationSeconds: 0.2, charges: 2 },
    q: {
      id: 'skim', name: '掠风斩', text: '向前掠 8 米，割伤路上的敌人，打中多攒一层风势', ult: false, cooldownSeconds: 9, windupSeconds: 0.2, windupMoveFactor: 1,
      shape: { kind: 'rush', length: 8, width: 2.4 }, damageMultiplier: 1.4, lifestealFactor: 1, woundSeconds: 0, slowSeconds: 0, slowFraction: 0, durationSeconds: 0, tickSeconds: 0,
    },
    ult: {
      id: 'long-gale', name: '长风', text: '4 秒内跑得更快，每次普攻必定连击，而且不能被闪避', ult: true, cooldownSeconds: 0, windupSeconds: 0.3, windupMoveFactor: 1,
      shape: { kind: 'self' }, damageMultiplier: 0, lifestealFactor: 1, woundSeconds: 0, slowSeconds: 0, slowFraction: 0, durationSeconds: 4, tickSeconds: 0,
    },
  },
  mist: {
    id: 'mist', name: '雾影', style: '闪避流',
    tagline: '躲开一刀，立刻还一刀更重的。',
    weakness: '技能不吃闪避；逐风满层的那一刀；一群怪围殴', fits: '愿意看对手动作再出手的玩家',
    mainAffix: 'dodge', base: { affix: 0.06, atk: 0.03, maxHp: 0, speed: 0 },
    tierAt: [0.14, 0.22], tierText: ['每次躲开让空格的冷却少 0.5 秒', '反隙从 1.5 倍变 1.7 倍'],
    passive: { name: '反隙', text: '躲开一次攻击后 3 秒内，下一次普攻 1.5 倍伤害，不能被闪避' },
    dash: { name: '雾步', text: '冲 8 米，落地后 2 秒内挨的下一次普攻必定落空', cooldownSeconds: 7, distance: 8, durationSeconds: 0.25, charges: 1 },
    q: {
      id: 'mist-blade', name: '雾刃', text: '朝前方扇形甩出一片薄刃，并减速对手', ult: false, cooldownSeconds: 11, windupSeconds: 0.25, windupMoveFactor: 0.5,
      shape: { kind: 'fan', radius: 6, halfAngleDegrees: 45 }, damageMultiplier: 1.8, lifestealFactor: 1, woundSeconds: 0, slowSeconds: 2, slowFraction: 0.3, durationSeconds: 0, tickSeconds: 0,
    },
    ult: {
      id: 'thousand-mist', name: '千雾', text: '2 秒内所有普攻都打不中自己，每次落空都触发反隙', ult: true, cooldownSeconds: 0, windupSeconds: 0.3, windupMoveFactor: 1,
      shape: { kind: 'self' }, damageMultiplier: 0, lifestealFactor: 1, woundSeconds: 0, slowSeconds: 0, slowFraction: 0, durationSeconds: 2, tickSeconds: 0,
    },
  },
};

/** 职业机制的数值。写成三个数的，下标 = 流派等级 0 / 1 / 2。【可调】 */
export const CLASS_MECHANICS = {
  /** 裁锋·破绽：第几下必暴；隔这么久没打中就从头数；暴击倍数；每次暴击 Q 少几秒冷却；压步后几秒内必暴。 */
  opening: { hits: 4, keepSeconds: 3, critMultiplier: [1.8, 2, 2], qRefundSeconds: [0, 0, 0.5], stepSeconds: 1.5 },
  /** 血契：血低于几成时吸血乘多少、最高到多少；血影冲每穿一个回几成血、最多几个；护盾上限、脱战几秒开始掉、每秒掉上限的几成。 */
  blood: { debtHpFraction: 0.5, debtFactor: 1.5, debtCap: 0.3, dashHealFraction: 0.03, dashHealMax: 3, shieldFraction: [0, 0.07, 0.12], shieldKeepSeconds: 4, shieldDecayPerSecond: 0.25, tideSpeedFactor: 0.8 },
  /** 逐风·风势：跑多少米一层、几层满、满层那一下的倍数、攒得多快、放完留几层；掠风斩打中加几层；掠过去要多少秒；长风移速乘多少。 */
  gust: { metersPerLayer: 15, layers: 3, damageMultiplier: 1.7, gainFactor: [1, 1.25, 1.25], keepLayers: [0, 0, 1], skimLayers: 1, skimSeconds: 0.25, galeSpeedFactor: 1.25 },
  /** 雾影·反隙：持续几秒、倍数、每次躲开空格少几秒冷却；雾步后几秒内下一次普攻落空。 */
  riposte: { seconds: 3, damageMultiplier: [1.5, 1.5, 1.7], dashRefundSeconds: [0, 0.5, 0.5], stepSeconds: 2 },
} as const;

/**
 * 有职业的人冲刺多，常常正好停在怪的身体里：每一步最多往外挤这么多米，剩下的下一步接着挤，
 * 免得一帧里弹出去一大截（最深的首领约 6 步、0.1 秒挤完）。没有职业的人照旧一步推到边上。
 */
export const CLASS_PUSH_OUT_STEP = 0.5;

// ───────────────────────── 装备 ─────────────────────────

export const SLOTS = ['weapon', 'helmet', 'armor', 'boots'] as const;
export const SLOT_NAMES = { weapon: '武器', helmet: '头盔', armor: '铠甲', boots: '靴子' } as const;

/**
 * 品质 0～7，一共 8 档（第 3 轮从 4 档扩成 8 档）：
 *   0 粗铁（白） 1 翠铜（绿） 2 霜银（蓝） 3 紫晶（紫） 4 辉金（金） 5 龙血（红） 6 星陨（青） 7 烬冠（彩）
 * 节奏目标：最外一环出 粗铁 / 翠铜，第二环出 翠铜～紫晶，第三环出 紫晶～龙血，再往里两环以 辉金 / 龙血 为主，首领出 辉金～烬冠；
 * 最高两档在普通怪身上是稀有的惊喜（每件不到 2%），成批地出只靠首领——首领会换代（见 BOSS_GENERATION），越往后的代掉得越多越好。
 * 第 5 轮（首领换代）之后 100 局全 AI 实测：冠军平均品质 5.78，通常一身 龙血 / 星陨，57% 的冠军带至少一件烬冠
 *（之前是“一身 辉金 / 龙血，运气好带一件星陨或烬冠”，平均品质 5.14、14% 带烬冠）。
 */
export const RARITY_COUNT = 8;
/** 品质的正式名字（给玩家看）。 */
export const RARITY_NAMES = ['粗铁', '翠铜', '霜银', '紫晶', '辉金', '龙血', '星陨', '烬冠'] as const;
/** 品质的一个字简称（颜色名），地方小的时候用，例如横幅里的“武器 白 → 蓝”。 */
export const RARITY_COLOR_NAMES = ['白', '绿', '蓝', '紫', '金', '红', '青', '彩'] as const;
/**
 * 品质颜色（sRGB 十六进制），画面和 HUD 共用。8 个都是合法的单色。
 * 最后一档“烬冠”是彩色：RARITY_COLORS[7] 只是它的保底单色（不支持渐变的地方用），
 * 能做渐变 / 变色的地方请改用 RAINBOW_COLORS（判断方法：rarity === RAINBOW_RARITY）。
 */
export const RARITY_COLORS = ['#d9d9d9', '#3ddc5a', '#3d8bff', '#b455ff', '#ffc530', '#ff4b3e', '#35e0e0', '#fff3d0'] as const;
/** 哪一档是彩色（烬冠）。 */
export const RAINBOW_RARITY = 7;
/**
 * 最高档（烬冠）的流动色（按顺序循环）：余烬红 → 金 → 炽白金 → 再落回余烬，HUD 用它做流动的描边 / 文字。
 * 名字是旧的（第 4 轮是七道彩虹色）；第 5 轮改成和“烬冠”同名的余烬 + 金，只是显示颜色，不影响任何规则。
 * 画面层（光柱 / 图标）用的是同一色系的 loot-meshes.ts EMBER_CROWN_COLORS。
 */
export const RAINBOW_COLORS = ['#d9532a', '#e8782e', '#f0a13a', '#f4c552', '#f8e39a', '#f2b848', '#e88a32'] as const;
/** 掉出这一档及以上的装备时，HUD 额外播一条“稀有掉落”提示（见 royale-protocol.ts 的 rare-drop）。 */
export const RARE_DROP_ANNOUNCE_RARITY = 6;

/**
 * 每个部位在每档品质下的“主属性中心值”（下标 = 品质 0～7）。【可调】
 * 真正掉出来的装备会在中心值上下浮动（见 ITEM_MAIN_VARIANCE），所以同品质的两件也有好有坏。
 * 参考：四件同品质（都取中心值）、不算词条和阶位时的战力，大约是 光身 300，然后 8 档依次
 *       459 / 557 / 680 / 834 / 1028 / 1262 / 1551 / 1907。
 * 模拟层实测后的调整（相对契约第一版）：高档武器攻击略加、头盔 / 铠甲 / 靴子的生命略减，
 * 让同装备单挑的用时留在 14～26 秒（原表到龙血 / 星陨要打 30 多秒），各档战力基本不变。
 * 旧的 4 档（白绿蓝紫）大致对应新的 粗铁 / 翠铜～霜银 / 紫晶 / 辉金～龙血，所以第 2 轮调好的怪物强度基本还能用。
 */
export const GEAR_TABLE = {
  weapon: { atk: [20, 36, 56, 82, 116, 158, 210, 275] },
  helmet: { maxHp: [200, 320, 470, 660, 900, 1190, 1540, 1980] },
  armor: { def: [12, 19, 28, 39, 53, 70, 91, 116], maxHp: [100, 150, 220, 300, 400, 520, 670, 860] },
  boots: { speed: [0.3, 0.45, 0.6, 0.8, 1.0, 1.2, 1.45, 1.7], maxHp: [100, 150, 220, 300, 400, 520, 670, 860] },
} as const;

/**
 * 同品质装备的主属性浮动：每一项主属性各自独立地乘 (1 − 这个数) ～ (1 + 这个数) 之间的随机数（种子随机数）。【可调】
 * 取整规则：攻击 / 防御 / 生命 四舍五入成整数（至少 1）；移速保留两位小数。
 * 0.12 时相邻两档的攻击 / 防御 / 生命不会重叠（高一档最差的也比低一档最好的强），只有靴子的移速可能略有重叠。
 * 但“高一档一定更好”并不成立（词条不同、阶位上限截断），所以对比窗口一律以战力变化为准。
 */
export const ITEM_MAIN_VARIANCE = 0.12;

// ───────────────────────── 装备：词条（六个战斗属性） ─────────────────────────

/**
 * 每档品质的装备带几条词条（下标 = 品质）：粗铁 / 翠铜没有，越往上越多，烬冠 4 条。【可调】
 * 一件装备上的词条种类互不重复。
 */
export const RARITY_AFFIX_COUNT = [0, 0, 1, 1, 2, 2, 3, 4] as const;
/** 词条数值随品质放大的倍数（下标 = 品质）：词条数值 = 基础范围里随机取一个数 × 这个倍数。【可调】 */
export const AFFIX_RARITY_SCALE = [0, 0, 0.6, 0.8, 1, 1.25, 1.5, 1.8] as const;

export interface AffixConfig {
  /** 给玩家看的名字。 */
  readonly name: string;
  /** 一句话说明（HUD 的提示用）。 */
  readonly hint: string;
  /** 单条词条的基础数值范围（0～1 的小数；再乘 AFFIX_RARITY_SCALE[品质]）。 */
  readonly rollMin: number;
  readonly rollMax: number;
  /** 这项属性在一个人身上的总上限（0～1）：四件装备加起来超过它就按它算。 */
  readonly cap: number;
  /** 抽词条种类时的权重（都是 1 = 六种一样常见）。 */
  readonly pickWeight: number;
}

/** 六种词条的固定顺序（HUD 列属性、模拟层遍历都按这个顺序）。 */
export const AFFIX_KINDS: readonly AffixKind[] = ['crit', 'combo', 'dodge', 'stun', 'lifesteal', 'counter'];

/**
 * 六个战斗属性。只来自装备词条（人物基础值全是 0），怪物没有这些属性。
 * 抽词条：品质决定条数 → 按 pickWeight 不放回地抽种类 → 数值 = [rollMin, rollMax) 里均匀随机 × AFFIX_RARITY_SCALE[品质]，
 *         四舍五入到 0.001（= 0.1%），至少 0.001。全部用种子随机数。
 * 具体怎么生效见 assets/sim/CONTRACT-R3.md 的“战斗属性结算表”。数值【可调】。
 */
export const AFFIXES: Readonly<Record<AffixKind, AffixConfig>> = {
  crit: { name: '暴击', hint: '造成伤害时有几率打出暴击（伤害 ×1.8）', rollMin: 0.03, rollMax: 0.06, cap: 0.5, pickWeight: 1 },
  combo: { name: '连击', hint: '普攻后有几率立刻再打一下', rollMin: 0.03, rollMax: 0.06, cap: 0.4, pickWeight: 1 },
  dodge: { name: '闪避', hint: '有几率完全躲开一次普攻', rollMin: 0.025, rollMax: 0.05, cap: 0.35, pickWeight: 1 },
  stun: { name: '眩晕', hint: '普攻命中时有几率让对方晕 0.6 秒', rollMin: 0.02, rollMax: 0.04, cap: 0.25, pickWeight: 1 },
  lifesteal: { name: '吸血', hint: '造成伤害的一部分变成自己的生命', rollMin: 0.015, rollMax: 0.03, cap: 0.2, pickWeight: 1 },
  counter: { name: '反击', hint: '被普攻打中时有几率立刻还一下', rollMin: 0.03, rollMax: 0.06, cap: 0.4, pickWeight: 1 },
};

/**
 * 玩家打玩家时，单次伤害的封顶：不超过【目标】最大生命的这个比例（普攻、连击、反击、钢刃回旋都算，暴击后再封顶）。【可调】
 * 同装备对打时最重的一下也就三成上下，碰不到这个顶；它只管“装备 / 阶位差很多”的情况：
 * 一身龙血的人对刚出生的白板放钢刃回旋，原本一下就是 100% 血，现在最多打掉这么多，被打的人至少有一次冲刺逃跑的机会。
 * 只限玩家打玩家；打怪、怪打人、凋零风暴不受影响。设成 1 = 关掉封顶。
 */
export const PVP_HIT_MAX_HP_FRACTION = 0.4;

/** 暴击伤害倍数（固定，不是属性）。 */
export const CRIT_DAMAGE_MULTIPLIER = 1.8;
/** 钢刃回旋能不能暴击（每个被打到的目标各掷一次）。钢刃回旋不触发连击 / 眩晕 / 反击，也不能被闪避。【可调】 */
export const WHIRLWIND_CAN_CRIT = true;
/** 连击那一下、反击那一下的伤害倍数（1 = 和一次普攻一样）。【可调】 */
export const COMBO_DAMAGE_MULTIPLIER = 1;
export const COUNTER_DAMAGE_MULTIPLIER = 1;
/**
 * 眩晕：固定晕这么多秒（不能移动、不能普攻、不能放技能、不能按 F 开始拾取）。
 * 晕完以后还有 STUN_IMMUNITY_SECONDS 秒不会再被晕，所以玩家之间不可能把人晕到死（最多 0.6 / 3.6 ≈ 17% 的时间在晕）。
 * 实现：晕上的那一步 stunTicks = 眩晕步数，stunImmuneTicks = 眩晕步数 + 免疫步数；两个数每步各减 1；
 *       stunImmuneTicks > 0 时不会被晕（连概率都不用掷）。冲刺中的人本来就免疫伤害，也不会被晕。
 */
export const STUN_SECONDS = 0.6;
export const STUN_IMMUNITY_SECONDS = 3;
/** 首领（档位 = BOSS_TIER 的那只怪）不吃眩晕；其他怪物会被晕，规则和玩家一样。 */
export const BOSS_STUN_IMMUNE = true;

// ───────────────────────── 掉落与拾取（“搜刮”） ─────────────────────────

/**
 * 第 3 轮起：没有任何自动拾取 / 自动换装。
 * 站在掉落物旁边按 F（LOOT_KEYS.interact）打开对比窗口，只有两个选择：
 *   替换（1）= 穿上地上这件，身上原来那件就地分解成余烬（原来没穿就没有余烬）；
 *   分解（2）= 地上这件直接分解成余烬。
 * 游戏不暂停；打开窗口期间不能移动 / 普攻 / 放技能，一动就关窗（详细规则见 CONTRACT-R3.md）。
 */
/** 人和掉落物（或遗物）的圆心距离不超过这么多米才能按 F；“够得着的下一件”也按这个距离找。【可调】 */
export const LOOT_INTERACT_RADIUS = 3;
/** 窗口开着的时候被挤开超过这么多米，窗口自动关掉（正常站着不会触发，只防被人推走后隔空拾取）。 */
export const LOOT_KEEP_RADIUS = 4.5;
/**
 * 真人的防误触：一件装备刚显示出来的这么多秒内不接受“替换 / 分解”（连按两下不会把下一件也稀里糊涂处理掉）。
 * 自动分解不受这个限制。
 */
export const LOOT_HUMAN_DECISION_GUARD_SECONDS = 0.2;
/** 窗口开着时挨打，HUD 的窗口闪红这么多秒（HudState.self.looting.underAttack 在这段时间内为 true）。 */
export const LOOT_HIT_FLASH_SECONDS = 0.5;
/** 玩家死亡掉的那个包叫什么（HUD 显示“布兰德的遗物”）。 */
export const LOOT_BAG_NAME = '遗物';

/**
 * 拾取相关的按键（键盘由引擎侧读取，HUD 只负责显示提示和提供可点击的按钮）。
 * code = KeyboardEvent.code，label = 界面上显示的字。R 已经是“再来一局”，所以不用 R。
 */
export const LOOT_KEYS = {
  interact: { code: 'KeyF', label: 'F', name: '拾取' },
  replace: { code: 'Digit1', label: '1', name: '替换' },
  dismantle: { code: 'Digit2', label: '2', name: '分解' },
} as const;

/**
 * 自动分解：每个人一个“品质门槛”，品质【低于】门槛的装备在按 F 时直接分解（不弹窗口、不用等）。
 * 0 = 关（默认）；3 = 粗铁 / 翠铜 / 霜银 自动分解；最大 7（除了烬冠全自动分解）。
 * 真人在 HUD 设置里改，改动作为输入（FighterInput.autoDismantleBelow）进入模拟。
 */
export const AUTO_DISMANTLE_DEFAULT = 0;
export const AUTO_DISMANTLE_MAX = RARITY_COUNT - 1;

// ───────────────────────── 余烬与阶位 ─────────────────────────

/** 经验在游戏里叫什么。 */
export const EXP_NAME = '余烬';
/**
 * 分解一件装备得多少余烬（下标 = 品质）。余烬【只】来自分解（主动分解、自动分解、替换时换下来的旧装备）。【可调】
 * 模拟层实测后比契约第一版压平了（原来 10 … 300）：高档装备给得太多时，领先的人靠搜刮一路滚到领主高阶，
 * 落后的人却迟迟升不了第一层。
 */
export const DISMANTLE_EXP = [10, 14, 20, 28, 40, 58, 90, 150] as const;

export const REALM_MAJOR_NAMES = ['扈从', '骑士', '领主'] as const;
export const REALM_STAGE_NAMES = ['初阶', '中阶', '高阶'] as const;
/** 三个大阶位的代表色（升级特效和 HUD 阶位徽章用）。 */
export const REALM_MAJOR_COLORS = ['#cfd8dc', '#57d6ff', '#ffd76a'] as const;

export interface RealmLevelConfig {
  /** 0～8。 */
  readonly level: number;
  /** 完整名字，例如“骑士·中阶”。 */
  readonly name: string;
  /** 大阶位 0～2（扈从 / 骑士 / 领主）。 */
  readonly major: 0 | 1 | 2;
  /** 小阶段 0～2（初阶 / 中阶 / 高阶）。 */
  readonly stage: 0 | 1 | 2;
  /** 累计余烬达到这个数就处在这一层（第 0 层为 0）。 */
  readonly expRequired: number;
  /** 这一层给 攻击 / 防御 / 最大生命 的加成（百分数，对“基础 + 装备主属性”之和生效；不加移速和六个战斗属性）。 */
  readonly statBonusPercent: number;
}

/**
 * 阶位表：3 个大阶位 × 3 个小阶段 = 9 层（下标 = Fighter.realmLevel）。
 * 余烬够了当场自动升（不用读条），一次分解够升几层就连升几层。
 * 加成：每升一个小阶段 +4%，跨大阶位那一下 +10%。
 * 门槛是在怪物数量 ×3 之前定的，当时的节奏目标【可调】：一直在打怪搜刮的玩家大约 1 分钟升一层，好的一局打到后期
 * （约 6～7 分钟）才进领主，领主高阶很少见。领主三层的门槛评审后调高过（原来 720 / 1050 / 1450 时每个冠军都进领主、近三成到高阶）；
 * 那时 40 局全 AI 实测：冠军结束时的余烬 490～2060（中位约 1200），冠军一半停在领主·初阶、一半到中阶，高阶 40 局只出了 2～3 人；
 * 全部人里进领主的约 20%，中位时间约 385 秒；活着的人的余烬中位数：1 分钟约 20、3 分钟约 130、5 分钟约 380、8 分钟约 950
 * （头两件装备是穿在空部位上的，没有旧装备可分解，所以第一层的门槛要低）。
 *
 * 【怪物数量 ×3 之后的实测】（产品决定：怪变成三倍、掉率不动；门槛没有跟着改）40 局全 AI：
 *  - 活着的人的余烬中位数：1 分钟约 45、3 分钟约 300、5 分钟约 820、8 分钟约 1870（大约是以前的两倍多）；
 *  - 节奏变成约 40～50 秒升一层（脚本真人平均 45 秒一层）；全部人里进领主的约 38%，中位时间约 290 秒；
 *  - 冠军结束时的余烬 1080～3200（中位约 2440），40 个冠军里 36 个是领主·高阶（最高一层）；全部人里约 27% 打到领主·高阶。
 *  也就是说“领主高阶很少见”这个目标现在不成立了，阶位表在一局的后半段就到顶。要不要把领主三层的门槛调高（或再加几层）
 *  是产品决定，这里先如实记下。数字见 __tests__/progression.test.ts 打印的成长表。
 *
 * 【第 5 轮：怪物 1593 只 + 两档新怪 + 首领换代之后的实测】（门槛仍然没有改）100 局全 AI：
 *  - 活着的人的余烬中位数：1 分钟 50、3 分钟 352、5 分钟 886、8 分钟 2086（比上一轮再快一到三成）；
 *  - 各层的中位时间：扈从中阶 42 秒、骑士初阶 109 秒、领主初阶 272 秒、领主高阶 410 秒；全部人里进领主的 42%、打到领主高阶的 31%；
 *  - 冠军结束时的余烬 1462～3876（中位 2706），100 个冠军里 95 个是领主·高阶。阶位表到顶的问题比上一轮更明显，仍然待产品决定。
 */
export const REALMS: readonly RealmLevelConfig[] = [
  { level: 0, name: '扈从·初阶', major: 0, stage: 0, expRequired: 0, statBonusPercent: 0 },
  { level: 1, name: '扈从·中阶', major: 0, stage: 1, expRequired: 25, statBonusPercent: 4 },
  { level: 2, name: '扈从·高阶', major: 0, stage: 2, expRequired: 80, statBonusPercent: 8 },
  { level: 3, name: '骑士·初阶', major: 1, stage: 0, expRequired: 160, statBonusPercent: 18 },
  { level: 4, name: '骑士·中阶', major: 1, stage: 1, expRequired: 260, statBonusPercent: 22 },
  { level: 5, name: '骑士·高阶', major: 1, stage: 2, expRequired: 400, statBonusPercent: 26 },
  { level: 6, name: '领主·初阶', major: 2, stage: 0, expRequired: 850, statBonusPercent: 36 },
  { level: 7, name: '领主·中阶', major: 2, stage: 1, expRequired: 1300, statBonusPercent: 40 },
  { level: 8, name: '领主·高阶', major: 2, stage: 2, expRequired: 1750, statBonusPercent: 44 },
];
export const REALM_MAX_LEVEL = 8;

// ───────────────────────── 怪物 ─────────────────────────

export interface MonsterTierConfig {
  readonly tier: MonsterTier;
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
  /** 掉的话掉几件（部位各自随机；每件都是独立掉在地上的散件，不是遗物）。 */
  readonly dropCount: number;
  /** 每件掉落的品质概率（下标 = 品质 0～7，8 个数，和为 1）。 */
  readonly dropRarityWeights: RarityWeights;
}

/** 8 档品质各自的概率。 */
export type RarityWeights = readonly [number, number, number, number, number, number, number, number];

/**
 * 哪一档是首领（烬冠古龙）。普通怪是 1～NORMAL_MONSTER_TIER_COUNT 档，首领永远是最高的一档、全图只有 1 只、
 * 也是 state.monsters 里的最后一只。三层代码判断“是不是首领”一律用这个常量（m.tier === BOSS_TIER），不要写死数字。
 */
export const BOSS_TIER = 6;
/** 普通怪有几档（1 棘妖 / 2 荒牙狼 / 3 灰疤兽人 / 4 烬鳞龙裔 / 5 烬冠禁卫）。 */
export const NORMAL_MONSTER_TIER_COUNT = 5;

/**
 * 纯。把档位换成“按档位排的、一共 slotCount 格的表”的下标（画面层的模型 / 身体池 / 配色表、HUD 的样式表都用它，不要自己写 tier - 1）：
 *  - 首领永远用最后一格；
 *  - 普通怪按档位用第 tier 格；表还没给新档位加格子时（比如只有 4 格：三档小怪 + 首领），多出来的档位先用最后一格普通怪。
 * 表加到 6 格（5 档普通怪 + 首领）以后，结果就是 tier - 1。
 */
export function monsterTierSlot(tier: number, slotCount: number): number {
  if (slotCount <= 1) return 0;
  const t = Math.round(tier);
  if (t >= BOSS_TIER) return slotCount - 1;
  const last = slotCount - 2;
  const i = (t >= 1 ? t : 1) - 1;
  return i < last ? i : last;
}

/**
 * 越靠中心怪越强、掉得越好。小怪整窝死光后过一阵会在原地重生（respawnSeconds）；
 * 首领不按窝重生：每次被打死后，等【下一次缩圈缩完】才来一只更强的（见下面的 BOSS_GENERATION）。
 *
 * 暗黑式“割草”手感：小怪血很薄，装备跟得上的话一两刀一只；
 * 危险感来自“一窝好几只 + 越往里每下越疼”，而不是血厚。每一档都要“穿着上一环掉的装备”才打得舒服：
 *   - 棘妖 60 血：裸装（攻击 50）两刀，捡到任何一把武器（攻击 ≥ 70）就一刀。一窝打下来裸装掉一成血。
 *   - 荒牙狼 150 血：翠铜～紫晶武器两刀（暴击能一刀），龙血以上一刀；裸装要 3～4 刀。
 *     一窝 5 只只用普攻硬打：穿着外圈的粗铁进来掉两三成血（“穿着上一环的装备进来”的正常代价），裸装掉六成。
 *   - 灰疤兽人 220 血：紫晶 / 辉金武器两刀（霜银 + 骑士初阶也是两刀），龙血加上骑士接近一刀；裸装要 4～5 刀。
 *     一窝 4 只只用普攻硬打：一身翠铜掉三成血以上，一身紫晶掉一成左右，一身粗铁很危险，裸装会死。
 *   - 烬鳞龙裔 360 血（第 4 档，新）：辉金 + 骑士中阶起、龙血以上稳定两刀（没有阶位的辉金 2～3 刀）；紫晶三刀，霜银要四刀以上。
 *     一窝 3 只（或 2 只），每下 125。只用普攻站桩打最大的一窝：辉金 + 骑士中阶掉 13%～14%，紫晶 + 骑士初阶掉 34%，
 *     霜银 + 扈从高阶掉六七成（很危险），翠铜以下会死。
 *   - 烬冠禁卫 650 血（第 5 档，新）：星陨 + 领主中阶起两刀，龙血 + 骑士高阶三刀，辉金 + 骑士初阶要四刀，紫晶要五刀以上。
 *     一窝 2～3 只，每下 165、出手也最快（1.3 秒一下）。同样站桩打最大的一窝：星陨 + 领主掉 6%～7%，龙血 + 骑士高阶掉 23%，
 *     辉金 + 骑士高阶掉 39%～49%，紫晶会死。（两档都是先交一个钢刃回旋就只掉几个点的血。）
 *   - 烬冠古龙是真正的首领战：第 1 代一身辉金 + 骑士也要打 20 秒左右，一身霜银以下单挑必死；之后每一代更强。
 *     单只怪里它永远最强（血、每下的伤害都比烬冠禁卫高）。
 *   （具体数字见 __tests__/pve-tuning.test.ts 打印的刀数表和站桩表；狼和灰疤兽人的血比第 2 轮各少 10，
 *     因为翠铜 / 霜银武器比旧的绿 / 蓝武器攻击低一点，不减的话“两刀一只”会变成偶尔三刀。）
 * 怪物很多（1593 只：前三档在上一轮 1006 只的基础上又加了一半，另加两档新怪共 84 只，为的是不用到处找怪；
 * 首领同一时刻仍然只有 1 只）、还会重生，所以不是每只都掉装备（dropChance），整局的装备成长节奏才拉得开。
 *
 * 五条环带从外到内（占地图半径的比例 / 米）：
 *   棘妖 0.68～0.97（204～291）、荒牙狼 0.44～0.68（132～204）、灰疤兽人 0.26～0.44（78～132）、
 *   烬鳞龙裔 0.15～0.26（45～78）、烬冠禁卫 0.07～0.15（21～45）；首领在正中心。出生点在 0.9（270 米），还在棘妖那一环里。
 * 现在是 127 窝棘妖 + 117 窝狼 + 72 窝灰疤兽人 + 24 窝烬鳞龙裔 + 10 窝烬冠禁卫：窝与窝的中心至少隔 16 米，
 * 离出生点至少 24 米（规则在 monsters.ts 的 spawnMonsters，实测间距见 __tests__/monsters.test.ts 打印的表）。
 * 内圈的两条环带很窄（面积只有 1.3 万 / 0.5 万平方米），所以新两档的数量是按“摆得下 16 米间距”定的，不是按倍数定的。
 * 窝挨得近了，站在两窝中间会把两窝一起引来：穿着上一环的装备硬打也死不了，但会掉一大截血
 * （见 __tests__/pve-tuning.test.ts 的“两窝同时上身”）。
 * 全图怪物总数不要超过 MONSTER_TOTAL_BUDGET（重生沿用原来的怪，不会超）。
 * campSizes 的顺序是凑过的：棘妖 [6, 5, 7, 5]、狼 [5, 4] 正好把 729 / 527 只分完，不会剩下一个只有一两只的“残窝”。
 *
 * 掉落安排（品质下标 0 粗铁 … 7 烬冠；前三档的掉率和权重这一轮没有动）：
 *   - 棘妖（最外环）：粗铁为主，约四分之一翠铜，霜银是小惊喜；
 *   - 荒牙狼（第二环）：翠铜 / 霜银为主，一成紫晶，辉金是 1% 的惊喜；
 *   - 灰疤兽人（第三环）：紫晶 / 辉金为主，不到一成龙血；星陨 0.4%、烬冠 0.05%（真正的惊喜）；
 *   - 烬鳞龙裔（第四环）：辉金为主，四分之一龙血，紫晶垫底；星陨 0.6%、烬冠 0.1%；掉率 45%；
 *   - 烬冠禁卫（第五环）：龙血过半，其余多是辉金；星陨 1.5%、烬冠 0.3%；掉率 55%；
 *   - 烬冠古龙（首领）：第 1 代掉 5 件，辉金 / 龙血为主，每件 6.5% 星陨、1.5% 烬冠；之后每一代件数更多、品质更高。
 *   最高两档在普通怪身上仍然是“百里挑一”的惊喜，成批地出只能靠打首领（尤其是后面几代）。
 *   （历史：评审后把最高两档压过一轮，原来首领是 12% / 3%、灰疤兽人 0.6% / 0.1%：死人的装备会通过遗物一路集中到冠军身上，
 *     全图掉多少件星陨 / 烬冠，冠军差不多就能凑到多少件。）
 *
 * 【第 5 轮实测】种子 1～100 共 100 局全 AI，改动前（1006 只、四档、首领不重生）→ 改动后（1593 只、六档、首领换代；
 * “改动后”是 AI 逃跑方向修正之后重新量的，见 bots.ts 的 pickFleeDirection）：
 *   - 每局杀怪 1061 → 1004 只（怪多了但 AI 把时间花在更耐打的里面两环上：棘妖 183 → 181、狼 326 → 323、灰疤兽人 552 → 273，
 *     另有烬鳞龙裔 158、烬冠禁卫 66、首领 1.0 → 3.1 只）；每局掉落 336 → 360 件（品质高了一截）；
 *   - 每局掉落按品质（粗铁 … 烬冠）：39 / 57 / 69 / 90 / 61 / 19 / 1.1 / 0.2 → 40 / 54 / 55 / 70 / 81 / 54 / 4.2 / 1.0；
 *   - 出局的人里记在怪头上的：100 局 1 人 → 10 人（荒牙狼 3、灰疤兽人 2、烬鳞龙裔 2、烬冠禁卫 1、烬冠古龙 2；最早第 192 秒）。
 *     其中 9 个是被别的玩家打残、怪补了最后一下（死前 10 秒掉的血六成以上是人打的）；怪自己打死的只有 1 个（第 654 秒死于首领）。
 *     其余都死于玩家，没人死于凋零风暴。开局 90 秒内：种子 1～1000 没有一个是怪自己打死的（记在怪头上的 3 个都是被人打残后棘妖补的）；
 *   - 首领：每局打死 1.0 → 3.11 只；打死过的最高代数：第 1 代 1 局、第 2 代 10 局、第 3 代 66 局、第 4 代 23 局（没有打到第 5 代的）；
 *   - 冠军：平均品质 5.14 → 5.72；带星陨以上的 57 → 92 人，带烬冠的 14 → 51 人；战力中位 2165 → 2530；阶位几乎都是领主高阶（85 → 98 人）；
 *   - 阶位节奏基本没变（首层中位 48 → 42 秒，领主初阶 291 → 272 秒，打到领主高阶的人 26% → 31%；这一行是逃跑方向修正之前量的，没有重量）。
 * 【可调】maxHp / atk / dropChance / dropRarityWeights：负责模拟层的人按 pve 测试和阶位节奏微调。
 */
export const MONSTER_TIERS: readonly MonsterTierConfig[] = [
  {
    tier: 1, name: '棘妖', count: 729, campSizes: [6, 5, 7, 5], ringInner: 0.68, ringOuter: 0.97,
    maxHp: 60, atk: 10, speed: 4.5, radius: 0.6, attackIntervalSeconds: 1.4, respawnSeconds: 40,
    dropChance: 0.24, dropCount: 1, dropRarityWeights: [0.7, 0.27, 0.03, 0, 0, 0, 0, 0],
  },
  {
    tier: 2, name: '荒牙狼', count: 527, campSizes: [5, 4], ringInner: 0.44, ringOuter: 0.68,
    maxHp: 150, atk: 30, speed: 6, radius: 0.7, attackIntervalSeconds: 1.2, respawnSeconds: 60,
    dropChance: 0.28, dropCount: 1, dropRarityWeights: [0.1, 0.42, 0.36, 0.11, 0.01, 0, 0, 0],
  },
  {
    tier: 3, name: '灰疤兽人', count: 252, campSizes: [3, 4], ringInner: 0.26, ringOuter: 0.44,
    maxHp: 220, atk: 85, speed: 4.2, radius: 1.1, attackIntervalSeconds: 1.5, respawnSeconds: 90,
    dropChance: 0.36, dropCount: 1, dropRarityWeights: [0, 0.04, 0.18, 0.4, 0.2925, 0.083, 0.004, 0.0005],
  },
  {
    tier: 4, name: '烬鳞龙裔', count: 60, campSizes: [3, 2], ringInner: 0.15, ringOuter: 0.26,
    maxHp: 360, atk: 125, speed: 5.2, radius: 1.2, attackIntervalSeconds: 1.4, respawnSeconds: 110,
    dropChance: 0.45, dropCount: 1, dropRarityWeights: [0, 0, 0.05, 0.25, 0.443, 0.25, 0.006, 0.001],
  },
  {
    tier: 5, name: '烬冠禁卫', count: 24, campSizes: [2, 3], ringInner: 0.07, ringOuter: 0.15,
    maxHp: 650, atk: 165, speed: 5, radius: 1.4, attackIntervalSeconds: 1.3, respawnSeconds: 130,
    dropChance: 0.55, dropCount: 1, dropRarityWeights: [0, 0, 0, 0.08, 0.372, 0.53, 0.015, 0.003],
  },
  {
    tier: 6, name: '烬冠古龙', count: 1, campSizes: [1], ringInner: 0, ringOuter: 0,
    maxHp: 4200, atk: 180, speed: 4.8, radius: 2.2, attackIntervalSeconds: 1.8, respawnSeconds: 0,
    dropChance: 1, dropCount: 5, dropRarityWeights: [0, 0, 0, 0, 0.42, 0.5, 0.065, 0.015],
  },
];

/**
 * 首领的“代”（烬冠古龙每次被打死后，等下一次缩圈缩完，在中心再来一只；每一代比上一代强、掉得比上一代好）。
 * 第 1 代就是 MONSTER_TIERS 里写的数值。第 g 代（g 从 1 起）：
 *   - 最大生命 = 基础 × hpMultiplier^(g−1)；攻击 = 基础 × atkMultiplier^(g−1)（四舍五入成整数；移速、体型、出手间隔不变）；
 *   - 掉落件数 = 基础 5 件 + (g−1) × dropCountStep，最多 dropCountMax 件；
 *   - 掉落品质：在上一代的权重上，把每一档 rarityShift 这么大比例的权重挪给高一档（最高档只进不出），
 *     最多挪 rarityShiftMaxSteps 次（再往后的代只是更能打，掉落不再变好，免得烬冠满地都是）。
 *     算出来每件的 [辉金, 龙血, 星陨, 烬冠] 概率大约是：
 *     第 1 代 42 / 50 / 6.5 / 1.5%，第 2 代 33.6 / 48.4 / 15.2 / 2.8%，第 3 代 26.9 / 45.4 / 21.8 / 5.8%，
 *     第 4 代 21.5 / 41.7 / 26.6 / 10.2%，第 5 代起 17.2 / 37.7 / 29.6 / 15.5%。
 *     血 / 攻击：4200 / 180 → 6300 / 234 → 9450 / 304 → 14175 / 395 → 21263 / 514 → 31894 / 668 → 47841 / 869。
 *   - 生成的时刻：某一轮缩圈缩完的那一步，如果首领是死的 → 生成下一代（地图中心在安全区外就改在安全区的圆心）。
 *     一轮缩圈最多生成一只；首领死后没有下一次缩圈了（或者最后一圈已经缩到 0，没有安全区了）就不再有。
 *     缩圈一共 7 轮、最后一轮缩到 0，所以一局最多打到第 7 代。
 *   - 新的一代沿用原来那只怪（同一个 id，仍是 state.monsters 的最后一只），Monster.generation 加 1，并发一条 'boss-spawn' 事件。
 *   100 局全 AI 实测：每局平均打死 3.16 只，多数局打到第 3 代（62%），28% 打到第 4 代，没有打到第 5 代的。
 * 【可调】四个倍数。纯函数 bossGenerationStats / bossDropCount / bossDropRarityWeights / bossRespawnTicks 在 monsters.ts。
 */
export const BOSS_GENERATION = {
  hpMultiplier: 1.5,
  atkMultiplier: 1.3,
  dropCountStep: 1,
  dropCountMax: 8,
  rarityShift: 0.2,
  rarityShiftMaxSteps: 4,
} as const;

/**
 * 怪物重生（按窝）：一窝全死光、过了 respawnSeconds 后，还要同时满足两条才重生：
 *  - 这么多米以内没有活着的玩家（比画面层能看见怪的距离 40 米略大，所以不会在眼前凭空冒出来）；
 *  - 窝离凋零风暴边缘还有 MONSTER_RESPAWN_EDGE_MARGIN 米以上（圈外和马上要被圈吞掉的地方不再重生）。
 * 重生沿用原来的怪（同一个 id 复活），全图怪物总数不会超过开局的数量。
 */
export const MONSTER_RESPAWN_CLEAR_RADIUS = 45;
export const MONSTER_RESPAWN_EDGE_MARGIN = 15;

/**
 * 全图怪物总数的上限：MONSTER_TIERS 的 count 之和（现在是 729 + 527 + 252 + 60 + 24 + 1 = 1593）不能超过它，测试会查。
 * 画面层不是每只怪一个实体（按档位用身体池，只给镜头附近的怪建），但小地图、标签等仍按总数遍历，
 * 改这个数之前要先确认画面层的预算跟得上。
 */
export const MONSTER_TOTAL_BUDGET = 1600;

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
/**
 * 旧地形（2026-12-23 以前的平缓丘陵）的最大高度（米）。游戏已经不用它：只留给金样测试当固定考题（map.ts 的 terrainHeight / generateMap），不要改。
 * 游戏现在用的是下面的 WORLD。
 */
export const TERRAIN_MAX_HEIGHT = 9;

/** 地图上的一个点：[方位角（度，0 = 正北 +Z，往 +X 转；小地图上是逆时针）, 离中心多远（米）]。 */
export type PolarPoint = readonly [degrees: number, distance: number];

export interface WorldRiverConfig {
  readonly name: string;
  /** 从泉眼到入海口（地图边）依次经过的点。水面高度由地形自动推出来，保证一路往低处流。 */
  readonly points: readonly PolarPoint[];
  /** 走不过去的深水有多宽（半宽，米）：[泉眼处, 出口处]。0 = 整条都是浅溪，哪里都能蹚过去。 */
  readonly deepHalfWidth: readonly [number, number];
  /** 看得见的水面比深水每边再宽出多少（米）：岸边一条能踩的浅水。 */
  readonly shallowMargin: number;
}

export interface WorldLakeConfig {
  readonly name: string;
  readonly at: PolarPoint;
  /** 椭圆的两个半轴（米）和转角（度）。 */
  readonly radii: readonly [number, number];
  readonly turn: number;
  /** false = 浅水塘，能走进去。 */
  readonly deep: boolean;
}

export interface WorldHillConfig {
  readonly name: string;
  /** 从哪到哪（同一个点 = 圆丘）、半宽（米）、比四周高多少（米，负数 = 洼地）、顶上平的部分占几成（0 = 圆顶，0.6 = 平顶台地）。 */
  readonly from: PolarPoint;
  readonly to: PolarPoint;
  readonly halfWidth: number;
  readonly rise: number;
  readonly flat: number;
}

/**
 * 世界地形（2026-12-23）：每局都是同一张地形，只有树、石头、废墟和怪的位置随种子变。
 * 高度只影响画面，移动和战斗按平面算；深水是规则：走不进去，只能从桥和浅滩过（见 world-terrain.ts 开头）。
 *
 * 大势：王座在正中最高的平顶上，往外三级台地，一级比一级低，边缘是低地。台地的边不是正圆（见 terraceWobble）。
 * 【可调】改完跑 assets/sim/__tests__/world-*.test.ts：它们守着坡度、桥和浅滩过得去、没有地方被水围死。
 */
export const WORLD = {
  /** 边缘低地的高度（米）。 */
  lowland: 2.4,
  /** 每一级台地：从离中心 outer 米开始往里升，到 inner 米升完，一共升 rise 米。加上 lowland = 王座的高度。 */
  terraces: [
    { outer: 266, inner: 210, rise: 7.6 },
    { outer: 170, inner: 122, rise: 9.4 },
    { outer: 92, inner: 47, rise: 11.6 },
  ],
  /** 台地边缘偏离正圆的程度（占半径的比例）。 */
  terraceWobble: 0.11,
  /** 王座平顶的半径（米）：首领场地 30 米，加上外面那圈断拱和王座。 */
  summitRadius: 43,
  /** 出生点周围多少米是平的、多少米以外恢复原样。 */
  spawnFlat: [15, 46],
  /** 大起伏 / 小起伏：[幅度（米）, 尺寸（米）]。 */
  rolling: [1.7, 52],
  bumps: [0.35, 17],
  hills: [
    { name: '北岭', from: [28, 118], to: [-16, 214], halfWidth: 36, rise: 6.2, flat: 0.1 },
    { name: '西南岗', from: [139, 116], to: [152, 226], halfWidth: 34, rise: 5.2, flat: 0.14 },
    { name: '东南台地', from: [232, 200], to: [238, 214], halfWidth: 42, rise: 6, flat: 0.5 },
    { name: '瞭望丘', from: [58, 214], to: [58, 214], halfWidth: 38, rise: 5.8, flat: 0.24 },
    { name: '东北丘', from: [300, 262], to: [312, 268], halfWidth: 27, rise: 3.6, flat: 0.16 },
    { name: '沉谷', from: [340, 160], to: [334, 186], halfWidth: 28, rise: -3.8, flat: 0.25 },
  ] as readonly WorldHillConfig[],
  /**
   * 岩坎：台地边缘一段段走不上去的矮崖（规则上和深水一样挡路，绕到旁边的缺口或沿着路上去）。从高处往下看，一眼分得清哪边高全靠它。
   * terrace = 沿着哪一级台地的边（terraces 的下标），spans = 从多少度到多少度有。靠近路、水和出生点的部分自动断开。
   * drop = 坎的高度（米）：[朝南（正对镜头）, 朝北（背对镜头，矮一点，免得挡住坎后面的人）]。
   */
  ledges: {
    drop: [3.5, 2.1],
    /** 离坎的中线多近就走不进去（米）；坎顶和坎脚抬高 / 压低的地面往外多远恢复原样（米）。 */
    halfThickness: 1.1,
    skirt: 13,
    /** 离路、水、出生点至少多远；太短的一段不要（米）。 */
    clear: { road: 6.5, water: 9, spawn: 36 },
    shortest: 15,
    spans: [
      { terrace: 0, spans: [[9, 20], [24, 36], [40, 52], [65, 76], [138, 150], [154, 166], [190, 202], [207, 219], [223, 234], [242, 254], [274, 286], [290, 302], [335, 350]] },
      { terrace: 1, spans: [[7, 25], [31, 46], [103, 119], [125, 141], [192, 208], [214, 230], [274, 290], [295, 311], [316, 332], [337, 354]] },
      { terrace: 2, spans: [[22, 46], [88, 112], [120, 142], [150, 172], [188, 210], [218, 240], [258, 286], [296, 322], [330, 356]] },
    ] as readonly { readonly terrace: number; readonly spans: readonly (readonly [number, number])[] }[],
  },
  rivers: [
    {
      name: '烬水',
      points: [[40, 82], [49, 104], [61, 125], [77, 141], [92, 160], [104, 198], [116, 230], [123, 262], [132, 292], [136, 338]],
      deepHalfWidth: [3.4, 5.4],
      shallowMargin: 1.5,
    },
    {
      name: '寒溪',
      points: [[223, 84], [235, 106], [249, 123], [264, 136], [281, 152], [297, 180], [309, 213], [322, 240], [331, 270], [333, 338]],
      deepHalfWidth: [3.2, 5],
      shallowMargin: 1.5,
    },
    {
      name: '芦溪',
      points: [[153, 96], [161, 122], [171, 147], [166, 172], [175, 197], [189, 222], [199, 250], [206, 286], [208, 338]],
      deepHalfWidth: [0, 0],
      shallowMargin: 2.7,
    },
  ] as readonly WorldRiverConfig[],
  lakes: [
    { name: '镜湖', at: [104, 198], radii: [43, 29], turn: 24, deep: true },
    { name: '霜潭', at: [309, 213], radii: [29, 21], turn: -30, deep: true },
    { name: '泽一', at: [175, 197], radii: [15, 10], turn: 40, deep: false },
    { name: '泽二', at: [186, 186], radii: [9, 6.5], turn: 0, deep: false },
    { name: '泽三', at: [167, 207], radii: [8, 5.5], turn: 70, deep: false },
    { name: '泽四', at: [190, 208], radii: [7, 5], turn: 20, deep: false },
    { name: '泽五', at: [178, 219], radii: [8.5, 5], turn: -20, deep: false },
  ] as readonly WorldLakeConfig[],
  /** 湿地的范围：中心、半径（米）。 */
  wetland: { at: [178, 202] as PolarPoint, radius: 45 },
  /** 焦土：王座外一圈，加上古龙吐息烧出来的一道疤。 */
  scorched: { inner: 60, outer: 84, scarFrom: [148, 66] as PolarPoint, scarTo: [143, 176] as PolarPoint, scarHalfWidth: 15 },
  /** 碎石坡：山脊两侧。坡度超过 slope 的地方也露石头。 */
  scree: { from: [26, 128] as PolarPoint, to: [-12, 200] as PolarPoint, halfWidth: 30, slope: 0.33 },
  /** 路：四条上山路（出生点 → 王座）和一条外环路。路和深水相交的地方自动架桥。 */
  roads: [
    [[0, 270], [5, 232], [-4, 196], [6, 160], [-3, 122], [9, 86], [17, 46]],
    [[90, 270], [86, 236], [79, 200], [82, 170], [78, 140], [71, 110], [70, 78], [68, 46]],
    [[180, 270], [183, 238], [180, 206], [176, 178], [180, 148], [176, 114], [181, 80], [180, 46]],
    [[270, 270], [267, 234], [263, 196], [262, 164], [257, 130], [250, 104], [249, 76], [247, 46]],
    [[0, 236], [17, 240], [38, 236], [62, 244], [80, 246], [98, 247], [116, 244], [134, 240], [156, 236], [181, 232], [204, 236], [222, 244], [244, 240], [268, 234], [290, 236], [308, 248], [323, 244], [340, 236], [360, 236]],
  ] as readonly (readonly PolarPoint[])[],
  /** 路面半宽、路肩过渡到多远（米）。 */
  road: { halfWidth: 2.6, shoulder: 14 },
  /** 桥：桥面能走的半宽、比深水每头再长出多少、桥面比水面高多少（米）。 */
  bridge: { halfWidth: 3, overhang: 4.5, clearance: 1.7 },
  /** 浅滩：放在离这些点最近的河段上；半径 = 深水半宽 + extra（米）。 */
  fords: [[52, 110], [90, 156], [130, 284], [238, 110], [287, 160], [330, 268]] as readonly PolarPoint[],
  fordExtra: 4,
  /** 水有多深（米，只管画面）：深水、浅溪和水塘、浅滩、深水边上人还走得到的地方最深多少。 */
  depths: { deep: 2.3, brook: 0.42, ford: 0.24, wade: 0.6 },
  /** 这几个显眼的地方固定有一处大废墟（当地标，认路用）：瞭望丘、东南台地上两处、西南岗、北岭、镜湖边、霜潭边。 */
  ruinSites: [[58, 214], [231, 203], [239, 219], [147, 196], [4, 178], [84, 214], [296, 222]] as readonly PolarPoint[],
  /** 障碍和深水、和路中线之间至少留多宽（米）。 */
  obstacleWaterGap: 2.5,
  obstacleRoadGap: 3.4,
  /** 怪物窝离深水至少多远（米）：一窝的怪站在离中心最多 4.4 米处，还要留出身位。 */
  campWaterGap: 7.5,
} as const;

// ───────────────────────── AI 对手 ─────────────────────────

export const BOT_NAMES = ['布兰德', '赛琳', '托尔格', '艾薇拉', '卡斯托', '奥德里', '梅拉'] as const;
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
 * AI 的战力达到这个数才去打对应档位的怪（下标 = 档位 - 1；最后一个是首领第 1 代），
 * 让 AI 按“一环一环往里 → 首领”的节奏成长，不会刚捡到一把好武器就冲进内圈。
 * 参考（四件同品质、不算词条和阶位）：光身 300、粗铁 459、翠铜 557、霜银 680、紫晶 834、辉金 1028、龙血 1262、星陨 1551。
 * 灰疤兽人 800 ≈ 一身霜银 + 骑士初阶；烬鳞龙裔 1050 ≈ 一身紫晶 + 骑士 / 一身辉金；烬冠禁卫 1400 ≈ 一身辉金 + 骑士高阶 / 一身龙血带阶位；
 * 首领第 1 代 1150 ≈ 一身辉金带一点阶位（首领每下打得不如一窝禁卫疼，只是血厚）。【可调】
 * 战力不够也有放行的时候：缩圈已经进行到第（档位 - 1）轮，圈快把人赶进那一环了，这时不再卡战力（但还是要估算打得过才打）。
 */
export const BOT_TIER_MIN_POWER: readonly number[] = [0, 430, 800, 1050, 1400, 1150];
/**
 * 首领每强一代，AI 去打它的战力门槛加这么多（第 g 代的门槛 = BOT_TIER_MIN_POWER[首领] + (g−1) × 这个数）。
 * 门槛只是“别太早去”的粗筛；真正打不打还要用这一代首领的真实血量 / 攻击估算（botCanKill），所以更强的一代不会被盲目硬上。【可调】
 */
export const BOT_BOSS_MIN_POWER_PER_GENERATION = 250;

// ───────────────────────── AI 对手：搜刮 ─────────────────────────

/**
 * AI 和真人用同一套规则：要走到掉落物旁边停下、按 F、窗口期间不能动不能打。
 * 每看一件装备，AI 要“想”这么多秒才做决定（在 min～max 之间用种子随机数取），这段时间它是站着挨打的。【可调】
 * 低于自动分解门槛的装备不用想（当场分解）。
 */
export const BOT_LOOT_DECISION_SECONDS = { min: 0.6, max: 1 } as const;
/** 最近这么多秒内被【玩家】打过 = “正在被人打”：这时 AI 不去搜刮，已经开着的窗口也会走开（除非是大提升）。 */
export const BOT_LOOT_UNDER_ATTACK_SECONDS = 2.5;
/** “大提升”：换上以后战力至少涨这么大比例（相对当前战力，0～1）。是大提升的话，被人打着也照搜刮。【可调】 */
export const BOT_LOOT_BIG_UPGRADE_FRACTION = 0.12;
/**
 * AI 的自动分解门槛 = 身上四件里最低的品质 − 这个数（没穿满四件时门槛为 0；结果小于 0 按 0）。
 * 例：四件最低是紫晶（3）→ 门槛 2 → 粗铁、翠铜直接分解，霜银及以上才打开窗口比较。
 */
export const BOT_AUTO_DISMANTLE_MARGIN = 1;
/**
 * 正看着一件装备时才挨了别的玩家第一下：只要血量还在这个比例以上，AI 会把【眼前这一件】想完、选完再走
 * （最多再站 BOT_LOOT_DECISION_SECONDS 那么久，这段时间是真的在挨打）；选完后窗口跳到下一件时，还在被打就走开。
 * 血量低于这个比例、或者这件是挨打以后才翻到的，就立刻走开。【可调】
 */
export const BOT_LOOT_FINISH_ITEM_HP_FRACTION = 0.5;
/**
 * 偷袭搜刮的人：对手开着拾取窗口（不能动、不能还手）时，AI 更愿意上去打他。【可调】
 *  - powerRatio：我的战力 ≥ 对手 × 这个比例就敢打（平时是 BOT_ENGAGE_POWER_RATIO）；
 *  - timeFactor：还要求“我砍死他的时间 ≤ 他砍死我的时间 × 这个系数”（平时系数是 0.55 起、随缩圈变大；这里放宽到势均力敌也上）；
 *  - scoreBonus：挑目标时，搜刮的人相当于“近了这么多米”，优先打他。
 * 开局发育期（BOT_PEACE_SECONDS）内不偷袭。对真人和 AI 一视同仁：搜刮就是有风险。
 */
export const BOT_AMBUSH_LOOTER = { powerRatio: 0.75, timeFactor: 1.0, scoreBonus: 8 } as const;

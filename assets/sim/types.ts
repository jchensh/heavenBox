/**
 * 烬冠之争：模拟层的数据结构和对外接口（契约文件）。
 *
 * 设计约束（为以后联机准备）：
 *  - assets/sim/ 下的代码不许 import 引擎、DOM、Math.random、Date：只用纯 TypeScript + 种子随机数。
 *  - 同样的种子 + 同样的每步输入 → 完全相同的结果（确定性）。
 *  - 状态 MatchState 是可以 JSON 序列化的纯数据（不放函数、Map、类实例、undefined 字段）。
 *  - 画面层和 HUD 只读状态和事件，永远不反过来改模拟。
 *
 * 第 3 轮（8 档品质 / 六个战斗属性 / 手动搜刮 / 余烬与阶位）的完整规则说明在 assets/sim/CONTRACT-R3.md，
 * 这个文件只管“数据长什么样、各模块要导出什么”。数值全在 config.ts。
 *
 * 单位约定：
 *  - 名字以 Tick / Ticks 结尾的是“模拟步”（1 步 = 1/60 秒）；绝对时刻用 state.tick 的值，-1 = 从来没有过；
 *  - 六个战斗属性（暴击 / 连击 / 闪避 / 眩晕 / 吸血 / 反击）是 0～1 的小数；
 *  - 距离是米，角度是弧度。
 */

export type Slot = 'weapon' | 'helmet' | 'armor' | 'boots';
/** 品质，8 档：0 粗铁（白） 1 翠铜（绿） 2 霜银（蓝） 3 紫晶（紫） 4 辉金（金） 5 龙血（红） 6 星陨（青） 7 烬冠（彩）。 */
export type Rarity = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
/** “某部位身上的品质”，-1 = 没穿。只给 HUD 显示用（例如“空 → 蓝”）；模拟状态里身上存的是完整的 Item。 */
export type EquippedRarity = -1 | Rarity;

/** 六个战斗属性（= 装备词条的种类）。顺序见 config.ts 的 AFFIX_KINDS。 */
export type AffixKind = 'crit' | 'combo' | 'dodge' | 'stun' | 'lifesteal' | 'counter';

/**
 * 职业（config.ts 的 CLASSES）：cleaver 裁锋（暴击）、bloodpact 血契（吸血）、gale 逐风（速度 / 连击）、mist 雾影（闪避）。
 * Fighter.classId 为 null = 没有职业：规则和没有职业系统时完全一样（旧测试、CLASS_SYSTEM.enabled = false）。
 */
export type ClassId = 'cleaver' | 'bloodpact' | 'gale' | 'mist';

/** 职业的 Q 和大招，每个有自己的编号（画面、音效、图标按它查表）。whirl = 现有的钢刃回旋，归血契。 */
export type ClassSkillId = 'verdict' | 'finale' | 'whirl' | 'crimson-tide' | 'skim' | 'long-gale' | 'mist-blade' | 'thousand-mist';

/** 流派等级：0 = 还没成型，1 / 2 = 主词条过了第一 / 第二道门槛。 */
export type StyleTier = 0 | 1 | 2;

/** 职业机制触发了哪一种：opening 裁锋的第 4 下必暴（含压步后的必暴）、gust 逐风放出满层风势、riposte 雾影的反隙、evade 雾步 / 千雾让一次普攻落空。 */
export type ClassProc = 'opening' | 'gust' | 'riposte' | 'evade';

/** 装备上的一条词条。 */
export interface Affix {
  kind: AffixKind;
  /** 0～1 的小数，已四舍五入到 0.001（0.045 = 4.5%）。 */
  value: number;
}

/** 四项基础属性（装备的“主属性”也用这个形状：这件装备不加的项为 0）。 */
export interface MainStats {
  maxHp: number;
  atk: number;
  def: number;
  /** 米/秒。人物的 Stats 里是最终移速；装备的 main 里是“加多少移速”。 */
  speed: number;
}

/**
 * 人物的最终属性 = 基础属性 + 四件装备 + 阶位加成，六个战斗属性已按上限截断。
 *   atk / def / maxHp =（基础 + 四件装备的主属性之和）×（1 + 阶位 statBonusPercent ÷ 100），四舍五入成整数；
 *   speed = 基础 + 靴子的移速（不吃阶位加成）；
 *   crit … counter = 四件装备上同种词条的数值之和，超过 AFFIXES[kind].cap 就取 cap（不吃阶位加成）。
 */
export interface Stats extends MainStats {
  /** 暴击率：造成伤害时暴击的概率（暴击伤害 × CRIT_DAMAGE_MULTIPLIER）。 */
  crit: number;
  /** 连击率：一次普攻之后立刻再打一下的概率。 */
  combo: number;
  /** 闪避率：完全躲开一次普攻（含怪物的攻击）的概率。 */
  dodge: number;
  /** 眩晕率：普攻命中时让目标眩晕的概率。 */
  stun: number;
  /** 吸血：造成的伤害里有这么大比例变成自己的生命。 */
  lifesteal: number;
  /** 反击率：被普攻打中时立刻还一下的概率。 */
  counter: number;
}

/**
 * 一件装备（完整数据，不可变：生成以后任何字段都不再改，换手、进包、上身都是同一个对象的数据）。
 * 由 items.ts 的 rollItem 生成；地上的散件、遗物里的、身上穿的都是这个结构。
 */
export interface Item {
  /** 本局内唯一的编号（MatchState.nextItemUid 发号，从 1 开始）。HUD 用它判断“窗口里换了一件”。 */
  uid: number;
  slot: Slot;
  rarity: Rarity;
  /** 已经掷好的主属性（含同品质浮动）；这个部位不加的项为 0。 */
  main: MainStats;
  /** 词条，0～4 条，种类互不重复；顺序 = 抽出来的顺序。 */
  affixes: Affix[];
  /**
   * 评分 = 这件装备单独贡献的战力（扈从初阶、不考虑属性上限时），整数：
   *   round(main.atk×2 + main.def×2 + main.maxHp÷5 + main.speed×50 + Σ 词条数值×对应权重)，权重见 POWER_WEIGHTS。
   * 只用来给玩家一个“这件值多少”的直观数字和排序；真正换不换要看 previewReplace 算出来的战力变化
   *（那个才考虑了阶位加成和属性上限）。
   */
  score: number;
}

/** 身上的四件装备，下标顺序同 SLOTS：weapon, helmet, armor, boots；null = 没穿。 */
export type Gear = [Item | null, Item | null, Item | null, Item | null];

/** 攻击/锁定的目标：玩家或怪物。 */
export type TargetKind = 'none' | 'fighter' | 'monster';

/** AI 当前在干什么（只有 AI 用；真人为 'human'）。画面层可以拿来调试显示。'loot' = 正走向掉落物 / 遗物，或正在搜刮。 */
export type BotGoal = 'human' | 'farm' | 'loot' | 'fight' | 'flee' | 'rotate' | 'idle';

/** 可以搜刮的东西有两种：地上的散件（MatchState.loot）和玩家死后掉的遗物（MatchState.bags）。 */
export type LootSourceKind = 'loot' | 'bag';

/** 对比窗口里的选择。'none' = 这一步没选。 */
export type LootChoice = 'none' | 'replace' | 'dismantle';

/**
 * “正在搜刮”的状态（Fighter.looting；null = 窗口没开）。全部规则见 CONTRACT-R3.md 第 3 节。
 * 窗口开着期间：不能移动、不普攻、不能冲刺 / 钢刃回旋；挨打不关窗；一有“新的”移动输入就关窗。
 */
export interface LootingState {
  /** 正在看的这件装备在哪：地上的散件，还是遗物里。 */
  sourceKind: LootSourceKind;
  /** 散件的 Loot.id 或遗物的 LootBag.id。 */
  sourceId: number;
  /** 正在看的这件装备的 uid（遗物里靠它认是哪一件）。 */
  itemUid: number;
  /** 这次窗口是哪一步打开的（按 F 那一步；自动跳到下一件时不变）。 */
  windowOpenTick: number;
  /** 当前这一件是哪一步开始显示的。 */
  itemTick: number;
  /**
   * 到这一步（含）才接受 lootChoice，之前的选择被忽略：
   *   真人 = itemTick + LOOT_HUMAN_DECISION_GUARD_SECONDS 对应的步数（防连按误触）；
   *   AI   = itemTick + BOT_LOOT_DECISION_SECONDS 范围内随机的步数（AI 的“思考时间”，期间站着挨打）。
   */
  decideTick: number;
  /**
   * “移动关窗”是否已经上膛。
   * 按 F 的那一步如果还按着方向（或鼠标还按着），先是 false：这时的移动输入被无视（人站住不动），不会关窗；
   * 等出现过一步“没有移动输入”之后变成 true；此后任何一步有移动输入就立刻关窗，并且那一步照常移动。
   */
  moveArmed: boolean;
  /** 窗口打开以来最近一次受到伤害是哪一步（-1 = 还没挨过打）。HUD 用它让窗口闪红。 */
  lastHitTick: number;
  /** 这次窗口已经处理了几件（替换 + 分解 + 自动分解都算）。 */
  handled: number;
}

/** 正在前摇（还没打出来的 Q / 大招）。方向在开始的那一步锁死；放出来的那一步按【当时的位置】和这个方向判定打中谁。 */
export interface CastState {
  skill: ClassSkillId;
  /** true = 这是大招。 */
  ult: boolean;
  /** 归一化的方向（世界坐标）。圆形的技能也有，画面用它摆朝向。 */
  dirX: number;
  dirZ: number;
  /** 还剩几步放出来；一共几步（画面和 HUD 算进度：1 − ticks ÷ totalTicks）。 */
  ticks: number;
  totalTicks: number;
}

/**
 * 职业相关的全部对局状态（纯数据）。没有职业的人也有这一份，全是初始值，任何规则都不会去动它。
 * 以 Ticks 结尾的都是“还剩多少步”，在每步开头和别的冷却一起减 1。
 */
export interface ClassState {
  /** 流派等级，由 stats 算出（refreshFighterStats 里更新），不用自己维护。 */
  tier: StyleTier;
  /** 战意 0～CLASS_SYSTEM.furyMax。满了、而且已经是骑士以上，下一次 Q 就是大招。 */
  fury: number;
  /** 正在前摇；null = 没有。 */
  cast: CastState | null;
  /** 空格还存着几次（只有逐风上限是 2，其他人是 1）和下一次存好还剩多少步（存满时为 0）。skillCdTicks[0] 仍然是“还要多少步才能用”。 */
  dashCharges: number;
  dashRechargeTicks: number;
  /** 这一次冲刺已经穿过了哪些人 / 怪（血影冲用；玩家记 -1 - id，怪记 id）。 */
  dashTouched: number[];
  /** 最近一次放出 Q / 大招是哪个技能、第几步（''/-1 = 没放过）。画面选动作用。 */
  lastSkill: ClassSkillId | '';
  lastSkillTick: number;
  /** 裁锋·破绽：正在数哪个目标、已经打中几下（0～3，下一下是第 4 下时必暴）、最近打中是第几步。 */
  openingKind: TargetKind;
  openingId: number;
  openingHits: number;
  openingTick: number;
  /** 裁锋·压步：这么多步内下一次普攻必暴。 */
  sureCritTicks: number;
  /** 血契·护盾：还剩多少生命值。 */
  shield: number;
  /** 血契·赤潮：还剩多少步。 */
  tideTicks: number;
  /** 逐风·风势：0～3（带小数，跑动累加）。 */
  gust: number;
  /** 逐风·长风：还剩多少步。 */
  galeTicks: number;
  /** 雾影·反隙：这么多步内下一次普攻加伤而且必中。 */
  riposteTicks: number;
  /** 雾影·雾步：这么多步内挨的下一次普攻必定落空。 */
  evadeTicks: number;
  /** 雾影·千雾：还剩多少步。 */
  mistTicks: number;
  /** 中了重创（治疗减半）/ 减速，还剩多少步；slowFraction = 移速减掉的比例（0～1）。任何人都可能中，和自己是什么职业无关。 */
  woundTicks: number;
  slowTicks: number;
  slowFraction: number;
  /** 血契·赤潮：最近一次跳是第几步（-1 = 没有）。规则自己不看，给画面和统计认“这一下是赤潮的跳”。 */
  tideHitTick: number;
  /** 我最近一次用普攻（含连击）出手打的是哪个玩家（-1 = 没有）、第几步：真人的自动普攻靠它认“我正在打谁”，技能顺带扫到的人不算。 */
  foeId: number;
  foeTick: number;
}

export interface Fighter {
  /** 0～7。0 号默认是真人玩家。 */
  id: number;
  name: string;
  isBot: boolean;
  /** 职业；null = 没有。整局不变。 */
  classId: ClassId | null;
  /** 职业的对局状态。 */
  cls: ClassState;
  /** 自动分解时，带本职业主词条的装备留下来看（默认 true；没有职业时不起作用）。 */
  autoKeepMain: boolean;
  alive: boolean;
  x: number;
  z: number;
  /** 面向（弧度）。0 = 朝 +Z，逆时针为正：前方向量 = (sin yaw, cos yaw)。 */
  yaw: number;
  /** 这一步的实际移动速度（米/秒），画面层用来播走路动作。 */
  moveSpeed: number;
  hp: number;
  /** 最终属性（基础 + 装备 + 阶位，战斗属性已截断到上限）。gear / realmLevel 一变就要重算（refreshFighterStats）。 */
  stats: Stats;
  /** 战力：由 stats 按 POWER_WEIGHTS 算出，已包含六个战斗属性和阶位加成。 */
  power: number;
  /** 身上的四件装备（完整 Item 或 null），下标顺序同 SLOTS。死亡后全部变成 null（装备进了遗物），stats / power 保留死前的数值。 */
  gear: Gear;
  /** 累计余烬（只增不减；只来自分解装备）。死亡后保留，结算界面可以展示。 */
  exp: number;
  /** 阶位层数 0～8（= REALMS 的下标）。永远等于“exp 能达到的最高一层”。 */
  realmLevel: number;
  /** 自动分解门槛 0～7：按 F 时品质低于它的装备直接分解；0 = 关。见 AUTO_DISMANTLE_DEFAULT。 */
  autoDismantleBelow: number;
  /** 正在搜刮的状态；null = 没在搜刮。死亡时清成 null。 */
  looting: LootingState | null;
  /** 眩晕还剩多少步（> 0 时不能移动 / 普攻 / 放技能 / 按 F 开窗；已经开着的窗口不受影响，照样能选）。 */
  stunTicks: number;
  /** 眩晕免疫还剩多少步（> 0 时不会被晕）。被晕的那一步设成“眩晕步数 + 免疫步数”。 */
  stunImmuneTicks: number;
  kills: number;
  monsterKills: number;
  /** 普攻冷却还剩多少步。 */
  attackCdTicks: number;
  /** 两个技能的冷却还剩多少步：[冲刺, 钢刃回旋]。 */
  skillCdTicks: [number, number];
  /** 冲刺还剩多少步（> 0 时免疫伤害并按 dashDx/dashDz 位移）。 */
  dashTicks: number;
  dashDx: number;
  dashDz: number;
  /** 当前普攻目标。搜刮期间和眩晕期间为 'none'。 */
  targetKind: TargetKind;
  targetId: number;
  /** 最近一次受伤或出手是第几步（脱战回血用）。被闪避掉的攻击也算“出手 / 被打”。 */
  lastCombatTick: number;
  /** 最近一次出手（普攻或技能命中）的步数，画面层播攻击动作；-1 = 还没出过手。 */
  lastAttackTick: number;
  /** 最近一次放钢刃回旋的步数；-1 = 没放过。 */
  lastWhirlwindTick: number;
  /**
   * 最近一次打到我的“玩家”是谁（-1 = 还没被玩家打过）、是第几步、他连着打了我几下
   * （换了人、或者两下之间隔了 FIGHTER_HOSTILE_SECONDS 以上，就从 1 重新数）。
   * 自动选目标（被打了才优先还手）和 AI 判断“他是真要打我，还是路过蹭了一下”都看这三个数。
   * 被我闪避掉的那一下也算他打了我。
   */
  lastAttackerId: number;
  lastAttackerTick: number;
  lastAttackerHits: number;
  /** 当前是否在安全区外。 */
  outsideCircle: boolean;
  /** 死亡时的步数；活着为 -1。 */
  deathTick: number;
  /** 最终名次（1 = 吃鸡）；还活着且比赛没结束时为 0。 */
  rank: number;
  /** 被谁杀的（玩家名、怪物名或 '凋零风暴'）；活着为空串。 */
  killedBy: string;
  goal: BotGoal;
  /** AI 内部记忆（目标点、卡住计时等）。纯数据。真人也保留这个字段但不用。 */
  brain: BotBrain;
}

/**
 * AI 的内部记忆。这是模拟层自己的东西：画面层和 HUD 不要读它（只读 Fighter.goal）；
 * 负责模拟层的人可以按需要往里加字段（保持纯数据，并在 createMatch 里给初值）。
 */
export interface BotBrain {
  /** 下一次重新决策的步数。 */
  nextThinkTick: number;
  goalX: number;
  goalZ: number;
  /** 正在追的目标（怪物 id、玩家 id、掉落物 id 或遗物 id，取决于 goal 和 goalLootKind）；-1 = 无。 */
  goalId: number;
  /** goal === 'loot' 时，goalId 指的是散件还是遗物。 */
  goalLootKind: LootSourceKind;
  /** 上次记录的位置和步数，用来判断是否卡住。 */
  stuckX: number;
  stuckZ: number;
  stuckTick: number;
  /** 绕障碍时的偏转方向：-1 / 0 / 1。 */
  detour: number;
  detourUntilTick: number;
  /** 目标隔着深水时先往哪走（桥头、浅滩口、岸边的拐角）；routeTick = 下一次重新找路的步数。 */
  routing: boolean;
  routeX: number;
  routeZ: number;
  routeTick: number;
  /** 以下只有有职业的 AI 用。躲预警：正在盯着哪一次前摇（开始的步数 × 人数 + 谁放的，-1 = 没有）；第几步开始躲（-1 = 没反应过来）。 */
  dodgeKey: number;
  dodgeTick: number;
  /** 大招最近一次“还没满，或者身边有要打的人”是第几步：从它起算，太久没碰上人就拿来清怪。 */
  ultIdleTick: number;
  /** 大招最近一次“还没满，或者对手不在眼前”是第几步：从它起算，等好时机等太久就直接放。 */
  ultHoldTick: number;
  /** 逐风绕着目标往哪边跑：1 / -1。 */
  orbit: number;
  /** 上一次换目标是第几步：刚换过就先不换（急事除外）。 */
  keepTick: number;
  /** 逃跑：正往哪个方向跑（单位向量），从第几步起是这个方向。 */
  fleeX: number;
  fleeZ: number;
  fleeTick: number;
}

/** 怪物档位：1～5 是普通怪（越大越强、越靠中心），6（config.ts 的 BOSS_TIER）是首领。 */
export type MonsterTier = 1 | 2 | 3 | 4 | 5 | 6;

export interface Monster {
  id: number;
  tier: MonsterTier;
  /**
   * 第几代（从 1 起）。只有首领会变：每次被打死后等下一次缩圈缩完，同一只怪（同一个 id）作为下一代复活，
   * 这个数加 1，maxHp / atk 按 config.ts 的 BOSS_GENERATION 变强。普通怪恒为 1（按窝重生不算换代）。
   */
  generation: number;
  alive: boolean;
  x: number;
  z: number;
  yaw: number;
  moveSpeed: number;
  hp: number;
  maxHp: number;
  atk: number;
  speed: number;
  radius: number;
  homeX: number;
  homeZ: number;
  /** 正在追的玩家 id；-1 = 没有目标（待机或回家）。 */
  targetFighterId: number;
  returning: boolean;
  attackCdTicks: number;
  lastAttackTick: number;
  deathTick: number;
  /** 眩晕还剩多少步（> 0 时不移动、不攻击）。首领不吃眩晕（BOSS_STUN_IMMUNE）。重生时清零。 */
  stunTicks: number;
  /** 眩晕免疫还剩多少步，规则同 Fighter。重生时清零。 */
  stunImmuneTicks: number;
}

/** 地上的一件散装备（怪物掉的）。带一根按品质上色的光柱。 */
export interface Loot {
  id: number;
  /** false = 已经被人替换走或分解掉了。 */
  alive: boolean;
  x: number;
  z: number;
  item: Item;
}

/**
 * 遗物：玩家死亡时掉的一个包，里面是他身上的全部装备（不再散落成好几件）。
 * 可以分几次搜刮（没处理的留在包里），谁都能搜刮；包空了就消失（alive = false）。
 * 死的时候身上一件都没有 → 不掉包。
 */
export interface LootBag {
  id: number;
  /** false = 包已经空了。 */
  alive: boolean;
  x: number;
  z: number;
  /** 这是谁的包。 */
  ownerId: number;
  ownerName: string;
  /** 还在包里的装备，顺序 = 武器、头盔、铠甲、靴子里他有的那些；拿走 / 分解一件就从数组里删掉一件。 */
  items: Item[];
}

export type ObstacleKind = 'tree' | 'rock' | 'ruin';

export interface Obstacle {
  kind: ObstacleKind;
  x: number;
  z: number;
  /** 碰撞半径（米）。 */
  r: number;
  /** 画面用：外观缩放和朝向的随机量，0～1。 */
  variant: number;
}

export interface SpawnPoint {
  x: number;
  z: number;
}

export interface GameMap {
  seed: number;
  radius: number;
  obstacles: Obstacle[];
  spawnPoints: SpawnPoint[];
  /** 'world' = 世界地形：有高低、有河有湖，深水走不进去（world-terrain.ts）。不写 = 旧的平缓丘陵，没有水（只有测试还在用）。 */
  terrain?: 'world';
}

export interface CircleState {
  /** 已经开始过几轮缩圈：0 = 还没开始缩，7 = 最后一轮已开始。 */
  phase: number;
  /** 圆心固定在地图中心。 */
  cx: number;
  cz: number;
  /** 当前安全区半径（米），缩圈过程中每步变化。 */
  radius: number;
  /** 本轮缩圈的起始/目标半径；不在缩时两者都等于 radius 和下一轮目标。 */
  fromRadius: number;
  /** 下一次（或正在进行的这次）缩圈缩到多大。全部缩完后为 0。 */
  toRadius: number;
  shrinking: boolean;
  /** 距离下一次状态变化（开始缩 / 缩完）还有多少步；全部缩完后为 0。 */
  ticksToNextChange: number;
  /** 当前圈外每秒掉最大生命的百分比。 */
  damagePercentPerSecond: number;
}

/** 王冠决战走到哪一步：预告（风暴不动）→ 收拢到决战场 → 停住 → 最后合拢 → 已合拢到 0。 */
export type ShowdownStage = 'warning' | 'shrink' | 'hold' | 'close' | 'closed';

/**
 * 王冠决战（只剩两名存活者时开始，见 config.ts 的 SHOWDOWN 和 showdown.ts）。
 * 几个时刻在开始的那一步就全部定好了，之后安全区只由“现在是第几步”决定。
 */
export interface ShowdownState {
  /** 从哪一步开始的（= 预告开始）。 */
  startTick: number;
  /** 最后两人的 id（从小到大）。 */
  fighterIds: [number, number];
  stage: ShowdownStage;
  /** 开始时的安全区半径，和决战场的半径（开始时已经比决战场小，就用开始时的）。 */
  fromRadius: number;
  arenaRadius: number;
  /** 开始收拢 / 收到决战场 / 开始最后合拢 / 合拢完 各是第几步。 */
  shrinkTick: number;
  holdTick: number;
  closeTick: number;
  closedTick: number;
}

/**
 * 每个玩家每一步的输入。联机时这就是要在网络上传的东西。
 * dash / whirlwind / interact / lootChoice 都是“这一步按了一下”（边沿触发）：按住不放只算第一步。
 */
export interface FighterInput {
  /** 世界坐标系下想移动的方向（不要求归一化；长度 > 1 会被截到 1；(0,0) = 不动）。搜刮时的移动输入 = 关窗（见 LootingState.moveArmed）。 */
  moveX: number;
  moveZ: number;
  /** 按下了技能键（这一步触发一次；冷却中、眩晕中、搜刮中会被忽略）。 */
  /** dash = 空格；whirlwind = Q（字段名是旧的）：有职业时按的是本职业的空格 / Q，战意满了 Q 就是大招。 */
  dash: boolean;
  whirlwind: boolean;
  /**
   * 按了拾取键（F）：没在搜刮、没被晕、没在冲刺时，对够得着的（LOOT_INTERACT_RADIUS 内）最近一件掉落物 / 遗物开始搜刮。
   * 够得着的范围内什么都没有、或者窗口已经开着 → 忽略。
   */
  interact: boolean;
  /** 对比窗口里的选择：'replace' 替换 / 'dismantle' 分解 / 'none' 没选。窗口没开或还没到 decideTick → 忽略。 */
  lootChoice: LootChoice;
  /**
   * 修改自动分解门槛（0～7 的整数；0 = 关）。不给（undefined）= 不改。越界的值会被截到 0～AUTO_DISMANTLE_MAX。
   * 这是“设置”，不是按键：画面层只在玩家改了设置、以及每局第一步时带上它。
   */
  autoDismantleBelow?: number;
  /** 修改“带本职业主词条的不自动分解”。不给 = 不改。和 autoDismantleBelow 一样是设置，不是按键。 */
  autoKeepMain?: boolean;
}

/** 一次伤害结算附带的战斗属性结果（'attack' 事件上的六个字段）。 */
export interface AttackFlags {
  /** 这一下暴击了（damage 已经乘过暴击倍数）。 */
  crit: boolean;
  /** 这一下被目标闪避了：damage = 0，其余标记全为 false / 0。 */
  dodged: boolean;
  /** 这一下本身是“连击”多打出来的那一下。 */
  combo: boolean;
  /** 这一下本身是“反击”打出来的那一下（attacker = 反击的人）。 */
  counter: boolean;
  /** 这一下把目标打晕了。 */
  stun: boolean;
  /** 这一下让攻击者吸血回了多少生命（0 = 没有吸血；按实际回的量算，满血时为 0）。 */
  lifesteal: number;
}

/**
 * 模拟在一步里产生的事件，给画面（特效/音效）和 HUD（击杀播报/飘字）用。
 * 事件里出现的 Item / Stats 都是当时的拷贝或不可变数据，拿去直接用，不要改。
 * 第 3 轮：去掉了 'loot-pickup'（不再有自动拾取）；新增 bag-drop / loot-open / loot-replace / loot-dismantle /
 * loot-taken-by-other / loot-close / exp-gain / realm-up；'attack' 多了 AttackFlags；'loot-drop' 多了 killerFighterId；
 * 'fighter-death' 多了 bagId。一步之内事件的先后顺序见 CONTRACT-R3.md 第 6 节。
 */
export type SimEvent =
  | ({ type: 'attack'; attackerKind: 'fighter' | 'monster'; attackerId: number; targetKind: 'fighter' | 'monster'; targetId: number; damage: number; x: number; z: number; skill: boolean } & AttackFlags)
  | { type: 'whirlwind'; fighterId: number; x: number; z: number }
  | { type: 'dash'; fighterId: number; x: number; z: number }
  /** 死的是首领（tier === BOSS_TIER）时，它是第几代看 state.monsters[monsterId].generation（要到下一代出现时才会加 1）。 */
  | { type: 'monster-death'; monsterId: number; tier: number; killerFighterId: number; x: number; z: number }
  /**
   * 新一代首领出现了（上一代被打死后，下一次缩圈缩完的那一步，在一步的最后发）。
   * monsterId 和上一代相同（首领永远是最后一只怪）；generation ≥ 2；maxHp / atk 是这一代的数值。
   * 同一步里一定先有一条 circle-shrink-end。
   */
  | { type: 'boss-spawn'; monsterId: number; generation: number; x: number; z: number; maxHp: number; atk: number }
  /** bagId = 他掉的遗物（-1 = 身上没装备，没掉包）。 */
  | { type: 'fighter-death'; fighterId: number; killerKind: 'fighter' | 'monster' | 'circle'; killerId: number; killerName: string; rank: number; x: number; z: number; bagId: number }
  /** 怪物掉了一件散装备。killerFighterId = 打死那只怪的人。 */
  | { type: 'loot-drop'; lootId: number; item: Item; x: number; z: number; killerFighterId: number }
  /** 玩家死亡掉了一个遗物。bestRarity = 包里最高的品质（光柱颜色）。 */
  | { type: 'bag-drop'; bagId: number; ownerId: number; itemCount: number; bestRarity: Rarity; x: number; z: number }
  /** 对比窗口显示了一件装备。first = true：按 F 新开的窗口；false：处理完上一件后自动跳到的下一件。 */
  | { type: 'loot-open'; fighterId: number; sourceKind: LootSourceKind; sourceId: number; itemUid: number; first: boolean }
  /**
   * 选了“替换”：穿上 item，换下来的 replaced（null = 原来没穿）当场分解成 expGained 点余烬（没有旧装备为 0）。
   * power / stats 的前后值只反映“换装备”这一下；如果余烬导致升阶位，变化在紧跟着的 realm-up 事件里
   *（所以 本事件.powerAfter === 后面第一个 realm-up.powerBefore）。
   */
  | { type: 'loot-replace'; fighterId: number; sourceKind: LootSourceKind; sourceId: number; item: Item; replaced: Item | null; expGained: number; powerBefore: number; powerAfter: number; statsBefore: Stats; statsAfter: Stats }
  /** 一件装备被分解成 exp 点余烬。auto = true：因为低于自动分解门槛被直接分解的（没开窗口）。 */
  | { type: 'loot-dismantle'; fighterId: number; sourceKind: LootSourceKind; sourceId: number; item: Item; exp: number; auto: boolean }
  /** fighterId 正在看的那件装备被 byFighterId 先处理掉了（“已被拿走”）。紧接着是 loot-open（跳到下一件）或 loot-close。 */
  | { type: 'loot-taken-by-other'; fighterId: number; byFighterId: number; item: Item }
  /**
   * 窗口关了。reason：'moved' 自己动了；'done' 够得着的都处理完了（或剩下的被别人拿光了）；
   * 'dead' 死了；'out-of-reach' 被挤出了 LOOT_KEEP_RADIUS。
   */
  | { type: 'loot-close'; fighterId: number; reason: 'moved' | 'done' | 'dead' | 'out-of-reach' }
  /** 得到余烬（每次分解一条，包含替换时分解旧装备的那一次）。exp / realmLevel 是加完之后的值。 */
  | { type: 'exp-gain'; fighterId: number; amount: number; source: 'dismantle' | 'replace'; exp: number; realmLevel: number }
  /** 升了一层阶位（一次升几层就发几条，从低到高）。major = true：这一下跨了大阶位（扈从 → 骑士、骑士 → 领主）。 */
  | { type: 'realm-up'; fighterId: number; level: number; major: boolean; powerBefore: number; powerAfter: number; statsBefore: Stats; statsAfter: Stats; x: number; z: number }
  | { type: 'circle-shrink-start'; phase: number; toRadius: number }
  | { type: 'circle-shrink-end'; phase: number; radius: number }
  /**
   * 王冠决战进入了新的一步（第一条一定是 'warning'，在只剩两人之后的下一个模拟步发）。
   * radius = 现在的安全区半径，toRadius = 接下来要收到多大，seconds = 这一步持续多少秒（'closed' 为 0）。
   * 决战期间不再发 circle-shrink-start / circle-shrink-end。
   */
  | { type: 'showdown'; stage: ShowdownStage; fighterIds: [number, number]; radius: number; toRadius: number; seconds: number }
  /** 有职业的人开始放 Q / 大招（前摇开始）。seconds = 前摇多久。画面在这时亮出预警，HUD 响一声。 */
  | { type: 'cast-start'; fighterId: number; skill: ClassSkillId; ult: boolean; x: number; z: number; dirX: number; dirZ: number; seconds: number }
  /** 放出来了（判定伤害的那一步，排在它打出的 attack 事件前面）。x / z = 出手的位置。 */
  | { type: 'cast-release'; fighterId: number; skill: ClassSkillId; ult: boolean; x: number; z: number; dirX: number; dirZ: number }
  /** 前摇被打断了（被晕、死了）：预警收起来。 */
  | { type: 'cast-cancel'; fighterId: number; skill: ClassSkillId; ult: boolean }
  /** 职业机制触发了一次（见 ClassProc）。x / z = 目标的位置（evade 时是躲开的人自己的位置）。 */
  | { type: 'class-proc'; fighterId: number; proc: ClassProc; x: number; z: number }
  /** 战意攒满了，下一次 Q 是大招。 */
  | { type: 'ult-ready'; fighterId: number }
  /** 流派等级变了（换装备以后；from < to = 成型了，from > to = 掉下来了）。 */
  | { type: 'style-tier'; fighterId: number; from: StyleTier; to: StyleTier }
  | { type: 'match-end'; winnerId: number };

export interface MatchState {
  seed: number;
  /** 已经模拟了多少步。时间（秒）= tick / TICKS_PER_SECOND。 */
  tick: number;
  phase: 'running' | 'finished';
  /** 冠军 id；没结束为 -1。 */
  winnerId: number;
  map: GameMap;
  fighters: Fighter[];
  monsters: Monster[];
  /** 地上的散件，只增不删（alive=false 表示已被处理掉），所以下标 = id。 */
  loot: Loot[];
  /** 遗物，只增不删（alive=false 表示已空），所以下标 = id。 */
  bags: LootBag[];
  /** 下一件装备的 uid（从 1 开始，每生成一件加 1）。 */
  nextItemUid: number;
  circle: CircleState;
  /** 王冠决战；还没到最后两人为 null。开始以后 circle 由它推进，不再看缩圈时间表。 */
  showdown: ShowdownState | null;
  /** 随机数发生器的内部状态（一个 32 位无符号整数）。 */
  rngState: number;
  /** 最近一次 stepMatch 产生的事件；每步开头清空。 */
  events: SimEvent[];
}

export interface CreateMatchOptions {
  seed: number;
  /** 真人玩家数量，占用 id 0..humanCount-1，其余是 AI。默认 1；传 0 = 全是 AI（测试 / 观战）。 */
  humanCount?: number;
  /** 真人玩家的名字；缺省用“玩家N”。 */
  humanNames?: readonly string[];
  /**
   * 'auto' = 每个人都有职业：真人按 humanClasses，其余的名额按种子分（每个职业最多 CLASS_SYSTEM.perMatch 人）。
   * 不给或 'none' = 都没有职业，规则和以前完全一样。分职业不消耗对局的随机数，所以同一个种子的地图、出生点、怪物不受影响。
   */
  classes?: 'none' | 'auto';
  /** 真人选的职业（下标 = 玩家 id）；null / 不给 = 也按种子分。 */
  humanClasses?: readonly (ClassId | null)[];
}

// ───────────────────────── 只读查询的返回值（模拟层算好，画面层 / HUD 桥直接用） ─────────────────────────

/** “如果现在把这件换上会怎样”。纯计算，不改任何状态。 */
export interface ReplacePreview {
  /** 身上同部位现在穿的（null = 没穿）。 */
  equipped: Item | null;
  statsBefore: Stats;
  /** 换上之后的最终属性（已考虑阶位加成和属性上限；不包含旧装备分解的余烬可能带来的升阶位）。 */
  statsAfter: Stats;
  powerBefore: number;
  powerAfter: number;
  /** 选“替换”能得多少余烬（= 旧装备的分解余烬；没有旧装备为 0）。 */
  replaceExp: number;
  /** 选“分解”能得多少余烬（= 这件装备的分解余烬）。 */
  dismantleExp: number;
}

/** “如果现在选替换 / 分解，结算完是什么样”：余烬、晋升、战力都算上（结算预演，见 settle.ts）。 */
export interface ChoicePreview {
  /** 得到多少余烬（替换 = 旧装备分解的，没有旧装备为 0；分解 = 这件装备的）。 */
  exp: number;
  /** 阶位层数：现在 / 结算完（余烬够了会当场晋升，可能连升几层）。 */
  realmBefore: number;
  realmAfter: number;
  /** 战力：现在 / 结算完（已含装备变化和晋升的加成）。 */
  powerBefore: number;
  powerAfter: number;
  /** 结算完的最终属性。 */
  statsAfter: Stats;
}

/** 够得着的范围里的一件可搜刮的装备。 */
export interface LootTarget {
  sourceKind: LootSourceKind;
  sourceId: number;
  item: Item;
  /** 人到这个散件 / 遗物的距离（米）。 */
  distance: number;
  /** sourceKind === 'bag' 时是包主人的名字，否则为空串。 */
  ownerName: string;
}

/** 某个人此刻“够得着”的全部掉落（LOOT_INTERACT_RADIUS 内的散件 + 遗物里的每一件）。 */
export interface LootReach {
  /** 一共多少件（遗物按里面的件数算；包含窗口里正在看的那一件）。 */
  count: number;
  /** 现在按 F 会先处理的那一件（不考虑自动分解门槛）；什么都够不着为 null。 */
  nearest: LootTarget | null;
  /** 够得着的里面最高的品质；什么都够不着为 -1。 */
  bestRarity: EquippedRarity;
}

/** 阶位进度。 */
export interface RealmProgress {
  /** 0～8。 */
  level: number;
  /** 在当前这一层里已经攒了多少余烬。 */
  expInto: number;
  /** 当前这一层升到下一层一共要多少余烬；已是最高层为 0。 */
  expSpan: number;
  /** expInto ÷ expSpan，0～1；已是最高层恒为 1。 */
  fraction: number;
}

/*
 * 对外接口。下面每个函数都必须按这里的签名从指定文件导出，并且全部从 assets/sim/index.ts 再导出一次。
 * 画面层请统一从 '../sim/index.ts' 引入函数（类型从 types.ts、数值从 config.ts 引也可以）。
 * 标了“纯”的函数不改任何状态、不消耗随机数，可以在画面层随便调用。
 *
 * ── assets/sim/match.ts ──
 *
 *   createMatch(options: CreateMatchOptions): MatchState
 *   stepMatch(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void
 *       —— 推进一步（1/60 秒），原地修改 state；inputs[i] 是 i 号玩家这一步的输入，
 *          AI 的输入由模拟自己算（传入的会被忽略）；真人没给输入就当作 NO_INPUT。
 *          一步里的固定顺序（CONTRACT-R3.md 第 2 节）：
 *          冷却和眩晕倒数 → 缩圈 → AI 出输入 → 搜刮（设置、关窗、按 F、选择、被拿走检查）→ 玩家移动 → 怪物行动
 *          → 互相挤开 → 玩家出手 → 凋零风暴掉血 → 脱战回血 → 怪物重生 → 首领换代（只在缩圈刚缩完的那一步）→ 超时判定
 *   NO_INPUT: FighterInput
 *       —— { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' }（冻结的）
 *
 * ── assets/sim/map.ts ──
 *
 *   terrainHeight(x: number, z: number): number      —— 纯。旧地形的高度（米）。游戏已经不用，留给测试当固定考题
 *   generateMap(seed: number): GameMap               —— 旧地图（没有水）。同上
 *
 * ── assets/sim/world-*.ts（游戏现在用的地图）──
 *
 *   worldTerrain(): WorldTerrain                     —— 纯。高度、水、路、桥（world-terrain.ts，每局一样）
 *   generateWorldMap(seed: number): GameMap          —— 世界地形 + 按种子摆的障碍（world-map.ts）
 *   pushOutOfWater / waterBetween / detourAroundWater —— 深水的规则和绕路（world-water.ts）
 *   worldRing / scorchedAt / wetlandAt / screeAt / shoreAt —— 纯。哪里是什么地貌（world-zones.ts）
 *
 * ── assets/sim/items.ts（新文件：装备的生成和评分）──
 *
 *   rollItem(state: MatchState, slot: Slot, rarity: Rarity): Item
 *       —— 用种子随机数掷一件装备（主属性浮动 + 词条），uid 取自 state.nextItemUid 并把它加 1。
 *   baseItem(slot: Slot, rarity: Rarity, uid?: number): Item
 *       —— 纯。主属性取中心值、没有词条的“标准件”（uid 默认 0）。测试、画面层 / HUD 的示例数据用。
 *   itemScore(main: MainStats, affixes: readonly Affix[]): number
 *       —— 纯。评分公式见 Item.score。
 *
 * ── assets/sim/gear.ts（装备 + 阶位 → 属性 → 战力）──
 *
 *   slotIndex(slot: Slot): number                                —— 纯。部位在 gear 数组里的下标
 *   computeStats(gear: Gear, realmLevel: number): Stats           —— 纯。公式见 Stats 的注释
 *   computePower(stats: Stats): number                            —— 纯。公式见 config.ts 的 POWER_WEIGHTS
 *   previewReplace(f: Fighter, item: Item): ReplacePreview        —— 纯。对比窗口和 AI 都用它
 *   isUpgrade(f: Fighter, item: Item): boolean                    —— 纯。= previewReplace(f, item).powerAfter > powerBefore
 *   refreshFighterStats(f: Fighter, hpMode?: 'add' | 'ratio'): void
 *       —— 按 f.gear / f.realmLevel 重算 f.stats 和 f.power（原地写）。
 *          hpMode 'add'（默认，升阶位用）：最大生命变多时当前生命加上差值，变少时截到上限；
 *          hpMode 'ratio'（替换装备用）：保持血量百分比不变（残血换头盔不回血）。
 *
 * ── assets/sim/classes.ts（职业：都是纯函数，规则、AI、画面、HUD 共用一份判断）──
 *
 *   classOf(f) / skillConfig(id)                                 —— 查表
 *   emptyClassState(classId) / assignClasses(seed, count, picks) —— 开局用
 *   styleTier(stats, classId)                                    —— 主词条过了几道门槛
 *   ultUnlocked(f) / ultReady(f) / nextCast(f)                   —— 大招解锁没有 / 满没满 / 现在按 Q 会放哪个
 *   effectiveSpeed(f)                                            —— 这一步实际的移速（减速、长风、赤潮、前摇都算上）
 *   skillReaches(cfg, x, z, dirX, dirZ, tx, tz, radius)          —— 这个技能从这里朝这边放，打不打得到那个圆
 *   hasMainAffix(item, classId)                                  —— 这件装备带不带本职业的主词条
 *
 *   computeStats / computePower 多了最后一个可选参数 classId（不给 = 没有职业）。
 *
 * ── assets/sim/realm.ts（新文件：余烬与阶位）──
 *
 *   realmLevelForExp(exp: number): number                         —— 纯。累计余烬 → 阶位层数 0～8
 *   realmProgress(exp: number): RealmProgress                     —— 纯
 *   grantExp(state: MatchState, f: Fighter, amount: number, source: 'dismantle' | 'replace'): void
 *       —— 加余烬，发 exp-gain；够了就升阶位（可连升），每升一层 refreshFighterStats 并发一条 realm-up。
 *
 * ── assets/sim/settle.ts（选了“替换 / 分解”以后的结算，和它的预演）──
 *
 *   settleChoice(out: { events }, f: Fighter, item: Item, choice: 'replace' | 'dismantle', kind: LootSourceKind, id: number): void
 *       —— 结算一件：换装 / 旧装备分解 / 加余烬 / 升阶位，发 loot-replace 或 loot-dismantle、exp-gain、realm-up。只改 f 自己。
 *   previewChoice(f: Fighter, item: Item, choice: 'replace' | 'dismantle'): ChoicePreview
 *       —— 纯。让一个替身走一遍 settleChoice，返回结算完的样子（对比窗口的两个按钮用）。
 *
 * ── assets/sim/loot.ts（掉落：东西怎么出现在地上）──
 *
 *   dropItem(state: MatchState, x: number, z: number, item: Item, killerFighterId: number): Loot
 *       —— 在 (x,z) 附近放一件散件（随机散开、不进障碍物、不出地图），发 loot-drop。
 *   dropMonsterLoot(state: MatchState, m: Monster, killerFighterId: number): void
 *       —— 按怪物档位的 dropChance / dropCount / dropRarityWeights 掷掉落（部位随机，rollItem 生成）。
 *   dropFighterBag(state: MatchState, f: Fighter): number
 *       —— 把 f 身上的装备全部装进一个遗物放在他脚下，f.gear 清成全 null（stats / power 不重算），发 bag-drop；
 *          返回遗物 id，身上没装备返回 -1（不建包、不发事件）。
 *
 * ── assets/sim/looting.ts（新文件：搜刮的交互规则）──
 *
 *   stepLooting(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void
 *       —— 每步在“玩家移动”之前调用一次，处理全部搜刮输入（规则见 CONTRACT-R3.md 第 3 节）。
 *   lootReach(state: MatchState, f: Fighter): LootReach            —— 纯。HUD 的“按 F 拾取”提示和“还剩几件”用
 *   currentLootItem(state: MatchState, f: Fighter): Item | null    —— 纯。f 的窗口里正在看的那件；没开窗口为 null
 *   closeLooting(state: MatchState, f: Fighter, reason: 'moved' | 'done' | 'dead' | 'out-of-reach'): void
 *       —— 关窗并发 loot-close（f 没在搜刮时什么都不做）。killFighter 里要调它（reason 'dead'）。
 *
 * ── assets/sim/circle.ts ──
 *
 *   createCircle(): CircleState
 *   stepCircle(circle: CircleState, tick: number): 'none' | 'shrink-start' | 'shrink-end'
 *
 * ── assets/sim/showdown.ts（王冠决战：只剩最后两人）──
 *
 *   beginShowdown(state: MatchState): boolean
 *       —— 正好剩两名存活者、而且还有安全区时开始决战（已经开始了也返回 true）；还不该开始返回 false。
 *   stepShowdown(state: MatchState): void
 *       —— 按现在的步数推进决战的圈，进入新的一步时发 'showdown' 事件。开始以后每步代替 stepCircle 调用。
 *
 * ── assets/sim/damage.ts ──
 *
 *   expectedDamage(atk: number, def: number): number              —— 纯。不带浮动、不带暴击的期望伤害
 *   countAlive(state: MatchState): number                         —— 纯
 *   CIRCLE_KILLER_NAME: string
 *
 * 已删除（第 3 轮）：config.ts 的 LOOT_PICKUP_RADIUS；loot.ts 的 stepLootPickup / dropFighterGear；
 *                  gear.ts 的 equipItem 旧签名、isUpgrade(gear, item) 旧签名；事件 'loot-pickup'。
 */

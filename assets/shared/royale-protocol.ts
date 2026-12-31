/**
 * 烬冠之争：引擎（游戏逻辑 Worker）和前端（HUD 页面）之间的消息格式（契约文件）。
 * 走 GameHost.port（双向）。两边都只认 type 以 'br-' 开头的消息，其余忽略。
 * 这个文件只放类型和很小的纯函数，引擎和前端都会引入它，所以不能 import 引擎运行时或 DOM。
 *
 * 第 3 轮（8 档品质 / 六个战斗属性 / 手动搜刮 / 余烬与阶位）的分工：
 *  - 所有“算数”都在引擎侧做完（对比窗口里的属性差、战力差、能得多少余烬、阶位进度）：HUD 只管显示，不引入模拟层的规则代码；
 *  - HUD 可以直接读 assets/sim/config.ts 里的名字、颜色、上限等“数值表”，以及 assets/sim/types.ts 的类型；
 *  - 键盘（F / 1 / 2）由引擎侧读取；HUD 只显示按键提示，并提供可以用鼠标点的按钮（点了就发 HudCommand）。
 * 单位：六个战斗属性是 0～1 的小数（显示时 ×100 加百分号，保留一位小数）；时间是秒；屏幕坐标是 0～1。
 */

import type { AffixKind, ClassId, ClassProc, ClassSkillId, EquippedRarity, Gear, Item, LootSourceKind, Rarity, Slot, Stats, StyleTier } from '../sim/types.ts';

/** 头顶标签：引擎把世界坐标投影成屏幕坐标后发给 HUD，HUD 用 DOM 画名字 / 战力 / 血条。 */
export interface HudLabel {
  kind: 'fighter' | 'monster';
  id: number;
  name: string;
  /** 屏幕位置，0～1（左上角为原点）。只发在镜头前、距离内的。 */
  sx: number;
  sy: number;
  /** 离镜头的距离（米），HUD 用来缩放和排序。 */
  dist: number;
  hpFraction: number;
  /** 玩家的战力；怪物为它的档位（1～5 是普通怪，BOSS_TIER = 6 是首领；名字查 MONSTER_TIERS[档位 - 1].name）。 */
  power: number;
  /** 是否是自己当前的普攻目标。 */
  targeted: boolean;
  /** 玩家的阶位层数 0～8（名字查 REALMS[realmLevel].name）；怪物恒为 0。 */
  realmLevel: number;
  /** 这个玩家正开着对比窗口（站着不动、不还手 = 下手的好机会）；怪物恒为 false。 */
  looting: boolean;
  /** 正在眩晕中（玩家和怪物都可能）。 */
  stunned: boolean;
  /** 首领是第几代（从 1 起，标签上可以写“烬冠古龙·二代”）；玩家和普通怪不带这个字段（当作 1）。 */
  generation?: number;
  /** 玩家的职业：名字旁边一直画职业图标（形状区分，不靠颜色）。没有职业 / 怪物不带。 */
  classId?: ClassId;
  /** 正在前摇：'q' 普通技能，'ult' 大招（更显眼）。没在放不带。 */
  casting?: 'q' | 'ult';
  /** 自己（裁锋）在这个目标身上攒了几下破绽 1～3（下一下是第 4 下 = 必暴）。只给自己正在数的那个目标带，怪物也可能带。 */
  openings?: number;
  /** 身上的状态：重创（治疗减半）、减速、千雾（普攻打不中他）、护盾（占最大生命的比例 0～1）。没有就不带。 */
  wounded?: true;
  slowed?: true;
  misted?: true;
  shield?: number;
}

/** 自己的职业面板（HudState.self.cls）。没有职业时不带这个字段。名字、说明、图标查 config.ts 的 CLASSES。 */
export interface HudClassState {
  id: ClassId;
  /** 流派等级 0 / 1 / 2，主词条现在的值，下一级要到多少（已经是二级为 null）。 */
  tier: StyleTier;
  mainValue: number;
  nextTierAt: number | null;
  /** 大招解锁了没有（骑士·初阶）；战意 0～1；满了 = 下一次 Q 是大招。 */
  ultUnlocked: boolean;
  fury: number;
  ultReady: boolean;
  /** 空格还存着几次 / 最多几次。冷却照旧看 self.skillCd[0]（还要多久才能用）；nextChargeSec = 存着但没满时，下一次还要几秒。 */
  dashCharges: number;
  dashMax: number;
  nextChargeSec: number;
  /** 正在前摇：哪个技能、进度 0～1；没有为 null。 */
  casting: { skill: ClassSkillId; ult: boolean; progress: number } | null;
  /**
   * 职业机制的计数格（脚下那几格）：裁锋 = 破绽 0～3 / 3，逐风 = 风势 0～3 / 3（value 带小数，画半格）；
   * 血契 = 血债生效（0 / 1），雾影 = 反隙可用（0 / 1）。ready = 下一次普攻会触发（或血债正在生效）。
   */
  pips: { value: number; max: number; ready: boolean };
  /** 护盾占最大生命的比例 0～1（只有血契会有）。 */
  shield: number;
  /** 正在生效的持续状态（自己的大招、压步 / 雾步的窗口），和中的负面状态。secondsLeft 一位小数。 */
  effects: { kind: 'crimson-tide' | 'long-gale' | 'thousand-mist' | 'step-crit' | 'step-evade' | 'wound' | 'slow'; secondsLeft: number }[];
}

/**
 * 选职业界面（HudState.classSelect）。带着这个字段 = 世界停着，等玩家选；选完就不带了。
 * chosen = 上次选的（第一次为 null），卡片默认停在它上面。四张卡片的内容查 config.ts 的 CLASSES。
 */
export interface HudClassSelect {
  chosen: ClassId | null;
}

/**
 * 掉落物的小标签：只发自己附近（约 12 米内）、在画面里的，最多 8 个，离自己近的优先。
 * HUD 用它在掉落物上方画品质名 / “某某的遗物 ×3”，并在 inReach 的那个上面画“按 F”的键位提示。
 */
export interface HudLootLabel {
  kind: LootSourceKind;
  /** Loot.id 或 LootBag.id。 */
  id: number;
  sx: number;
  sy: number;
  /** 离镜头的距离（米）。 */
  dist: number;
  /** 散件：它的品质；遗物：包里最高的品质。 */
  rarity: Rarity;
  /** 散件：它的部位；遗物：null。 */
  slot: Slot | null;
  /** 散件恒为 1；遗物 = 里面还剩几件。 */
  count: number;
  /** 遗物主人的名字；散件为空串。 */
  ownerName: string;
  /** 自己现在按 F 就会先处理它（同一时刻最多一个为 true）。 */
  inReach: boolean;
}

/** 小地图上的点：扁平数组，每 3 个数一组 [x, z, 类型]；类型 0 = 其他玩家，1 = 怪物（按档位另算），2 = 掉落物。 */
export type MinimapDots = number[];

/** 十项属性的“变化量”（后 − 前），键和 Stats 一样：maxHp / atk / def / speed / crit / combo / dodge / stun / lifesteal / counter。 */
export type HudStatDelta = Stats;

/** 六个战斗属性的当前值（0～1，已按上限截断）。上限查 AFFIXES[kind].cap，到上限时 HUD 可以标“已满”。 */
export type HudAttrs = Record<AffixKind, number>;

/**
 * 对比窗口（“搜刮”窗口）的全部内容。HudState.self.looting 不为 null 就显示窗口，为 null 就关掉；
 * item.uid 变了 = 换了一件（重播入场动画）。这是窗口内容的唯一来源，不要用事件去拼。
 */
export interface HudLooting {
  sourceKind: LootSourceKind;
  sourceId: number;
  /** 遗物主人的名字（标题“布兰德的遗物”）；散件为空串。 */
  bagOwner: string;
  /** 地上（或包里）正在看的这一件。 */
  item: Item;
  /** 身上同部位现在穿的；null = 这个部位是空的。 */
  equipped: Item | null;
  /** 如果选“替换”，十项最终属性各变多少（已考虑阶位加成和属性上限；没变的项为 0）。 */
  delta: HudStatDelta;
  /** 现在的战力、只换装备之后的战力、差值（= powerAfter − powerNow，可能是负数）。不含旧装备分解可能带来的晋升，完整结果看 outcomes。 */
  powerNow: number;
  powerAfter: number;
  powerDelta: number;
  /** 选“替换”得多少余烬（旧装备分解；身上没有旧装备为 0）。 */
  replaceExp: number;
  /** 选“分解”得多少余烬。 */
  dismantleExp: number;
  /** 两个选择各自按下去以后的完整结果（引擎用真正的结算规则预演出来的，和真按下去得到的一样）。 */
  outcomes?: { replace: HudLootOutcome; dismantle: HudLootOutcome };
  /** 流派等级：现在、选“替换”以后。两个不一样时窗口要写明（掉级标红，升级标金）。没有职业不带。 */
  styleTier?: { now: StyleTier; replace: StyleTier };
  /** 这一件处理完之后，够得着的范围里还剩几件（散件 + 各遗物里的件数；不含这一件）。0 = 处理完窗口就关。 */
  remaining: number;
  /** 从按 F 起这次窗口已经处理了几件。 */
  handled: number;
  /** false = 刚显示出来的防误触时间里（约 0.2 秒），这时按键和按钮都不生效，按钮请画成不可点。 */
  ready: boolean;
  /** 窗口开着时刚挨了打（最近 LOOT_HIT_FLASH_SECONDS 秒内）：窗口边框闪红。 */
  underAttack: boolean;
}

/** 对比窗口里一个选择的完整结果：余烬、晋升、战力都算上。 */
export interface HudLootOutcome {
  /** 得到多少余烬。 */
  exp: number;
  /** 结算完是第几层阶位（0～8），和这一下升了几层（0 = 不晋升）。 */
  realmLevel: number;
  realmUps: number;
  /** 结算完的战力，和比现在多多少（可能是负数）。 */
  power: number;
  powerDelta: number;
}

/** “附近有东西，按 F 拾取”的提示。自己活着、没开窗口、够得着的范围里有东西时才有。 */
export interface HudLootPrompt {
  /** 按 F 会先处理的那个是散件还是遗物。 */
  sourceKind: LootSourceKind;
  /** 那一件的品质和部位（遗物 = 包里排第一的那件）。 */
  rarity: Rarity;
  slot: Slot;
  /** 遗物主人的名字；散件为空串。 */
  bagOwner: string;
  /** 够得着的一共几件。 */
  count: number;
  /** 够得着的里面最高的品质（提示的颜色可以跟它走）。 */
  bestRarity: Rarity;
  /** 那一件低于自己的自动分解门槛：按 F 会直接分解，不弹窗口。 */
  willAutoDismantle: boolean;
}

/** 王冠决战（只剩最后两人）的现状。决战期间风暴不再按“第几轮”走，状态行请改用这里的数据。 */
export interface HudShowdown {
  /** 预告（风暴不动）→ 收拢到决战场 → 停住 → 最后合拢 → 已合拢。 */
  stage: 'warning' | 'shrink' | 'hold' | 'close' | 'closed';
  /** 这一步还剩几秒（向上取整）；'closed' 为 0。 */
  secondsLeft: number;
  /** 决战场的半径（米，圆心就是安全区的圆心）：风暴收到这么大先停下。小地图用它画金圈。 */
  arenaRadius: number;
  /** 两名决战者的名字。 */
  names: [string, string];
  /** 自己是决战者之一时：对手的名字和离自己多少米（取整）；自己已经淘汰（在看别人决战）为 null。 */
  opponent: { name: string; distance: number } | null;
}

/**
 * 局域网对战的房间状态；单机时 HudState 上没有 net。
 * 填这个字段的那一层（接对局的驱动）要守的几条，HUD 是照着它们画的：
 *  - 对战的页面里每一包 HudState 都带着 net。偶尔漏了一包，HUD 沿用上一包的，不会当成回到单机。
 *  - 进过房间以后（收到过一次房间名单；哪怕一局都没打过、还在选职业）断线重连，报 'lost'。报成 'connecting' 时 HUD 也当掉线处理
 *    （压“断开了”的横幅，不收对局画面、不清战报），只有还没开打的那一段里 'connecting' 才是“正在进房间”。
 *    'connecting' / 'lost' 时 notice 可能带一句引擎给的说明（一直连不上的原因猜测，如“请用地址打开网页”），有就显示。
 *  - HUD 认“新的一局”靠的是 lobby ↔ playing / ended 之间的切换（connecting、lost 不算切换），局号变不变都行。
 *  - waiting 只在“别人那一局还在打”的时候是 true。那一局打完了，等着的人也要报 phase 'ended'（他们没有结算数据，
 *    HUD 给一张只有一句话的简版）：房主照样看到“再来一局”、发 'net-again'。房主正好是等着的人时，不这样报就没人能开下一局。
 *  - 房主的“开战”要等 players 里自己那一行的 ready 变成 true 才能点（players 里还没有自己那一行时只看他本地点没点过确认）。
 * 2026-12-31 审查后补的两条：
 *  - 'refused' 时 notice 里那句话原样显示，HUD 不要自己再加“请刷新页面”。被拒的原因除了版本对不上（刷新有用）还有：
 *    房间满了、同一个地址进的人太多了、上一局还在用旧版本打（这三种刷新没有用，要等）；
 *    连回来得太勤（一分钟里带口令连回来超过 12 次：口令作废，刷新后按新人进，这一局的座位没了）；
 *    浏览器这一头自己报的两种：这个地址没有对战服务、这个房间已经在另一个窗口里打开了。
 *    被拒以后引擎那头不再自动重连；玩家刷新页面才会再试。
 *  - 页面被切走（切标签页、最小化）时引擎不走帧，HudState 也就不发了，但人还在房间里、对局里座位也还在：
 *    切回来以后的第一包可能直接从 lobby 变成 playing（切走期间房主开了战），或者对局的时刻一下子跳了几秒到几十秒。
 *    这都算正常，HUD 照“新的一局”/ 照最新的一包画，不要当成出了错。
 */
export interface HudNet {
  /** connecting 正在进房间 · lobby 选职业等开战 · playing 对局中 · ended 打完了等房主 · lost 掉线了正在重连 · refused 进不去（原因在 notice 里） */
  phase: 'connecting' | 'lobby' | 'playing' | 'ended' | 'lost' | 'refused';
  /** 自己是不是房主。 */
  host: boolean;
  /** 对局进行中才进来的人：这一局只能等，waiting 为 true（phase 是 lobby）。 */
  waiting: boolean;
  /** 房间里的人，按进房间的先后。 */
  players: { name: string; classId: ClassId | null; ready: boolean; connected: boolean; host: boolean; self: boolean }[];
  /** 给玩家看的一句话（被拒的原因、掉线的说明），没有就是空串。服务器给的字，一律当纯文本显示。 */
  notice: string;
  /** 往返延迟，毫秒；还不知道是 -1。 */
  pingMs: number;
}

export interface HudState {
  type: 'br-hud';
  /** 每开一局加 1，HUD 用来丢掉上一局的过期消息。 */
  matchId: number;
  phase: 'running' | 'finished';
  /** 已进行的秒数。 */
  timeSec: number;
  alive: number;
  total: number;
  mapRadius: number;
  self: {
    alive: boolean;
    name: string;
    hp: number;
    maxHp: number;
    atk: number;
    def: number;
    speed: number;
    /** 六个战斗属性的当前值（0～1）。 */
    attrs: HudAttrs;
    /** 战力：已包含六个战斗属性和阶位加成。 */
    power: number;
    /** 身上的四件装备（完整数据：主属性、词条、评分），顺序同 SLOTS：武器、头盔、铠甲、靴子；null = 没穿。 */
    gear: Gear;
    /** 累计余烬。 */
    exp: number;
    /** 阶位层数 0～8（名字、大阶位、加成查 REALMS[realmLevel]）。 */
    realmLevel: number;
    /** 当前这一层里已经攒了多少余烬 / 升下一层一共要多少（已是最高层时 realmExpSpan = 0）。 */
    realmExpInto: number;
    realmExpSpan: number;
    /** 当前这一层的进度 0～1（最高层恒为 1）。 */
    realmProgress: number;
    /** 技能冷却剩余秒数 [冲刺, 钢刃回旋]；0 = 可用。 */
    skillCd: [number, number];
    /** 正在眩晕中（技能格和移动都不能用）。 */
    stunned: boolean;
    kills: number;
    monsterKills: number;
    x: number;
    z: number;
    /** 面向（弧度，同模拟的 yaw）。 */
    yaw: number;
    /** 镜头水平朝向（弧度），小地图可以用它旋转。 */
    cameraYaw: number;
    outsideCircle: boolean;
    /**
     * 自己脚下的屏幕位置（0～1，左上角为原点，已经往画面下方让开了身体）：HUD 在这里画脚下的小血条。
     * 镜头跟随有滞后，主角跑动、突进时不在屏幕正中，所以要由引擎投影好发来。没有镜头的场合（单测）、不在画面里、已经淘汰时不带这个字段。
     */
    screen?: { sx: number; sy: number };
    /** 淘汰后的名次；活着为 0。 */
    rank: number;
    killedBy: string;
    /** 当前生效的自动分解门槛 0～7（0 = 关）：品质低于它的装备按 F 时直接分解。HUD 设置面板显示它。 */
    autoDismantleBelow: number;
    /** 带本职业主词条的装备不自动分解（设置里的开关）；没有职业不带。 */
    autoKeepMain?: boolean;
    /** 职业面板；没有职业不带。 */
    cls?: HudClassState;
    /** 对比窗口；没开为 null。 */
    looting: HudLooting | null;
    /** “按 F 拾取”提示；不该显示时为 null。 */
    lootPrompt: HudLootPrompt | null;
  };
  circle: {
    cx: number;
    cz: number;
    radius: number;
    toRadius: number;
    /** 已开始的缩圈轮数 0～7。 */
    phase: number;
    totalPhases: number;
    shrinking: boolean;
    /** 距离下一次变化（开始缩 / 缩完）的秒数。 */
    secondsToNextChange: number;
    damagePercentPerSecond: number;
  };
  /**
   * 首领（烬冠古龙）的现状。首领每次被打死后，等下一次缩圈缩完才在中心出现更强的下一代（见 config.ts 的 BOSS_GENERATION）。
   *  - alive：现在有没有活着的首领；
   *  - generation：活着 = 这一只是第几代；死了 = 刚死的那一只是第几代（下一只是 generation + 1）；
   *  - hpFraction：血量 0～1（死了为 0）；x / z：它现在的位置（死了 = 死的地方）；
   *  - secondsToReturn：死着的时候离下一代出现还有几秒（向上取整）；-1 = 活着，或者不会再有下一代了（后面没有缩圈了）。
   */
  boss: { alive: boolean; generation: number; hpFraction: number; x: number; z: number; secondsToReturn: number };
  /** 王冠决战；没到最后两人为 null，不带这个字段 = null。比赛结束以后停在结束那一刻，要看“还在打吗”用 phase。 */
  showdown?: HudShowdown | null;
  /** 正在等玩家选职业（世界停着）；没在选不带。 */
  classSelect?: HudClassSelect;
  /** 局域网对战的房间状态；单机不带（带着时 HUD 不发 'restart' / 'change-class'，结算和选职业界面按房间的规矩走）。 */
  net?: HudNet;
  labels: HudLabel[];
  /** 自己附近的掉落物标签（最多 8 个）。 */
  lootLabels: HudLootLabel[];
  minimap: {
    /** 其他存活玩家：[x, z, 战力, ...]（每 3 个一组）。 */
    fighters: number[];
    /** 存活怪物：[x, z, 档位, ...]（档位 1～5 是普通怪，6 = BOSS_TIER 是首领）。 */
    monsters: number[];
    /** 地上的散件：[x, z, 品质 0～7, ...]。 */
    loot: number[];
    /** 遗物：[x, z, 包里最高的品质 0～7, ...]。 */
    bags: number[];
    /**
     * 镜头现在看得到的那块地面的四个角：[x, z] × 4，依次是画面的左上、右上、右下、左下（俯视镜头，所以是上宽下窄的梯形）。
     * 小地图用它画“我正在看哪一块”的框。没有镜头的场合（单测、无界面）不带这个字段，框就不画。
     */
    view?: number[];
  };
  /** 结算信息；比赛进行中且自己还活着时为 null。 */
  result: null | {
    rank: number;
    won: boolean;
    winnerName: string;
    kills: number;
    monsterKills: number;
    power: number;
    /** 结束时的阶位层数 0～8。 */
    realmLevel: number;
    /** 自己的职业和结束时的流派等级；没有职业不带。带着时结算界面显示“换职业”按钮（发 'change-class'）。 */
    classId?: ClassId;
    styleTier?: StyleTier;
    survivedSec: number;
  };
}

/**
 * 即时事件（击杀播报、变强反馈、飘字）。除了 'kill'、'circle'、'showdown'、'boss-spawn'、'boss-kill'，和附近别人的 'cast' / 'other-cast'，都只发和 0 号玩家（自己）有关的。
 *
 * “变强了”的表现（第 2 轮做的：屏幕中间的“战力 +N ↑”横幅、战力数字滚动、属性旁的 +x、装备格闪光）
 * 现在由两种事件触发：
 *   - 'loot-replace' 且 powerAfter > powerBefore（换上了更强的）；
 *   - 'realm-up'（升阶位，一定变强；major = true 时用更隆重的表现）。
 * 两者都带 powerBefore / powerAfter / delta，可以共用同一条横幅并在一秒内合并。
 */
export type HudEvent =
  | { type: 'br-event'; matchId: number; kind: 'kill'; killer: string; victim: string; byCircle: boolean; byMonster: boolean; selfInvolved: boolean; aliveLeft: number;
      /** 双方的职业（战报里名字旁边画图标）；没有职业 / 不是玩家不带。 */
      killerClass?: ClassId; victimClass?: ClassId }
  /**
   * 自己选了“替换”：穿上 item，换下 old（null = 原来没穿）。replaced = 旧装备的品质（-1 = 没有）。
   * powerAfter 可能比 powerBefore 低（玩家自己愿意换）：这时不要播“变强了”，播一条普通提示即可。
   * expGained = 旧装备分解得到的余烬（0 = 没有旧装备）；HUD 用它播“余烬 +N”。
   */
  | { type: 'br-event'; matchId: number; kind: 'loot-replace'; slot: Slot; rarity: Rarity; replaced: EquippedRarity; item: Item; old: Item | null;
      powerBefore: number; powerAfter: number; delta: HudStatDelta; expGained: number }
  /** 自己分解了一件装备，得到 exp 点余烬。auto = true：自动分解的（没弹窗口），提示要低调些，短时间内多条请合并。 */
  | { type: 'br-event'; matchId: number; kind: 'loot-dismantle'; slot: Slot; rarity: Rarity; exp: number; auto: boolean }
  /** 自己正在看的那件被别人先拿走了：窗口上显示“已被 某某 拿走”，然后内容自动跳到下一件（或关闭）。 */
  | { type: 'br-event'; matchId: number; kind: 'loot-taken'; byName: string; slot: Slot; rarity: Rarity }
  /** 自己的窗口关了。只有 'moved'（移动打断）和 'out-of-reach' 值得给个小提示；'done' / 'dead' 不用提示。 */
  | { type: 'br-event'; matchId: number; kind: 'loot-close'; reason: 'moved' | 'done' | 'dead' | 'out-of-reach' }
  /** 自己升了一层阶位。name = 新阶位的完整名字（如“骑士·初阶”）；major = 跨了大阶位。 */
  | { type: 'br-event'; matchId: number; kind: 'realm-up'; level: number; name: string; major: boolean;
      powerBefore: number; powerAfter: number; delta: HudStatDelta }
  /**
   * 稀有掉落：自己打死的怪掉了 RARE_DROP_ANNOUNCE_RARITY（星陨）及以上的装备。
   * sx / sy = 掉落物的屏幕位置（可能在画面外，HUD 自己判断要不要指过去）。
   */
  | { type: 'br-event'; matchId: number; kind: 'rare-drop'; slot: Slot; rarity: Rarity; sx: number; sy: number }
  /** 自己击杀了怪物：HUD 做连杀计数和“一刀秒”提示。hits = 这只怪吃了自己几次伤害才死。tier = 档位（1～5 普通怪，6 = BOSS_TIER 首领）。 */
  | { type: 'br-event'; matchId: number; kind: 'monster-kill'; tier: number; hits: number; sx: number; sy: number }
  /**
   * 首领被打死了（不管是谁打死的，全场播报）。generation = 死的是第几代；killer = 打死它的人的名字；
   * selfInvolved = 是自己打死的；secondsToReturn = 下一代还有几秒出现（-1 = 不会再有了）。
   */
  | { type: 'br-event'; matchId: number; kind: 'boss-kill'; generation: number; killer: string; selfInvolved: boolean; secondsToReturn: number }
  /** 新一代首领出现在中心了（全场播报）。generation ≥ 2；maxHp / atk 是这一代的数值（可以拿来显示“更强了”）。 */
  | { type: 'br-event'; matchId: number; kind: 'boss-spawn'; generation: number; maxHp: number; atk: number }
  /**
   * 一次伤害结算的飘字（自己打出的，或者自己挨的）。
   *   dodged = true：这一下被闪避了，amount = 0，飘“闪避”；
   *   crit：暴击（数字更大更亮）；combo：这是“连击”多打的那一下；counter：这是“反击”打的那一下；
   *   stun：这一下把目标打晕了（数字旁加“眩晕”）；
   *   heal > 0：攻击者这一下吸血回了这么多生命（只在 dealtBySelf 时有意义，飘绿色“+N”）。
   */
  | { type: 'br-event'; matchId: number; kind: 'damage'; amount: number; dealtBySelf: boolean; sx: number; sy: number; skill: boolean;
      crit: boolean; dodged: boolean; combo: boolean; counter: boolean; stun: boolean; heal: number }
  | { type: 'br-event'; matchId: number; kind: 'circle'; phase: number; started: boolean }
  /**
   * 王冠决战进入了新的一步（全场播报；第一条一定是 'warning'）。seconds = 这一步持续多少秒；names = 两名决战者；
   * opponent = 自己的对手的名字，自己不在决战里为空串。决战期间不再有 'circle' 事件。
   */
  | { type: 'br-event'; matchId: number; kind: 'showdown'; stage: HudShowdown['stage']; seconds: number; names: [string, string]; opponent: string }
  /** 自己放了技能：0 = 空格，1 = Q。有职业时带 cast = 放出来的是哪个（大招 ult = true），空格不带 cast 只带 classId。 */
  | { type: 'br-event'; matchId: number; kind: 'skill'; skill: 0 | 1; classId?: ClassId; cast?: ClassSkillId; ult?: boolean }
  /** 有人开始前摇（自己的，或者离自己 CAST_ALERT_RANGE 米以内的别的玩家）：放预备音。threat = 这一下朝着自己来，站着不动会被打中。 */
  | { type: 'br-event'; matchId: number; kind: 'cast'; bySelf: boolean; cast: ClassSkillId; ult: boolean; threat: boolean }
  /** 自己的职业机制触发了一次（必暴 / 满层风势 / 反隙 / 让一次普攻落空）。 */
  | { type: 'br-event'; matchId: number; kind: 'class-proc'; proc: ClassProc }
  /** 自己的大招好了（战意攒满）。 */
  | { type: 'br-event'; matchId: number; kind: 'ult-ready'; classId: ClassId }
  /** 自己的流派等级变了：to > from 出横幅“暴击流 一级成型”；to < from 出一条普通提示。 */
  | { type: 'br-event'; matchId: number; kind: 'style-tier'; classId: ClassId; from: StyleTier; to: StyleTier }
  /** 离自己 CAST_ALERT_RANGE 米以内的别的玩家把 Q / 大招放出来了：放那一招的声音，比自己放的轻。near = 1（贴身）→ 0（16 米）。当场打死自己的那一下也发，倒下以后的不发。 */
  | { type: 'br-event'; matchId: number; kind: 'other-cast'; cast: ClassSkillId; ult: boolean; near: number };

/** 别的玩家离自己这么多米以内放技能才发 'cast' 和 'other-cast'。 */
export const CAST_ALERT_RANGE = 16;

/**
 * 前端 → 引擎的命令。
 * 搜刮相关的命令不直接改模拟：引擎侧把它们变成 0 号玩家下一个模拟步的输入（FighterInput），保证确定性。
 * 局域网对战（HudState.net 带着）：'select-class' 的意思是“我选好了、准备好了”（由接对局的那一层转给服务器），
 * HUD 不发 'restart' / 'change-class'，房间的三条命令是 'net-join' / 'net-start' / 'net-again'。
 */
export type HudCommand =
  | { type: 'br-command'; kind: 'restart' }
  /** 观战 / 调试：让 AI 接管 0 号玩家（1 开 0 关）。无界面测试和截图用。 */
  | { type: 'br-command'; kind: 'autopilot'; value: 0 | 1 }
  /** 调试：时间加速倍数（1～16），截图和验收用，正式玩法不显示这个入口。 */
  | { type: 'br-command'; kind: 'timescale'; value: number }
  /** 点了“按 F 拾取”提示（等同于按一下 F）。 */
  | { type: 'br-command'; kind: 'loot-interact' }
  /**
   * 点了对比窗口里的“替换”或“分解”按钮（等同于按 1 / 2）。
   * itemUid = 点的时候窗口里显示的那件装备的 uid：引擎侧发现它和模拟里当前那件不一致（窗口已经跳到下一件）就丢弃这条命令，
   * 防止“点的是 A，处理的却是 B”。
   */
  | { type: 'br-command'; kind: 'loot-choice'; choice: 'replace' | 'dismantle'; itemUid: number }
  /** 在设置里改了自动分解门槛：below = 0～7（0 = 关；n = 品质低于 n 的直接分解）。引擎侧记住它，新开一局也沿用。 */
  | { type: 'br-command'; kind: 'auto-dismantle'; below: number }
  /** 试玩对比：键盘移动的手感档位（0 经典 / 1 顺滑 / 2 顺滑＋对准，见 assets/game/move-feel.ts）。引擎侧记住它，新开一局也沿用。 */
  | { type: 'br-command'; kind: 'move-feel'; value: number }
  /**
   * 鼠标指针进入（1）/ 离开（0）HUD 上“能点的区域”（对比窗口、设置面板、拾取提示、再来一局按钮）。
   * 指针在这些区域上时，引擎侧不把“按住左键”当成“朝指针走”——否则点一下“替换”按钮，人就走开把窗口关了。
   * HUD 在 pointerenter / pointerleave 时发；能点的区域消失时（窗口关了）也要补发一条 0。
   */
  | { type: 'br-command'; kind: 'ui-pointer'; over: 0 | 1 }
  /** 选好了职业，开打（只在 classSelect 带着时有效）。'auto' = 按种子随便分一个（无界面验收、AI 代打用）。引擎侧记住它，按 R 再来一局沿用。 */
  | { type: 'br-command'; kind: 'select-class'; classId: ClassId | 'auto' }
  /** 结算界面点了“换职业”：开新的一局，停在选职业界面。 */
  | { type: 'br-command'; kind: 'change-class' }
  /** 设置：带本职业主词条的装备不自动分解（1 开 0 关）。跨局保留。 */
  | { type: 'br-command'; kind: 'auto-keep-main'; on: 0 | 1 }
  /**
   * 局域网对战：进房间。网址带 vs=1 时，页面打开后只发一次。
   * name = 想用的名字（网址的 name 参数 → 浏览器里存的 → 空串，空串由服务器起名）；aspect = 当时窗口的宽 ÷ 高（服务器按它算视野）；
   * build = 页脚里的 12 位版本号（“Game xxxxxxxxxxxx”），找不到是空串。
   * token = 这个标签页上一次进房间时服务器给的口令（引擎用 'br-net-token' 交给页面存的，见 net-token-message.ts）；没存过就不带。
   * 带着它，对局中刷新页面还是自己那个座位（1 分钟内）；口令过期了、服务器不认得，就当新人进。
   */
  | { type: 'br-command'; kind: 'net-join'; name: string; aspect: number; build: string; token?: string }
  /** 局域网对战：房主在选职业界面点了“开战”。 */
  | { type: 'br-command'; kind: 'net-start' }
  /** 局域网对战：打完以后房主点了“再来一局”（所有人回到选职业）。 */
  | { type: 'br-command'; kind: 'net-again' };

export type HudMessage = HudState | HudEvent;

export function isHudMessage(data: unknown): data is HudMessage {
  if (typeof data !== 'object' || data === null) return false;
  const type = (data as { type?: unknown }).type;
  return type === 'br-hud' || type === 'br-event';
}

export function isHudCommand(data: unknown): data is HudCommand {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'br-command';
}

/** HudState.net 的六个阶段（校验用）。 */
export const HUD_NET_PHASES = ['connecting', 'lobby', 'playing', 'ended', 'lost', 'refused'] as const satisfies readonly HudNet['phase'][];

/**
 * 是不是一条写对了的“进房间”命令：名字和版本号是字符串，宽高比是正的有限数，口令没带或者是字符串。
 * 这几样都是页面给的，接对局的那一层转给服务器之前先过一遍。
 */
export function isNetJoin(data: unknown): data is Extract<HudCommand, { kind: 'net-join' }> {
  if (!isHudCommand(data) || data.kind !== 'net-join') return false;
  const c = data as { name?: unknown; aspect?: unknown; build?: unknown; token?: unknown };
  if (c.token !== undefined && typeof c.token !== 'string') return false;
  return typeof c.name === 'string' && typeof c.build === 'string' && typeof c.aspect === 'number' && Number.isFinite(c.aspect) && c.aspect > 0;
}

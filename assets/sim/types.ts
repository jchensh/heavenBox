/**
 * 天宫大逃杀：模拟层的数据结构和对外接口（契约文件）。
 *
 * 设计约束（为以后联机准备）：
 *  - assets/sim/ 下的代码不许 import 引擎、DOM、Math.random、Date：只用纯 TypeScript + 种子随机数。
 *  - 同样的种子 + 同样的每步输入 → 完全相同的结果（确定性）。
 *  - 状态 MatchState 是可以 JSON 序列化的纯数据（不放函数、Map、类实例）。
 *  - 画面层和 HUD 只读状态和事件，永远不反过来改模拟。
 */

export type Slot = 'weapon' | 'helmet' | 'armor' | 'boots';
/** 0 白 1 绿 2 蓝 3 紫 */
export type Rarity = 0 | 1 | 2 | 3;
/** 某部位身上的品质；-1 = 没穿。 */
export type EquippedRarity = -1 | Rarity;

export interface Item {
  slot: Slot;
  rarity: Rarity;
}

export interface Stats {
  maxHp: number;
  atk: number;
  def: number;
  /** 米/秒 */
  speed: number;
}

/** 攻击/锁定的目标：玩家或怪物。 */
export type TargetKind = 'none' | 'fighter' | 'monster';

/** AI 当前在干什么（只有 AI 用；真人为 'human'）。画面层可以拿来调试显示。 */
export type BotGoal = 'human' | 'farm' | 'loot' | 'fight' | 'flee' | 'rotate' | 'idle';

export interface Fighter {
  /** 0～7。0 号默认是真人玩家。 */
  id: number;
  name: string;
  isBot: boolean;
  alive: boolean;
  x: number;
  z: number;
  /** 面向（弧度）。0 = 朝 +Z，逆时针为正：前方向量 = (sin yaw, cos yaw)。 */
  yaw: number;
  /** 这一步的实际移动速度（米/秒），画面层用来播走路动作。 */
  moveSpeed: number;
  hp: number;
  /** 基础属性 + 装备后的最终属性。 */
  stats: Stats;
  power: number;
  /** 下标顺序同 SLOTS：weapon, helmet, armor, boots。 */
  gear: [EquippedRarity, EquippedRarity, EquippedRarity, EquippedRarity];
  kills: number;
  monsterKills: number;
  /** 普攻冷却还剩多少步。 */
  attackCdTicks: number;
  /** 两个技能的冷却还剩多少步：[冲刺, 旋风斩]。 */
  skillCdTicks: [number, number];
  /** 冲刺还剩多少步（> 0 时免疫伤害并按 dashDx/dashDz 位移）。 */
  dashTicks: number;
  dashDx: number;
  dashDz: number;
  /** 当前普攻目标。 */
  targetKind: TargetKind;
  targetId: number;
  /** 最近一次受伤或出手是第几步（脱战回血用）。 */
  lastCombatTick: number;
  /** 最近一次出手（普攻或技能命中）的步数，画面层播攻击动作；-1 = 还没出过手。 */
  lastAttackTick: number;
  /** 最近一次放旋风斩的步数；-1 = 没放过。 */
  lastWhirlwindTick: number;
  /**
   * 最近一次打到我的“玩家”是谁（-1 = 还没被玩家打过）、是第几步、他连着打了我几下
   * （换了人、或者两下之间隔了 FIGHTER_HOSTILE_SECONDS 以上，就从 1 重新数）。
   * 自动选目标（被打了才优先还手）和 AI 判断“他是真要打我，还是路过蹭了一下”都看这三个数。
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
  /** 被谁杀的（玩家名、怪物名或 '毒圈'）；活着为空串。 */
  killedBy: string;
  goal: BotGoal;
  /** AI 内部记忆（目标点、卡住计时等）。纯数据。真人也保留这个字段但不用。 */
  brain: BotBrain;
}

export interface BotBrain {
  /** 下一次重新决策的步数。 */
  nextThinkTick: number;
  goalX: number;
  goalZ: number;
  /** 正在追的目标（怪物 id、玩家 id 或掉落物 id，取决于 goal）；-1 = 无。 */
  goalId: number;
  /** 上次记录的位置和步数，用来判断是否卡住。 */
  stuckX: number;
  stuckZ: number;
  stuckTick: number;
  /** 绕障碍时的偏转方向：-1 / 0 / 1。 */
  detour: number;
  detourUntilTick: number;
}

export interface Monster {
  id: number;
  tier: 1 | 2 | 3 | 4;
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
}

export interface Loot {
  id: number;
  alive: boolean;
  x: number;
  z: number;
  item: Item;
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

/** 每个玩家每一步的输入。联机时这就是要在网络上传的东西。 */
export interface FighterInput {
  /** 世界坐标系下想移动的方向（不要求归一化；长度 > 1 会被截到 1；(0,0) = 不动）。 */
  moveX: number;
  moveZ: number;
  /** 按下了技能键（这一步触发一次；冷却中会被忽略）。 */
  dash: boolean;
  whirlwind: boolean;
}

/** 模拟在一步里产生的事件，给画面（特效/音效）和 HUD（击杀播报/飘字）用。 */
export type SimEvent =
  | { type: 'attack'; attackerKind: 'fighter' | 'monster'; attackerId: number; targetKind: 'fighter' | 'monster'; targetId: number; damage: number; x: number; z: number; skill: boolean }
  | { type: 'whirlwind'; fighterId: number; x: number; z: number }
  | { type: 'dash'; fighterId: number; x: number; z: number }
  | { type: 'monster-death'; monsterId: number; tier: number; killerFighterId: number; x: number; z: number }
  | { type: 'fighter-death'; fighterId: number; killerKind: 'fighter' | 'monster' | 'circle'; killerId: number; killerName: string; rank: number; x: number; z: number }
  | { type: 'loot-drop'; lootId: number; item: Item; x: number; z: number }
  | { type: 'loot-pickup'; lootId: number; fighterId: number; item: Item; replaced: EquippedRarity; equipped: boolean; powerBefore: number; powerAfter: number; statsBefore: Stats; statsAfter: Stats }
  | { type: 'circle-shrink-start'; phase: number; toRadius: number }
  | { type: 'circle-shrink-end'; phase: number; radius: number }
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
  /** 掉落物只增不删（alive=false 表示已被捡走），所以下标 = id。 */
  loot: Loot[];
  circle: CircleState;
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
}

/*
 * 对外接口（由 assets/sim/match.ts 导出，签名固定）：
 *
 *   createMatch(options: CreateMatchOptions): MatchState
 *   stepMatch(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void
 *       —— 推进一步（1/60 秒），原地修改 state；inputs[i] 是 i 号玩家这一步的输入，
 *          AI 的输入由模拟自己算（传入的会被忽略）；真人没给输入就当作不动。
 *   NO_INPUT: FighterInput                —— 全零输入
 *
 * 由 assets/sim/map.ts 导出：
 *
 *   terrainHeight(x: number, z: number): number      —— 地形高度（米），纯函数，画面层用它建地形和摆物体
 *   generateMap(seed: number): GameMap
 *
 * 由 assets/sim/gear.ts 导出：
 *
 *   computeStats(gear: Fighter['gear']): Stats
 *   computePower(stats: Stats): number
 *
 * 由 assets/sim/circle.ts 导出：
 *
 *   createCircle(): CircleState
 *   stepCircle(circle: CircleState, tick: number): 'none' | 'shrink-start' | 'shrink-end'
 */

/**
 * AI 对手：每一步为一个 AI 玩家算出一份 FighterInput（和真人的输入格式完全一样）。
 *
 * 做法分两层：
 *  - “想”（每 10 步一次）：看看周围，决定现在干什么（goal）以及要不要放技能。
 *    优先级：出圈了先进圈 → 该逃就逃（被没打算打的人贴上了就让开）→ 有能打的人就打 → 提前转移进下一个圈 → 去搜刮掉落物 / 遗物 → 打合适的怪 → 找人/游走。
 *    对人的态度：开局 BOT_PEACE_SECONDS 秒内不主动打人；别人只蹭到一下不还手，连着挨打才算“他真要打我”。
 *  - “走”（每一步）：朝目标走，路上绕开障碍物；卡住了会换个方向绕。
 *
 * 搜刮（第 3 轮）：和真人同一套规则——走到掉落物旁边停下 → 按 F → 等“思考时间”（decideTick，期间站着挨打）→ 选替换或分解。
 *    换上以后战力更高就替换，否则分解换余烬；正被别的玩家打着就不搜刮（已经开着的窗口：把眼前这件想完就走开），除非是大提升。
 *    反过来，看到别人开着窗口（不能动、不能还手），势均力敌也会上去偷袭（BOT_AMBUSH_LOOTER）。
 *
 * 王冠决战（只剩两人，规则见 showdown.ts）：
 *  - 预告期：不主动动手（正打着的、被打的照常还手 / 逃），先收拾附近的战利品，再从自己这一侧走向决战场，路上顺便回血；
 *  - 风暴收拢时：进决战场和对手拉开架势；对峙一阵子以后，谁有把握谁先动手，打不过的还可以躲；
 *  - 收到决战场以后：不管多远都去找对手打，不再逃。预告过后就不再打怪、不再慢慢搜刮。
 *
 * 职业（有职业的 AI 才走，见 playClass）：先看要不要躲别人的预警，再决定放不放 Q / 大招、交不交空格；逐风绕着目标跑。
 *    打不打得过也换成算上职业的估计（killSeconds / botCanKill）。没有职业的 AI 和以前逐项一样。
 *
 * AI 的记忆全在 fighter.brain / fighter.goal 里（纯数据），本文件里的模块级变量只是每步都会重写的临时草稿。
 */
import { isSkimming, shieldCap } from './class-rules.ts';
import { effectiveSpeed, nextCast, skillConfig, skillReaches, ultReady } from './classes.ts';
import {
  ATTACK_INTERVAL_SECONDS,
  ATTACK_RANGE,
  BOT_AMBUSH_LOOTER,
  BOT_ENGAGE_POWER_RATIO,
  BOT_AUTO_DISMANTLE_MARGIN,
  BOT_FLEE_HP_FRACTION,
  BOT_LOOT_BIG_UPGRADE_FRACTION,
  BOT_LOOT_FINISH_ITEM_HP_FRACTION,
  BOT_LOOT_UNDER_ATTACK_SECONDS,
  BOT_PEACE_SECONDS,
  BOT_PROVOKE_HITS,
  BOT_SIGHT_RADIUS,
  BOSS_TIER,
  BOT_BOSS_MIN_POWER_PER_GENERATION,
  BOT_TIER_MIN_POWER,
  CLASS_MECHANICS,
  CLASS_SYSTEM,
  CLASSES,
  type ClassSkillConfig,
  CRIT_DAMAGE_MULTIPLIER,
  DAMAGE_VARIANCE,
  DISMANTLE_EXP,
  DT,
  FIGHTER_COUNT,
  FIGHTER_RADIUS,
  LOOT_INTERACT_RADIUS,
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_LEASH_RADIUS,
  MONSTER_TIERS,
  NORMAL_MONSTER_TIER_COUNT,
  PVP_HIT_MAX_HP_FRACTION,
  RARITY_COUNT,
  SKILL_WHIRLWIND,
  STUN_IMMUNITY_SECONDS,
  STUN_SECONDS,
  TICKS_PER_SECOND,
} from './config.ts';
import { expectedDamage, wasHitBy } from './damage.ts';
import { powerAfterReplace } from './gear.ts';
import { currentLootItem } from './looting.ts';
import { isMonsterGridFresh, monsterGridMaxRadius, monsterQuery, queryMonstersNear } from './monster-grid.ts';
import { bossDropCount, bossDropRarityWeights, campRange } from './monsters.ts';
import { getObstacleGrid, gridCellIndex } from './movement.ts';
import { worldTerrain } from './world-terrain.ts';
import { detourAroundWater, hasWater, waterBetween, type WaterDetour } from './world-water.ts';
import { nextFloat } from './rng.ts';
import type { BotGoal, CastState, ClassSkillId, Fighter, FighterInput, Item, LootSourceKind, MatchState, Monster, ShowdownState } from './types.ts';

// ───────────── AI 行为参数（只影响 AI 的决策，不是玩法数值） ─────────────

/** 多少步重新决策一次。 */
const THINK_INTERVAL = 10;
/** 离缩圈开始还有这么多秒时，就按“下一个圈”来规划（提前转移）。 */
const ROTATE_EARLY_SECONDS = 45;
/** 离规划圈的边缘不到这么多米就往里走。 */
const ROTATE_MARGIN = 8;
/** 转移时走到规划圈边缘以内这么多米。 */
const ROTATE_DEPTH = 26;
/** 圈小于这个半径后进入决战：见人就打，不再逃。 */
const ENDGAME_RADIUS = 60;
/** 王冠决战：在决战场里站到离圆心“半径 × 这个比例”的地方（不踩到趴在正中的首领）。 */
const SHOWDOWN_STAND_FRACTION = 0.75;
/** 王冠决战：从自己来的那一侧进场，但和对手至少隔开这么大的角度（弧度），别两个人肩并肩站着等开打。 */
const SHOWDOWN_FACE_OFF_ANGLE = Math.PI * 0.6;
/** 王冠决战开始多少秒以后，有把握的一方才主动动手（之前先进场、对峙；被打了随时还手）。 */
const SHOWDOWN_FIRST_STRIKE_SECONDS = 22;
/** 王冠决战对峙时绕着场子慢慢走，不站桩：每次往前挪这么大的角度（弧度），用几成的速度走。两人往同一个方向绕，所以距离不变。 */
const SHOWDOWN_CIRCLING_ANGLE = 0.5;
const SHOWDOWN_CIRCLING_PACE = 0.45;
/**
 * 有职业的 AI 每隔这么多秒换一次方向，来回踱步：对手站着不动时，一直往一边绕很快就走到“再走就离他太近”的地方，
 * 会在那里空站二三十秒。两人按同一个钟点换向，距离还是不变。
 */
const SHOWDOWN_PACE_TURN_SECONDS = 5;
/** 主动开打要求“我杀他的时间 ≤ 他杀我的时间 × 这个系数”；系数随缩圈轮数变大（越到后面越敢打）。 */
const AGGRESSION_BASE = 0.55;
const AGGRESSION_PER_PHASE = 0.05;
/** 对手残血到“我杀他比他杀我快很多”时，不看战力直接追。 */
const OPPORTUNIST_RATIO = 0.45;
/** 被人认真打了（连着挨了 BOT_PROVOKE_HITS 下），只要不是明显打不过就还手。 */
const RETALIATE_RATIO = 1.2;
/**
 * 没打算打的人贴到这么近、还把我当成了普攻目标（多半是真人打完怪顺手蹭过来）：我自己走开，不还手也不用冲刺。
 * 他要是追上来接着打，挨够 BOT_PROVOKE_HITS 下就算他真要打，那时再按“还手 / 逃跑”处理。
 */
const BUMP_RADIUS = 7;
/**
 * 给真人留怪：真人离一只怪不到 HUMAN_RESERVE_RADIUS 米时，我要比他近出 HUMAN_YIELD_MARGIN 米以上才去打它，
 * 否则留给他、我换一窝（不跟真人抢他眼前的怪）。
 * 这样开局真人走向最近的那窝怪时，不会和同出生点的 AI 挤到一起。
 */
const HUMAN_RESERVE_RADIUS = 80;
const HUMAN_YIELD_MARGIN = 16;
/** 明显打不过的人靠到这么近就跑。 */
const THREAT_RADIUS = 16;
const OUTGUNNED_RATIO = 1.4;
/** 逃跑状态要回到这个血量比例才结束。 */
const FLEE_RECOVER_HP_FRACTION = 0.5;
/** 怪物旁边这么近已经有别的玩家（而且比我近）时，这只怪让给他。 */
const CONTEST_RADIUS = 12;
/** 同路的玩家离我不到这么远、又比我离怪更近时，这只怪也让给他（开局同一出生点的两个人不会挤去打同一窝）。 */
const NEIGHBOUR_RADIUS = 18;
/**
 * 没打算打的人，走路时绕开他这么远（圆心距离）。
 * AI 自己不会对“没打算打的人”出手，但真人站定时会自动打普攻距离（双方半径 + ATTACK_RANGE）内的人，
 * 所以 AI 不想打的时候要主动留出这段距离，别往真人身上蹭。
 */
const FIGHTER_AVOID_RADIUS = FIGHTER_RADIUS * 2 + ATTACK_RANGE + 1;
/** 追人：对方在跑、我又不比他快、距离还超过这么多米、冲刺也没好，就不追了。 */
const CHASE_GIVE_UP_DISTANCE = 7;
/** 多远以内的“能让我变强”的装备值得专门去搜刮。 */
const LOOT_SEEK_RADIUS = 45;
/** 多远以内的“用不上”的装备也顺路去搜刮（分解换余烬）。 */
const LOOT_EXP_SEEK_RADIUS = 16;
/** 走到离掉落物 / 遗物这么近就停下按 F（要明显小于 LOOT_INTERACT_RADIUS）。 */
const LOOT_STOP_DISTANCE = LOOT_INTERACT_RADIUS * 0.4;
/** 身边这么近还有盯着我的怪时先不搜刮（开着窗口不能还手，先把怪清掉）。 */
const LOOT_MONSTER_CLEAR_RADIUS = 9;
/** 给真人留装备：真人离一件掉落物不到这么远、而且不比我远出 LOOT_HUMAN_YIELD_MARGIN 米时，这件留给他。 */
const LOOT_HUMAN_RESERVE_RADIUS = 25;
const LOOT_HUMAN_YIELD_MARGIN = 8;
/** 估算“打这一档怪值不值”时，1 点余烬折算成多少“品质档数的提升”。 */
const EXP_VALUE = 0.004;
/** 打怪时预留的安全余量：预计掉血不能超过（当前血 − 逃跑线）× 这个比例。 */
const FARM_SAFETY = 0.85;
/** 估算打怪时间时，给“走位、转身”留的一点时间（秒）。 */
const BOT_HIT_LATENCY = 0.5;
/** 打一窝怪时，实际掉血大约是“一只一只砍、全程被围着打”这个算法的多少（按全 AI 对局实测校准）。 */
const BOT_PACK_DAMAGE_FACTOR = 0.55;
/**
 * 估算“打这一窝会不会把隔壁的窝也引过来”：别的窝里还在待机的怪，离我站着打的位置不到这么远就算会被引来
 * （怪物的警戒距离再留 1 米余量）。怪物密度是原来的三倍以后，内圈两窝之间常常只隔十几米，不算这个 AI 会低估危险。
 */
const BOT_PULL_RADIUS = MONSTER_AGGRO_RADIUS + 1;
/** 别的窝里盯着我的怪：离我这么远以内（按方框量）才算进危险里。比拴绳距离略大。 */
const ON_ME_RADIUS = MONSTER_LEASH_RADIUS + 3;
/** 逃跑时一次往前跑这么远（米）。 */
const FLEE_DISTANCE = 18;
/** 逃跑时可以偏离“正背离威胁”方向的角度（度）：不偏，左右各偏一点……最多偏到侧面，不会往回跑。按偏角从小到大、一左一右排。 */
const FLEE_TURNS: readonly number[] = [0, 25, -25, 50, -50, 75, -75];
const FLEE_TURN_COS: readonly number[] = FLEE_TURNS.map((d) => Math.cos((d * Math.PI) / 180));
const FLEE_TURN_SIN: readonly number[] = FLEE_TURNS.map((d) => Math.sin((d * Math.PI) / 180));
/**
 * 挑逃跑方向时，一只会被惊动的待机怪算多大的“代价”：它追着我打这么多秒，能打掉我几成血（上限）。
 * 这样越里面的怪越“贵”：惊动一窝烬鳞龙裔和惊动一窝棘妖不再是一回事。再弱的怪也至少算 FLEE_MIN_MONSTER_COST。
 */
const FLEE_DANGER_SECONDS = 8;
const FLEE_MIN_MONSTER_COST = 0.05;
/**
 * 逃跑终点每比“不该越过的那条线”更靠里 1 米，加这么多代价（和上面同一个单位：直直往里跑一程 18 米 = 1.8，比惊动一窝怪还贵）。
 * 那条线怎么定见 pickFleeDirection 的注释（越往里怪越强，往里逃只会越跑越糟）。
 */
const FLEE_INWARD_COST_PER_METER = 0.1;
/** 两条路代价一样时：偏得少的优先（每多偏一档加这么多）；偏得一样多（一左一右）时朝外的优先。都远小于一只怪的代价。 */
const FLEE_TURN_COST = 0.002;
const FLEE_OUTWARD_BONUS = 0.001;
/**
 * 有职业的 AI 换目标的惯性：刚换过目标，这么多步（0.75 秒）以内不再换，除非是急事（见 think 里的 urgent）或者目标没了。
 * 它每 10 步就从头挑一遍，两个目标差不多时会来回换，看着就是在原地一左一右地抽。
 */
const GOAL_KEEP_TICKS = 45;
/** 要打的人离我这么近就是急事，马上转过去打。 */
const GOAL_URGENT_FIGHT_RADIUS = 6;
/**
 * 逃跑时，和正在跑的方向差出 60 度以上的大拐弯，至少隔这么多步（1 秒）才拐一次；最近的威胁在 FLEE_BLOCKED_RADIUS 米以内、
 * 正挡在前面就马上拐。威胁没了也至少跑满这么多步再回头，免得一回头又撞上。
 */
const FLEE_KEEP_TICKS = 60;
const FLEE_KEEP_COS = 0.5;
const FLEE_BLOCKED_RADIUS = 8;
const FLEE_BLOCKED_COS = 0.5;
/** 逃跑惯性看前面多少米（出不出圈、有没有深水）；沿圈边两个方向离威胁差不多时，差多少以内算“差不多”。 */
const FLEE_LOOK_AHEAD = 8;
const FLEE_EVEN_COS = 0.35;
/** 技能带来的额外输出估计。 */
const SKILL_DPS_BONUS = 1.12;
/** 没怪可打时，从第几轮缩圈开始满地图找人打。 */
const HUNT_FROM_PHASE = 5;
/** 不打首领时，绕开它这么远。 */
const BOSS_AVOID_RADIUS = MONSTER_AGGRO_RADIUS + 2;
/** 探路看多远（米）。 */
const LOOK_AHEAD = 5;
/** 判断卡住：这么多步里位移不到 STUCK_DISTANCE 米（而且本来想走）。 */
/** 隔着深水时隔多少步重新找一次路。 */
const ROUTE_TICKS = 12;
/** 新找到的路要比正在走的这条近这么多米以上才改道。 */
const ROUTE_STICK = 8;
/** 对手在河对岸、绕过去要多走这么多米以上：不去打他，也不当他是眼前的威胁。 */
const ACROSS_WATER_IGNORE = 26;
/** 逃跑方向前面多少米以内是深水就算“前面没路”；一头撞上水的代价（和撞上怪窝是同一把尺子，1 = 掉光血）。 */
const FLEE_WATER_COST = 0.6;
const STUCK_CHECK_TICKS = 90;
const STUCK_DISTANCE = 1.5;
const DETOUR_TICKS = 45;
const DETOUR_ANGLE = 1.2;

// ───────────── AI 用职业的参数（只影响有职业的 AI 怎么打，不是玩法数值） ─────────────

/** 估算对打时，每个技能打玩家大约有几成打得中（对手会走开、会冲刺躲）。 */
const SKILL_LAND: Readonly<Record<ClassSkillId, number>> = {
  verdict: 0.6, finale: 0.5, whirl: 0.85, 'crimson-tide': 0.6, skim: 0.8, 'long-gale': 1, 'mist-blade': 0.8, 'thousand-mist': 1,
};
/** 估算逐风攒风势时，当它有几成时间在跑。 */
const GALE_RUN_SHARE = 0.8;
/** 估算对打时，再能吸血的人，挨的伤害也至少有这么大比例是真的掉了（血是先掉后回的，溢出也浪费）。 */
const DRAIN_FLOOR = 0.25;
/** 估算打怪时，能吸回来的血只信这么多（满血时吸的都浪费了）。 */
const FARM_HEAL_TRUST = 0.6;
/** 看见预警会打到自己：有这么大几率反应过来要躲；反应过来要花多久（秒）。反应过来也可能来不及。 */
const DODGE_CHANCE = 0.6;
const DODGE_REACTION_SECONDS = { min: 0.15, max: 0.35 };
/** 躲技能时多让出这么多米，免得擦着边挨打。 */
const DODGE_MARGIN = 0.4;
/** 大招满了以后，这么多秒身边都没有要打的人，才舍得拿来清怪；而且一次至少要扫到这么多只。 */
const ULT_SPARE_SECONDS = 20;
const ULT_SPARE_MONSTERS = 4;
/** 只数少但够肉（内圈的怪）：加起来还要砍这么多刀也算一大窝。 */
const ULT_SPARE_SWINGS = 10;
/** 要打的人离我这么近就算“碰上人了”，大招接着留给他。 */
const ULT_FOE_RADIUS = 25;
/** 对手（或首领）已经在眼前，等好时机最多等这么多秒，再不放就是浪费。 */
const ULT_PATIENCE_SECONDS = 4;
/** 放完大招至少隔这么多步才起手 Q（21 步 = 0.35 秒）：立刻接上的话，大招的收招动作当场就被切掉。 */
const ULT_RECOVER_TICKS = 21;
/** 裁决斩碰上一直在动的对手：每一步有这么大几率不等了，照着他要去的地方砍。 */
const VERDICT_GAMBLE = 0.03;
/** 对手横着走得比这慢（米/秒），直线就容易砍中。 */
const EASY_SIDE_SPEED = 2;
/** 清怪用 Q：省下来的刀数到这么多才放（一只残血的怪补一刀就行，不值得）。 */
const SWEEP_MIN_VALUE = 1;
/** 赤潮要留到血量低于这么多才开（打人 / 打怪）。 */
const TIDE_HP_FRACTION = 0.6;
/** 血影冲：血量低于这么多、一路能穿过这么多个敌人，才专门拿来回血。 */
const BLOOD_DASH_HP_FRACTION = 0.75;
const BLOOD_DASH_MIN_HITS = 2;
/** 千雾：血量低于这么多，或者对手正在爆发，才开。 */
const MIST_HP_FRACTION = 0.55;
/** 雾步：对手（或怪）的下一刀在这么多秒以内落下来才交；自己的刀至少还要等这么久才好（冲出去不耽误砍）。 */
const MIST_STEP_THREAT_SECONDS = 0.25;
const MIST_STEP_FREE_SECONDS = 0.35;
/** 打怪时，从第几档起才值得用雾步躲一下（弱的怪打一下不疼，冲出去反而耽误）。 */
const MIST_STEP_MIN_TIER = 3;
/** 冲过去打怪：身边这么多米以内有别的玩家时不冲，空格留着防身。 */
const DASH_FARM_CLEAR_RADIUS = 24;
/** 逐风的第二次突进：离上一次至少隔这么多秒；除非威胁已经贴到这么近。 */
const GALE_DASH_GAP_SECONDS = 1.2;
const GALE_DASH_PANIC_RADIUS = 3.5;
/** 逐风绕着目标跑：离“刚好够得着”再近这么多米；每次想的时候有这么大几率掉头，免得路线太好猜。 */
const ORBIT_INSIDE = 0.9;
const ORBIT_TURN_CHANCE = 0.05;
/** 对手开着赤潮 / 千雾：退到够不着的地方再多这么多米；还剩不到这么多秒就不退了。 */
const BACK_OFF_MARGIN = 0.8;
const BACK_OFF_MIN_SECONDS = 0.35;

const { opening: OPENING, blood: BLOOD, gust: GUST, riposte: RIPOSTE } = CLASS_MECHANICS;
const secondsToTicks = (s: number): number => Math.round(s * TICKS_PER_SECOND);
/** 普攻打得到玩家的圆心距离。 */
const FIGHTER_REACH = FIGHTER_RADIUS * 2 + ATTACK_RANGE;
const ULT_SPARE_TICKS = secondsToTicks(ULT_SPARE_SECONDS);
const PATIENCE_TICKS = secondsToTicks(ULT_PATIENCE_SECONDS);
const MIST_STEP_THREAT_TICKS = secondsToTicks(MIST_STEP_THREAT_SECONDS);

const ROTATE_EARLY_TICKS = ROTATE_EARLY_SECONDS * TICKS_PER_SECOND;
const PEACE_TICKS = BOT_PEACE_SECONDS * TICKS_PER_SECOND;
const LOOT_UNDER_ATTACK_TICKS = Math.round(BOT_LOOT_UNDER_ATTACK_SECONDS * TICKS_PER_SECOND);
const SHOWDOWN_FIRST_STRIKE_TICKS = SHOWDOWN_FIRST_STRIKE_SECONDS * TICKS_PER_SECOND;
const MELEE_STOP = ATTACK_RANGE * 0.6;

// ───────────── 每步重写的临时草稿（不是状态） ─────────────

const botInputs: FighterInput[] = [];
const goalPoint = { x: 0, z: 0, stop: 0, valid: false };
const steerOut = { x: 0, z: 0 };
const route: WaterDetour = { x: 0, z: 0, length: 0 };
const camp = { start: 0, end: 0 };
/** 每档怪对我值多少（下标 = 档位 - 1；首领那一格按它现在是第几代算）。 */
const tierValue: number[] = MONSTER_TIERS.map(() => 0);
/** 挑逃跑方向时的草稿：附近待机的怪相对我的位置和权重。 */
const fleeRelX: number[] = [];
const fleeRelZ: number[] = [];
const fleeWeight: number[] = [];
/** 挑怪时的候选：id、直线距离、划算程度的上限（不算绕路）。 */
const farmId: number[] = [];
const farmDist: number[] = [];
const farmRate: number[] = [];

function inputFor(id: number): FighterInput {
  while (botInputs.length <= id) {
    botInputs.push({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none', autoDismantleBelow: undefined });
  }
  return botInputs[id]!;
}

/** 首领是最后一只怪。 */
function bossOf(state: MatchState): Monster | undefined {
  const m = state.monsters[state.monsters.length - 1];
  return m !== undefined && m.tier === BOSS_TIER && m.alive ? m : undefined;
}

// ───────────── 有职业时的估算 ─────────────

/** 治疗打几折：现在中着重创就按重创算；对手是裁锋的话，预计有一部分时间会中。 */
function healFactor(f: Fighter, by: Fighter | null = null): number {
  if (f.cls.woundTicks > 0) return CLASS_SYSTEM.woundHealFactor;
  if (by === null || by.classId === null) return 1;
  const q = CLASSES[by.classId].q;
  return 1 - (1 - CLASS_SYSTEM.woundHealFactor) * (q.woundSeconds / (q.cooldownSeconds || 1)) * skillLand(q, f);
}

/** 从现在的血打到死，平均吸血多少（血债：残血以后那一段吸得更多）。 */
function averageLifesteal(f: Fighter): number {
  const ls = f.stats.lifesteal;
  if (f.classId !== 'bloodpact') return ls;
  const line = f.stats.maxHp * BLOOD.debtHpFraction;
  return ls + (Math.min(ls * BLOOD.debtFactor, BLOOD.debtCap) - ls) * (f.hp > line ? line / f.hp : 1);
}

/** 平均每一下因为暴击变成几倍。openings = 能连着砍同一个目标，裁锋的必暴算得上。 */
function critFactor(a: Fighter, openings: boolean): number {
  if (a.classId !== 'cleaver') return 1 + a.stats.crit * (CRIT_DAMAGE_MULTIPLIER - 1);
  const p = openings ? a.stats.crit + (1 - a.stats.crit) / OPENING.hits : a.stats.crit;
  return 1 + p * (OPENING.critMultiplier[a.cls.tier] - 1);
}

/** 逐风的普攻里，满层风势的占几成。 */
function gustShare(a: Fighter): number {
  const meters = (GUST.metersPerLayer / GUST.gainFactor[a.cls.tier]) * (GUST.layers - GUST.keepLayers[a.cls.tier]);
  const share = (a.stats.speed * GALE_RUN_SHARE * ATTACK_INTERVAL_SECONDS) / meters;
  return share < 1 ? share : 1;
}

/** a 站着和 t 对打，平均每秒打掉他多少血（暴击、连击、闪避、反击、职业机制、Q 都摊进去；大招另算）。 */
function duelDps(a: Fighter, t: Fighter): number {
  const land = 1 - t.stats.dodge;
  const swings = 1 + a.stats.combo;
  let hits = land * swings;
  if (a.classId === 'gale') hits += gustShare(a) * (GUST.damageMultiplier - land);
  else if (a.classId === 'mist') {
    // 他这一轮出手被我躲掉过至少一下，我的下一刀就是反隙。
    hits += (1 - (1 - a.stats.dodge) ** (1 + t.stats.combo)) * (RIPOSTE.damageMultiplier[a.cls.tier] - land);
  }
  hits += a.stats.counter * (1 - a.stats.dodge);
  let perSecond = hits / ATTACK_INTERVAL_SECONDS;
  if (a.classId !== null) {
    const q = CLASSES[a.classId].q;
    perSecond += (q.damageMultiplier * skillLand(q, t)) / q.cooldownSeconds;
  }
  // 被他打晕的那些时间出不了手。
  const stunRate = (t.stats.stun * (1 - a.stats.dodge) * (1 + t.stats.combo)) / ATTACK_INTERVAL_SECONDS;
  const stunned = stunRate > 0 ? STUN_SECONDS / (STUN_SECONDS + STUN_IMMUNITY_SECONDS + 1 / stunRate) : 0;
  return expectedDamage(a.stats.atk, t.stats.def) * critFactor(a, true) * perSecond * (1 - stunned);
}

/** 这个技能打得中 t 的几成；逐风一直在绕圈，直线多半砍空。 */
function skillLand(cfg: ClassSkillConfig, t: Fighter): number {
  return SKILL_LAND[cfg.id] * (cfg.shape.kind === 'line' && t.classId === 'gale' ? 0.5 : 1);
}

/** 平均以外的爆发：现在就好了的 Q、满了的或正开着的大招，预计一共能打掉 t 多少血。 */
function duelBurst(a: Fighter, t: Fighter): number {
  if (a.classId === null) return 0;
  const { q, ult } = CLASSES[a.classId];
  const cap = t.stats.maxHp * PVP_HIT_MAX_HP_FRACTION;
  const base = expectedDamage(a.stats.atk, t.stats.def) * critFactor(a, false);
  let burst = a.skillCdTicks[1] === 0 ? Math.min(base * q.damageMultiplier, cap) * skillLand(q, t) : 0;
  // 正开着的大招只算剩下的那一截。
  const left = (a.cls.tideTicks + a.cls.galeTicks + a.cls.mistTicks) / TICKS_PER_SECOND;
  const seconds = ultReady(a) ? ult.durationSeconds : left;
  if (seconds === 0 && !ultReady(a)) return burst;
  const land = 1 - t.stats.dodge;
  if (a.classId === 'cleaver') burst += Math.min(base * ult.damageMultiplier, cap) * skillLand(ult, t);
  else if (a.classId === 'bloodpact') burst += Math.min((base * ult.damageMultiplier * seconds) / ult.tickSeconds, cap) * skillLand(ult, t);
  else if (a.classId === 'gale') burst += (base * seconds * (2 - land * (1 + a.stats.combo))) / ATTACK_INTERVAL_SECONDS;
  else burst += (base * seconds * (RIPOSTE.damageMultiplier[a.cls.tier] - land)) / ATTACK_INTERVAL_SECONDS;
  return burst > 0 ? burst : 0;
}

/**
 * a 砍死 t 大约要几秒。双方都没有职业：普攻间隔一样，直接比“血 ÷ 每刀伤害”。
 * 只要有一方有职业，就把两边的六个属性、职业机制、护盾、重创、Q 和大招好没好都算进去（只是平均的估计，不是预测）。
 */
export function killSeconds(a: Fighter, t: Fighter): number {
  if (a.classId === null && t.classId === null) return t.hp / expectedDamage(a.stats.atk, t.stats.def);
  const dps = duelDps(a, t);
  // t 一边挨打一边吸回来的。大招期间吸得更凶（赤潮）。
  const steal = averageLifesteal(t) * healFactor(t, a);
  const ultSteal = t.classId === 'bloodpact' && (ultReady(t) || t.cls.tideTicks > 0) ? CLASSES.bloodpact.ult.lifestealFactor : 1;
  const heal = Math.min(duelBurst(t, a) * steal * ultSteal, t.stats.maxHp * PVP_HIT_MAX_HP_FRACTION);
  // 流派成型的血契，打到最后护盾大约是半满的。
  let pool = t.hp + t.cls.shield + (shieldCap(t) - t.cls.shield) / 2 + heal - duelBurst(a, t);
  if (pool < t.hp * 0.1) pool = t.hp * 0.1;
  let net = dps - duelDps(t, a) * steal;
  if (net < dps * DRAIN_FLOOR) net = dps * DRAIN_FLOOR;
  // 千雾期间谁也打不中他。
  const mist = t.classId === 'mist' ? (ultReady(t) ? CLASSES.mist.ult.durationSeconds : t.cls.mistTicks / TICKS_PER_SECOND) : 0;
  return pool / net + mist;
}

/** 有职业的人打怪时，平均每一刀相当于几刀（暴击、连击、风势、反隙）。没有职业恒为 1：旧的估算不看这些。 */
function farmFactor(f: Fighter, boss: boolean): number {
  if (f.classId === null) return 1;
  let hits = 1 + f.stats.combo;
  if (f.classId === 'gale') hits += gustShare(f) * (GUST.damageMultiplier - 1);
  // 一般是两三只一起打我。
  else if (f.classId === 'mist') hits += (1 - (1 - f.stats.dodge) ** 2) * (RIPOSTE.damageMultiplier[f.cls.tier] - 1);
  return hits * critFactor(f, boss);
}

/**
 * 估算能不能安全打掉这只怪：预计挨的总伤害 ≤ （当前血 − 逃跑线）× 安全余量。
 * 算进去的怪有三部分：
 *  - 它同一窝的同伴；
 *  - 别的窝里已经盯上我的怪（正在追我 / 打我的）；
 *  - 别的窝里还在待机、但离我打它时站的位置不到 BOT_PULL_RADIUS 米的怪（一开打就会被引过来）。
 * 后两部分是“多窝夹击”的危险：按“先清掉这一窝，再一只一只清它们，这期间它们一直在打我”来估。
 */
export function botCanKill(state: MatchState, f: Fighter, m: Monster): boolean {
  const cfg = MONSTER_TIERS[m.tier - 1]!;
  const monsters = state.monsters;
  const incomingDps = expectedDamage(m.atk, f.stats.def) / cfg.attackIntervalSeconds;
  campRange(m.id, m.tier, camp);
  const campStart = camp.start;
  const campEnd = camp.end;
  let mates = 0;
  for (let i = campStart; i < campEnd; i++) if (monsters[i]!.alive) mates++;
  if (mates < 1) mates = 1;
  // 首领血厚：按持续输出算（含技能加成）。小怪血薄：按“几刀一只”算（按最低伤害算，保守一点）。
  const edge = farmFactor(f, m.tier === BOSS_TIER);
  const myDps = (f.stats.atk / ATTACK_INTERVAL_SECONDS) * SKILL_DPS_BONUS * edge;
  const hit = f.stats.atk * (1 - DAMAGE_VARIANCE) * edge;
  let firstTime: number;
  let eachTime: number;
  if (m.tier === BOSS_TIER) {
    firstTime = m.hp / myDps;
    eachTime = m.maxHp / myDps;
  } else {
    // 第一刀是立刻出手的所以少算一个间隔。
    firstTime = (Math.ceil(m.hp / hit) - 1) * ATTACK_INTERVAL_SECONDS + BOT_HIT_LATENCY;
    eachTime = Math.ceil(m.maxHp / hit) * ATTACK_INTERVAL_SECONDS;
  }
  // 一窝 n 只同时打我：第一只死之前挨 n 份伤害，之后依次减少。
  let taken = incomingDps * (firstTime * mates + (eachTime * (mates - 1) * mates) / 2);
  /** 要打掉的血一共多少（算能吸回多少用）。 */
  let toKill = m.hp + m.maxHp * (mates - 1);

  // 别的窝：已经盯上我的，和我站过去打时会被引来的。
  // 我打 m 时站的位置：从 m 朝我这边退开一个普攻站位的距离（我已经更近的话就是我现在的位置）。
  let px = f.x;
  let pz = f.z;
  const fdx = f.x - m.x;
  const fdz = f.z - m.z;
  const fd = Math.sqrt(fdx * fdx + fdz * fdz);
  const stand = FIGHTER_RADIUS + m.radius + MELEE_STOP;
  if (fd > stand) {
    px = m.x + (fdx / fd) * stand;
    pz = m.z + (fdz / fd) * stand;
  }
  let others = 0;
  // 清完这一窝要多久；之后每清一只别的怪，再往后推一段。
  let clock = firstTime + eachTime * (mates - 1);
  // 有这一步的怪物网格就只看附近的，没有就全表扫；两条路都按 id 从小到大、判断条件一样，结果完全相同。
  const useGrid = isMonsterGridFresh(state);
  // 第一遍：别的窝里已经盯上我的（只算拴绳距离以内的；更远的马上就会放弃）。
  let count = useGrid ? queryMonstersNear(f.x, f.z, ON_ME_RADIUS) : monsters.length;
  for (let k = 0; k < count; k++) {
    const i = useGrid ? monsterQuery[k]! : k;
    if (i >= campStart && i < campEnd) continue;
    const o = monsters[i]!;
    if (!o.alive || o.returning || o.targetFighterId !== f.id) continue;
    const dx = o.x - f.x;
    const dz = o.z - f.z;
    if (dx > ON_ME_RADIUS || dx < -ON_ME_RADIUS || dz > ON_ME_RADIUS || dz < -ON_ME_RADIUS) continue;
    clock += o.tier === BOSS_TIER ? o.hp / myDps : Math.ceil(o.hp / hit) * ATTACK_INTERVAL_SECONDS;
    taken += (expectedDamage(o.atk, f.stats.def) / MONSTER_TIERS[o.tier - 1]!.attackIntervalSeconds) * clock;
    toKill += o.hp;
    others++;
  }
  // 第二遍：别的窝里还在待机、离我站的位置够近的（一开打就会被引来）。盯着别人的不算。
  count = useGrid ? queryMonstersNear(px, pz, BOT_PULL_RADIUS) : monsters.length;
  for (let k = 0; k < count; k++) {
    const i = useGrid ? monsterQuery[k]! : k;
    if (i >= campStart && i < campEnd) continue;
    const o = monsters[i]!;
    if (!o.alive || o.returning || o.targetFighterId >= 0) continue;
    const dx = o.x - px;
    const dz = o.z - pz;
    if (dx > BOT_PULL_RADIUS || dx < -BOT_PULL_RADIUS || dz > BOT_PULL_RADIUS || dz < -BOT_PULL_RADIUS) continue;
    if (dx * dx + dz * dz > BOT_PULL_RADIUS * BOT_PULL_RADIUS) continue;
    clock += o.tier === BOSS_TIER ? o.hp / myDps : Math.ceil(o.hp / hit) * ATTACK_INTERVAL_SECONDS;
    taken += (expectedDamage(o.atk, f.stats.def) / MONSTER_TIERS[o.tier - 1]!.attackIntervalSeconds) * clock;
    toKill += o.hp;
    others++;
  }
  // 实际上怪是陆续跑过来的，顺劈和钢刃回旋又会一次带走好几只，所以一群怪打下来掉的血比“一只一只砍”少得多。
  if (mates + others > 1) taken *= BOT_PACK_DAMAGE_FACTOR;
  let budget = (f.hp - f.stats.maxHp * BOT_FLEE_HP_FRACTION) * FARM_SAFETY;
  if (f.classId !== null) {
    taken = taken * (1 - f.stats.dodge) - toKill * averageLifesteal(f) * healFactor(f) * FARM_HEAL_TRUST;
    budget += f.cls.shield;
  }
  return taken <= budget;
}

/** 打这一档怪对我有多大价值：掉落里“比我身上好”的期望提升量，加上分解能换到的余烬（所以装备到顶了也还值得打）。 */
function computeTierValues(state: MatchState, f: Fighter): void {
  const boss = bossOf(state);
  for (let t = 0; t < MONSTER_TIERS.length; t++) {
    const cfg = MONSTER_TIERS[t]!;
    // 首领按“现在这一代”的掉落算：越往后的代掉得越多越好，也就越值得打（打不打得过另算，见 botCanKill）。
    const isBoss = cfg.tier === BOSS_TIER && boss !== undefined;
    const weights = isBoss ? bossDropRarityWeights(boss.generation) : cfg.dropRarityWeights;
    const dropCount = isBoss ? bossDropCount(boss.generation) : cfg.dropCount;
    let v = 0;
    for (let r = 0; r < RARITY_COUNT; r++) {
      const w = weights[r]!;
      if (w <= 0) continue;
      let gain = 0;
      for (let s = 0; s < 4; s++) {
        const worn = f.gear[s]!;
        const have = worn === null ? -1 : worn.rarity;
        if (r > have) gain += r - have;
      }
      v += w * (gain / 4 + DISMANTLE_EXP[r]! * EXP_VALUE);
    }
    tierValue[t] = v * dropCount * cfg.dropChance;
  }
}

/** 把 AI 当前目标换算成“要走到的点”和“离多近就可以停”。目标失效时 valid = false。 */
function resolveGoal(state: MatchState, f: Fighter): void {
  const b = f.brain;
  goalPoint.valid = true;
  if (f.goal === 'fight') {
    const t = state.fighters[b.goalId];
    if (t === undefined || !t.alive) {
      goalPoint.valid = false;
      return;
    }
    goalPoint.x = t.x;
    goalPoint.z = t.z;
    goalPoint.stop = FIGHTER_RADIUS * 2 + MELEE_STOP;
  } else if (f.goal === 'farm') {
    const m = state.monsters[b.goalId];
    if (m === undefined || !m.alive || m.returning) {
      goalPoint.valid = false;
      return;
    }
    goalPoint.x = m.x;
    goalPoint.z = m.z;
    goalPoint.stop = FIGHTER_RADIUS + m.radius + MELEE_STOP;
  } else if (f.goal === 'loot') {
    const l = b.goalLootKind === 'bag' ? state.bags[b.goalId] : state.loot[b.goalId];
    if (l === undefined || !l.alive) {
      goalPoint.valid = false;
      return;
    }
    goalPoint.x = l.x;
    goalPoint.z = l.z;
    goalPoint.stop = LOOT_STOP_DISTANCE;
  } else {
    goalPoint.x = b.goalX;
    goalPoint.z = b.goalZ;
    goalPoint.stop = 1.5;
  }
}

/**
 * 从 f 走到 (x, z) 比直线多走多少米（隔着深水才大于 0）。d = 直线距离。
 * 绕路的第一站就在 within 米（离地图中心）以外的，算走不到：半路会变成“先回圈里”，在两个目标之间来回横跳。
 */
function extraWalk(state: MatchState, f: Fighter, x: number, z: number, d: number, within = Infinity): number {
  if (!hasWater(state.map) || !detourAroundWater(state.map, f.x, f.z, x, z, route)) return 0;
  if (route.x * route.x + route.z * route.z > within * within) return Infinity;
  return route.length > d ? route.length - d : 0;
}

/**
 * 目标隔着深水时，把“要走到的点”换成绕路的第一站（桥头、浅滩口、岸边的拐角）。返回是不是在绕路。
 * 每 ROUTE_TICKS 步找一次路，中间照着走。逃跑不绕路（它自己挑方向，贴着岸滑过去就行）。
 */
function followRoute(state: MatchState, f: Fighter): boolean {
  if (f.goal === 'flee' || !hasWater(state.map)) return false;
  const b = f.brain;
  const nearStop = (b.routeX - f.x) * (b.routeX - f.x) + (b.routeZ - f.z) * (b.routeZ - f.z) < 0.8;
  if (state.tick >= b.routeTick || (b.routing && nearStop)) {
    b.routeTick = state.tick + ROUTE_TICKS;
    const was = b.routing && !nearStop;
    const wasX = b.routeX;
    const wasZ = b.routeZ;
    b.routing = detourAroundWater(state.map, f.x, f.z, goalPoint.x, goalPoint.z, route);
    b.routeX = route.x;
    b.routeZ = route.z;
    if (b.routing && was && (wasX !== b.routeX || wasZ !== b.routeZ)) {
      // 两条路差不多远时认准原来那条，别走两步就掉头（目标跟着人动的时候，两边的路程会一直差不多）。
      const fresh = route.length;
      const back = Math.sqrt((wasX - f.x) * (wasX - f.x) + (wasZ - f.z) * (wasZ - f.z));
      detourAroundWater(state.map, wasX, wasZ, goalPoint.x, goalPoint.z, route);
      if (back + route.length < fresh + ROUTE_STICK && !waterBetween(state.map, f.x, f.z, wasX, wasZ)) {
        b.routeX = wasX;
        b.routeZ = wasZ;
      }
    }
  }
  return b.routing;
}

/**
 * 探路：想朝 (dx,dz) 走（已归一化），如果前方几米内有障碍物挡路，就改成朝障碍物旁边绕。
 * 结果写进 steerOut。
 */
function steer(state: MatchState, f: Fighter, dx: number, dz: number, goalDist: number): void {
  const b = f.brain;
  if (state.tick < b.detourUntilTick && b.detour !== 0) {
    // 卡住后的脱困：一段时间内整体偏转一个角度。
    const a = DETOUR_ANGLE * b.detour;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const rx = dx * cos + dz * sin;
    const rz = dz * cos - dx * sin;
    dx = rx;
    dz = rz;
  }
  const look = goalDist < LOOK_AHEAD ? goalDist : LOOK_AHEAD;
  let bestAlong = Infinity;
  let bestLat = 0;
  let bestX = 0;
  let bestZ = 0;
  let bestClear = 0;
  /** 挡路的是一个“不想打的人”，而且已经贴得比安全距离还近。 */
  let tooClose = false;

  const map = state.map;
  const grid = getObstacleGrid(map);
  const c = gridCellIndex(grid, f.x, f.z);
  const end = grid.start[c + 1]!;
  for (let k = grid.start[c]!; k < end; k++) {
    const o = map.obstacles[grid.items[k]!]!;
    const rx = o.x - f.x;
    const rz = o.z - f.z;
    const along = rx * dx + rz * dz;
    if (along <= 0 || along > look + o.r) continue;
    const lat = dx * rz - dz * rx;
    const clear = o.r + FIGHTER_RADIUS + 0.35;
    if (lat >= clear || lat <= -clear) continue;
    if (along < bestAlong) {
      bestAlong = along;
      bestLat = lat;
      bestX = o.x;
      bestZ = o.z;
      bestClear = clear;
    }
  }

  // 首领当成一个大障碍物绕开（除非我就是来打它的、它已经盯上我、或者目标点就在它身边）。
  const boss = bossOf(state);
  if (boss !== undefined && boss.targetFighterId !== f.id && !(f.goal === 'farm' && b.goalId === boss.id)) {
    const rx = boss.x - f.x;
    const rz = boss.z - f.z;
    const dBoss2 = rx * rx + rz * rz;
    const gx = goalPoint.x - boss.x;
    const gz = goalPoint.z - boss.z;
    const r = BOSS_AVOID_RADIUS;
    if (dBoss2 > r * r && gx * gx + gz * gz > r * r) {
      const along = rx * dx + rz * dz;
      if (along > 0 && along <= look + r + 4 && along < goalDist) {
        const lat = dx * rz - dz * rx;
        if (lat < r + 1 && lat > -(r + 1) && along < bestAlong) {
          bestAlong = along;
          bestLat = lat;
          bestX = boss.x;
          bestZ = boss.z;
          bestClear = r + 1;
        }
      }
    }
  }

  // 不打算打的人也当成障碍物绕开，免得“路过”变成自动互砍。
  // 正在打人/逃跑（逃跑有自己的方向）、决战阶段、或者目标点就在他身边时不绕。
  if (f.goal !== 'fight' && f.goal !== 'flee' && state.circle.radius >= ENDGAME_RADIUS) {
    const fighters = state.fighters;
    const r = FIGHTER_AVOID_RADIUS;
    for (let i = 0; i < fighters.length; i++) {
      const o = fighters[i]!;
      if (o === f || !o.alive) continue;
      const rx = o.x - f.x;
      const rz = o.z - f.z;
      const along = rx * dx + rz * dz;
      if (along <= 0 || along > look + r || along >= bestAlong) continue;
      const lat = dx * rz - dz * rx;
      if (lat >= r || lat <= -r) continue;
      const gx = goalPoint.x - o.x;
      const gz = goalPoint.z - o.z;
      if (gx * gx + gz * gz <= r * r) continue;
      bestAlong = along;
      bestLat = lat;
      bestX = o.x;
      bestZ = o.z;
      bestClear = r;
      tooClose = rx * rx + rz * rz < r * r;
    }
  }

  if (bestAlong !== Infinity) {
    // 障碍物在我前进路线的哪一侧，就从另一侧绕。
    const side = bestLat > 0 ? -1 : 1;
    let tx = bestX + -dz * side * (bestClear + 0.4) - f.x;
    let tz = bestZ + dx * side * (bestClear + 0.4) - f.z;
    if (tooClose) {
      // 已经在安全距离以内：朝“绕行点”走还是会越走越近，改成横着让开并稍微往后撤。
      const ox = bestX - f.x;
      const oz = bestZ - f.z;
      const od = Math.sqrt(ox * ox + oz * oz);
      tx = -dz * side;
      tz = dx * side;
      if (od > 1e-6) {
        tx -= (ox / od) * 0.6;
        tz -= (oz / od) * 0.6;
      }
    }
    const len = Math.sqrt(tx * tx + tz * tz);
    if (len > 1e-6) {
      dx = tx / len;
      dz = tz / len;
    }
  }
  steerOut.x = dx;
  steerOut.z = dz;
}

/**
 * 逃跑方向：以“背离威胁”的方向 (dx, dz) 为准，再看左右各偏一些的几条路，挑代价最小的一条。结果写进 steerOut。
 * 代价有两部分：
 *  - 沿途（FLEE_DISTANCE 米内）会惊动的待机怪：每只按“它能打掉我几成血”算（见 FLEE_DANGER_SECONDS），不是一只算 1；
 *  - 往里跑过头：终点比“不该越过的那条线”每靠里 1 米加 FLEE_INWARD_COST_PER_METER。
 *    那条线：fromMonsters（只是被怪追得要跑，没有人在追）时就是我现在的位置——一米也不往里；
 *    有人在追时放宽到我的战力够得上的最里面一环的内沿（BOT_TIER_MIN_POWER；人和我一样快，拐弯会被他抄近路追上，所以只拦“越过内沿”）。
 *    我已经在那条内沿以里的话（被缩圈赶进来的、追怪追进来的），也是按现在的位置算：只罚“更往里”，不逼着往外冲。
 * 代价一样时取偏得最少的；偏得一样多时取朝外的那一边。
 *
 * 为什么要管“往里”：追我的怪是我往里走的路上惹来的，它们在我身后（外侧），“背离它们”正好指向圆心；
 * 而越往里怪越强，于是一路跑一路惹上更强的怪，最后死在自己根本打不了的环带里（第 5 轮加了两档新怪以后实测出现过）。
 * 人比所有的怪都跑得快，怪追出 MONSTER_LEASH_RADIUS 米就回家，所以横着跑、朝外跑一样甩得掉。
 */
function pickFleeDirection(state: MatchState, f: Fighter, dx: number, dz: number, fromMonsters: boolean): void {
  const monsters = state.monsters;
  const useGrid = isMonsterGridFresh(state);
  const reach = FLEE_DISTANCE + BOT_PULL_RADIUS;
  const count = useGrid ? queryMonstersNear(f.x, f.z, reach) : monsters.length;
  const maxHp = f.stats.maxHp;
  // 先把附近待机的怪挑出来（盯着我的本来就在追，不用算；盯着别人的不会理我）。
  let n = 0;
  for (let k = 0; k < count; k++) {
    const i = useGrid ? monsterQuery[k]! : k;
    const m = monsters[i]!;
    if (!m.alive || m.returning || m.targetFighterId >= 0) continue;
    const rx = m.x - f.x;
    const rz = m.z - f.z;
    if (rx > reach || rx < -reach || rz > reach || rz < -reach) continue;
    fleeRelX[n] = rx;
    fleeRelZ[n] = rz;
    // 这只怪追着我打 FLEE_DANGER_SECONDS 秒能打掉我几成血（首领、内圈的怪自然就贵）。
    let w = ((expectedDamage(m.atk, f.stats.def) / MONSTER_TIERS[m.tier - 1]!.attackIntervalSeconds) * FLEE_DANGER_SECONDS) / maxHp;
    if (w < FLEE_MIN_MONSTER_COST) w = FLEE_MIN_MONSTER_COST;
    fleeWeight[n] = w;
    n++;
  }
  // 不该越过的那条线（离地图中心多少米；怪物环带是按地图中心排的）。
  let tierIndex = 0;
  for (let t = 1; t < NORMAL_MONSTER_TIER_COUNT; t++) {
    if (f.power >= BOT_TIER_MIN_POWER[t]!) tierIndex = t;
  }
  const nowR = Math.sqrt(f.x * f.x + f.z * f.z);
  let floorR = nowR;
  if (!fromMonsters) {
    const ringR = MONSTER_TIERS[tierIndex]!.ringInner * MAP_RADIUS;
    if (ringR < floorR) floorR = ringR;
  }
  let bestCost = Infinity;
  let bestX = dx;
  let bestZ = dz;
  for (let a = 0; a < FLEE_TURNS.length; a++) {
    const cos = FLEE_TURN_COS[a]!;
    const sin = FLEE_TURN_SIN[a]!;
    const tx = dx * cos + dz * sin;
    const tz = dz * cos - dx * sin;
    // 偏得越多越靠后（FLEE_TURNS 是按偏角从小到大、一左一右排的）。
    let cost = ((a + 1) >> 1) * FLEE_TURN_COST;
    for (let k = 0; k < n; k++) {
      // 这只怪到“我 → 逃跑终点”这段路的最近距离。
      let along = fleeRelX[k]! * tx + fleeRelZ[k]! * tz;
      if (along < 0) along = 0;
      else if (along > FLEE_DISTANCE) along = FLEE_DISTANCE;
      const ox = fleeRelX[k]! - tx * along;
      const oz = fleeRelZ[k]! - tz * along;
      if (ox * ox + oz * oz < BOT_PULL_RADIUS * BOT_PULL_RADIUS) cost += fleeWeight[k]!;
    }
    const ex = f.x + tx * FLEE_DISTANCE;
    const ez = f.z + tz * FLEE_DISTANCE;
    const endR = Math.sqrt(ex * ex + ez * ez);
    if (endR < floorR) cost += (floorR - endR) * FLEE_INWARD_COST_PER_METER;
    // 前面是深水：跑过去只会贴在岸边被追上。
    if (waterBetween(state.map, f.x, f.z, ex, ez)) cost += FLEE_WATER_COST;
    cost -= ((endR - nowR) / FLEE_DISTANCE) * FLEE_OUTWARD_BONUS;
    if (cost < bestCost) {
      bestCost = cost;
      bestX = tx;
      bestZ = tz;
    }
  }
  steerOut.x = bestX;
  steerOut.z = bestZ;
}

/** 朝 (x, z) 跑，是不是正好撞上最近的那个威胁（threatX, threatZ = 它相对我的位置，near = 离我多远）。 */
function runsIntoThreat(x: number, z: number, near: number, threatX: number, threatZ: number): boolean {
  return near < FLEE_BLOCKED_RADIUS && x * threatX + z * threatZ > FLEE_BLOCKED_COS * near;
}

/**
 * 有职业的 AI 逃跑方向的最后一道：steerOut 里是刚算出来的方向，改好写回去。
 * 几个威胁的方位一直在变，贴着圈边时往左往右又差不多，每次都从头算就会在原地来回掉头，反而一个也甩不掉。
 *  - 贴着圈边往里拐，正好拐到追兵脸上：改成沿着圈边跑；
 *  - 刚朝一个方向跑起来，又算出一个大拐弯：先沿老方向跑一阵。老方向走不通（撞上最近的威胁、出圈、前面是深水）才马上拐。
 * limit = 离圆心最多跑到多远。
 */
function steadyFlee(state: MatchState, f: Fighter, near: number, threatX: number, threatZ: number, limit: number): void {
  const b = f.brain;
  const c = state.circle;
  const fleeing = f.goal === 'flee';
  let { x, z } = steerOut;
  if (runsIntoThreat(x, z, near, threatX, threatZ)) {
    const cdx = f.x - c.cx;
    const cdz = f.z - c.cz;
    const r = Math.sqrt(cdx * cdx + cdz * cdz);
    if (r > limit - FLEE_DISTANCE) {
      // 沿圈边的两个方向：先挑背着威胁的那边；他正对着我（两边差不多）就接着跑原来的那边。
      let side = -(cdz * threatX - cdx * threatZ);
      if (fleeing && Math.abs(side) < r * near * FLEE_EVEN_COS) side = cdz * b.fleeX - cdx * b.fleeZ;
      x = side < 0 ? -cdz / r : cdz / r;
      z = side < 0 ? cdx / r : -cdx / r;
    }
  }
  const turned = x * b.fleeX + z * b.fleeZ < FLEE_KEEP_COS;
  if (fleeing && turned && state.tick - b.fleeTick < FLEE_KEEP_TICKS && !runsIntoThreat(b.fleeX, b.fleeZ, near, threatX, threatZ)) {
    const ex = f.x + b.fleeX * FLEE_LOOK_AHEAD;
    const ez = f.z + b.fleeZ * FLEE_LOOK_AHEAD;
    if (Math.hypot(ex - c.cx, ez - c.cz) < limit && !waterBetween(state.map, f.x, f.z, ex, ez)) {
      steerOut.x = b.fleeX;
      steerOut.z = b.fleeZ;
      return;
    }
  }
  if (!fleeing || turned) b.fleeTick = state.tick;
  steerOut.x = b.fleeX = x + 0;
  steerOut.z = b.fleeZ = z + 0;
}

/** “想”：更新 goal / brain，并决定这一步放不放技能。 */
function think(state: MatchState, f: Fighter, input: FighterInput): void {
  const b = f.brain;
  const tick = state.tick;
  const c = state.circle;
  const fighters = state.fighters;
  const monsters = state.monsters;
  b.nextThinkTick = tick + THINK_INTERVAL;
  const wasGoal = f.goal;
  const wasId = b.goalId;
  const wasLootKind = b.goalLootKind;
  const wasX = b.goalX;
  const wasZ = b.goalZ;

  const maxHp = f.stats.maxHp;
  const hpFrac = f.hp / maxHp;
  const cdx = f.x - c.cx;
  const cdz = f.z - c.cz;
  const distC = Math.sqrt(cdx * cdx + cdz * cdz);
  // 规划用的安全区：快缩圈了就按下一个圈算。
  const planR = c.shrinking || c.ticksToNextChange < ROTATE_EARLY_TICKS ? c.toRadius : c.radius;
  const showdown = state.showdown;
  /** 王冠决战刚开始：先不主动动手。 */
  const truce = showdown !== null && !isArenaReady(showdown) && tick < showdown.startTick + SHOWDOWN_FIRST_STRIKE_TICKS;
  /** 决战场已经到位：不管多远都去找对手，见面就打，不逃。 */
  const huntDown = showdown !== null && isArenaReady(showdown);
  const endgame = showdown !== null ? huntDown : c.radius < ENDGAME_RADIUS;
  const aggression = AGGRESSION_BASE + AGGRESSION_PER_PHASE * c.phase;
  /** 开局发育期：不主动找人打。 */
  const peace = tick < PEACE_TICKS || truce;
  const lowHp = hpFrac < (f.goal === 'flee' ? FLEE_RECOVER_HP_FRACTION : BOT_FLEE_HP_FRACTION);

  // ── 看人 ──
  let preyId = -1;
  let preyScore = Infinity;
  let preyDist = 0;
  let awayX = 0;
  let awayZ = 0;
  let threatened = false;
  /** 要跑的原因：有没有人、有没有怪。只是被怪追（没有人在追）时，逃跑不往更里面跑。 */
  let fighterThreat = false;
  let monsterThreat = false;
  let nearestThreat = Infinity;
  /** 最近的那个威胁在我的哪个方向（没有归一化）。 */
  let threatX = 0;
  let threatZ = 0;
  let whirlFighters = 0;
  /** 钢刃回旋会波及、但我并不想打的人（路过的邻居）。 */
  let whirlBystanders = 0;
  const whirlReach = SKILL_WHIRLWIND.radius + FIGHTER_RADIUS - 0.3;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === f || !o.alive) continue;
    const dx = o.x - f.x;
    const dz = o.z - f.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > BOT_SIGHT_RADIUS && !huntDown) continue;
    // 互相砍死对方各要多少秒。
    const myTime = killSeconds(f, o);
    const theirTime = killSeconds(o, f);
    /** 他把我当成了普攻目标（可能只是站得近）。 */
    const targetingMe = o.targetKind === 'fighter' && o.targetId === f.id;
    /** 他是真要打我：刚连着打了我好几下。只蹭到一下不算。 */
    const attackingMe = f.lastAttackerHits >= BOT_PROVOKE_HITS && wasHitBy(f, o, tick);
    const engage =
      endgame ||
      (!peace &&
        ((f.power >= o.power * BOT_ENGAGE_POWER_RATIO && myTime <= theirTime * aggression) ||
          myTime <= theirTime * OPPORTUNIST_RATIO)) ||
      (attackingMe && myTime <= theirTime * RETALIATE_RATIO) ||
      // 他正开着拾取窗口（不能动、不能还手）：势均力敌也上去偷袭。
      (!peace &&
        o.looting !== null &&
        f.power >= o.power * BOT_AMBUSH_LOOTER.powerRatio &&
        myTime <= theirTime * BOT_AMBUSH_LOOTER.timeFactor);
    // 钢刃回旋只算“我决定要打的人”：已经判定要打、本来就是我的目标、或者他真的在打我。
    // 只是路过的邻居（比如同一出生点的另一个人）不算，免得一个技能把两人拖进一场谁也没打算打的决斗。
    if (engage || attackingMe || (f.goal === 'fight' && b.goalId === i)) {
      if (d <= whirlReach && o.dashTicks === 0) whirlFighters++;
    } else if (d <= SKILL_WHIRLWIND.radius + FIGHTER_RADIUS + 0.5) {
      whirlBystanders++;
    }
    // 追不上的不追：对方正背着我跑、速度不比我慢、离得又远，而我的冲刺还没好。
    let uncatchable = false;
    if (!endgame && d > CHASE_GIVE_UP_DISTANCE && f.skillCdTicks[0] > 0 && o.moveSpeed >= effectiveSpeed(f) - 0.2) {
      const away = (Math.sin(o.yaw) * dx + Math.cos(o.yaw) * dz) / d;
      if (away > 0.6) uncatchable = true;
    }
    // 隔着河的人：绕过去太远就当他不在这里（决战时不管多远都去找）。
    const extra = endgame ? 0 : extraWalk(state, f, o.x, o.z, d);
    if (extra > ACROSS_WATER_IGNORE) continue;
    if (engage && !uncatchable) {
      let score = d + extra + myTime * 3;
      if (f.goal === 'fight' && b.goalId === i) score -= 6;
      if (o.looting !== null) score -= BOT_AMBUSH_LOOTER.scoreBonus;
      if (score < preyScore) {
        preyScore = score;
        preyId = i;
        preyDist = d;
      }
    } else if (!engage && d < THREAT_RADIUS && (lowHp || attackingMe || myTime > theirTime * OUTGUNNED_RATIO)) {
      threatened = true;
      fighterThreat = true;
      if (d < nearestThreat) {
        nearestThreat = d;
        threatX = dx;
        threatZ = dz;
      }
      if (d > 1e-6) {
        awayX -= dx / d;
        awayZ -= dz / d;
      }
    } else if (!engage && targetingMe && d < BUMP_RADIUS) {
      // 被没打算打的人贴上了：让开（不算紧急威胁，所以不记 nearestThreat、不会交冲刺）。
      threatened = true;
      if (d > 1e-6) {
        awayX -= dx / d;
        awayZ -= dz / d;
      }
    }
  }

  // ── 看怪（只关心盯上我的，和钢刃回旋够得着的）──
  let whirlMonsters = 0;
  let whirlWorth = false;
  /** 身边有没有盯着我的怪（有的话先不搜刮）。 */
  let monstersOnMe = false;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (!m.alive) continue;
    const onMe = m.targetFighterId === f.id;
    if (!onMe && !(f.targetKind === 'monster' && f.targetId === i)) continue;
    const dx = m.x - f.x;
    const dz = m.z - f.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (onMe && d <= LOOT_MONSTER_CLEAR_RADIUS + m.radius) monstersOnMe = true;
    if (d <= SKILL_WHIRLWIND.radius + m.radius - 0.3) {
      whirlMonsters++;
      if (m.hp > f.stats.atk) whirlWorth = true;
    }
    // 盯上我的怪：残血时、或者估计打不过时，都算威胁。
    if (onMe && (lowHp || !botCanKill(state, f, m))) {
      threatened = true;
      monsterThreat = true;
      if (d < nearestThreat) {
        nearestThreat = d;
        threatX = dx;
        threatZ = dz;
      }
      if (d > 1e-6) {
        awayX -= dx / d;
        awayZ -= dz / d;
      }
    }
  }

  // ── 技能：钢刃回旋（没有职业的；有职业的 Q、大招和打人时的空格见 playClass）──
  // 清怪用的钢刃回旋：旁边站着不想打的人时先不放（会把他卷进来，变成一场谁也没打算打的架）。
  const whirlForMonsters = whirlBystanders === 0 && (whirlMonsters >= 2 || (whirlMonsters >= 1 && whirlWorth));
  if (f.classId === null && f.skillCdTicks[1] === 0 && (whirlFighters >= 1 || whirlForMonsters) && !(showdown !== null && wouldWakeBoss(state, f))) {
    input.whirlwind = true;
  }
  const dashReady = f.skillCdTicks[0] === 0 && f.dashTicks === 0;

  const outside = distC > c.radius - 1.5;
  const finalBrawl = c.radius < 10;

  if (outside && !finalBrawl) {
    // 1. 已经在圈外：什么都不管，先进圈。
    if (showdown !== null && c.toRadius > 0) setArenaGoal(state, f);
    else setRotateGoal(state, f, cdx, cdz, distC, Math.min(planR, c.radius));
    if (dashReady && distC > c.radius + 2) input.dash = true;
  } else if (threatened && !endgame) {
    // 2. 逃跑：背离威胁；快出圈了就改成贴着圈往里拐。
    let fx = awayX;
    let fz = awayZ;
    let len = Math.sqrt(fx * fx + fz * fz);
    if (len < 1e-6 && distC > 1e-6) {
      fx = -cdx / distC;
      fz = -cdz / distC;
      len = 1;
    }
    if (len > 1e-6) {
      fx /= len;
      fz /= len;
      // 别一头扎进别的怪窝里、也别越跑越往里：在背离威胁的大方向上，挑代价最小的那条路。
      pickFleeDirection(state, f, fx, fz, monsterThreat && !fighterThreat);
      fx = steerOut.x;
      fz = steerOut.z;
    }
    if (distC > planR - 14 && distC > 1e-6) {
      const rx = cdx / distC;
      const rz = cdz / distC;
      const out = fx * rx + fz * rz;
      if (out > 0) {
        fx -= rx * out;
        fz -= rz * out;
      }
      fx -= rx * 0.7;
      fz -= rz * 0.7;
      len = Math.sqrt(fx * fx + fz * fz);
      if (len > 1e-6) {
        fx /= len;
        fz /= len;
      }
    }
    if (f.classId !== null) {
      steerOut.x = fx;
      steerOut.z = fz;
      steadyFlee(state, f, nearestThreat, threatX, threatZ, Math.max(planR, distC) - 2);
      fx = steerOut.x;
      fz = steerOut.z;
    }
    f.goal = 'flee';
    b.goalId = -1;
    b.goalX = f.x + fx * FLEE_DISTANCE;
    b.goalZ = f.z + fz * FLEE_DISTANCE;
    if (dashReady && nearestThreat < 9) input.dash = true;
  } else if (preyId >= 0) {
    // 3. 打人。
    f.goal = 'fight';
    b.goalId = preyId;
    if (f.classId === null && dashReady && preyDist > 6 && preyDist < 14) input.dash = true;
  } else if (finalBrawl) {
    // 决战圈里没看到人：往圆心走。
    f.goal = 'rotate';
    b.goalId = -1;
    b.goalX = c.cx;
    b.goalZ = c.cz;
  } else if (showdown !== null) {
    // 王冠决战里眼下没人要打：预告期先收拾附近的战利品，其余时间从自己这一侧走进决战场。
    if (showdown.stage !== 'warning' || monstersOnMe || !pickLoot(state, f, c.radius)) setArenaGoal(state, f);
  } else if (distC > planR - ROTATE_MARGIN) {
    // 4. 提前转移进下一个圈。
    setRotateGoal(state, f, cdx, cdz, distC, planR);
  } else if (!(!monstersOnMe && pickLoot(state, f, planR)) && !pickMonster(state, f, planR) && !pickHunt(state, f)) {
    // 5～7 都没有合适的：沿着适合自己战力的环带游走。
    setRoamGoal(state, f, cdx, cdz, planR);
  }

  // ── 目标的惯性（只有有职业的人）──
  if (f.classId !== null && (f.goal !== wasGoal || b.goalId !== wasId || (f.goal === 'loot' && b.goalLootKind !== wasLootKind))) {
    // 急事立刻换：要逃、在圈外、转移（王冠决战进场也是）、决战见面就打，还有眼前就有要打的人（包括正在打我的）。
    const goal = f.goal as BotGoal;
    const hitBack = goal === 'fight' && f.lastAttackerHits >= BOT_PROVOKE_HITS && wasHitBy(f, fighters[b.goalId]!, tick);
    const urgent =
      goal === 'flee' || goal === 'rotate' || (outside && !finalBrawl) || endgame || hitBack || (goal === 'fight' && preyDist < GOAL_URGENT_FIGHT_RADIUS);
    if (!urgent && wasGoal === 'flee' && tick - b.keepTick < FLEE_KEEP_TICKS) {
      // 刚开始逃，威胁一没就马上回头捡东西，多半又撞上它：再往前跑一小段。
      f.goal = 'flee';
      b.goalId = -1;
      b.goalX = f.x + b.fleeX * FLEE_DISTANCE;
      b.goalZ = f.z + b.fleeZ * FLEE_DISTANCE;
    } else if (!urgent && tick - b.keepTick < GOAL_KEEP_TICKS && isGoalAlive(state, wasGoal, wasId, wasLootKind) && !(wasGoal === 'loot' && (monstersOnMe || underFighterAttack(f, tick)))) {
      // 正挨打（怪或人）就不守着刚才那件战利品：到了跟前也只会当场走开。
      f.goal = wasGoal;
      b.goalId = wasId;
      b.goalLootKind = wasLootKind;
      b.goalX = wasX;
      b.goalZ = wasZ;
    } else b.keepTick = tick;
  }

  // ── 卡住检测 ──
  if (tick - b.stuckTick >= STUCK_CHECK_TICKS) {
    const mx = f.x - b.stuckX;
    const mz = f.z - b.stuckZ;
    if (mx * mx + mz * mz < STUCK_DISTANCE * STUCK_DISTANCE) {
      resolveGoal(state, f);
      if (goalPoint.valid) {
        const gx = goalPoint.x - f.x;
        const gz = goalPoint.z - f.z;
        if (gx * gx + gz * gz > goalPoint.stop * goalPoint.stop) {
          b.detour = nextFloat(state) < 0.5 ? -1 : 1;
          b.detourUntilTick = tick + DETOUR_TICKS;
        }
      }
    }
    b.stuckX = f.x;
    b.stuckZ = f.z;
    b.stuckTick = tick;
  }
}

/** 刚才的目标（人 / 怪 / 战利品）还在不在；没有具体对象的目标（逃跑、转移、游走）不算。 */
function isGoalAlive(state: MatchState, goal: BotGoal, id: number, lootKind: LootSourceKind): boolean {
  if (goal === 'farm') return state.monsters[id]?.alive === true && !state.monsters[id]!.returning;
  const t = goal === 'fight' ? state.fighters[id] : goal === 'loot' ? (lootKind === 'bag' ? state.bags : state.loot)[id] : undefined;
  return t?.alive === true;
}

/** 现在放钢刃回旋会不会扫到没惹我的首领（王冠决战就在它身边打，扫到它就会把它卷进来）。 */
function wouldWakeBoss(state: MatchState, f: Fighter): boolean {
  const boss = bossOf(state);
  if (boss === undefined || boss.targetFighterId === f.id) return false;
  const dx = boss.x - f.x;
  const dz = boss.z - f.z;
  const reach = SKILL_WHIRLWIND.radius + boss.radius;
  return dx * dx + dz * dz <= reach * reach;
}

/**
 * 随手定的目标点（转移、游走）要是落在湖里、河里、岩坎上：顺着往圆心的方向挪到第一处站得住的地方。
 * 往里挪总不会错（圈往里收）；要是就近挪上岸，湖心的点会一会儿算左岸、一会儿算右岸，人就在原地来回掉头。
 */
function settleGoal(state: MatchState, f: Fighter): void {
  if (!hasWater(state.map)) return;
  const b = f.brain;
  const world = worldTerrain();
  const cx = state.circle.cx;
  const cz = state.circle.cz;
  let dx = b.goalX - cx;
  let dz = b.goalZ - cz;
  const r = Math.sqrt(dx * dx + dz * dz);
  if (r < 1e-6) return;
  dx /= r;
  dz /= r;
  for (let d = r; d > 0; d -= 2) {
    if (world.blockedDistance(cx + dx * d, cz + dz * d) < 1.5) continue;
    b.goalX = cx + dx * d;
    b.goalZ = cz + dz * d;
    return;
  }
}

/** 往圆心方向走到规划圈里面去。 */
function setRotateGoal(state: MatchState, f: Fighter, cdx: number, cdz: number, distC: number, planR: number): void {
  const b = f.brain;
  let targetR = planR - ROTATE_DEPTH;
  if (targetR < planR * 0.4) targetR = planR * 0.4;
  const k = distC > 1e-6 ? targetR / distC : 0;
  f.goal = 'rotate';
  b.goalId = -1;
  // + 0：圈收到 0 时会算出“负零”，存成 JSON 再读回来就变成 0，和原来的状态对不上。
  b.goalX = cdx * k + 0;
  b.goalZ = cdz * k + 0;
  settleGoal(state, f);
}

/** 王冠决战的风暴已经收到决战场了。 */
function isArenaReady(s: ShowdownState): boolean {
  return s.stage !== 'warning' && s.stage !== 'shrink';
}

/** 王冠决战里是不是已经进了决战场、正等着风暴收拢（这时绕着场子慢慢走）。 */
function isCircling(state: MatchState, f: Fighter): boolean {
  const s = state.showdown;
  if (s === null || isArenaReady(s) || f.goal !== 'rotate') return false;
  const dx = f.x - state.circle.cx;
  const dz = f.z - state.circle.cz;
  return dx * dx + dz * dz <= s.arenaRadius * s.arenaRadius;
}

/** 王冠决战：走到决战场里自己这一侧站定；和对手挨得太近就往旁边让，隔着场子对峙（见 SHOWDOWN_FACE_OFF_ANGLE）。 */
function setArenaGoal(state: MatchState, f: Fighter): void {
  const b = f.brain;
  const c = state.circle;
  const s = state.showdown!;
  const o = state.fighters[s.fighterIds[0] === f.id ? s.fighterIds[1] : s.fighterIds[0]]!;
  const standR = s.arenaRadius * SHOWDOWN_STAND_FRACTION;
  let angle = Math.atan2(f.x - c.cx, f.z - c.cz);
  const theirs = Math.atan2(o.x - c.cx, o.z - c.cz);
  // 我比他偏了多少（-π～π）；偏得不够就往我已经偏过去的那一边再让开。两人方向完全一样时 id 小的往正方向让。
  let apart = angle - theirs;
  if (apart > Math.PI) apart -= Math.PI * 2;
  else if (apart < -Math.PI) apart += Math.PI * 2;
  if (Math.abs(apart) < SHOWDOWN_FACE_OFF_ANGLE) {
    angle = theirs + (apart > 0 || (apart === 0 && f.id < o.id) ? SHOWDOWN_FACE_OFF_ANGLE : -SHOWDOWN_FACE_OFF_ANGLE);
  }
  if (isCircling(state, f)) {
    const back = f.classId !== null && Math.floor((state.tick - s.startTick) / (SHOWDOWN_PACE_TURN_SECONDS * TICKS_PER_SECOND)) % 2 === 1;
    angle += back ? -SHOWDOWN_CIRCLING_ANGLE : SHOWDOWN_CIRCLING_ANGLE;
  }
  f.goal = 'rotate';
  b.goalId = -1;
  b.goalX = c.cx + Math.sin(angle) * standR;
  b.goalZ = c.cz + Math.cos(angle) * standR;
}

/** 这件装备换上以后战力涨多少（≤ 0 = 用不上，只能分解换余烬）。 */
function lootGain(f: Fighter, item: Item): number {
  return powerAfterReplace(f, item) - f.power;
}

/** 最近是不是被别的【玩家】打过（BOT_LOOT_UNDER_ATTACK_SECONDS 秒以内）。 */
function underFighterAttack(f: Fighter, tick: number): boolean {
  return f.lastAttackerId >= 0 && tick - f.lastAttackerTick <= LOOT_UNDER_ATTACK_TICKS;
}

/**
 * 5. 附近有值得搜刮的掉落物 / 遗物就过去（到了以后由 drive 按 F）。
 *  - 能让我变强的：LOOT_SEEK_RADIUS 以内都去；用不上的（分解换余烬）：只搜刮 LOOT_EXP_SEEK_RADIUS 以内顺路的；
 *  - 正被别的玩家打着：只为“大提升”冒险；
 *  - 真人眼前的掉落留给真人（多半是他刚打出来的）。
 */
function pickLoot(state: MatchState, f: Fighter, planR: number): boolean {
  const loot = state.loot;
  const bags = state.bags;
  const fighters = state.fighters;
  const boss = bossOf(state);
  const attacked = underFighterAttack(f, state.tick);
  const bigGain = f.power * BOT_LOOT_BIG_UPGRADE_FRACTION;
  let best = -1;
  let bestBag = false;
  let bestScore = Infinity;
  // 只搜刮“走过去也不会触发往里转移”的，否则会在搜刮和进圈之间来回横跳。
  const safeR = planR - ROTATE_MARGIN + 1;
  const safe2 = safeR > 0 ? safeR * safeR : 0;
  const total = loot.length + bags.length;
  for (let n = 0; n < total; n++) {
    const isBag = n >= loot.length;
    const i = isBag ? n - loot.length : n;
    const src = isBag ? bags[i]! : loot[i]!;
    if (!src.alive) continue;
    const dx = src.x - f.x;
    const dz = src.z - f.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= LOOT_SEEK_RADIUS * LOOT_SEEK_RADIUS) continue;
    // 这一处最多能让我涨多少战力（遗物看里面最好的那件）。
    let gain: number;
    if (isBag) {
      const items = bags[i]!.items;
      gain = -Infinity;
      for (let k = 0; k < items.length; k++) {
        const g = lootGain(f, items[k]!);
        if (g > gain) gain = g;
      }
    } else {
      gain = lootGain(f, loot[i]!.item);
    }
    // 翻开遗物先看到的是第一件（botLootWindow 也只看眼前这件）：有职业的人挨着打时按第一件算，
    // 否则为了后面那件跑来翻开、又因为第一件不值当场走开，窗口就一开一关停不下来。
    if (attacked && (isBag && f.classId !== null ? lootGain(f, bags[i]!.items[0]!) : gain) < bigGain) continue;
    if (gain <= 0 && d2 >= LOOT_EXP_SEEK_RADIUS * LOOT_EXP_SEEK_RADIUS) continue;
    if (src.x * src.x + src.z * src.z > safe2) continue;
    if (boss !== undefined && boss.targetFighterId !== f.id) {
      const bx = src.x - boss.x;
      const bz = src.z - boss.z;
      if (bx * bx + bz * bz < BOSS_AVOID_RADIUS * BOSS_AVOID_RADIUS) continue;
    }
    const d = Math.sqrt(d2);
    let reserved = false;
    for (let j = 0; j < fighters.length; j++) {
      const o = fighters[j]!;
      if (o.isBot || !o.alive) continue;
      const hx = o.x - src.x;
      const hz = o.z - src.z;
      const hd = Math.sqrt(hx * hx + hz * hz);
      if (hd < LOOT_HUMAN_RESERVE_RADIUS && hd < d + LOOT_HUMAN_YIELD_MARGIN) reserved = true;
    }
    if (reserved) continue;
    // 能变强的优先（距离折半）；一样的话取近的、先散件后遗物、id 小的（循环顺序保证）。
    if ((gain > 0 ? d * 0.5 : d) >= bestScore) continue;
    // 隔着河的按绕过去的路程算；绕得比“肯专门去捡”的距离还远就不去了。
    const walk = d + extraWalk(state, f, src.x, src.z, d, safeR);
    if (walk > LOOT_SEEK_RADIUS * 1.5) continue;
    const score = gain > 0 ? walk * 0.5 : walk;
    if (score >= bestScore) continue;
    best = i;
    bestBag = isBag;
    bestScore = score;
  }
  if (best < 0) return false;
  f.goal = 'loot';
  f.brain.goalId = best;
  f.brain.goalLootKind = bestBag ? 'bag' : 'loot';
  return true;
}

/** 6. 挑一只“打得过、掉落对我有用、来回最划算”的怪。 */
function pickMonster(state: MatchState, f: Fighter, planR: number): boolean {
  const monsters = state.monsters;
  const b = f.brain;
  // 正在打的怪只要还打得过就接着打，不换来换去。
  if (f.goal === 'farm') {
    const cur = monsters[b.goalId];
    if (cur !== undefined && cur.alive && !cur.returning && cur.targetFighterId === f.id && botCanKill(state, f, cur)) {
      return true;
    }
  }
  computeTierValues(state, f);
  const myDps = (f.stats.atk / ATTACK_INTERVAL_SECONDS) * SKILL_DPS_BONUS * farmFactor(f, false);
  const safe = planR - ROTATE_MARGIN - 2 > 0 ? planR - ROTATE_MARGIN - 2 : 0;
  const phase = state.circle.phase;
  // 先按“直线走过去”算出每只的上限，再从最划算的往下试：第一只各项都过关、而且算上绕路仍然最划算的就是它。
  // 结果和“逐只比较”完全一样（一样划算时取 id 小的），但贵的几项（有没有人在打、打不打得过、要不要绕路）只算最前面几只。
  let count = 0;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (!m.alive || m.returning) continue;
    const value = tierValue[m.tier - 1]!;
    if (value <= 0) continue;
    // 战力还不够打这一档的先不去（已经盯上我的除外：反正要打）。首领每强一代门槛再高一截。
    let minPower = BOT_TIER_MIN_POWER[m.tier - 1]!;
    if (m.tier === BOSS_TIER && m.generation > 1) minPower += (m.generation - 1) * BOT_BOSS_MIN_POWER_PER_GENERATION;
    if (f.power < minPower && phase < m.tier - 1 && m.targetFighterId !== f.id) continue;
    if (m.x * m.x + m.z * m.z > safe * safe) continue;
    const dx = m.x - f.x;
    const dz = m.z - f.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    farmId[count] = i;
    farmDist[count] = d;
    farmRate[count] = value / (d / f.stats.speed + m.hp / myDps + 2);
    count++;
  }
  let best = -1;
  let bestRate = 0;
  for (;;) {
    let k = -1;
    let top = bestRate;
    for (let j = 0; j < count; j++) {
      // 一样划算时 id 小的优先：已经选中的那只 id 更小就不换。
      if (farmRate[j]! < top || (farmRate[j] === top && (k >= 0 || best < 0 || farmId[j]! > best))) continue;
      top = farmRate[j]!;
      k = j;
    }
    if (k < 0) break;
    farmRate[k] = -1;
    const m = monsters[farmId[k]!]!;
    const d = farmDist[k]!;
    if (m.targetFighterId !== f.id && isContested(state, f, m, d)) continue;
    if (!botCanKill(state, f, m)) continue;
    // 隔着河的怪按绕过去的路程重新算划不划算。
    const extra = extraWalk(state, f, m.x, m.z, d, safe + 1);
    const rate = extra > 0 ? tierValue[m.tier - 1]! / ((d + extra) / f.stats.speed + m.hp / myDps + 2) : top;
    if (rate < bestRate || (rate === bestRate && (best < 0 || m.id > best))) continue;
    best = m.id;
    bestRate = rate;
  }
  if (best < 0) return false;
  f.goal = 'farm';
  b.goalId = best;
  return true;
}

/**
 * 这只怪是不是已经有别人在打/更近：有的话让给他，换一只。
 * （两个人挤在同一窝怪旁边，怪一死完就容易擦枪走火，所以 AI 主动错开；真人眼前的怪更是优先留给真人。）
 */
function isContested(state: MatchState, f: Fighter, m: Monster, myDist: number): boolean {
  const fighters = state.fighters;
  const monsters = state.monsters;
  // 按“一窝”来比：同一窝的怪挨得很近，两个人各打一只也会互砍。
  campRange(m.id, m.tier, camp);
  for (let k = camp.start; k < camp.end; k++) {
    const mate = monsters[k]!;
    // 这一窝已经盯上别人了：有人正在打，让给他。
    if (mate.alive && mate.targetFighterId >= 0 && mate.targetFighterId !== f.id) return true;
  }
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === f || !o.alive) continue;
    const dx = o.x - m.x;
    const dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    // 真人眼前的怪：除非我近得多，否则留给他（见 HUMAN_YIELD_MARGIN）。
    if (!o.isBot && d < HUMAN_RESERVE_RADIUS && d < myDist + HUMAN_YIELD_MARGIN) return true;
    // 其余只有两种人算竞争者：已经在怪旁边的，和就在我身边同路的（比如同一出生点的另一个人）。
    if (d > CONTEST_RADIUS) {
      const nx = o.x - f.x;
      const nz = o.z - f.z;
      if (nx * nx + nz * nz > NEIGHBOUR_RADIUS * NEIGHBOUR_RADIUS) continue;
    }
    // 对方离怪更近（一样近时 id 小的优先）就算被他占了。
    if (d < myDist || (d === myDist && o.id < f.id)) return true;
  }
  return false;
}

/** 7. 没怪可打了：到了后期就满地图找打得过的人。 */
function pickHunt(state: MatchState, f: Fighter): boolean {
  if (state.circle.phase < HUNT_FROM_PHASE) return false;
  if (f.hp < f.stats.maxHp * 0.6) return false;
  const fighters = state.fighters;
  let best = -1;
  let bestD2 = Infinity;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === f || !o.alive) continue;
    if (f.power < o.power * BOT_ENGAGE_POWER_RATIO) continue;
    if (killSeconds(f, o) > killSeconds(o, f)) continue;
    const dx = o.x - f.x;
    const dz = o.z - f.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      best = i;
      bestD2 = d2;
    }
  }
  if (best < 0) return false;
  f.goal = 'fight';
  f.brain.goalId = best;
  return true;
}

/** 游走：沿着适合自己战力的那一档怪物环带绕圈走（也顺便回血），不会原地发呆。 */
function setRoamGoal(state: MatchState, f: Fighter, cdx: number, cdz: number, planR: number): void {
  const b = f.brain;
  // 已经有一个还没走到的游走点就继续走，不要每次都换。
  if (f.goal === 'idle') {
    const gx = b.goalX - f.x;
    const gz = b.goalZ - f.z;
    const gr2 = b.goalX * b.goalX + b.goalZ * b.goalZ;
    if (gx * gx + gz * gz > 9 && gr2 <= (planR - 4) * (planR - 4)) return;
  }
  // 战力够得上的最里面一环（只看普通怪的环带，首领没有环带）。
  let tierIndex = 0;
  for (let t = 1; t < NORMAL_MONSTER_TIER_COUNT; t++) {
    if (f.power >= BOT_TIER_MIN_POWER[t]!) tierIndex = t;
  }
  const cfg = MONSTER_TIERS[tierIndex]!;
  let ringR = ((cfg.ringInner + cfg.ringOuter) / 2) * MAP_RADIUS;
  const maxR = planR - 15 > planR * 0.5 ? planR - 15 : planR * 0.5;
  if (ringR > maxR) ringR = maxR;
  // 奇数号顺时针、偶数号逆时针，大家会迎面碰上。
  const dir = f.id % 2 === 0 ? 1 : -1;
  const stepAngle = ringR > 1 ? Math.min(1.2, 30 / ringR) : 1.2;
  const angle = Math.atan2(cdx, cdz) + dir * stepAngle + (nextFloat(state) - 0.5) * 0.3;
  f.goal = 'idle';
  b.goalId = -1;
  b.goalX = state.circle.cx + Math.sin(angle) * ringR;
  b.goalZ = state.circle.cz + Math.cos(angle) * ringR;
  settleGoal(state, f);
}

/** “走”：朝当前目标点移动，带探路绕障。 */
function drive(state: MatchState, f: Fighter, input: FighterInput): void {
  resolveGoal(state, f);
  if (!goalPoint.valid) {
    // 目标没了（被别人打死/捡走）：下一步马上重新想。
    f.brain.nextThinkTick = state.tick;
    return;
  }
  const dx = goalPoint.x - f.x;
  const dz = goalPoint.z - f.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d <= goalPoint.stop) {
    if (f.goal === 'loot') {
      // 走到掉落物旁边了：站定按 F（被晕着 / 冲刺中按了没用，下一步接着按）。
      input.interact = true;
      return;
    }
    // 走到了：打架/打怪就站着输出；其他目标马上重新想下一步去哪。
    if (f.goal !== 'fight' && f.goal !== 'farm') f.brain.nextThinkTick = state.tick;
    return;
  }
  if (followRoute(state, f)) {
    const rx = f.brain.routeX - f.x;
    const rz = f.brain.routeZ - f.z;
    const rd = Math.sqrt(rx * rx + rz * rz);
    if (rd > 1e-6) steer(state, f, rx / rd, rz / rd, rd);
    else steer(state, f, dx / d, dz / d, d);
  } else steer(state, f, dx / d, dz / d, d);
  const pace = isCircling(state, f) ? SHOWDOWN_CIRCLING_PACE : 1;
  input.moveX = steerOut.x * pace;
  input.moveZ = steerOut.z * pace;
}

/**
 * AI 的自动分解门槛：四件都穿上以后 = 身上最低品质 − BOT_AUTO_DISMANTLE_MARGIN（不小于 0）；没穿满为 0。
 */
function botAutoDismantle(f: Fighter): number {
  let min = Infinity;
  for (let i = 0; i < f.gear.length; i++) {
    const item = f.gear[i]!;
    if (item === null) return 0;
    if (item.rarity < min) min = item.rarity;
  }
  const v = min - BOT_AUTO_DISMANTLE_MARGIN;
  return v > 0 ? v : 0;
}

/**
 * 窗口开着时 AI 的输入：站着不动，等到 decideTick 再选（换上战力更高 → 替换，否则分解）。
 * 危险时（被别的玩家打着 / 残血还在挨打 / 人在凋零风暴里）走开关窗——除非这件是大提升。
 */
function botLootWindow(state: MatchState, f: Fighter, input: FighterInput): void {
  const L = f.looting!;
  const tick = state.tick;
  f.goal = 'loot';
  const item = currentLootItem(state, f);
  if (item === null) return;
  const gain = lootGain(f, item);
  const big = gain >= f.power * BOT_LOOT_BIG_UPGRADE_FRACTION;
  if (!big) {
    const lowAndHit =
      f.hp < f.stats.maxHp * BOT_FLEE_HP_FRACTION && L.lastHitTick >= 0 && tick - L.lastHitTick <= TICKS_PER_SECOND;
    const attacker = underFighterAttack(f, tick) ? state.fighters[f.lastAttackerId] : undefined;
    // 眼前这件是挨打之前就翻开的、血也还够：把这一件想完再走（这一小段时间是站着挨打的）。
    const finishThisOne =
      attacker !== undefined && f.lastAttackerTick > L.itemTick && f.hp >= f.stats.maxHp * BOT_LOOT_FINISH_ITEM_HP_FRACTION;
    // 王冠决战的预告过了：不再慢慢搜刮，该进场了。
    const showdownOn = state.showdown !== null && state.showdown.stage !== 'warning';
    if ((attacker !== undefined && !finishThisOne) || lowAndHit || f.outsideCircle || showdownOn) {
      // 走开：背离打我的人；没有的话朝圆心。关窗后下一步马上重新想。
      let ax = state.circle.cx - f.x;
      let az = state.circle.cz - f.z;
      if (attacker !== undefined && attacker.alive) {
        ax = f.x - attacker.x;
        az = f.z - attacker.z;
      }
      const len = Math.sqrt(ax * ax + az * az);
      if (len > 1e-6) {
        input.moveX = ax / len;
        input.moveZ = az / len;
      } else {
        input.moveX = Math.sin(f.yaw);
        input.moveZ = Math.cos(f.yaw);
      }
      f.brain.nextThinkTick = tick + 1;
      return;
    }
  }
  if (tick >= L.decideTick) input.lootChoice = gain > 0 ? 'replace' : 'dismantle';
}

// ───────────── 用职业：躲预警、Q / 大招、空格、走位 ─────────────

/** 归一化的朝向草稿。 */
const aim = { x: 0, z: 0 };
/** 扫怪的草稿：打得到几只、值几刀、会不会吵醒没惹我的首领。 */
const swept = { count: 0, value: 0, wakesBoss: false };

/** 把 aim 写成从 f 指向 (x, z) 的方向；叠在一起就用面向。返回距离。 */
function aimTo(f: Fighter, x: number, z: number): number {
  const dx = x - f.x;
  const dz = z - f.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  aim.x = d > 1e-6 ? dx / d : Math.sin(f.yaw);
  aim.z = d > 1e-6 ? dz / d : Math.cos(f.yaw);
  return d;
}

/** 现在真的在跟谁打：我决定要打的人，或者连着打了我好几下的人（逃跑时就是追兵）；没有为 null。 */
function currentFoe(state: MatchState, f: Fighter): Fighter | null {
  const id = f.goal === 'fight' ? f.brain.goalId : f.lastAttackerHits >= BOT_PROVOKE_HITS ? f.lastAttackerId : -1;
  const o = state.fighters[id];
  return o !== undefined && o.alive && (f.goal === 'fight' || wasHitBy(f, o, state.tick)) ? o : null;
}

/** 从 f 朝 aim 走 / 冲 dist 米，落点还在圈里、中间不隔着深水。 */
function landsSafe(state: MatchState, f: Fighter, dist: number): boolean {
  const x = f.x + aim.x * dist;
  const z = f.z + aim.z * dist;
  const c = state.circle;
  return Math.hypot(x - c.cx, z - c.cz) < c.radius - 1 && !waterBetween(state.map, f.x, f.z, x, z);
}

/** 这个还没放出来的技能，站在这里会不会挨到。margin = 站在圈外多远也当作会挨到。 */
function castReaches(o: Fighter, cast: CastState, f: Fighter, margin: number): boolean {
  return skillReaches(skillConfig(cast.skill), o.x, o.z, cast.dirX, cast.dirZ, f.x, f.z, FIGHTER_RADIUS + margin);
}

/**
 * 看见别人的预警会打到自己：掷一次“反应得过来吗”，反应过来的要等反应时间过了才动。
 * 走得出去就走，走不出去就交空格（冲刺免疫），空格也没有就硬走（多半还是挨打）。返回 true = 这一步在躲，别的先不管。
 */
function dodgeCast(state: MatchState, f: Fighter, input: FighterInput): boolean {
  const b = f.brain;
  const fighters = state.fighters;
  let by: Fighter | null = null;
  let key = -1;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    const cast = o.cls.cast;
    if (o === f || !o.alive || cast === null) continue;
    // 同一次前摇从头到尾是同一个数（哪一步开始的 × 人数 + 谁）。
    const k = (state.tick - cast.totalTicks + cast.ticks) * FIGHTER_COUNT + o.id;
    const tracked = k === b.dodgeKey;
    // 千雾不打人，但看见了要停手（退开见 backOff），所以离得近的也掷一次。
    const near = cast.skill === 'thousand-mist' && Math.hypot(o.x - f.x, o.z - f.z) < FIGHTER_REACH + 1;
    if (!near && !castReaches(o, cast, f, tracked ? DODGE_MARGIN : 0)) continue;
    by = o;
    key = k;
    if (tracked) break;
  }
  if (by === null) return false;
  if (key !== b.dodgeKey) {
    b.dodgeKey = key;
    const { min, max } = DODGE_REACTION_SECONDS;
    b.dodgeTick = nextFloat(state) < DODGE_CHANCE ? state.tick + secondsToTicks(min + (max - min) * nextFloat(state)) : -1;
  }
  const cast = by.cls.cast!;
  const cfg = skillConfig(cast.skill);
  const s = cfg.shape;
  if (b.dodgeTick < 0 || state.tick < b.dodgeTick || s.kind === 'self' || f.cls.cast !== null) return false;
  input.interact = false;

  // 往哪边出去最近、还差多少米。
  const dist = aimTo(by, f.x, f.z);
  const across = (f.x - by.x) * cast.dirZ - (f.z - by.z) * cast.dirX;
  let need: number;
  if (s.kind === 'line' || s.kind === 'rush') {
    const side = across < 0 ? -1 : 1;
    aim.x = cast.dirZ * side;
    aim.z = -cast.dirX * side;
    need = s.width / 2 + FIGHTER_RADIUS + DODGE_MARGIN - Math.abs(across);
  } else need = s.radius + FIGHTER_RADIUS + DODGE_MARGIN - dist;
  if (need <= 0) {
    // 已经出来了：等它放完再回去。
    input.moveX = input.moveZ = 0;
    return true;
  }
  if (f.skillCdTicks[0] === 0 && need > effectiveSpeed(f) * cast.ticks * DT) {
    input.dash = true;
    // 冲刺中正好挨得过这一下、我又不想跑：从他身边穿过去，落点离他更近，接着打。赤潮要持续好几秒，还是往外冲。
    const dash = CLASSES[f.classId!].dash;
    if (cfg.durationSeconds === 0 && f.goal !== 'flee' && cast.ticks <= secondsToTicks(dash.durationSeconds)) aimTo(f, by.x, by.z);
  }
  input.moveX = aim.x;
  input.moveZ = aim.z;
  return true;
}

/** 对手身上那种“离远点就没用”的大招还开着：返回要退到多远；没有为 0。 */
function hotZone(o: Fighter): number {
  const least = BACK_OFF_MIN_SECONDS * TICKS_PER_SECOND;
  const ult = CLASSES.bloodpact.ult.shape;
  if (o.cls.tideTicks > least && ult.kind === 'circle') return ult.radius + FIGHTER_RADIUS + BACK_OFF_MARGIN;
  return o.cls.mistTicks > least ? FIGHTER_REACH + BACK_OFF_MARGIN : 0;
}

/** 反应过来了的（和躲预警同一次掷点）：对手开着赤潮就跑出圈，开着千雾就停手退开，等它过去再回来。快要砍死他了就不退。 */
function backOff(state: MatchState, f: Fighter, input: FighterInput, foe: Fighter | null): boolean {
  const b = f.brain;
  if (foe === null || b.dodgeTick < 0 || b.dodgeKey % FIGHTER_COUNT !== foe.id || f.goal === 'flee') return false;
  const zone = hotZone(foe);
  if (zone === 0 || foe.hp < 2 * expectedDamage(f.stats.atk, foe.stats.def)) return false;
  const d = aimTo(foe, f.x, f.z);
  if (d > zone + 1) return false;
  const out = d < zone && landsSafe(state, f, 2) ? 1 : 0;
  input.moveX = aim.x * out;
  input.moveZ = aim.z * out;
  return true;
}

/** 从 (x, z) 朝 aim 放 cfg，能扫到哪些怪（惹着我的、和我正在砍的那一窝都算），写进 swept。 */
function sweepMonsters(state: MatchState, f: Fighter, cfg: ClassSkillConfig, x: number, z: number): void {
  swept.count = 0;
  swept.value = 0;
  swept.wakesBoss = false;
  const s = cfg.shape;
  const reach = s.kind === 'self' ? 0 : s.kind === 'circle' || s.kind === 'fan' ? s.radius : s.length + s.width / 2;
  const useGrid = isMonsterGridFresh(state);
  const count = useGrid ? queryMonstersNear(x, z, reach + monsterGridMaxRadius()) : state.monsters.length;
  const each = f.stats.atk * cfg.damageMultiplier * (cfg.tickSeconds > 0 ? cfg.durationSeconds / cfg.tickSeconds : 1);
  for (let k = 0; k < count; k++) {
    const m = state.monsters[useGrid ? monsterQuery[k]! : k]!;
    if (!m.alive || !skillReaches(cfg, x, z, aim.x, aim.z, m.x, m.z, m.radius)) continue;
    if (m.tier === BOSS_TIER && m.targetFighterId !== f.id && !(f.goal === 'farm' && f.brain.goalId === m.id)) swept.wakesBoss = true;
    swept.count++;
    swept.value += Math.min(m.hp, each) / f.stats.atk;
  }
}

/** 会不会把不想打的人扫进来：清怪时旁边站着路人（或者前摇里走得进来）就先不放。持续的大招要一直带着走，多留几米。 */
function hitsBystander(state: MatchState, f: Fighter, cfg: ClassSkillConfig, x: number, z: number): boolean {
  const extra = cfg.durationSeconds > 0 ? 3 : 0.5;
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o !== f && o.alive && skillReaches(cfg, x, z, aim.x, aim.z, o.x, o.z, FIGHTER_RADIUS + extra + o.moveSpeed * cfg.windupSeconds)) return true;
  }
  return false;
}

/** 盯着我、而且打得到我的怪：几只、一共还要砍几刀。写进 swept。 */
function countOnMe(state: MatchState, f: Fighter): void {
  swept.count = 0;
  swept.value = 0;
  const useGrid = isMonsterGridFresh(state);
  const count = useGrid ? queryMonstersNear(f.x, f.z, LOOT_MONSTER_CLEAR_RADIUS) : state.monsters.length;
  for (let k = 0; k < count; k++) {
    const m = state.monsters[useGrid ? monsterQuery[k]! : k]!;
    if (!m.alive || m.targetFighterId !== f.id || Math.hypot(m.x - f.x, m.z - f.z) > LOOT_MONSTER_CLEAR_RADIUS) continue;
    swept.count++;
    swept.value += m.hp / f.stats.atk;
  }
}

/** 直线技能砍他合不合适：晕着、开着搜刮窗口、自己也在前摇、被减速；或者空格交了，又没有在横着走（站着、直直追我、直直逃开）。aim = 砍的方向。 */
function isEasyTarget(o: Fighter, windup: number): boolean {
  const sideways = Math.abs(Math.sin(o.yaw) * aim.z - Math.cos(o.yaw) * aim.x) * o.moveSpeed;
  return o.stunTicks > windup / 2 || o.looting !== null || o.cls.cast !== null || o.cls.slowTicks > windup || (o.skillCdTicks[0] > windup && sideways < EASY_SIDE_SPEED);
}

/** 够得着他了，现在是不是放这个技能的好时候。方向已经写在 aim 里。 */
function goodOnFoe(state: MatchState, f: Fighter, foe: Fighter, cfg: ClassSkillConfig, dist: number): boolean {
  const held = state.tick - f.brain.ultHoldTick >= PATIENCE_TICKS;
  const hpFrac = f.hp / f.stats.maxHp;
  // 他只剩一刀的血，不值得交大招。
  if (cfg.ult && dist <= FIGHTER_REACH && foe.hp + foe.cls.shield <= expectedDamage(f.stats.atk, foe.stats.def)) return false;
  switch (cfg.id) {
    case 'verdict': return isEasyTarget(foe, cfg.windupSeconds * TICKS_PER_SECOND) || nextFloat(state) < VERDICT_GAMBLE;
    case 'finale': return isEasyTarget(foe, cfg.windupSeconds * TICKS_PER_SECOND) || held;
    // 正中着重创时吸不回来，等它过去；实在没血了才顾不上。
    case 'crimson-tide': return held || (hpFrac < TIDE_HP_FRACTION && (f.cls.woundTicks === 0 || hpFrac < TIDE_HP_FRACTION / 2));
    case 'skim': return f.cls.gust <= GUST.layers - GUST.skimLayers || dist > FIGHTER_REACH;
    case 'thousand-mist': {
      if (foe.targetKind !== 'fighter' || foe.targetId !== f.id) return false;
      const c = foe.cls;
      const bursting = c.galeTicks > 0 || c.gust >= GUST.layers || c.riposteTicks > 0 || c.sureCritTicks > 0 || (c.openingId === f.id && c.openingHits === OPENING.hits - 1);
      return hpFrac < MIST_HP_FRACTION || bursting || held || state.fighters.some((o) => o !== foe && o.alive && o.targetKind === 'fighter' && o.targetId === f.id);
    }
    default: return true;
  }
}

/** 该不该现在按 Q（放的是 Q 还是大招由 nextCast 定）。要瞄准的话顺手把移动方向摆好：没有普攻目标时，技能朝移动方向放。 */
function tryCast(state: MatchState, f: Fighter, input: FighterInput, foe: Fighter | null): boolean {
  const cfg = nextCast(f);
  if (cfg === null) return false;
  if (!cfg.ult && f.cls.lastSkill !== '' && skillConfig(f.cls.lastSkill).ult && state.tick - f.cls.lastSkillTick < ULT_RECOVER_TICKS) return false;
  const b = f.brain;
  // 普攻目标是上一步选的，可能刚被砍死。
  const locked = f.targetKind === 'fighter' ? state.fighters[f.targetId]! : f.targetKind === 'monster' ? state.monsters[f.targetId]! : null;
  const target = locked !== null && locked.alive ? locked : null;
  /** 他在普攻距离里：逃跑时就是贴在身后砍得到我。 */
  const close = foe !== null && Math.hypot(foe.x - f.x, foe.z - f.z) <= FIGHTER_REACH;
  // 刚砍完一刀再起手，前摇不耽误下一刀；千雾是救命的，不等。
  if ((target !== null || close) && f.attackCdTicks < cfg.windupSeconds * TICKS_PER_SECOND && cfg.id !== 'thousand-mist') return false;
  const self = cfg.shape.kind === 'self';
  /** 掠风斩会把自己带出去多远；别的技能为 0。 */
  const rush = cfg.shape.kind === 'rush' ? cfg.shape.length : 0;
  const fleeing = f.goal === 'flee';
  // 逃跑时不站定放技能；除非他已经贴上来了，那就回身给他一下。
  if (fleeing && cfg.windupMoveFactor === 0 && !close) return false;
  // 放出来时我在哪：转圈的技能边走边放；要瞄准的，前摇里只会正对着目标走，不会往旁边偏。
  const walk = cfg.shape.kind === 'circle' || fleeing ? effectiveSpeed(f) * cfg.windupMoveFactor * cfg.windupSeconds : 0;
  const x = f.x + input.moveX * walk;
  const z = f.z + input.moveZ * walk;

  if (fleeing && cfg.id === 'skim') {
    // 被人追：没有东西可砍的时候，掠风斩就是再往前蹿一截；路上有人有怪就算了。怪跑不过逐风，用不着。
    if (foe === null || target !== null || (input.moveX === 0 && input.moveZ === 0)) return false;
    aim.x = input.moveX;
    aim.z = input.moveZ;
    sweepMonsters(state, f, cfg, x, z);
    return swept.count === 0 && !hitsBystander(state, f, cfg, x, z) && landsSafe(state, f, rush);
  }

  if (foe !== null) {
    const dist = Math.hypot(foe.x - f.x, foe.z - f.z);
    if (self) return dist <= FIGHTER_REACH + 1 && goodOnFoe(state, f, foe, cfg, dist);
    if (foe.dashTicks === 0) {
      // 按他现在走的方向，放出来的时候他会在哪。
      const step = foe.cls.cast === null ? foe.moveSpeed * cfg.windupSeconds : 0;
      const tx = foe.x + Math.sin(foe.yaw) * step;
      const tz = foe.z + Math.cos(foe.yaw) * step;
      if (target !== null) aimTo(f, target.x, target.z);
      else aimTo(f, tx, tz);
      const dirX = aim.x;
      const dirZ = aim.z;
      // 现在和放出来的时候都得在范围里：光赌他会走进来，多半落空。
      if (skillReaches(cfg, x, z, dirX, dirZ, tx, tz, FIGHTER_RADIUS / 2) && skillReaches(cfg, x, z, dirX, dirZ, foe.x, foe.z, FIGHTER_RADIUS) && goodOnFoe(state, f, foe, cfg, dist)) {
        sweepMonsters(state, f, cfg, x, z);
        // 决战场到位以后，首领就睡在脚边，躲不开它：大招照放，吵醒就吵醒（憋着等于白攒）；Q 常有，还是避开它。
        const wake = swept.wakesBoss && !(cfg.ult && state.showdown !== null && isArenaReady(state.showdown));
        if (wake || (rush > 0 && !landsSafe(state, f, rush))) return false;
        if (target === null) {
          input.moveX = dirX;
          input.moveZ = dirZ;
        }
        return true;
      }
    }
    // 人就在眼前：技能留给他，不拿去扫怪。
    if (dist < BOT_SIGHT_RADIUS / 2) return false;
  }

  if (target === null || f.targetKind !== 'monster') return false;
  const m = target as Monster;
  const boss = m.tier === BOSS_TIER;
  if (cfg.ult && !boss && state.tick - b.ultIdleTick < ULT_SPARE_TICKS) return false;
  aimTo(f, m.x, m.z);
  if (hitsBystander(state, f, cfg, x, z) || (rush > 0 && !landsSafe(state, f, rush))) return false;
  if (cfg.ult && !boss) {
    // 一大窝：盯着我的够多，或者够肉。
    countOnMe(state, f);
    if (swept.count < ULT_SPARE_MONSTERS && swept.value < ULT_SPARE_SWINGS) return false;
    if (self) return true;
  }
  if (boss && cfg.id === 'thousand-mist' && m.targetFighterId !== f.id) return false;
  if (boss && cfg.id === 'crimson-tide' && f.hp > f.stats.maxHp * TIDE_HP_FRACTION && state.tick - b.ultHoldTick < PATIENCE_TICKS) return false;
  if (boss) return true;
  sweepMonsters(state, f, cfg, x, z);
  return !swept.wakesBoss && (cfg.ult ? swept.count >= 2 : swept.value >= SWEEP_MIN_VALUE);
}

/** 血影冲挑方向的草稿：附近敌人相对我的位置，和碰得到的距离。 */
const pierceX: number[] = [];
const pierceZ: number[] = [];
const pierceR: number[] = [];

/** 血影冲往哪冲能穿过最多的敌人（盯着我的怪、正在打的人），方向写进 aim，返回几个。 */
function bestPierce(state: MatchState, f: Fighter, foe: Fighter | null, dist: number): number {
  const useGrid = isMonsterGridFresh(state);
  const count = useGrid ? queryMonstersNear(f.x, f.z, dist) : state.monsters.length;
  let n = 0;
  for (let k = 0; k < count; k++) {
    const m = state.monsters[useGrid ? monsterQuery[k]! : k]!;
    if (!m.alive || m.targetFighterId !== f.id || Math.hypot(m.x - f.x, m.z - f.z) > dist) continue;
    pierceX[n] = m.x - f.x;
    pierceZ[n] = m.z - f.z;
    pierceR[n++] = m.radius + FIGHTER_RADIUS;
  }
  if (foe !== null) {
    pierceX[n] = foe.x - f.x;
    pierceZ[n] = foe.z - f.z;
    pierceR[n++] = FIGHTER_RADIUS * 2;
  }
  let best = 0;
  let bestX = 0;
  let bestZ = 0;
  for (let a = 0; a < n; a++) {
    aimTo(f, f.x + pierceX[a]!, f.z + pierceZ[a]!);
    let hits = 0;
    for (let k = 0; k < n; k++) {
      const along = Math.min(Math.max(pierceX[k]! * aim.x + pierceZ[k]! * aim.z, 0), dist);
      if (Math.hypot(pierceX[k]! - aim.x * along, pierceZ[k]! - aim.z * along) <= pierceR[k]!) hits++;
    }
    if (hits <= best || !landsSafe(state, f, dist)) continue;
    best = hits;
    bestX = aim.x;
    bestZ = aim.z;
  }
  aim.x = bestX;
  aim.z = bestZ;
  return best;
}

/** 打人、打怪时要不要交空格（逃跑和出圈时交空格在 think 里）。要的话方向写进 aim。 */
function tryDash(state: MatchState, f: Fighter, foe: Fighter | null): boolean {
  if (f.skillCdTicks[0] > 0 || f.brain.routing) return false;
  const id = f.classId!;
  const { distance } = CLASSES[id].dash;
  if (id === 'bloodpact' && f.hp < f.stats.maxHp * BLOOD_DASH_HP_FRACTION && f.cls.woundTicks === 0 && f.targetKind !== 'none') {
    if (bestPierce(state, f, foe, distance) >= BLOOD_DASH_MIN_HITS) return true;
  }
  /** 自己的刀还没好：冲出去再回来不耽误砍。 */
  const free = f.attackCdTicks >= MIST_STEP_FREE_SECONDS * TICKS_PER_SECOND;
  if (f.goal === 'fight' && foe !== null) {
    const d = aimTo(f, foe.x, foe.z);
    if (d > FIGHTER_REACH + 1) {
      if (hotZone(foe) > 0 || d > distance * 2) return false;
      // 冲过头不行；太远冲不到的也冲，追得上就行。逐风留一次防身，除非他快死了。
      if (d < distance - FIGHTER_REACH + 0.4) return false;
      return (id !== 'gale' || f.cls.dashCharges > 1 || foe.hp < foe.stats.maxHp * 0.25) && landsSafe(state, f, distance);
    }
    if (!free || !landsSafe(state, f, distance)) return false;
    // 压步：穿过他，回头一刀必暴。他的 Q、大招都还没交时先留着躲。
    if (id === 'cleaver') return f.cls.sureCritTicks === 0 && f.cls.openingHits < OPENING.hits - 1 && foe.skillCdTicks[1] > 0 && !ultReady(foe);
    // 雾步：他下一刀要来了。躲不掉的（长风、满层风势、反隙）不用试。
    return id === 'mist' && wantStep(f) && foe.targetId === f.id && foe.targetKind === 'fighter' && foe.attackCdTicks <= MIST_STEP_THREAT_TICKS && foe.cls.galeTicks === 0 && foe.cls.gust < GUST.layers && foe.cls.riposteTicks === 0;
  }
  if (f.goal !== 'farm' || (id === 'gale' && f.cls.dashCharges < 2)) return false;
  const m = state.monsters[f.brain.goalId];
  if (m === undefined || !m.alive || m.returning) return false;
  const d = aimTo(f, m.x, m.z);
  const reach = FIGHTER_RADIUS + m.radius + ATTACK_RANGE;
  const arrive = d > reach + 1.5 && Math.abs(d - distance) < reach - 0.4;
  const step = id === 'mist' && d <= reach && free && wantStep(f) && m.tier >= MIST_STEP_MIN_TIER && m.targetFighterId === f.id && m.attackCdTicks <= MIST_STEP_THREAT_TICKS;
  if (!arrive && !step) return false;
  for (const o of state.fighters) if (o !== f && o.alive && Math.hypot(o.x - f.x, o.z - f.z) < DASH_FARM_CLEAR_RADIUS) return false;
  return landsSafe(state, f, distance);
}

/** 雾影手上没有现成的反隙，也没有还没用掉的雾步。 */
function wantStep(f: Fighter): boolean {
  return f.cls.riposteTicks === 0 && f.cls.evadeTicks === 0;
}

/** 逐风：打人打怪时不站定，绕着目标跑（跑动攒风势，普攻不需要站定）。被挡住、要出圈就掉头。 */
function orbitTarget(state: MatchState, f: Fighter, input: FighterInput): void {
  const b = f.brain;
  if ((f.goal !== 'fight' && f.goal !== 'farm') || !goalPoint.valid || b.routing) return;
  // goalPoint.stop 是别人站定的距离：半径之和 + 普攻距离的六成。
  const r = goalPoint.stop - MELEE_STOP + ATTACK_RANGE - ORBIT_INSIDE;
  const dx = f.x - goalPoint.x;
  const dz = f.z - goalPoint.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d > r + 1.5 || d < 1e-6) return;
  const ux = dx / d;
  const uz = dz / d;
  const c = state.circle;
  const nx = f.x + uz * b.orbit * 2 - c.cx;
  const nz = f.z - ux * b.orbit * 2 - c.cz;
  const blocked = nx * nx + nz * nz > c.radius * c.radius || (f.moveSpeed > 0 && f.moveSpeed < f.stats.speed * 0.3);
  // 刚想过的那一步（每 THINK_INTERVAL 步一次）才掷。
  if (blocked || (b.nextThinkTick === state.tick + THINK_INTERVAL && nextFloat(state) < ORBIT_TURN_CHANCE)) b.orbit = -b.orbit;
  const mx = uz * b.orbit + ux * (r - d);
  const mz = -ux * b.orbit + uz * (r - d);
  const len = Math.sqrt(mx * mx + mz * mz);
  input.moveX = mx / len;
  input.moveZ = mz / len;
}

/** 有职业的 AI 每一步在“走”之后补上：躲预警 → 避开对手的大招 → 逐风绕圈 → 按 Q → 交空格。 */
function playClass(state: MatchState, f: Fighter, input: FighterInput): void {
  const b = f.brain;
  const tick = state.tick;
  const foe = currentFoe(state, f);
  const dist = foe === null ? Infinity : Math.hypot(foe.x - f.x, foe.z - f.z);
  const boss = bossOf(state);
  const bossFight = f.targetKind === 'monster' && boss !== undefined && f.targetId === boss.id;
  const ready = ultReady(f);
  if (!ready || dist < ULT_FOE_RADIUS) b.ultIdleTick = tick;
  if (!ready || (dist > FIGHTER_REACH + 1 && !bossFight)) b.ultHoldTick = tick;
  if (f.stunTicks > 0 || f.dashTicks > 0 || isSkimming(f, tick)) return;
  if (dodgeCast(state, f, input) || f.cls.cast !== null || backOff(state, f, input, foe)) return;
  if (f.classId === 'gale') {
    orbitTarget(state, f, input);
    // 逃跑时两次突进别一口气全交。
    if (input.dash && f.cls.dashCharges < 2 && dist > GALE_DASH_PANIC_RADIUS && CLASSES.gale.dash.cooldownSeconds * TICKS_PER_SECOND - f.cls.dashRechargeTicks < GALE_DASH_GAP_SECONDS * TICKS_PER_SECOND) input.dash = false;
  }
  if (input.dash) return;
  if (tryCast(state, f, input, foe)) input.whirlwind = true;
  else if (tryDash(state, f, foe)) {
    input.dash = true;
    input.moveX = aim.x;
    input.moveZ = aim.z;
  }
}

/** 算出一个 AI 玩家这一步的输入。返回的对象是复用的，调用方用完即可，不要存起来。 */
export function computeBotInput(state: MatchState, f: Fighter): FighterInput {
  const input = inputFor(f.id);
  input.moveX = 0;
  input.moveZ = 0;
  input.dash = false;
  input.whirlwind = false;
  input.interact = false;
  input.lootChoice = 'none';
  // 自动分解门槛跟着身上的装备走，变了才在输入里带上。
  const below = botAutoDismantle(f);
  input.autoDismantleBelow = below !== f.autoDismantleBelow ? below : undefined;
  if (f.looting !== null) {
    botLootWindow(state, f, input);
    return input;
  }
  if (state.tick >= f.brain.nextThinkTick) {
    think(state, f, input);
    // 目标可能换了：这一步重新看要不要绕路。
    f.brain.routeTick = state.tick;
  }
  drive(state, f, input);
  if (f.classId !== null) playClass(state, f, input);
  return input;
}

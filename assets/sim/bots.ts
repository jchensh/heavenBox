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
 * AI 的记忆全在 fighter.brain / fighter.goal 里（纯数据），本文件里的模块级变量只是每步都会重写的临时草稿。
 */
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
  DAMAGE_VARIANCE,
  DISMANTLE_EXP,
  FIGHTER_RADIUS,
  LOOT_INTERACT_RADIUS,
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_LEASH_RADIUS,
  MONSTER_TIERS,
  NORMAL_MONSTER_TIER_COUNT,
  RARITY_COUNT,
  SKILL_WHIRLWIND,
  TICKS_PER_SECOND,
} from './config.ts';
import { expectedDamage, wasHitBy } from './damage.ts';
import { powerAfterReplace } from './gear.ts';
import { currentLootItem } from './looting.ts';
import { isMonsterGridFresh, monsterQuery, queryMonstersNear } from './monster-grid.ts';
import { bossDropCount, bossDropRarityWeights, campRange } from './monsters.ts';
import { getObstacleGrid, gridCellIndex } from './movement.ts';
import { worldTerrain } from './world-terrain.ts';
import { detourAroundWater, hasWater, waterBetween, type WaterDetour } from './world-water.ts';
import { nextFloat } from './rng.ts';
import type { Fighter, FighterInput, Item, MatchState, Monster, ShowdownState } from './types.ts';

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
  const myDps = (f.stats.atk / ATTACK_INTERVAL_SECONDS) * SKILL_DPS_BONUS;
  const hit = f.stats.atk * (1 - DAMAGE_VARIANCE);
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
    others++;
  }
  // 实际上怪是陆续跑过来的，顺劈和钢刃回旋又会一次带走好几只，所以一群怪打下来掉的血比“一只一只砍”少得多。
  if (mates + others > 1) taken *= BOT_PACK_DAMAGE_FACTOR;
  const budget = (f.hp - f.stats.maxHp * BOT_FLEE_HP_FRACTION) * FARM_SAFETY;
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

/** “想”：更新 goal / brain，并决定这一步放不放技能。 */
function think(state: MatchState, f: Fighter, input: FighterInput): void {
  const b = f.brain;
  const tick = state.tick;
  const c = state.circle;
  const fighters = state.fighters;
  const monsters = state.monsters;
  b.nextThinkTick = tick + THINK_INTERVAL;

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
    // 互相砍死对方各要多少秒（普攻间隔一样，所以直接比“血 ÷ 每刀伤害”）。
    const myTime = o.hp / expectedDamage(f.stats.atk, o.stats.def);
    const theirTime = f.hp / expectedDamage(o.stats.atk, f.stats.def);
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
    if (!endgame && d > CHASE_GIVE_UP_DISTANCE && f.skillCdTicks[0] > 0 && o.moveSpeed >= f.stats.speed - 0.2) {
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
      if (d < nearestThreat) nearestThreat = d;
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
      if (d < nearestThreat) nearestThreat = d;
      if (d > 1e-6) {
        awayX -= dx / d;
        awayZ -= dz / d;
      }
    }
  }

  // ── 技能：钢刃回旋 ──
  // 清怪用的钢刃回旋：旁边站着不想打的人时先不放（会把他卷进来，变成一场谁也没打算打的架）。
  const whirlForMonsters = whirlBystanders === 0 && (whirlMonsters >= 2 || (whirlMonsters >= 1 && whirlWorth));
  if (f.skillCdTicks[1] === 0 && (whirlFighters >= 1 || whirlForMonsters) && !(showdown !== null && wouldWakeBoss(state, f))) {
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
    f.goal = 'flee';
    b.goalId = -1;
    b.goalX = f.x + fx * FLEE_DISTANCE;
    b.goalZ = f.z + fz * FLEE_DISTANCE;
    if (dashReady && nearestThreat < 9) input.dash = true;
  } else if (preyId >= 0) {
    // 3. 打人。
    f.goal = 'fight';
    b.goalId = preyId;
    if (dashReady && preyDist > 6 && preyDist < 14) input.dash = true;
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
  b.goalX = cdx * k;
  b.goalZ = cdz * k;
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
  if (isCircling(state, f)) angle += SHOWDOWN_CIRCLING_ANGLE;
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
    if (attacked && gain < bigGain) continue;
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
  const myDps = (f.stats.atk / ATTACK_INTERVAL_SECONDS) * SKILL_DPS_BONUS;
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
    const myTime = o.hp / expectedDamage(f.stats.atk, o.stats.def);
    const theirTime = f.hp / expectedDamage(o.stats.atk, f.stats.def);
    if (myTime > theirTime) continue;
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
  return input;
}

/**
 * 展台第 14 档“怪物动作”（?showcase=14）的时间表：五档普通怪各占一条道，对着一个角色把会做的事按真实的速度和距离轮着演一遍。
 * 纯函数：给一轮里的第几秒，答这条道上的怪和人该在哪、在干什么。摆到场上的事在 showcase.ts。
 *
 * 为什么要有它：1～4 档的怪钉在原地不出手，看不出动作连起来顺不顺；正常对局里又挑不到时候——
 * 换动作的毛病（跑着出手、打到一半停下、挨打、打晕、出手时被打死）都只有零点几秒。这里每一轮都会走到，连着多截几张就有。
 *
 * 一轮的顺序（速度、出手距离、出手间隔都读规则里那一档的数）：
 *   站着 → 跑过来（路上挨一下）→ 进了出手距离边跑边打第一下、随后停步 → 站着再打一下
 *   → 人往后退，它追着打一下（打完还在跑，再停）→ 站着挨一下 → 眩晕 → 出手的同时被打死 → 躺着，下一轮重来。
 */
import { BOSS_TIER, FIGHTER_RADIUS, MONSTER_ATTACK_RANGE, MONSTER_TIERS } from '../sim/config.ts';

/**
 * 五条道的左右位置（屏幕坐标，右为正，米）：第 i 条 = 第 i + 1 档。0 那条的靶子是主角（镜头跟着他）。
 * 主角不站正中间那条：画面右上角被小地图盖着，最右边那条再往右，大个子的禁卫就钻到小地图底下去了。
 */
export const MOTION_LANES: readonly number[] = [-14, -10, -5.2, 0, 6];
/** 镜头距离（米）：五条道和跑过来的那一段都在画面里。 */
export const MOTION_DISTANCE = 30;
/** 跑过来之前离“停步的地方”多远（米）；追着打的那一段有多久、一轮一共多久（秒）。 */
const RUN_UP = 6;
const CHASE_SECONDS = 1.3;
export const MOTION_SECONDS = 11.5;
/** 时间表（秒）。跑步的那两段什么时候结束由速度决定，不在这里写。 */
const AT = { runUp: 1, hitOnTheWay: 1.35, chase: 4.4, chaseAttack: 4.5, hit: 6.4, stun: 6.9, stunEnd: 7.9, lastAttack: 8.5, death: 8.65 } as const;

/** 给人看的阶段名（换阶段时控制台留一行，截图才知道拍到的是哪一段）。 */
const STAGES: readonly (readonly [number, string])[] = [
  [0, '站着'], [AT.runUp, '跑过来，路上挨一下，到了边跑边打'], [3, '站着打'], [AT.chase, '追着打'], [AT.chase + CHASE_SECONDS, '停下，站着挨一下'], [AT.stun, '眩晕'], [AT.stunEnd, '站着'],
  [AT.lastAttack, '出手的同时被打死'], [AT.death + 0.3, '倒地'],
];
export function motionStageName(t: number): string {
  return STAGES.filter(([from]) => t >= from).at(-1)![1];
}

/**
 * 展台第 15 档“古龙动作”（?showcase=15）的时间表：古龙在龙眠王座对着主角把全套动作演一遍。
 *   站着（中间会张翅膀伸展一次）→ 盯上人，怒吼着追过来 → 咬 / 喷火 / 拍地轮着打 → 站着挨一下 → 倒下 → 下一代从天而降、落地怒吼。
 */
export const DRAGON_SECONDS = 27;
export const DRAGON_DISTANCE = 38;
const DRAGON_AT = { chase: 6.5, hit: 16.8, death: 17.6, back: 25 } as const;
const DRAGON_STAGES: readonly (readonly [number, string])[] = [
  [0, '站着'], [DRAGON_AT.chase, '盯上人，怒吼着追过来'], [8.4, '轮着出手'], [DRAGON_AT.hit, '挨一下'], [DRAGON_AT.death, '倒下'], [DRAGON_AT.back - 2.4, '下一代从天而降'], [DRAGON_AT.back, '落地怒吼'],
];
export function dragonStageName(t: number): string {
  return DRAGON_STAGES.filter(([from]) => t >= from).at(-1)![1];
}
export interface DragonBeat {
  /** 龙和人的圆心距（米）。 */
  readonly gap: number;
  readonly running: boolean;
  readonly hunting: boolean;
  readonly attackAt: number;
  readonly hitAt: number;
  readonly deadAt: number;
  /** 下一代还有几秒落地（没在等为 -1）；back = 已经是下一代了。 */
  readonly arriveIn: number;
  readonly back: boolean;
}
export function dragonBeat(t: number): DragonBeat {
  const { speed, radius, attackIntervalSeconds } = MONSTER_TIERS[BOSS_TIER - 1]!;
  const stop = (radius + FIGHTER_RADIUS + MONSTER_ATTACK_RANGE) * 0.8, from = 7;
  const arrive = DRAGON_AT.chase + (from - stop) / speed;
  const back = t >= DRAGON_AT.back, dead = t >= DRAGON_AT.death && !back;
  const attacks = [0, 1, 2, 3].map((i) => arrive + i * attackIntervalSeconds);
  return {
    gap: t >= DRAGON_AT.death + 5 ? from : stop + (from - stop) - speed * Math.min((from - stop) / speed, Math.max(0, t - DRAGON_AT.chase)),
    running: t >= DRAGON_AT.chase && t < arrive,
    hunting: t >= DRAGON_AT.chase && t < DRAGON_AT.death,
    attackAt: back ? -1 : last(attacks, t),
    hitAt: last([DRAGON_AT.hit], t),
    deadAt: dead ? DRAGON_AT.death : -1,
    arriveIn: dead ? DRAGON_AT.back - t : -1,
    back,
  };
}

export interface MotionBeat {
  /** 怪和人的圆心距（米）。 */
  readonly gap: number;
  /** 人往后退了多远（米）。 */
  readonly back: number;
  /** 怪在跑 / 人在退。 */
  readonly running: boolean;
  readonly fleeing: boolean;
  /** 这一轮里最近一次出手 / 挨打是第几秒；还没有过为 -1。 */
  readonly attackAt: number;
  readonly hitAt: number;
  readonly stunned: boolean;
  /** 第几秒被打死的；还活着为 -1。 */
  readonly deadAt: number;
}

const last = (times: readonly number[], t: number): number => times.reduce((best, at) => (at <= t && at > best ? at : best), -1);

/** 第 tier 档的怪在一轮的第 t 秒（0～MOTION_SECONDS）。停步距离和规则一样：追到出手距离的八成（monsters.ts 的 stepMonsters）。 */
export function motionBeat(tier: number, t: number): MotionBeat {
  const { speed, radius, attackIntervalSeconds } = MONSTER_TIERS[tier - 1]!;
  const reach = radius + FIGHTER_RADIUS + MONSTER_ATTACK_RANGE, stop = reach * 0.8;
  const arrive = AT.runUp + RUN_UP / speed;
  // 进了出手距离就打第一下，这时还差两成的路没跑完。
  const first = arrive - (reach - stop) / speed;
  const chaseEnd = AT.chase + CHASE_SECONDS;
  const running = (t >= AT.runUp && t < arrive) || (t >= AT.chase && t < chaseEnd);
  const attacks = [first, first + attackIntervalSeconds, AT.chaseAttack, AT.lastAttack];
  return {
    gap: stop + RUN_UP - speed * Math.min(RUN_UP / speed, Math.max(0, t - AT.runUp)),
    back: speed * Math.min(CHASE_SECONDS, Math.max(0, t - AT.chase)),
    running,
    fleeing: t >= AT.chase && t < chaseEnd,
    attackAt: last(attacks, t),
    hitAt: last([AT.hitOnTheWay, AT.hit, AT.death], t),
    stunned: t >= AT.stun && t < AT.stunEnd,
    deadAt: t >= AT.death ? AT.death : -1,
  };
}

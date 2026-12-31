/**
 * 打击感的三个档位（制作人 2026-12-24）：普通命中只闪一下；暴击、钢刃回旋短促一顿加轻震；击杀、升大阶、古龙砸地最重。
 * 职业技能归进这三档（制作人 2026-12-25）：四个 Q 和三种机制的加强一击是第二档，四个大招放出来的那一下是最重一档，
 * 赤潮之后的每一跳和普攻一样最轻（4 秒跳 8 下，每下都顿就没法看了），空格不顿。
 * 全部时长和幅度都在 IMPACT 里。只影响画面：不改伤害、出手节奏和位置，也不动引擎的全局时间。这里不引入引擎，可以单测。
 *
 * “顿”只停出手者和挨打者的动作和朝向（Hold）。规则那边的时间照走，所以停完以后动作会落后一点，
 * 用稍快一点的速度在下一次“顿”之前追平：任何一刻都不跳，也不会越落越远。
 */
import { skillConfig } from '../sim/classes.ts';
import { BOSS_TIER } from '../sim/config.ts';
import type { Fighter, MatchState, SimEvent } from '../sim/types.ts';
import { bladeDelay } from './blade-flight.ts';
import type { Rgb } from './mesh-kit.ts';
import { selfId } from './self-id.ts';

export const IMPACT = {
  /** 挨打闪白：普通 / 暴击多少秒；底色乘多少（偏暖白，保留贴图细节）。队伍布和装备的贴图本来就是浅色的，再乘 pale，不然会糊成一片白。 */
  flash: {
    seconds: 0.07, critSeconds: 0.1, gain: [2.8, 2.6, 2.3] as Rgb, pale: 0.5,
    /** 个别怪单独减弱（乘在 gain 上）：禁卫的大红披风和金甲本来就亮，照常提亮会过了泛光的线，整个人炸成一团红光（连拍看到的）；龙裔同理，轻一些。 */
    soft: { 'monster.ember_guard': 0.5, 'monster.ember_dragonkin': 0.65 } as Readonly<Record<string, number>>,
  },
  /**
   * 顿：各停多少秒。gap = 同一个人两次之间至少隔多久。
   * contact = 出手后先让动作走到打中的那一帧再停（不然停住的是上一个动作）：画面比规则晚一步，换动作还要淡 0.1 秒，
   * 取 0.05 时剑尖离该在的地方还有 0.2 米（回旋 1.5 米）；古龙要等前爪拍到地上，长一点；
   * 有前摇的职业技能（castContact）放出来那一刻动作已经在命中帧上，只等画面晚的那一步。
   * catchUp = 停完以后动作快多少来追平；必须满足 最长的一顿 / catchUp ≤ gap，否则没追平就又停，会跳。
   */
  hold: { crit: 0.05, whirl: 0.06, kill: 0.08, slam: 0.08, gap: 0.25, contact: 0.09, bossContact: 0.11, castContact: 0.03, catchUp: 0.35 },
  /** 镜头抖动：[最多偏多少米, 多少秒]。hurt = 主角挨重击：暴击，或一下掉了 hurtShare 以上的血。land / slam / roar 是古龙的。 */
  shake: { crit: [0.1, 0.16], whirl: [0.13, 0.2], kill: [0.14, 0.2], hurt: [0.12, 0.18], land: [0.42, 0.55], slam: [0.26, 0.35], roar: [0.13, 1.1] },
  hurtShare: 0.15,
  /** 镜头推近（击杀、跨大阶位）：距离缩几成、多少秒回到原位。 */
  punch: { size: 0.015, seconds: 0.25 },
  /** 曝光瞬亮（古龙落地、主角跨大阶位）：[亮几成, 多少秒]。 */
  pulse: { land: [0.08, 0.3], realm: [0.06, 0.3] },
  /** 战斗闪光灯：离镜头焦点超过这么多米的不占灯。 */
  lightReach: 55,
  /** 古龙的声音和落地瞬亮传多远（米）。 */
  bossReach: 60,
} as const;

/** 一次“顿”：从画面时间 at 开始停 seconds 秒。 */
export interface Hold {
  at: number;
  seconds: number;
}
export const createHold = (): Hold => ({ at: -9, seconds: 0 });
export function clearHold(hold: Hold): void {
  hold.at = -9;
  hold.seconds = 0;
}

/** 要求停一下（delay 秒以后开始）。还没停完时只会延长到更重的那一档；离上一次太近就不停。 */
export function requestHold(hold: Hold, now: number, seconds: number, delay: number = IMPACT.hold.contact): void {
  const end = hold.at + hold.seconds;
  if (now < end) {
    hold.seconds = Math.max(hold.seconds, seconds);
    return;
  }
  if (now + delay - end < IMPACT.hold.gap) return;
  hold.at = now + delay;
  hold.seconds = seconds;
}

/** 从 since 开始的动作，到 now 为止因为“顿”落后了多少秒。 */
function lag(hold: Hold, now: number, since: number): number {
  const end = hold.at + hold.seconds;
  const frozen = Math.min(now, end) - Math.max(since, hold.at);
  return frozen <= 0 ? 0 : Math.max(0, frozen - IMPACT.hold.catchUp * Math.max(0, now - end));
}
/** 一个动作已经过了 age 秒：扣掉停住的部分，画面上该播到第几秒。负数（没在做）原样返回；停住时才开始的动作是 0，不会因为舍入变成负的（负的会被当成“没在做”）。 */
export function heldAge(hold: Hold, now: number, age: number): number {
  return age < 0 ? age : Math.max(0, age - lag(hold, now, now - age));
}
/** 这一帧的 dt 秒里，动作该往前走多少秒：停住时是 0，追平时比 dt 大一点。 */
export function heldStep(hold: Hold, now: number, dt: number): number {
  return Math.max(0, dt - lag(hold, now, -Infinity) + lag(hold, now - dt, -Infinity));
}

/** 闪白到什么时候为止（画面时间，秒）。now = 从什么时候开始闪。 */
export const flashEnd = (now: number, crit: boolean): number => now + (crit ? IMPACT.flash.critSeconds : IMPACT.flash.seconds);

const smooth = (t: number): number => t * t * (3 - 2 * t);
/** 0 → 1 → 0 的一个包：前两成时间冲到顶，剩下的时间平滑回来。 */
function bump(t: number): number {
  if (!(t > 0 && t < 1)) return 0;
  return t < 0.2 ? smooth(t / 0.2) : 1 - smooth((t - 0.2) / 0.8);
}

/** 曝光瞬亮：at 返回曝光倍数（1～1.08）。 */
export class ScreenPulse {
  private start = -9;
  private size = 0;
  private seconds = 1;

  trigger(now: number, size: number, seconds: number): void {
    // 正亮着更亮的一下时，不被轻的顶掉。
    if (this.at(now) - 1 > size) return;
    this.start = now;
    this.size = Math.min(0.08, Math.max(0, size));
    this.seconds = seconds;
  }

  at(now: number): number {
    return 1 + this.size * bump((now - this.start) / this.seconds);
  }

  reset(): void {
    this.size = 0;
  }
}

/** 镜头推近：at 返回距离要缩几成（0 = 没在推）。 */
export class CameraPunch {
  private start = -9;

  /** 上一下还没回来时不重来，免得连杀时镜头一抽一抽。 */
  trigger(now: number): void {
    if (now - this.start >= IMPACT.punch.seconds) this.start = now;
  }

  at(now: number): number {
    return IMPACT.punch.size * bump((now - this.start) / IMPACT.punch.seconds);
  }

  reset(): void {
    this.start = -9;
  }
}

/** 离镜头焦点 away 米的古龙动静有多近（1 = 就在身边）；太远返回 null。 */
export const nearness = (away: number): number | null => (away > IMPACT.bossReach ? null : 1 - away / IMPACT.bossReach);

/** Impacts 算出来的结果交给谁（royale.pack.ts 接到各画面模块上）：停谁、怎么抖、推近、瞬亮。 */
export interface ImpactSinks {
  hold(kind: 'fighter' | 'monster', id: number, seconds: number, delay: number): void;
  shake(size: number, seconds: number): void;
  punch(): void;
  pulse(size: number, seconds: number): void;
}

type AttackEvent = Extract<SimEvent, { type: 'attack' }>;
/**
 * 技能打中的这一下有多重：light = 赤潮后面的跳（当普通命中），skill = 钢刃回旋和各职业的 Q，ult = 大招放出来的那一下。
 * 事件上只写着“是技能”，所以看出手的人：判定都发生在放出来的那一步，别的步里还冒出来的技能伤害只能是赤潮在跳。
 */
export function skillWeight(event: AttackEvent, state: MatchState): 'light' | 'skill' | 'ult' {
  const f = event.attackerKind === 'fighter' ? state.fighters[event.attackerId] : undefined;
  if (f === undefined || f.classId === null) return 'skill';
  const { lastSkill, lastSkillTick } = f.cls;
  if (lastSkill === '' || lastSkillTick !== state.tick) return 'light';
  return skillConfig(lastSkill).ult ? 'ult' : 'skill';
}

/** fighterId 这一步刚放出雾刃的话，刃尖要飞多少秒才碰到 (x, z)；没在放返回 0。 */
export function bladeLag(fighterId: number, x: number, z: number, state: MatchState): number {
  const f = state.fighters[fighterId];
  if (f === undefined || f.classId !== 'mist' || f.cls.lastSkill !== 'mist-blade' || f.cls.lastSkillTick !== state.tick) return 0;
  const dx = x - f.x, dz = z - f.z, side = Math.atan2(dx, dz) - f.yaw;
  return bladeDelay(Math.hypot(dx, dz), Math.atan2(Math.sin(side), Math.cos(side)));
}
/**
 * 命中的画面（火花、暴击星、闪白、挨打的动作）要比规则晚多少秒：规则在放出来那一步就结算了伤害，而雾影的雾刃还在飞，等刃尖碰到人再亮。
 * 只有雾刃要等，别的都是 0。当场打死的，爆开的土和烟团也一起等（fx.ts，多数命中都是当场打死）。伤害数字、掉血、倒地和“顿”不等。
 */
export const hitLag = (event: AttackEvent, state: MatchState): number => (event.skill && event.attackerKind === 'fighter' ? bladeLag(event.attackerId, event.x, event.z, state) : 0);

/** 古龙这一下打中主角之后，多久以内的砸地算“波及主角”（秒）。 */
const SLAM_WINDOW = 0.4;

/** 把模拟事件翻译成“顿 / 抖 / 推近 / 瞬亮”。只认主角打出的和主角挨到的（主角是几号见 self-id.ts）。 */
export class Impacts {
  private bossId = -1;
  private bossHitAt = -9;

  constructor(private readonly out: ImpactSinks) {}

  onEvent(event: SimEvent, now: number, state: MatchState): void {
    const { hold, shake } = IMPACT, me = selfId();
    if (event.type === 'attack') {
      if (event.dodged) return;
      const dealt = event.attackerKind === 'fighter' && event.attackerId === me;
      const taken = event.targetKind === 'fighter' && event.targetId === me;
      if (!dealt && !taken) return;
      const boss = event.attackerKind === 'monster' && state.monsters[event.attackerId]?.tier === BOSS_TIER;
      if (boss) {
        this.bossId = event.attackerId;
        this.bossHitAt = now;
      }
      const weight = event.skill ? skillWeight(event, state) : null;
      if (weight === 'light') return;
      // 钢刃回旋的每一下都带 skill 标记，暴击了也按更重的回旋算。一次打中好几个人是同一步里的好几条事件，出手的人只会顿一次（requestHold）。
      const seconds = weight === 'ult' ? hold.kill : weight === 'skill' ? hold.whirl : event.crit ? hold.crit : 0;
      if (seconds > 0) {
        const delay = boss ? hold.bossContact : event.skill ? this.contactOf(event.attackerKind === 'fighter' ? state.fighters[event.attackerId] : undefined) : hold.contact;
        this.out.hold(event.attackerKind, event.attackerId, seconds, delay);
        this.out.hold(event.targetKind, event.targetId, seconds, delay);
      }
      if (dealt && weight === 'ult') this.out.shake(...shake.kill);
      else if (dealt && event.skill) this.out.shake(...shake.whirl);
      else if (dealt && event.crit) this.out.shake(...shake.crit);
      const maxHp = state.fighters[me]?.stats.maxHp ?? Infinity;
      if (taken && (event.crit || event.damage >= maxHp * IMPACT.hurtShare)) this.out.shake(...shake.hurt);
    } else if (event.type === 'monster-death' && event.killerFighterId === me) {
      this.kill('monster', event.monsterId);
    } else if (event.type === 'fighter-death' && event.killerKind === 'fighter' && event.killerId === me && event.fighterId !== me) {
      this.kill('fighter', event.fighterId);
    } else if (event.type === 'realm-up' && event.fighterId === me && event.major) {
      this.out.punch();
      this.out.pulse(...IMPACT.pulse.realm);
    } else if (event.type === 'cast-release' && event.ult && event.fighterId === me) {
      // 自己开大：不管打没打中人，出手这一下就是最重的一档。
      this.out.hold('fighter', me, hold.kill, hold.castContact);
      this.out.shake(...shake.kill);
      this.out.punch();
    } else if (event.type === 'class-proc' && event.proc !== 'evade') {
      this.proc(event.fighterId, state);
    }
  }

  /** 机制加强的那一下（必暴 / 满层风势 / 反隙）和暴击一样重。必暴那一下的 attack 事件自己也带暴击，同一步里再要一次不会多顿（requestHold、startShake 都只留更重的）。 */
  private proc(fighterId: number, state: MatchState): void {
    const f = state.fighters[fighterId], { hold, shake } = IMPACT;
    if (f === undefined || f.targetKind === 'none') return;
    const taken = f.targetKind === 'fighter' && f.targetId === selfId();
    if (fighterId !== selfId() && !taken) return;
    this.out.hold('fighter', fighterId, hold.crit, hold.contact);
    this.out.hold(f.targetKind, f.targetId, hold.crit, hold.contact);
    if (taken) this.out.shake(...shake.hurt);
    else this.out.shake(...shake.crit);
  }

  /** 出手后多久停住：钢刃回旋放出来还要转一圈，等它转起来再停挨打的人（转圈本身不停，见 clip-map.ts 的 whirlTurn）；别的职业技能已经蓄到命中帧了。 */
  private contactOf(f: Fighter | undefined): number {
    return f === undefined || f.classId === null || f.cls.lastSkill === 'whirl' ? IMPACT.hold.contact : IMPACT.hold.castContact;
  }

  private kill(kind: 'fighter' | 'monster', id: number): void {
    const { hold, shake } = IMPACT;
    this.out.hold('fighter', selfId(), hold.kill, hold.contact);
    this.out.hold(kind, id, hold.kill, hold.contact);
    this.out.shake(...shake.kill);
    this.out.punch();
  }

  /** 古龙的前爪拍到地上的那一刻（画面报的）：这一下刚打中过主角，就两边一起停。 */
  slam(now: number): void {
    if (now - this.bossHitAt > SLAM_WINDOW) return;
    this.bossHitAt = -9;
    this.out.hold('monster', this.bossId, IMPACT.hold.slam, 0);
    this.out.hold('fighter', selfId(), IMPACT.hold.slam, 0);
  }

  reset(): void {
    this.bossHitAt = -9;
  }
}

/** 数古龙喷了几次火：每次刚开始喷的那一帧返回 true。age = 这一次喷了多久，没在喷传 null。 */
export class BreathStart {
  private last: number | null = null;

  step(age: number | null): boolean {
    // 喷到一半才进画面的不补（0.3 秒以内都算刚开始）。
    // 明显变小才算新的一次：被“顿”住时 age 是算出来的，会有极小的上下抖动。
    const started = age !== null && age < 0.3 && (this.last === null || age < this.last - 0.02);
    this.last = age;
    return started;
  }
}

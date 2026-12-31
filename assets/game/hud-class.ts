/**
 * 职业相关的 HUD 数据组装（按 shared/royale-protocol.ts 的格式）：自己的职业面板、头顶标签上的职业状态、技能和机制的播报。
 * 规则都在 assets/sim，这里只查表、相除和取整。没有职业的人得到的都是空结果（字段不带）。
 */
import { CLASS_MECHANICS, CLASS_SYSTEM, CLASSES, FIGHTER_RADIUS, TICKS_PER_SECOND } from '../sim/config.ts';
import { skillConfig, skillReaches, ultReady, ultUnlocked } from '../sim/index.ts';
import type { Fighter, MatchState, SimEvent } from '../sim/types.ts';
import { CAST_ALERT_RANGE, type HudClassState, type HudEvent, type HudLabel } from '../shared/royale-protocol.ts';
import { round1, round2, round3 } from './hud-loot.ts';
import { selfId } from './self-id.ts';

const seconds = (ticks: number) => round1(ticks / TICKS_PER_SECOND);
const OPENING_KEEP_TICKS = CLASS_MECHANICS.opening.keepSeconds * TICKS_PER_SECOND;

/** 裁锋正在数哪个目标、已经打中几下；没在数（一下没打中、太久没打中、目标死了）为 null。 */
export function openingOf(state: MatchState, f: Fighter): { kind: 'fighter' | 'monster'; id: number; hits: number } | null {
  const { openingKind: kind, openingId: id, openingHits: hits, openingTick } = f.cls;
  if (f.classId !== 'cleaver' || !f.alive || kind === 'none' || hits <= 0 || state.tick - openingTick > OPENING_KEEP_TICKS) return null;
  const target = kind === 'fighter' ? state.fighters[id] : state.monsters[id];
  return target?.alive === true ? { kind, id, hits } : null;
}

/** 职业机制的计数格（见 HudClassState.pips）。 */
function classPips(state: MatchState, f: Fighter): HudClassState['pips'] {
  const { opening, gust, blood } = CLASS_MECHANICS;
  const flag = (on: boolean) => ({ value: on ? 1 : 0, max: 1, ready: on });
  switch (f.classId) {
    case 'cleaver': {
      const value = openingOf(state, f)?.hits ?? 0;
      const max = opening.hits - 1;
      return { value, max, ready: value >= max || f.cls.sureCritTicks > 0 };
    }
    case 'gale':
      return { value: round3(f.cls.gust), max: gust.layers, ready: f.cls.gust >= gust.layers };
    case 'mist':
      return flag(f.cls.riposteTicks > 0);
    default:
      return flag(f.alive && f.hp < f.stats.maxHp * blood.debtHpFraction);
  }
}

/** 护盾占最大生命的比例，两位小数。 */
const shieldFraction = (f: Fighter) => round2(f.cls.shield / Math.max(1, f.stats.maxHp));

/** 会显示剩余时间的状态，和它在 ClassState 里的倒计时。 */
const EFFECTS = [
  ['crimson-tide', 'tideTicks'], ['long-gale', 'galeTicks'], ['thousand-mist', 'mistTicks'],
  ['step-crit', 'sureCritTicks'], ['step-evade', 'evadeTicks'], ['wound', 'woundTicks'], ['slow', 'slowTicks'],
] as const;

/** 自己的职业面板；没有职业为 null。 */
export function buildClassState(state: MatchState, f: Fighter): HudClassState | null {
  if (f.classId === null) return null;
  const config = CLASSES[f.classId];
  const s = f.cls;
  return {
    id: f.classId,
    tier: s.tier,
    mainValue: f.stats[config.mainAffix],
    nextTierAt: s.tier === 2 ? null : config.tierAt[s.tier],
    ultUnlocked: ultUnlocked(f),
    fury: round3(s.fury / CLASS_SYSTEM.furyMax),
    ultReady: ultReady(f),
    // 还在冷却 = 一次都没存着（只能存 1 次的职业也对得上）。
    dashCharges: f.skillCdTicks[0] > 0 ? 0 : s.dashCharges,
    dashMax: config.dash.charges,
    nextChargeSec: seconds(s.dashRechargeTicks),
    casting: s.cast === null ? null : { skill: s.cast.skill, ult: s.cast.ult, progress: round3(1 - s.cast.ticks / Math.max(1, s.cast.totalTicks)) },
    pips: classPips(state, f),
    shield: shieldFraction(f),
    effects: EFFECTS.filter(([, key]) => s[key] > 0).map(([kind, key]) => ({ kind, secondsLeft: seconds(s[key]) })),
  };
}

/** 玩家头顶标签上和职业有关的字段；没有的一律不带（没有职业时标签和以前逐字段相同）。 */
export function classLabel(f: Fighter): Partial<HudLabel> {
  const s = f.cls;
  const shield = shieldFraction(f);
  return {
    ...(f.classId === null ? {} : { classId: f.classId }),
    ...(s.cast === null ? {} : { casting: s.cast.ult ? 'ult' as const : 'q' as const }),
    ...(s.woundTicks > 0 ? { wounded: true as const } : {}),
    ...(s.slowTicks > 0 ? { slowed: true as const } : {}),
    ...(s.mistTicks > 0 ? { misted: true as const } : {}),
    ...(shield > 0 ? { shield } : {}),
  };
}

/** 这个事件是不是改了自己（self-id.ts）的职业面板：是的话这个固定步结束时要立刻补发一包 HudState。 */
export function selfClassEvent(event: SimEvent): boolean {
  switch (event.type) {
    case 'cast-start':
    case 'cast-release':
    case 'cast-cancel':
    case 'ult-ready':
    case 'style-tier':
      return event.fighterId === selfId();
    default:
      return false;
  }
}

type ClassEvent = Extract<SimEvent, { type: 'cast-start' | 'cast-release' | 'class-proc' | 'ult-ready' | 'style-tier' }>;

/** 职业事件 → HUD 播报：前摇的预备音、放出来的那一声连附近别人的也发，其余只发自己的。 */
export function classHudEvent(event: ClassEvent, state: MatchState, matchId: number): HudEvent | null {
  const me = selfId(), self = state.fighters[me]!;
  const bySelf = event.fighterId === me;
  if (event.type === 'cast-start') {
    if (!self.alive || (!bySelf && Math.hypot(event.x - self.x, event.z - self.z) > CAST_ALERT_RANGE)) return null;
    const threat = !bySelf && skillReaches(skillConfig(event.skill), event.x, event.z, event.dirX, event.dirZ, self.x, self.z, FIGHTER_RADIUS);
    return { type: 'br-event', matchId, kind: 'cast', bySelf, cast: event.skill, ult: event.ult, threat };
  }
  const classId = self.classId;
  if (classId === null) return null;
  if (!bySelf) {
    // 事件是整步规则跑完才发的：被这一下当场打死时自己已经倒下了，这一声照发；早就倒下的才不发。
    if (event.type !== 'cast-release' || (!self.alive && self.deathTick !== state.tick)) return null;
    const distance = Math.hypot(event.x - self.x, event.z - self.z);
    if (distance > CAST_ALERT_RANGE) return null;
    return { type: 'br-event', matchId, kind: 'other-cast', cast: event.skill, ult: event.ult, near: round3(1 - distance / CAST_ALERT_RANGE) };
  }
  switch (event.type) {
    case 'cast-release':
      return { type: 'br-event', matchId, kind: 'skill', skill: 1, classId, cast: event.skill, ult: event.ult };
    case 'class-proc':
      return { type: 'br-event', matchId, kind: 'class-proc', proc: event.proc };
    case 'ult-ready':
      return { type: 'br-event', matchId, kind: 'ult-ready', classId };
    case 'style-tier':
      return { type: 'br-event', matchId, kind: 'style-tier', classId, from: event.from, to: event.to };
  }
}

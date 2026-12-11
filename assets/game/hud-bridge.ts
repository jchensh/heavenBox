/**
 * 引擎 → HUD 的消息组装（按 shared/royale-protocol.ts 的格式）。
 * - buildHudState：每秒约 15 次的整包状态（血量、战力、圈、小地图、头顶标签、结算）；
 * - toHudEvent：把模拟事件翻译成即时播报（击杀、拾取和“变强了多少”、杀怪、飘字、缩圈、放技能）。
 * 头顶标签的屏幕位置在这里用镜头投影算好，HUD 只管画。
 */
import { CIRCLE_PHASES, MAP_RADIUS, MONSTER_TIERS, TICKS_PER_SECOND } from '../sim/config.ts';
import type { MatchState, SimEvent } from '../sim/types.ts';
import type { HudEvent, HudLabel, HudState } from '../shared/royale-protocol.ts';
import type { Projector } from './screen-projection.ts';

/**
 * 头顶标签：画面里看得见的才发，最多这么多个。
 * 镜头是固定俯视的，离跟随目标太远的一定在画面外，先按距离粗筛（省得给三百多只怪逐个投影）。
 * LABEL_RANGE 是没传 range 时的默认值；游戏里传的是按当前镜头距离和画面宽高比算出来的可见范围（超宽屏会更大）。
 */
export const LABEL_RANGE = 40;
export const LABEL_LIMIT = 24;

/** 画面上某个角色的位置和头顶高度（由 ActorView 提供，带插值）。 */
export interface ActorAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly model: { readonly height: number };
}

export interface LabelSources {
  readonly fighters: readonly ActorAnchor[];
  readonly monsters: readonly ActorAnchor[];
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * 画面里的角色标签，最多 LABEL_LIMIT 个。skipFighterId = 镜头正跟着的人（不给他画标签，他也是“离谁近”的基准）；
 * range = 粗筛距离（米）。
 * 怪物成群，标签位有限，所以按“和玩家多相关”排：
 *   其他玩家（由近到远）→ 自己正在打的怪 → 已经受伤的怪 → 其余的怪；同一类里离跟随目标近的在前。
 */
export function buildLabels(state: MatchState, anchors: LabelSources, project: Projector, skipFighterId: number, range = LABEL_RANGE): HudLabel[] {
  const self = state.fighters[0];
  const focus = anchors.fighters[skipFighterId] ?? state.fighters[skipFighterId] ?? self;
  const fx = focus?.x ?? 0, fz = focus?.z ?? 0;
  interface Ranked {
    readonly label: HudLabel;
    /** 越小越靠前。 */
    readonly rank: number;
  }
  const ranked: Ranked[] = [];
  const add = (kind: 'fighter' | 'monster', id: number, name: string, anchor: ActorAnchor | undefined, hpFraction: number, power: number) => {
    if (anchor === undefined) return;
    const away = Math.hypot(anchor.x - fx, anchor.z - fz);
    if (away > range) return;
    const p = project(anchor.x, anchor.y + anchor.model.height, anchor.z);
    if (!p.onScreen) return;
    const targeted = self !== undefined && self.alive && self.targetKind === kind && self.targetId === id;
    // 每一类占一个 1000 的区间，区间里按距离排。
    const group = kind === 'fighter' ? 0 : targeted ? 1 : hpFraction < 1 ? 2 : 3;
    ranked.push({
      label: { kind, id, name, sx: round3(p.sx), sy: round3(p.sy), dist: round1(p.dist), hpFraction: round3(Math.max(0, hpFraction)), power, targeted },
      rank: group * 1000 + away,
    });
  };
  for (const f of state.fighters) {
    if (!f.alive || f.id === skipFighterId) continue;
    add('fighter', f.id, f.name, anchors.fighters[f.id], f.hp / Math.max(1, f.stats.maxHp), f.power);
  }
  for (const m of state.monsters) {
    if (!m.alive) continue;
    add('monster', m.id, MONSTER_TIERS[m.tier - 1]?.name ?? '怪物', anchors.monsters[m.id], m.hp / Math.max(1, m.maxHp), m.tier);
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return ranked.slice(0, LABEL_LIMIT).map((r) => r.label);
}

/** cameraYaw 要用模拟层的角度约定（0 = 朝 +Z，和 self.yaw 一样）；镜头固定，传 royale-camera.ts 的 CAMERA_YAW_SIM。 */
export function buildHudState(state: MatchState, matchId: number, cameraYaw: number, labels: HudLabel[]): HudState {
  const self = state.fighters[0]!;
  const finished = state.phase === 'finished';
  const fighters: number[] = [];
  let alive = 0;
  for (const f of state.fighters) {
    if (!f.alive) continue;
    alive += 1;
    if (f.id !== 0) fighters.push(round1(f.x), round1(f.z), f.power);
  }
  const monsters: number[] = [];
  for (const m of state.monsters) if (m.alive) monsters.push(round1(m.x), round1(m.z), m.tier);
  const loot: number[] = [];
  for (const l of state.loot) if (l.alive) loot.push(round1(l.x), round1(l.z), l.item.rarity);
  const circle = state.circle;
  const winner = state.winnerId >= 0 ? state.fighters[state.winnerId] : undefined;
  return {
    type: 'br-hud',
    matchId,
    phase: state.phase,
    timeSec: state.tick / TICKS_PER_SECOND,
    alive,
    total: state.fighters.length,
    mapRadius: MAP_RADIUS,
    self: {
      alive: self.alive,
      name: self.name,
      hp: Math.max(0, Math.round(self.hp)),
      maxHp: self.stats.maxHp,
      atk: self.stats.atk,
      def: self.stats.def,
      speed: self.stats.speed,
      power: self.power,
      gear: [self.gear[0], self.gear[1], self.gear[2], self.gear[3]],
      skillCd: [round1(self.skillCdTicks[0] / TICKS_PER_SECOND), round1(self.skillCdTicks[1] / TICKS_PER_SECOND)],
      kills: self.kills,
      monsterKills: self.monsterKills,
      x: round1(self.x),
      z: round1(self.z),
      yaw: round3(self.yaw),
      cameraYaw: round3(cameraYaw),
      outsideCircle: self.outsideCircle,
      rank: self.rank,
      killedBy: self.killedBy,
    },
    circle: {
      cx: circle.cx,
      cz: circle.cz,
      radius: round1(circle.radius),
      toRadius: round1(circle.toRadius),
      phase: circle.phase,
      totalPhases: CIRCLE_PHASES.length,
      shrinking: circle.shrinking,
      secondsToNextChange: Math.ceil(circle.ticksToNextChange / TICKS_PER_SECOND),
      damagePercentPerSecond: circle.damagePercentPerSecond,
    },
    labels,
    minimap: { fighters, monsters, loot },
    result:
      !finished && self.alive
        ? null
        : {
            rank: self.rank > 0 ? self.rank : finished && state.winnerId === 0 ? 1 : self.rank,
            won: finished && state.winnerId === 0,
            winnerName: winner?.name ?? '',
            kills: self.kills,
            monsterKills: self.monsterKills,
            power: self.power,
            survivedSec: Math.round((self.deathTick >= 0 ? self.deathTick : state.tick) / TICKS_PER_SECOND),
          },
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 一个模拟事件 → 0 或 1 条 HUD 播报。project 用来给飘字定屏幕位置；groundAt 查地面高度；
 * takeHits(怪物 id) = 自己打了这只怪几下（见 hit-counter.ts），不给就按 1 下算。
 */
export function toHudEvent(
  event: SimEvent,
  state: MatchState,
  matchId: number,
  project: Projector,
  groundAt: (x: number, z: number) => number,
  takeHits: (monsterId: number) => number = () => 1,
): HudEvent | null {
  switch (event.type) {
    case 'fighter-death': {
      const victim = state.fighters[event.fighterId];
      let aliveLeft = 0;
      for (const f of state.fighters) if (f.alive) aliveLeft += 1;
      return {
        type: 'br-event', matchId, kind: 'kill',
        killer: event.killerName,
        victim: victim?.name ?? '',
        byCircle: event.killerKind === 'circle',
        byMonster: event.killerKind === 'monster',
        selfInvolved: event.fighterId === 0 || (event.killerKind === 'fighter' && event.killerId === 0),
        aliveLeft,
      };
    }
    case 'loot-pickup':
      if (event.fighterId !== 0) return null;
      // 换装前后的战力和属性差：HUD 拿它做“变强了”的表现（没换上时前后相同，差值都是 0）。
      return {
        type: 'br-event', matchId, kind: 'loot', slot: event.item.slot, rarity: event.item.rarity, equipped: event.equipped,
        replaced: event.replaced,
        powerBefore: event.powerBefore,
        powerAfter: event.powerAfter,
        atkDelta: round2(event.statsAfter.atk - event.statsBefore.atk),
        defDelta: round2(event.statsAfter.def - event.statsBefore.def),
        maxHpDelta: round2(event.statsAfter.maxHp - event.statsBefore.maxHp),
        speedDelta: round2(event.statsAfter.speed - event.statsBefore.speed),
      };
    case 'monster-death': {
      // 只播自己杀的怪：HUD 用它做连杀计数和“一刀秒”。
      if (event.killerFighterId !== 0) return null;
      const p = project(event.x, groundAt(event.x, event.z) + 1.2, event.z);
      return { type: 'br-event', matchId, kind: 'monster-kill', tier: event.tier, hits: takeHits(event.monsterId), sx: round3(p.sx), sy: round3(p.sy) };
    }
    case 'attack': {
      const dealtBySelf = event.attackerKind === 'fighter' && event.attackerId === 0;
      const takenBySelf = event.targetKind === 'fighter' && event.targetId === 0;
      if (!dealtBySelf && !takenBySelf) return null;
      const p = project(event.x, groundAt(event.x, event.z) + 1.8, event.z);
      if (!p.front) return null;
      return { type: 'br-event', matchId, kind: 'damage', amount: Math.round(event.damage), dealtBySelf, sx: round3(p.sx), sy: round3(p.sy), skill: event.skill };
    }
    case 'circle-shrink-start':
      return { type: 'br-event', matchId, kind: 'circle', phase: event.phase, started: true };
    case 'circle-shrink-end':
      return { type: 'br-event', matchId, kind: 'circle', phase: event.phase, started: false };
    case 'dash':
      return event.fighterId === 0 ? { type: 'br-event', matchId, kind: 'skill', skill: 0 } : null;
    case 'whirlwind':
      return event.fighterId === 0 ? { type: 'br-event', matchId, kind: 'skill', skill: 1 } : null;
    default:
      return null;
  }
}

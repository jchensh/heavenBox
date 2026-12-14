/**
 * 引擎 → HUD 的消息组装（按 shared/royale-protocol.ts 的格式）。
 * - buildHudState：每秒约 15 次的整包状态（血量、战力、六个属性、装备、余烬和阶位、对比窗口、拾取提示、圈、小地图、标签、结算）；
 * - toHudEvent：把模拟事件翻译成即时播报（击杀、替换 / 分解 / 被拿走 / 关窗、升阶位、稀有掉落、杀怪、飘字、缩圈、放技能）；
 * - selfLootEvent：这个事件是不是让 0 号玩家的对比窗口 / 阶位变了（是的话画面层要立刻补发一包状态，窗口才跟手）。
 * 头顶标签的屏幕位置在这里用镜头投影算好，HUD 只管画。搜刮那几块数据的组装在 hud-loot.ts。
 */
import { CIRCLE_PHASES, MAP_RADIUS, MONSTER_TIERS, RARE_DROP_ANNOUNCE_RARITY, REALMS, TICKS_PER_SECOND } from '../sim/config.ts';
import { lootReach, realmProgress } from '../sim/index.ts';
import type { MatchState, SimEvent } from '../sim/types.ts';
import type { HudEvent, HudLabel, HudLootLabel, HudState } from '../shared/royale-protocol.ts';
import { buildLooting, buildLootPrompt, hudAttrs, statDelta } from './hud-loot.ts';
import { bestRarity } from './rarity-look.ts';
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
  const add = (
    kind: 'fighter' | 'monster', id: number, name: string, anchor: ActorAnchor | undefined, hpFraction: number, power: number,
    realmLevel: number, looting: boolean, stunned: boolean,
  ) => {
    if (anchor === undefined) return;
    const away = Math.hypot(anchor.x - fx, anchor.z - fz);
    if (away > range) return;
    const p = project(anchor.x, anchor.y + anchor.model.height, anchor.z);
    if (!p.onScreen) return;
    const targeted = self !== undefined && self.alive && self.targetKind === kind && self.targetId === id;
    // 每一类占一个 1000 的区间，区间里按距离排。
    const group = kind === 'fighter' ? 0 : targeted ? 1 : hpFraction < 1 ? 2 : 3;
    ranked.push({
      label: {
        kind, id, name, sx: round3(p.sx), sy: round3(p.sy), dist: round1(p.dist), hpFraction: round3(Math.max(0, hpFraction)), power, targeted,
        realmLevel, looting, stunned,
      },
      rank: group * 1000 + away,
    });
  };
  for (const f of state.fighters) {
    if (!f.alive || f.id === skipFighterId) continue;
    add('fighter', f.id, f.name, anchors.fighters[f.id], f.hp / Math.max(1, f.stats.maxHp), f.power, f.realmLevel, f.looting !== null, f.stunTicks > 0);
  }
  for (const m of state.monsters) {
    if (!m.alive) continue;
    add('monster', m.id, MONSTER_TIERS[m.tier - 1]?.name ?? '怪物', anchors.monsters[m.id], m.hp / Math.max(1, m.maxHp), m.tier, 0, false, m.stunTicks > 0);
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return ranked.slice(0, LABEL_LIMIT).map((r) => r.label);
}

/**
 * cameraYaw 要用模拟层的角度约定（0 = 朝 +Z，和 self.yaw 一样）；镜头固定，传 royale-camera.ts 的 CAMERA_YAW_SIM。
 * lootLabels 不给：这一包里没有掉落物标签（没有镜头投影的场合，比如单测）；
 * 要标签就传一个函数，它会拿到这一包里已经算好的 lootReach（省得再扫一遍地上的东西）。
 */
export function buildHudState(
  state: MatchState, matchId: number, cameraYaw: number, labels: HudLabel[],
  lootLabels: (reach: ReturnType<typeof lootReach>) => HudLootLabel[] = () => [],
): HudState {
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
  const bags: number[] = [];
  for (const b of state.bags) if (b.alive) bags.push(round1(b.x), round1(b.z), bestRarity(b.items));
  const reach = lootReach(state, self);
  const realm = realmProgress(self.exp);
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
      attrs: hudAttrs(self.stats),
      power: self.power,
      gear: [self.gear[0], self.gear[1], self.gear[2], self.gear[3]],
      exp: self.exp,
      realmLevel: self.realmLevel,
      realmExpInto: realm.expInto,
      realmExpSpan: realm.expSpan,
      realmProgress: round3(realm.fraction),
      skillCd: [round1(self.skillCdTicks[0] / TICKS_PER_SECOND), round1(self.skillCdTicks[1] / TICKS_PER_SECOND)],
      stunned: self.alive && self.stunTicks > 0,
      kills: self.kills,
      monsterKills: self.monsterKills,
      x: round1(self.x),
      z: round1(self.z),
      yaw: round3(self.yaw),
      cameraYaw: round3(cameraYaw),
      outsideCircle: self.outsideCircle,
      rank: self.rank,
      killedBy: self.killedBy,
      autoDismantleBelow: self.autoDismantleBelow,
      // 比赛结束后模拟不再走，赢家身上的窗口状态会一直留着：结束了就不再发窗口和“按 F”提示，
      // 否则对比窗口会盖在结算画面上，按钮还点不动。
      looting: self.alive && !finished ? buildLooting(state, self, reach) : null,
      lootPrompt: finished ? null : buildLootPrompt(self, reach),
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
    lootLabels: lootLabels(reach),
    minimap: { fighters, monsters, loot, bags },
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
            realmLevel: self.realmLevel,
            survivedSec: Math.round((self.deathTick >= 0 ? self.deathTick : state.tick) / TICKS_PER_SECOND),
          },
  };
}

/** 这个事件是不是改了 0 号玩家的对比窗口 / 阶位：是的话这个固定步结束时要立刻补发一包 HudState。 */
export function selfLootEvent(event: SimEvent): boolean {
  switch (event.type) {
    case 'loot-open':
    case 'loot-replace':
    case 'loot-dismantle':
    case 'loot-taken-by-other':
    case 'loot-close':
    case 'realm-up':
      return event.fighterId === 0;
    default:
      return false;
  }
}

/**
 * 一个模拟事件 → 0 或 1 条 HUD 播报。project 用来给飘字定屏幕位置；groundAt 查地面高度；
 * takeHits(怪物 id) = 自己打了这只怪几下（见 hit-counter.ts），不给就按 1 下算。
 * 除了击杀和缩圈，只转和 0 号玩家有关的；loot-open / bag-drop / exp-gain 不转（HUD 看 HudState）。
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
    case 'loot-replace':
      if (event.fighterId !== 0) return null;
      // 换装前后的战力和属性差：战力涨了 HUD 才播“变强了”，没涨只播一条普通提示。
      return {
        type: 'br-event', matchId, kind: 'loot-replace', slot: event.item.slot, rarity: event.item.rarity,
        replaced: event.replaced === null ? -1 : event.replaced.rarity,
        item: event.item,
        old: event.replaced,
        powerBefore: event.powerBefore,
        powerAfter: event.powerAfter,
        delta: statDelta(event.statsBefore, event.statsAfter),
        expGained: event.expGained,
      };
    case 'loot-dismantle':
      if (event.fighterId !== 0) return null;
      return { type: 'br-event', matchId, kind: 'loot-dismantle', slot: event.item.slot, rarity: event.item.rarity, exp: event.exp, auto: event.auto };
    case 'loot-taken-by-other':
      if (event.fighterId !== 0) return null;
      return { type: 'br-event', matchId, kind: 'loot-taken', byName: state.fighters[event.byFighterId]?.name ?? '', slot: event.item.slot, rarity: event.item.rarity };
    case 'loot-close':
      return event.fighterId === 0 ? { type: 'br-event', matchId, kind: 'loot-close', reason: event.reason } : null;
    case 'realm-up':
      if (event.fighterId !== 0) return null;
      return {
        type: 'br-event', matchId, kind: 'realm-up', level: event.level, name: REALMS[event.level]?.name ?? '', major: event.major,
        powerBefore: event.powerBefore, powerAfter: event.powerAfter, delta: statDelta(event.statsBefore, event.statsAfter),
      };
    case 'loot-drop': {
      // 稀有掉落：只播自己打死的怪掉的星陨及以上。
      if (event.killerFighterId !== 0 || event.item.rarity < RARE_DROP_ANNOUNCE_RARITY) return null;
      const p = project(event.x, groundAt(event.x, event.z) + 1.2, event.z);
      return { type: 'br-event', matchId, kind: 'rare-drop', slot: event.item.slot, rarity: event.item.rarity, sx: round3(p.sx), sy: round3(p.sy) };
    }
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
      return {
        type: 'br-event', matchId, kind: 'damage', amount: Math.round(event.damage), dealtBySelf, sx: round3(p.sx), sy: round3(p.sy), skill: event.skill,
        crit: event.crit, dodged: event.dodged, combo: event.combo, counter: event.counter, stun: event.stun,
        // 吸血只对“自己打的那一下”有意义。
        heal: dealtBySelf ? Math.round(event.lifesteal) : 0,
      };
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

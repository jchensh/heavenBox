/**
 * 引擎 → HUD 的消息组装（按 shared/royale-protocol.ts 的格式）。
 * - buildHudState：每秒约 15 次的整包状态（血量、战力、六个属性、装备、余烬和阶位、对比窗口、拾取提示、圈、小地图、标签、结算）；
 * - toHudEvent：把模拟事件翻译成即时播报（击杀、替换 / 分解 / 被拿走 / 关窗、升阶位、稀有掉落、杀怪、飘字、缩圈、放技能）；
 * - selfLootEvent：这个事件是不是让自己（单机是 0 号玩家，联机时是几号见 self-id.ts）的对比窗口 / 阶位变了（是的话画面层要立刻补发一包状态，窗口才跟手）；
 * - bossKillEvent：首领被打死时【额外】发的一条全场播报（谁杀的、第几代、下一代还有几秒）；
 * - bossChangeEvent：这个事件是不是让 HudState.boss 变了（首领死了 / 新一代出现了：也要立刻补发一包状态）。
 * 头顶标签的屏幕位置在这里用镜头投影算好，HUD 只管画。搜刮那几块数据的组装在 hud-loot.ts，王冠决战的在 hud-showdown.ts，职业的在 hud-class.ts。
 * 没有职业时，和职业有关的字段一律不带（包和加职业以前逐字段相同）。
 */
import { BOSS_TIER, CIRCLE_PHASES, MAP_RADIUS, MONSTER_TIERS, RARE_DROP_ANNOUNCE_RARITY, REALMS, TICKS_PER_SECOND } from '../sim/config.ts';
import { bossMonster, bossRespawnTicks, lootReach, realmProgress } from '../sim/index.ts';
import type { Fighter, MatchState, SimEvent } from '../sim/types.ts';
import type { HudClassSelect, HudEvent, HudLabel, HudLootLabel, HudNet, HudState } from '../shared/royale-protocol.ts';
import { buildClassState, classHudEvent, classLabel, openingOf } from './hud-class.ts';
import { buildLooting, buildLootPrompt, hudAttrs, statDelta } from './hud-loot.ts';
import { buildHudShowdown, showdownHudEvent } from './hud-showdown.ts';
import { bestRarity } from './rarity-look.ts';
import { viewGroundCorners, type Projector } from './screen-projection.ts';
import { selfId } from './self-id.ts';
import { bodyScale } from './self-look.ts';

/**
 * 头顶标签：画面里看得见的才发，最多这么多个。
 * 镜头是固定俯视的，离跟随目标太远的一定在画面外，先按距离粗筛（省得给一千五百多只怪逐个投影）。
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
  /**
   * 只有怪物的记录带：上一帧这只怪有没有被画出来（见 monster-view.ts 的 MonsterPuppet.drawn）。
   * false = 身体池满了没轮到它（或已经出了画面）：不给它发标签。不带这个字段 = 一定画了（玩家、单测里手搭的锚点）。
   */
  readonly drawn?: boolean;
}

export interface LabelSources {
  readonly fighters: readonly ActorAnchor[];
  readonly monsters: readonly ActorAnchor[];
}

/**
 * 算这一批标签时镜头看得到的地面四角（小地图的视野框，见 HudState.minimap.view）：buildLabels 算好，buildHudState 按同一个标签数组取走。
 * 为什么绕这一下：镜头只有 buildLabels 拿得到（藏在 project 里），buildHudState 的参数里没有；
 * 这样根插件 royale.pack.ts 一行都不用改，而且框和标签一定是同一帧的镜头。以后要改成直接传参数也很容易。
 */
const labelViews = new WeakMap<readonly HudLabel[], number[]>();
/** 同一个办法：自己脚下的屏幕位置（HudState.self.screen）。往镜头方向让开这么多米，正好在脚边的地上，镜头远近都对得准。 */
const selfScreens = new WeakMap<readonly HudLabel[], { sx: number; sy: number }>();
const FOOT_OFFSET = 1.15;

const round1 = (v: number) => Math.round(v * 10) / 10;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * 画面里的角色标签，最多 LABEL_LIMIT 个。skipFighterId = 镜头正跟着的人（不给他画标签，他也是“离谁近”的基准）；
 * range = 粗筛距离（米）。
 * 怪物成群（一屏里的怪经常比标签位多），所以按“和玩家多相关”排：
 *   其他玩家（由近到远）→ 自己正在打的怪（和裁锋正在数破绽的那只，满血也算）→ 首领 → 已经受伤的怪 → 其余的怪；同一类里离跟随目标近的在前。
 * 前三类加起来最多 7 + 2 + 首领数，远小于 LABEL_LIMIT，所以正在打的怪和首领只要在画面里就一定发得出去
 * （HUD 那边还会再裁一次，它的规则是“目标和首领一定留”，这里不能先把它们裁掉）。
 * 没有身体的怪（这一档的身体池满了没画出来，drawn = false）不发标签：血条不能飘在一只看不见的怪头上。
 * 这不会裁掉目标和首领——首领不走身体池，正在打的那只在池子里永远排第一（monster-view.ts）。
 */
export function buildLabels(state: MatchState, anchors: LabelSources, project: Projector, skipFighterId: number, range = LABEL_RANGE): HudLabel[] {
  const me = selfId(), self = state.fighters[me];
  const focus = anchors.fighters[skipFighterId] ?? state.fighters[skipFighterId] ?? self;
  const fx = focus?.x ?? 0, fz = focus?.z ?? 0;
  const opening = self === undefined ? null : openingOf(state, self);
  interface Ranked {
    readonly label: HudLabel;
    /** 越小越靠前。 */
    readonly rank: number;
  }
  const ranked: Ranked[] = [];
  const add = (
    kind: 'fighter' | 'monster', id: number, name: string, anchor: ActorAnchor | undefined, hpFraction: number, power: number,
    realmLevel: number, looting: boolean, stunned: boolean, boss: boolean, generation?: number, fighter?: Fighter,
  ) => {
    if (anchor === undefined || anchor.drawn === false) return;
    const away = Math.hypot(anchor.x - fx, anchor.z - fz);
    if (away > range) return;
    const p = project(anchor.x, anchor.y + anchor.model.height, anchor.z);
    if (!p.onScreen) return;
    const targeted = self !== undefined && self.alive && self.targetKind === kind && self.targetId === id;
    const openings = opening !== null && opening.kind === kind && opening.id === id ? opening.hits : 0;
    // 每一类占一个 1000 的区间，区间里按距离排。
    const group = kind === 'fighter' ? 0 : targeted || openings > 0 ? 1 : boss ? 2 : hpFraction < 1 ? 3 : 4;
    ranked.push({
      label: {
        kind, id, name, sx: round3(p.sx), sy: round3(p.sy), dist: round1(p.dist), hpFraction: round3(Math.max(0, hpFraction)), power, targeted,
        realmLevel, looting, stunned,
        // 只有首领带“第几代”（其他标签不带这个字段，包的大小不变）。
        ...(generation === undefined ? {} : { generation }),
        ...(fighter === undefined ? {} : classLabel(fighter)),
        ...(openings === 0 ? {} : { openings }),
      },
      rank: group * 1000 + away,
    });
  };
  for (const f of state.fighters) {
    if (!f.alive || f.id === skipFighterId) continue;
    add('fighter', f.id, f.name, anchors.fighters[f.id], f.hp / Math.max(1, f.stats.maxHp), f.power, f.realmLevel, f.looting !== null, f.stunTicks > 0, false, undefined, f);
  }
  for (const m of state.monsters) {
    if (!m.alive) continue;
    add('monster', m.id, MONSTER_TIERS[m.tier - 1]?.name ?? '怪物', anchors.monsters[m.id], m.hp / Math.max(1, m.maxHp), m.tier, 0, false, m.stunTicks > 0, m.tier >= BOSS_TIER, m.tier >= BOSS_TIER ? m.generation : undefined);
  }
  ranked.sort((a, b) => a.rank - b.rank);
  const labels = ranked.slice(0, LABEL_LIMIT).map((r) => r.label);
  const view = project.pose === undefined ? null : viewGroundCorners(project.pose, anchors.fighters[skipFighterId]?.y ?? 0);
  if (view !== null) labelViews.set(labels, view.map(round1));
  const feet = anchors.fighters[me];
  if (project.pose !== undefined && feet !== undefined && self?.alive === true) {
    const { eye, look } = project.pose;
    const bx = eye[0] - look[0], bz = eye[2] - look[2], k = FOOT_OFFSET / (Math.hypot(bx, bz) || 1);
    const p = project(feet.x + bx * k, feet.y, feet.z + bz * k);
    if (p.onScreen) selfScreens.set(labels, { sx: round3(p.sx), sy: round3(p.sy) });
  }
  return labels;
}

/** HudState.boss：首领的现状（活没活、第几代、血量、位置、下一代还有几秒）。 */
function hudBoss(state: MatchState): HudState['boss'] {
  const boss = bossMonster(state);
  if (boss === undefined) return { alive: false, generation: 1, hpFraction: 0, x: 0, z: 0, secondsToReturn: -1 };
  const ticks = bossRespawnTicks(state);
  return {
    alive: boss.alive,
    generation: boss.generation,
    hpFraction: boss.alive ? round3(Math.max(0, boss.hp / Math.max(1, boss.maxHp))) : 0,
    x: round1(boss.x),
    z: round1(boss.z),
    secondsToReturn: ticks < 0 ? -1 : Math.ceil(ticks / TICKS_PER_SECOND),
  };
}

/**
 * cameraYaw 要用模拟层的角度约定（0 = 朝 +Z，和 self.yaw 一样）；镜头固定，传 royale-camera.ts 的 CAMERA_YAW_SIM。
 * lootLabels 不给：这一包里没有掉落物标签（没有镜头投影的场合，比如单测）；
 * 要标签就传一个函数，它会拿到这一包里已经算好的 lootReach（省得再扫一遍地上的东西）。
 * classSelect 给了 = 正停在选职业界面：不发拾取提示和掉落物标签。
 * net 给了 = 局域网对战：原样放到 HudState.net 上（房间里有谁、自己是不是房主、连没连着，由接对局的那一层填）；单机不给，包里就没有这个字段。
 */
export function buildHudState(
  state: MatchState, matchId: number, cameraYaw: number, labels: HudLabel[],
  lootLabels: (reach: ReturnType<typeof lootReach>) => HudLootLabel[] = () => [],
  classSelect?: HudClassSelect,
  net?: HudNet,
): HudState {
  const me = selfId(), self = state.fighters[me]!;
  const finished = state.phase === 'finished';
  const fighters: number[] = [];
  let alive = 0;
  for (const f of state.fighters) {
    if (!f.alive) continue;
    alive += 1;
    if (f.id !== me) fighters.push(round1(f.x), round1(f.z), f.power);
  }
  const monsters: number[] = [];
  for (const m of state.monsters) if (m.alive) monsters.push(round1(m.x), round1(m.z), m.tier);
  const loot: number[] = [];
  for (const l of state.loot) if (l.alive) loot.push(round1(l.x), round1(l.z), l.item.rarity);
  const bags: number[] = [];
  for (const b of state.bags) if (b.alive) bags.push(round1(b.x), round1(b.z), bestRarity(b.items));
  const reach = lootReach(state, self);
  const view = labelViews.get(labels);
  const screen = selfScreens.get(labels);
  const realm = realmProgress(self.exp);
  const circle = state.circle;
  const winner = state.winnerId >= 0 ? state.fighters[state.winnerId] : undefined;
  const cls = buildClassState(state, self);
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
      ...(screen === undefined ? {} : { screen }),
      rank: self.rank,
      killedBy: self.killedBy,
      autoDismantleBelow: self.autoDismantleBelow,
      ...(cls === null ? {} : { autoKeepMain: self.autoKeepMain, cls }),
      // 比赛结束后模拟不再走，赢家身上的窗口状态会一直留着：结束了就不再发窗口和“按 F”提示，
      // 否则对比窗口会盖在结算画面上，按钮还点不动。
      looting: self.alive && !finished ? buildLooting(state, self, reach) : null,
      lootPrompt: finished || classSelect !== undefined ? null : buildLootPrompt(self, reach),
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
    boss: hudBoss(state),
    showdown: buildHudShowdown(state),
    ...(classSelect === undefined ? {} : { classSelect }),
    ...(net === undefined ? {} : { net }),
    labels,
    lootLabels: classSelect === undefined ? lootLabels(reach) : [],
    // 视野框只在有镜头时才带（见 labelViews）。
    minimap: { fighters, monsters, loot, bags, ...(view === undefined ? {} : { view }) },
    result:
      !finished && self.alive
        ? null
        : {
            rank: self.rank > 0 ? self.rank : finished && state.winnerId === me ? 1 : self.rank,
            won: finished && state.winnerId === me,
            winnerName: winner?.name ?? '',
            kills: self.kills,
            monsterKills: self.monsterKills,
            power: self.power,
            realmLevel: self.realmLevel,
            ...(cls === null ? {} : { classId: cls.id, styleTier: cls.tier }),
            survivedSec: Math.round((self.deathTick >= 0 ? self.deathTick : state.tick) / TICKS_PER_SECOND),
          },
  };
}

/** 这个事件是不是改了自己的对比窗口 / 阶位：是的话这个固定步结束时要立刻补发一包 HudState。 */
export function selfLootEvent(event: SimEvent): boolean {
  switch (event.type) {
    case 'loot-open':
    case 'loot-replace':
    case 'loot-dismantle':
    case 'loot-taken-by-other':
    case 'loot-close':
    case 'realm-up':
      return event.fighterId === selfId();
    default:
      return false;
  }
}

/** 这个事件是不是改了 HudState.boss（首领死了 / 新一代出现了）：是的话这个固定步结束时要立刻补发一包 HudState，倒计时和血条才不晚一拍。 */
export function bossChangeEvent(event: SimEvent): boolean {
  return event.type === 'boss-spawn' || (event.type === 'monster-death' && event.tier >= BOSS_TIER);
}

/**
 * 首领被打死：给全场的一条播报（不管是谁杀的）。toHudEvent 一个事件只出一条，而自己杀的首领已经占了 monster-kill（连杀计数要用），
 * 所以这一条由画面层额外发。不是首领的死亡返回 null。
 * generation = 刚被打死的是第几代（这时它还没换代）；secondsToReturn = 下一代还有几秒出现，-1 = 不会再有。
 * 要在这一步模拟走完之后调（那时首领已经是死的，倒计时才算得出来）。
 */
export function bossKillEvent(event: SimEvent, state: MatchState, matchId: number): HudEvent | null {
  if (event.type !== 'monster-death' || event.tier < BOSS_TIER) return null;
  const boss = state.monsters[event.monsterId];
  const ticks = bossRespawnTicks(state);
  return {
    type: 'br-event', matchId, kind: 'boss-kill',
    generation: boss?.generation ?? 1,
    killer: state.fighters[event.killerFighterId]?.name ?? '',
    selfInvolved: event.killerFighterId === selfId(),
    secondsToReturn: ticks < 0 ? -1 : Math.ceil(ticks / TICKS_PER_SECOND),
  };
}

/**
 * 一个模拟事件 → 0 或 1 条 HUD 播报。project 用来给飘字定屏幕位置；groundAt 查地面高度；
 * takeHits(怪物 id) = 自己打了这只怪几下（见 hit-counter.ts），不给就按 1 下算。
 * 除了击杀、缩圈、首领出场，和附近别人的前摇和放出，只转和自己有关的（首领被打死的全场播报见 bossKillEvent）；loot-open / bag-drop / exp-gain / cast-cancel 不转（HUD 看 HudState）。
 */
export function toHudEvent(
  event: SimEvent,
  state: MatchState,
  matchId: number,
  project: Projector,
  groundAt: (x: number, z: number) => number,
  takeHits: (monsterId: number) => number = () => 1,
): HudEvent | null {
  const me = selfId();
  switch (event.type) {
    case 'fighter-death': {
      const victim = state.fighters[event.fighterId];
      const killerClass = event.killerKind === 'fighter' ? state.fighters[event.killerId]?.classId : undefined;
      let aliveLeft = 0;
      for (const f of state.fighters) if (f.alive) aliveLeft += 1;
      return {
        type: 'br-event', matchId, kind: 'kill',
        killer: event.killerName,
        victim: victim?.name ?? '',
        byCircle: event.killerKind === 'circle',
        byMonster: event.killerKind === 'monster',
        selfInvolved: event.fighterId === me || (event.killerKind === 'fighter' && event.killerId === me),
        aliveLeft,
        ...(killerClass ? { killerClass } : {}),
        ...(victim?.classId ? { victimClass: victim.classId } : {}),
      };
    }
    case 'loot-replace':
      if (event.fighterId !== me) return null;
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
      if (event.fighterId !== me) return null;
      return { type: 'br-event', matchId, kind: 'loot-dismantle', slot: event.item.slot, rarity: event.item.rarity, exp: event.exp, auto: event.auto };
    case 'loot-taken-by-other':
      if (event.fighterId !== me) return null;
      return { type: 'br-event', matchId, kind: 'loot-taken', byName: state.fighters[event.byFighterId]?.name ?? '', slot: event.item.slot, rarity: event.item.rarity };
    case 'loot-close':
      return event.fighterId === me ? { type: 'br-event', matchId, kind: 'loot-close', reason: event.reason } : null;
    case 'realm-up':
      if (event.fighterId !== me) return null;
      return {
        type: 'br-event', matchId, kind: 'realm-up', level: event.level, name: REALMS[event.level]?.name ?? '', major: event.major,
        powerBefore: event.powerBefore, powerAfter: event.powerAfter, delta: statDelta(event.statsBefore, event.statsAfter),
      };
    case 'loot-drop': {
      // 稀有掉落：只播自己打死的怪掉的星陨及以上。
      if (event.killerFighterId !== me || event.item.rarity < RARE_DROP_ANNOUNCE_RARITY) return null;
      const p = project(event.x, groundAt(event.x, event.z) + 1.2, event.z);
      return { type: 'br-event', matchId, kind: 'rare-drop', slot: event.item.slot, rarity: event.item.rarity, sx: round3(p.sx), sy: round3(p.sy) };
    }
    case 'monster-death': {
      // 只播自己杀的怪：HUD 用它做连杀计数和“一刀秒”。
      if (event.killerFighterId !== me) return null;
      const p = project(event.x, groundAt(event.x, event.z) + 1.2, event.z);
      return { type: 'br-event', matchId, kind: 'monster-kill', tier: event.tier, hits: takeHits(event.monsterId), sx: round3(p.sx), sy: round3(p.sy) };
    }
    case 'attack': {
      const dealtBySelf = event.attackerKind === 'fighter' && event.attackerId === me;
      const takenBySelf = event.targetKind === 'fighter' && event.targetId === me;
      if (!dealtBySelf && !takenBySelf) return null;
      const p = project(event.x, groundAt(event.x, event.z) + 1.8 * (takenBySelf ? bodyScale(me) : 1), event.z);
      if (!p.front) return null;
      return {
        type: 'br-event', matchId, kind: 'damage', amount: Math.round(event.damage), dealtBySelf, sx: round3(p.sx), sy: round3(p.sy), skill: event.skill,
        crit: event.crit, dodged: event.dodged, combo: event.combo, counter: event.counter, stun: event.stun,
        // 吸血只对“自己打的那一下”有意义。
        heal: dealtBySelf ? Math.round(event.lifesteal) : 0,
      };
    }
    case 'boss-spawn':
      return { type: 'br-event', matchId, kind: 'boss-spawn', generation: event.generation, maxHp: event.maxHp, atk: event.atk };
    case 'circle-shrink-start':
      return { type: 'br-event', matchId, kind: 'circle', phase: event.phase, started: true };
    case 'circle-shrink-end':
      return { type: 'br-event', matchId, kind: 'circle', phase: event.phase, started: false };
    case 'showdown':
      return showdownHudEvent(event, state, matchId);
    case 'dash': {
      const classId = state.fighters[me]?.classId;
      return event.fighterId === me ? { type: 'br-event', matchId, kind: 'skill', skill: 0, ...(classId ? { classId } : {}) } : null;
    }
    case 'whirlwind':
      // 有职业的人放 Q / 大招以 cast-release 为准（血契的 Q 两个事件都发，这里不重复播）。
      return event.fighterId === me && !state.fighters[me]?.classId ? { type: 'br-event', matchId, kind: 'skill', skill: 1 } : null;
    case 'cast-start':
    case 'cast-release':
    case 'class-proc':
    case 'ult-ready':
    case 'style-tier':
      return classHudEvent(event, state, matchId);
    default:
      return null;
  }
}

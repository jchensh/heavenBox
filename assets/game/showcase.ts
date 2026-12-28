/**
 * “展台”调试模式（只为看画面；默认关，网址带 ?showcase=N 才开，正式玩法没有入口）。
 * 把整套美术摆到主角身边，一张截图就能看全：8 档品质的散件各一件、一个遗物、六种怪（五档普通怪 + 首领）、
 * 几个穿着不同品质装备的角色，再轮流放几种特效。
 *
 * 做法：直接改“当前这一局”的模拟状态（只在画面层、只在这个模式下），不碰 assets/sim 里的任何规则；
 * 之后每个固定步把展品“钉”回原位并回满血，所以它们会原地做待机 / 出手动作，但不会走散、不会死。
 * 开了展台的这一局不能当正常对局看。
 */
import { BOSS_TIER, CIRCLE_PHASES, MAP_RADIUS, monsterTierSlot, MONSTER_TIERS, SLOTS, TICKS_PER_SECOND } from '../sim/config.ts';
import { refreshFighterStats } from '../sim/gear.ts';
import { baseItem } from '../sim/items.ts';
import { worldTerrain } from '../sim/world-terrain.ts';
import { worldRing } from '../sim/world-zones.ts';
import type { Fighter, Gear, Item, MatchState, Monster, Obstacle, Rarity, SimEvent } from '../sim/types.ts';
import { DEFAULT_DISTANCE } from './royale-camera.ts';
import { CLASS_DISTANCE, classSpot, ClassStage } from './showcase-class.ts';
import { DRAGON_DISTANCE, DRAGON_SECONDS, dragonBeat, dragonStageName, MOTION_DISTANCE, MOTION_LANES, MOTION_SECONDS, motionBeat, motionStageName } from './showcase-motion.ts';
import {
  archCoverSpots, clearStation, COVER_ARCH_SPOT, COVER_RINGS, pickOpenField, pickPlainsView, pickRuinView, PLAINS_VIEW_DISTANCE, RUIN_VIEW_DISTANCE, RUIN_VIEW_RECIPES, ruinViewStation,
  THRONE_VIEW_DISTANCE, THRONE_VIEW_SIDES, THRONE_VIEW_STATIONS, type RingAt, type Station,
} from './showcase-spots.ts';
import { groundRing } from './terrain-mesh.ts';

/** 展台放在哪一环：离地图中心多远（占地图半径的比例）。0 = 留在出生点（外圈草地）。 */
const STAGE_RING: readonly number[] = [0, 0, (MONSTER_TIERS[1]!.ringInner + MONSTER_TIERS[1]!.ringOuter) / 2, (MONSTER_TIERS[2]!.ringInner + MONSTER_TIERS[2]!.ringOuter) / 2, 0.045];

/** 展台上四个角色穿的品质（-1 = 什么都不穿）；0 号是主角。 */
const FIGHTER_RARITY: readonly number[] = [6, 7, 4, 1, -1];
/** 角色站位：屏幕坐标（右为正、上为正，米）。 */
const FIGHTER_SPOT: readonly (readonly [number, number])[] = [[0, 0], [-4.6, -1.4], [-2.3, -1.6], [2.3, -1.6], [4.6, -1.4]];
/**
 * 六种怪的站位（下标 = 档位 - 1，同一档可以放几只）：棘妖三只、狼一只在右边；兽人、烬鳞龙裔、烬冠禁卫在左边并排站
 *（三个直立的大个子挨着，才比得出轮廓和颜色）；最后一组是首领，趴在它们的左后方（它连翼带尾有 7 × 9 米，往后放才不挡别的展品）。
 */
export const MONSTER_SPOT: readonly (readonly (readonly [number, number])[])[] = [
  [[6.4, 1.6], [7.9, 2.6], [8.6, 0.9]],
  [[3.6, 2.6]],
  [[-3.2, 1.6]],
  [[-5.4, 1.4]],
  [[-7.6, 1.2]],
  [[-10.2, 7.6]],
];
/** 散件那一排：最左边那件的屏幕位置和间距。 */
const LOOT_ROW = { x0: -4.2, z: 5.1, step: 1.9 } as const;
const BAG_SPOT: readonly [number, number] = [7.2, -1.6];
/** 放特效的空地。 */
const FX_SPOT: readonly [number, number] = [0.4, 3.2];
/** 龙眠王座是第几档；这一档里首领每隔多少秒换一代的样子、一共轮几代。 */
const BOSS_STAGE = 4;
export const BOSS_LOOK_SECONDS = 4;
export const BOSS_LOOK_GENERATIONS = 6;
/** 王座那一档：第 tick 步时首领显示成第几代。 */
export function showcaseBossGeneration(tick: number): number {
  return 1 + (Math.floor(Math.max(0, tick) / (BOSS_LOOK_SECONDS * TICKS_PER_SECOND)) % BOSS_LOOK_GENERATIONS);
}
/** 每隔多少步换一种特效。 */
const FX_PERIOD = 75;
/** 特效台是第几档，以及它多少步把全部特效放一遍。 */
const FX_STAGE = 5;
const FX_STAGE_PERIOD = 90;
/** 只站角色的几档：凋零风暴边、地图边、废墟旁、树林里（古林环带里最密的那片树丛）。 */
const EDGE_STAGE = 6;
const CLIFF_STAGE = 7;
const RUIN_STAGE = 8;
const GROVE_STAGE = 9;
/** 树后面（看“树挡住人就变半透明”）：主角、另一个角色和几只怪各站在一棵树的正北边，在镜头里全被树冠盖住。 */
export const COVER_STAGE = 10;
/** 看环境套件的三档：废墟全景、王座地标、原野。站在哪见 showcase-spots.ts。 */
export const RUIN_VIEW_STAGE = 11;
export const THRONE_VIEW_STAGE = 12;
export const PLAINS_VIEW_STAGE = 13;
/** 怪物动作：五档普通怪各一条道，跑、打、挨打、眩晕、倒地轮着演（时间表见 showcase-motion.ts）。 */
export const MOTION_STAGE = 14;
/** 古龙动作：全套动作对着主角演一遍，最后下一代从天而降（时间表也在 showcase-motion.ts）。 */
export const DRAGON_STAGE = 15;
/** 职业：技能的预警和特效、机制提示、背饰（六个站位和时间表见 showcase-class.ts）。 */
export const CLASS_STAGE = 16;
/** 这三档里角色怎么站：主角和两个角色站成一小排，当大小的参照就够了，多了挡画面。默认往右排（要看的东西在左边和北边）。 */
const KIT_VIEW_FIGHTERS: readonly (readonly [number, number])[] = [[0, 0], [2.3, -0.6], [4.6, -0.3]];
/** 怪物动作那一档在哪个环带（&spot=0～3：古林 / 原野 / 废堡 / 王座），离地图中心多远（米）。王座那一处在首领场地里，首领留在画面最上边。 */
const MOTION_RINGS: readonly number[] = [...[0, 1, 2].map((slot) => ((MONSTER_TIERS[slot]!.ringInner + MONSTER_TIERS[slot]!.ringOuter) / 2) * MAP_RADIUS), 17];
/** 空地周围多少米以内不留别的怪（刚好出画面）。 */
const MOTION_CLEAR = 28;
/** 废墟旁 / 树林里：主角站在那处障碍的碰撞圆南边多远（米）。 */
const RUIN_STAND_OFF = 5.5;
export const GROVE_STAND_OFF = 3;
/** 树后面：人站在那棵树的碰撞圆北边多远（米）。这个距离上橡树把人挡掉九成以上。 */
export const COVER_STAND_OFF = 1.2;
/** 树后面：每隔多少秒换一种画法，好在同一个机位上对比。 */
export const COVER_LOOK_SECONDS = 4;
/** 三种画法：套件自带的材质 / 淡化材质但不开洞（应该和前一种看不出差别）/ 开洞（平时游戏里的样子）。 */
export const COVER_LOOKS = ['imported', 'off', 'on'] as const;
export type CoverLook = (typeof COVER_LOOKS)[number];
export const COVER_LOOK_NAMES: Readonly<Record<CoverLook, string>> = { imported: '套件自带材质', off: '淡化材质，不开洞', on: '淡化材质，开洞' };
/** 树后面那一档：第 tick 步时是哪种画法。 */
export function showcaseCoverLook(tick: number): CoverLook {
  return COVER_LOOKS[Math.floor(Math.max(0, tick) / (COVER_LOOK_SECONDS * TICKS_PER_SECOND)) % COVER_LOOKS.length]!;
}

/**
 * 每一档的镜头距离（米）。前九档固定 26 米：它们是按 26 米摆的，要和以前的截图比得上；后来滚轮的上限放到了 48 米，跟着上限走的话展品会小得看不清。
 * 树后面那一档用平时玩的默认距离：要看的就是平时玩的时候看不看得见人。看环境套件的三档按要看的东西多大各定各的，都不超过玩家能拉到的 48 米。
 */
export function showcaseDistance(stage: number): number {
  if (stage === COVER_STAGE) return DEFAULT_DISTANCE;
  if (stage === RUIN_VIEW_STAGE) return RUIN_VIEW_DISTANCE;
  if (stage === THRONE_VIEW_STAGE) return THRONE_VIEW_DISTANCE;
  if (stage === PLAINS_VIEW_STAGE) return PLAINS_VIEW_DISTANCE;
  if (stage === MOTION_STAGE) return MOTION_DISTANCE;
  if (stage === DRAGON_STAGE) return DRAGON_DISTANCE;
  if (stage === CLASS_STAGE) return CLASS_DISTANCE;
  return 26;
}

/** 这一局的地图按哪套环带换树换石头：世界地形有自己的（边是弯的），旧地图是正圆。 */
const ringOf = (state: MatchState): RingAt => (state.map.terrain === 'world' ? worldRing : groundRing);

/** 离水和岩坎都有 room 米以上（旧地图没有这些，一律算开阔）。 */
const openGround = (state: MatchState, at: Station, room: number): boolean => state.map.terrain !== 'world' || (worldTerrain().waterDistance(at.x, at.z) > room && worldTerrain().blockedDistance(at.x, at.z) > room);

/** 树林里：数“这棵树周围多少米以内有几棵树”。 */
export const GROVE_RADIUS = 12;
/** 古林是哪个环带（terrain-mesh.ts 的 groundRing：0 = 外环苍翠古林；这个环带的树才会换成橡树，见 env-rules.ts 的 TREE_RULES）。 */
const GROVE_RING = 0;

/** 树林里那一档，主角站在这棵树南边的哪个 z。 */
export function groveStandZ(tree: Obstacle): number {
  return tree.z - (tree.r + GROVE_STAND_OFF);
}

/**
 * 树林里（showcase=9）站到哪棵树的南边：古林环带（外环）里“周围 GROVE_RADIUS 米以内古林的树最多”的那一棵（一样多时取障碍表里靠前的）。
 *  - 只在古林里挑：别的环带的树是桦树 / 霜松（或它们的占位），看不到古林套件；
 *  - 数周围的树时也只数古林里的：不然会挑中环带交界处“一半是别的树”的树丛；
 *  - 主角的站位（树的南边）也要在古林里：不然人站在原野的地面上、背后才是古林。
 * 这张地图的古林里一棵树都没有（正常地图不会）时，退回原来的做法：全图最密的那一棵。全图没有树返回 null。
 * ring = 换成别的环带来挑（“树后面”那一档看桦树、霜松时用），规则一样。
 */
export function pickGroveTree(obstacles: readonly Obstacle[], ring: number = GROVE_RING, ringAt: RingAt = groundRing): Obstacle | null {
  const trees = obstacles.filter((o) => o.kind === 'tree');
  const inGrove = trees.filter((o) => ringAt(o.x, o.z) === ring);
  const candidates = inGrove.filter((o) => ringAt(o.x, groveStandZ(o)) === ring);
  // 候选和“周围的树”用同一批：古林里有合适的树就只看古林，没有就看全图。
  const pool = candidates.length > 0 ? candidates : trees;
  const around = candidates.length > 0 ? inGrove : trees;
  let best: Obstacle | null = null;
  let bestScore = -Infinity;
  for (const o of pool) {
    let score = 0;
    for (const t of around) if (Math.hypot(t.x - o.x, t.z - o.z) < GROVE_RADIUS) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  return best;
}

/** 树后面那一档：站在这棵树北边的哪个 z。 */
export function coverStandZ(tree: Obstacle): number {
  return tree.z + tree.r + COVER_STAND_OFF;
}

/** 树后面那一档，除主角外的几个站位要离主角多近才在画面里（默认镜头距离、16:9；屏幕左右 / 往上 / 往下，米）。 */
const COVER_VIEW = { side: 14, up: 9, down: 7 } as const;

/**
 * 树后面那一档的站位：第 0 个是主角（那个环带里最密的那棵树的北边），后面是附近别的树的北边，近的在前。ring 不写 = 古林。
 * 只要那个环带里的树、在画面里、站得下人（不在别的障碍的碰撞圆里）、并且和已经选好的站位隔开 2.5 米以上的。
 */
export function coverSpots(obstacles: readonly Obstacle[], ring: number = GROVE_RING, ringAt: RingAt = groundRing): { x: number; z: number; tree: Obstacle }[] {
  const first = pickGroveTree(obstacles, ring, ringAt);
  if (first === null) return [];
  const hero = { x: first.x, z: coverStandZ(first), tree: first };
  const out = [hero];
  const near = obstacles
    .filter((o) => o.kind === 'tree' && o !== first && ringAt(o.x, o.z) === ring)
    .map((tree) => ({ x: tree.x, z: coverStandZ(tree), tree }))
    .filter((p) => Math.abs(p.x - hero.x) < COVER_VIEW.side && p.z - hero.z < COVER_VIEW.up && hero.z - p.z < COVER_VIEW.down)
    .sort((a, b) => Math.hypot(a.x - hero.x, a.z - hero.z) - Math.hypot(b.x - hero.x, b.z - hero.z));
  for (const p of near) {
    if (obstacles.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < o.r + 0.6)) continue;
    if (out.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 2.5)) continue;
    out.push(p);
  }
  return out;
}

/** 凋零风暴边那一档把圈临时收到多大（米）：圈的边落在外圈草甸上（正常对局里圈边大多在草地 / 沙地上，不在悬崖边），离下一圈 6 米。 */
const EDGE_STAGE_RADIUS = CIRCLE_PHASES[0]!.radiusFraction * MAP_RADIUS + 6;

interface Pin {
  readonly body: Fighter | Monster;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

/** 怪物动作那一档里的一条道：一只怪和它的靶子。 */
interface Lane {
  readonly monster: Monster;
  readonly target: Fighter;
  readonly x: number;
}

export class Showcase {
  /** 0 = 没开。 */
  stage = 0;
  private pins: Pin[] = [];
  /** 展台上的首领（王座那一档会让它轮流换成各代的样子）。 */
  private boss: Monster | null = null;
  private cx = 0;
  private cz = 0;
  private fxStep = 0;
  /** 怪物动作那一档：五条道，和这一轮从第几步开始（-1 = 还没开始）。 */
  private lanes: Lane[] = [];
  private roundTick = -1;
  private motionName = '';
  /** 职业那一档的台面；别的档为 null。 */
  private classes: ClassStage | null = null;
  /** 古龙动作那一档：下一代还有几秒从天而降、落在哪（交给 MonsterView.arrivalOverride）；别的档恒为 null。 */
  arrival: { readonly seconds: number; readonly x: number; readonly z: number } | null = null;

  get active(): boolean {
    return this.stage > 0;
  }

  /** 新开一局：展台作废（要再发一次命令才会重新摆）。 */
  reset(): void {
    this.stage = 0;
    this.pins = [];
    this.boss = null;
    this.lanes = [];
    this.classes = null;
  }

  /** 屏幕坐标 → 世界坐标（镜头看向 +Z：屏幕右 = 世界 -X）。 */
  private wx(sx: number): number {
    return this.cx - sx;
  }
  private wz(sz: number): number {
    return this.cz + sz;
  }

  /** 树后面那一档现在该用哪种画法；别的档位和平时一律是 'on'。 */
  coverLook(tick: number): CoverLook {
    return this.stage === COVER_STAGE ? showcaseCoverLook(tick) : 'on';
  }

  /** 一个角色不再由 AI 控制，穿上 rarity 那一档的装备（-1 = 什么都不穿）。 */
  private dress(state: MatchState, f: Fighter, rarity: number): void {
    f.isBot = false;
    f.goal = 'human';
    f.gear = SLOTS.map((slot) => (rarity < 0 ? null : baseItem(slot, rarity as Rarity, state.nextItemUid++))) as Gear;
    refreshFighterStats(f, 'ratio');
    f.hp = f.stats.maxHp;
  }

  /** 让一个角色面向镜头站好，穿上 rarity 那一档的装备。 */
  private pose(state: MatchState, f: Fighter, rarity: number, x: number, z: number, yaw: number): void {
    this.dress(state, f, rarity);
    this.pins.push({ body: f, x, z, yaw });
  }

  /** 树后面：主角、1 号角色、棘妖、狼、兽人、烬鳞龙裔依次站到几棵树的北边（树不够就少站几个）。spot = 看哪种树，最后一个看王座的断拱。 */
  private arrangeCover(state: MatchState, spot: number): void {
    const spots: readonly Station[] = spot === COVER_ARCH_SPOT ? archCoverSpots(state.map.obstacles) : coverSpots(state.map.obstacles, COVER_RINGS[spot] ?? COVER_RINGS[0], ringOf(state));
    const hero = state.fighters[0]!;
    const lead = spots[0] ?? { x: hero.x, z: hero.z };
    this.cx = lead.x;
    this.cz = lead.z;
    this.pose(state, hero, FIGHTER_RARITY[0]!, lead.x, lead.z, Math.PI);
    const second = state.fighters[1];
    if (spots[1] !== undefined && second !== undefined) this.pose(state, second, FIGHTER_RARITY[1]!, spots[1].x, spots[1].z, Math.PI);
    for (let i = 2; i < spots.length && i - 1 < BOSS_TIER; i += 1) {
      const at = spots[i]!;
      const m = state.monsters.find((each) => each.tier === i - 1 && each.alive);
      if (m === undefined) continue;
      m.homeX = at.x;
      m.homeZ = at.z;
      this.pins.push({ body: m, x: at.x, z: at.z, yaw: Math.PI });
    }
    if (spot === COVER_ARCH_SPOT) this.pinMonstersAtHome(state);
    this.pin();
  }

  /** 全图的怪都钉在自己窝里：主角站着不动，附近的怪会走过来围着打，正好挡住要看的东西（2026-12-22 第一次拍废墟，画面里挤了四只兽人）。 */
  private pinMonstersAtHome(state: MatchState): void {
    for (const m of state.monsters) if (m.alive) this.pins.push({ body: m, x: m.homeX, z: m.homeZ, yaw: m.yaw });
  }

  /** 看环境套件的三档：主角站到挑好的位置，右边再站两个角色当参照。挑不出位置（正常地图不会）就留在原地。 */
  private arrangeKitView(state: MatchState, stage: number, spot: number): void {
    const hero = state.fighters[0]!;
    const obstacles = state.map.obstacles;
    let at: Station | null;
    let side = 1;
    if (stage === RUIN_VIEW_STAGE) {
      const ruin = pickRuinView(obstacles, RUIN_VIEW_RECIPES[spot] ?? RUIN_VIEW_RECIPES[0]);
      at = ruin === null ? null : ruinViewStation(ruin);
    } else if (stage === THRONE_VIEW_STAGE) {
      at = clearStation(obstacles, THRONE_VIEW_STATIONS[spot] ?? THRONE_VIEW_STATIONS[0]!);
      side = THRONE_VIEW_SIDES[spot] ?? THRONE_VIEW_SIDES[0]!;
    } else at = pickPlainsView(obstacles, ringOf(state));
    this.pinMonstersAtHome(state);
    this.cx = at?.x ?? hero.x;
    this.cz = at?.z ?? hero.z;
    KIT_VIEW_FIGHTERS.forEach(([sx, sz], i) => {
      const f = state.fighters[i];
      if (f !== undefined) this.pose(state, f, FIGHTER_RARITY[i]!, this.wx(sx * side), this.wz(sz), Math.PI);
    });
    this.pin();
  }

  /**
   * 怪物动作：在 spot 那个环带里找块空地，五档普通怪各一条道，对面各站一个角色。
   * 空地上原来住着的怪撤掉（当成已经死透的），别处的都钉在窝里：不然它们站在道上，和要看的那几只叠在一起分不清。
   */
  private arrangeMotion(state: MatchState, spot: number): void {
    const at = pickOpenField(state.map.obstacles, MOTION_RINGS[spot] ?? MOTION_RINGS[0]!, (p) => ringOf(state)(p.x, p.z) === (spot in MOTION_RINGS ? spot : 0) && openGround(state, p, 15));
    this.cx = at.x;
    this.cz = at.z;
    this.roundTick = -1;
    // 正对镜头的那条道的靶子是主角（镜头跟着他），其余的依次用 1～4 号。
    const middle = MOTION_LANES.indexOf(0);
    let next = 1;
    MOTION_LANES.forEach((sx, i) => {
      const monster = state.monsters.find((m) => m.tier === i + 1 && m.alive), target = state.fighters[i === middle ? 0 : next];
      if (i !== middle) next += 1;
      if (monster === undefined || target === undefined) return;
      this.dress(state, target, FIGHTER_RARITY[i]!);
      this.lanes.push({ monster, target, x: this.wx(sx) });
    });
    const onStage = new Set(this.lanes.map((lane) => lane.monster));
    for (const m of state.monsters) if (!onStage.has(m) && Math.hypot(m.homeX - at.x, m.homeZ - at.z) < MOTION_CLEAR) m.alive = false;
    this.pinMonstersAtHome(state);
    this.pins = this.pins.filter((p) => !onStage.has(p.body as Monster));
    this.pin(state.tick);
    this.stepMotion(state.tick);
  }

  /** 职业：在原野上找块空地，人和怪由 ClassStage 摆；空地上原来住着的怪撤掉。 */
  private arrangeClasses(state: MatchState, spot: number): void {
    const { act, ring } = classSpot(spot);
    const at = pickOpenField(state.map.obstacles, MOTION_RINGS[ring]!, (p) => ringOf(state)(p.x, p.z) === ring && openGround(state, p, 15));
    const stage = new ClassStage(at, act, state, (f, rarity) => this.dress(state, f, rarity));
    this.classes = stage;
    for (const m of state.monsters) if (!stage.props.includes(m) && Math.hypot(m.homeX - at.x, m.homeZ - at.z) < MOTION_CLEAR) m.alive = false;
    this.pinMonstersAtHome(state);
    this.pins = this.pins.filter((p) => !stage.props.includes(p.body as Monster));
    this.pin(state.tick);
    this.stepClasses(state);
  }

  private stepClasses(state: MatchState): SimEvent[] {
    const events = this.classes?.step(state) ?? [], name = this.classes?.name ?? '';
    if (name !== this.motionName) console.info(`[showcase] 职业：${name}（第 ${state.tick} 步）`);
    this.motionName = name;
    return events;
  }

  /** 古龙动作：古龙在王座的老家，主角站在它南边；附近的怪撤掉。 */
  private arrangeDragon(state: MatchState): void {
    this.cx = 0;
    this.cz = 0;
    this.roundTick = -1;
    this.boss = state.monsters.find((m) => m.tier === BOSS_TIER) ?? null;
    this.dress(state, state.fighters[0]!, 5);
    for (const m of state.monsters) if (m !== this.boss && Math.hypot(m.homeX, m.homeZ) < 45) m.alive = false;
    this.pinMonstersAtHome(state);
    this.pins = this.pins.filter((p) => p.body !== this.boss);
    this.pin(state.tick);
    this.stepDragon(state);
  }

  private stepDragon(state: MatchState): SimEvent[] {
    const m = this.boss, f = state.fighters[0], tick = state.tick;
    if (m === null || f === undefined) return [];
    if (this.roundTick < 0 || tick - this.roundTick >= DRAGON_SECONDS * TICKS_PER_SECOND) {
      this.roundTick = tick;
      m.generation = 1;
    }
    const t = (tick - this.roundTick) / TICKS_PER_SECOND, beat = dragonBeat(t);
    const name = dragonStageName(t);
    if (name !== this.motionName) console.info(`[showcase] 古龙动作：${name}（第 ${tick} 步）`);
    this.motionName = name;
    const stamp = (at: number): number => (at < 0 ? -1 : this.roundTick + Math.round(at * TICKS_PER_SECOND));
    // 人站着不动，龙从北边过来：它的画面全在屏幕上半部，不会被下面的血球挡住。
    f.x = 0;
    f.z = -8;
    f.yaw = 0;
    f.moveSpeed = 0;
    f.hp = f.stats.maxHp;
    m.x = 0;
    m.z = f.z + beat.gap;
    m.yaw = Math.PI;
    m.moveSpeed = beat.running ? m.speed : 0;
    m.hp = m.maxHp;
    f.attackCdTicks = m.attackCdTicks = 30;
    m.targetFighterId = beat.hunting ? 0 : -1;
    m.returning = false;
    m.lastAttackTick = stamp(beat.attackAt);
    m.alive = beat.deadAt < 0;
    m.deathTick = stamp(beat.deadAt);
    m.generation = beat.back ? 2 : 1;
    this.arrival = { seconds: beat.arriveIn, x: 0, z: m.z };
    if (beat.hitAt >= 0 && stamp(beat.hitAt) === tick) {
      return [{
        type: 'attack', attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: m.id, damage: 50, x: m.x, z: m.z, skill: false,
        crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0,
      }];
    }
    return [];
  }

  /** 按时间表把五条道摆到这一步该在的样子；返回这一步该放的“挨打”。 */
  private stepMotion(tick: number): SimEvent[] {
    if (this.roundTick < 0 || tick - this.roundTick >= MOTION_SECONDS * TICKS_PER_SECOND) this.roundTick = tick;
    const t = (tick - this.roundTick) / TICKS_PER_SECOND;
    const name = motionStageName(t);
    if (name !== this.motionName) console.info(`[showcase] 怪物动作：${name}（第 ${tick} 步）`);
    this.motionName = name;
    const events: SimEvent[] = [];
    for (const { monster: m, target: f, x } of this.lanes) {
      const beat = motionBeat(m.tier, t);
      const stamp = (at: number): number => (at < 0 ? -1 : this.roundTick + Math.round(at * TICKS_PER_SECOND));
      f.x = m.x = x;
      f.z = this.cz - beat.back;
      m.z = f.z + beat.gap;
      f.yaw = beat.fleeing ? Math.PI : 0;
      m.yaw = Math.PI;
      f.moveSpeed = beat.fleeing ? m.speed : 0;
      m.moveSpeed = beat.running ? m.speed : 0;
      f.hp = f.stats.maxHp;
      m.hp = m.maxHp;
      // 规则层自己不许出手（会真的扣血）；出手的样子由 lastAttackTick 给。
      f.attackCdTicks = m.attackCdTicks = 30;
      m.lastAttackTick = stamp(beat.attackAt);
      m.stunTicks = beat.stunned ? 2 : 0;
      m.alive = beat.deadAt < 0;
      m.deathTick = stamp(beat.deadAt);
      if (beat.hitAt >= 0 && stamp(beat.hitAt) === tick) {
        events.push({
          type: 'attack', attackerKind: 'fighter', attackerId: f.id, targetKind: 'monster', targetId: m.id, damage: 50, x: m.x, z: m.z, skill: false,
          crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0,
        });
      }
    }
    return events;
  }

  /** 把展台摆出来。spot = 同一档里的第几个站位（showcase-message.ts 列着哪几档有）；没有那个站位就用第一个。 */
  arrange(state: MatchState, stage: number, spot = 0): void {
    const hero = state.fighters[0];
    if (hero === undefined) return;
    this.stage = stage;
    this.pins = [];
    this.boss = null;
    this.lanes = [];
    this.classes = null;
    this.arrival = null;
    if (stage === DRAGON_STAGE) {
      this.arrangeDragon(state);
      return;
    }
    if (stage === COVER_STAGE) {
      this.arrangeCover(state, spot);
      return;
    }
    if (stage === MOTION_STAGE) {
      this.arrangeMotion(state, spot);
      return;
    }
    if (stage === CLASS_STAGE) {
      this.arrangeClasses(state, spot);
      return;
    }
    if (stage > COVER_STAGE) {
      this.arrangeKitView(state, stage, spot);
      return;
    }
    const ring = STAGE_RING[stage] ?? 0;
    if (stage === EDGE_STAGE) {
      // 凋零风暴边：还没开始缩圈时把圈临时收小（只在展台里；开始缩以后规则层会接管半径），站在圈的最北边、圈里 4 米，亮边就在画面上半部。
      if (state.circle.phase === 0) state.circle.radius = state.circle.fromRadius = EDGE_STAGE_RADIUS;
      this.cx = state.circle.cx;
      this.cz = state.circle.cz + state.circle.radius - 4;
    } else if (stage === RUIN_STAGE) {
      // 废墟旁：在这局地图的废墟里挑离主角最近的一处，站到它南边（镜头朝北看，它就在画面上半部）。
      let best: Obstacle | null = null;
      let bestScore = -Infinity;
      for (const o of state.map.obstacles) {
        if (o.kind !== 'ruin') continue;
        const score = -Math.hypot(o.x - hero.x, o.z - hero.z);
        if (score > bestScore) {
          bestScore = score;
          best = o;
        }
      }
      this.cx = best?.x ?? hero.x;
      this.cz = (best?.z ?? hero.z) - (best === null ? 0 : best.r + RUIN_STAND_OFF);
    } else if (stage === GROVE_STAGE) {
      // 树林里：站到古林（外环）里最密的那片树丛南边，见 pickGroveTree。
      const best = pickGroveTree(state.map.obstacles, GROVE_RING, ringOf(state));
      this.cx = best?.x ?? hero.x;
      this.cz = best === null ? hero.z : groveStandZ(best);
    } else if (stage === CLIFF_STAGE) {
      // 地图边：站在地图最北边，悬崖和雾海在画面上半部。
      this.cx = 0;
      this.cz = MAP_RADIUS - 5;
    } else if (ring > 0) {
      // 那个方向上正好是水或岩坎的话，沿着圈往旁边挪到开阔的地方。
      let angle = Math.atan2(hero.x, hero.z);
      for (let k = 0; k < 40 && stage !== BOSS_STAGE; k += 1) {
        const turned = angle + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * 0.08;
        if (!openGround(state, { x: Math.sin(turned) * ring * MAP_RADIUS, z: Math.cos(turned) * ring * MAP_RADIUS }, 13)) continue;
        angle = turned;
        break;
      }
      // 龙眠王座那一档放在首领的南边，其余放在主角出生方向的那条半径上。
      this.cx = stage === BOSS_STAGE ? 0 : Math.sin(angle) * ring * MAP_RADIUS;
      this.cz = stage === BOSS_STAGE ? -ring * MAP_RADIUS : Math.cos(angle) * ring * MAP_RADIUS;
    } else {
      this.cx = hero.x;
      this.cz = hero.z;
    }

    // 角色：全部面向镜头站好（不再由 AI 控制），各穿一档装备。
    for (let i = 0; i < FIGHTER_SPOT.length; i += 1) {
      const f = state.fighters[i];
      if (f === undefined) continue;
      const rarity = FIGHTER_RARITY[i]!;
      const spot = FIGHTER_SPOT[i]!;
      this.pose(state, f, rarity, this.wx(spot[0]), this.wz(spot[1]), Math.PI + (i === 0 ? 0 : spot[0] * 0.06));
    }

    // 特效台：只站角色。
    if (stage >= FX_STAGE) {
      this.pin();
      return;
    }
    // 怪物：每档挑还活着的前几只搬过来。
    for (let tier = 1; tier <= BOSS_TIER; tier += 1) {
      const spots = MONSTER_SPOT[monsterTierSlot(tier, MONSTER_SPOT.length)]!;
      let used = 0;
      for (const m of state.monsters) {
        if (used >= spots.length) break;
        if (m.tier !== tier || !m.alive) continue;
        const spot = spots[used]!;
        used += 1;
        m.homeX = this.wx(spot[0]);
        m.homeZ = this.wz(spot[1]);
        this.pins.push({ body: m, x: m.homeX, z: m.homeZ, yaw: Math.PI - spot[0] * 0.05 });
        if (tier === BOSS_TIER) this.boss = m;
      }
    }

    // 散件：8 档品质各一件，四个部位轮着来。
    for (let rarity = 0; rarity < 8; rarity += 1) {
      const item: Item = baseItem(SLOTS[rarity % SLOTS.length]!, rarity as Rarity, state.nextItemUid++);
      state.loot.push({ id: state.loot.length, alive: true, x: this.wx(LOOT_ROW.x0 + rarity * LOOT_ROW.step), z: this.wz(LOOT_ROW.z), item });
    }
    // 主角手边再放一件（龙血剑）：看“够得着”的提示圈和 HUD 的拾取提示。
    state.loot.push({ id: state.loot.length, alive: true, x: this.wx(1.7), z: this.wz(0.5), item: baseItem(SLOTS[0], 5, state.nextItemUid++) });
    // 遗物：里面三件（紫、金、彩）。
    const bagItems: Item[] = [3, 4, 7].map((rarity, i) => baseItem(SLOTS[i]!, rarity as Rarity, state.nextItemUid++));
    state.bags.push({ id: state.bags.length, alive: true, x: this.wx(BAG_SPOT[0]), z: this.wz(BAG_SPOT[1]), ownerId: 7, ownerName: '展台', items: bagItems });
    this.pin();
  }

  /**
   * 每个固定步（模拟走完之后）调一次：把展品钉回原位、回满血。
   * 王座那一档（showcase=4）还让首领每 BOSS_LOOK_SECONDS 秒换一代的样子（第 1 代 → 第 BOSS_LOOK_GENERATIONS 代循环），
   * 隔几秒截一张图就能把各代的大小和“烧得多红”看全。只改 generation 这一个数（画面层按它换外观），血和攻击不动。
   */
  pin(tick = 0): void {
    if (this.stage === BOSS_STAGE && this.boss !== null) this.boss.generation = showcaseBossGeneration(tick);
    for (const p of this.pins) {
      const b = p.body;
      b.x = p.x;
      b.z = p.z;
      b.yaw = p.yaw;
      b.moveSpeed = 0;
      // 展品不出手（不然几下就把旁边的展品打死了）；出手的样子靠 fxEvents 里的假事件看。
      b.attackCdTicks = 30;
      if (!b.alive) continue;
      b.hp = 'maxHp' in b ? b.maxHp : b.stats.maxHp;
      b.stunTicks = 0;
    }
  }

  /**
   * 轮流放几种特效（只交给特效层，不进 HUD）。返回这一步要放的事件；大多数步是空的。
   * 这些事件是“假的”：只借用事件的形状让特效层画出来，模拟状态不变。
   */
  fxEvents(state: MatchState): SimEvent[] {
    // 树后面和看环境套件的几档不放特效：要看的是景。
    if (this.stage === MOTION_STAGE) return this.stepMotion(state.tick);
    if (this.stage === DRAGON_STAGE) return this.stepDragon(state);
    if (this.stage === CLASS_STAGE) return this.stepClasses(state);
    if (this.stage === 0 || this.stage >= COVER_STAGE) return [];
    if (this.stage === FX_STAGE) return state.tick % FX_STAGE_PERIOD === 0 ? this.allFx(state) : [];
    if (state.tick % FX_PERIOD !== 0) return [];
    const hero = state.fighters[0];
    if (hero === undefined) return [];
    const x = this.wx(FX_SPOT[0]);
    const z = this.wz(FX_SPOT[1]);
    const stats = { ...hero.stats };
    const plain = { crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0 };
    const hit = (attackerId: number, flags: Partial<typeof plain>): SimEvent => ({
      type: 'attack', attackerKind: 'fighter', attackerId, targetKind: 'monster', targetId: 0, damage: 50, x, z, skill: false, ...plain, ...flags,
    });
    const step = this.fxStep;
    this.fxStep += 1;
    switch (step % 8) {
      case 0: return [hit(0, {})];
      case 1: return [hit(1, { crit: true })];
      case 2: return [{ type: 'realm-up', fighterId: 0, level: 3, major: true, powerBefore: hero.power, powerAfter: hero.power, statsBefore: stats, statsAfter: stats, x: hero.x, z: hero.z }];
      case 3: return [{ type: 'monster-death', monsterId: step, tier: 1 + ((step >> 3) % BOSS_TIER), killerFighterId: 0, x, z }];
      case 4: return [{ type: 'whirlwind', fighterId: 0, x: hero.x, z: hero.z }];
      case 5: return [hit(2, { lifesteal: 20, stun: true }), hit(0, { dodged: true })];
      case 6: return [{ type: 'realm-up', fighterId: 2, level: 1, major: false, powerBefore: 0, powerAfter: 0, statsBefore: stats, statsAfter: stats, x: 0, z: 0 }];
      default: return [{ type: 'dash', fighterId: 3, x: this.wx(FIGHTER_SPOT[3]![0]), z: this.wz(FIGHTER_SPOT[3]![1]) }, hit(0, { counter: true, combo: true })];
    }
  }

  /** 特效台：所有特效同一步一起放（各放在不同的位置），截一张图就能看全。 */
  private allFx(state: MatchState): SimEvent[] {
    const hero = state.fighters[0]!;
    const stats = { ...hero.stats };
    const plain = { crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0 };
    const at = (sx: number, sz: number) => ({ x: this.wx(sx), z: this.wz(sz) });
    const hit = (attackerId: number, sx: number, sz: number, flags: Partial<typeof plain>, skill = false): SimEvent => ({
      type: 'attack', attackerKind: 'fighter', attackerId, targetKind: 'monster', targetId: 0, damage: 50, ...at(sx, sz), skill, ...plain, ...flags,
    });
    const spot = (i: number) => at(FIGHTER_SPOT[i]![0], FIGHTER_SPOT[i]![1]);
    const item = state.fighters[3]?.gear[0] ?? hero.gear[0]!;
    this.fxStep += 1;
    return [
      hit(1, -6.2, 0.6, {}),
      hit(2, -2.8, 1.2, { crit: true }),
      hit(0, 0, 2.6, { combo: true }),
      hit(3, 3.4, 1.0, { counter: true, lifesteal: 20 }),
      hit(4, 6.2, 0.6, { dodged: true }),
      hit(0, 8.6, 3.4, { stun: true }, true),
      { type: 'monster-death', monsterId: 1, tier: 1, killerFighterId: 0, ...at(-8.5, 4.2) },
      { type: 'monster-death', monsterId: 2, tier: 2, killerFighterId: 0, ...at(-5, 4.6) },
      { type: 'monster-death', monsterId: 3, tier: 3, killerFighterId: 0, ...at(4.5, 4.6) },
      { type: 'monster-death', monsterId: 4, tier: 4, killerFighterId: 0, ...at(7.4, 5.2) },
      { type: 'monster-death', monsterId: 5, tier: 5, killerFighterId: 0, ...at(-1.6, 5.4) },
      { type: 'monster-death', monsterId: 6, tier: BOSS_TIER, killerFighterId: 0, ...at(1.6, 6.6) },
      { type: 'whirlwind', fighterId: 0, x: hero.x, z: hero.z },
      { type: 'realm-up', fighterId: 1, level: 3, major: true, powerBefore: 0, powerAfter: 0, statsBefore: stats, statsAfter: stats, ...spot(1) },
      { type: 'realm-up', fighterId: 2, level: 1, major: false, powerBefore: 0, powerAfter: 0, statsBefore: stats, statsAfter: stats, ...spot(2) },
      { type: 'loot-replace', fighterId: 3, sourceKind: 'loot', sourceId: 0, item, replaced: null, expGained: 0, powerBefore: 0, powerAfter: 1, statsBefore: stats, statsAfter: stats },
      { type: 'dash', fighterId: 4, ...spot(4) },
      { type: 'fighter-death', fighterId: 7, killerKind: 'circle', killerId: -1, killerName: '', rank: 8, ...at(8.2, -1.2), bagId: -1 },
    ];
  }
}

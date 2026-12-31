/**
 * “树挡住人就变半透明”的每帧调度：这一帧要保护谁 → 分名额、推进淡入淡出 → 写进材质。根插件每帧在镜头位置算好之后调一次。
 *
 * 要保护谁，按重要程度排：
 *  1. 镜头跟着的那个人（平时是主角，死后观战是别人）——永远占 0 号名额，被树挡住几成洞就开几成（没挡住不开）；
 *  2. 他正在打的目标；3. 正看着的（按 F 会先处理的）掉落物；4. 画面里的其他角色；5. 镜头附近的怪。
 *  后四类只有真的被树挡住（fade-occluders.ts）才占名额，同一类里近的优先。
 * 头顶的名字和血条本来就画在树的上面，所以让树后面的敌人露出来并没有多泄露什么。
 *
 * 全程用这一帧镜头的真实位置算（镜头距离滚轮可调，21～48 米），不假设固定的距离。
 */
import { MONSTER_TIERS, monsterTierSlot } from '../sim/config.ts';
import type { MatchState } from '../sim/types.ts';
import { FIGHTER_FADE_RADIUS, FIGHTER_HEIGHT, fadeRadius, PRIMARY_RADIUS, type FadePoint } from './fade-cut.ts';
import { coverDepth, coverShare, isCovered, type FadeOccluders } from './fade-occluders.ts';
import { FadeTargets, type FadeBody, type FadeSlot } from './fade-targets.ts';
import type { Projector } from './screen-projection.ts';
import { selfId } from './self-id.ts';

/** 怪物离镜头跟着的人多远以内才管（米）：再远的一时打不到，不值得占名额。 */
export const FADE_MONSTER_RANGE = 18;
/** 已经占着名额的，排先后时当它近这么多米：两只怪离得差不多时不会每帧互相抢。 */
const HELD_BIAS = 2;
/** 掉落物的“身高”和洞的半径（米）：东西本身只有半米，光柱不用管（它比树冠亮得多，本来就透得出来）。 */
const LOOT_HEIGHT = 0.9;
const LOOT_RADIUS = 1.1;
/** 画面外再放宽这么多（占画面的比例）：半个身子还在画面里的也算。 */
const SCREEN_MARGIN = 0.03;

export type FadeKind = 'fighter' | 'monster' | 'loot' | 'bag';
const KINDS: readonly FadeKind[] = ['fighter', 'monster', 'loot', 'bag'];
const KEY_BASE = 0x100000;
/** 认人用的号：种类 + 编号。 */
export function bodyKey(kind: FadeKind, id: number): number {
  return KINDS.indexOf(kind) * KEY_BASE + id;
}

/** 五档普通怪加首领的身体半径（规则层的碰撞半径）→ 洞的半径。 */
const monsterRadius = (tier: number, height: number): number => fadeRadius(height, MONSTER_TIERS[monsterTierSlot(tier, MONSTER_TIERS.length)]!.radius);

/** 画面上的位置（actor-view.ts / monster-view.ts 每帧更新的那一份，已经插值过）。 */
interface Placed {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
export interface FadeFrame {
  readonly state: MatchState;
  readonly fighters: readonly Placed[];
  readonly monsters: readonly (Placed & { readonly drawn: boolean; readonly model: { readonly height: number } })[];
  /** 镜头跟着的玩家 id。 */
  readonly targetId: number;
  /** 正看着的掉落物 / 遗物（没有 = null）。 */
  readonly loot: (Placed & { readonly kind: 'loot' | 'bag'; readonly id: number }) | null;
  /** 这一帧镜头的位置和投影。 */
  readonly eye: readonly [number, number, number];
  readonly project: Projector;
  /** 过了多少秒（真实时间）。 */
  readonly dt: number;
  /** 镜头这一帧是跳过去的。 */
  readonly snap: boolean;
}
/** 树那一头（env-props.ts）里用到的两样。 */
export interface FadeTrees {
  readonly fadeOccluders: FadeOccluders;
  writeFade(points: readonly FadePoint[]): void;
}

type Candidate = { -readonly [K in keyof FadeBody]: FadeBody[K] } & { rank: number };
const NONE: readonly FadePoint[] = [];

export class TreeFade {
  private readonly targets = new FadeTargets();
  /** 候选人的格子，反复用。 */
  private readonly pool: Candidate[] = [];
  private count = 0;
  private readonly scratch: Candidate = { key: 0, x: 0, y: 0, z: 0, height: 0, radius: 0, rank: 0 };
  private readonly primary: Candidate = { key: 0, x: 0, y: 0, z: 0, height: FIGHTER_HEIGHT, radius: PRIMARY_RADIUS, rank: 0 };
  private frame: FadeFrame | null = null;
  /** false = 一个洞都不开（只给展台对比画面用）。 */
  enabled = true;
  /** 上一帧有几个被挡住、想要名额的（不含 0 号；调试和测试看名额够不够）。 */
  lastWanted = 0;

  constructor(private readonly trees: FadeTrees) {}

  /** 8 个名额现在的样子（测试 / 调试用）。 */
  get slots(): readonly FadeSlot[] {
    return this.targets.slots;
  }

  /** 新的一局：全部清空。 */
  reset(): void {
    this.targets.reset();
    this.lastWanted = 0;
  }

  update(frame: FadeFrame): void {
    const trees = this.trees.fadeOccluders;
    this.count = 0;
    // 一棵会淡化的树都没有（套件没到货，或者淡化材质加载失败）：什么都不用算。
    if (trees.count === 0) {
      this.reset();
      return;
    }
    this.frame = frame;
    const { state, fighters, monsters, targetId, loot } = frame;
    const self = fighters[targetId] ?? fighters[selfId()]!;
    const lead = state.fighters[targetId];
    this.fill(this.primary, bodyKey('fighter', targetId), self, FIGHTER_HEIGHT, PRIMARY_RADIUS);
    this.primary.goal = coverShare(coverDepth(trees, self.x, self.y, self.z, FIGHTER_HEIGHT, frame.eye));

    const aim = lead === undefined || !lead.alive || lead.targetKind === 'none' ? -1 : bodyKey(lead.targetKind, lead.targetId);
    if (loot !== null) this.offer(trees, bodyKey(loot.kind, loot.id), loot, LOOT_HEIGHT, LOOT_RADIUS, 1, self);
    for (const f of state.fighters) {
      const at = fighters[f.id];
      if (!f.alive || f.id === targetId || at === undefined) continue;
      const key = bodyKey('fighter', f.id);
      this.offer(trees, key, at, FIGHTER_HEIGHT, FIGHTER_FADE_RADIUS, key === aim ? 0 : 2, self);
    }
    for (const m of state.monsters) {
      const at = monsters[m.id];
      if (at === undefined || !at.drawn || !m.alive) continue;
      const dx = at.x - self.x, dz = at.z - self.z;
      if (dx * dx + dz * dz > FADE_MONSTER_RANGE * FADE_MONSTER_RANGE) continue;
      const key = bodyKey('monster', m.id);
      this.offer(trees, key, at, at.model.height, monsterRadius(m.tier, at.model.height), key === aim ? 0 : 3, self);
    }
    // 候选最多二十来个，插入排序就够，也不产生垃圾。
    for (let i = 1; i < this.count; i += 1) {
      const row = this.pool[i]!;
      let j = i - 1;
      for (; j >= 0 && this.pool[j]!.rank > row.rank; j -= 1) this.pool[j + 1] = this.pool[j]!;
      this.pool[j + 1] = row;
    }
    this.lastWanted = this.count;
    this.targets.update(frame.dt, frame.snap, this.primary, this.pool, this.count, this.locate);
    this.trees.writeFade(this.enabled ? this.targets.slots : NONE);
    this.frame = null;
  }

  private fill(out: Candidate, key: number, at: Placed, height: number, radius: number): void {
    out.key = key;
    out.x = at.x;
    out.y = at.y;
    out.z = at.z;
    out.height = height;
    out.radius = radius;
  }

  /** 在画面里、又真的被树挡住的，记成一个候选。order = 第几类（小的优先），同类里近的优先。 */
  private offer(trees: FadeOccluders, key: number, at: Placed, height: number, radius: number, order: number, self: Placed): void {
    const { project, eye } = this.frame!;
    const on = project(at.x, at.y + height / 2, at.z);
    if (!on.front || on.sx < -SCREEN_MARGIN || on.sx > 1 + SCREEN_MARGIN || on.sy < -SCREEN_MARGIN || on.sy > 1 + SCREEN_MARGIN) return;
    if (!isCovered(trees, at.x, at.y, at.z, height, eye)) return;
    let row = this.pool[this.count];
    if (row === undefined) {
      row = { key: 0, x: 0, y: 0, z: 0, height: 0, radius: 0, rank: 0 };
      this.pool.push(row);
    }
    this.count += 1;
    this.fill(row, key, at, height, radius);
    row.rank = order * 1000 + Math.hypot(at.x - self.x, at.z - self.z) - (this.targets.seatOf(key) > 0 ? HELD_BIAS : 0);
  }

  /** 正在淡出的那一位现在在哪。散件不会动，查不到也没关系（洞停在原地淡完）。 */
  private readonly locate = (key: number): FadeBody | null => {
    const frame = this.frame!, id = key % KEY_BASE;
    const kind = KINDS[Math.floor(key / KEY_BASE)];
    if (kind === 'fighter') {
      const at = frame.fighters[id];
      if (at === undefined) return null;
      this.fill(this.scratch, key, at, FIGHTER_HEIGHT, FIGHTER_FADE_RADIUS);
      return this.scratch;
    }
    if (kind === 'monster') {
      const at = frame.monsters[id], m = frame.state.monsters[id];
      if (at === undefined || m === undefined || !at.drawn) return null;
      this.fill(this.scratch, key, at, at.model.height, monsterRadius(m.tier, at.model.height));
      return this.scratch;
    }
    return null;
  };
}

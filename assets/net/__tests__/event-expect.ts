/**
 * 事件该发给谁、发哪些字段——【期望表】（不是测试本身；net-events.test.ts 和 net-noninterference.test.ts 共用）。
 *
 * 故意不引入 net-mask.ts，也不用 net-view.ts 的 eventViewerOf：这是另写的一份“应该是什么样”，拿来对 filterEvents 的结果。
 * 以前的测试是照着过滤规则再抄一遍来决定“改哪些”，规则本身错了（首领的出手发给了全图、挨打的人拿到了对方的吸血量）就查不出来。
 *
 * 一个人和一条事件的关系有五种：
 *   all   全场都发的（首领出现 / 倒下、缩圈、决战、结束）
 *   own   他是当事人（出手的、放技能的、打死怪的、倒下的、开窗口的……）
 *   hit   他是挨打的那一个（只有出手事件有）
 *   near  和他无关，但事件里有一方真的在他的视野半径里
 *   far   和他无关，事件里的人和怪都不在他的视野里
 * 每种事件对每种关系写明：不发（null），或者发、其中哪几个字段不是原样（没列的字段原样）。
 *
 * 规则层给某种事件加了字段：keys 那一行会和真实对局对不上（net-events.test.ts 变红），回来决定新字段给谁。
 * 规则层加了新的事件种类：RULES 少一个键，编译不过。
 */
import { BOSS_TIER } from '../../sim/config.ts';
import { baseItem } from '../../sim/items.ts';
import type { Item, MatchState, SimEvent } from '../../sim/types.ts';
import { type Eye, type ViewerTiers, NEAR } from '../net-view.ts';

export type Relation = 'all' | 'own' | 'hit' | 'near' | 'far';

/**
 * 一个字段不是原样给的时候，给的是什么：
 *   zero 固定 0 · minus-one 固定 -1 · null 固定 null · as-loot 固定 'loot' · neutral-stats 固定的中性属性（最大生命 100、其余 0）
 *   flag 大于 0 给 1、否则 0 · tenth 四舍五入到 0.1 · look 同部位同品质的标准件 · stronger 战力涨了给 1、没涨给 0
 */
export type Give = 'zero' | 'minus-one' | 'null' | 'as-loot' | 'neutral-stats' | 'flag' | 'tenth' | 'look' | 'stronger';
type Shown = Readonly<Record<string, Give>> | null;
type Raw = Record<string, unknown>;

export interface EventRule {
  /** 这种事件的全部字段（不含 type；对象和数组展开到叶子，数组写成 []）。 */
  readonly keys: readonly string[];
  /** 决定“发给谁”的字段。 */
  readonly who: readonly string[];
  /** 这几个字段里装的是角色编号（who 的子集；随事件内容变的用函数）。 */
  readonly fighterKeys?: (e: Raw) => readonly string[];
  readonly all?: (e: Raw) => boolean;
  /** 当事人是几号角色；没有是 -1。 */
  readonly owner?: (e: Raw) => number;
  /** 挨打的是几号角色；不是角色是 -1。 */
  readonly struck?: (e: Raw) => number;
  /** 事件里出现的、“看得见就算近”的角色和怪。 */
  readonly fighters?: (e: Raw) => readonly number[];
  readonly monsters?: (e: Raw) => readonly number[];
  readonly own: Shown;
  readonly hit?: Shown;
  readonly near: Shown;
  readonly far: Shown;
}

export const ITEM_SHAPE = ['uid', 'slot', 'rarity', 'main.maxHp', 'main.atk', 'main.def', 'main.speed', 'affixes[].kind', 'affixes[].value', 'score'] as const;
const STATS = ['maxHp', 'atk', 'def', 'speed', 'crit', 'combo', 'dodge', 'stun', 'lifesteal', 'counter'] as const;
const nest = (key: string, inner: readonly string[]): string[] => inner.map((k) => `${key}.${k}`);
const FULL: Shown = {};
const NONE: Shown = null;
const num = (e: Raw, key: string): number => e[key] as number;
const byFighter = { who: ['fighterId'], fighterKeys: () => ['fighterId'], owner: (e: Raw) => num(e, 'fighterId'), fighters: (e: Raw) => [num(e, 'fighterId')] } as const;
/** 看得见那个人就发、原样。 */
const SEEN_ACTION = { ...byFighter, own: FULL, near: FULL, far: NONE } as const;
/** 只给当事人。 */
const PRIVATE = { ...byFighter, own: FULL, near: NONE, far: NONE } as const;
const EVERYONE = { who: [], all: () => true, own: FULL, near: FULL, far: FULL } as const;
const NOBODY = { who: [], own: NONE, near: NONE, far: NONE } as const;

export const RULES: Readonly<Record<SimEvent['type'], EventRule>> = {
  // 出手。自己打出去的：原样。自己挨的：伤害照给（自己的血本来就看得见），对方吸了多少只留“有没有”（吸血量 ÷ 伤害 = 对方的吸血属性）。
  // 别人之间的：只有动作，不带伤害。两边都不在视野里（包括“首领在打远处的某个人”）：不发。
  attack: {
    keys: ['attackerKind', 'attackerId', 'targetKind', 'targetId', 'damage', 'x', 'z', 'skill', 'crit', 'dodged', 'combo', 'counter', 'stun', 'lifesteal'],
    who: ['attackerKind', 'attackerId', 'targetKind', 'targetId'],
    fighterKeys: (e) => [...(e.attackerKind === 'fighter' ? ['attackerId'] : []), ...(e.targetKind === 'fighter' ? ['targetId'] : [])],
    owner: (e) => (e.attackerKind === 'fighter' ? num(e, 'attackerId') : -1),
    struck: (e) => (e.targetKind === 'fighter' ? num(e, 'targetId') : -1),
    fighters: (e) => [...(e.attackerKind === 'fighter' ? [num(e, 'attackerId')] : []), ...(e.targetKind === 'fighter' ? [num(e, 'targetId')] : [])],
    monsters: (e) => [...(e.attackerKind === 'monster' ? [num(e, 'attackerId')] : []), ...(e.targetKind === 'monster' ? [num(e, 'targetId')] : [])],
    own: FULL, hit: { lifesteal: 'flag' }, near: { damage: 'zero', lifesteal: 'flag' }, far: NONE,
  },
  whirlwind: { keys: ['fighterId', 'x', 'z'], ...SEEN_ACTION },
  dash: { keys: ['fighterId', 'x', 'z'], ...SEEN_ACTION },
  'cast-start': { keys: ['fighterId', 'skill', 'ult', 'x', 'z', 'dirX', 'dirZ', 'seconds'], ...SEEN_ACTION },
  'cast-release': { keys: ['fighterId', 'skill', 'ult', 'x', 'z', 'dirX', 'dirZ'], ...SEEN_ACTION },
  'class-proc': { keys: ['fighterId', 'proc', 'x', 'z'], ...SEEN_ACTION },
  'cast-cancel': { keys: ['fighterId', 'skill', 'ult'], ...PRIVATE },
  'ult-ready': { keys: ['fighterId'], ...PRIVATE },
  'style-tier': { keys: ['fighterId', 'from', 'to'], ...PRIVATE },
  'loot-open': { keys: ['fighterId', 'sourceKind', 'sourceId', 'itemUid', 'first'], ...PRIVATE },
  'loot-dismantle': { keys: ['fighterId', 'sourceKind', 'sourceId', ...nest('item', ITEM_SHAPE), 'exp', 'auto'], ...PRIVATE },
  'loot-taken-by-other': { keys: ['fighterId', 'byFighterId', ...nest('item', ITEM_SHAPE)], ...PRIVATE },
  'loot-close': { keys: ['fighterId', 'reason'], ...PRIVATE },
  // 怪倒下：看得见那只怪的、亲手打死它的才发；首领倒下全场都发。
  'monster-death': {
    keys: ['monsterId', 'tier', 'killerFighterId', 'x', 'z'],
    who: ['monsterId', 'tier', 'killerFighterId'],
    fighterKeys: () => ['killerFighterId'],
    all: (e) => num(e, 'tier') >= BOSS_TIER,
    owner: (e) => num(e, 'killerFighterId'),
    monsters: (e) => [num(e, 'monsterId')],
    own: FULL, near: FULL, far: NONE,
  },
  // 角色倒下：全场都知道是谁、被谁、第几名。看不见他的人：位置只有远处本来就公开的精度（0.1 米），不带遗物编号。
  'fighter-death': {
    keys: ['fighterId', 'killerKind', 'killerId', 'killerName', 'rank', 'x', 'z', 'bagId'],
    ...byFighter,
    own: FULL, near: FULL, far: { x: 'tenth', z: 'tenth', bagId: 'minus-one' },
  },
  // 掉落提示：只给打死怪的人，只带部位和品质。
  'loot-drop': {
    keys: ['lootId', ...nest('item', ITEM_SHAPE), 'x', 'z', 'killerFighterId'],
    who: ['killerFighterId'], fighterKeys: () => ['killerFighterId'], owner: (e) => num(e, 'killerFighterId'),
    own: { item: 'look' }, near: NONE, far: NONE,
  },
  // 换装备：自己的原样；看得见的别人只剩“换上了什么品质的哪个部位、变强了没有”。
  'loot-replace': {
    keys: ['fighterId', 'sourceKind', 'sourceId', ...nest('item', ITEM_SHAPE), ...nest('replaced', ITEM_SHAPE), 'expGained', 'powerBefore', 'powerAfter', ...nest('statsBefore', STATS), ...nest('statsAfter', STATS)],
    ...byFighter,
    own: FULL,
    near: { sourceKind: 'as-loot', sourceId: 'minus-one', item: 'look', replaced: 'null', expGained: 'zero', powerBefore: 'zero', powerAfter: 'stronger', statsBefore: 'neutral-stats', statsAfter: 'neutral-stats' },
    far: NONE,
  },
  // 升阶位：自己的原样；看得见的别人只知道升到了第几层（头顶本来就写着）。
  'realm-up': {
    keys: ['fighterId', 'level', 'major', 'powerBefore', 'powerAfter', ...nest('statsBefore', STATS), ...nest('statsAfter', STATS), 'x', 'z'],
    ...byFighter,
    own: FULL, near: { powerBefore: 'zero', powerAfter: 'zero', statsBefore: 'neutral-stats', statsAfter: 'neutral-stats' }, far: NONE,
  },
  'boss-spawn': { keys: ['monsterId', 'generation', 'x', 'z', 'maxHp', 'atk'], ...EVERYONE },
  'circle-shrink-start': { keys: ['phase', 'toRadius'], ...EVERYONE },
  'circle-shrink-end': { keys: ['phase', 'radius'], ...EVERYONE },
  showdown: { keys: ['stage', 'fighterIds[]', 'radius', 'toRadius', 'seconds'], ...EVERYONE },
  'match-end': { keys: ['winnerId'], ...EVERYONE },
  // 从不发。
  'bag-drop': { keys: ['bagId', 'ownerId', 'itemCount', 'bestRarity', 'x', 'z'], ...NOBODY },
  'exp-gain': { keys: ['fighterId', 'amount', 'source', 'exp', 'realmLevel'], ...NOBODY },
};

/** 一份数据展开到叶子的字段名（数组写成 []；不含顶层的 type）。 */
export function shapeOf(value: unknown, prefix = '', out: Set<string> = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) {
      if (v === null) continue;
      if (typeof v === 'object') shapeOf(v, `${prefix}[]`, out);
      else out.add(`${prefix}[]`);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (prefix === '' && key === 'type') continue;
      shapeOf(v, prefix === '' ? key : `${prefix}.${key}`, out);
    }
  } else if (value !== null && value !== undefined && prefix !== '') out.add(prefix);
  return out;
}

/** 他看得见谁：true / false；null = 正好卡在进出视野的缓冲带里，说不准（这种事件跳过不查）。 */
export interface Sight {
  readonly seat: number;
  fighter(id: number): boolean | null;
  monster(id: number): boolean | null;
}

/**
 * “他看得见谁”——另写的一份：角色和普通怪照档位表（那是按距离定档的结果，net-mask.test.ts 对过）；
 * 首领的档位恒为近、不能用，所以按它离“镜头跟着的人”有多远直接算，卡在进出缓冲带里的说不准。
 */
export function sightOf(state: MatchState, tiers: ViewerTiers, seat: number, eye: Eye): Sight {
  return {
    seat,
    fighter: (id) => id === seat || tiers.fighters[id]! >= NEAR,
    monster: (id) => {
      const m = state.monsters[id]!;
      if (m.tier !== BOSS_TIER) return tiers.monsters[id]! >= NEAR;
      const centre = state.fighters[tiers.focus]!;
      const d = Math.hypot(m.x - centre.x, m.z - centre.z);
      return d <= eye.enter ? true : d > eye.leave ? false : null;
    },
  };
}

export function relationOf(event: SimEvent, sight: Sight): Relation | 'unsure' {
  const rule = RULES[event.type];
  const e = event as unknown as Raw;
  if (rule.all?.(e) === true) return 'all';
  if (rule.owner?.(e) === sight.seat) return 'own';
  if (rule.struck?.(e) === sight.seat) return 'hit';
  let unsure = false;
  for (const id of rule.fighters?.(e) ?? []) {
    const seen = sight.fighter(id);
    if (seen === true) return 'near';
    if (seen === null) unsure = true;
  }
  for (const id of rule.monsters?.(e) ?? []) {
    const seen = sight.monster(id);
    if (seen === true) return 'near';
    if (seen === null) unsure = true;
  }
  return unsure ? 'unsure' : 'far';
}

function shownFor(event: SimEvent, relation: Relation): Shown {
  const rule = RULES[event.type];
  return relation === 'all' ? FULL : relation === 'hit' ? rule.hit ?? NONE : rule[relation];
}

const NEUTRAL_STATS = { maxHp: 100, atk: 0, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 };

/** 这条事件在这种关系下，他应该收到的样子；不该收到是 null。 */
export function expectedEvent(event: SimEvent, relation: Relation): SimEvent | null {
  const shown = shownFor(event, relation);
  if (shown === null) return null;
  const e = event as unknown as Raw;
  const out = JSON.parse(JSON.stringify(event)) as Raw;
  for (const [key, give] of Object.entries(shown)) {
    const v = e[key];
    switch (give) {
      case 'zero': out[key] = 0; break;
      case 'minus-one': out[key] = -1; break;
      case 'null': out[key] = null; break;
      case 'as-loot': out[key] = 'loot'; break;
      case 'neutral-stats': out[key] = { ...NEUTRAL_STATS }; break;
      case 'flag': out[key] = (v as number) > 0 ? 1 : 0; break;
      case 'tenth': out[key] = Math.round((v as number) * 10) / 10 + 0; break;
      case 'look': out[key] = baseItem((v as Item).slot, (v as Item).rarity, 0); break;
      case 'stronger': out[key] = num(e, 'powerAfter') > num(e, 'powerBefore') ? 1 : 0; break;
    }
  }
  return out as unknown as SimEvent;
}

// ───────────────────────── 把“他不该知道的”改掉 ─────────────────────────

/** 随便改成“同样形状的另一个值”。 */
export function bump(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value + 13 : 13;
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'string') return `${value}~`;
  if (value === null || value === undefined) return { hidden: 1 };
  if (Array.isArray(value)) return value.length === 0 ? [13] : value.map(bump);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = bump(v);
  return out;
}

/** 换一件“同部位、同品质、别的全不一样”的装备。 */
export function reroll(item: Item): Item {
  return {
    uid: item.uid + 100000, slot: item.slot, rarity: item.rarity,
    main: { maxHp: item.main.maxHp + 31, atk: item.main.atk + 7, def: item.main.def + 5, speed: item.main.speed + 0.11 },
    affixes: [...item.affixes.map((a) => ({ kind: a.kind, value: a.value + 0.011 })), { kind: 'counter' as const, value: 0.123 }].slice(0, 4),
    score: item.score + 99,
  };
}

/** 在四舍五入到 0.1 的结果不变的前提下挪一点；挪不了返回原值。 */
export function withinTenth(v: number): number {
  const r = Math.round(v * 10) / 10;
  let next = r + (v - r) * 0.5;
  if (next === v) next = r + 0.02;
  return Math.round(next * 10) / 10 === r ? next : v;
}

/**
 * 把这条事件里 sight 这个人【不该知道】的内容改掉（原地改），返回改了没有。
 *  - 他不该收到的事件：除了“决定发给谁”的字段，全部改掉；再把当事人换成另一个同样和他无关、同样不在他视野里的人。
 *  - 他该收到的事件：只改那些“不是原样给”的字段，而且保持他能看到的粗略版不变。
 *  - 说不准的（卡在视野缓冲带上）和全场都发的：不动。
 */
export function disturb(event: SimEvent, sight: Sight, fighterCount: number): boolean {
  const relation = relationOf(event, sight);
  if (relation === 'unsure' || relation === 'all') return false;
  const rule = RULES[event.type];
  const e = event as unknown as Raw;
  const shown = shownFor(event, relation);
  let changed = false;
  if (shown === null) {
    for (const key of Object.keys(e)) {
      if (key === 'type' || rule.who.includes(key)) continue;
      e[key] = bump(e[key]);
      changed = true;
    }
    for (const key of rule.fighterKeys?.(e) ?? []) {
      for (let id = 0; id < fighterCount; id++) {
        if (id === e[key]) continue;
        const trial = { ...e, [key]: id } as unknown as SimEvent;
        const then = relationOf(trial, sight);
        if (then === 'unsure' || then === 'all' || shownFor(trial, then) !== null) continue;
        e[key] = id;
        changed = true;
        break;
      }
    }
    return changed;
  }
  const gives = Object.values(shown);
  for (const [key, give] of Object.entries(shown)) {
    const v = e[key];
    switch (give) {
      case 'zero':
        // 换装备的两个战力要一起挪（下面 stronger 那一格管），不然“变强了没有”会跟着变。
        if (key === 'powerBefore' && gives.includes('stronger')) break;
        e[key] = bump(v);
        changed = true;
        break;
      case 'minus-one':
      case 'neutral-stats':
        e[key] = bump(v);
        changed = true;
        break;
      case 'null':
        e[key] = v === null ? reroll(e.item as Item) : null;
        changed = true;
        break;
      case 'as-loot':
        e[key] = v === 'loot' ? 'bag' : 'loot';
        changed = true;
        break;
      case 'flag':
        if ((v as number) > 0) {
          e[key] = (v as number) + 3;
          changed = true;
        }
        break;
      case 'tenth': {
        const next = withinTenth(v as number);
        if (next !== v) {
          e[key] = next;
          changed = true;
        }
        break;
      }
      case 'look':
        e[key] = reroll(v as Item);
        changed = true;
        break;
      case 'stronger':
        e.powerBefore = num(e, 'powerBefore') + 100;
        e.powerAfter = num(e, 'powerAfter') + 100;
        changed = true;
        break;
    }
  }
  return changed;
}

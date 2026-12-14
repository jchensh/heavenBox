/**
 * “变强了”横幅的数据（纯逻辑）：屏幕中间偏上弹出「战力 +N ↑」。第 3 轮起由两种事件触发：
 *  - 'loot-replace' 且战力涨了（在对比窗口里选了“替换”，换上了更强的）；
 *  - 'realm-up'（余烬够了升一层阶位）。跨大阶（major）时横幅换成更隆重的“晋封！领主”样式，并停留更久。
 * 同一时刻只有一条横幅：
 *  - 一秒内连着来几条（换装备紧跟着升阶位，或者一次分解连升几层）→ 合并成一条，显示加起来的涨幅；
 *  - 上一条还没消失、但已经过了合并时间 → 新的一条直接顶替它。
 * 所以横幅永远不会叠在一起看不清。
 */
import { AFFIX_KINDS } from '../sim/config.ts';
import type { EquippedRarity, Rarity, Slot, Stats } from '../sim/types.ts';
import type { HudEvent } from '../shared/royale-protocol.ts';
import { formatPower } from './hud-format.ts';
import { slotName, statDeltaLines } from './item-format.ts';
import { realmInfo, realmUpTitle } from './realm-format.ts';
import { rarityStyle } from './rarity-style.ts';

export type ReplaceEvent = Extract<HudEvent, { kind: 'loot-replace' }>;
export type RealmUpEvent = Extract<HudEvent, { kind: 'realm-up' }>;
export type UpgradeEvent = ReplaceEvent | RealmUpEvent;

/** 距离上一条不超过这么久（毫秒）就合并进同一条横幅。 */
export const BANNER_MERGE_MS = 1000;
/** 横幅从最后一次更新起显示多久（毫秒）；和 CSS 里 upgrade-a / upgrade-b 动画的时长一致。 */
export const BANNER_SHOW_MS = 2600;
/** 跨大阶的隆重横幅显示多久（毫秒）；和 CSS 里 major-a / major-b 动画的时长一致。 */
export const BANNER_MAJOR_SHOW_MS = 3800;

export interface UpgradeItem {
  slot: Slot;
  from: EquippedRarity;
  to: Rarity;
}

export interface UpgradeRealm {
  /** 这条横幅开始前的层数、现在的层数。 */
  from: number;
  to: number;
  /** 这一串里跨过大阶。 */
  major: boolean;
  /** 连升了几层。 */
  levels: number;
}

export interface UpgradeBanner {
  /** 每次内容变化加 1（界面用它决定要不要重播动画）。 */
  seq: number;
  /** 最近一次更新的时间。 */
  lastMs: number;
  /** 这条横幅合并了几条事件。 */
  count: number;
  powerBefore: number;
  powerAfter: number;
  /** 十项最终属性一共变了多少。 */
  delta: Stats;
  /** 合并进来的装备里最高的品质（决定横幅颜色）；只有升阶位时为 -1。 */
  rarity: EquippedRarity;
  /** 每个部位一行；同一部位连换两次会并成“最初 → 最后”。 */
  items: UpgradeItem[];
  /** 这条横幅里的升阶位；没有为 null。 */
  realm: UpgradeRealm | null;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function zeroStats(): Stats {
  return { maxHp: 0, atk: 0, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 };
}

/** 两份属性变化相加（缺的项当 0）。 */
export function addStats(a: Partial<Stats> | undefined, b: Partial<Stats> | undefined): Stats {
  const out = zeroStats();
  for (const key of ['maxHp', 'atk', 'def', 'speed', ...AFFIX_KINDS] as const) out[key] = num(a?.[key]) + num(b?.[key]);
  return out;
}

/**
 * 来了一条“变强了”的事件：返回新的横幅（不改原来的）。
 * current 为 null、或离它上次更新已超过 BANNER_MERGE_MS → 新开一条；否则合并。
 */
export function pushUpgrade(current: UpgradeBanner | null, event: UpgradeEvent, nowMs: number): UpgradeBanner {
  const merge = current !== null && nowMs - current.lastMs <= BANNER_MERGE_MS;
  const base: UpgradeBanner = merge
    ? { ...current, items: current.items.map((i) => ({ ...i })), realm: current.realm ? { ...current.realm } : null }
    : {
        seq: current?.seq ?? 0, lastMs: nowMs, count: 0, powerBefore: num(event.powerBefore), powerAfter: num(event.powerBefore),
        delta: zeroStats(), rarity: -1, items: [], realm: null,
      };
  base.seq += 1;
  base.lastMs = nowMs;
  base.count += 1;
  base.powerAfter = num(event.powerAfter);
  base.delta = addStats(base.delta, event.delta);
  if (event.kind === 'loot-replace') {
    const item: UpgradeItem = { slot: event.slot, from: event.replaced ?? -1, to: event.rarity };
    const same = base.items.find((i) => i.slot === item.slot);
    if (same) same.to = item.to;
    else base.items.push(item);
    base.rarity = Math.max(base.rarity, event.rarity) as EquippedRarity;
  } else {
    const to = Math.round(num(event.level));
    if (base.realm) {
      base.realm.to = Math.max(base.realm.to, to);
      base.realm.major = base.realm.major || event.major;
      base.realm.levels += 1;
    } else {
      base.realm = { from: Math.max(0, to - 1), to, major: event.major, levels: 1 };
    }
  }
  return base;
}

/** 这条横幅是不是隆重版（跨了大阶）。 */
export function bannerIsMajor(banner: Pick<UpgradeBanner, 'realm'>): boolean {
  return banner.realm?.major === true;
}

export function bannerShowMs(banner: Pick<UpgradeBanner, 'realm'>): number {
  return bannerIsMajor(banner) ? BANNER_MAJOR_SHOW_MS : BANNER_SHOW_MS;
}

/** 横幅是否已经该收起来了。 */
export function bannerExpired(banner: UpgradeBanner, nowMs: number): boolean {
  return nowMs - banner.lastMs >= bannerShowMs(banner);
}

/** 这条横幅一共涨了多少战力。 */
export function bannerGain(banner: Pick<UpgradeBanner, 'powerBefore' | 'powerAfter'>): number {
  return Math.round(banner.powerAfter - banner.powerBefore);
}

/** 属性变化的显示：整数属性取整，移速留一位小数；没变的返回空串。 */
export function statDeltaText(value: number, decimals = 0): string {
  const scale = 10 ** decimals;
  const v = Math.round(num(value) * scale) / scale;
  if (v === 0) return '';
  return `${v > 0 ? '+' : '-'}${Math.abs(v).toFixed(decimals)}`;
}

/** “武器 粗铁 → 霜银”；原来没穿显示“空”。 */
export function upgradeItemText(item: UpgradeItem): string {
  return `${slotName(item.slot)} ${rarityStyle(item.from).name} → ${rarityStyle(item.to).name}`;
}

/** “扈从·高阶 → 骑士·初阶”。 */
export function upgradeRealmText(realm: Pick<UpgradeRealm, 'from' | 'to'>): string {
  return `${realmInfo(realm.from).name} → ${realmInfo(realm.to).name}`;
}

export interface UpgradeBannerTexts {
  title: string;
  total: string;
  stats: string;
  items: string;
  /** 横幅的颜色：有升阶位用大阶的代表色，否则用装备品质色。 */
  color: string | null;
  /** 彩色档装备（没有升阶位时）：横幅用循环变色。 */
  rainbow: boolean;
  /** 隆重版（跨大阶）。 */
  major: boolean;
}

/** 横幅上的全部文字。 */
export function upgradeBannerTexts(banner: UpgradeBanner): UpgradeBannerTexts {
  const gain = bannerGain(banner);
  const major = bannerIsMajor(banner);
  const gainText = gain > 0 ? `战力 +${formatPower(gain)} ↑` : '';
  const now = banner.powerAfter > 0 ? `当前战力 ${formatPower(banner.powerAfter)}` : '';
  const parts = banner.items.map(upgradeItemText);
  if (banner.realm) parts.push(upgradeRealmText(banner.realm));
  const style = rarityStyle(banner.rarity);
  let title = gainText || '装备升级 ↑';
  if (banner.realm && (major || gainText === '')) title = realmUpTitle(banner.realm.to, major);
  return {
    title,
    total: major ? [gainText, now].filter(Boolean).join('   ') : now,
    stats: statDeltaLines(banner.delta).join('   '),
    items: parts.join('   '),
    color: banner.realm ? realmInfo(banner.realm.to).color : style.color,
    rainbow: banner.realm === null && style.rainbow,
    major,
  };
}

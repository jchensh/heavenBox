/**
 * “变强了”横幅的数据（纯逻辑）：换上更好的装备时，屏幕正中弹出「战力 +N ↑」。
 * 同一时刻只有一条横幅：
 *  - 一秒内连着换上几件（比如一口气捡了首领掉的一堆）→ 合并成一条，显示加起来的涨幅；
 *  - 上一条还没消失、但已经过了合并时间 → 新的一条直接顶替它。
 * 所以横幅永远不会叠在一起看不清。
 */
import { SLOT_NAMES } from '../sim/config.ts';
import type { EquippedRarity, Rarity, Slot } from '../sim/types.ts';
import type { HudEvent } from '../shared/royale-protocol.ts';
import { formatPower, rarityColor, rarityName } from './hud-format.ts';

export type LootEvent = Extract<HudEvent, { kind: 'loot' }>;

/** 距离上一件装备不超过这么久（毫秒）就合并进同一条横幅。 */
export const BANNER_MERGE_MS = 1000;
/** 横幅从最后一次更新起显示多久（毫秒）；和 CSS 里 upgrade-a / upgrade-b 动画的时长一致。 */
export const BANNER_SHOW_MS = 2600;

export interface UpgradeItem {
  slot: Slot;
  from: EquippedRarity;
  to: Rarity;
}

export interface UpgradeBanner {
  /** 每次内容变化加 1（界面用它决定要不要重播动画）。 */
  seq: number;
  /** 最近一次更新的时间。 */
  lastMs: number;
  /** 这条横幅合并了几件装备。 */
  count: number;
  powerBefore: number;
  powerAfter: number;
  atk: number;
  def: number;
  maxHp: number;
  speed: number;
  /** 合并进来的装备里最高的品质（决定横幅颜色）。 */
  rarity: Rarity;
  /** 每个部位一行；同一部位连换两次会并成“最初 → 最后”。 */
  items: UpgradeItem[];
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * 来了一件“已换上”的装备：返回新的横幅（不改原来的）。
 * current 为 null、或离它上次更新已超过 BANNER_MERGE_MS → 新开一条；否则合并。
 */
export function pushUpgrade(current: UpgradeBanner | null, event: LootEvent, nowMs: number): UpgradeBanner {
  const item: UpgradeItem = { slot: event.slot, from: event.replaced ?? -1, to: event.rarity };
  const merge = current !== null && nowMs - current.lastMs <= BANNER_MERGE_MS;
  if (!merge) {
    return {
      seq: (current?.seq ?? 0) + 1,
      lastMs: nowMs,
      count: 1,
      powerBefore: num(event.powerBefore),
      powerAfter: num(event.powerAfter),
      atk: num(event.atkDelta),
      def: num(event.defDelta),
      maxHp: num(event.maxHpDelta),
      speed: num(event.speedDelta),
      rarity: event.rarity,
      items: [item],
    };
  }
  const items = current.items.map((i) => ({ ...i }));
  const same = items.find((i) => i.slot === item.slot);
  if (same) same.to = item.to;
  else items.push(item);
  return {
    seq: current.seq + 1,
    lastMs: nowMs,
    count: current.count + 1,
    powerBefore: current.powerBefore,
    powerAfter: num(event.powerAfter),
    atk: current.atk + num(event.atkDelta),
    def: current.def + num(event.defDelta),
    maxHp: current.maxHp + num(event.maxHpDelta),
    speed: current.speed + num(event.speedDelta),
    rarity: Math.max(current.rarity, event.rarity) as Rarity,
    items,
  };
}

/** 横幅是否已经该收起来了。 */
export function bannerExpired(banner: UpgradeBanner, nowMs: number): boolean {
  return nowMs - banner.lastMs >= BANNER_SHOW_MS;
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

/** 有变化的属性，一项一条：["攻击 +45", "生命 +350"]。 */
export function statDeltaLines(deltas: Pick<UpgradeBanner, 'atk' | 'def' | 'maxHp' | 'speed'>): string[] {
  const rows: [string, string][] = [
    ['攻击', statDeltaText(deltas.atk)],
    ['防御', statDeltaText(deltas.def)],
    ['生命', statDeltaText(deltas.maxHp)],
    ['移速', statDeltaText(deltas.speed, 1)],
  ];
  return rows.filter(([, text]) => text !== '').map(([name, text]) => `${name} ${text}`);
}

/** “武器 白 → 蓝”；原来没穿显示“空”。 */
export function upgradeItemText(item: UpgradeItem): string {
  return `${SLOT_NAMES[item.slot] ?? item.slot} ${rarityName(item.from)} → ${rarityName(item.to)}`;
}

export interface UpgradeBannerTexts {
  title: string;
  total: string;
  stats: string;
  items: string;
  /** 横幅的品质颜色。 */
  color: string | null;
}

/** 横幅上的全部文字。 */
export function upgradeBannerTexts(banner: UpgradeBanner): UpgradeBannerTexts {
  const gain = bannerGain(banner);
  return {
    title: gain > 0 ? `战力 +${formatPower(gain)} ↑` : '装备升级 ↑',
    total: banner.powerAfter > 0 ? `当前战力 ${formatPower(banner.powerAfter)}` : '',
    stats: statDeltaLines(banner).join('   '),
    items: banner.items.map(upgradeItemText).join('   '),
    color: rarityColor(banner.rarity),
  };
}

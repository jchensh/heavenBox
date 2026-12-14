/**
 * 一件装备 / 十项属性怎么写成字（纯逻辑）。
 * 十项属性的固定顺序：攻击、防御、生命、移速，然后是 config.AFFIX_KINDS 的六个战斗属性。
 * 六个战斗属性是 0～1 的小数：显示时 ×100 加百分号，保留一位小数。
 */
import { AFFIX_KINDS, AFFIXES, SLOT_NAMES } from '../sim/config.ts';
import type { AffixKind, Item, Slot, Stats } from '../sim/types.ts';
import type { HudAttrs } from '../shared/royale-protocol.ts';
import { rarityStyle } from './rarity-style.ts';

export type StatKey = keyof Stats;

/** 十项属性的显示顺序。 */
export const STAT_KEYS: readonly StatKey[] = ['atk', 'def', 'maxHp', 'speed', ...AFFIX_KINDS];

const MAIN_NAMES = { atk: '攻击', def: '防御', maxHp: '生命', speed: '移速' } as const;

export function isAffixKind(key: string): key is AffixKind {
  return (AFFIX_KINDS as readonly string[]).includes(key);
}

export function statName(key: StatKey): string {
  return isAffixKind(key) ? AFFIXES[key].name : MAIN_NAMES[key];
}

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 0.045 → "4.5%"；整数百分比不带小数（0.05 → "5%"）。 */
export function formatAttrPercent(value: number): string {
  const pct = Math.round(Math.max(0, finite(value)) * 1000) / 10;
  return `${Number.isInteger(pct) ? String(pct) : pct.toFixed(1)}%`;
}

/** 一项属性的数值怎么写：攻防血取整，移速两位以内小数，六个战斗属性写百分比。 */
export function formatStatValue(key: StatKey, value: number): string {
  if (isAffixKind(key)) return formatAttrPercent(value);
  if (key === 'speed') return String(Math.round(finite(value) * 100) / 100);
  return String(Math.round(finite(value)));
}

/** 变化量的方向：涨 / 跌 / 没变（按显示精度判断，避免 0.0001 这种看不见的差也画箭头）。 */
export type DeltaDir = 'up' | 'down' | 'same';

export function deltaDir(key: StatKey, delta: number): DeltaDir {
  const scale = isAffixKind(key) ? 1000 : key === 'speed' ? 100 : 1;
  const v = Math.round(finite(delta) * scale);
  return v > 0 ? 'up' : v < 0 ? 'down' : 'same';
}

/** 变化量的文字：“↑ +29” / “↓ −1.5%”；没变返回空串。 */
export function formatStatDelta(key: StatKey, delta: number): string {
  const dir = deltaDir(key, delta);
  if (dir === 'same') return '';
  const body = formatStatValue(key, Math.abs(finite(delta)));
  return dir === 'up' ? `↑ +${body}` : `↓ −${body}`;
}

/** 这件装备自己带的某项属性（主属性或词条）；没有为 0。 */
export function itemStat(item: Item, key: StatKey): number {
  if (isAffixKind(key)) return finite(item.affixes.find((a) => a.kind === key)?.value);
  return finite(item.main[key]);
}

/** 这件装备带了哪些属性（按固定顺序）。 */
export function itemStatKeys(item: Item): StatKey[] {
  return STAT_KEYS.filter((key) => itemStat(item, key) !== 0);
}

export function slotName(slot: Slot): string {
  return SLOT_NAMES[slot] ?? slot;
}

/** “紫晶 · 武器”。 */
export function itemTitle(item: Pick<Item, 'slot' | 'rarity'>): string {
  return `${rarityStyle(item.rarity).name} · ${slotName(item.slot)}`;
}

/** 一件装备逐行写出来：["攻击 +104", "暴击 +4.5%"]。 */
export function itemLines(item: Item): string[] {
  return itemStatKeys(item).map((key) => `${statName(key)} +${formatStatValue(key, itemStat(item, key))}`);
}

/** 装备格里的主属性短句：“攻击 104” / “防御 53 生命 460”。 */
export function itemMainText(item: Item): string {
  return itemStatKeys(item).filter((key) => !isAffixKind(key)).map((key) => `${statName(key)} ${formatStatValue(key, itemStat(item, key))}`).join(' ');
}

/** 装备格里的词条短句：每条取名字的第一个字，“暴4.5% 眩2.1%”；没有词条返回空串。 */
export function itemAffixText(item: Item): string {
  return item.affixes.map((a) => `${[...AFFIXES[a.kind].name][0] ?? ''}${formatAttrPercent(a.value)}`).join(' ');
}

export interface AttrText {
  kind: AffixKind;
  name: string;
  value: string;
  /** 一句话说明（config 里的 hint）。 */
  hint: string;
  /** 已到个人上限。 */
  capped: boolean;
  /** 一点都没有（界面上画暗一些）。 */
  zero: boolean;
}

/** 属性面板的六个战斗属性。 */
export function attrTexts(attrs: Partial<HudAttrs> | undefined): AttrText[] {
  return AFFIX_KINDS.map((kind) => {
    const v = finite(attrs?.[kind]);
    const cfg = AFFIXES[kind];
    return { kind, name: cfg.name, value: formatAttrPercent(v), hint: cfg.hint, capped: v >= cfg.cap - 1e-9, zero: v <= 0 };
  });
}

/** 有变化的属性，一项一条：["攻击 +45", "暴击 +4.5%", "移速 -0.2"]。 */
export function statDeltaLines(delta: Partial<Stats> | undefined): string[] {
  const out: string[] = [];
  for (const key of STAT_KEYS) {
    const d = finite(delta?.[key]);
    const dir = deltaDir(key, d);
    if (dir === 'same') continue;
    out.push(`${statName(key)} ${dir === 'up' ? '+' : '-'}${formatStatValue(key, Math.abs(d))}`);
  }
  return out;
}

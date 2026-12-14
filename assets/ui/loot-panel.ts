/**
 * 对比窗口（“搜刮”窗口）要显示的全部内容（纯逻辑，不碰 DOM）。
 * 数据全部来自引擎发来的 HudState.self.looting：属性差、战力差、能得多少余烬都是引擎算好的，这里只负责排版成字，不重新算。
 *  - 左栏 = 身上同部位现在穿的（没穿显示“空”）；右栏 = 地上 / 遗物里正在看的这一件。
 *  - 右栏逐行带箭头：换上以后这一项最终属性涨（绿 ↑）还是跌（红 ↓）、变多少；身上那件有、这件没有的属性也列出来（数值写“—”，红色）。
 *  - 最下面一行是替换后的战力变化；两个按钮各写着选了能得多少余烬。
 */
import { EXP_NAME, LOOT_BAG_NAME, LOOT_KEYS } from '../sim/config.ts';
import type { EquippedRarity, Item } from '../sim/types.ts';
import type { HudLooting } from '../shared/royale-protocol.ts';
import { formatPower } from './hud-format.ts';
import {
  deltaDir, formatStatDelta, formatStatValue, itemStat, itemStatKeys, slotName, statName, STAT_KEYS, type DeltaDir, type StatKey,
} from './item-format.ts';
import { rarityStyle } from './rarity-style.ts';

export interface LootRow {
  key: StatKey;
  name: string;
  /** 这件装备自己带的数值；没有这项写“—”。 */
  value: string;
  /** 右栏才有：换上以后这项最终属性的走向和变化量（左栏恒为 same / 空串）。 */
  dir: DeltaDir;
  delta: string;
}

export interface LootColumn {
  /** 栏目小标题：“身上” / “地上” / “遗物”。 */
  heading: string;
  /** 这个部位没穿东西。 */
  empty: boolean;
  /** 品质（上色用）；空位为 -1。 */
  rarity: EquippedRarity;
  /** 品质名（粗铁…烬冠）；空位为“空”。 */
  rarityName: string;
  /** 部位名（武器 / 头盔 / 铠甲 / 靴子）。 */
  slotName: string;
  /** “评分 312”；空位为空串。 */
  score: string;
  rows: LootRow[];
}

export interface LootChoiceButton {
  /** “替换 [1]” / “分解 [2]”。 */
  label: string;
  /** 这个选择给多少余烬；没有就空串。 */
  sub: string;
}

export interface LootPanelModel {
  /** 正在看的这件装备的 uid（变了 = 换了一件，重播入场动画）。 */
  uid: number;
  title: string;
  /** “还有 N 件”；后面没有了为空串。 */
  countText: string;
  old: LootColumn;
  next: LootColumn;
  /** “战力 +132 ↑” / “战力 −40 ↓” / “战力 不变”。 */
  powerText: string;
  powerDir: DeltaDir;
  replace: LootChoiceButton;
  dismantle: LootChoiceButton;
  /** false = 防误触时间里，按钮画成不可点。 */
  ready: boolean;
  /** 刚挨了打：边框闪红（窗口不关）。 */
  flashing: boolean;
  hint: string;
}

export const LOOT_MOVE_HINT = '移动即关闭';
export const LOOT_EMPTY_TEXT = '空';

const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);

function column(heading: string, item: Item | null, slot: Item['slot'], rows: LootRow[]): LootColumn {
  if (item === null) {
    return { heading, empty: true, rarity: -1, rarityName: LOOT_EMPTY_TEXT, slotName: slotName(slot), score: '', rows: [] };
  }
  return {
    heading, empty: false, rarity: item.rarity, rarityName: rarityStyle(item.rarity).name, slotName: slotName(item.slot),
    score: `评分 ${int(item.score)}`, rows,
  };
}

/** 战力变化那一行。 */
export function lootPowerText(powerDelta: number): { text: string; dir: DeltaDir } {
  const d = int(powerDelta);
  if (d > 0) return { text: `战力 +${formatPower(d)} ↑`, dir: 'up' };
  if (d < 0) return { text: `战力 −${formatPower(-d)} ↓`, dir: 'down' };
  return { text: '战力 不变', dir: 'same' };
}

/** “还有 N 件”。 */
export function lootCountText(remaining: number): string {
  const n = int(remaining);
  return n > 0 ? `还有 ${n} 件` : '';
}

/** 窗口标题：遗物写主人的名字。 */
export function lootTitle(looting: Pick<HudLooting, 'sourceKind' | 'bagOwner'>): string {
  if (looting.sourceKind !== 'bag') return '地上的装备';
  return looting.bagOwner ? `${looting.bagOwner}的${LOOT_BAG_NAME}` : LOOT_BAG_NAME;
}

/** 别人先拿走了。 */
export function lootTakenText(byName: string): string {
  return byName ? `已被 ${byName} 拿走` : '已被拿走';
}

export function lootPanelModel(looting: HudLooting): LootPanelModel {
  const { item, equipped } = looting;
  const oldRows: LootRow[] = equipped === null ? [] : itemStatKeys(equipped).map((key) => ({
    key, name: statName(key), value: `+${formatStatValue(key, itemStat(equipped, key))}`, dir: 'same', delta: '',
  }));
  // 右栏：这件带的 + 身上那件带的 + 引擎说会变的，按固定顺序各列一行。
  const nextRows: LootRow[] = [];
  for (const key of STAT_KEYS) {
    const own = itemStat(item, key);
    const had = equipped === null ? 0 : itemStat(equipped, key);
    const d = looting.delta?.[key] ?? 0;
    const dir = deltaDir(key, d);
    if (own === 0 && had === 0 && dir === 'same') continue;
    nextRows.push({
      key, name: statName(key), value: own === 0 ? '—' : `+${formatStatValue(key, own)}`, dir, delta: formatStatDelta(key, d),
    });
  }
  const power = lootPowerText(looting.powerDelta);
  const replaceExp = int(looting.replaceExp);
  return {
    uid: item.uid,
    title: lootTitle(looting),
    countText: lootCountText(looting.remaining),
    old: column('身上', equipped, item.slot, oldRows),
    next: column(looting.sourceKind === 'bag' ? LOOT_BAG_NAME : '地上', item, item.slot, nextRows),
    powerText: power.text,
    powerDir: power.dir,
    replace: {
      label: `${LOOT_KEYS.replace.name} [${LOOT_KEYS.replace.label}]`,
      sub: replaceExp > 0 ? `旧装备分解 +${replaceExp} ${EXP_NAME}` : '',
    },
    dismantle: {
      label: `${LOOT_KEYS.dismantle.name} [${LOOT_KEYS.dismantle.label}]`,
      sub: `+${int(looting.dismantleExp)} ${EXP_NAME}`,
    },
    ready: looting.ready,
    flashing: looting.underAttack,
    hint: LOOT_MOVE_HINT,
  };
}

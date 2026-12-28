/**
 * 对比窗口（“搜刮”窗口）要显示的全部内容（纯逻辑，不碰 DOM）。
 * 数据全部来自引擎发来的 HudState.self.looting：属性差、战力差、能得多少余烬都是引擎算好的，这里只负责排版成字，不重新算。
 *  - 左栏 = 身上同部位现在穿的（没穿显示“空”）；右栏 = 地上 / 遗物里正在看的这一件。
 *  - 右栏逐行带箭头：换上以后这一项最终属性涨（绿 ↑）还是跌（红 ↓）、变多少；身上那件有、这件没有的属性也列出来（数值写“—”，红色）。
 *  - 下面那行大字是选“替换”以后战力变多少；两个按钮各写着按下去的完整结果：战力变多少、得多少余烬、会不会晋升到哪一阶。
 *    这些都算上了“旧装备分解的余烬可能让自己当场晋升”，是引擎用真正的结算规则预演出来的（HudLooting.outcomes）。
 *  - 有职业时：评分把本职业的主词条多算一份（和战力一样，不然评分低的反而推荐替换）；本职业主词条那一行带标记（main）；换上以后流派会升级 / 掉级的，单独写一行（style）。
 */
import { CLASS_SYSTEM, CLASSES, EXP_NAME, LOOT_BAG_NAME, LOOT_KEYS, POWER_WEIGHTS } from '../sim/config.ts';
import type { ClassId, EquippedRarity, Item } from '../sim/types.ts';
import type { HudLooting, HudLootOutcome } from '../shared/royale-protocol.ts';
import { styleChange, type StyleChange } from './class-format.ts';
import { formatPower } from './hud-format.ts';
import {
  deltaDir, formatStatDelta, formatStatValue, itemStat, itemStatKeys, slotName, statName, STAT_KEYS, type DeltaDir, type StatKey,
} from './item-format.ts';
import { rarityStyle } from './rarity-style.ts';
import { realmInfo } from './realm-format.ts';

export interface LootRow {
  key: StatKey;
  name: string;
  /** 这件装备自己带的数值；没有这项写“—”。 */
  value: string;
  /** 右栏才有：换上以后这项最终属性的走向和变化量（左栏恒为 same / 空串）。 */
  dir: DeltaDir;
  delta: string;
  /** 本职业的主词条。 */
  main?: true;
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
  /** 按下去以后战力变多少（已含晋升），和走向；引擎没给完整结果时没有。 */
  power?: string;
  powerDir?: DeltaDir;
  /** “晋升 骑士·初阶”；不会晋升为空串。 */
  realm?: string;
}

export interface LootPanelModel {
  /** 正在看的这件装备的 uid（变了 = 换了一件，重播入场动画）。 */
  uid: number;
  title: string;
  /** “还有 N 件”；后面没有了为空串。 */
  countText: string;
  old: LootColumn;
  next: LootColumn;
  /** 选“替换”以后：“战力 +132 ↑” / “战力 −40 ↓” / “战力 不变”（已含晋升）。 */
  powerText: string;
  powerDir: DeltaDir;
  /** 换上以后流派等级会变：“失去 暴击流一级” / “达成 暴击流二级”；不变、没有职业为 null。 */
  style: StyleChange | null;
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

/** 装备上写的评分不认职业；有职业时本职业的主词条按 mainPowerFactor 算（公式同 sim/gear.ts 的 computePower，不含流派成型的加分）。 */
function classScore(item: Item, classId: ClassId | undefined): number {
  if (classId === undefined) return item.score;
  const kind = CLASSES[classId].mainAffix;
  return item.score + itemStat(item, kind) * POWER_WEIGHTS[kind] * (CLASS_SYSTEM.mainPowerFactor - 1);
}

function column(heading: string, item: Item | null, slot: Item['slot'], rows: LootRow[], classId: ClassId | undefined): LootColumn {
  if (item === null) {
    return { heading, empty: true, rarity: -1, rarityName: LOOT_EMPTY_TEXT, slotName: slotName(slot), score: '', rows: [] };
  }
  return {
    heading, empty: false, rarity: item.rarity, rarityName: rarityStyle(item.rarity).name, slotName: slotName(item.slot),
    score: `评分 ${int(classScore(item, classId))}`, rows,
  };
}

/** 战力变化那一行。 */
export function lootPowerText(powerDelta: number): { text: string; dir: DeltaDir } {
  const d = int(powerDelta);
  if (d > 0) return { text: `战力 +${formatPower(d)} ↑`, dir: 'up' };
  if (d < 0) return { text: `战力 −${formatPower(-d)} ↓`, dir: 'down' };
  return { text: '战力 不变', dir: 'same' };
}

/** 哪个选择让战力涨得更多；一样多、或者两个都不涨为 null。引擎没给完整结果时只看“替换”涨不涨。 */
export function betterChoice(looting: Pick<HudLooting, 'outcomes' | 'powerDelta'>): 'replace' | 'dismantle' | null {
  const replace = int(looting.outcomes?.replace.powerDelta ?? looting.powerDelta);
  const dismantle = int(looting.outcomes?.dismantle.powerDelta ?? 0);
  if (Math.max(replace, dismantle) <= 0 || replace === dismantle) return null;
  return replace > dismantle ? 'replace' : 'dismantle';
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

/** 会晋升到哪一阶：“晋升 骑士·初阶”（连升几层就写最后到的那一层）；不晋升为空串。 */
export function lootRealmText(outcome: Pick<HudLootOutcome, 'realmLevel' | 'realmUps'>): string {
  return outcome.realmUps > 0 ? `晋升 ${realmInfo(outcome.realmLevel).name}` : '';
}

/** 按钮上“按下去会怎样”的两行；没有完整结果就不加。 */
function outcomeLines(outcome: HudLootOutcome | undefined): Pick<LootChoiceButton, 'power' | 'powerDir' | 'realm'> {
  if (outcome === undefined) return {};
  const power = lootPowerText(outcome.powerDelta);
  return { power: power.text, powerDir: power.dir, realm: lootRealmText(outcome) };
}

/** classId = 自己的职业；没有职业不传。 */
export function lootPanelModel(looting: HudLooting, classId?: ClassId): LootPanelModel {
  const { item, equipped, styleTier } = looting;
  const main = classId === undefined ? null : CLASSES[classId].mainAffix;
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
      ...(key === main ? { main: true as const } : {}),
    });
  }
  const power = lootPowerText(looting.outcomes?.replace.powerDelta ?? looting.powerDelta);
  const replaceExp = int(looting.replaceExp);
  return {
    uid: item.uid,
    title: lootTitle(looting),
    countText: lootCountText(looting.remaining),
    old: column('身上', equipped, item.slot, oldRows, classId),
    next: column(looting.sourceKind === 'bag' ? LOOT_BAG_NAME : '地上', item, item.slot, nextRows, classId),
    powerText: power.text,
    powerDir: power.dir,
    style: classId === undefined || styleTier === undefined ? null : styleChange(classId, styleTier.now, styleTier.replace),
    replace: {
      label: `${LOOT_KEYS.replace.name} [${LOOT_KEYS.replace.label}]`,
      sub: replaceExp > 0 ? `旧装备分解 +${replaceExp} ${EXP_NAME}` : '',
      ...outcomeLines(looting.outcomes?.replace),
    },
    dismantle: {
      label: `${LOOT_KEYS.dismantle.name} [${LOOT_KEYS.dismantle.label}]`,
      sub: `+${int(looting.dismantleExp)} ${EXP_NAME}`,
      ...outcomeLines(looting.outcomes?.dismantle),
    },
    ready: looting.ready,
    flashing: looting.underAttack,
    hint: LOOT_MOVE_HINT,
  };
}

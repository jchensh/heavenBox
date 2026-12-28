/**
 * 装备的生成和评分。
 *  - rollItem：用种子随机数掷一件装备（主属性在中心值上下浮动 + 按品质抽词条）；
 *  - baseItem：主属性取中心值、没有词条的“标准件”（测试和示例数据用）；
 *  - itemScore：评分 = 这件装备单独贡献的战力。
 * 装备生成以后不可变：地上、遗物里、身上用的都是同一份数据。
 */
import {
  AFFIX_KINDS,
  AFFIX_RARITY_SCALE,
  AFFIXES,
  CLASS_SYSTEM,
  GEAR_TABLE,
  ITEM_MAIN_VARIANCE,
  POWER_WEIGHTS,
  RARITY_AFFIX_COUNT,
} from './config.ts';
import { nextFloat } from './rng.ts';
import type { Affix, AffixKind, Item, MainStats, MatchState, Rarity, Slot } from './types.ts';

type MainKey = keyof MainStats;
/** 主属性的固定遍历顺序（也是掷浮动时消耗随机数的顺序）。 */
const MAIN_KEYS: readonly MainKey[] = ['maxHp', 'atk', 'def', 'speed'];

/** 某部位某品质、某一项主属性的中心值；这个部位不加这一项则为 0。 */
function centerValue(slot: Slot, rarity: Rarity, key: MainKey): number {
  const row = GEAR_TABLE[slot] as Partial<Record<MainKey, readonly number[]>>;
  const list = row[key];
  return list === undefined ? 0 : list[rarity]!;
}

/** 取整规则：攻击 / 防御 / 生命四舍五入成整数（至少 1）；移速保留两位小数（至少 0.01）。 */
function roundMain(key: MainKey, value: number): number {
  if (key === 'speed') {
    const v = Math.round(value * 100) / 100;
    return v < 0.01 ? 0.01 : v;
  }
  const v = Math.round(value);
  return v < 1 ? 1 : v;
}

/** 评分公式见 types.ts 的 Item.score。 */
export function itemScore(main: MainStats, affixes: readonly Affix[]): number {
  let score =
    main.atk * POWER_WEIGHTS.atk +
    main.def * POWER_WEIGHTS.def +
    main.maxHp / POWER_WEIGHTS.hpDivisor +
    main.speed * POWER_WEIGHTS.speedBonus;
  for (let i = 0; i < affixes.length; i++) {
    const a = affixes[i]!;
    score += a.value * POWER_WEIGHTS[a.kind];
  }
  return Math.round(score);
}

/** 主属性取中心值、没有词条的“标准件”。纯函数。 */
export function baseItem(slot: Slot, rarity: Rarity, uid = 0): Item {
  const main: MainStats = { maxHp: 0, atk: 0, def: 0, speed: 0 };
  for (let i = 0; i < MAIN_KEYS.length; i++) {
    const key = MAIN_KEYS[i]!;
    const c = centerValue(slot, rarity, key);
    if (c > 0) main[key] = roundMain(key, c);
  }
  const affixes: Affix[] = [];
  return { uid, slot, rarity, main, affixes, score: itemScore(main, affixes) };
}

/** 抽词条种类时的权重。 */
function pickWeight(kind: AffixKind, favour: AffixKind | null): number {
  const w = AFFIXES[kind].pickWeight;
  return kind === favour ? w * CLASS_SYSTEM.favourWeight : w;
}

/** 抽词条时的临时草稿：哪些种类已经抽过了。 */
const taken: boolean[] = [];

/**
 * 掷一件装备：主属性 = 中心值 ×（1 ± ITEM_MAIN_VARIANCE），每项独立；
 * 词条 = RARITY_AFFIX_COUNT[品质] 条，种类按 pickWeight 不放回地抽，
 * 数值 = [rollMin, rollMax) 均匀随机 × AFFIX_RARITY_SCALE[品质]，四舍五入到 0.001，至少 0.001。
 * uid 取自 state.nextItemUid 并把它加 1。
 * favour = 定向掉落偏向哪种词条（打死怪的人的主词条）：它的权重乘 CLASS_SYSTEM.favourWeight，掷几次随机数不变。
 */
export function rollItem(state: MatchState, slot: Slot, rarity: Rarity, favour: AffixKind | null = null): Item {
  const main: MainStats = { maxHp: 0, atk: 0, def: 0, speed: 0 };
  for (let i = 0; i < MAIN_KEYS.length; i++) {
    const key = MAIN_KEYS[i]!;
    const c = centerValue(slot, rarity, key);
    if (c <= 0) continue;
    const factor = 1 - ITEM_MAIN_VARIANCE + 2 * ITEM_MAIN_VARIANCE * nextFloat(state);
    main[key] = roundMain(key, c * factor);
  }

  const affixes: Affix[] = [];
  let count: number = RARITY_AFFIX_COUNT[rarity]!;
  if (count > AFFIX_KINDS.length) count = AFFIX_KINDS.length;
  const scale = AFFIX_RARITY_SCALE[rarity]!;
  for (let k = 0; k < AFFIX_KINDS.length; k++) taken[k] = false;
  for (let n = 0; n < count; n++) {
    let total = 0;
    for (let k = 0; k < AFFIX_KINDS.length; k++) if (!taken[k]) total += pickWeight(AFFIX_KINDS[k]!, favour);
    if (total <= 0) break;
    let roll = nextFloat(state) * total;
    let pick = -1;
    for (let k = 0; k < AFFIX_KINDS.length; k++) {
      if (taken[k]) continue;
      pick = k;
      const w = pickWeight(AFFIX_KINDS[k]!, favour);
      if (roll < w) break;
      roll -= w;
    }
    taken[pick] = true;
    const kind: AffixKind = AFFIX_KINDS[pick]!;
    const cfg = AFFIXES[kind];
    let value = Math.round((cfg.rollMin + (cfg.rollMax - cfg.rollMin) * nextFloat(state)) * scale * 1000) / 1000;
    if (value < 0.001) value = 0.001;
    affixes.push({ kind, value });
  }

  const uid = state.nextItemUid;
  state.nextItemUid = uid + 1;
  return { uid, slot, rarity, main, affixes, score: itemScore(main, affixes) };
}

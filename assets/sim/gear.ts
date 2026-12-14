/**
 * 装备 + 阶位 → 属性 → 战力 的换算。
 * 除了 refreshFighterStats（原地改人物）以外全是纯函数。
 */
import { AFFIX_KINDS, AFFIXES, DISMANTLE_EXP, FIGHTER_BASE, POWER_WEIGHTS, REALM_MAX_LEVEL, REALMS, SLOTS } from './config.ts';
import type { Fighter, Gear, Item, ReplacePreview, Slot, Stats } from './types.ts';

/** 部位在 gear 数组里的下标（顺序同 SLOTS）。 */
export function slotIndex(slot: Slot): number {
  return SLOTS.indexOf(slot);
}

/** 一份全新的属性对象（数值随后由 computeStatsInto 填）。 */
export function emptyStats(): Stats {
  return { maxHp: 0, atk: 0, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 };
}

/** 抄一份属性（事件里带的都是拷贝，不是 f.stats 本身）。 */
export function copyStats(s: Stats): Stats {
  return {
    maxHp: s.maxHp, atk: s.atk, def: s.def, speed: s.speed,
    crit: s.crit, combo: s.combo, dodge: s.dodge, stun: s.stun, lifesteal: s.lifesteal, counter: s.counter,
  };
}

/** 阶位层数截到合法范围（坏数据按 0 算）。 */
function clampRealm(level: number): number {
  if (!(level >= 0)) return 0;
  const l = Math.floor(level);
  return l > REALM_MAX_LEVEL ? REALM_MAX_LEVEL : l;
}

/**
 * 最终属性，写进 out（不新建对象；每步都可能调用的地方用这个）。
 * override !== undefined 时，把 overrideIndex 这个部位当成穿着 override 来算（“如果换上会怎样”，不用真的改 gear）。
 */
export function computeStatsInto(out: Stats, gear: Gear, realmLevel: number, overrideIndex = -1, override: Item | null = null): Stats {
  let maxHp: number = FIGHTER_BASE.maxHp;
  let atk: number = FIGHTER_BASE.atk;
  let def: number = FIGHTER_BASE.def;
  let speed: number = FIGHTER_BASE.speed;
  out.crit = 0;
  out.combo = 0;
  out.dodge = 0;
  out.stun = 0;
  out.lifesteal = 0;
  out.counter = 0;
  for (let i = 0; i < gear.length; i++) {
    const item = i === overrideIndex ? override : gear[i]!;
    if (item === null) continue;
    const m = item.main;
    maxHp += m.maxHp;
    atk += m.atk;
    def += m.def;
    speed += m.speed;
    const affixes = item.affixes;
    for (let k = 0; k < affixes.length; k++) {
      const a = affixes[k]!;
      out[a.kind] += a.value;
    }
  }
  const bonus = 1 + REALMS[clampRealm(realmLevel)]!.statBonusPercent / 100;
  out.maxHp = Math.round(maxHp * bonus);
  out.atk = Math.round(atk * bonus);
  out.def = Math.round(def * bonus);
  // 移速和六个战斗属性不吃阶位加成；属性去掉浮点误差后按上限截断。
  out.speed = Math.round(speed * 100) / 100;
  for (let k = 0; k < AFFIX_KINDS.length; k++) {
    const kind = AFFIX_KINDS[k]!;
    const cap = AFFIXES[kind].cap;
    const v = Math.round(out[kind] * 1000) / 1000;
    out[kind] = v > cap ? cap : v;
  }
  return out;
}

/** 基础属性 + 身上四件装备 + 阶位加成 = 最终属性（六个战斗属性已按上限截断）。 */
export function computeStats(gear: Gear, realmLevel: number): Stats {
  return computeStatsInto(emptyStats(), gear, realmLevel);
}

/** 战力：公式见 config.ts 的 POWER_WEIGHTS（纯加法，四舍五入）。 */
export function computePower(stats: Stats): number {
  return Math.round(
    stats.atk * POWER_WEIGHTS.atk +
      stats.def * POWER_WEIGHTS.def +
      stats.maxHp / POWER_WEIGHTS.hpDivisor +
      (stats.speed - FIGHTER_BASE.speed) * POWER_WEIGHTS.speedBonus +
      stats.crit * POWER_WEIGHTS.crit +
      stats.combo * POWER_WEIGHTS.combo +
      stats.dodge * POWER_WEIGHTS.dodge +
      stats.stun * POWER_WEIGHTS.stun +
      stats.lifesteal * POWER_WEIGHTS.lifesteal +
      stats.counter * POWER_WEIGHTS.counter,
  );
}

const scratchStats = emptyStats();

/**
 * 把这件换上以后的战力（已考虑阶位加成和属性上限）。纯函数、不新建对象：AI 每次“想”都要对一堆掉落物算它。
 */
export function powerAfterReplace(f: Fighter, item: Item): number {
  return computePower(computeStatsInto(scratchStats, f.gear, f.realmLevel, slotIndex(item.slot), item));
}

/** “如果现在把这件换上会怎样”。纯计算，不改任何状态。 */
export function previewReplace(f: Fighter, item: Item): ReplacePreview {
  const i = slotIndex(item.slot);
  const equipped = f.gear[i]!;
  // 不直接用 f.stats / f.power：死人的 gear 已经清空而 stats 还留着死前的值，这里一律按 gear + 阶位现算。
  const statsBefore = computeStats(f.gear, f.realmLevel);
  const statsAfter = computeStatsInto(emptyStats(), f.gear, f.realmLevel, i, item);
  return {
    equipped,
    statsBefore,
    statsAfter,
    powerBefore: computePower(statsBefore),
    powerAfter: computePower(statsAfter),
    replaceExp: equipped === null ? 0 : DISMANTLE_EXP[equipped.rarity]!,
    dismantleExp: DISMANTLE_EXP[item.rarity]!,
  };
}

/** 换上以后战力严格变高才算“更好”。 */
export function isUpgrade(f: Fighter, item: Item): boolean {
  const before = computePower(computeStatsInto(scratchStats, f.gear, f.realmLevel));
  return powerAfterReplace(f, item) > before;
}

/**
 * 按 f.gear / f.realmLevel 重算 f.stats 和 f.power（原地写，不新建对象）。
 * 最大生命变了以后当前生命怎么办，看 hpMode：
 *  - 'add'（默认，升阶位用）：最大生命变多时当前生命加上差值（升级带一点回血，算奖励）；变少时截到上限。
 *  - 'ratio'（换装备用）：保持血量百分比不变（残血时换上一顶好头盔还是残血，不能把搜刮当成战斗中的回血手段；
 *    换成生命更少的装备时当前生命同比例减少，所以来回换也刷不出血）。
 */
export function refreshFighterStats(f: Fighter, hpMode: 'add' | 'ratio' = 'add'): void {
  const oldMax = f.stats.maxHp;
  const s = computeStatsInto(f.stats, f.gear, f.realmLevel);
  f.power = computePower(s);
  if (f.alive) {
    if (hpMode === 'ratio') {
      if (oldMax > 0 && s.maxHp !== oldMax) f.hp = (f.hp / oldMax) * s.maxHp;
    } else if (s.maxHp > oldMax) {
      f.hp += s.maxHp - oldMax;
    }
    if (f.hp > s.maxHp) f.hp = s.maxHp;
  }
}

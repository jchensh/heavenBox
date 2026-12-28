/**
 * 战力威名（纯逻辑）：把“战力”这个数字翻译成玩家一眼能懂的称号，越强威名越高。
 * 门槛不写死，全部从 assets/sim/config.ts 的数值表（FIGHTER_BASE / GEAR_TABLE / POWER_WEIGHTS）推出来。第 3 轮品质扩成 8 档后：
 *   新兵 = 光身；老兵 = 一身粗铁；勇将 = 一身霜银；英豪 = 一身辉金；传奇 = 一身星陨
 *  （都按“四件同品质、主属性取中心值、不算词条和阶位”的战力算，也就是隔一档品质升一段）。
 * 真实的战力还包含词条和阶位加成，所以实际会比“字面上那一身”更早到：一身辉金 / 龙血、阶位到骑士高阶的冠军大约就在“传奇”门口。
 * 有职业时按自己的职业各算一套（职业自带的加成和认主词条的加权都算进去）：不然光着身子就快到老兵了，捡第一件装备就升。只给自己看，不用和别人比。
 * 别人改了装备数值，这里的门槛会自动跟着变。
 *
 * 界面层只引入模拟层的“数值表和类型”，不引入它的规则代码（assets/sim/gear.ts 里还有改状态的函数，不该进页面）。
 * 所以“四件同品质”的战力在这里照着公式写了一遍，只用来定门槛；玩家自己的战力永远用引擎发来的数，不在界面里算。
 */
import { CLASS_IDS, CLASS_SYSTEM, CLASSES, FIGHTER_BASE, GEAR_TABLE, POWER_WEIGHTS, RARITY_COUNT } from '../sim/config.ts';
import type { ClassId, EquippedRarity } from '../sim/types.ts';

export const POWER_TIER_NAMES = ['新兵', '老兵', '勇将', '英豪', '传奇'] as const;

/** 四个部位都穿同一档品质（主属性取中心值、没有词条、扈从初阶）时的战力；-1 = 光身。公式同 config.POWER_WEIGHTS 的注释；有职业时同 sim/gear.ts 里带 classId 的那一支。 */
export function fullSetPower(rarity: EquippedRarity, classId?: ClassId): number {
  const at = (table: readonly number[]): number => (rarity === -1 ? 0 : (table[rarity] ?? 0));
  const atk = FIGHTER_BASE.atk + at(GEAR_TABLE.weapon.atk);
  const def = FIGHTER_BASE.def + at(GEAR_TABLE.armor.def);
  const maxHp = FIGHTER_BASE.maxHp + at(GEAR_TABLE.helmet.maxHp) + at(GEAR_TABLE.armor.maxHp) + at(GEAR_TABLE.boots.maxHp);
  const speedBonus = at(GEAR_TABLE.boots.speed);
  const sum = (a: number, hp: number, speed: number): number =>
    a * POWER_WEIGHTS.atk + def * POWER_WEIGHTS.def + hp / POWER_WEIGHTS.hpDivisor + speed * POWER_WEIGHTS.speedBonus;
  if (classId === undefined) return Math.round(sum(atk, maxHp, speedBonus));
  const { base, mainAffix, tierAt } = CLASSES[classId];
  const speed = Math.round((FIGHTER_BASE.speed + speedBonus) * (1 + base.speed) * 100) / 100 - FIGHTER_BASE.speed;
  const main = base.affix * POWER_WEIGHTS[mainAffix] * CLASS_SYSTEM.mainPowerFactor;
  const formed = CLASS_SYSTEM.tierPower[base.affix >= tierAt[1] ? 2 : base.affix >= tierAt[0] ? 1 : 0]!;
  return Math.round(sum(Math.round(atk * (1 + base.atk)), Math.round(maxHp * (1 + base.maxHp)), speed) + main + formed);
}

/** 能达到的战力范围：光身 ～ 全身最高品质。 */
export function attainablePowerRange(): { min: number; max: number } {
  return { min: fullSetPower(-1), max: fullSetPower((RARITY_COUNT - 1) as EquippedRarity) };
}

/** 第 i 段（1 起）对应“一身哪一档品质”：在 0 ～ 倒数第二档之间均匀取（8 档品质、5 个威名时是 0 / 2 / 4 / 6）。 */
export function tierRarity(tierIndex: number): EquippedRarity {
  const steps = POWER_TIER_NAMES.length - 1;
  if (tierIndex <= 0) return -1;
  const top = Math.max(0, RARITY_COUNT - 2);
  const r = steps <= 1 ? top : Math.round(((Math.min(steps, tierIndex) - 1) * top) / (steps - 1));
  return Math.min(RARITY_COUNT - 1, r) as EquippedRarity;
}

/** 各威名的起点战力（下标同 POWER_TIER_NAMES，严格递增，第 0 个是光身战力）。 */
export function derivePowerTierThresholds(classId?: ClassId): number[] {
  const steps = POWER_TIER_NAMES.length - 1;
  const out = [fullSetPower(-1, classId)];
  for (let i = 1; i <= steps; i++) {
    let value = fullSetPower(tierRarity(i), classId);
    // 防御：数值表被改得不单调时，仍保证门槛严格递增。
    const prev = out[i - 1]!;
    if (!(value > prev)) value = prev + 1;
    out.push(value);
  }
  return out;
}

/** 没有职业时的门槛。 */
export const POWER_TIER_THRESHOLDS: readonly number[] = derivePowerTierThresholds();

const CLASS_THRESHOLDS: ReadonlyMap<ClassId, readonly number[]> = new Map(CLASS_IDS.map((id) => [id, derivePowerTierThresholds(id)]));

/** 自己该用哪一套门槛；没有职业就是原来那一套。 */
export function classPowerTierThresholds(classId: ClassId | undefined): readonly number[] {
  return (classId === undefined ? undefined : CLASS_THRESHOLDS.get(classId)) ?? POWER_TIER_THRESHOLDS;
}

export interface PowerTierInfo {
  /** 威名下标 0～4。 */
  index: number;
  name: string;
  /** 下一段的名字和起点；已是最高段时为 null。 */
  nextName: string | null;
  nextAt: number | null;
  /** 离下一段还差多少战力（最高段为 0）。 */
  remaining: number;
  /** 本段内的进度 0～1（最高段恒为 1）。 */
  progress: number;
}

export function powerTierInfo(power: number, thresholds: readonly number[] = POWER_TIER_THRESHOLDS): PowerTierInfo {
  const p = Number.isFinite(power) ? power : 0;
  let index = 0;
  for (let i = 1; i < thresholds.length; i++) if (p >= thresholds[i]!) index = i;
  const name = POWER_TIER_NAMES[index] ?? POWER_TIER_NAMES[0];
  const nextAt = thresholds[index + 1];
  if (nextAt === undefined) return { index, name, nextName: null, nextAt: null, remaining: 0, progress: 1 };
  const floor = thresholds[index]!;
  const progress = Math.min(1, Math.max(0, (p - floor) / (nextAt - floor)));
  return { index, name, nextName: POWER_TIER_NAMES[index + 1] ?? null, nextAt, remaining: Math.max(0, Math.ceil(nextAt - p)), progress };
}

/** 威名徽章下面那行小字。 */
export function tierNextText(info: PowerTierInfo): string {
  return info.nextName === null ? '已达最高威名' : `距「${info.nextName}」还差 ${info.remaining}`;
}

export function tierUpText(info: Pick<PowerTierInfo, 'name'>): string {
  return `威名晋升「${info.name}」！`;
}

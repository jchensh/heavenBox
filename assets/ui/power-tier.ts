/**
 * 战力段位（纯逻辑）：把“战力”这个数字翻译成玩家一眼能懂的称号，穿上好装备就升段。
 * 门槛不写死，全部从 assets/sim/config.ts 的数值表（FIGHTER_BASE / GEAR_TABLE / POWER_WEIGHTS）推出来：
 *   凡人 = 光身；勇士 = 全身白装；精英 = 全身绿装；传说 = 全身蓝装；天神 = 蓝装和紫装的正中间（大约半身紫装）。
 * 别人改了装备数值，这里的门槛会自动跟着变。
 *
 * 界面层只引入模拟层的“数值表和类型”，不引入它的规则代码（assets/sim/gear.ts 里还有改状态的函数，不该进页面）。
 * 所以战力公式在这里照着写了一遍；__tests__/power-tier.test.ts 会拿它和模拟层的 computeStats / computePower 逐档核对，
 * 模拟层的公式一改，那个测试就会报错提醒同步。
 */
import { FIGHTER_BASE, GEAR_TABLE, POWER_WEIGHTS, RARITY_COUNT } from '../sim/config.ts';
import type { EquippedRarity } from '../sim/types.ts';

export const POWER_TIER_NAMES = ['凡人', '勇士', '精英', '传说', '天神'] as const;

/** 四个部位都穿同一档品质时的战力；-1 = 光身。公式同 assets/sim/gear.ts。 */
export function fullSetPower(rarity: EquippedRarity): number {
  const at = (table: readonly number[]): number => (rarity === -1 ? 0 : (table[rarity] ?? 0));
  const atk = FIGHTER_BASE.atk + at(GEAR_TABLE.weapon.atk);
  const def = FIGHTER_BASE.def + at(GEAR_TABLE.armor.def);
  const maxHp = FIGHTER_BASE.maxHp + at(GEAR_TABLE.helmet.maxHp) + at(GEAR_TABLE.armor.maxHp) + at(GEAR_TABLE.boots.maxHp);
  const speedBonus = at(GEAR_TABLE.boots.speed);
  return Math.round(atk * POWER_WEIGHTS.atk + def * POWER_WEIGHTS.def + maxHp / POWER_WEIGHTS.hpDivisor + speedBonus * POWER_WEIGHTS.speedBonus);
}

/** 能达到的战力范围：光身 ～ 全身最高品质。 */
export function attainablePowerRange(): { min: number; max: number } {
  return { min: fullSetPower(-1), max: fullSetPower((RARITY_COUNT - 1) as EquippedRarity) };
}

/**
 * 各段位的起点战力（下标同 POWER_TIER_NAMES，严格递增，第 0 个是光身战力）。
 * 中间的门槛 = 全身某一档品质的战力；最高段 = 倒数第二档和最高档的正中间。
 */
export function derivePowerTierThresholds(): number[] {
  const steps = POWER_TIER_NAMES.length - 1;
  const { min, max } = attainablePowerRange();
  const out = [min];
  for (let i = 1; i <= steps; i++) {
    const rarity = Math.min(i - 1, RARITY_COUNT - 1) as EquippedRarity;
    let value = i < steps ? fullSetPower(rarity) : Math.round((fullSetPower((RARITY_COUNT - 2) as EquippedRarity) + max) / 2);
    // 防御：数值表被改得不单调时，仍保证门槛严格递增。
    const prev = out[i - 1]!;
    if (!(value > prev)) value = prev + 1;
    out.push(value);
  }
  return out;
}

export const POWER_TIER_THRESHOLDS: readonly number[] = derivePowerTierThresholds();

export interface PowerTierInfo {
  /** 段位下标 0～4。 */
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

/** 段位徽章下面那行小字。 */
export function tierNextText(info: PowerTierInfo): string {
  return info.nextName === null ? '已达最高段位' : `距「${info.nextName}」还差 ${info.remaining}`;
}

export function tierUpText(info: Pick<PowerTierInfo, 'name'>): string {
  return `战力晋升「${info.name}」！`;
}

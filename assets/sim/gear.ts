/**
 * 装备 → 属性 → 战力 的换算。全是纯函数。
 */
import { FIGHTER_BASE, GEAR_TABLE, POWER_WEIGHTS, SLOTS } from './config.ts';
import type { EquippedRarity, Fighter, Item, Slot, Stats } from './types.ts';

/** 部位在 gear 数组里的下标（顺序同 SLOTS）。 */
export function slotIndex(slot: Slot): number {
  return SLOTS.indexOf(slot);
}

/** 基础属性 + 身上四件装备 = 最终属性。 */
export function computeStats(gear: Fighter['gear']): Stats {
  let maxHp: number = FIGHTER_BASE.maxHp;
  let atk: number = FIGHTER_BASE.atk;
  let def: number = FIGHTER_BASE.def;
  let speed: number = FIGHTER_BASE.speed;
  const weapon = gear[0];
  const helmet = gear[1];
  const armor = gear[2];
  const boots = gear[3];
  if (weapon !== -1) atk += GEAR_TABLE.weapon.atk[weapon];
  if (helmet !== -1) maxHp += GEAR_TABLE.helmet.maxHp[helmet];
  if (armor !== -1) {
    def += GEAR_TABLE.armor.def[armor];
    maxHp += GEAR_TABLE.armor.maxHp[armor];
  }
  if (boots !== -1) {
    speed += GEAR_TABLE.boots.speed[boots];
    maxHp += GEAR_TABLE.boots.maxHp[boots];
  }
  return { maxHp, atk, def, speed };
}

/** 战力 = 攻击×2 + 防御×2 + 最大生命÷5 +（移速−基础移速）×50，四舍五入。 */
export function computePower(stats: Stats): number {
  return Math.round(
    stats.atk * POWER_WEIGHTS.atk +
      stats.def * POWER_WEIGHTS.def +
      stats.maxHp / POWER_WEIGHTS.hpDivisor +
      (stats.speed - FIGHTER_BASE.speed) * POWER_WEIGHTS.speedBonus,
  );
}

/** 拾取规则：只有比身上同部位品质“严格更高”才算更好。 */
export function isUpgrade(gear: Fighter['gear'], item: Item): boolean {
  return item.rarity > gear[slotIndex(item.slot)];
}

/**
 * 给玩家换上一件装备并刷新属性/战力；返回被换下来的品质（-1 = 原来没穿）。
 * 最大生命变多时，当前生命同步加上差值（穿上头盔不会让血条比例突然变低太多）。
 */
export function equipItem(f: Fighter, item: Item): EquippedRarity {
  const i = slotIndex(item.slot);
  const replaced = f.gear[i];
  f.gear[i] = item.rarity;
  refreshFighterStats(f);
  return replaced;
}

/** 按当前 gear 重新算 stats 和 power（原地写，不新建对象）。 */
export function refreshFighterStats(f: Fighter): void {
  const oldMax = f.stats.maxHp;
  const s = computeStats(f.gear);
  f.stats.maxHp = s.maxHp;
  f.stats.atk = s.atk;
  f.stats.def = s.def;
  f.stats.speed = s.speed;
  f.power = computePower(s);
  if (f.alive) {
    if (s.maxHp > oldMax) f.hp += s.maxHp - oldMax;
    if (f.hp > s.maxHp) f.hp = s.maxHp;
  }
}

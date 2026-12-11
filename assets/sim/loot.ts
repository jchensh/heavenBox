/**
 * 掉落物：怪物/玩家死亡时散落在尸体周围；玩家走近自动捡“比身上更好”的。
 */
import { FIGHTER_RADIUS, LOOT_PICKUP_RADIUS, MONSTER_TIERS, RARITY_COUNT, SLOTS } from './config.ts';
import { equipItem, isUpgrade } from './gear.ts';
import { clampToMap, resolveObstacles } from './movement.ts';
import { nextFloat, nextInt, nextRange } from './rng.ts';
import type { Fighter, MatchState, Monster, Rarity, Slot } from './types.ts';

/** 掉落物离尸体的距离范围（米）。 */
const SCATTER_MIN = 0.8;
const SCATTER_MAX = 2.6;

const scratch = { x: 0, z: 0 };

/** 在 (x,z) 附近掉一件装备：随机散开，不会掉进障碍物里或地图外。 */
export function dropItem(state: MatchState, x: number, z: number, slot: Slot, rarity: Rarity): void {
  const angle = nextFloat(state) * Math.PI * 2;
  const dist = nextRange(state, SCATTER_MIN, SCATTER_MAX);
  scratch.x = x + Math.sin(angle) * dist;
  scratch.z = z + Math.cos(angle) * dist;
  // 当成一个比人略大的圆挤出障碍物，保证人走得到。
  resolveObstacles(state.map, scratch, FIGHTER_RADIUS + 0.3);
  clampToMap(scratch, FIGHTER_RADIUS + 0.3);
  const id = state.loot.length;
  const item = { slot, rarity };
  state.loot.push({ id, alive: true, x: scratch.x, z: scratch.z, item });
  state.events.push({ type: 'loot-drop', lootId: id, item: { slot, rarity }, x: scratch.x, z: scratch.z });
}

/** 按权重抽一个品质。 */
function rollRarity(state: MatchState, weights: readonly number[]): Rarity {
  let roll = nextFloat(state);
  let last = 0;
  for (let r = 0; r < RARITY_COUNT; r++) {
    const w = weights[r]!;
    if (w <= 0) continue;
    last = r;
    if (roll < w) return r as Rarity;
    roll -= w;
  }
  return last as Rarity;
}

/**
 * 怪物死亡掉落：先按档位的 dropChance 判定掉不掉；掉的话件数和品质概率看档位，部位随机。
 * （怪多了以后不是每只都掉，装备成长才不会一下子到顶。）
 */
export function dropMonsterLoot(state: MatchState, m: Monster): void {
  const cfg = MONSTER_TIERS[m.tier - 1]!;
  if (cfg.dropChance < 1 && nextFloat(state) >= cfg.dropChance) return;
  for (let i = 0; i < cfg.dropCount; i++) {
    const slot = SLOTS[nextInt(state, SLOTS.length)]!;
    const rarity = rollRarity(state, cfg.dropRarityWeights);
    dropItem(state, m.x, m.z, slot, rarity);
  }
}

/** 玩家死亡：身上的装备全部掉在原地，身上清空。 */
export function dropFighterGear(state: MatchState, f: Fighter): void {
  for (let i = 0; i < SLOTS.length; i++) {
    const rarity = f.gear[i]!;
    if (rarity < 0) continue;
    dropItem(state, f.x, f.z, SLOTS[i]!, rarity as Rarity);
    f.gear[i] = -1;
  }
}

/** 自动拾取：走到掉落物旁边，且它比身上同部位品质严格更高，才捡起并换上；否则留在地上。 */
export function stepLootPickup(state: MatchState): void {
  const loot = state.loot;
  const fighters = state.fighters;
  const r2 = LOOT_PICKUP_RADIUS * LOOT_PICKUP_RADIUS;
  for (let i = 0; i < loot.length; i++) {
    const l = loot[i]!;
    if (!l.alive) continue;
    // 多人同时够得着时，离得最近的人捡到。
    let best = -1;
    let bestD2 = r2;
    for (let j = 0; j < fighters.length; j++) {
      const f = fighters[j]!;
      if (!f.alive) continue;
      const dx = f.x - l.x;
      const dz = f.z - l.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > bestD2) continue;
      if (!isUpgrade(f.gear, l.item)) continue;
      if (d2 < bestD2 || best < 0) {
        best = j;
        bestD2 = d2;
      }
    }
    if (best < 0) continue;
    const f = fighters[best]!;
    l.alive = false;
    // 换装前后的战力和属性都抄一份进事件（是拷贝，不是 f.stats 本身），HUD 用来播“变强了”的提示。
    const powerBefore = f.power;
    const s = f.stats;
    const statsBefore = { maxHp: s.maxHp, atk: s.atk, def: s.def, speed: s.speed };
    const replaced = equipItem(f, l.item);
    state.events.push({
      type: 'loot-pickup',
      lootId: l.id,
      fighterId: f.id,
      item: { slot: l.item.slot, rarity: l.item.rarity },
      replaced,
      // 现在的规则是“比身上好才捡”，所以捡起来的一定是穿上了。
      equipped: true,
      powerBefore,
      powerAfter: f.power,
      statsBefore,
      statsAfter: { maxHp: s.maxHp, atk: s.atk, def: s.def, speed: s.speed },
    });
  }
}

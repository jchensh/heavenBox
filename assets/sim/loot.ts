/**
 * 掉落：东西怎么出现在地上。
 *  - 怪物死亡：按档位掷出散件，散落在尸体周围（每件一根按品质上色的光柱）；
 *  - 玩家死亡：身上的装备全部装进一个遗物，放在他脚下。
 * 第 3 轮起没有任何自动拾取：怎么捡见 looting.ts。
 */
import { classOf } from './classes.ts';
import { BOSS_TIER, FIGHTER_RADIUS, MONSTER_TIERS, RARITY_COUNT, SLOTS } from './config.ts';
import { bossDropCount, bossDropRarityWeights } from './monsters.ts';
import { rollItem } from './items.ts';
import { clampToMap, resolveObstacles } from './movement.ts';
import { nextFloat, nextInt, nextRange } from './rng.ts';
import type { Fighter, Item, Loot, MatchState, Monster, Rarity } from './types.ts';

/** 掉落物离尸体的距离范围（米）。 */
const SCATTER_MIN = 0.8;
const SCATTER_MAX = 2.6;

const scratch = { x: 0, z: 0 };

/** 在 (x,z) 附近放一件散件：随机散开，不会掉进障碍物里或地图外。发 loot-drop。 */
export function dropItem(state: MatchState, x: number, z: number, item: Item, killerFighterId: number): Loot {
  const angle = nextFloat(state) * Math.PI * 2;
  const dist = nextRange(state, SCATTER_MIN, SCATTER_MAX);
  scratch.x = x + Math.sin(angle) * dist;
  scratch.z = z + Math.cos(angle) * dist;
  // 当成一个比人略大的圆挤出障碍物，保证人走得到。
  resolveObstacles(state.map, scratch, FIGHTER_RADIUS + 0.3);
  clampToMap(scratch, FIGHTER_RADIUS + 0.3);
  const loot: Loot = { id: state.loot.length, alive: true, x: scratch.x, z: scratch.z, item };
  state.loot.push(loot);
  state.events.push({ type: 'loot-drop', lootId: loot.id, item, x: loot.x, z: loot.z, killerFighterId });
  return loot;
}

/** 按权重抽一个品质。 */
export function rollRarity(state: MatchState, weights: readonly number[]): Rarity {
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
 * 首领的件数和品质概率还要看它是第几代（越往后件数越多、品质越高，见 config.ts 的 BOSS_GENERATION）。
 * 定向掉落：打死它的人有职业时，他的主词条更容易出。
 */
export function dropMonsterLoot(state: MatchState, m: Monster, killerFighterId: number): void {
  const cfg = MONSTER_TIERS[m.tier - 1]!;
  if (cfg.dropChance < 1 && nextFloat(state) >= cfg.dropChance) return;
  const isBoss = m.tier === BOSS_TIER;
  const count = isBoss ? bossDropCount(m.generation) : cfg.dropCount;
  const weights = isBoss ? bossDropRarityWeights(m.generation) : cfg.dropRarityWeights;
  const killer = state.fighters[killerFighterId];
  const favour = killer === undefined ? null : (classOf(killer)?.mainAffix ?? null);
  for (let i = 0; i < count; i++) {
    const slot = SLOTS[nextInt(state, SLOTS.length)]!;
    const rarity = rollRarity(state, weights);
    dropItem(state, m.x, m.z, rollItem(state, slot, rarity, favour), killerFighterId);
  }
}

/**
 * 玩家死亡：身上的装备全部装进一个遗物放在他脚下（不散开），gear 清成全 null（stats / power 不重算），发 bag-drop。
 * 返回遗物 id；身上一件都没有 → 不建包、不发事件，返回 -1。
 */
export function dropFighterBag(state: MatchState, f: Fighter): number {
  const items: Item[] = [];
  let best = 0;
  for (let i = 0; i < f.gear.length; i++) {
    const item = f.gear[i]!;
    if (item === null) continue;
    items.push(item);
    if (item.rarity > best) best = item.rarity;
    f.gear[i] = null;
  }
  if (items.length === 0) return -1;
  scratch.x = f.x;
  scratch.z = f.z;
  resolveObstacles(state.map, scratch, FIGHTER_RADIUS + 0.3);
  clampToMap(scratch, FIGHTER_RADIUS + 0.3);
  const id = state.bags.length;
  state.bags.push({ id, alive: true, x: scratch.x, z: scratch.z, ownerId: f.id, ownerName: f.name, items });
  state.events.push({ type: 'bag-drop', bagId: id, ownerId: f.id, itemCount: items.length, bestRarity: best as Rarity, x: scratch.x, z: scratch.z });
  return id;
}

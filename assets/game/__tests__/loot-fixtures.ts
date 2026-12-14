/**
 * 测试辅助（不是测试文件）：往一局模拟里直接摆散件 / 遗物、给人穿装备、拼伤害事件。
 * 直接写 state（位置精确、不消耗随机数），只在测试里这么干——正式运行里掉落只来自模拟层。
 */
import { baseItem, refreshFighterStats, slotIndex } from '../../sim/index.ts';
import type { Fighter, Item, Loot, LootBag, MatchState, Rarity, SimEvent, Slot } from '../../sim/types.ts';

type AttackEvent = Extract<SimEvent, { type: 'attack' }>;

/** 一条伤害事件：没写的战斗标记都是“没有”。 */
export function attackEvent(overrides: Partial<AttackEvent> = {}): AttackEvent {
  return {
    type: 'attack', attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: 1, damage: 50, x: 0, z: 0, skill: false,
    crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0, ...overrides,
  };
}

/** 一件标准件（主属性取中心值、没有词条），uid 从这一局的发号器取。 */
export function newItem(state: MatchState, slot: Slot, rarity: number): Item {
  const item = baseItem(slot, rarity as Rarity, state.nextItemUid);
  state.nextItemUid += 1;
  return item;
}

/** 在 (x, z) 精确地放一件散件。 */
export function placeLoot(state: MatchState, x: number, z: number, slot: Slot, rarity: number): Loot {
  const loot: Loot = { id: state.loot.length, alive: true, x, z, item: newItem(state, slot, rarity) };
  state.loot.push(loot);
  return loot;
}

/** 在 (x, z) 精确地放一个遗物，里面是给定的 [部位, 品质] 列表。 */
export function placeBag(state: MatchState, x: number, z: number, owner: Fighter, contents: readonly (readonly [Slot, number])[]): LootBag {
  const bag: LootBag = { id: state.bags.length, alive: true, x, z, ownerId: owner.id, ownerName: owner.name, items: contents.map(([slot, rarity]) => newItem(state, slot, rarity)) };
  state.bags.push(bag);
  return bag;
}

/** 给某人直接穿上一件标准件并重算属性。 */
export function wear(state: MatchState, f: Fighter, slot: Slot, rarity: number): Item {
  const item = newItem(state, slot, rarity);
  f.gear[slotIndex(slot)] = item;
  refreshFighterStats(f);
  return item;
}

/** 给某人穿上一整套同品质的标准件。 */
export function wearSet(state: MatchState, f: Fighter, rarity: number): void {
  for (const slot of ['weapon', 'helmet', 'armor', 'boots'] as const) wear(state, f, slot, rarity);
}

/**
 * 让一局安静下来：1～7 号不再由 AI 控制（没有输入 = 站着不动），并挪到离 0 号很远的地方，
 * 这样脚本化的搜刮过程不会被 AI 抢东西或打断。返回 0 号玩家。
 */
export function quiet(state: MatchState): Fighter {
  const self = state.fighters[0]!;
  state.fighters.forEach((f, i) => {
    if (i === 0) return;
    f.isBot = false;
    f.goal = 'human';
    // 沿着出生点那一圈的反方向摆开（远离 0 号，也远离内圈的怪）。
    f.x = -self.x + (i - 4) * 3;
    f.z = -self.z;
  });
  return self;
}

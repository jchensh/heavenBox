/** 测试用的示例数据：HudState（开局第 30 秒，8 人存活，自己满血、没装备、扈从初阶）、装备、对比窗口、头顶标签。 */
import type { HudClassState, HudLabel, HudLooting, HudLootPrompt, HudState, HudStatDelta } from '../../shared/royale-protocol.ts';
import type { Affix, Item, Rarity, Slot } from '../../sim/types.ts';

type DeepPartial<T> = { [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object | null ? DeepPartial<T[K]> : T[K] };

export function makeState(over: DeepPartial<HudState> = {}): HudState {
  const base: HudState = {
    type: 'br-hud',
    matchId: 1,
    phase: 'running',
    timeSec: 30,
    alive: 8,
    total: 8,
    mapRadius: 300,
    self: {
      alive: true, name: '玩家1', hp: 1000, maxHp: 1000, atk: 50, def: 0, speed: 7, power: 300,
      attrs: { crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 },
      gear: [null, null, null, null], exp: 0, realmLevel: 0, realmExpInto: 0, realmExpSpan: 50, realmProgress: 0,
      skillCd: [0, 0], stunned: false, kills: 0, monsterKills: 0,
      x: 0, z: 270, yaw: Math.PI, cameraYaw: Math.PI, outsideCircle: false, rank: 0, killedBy: '',
      autoDismantleBelow: 0, looting: null, lootPrompt: null,
    },
    circle: {
      cx: 0, cz: 0, radius: 300, toRadius: 240, phase: 0, totalPhases: 7, shrinking: false,
      secondsToNextChange: 90, damagePercentPerSecond: 1,
    },
    boss: { alive: true, generation: 1, hpFraction: 1, x: 0, z: 0, secondsToReturn: -1 },
    labels: [],
    lootLabels: [],
    minimap: { fighters: [], monsters: [], loot: [], bags: [] },
    result: null,
  };
  return {
    ...base,
    ...over,
    self: { ...base.self, ...(over.self ?? {}) },
    circle: { ...base.circle, ...(over.circle ?? {}) },
    minimap: { ...base.minimap, ...(over.minimap ?? {}) },
    boss: { ...base.boss, ...(over.boss ?? {}) },
    labels: (over.labels as HudLabel[] | undefined) ?? base.labels,
    result: over.result === undefined ? base.result : (over.result as HudState['result']),
  } as HudState;
}

export function makeLabel(over: Partial<HudLabel> = {}): HudLabel {
  return { kind: 'fighter', id: 1, name: '布兰德', sx: 0.5, sy: 0.5, dist: 10, hpFraction: 1, power: 300, targeted: false, realmLevel: 0, looting: false, stunned: false, ...over };
}

let nextUid = 1000;

/** 造一件装备：主属性按部位给一个简单的数，词条自己传。 */
export function makeItem(slot: Slot, rarity: Rarity, over: Partial<Item> = {}, affixes: Affix[] = []): Item {
  const main = { maxHp: 0, atk: 0, def: 0, speed: 0 };
  if (slot === 'weapon') main.atk = 20 + rarity * 30;
  else if (slot === 'helmet') main.maxHp = 200 + rarity * 200;
  else if (slot === 'armor') Object.assign(main, { def: 12 + rarity * 10, maxHp: 100 + rarity * 100 });
  else Object.assign(main, { speed: 0.3 + rarity * 0.2, maxHp: 100 + rarity * 100 });
  return { uid: nextUid++, slot, rarity, main, affixes, score: 100 + rarity * 50, ...over };
}

export function zeroDelta(over: Partial<HudStatDelta> = {}): HudStatDelta {
  return { maxHp: 0, atk: 0, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0, ...over };
}

/** 造一个对比窗口：默认地上一件紫晶武器（暴击 4.5%），身上空，替换后战力 +132。 */
export function makeLooting(over: Partial<HudLooting> = {}): HudLooting {
  return {
    sourceKind: 'loot', sourceId: 7, bagOwner: '',
    item: makeItem('weapon', 3, { uid: 501, score: 177 }, [{ kind: 'crit', value: 0.045 }]),
    equipped: null,
    delta: zeroDelta({ atk: 110, crit: 0.045 }),
    powerNow: 300, powerAfter: 432, powerDelta: 132,
    replaceExp: 0, dismantleExp: 42, remaining: 0, handled: 0, ready: true, underAttack: false,
    ...over,
  };
}

export function makePrompt(over: Partial<HudLootPrompt> = {}): HudLootPrompt {
  return { sourceKind: 'loot', rarity: 3, slot: 'weapon', bagOwner: '', count: 1, bestRarity: 3, willAutoDismantle: false, ...over };
}

/** 造一份职业面板：默认裁锋、流派一级（暴击 23.8%，再 6.2% 到二级）、战意六成、什么都没在放。 */
export function makeClass(over: Partial<HudClassState> = {}): HudClassState {
  return {
    id: 'cleaver', tier: 1, mainValue: 0.238, nextTierAt: 0.3, ultUnlocked: true, fury: 0.6, ultReady: false,
    dashCharges: 1, dashMax: 1, nextChargeSec: 0, casting: null, pips: { value: 0, max: 3, ready: false }, shield: 0, effects: [], ...over,
  };
}

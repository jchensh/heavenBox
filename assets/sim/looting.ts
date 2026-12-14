/**
 * 搜刮：站在掉落物 / 遗物旁边按 F 打开对比窗口，只有“替换 / 分解”两个选择。全部规则见 CONTRACT-R3.md 第 3 节。
 *  - 游戏不暂停；窗口开着时不能移动 / 普攻 / 放技能，一有“新的”移动输入就关窗；挨打不关窗。
 *  - 两个人看同一件：谁先选谁拿到，另一个人收到 loot-taken-by-other 并自动跳到下一件。
 *  - 品质低于自动分解门槛的装备按 F 时当场分解，不开窗口。
 * 这些全部由 FighterInput 驱动、状态存在 Fighter.looting 里，所以是确定的、可存档的。
 */
import {
  AUTO_DISMANTLE_MAX,
  BOT_LOOT_DECISION_SECONDS,
  DISMANTLE_EXP,
  LOOT_HUMAN_DECISION_GUARD_SECONDS,
  LOOT_INTERACT_RADIUS,
  LOOT_KEEP_RADIUS,
  TICKS_PER_SECOND,
} from './config.ts';
import { copyStats, refreshFighterStats, slotIndex } from './gear.ts';
import { grantExp } from './realm.ts';
import { nextInt } from './rng.ts';
import type { EquippedRarity, Fighter, FighterInput, Item, LootReach, LootSourceKind, LootTarget, MatchState } from './types.ts';

const HUMAN_GUARD_TICKS = Math.round(LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND);
const BOT_DECISION_MIN_TICKS = Math.round(BOT_LOOT_DECISION_SECONDS.min * TICKS_PER_SECOND);
const BOT_DECISION_MAX_TICKS = Math.round(BOT_LOOT_DECISION_SECONDS.max * TICKS_PER_SECOND);
const INTERACT_R2 = LOOT_INTERACT_RADIUS * LOOT_INTERACT_RADIUS;
const KEEP_R2 = LOOT_KEEP_RADIUS * LOOT_KEEP_RADIUS;

/** “最近的一件”的查找结果（每次查找重写的临时草稿）。 */
const pick = { kind: 'loot' as LootSourceKind, id: -1, d2: 0 };

/**
 * 找够得着的（LOOT_INTERACT_RADIUS 内）最近的散件 / 遗物，写进 pick；一个都没有返回 false。
 * 距离相同：散件优先于遗物，再相同取 id 小的（两个循环都用“严格更近才换”保证）。
 */
function pickNearest(state: MatchState, f: Fighter): boolean {
  let bestD2 = Infinity;
  let found = false;
  const loot = state.loot;
  for (let i = 0; i < loot.length; i++) {
    const l = loot[i]!;
    if (!l.alive) continue;
    const dx = l.x - f.x;
    const dz = l.z - f.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > INTERACT_R2 || d2 >= bestD2) continue;
    bestD2 = d2;
    pick.kind = 'loot';
    pick.id = i;
    found = true;
  }
  const bags = state.bags;
  for (let i = 0; i < bags.length; i++) {
    const b = bags[i]!;
    if (!b.alive || b.items.length === 0) continue;
    const dx = b.x - f.x;
    const dz = b.z - f.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > INTERACT_R2 || d2 >= bestD2) continue;
    bestD2 = d2;
    pick.kind = 'bag';
    pick.id = i;
    found = true;
  }
  pick.d2 = bestD2;
  return found;
}

/** f 的窗口里正在看的那件；没开窗口（或那件已经不在了）为 null。纯函数。 */
export function currentLootItem(state: MatchState, f: Fighter): Item | null {
  const L = f.looting;
  if (L === null) return null;
  if (L.sourceKind === 'loot') {
    const l = state.loot[L.sourceId];
    return l !== undefined && l.alive && l.item.uid === L.itemUid ? l.item : null;
  }
  const b = state.bags[L.sourceId];
  if (b === undefined || !b.alive) return null;
  for (let i = 0; i < b.items.length; i++) if (b.items[i]!.uid === L.itemUid) return b.items[i]!;
  return null;
}

/** 某个人此刻“够得着”的全部掉落（散件 + 遗物里的每一件）。纯函数。 */
export function lootReach(state: MatchState, f: Fighter): LootReach {
  let count = 0;
  let best = -1;
  const loot = state.loot;
  for (let i = 0; i < loot.length; i++) {
    const l = loot[i]!;
    if (!l.alive) continue;
    const dx = l.x - f.x;
    const dz = l.z - f.z;
    if (dx * dx + dz * dz > INTERACT_R2) continue;
    count++;
    if (l.item.rarity > best) best = l.item.rarity;
  }
  const bags = state.bags;
  for (let i = 0; i < bags.length; i++) {
    const b = bags[i]!;
    if (!b.alive) continue;
    const dx = b.x - f.x;
    const dz = b.z - f.z;
    if (dx * dx + dz * dz > INTERACT_R2) continue;
    for (let k = 0; k < b.items.length; k++) {
      count++;
      if (b.items[k]!.rarity > best) best = b.items[k]!.rarity;
    }
  }
  let nearest: LootTarget | null = null;
  if (pickNearest(state, f)) {
    const distance = Math.sqrt(pick.d2);
    if (pick.kind === 'loot') {
      nearest = { sourceKind: 'loot', sourceId: pick.id, item: loot[pick.id]!.item, distance, ownerName: '' };
    } else {
      const b = bags[pick.id]!;
      nearest = { sourceKind: 'bag', sourceId: pick.id, item: b.items[0]!, distance, ownerName: b.ownerName };
    }
  }
  return { count, nearest, bestRarity: best as EquippedRarity };
}

/** 关窗并发 loot-close（f 没在搜刮时什么都不做）。 */
export function closeLooting(state: MatchState, f: Fighter, reason: 'moved' | 'done' | 'dead' | 'out-of-reach'): void {
  if (f.looting === null) return;
  f.looting = null;
  state.events.push({ type: 'loot-close', fighterId: f.id, reason });
}

/** 把一件装备从地上 / 包里拿走（散件 alive = false；遗物从 items 删掉，删空了 alive = false）。 */
function removeItem(state: MatchState, kind: LootSourceKind, id: number, uid: number): void {
  if (kind === 'loot') {
    state.loot[id]!.alive = false;
    return;
  }
  const b = state.bags[id]!;
  for (let i = 0; i < b.items.length; i++) {
    if (b.items[i]!.uid === uid) {
      b.items.splice(i, 1);
      break;
    }
  }
  if (b.items.length === 0) b.alive = false;
}

/** by 把 item 处理掉了：通知其他正在看同一件的人（“已被拿走”），并让他们各自跳到下一件。 */
function notifyOthers(state: MatchState, by: Fighter, item: Item, kind: LootSourceKind, id: number): void {
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === by || !o.alive || o.looting === null || o.looting.itemUid !== item.uid) continue;
    state.events.push({ type: 'loot-taken-by-other', fighterId: o.id, byFighterId: by.id, item });
    advance(state, o, false, false, kind === 'bag' ? id : -1);
  }
}

/**
 * “找下一件”：按 F、或处理完一件之后都走这里。
 *  first = true：按 F 新开的窗口；moving = 按 F 的这一步是否带着移动输入（决定 moveArmed 的初值）。
 *  preferBagId ≥ 0：刚处理的是这个遗物，它还有东西就先把它搜刮完。
 */
function advance(state: MatchState, f: Fighter, first: boolean, moving: boolean, preferBagId: number): void {
  const tick = state.tick;
  /** 窗口还没开的时候（按 F 之后一路自动分解）已经处理了几件。 */
  let autoHandled = 0;
  for (;;) {
    let kind: LootSourceKind;
    let id: number;
    let item: Item;
    const prefer = preferBagId >= 0 ? state.bags[preferBagId] : undefined;
    let usePrefer = false;
    if (prefer !== undefined && prefer.alive && prefer.items.length > 0) {
      const dx = prefer.x - f.x;
      const dz = prefer.z - f.z;
      usePrefer = dx * dx + dz * dz <= INTERACT_R2;
    }
    if (usePrefer) {
      kind = 'bag';
      id = preferBagId;
      item = prefer!.items[0]!;
    } else if (pickNearest(state, f)) {
      kind = pick.kind;
      id = pick.id;
      item = kind === 'loot' ? state.loot[id]!.item : state.bags[id]!.items[0]!;
    } else {
      // 一件都没有了：窗口原来开着就关掉；原来就没开（全被自动分解了 / 根本够不着）就什么都不发。
      closeLooting(state, f, 'done');
      return;
    }

    if (item.rarity < f.autoDismantleBelow) {
      // 低于自动分解门槛：当场分解，不等、不开窗口。
      removeItem(state, kind, id, item.uid);
      if (f.looting !== null) f.looting.handled++;
      else autoHandled++;
      const exp = DISMANTLE_EXP[item.rarity]!;
      state.events.push({ type: 'loot-dismantle', fighterId: f.id, sourceKind: kind, sourceId: id, item, exp, auto: true });
      grantExp(state, f, exp, 'dismantle');
      notifyOthers(state, f, item, kind, id);
      preferBagId = kind === 'bag' ? id : -1;
      continue;
    }

    // 把窗口定在这一件上。
    const think = f.isBot
      ? BOT_DECISION_MIN_TICKS + nextInt(state, BOT_DECISION_MAX_TICKS - BOT_DECISION_MIN_TICKS + 1)
      : HUMAN_GUARD_TICKS;
    const L = f.looting;
    if (L === null) {
      f.looting = {
        sourceKind: kind,
        sourceId: id,
        itemUid: item.uid,
        windowOpenTick: tick,
        itemTick: tick,
        decideTick: tick + think,
        moveArmed: !moving,
        lastHitTick: -1,
        handled: autoHandled,
      };
    } else {
      L.sourceKind = kind;
      L.sourceId = id;
      L.itemUid = item.uid;
      L.itemTick = tick;
      L.decideTick = tick + think;
    }
    // 搜刮期间不出手：目标当场清掉（画面层据此停掉攻击动作）。
    f.targetKind = 'none';
    f.targetId = -1;
    state.events.push({ type: 'loot-open', fighterId: f.id, sourceKind: kind, sourceId: id, itemUid: item.uid, first });
    return;
  }
}

/** 结算“替换 / 分解”。调用前已确认窗口开着、到了 decideTick。 */
function resolveChoice(state: MatchState, f: Fighter, choice: 'replace' | 'dismantle'): void {
  const L = f.looting!;
  const item = currentLootItem(state, f);
  const kind = L.sourceKind;
  const id = L.sourceId;
  if (item === null) {
    // 正常不会发生（别人拿走时已经让我跳到下一件了）；保险起见直接找下一件。
    advance(state, f, false, false, kind === 'bag' ? id : -1);
    return;
  }
  removeItem(state, kind, id, item.uid);
  if (choice === 'replace') {
    const i = slotIndex(item.slot);
    const replaced = f.gear[i]!;
    const powerBefore = f.power;
    const statsBefore = copyStats(f.stats);
    f.gear[i] = item;
    // 换装备保持血量百分比（不是把多出来的最大生命直接加到当前生命上）：搜刮不能当成挨打时的回血手段。
    refreshFighterStats(f, 'ratio');
    const expGained = replaced === null ? 0 : DISMANTLE_EXP[replaced.rarity]!;
    state.events.push({
      type: 'loot-replace', fighterId: f.id, sourceKind: kind, sourceId: id, item, replaced, expGained,
      powerBefore, powerAfter: f.power, statsBefore, statsAfter: copyStats(f.stats),
    });
    // 旧装备当场分解成余烬（直接消失，不掉在地上）；部位原来是空的就没有余烬。
    if (replaced !== null) grantExp(state, f, expGained, 'replace');
  } else {
    const exp = DISMANTLE_EXP[item.rarity]!;
    state.events.push({ type: 'loot-dismantle', fighterId: f.id, sourceKind: kind, sourceId: id, item, exp, auto: false });
    grantExp(state, f, exp, 'dismantle');
  }
  L.handled++;
  notifyOthers(state, f, item, kind, id);
  advance(state, f, false, false, kind === 'bag' ? id : -1);
}

/**
 * 每步在“玩家移动”之前调用一次，处理全部搜刮输入。
 * 从第 tick % 人数 号开始轮一圈（和出手一样轮换，同一步两个人抢同一件时不偏向 id 小的）。
 */
export function stepLooting(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
  const fighters = state.fighters;
  const n = fighters.length;
  const offset = state.tick % n;
  for (let k = 0; k < n; k++) {
    const i = (k + offset) % n;
    const f = fighters[i]!;
    if (!f.alive) continue;
    const input = inputs[i];
    if (input === undefined) {
      // 没有输入 = 不动：只需要给开着的窗口“上膛”和检查距离。
      if (f.looting !== null) stepOpenWindow(state, f, false, 'none');
      continue;
    }

    // 1. 设置：自动分解门槛。
    const below = input.autoDismantleBelow;
    if (below !== undefined) {
      let v = Math.floor(below);
      if (!(v >= 0)) v = 0;
      if (v > AUTO_DISMANTLE_MAX) v = AUTO_DISMANTLE_MAX;
      f.autoDismantleBelow = v;
    }

    // 坏数据（NaN）当成没有移动输入，和 movement.ts 的处理一致。
    const mx = input.moveX;
    const mz = input.moveZ;
    const moving = mx === mx && mz === mz && mx - mx === 0 && mz - mz === 0 && (mx !== 0 || mz !== 0);

    if (f.looting !== null) {
      const choice = input.lootChoice;
      stepOpenWindow(state, f, moving, choice === 'replace' || choice === 'dismantle' ? choice : 'none');
    } else if (input.interact === true && f.stunTicks === 0 && f.dashTicks === 0) {
      // 3. 窗口没开：按 F → 找够得着的最近一件。
      advance(state, f, true, moving, -1);
    }
  }
}

/** 2. 窗口开着的人这一步的处理：距离检查 → 移动关窗 → 结算选择。 */
function stepOpenWindow(state: MatchState, f: Fighter, moving: boolean, choice: 'none' | 'replace' | 'dismantle'): void {
  const L = f.looting!;
  const src = L.sourceKind === 'loot' ? state.loot[L.sourceId] : state.bags[L.sourceId];
  if (src === undefined) {
    closeLooting(state, f, 'done');
    return;
  }
  const dx = src.x - f.x;
  const dz = src.z - f.z;
  if (dx * dx + dz * dz > KEEP_R2) {
    closeLooting(state, f, 'out-of-reach');
    return;
  }
  if (!moving) L.moveArmed = true;
  else if (L.moveArmed) {
    // 这一步照常移动（窗口已经关了，movement.ts 不再拦）。
    closeLooting(state, f, 'moved');
    return;
  }
  if (choice !== 'none' && state.tick >= L.decideTick) resolveChoice(state, f, choice);
}

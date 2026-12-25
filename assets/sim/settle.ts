/**
 * 搜刮的结算：选“替换”或“分解”以后，人身上发生的全部变化（装备、余烬、阶位、属性、战力）。
 *  - settleChoice：真的结算（looting.ts 在玩家选定的那一步调用）；
 *  - previewChoice：结算预演（对比窗口用）——抄一个替身，让替身走一遍 settleChoice，再看它变成了什么样。
 * 两条路是同一个函数，所以“预览的数”和“真按下去得到的数”不可能不一样；以后改结算规则也只改这一处。
 */
import { DISMANTLE_EXP } from './config.ts';
import { copyStats, refreshFighterStats, slotIndex } from './gear.ts';
import { grantExp } from './realm.ts';
import type { ChoicePreview, Fighter, Gear, Item, LootSourceKind, MatchState, SimEvent } from './types.ts';

/** 结算要往外发的事件写到哪里：真结算 = 对局状态；预演 = 用完就扔的空列表。 */
type EventSink = Pick<MatchState, 'events'>;

/**
 * 结算一件装备，只改 f 自己并往 out 发事件；把装备从地上 / 包里拿走、通知别人、跳到下一件由调用方负责。
 *  - 替换：穿上 item，换下来的旧装备当场分解成余烬（不掉在地上；部位原来是空的就没有余烬）；
 *  - 分解：item 直接变成余烬。
 * 余烬够了会当场升阶位（可能连升几层），所以两个选择都可能改变战力。
 */
export function settleChoice(out: EventSink, f: Fighter, item: Item, choice: 'replace' | 'dismantle', kind: LootSourceKind, id: number): void {
  if (choice === 'dismantle') {
    const exp = DISMANTLE_EXP[item.rarity]!;
    out.events.push({ type: 'loot-dismantle', fighterId: f.id, sourceKind: kind, sourceId: id, item, exp, auto: false });
    grantExp(out, f, exp, 'dismantle');
    return;
  }
  const i = slotIndex(item.slot);
  const replaced = f.gear[i]!;
  const powerBefore = f.power;
  const statsBefore = copyStats(f.stats);
  const tierBefore = f.cls.tier;
  f.gear[i] = item;
  // 换装备保持血量百分比（不是把多出来的最大生命直接加到当前生命上）：搜刮不能当成挨打时的回血手段。
  refreshFighterStats(f, 'ratio');
  const expGained = replaced === null ? 0 : DISMANTLE_EXP[replaced.rarity]!;
  out.events.push({
    type: 'loot-replace', fighterId: f.id, sourceKind: kind, sourceId: id, item, replaced, expGained,
    powerBefore, powerAfter: f.power, statsBefore, statsAfter: copyStats(f.stats),
  });
  // 流派只看六个属性，升阶位不动它们，所以只有换装备会变。
  if (f.cls.tier !== tierBefore) out.events.push({ type: 'style-tier', fighterId: f.id, from: tierBefore, to: f.cls.tier });
  if (replaced !== null) grantExp(out, f, expGained, 'replace');
}

/**
 * “如果现在选 choice，最后会变成什么样”。不改 f、不发事件、不消耗随机数。
 * 只算手上这一件：选完以后窗口跳到下一件，如果下一件低于自动分解门槛会接着被分解，那份余烬不算在这里。
 */
export function previewChoice(f: Fighter, item: Item, choice: 'replace' | 'dismantle'): ChoicePreview {
  // 结算会改的东西都换成替身自己的一份：装备栏、属性（余烬、阶位、战力、生命是数字，抄过来就是独立的）。
  const double: Fighter = { ...f, gear: [...f.gear] as Gear, stats: copyStats(f.stats), cls: { ...f.cls } };
  const events: SimEvent[] = [];
  settleChoice({ events }, double, item, choice, 'loot', -1);
  return {
    exp: double.exp - f.exp,
    realmBefore: f.realmLevel,
    realmAfter: double.realmLevel,
    powerBefore: f.power,
    powerAfter: double.power,
    statsAfter: double.stats,
  };
}

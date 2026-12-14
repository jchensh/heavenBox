/**
 * 搜刮的交互规则（looting.ts）：按 F 开窗、替换 / 分解、自动跳下一件、移动关窗、挨打不关窗、
 * 两个人抢同一件、遗物分几次搜刮、自动分解门槛。全部由 FighterInput 驱动。
 */
import { describe, expect, it } from 'vitest';
import {
  AUTO_DISMANTLE_DEFAULT,
  DISMANTLE_EXP,
  LOOT_HUMAN_DECISION_GUARD_SECONDS,
  LOOT_INTERACT_RADIUS,
  LOOT_KEEP_RADIUS,
  REALMS,
  TICKS_PER_SECOND,
} from '../config.ts';
import { killFighter } from '../damage.ts';
import { refreshFighterStats } from '../gear.ts';
import { baseItem } from '../items.ts';
import { currentLootItem, lootReach } from '../looting.ts';
import { stepMatch } from '../match.ts';
import type { FighterInput, MatchState, SimEvent } from '../types.ts';
import { arena, equipBase, inp, placeLoot } from './helpers.ts';

const GUARD = Math.round(LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND);
const F = inp({ interact: true });
const REPLACE = inp({ lootChoice: 'replace' });
const DISMANTLE = inp({ lootChoice: 'dismantle' });

/** 推进 n 步（0 号用同一份输入），把这期间的事件都收集起来。 */
function run(state: MatchState, n: number, input: FighterInput = inp(), others: (FighterInput | undefined)[] = []): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepMatch(state, [input, ...others]);
    events.push(...state.events);
  }
  return events;
}
/** 0 号按 F 开窗，并等过防误触时间。 */
function openAndWait(state: MatchState): SimEvent[] {
  const events = run(state, 1, F);
  events.push(...run(state, GUARD));
  return events;
}
const types = (events: SimEvent[]) => events.map((e) => e.type);

describe('按 F 开窗', () => {
  it('够得着的范围内什么都没有：按 F 没反应', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + LOOT_INTERACT_RADIUS + 0.2, f.z, baseItem('weapon', 2, 1));
    expect(run(state, 1, F)).toEqual([]);
    expect(f.looting).toBeNull();
    expect(lootReach(state, f)).toEqual({ count: 0, nearest: null, bestRarity: -1 });
  });

  it('对最近的一件开窗：发 loot-open(first)，状态记在 Fighter.looting 里', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const far = placeLoot(state, f.x + 2.5, f.z, baseItem('helmet', 1, 1));
    const near = placeLoot(state, f.x - 1, f.z, baseItem('weapon', 2, 2));
    const reach = lootReach(state, f);
    expect(reach.count).toBe(2);
    expect(reach.bestRarity).toBe(2);
    expect(reach.nearest).toMatchObject({ sourceKind: 'loot', sourceId: near.id, item: near.item, ownerName: '' });
    expect(reach.nearest!.distance).toBeCloseTo(1, 6);
    const events = run(state, 1, F);
    expect(events).toEqual([{ type: 'loot-open', fighterId: 0, sourceKind: 'loot', sourceId: near.id, itemUid: 2, first: true }]);
    expect(f.looting).toEqual({
      sourceKind: 'loot', sourceId: near.id, itemUid: 2, windowOpenTick: 1, itemTick: 1, decideTick: 1 + GUARD,
      moveArmed: true, lastHitTick: -1, handled: 0,
    });
    expect(currentLootItem(state, f)).toBe(near.item);
    expect(far.alive).toBe(true);
    // 窗口已经开着时再按 F 没有任何效果。
    expect(run(state, 3, F)).toEqual([]);
    expect(f.looting!.itemUid).toBe(2);
  });

  it('距离一样时散件优先于遗物，再一样取 id 小的', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const victim = state.fighters[1]!;
    equipBase(victim, 'armor', 4, 9);
    victim.x = f.x + 2;
    victim.z = f.z;
    killFighter(state, victim, 'circle', -1);
    expect(lootReach(state, f).nearest).toMatchObject({ sourceKind: 'bag', sourceId: 0, ownerName: victim.name });
    const a = placeLoot(state, f.x - 2, f.z, baseItem('weapon', 0, 1));
    placeLoot(state, f.x, f.z + 2, baseItem('weapon', 0, 2));
    expect(lootReach(state, f).nearest).toMatchObject({ sourceKind: 'loot', sourceId: a.id });
    expect(lootReach(state, f).count).toBe(3);
  });

  it('眩晕中、冲刺中不能开窗', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 2, 1));
    f.stunTicks = 10;
    run(state, 5, F);
    expect(f.looting).toBeNull();
    run(state, 6);
    expect(f.stunTicks).toBe(0);
    // 冲刺中按 F 没用；冲刺结束后（还在够得着的范围里）才行。
    const loot = placeLoot(state, f.x + 9, f.z, baseItem('helmet', 2, 2));
    state.loot[0]!.alive = false;
    run(state, 1, inp({ moveX: 1, dash: true }));
    expect(f.dashTicks).toBeGreaterThan(0);
    run(state, 3, F);
    expect(f.looting).toBeNull();
    while (f.dashTicks > 0) run(state, 1);
    expect(Math.hypot(f.x - loot.x, f.z - loot.z)).toBeLessThan(LOOT_INTERACT_RADIUS);
    run(state, 1, F);
    expect(f.looting).not.toBeNull();
  });
});

describe('替换 / 分解', () => {
  it('防误触：刚显示出来的 0.2 秒内不接受选择', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 2, 1));
    run(state, 1, F);
    expect(run(state, GUARD - 1, REPLACE)).toEqual([]);
    expect(f.gear[0]).toBeNull();
    expect(types(run(state, 1, REPLACE))).toEqual(['loot-replace', 'loot-close']);
    expect(f.gear[0]!.uid).toBe(1);
  });

  it('替换到空部位：穿上、战力上涨、没有余烬；东西从地上消失；够得着的没了就关窗(done)', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const loot = placeLoot(state, f.x + 1, f.z, baseItem('weapon', 3, 1));
    openAndWait(state);
    const events = run(state, 1, REPLACE);
    expect(events).toEqual([
      {
        type: 'loot-replace', fighterId: 0, sourceKind: 'loot', sourceId: loot.id, item: loot.item, replaced: null, expGained: 0,
        powerBefore: 300, powerAfter: 300 + loot.item.score,
        statsBefore: expect.objectContaining({ atk: 50 }), statsAfter: expect.objectContaining({ atk: 50 + loot.item.main.atk }),
      },
      { type: 'loot-close', fighterId: 0, reason: 'done' },
    ]);
    expect(loot.alive).toBe(false);
    expect(f.gear[0]).toBe(loot.item);
    expect(f.power).toBe(300 + loot.item.score);
    expect(f.exp).toBe(0);
    expect(f.looting).toBeNull();
  });

  it('替换掉旧装备：旧的当场分解成余烬（不掉在地上），事件顺序 loot-replace → exp-gain → realm-up → loot-close', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const old = equipBase(f, 'weapon', 5, 50);
    expect(DISMANTLE_EXP[5]).toBeGreaterThanOrEqual(REALMS[1]!.expRequired);
    const loot = placeLoot(state, f.x + 1, f.z, baseItem('weapon', 6, 1));
    openAndWait(state);
    const events = run(state, 1, REPLACE);
    expect(types(events).slice(0, 3)).toEqual(['loot-replace', 'exp-gain', 'realm-up']);
    expect(events[events.length - 1]).toEqual({ type: 'loot-close', fighterId: 0, reason: 'done' });
    const replace = events[0]!;
    const firstUp = events[2]!;
    if (replace.type !== 'loot-replace' || firstUp.type !== 'realm-up') throw new Error('事件类型不对');
    expect(replace.replaced).toBe(old);
    expect(replace.expGained).toBe(DISMANTLE_EXP[5]);
    // loot-replace 只反映“换装备”这一下；升阶位的变化在 realm-up 里，两者首尾相接。
    expect(replace.powerAfter).toBe(firstUp.powerBefore);
    expect(replace.statsAfter).toEqual(firstUp.statsBefore);
    expect(events[1]).toMatchObject({ type: 'exp-gain', amount: DISMANTLE_EXP[5], source: 'replace' });
    expect(f.exp).toBe(DISMANTLE_EXP[5]);
    expect(f.gear[0]).toBe(loot.item);
    expect(state.loot.filter((l) => l.alive).length).toBe(0);
    expect(state.bags.length).toBe(0);
  });

  it('残血时替换不回血：换装备保持血量百分比（多了、少了最大生命都一样），满血换上还是满血', () => {
    const state = arena();
    const f = state.fighters[0]!;
    equipBase(f, 'helmet', 0, 50);
    f.hp = f.stats.maxHp * 0.1;
    placeLoot(state, f.x + 1, f.z, baseItem('helmet', 7, 1));
    openAndWait(state);
    const oldMax = f.stats.maxHp;
    run(state, 1, REPLACE);
    expect(f.gear[1]!.uid).toBe(1);
    expect(f.stats.maxHp).toBeGreaterThan(oldMax * 2);
    expect(f.hp / f.stats.maxHp).toBeCloseTo(0.1, 6);
    // 再换回一顶生命少的：百分比还是不变（来回换刷不出血）。
    // （把余烬放在离下一层还远的地方，免得换下来的旧头盔分解后刚好升阶位——升阶位是另一条规则，会带一点回血。）
    f.exp = REALMS[5]!.expRequired;
    f.realmLevel = 5;
    refreshFighterStats(f);
    expect(REALMS[6]!.expRequired - f.exp).toBeGreaterThan(DISMANTLE_EXP[7]);
    placeLoot(state, f.x + 1, f.z, baseItem('helmet', 2, 2));
    openAndWait(state);
    f.hp = f.stats.maxHp * 0.6;
    run(state, 1, REPLACE);
    expect(f.gear[1]!.uid).toBe(2);
    expect(f.hp / f.stats.maxHp).toBeCloseTo(0.6, 6);
    // 满血换上更好的：还是满血。
    f.hp = f.stats.maxHp;
    placeLoot(state, f.x + 1, f.z, baseItem('helmet', 5, 3));
    openAndWait(state);
    run(state, 1, REPLACE);
    expect(f.gear[1]!.uid).toBe(3);
    expect(f.hp).toBe(f.stats.maxHp);
  });

  it('分解：地上这件变成余烬，身上不变', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const mine = equipBase(f, 'helmet', 2, 50);
    const loot = placeLoot(state, f.x + 1, f.z, baseItem('helmet', 0, 1));
    openAndWait(state);
    const events = run(state, 1, DISMANTLE);
    expect(events).toEqual([
      { type: 'loot-dismantle', fighterId: 0, sourceKind: 'loot', sourceId: loot.id, item: loot.item, exp: DISMANTLE_EXP[0], auto: false },
      { type: 'exp-gain', fighterId: 0, amount: DISMANTLE_EXP[0], source: 'dismantle', exp: DISMANTLE_EXP[0], realmLevel: 0 },
      { type: 'loot-close', fighterId: 0, reason: 'done' },
    ]);
    expect(f.gear[1]).toBe(mine);
    expect(loot.alive).toBe(false);
  });

  it('处理完一件，够得着的还有 → 窗口自动跳到下一件（loot-open first=false），每件各有自己的防误触时间', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 2, 1));
    placeLoot(state, f.x + 2, f.z, baseItem('helmet', 2, 2));
    placeLoot(state, f.x - 2.5, f.z, baseItem('boots', 2, 3));
    expect(lootReach(state, f).count).toBe(3);
    openAndWait(state);
    const openTick = f.looting!.windowOpenTick;
    // 一直按着“替换”：每件都要等过防误触时间才生效，不会一下子把三件都处理掉。
    const first = run(state, 1, REPLACE);
    expect(types(first)).toEqual(['loot-replace', 'loot-open']);
    expect(first[1]).toMatchObject({ itemUid: 2, first: false });
    expect(f.looting).toMatchObject({ itemUid: 2, handled: 1, windowOpenTick: openTick, itemTick: state.tick, decideTick: state.tick + GUARD });
    expect(run(state, GUARD - 1, REPLACE)).toEqual([]);
    expect(types(run(state, 1, REPLACE))).toEqual(['loot-replace', 'loot-open']);
    expect(lootReach(state, f).count).toBe(1);
    run(state, GUARD);
    expect(types(run(state, 1, DISMANTLE))).toEqual(['loot-dismantle', 'exp-gain', 'loot-close']);
    expect(f.gear.map((g) => g?.uid ?? 0)).toEqual([1, 2, 0, 0]);
    expect(f.exp).toBe(DISMANTLE_EXP[2]);
  });
});

describe('搜刮的风险：游戏不暂停', () => {
  it('窗口开着时：不能移动的同时不普攻、不能冲刺 / 钢刃回旋（冷却不会被消耗）', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const enemy = state.fighters[1]!;
    enemy.x = f.x + 2;
    enemy.z = f.z;
    placeLoot(state, f.x - 1, f.z, baseItem('weapon', 2, 1));
    run(state, 1, F);
    const x = f.x;
    // 开着窗口按技能：一概无效。对面那个人（真人、站着不动）会打我，我不会还手。
    const events = run(state, 3 * TICKS_PER_SECOND, inp({ dash: true, whirlwind: true }));
    expect(f.looting).not.toBeNull();
    expect(f.x).toBe(x);
    expect(f.skillCdTicks).toEqual([0, 0]);
    expect(f.targetKind).toBe('none');
    const mine = events.filter((e) => e.type === 'attack' && e.attackerId === 0);
    const theirs = events.filter((e) => e.type === 'attack' && e.attackerId === 1 && e.targetId === 0);
    expect(mine.length).toBe(0);
    expect(theirs.length).toBeGreaterThanOrEqual(3);
    expect(events.some((e) => e.type === 'dash' || e.type === 'whirlwind')).toBe(false);
  });

  it('挨打不关窗，只记下 lastHitTick（玩家打的、怪打的都算；凋零风暴不算）', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const enemy = state.fighters[1]!;
    placeLoot(state, f.x - 1, f.z, baseItem('weapon', 2, 1));
    run(state, 1, F);
    // 凋零风暴掉血：不算挨打。
    state.circle.radius = 1;
    const hp0 = f.hp;
    run(state, 30);
    expect(f.hp).toBeLessThan(hp0);
    expect(f.looting!.lastHitTick).toBe(-1);
    state.circle.radius = 300;
    enemy.x = f.x + 2;
    enemy.z = f.z;
    const hp = f.hp;
    run(state, 1);
    expect(f.hp).toBeLessThan(hp);
    expect(f.looting).not.toBeNull();
    expect(f.looting!.lastHitTick).toBe(state.tick);
    // 怪打的也算。
    enemy.x = -200;
    enemy.z = -150;
    const hitTick = state.tick;
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    Object.assign(wolf, { alive: true, hp: wolf.maxHp, x: f.x + 1.5, z: f.z, homeX: f.x + 1.5, homeZ: f.z, attackCdTicks: 0 });
    run(state, 2);
    expect(f.looting!.lastHitTick).toBeGreaterThan(hitTick);
    expect(f.looting!.itemUid).toBe(1);
  });

  it('一动就关窗（moved）：关窗那一步照常移动，没处理的东西留在地上', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const loot = placeLoot(state, f.x + 1, f.z, baseItem('weapon', 2, 1));
    run(state, 3, F);
    const x = f.x;
    const events = run(state, 1, inp({ moveZ: 1 }));
    expect(events).toEqual([{ type: 'loot-close', fighterId: 0, reason: 'moved' }]);
    expect(f.looting).toBeNull();
    expect(f.z).toBeGreaterThan(0);
    expect(f.x).toBe(x);
    expect(loot.alive).toBe(true);
    expect(f.gear[0]).toBeNull();
    // 关窗那一步带着的选择不生效。
    run(state, 1, F);
    run(state, GUARD);
    expect(types(run(state, 1, inp({ moveX: -1, lootChoice: 'replace' })))).toEqual(['loot-close']);
    expect(loot.alive).toBe(true);
  });

  it('按 F 时还按着方向键：窗口照开、人站住；一直按着不会关窗，松开再按才关', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 2, f.z, baseItem('weapon', 2, 1));
    const events = run(state, 1, inp({ moveX: 1, interact: true }));
    expect(types(events)).toEqual(['loot-open']);
    expect(f.looting!.moveArmed).toBe(false);
    const x = f.x;
    expect(run(state, 20, inp({ moveX: 1 }))).toEqual([]);
    expect(f.x).toBe(x);
    expect(f.looting).not.toBeNull();
    run(state, 1);
    expect(f.looting!.moveArmed).toBe(true);
    expect(types(run(state, 1, inp({ moveX: 1 })))).toEqual(['loot-close']);
    expect(f.x).toBeGreaterThan(x);
  });

  it('被挤出 4.5 米以外：窗口自动关（out-of-reach）', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 2, 1));
    run(state, 1, F);
    f.x -= LOOT_KEEP_RADIUS;
    expect(run(state, 1)).toEqual([{ type: 'loot-close', fighterId: 0, reason: 'out-of-reach' }]);
  });

  it('开着窗口被打死：先关窗（dead），再是死亡和遗物', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const enemy = state.fighters[1]!;
    equipBase(f, 'helmet', 1, 50);
    placeLoot(state, f.x - 1, f.z, baseItem('weapon', 2, 1));
    run(state, 1, F);
    enemy.x = f.x + 2;
    enemy.z = f.z;
    f.hp = 1;
    const events = run(state, 1);
    expect(types(events)).toEqual(['attack', 'loot-close', 'fighter-death', 'bag-drop']);
    expect(events[1]).toEqual({ type: 'loot-close', fighterId: 0, reason: 'dead' });
    expect(f.looting).toBeNull();
    expect(state.loot[0]!.alive).toBe(true);
  });

  it('眩晕中不能开窗，但已经开着的窗口照样能选', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 2, 1));
    openAndWait(state);
    f.stunTicks = 30;
    expect(types(run(state, 1, REPLACE))).toEqual(['loot-replace', 'loot-close']);
  });
});

describe('两个人搜刮同一件', () => {
  function contested() {
    const state = arena();
    const a = state.fighters[0]!;
    const b = state.fighters[1]!;
    b.x = a.x + 4;
    b.z = a.z;
    // 两人中间放一件；另外在 b 脚边再放一件只有 b 够得着的。
    const shared = placeLoot(state, a.x + 2, a.z, baseItem('weapon', 1, 1));
    const extra = placeLoot(state, b.x + 2, b.z, baseItem('helmet', 1, 2));
    return { state, a, b, shared, extra };
  }

  it('谁先选谁拿到；另一个人收到 loot-taken-by-other 并自动跳到下一件', () => {
    const { state, a, b, shared } = contested();
    stepMatch(state, [F, F]);
    expect(a.looting!.itemUid).toBe(1);
    expect(b.looting!.itemUid).toBe(1);
    run(state, GUARD);
    const events = run(state, 1, REPLACE);
    expect(events).toEqual([
      expect.objectContaining({ type: 'loot-replace', fighterId: 0 }),
      { type: 'loot-taken-by-other', fighterId: 1, byFighterId: 0, item: shared.item },
      { type: 'loot-open', fighterId: 1, sourceKind: 'loot', sourceId: 1, itemUid: 2, first: false },
      { type: 'loot-close', fighterId: 0, reason: 'done' },
    ]);
    expect(a.gear[0]).toBe(shared.item);
    expect(b.gear[0]).toBeNull();
    expect(b.looting).toMatchObject({ itemUid: 2, handled: 0, itemTick: state.tick });
  });

  it('别人拿走以后够不着别的了：窗口关掉（done）', () => {
    const { state, b, extra } = contested();
    extra.alive = false;
    stepMatch(state, [F, F]);
    run(state, GUARD);
    const events = run(state, 1, DISMANTLE);
    expect(types(events)).toEqual(['loot-dismantle', 'exp-gain', 'loot-taken-by-other', 'loot-close', 'loot-close']);
    expect(events[3]).toEqual({ type: 'loot-close', fighterId: 1, reason: 'done' });
    expect(b.looting).toBeNull();
  });

  it('同一步两个人都选：只有一个人拿到，而且不总是 id 小的（按步数轮换）', () => {
    const winners = new Set<number>();
    for (let extraSteps = 0; extraSteps < 8; extraSteps++) {
      const { state, a, b, shared } = contested();
      stepMatch(state, [F, F]);
      run(state, GUARD + extraSteps);
      stepMatch(state, [REPLACE, REPLACE]);
      expect(shared.alive).toBe(false);
      const got = [a, b].filter((f) => f.gear[0] === shared.item);
      expect(got.length).toBe(1);
      winners.add(got[0]!.id);
      expect(state.events.filter((e) => e.type === 'loot-replace').length).toBe(1);
      expect(state.events.filter((e) => e.type === 'loot-taken-by-other').length).toBe(1);
    }
    expect([...winners].sort()).toEqual([0, 1]);
  });
});

describe('遗物：一件一件搜刮，可以分几次', () => {
  function withBag() {
    const state = arena();
    const f = state.fighters[0]!;
    const victim = state.fighters[1]!;
    const weapon = equipBase(victim, 'weapon', 4, 61);
    const helmet = equipBase(victim, 'helmet', 3, 62);
    const boots = equipBase(victim, 'boots', 5, 63);
    victim.x = f.x + 1.5;
    victim.z = f.z;
    killFighter(state, victim, 'circle', -1);
    state.events.length = 0;
    return { state, f, victim, bag: state.bags[0]!, weapon, helmet, boots };
  }

  it('按 F 打开包里第一件；处理一件后走开，剩下的留在包里；回来接着搜刮；包空了就消失', () => {
    const { state, f, bag, weapon, helmet, boots } = withBag();
    expect(lootReach(state, f)).toMatchObject({ count: 3, bestRarity: 5 });
    const open = openAndWait(state);
    expect(open[0]).toEqual({ type: 'loot-open', fighterId: 0, sourceKind: 'bag', sourceId: 0, itemUid: 61, first: true });
    expect(currentLootItem(state, f)).toBe(weapon);
    const first = run(state, 1, REPLACE);
    expect(types(first)).toEqual(['loot-replace', 'loot-open']);
    expect(first[1]).toMatchObject({ sourceKind: 'bag', sourceId: 0, itemUid: 62, first: false });
    expect(bag.items).toEqual([helmet, boots]);
    // 走开：窗口关了，包里还有两件。
    run(state, 30, inp({ moveX: -1 }));
    expect(f.looting).toBeNull();
    expect(bag.alive).toBe(true);
    expect(bag.items.length).toBe(2);
    // 走回来接着搜刮。
    while (Math.hypot(f.x - bag.x, f.z - bag.z) > 1.5) run(state, 1, inp({ moveX: 1 }));
    openAndWait(state);
    expect(currentLootItem(state, f)).toBe(helmet);
    run(state, 1, DISMANTLE);
    expect(bag.items).toEqual([boots]);
    run(state, GUARD);
    const last = run(state, 1, REPLACE);
    expect(types(last)).toEqual(['loot-replace', 'loot-close']);
    expect(bag.items).toEqual([]);
    expect(bag.alive).toBe(false);
    expect(f.gear.map((g) => g?.uid ?? 0)).toEqual([61, 0, 0, 63]);
    expect(f.exp).toBe(DISMANTLE_EXP[3]);
    expect(lootReach(state, f).count).toBe(0);
  });

  it('一个包先搜刮完再去搜刮旁边更近的散件', () => {
    const { state, f, bag } = withBag();
    openAndWait(state);
    // 开窗以后才掉在脚边的一件散件（比包近）。
    placeLoot(state, f.x + 0.2, f.z, baseItem('armor', 1, 70));
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      seen.push(f.looting!.itemUid);
      run(state, 1, DISMANTLE);
      run(state, GUARD);
    }
    expect(seen).toEqual([61, 62, 63, 70]);
    expect(bag.alive).toBe(false);
    expect(f.looting).toBeNull();
  });

  it('两个人同时搜刮一个包：一人拿走第一件，另一人被告知并跳到包里的下一件', () => {
    const { state, f, bag, helmet } = withBag();
    const other = state.fighters[2]!;
    other.x = bag.x + 2.5;
    other.z = bag.z + 1;
    stepMatch(state, [F, undefined, F]);
    expect(other.looting!.itemUid).toBe(61);
    run(state, GUARD);
    const events = run(state, 1, REPLACE);
    expect(types(events)).toEqual(['loot-replace', 'loot-taken-by-other', 'loot-open', 'loot-open']);
    // 两个人现在看的都是包里的下一件（头盔），又是谁先选谁拿。
    expect(f.looting!.itemUid).toBe(62);
    expect(other.looting!.itemUid).toBe(62);
    for (let i = 0; i < GUARD; i++) stepMatch(state, []);
    stepMatch(state, [inp(), undefined, REPLACE]);
    expect(other.gear[1]).toBe(helmet);
    expect(f.looting!.itemUid).toBe(63);
  });
});

describe('自动分解门槛', () => {
  it('默认关；用输入修改，越界的值被截到 0～7', () => {
    const state = arena();
    const f = state.fighters[0]!;
    expect(AUTO_DISMANTLE_DEFAULT).toBe(0);
    expect(f.autoDismantleBelow).toBe(0);
    run(state, 1, inp({ autoDismantleBelow: 3 }));
    expect(f.autoDismantleBelow).toBe(3);
    run(state, 1, inp());
    expect(f.autoDismantleBelow).toBe(3);
    run(state, 1, inp({ autoDismantleBelow: 99 }));
    expect(f.autoDismantleBelow).toBe(7);
    run(state, 1, inp({ autoDismantleBelow: -4 }));
    expect(f.autoDismantleBelow).toBe(0);
    run(state, 1, inp({ autoDismantleBelow: 2.9 }));
    expect(f.autoDismantleBelow).toBe(2);
    run(state, 1, inp({ autoDismantleBelow: Number.NaN }));
    expect(f.autoDismantleBelow).toBe(0);
  });

  it('默认（关）时再低的品质也会开窗', () => {
    const state = arena();
    const f = state.fighters[0]!;
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 0, 1));
    expect(types(run(state, 1, F))).toEqual(['loot-open']);
  });

  it('低于门槛的：按 F 当场分解、不开窗口、不用等；这一步还能照常走路', () => {
    const state = arena();
    const f = state.fighters[0]!;
    run(state, 1, inp({ autoDismantleBelow: 3 }));
    const a = placeLoot(state, f.x + 1, f.z, baseItem('weapon', 0, 1));
    const b = placeLoot(state, f.x + 2, f.z, baseItem('helmet', 1, 2));
    const x = f.x;
    const events = run(state, 1, inp({ interact: true, moveZ: 1 }));
    expect(events).toEqual([
      { type: 'loot-dismantle', fighterId: 0, sourceKind: 'loot', sourceId: a.id, item: a.item, exp: DISMANTLE_EXP[0], auto: true },
      expect.objectContaining({ type: 'exp-gain', amount: DISMANTLE_EXP[0] }),
      { type: 'loot-dismantle', fighterId: 0, sourceKind: 'loot', sourceId: b.id, item: b.item, exp: DISMANTLE_EXP[1], auto: true },
      expect.objectContaining({ type: 'exp-gain', amount: DISMANTLE_EXP[1] }),
    ]);
    expect(f.looting).toBeNull();
    expect(f.exp).toBe(DISMANTLE_EXP[0] + DISMANTLE_EXP[1]);
    expect(f.z).toBeGreaterThan(0);
    expect(f.x).toBe(x);
  });

  it('一次 F：低于门槛的全部分解，窗口停在第一件不低于门槛的上面（handled 已经算上自动分解的）', () => {
    const state = arena();
    const f = state.fighters[0]!;
    run(state, 1, inp({ autoDismantleBelow: 3 }));
    placeLoot(state, f.x + 1, f.z, baseItem('weapon', 1, 1));
    placeLoot(state, f.x + 1.5, f.z, baseItem('weapon', 3, 2));
    placeLoot(state, f.x + 2, f.z, baseItem('boots', 0, 3));
    const events = run(state, 1, F);
    expect(types(events)).toEqual(['loot-dismantle', 'exp-gain', 'loot-open']);
    expect(f.looting).toMatchObject({ itemUid: 2, handled: 1 });
    run(state, GUARD);
    // 选完以后剩下的那件粗铁也是自动分解，然后什么都不剩，关窗。
    const after = run(state, 1, REPLACE);
    expect(types(after)).toEqual(['loot-replace', 'loot-dismantle', 'exp-gain', 'loot-close']);
    expect(after[1]).toMatchObject({ auto: true });
    expect(f.exp).toBe(DISMANTLE_EXP[1] + DISMANTLE_EXP[0]);
  });

  it('遗物里也一样：低于门槛的直接分解，别人正看着的那件被分解了会被告知', () => {
    const state = arena();
    const f = state.fighters[0]!;
    const watcher = state.fighters[2]!;
    const victim = state.fighters[1]!;
    equipBase(victim, 'weapon', 1, 61);
    const helmet = equipBase(victim, 'helmet', 4, 62);
    victim.x = f.x + 1.5;
    victim.z = f.z;
    killFighter(state, victim, 'circle', -1);
    watcher.x = victim.x + 2.5;
    watcher.z = victim.z + 1;
    stepMatch(state, [inp({ autoDismantleBelow: 2 }), undefined, F]);
    expect(watcher.looting!.itemUid).toBe(61);
    const events = run(state, 1, F);
    expect(types(events)).toEqual(['loot-dismantle', 'exp-gain', 'loot-taken-by-other', 'loot-open', 'loot-open']);
    expect(events[2]).toMatchObject({ fighterId: 2, byFighterId: 0 });
    expect(f.looting!.itemUid).toBe(62);
    expect(watcher.looting!.itemUid).toBe(62);
    expect(state.bags[0]!.items).toEqual([helmet]);
  });
});

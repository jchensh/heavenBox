/**
 * 搜刮的“输入 → 模拟 → HUD 消息”整条链（不建引擎实体）：
 * MatchDriver 把按键 / HUD 命令并成 0 号玩家的输入，模拟结算，hud-bridge / hud-loot 把结果组装成协议里的消息。
 * 覆盖：开窗 → 替换 → 自动跳下一件 → 分解 → 移动关窗；过期点击丢弃；两个人抢同一件；遗物分几次搜刮；
 * 自动分解门槛（设置进输入、跨局保留、AI 接管后重发）；升阶位播报；时间加速时按键只生效一次；掉落物小标签。
 */
import { describe, expect, it } from 'vitest';
import {
  AUTO_DISMANTLE_MAX, DISMANTLE_EXP, LOOT_HUMAN_DECISION_GUARD_SECONDS, LOOT_INTERACT_RADIUS, RARE_DROP_ANNOUNCE_RARITY, REALMS, TICKS_PER_SECOND,
} from '../../sim/config.ts';
import { lootReach, realmLevelForExp, refreshFighterStats, stepMatch } from '../../sim/index.ts';
import type { FighterInput, MatchState, SimEvent } from '../../sim/types.ts';
import type { HudEvent, HudState } from '../../shared/royale-protocol.ts';
import { buildHudState, selfLootEvent, toHudEvent } from '../hud-bridge.ts';
import { buildLootLabels, LOOT_LABEL_LIMIT, LOOT_LABEL_RANGE, statDelta } from '../hud-loot.ts';
import { clampAutoDismantle, MatchDriver, NO_INPUT } from '../match-driver.ts';
import { CAMERA_FOV, createCameraRig, stepCamera } from '../royale-camera.ts';
import { createProjector, type Projector } from '../screen-projection.ts';
import { newItem, placeBag, placeLoot, quiet, wear } from './loot-fixtures.ts';

const GUARD_TICKS = Math.round(LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND);
const flat = () => 0;
/** 一个什么都看得见的假投影（这里不关心屏幕位置）。 */
const anyProjector: Projector = () => ({ sx: 0.5, sy: 0.5, dist: 10, front: true, onScreen: true });

/** 一局安静的对局 + 收集这一路发给 HUD 的事件。 */
function session(seed = 31) {
  let n = 0;
  const driver = new MatchDriver(() => seed + n++);
  const self = quiet(driver.state);
  const hud: HudEvent[] = [];
  const sim: SimEvent[] = [];
  let dirtySteps = 0;
  const step = (input: Partial<FighterInput> = {}, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      let dirty = false;
      driver.step({ ...NO_INPUT, ...(i === 0 ? input : {}) }, {
        onEvent: (event, state) => {
          sim.push(event);
          if (selfLootEvent(event)) dirty = true;
          const message = toHudEvent(event, state, driver.matchId, anyProjector, flat);
          if (message !== null) hud.push(message);
        },
      });
      if (dirty) dirtySteps += 1;
    }
  };
  const state = (): HudState => buildHudState(driver.state, driver.matchId, 0, []);
  /** 走到窗口过了防误触时间为止（最多一秒）。 */
  const waitReady = () => {
    for (let i = 0; i < 60 && state().self.looting?.ready !== true; i += 1) step();
    expect(state().self.looting?.ready).toBe(true);
  };
  /** 只看搜刮相关的播报（升阶位、飘字等另算）。 */
  const loots = () => hud.filter((e) => e.kind.startsWith('loot'));
  const kinds = () => loots().map((e) => e.kind);
  return { driver, self, hud, sim, step, state, waitReady, loots, kinds, dirtySteps: () => dirtySteps };
}

describe('一次完整的搜刮：开窗 → 替换 → 下一件 → 分解 → 移动关窗', () => {
  it('没有自动拾取：站在掉落物上什么都不发生，只有“按 F”提示', () => {
    const s = session();
    const { self } = s;
    placeLoot(s.driver.state, self.x, self.z, 'weapon', 3);
    const power = self.power;
    s.step({}, 120);
    expect(self.gear).toEqual([null, null, null, null]);
    expect(self.power).toBe(power);
    expect(self.exp).toBe(0);
    expect(s.driver.state.loot[0]!.alive).toBe(true);
    expect(s.hud.filter((e) => e.kind.startsWith('loot'))).toEqual([]);
    const hud = s.state();
    expect(hud.self.looting).toBeNull();
    expect(hud.self.lootPrompt).toEqual({ sourceKind: 'loot', rarity: 3, slot: 'weapon', bagOwner: '', count: 1, bestRarity: 3, willAutoDismantle: false });
    expect(hud.minimap.loot).toEqual([Math.round(self.x * 10) / 10, Math.round(self.z * 10) / 10, 3]);
  });

  it('够不着（超过拾取距离）就没有提示，按 F 也没反应', () => {
    const s = session();
    placeLoot(s.driver.state, s.self.x + LOOT_INTERACT_RADIUS + 0.5, s.self.z, 'weapon', 3);
    expect(s.state().self.lootPrompt).toBeNull();
    s.step({ interact: true });
    expect(s.self.looting).toBeNull();
    expect(s.state().self.looting).toBeNull();
    expect(s.sim.some((e) => e.type === 'loot-open')).toBe(false);
  });

  it('整条链：HudState 的窗口内容和 HudEvent 一步步对得上', () => {
    const s = session();
    const { self } = s;
    const world = s.driver.state;
    const a = placeLoot(world, self.x + 1, self.z, 'weapon', 2);
    const b = placeLoot(world, self.x + 1.5, self.z, 'weapon', 0);
    const c = placeLoot(world, self.x + 2, self.z, 'armor', 1);
    expect(s.state().self.lootPrompt).toMatchObject({ rarity: 2, slot: 'weapon', count: 3, bestRarity: 2 });

    // ── 按 F：窗口开在最近的 A 上。
    s.step({ interact: true });
    expect(s.dirtySteps()).toBe(1);
    let hud = s.state();
    expect(hud.self.lootPrompt).toBeNull();
    const first = hud.self.looting!;
    expect(first).toMatchObject({ sourceKind: 'loot', sourceId: a.id, bagOwner: '', equipped: null, remaining: 2, handled: 0, ready: false, underAttack: false, replaceExp: 0, dismantleExp: DISMANTLE_EXP[2] });
    expect(first.item).toEqual(a.item);
    // 光身换上霜银武器：只有攻击涨，涨的就是这件的主属性；战力差 = 替换后 − 现在。
    expect(first.delta).toEqual({ maxHp: 0, atk: a.item.main.atk, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 });
    expect(first.powerNow).toBe(self.power);
    expect(first.powerDelta).toBe(first.powerAfter - first.powerNow);
    expect(first.powerDelta).toBeGreaterThan(0);

    // ── 防误触时间内按 1：不生效。
    s.step({ lootChoice: 'replace' });
    expect(self.gear[0]).toBeNull();
    s.waitReady();
    expect(self.looting!.itemUid).toBe(a.item.uid);

    // ── 替换：穿上 A，窗口自动跳到下一件 B。
    const powerBefore = self.power;
    s.step({ lootChoice: 'replace' });
    expect(self.gear[0]).toBe(a.item);
    expect(a.alive).toBe(false);
    const replaced = s.hud.at(-1)!;
    expect(replaced).toEqual({
      type: 'br-event', matchId: 1, kind: 'loot-replace', slot: 'weapon', rarity: 2, replaced: -1, item: a.item, old: null,
      powerBefore, powerAfter: self.power, delta: first.delta, expGained: 0,
    });
    expect(self.power).toBe(first.powerAfter);
    hud = s.state();
    const second = hud.self.looting!;
    expect(second.item).toEqual(b.item);
    expect(second.equipped).toEqual(a.item);
    expect(second).toMatchObject({ remaining: 1, handled: 1, ready: false, replaceExp: DISMANTLE_EXP[2], dismantleExp: DISMANTLE_EXP[0] });
    // B 是更差的粗铁武器：替换会掉战力，属性差是负的。
    expect(second.powerDelta).toBeLessThan(0);
    expect(second.delta.atk).toBe(b.item.main.atk - a.item.main.atk);
    expect(hud.self.gear[0]).toEqual(a.item);
    expect(hud.self.atk).toBe(self.stats.atk);

    // ── 分解 B：得到余烬，窗口跳到 C。
    s.waitReady();
    s.step({ lootChoice: 'dismantle' });
    expect(b.alive).toBe(false);
    expect(s.hud.at(-1)).toEqual({ type: 'br-event', matchId: 1, kind: 'loot-dismantle', slot: 'weapon', rarity: 0, exp: DISMANTLE_EXP[0], auto: false });
    expect(self.exp).toBe(DISMANTLE_EXP[0]);
    hud = s.state();
    expect(hud.self.exp).toBe(DISMANTLE_EXP[0]);
    expect(hud.self.realmExpInto).toBe(DISMANTLE_EXP[0]);
    expect(hud.self.realmExpSpan).toBe(REALMS[1]!.expRequired);
    expect(hud.self.realmProgress).toBeCloseTo(DISMANTLE_EXP[0] / REALMS[1]!.expRequired, 3);
    expect(hud.self.looting).toMatchObject({ sourceId: c.id, remaining: 0, handled: 2 });

    // ── 走开：窗口立刻关，没处理的 C 留在地上，谁都能捡。
    s.waitReady();
    s.step({ moveX: -1 });
    expect(self.looting).toBeNull();
    expect(s.hud.at(-1)).toEqual({ type: 'br-event', matchId: 1, kind: 'loot-close', reason: 'moved' });
    expect(c.alive).toBe(true);
    hud = s.state();
    expect(hud.self.looting).toBeNull();
    expect(hud.self.lootPrompt).toMatchObject({ rarity: 1, slot: 'armor', count: 1 });
    // 这一路的播报顺序；每一步“窗口变了”都要求立刻补发状态（开窗、替换、分解、关窗各一次）。
    expect(s.kinds()).toEqual(['loot-replace', 'loot-dismantle', 'loot-close']);
    expect(s.dirtySteps()).toBe(4);
  });

  it('最后一件处理完：窗口自己关（done），不需要移动', () => {
    const s = session();
    placeLoot(s.driver.state, s.self.x + 1, s.self.z, 'helmet', 1);
    s.step({ interact: true });
    s.waitReady();
    s.step({ lootChoice: 'replace' });
    expect(s.self.looting).toBeNull();
    expect(s.kinds()).toEqual(['loot-replace', 'loot-close']);
    expect(s.hud.at(-1)).toMatchObject({ kind: 'loot-close', reason: 'done' });
    expect(s.state().self.looting).toBeNull();
    expect(s.state().self.lootPrompt).toBeNull();
  });

  it('替换时旧装备分解成余烬：expGained = 旧装备的分解余烬，replaced = 旧品质，old = 旧装备', () => {
    const s = session();
    const old = wear(s.driver.state, s.self, 'weapon', 1);
    const next = placeLoot(s.driver.state, s.self.x + 1, s.self.z, 'weapon', 4);
    s.step({ interact: true });
    expect(s.state().self.looting).toMatchObject({ replaceExp: DISMANTLE_EXP[1], dismantleExp: DISMANTLE_EXP[4] });
    s.waitReady();
    s.step({ lootChoice: 'replace' });
    expect(s.hud[0]).toMatchObject({ kind: 'loot-replace', replaced: 1, rarity: 4, old, item: next.item, expGained: DISMANTLE_EXP[1] });
    expect(s.self.exp).toBe(DISMANTLE_EXP[1]);
  });

  it('窗口上两个按钮的“完整结果”（outcomes）= 真按下去以后的余烬、阶位、战力，晋升也算在内', () => {
    for (const choice of ['replace', 'dismantle'] as const) {
      const s = session();
      wear(s.driver.state, s.self, 'weapon', 4);
      // 差 1 点余烬就晋升骑士：两个选择都会触发。
      s.self.exp = REALMS[3]!.expRequired - 1;
      s.self.realmLevel = realmLevelForExp(s.self.exp);
      refreshFighterStats(s.self);
      placeLoot(s.driver.state, s.self.x + 1, s.self.z, 'weapon', 5);
      s.step({ interact: true });
      s.waitReady();
      const before = s.state().self;
      const promised = before.looting!.outcomes![choice];
      expect(promised.realmUps, choice).toBeGreaterThan(0);
      s.step({ lootChoice: choice });
      const after = s.state().self;
      expect({
        exp: after.exp - before.exp, realmLevel: after.realmLevel, realmUps: after.realmLevel - before.realmLevel,
        power: after.power, powerDelta: after.power - before.power,
      }, choice).toEqual(promised);
    }
  });

  it('窗口开着时挨打：窗口不关，underAttack 闪一会儿就灭', () => {
    const s = session();
    placeLoot(s.driver.state, s.self.x + 1, s.self.z, 'helmet', 1);
    s.step({ interact: true });
    s.self.looting!.lastHitTick = s.driver.state.tick;
    expect(s.state().self.looting!.underAttack).toBe(true);
    s.step({}, 20);
    expect(s.state().self.looting!.underAttack).toBe(true);
    s.step({}, 20);
    expect(s.state().self.looting).not.toBeNull();
    expect(s.state().self.looting!.underAttack).toBe(false);
  });
});

describe('HUD 命令进输入（和按键走同一条路）', () => {
  it('点“按 F 拾取”= 按一次 F；点按钮 = 按 1 / 2，但只认窗口里当前那件的 uid', () => {
    const s = session();
    const { driver, self } = s;
    const a = placeLoot(driver.state, self.x + 1, self.z, 'weapon', 2);
    const b = placeLoot(driver.state, self.x + 1.5, self.z, 'armor', 2);
    expect(driver.interactPending).toBe(false);
    driver.applyCommand({ type: 'br-command', kind: 'loot-interact' });
    expect(driver.interactPending).toBe(true);
    s.step();
    expect(driver.interactPending).toBe(false);
    expect(self.looting?.itemUid).toBe(a.item.uid);
    s.waitReady();
    // 过期的点击（uid 对不上）：丢弃，而且不会留到以后再生效。
    driver.applyCommand({ type: 'br-command', kind: 'loot-choice', choice: 'dismantle', itemUid: b.item.uid });
    s.step({}, 3);
    expect(a.alive).toBe(true);
    expect(self.looting?.itemUid).toBe(a.item.uid);
    // 对的 uid：生效。
    driver.applyCommand({ type: 'br-command', kind: 'loot-choice', choice: 'replace', itemUid: a.item.uid });
    s.step();
    expect(self.gear[0]).toBe(a.item);
    expect(self.looting?.itemUid).toBe(b.item.uid);
    // 连点两下“替换”：第二下带的还是 A 的 uid，窗口已经跳到 B → 丢弃，B 不会被稀里糊涂处理掉。
    driver.applyCommand({ type: 'br-command', kind: 'loot-choice', choice: 'replace', itemUid: a.item.uid });
    s.waitReady();
    s.step({}, 3);
    expect(b.alive).toBe(true);
    expect(self.gear[2]).toBeNull();
    // 键盘和点击同一步都有：以键盘为准。
    driver.applyCommand({ type: 'br-command', kind: 'loot-choice', choice: 'replace', itemUid: b.item.uid });
    s.step({ lootChoice: 'dismantle' });
    expect(b.alive).toBe(false);
    expect(self.gear[2]).toBeNull();
    expect(s.kinds()).toEqual(['loot-replace', 'loot-dismantle', 'loot-close']);
  });

  it('乱七八糟的命令不会把模拟弄坏', () => {
    const s = session();
    const { driver } = s;
    placeLoot(driver.state, s.self.x + 1, s.self.z, 'weapon', 2);
    driver.applyCommand({ type: 'br-command', kind: 'loot-choice', choice: 'eat' as never, itemUid: 1 });
    driver.applyCommand({ type: 'br-command', kind: 'loot-choice', choice: 'replace', itemUid: 'x' as never });
    driver.applyCommand({ type: 'br-command', kind: 'auto-dismantle', below: Number.NaN });
    driver.applyCommand({ type: 'br-command', kind: 'auto-dismantle', below: 'lots' as never });
    s.step({}, 5);
    expect(s.self.looting).toBeNull();
    expect(s.self.autoDismantleBelow).toBe(0);
    expect(driver.autoDismantleBelow).toBe(0);
    expect(clampAutoDismantle(99)).toBe(AUTO_DISMANTLE_MAX);
    expect(clampAutoDismantle(-3)).toBe(0);
    expect(clampAutoDismantle(2.6)).toBe(3);
  });

  it('时间加速 8 倍：一次 F / 一次选择只进第一个模拟步', () => {
    const s = session();
    const { driver, self } = s;
    driver.applyCommand({ type: 'br-command', kind: 'timescale', value: 8 });
    const items = [0, 1, 2].map((i) => placeLoot(driver.state, self.x + 1 + i * 0.4, self.z, 'weapon', 1));
    s.step({ interact: true });
    expect(driver.state.tick).toBe(8);
    expect(s.sim.filter((e) => e.type === 'loot-open').length).toBe(1);
    s.waitReady();
    // 一个固定步里走了 8 个模拟步，但“分解”只结算一件。
    s.step({ lootChoice: 'dismantle' });
    s.step({}, 4);
    expect(items.map((l) => l.alive)).toEqual([false, true, true]);
    expect(self.looting?.itemUid).toBe(items[1]!.item.uid);
    // 加速时按住方向键仍然每个模拟步都生效：窗口关掉。
    s.step({ moveX: 1 });
    expect(self.looting).toBeNull();
  });

  it('ui-pointer：记住指针是否在 HUD 可点区域上；新开一局复位', () => {
    const { driver } = session();
    expect(driver.uiPointerOver).toBe(false);
    driver.applyCommand({ type: 'br-command', kind: 'ui-pointer', over: 1 });
    expect(driver.uiPointerOver).toBe(true);
    driver.applyCommand({ type: 'br-command', kind: 'ui-pointer', over: 0 });
    expect(driver.uiPointerOver).toBe(false);
    driver.applyCommand({ type: 'br-command', kind: 'ui-pointer', over: 1 });
    driver.applyCommand({ type: 'br-command', kind: 'restart' });
    expect(driver.uiPointerOver).toBe(false);
  });
});

describe('自动分解门槛：玩家的设置，作为输入进模拟', () => {
  it('改设置后的下一步带进输入；之后不再带；低于门槛的按 F 直接分解不弹窗', () => {
    const s = session();
    const { driver, self } = s;
    const seen: (number | undefined)[] = [];
    const original = driver.composeInput.bind(driver);
    driver.composeInput = (input) => {
      const merged = original(input);
      seen.push(merged.autoDismantleBelow);
      return merged;
    };
    s.step({}, 3);
    // 每局的第一步带一次（默认 0 = 关），之后不带。
    expect(seen).toEqual([0, undefined, undefined]);
    driver.applyCommand({ type: 'br-command', kind: 'auto-dismantle', below: 3 });
    expect(self.autoDismantleBelow).toBe(0);
    s.step({}, 2);
    expect(seen.slice(3)).toEqual([3, undefined]);
    expect(self.autoDismantleBelow).toBe(3);
    expect(s.state().self.autoDismantleBelow).toBe(3);

    const junk = [placeLoot(driver.state, self.x + 1, self.z, 'weapon', 0), placeLoot(driver.state, self.x + 1.2, self.z, 'armor', 2)];
    const keep = placeLoot(driver.state, self.x + 1.4, self.z, 'boots', 3);
    expect(s.state().self.lootPrompt).toMatchObject({ willAutoDismantle: true, count: 3, bestRarity: 3 });
    s.step({ interact: true });
    // 两件低于门槛的当场分解（低调的 auto 播报），窗口直接开在第一件不低于门槛的上面。
    expect(junk.map((l) => l.alive)).toEqual([false, false]);
    expect(s.loots()).toEqual([
      { type: 'br-event', matchId: 1, kind: 'loot-dismantle', slot: 'weapon', rarity: 0, exp: DISMANTLE_EXP[0], auto: true },
      { type: 'br-event', matchId: 1, kind: 'loot-dismantle', slot: 'armor', rarity: 2, exp: DISMANTLE_EXP[2], auto: true },
    ]);
    expect(self.exp).toBe(DISMANTLE_EXP[0] + DISMANTLE_EXP[2]);
    expect(s.state().self.looting).toMatchObject({ sourceId: keep.id, handled: 2, remaining: 0 });
    expect(s.state().self.lootPrompt).toBeNull();
  });

  it('全是低于门槛的：按 F 全部分解，不开窗口也不发关窗', () => {
    const s = session();
    const { driver, self } = s;
    driver.applyCommand({ type: 'br-command', kind: 'auto-dismantle', below: 7 });
    s.step();
    for (let i = 0; i < 4; i += 1) placeLoot(driver.state, self.x + 1 + i * 0.3, self.z, 'helmet', i);
    s.step({ interact: true });
    expect(self.looting).toBeNull();
    expect(s.kinds()).toEqual(['loot-dismantle', 'loot-dismantle', 'loot-dismantle', 'loot-dismantle']);
    expect(driver.state.loot.every((l) => !l.alive)).toBe(true);
    expect(s.state().self.lootPrompt).toBeNull();
  });

  it('跨局保留：重开后第一步重新带进去；AI 接管期间不带，交还后再带一次', () => {
    const s = session();
    const { driver } = s;
    driver.applyCommand({ type: 'br-command', kind: 'auto-dismantle', below: 4 });
    s.step({}, 2);
    expect(driver.state.fighters[0]!.autoDismantleBelow).toBe(4);
    driver.applyCommand({ type: 'br-command', kind: 'restart' });
    expect(driver.matchId).toBe(2);
    expect(driver.autoDismantleBelow).toBe(4);
    expect(driver.state.fighters[0]!.autoDismantleBelow).toBe(0);
    s.step();
    expect(driver.state.fighters[0]!.autoDismantleBelow).toBe(4);
    // AI 接管：它可能按自己的规矩改门槛；这里直接模拟“被改掉了”。
    driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 1 });
    driver.state.fighters[0]!.autoDismantleBelow = 1;
    driver.applyCommand({ type: 'br-command', kind: 'auto-dismantle', below: 5 });
    expect(driver.composeInput(NO_INPUT).autoDismantleBelow).toBeUndefined();
    driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 0 });
    expect(driver.composeInput(NO_INPUT).autoDismantleBelow).toBe(5);
    expect(driver.composeInput(NO_INPUT).autoDismantleBelow).toBeUndefined();
  });
});

describe('两个人抢同一件：先选的拿到，另一个收到“已被拿走”并跳到下一件', () => {
  /** 直接走模拟步，同时给 0 号和 1 号输入；事件照常翻译成 HUD 播报。 */
  function duel() {
    const s = session();
    const state = s.driver.state;
    const rival = state.fighters[1]!;
    rival.x = s.self.x + 0.8;
    rival.z = s.self.z;
    const step = (self: Partial<FighterInput>, other: Partial<FighterInput>) => {
      stepMatch(state, [{ ...NO_INPUT, ...self }, { ...NO_INPUT, ...other }]);
      for (const event of state.events) {
        const message = toHudEvent(event, state, 1, anyProjector, flat);
        if (message !== null) s.hud.push(message);
      }
    };
    return { ...s, state, rival, step };
  }

  it('对手先选：自己的窗口跳到下一件，播报带对手的名字', () => {
    const d = duel();
    const hot = placeLoot(d.state, d.self.x + 0.4, d.self.z + 1, 'weapon', 5);
    const spare = placeLoot(d.state, d.self.x + 0.4, d.self.z + 1.6, 'boots', 1);
    d.step({ interact: true }, { interact: true });
    expect(d.self.looting?.itemUid).toBe(hot.item.uid);
    expect(d.rival.looting?.itemUid).toBe(hot.item.uid);
    for (let i = 0; i <= GUARD_TICKS; i += 1) d.step({}, {});
    d.step({}, { lootChoice: 'replace' });
    expect(d.rival.gear[0]).toBe(hot.item);
    expect(d.self.gear[0]).toBeNull();
    expect(d.loots()).toEqual([{ type: 'br-event', matchId: 1, kind: 'loot-taken', byName: d.rival.name, slot: 'weapon', rarity: 5 }]);
    // 自己的窗口没关：跳到了剩下的那一件，“已处理”不算被拿走的那件。
    const looting = buildHudState(d.state, 1, 0, []).self.looting!;
    expect(looting.item).toEqual(spare.item);
    expect(looting).toMatchObject({ handled: 0, remaining: 0, ready: false });
  });

  it('只有那一件：被拿走后自己的窗口直接关（done）', () => {
    const d = duel();
    placeLoot(d.state, d.self.x + 0.4, d.self.z + 1, 'weapon', 5);
    d.step({ interact: true }, { interact: true });
    for (let i = 0; i <= GUARD_TICKS; i += 1) d.step({}, {});
    d.step({}, { lootChoice: 'dismantle' });
    expect(d.self.looting).toBeNull();
    expect(d.kinds()).toEqual(['loot-taken', 'loot-close']);
    expect(d.loots().at(-1)).toMatchObject({ reason: 'done' });
    expect(buildHudState(d.state, 1, 0, []).self.looting).toBeNull();
  });

  it('自己先选：自己拿到，没有“被拿走”的播报；对手的事不播给自己', () => {
    const d = duel();
    const hot = placeLoot(d.state, d.self.x + 0.4, d.self.z + 1, 'weapon', 5);
    d.step({ interact: true }, { interact: true });
    for (let i = 0; i <= GUARD_TICKS; i += 1) d.step({}, {});
    d.step({ lootChoice: 'replace' }, {});
    expect(d.self.gear[0]).toBe(hot.item);
    expect(d.rival.looting).toBeNull();
    expect(d.kinds()).toEqual(['loot-replace', 'loot-close']);
  });
});

describe('遗物：一个包里好几件，可以分几次搜刮', () => {
  it('F 打开包里第一件；拿一件就走，剩下的留在包里；回来接着搜刮，搜刮空了包消失', () => {
    const s = session();
    const { driver, self } = s;
    const owner = driver.state.fighters[5]!;
    const bag = placeBag(driver.state, self.x + 1.2, self.z, owner, [['weapon', 4], ['helmet', 2], ['boots', 5]]);
    const uids = bag.items.map((item) => item.uid);
    let hud = s.state();
    expect(hud.self.lootPrompt).toEqual({ sourceKind: 'bag', rarity: 4, slot: 'weapon', bagOwner: owner.name, count: 3, bestRarity: 5, willAutoDismantle: false });
    expect(hud.minimap.bags).toEqual([Math.round(bag.x * 10) / 10, Math.round(bag.z * 10) / 10, 5]);
    expect(hud.minimap.loot).toEqual([]);

    s.step({ interact: true });
    hud = s.state();
    expect(hud.self.looting).toMatchObject({ sourceKind: 'bag', sourceId: bag.id, bagOwner: owner.name, remaining: 2, handled: 0 });
    expect(hud.self.looting!.item.uid).toBe(uids[0]);
    s.waitReady();
    s.step({ lootChoice: 'replace' });
    expect(self.gear[0]?.uid).toBe(uids[0]);
    // 同一个包先搜刮完：窗口跳到包里的下一件。
    expect(s.state().self.looting).toMatchObject({ sourceKind: 'bag', sourceId: bag.id, remaining: 1, handled: 1 });
    expect(s.state().self.looting!.item.uid).toBe(uids[1]);
    // 走开：包还在，里面剩两件。
    s.waitReady();
    s.step({ moveZ: 1 });
    expect(self.looting).toBeNull();
    expect(bag.alive).toBe(true);
    expect(bag.items.map((item) => item.uid)).toEqual([uids[1], uids[2]]);
    hud = s.state();
    expect(hud.self.lootPrompt).toMatchObject({ sourceKind: 'bag', rarity: 2, slot: 'helmet', count: 2, bestRarity: 5 });
    expect(hud.minimap.bags[2]).toBe(5);

    // 第二次来：把剩下两件处理完。
    s.step({ interact: true });
    s.waitReady();
    s.step({ lootChoice: 'dismantle' });
    s.waitReady();
    s.step({ lootChoice: 'replace' });
    expect(bag.alive).toBe(false);
    expect(bag.items).toEqual([]);
    expect(self.looting).toBeNull();
    expect(self.gear[3]?.uid).toBe(uids[2]);
    hud = s.state();
    expect(hud.minimap.bags).toEqual([]);
    expect(hud.self.lootPrompt).toBeNull();
    expect(s.kinds()).toEqual(['loot-replace', 'loot-close', 'loot-dismantle', 'loot-replace', 'loot-close']);
    expect(s.hud.filter((e) => e.kind === 'loot-close').map((e) => (e.kind === 'loot-close' ? e.reason : ''))).toEqual(['moved', 'done']);
  });
});

describe('余烬与阶位的播报', () => {
  it('分解到够数当场升阶位：realm-up 带新阶位的名字、战力和属性变化；跨大阶位 major = true', () => {
    const s = session();
    const { driver, self } = s;
    wear(driver.state, self, 'weapon', 2);
    // 从扈从中阶起步，分解一件烬冠装备：一次连升几层并跨进骑士（数值都从 config 读，不写死）。
    const startExp = REALMS[1]!.expRequired;
    self.exp = startExp;
    self.realmLevel = 1;
    refreshFighterStats(self);
    const target = realmLevelForExp(startExp + DISMANTLE_EXP[7]);
    expect(target).toBeGreaterThanOrEqual(3);
    placeLoot(driver.state, self.x + 1, self.z, 'armor', 7);
    s.step({ interact: true });
    s.waitReady();
    const before = { ...self.stats };
    const powerBefore = self.power;
    s.step({ lootChoice: 'dismantle' });
    const ups = s.hud.filter((e) => e.kind === 'realm-up');
    expect(self.realmLevel).toBe(target);
    expect(ups.length).toBe(target - 1);
    ups.forEach((e, i) => {
      if (e.kind !== 'realm-up') return;
      expect(e.level).toBe(i + 2);
      expect(e.name).toBe(REALMS[i + 2]!.name);
      expect(e.major).toBe(REALMS[i + 2]!.major !== REALMS[i + 1]!.major);
      expect(e.powerAfter).toBeGreaterThan(e.powerBefore);
      expect(e.delta.atk).toBeGreaterThan(0);
      expect(e.delta.maxHp).toBeGreaterThan(0);
      // 阶位不加移速和六个战斗属性。
      expect(e.delta).toMatchObject({ speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 });
    });
    // 连升几层：一条接一条，战力首尾相接；先播分解，再播升级。
    const first = ups[0]!, last = ups.at(-1)!;
    if (first.kind === 'realm-up' && last.kind === 'realm-up') {
      expect(first.powerBefore).toBe(powerBefore);
      expect(last.powerAfter).toBe(self.power);
    }
    expect(ups.filter((e) => e.kind === 'realm-up' && e.major).length).toBe(REALMS[target]!.major);
    expect(s.hud[0]!.kind).toBe('loot-dismantle');
    expect(self.stats.atk).toBeGreaterThan(before.atk);
    const hud = s.state();
    expect(hud.self.realmLevel).toBe(self.realmLevel);
    expect(hud.self.exp).toBe(startExp + DISMANTLE_EXP[7]);
    expect(hud.self.realmExpInto).toBe(startExp + DISMANTLE_EXP[7] - REALMS[target]!.expRequired);
    expect(hud.self.power).toBe(self.power);
    // 别人升阶位不播给自己。
    const other = { type: 'realm-up', fighterId: 4, level: 2, major: false, powerBefore: 1, powerAfter: 2, statsBefore: before, statsAfter: before, x: 0, z: 0 } as const;
    expect(toHudEvent(other, driver.state, 1, anyProjector, flat)).toBeNull();
    expect(selfLootEvent(other)).toBe(false);
    expect(selfLootEvent({ ...other, fighterId: 0 })).toBe(true);
  });

  it('最高阶位：进度恒为 1，升下一层要的余烬为 0；结算里带阶位', () => {
    const s = session();
    const { driver, self } = s;
    self.exp = REALMS.at(-1)!.expRequired + 77;
    self.realmLevel = REALMS.length - 1;
    let hud = s.state();
    expect(hud.self).toMatchObject({ realmLevel: REALMS.length - 1, realmExpSpan: 0, realmProgress: 1 });
    expect(hud.result).toBeNull();
    self.alive = false;
    self.deathTick = 600;
    self.rank = 5;
    hud = s.state();
    expect(hud.result).toMatchObject({ rank: 5, realmLevel: REALMS.length - 1, power: self.power });
    expect(hud.self.lootPrompt).toBeNull();
    expect(driver.canRestart()).toBe(true);
  });

  it('稀有掉落：只播自己打死的怪掉的星陨及以上；属性差的取整规则', () => {
    const s = session();
    const state = s.driver.state;
    const drop = (rarity: number, killerFighterId: number): SimEvent => ({ type: 'loot-drop', lootId: 0, item: newItem(state, 'helmet', rarity), x: 3, z: 4, killerFighterId });
    const project: Projector = () => ({ sx: 0.25, sy: 0.75, dist: 9, front: true, onScreen: true });
    expect(toHudEvent(drop(RARE_DROP_ANNOUNCE_RARITY, 0), state, 2, project, flat)).toEqual({ type: 'br-event', matchId: 2, kind: 'rare-drop', slot: 'helmet', rarity: RARE_DROP_ANNOUNCE_RARITY, sx: 0.25, sy: 0.75 });
    expect(toHudEvent(drop(7, 0), state, 2, project, flat)).toMatchObject({ kind: 'rare-drop', rarity: 7 });
    expect(toHudEvent(drop(RARE_DROP_ANNOUNCE_RARITY - 1, 0), state, 2, project, flat)).toBeNull();
    expect(toHudEvent(drop(7, 3), state, 2, project, flat)).toBeNull();
    // 开窗、掉包、得余烬不单独播（HUD 看整包状态 / 上面两条播报）。
    expect(toHudEvent({ type: 'loot-open', fighterId: 0, sourceKind: 'loot', sourceId: 0, itemUid: 1, first: true }, state, 2, project, flat)).toBeNull();
    expect(toHudEvent({ type: 'bag-drop', bagId: 0, ownerId: 2, itemCount: 3, bestRarity: 4, x: 0, z: 0 }, state, 2, project, flat)).toBeNull();
    expect(toHudEvent({ type: 'exp-gain', fighterId: 0, amount: 10, source: 'dismantle', exp: 10, realmLevel: 0 }, state, 2, project, flat)).toBeNull();
    const zero = { maxHp: 1000, atk: 50, def: 0, speed: 7, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 };
    const delta = statDelta(zero, { maxHp: 1349.6, atk: 50, def: 44.5, speed: 7.3000001, crit: 0.0449, combo: 0, dodge: 0.1, stun: 0, lifesteal: 0.0151, counter: 0 });
    expect(delta).toEqual({ maxHp: 350, atk: 0, def: 45, speed: 0.3, crit: 0.045, combo: 0, dodge: 0.1, stun: 0, lifesteal: 0.015, counter: 0 });
    expect(Object.is(statDelta(zero, zero).atk, 0)).toBe(true);
  });
});

describe('掉落物小标签', () => {
  /** 真实镜头，跟着 (x, z) 处的 0 号玩家。 */
  function cameraOn(x: number, z: number): Projector {
    const rig = createCameraRig();
    stepCamera(rig, x, 0, z, 1 / 60, 0);
    return createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
  }
  const labelsOf = (state: MatchState, project: Projector) => buildLootLabels(state, lootReach(state, state.fighters[0]!), project, flat);

  it('只发自己 12 米内、画面里的，最多 8 个，近的优先；inReach 只标按 F 会先处理的那一个', () => {
    const s = session();
    const { driver, self } = s;
    const state = driver.state;
    const project = cameraOn(self.x, self.z);
    expect(labelsOf(state, project)).toEqual([]);
    // 一排 12 件，离自己 1.5、2.5、…、12.5 米（最后一件超出范围）。
    for (let i = 0; i < 12; i += 1) placeLoot(state, self.x + (i % 2 === 0 ? 1 : -1) * (1.5 + i), self.z, 'armor', i % 8);
    const owner = state.fighters[3]!;
    const bag = placeBag(state, self.x, self.z + 2, owner, [['weapon', 1], ['boots', 6]]);
    const labels = labelsOf(state, project);
    expect(labels.length).toBe(LOOT_LABEL_LIMIT);
    const away = labels.map((l) => {
      const source = l.kind === 'loot' ? state.loot[l.id]! : state.bags[l.id]!;
      return Math.hypot(source.x - self.x, source.z - self.z);
    });
    for (let i = 1; i < away.length; i += 1) expect(away[i]!).toBeGreaterThanOrEqual(away[i - 1]!);
    expect(Math.max(...away)).toBeLessThanOrEqual(LOOT_LABEL_RANGE);
    expect(labels.filter((l) => l.inReach)).toEqual([labels[0]]);
    expect(labels[0]).toMatchObject({ kind: 'loot', id: 0, rarity: 0, slot: 'armor', count: 1, ownerName: '' });
    // 遗物：品质 = 包里最高的，带件数和主人名字，没有部位。
    expect(labels[1]).toMatchObject({ kind: 'bag', id: bag.id, rarity: 6, slot: null, count: 2, ownerName: owner.name, inReach: false });
    for (const l of labels) {
      expect(l.sx).toBeGreaterThanOrEqual(0);
      expect(l.sx).toBeLessThanOrEqual(1);
      expect(l.sy).toBeGreaterThanOrEqual(0);
      expect(l.sy).toBeLessThanOrEqual(1);
      expect(l.dist).toBeGreaterThan(0);
    }
    // 整包状态里带的是同一份。
    expect(buildHudState(state, 1, 0, [], (reach) => buildLootLabels(state, reach, project, flat)).lootLabels).toEqual(labels);
    // 包里最好的那件被拿走：标签的品质和件数跟着变。
    bag.items.pop();
    expect(labelsOf(state, project)[1]).toMatchObject({ kind: 'bag', rarity: 1, count: 1 });
  });

  it('画面外的不发；自己死了不发', () => {
    const s = session();
    const { driver, self } = s;
    const state = driver.state;
    placeLoot(state, self.x + 2, self.z, 'armor', 4);
    // 镜头看着很远的地方：东西在 12 米内，但不在画面里。
    expect(labelsOf(state, cameraOn(self.x + 200, self.z + 200))).toEqual([]);
    expect(labelsOf(state, cameraOn(self.x, self.z)).length).toBe(1);
    self.alive = false;
    expect(labelsOf(state, cameraOn(self.x, self.z))).toEqual([]);
  });
});

/**
 * 职业 → HUD 消息（不建引擎实体）：职业面板、头顶标签、对比窗口的流派等级、结算、各种播报，以及没有职业时一个新字段都不带。
 * 规则事件还没接上的部分用手搭的状态和事件。
 */
import { describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASS_MECHANICS, CLASS_SYSTEM, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch, refreshFighterStats, slotIndex, stepMatch } from '../../sim/index.ts';
import type { ClassId, ClassSkillId, Fighter, Item, Loot, MatchState, SimEvent } from '../../sim/types.ts';
import { CAST_ALERT_RANGE, type HudState } from '../../shared/royale-protocol.ts';
import { buildHudState, buildLabels, LABEL_LIMIT, toHudEvent } from '../hud-bridge.ts';
import { selfClassEvent } from '../hud-class.ts';
import { buildLootPrompt } from '../hud-loot.ts';
import type { Projector } from '../screen-projection.ts';
import { attackEvent, newItem, placeLoot, quiet } from './loot-fixtures.ts';

const flat = () => 0;
const anyProjector: Projector = () => ({ sx: 0.5, sy: 0.5, dist: 10, front: true, onScreen: true });

function match(classId: ClassId | null): { state: MatchState; self: Fighter } {
  const state = createMatch({ seed: 11, ...(classId === null ? {} : { classes: 'auto', humanClasses: [classId] }) });
  return { state, self: quiet(state) };
}
const hudOf = (state: MatchState): HudState => buildHudState(state, 1, 0, []);
const clsOf = (state: MatchState) => hudOf(state).self.cls!;
const eventOf = (event: SimEvent, state: MatchState) => toHudEvent(event, state, 1, anyProjector, flat);
const labelsOf = (state: MatchState) =>
  buildLabels(state, { fighters: state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, model: { height: 2 } })), monsters: state.monsters.map((m) => ({ x: m.x, y: 0, z: m.z, model: { height: 1 } })) }, anyProjector, 0);
/** 带一条指定词条的装备。 */
function affixed(state: MatchState, slot: 'weapon' | 'helmet', kind: 'crit' | 'stun', value: number, rarity = 2): Item {
  const item = newItem(state, slot, rarity);
  item.affixes.push({ kind, value });
  return item;
}

/** 直接打开对比窗口看这件散件。 */
function openWindow(f: Fighter, loot: Loot): void {
  f.looting = { sourceKind: 'loot', sourceId: loot.id, itemUid: loot.item.uid, windowOpenTick: 0, itemTick: 0, decideTick: 0, moveArmed: true, lastHitTick: -1, handled: 0 };
}

describe('没有职业：新字段一律不带', () => {
  it('HudState、标签、结算、播报都没有职业相关的键', () => {
    const { state, self } = match(null);
    state.fighters[1]!.x = self.x + 2;
    state.fighters[1]!.z = self.z;
    placeLoot(state, self.x + 1, self.z, 'weapon', 2);
    openWindow(self, state.loot[0]!);
    const hud = hudOf(state);
    expect(Object.keys(hud)).not.toContain('classSelect');
    for (const key of ['cls', 'autoKeepMain']) expect(Object.keys(hud.self)).not.toContain(key);
    expect(Object.keys(hud.self.looting!)).not.toContain('styleTier');
    const label = labelsOf(state).find((l) => l.kind === 'fighter')!;
    expect(Object.keys(label).sort()).toEqual(['dist', 'hpFraction', 'id', 'kind', 'looting', 'name', 'power', 'realmLevel', 'stunned', 'sx', 'sy', 'targeted']);
    expect(eventOf({ type: 'dash', fighterId: 0, x: 0, z: 0 }, state)).toEqual({ type: 'br-event', matchId: 1, kind: 'skill', skill: 0 });
    expect(eventOf({ type: 'whirlwind', fighterId: 0, x: 0, z: 0 }, state)).toEqual({ type: 'br-event', matchId: 1, kind: 'skill', skill: 1 });
    const kill = eventOf({ type: 'fighter-death', fighterId: 2, killerKind: 'fighter', killerId: 0, killerName: '玩家', rank: 8, x: 0, z: 0, bagId: -1 }, state)!;
    expect(Object.keys(kill).sort()).toEqual(['aliveLeft', 'byCircle', 'byMonster', 'killer', 'kind', 'matchId', 'selfInvolved', 'type', 'victim']);
    self.alive = false;
    for (const key of ['classId', 'styleTier']) expect(Object.keys(hudOf(state).result!)).not.toContain(key);
  });
});

describe('职业面板（self.cls）', () => {
  it('刚开局：职业、主词条、下一级门槛、战意、空格次数都对得上配置表', () => {
    for (const id of CLASS_IDS) {
      const { state, self } = match(id);
      const c = CLASSES[id];
      expect(clsOf(state), id).toEqual({
        id, tier: 0, mainValue: c.base.affix, nextTierAt: c.tierAt[0], ultUnlocked: false, fury: 0, ultReady: false,
        dashCharges: c.dash.charges, dashMax: c.dash.charges, nextChargeSec: 0, casting: null,
        pips: { value: 0, max: id === 'cleaver' ? CLASS_MECHANICS.opening.hits - 1 : id === 'gale' ? CLASS_MECHANICS.gust.layers : 1, ready: false },
        shield: 0, effects: [],
      });
      expect(hudOf(state).self.autoKeepMain).toBe(true);
      self.autoKeepMain = false;
      expect(hudOf(state).self.autoKeepMain).toBe(false);
    }
  });

  it('流派等级和门槛：一级时给二级的门槛，满级为 null', () => {
    const { state, self } = match('cleaver');
    self.gear[0] = affixed(state, 'weapon', 'crit', 0.1);
    refreshFighterStats(self);
    expect(clsOf(state)).toMatchObject({ tier: 1, mainValue: 0.2, nextTierAt: CLASSES.cleaver.tierAt[1] });
    self.gear[1] = affixed(state, 'helmet', 'crit', 0.1);
    refreshFighterStats(self);
    expect(clsOf(state)).toMatchObject({ tier: 2, mainValue: 0.3, nextTierAt: null });
  });

  it('战意：解锁前满了也不算好；前摇进度从 0 走到 1', () => {
    const { state, self } = match('cleaver');
    self.cls.fury = CLASS_SYSTEM.furyMax;
    expect(clsOf(state)).toMatchObject({ fury: 1, ultUnlocked: false, ultReady: false });
    self.realmLevel = CLASS_SYSTEM.ultRealmLevel;
    expect(clsOf(state)).toMatchObject({ ultUnlocked: true, ultReady: true });
    self.cls.fury = CLASS_SYSTEM.furyMax / 4;
    expect(clsOf(state)).toMatchObject({ fury: 0.25, ultReady: false });
    self.cls.cast = { skill: 'finale', ult: true, dirX: 0, dirZ: 1, ticks: 9, totalTicks: 36 };
    expect(clsOf(state).casting).toEqual({ skill: 'finale', ult: true, progress: 0.75 });
  });

  it('空格存几次：逐风存着 1 次时给出下一次还要几秒；还在冷却 = 0 次', () => {
    const { state, self } = match('gale');
    self.cls.dashCharges = 1;
    self.cls.dashRechargeTicks = 3.5 * TICKS_PER_SECOND;
    expect(clsOf(state)).toMatchObject({ dashCharges: 1, dashMax: 2, nextChargeSec: 3.5 });
    const mist = match('mist');
    mist.self.skillCdTicks[0] = 60;
    expect(clsOf(mist.state)).toMatchObject({ dashCharges: 0, dashMax: 1 });
  });

  it('裁锋的破绽：打中几下亮几格；太久没打中、目标死了就灭；压步的必暴也算 ready', () => {
    const { state, self } = match('cleaver');
    const target = state.monsters[5]!;
    Object.assign(self.cls, { openingKind: 'monster', openingId: target.id, openingHits: 2, openingTick: state.tick });
    expect(clsOf(state).pips).toEqual({ value: 2, max: 3, ready: false });
    self.cls.openingHits = 3;
    expect(clsOf(state).pips).toEqual({ value: 3, max: 3, ready: true });
    state.tick += CLASS_MECHANICS.opening.keepSeconds * TICKS_PER_SECOND + 1;
    expect(clsOf(state).pips.value).toBe(0);
    self.cls.openingTick = state.tick;
    target.alive = false;
    expect(clsOf(state).pips).toEqual({ value: 0, max: 3, ready: false });
    self.cls.sureCritTicks = 30;
    expect(clsOf(state).pips).toEqual({ value: 0, max: 3, ready: true });
  });

  it('风势带小数，差一点没满不算 ready；反隙、血债是一格的开关', () => {
    const gale = match('gale');
    gale.self.cls.gust = 1.5;
    expect(clsOf(gale.state).pips).toEqual({ value: 1.5, max: 3, ready: false });
    gale.self.cls.gust = 3;
    expect(clsOf(gale.state).pips).toEqual({ value: 3, max: 3, ready: true });
    const mist = match('mist');
    mist.self.cls.riposteTicks = 10;
    expect(clsOf(mist.state).pips).toEqual({ value: 1, max: 1, ready: true });
    const blood = match('bloodpact');
    blood.self.hp = blood.self.stats.maxHp * CLASS_MECHANICS.blood.debtHpFraction;
    expect(clsOf(blood.state).pips.ready).toBe(false);
    blood.self.hp -= 1;
    expect(clsOf(blood.state).pips).toEqual({ value: 1, max: 1, ready: true });
  });

  it('护盾两位小数；正在生效的状态带剩余秒数（一位小数）', () => {
    const { state, self } = match('bloodpact');
    self.cls.shield = self.stats.maxHp * 0.0567;
    Object.assign(self.cls, { tideTicks: 150, woundTicks: 61, slowTicks: 30, slowFraction: 0.3 });
    expect(clsOf(state)).toMatchObject({
      shield: 0.06,
      effects: [{ kind: 'crimson-tide', secondsLeft: 2.5 }, { kind: 'wound', secondsLeft: 1 }, { kind: 'slow', secondsLeft: 0.5 }],
    });
    Object.assign(self.cls, { tideTicks: 0, woundTicks: 0, slowTicks: 0, galeTicks: 60, mistTicks: 60, sureCritTicks: 60, evadeTicks: 60 });
    expect(clsOf(state).effects.map((e) => e.kind)).toEqual(['long-gale', 'thousand-mist', 'step-crit', 'step-evade']);
  });
});

describe('对比窗口、拾取提示、结算', () => {
  it('窗口写明流派等级现在 / 替换以后', () => {
    const { state, self } = match('cleaver');
    self.gear[slotIndex('weapon')] = affixed(state, 'weapon', 'crit', 0.1);
    refreshFighterStats(self);
    const loot = placeLoot(state, self.x + 1, self.z, 'weapon', 5);
    openWindow(self, loot);
    expect(hudOf(state).self.looting!.styleTier).toEqual({ now: 1, replace: 0 });
    loot.item.affixes.push({ kind: 'crit', value: 0.2 });
    expect(hudOf(state).self.looting!.styleTier).toEqual({ now: 1, replace: 2 });
  });

  it('带本职业主词条的不算“会直接分解”（开关关掉就算）', () => {
    const { state, self } = match('cleaver');
    self.autoDismantleBelow = 5;
    const item = affixed(state, 'weapon', 'crit', 0.05);
    const prompt = () => buildLootPrompt(self, { count: 1, nearest: { sourceKind: 'loot', sourceId: 0, item, distance: 1, ownerName: '' }, bestRarity: 2 })!.willAutoDismantle;
    expect(prompt()).toBe(false);
    self.autoKeepMain = false;
    expect(prompt()).toBe(true);
    self.autoKeepMain = true;
    item.affixes[0]!.kind = 'stun';
    expect(prompt()).toBe(true);
  });

  it('结算带职业和流派等级', () => {
    const { state, self } = match('mist');
    self.alive = false;
    self.cls.tier = 1;
    expect(hudOf(state).result).toMatchObject({ classId: 'mist', styleTier: 1 });
  });

  it('选职业时：带 classSelect，不发拾取提示和掉落物标签', () => {
    const { state, self } = match(null);
    placeLoot(state, self.x + 1, self.z, 'weapon', 2);
    const label = { kind: 'loot', id: 0, sx: 0, sy: 0, dist: 1, rarity: 2, slot: 'weapon', count: 1, ownerName: '', inReach: true } as const;
    const hud = buildHudState(state, 1, 0, [], () => [label], { chosen: 'gale' });
    expect(hud.classSelect).toEqual({ chosen: 'gale' });
    expect(hud.self.lootPrompt).toBeNull();
    expect(hud.lootLabels).toEqual([]);
    expect(hudOf(state).self.lootPrompt).not.toBeNull();
  });
});

describe('头顶标签', () => {
  it('职业图标一直带；前摇、重创、减速、千雾、护盾有才带', () => {
    const { state, self } = match('cleaver');
    const foe = state.fighters[1]!;
    foe.x = self.x + 3;
    foe.z = self.z;
    const label = () => labelsOf(state).find((l) => l.kind === 'fighter' && l.id === 1)!;
    expect(label().classId).toBe(foe.classId);
    for (const key of ['casting', 'openings', 'wounded', 'slowed', 'misted', 'shield']) expect(Object.keys(label())).not.toContain(key);
    foe.cls.cast = { skill: 'whirl', ult: false, dirX: 0, dirZ: 1, ticks: 5, totalTicks: 15 };
    Object.assign(foe.cls, { woundTicks: 1, slowTicks: 1, mistTicks: 1, shield: foe.stats.maxHp * 0.123 });
    expect(label()).toMatchObject({ casting: 'q', wounded: true, slowed: true, misted: true, shield: 0.12 });
    foe.cls.cast.ult = true;
    expect(label().casting).toBe('ult');
  });

  it('破绽只标在 0 号正在数的那个目标上：满血小怪被一群伤怪挤着也发得出来；别人数的不标', () => {
    const { state, self } = match('cleaver');
    const crowd = state.monsters.slice(0, LABEL_LIMIT + 10);
    crowd.forEach((m, i) => Object.assign(m, { x: self.x + 1 + i * 0.1, z: self.z, hp: m.maxHp * 0.5 }));
    const prey = crowd.at(-1)!;
    prey.hp = prey.maxHp;
    const prized = () => labelsOf(state).filter((l) => l.openings !== undefined);
    expect(labelsOf(state).some((l) => l.kind === 'monster' && l.id === prey.id)).toBe(false);
    Object.assign(self.cls, { openingKind: 'monster', openingId: prey.id, openingHits: 1, openingTick: state.tick });
    expect(prized()).toEqual([expect.objectContaining({ kind: 'monster', id: prey.id, openings: 1, hpFraction: 1, targeted: false })]);
    // 数的是玩家：标在玩家的标签上。
    Object.assign(state.fighters[1]!, { x: self.x + 3, z: self.z });
    Object.assign(self.cls, { openingKind: 'fighter', openingId: 1, openingHits: 3 });
    expect(prized()).toEqual([expect.objectContaining({ kind: 'fighter', id: 1, openings: 3 })]);
    // 别的裁锋在数谁不关我的事。
    Object.assign(state.fighters[2]!, { classId: 'cleaver' });
    Object.assign(state.fighters[2]!.cls, { openingKind: 'monster', openingId: prey.id, openingHits: 2, openingTick: state.tick });
    self.cls.openingHits = 0;
    expect(prized()).toEqual([]);
  });
});

describe('播报', () => {
  const cast = (type: 'cast-start' | 'cast-release', fighterId: number, skill: ClassSkillId, ult: boolean, x: number, z: number, dirX = 0, dirZ = 1): SimEvent =>
    type === 'cast-start' ? { type, fighterId, skill, ult, x, z, dirX, dirZ, seconds: 0.3 } : { type, fighterId, skill, ult, x, z, dirX, dirZ };

  it('击杀带双方职业；怪物和风暴杀的只带死者的', () => {
    const { state } = match('cleaver');
    const death = (killerKind: 'fighter' | 'monster' | 'circle', killerId: number): SimEvent => ({ type: 'fighter-death', fighterId: 3, killerKind, killerId, killerName: '某', rank: 8, x: 0, z: 0, bagId: -1 });
    expect(eventOf(death('fighter', 0), state)).toMatchObject({ killerClass: 'cleaver', victimClass: state.fighters[3]!.classId });
    // 1 号怪不是 1 号玩家。
    const byMonster = eventOf(death('monster', 1), state)!;
    expect(Object.keys(byMonster)).not.toContain('killerClass');
    expect(byMonster).toMatchObject({ victimClass: state.fighters[3]!.classId });
  });

  it('空格带职业；血契的 Q 同时有 whirlwind 和 cast-release，只出一条；大招带 ult', () => {
    const { state } = match('bloodpact');
    expect(eventOf({ type: 'dash', fighterId: 0, x: 0, z: 0 }, state)).toEqual({ type: 'br-event', matchId: 1, kind: 'skill', skill: 0, classId: 'bloodpact' });
    const q: SimEvent[] = [cast('cast-release', 0, 'whirl', false, 0, 0), { type: 'whirlwind', fighterId: 0, x: 0, z: 0 }];
    expect(q.map((e) => eventOf(e, state)).filter((e) => e !== null)).toEqual([{ type: 'br-event', matchId: 1, kind: 'skill', skill: 1, classId: 'bloodpact', cast: 'whirl', ult: false }]);
    expect(eventOf(cast('cast-release', 0, 'crimson-tide', true, 0, 0), state)).toMatchObject({ kind: 'skill', skill: 1, cast: 'crimson-tide', ult: true });
    expect(eventOf({ type: 'whirlwind', fighterId: 2, x: 0, z: 0 }, state)).toBeNull();
  });

  it('别人放出来的：不算“自己放了技能”，16 米内发 other-cast，越近 near 越大；远了、自己早就倒下了、自己没有职业都不发', () => {
    const { state, self } = match('bloodpact');
    const release = (away: number, ult = false) => eventOf(cast('cast-release', 2, ult ? 'finale' : 'whirl', ult, self.x, self.z - away), state);
    expect(release(4)).toEqual({ type: 'br-event', matchId: 1, kind: 'other-cast', cast: 'whirl', ult: false, near: 0.75 });
    expect(release(0, true)).toMatchObject({ kind: 'other-cast', cast: 'finale', ult: true, near: 1 });
    expect(release(CAST_ALERT_RANGE - 0.1)).toMatchObject({ kind: 'other-cast', near: 0.006 });
    expect(release(CAST_ALERT_RANGE + 0.1)).toBeNull();
    // 就在这一步倒下的（多半正是被这一下打死的）照发；早一步就倒下了的不发。
    self.alive = false;
    self.deathTick = state.tick;
    expect(release(4)).toMatchObject({ kind: 'other-cast', near: 0.75 });
    state.tick += 1;
    expect(release(4)).toBeNull();
    self.alive = true;
    self.classId = null;
    expect(release(4)).toBeNull();
  });

  it('别人的大招当场打死我：走真规则，那一步也发 other-cast', () => {
    const { state, self } = match('bloodpact');
    // 事件是整步跑完才发的：轮到这条 cast-release 时，自己已经倒下了。
    const foe = state.fighters.find((f) => f.id !== 0 && f.classId === 'cleaver')!;
    Object.assign(foe, { x: self.x, z: self.z - 2 });
    foe.cls.cast = { skill: 'finale', ult: true, dirX: 0, dirZ: 1, ticks: 1, totalTicks: 60 };
    self.hp = 1;
    stepMatch(state, []);
    expect(self.alive).toBe(false);
    expect(self.killedBy).toBe(foe.name);
    const sent = state.events.map((e) => eventOf(e, state)).filter((e) => e?.kind === 'other-cast');
    expect(sent).toEqual([expect.objectContaining({ cast: 'finale', ult: true })]);
  });

  it('前摇：自己的一定发（不算威胁）；别人的 16 米内才发，朝着自己、够得着才算威胁', () => {
    const { state, self } = match('cleaver');
    expect(eventOf(cast('cast-start', 0, 'verdict', false, self.x, self.z), state)).toEqual({ type: 'br-event', matchId: 1, kind: 'cast', bySelf: true, cast: 'verdict', ult: false, threat: false });
    // 他在我南边 5 米朝北斩：打得到；朝东斩、退到 9 米：打不到（但都在 16 米内，照样发）。
    expect(eventOf(cast('cast-start', 2, 'verdict', false, self.x, self.z - 5, 0, 1), state)).toMatchObject({ bySelf: false, threat: true });
    expect(eventOf(cast('cast-start', 2, 'verdict', false, self.x, self.z - 5, 1, 0), state)).toMatchObject({ threat: false });
    expect(eventOf(cast('cast-start', 2, 'verdict', false, self.x, self.z - 9, 0, 1), state)).toMatchObject({ threat: false });
    // 给自己加状态的大招不朝谁去。
    expect(eventOf(cast('cast-start', 2, 'thousand-mist', true, self.x, self.z - 1), state)).toMatchObject({ ult: true, threat: false });
    expect(eventOf(cast('cast-start', 2, 'verdict', false, self.x, self.z - CAST_ALERT_RANGE - 0.1), state)).toBeNull();
    self.alive = false;
    expect(eventOf(cast('cast-start', 2, 'verdict', false, self.x, self.z - 5), state)).toBeNull();
  });

  it('机制触发、大招好了、流派等级变化：只发 0 号的', () => {
    const { state } = match('gale');
    const events = (fighterId: number): SimEvent[] => [
      { type: 'class-proc', fighterId, proc: 'gust', x: 0, z: 0 }, { type: 'ult-ready', fighterId }, { type: 'style-tier', fighterId, from: 0, to: 1 },
    ];
    expect(events(0).map((e) => eventOf(e, state))).toEqual([
      { type: 'br-event', matchId: 1, kind: 'class-proc', proc: 'gust' },
      { type: 'br-event', matchId: 1, kind: 'ult-ready', classId: 'gale' },
      { type: 'br-event', matchId: 1, kind: 'style-tier', classId: 'gale', from: 0, to: 1 },
    ]);
    expect(events(3).map((e) => eventOf(e, state))).toEqual([null, null, null]);
    expect(eventOf({ type: 'cast-cancel', fighterId: 0, skill: 'skim', ult: false }, state)).toBeNull();
  });

  it('要立刻补发一包的：自己的前摇开始 / 放出 / 打断、大招好了、流派等级变了；别人的和机制触发不用', () => {
    const events = (fighterId: number): SimEvent[] => [
      cast('cast-start', fighterId, 'skim', false, 0, 0), cast('cast-release', fighterId, 'skim', false, 0, 0), { type: 'cast-cancel', fighterId, skill: 'skim', ult: false },
      { type: 'ult-ready', fighterId }, { type: 'style-tier', fighterId, from: 1, to: 0 },
    ];
    expect(events(0).map(selfClassEvent)).toEqual([true, true, true, true, true]);
    expect(events(1).some(selfClassEvent)).toBe(false);
    expect(selfClassEvent({ type: 'class-proc', fighterId: 0, proc: 'gust', x: 0, z: 0 })).toBe(false);
    expect(selfClassEvent(attackEvent())).toBe(false);
  });
});

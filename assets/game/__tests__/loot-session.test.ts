/**
 * 整机测试（搜刮）：真正的根插件装进没有渲染器的 World，用假键盘 / 假鼠标和 HUD 端口走完整的搜刮流程。
 * 覆盖：F / 1 / 2 按键；HUD 命令（点提示、点按钮、改自动分解、ui-pointer）；窗口状态当帧就发（不等 15 Hz）；
 * 升阶位的播报和特效经端口送达；掉很多东西 / 很多遗物时预算不变；重开后画面清干净。
 * 掉落物是测试经 debugDriver 直接摆进模拟状态的（位置精确）；其余全部走真实的输入和消息通道。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DISMANTLE_EXP, LOOT_HUMAN_DECISION_GUARD_SECONDS, REALMS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { realmLevelForExp } from '../../sim/index.ts';
import type { HudState } from '../../shared/royale-protocol.ts';
import { LOOT_POOL } from '../loot-view.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { MONSTER_STUN_POOL } from '../status-view.ts';
import { placeBag, placeLoot, quiet } from './loot-fixtures.ts';
import { disposeHarnesses, hudEvents, hudStates, install, type Harness } from './royale-harness.ts';

afterEach(() => disposeHarnesses());

const GUARD_FRAMES = Math.round(LOOT_HUMAN_DECISION_GUARD_SECONDS * TICKS_PER_SECOND) + 2;

/** 开一局并让它安静下来（AI 都挪远、不再行动），返回 0 号玩家。 */
async function quietMatch(): Promise<{ h: Harness; self: ReturnType<typeof quiet> }> {
  const h = install();
  await h.frame(2);
  const self = quiet(h.driver.state);
  await h.frame(2);
  return { h, self };
}

const lastState = (h: Harness): HudState => hudStates(h).at(-1)!;
const press = async (h: Harness, code: string, frames = 1) => {
  h.keyboard.pressed.add(code);
  await h.frame(frames);
};
const lootKinds = (h: Harness) => hudEvents(h).map((e) => e.kind).filter((k) => k.startsWith('loot'));

describe('按键搜刮：F 开窗，1 替换，2 分解，移动关窗', () => {
  it('整条链走真实的键盘和端口；窗口内容当帧送达；画面上的提示圈、搜刮标记、光柱跟着变', async () => {
    const { h, self } = await quietMatch();
    const state = h.driver.state;
    const a = placeLoot(state, self.x + 1, self.z, 'weapon', 3);
    const b = placeLoot(state, self.x + 1.6, self.z, 'armor', 0);
    const c = placeLoot(state, self.x + 2.2, self.z, 'boots', 1);
    await h.frame(6);
    // 够得着：HUD 有“按 F”提示和掉落物标签，画面上最近那件脚下有提示圈。
    let hud = lastState(h);
    expect(hud.self.lootPrompt).toMatchObject({ sourceKind: 'loot', rarity: 3, slot: 'weapon', count: 3 });
    expect(hud.self.looting).toBeNull();
    expect(hud.lootLabels.length).toBe(3);
    expect(hud.lootLabels.filter((l) => l.inReach).map((l) => l.id)).toEqual([a.id]);
    expect(hud.minimap.loot.length).toBe(9);
    expect(h.read().lootFocus).toEqual({ kind: 'loot', id: a.id });
    expect(h.read().reachMarkShown).toBe(true);
    expect(h.read().loot).toMatchObject({ alive: 3, shown: 3 });
    expect(h.read().status.lootingFighters).toBe(0);

    // ── F：这一帧就收到带窗口的状态（不等每秒 15 次的节拍）。
    const before = hudStates(h).length;
    await press(h, 'KeyF');
    expect(hudStates(h).length).toBe(before + 1);
    hud = lastState(h);
    expect(hud.self.looting).toMatchObject({ sourceKind: 'loot', sourceId: a.id, equipped: null, remaining: 2, ready: false });
    expect(hud.self.looting!.item).toEqual(a.item);
    expect(hud.self.lootPrompt).toBeNull();
    expect(h.read().self.looting).toMatchObject({ itemUid: a.item.uid, handled: 0 });
    expect(h.read().status.lootingFighters).toBe(1);
    // 窗口开着时提示圈留在正在看的那一件上。
    expect(h.read().lootFocus).toEqual({ kind: 'loot', id: a.id });

    // ── 1：替换。防误触时间过了才生效。
    await h.frame(GUARD_FRAMES);
    expect(lastState(h).self.looting!.ready).toBe(true);
    const pillars = h.read().fxEmitted.pillar!;
    const powerBefore = h.read().self.power;
    await press(h, 'Digit1');
    expect(h.read().self.gear).toEqual([3, -1, -1, -1]);
    expect(h.read().self.power).toBeGreaterThan(powerBefore);
    expect(hudEvents(h).at(-1)).toMatchObject({ kind: 'loot-replace', slot: 'weapon', rarity: 3, replaced: -1, powerBefore, powerAfter: h.read().self.power });
    // “变强了”的光柱由替换触发（不是自动拾取）。
    expect(h.read().fxEmitted.pillar).toBe(pillars + 1);
    hud = lastState(h);
    expect(hud.self.looting).toMatchObject({ sourceId: b.id, handled: 1, remaining: 1, ready: false });
    expect(hud.self.gear[0]).toEqual(a.item);
    expect(hud.self.power).toBe(h.read().self.power);

    // ── 2：分解第二件，得余烬；窗口跳到第三件。
    await h.frame(GUARD_FRAMES);
    await press(h, 'Digit2');
    expect(hudEvents(h).at(-1)).toMatchObject({ kind: 'loot-dismantle', slot: 'armor', rarity: 0, exp: DISMANTLE_EXP[0], auto: false });
    expect(h.read().self.exp).toBe(DISMANTLE_EXP[0]);
    expect(lastState(h).self.looting).toMatchObject({ sourceId: c.id, handled: 2, remaining: 0 });
    expect(lastState(h).self.exp).toBe(DISMANTLE_EXP[0]);
    // 分解不放“变强了”的光柱。
    expect(h.read().fxEmitted.pillar).toBe(pillars + 1);

    // ── 走开（W）：窗口当帧关掉，第三件留在地上。
    await h.frame(GUARD_FRAMES);
    const start = h.read().self;
    h.keyboard.down.add('KeyW');
    await h.frame(1);
    expect(h.read().self.looting).toBeNull();
    expect(lastState(h).self.looting).toBeNull();
    expect(hudEvents(h).at(-1)).toMatchObject({ kind: 'loot-close', reason: 'moved' });
    expect(c.alive).toBe(true);
    await h.frame(20);
    h.keyboard.down.clear();
    expect(h.read().self.z - start.z).toBeGreaterThan(1);
    expect(h.read().status.lootingFighters).toBe(0);
    expect(lootKinds(h)).toEqual(['loot-replace', 'loot-dismantle', 'loot-close']);
  });

  it('窗口开着时不能走、不能冲刺；按 F 时还按着方向键不会立刻关窗，松开再按才关', async () => {
    const { h, self } = await quietMatch();
    placeLoot(h.driver.state, self.x, self.z + 1, 'helmet', 2);
    h.keyboard.down.add('KeyD');
    await h.frame(3);
    await press(h, 'KeyF');
    expect(h.read().self.looting).not.toBeNull();
    const at = h.read().self;
    // 一直按着 D：人站着不动，窗口不关；空格冲刺也没用。
    await press(h, 'Space', 10);
    expect(h.read().self.looting).not.toBeNull();
    expect(Math.hypot(h.read().self.x - at.x, h.read().self.z - at.z)).toBeLessThan(0.05);
    expect(hudEvents(h).some((e) => e.kind === 'skill')).toBe(false);
    // 松开再按：关窗并走开。
    h.keyboard.down.clear();
    await h.frame(2);
    h.keyboard.down.add('KeyD');
    await h.frame(10);
    expect(h.read().self.looting).toBeNull();
    expect(h.read().self.x).toBeLessThan(at.x - 0.3);
    expect(lootKinds(h)).toEqual(['loot-close']);
  });

  it('按 F 会取消“朝指针走”的目的地；够不着东西时按 F / 1 / 2 什么都不发生', async () => {
    const { h, self } = await quietMatch();
    await press(h, 'KeyF');
    await press(h, 'Digit1');
    await press(h, 'Digit2', 3);
    expect(h.read().self.looting).toBeNull();
    expect(lootKinds(h)).toEqual([]);
    // 点一下远处的地面开始走，路过掉落物时按 F：停下开窗，不会接着走把窗口关掉。
    placeLoot(h.driver.state, self.x - 1.5, self.z, 'helmet', 2);
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    await h.frame(2);
    h.mouse.buttons.clear();
    await h.frame(3);
    expect(h.read().moveGoal).not.toBeNull();
    await press(h, 'KeyF');
    expect(h.read().moveGoal).toBeNull();
    expect(h.read().self.looting).not.toBeNull();
    const at = h.read().self;
    await h.frame(30);
    expect(h.read().self.looting).not.toBeNull();
    expect(Math.hypot(h.read().self.x - at.x, h.read().self.z - at.z)).toBeLessThan(0.05);
  });

  it('按住左键走过去、不松手按 F：窗口不会一闪就关；一直按着也不关、不走；松开再点地面才关', async () => {
    const { h, self } = await quietMatch();
    const item = placeLoot(h.driver.state, self.x - 1.5, self.z, 'helmet', 2);
    const from = { x: self.x, z: self.z };
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    await h.frame(5);
    expect(h.read().moveGoal).not.toBeNull();
    const walked = Math.hypot(h.read().self.x - from.x, h.read().self.z - from.z);
    await press(h, 'KeyF');
    expect(h.read().self.looting).toMatchObject({ itemUid: item.item.uid });
    expect(h.read().mouseHoldBlocked).toBe(true);
    const at = h.read().self;
    // 左键一直按着 40 帧（超过“卡住”判定的 30 步）：窗口还开着，人不动，没有目的地。
    await h.frame(40);
    expect(h.read().self.looting).toMatchObject({ itemUid: item.item.uid });
    expect(h.read().moveGoal).toBeNull();
    expect(Math.hypot(h.read().self.x - at.x, h.read().self.z - at.z)).toBeLessThan(0.05);
    expect(lootKinds(h)).toEqual([]);
    expect(lastState(h).self.looting).not.toBeNull();
    // 松开：窗口还在。
    h.mouse.buttons.clear();
    await h.frame(3);
    expect(h.read().mouseHoldBlocked).toBe(false);
    expect(h.read().self.looting).not.toBeNull();
    // 再点一下地面：这才是走开，窗口关掉，人接着走。
    h.mouse.buttons.add(0);
    await h.frame(2);
    h.mouse.buttons.clear();
    expect(h.read().self.looting).toBeNull();
    expect(hudEvents(h).at(-1)).toMatchObject({ kind: 'loot-close', reason: 'moved' });
    expect(item.alive).toBe(true);
    await h.frame(10);
    expect(Math.hypot(h.read().self.x - at.x, h.read().self.z - at.z)).toBeGreaterThan(0.3);
    expect(walked).toBeGreaterThan(0);
  });

  it('按住左键时按 F 但够不着东西：照常接着走；按住时窗口处理完了（done）也接着走', async () => {
    const { h, self } = await quietMatch();
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    await h.frame(3);
    await press(h, 'KeyF');
    expect(h.read().self.looting).toBeNull();
    const at = h.read().self;
    await h.frame(15);
    expect(h.read().mouseHoldBlocked).toBe(false);
    expect(h.read().moveGoal).not.toBeNull();
    expect(Math.hypot(h.read().self.x - at.x, h.read().self.z - at.z)).toBeGreaterThan(0.5);
    // 只有一件：按着左键开窗、分解，窗口关（done）后这次按住重新算移动。
    const now = h.read().self;
    placeLoot(h.driver.state, now.x, now.z + 1, 'boots', 0);
    await press(h, 'KeyF');
    expect(h.read().self.looting).not.toBeNull();
    await h.frame(GUARD_FRAMES);
    const stood = h.read().self;
    expect(Math.hypot(stood.x - now.x, stood.z - now.z)).toBeLessThan(0.2);
    await press(h, 'Digit2');
    expect(h.read().self.looting).toBeNull();
    expect(hudEvents(h).at(-1)).toMatchObject({ kind: 'loot-close', reason: 'done' });
    await h.frame(15);
    h.mouse.buttons.clear();
    expect(Math.hypot(h.read().self.x - stood.x, h.read().self.z - stood.z)).toBeGreaterThan(0.5);
  });

  it('比赛结束时窗口还开着：状态包里不再带窗口和“按 F”提示（不盖住结算画面）', async () => {
    const { h, self } = await quietMatch();
    placeLoot(h.driver.state, self.x + 1, self.z, 'weapon', 3);
    placeLoot(h.driver.state, self.x + 1.5, self.z, 'armor', 3);
    await press(h, 'KeyF');
    expect(lastState(h).self.looting).not.toBeNull();
    // 模拟层结束比赛时不关窗（之后也不再走步）：直接把状态改成“结束”，和那种情况一样。
    const state = h.driver.state;
    state.phase = 'finished';
    state.winnerId = 0;
    await h.frame(8);
    expect(h.read().self.looting).not.toBeNull();
    const hud = lastState(h);
    expect(hud.phase).toBe('finished');
    expect(hud.self.looting).toBeNull();
    expect(hud.self.lootPrompt).toBeNull();
  });
});

describe('HUD 命令经端口进来', () => {
  it('点提示 = F；点按钮带 uid；指针在 HUD 上时按住左键不算移动，移开后才算', async () => {
    const { h, self } = await quietMatch();
    const a = placeLoot(h.driver.state, self.x + 1, self.z, 'weapon', 2);
    const b = placeLoot(h.driver.state, self.x + 1.5, self.z, 'helmet', 2);
    h.send({ type: 'br-command', kind: 'loot-interact' });
    await h.frame(1);
    expect(lastState(h).self.looting!.item.uid).toBe(a.item.uid);
    await h.frame(GUARD_FRAMES);
    // 指针移到“替换”按钮上并按下左键：不设目的地，窗口不关。
    h.send({ type: 'br-command', kind: 'ui-pointer', over: 1 });
    await h.frame(1);
    expect(h.read().uiPointerOver).toBe(true);
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    h.send({ type: 'br-command', kind: 'loot-choice', choice: 'replace', itemUid: lastState(h).self.looting!.item.uid });
    await h.frame(3);
    h.mouse.buttons.clear();
    expect(h.read().moveGoal).toBeNull();
    expect(h.read().self.gear[0]).toBe(2);
    expect(h.read().self.looting).toMatchObject({ itemUid: b.item.uid });
    // 手快又点了一下（带的还是上一件的 uid）：丢弃。
    h.send({ type: 'br-command', kind: 'loot-choice', choice: 'dismantle', itemUid: a.item.uid });
    await h.frame(GUARD_FRAMES);
    expect(b.alive).toBe(true);
    expect(h.read().self.looting).toMatchObject({ itemUid: b.item.uid });
    // 指针离开 HUD 后在地面上按住左键：这才是移动，窗口关掉。
    h.send({ type: 'br-command', kind: 'ui-pointer', over: 0 });
    await h.frame(1);
    expect(h.read().uiPointerOver).toBe(false);
    h.mouse.buttons.add(0);
    await h.frame(3);
    h.mouse.buttons.clear();
    expect(h.read().self.looting).toBeNull();
    expect(lootKinds(h)).toEqual(['loot-replace', 'loot-close']);
    expect(hudEvents(h).at(-1)).toMatchObject({ kind: 'loot-close', reason: 'moved' });
  });

  it('自动分解门槛：命令进模拟、状态里回显；低于门槛的按 F 直接分解；重开后设置还在', async () => {
    const { h, self } = await quietMatch();
    expect(lastState(h).self.autoDismantleBelow).toBe(0);
    h.send({ type: 'br-command', kind: 'auto-dismantle', below: 2 });
    await h.frame(6);
    expect(h.read().self.autoDismantleBelow).toBe(2);
    expect(h.read().autoDismantleSetting).toBe(2);
    expect(lastState(h).self.autoDismantleBelow).toBe(2);
    placeLoot(h.driver.state, self.x + 1, self.z, 'weapon', 0);
    placeLoot(h.driver.state, self.x + 1.3, self.z, 'armor', 1);
    await h.frame(6);
    expect(lastState(h).self.lootPrompt).toMatchObject({ willAutoDismantle: true, count: 2 });
    await press(h, 'KeyF');
    expect(h.read().self.looting).toBeNull();
    expect(h.read().loot.alive).toBe(0);
    expect(h.read().self.exp).toBe(DISMANTLE_EXP[0] + DISMANTLE_EXP[1]);
    expect(hudEvents(h).filter((e) => e.kind === 'loot-dismantle').map((e) => (e.kind === 'loot-dismantle' ? e.auto : false))).toEqual([true, true]);
    // 自动分解也会立刻补发状态（余烬条要跟手）。
    expect(lastState(h).self.exp).toBe(h.read().self.exp);
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(4);
    expect(h.read().matchId).toBe(2);
    expect(h.read().autoDismantleSetting).toBe(2);
    expect(h.read().self.autoDismantleBelow).toBe(2);
    expect(h.read().self.exp).toBe(0);
  });
});

describe('升阶位经端口送达', () => {
  it('分解够数：realm-up 一条一条发来，跨大阶位的带 major；状态里的阶位和余烬条当帧更新；特效放了', async () => {
    const { h, self } = await quietMatch();
    const target = realmLevelForExp(DISMANTLE_EXP[7] + DISMANTLE_EXP[6]);
    expect(target).toBeGreaterThanOrEqual(3);
    placeLoot(h.driver.state, self.x + 1, self.z, 'armor', 7);
    placeLoot(h.driver.state, self.x + 1.4, self.z, 'armor', 6);
    await press(h, 'KeyF');
    await h.frame(GUARD_FRAMES);
    const fxBefore = { ...h.read().fxEmitted };
    await press(h, 'Digit2');
    await h.frame(GUARD_FRAMES);
    await press(h, 'Digit2');
    expect(h.read().self.realmLevel).toBe(target);
    const ups = hudEvents(h).filter((e) => e.kind === 'realm-up');
    expect(ups.map((e) => (e.kind === 'realm-up' ? e.level : -1))).toEqual(Array.from({ length: target }, (_, i) => i + 1));
    for (const e of ups) {
      if (e.kind !== 'realm-up') continue;
      expect(e.name).toBe(REALMS[e.level]!.name);
      expect(e.major).toBe(REALMS[e.level]!.major !== REALMS[e.level - 1]!.major);
      expect(e.powerAfter).toBeGreaterThan(e.powerBefore);
      expect(e.matchId).toBe(1);
    }
    const majors = ups.filter((e) => e.kind === 'realm-up' && e.major).length;
    expect(majors).toBe(REALMS[target]!.major);
    // 当帧的状态：阶位、余烬条、战力都已经是新的。
    const hud = lastState(h);
    expect(hud.self.realmLevel).toBe(target);
    expect(hud.self.exp).toBe(DISMANTLE_EXP[7] + DISMANTLE_EXP[6]);
    expect(hud.self.realmExpInto).toBe(hud.self.exp - REALMS[target]!.expRequired);
    expect(hud.self.power).toBe(h.read().self.power);
    expect(hud.self.maxHp).toBeGreaterThan(1000);
    expect(hud.self.looting).toBeNull();
    // 特效：每升一层一根光柱；跨大阶位多一圈大冲击环。
    const fx = h.read().fxEmitted;
    expect(fx.pillar! - fxBefore.pillar!).toBe(target);
    expect(fx.nova! - fxBefore.nova!).toBe(majors);
    expect(majors).toBeGreaterThanOrEqual(1);
  });
});

describe('预算和清理', () => {
  it('地上 250 件 + 7 个遗物 + 一堆被晕的怪：实体和材质数量不变，各自只画池子那么多', async () => {
    const { h, self } = await quietMatch();
    const base = h.read();
    const state = h.driver.state;
    for (let i = 0; i < 250; i += 1) placeLoot(state, self.x + ((i % 25) - 12) * 1.2, self.z + (Math.floor(i / 25) - 5) * 1.2, 'helmet', i % 8);
    for (let i = 1; i < state.fighters.length; i += 1) placeBag(state, self.x + i * 2 - 8, self.z + 9, state.fighters[i]!, [['weapon', i], ['armor', 7 - i], ['boots', 3]]);
    // 遗物不再当帧就是完整大小，等它们长出来再数。
    await h.frame(75);
    for (const m of state.monsters) m.stunTicks = 600;
    state.fighters[0]!.stunTicks = 30;
    await h.frame(12);
    const read = h.read();
    expect(read.loot).toMatchObject({ alive: 250, shown: LOOT_POOL });
    expect(read.bags).toMatchObject({ alive: 7, items: 21, shown: 7, gemsShown: 21 });
    expect(read.meshEntities).toBe(base.meshEntities);
    expect(read.materials).toBe(base.materials);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    expect(read.status.stunnedMonsters).toBeLessThanOrEqual(MONSTER_STUN_POOL);
    expect(read.status.stunnedFighters).toBe(1);
    expect(read.self.stunned).toBe(true);
    // 状态包：小地图带全部散件和遗物，标签最多 8 个，自己正在眩晕。
    const hud = lastState(h);
    expect(hud.minimap.loot.length).toBe(250 * 3);
    expect(hud.minimap.bags.length).toBe(7 * 3);
    expect(hud.lootLabels.length).toBeLessThanOrEqual(8);
    expect(hud.lootLabels.filter((l) => l.inReach).length).toBe(1);
    expect(hud.self.stunned).toBe(true);
    // 眩晕中按 F 开不了窗。
    await press(h, 'KeyF');
    expect(h.read().self.looting).toBeNull();
  });

  it('重开：散件、遗物、提示圈、状态标记全部清掉，指针状态复位，预算和开局一样', async () => {
    const { h, self } = await quietMatch();
    const base = h.read();
    const state = h.driver.state;
    for (let i = 0; i < 60; i += 1) placeLoot(state, self.x + (i % 10) - 5, self.z + Math.floor(i / 10) - 3, 'weapon', i % 8);
    placeBag(state, self.x + 1, self.z + 1, state.fighters[4]!, [['weapon', 6], ['helmet', 2]]);
    h.send({ type: 'br-command', kind: 'ui-pointer', over: 1 });
    await press(h, 'KeyF', 10);
    const busy = h.read();
    expect(busy.self.looting).not.toBeNull();
    expect(busy.loot.shown).toBe(LOOT_POOL);
    expect(busy.bags.shown).toBe(1);
    expect(busy.reachMarkShown).toBe(true);
    expect(busy.status.lootingFighters).toBe(1);
    expect(busy.uiPointerOver).toBe(true);
    // 窗口开着时不能按 R 重开（还活着）；用命令重开。
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(3);
    const fresh = h.read();
    expect(fresh.matchId).toBe(2);
    expect(fresh.self).toMatchObject({ looting: null, exp: 0, realmLevel: 0, gear: [-1, -1, -1, -1], stunned: false });
    expect(fresh.loot).toEqual({ total: 0, alive: 0, shown: 0 });
    expect(fresh.bags).toEqual({ total: 0, alive: 0, items: 0, shown: 0, gemsShown: 0 });
    expect(fresh.lootFocus).toEqual({ kind: 'none', id: -1 });
    expect(fresh.reachMarkShown).toBe(false);
    expect(fresh.status).toEqual({ stunnedFighters: 0, stunnedMonsters: 0, lootingFighters: 0 });
    expect(fresh.uiPointerOver).toBe(false);
    expect(fresh.meshEntities - fresh.monsters).toBe(base.meshEntities - base.monsters);
    expect(fresh.materials).toBe(base.materials);
    const hud = lastState(h);
    expect(hud.matchId).toBe(2);
    expect(hud.self).toMatchObject({ looting: null, lootPrompt: null, exp: 0, realmLevel: 0 });
    expect(hud.lootLabels).toEqual([]);
    expect(hud.minimap.loot).toEqual([]);
    expect(hud.minimap.bags).toEqual([]);
  });
});

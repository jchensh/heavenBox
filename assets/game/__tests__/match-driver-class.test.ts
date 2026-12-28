/**
 * 选职业的流程：对局驱动（纯逻辑）和整机（真正的根插件 + 假键鼠 + HUD 端口）。
 * 覆盖：停在选职业界面时间不走；同一个种子重建；再来一局沿用、换职业才再停；选的时候按的键不积压；状态当帧送达；没开职业时一切照旧。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { validatePluginAssetSource } from '@forgeax/engine/pack/source';
import { createMatch } from '../../sim/index.ts';
import type { ClassId, FighterInput, SimEvent } from '../../sim/types.ts';
import type { HudCommand } from '../../shared/royale-protocol.ts';
import { MatchDriver, NO_INPUT } from '../match-driver.ts';
import { clearLatch, createLatch, GOAL_STALL_TICKS } from '../player-input.ts';
import royalePack from '../royale.pack.ts';
import { quiet } from './loot-fixtures.ts';
import { disposeHarnesses, hudEvents, hudStates, install, type Harness } from './royale-harness.ts';

afterEach(() => disposeHarnesses());

const select = (classId: ClassId | 'auto'): HudCommand => ({ type: 'br-command', kind: 'select-class', classId });
const command = (kind: 'restart' | 'change-class' | 'loot-interact'): HudCommand => ({ type: 'br-command', kind });

describe('对局驱动：选职业', () => {
  const create = (classes = true) => {
    let n = 0;
    return new MatchDriver(() => 40 + n++, undefined, classes);
  };

  it('先停在选职业界面：对局建好了，但怎么 step 时间都不走，也没有事件', () => {
    const driver = create();
    expect(driver.classSelect).toEqual({ chosen: null });
    expect(driver.state.fighters.map((f) => f.classId)).toEqual(Array(8).fill(null));
    let events = 0;
    for (let i = 0; i < 120; i += 1) driver.step({ ...NO_INPUT, dash: true, moveX: 1 }, { beforeStep: () => (events += 1), onEvent: () => (events += 1) });
    expect(driver.state.tick).toBe(0);
    expect(events).toBe(0);
  });

  it('选完用同一个种子重建，和直接带着职业开的一局一模一样；没在选时再发不理', () => {
    const driver = create();
    expect(driver.applyCommand(select('gale'))).toBe(true);
    expect(driver.classSelect).toBeUndefined();
    expect(driver.matchId).toBe(2);
    expect(driver.state).toEqual(createMatch({ seed: 40, humanCount: 1, humanNames: ['玩家'], classes: 'auto', humanClasses: ['gale'] }));
    driver.step(NO_INPUT);
    expect(driver.state.tick).toBe(1);
    expect(driver.applyCommand(select('mist'))).toBe(false);
    expect(driver.state.fighters[0]!.classId).toBe('gale');
  });

  it('再来一局沿用上次的职业、不再停；换职业 = 新种子开一局停下来，卡片停在上次选的上面', () => {
    const driver = create();
    driver.applyCommand(select('mist'));
    expect(driver.applyCommand(command('restart'))).toBe(true);
    expect(driver.classSelect).toBeUndefined();
    expect(driver.state.seed).toBe(41);
    expect(driver.state.fighters[0]!.classId).toBe('mist');
    expect(driver.applyCommand(command('change-class'))).toBe(true);
    expect(driver.classSelect).toEqual({ chosen: 'mist' });
    expect(driver.state.seed).toBe(42);
    // 已经在选了：再点“换职业”、再来一局都不起作用。
    expect(driver.applyCommand(command('change-class'))).toBe(false);
    expect(driver.applyCommand(command('restart'))).toBe(false);
    expect(driver.canRestart()).toBe(false);
    expect(driver.state.seed).toBe(42);
    driver.applyCommand(select('cleaver'));
    expect(driver.state).toMatchObject({ seed: 42, fighters: [{ classId: 'cleaver' }, {}, {}, {}, {}, {}, {}, {}] });
  });

  it("'auto' = 按种子分：每局可能不一样，也不当成“上次选的”；不认识的职业不理", () => {
    const driver = create();
    expect(driver.applyCommand(select('wizard' as ClassId))).toBe(false);
    expect(driver.classSelect).toEqual({ chosen: null });
    driver.applyCommand(select('auto'));
    const auto = (seed: number) => createMatch({ seed, classes: 'auto' }).fighters.map((f) => f.classId);
    expect(driver.state.fighters.map((f) => f.classId)).toEqual(auto(40));
    driver.applyCommand(command('restart'));
    expect(driver.state.fighters.map((f) => f.classId)).toEqual(auto(41));
    driver.applyCommand(command('change-class'));
    expect(driver.classSelect).toEqual({ chosen: null });
  });

  it('选的时候打开 AI 代打：选完生效；点过的拾取作废', () => {
    const driver = create();
    driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 1 });
    driver.applyCommand(command('loot-interact'));
    driver.applyCommand(select('cleaver'));
    expect(driver.state.fighters[0]!.isBot).toBe(true);
    expect(driver.interactPending).toBe(false);
  });

  it('没开职业：直接开打，没有人有职业，选职业 / 换职业的命令不起作用，输入里也不带新设置', () => {
    const driver = create(false);
    expect(driver.classSelect).toBeUndefined();
    expect(driver.applyCommand(select('gale'))).toBe(false);
    expect(driver.applyCommand(command('change-class'))).toBe(false);
    expect(driver.matchId).toBe(1);
    expect(driver.state).toEqual(createMatch({ seed: 40, humanCount: 1, humanNames: ['玩家'] }));
    driver.applyCommand({ type: 'br-command', kind: 'auto-keep-main', on: 0 });
    expect(Object.keys(driver.composeInput(NO_INPUT))).not.toContain('autoKeepMain');
  });

  it('“带主词条的不自动分解”：每局第一步、改了以后、AI 交还以后各带一次，跨局保留', () => {
    const driver = create();
    driver.applyCommand({ type: 'br-command', kind: 'auto-keep-main', on: 0 });
    driver.applyCommand(select('cleaver'));
    const next = () => driver.composeInput(NO_INPUT).autoKeepMain;
    expect([next(), next()]).toEqual([false, undefined]);
    driver.applyCommand({ type: 'br-command', kind: 'auto-keep-main', on: 1 });
    expect([next(), next()]).toEqual([true, undefined]);
    driver.applyCommand({ type: 'br-command', kind: 'auto-keep-main', on: 0 });
    next();
    driver.applyCommand(command('restart'));
    expect(next()).toBe(false);
    driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 1 });
    driver.applyCommand({ type: 'br-command', kind: 'auto-keep-main', on: 1 });
    expect(next()).toBeUndefined();
    driver.applyCommand({ type: 'br-command', kind: 'autopilot', value: 0 });
    expect(next()).toBe(true);
  });

  it('clearLatch 把记着的键全部清掉', () => {
    const latch = { dash: true, whirlwind: true, dashHeld: 5, whirlwindHeld: 9, restart: true, interact: true, lootChoice: 'replace' as const };
    clearLatch(latch);
    expect(latch).toEqual(createLatch());
  });
});

describe('根插件：选职业界面', () => {
  const SEED = 20261225;
  const open = () => install({ config: { seed: SEED, classes: true } });
  const last = (h: Harness) => hudStates(h).at(-1)!;

  it('正式运行的包声明带 classes: true，引擎的包校验认这种写法', async () => {
    const built = await royalePack.build({} as never);
    if (!built.ok) throw new Error('包没有建出来');
    const source = (built.value as Record<string, unknown>)['plugin/engine'];
    expect(source).toMatchObject({ kind: 'plugin', config: { classes: true } });
    expect(validatePluginAssetSource(source).ok).toBe(true);
  });

  it('加载完停住：画面和 HUD 照常发，时间不走；选完当帧就送达新的一局并开打', async () => {
    const h = open();
    await h.frame(60);
    const waiting = hudStates(h);
    expect(waiting.length).toBeGreaterThanOrEqual(10);
    for (const s of waiting) expect(s).toMatchObject({ matchId: 1, timeSec: 0, classSelect: { chosen: null }, self: { lootPrompt: null } });
    expect(Object.keys(last(h).self)).not.toContain('cls');
    expect(h.read()).toMatchObject({ classSelect: true, tick: 0, seed: SEED, self: { classId: null } });
    const monsters = h.driver.state.monsters.map((m) => [m.x, m.z]);

    h.send(select('mist'));
    await h.frame(1);
    expect(h.read()).toMatchObject({ classSelect: false, matchId: 2, tick: 1, seed: SEED, self: { classId: 'mist', styleTier: 0, fury: 0, casting: null } });
    expect(last(h)).toMatchObject({ matchId: 2, self: { cls: { id: 'mist' }, autoKeepMain: true } });
    expect(Object.keys(last(h))).not.toContain('classSelect');
    expect(h.driver.state.monsters.length).toBe(monsters.length);
    await h.frame(30);
    expect(h.read().tick).toBe(31);
  });

  it('选的时候按的键不积压：空格 / Q / R / F、按着左键都不会带进第一步', async () => {
    const h = open();
    await h.frame(2);
    h.mouse.position = { x: 1200, y: 300 };
    h.mouse.buttons.add(0);
    for (const code of ['Space', 'KeyQ', 'KeyR', 'KeyF']) h.keyboard.pressed.add(code);
    await h.frame(3);
    expect(h.read()).toMatchObject({ matchId: 1, tick: 0, classSelect: true, moveGoal: null });
    // 和选职业的消息同一帧按下的空格也不算。
    h.keyboard.pressed.add('Space');
    h.send(select('cleaver'));
    await h.frame(1);
    quiet(h.driver.state);
    const at = h.read().self;
    await h.frame(20);
    expect(h.read()).toMatchObject({ matchId: 2, moveGoal: null, self: { x: at.x, z: at.z } });
    expect(hudEvents(h).some((e) => e.kind === 'skill')).toBe(false);
    // 松开再按：照常朝指针走。
    h.mouse.buttons.clear();
    await h.frame(1);
    h.mouse.buttons.add(0);
    await h.frame(10);
    expect(h.read().moveGoal).not.toBeNull();
    expect(Math.hypot(h.read().self.x - at.x, h.read().self.z - at.z)).toBeGreaterThan(0.2);
  });

  it('手快：冲刺里按的 Q 落地就起手；留着的键不带进下一局', async () => {
    const press = async (h: Harness, code: string) => {
      h.keyboard.pressed.add(code);
      await h.frame(1);
    };
    const start = async () => {
      const h = open();
      h.send(select('cleaver'));
      await h.frame(2);
      quiet(h.driver.state);
      await press(h, 'Space');
      await h.frame(3);
      expect(h.driver.state.fighters[0]!.dashTicks).toBeGreaterThan(4);
      await press(h, 'KeyQ');
      expect(h.read().self.casting).toBeNull();
      return h;
    };
    const plain = await start();
    await plain.frame(12);
    expect(plain.read().self.casting?.skill).toBe('verdict');
    // 同样的开头，Q 还留着的时候重开一局：新的一局里人不会自己放技能。
    const again = await start();
    again.send(command('restart'));
    await again.frame(20);
    expect(again.read()).toMatchObject({ matchId: 3, self: { casting: null } });
    expect(hudEvents(again).some((e) => e.matchId === 3 && (e.kind === 'cast' || e.kind === 'skill'))).toBe(false);
  });

  it('按 R 再来一局沿用职业；换职业当帧回到选职业界面', async () => {
    const h = open();
    h.send(select('bloodpact'));
    await h.frame(2);
    h.driver.state.fighters[0]!.alive = false;
    h.keyboard.pressed.add('KeyR');
    await h.frame(1);
    expect(h.read()).toMatchObject({ matchId: 3, classSelect: false, self: { classId: 'bloodpact' } });
    expect(h.read().seed).not.toBe(SEED);
    h.send(command('change-class'));
    await h.frame(1);
    expect(last(h)).toMatchObject({ matchId: 4, classSelect: { chosen: 'bloodpact' }, timeSec: 0 });
    await h.frame(10);
    expect(h.read()).toMatchObject({ matchId: 4, tick: 0, classSelect: true });
  });

  it('展台（调试）不等人选：直接随便分一个开打', async () => {
    const h = open();
    await h.frame(2);
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 5 });
    await h.frame(3);
    expect(h.read().classSelect).toBe(false);
    expect(h.read().tick).toBeGreaterThan(0);
  });

  it('自己的前摇、大招、流派等级变了：当帧补发一包，不等每秒 15 次的节拍', async () => {
    const h = open();
    h.send(select('cleaver'));
    await h.frame(2);
    quiet(h.driver.state);
    await h.frame(2);
    let extra: SimEvent | null = null;
    const step = h.driver.step.bind(h.driver);
    h.driver.step = (input: FighterInput, hooks = {}) => {
      step(input, hooks);
      if (extra !== null) hooks.onEvent?.(extra, h.driver.state);
    };
    const sent = async (event: SimEvent | null) => {
      extra = event;
      const before = hudStates(h).length;
      await h.frame(8);
      return hudStates(h).length - before;
    };
    const start: SimEvent = { type: 'cast-start', fighterId: 0, skill: 'verdict', ult: false, x: 0, z: 0, dirX: 0, dirZ: 1, seconds: 0.35 };
    expect(await sent(null)).toBeLessThanOrEqual(3);
    expect(await sent(start)).toBe(8);
    expect(await sent({ type: 'style-tier', fighterId: 0, from: 0, to: 1 })).toBe(8);
    expect(await sent({ ...start, fighterId: 4, x: 900 })).toBeLessThanOrEqual(3);
    expect(hudEvents(h).filter((e) => e.kind === 'cast').length).toBe(8);
  });

  it('站定的前摇不会把“朝指针走”的目的地取消掉（真被挡住照样取消）', async () => {
    for (const casting of [true, false]) {
      const h = open();
      h.send(select('cleaver'));
      await h.frame(2);
      const self = quiet(h.driver.state);
      const { x, z } = self;
      h.mouse.position = { x: 1200, y: 300 };
      h.mouse.buttons.add(0);
      await h.frame(1);
      h.mouse.buttons.clear();
      for (let i = 0; i < GOAL_STALL_TICKS + 5; i += 1) {
        // 每一步都放回原位 = 站着没动。
        Object.assign(self, { x, z });
        self.cls.cast = casting ? { skill: 'finale', ult: true, dirX: 0, dirZ: 1, ticks: 20, totalTicks: 36 } : null;
        await h.frame(1);
      }
      expect(h.read().moveGoal !== null, `前摇 ${casting}`).toBe(casting);
    }
  });

  it('逐风点地板松手后，朝身后的怪放掠风斩：人被带远了，目的地还在，掠完接着走到', async () => {
    const h = open();
    h.send(select('gale'));
    await h.frame(2);
    const state = h.driver.state;
    const self = quiet(state);
    // 只留一只打不死、不还手的怪，免得别的怪搅进来。
    state.monsters.forEach((m, i) => {
      m.alive = i === 0;
    });
    h.mouse.position = { x: 1200, y: 300 };
    h.mouse.buttons.add(0);
    await h.frame(1);
    h.mouse.buttons.clear();
    await h.frame(5);
    const goal = h.read().moveGoal!;
    const away = () => Math.hypot(goal.x - self.x, goal.z - self.z);
    const before = away();
    const dirX = (goal.x - self.x) / before, dirZ = (goal.z - self.z) / before;
    const monster = state.monsters[0]!;
    Object.assign(monster, { x: self.x - dirX * 1.8, z: self.z - dirZ * 1.8, hp: 1e6, maxHp: 1e6, atk: 0 });
    await h.frame(2);
    h.keyboard.pressed.add('KeyQ');
    await h.frame(1);
    expect(h.read().self.casting?.skill).toBe('skim');
    let farthest = 0;
    for (let i = 0; i < 40; i += 1) {
      await h.frame(1);
      farthest = Math.max(farthest, away());
    }
    // 真的朝反方向掠出去了，不是原地放的。
    expect(farthest).toBeGreaterThan(before + 3);
    await h.frame(20);
    expect(h.read().moveGoal).toEqual(goal);
    for (let i = 0; i < 300 && h.read().moveGoal !== null; i += 1) await h.frame(1);
    expect(h.read().moveGoal).toBeNull();
    expect(away()).toBeLessThan(0.5);
  });
});

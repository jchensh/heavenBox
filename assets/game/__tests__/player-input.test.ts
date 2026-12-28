import { describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASS_SYSTEM, LOOT_KEYS } from '../../sim/config.ts';
import { createMatch, stepMatch } from '../../sim/index.ts';
import type { ClassId, FighterInput, MatchState, SimEvent } from '../../sim/types.ts';
import { classArena, dummy } from '../../sim/__tests__/class-arena.ts';
import { inp, makeItem, placeLoot } from '../../sim/__tests__/helpers.ts';
import {
  createLatch, createMoveGoal, KEY_HOLD_TICKS, keyWait, WINDOW_KEY_HOLD_TICKS, GOAL_STALL_TICKS, GOAL_STOP_RADIUS, goalMove, KEYS, latchKeys, type MoveGoal, screenMove, setMoveGoal, takeFighterInput,
} from '../player-input.ts';
import { CAMERA_FOV, createCameraRig, stepCamera } from '../royale-camera.ts';
import { createProjector } from '../screen-projection.ts';
import { FakeKeyboard } from './royale-harness.ts';

/** 真实的镜头姿势（跟着原点处的角色）下的投影：用来核对“按键方向 = 屏幕方向”。 */
function realProjector() {
  const rig = createCameraRig();
  stepCamera(rig, 0, 0, 0, 1 / 60, 0);
  return createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
}

function keys(...codes: string[]): FakeKeyboard {
  const keyboard = new FakeKeyboard();
  for (const code of codes) keyboard.down.add(code);
  return keyboard;
}

/** 自己的空格还要 ticks 步才好（冷却是从“还存着几次”推出来的，要一起改）。 */
function dashIn(s: MatchState, ticks: number): void {
  const f = s.fighters[0]!;
  f.cls.dashCharges = 0;
  f.cls.dashRechargeTicks = ticks;
  f.skillCdTicks[0] = ticks;
}

describe('W/A/S/D：相对屏幕的固定方向', () => {
  it('W 往 +Z（北）走，S 往 -Z 走；D 往 -X 走，A 往 +X 走', () => {
    expect(takeFighterInput(keys('KeyW'), createLatch())).toMatchObject({ moveX: 0, moveZ: 1 });
    expect(takeFighterInput(keys('KeyS'), createLatch())).toMatchObject({ moveX: 0, moveZ: -1 });
    expect(takeFighterInput(keys('KeyD'), createLatch())).toMatchObject({ moveX: -1, moveZ: 0 });
    expect(takeFighterInput(keys('KeyA'), createLatch())).toMatchObject({ moveX: 1, moveZ: 0 });
  });

  it('和画面对得上：按真实镜头投影，D 走出去的点在屏幕右边，A 在左边，W 在上面，S 在下面', () => {
    const project = realProjector();
    const centre = project(0, 0, 0);
    const after = (code: string) => {
      const input = takeFighterInput(keys(code), createLatch());
      return project(input.moveX * 3, 0, input.moveZ * 3);
    };
    expect(after('KeyD').sx).toBeGreaterThan(centre.sx + 0.05);
    expect(after('KeyA').sx).toBeLessThan(centre.sx - 0.05);
    expect(after('KeyW').sy).toBeLessThan(centre.sy - 0.05);
    expect(after('KeyS').sy).toBeGreaterThan(centre.sy + 0.05);
    // 左右走不改变屏幕高度，上下走不改变屏幕左右（镜头没有歪）。
    expect(after('KeyD').sy).toBeCloseTo(centre.sy, 6);
    expect(after('KeyW').sx).toBeCloseTo(centre.sx, 6);
  });

  it('斜着走不会更快（长度不超过 1）', () => {
    const move = screenMove(1, 1);
    expect(Math.hypot(move.x, move.z)).toBeCloseTo(1);
    expect(move.x).toBeLessThan(0);
    expect(move.z).toBeGreaterThan(0);
  });

  it('技能键按一下只生效一步；按住方向键每步都生效', () => {
    const keyboard = new FakeKeyboard();
    const latch = createLatch();
    keyboard.down.add('KeyW');
    keyboard.pressed.add('Space');
    keyboard.pressed.add('KeyQ');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    // 之后又过了一个没有新按键的画面帧，技能键仍然留在 latch 里。
    latchKeys(keyboard, latch);
    const first = takeFighterInput(keyboard, latch);
    expect(first).toEqual({ moveX: 0, moveZ: 1, dash: true, whirlwind: true, interact: false, lootChoice: 'none' });
    const second = takeFighterInput(keyboard, latch);
    expect(second.dash).toBe(false);
    expect(second.whirlwind).toBe(false);
    expect(second.moveZ).toBeCloseTo(1);
  });

  it('没有键盘（无界面）时输入为零', () => {
    expect(takeFighterInput(undefined, createLatch())).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
  });
});

describe('搜刮按键：F 拾取，1 替换，2 分解', () => {
  it('键位取自 config 的 LOOT_KEYS', () => {
    expect(KEYS.interact).toBe(LOOT_KEYS.interact.code);
    expect(KEYS.replace).toBe(LOOT_KEYS.replace.code);
    expect(KEYS.dismantle).toBe(LOOT_KEYS.dismantle.code);
    expect([KEYS.interact, KEYS.replace, KEYS.dismantle]).toEqual(['KeyF', 'Digit1', 'Digit2']);
    // 不和别的键冲突（R 仍然是再来一局）。
    expect(new Set(Object.values(KEYS)).size).toBe(Object.values(KEYS).length);
  });

  it('按一下只生效一个模拟步；隔了几个画面帧才到模拟步也不会丢', () => {
    const keyboard = new FakeKeyboard();
    const latch = createLatch();
    keyboard.pressed.add('KeyF');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    latchKeys(keyboard, latch);
    latchKeys(keyboard, latch);
    expect(takeFighterInput(keyboard, latch)).toMatchObject({ interact: true, lootChoice: 'none' });
    expect(takeFighterInput(keyboard, latch)).toMatchObject({ interact: false, lootChoice: 'none' });
    keyboard.pressed.add('Digit1');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    expect(takeFighterInput(keyboard, latch)).toMatchObject({ interact: false, lootChoice: 'replace' });
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('none');
    keyboard.pressed.add('Digit2');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('dismantle');
    // 按住不放不会连发（justPressed 只在按下那一帧为真）。
    keyboard.down.add('Digit2');
    latchKeys(keyboard, latch);
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('none');
  });

  it('两个模拟步之间先按 1 再按 2：以后按的为准', () => {
    const keyboard = new FakeKeyboard();
    const latch = createLatch();
    keyboard.pressed.add('Digit1');
    latchKeys(keyboard, latch);
    keyboard.pressed.clear();
    keyboard.pressed.add('Digit2');
    latchKeys(keyboard, latch);
    expect(takeFighterInput(keyboard, latch).lootChoice).toBe('dismantle');
  });

  it('按 F 会取消“朝指针走”的目的地（不然人接着走，把刚开的窗口关掉）；移动键照常给出方向', () => {
    const goal = goalAt(10, 0);
    const latch = createLatch();
    latch.interact = true;
    const input = takeFighterInput(new FakeKeyboard(), latch, goal, 0, 0);
    expect(input).toMatchObject({ moveX: 0, moveZ: 0, interact: true });
    expect(goal.active).toBe(false);
    // 按着 W 的同时按 F：方向照给（模拟层自己决定这一步不走、窗口先不“上膛”）。
    const held = createLatch();
    held.interact = true;
    expect(takeFighterInput(keys('KeyW'), held)).toMatchObject({ moveX: 0, moveZ: 1, interact: true });
    // 1 / 2 不影响目的地（走路时按到数字键不会停下）。
    const walking = goalAt(10, 0);
    const choice = createLatch();
    choice.lootChoice = 'replace';
    expect(takeFighterInput(new FakeKeyboard(), choice, walking, 0, 0).moveX).toBeCloseTo(1);
    expect(walking.active).toBe(true);
  });
});

describe('手快时先留住按键（只对有职业的人）', () => {
  type Press = Record<number, readonly ('Space' | 'KeyQ')[]>;
  interface Options { ticks?: number; code?: string; each?: (s: MatchState, t: number) => void }
  /** 真的走规则：第 t 步按下 press[t] 那些键，一直按着 D；返回自己每一步收到的输入和发生的“冲出去 / 起手”。 */
  function play(s: MatchState, press: Press, { ticks = 60, code = 'KeyD', each }: Options = {}) {
    const latch = createLatch();
    const sent: FighterInput[] = [];
    const log: string[] = [];
    for (let t = 0; t < ticks; t += 1) {
      each?.(s, t);
      const keyboard = keys(code);
      for (const key of press[t] ?? []) keyboard.pressed.add(key);
      latchKeys(keyboard, latch);
      const self = s.fighters[0]!;
      const input = takeFighterInput(keyboard, latch, undefined, self.x, self.z, keyWait(self, s.tick));
      sent.push(input);
      stepMatch(s, [input, ...Array.from({ length: 7 }, () => inp())]);
      for (const e of s.events as SimEvent[]) {
        if (e.type === 'dash' && e.fighterId === 0) log.push(`冲@${t}`);
        if (e.type === 'cast-start' && e.fighterId === 0) log.push(`${e.skill}@${t}`);
      }
    }
    return { log, sent, latch };
  }
  const names = (log: readonly string[]) => log.map((x) => x.split('@')[0]);
  const at = (x: string | undefined) => Number(x?.split('@')[1]);

  it.each(CLASS_IDS)('%s：空格后 50～250 毫秒按 Q，落地的那一步就起手', (id) => {
    const landed = classArena([id]);
    play(landed, { 0: ['Space'] }, { ticks: 1 });
    const land = landed.fighters[0]!.dashTicks;
    expect(land).toBeGreaterThan(6);
    for (const gap of [3, 6, 9, 11]) {
      const { log } = play(classArena([id]), { 0: ['Space'], [gap]: ['KeyQ'] });
      expect(names(log), `${id} 隔 ${gap} 步`).toEqual(['冲', expect.not.stringMatching('冲')]);
      expect(at(log[1]), `${id} 隔 ${gap} 步`).toBe(Math.max(gap, land));
    }
  });

  it('同一步里一起按下空格和 Q：先冲，落地放 Q', () => {
    expect(names(play(classArena(['cleaver']), { 0: ['Space', 'KeyQ'] }).log)).toEqual(['冲', 'verdict']);
  });

  it('逐风：100 毫秒内连点两下空格冲两次；后面再跟一下 Q 也接得上', () => {
    for (const gap of [3, 6, 11]) expect(names(play(classArena(['gale']), { 0: ['Space'], [gap]: ['Space'] }).log), String(gap)).toEqual(['冲', '冲']);
    expect(names(play(classArena(['gale']), { 0: ['Space'], 6: ['Space'], 9: ['KeyQ'] }).log)).toEqual(['冲', '冲', 'skim']);
  });

  it('前摇里、掠风斩滑着的时候按空格：放完马上冲', () => {
    // 逐风：前摇 12 步 + 滑 15 步；在前摇末尾和滑行中按都接得上。
    for (const gap of [11, 15, 26]) expect(names(play(classArena(['gale']), { 0: ['KeyQ'], [gap]: ['Space'] }).log), String(gap)).toEqual(['skim', '冲']);
    for (const gap of [6, 15, 20]) expect(names(play(classArena(['cleaver']), { 0: ['KeyQ'], [gap]: ['Space'] }).log), String(gap)).toEqual(['verdict', '冲']);
  });

  it('掠风斩滑着时留住的空格，规则层最早肯收的那一步就交：不会多等一步', () => {
    // 不经过输入层，直接在第 t 步交一个空格，找规则层最早肯收的是哪一步。
    const accepted = (t: number) => {
      const s = classArena(['gale']);
      for (let i = 0; i <= t; i += 1) {
        stepMatch(s, [inp({ moveX: -1, whirlwind: i === 0, dash: i === t }), ...Array.from({ length: 7 }, () => inp())]);
      }
      return (s.events as SimEvent[]).some((e) => e.type === 'dash' && e.fighterId === 0);
    };
    let first = 1;
    while (!accepted(first)) first += 1;
    expect(first).toBeGreaterThan(20);
    for (const gap of [first - 10, first - 1]) {
      expect(play(classArena(['gale']), { 0: ['KeyQ'], [gap]: ['Space'] }).log, `第 ${gap} 步按`).toEqual(['skim@0', `冲@${first}`]);
    }
  });

  it('空格的冷却这一步刚好转完，同时按下空格和 Q：照样先冲，落地放 Q', () => {
    const s = classArena(['cleaver']);
    dashIn(s, 1);
    expect(names(play(s, { 0: ['Space', 'KeyQ'] }).log)).toEqual(['冲', 'verdict']);
  });

  it('Q 留着的时候又按了一下：从新的这一下重新数 0.3 秒', () => {
    // 逐风连冲两次一共 20 多步，第 2 步按的 Q 等不到落地就过期；第 10 步又按一下就接得上。
    expect(names(play(classArena(['gale']), { 0: ['Space'], 2: ['KeyQ'], 3: ['Space'] }).log)).toEqual(['冲', '冲']);
    expect(names(play(classArena(['gale']), { 0: ['Space'], 2: ['KeyQ'], 3: ['Space'], 10: ['KeyQ'] }).log)).toEqual(['冲', '冲', 'skim']);
  });

  it('战意满着连点两下 Q：只放大招，后面不会自己再跟一个普通 Q', () => {
    for (const id of CLASS_IDS) {
      for (const gap of [3, 6, 12]) {
        const s = classArena([id]);
        const f = s.fighters[0]!;
        f.realmLevel = CLASS_SYSTEM.ultRealmLevel;
        f.cls.fury = CLASS_SYSTEM.furyMax;
        expect(play(s, { 0: ['KeyQ'], [gap]: ['KeyQ'] }, { ticks: 90 }).log, `${id} 隔 ${gap} 步`).toHaveLength(1);
      }
    }
  });

  it('最多留 0.3 秒，过期作废：大招前摇刚开始就按的空格不会过了半秒才冲出去', () => {
    expect(KEY_HOLD_TICKS).toBe(18);
    const s = classArena(['cleaver']);
    s.fighters[0]!.realmLevel = CLASS_SYSTEM.ultRealmLevel;
    s.fighters[0]!.cls.fury = CLASS_SYSTEM.furyMax;
    const { log, latch } = play(s, { 0: ['KeyQ'], 3: ['Space'] }, { ticks: 90 });
    expect(names(log)).toEqual(['finale']);
    expect(latch).toEqual(createLatch());
    // 留着的时候又按了一下：从新的这一下算起。
    const again = classArena(['cleaver']);
    again.fighters[0]!.realmLevel = CLASS_SYSTEM.ultRealmLevel;
    again.fighters[0]!.cls.fury = CLASS_SYSTEM.furyMax;
    expect(names(play(again, { 0: ['KeyQ'], 10: ['Space'], 25: ['Space'] }, { ticks: 90 }).log)).toEqual(['finale', '冲']);
  });

  it('眩晕、已经淘汰：当场清掉，不留', () => {
    const cases: [string, (s: MatchState) => void][] = [
      ['眩晕', (s) => { s.fighters[0]!.stunTicks = 9; }],
      ['淘汰', (s) => { s.fighters[0]!.alive = false; }],
    ];
    for (const [name, set] of cases) {
      const s = classArena(['cleaver']);
      set(s);
      const { sent, latch, log } = play(s, { 0: ['Space', 'KeyQ'] }, { ticks: 1, code: 'none' });
      expect(sent[0], name).toMatchObject({ dash: true, whirlwind: true });
      expect(latch, name).toEqual(createLatch());
      expect(log, name).toEqual([]);
    }
    // 前摇里留着的空格，被晕的那一下也清掉。
    const s = classArena(['cleaver']);
    const stunned = play(s, { 0: ['KeyQ'], 10: ['Space'] }, { ticks: 60, each: (m, t) => { if (t === 12) { m.fighters[0]!.cls.cast = null; m.fighters[0]!.stunTicks = 12; } } });
    expect(names(stunned.log)).toEqual(['verdict']);
  });

  it('打怪时也一样（有目标，方向朝目标）', () => {
    const s = classArena(['bloodpact']);
    dummy(s, 0, 6, 0);
    expect(names(play(s, { 0: ['Space'], 6: ['KeyQ'] }).log)).toEqual(['冲', 'whirl']);
  });

  it('没有职业的人一步都不留：每一步交上去的和以前一样', () => {
    const plain = () => {
      const s = createMatch({ seed: 11, humanCount: 8 });
      for (const m of s.monsters) m.alive = false;
      return s;
    };
    const { sent } = play(plain(), { 0: ['Space'], 4: ['Space', 'KeyQ'], 30: ['KeyQ'] }, { ticks: 40 });
    expect(sent.flatMap((x, t) => (x.dash ? [`空格@${t}`] : []))).toEqual(['空格@0', '空格@4']);
    expect(sent.flatMap((x, t) => (x.whirlwind ? [`Q@${t}`] : []))).toEqual(['Q@4', 'Q@30']);
  });
});

describe('对比窗口开着时按“方向 + 空格”冲走（只对有职业的人）', () => {
  type Code = 'Space' | 'KeyQ';
  interface Case { press: Record<number, readonly Code[]>; /** 哪些步按着 D。 */ held: (t: number) => boolean; /** 按着 D 走过去开的窗。 */ walking?: boolean; setup?: (s: MatchState) => void }
  /** 先按 F 开窗，再一步步按键；返回自己身上发生的事（第 0 步 = 开窗后的第一步）。 */
  function play(id: ClassId | null, { press, held, walking = false, setup }: Case, ticks = 40) {
    const s = id === null ? createMatch({ seed: 11, humanCount: 8 }) : classArena([id]);
    for (const m of s.monsters) m.alive = false;
    placeLoot(s, s.fighters[0]!.x, s.fighters[0]!.z, makeItem('helmet', 2));
    const rest = Array.from({ length: 7 }, () => inp());
    stepMatch(s, [inp({ interact: true, moveX: walking ? -1 : 0 }), ...rest]);
    expect(s.fighters[0]!.looting).not.toBeNull();
    setup?.(s);
    const latch = createLatch();
    const log: string[] = [];
    for (let t = 0; t < ticks; t += 1) {
      const keyboard = held(t) ? keys('KeyD') : keys();
      for (const code of press[t] ?? []) keyboard.pressed.add(code);
      latchKeys(keyboard, latch);
      const self = s.fighters[0]!;
      stepMatch(s, [takeFighterInput(keyboard, latch, undefined, self.x, self.z, keyWait(self, s.tick)), ...rest]);
      for (const e of s.events as SimEvent[]) {
        if (!('fighterId' in e) || e.fighterId !== 0) continue;
        if (e.type === 'loot-close') log.push(`关窗@${t}`);
        if (e.type === 'dash') log.push(`冲@${t}`);
        if (e.type === 'cast-start') log.push(`${e.skill}@${t}`);
      }
    }
    return { log, latch, self: s.fighters[0]! };
  }
  const from = (t0: number) => (t: number) => t >= t0;

  it.each(CLASS_IDS)('%s：空格比方向早按 0.1 秒以内，方向一到就关窗冲走；同一步按、方向先按也一样', (id) => {
    expect(WINDOW_KEY_HOLD_TICKS).toBe(6);
    for (const early of [0, 1, 3, 6]) {
      expect(play(id, { press: { 5: ['Space'] }, held: from(5 + early) }).log, `空格早 ${early} 步`).toEqual([`关窗@${5 + early}`, `冲@${5 + early}`]);
    }
    expect(play(id, { press: { 6: ['Space'] }, held: from(5) }).log).toEqual(['关窗@5', '冲@6']);
  });

  it('早太多就作废：方向到了只关窗，人走开，不会冲', () => {
    const { log, latch } = play('cleaver', { press: { 5: ['Space', 'KeyQ'] }, held: from(12) });
    expect(log).toEqual(['关窗@12']);
    expect(latch).toEqual(createLatch());
  });

  it('只按空格或 Q、不按方向：窗口不关，人不动，按键过期清掉', () => {
    const { log, latch, self } = play('cleaver', { press: { 5: ['Space', 'KeyQ'], 20: ['Space'] }, held: () => false });
    expect(log).toEqual([]);
    expect(latch).toEqual(createLatch());
    expect(self.looting).not.toBeNull();
  });

  it.each(CLASS_IDS)('%s：按着方向走过去开的窗，不用松手，按空格就冲走；不按空格窗口照旧开着', (id) => {
    expect(play(id, { press: { 5: ['Space'] }, held: () => true, walking: true }).log).toEqual(['关窗@6', '冲@6']);
    expect(play(id, { press: {}, held: () => true, walking: true }).log).toEqual([]);
    // 只有空格算“我要冲走”：按 Q 不关窗（和以前一样）。
    expect(play(id, { press: { 5: ['KeyQ'] }, held: () => true, walking: true }).log).toEqual([]);
  });

  it('按着方向开的窗，空格还在冷却：窗口不关（冲不出去，就不能只把窗口关了）', () => {
    expect(play('cleaver', { press: { 5: ['Space'] }, held: () => true, walking: true, setup: (s) => dashIn(s, 200) }).log).toEqual([]);
  });

  it('空格和 Q 一起先按：方向到了先冲，落地放 Q；只按 Q 就是关窗放 Q', () => {
    const both = play('cleaver', { press: { 5: ['Space', 'KeyQ'] }, held: from(7) }).log;
    expect(both.map((x) => x.split('@')[0])).toEqual(['关窗', '冲', 'verdict']);
    expect(play('cleaver', { press: { 5: ['KeyQ'] }, held: from(7) }).log).toEqual(['关窗@7', 'verdict@7']);
  });

  it('窗口开着时被晕：留着的空格当场作废', () => {
    const s = classArena(['cleaver']);
    placeLoot(s, 20, 0, makeItem('helmet', 2));
    stepMatch(s, [inp({ interact: true })]);
    const latch = createLatch();
    latch.dash = true;
    takeFighterInput(keys(), latch, undefined, 0, 0, keyWait(s.fighters[0], s.tick));
    expect(latch.dash).toBe(true);
    s.fighters[0]!.stunTicks = 9;
    takeFighterInput(keys(), latch, undefined, 0, 0, keyWait(s.fighters[0], s.tick));
    expect(latch).toEqual(createLatch());
  });

  it('没有职业的人和以前一样：同一步按才冲，早 1 步只关窗，按着方向开的窗按空格没反应', () => {
    expect(play(null, { press: { 5: ['Space'] }, held: from(5) }).log).toEqual(['关窗@5', '冲@5']);
    expect(play(null, { press: { 5: ['Space'] }, held: from(6) }).log).toEqual(['关窗@6']);
    expect(play(null, { press: { 5: ['Space'] }, held: () => true, walking: true }).log).toEqual([]);
  });
});

/** 一个刚设定好的目的地。 */
function goalAt(x: number, z: number): MoveGoal {
  const goal = createMoveGoal();
  setMoveGoal(goal, x, z);
  return goal;
}

describe('朝指针走（目的地）', () => {
  it('朝目的地的方向走，远处是全速', () => {
    const goal = goalAt(10, 0);
    const move = goalMove(goal, 0, 0);
    expect(move.x).toBeCloseTo(1);
    expect(move.z).toBeCloseTo(0);
    expect(goal.active).toBe(true);
  });

  it('快到了会减速，到了就停下并关掉目的地', () => {
    const goal = goalAt(0.6, 0);
    const slow = goalMove(goal, 0, 0);
    expect(slow.x).toBeGreaterThan(0);
    expect(slow.x).toBeLessThan(1);
    const arrived = goalAt(GOAL_STOP_RADIUS * 0.5, 0);
    expect(goalMove(arrived, 0, 0)).toEqual({ x: 0, z: 0 });
    expect(arrived.active).toBe(false);
  });

  it('键盘优先：按了方向键就按键盘走，并取消目的地', () => {
    const goal = goalAt(10, 0);
    const input = takeFighterInput(keys('KeyW'), createLatch(), goal, 0, 0);
    expect(input).toMatchObject({ moveX: 0, moveZ: 1 });
    expect(goal.active).toBe(false);
  });

  it('没按键盘时朝目的地走；没有目的地就不动', () => {
    const goal = goalAt(0, -8);
    const input = takeFighterInput(new FakeKeyboard(), createLatch(), goal, 0, 0);
    expect(input.moveX).toBeCloseTo(0);
    expect(input.moveZ).toBeCloseTo(-1);
    expect(takeFighterInput(new FakeKeyboard(), createLatch(), createMoveGoal(), 3, 3)).toMatchObject({ moveX: 0, moveZ: 0 });
  });

  it('被挡住走不过去：约半秒没有靠近目的地就自动取消，不会一直顶着障碍跑', () => {
    const goal = goalAt(10, 0);
    // 人被树挡在原地（位置不变）：前 GOAL_STALL_TICKS 步还在尝试，之后停下。
    let steps = 0;
    while (goal.active && steps < 600) {
      const move = goalMove(goal, 0, 0);
      steps += 1;
      if (goal.active) expect(move.x).toBeCloseTo(1);
      else expect(move).toEqual({ x: 0, z: 0 });
    }
    expect(goal.active).toBe(false);
    expect(steps).toBe(GOAL_STALL_TICKS + 1);
    expect(GOAL_STALL_TICKS).toBeLessThanOrEqual(45);
    // 取消后不再给方向。
    expect(goalMove(goal, 0, 0)).toEqual({ x: 0, z: 0 });
  });

  it('被挤得来回晃（没有真的更近）也算卡住；正常走路、慢慢蹭过去都不算', () => {
    const jitter = goalAt(10, 0);
    for (let i = 0; i < GOAL_STALL_TICKS + 5 && jitter.active; i += 1) goalMove(jitter, i % 2 === 0 ? 0 : -0.05, 0);
    expect(jitter.active).toBe(false);
    // 正常走：每步靠近 8 厘米，走很久也不会被取消，直到真的走到。
    const walking = goalAt(10, 0);
    let x = 0;
    for (let i = 0; i < 400 && walking.active; i += 1) {
      goalMove(walking, x, 0);
      x += 0.08;
    }
    expect(walking.active).toBe(false);
    expect(Math.abs(10 - x)).toBeLessThan(GOAL_STOP_RADIUS + 0.2);
    // 沿着障碍慢慢蹭（每步只近 1 厘米）：有进展，不取消。
    const sliding = goalAt(10, 0);
    for (let i = 0; i < 200; i += 1) goalMove(sliding, i * 0.01, 0);
    expect(sliding.active).toBe(true);
  });

  it('按住左键时每帧都重新设定目的地：顶着障碍也不会被取消，松手后才开始计时', () => {
    const goal = goalAt(10, 0);
    for (let i = 0; i < GOAL_STALL_TICKS * 3; i += 1) {
      setMoveGoal(goal, 10, 0);
      goalMove(goal, 0, 0);
    }
    expect(goal.active).toBe(true);
    for (let i = 0; i < GOAL_STALL_TICKS; i += 1) goalMove(goal, 0, 0);
    expect(goal.active).toBe(false);
  });
});

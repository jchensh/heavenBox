/**
 * 操作统计（net-audit.ts）：按键怎么数、方向变了怎么数、对预警的反应怎么数。
 * 用一局真的开局状态，手动摆位置、塞事件，一步一步喂操作，数出来的要和手算的一样。
 */
import { describe, expect, it } from 'vitest';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import type { FighterInput, MatchState, SimEvent } from '../../sim/types.ts';
import { type Audit, REACTION_FAST_TICKS, REACTION_WINDOW_TICKS, createAudit } from '../net-audit.ts';

const still: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
const go = (degrees: number, extra: Partial<FighterInput> = {}): FighterInput => ({
  ...still, moveX: Math.fround(Math.sin((degrees * Math.PI) / 180)), moveZ: Math.fround(Math.cos((degrees * Math.PI) / 180)), ...extra,
});

interface Bench {
  state: MatchState;
  audit: Audit;
  /** 走一步：喂操作（0 号、1 号），再塞这一步的事件。 */
  step(seat0: FighterInput | undefined, seat1?: FighterInput | undefined, events?: SimEvent[]): void;
  /** 5 号在 (x, z) 朝 +x 放“钢刃回旋”（身边一圈 5 米）的 cast-start。 */
  whirl(x: number, z: number, by?: number): SimEvent;
}

function bench(): Bench {
  const state = createMatch({ seed: 7, humanCount: 2, classes: 'auto' });
  // 0 号站在原点，1 号在 50 米外。
  Object.assign(state.fighters[0]!, { x: 0, z: 0 });
  Object.assign(state.fighters[1]!, { x: 50, z: 0 });
  const audit = createAudit(2);
  return {
    state,
    audit,
    step(seat0, seat1 = still, events = []) {
      audit.before(state, [seat0, seat1]);
      state.tick++;
      state.events = events;
      audit.after(state);
    },
    whirl: (x, z, by = 5) => ({ type: 'cast-start', fighterId: by, skill: 'whirl', ult: false, x, z, dirX: 1, dirZ: 0, seconds: 0.25 }),
  };
}

describe('按键', () => {
  it('上一步没按、这一步按了才算一次；按住不放只算一次', () => {
    const b = bench();
    b.step(still);
    for (let i = 0; i < 3; i++) b.step({ ...still, dash: true });
    b.step(still);
    b.step({ ...still, whirlwind: true });
    b.step(still);
    b.step({ ...still, whirlwind: true, interact: true });
    b.step({ ...still, lootChoice: 'replace' });
    b.step({ ...still, lootChoice: 'replace' });
    b.step({ ...still, lootChoice: 'dismantle' });
    b.step(still);
    const [s0, s1] = b.audit.result(b.state);
    expect(s0).toMatchObject({ seat: 0, ticks: 12, dashes: 1, skills: 2, interacts: 1, lootReplace: 1, lootDismantle: 1, presses: 6, botTicks: 0 });
    expect(s0!.minutes).toBeCloseTo(12 / 3600, 12);
    expect(s0!.apm).toBeCloseTo(6 / (12 / 3600), 6);
    expect(s1).toMatchObject({ seat: 1, ticks: 12, presses: 0, apm: 0, moveShare: 0, turns: 0 });
    expect(s0!.name).toBe(b.state.fighters[0]!.name);
  });

  it('电脑代打的步数另记，不算进真人的；人倒下以后什么都不记', () => {
    const b = bench();
    for (let i = 0; i < 10; i++) b.step({ ...still, dash: i % 2 === 0 });
    b.state.fighters[0]!.isBot = true;
    for (let i = 0; i < 7; i++) b.step(undefined);
    b.state.fighters[0]!.isBot = false;
    for (let i = 0; i < 4; i++) b.step({ ...still, dash: true });
    b.state.fighters[0]!.alive = false;
    for (let i = 0; i < 9; i++) b.step(undefined);
    const [s0] = b.audit.result(b.state);
    // 代打以后回来，第一步就按着冲刺：算一次新的。
    expect(s0).toMatchObject({ ticks: 14, botTicks: 7, dashes: 6 });
  });
});

describe('移动', () => {
  it('有方向的步数占几成', () => {
    const b = bench();
    for (let i = 0; i < 30; i++) b.step(go(0));
    for (let i = 0; i < 30; i++) b.step(still);
    const [s0] = b.audit.result(b.state);
    expect(s0).toMatchObject({ ticks: 60, moveShare: 0.5, turns: 1 });
    expect(s0!.turnsPerSecond).toBe(1);
  });

  it('方向变了：起步、停下、差 1 度以上；连着几步都在转只算开头那一次；不到 1 度的抖动不算', () => {
    const b = bench();
    b.step(still);
    b.step(go(0));               // 起步：1
    b.step(go(0));
    b.step(go(0.5));             // 不到 1 度：不算
    b.step(go(0.5));
    for (let k = 1; k <= 6; k++) b.step(go(0.5 + 15 * k)); // 分 6 步转过去：2
    b.step(go(90.5));
    b.step(go(90.5));
    b.step(go(270.5));           // 掉头：3
    b.step(go(270.5));
    b.step(still);               // 停下：4
    b.step(still);
    b.step(go(270.5));           // 起步：5
    b.step(go(180));             // 紧接着又变：和上一步连着，不另算
    b.step(go(180));
    b.step(go(90));              // 6
    const [s0] = b.audit.result(b.state);
    expect(s0!.turns).toBe(6);
    expect(s0!.turnsPerSecond).toBeCloseTo((6 * TICKS_PER_SECOND) / s0!.ticks, 9);
  });
});

describe('对预警的反应', () => {
  it('朝他来的才算；从发出预警的那一步数到下一次冲刺或者变方向；最快是 1 步', () => {
    const b = bench();
    b.step(go(0));
    b.step(go(0), still, [b.whirl(3, 0)]);
    b.step(go(0, { dash: true }));
    let [s0, s1] = b.audit.result(b.state);
    expect(s0).toMatchObject({ threats: 1, reactions: 1, reactionMedianTicks: 1, reactionFast: 1, reactionFastShare: 1 });
    expect(s1).toMatchObject({ threats: 0, reactions: 0, reactionMedianTicks: null, reactionFastShare: 0 });

    // 第二次：隔 4 步才变方向 → 5 步。
    b.step(go(0), still, [b.whirl(3, 0)]);
    for (let i = 0; i < 4; i++) b.step(go(0));
    b.step(go(90));
    // 第三次：隔 5 步才冲刺 → 6 步（不算“快”）。
    b.step(go(90), still, [b.whirl(0, -4)]);
    for (let i = 0; i < 5; i++) b.step(go(90));
    b.step(go(90, { dash: true }));
    [s0, s1] = b.audit.result(b.state);
    expect(s0).toMatchObject({ threats: 3, reactions: 3, reactionMedianTicks: 5, reactionFast: 2 });
    expect(s0!.reactionFastShare).toBeCloseTo(2 / 3, 12);
    expect(REACTION_FAST_TICKS).toBe(6);
  });

  it('1.5 秒内没反应：算一次预警、不算反应', () => {
    const b = bench();
    b.step(go(0));
    b.step(go(0), still, [b.whirl(3, 0)]);
    for (let i = 0; i < REACTION_WINDOW_TICKS; i++) b.step(go(0));
    b.step(go(0, { dash: true }));
    expect(b.audit.result(b.state)[0]).toMatchObject({ threats: 1, reactions: 0, reactionMedianTicks: null, reactionFast: 0, reactionFastShare: 0 });

    // 正好卡在时限上的还算。
    const c = bench();
    c.step(go(0));
    c.step(go(0), still, [c.whirl(3, 0)]);
    for (let i = 0; i < REACTION_WINDOW_TICKS - 1; i++) c.step(go(0));
    c.step(go(0, { dash: true }));
    expect(c.audit.result(c.state)[0]).toMatchObject({ threats: 1, reactions: 1, reactionMedianTicks: REACTION_WINDOW_TICKS });
    expect(REACTION_WINDOW_TICKS).toBe(90);
  });

  it('不算的：打不到他的、他自己放的、只对自己生效的技能、别的事件；他正由电脑代打或者已经倒下', () => {
    const b = bench();
    b.step(go(0));
    b.step(go(0), still, [
      b.whirl(20, 0),                                       // 够不着
      b.whirl(1, 0, 0),                                     // 0 号自己放的
      { type: 'cast-start', fighterId: 5, skill: 'long-gale', ult: true, x: 1, z: 0, dirX: 1, dirZ: 0, seconds: 0.3 },
      { type: 'cast-release', fighterId: 5, skill: 'whirl', ult: false, x: 1, z: 0, dirX: 1, dirZ: 0 },
    ]);
    b.step(go(0, { dash: true }));
    expect(b.audit.result(b.state)[0]).toMatchObject({ threats: 0, reactions: 0 });

    b.state.fighters[0]!.isBot = true;
    b.step(undefined, still, [b.whirl(3, 0)]);
    b.state.fighters[0]!.isBot = false;
    b.state.fighters[0]!.alive = false;
    b.step(undefined, still, [b.whirl(3, 0)]);
    expect(b.audit.result(b.state)[0]).toMatchObject({ threats: 0, reactions: 0 });
  });

  it('方向键的判定用的是规则自己的形状：直线技能只算路上的人', () => {
    const b = bench();
    // “裁决斩”：朝 +x 一条 6 米长、2.4 米宽的直线，从 (-3, 0) 放。0 号在原点，正在路上；1 号挪到路的侧面 3 米外。
    Object.assign(b.state.fighters[1]!, { x: 0, z: 3 });
    b.step(still, still);
    b.step(still, still, [{ type: 'cast-start', fighterId: 5, skill: 'verdict', ult: false, x: -3, z: 0, dirX: 1, dirZ: 0, seconds: 0.35 }]);
    b.step(go(0), go(0));
    const [s0, s1] = b.audit.result(b.state);
    expect(s0).toMatchObject({ threats: 1, reactions: 1, reactionMedianTicks: 1 });
    expect(s1).toMatchObject({ threats: 0, reactions: 0 });
  });

  it('两次预警叠在一起，一个动作同时算两次的反应；中位数取中间两个的平均', () => {
    const b = bench();
    b.step(go(0));
    b.step(go(0), still, [b.whirl(3, 0)]);
    b.step(go(0));
    b.step(go(0), still, [b.whirl(-3, 0, 6)]);
    b.step(go(0));
    b.step(go(0, { dash: true }));
    expect(b.audit.result(b.state)[0]).toMatchObject({ threats: 2, reactions: 2, reactionMedianTicks: 3, reactionFast: 2, reactionFastShare: 1 });
  });
});

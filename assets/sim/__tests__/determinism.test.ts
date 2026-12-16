/**
 * 确定性：同样的种子 + 同样的输入 → 完全相同的状态；状态存成 JSON 再读回来可以无缝接着跑。
 * 这是以后做联机 / 回放 / 断线重连的基础。
 */
import { describe, expect, it } from 'vitest';
import { createMatch, stepMatch } from '../match.ts';
import { setMonsterGridEnabled } from '../monster-grid.ts';
import type { FighterInput, MatchState } from '../types.ts';
import { runActiveHuman } from './active-human.ts';

/** 一段固定的“假真人”操作：按步数算出来的走位和技能，两次调用结果一样。 */
function scriptedInput(tick: number): FighterInput {
  const a = tick * 0.013;
  return {
    moveX: Math.sin(a) * (tick % 400 < 300 ? 1 : 0),
    moveZ: Math.cos(a * 0.7),
    dash: tick % 430 === 0,
    whirlwind: tick % 777 === 0,
    // 时不时按一下 F、乱选一通、改一次自动分解门槛：这些也都是输入，必须同样确定。
    interact: tick % 37 === 0,
    lootChoice: tick % 53 === 0 ? 'replace' : tick % 71 === 0 ? 'dismantle' : 'none',
    autoDismantleBelow: tick === 900 ? 2 : undefined,
  };
}

function snapshot(state: MatchState): string {
  return JSON.stringify(state);
}

describe('确定性', () => {
  it('同种子的两局全 AI 对局，每隔一段时间比对都完全一致，直到结束', () => {
    const a = createMatch({ seed: 77, humanCount: 0 });
    const b = createMatch({ seed: 77, humanCount: 0 });
    expect(a).toEqual(b);
    let steps = 0;
    while (a.phase === 'running' && steps < 60 * 60 * 16) {
      stepMatch(a, []);
      stepMatch(b, []);
      steps++;
      if (steps % 600 === 0) expect(snapshot(a)).toBe(snapshot(b));
    }
    expect(a.phase).toBe('finished');
    expect(a).toEqual(b);
  });

  /**
   * 怪物空间网格（monster-grid.ts）只是加速：开着和关着（= 原来的“全部怪扫一遍”）必须得到一模一样的对局。
   * 全 AI 一局跑到结束 + 带真人乱走乱按的一局，逐段比对整份状态。
   */
  it('怪物网格开着和关着，结果完全一致（网格只是加速，不改规则）', () => {
    const run = (grid: boolean, seed: number, humanCount: number, maxSteps: number): string[] => {
      setMonsterGridEnabled(grid);
      try {
        const s = createMatch({ seed, humanCount });
        const shots: string[] = [];
        let steps = 0;
        while (s.phase === 'running' && steps < maxSteps) {
          steps++;
          stepMatch(s, humanCount > 0 ? [scriptedInput(steps)] : []);
          if (steps % 1500 === 0) shots.push(snapshot(s));
        }
        shots.push(snapshot(s));
        return shots;
      } finally {
        setMonsterGridEnabled(true);
      }
    };
    // 关掉网格很慢（每个查询都扫一千只怪），所以只跑每局的前几分钟；整局的对比做过离线核对。
    for (const [seed, humans, maxSteps] of [[77, 0, 12000], [1234, 1, 6000]] as const) {
      const on = run(true, seed, humans, maxSteps);
      const off = run(false, seed, humans, maxSteps);
      expect(on.length).toBe(off.length);
      for (let i = 0; i < on.length; i++) expect(on[i] === off[i], `seed ${seed} 第 ${i} 段`).toBe(true);
    }
    }, 30_000);

  it('带真人输入也一样（交替推进两局，互不干扰）', () => {
    const a = createMatch({ seed: 1234, humanCount: 1, humanNames: ['测试员'] });
    const b = createMatch({ seed: 1234, humanCount: 1, humanNames: ['测试员'] });
    expect(a.fighters[0]!.name).toBe('测试员');
    // a 先跑 3000 步，b 再跑 3000 步：模块里的临时变量不应该影响结果。
    for (let t = 1; t <= 3000; t++) stepMatch(a, [scriptedInput(t)]);
    for (let t = 1; t <= 3000; t++) stepMatch(b, [scriptedInput(t)]);
    expect(snapshot(a)).toBe(snapshot(b));
    expect(a).toEqual(b);
  });

  it('不同种子的对局不一样', () => {
    const a = createMatch({ seed: 1, humanCount: 0 });
    const b = createMatch({ seed: 2, humanCount: 0 });
    expect(snapshot(a)).not.toBe(snapshot(b));
  });

  it('状态是纯数据：JSON 存档再读回来和原来相等', () => {
    const a = createMatch({ seed: 9, humanCount: 0 });
    for (let t = 0; t < 1500; t++) stepMatch(a, []);
    expect(JSON.parse(snapshot(a))).toEqual(a);
  });

  it.each([600, 4000, 15000])('第 %i 步存档 → 读档 → 接着跑，和不存档一路跑下去完全一致', (saveTick) => {
    const original = createMatch({ seed: 2025, humanCount: 0 });
    for (let t = 0; t < saveTick; t++) stepMatch(original, []);
    const restored = JSON.parse(snapshot(original)) as MatchState;
    let steps = 0;
    while (original.phase === 'running' && steps < 60 * 60 * 16) {
      stepMatch(original, []);
      stepMatch(restored, []);
      steps++;
      if (steps % 500 === 0) expect(snapshot(restored)).toBe(snapshot(original));
    }
    expect(original.phase).toBe('finished');
    expect(snapshot(restored)).toBe(snapshot(original));
  });
});

describe('搜刮也是确定的、可存档的', () => {
  it('会按 F、会选替换 / 分解的脚本真人：同种子的两局完全一致', () => {
    const a = runActiveHuman(44, { seconds: 150, whirlwind: true });
    const b = runActiveHuman(44, { seconds: 150, whirlwind: true });
    expect(a.lootReplaces).toBeGreaterThan(0);
    expect(a.lootDismantles).toBeGreaterThan(0);
    expect(a.state.nextItemUid).toBeGreaterThan(1);
    expect(snapshot(a.state)).toBe(snapshot(b.state));
  });

  it('有人正开着搜刮窗口、地上有散件和遗物时存档 → 读档接着跑，完全一致', () => {
    const original = createMatch({ seed: 2025, humanCount: 0 });
    // 跑到“已经有遗物、而且此刻有人开着窗口”的一步。
    let guard = 0;
    while (guard++ < 60 * 60 * 14 && !(original.bags.length > 0 && original.fighters.some((f) => f.alive && f.looting !== null))) {
      stepMatch(original, []);
    }
    expect(original.phase).toBe('running');
    const looter = original.fighters.find((f) => f.alive && f.looting !== null)!;
    expect(looter).toBeDefined();
    const restored = JSON.parse(snapshot(original)) as MatchState;
    expect(restored).toEqual(original);
    expect(restored.fighters[looter.id]!.looting).toEqual(looter.looting);
    let steps = 0;
    while (original.phase === 'running' && steps < 60 * 60 * 16) {
      stepMatch(original, []);
      stepMatch(restored, []);
      steps++;
      if (steps < 300 || steps % 500 === 0) expect(snapshot(restored)).toBe(snapshot(original));
    }
    expect(original.phase).toBe('finished');
    expect(snapshot(restored)).toBe(snapshot(original));
  });

  it('状态里没有 undefined 字段、没有非纯数据（事件里的装备也一样）', () => {
    const state = createMatch({ seed: 31, humanCount: 0 });
    const check = (value: unknown, path: string): void => {
      if (value === undefined) throw new Error(`${path} 是 undefined`);
      if (value === null || typeof value !== 'object') return;
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== Array.prototype) throw new Error(`${path} 不是纯对象`);
      for (const k of Object.keys(value)) check((value as Record<string, unknown>)[k], `${path}.${k}`);
    };
    for (let t = 0; t < 60 * 240; t++) {
      stepMatch(state, []);
      if (state.events.length > 0) check(state.events, 'events');
      if (t % 600 === 0) check(state, 'state');
    }
    check(state, 'state');
  });
});

describe('超时判定', () => {
  it('到 15 分钟还有多人活着：按血量百分比 → 战力排名，第一名获胜', () => {
    const state = createMatch({ seed: 4, humanCount: 8 });
    for (const m of state.monsters) m.alive = false;
    // 直接把时间拨到上限前一步，并给每个人设不同的血量。
    state.tick = 900 * 60 - 1;
    const fractions = [0.5, 0.9, 0.2, 0.7, 0.9, 0.3, 0.6, 0.1];
    state.fighters.forEach((f, i) => {
      f.x = (i - 4) * 30;
      f.z = 100;
      f.hp = f.stats.maxHp * fractions[i]!;
    });
    // 4 号和 1 号血量比例一样，但 4 号战力更高。
    state.fighters[4]!.power += 10;
    stepMatch(state, []);
    expect(state.phase).toBe('finished');
    expect(state.winnerId).toBe(4);
    expect(state.fighters.map((f) => f.rank)).toEqual([5, 2, 7, 3, 1, 6, 4, 8]);
    expect(state.events.some((e) => e.type === 'match-end' && e.winnerId === 4)).toBe(true);
  });
});

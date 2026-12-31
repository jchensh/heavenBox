/**
 * 操作的白名单重建（net-input.ts）：
 * 浏览器发来什么都不能让规则层出错——每一种已知的坏法逐个试，再拿一大堆随机垃圾轰一遍，最后真的喂给 stepMatch 走几百步。
 */
import { describe, expect, it } from 'vitest';
import { AUTO_DISMANTLE_MAX } from '../../sim/config.ts';
import { NO_INPUT, stepMatch } from '../../sim/match.ts';
import type { FighterInput, MatchState } from '../../sim/types.ts';
import { cleanInput, restInput, sanitizeInput } from '../net-input.ts';
import { newMatch } from './net-fixtures.ts';

const KEYS = ['autoDismantleBelow', 'autoKeepMain', 'dash', 'interact', 'lootChoice', 'moveX', 'moveZ', 'whirlwind'];
const NONE = { lootUid: 0, looting: null } as const;

/** 一条操作是不是“规则层可以放心用”的样子。 */
function expectSafe(input: FighterInput): void {
  for (const key of Object.keys(input)) expect(KEYS).toContain(key);
  for (const v of [input.moveX, input.moveZ]) {
    expect(typeof v).toBe('number');
    expect(Number.isFinite(v)).toBe(true);
    expect(Math.abs(v)).toBeLessThanOrEqual(1);
    expect(Object.is(v, -0)).toBe(false);
    expect(Math.fround(v)).toBe(v);
  }
  for (const v of [input.dash, input.whirlwind, input.interact]) expect(typeof v).toBe('boolean');
  expect(['none', 'replace', 'dismantle']).toContain(input.lootChoice);
  if ('autoDismantleBelow' in input) {
    expect(Number.isInteger(input.autoDismantleBelow)).toBe(true);
    expect(input.autoDismantleBelow).toBeGreaterThanOrEqual(0);
    expect(input.autoDismantleBelow).toBeLessThanOrEqual(AUTO_DISMANTLE_MAX);
  }
  if ('autoKeepMain' in input) expect(typeof input.autoKeepMain).toBe('boolean');
  expect(Object.getPrototypeOf(input)).toBe(Object.prototype);
}

/** 可重复的随机数。 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const JUNK: readonly unknown[] = [
  undefined, null, true, false, 0, -0, 1, -1, 0.5, 1e308, -1e308, Infinity, -Infinity, NaN, 2 ** 53, 7.5, -3,
  '', '0', '1', '0.5', 'false', 'true', 'replace', 'dismantle', 'none', 'NaN', '__proto__', 'x'.repeat(5000),
  [], [1], [[]], {}, { valueOf: () => 1 }, { toString: () => 'replace' }, () => 1, Symbol('s'), 10n,
];

/** 随机拼一条乱七八糟的“操作”。 */
function junkInput(next: () => number): unknown {
  const pick = () => JUNK[Math.floor(next() * JUNK.length)];
  const roll = next();
  if (roll < 0.08) return pick();
  if (roll < 0.12) return [pick(), pick()];
  const out: Record<string, unknown> = {};
  for (const key of KEYS) if (next() < 0.8) out[key] = next() < 0.3 ? (key.startsWith('move') ? (next() - 0.5) * 4 : next() < 0.5) : pick();
  if (next() < 0.3) out['constructor' as string] = pick();
  if (next() < 0.3) out.extra = { deep: { deeper: [pick(), pick()] } };
  if (next() < 0.3) Object.defineProperty(out, '__proto__', { value: { dash: true, moveX: 1, polluted: true }, enumerable: true });
  if (next() < 0.1) return JSON.parse(`{"__proto__":{"dash":true,"whirlwind":true},"moveX":${(next() - 0.5) * 3},"constructor":{"prototype":{"x":1}}}`);
  if (next() < 0.05) return Object.create({ dash: true, moveX: 1, lootChoice: 'replace' });
  return out;
}

describe('规则层忍不了的坏操作，一个个挡掉', () => {
  it('操作是 null、undefined、数、字符串、数组：得到“什么都没按”，而且是新对象', () => {
    for (const raw of [null, undefined, 3, 'dash', [], [{ dash: true }], true, () => 0]) {
      const input = sanitizeInput(raw, NONE);
      expect(input).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
      expect(input).not.toBe(NO_INPUT);
      expectSafe(input);
    }
  });

  it('按键只认 true：字符串 "false"、1、对象都不算按下', () => {
    for (const truthy of ['false', 'true', 1, {}, [], 'x']) {
      const input = sanitizeInput({ dash: truthy, whirlwind: truthy, interact: truthy }, NONE);
      expect([input.dash, input.whirlwind, input.interact]).toEqual([false, false, false]);
    }
    const pressed = sanitizeInput({ dash: true, whirlwind: true, interact: true }, NONE);
    expect([pressed.dash, pressed.whirlwind, pressed.interact]).toEqual([true, true, true]);
  });

  it('方向：数字样子的字符串不算数；NaN / 无穷大是 0；超出范围截到 ±1；转成单精度；-0 变 0', () => {
    expect(sanitizeInput({ moveX: '1', moveZ: '0.5' }, NONE)).toMatchObject({ moveX: 0, moveZ: 0 });
    expect(sanitizeInput({ moveX: NaN, moveZ: Infinity }, NONE)).toMatchObject({ moveX: 0, moveZ: 0 });
    expect(sanitizeInput({ moveX: -Infinity, moveZ: null }, NONE)).toMatchObject({ moveX: 0, moveZ: 0 });
    expect(sanitizeInput({ moveX: 1e308, moveZ: -7 }, NONE)).toMatchObject({ moveX: 1, moveZ: -1 });
    const fine = sanitizeInput({ moveX: 0.1, moveZ: -0.7071067811865476 }, NONE);
    expect(fine.moveX).toBe(Math.fround(0.1));
    expect(fine.moveZ).toBe(Math.fround(-0.7071067811865476));
    const zero = sanitizeInput({ moveX: -0, moveZ: -1e-60 }, NONE);
    expect(Object.is(zero.moveX, 0)).toBe(true);
    expect(Object.is(zero.moveZ, 0)).toBe(true);
  });

  it('设置：门槛只认 0～7 的整数，主词条保护只认布尔；null 和别的一律不带（= 不改）', () => {
    for (const bad of [null, '3', 3.5, -1, 8, NaN, Infinity, true, {}, [2]]) expect('autoDismantleBelow' in sanitizeInput({ autoDismantleBelow: bad }, NONE)).toBe(false);
    for (const bad of [null, 'true', 0, 1, {}, []]) expect('autoKeepMain' in sanitizeInput({ autoKeepMain: bad }, NONE)).toBe(false);
    for (let v = 0; v <= AUTO_DISMANTLE_MAX; v++) expect(sanitizeInput({ autoDismantleBelow: v }, NONE).autoDismantleBelow).toBe(v);
    expect(sanitizeInput({ autoKeepMain: false }, NONE).autoKeepMain).toBe(false);
    expect(sanitizeInput({ autoKeepMain: true }, NONE).autoKeepMain).toBe(true);
  });

  it('多余的字段、原型上的字段、__proto__ 都不会带过去，也不会污染别的对象', () => {
    const raw = JSON.parse('{"moveX":0.5,"dash":true,"hp":99999,"isBot":false,"__proto__":{"whirlwind":true},"constructor":{"prototype":{"polluted":1}}}') as unknown;
    const input = sanitizeInput(raw, NONE);
    expect(Object.keys(input).sort()).toEqual(['dash', 'interact', 'lootChoice', 'moveX', 'moveZ', 'whirlwind']);
    expect(input.whirlwind).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const inherited = sanitizeInput(Object.create({ dash: true, moveX: 1, lootChoice: 'replace', autoDismantleBelow: 3 }), { lootUid: 5, looting: { itemUid: 5 } });
    expect(inherited).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
  });

  it('读字段时会抛错的对象（代理、带陷阱的取值）：整条作废，不抛出来', () => {
    const trap = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error('boom'); }, get: () => { throw new Error('boom'); }, has: () => { throw new Error('boom'); } });
    expect(() => sanitizeInput(trap, NONE)).not.toThrow();
    expect(sanitizeInput(trap, NONE)).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    const getter = { moveX: 1, get dash(): boolean { throw new Error('boom'); } };
    expect(sanitizeInput(getter, NONE)).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
  });
});

describe('“替换 / 分解”要对得上服务器眼前的那一件', () => {
  it('只认三个字面量；带来的装备编号和服务器上他正在看的那一件一样才放行', () => {
    const looking = { lootUid: 42, looting: { itemUid: 42 } };
    expect(sanitizeInput({ lootChoice: 'replace' }, looking).lootChoice).toBe('replace');
    expect(sanitizeInput({ lootChoice: 'dismantle' }, looking).lootChoice).toBe('dismantle');
    for (const bad of ['Replace', 'take', 1, true, null, ['replace'], { toString: () => 'replace' }]) expect(sanitizeInput({ lootChoice: bad }, looking).lootChoice).toBe('none');
  });

  it('迟到的选择（窗口已经跳到下一件）、没带编号、编号不是数、窗口没开：一律当没选', () => {
    expect(sanitizeInput({ lootChoice: 'replace' }, { lootUid: 41, looting: { itemUid: 42 } }).lootChoice).toBe('none');
    expect(sanitizeInput({ lootChoice: 'replace' }, { lootUid: undefined, looting: { itemUid: 42 } }).lootChoice).toBe('none');
    expect(sanitizeInput({ lootChoice: 'replace' }, { lootUid: '42', looting: { itemUid: 42 } }).lootChoice).toBe('none');
    expect(sanitizeInput({ lootChoice: 'dismantle' }, { lootUid: 42, looting: null }).lootChoice).toBe('none');
    expect(sanitizeInput({ lootChoice: 'dismantle' }, { lootUid: NaN, looting: { itemUid: NaN } }).lootChoice).toBe('none');
  });

  it('cleanInput 只重建、不核对（收消息时用），核对留给 sanitizeInput', () => {
    expect(cleanInput({ lootChoice: 'replace', moveX: 3 })).toEqual({ moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'replace' });
    expect(sanitizeInput(cleanInput({ lootChoice: 'replace' }), { lootUid: 1, looting: { itemUid: 2 } }).lootChoice).toBe('none');
  });
});

describe('这一步什么都没收到', () => {
  it('沿用上一条的方向，按键、选择、设置全部清掉；一条都没有过就是站着', () => {
    const last: FighterInput = { moveX: 0.5, moveZ: -1, dash: true, whirlwind: true, interact: true, lootChoice: 'replace', autoDismantleBelow: 3, autoKeepMain: false };
    expect(restInput(last)).toEqual({ moveX: 0.5, moveZ: -1, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(restInput(null)).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(restInput(undefined)).toEqual({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
    expect(restInput({ ...last, moveX: NaN, moveZ: 9 })).toMatchObject({ moveX: 0, moveZ: 1 });
    expectSafe(restInput(last));
  });
});

describe('随机垃圾', () => {
  it('两万条乱七八糟的东西：从不抛错，出来的永远是规则层放心用的样子', () => {
    const next = rng(20261231);
    for (let i = 0; i < 20000; i++) {
      const raw = junkInput(next);
      const context = { lootUid: next() < 0.5 ? 7 : JUNK[Math.floor(next() * JUNK.length)], looting: next() < 0.5 ? { itemUid: 7 } : null };
      let input: FighterInput | undefined;
      expect(() => { input = sanitizeInput(raw, context); }).not.toThrow();
      expectSafe(input!);
      if (context.looting === null || context.lootUid !== 7) expect(input!.lootChoice).toBe('none');
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).dash).toBeUndefined();
  });

  it('把垃圾喂给三个真人走 600 步：stepMatch 不出错，所有角色身上没有 NaN', () => {
    const state: MatchState = newMatch(77);
    const next = rng(5150);
    const finite = (value: unknown, path: string): void => {
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error(`第 ${state.tick} 步 ${path} = ${value}`);
      } else if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) finite(v, `${path}.${k}`);
      }
    };
    for (let t = 0; t < 600; t++) {
      const inputs = [0, 1, 2].map((seat) => {
        const f = state.fighters[seat]!;
        // 一半时候把他真正在看的那一件的编号带上，让“替换 / 分解”有机会真的生效。
        return sanitizeInput(junkInput(next), { lootUid: next() < 0.5 ? f.looting?.itemUid : JUNK[Math.floor(next() * JUNK.length)], looting: f.looting });
      });
      expect(() => stepMatch(state, inputs)).not.toThrow();
      if (t % 20 === 0) finite(state.fighters, 'fighters');
    }
    finite(state.fighters, 'fighters');
    for (const f of state.fighters.slice(0, 3)) {
      expect(Number.isInteger(f.autoDismantleBelow)).toBe(true);
      expect(typeof f.autoKeepMain).toBe('boolean');
    }
    expect(state.tick).toBe(600);
  });

  it('对照：不经过重建，null 操作真的会让 stepMatch 抛错（所以这一层不能省）', () => {
    const state = newMatch(78);
    expect(() => stepMatch(state, [null as unknown as FighterInput])).toThrow();
  });
});

/**
 * 随机数的“面纱”（net-rng-veil.ts）：房间每一步调 stepMatch 之前搅一次随机数状态。
 *
 * 审查时实际做出来的两种反推（都只用发给一个玩家的数据）：
 *  1. 从底稿里的障碍物反推出种子 → 重建开局状态，连开局的随机数状态一起；
 *  2. 从一次掉落的落点反推出当步的随机数状态 → 之后数着抽了几次就能一直跟住。
 * 这里按“作弊者已经得手”来验：把种子、某一步结束时的随机数状态直接给他（比他自己反推还省事），
 *  - 不搅：他确实能跟住每一步（对照，证明这个威胁是真的）；
 *  - 搅了：他手里的状态对下一步、对之后任何一步都没用，照种子在自己电脑上重算的对局也立刻和服务器岔开。
 * 另外：算法对过 ChaCha20 的标准答案；同样的种子 + 密钥 + 操作，结果逐步相同（录像能重放）。
 */
import { describe, expect, it } from 'vitest';
import type { MatchState } from '../../sim/types.ts';
import { stateHash } from '../net-hash.ts';
import { RNG_VEIL_KEY_WORDS, chachaBlock, isRngVeilKey, rngVeilKeyFromText, rngVeilKeyToText, rngVeilMask, veilRng } from '../net-rng-veil.ts';
import { newMatch, stepScripted } from './net-fixtures.ts';

const KEY = [0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344, 0xa4093822, 0x299f31d0, 0x082efa98, 0xec4e6c89];
const OTHER_KEY = [...KEY.slice(0, 7), 0xec4e6c8a];
const SEED = 20261231;

/** mulberry32 每抽一次，状态加这个数。 */
const INC = 0x6d2b79f5;
/** INC 在模 2^32 下的倒数：(后 − 前) × 它 = 中间抽了几次。 */
const INC_INVERSE = (() => {
  let inv = INC;
  for (let i = 0; i < 6; i++) inv = Math.imul(inv, 2 - Math.imul(INC, inv));
  return inv >>> 0;
})();
/** 从状态 from 走到状态 to 要抽几次（0 ～ 2^32−1；跟得住的话是个很小的数）。 */
const drawsBetween = (from: number, to: number): number => Math.imul((to - from) | 0, INC_INVERSE) >>> 0;

/** 走一步：veiled 就照房间的规矩先搅一次。 */
function step(state: MatchState, key: readonly number[] | null): void {
  if (key !== null) veilRng(state, key);
  stepScripted(state);
}

describe('算法和密钥', () => {
  it('ChaCha20 的一个块：和 RFC 8439 第 2.3.2 节的标准答案逐个数相同', () => {
    const key = [0x03020100, 0x07060504, 0x0b0a0908, 0x0f0e0d0c, 0x13121110, 0x17161514, 0x1b1a1918, 0x1f1e1d1c];
    expect(Array.from(chachaBlock(key, 1, 0x09000000, 0x4a000000, 0))).toEqual([
      0xe4e7f110, 0x15593bd1, 0x1fdd0f50, 0xc47120a3,
      0xc7f4d1c7, 0x0368c033, 0x9aaa2204, 0x4e6cd4c3,
      0x466482d2, 0x09aa9f07, 0x05d7c214, 0xa2028bd9,
      0xd19c12b5, 0xb94e16de, 0xe883d0cb, 0x4e3c50a2,
    ]);
    expect(INC_INVERSE).toBeGreaterThan(0);
    expect(Math.imul(INC, INC_INVERSE) >>> 0).toBe(1);
  });

  it('每一步的数：同一把密钥同一步永远相同；换一步、换密钥的任何一位就完全不同；看起来是乱的', () => {
    expect(rngVeilMask(KEY, 7)).toBe(rngVeilMask([...KEY], 7));
    const seen = new Set<number>();
    const ones = new Array<number>(32).fill(0);
    const N = 4096;
    for (let tick = 0; tick < N; tick++) {
      const mask = rngVeilMask(KEY, tick);
      expect(Number.isInteger(mask) && mask >= 0 && mask <= 0xffffffff).toBe(true);
      seen.add(mask);
      for (let bit = 0; bit < 32; bit++) if ((mask >>> bit) & 1) ones[bit]!++;
    }
    expect(seen.size).toBe(N);
    // 每一位大约一半是 1（4096 次里 2048 ± 200）。
    for (const n of ones) expect(Math.abs(n - N / 2)).toBeLessThan(200);
    // 换密钥的最后一位：4096 步里没有一步的数相同。
    let equal = 0;
    for (let tick = 0; tick < N; tick++) if (rngVeilMask(KEY, tick) === rngVeilMask(OTHER_KEY, tick)) equal++;
    expect(equal).toBe(0);
  });

  it('密钥：要 8 个 32 位无符号整数、不能全是 0；能写成文字再读回来；不合格的 veilRng 直接抛错', () => {
    expect(RNG_VEIL_KEY_WORDS).toBe(8);
    expect(isRngVeilKey(KEY)).toBe(true);
    for (const bad of [null, undefined, 'key', 5, [], KEY.slice(1), [...KEY, 1], [...KEY.slice(0, 7), -1], [...KEY.slice(0, 7), 2 ** 32], [...KEY.slice(0, 7), 1.5], [...KEY.slice(0, 7), '1'], [0, 0, 0, 0, 0, 0, 0, 0]]) {
      expect(isRngVeilKey(bad)).toBe(false);
      expect(() => veilRng({ tick: 0, rngState: 1 }, bad as unknown as number[])).toThrow();
    }
    const text = rngVeilKeyToText(KEY);
    expect(text).toMatch(/^[0-9a-f]{64}$/);
    expect(rngVeilKeyFromText(text)).toEqual(KEY);
    expect(rngVeilKeyToText([1, 0, 0, 0, 0, 0, 0, 0xffffffff])).toBe(`00000001${'0'.repeat(48)}ffffffff`);
    for (const bad of [null, 5, '', text.slice(1), `${text}0`, text.toUpperCase(), 'g'.repeat(64), '0'.repeat(64)]) expect(rngVeilKeyFromText(bad)).toBeNull();
  });

  it('搅一次：只动随机数状态，结果还是 32 位无符号整数；同一步再搅一次就还原（异或）', () => {
    const state = { tick: 1234, rngState: 0xdeadbeef };
    veilRng(state, KEY);
    expect(state).toEqual({ tick: 1234, rngState: (0xdeadbeef ^ rngVeilMask(KEY, 1234)) >>> 0 });
    expect(state.rngState).not.toBe(0xdeadbeef);
    veilRng(state, KEY);
    expect(state.rngState).toBe(0xdeadbeef);
  });
});

describe('作弊者已经知道种子和某一步的随机数状态', () => {
  const TICKS = 4200;
  /** 走 TICKS 步，记下每一步“搅之前”“开始抽之前”“结束时”的随机数状态，和每一步的指纹。 */
  function record(key: readonly number[] | null): { before: number[]; start: number[]; end: number[]; hash: number[]; state: MatchState } {
    const state = newMatch(SEED);
    const before: number[] = [];
    const start: number[] = [];
    const end: number[] = [];
    const hash: number[] = [];
    for (let t = 0; t < TICKS; t++) {
      before.push(state.rngState);
      if (key !== null) veilRng(state, key);
      start.push(state.rngState);
      stepScripted(state);
      end.push(state.rngState);
      hash.push(stateHash(state));
    }
    return { before, start, end, hash, state };
  }
  const plain = record(null);
  const veiled = record(KEY);

  it('对照（不搅）：知道一步的状态，就能跟住之后每一步——下一步从它接着抽，一步里抽的次数很少', () => {
    let most = 0;
    let total = 0;
    for (let t = 1; t < TICKS; t++) {
      // 这一步开始抽的时候，状态就是上一步结束时的状态。
      expect(plain.start[t]).toBe(plain.end[t - 1]);
      const draws = drawsBetween(plain.start[t]!, plain.end[t]!);
      total += draws;
      if (draws > most) most = draws;
    }
    process.stdout.write(`[net-rng-veil] 不搅：${TICKS} 步里平均每步抽 ${(total / TICKS).toFixed(2)} 次，最多一步 ${most} 次\n`);
    expect(most).toBeLessThan(4096);
    expect(total).toBeGreaterThan(500);
  });

  it('搅了：上一步结束时的状态，离下一步开始抽的状态“隔着几十亿次”，跟不住；隔几步也一样', () => {
    const WINDOW = 4096;
    let near = 0;
    for (let t = 1; t < TICKS; t++) {
      // 他最多知道上一步结束时的状态（从上一步的掉落反推），想猜这一步从哪开始抽。
      const gap = drawsBetween(veiled.end[t - 1]!, veiled.start[t]!);
      if (gap < WINDOW || gap > 0x100000000 - WINDOW) near++;
      // 和更早几步的状态也对不上。
      for (const back of [2, 3, 10]) {
        if (t < back) continue;
        const far = drawsBetween(veiled.end[t - back]!, veiled.start[t]!);
        if (far < WINDOW || far > 0x100000000 - WINDOW) near++;
      }
    }
    expect(near).toBe(0);
    // 搅的就是这一下：开始抽之前的状态 = 上一步结束时的状态 异或 这一步的数。
    for (let t = 1; t < TICKS; t += 97) expect(veiled.start[t]).toBe((veiled.end[t - 1]! ^ rngVeilMask(KEY, t)) >>> 0);
  });

  it('知道种子也没用：照种子在自己电脑上重算（不知道密钥），和服务器从第一步起随机数就不一样，对局很快岔开', () => {
    // 开局状态确实能照种子重建（这一点防不了，也不用防：开局的站位、怪的位置本来就公开）。
    expect(plain.before[0]).toBe(veiled.before[0]);
    // 但服务器第一步开始抽之前就搅过了。
    expect(veiled.start[0]).not.toBe(plain.start[0]);
    let sameRng = 0;
    let firstSplit = -1;
    for (let t = 0; t < TICKS; t++) {
      if (veiled.end[t] === plain.end[t]) sameRng++;
      if (firstSplit < 0 && veiled.hash[t] !== plain.hash[t]) firstSplit = t;
    }
    expect(sameRng).toBe(0);
    expect(firstSplit).toBe(0);
    // 不只是随机数不同：到最后，两边地上掉的装备（哪件、掉在哪）已经不是同一批了。
    expect(veiled.state.loot.length).toBeGreaterThan(10);
    expect(JSON.stringify(veiled.state.loot)).not.toBe(JSON.stringify(plain.state.loot));
  });

  it('录像能重放：同样的种子 + 密钥 + 操作，每一步的指纹相同，最后的状态逐字节相同；换一把密钥就不同', () => {
    const again = record(rngVeilKeyFromText(rngVeilKeyToText(KEY))!);
    expect(again.hash).toEqual(veiled.hash);
    expect(again.end).toEqual(veiled.end);
    expect(JSON.stringify(again.state)).toBe(JSON.stringify(veiled.state));
    const other = newMatch(SEED);
    for (let t = 0; t < 600; t++) step(other, OTHER_KEY);
    expect(stateHash(other)).not.toBe(veiled.hash[599]);
  });
});

/**
 * 局域网对战：让对局用的随机数“反推出来也没用”。房间在【每一次】调 stepMatch 之前必须调一次 veilRng（第一步也要）。
 *
 * 为什么光“不发随机数状态”不够（两条都是审查时实际做出来的）：
 *  1. 地图是照种子长出来的，而障碍物是画面必须要的：拿底稿里第一个障碍物就能在几秒内反推出种子，
 *     再用 createMatch 重建整局的开局状态，连开局的随机数状态一起。
 *  2. 规则层的随机数（mulberry32）状态只是一个 32 位的计数器。一次掉落的落点 = 两次连续的输出，
 *     穷举一遍就能唯一确定当步的状态；之后只要数着抽了几次，就能提前知道下一刀暴不暴击、怪掉什么。
 *
 * 做法：每一步开头，把 state.rngState 和“密钥 + 第几步”算出来的一个 32 位数异或一次。
 *  - 这个数用 ChaCha20 算（公开的标准算法，测试里对过标准答案），密钥 256 位：没有密钥，看多少步都推不出下一步的数；
 *  - 所以某一步里反推出来的状态过了当步就没用，种子也只决定地图和开局的站位，决定不了之后的任何一次随机；
 *  - 规则层一行不用改，结果仍然是“种子 + 密钥 + 每一步的操作”完全决定的：录像里记下密钥，重放时照样每步调一次，逐步对得上。
 *
 * 密钥由房间用系统的安全随机数生成（Node 和浏览器都有 crypto.getRandomValues），每局换一把，
 * 只写进服务器本地的录像，绝不发给任何客户端，也不能由种子、对局编号或时间算出来。
 *
 * 这个文件只能引入 assets/sim 的类型（服务器的 Node 直接读它，见 README.md）。
 */
import type { MatchState } from '../sim/types.ts';

/** 密钥有几个数（每个是 32 位无符号整数，一共 256 位）。 */
export const RNG_VEIL_KEY_WORDS = 8;

/** 密钥：8 个 32 位无符号整数。 */
export type RngVeilKey = readonly number[];

/** 是不是一把能用的密钥：正好 8 个 32 位无符号整数，而且不全是 0（全 0 多半是忘了生成）。 */
export function isRngVeilKey(key: unknown): key is RngVeilKey {
  if (!Array.isArray(key) || key.length !== RNG_VEIL_KEY_WORDS) return false;
  let any = 0;
  for (let i = 0; i < RNG_VEIL_KEY_WORDS; i++) {
    const w: unknown = key[i];
    if (typeof w !== 'number' || !Number.isInteger(w) || w < 0 || w > 0xffffffff) return false;
    any |= w;
  }
  return any !== 0;
}

/** 密钥写成 64 个十六进制字符（记进录像用）。 */
export function rngVeilKeyToText(key: RngVeilKey): string {
  let text = '';
  for (let i = 0; i < RNG_VEIL_KEY_WORDS; i++) text += ((key[i] ?? 0) >>> 0).toString(16).padStart(8, '0');
  return text;
}

/** 从录像里读回密钥；格式不对返回 null。 */
export function rngVeilKeyFromText(text: unknown): number[] | null {
  if (typeof text !== 'string' || !/^[0-9a-f]{64}$/.test(text)) return null;
  const key: number[] = [];
  for (let i = 0; i < RNG_VEIL_KEY_WORDS; i++) key.push(parseInt(text.slice(i * 8, i * 8 + 8), 16));
  return isRngVeilKey(key) ? key : null;
}

function rotl(v: number, n: number): number {
  return (v << n) | (v >>> (32 - n));
}

function quarter(s: Uint32Array, a: number, b: number, c: number, d: number): void {
  s[a] = s[a]! + s[b]!; s[d] = rotl(s[d]! ^ s[a]!, 16);
  s[c] = s[c]! + s[d]!; s[b] = rotl(s[b]! ^ s[c]!, 12);
  s[a] = s[a]! + s[b]!; s[d] = rotl(s[d]! ^ s[a]!, 8);
  s[c] = s[c]! + s[d]!; s[b] = rotl(s[b]! ^ s[c]!, 7);
}

/**
 * ChaCha20 的一个块（RFC 8439 第 2.3 节）：密钥 8 个数、计数器 1 个数、随机串 3 个数 → 16 个 32 位数。
 * 导出来只是为了让测试拿标准答案对；平时用 rngVeilMask。
 */
export function chachaBlock(key: RngVeilKey, counter: number, nonce0 = 0, nonce1 = 0, nonce2 = 0): Uint32Array {
  const start = new Uint32Array(16);
  start[0] = 0x61707865;
  start[1] = 0x3320646e;
  start[2] = 0x79622d32;
  start[3] = 0x6b206574;
  for (let i = 0; i < RNG_VEIL_KEY_WORDS; i++) start[4 + i] = key[i] ?? 0;
  start[12] = counter;
  start[13] = nonce0;
  start[14] = nonce1;
  start[15] = nonce2;
  const s = start.slice();
  for (let round = 0; round < 10; round++) {
    quarter(s, 0, 4, 8, 12);
    quarter(s, 1, 5, 9, 13);
    quarter(s, 2, 6, 10, 14);
    quarter(s, 3, 7, 11, 15);
    quarter(s, 0, 5, 10, 15);
    quarter(s, 1, 6, 11, 12);
    quarter(s, 2, 7, 8, 13);
    quarter(s, 3, 4, 9, 14);
  }
  for (let i = 0; i < 16; i++) s[i] = s[i]! + start[i]!;
  return s;
}

/** 第 tick 步用来搅随机数状态的那个 32 位数。同一把密钥、同一步，永远是同一个数。 */
export function rngVeilMask(key: RngVeilKey, tick: number): number {
  return chachaBlock(key, tick >>> 0, Math.floor(tick / 4294967296) >>> 0)[0]!;
}

/**
 * 【每一次调 stepMatch 之前调一次】（包括第一步；对局结束以后不用再调）。
 * 重放录像时用录像里的密钥照样调，结果逐步相同。密钥不合格直接抛错：宁可开不了局，也不能悄悄不搅。
 */
export function veilRng(state: Pick<MatchState, 'tick' | 'rngState'>, key: RngVeilKey): void {
  if (!isRngVeilKey(key)) throw new Error('net-rng-veil：密钥不合格（要 8 个 32 位无符号整数，不能全是 0）');
  state.rngState = (state.rngState ^ rngVeilMask(key, state.tick)) >>> 0;
}

/**
 * 局域网对战：给一局的状态算一个便宜的“指纹”，录像里隔一段记一个，重放时对不上就知道从哪一步开始岔了。
 * 算法是 FNV-1a（32 位），喂进去的是：第几步、随机数状态、每个角色和每只怪的 x / z / 血量 / 死活。
 * 数是按 8 个字节的原样喂的，所以差最后一位小数也会变。
 * 只在同一台机器、同一个 JS 引擎里比（服务器记、服务器验）；不拿它当安全手段。
 */
import type { MatchState } from '../sim/types.ts';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const cell = new Float64Array(1);
const bytes = new Uint8Array(cell.buffer);

function mix(hash: number, value: number): number {
  cell[0] = value;
  let h = hash;
  for (let i = 0; i < 8; i++) h = Math.imul(h ^ bytes[i]!, FNV_PRIME);
  return h;
}

/** 状态的指纹：0 ～ 2^32-1 的整数。同样的状态永远得到同样的数。 */
export function stateHash(state: MatchState): number {
  let h = FNV_OFFSET;
  h = mix(h, state.tick);
  h = mix(h, state.rngState);
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    h = mix(h, f.x);
    h = mix(h, f.z);
    h = mix(h, f.hp);
    h = mix(h, f.alive ? 1 : 0);
  }
  const monsters = state.monsters;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    h = mix(h, m.x);
    h = mix(h, m.z);
    h = mix(h, m.hp);
    h = mix(h, m.alive ? 1 : 0);
  }
  return h >>> 0;
}

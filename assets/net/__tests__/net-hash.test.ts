/** 状态指纹（net-hash.ts）：同样的状态同样的数；位置、血量、死活、随机数状态、步数任何一个变了，数就变。 */
import { describe, expect, it } from 'vitest';
import { stateHash } from '../net-hash.ts';
import { newMatch, runTo, wire } from './net-fixtures.ts';

describe('stateHash', () => {
  const state = newMatch(11);
  runTo(state, 900);

  it('是 0～2^32-1 的整数；同一份状态、过一遍 JSON 的拷贝、同种子重走一遍，都得到同一个数', () => {
    const h = stateHash(state);
    expect(Number.isInteger(h)).toBe(true);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(2 ** 32);
    expect(stateHash(state)).toBe(h);
    expect(stateHash(wire(state))).toBe(h);
    const again = newMatch(11);
    runTo(again, 900);
    expect(stateHash(again)).toBe(h);
  });

  it('任何一个喂进去的数变了，指纹就变', () => {
    const h = stateHash(state);
    const changes: ((s: typeof state) => void)[] = [
      (s) => { s.tick += 1; },
      (s) => { s.rngState += 1; },
      (s) => { s.fighters[3]!.x += 1e-9; },
      (s) => { s.fighters[0]!.z -= 1e-9; },
      (s) => { s.fighters[7]!.hp -= 1e-6; },
      (s) => { s.fighters[2]!.alive = !s.fighters[2]!.alive; },
      (s) => { s.monsters[700]!.x += 1e-9; },
      (s) => { s.monsters[0]!.z += 1e-9; },
      (s) => { s.monsters[1592]!.hp -= 1; },
      (s) => { s.monsters[5]!.alive = !s.monsters[5]!.alive; },
    ];
    const seen = new Set<number>([h]);
    for (const change of changes) {
      const copy = wire(state);
      change(copy);
      seen.add(stateHash(copy));
    }
    expect(seen.size).toBe(changes.length + 1);
  });

  it('每一步的指纹都不一样（走 300 步）', () => {
    const s = newMatch(12);
    const seen = new Set<number>();
    for (let t = 0; t < 300; t++) {
      runTo(s, s.tick + 1);
      seen.add(stateHash(s));
    }
    expect(seen.size).toBe(300);
  });
});

/** 职业测试用的空场地和小工具：没有障碍、没有水、没有怪，六个战斗属性全清零，要哪样自己打开。 */
import type { ClassId, Fighter, FighterInput, MatchState, Monster, SimEvent } from '../types.ts';
import { createMatch, stepMatch } from '../match.ts';
import { inp } from './helpers.ts';

/** 0 号站在 (20, 0) 面朝 +Z，picks 依次是 0、1、2… 号的职业；其余的人站在远处互相够不着。 */
export function classArena(picks: readonly ClassId[], seed = 11): MatchState {
  const s = createMatch({ seed, humanCount: 8, classes: 'auto', humanClasses: picks });
  s.map.obstacles = [];
  delete s.map.terrain;
  for (const m of s.monsters) m.alive = false;
  for (const f of s.fighters) {
    f.x = -200 + f.id * 20;
    f.z = 150;
    f.yaw = 0;
    for (const k of ['crit', 'combo', 'dodge', 'stun', 'lifesteal', 'counter'] as const) f.stats[k] = 0;
  }
  s.fighters[0]!.x = 20;
  s.fighters[0]!.z = 0;
  return s;
}

/** 把 id 号摆到 0 号旁边：dx 是右边（+X），dz 是正前方（+Z）。 */
export function near(s: MatchState, id: number, dx: number, dz: number): Fighter {
  const f = s.fighters[id]!;
  f.x = 20 + dx;
  f.z = dz;
  return f;
}

/** 在 0 号旁边放一只站桩的怪：不走、不还手，血随便给。 */
export function dummy(s: MatchState, id: number, dx: number, dz: number, hp = 1e6): Monster {
  const m = s.monsters[id]!;
  Object.assign(m, { alive: true, x: 20 + dx, z: dz, homeX: 20 + dx, homeZ: dz, hp, maxHp: hp, speed: 0, attackCdTicks: 1e9, targetFighterId: -1, returning: false });
  return m;
}

/** 从现在起不许普攻（只看技能的时候用）。 */
export function hold(...list: Fighter[]): void {
  for (const f of list) f.attackCdTicks = 1e9;
}

type Inputs = Record<number, Partial<FighterInput>>;
/** 走 n 步，每步都给同样的输入，把所有事件收在一起。 */
export function run(s: MatchState, n: number, inputs: Inputs = {}): SimEvent[] {
  const list: FighterInput[] = [];
  for (const f of s.fighters) list.push(inp(inputs[f.id]));
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepMatch(s, list);
    out.push(...s.events);
  }
  return out;
}

/** 按一下 Q（或带着别的输入），再接着走 n 步。 */
export function cast(s: MatchState, id: number, n: number, extra: Partial<FighterInput> = {}): SimEvent[] {
  return [...run(s, 1, { [id]: { ...extra, whirlwind: true } }), ...run(s, n, { [id]: extra })];
}

export function of<T extends SimEvent['type']>(events: readonly SimEvent[], type: T): Extract<SimEvent, { type: T }>[] {
  return events.filter((e): e is Extract<SimEvent, { type: T }> => e.type === type);
}
/** 发生过的事件类型，按先后。 */
export const kinds = (events: readonly SimEvent[]): string[] => events.map((e) => e.type);

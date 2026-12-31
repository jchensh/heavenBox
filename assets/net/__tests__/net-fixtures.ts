/**
 * assets/net 的测试共用的东西（不是测试本身）：
 *  - 一局“真人按脚本走、其余是规则层自己的电脑”的对局，和把它走到某一步的办法；
 *  - 快的深比较（这里的数据都是纯 JSON；0 和 -0 算相等，因为过一遍 JSON 以后 -0 就是 0）；
 *  - 过一遍 JSON（模拟“发出去再收进来”）。
 */
import { createMatch, stepMatch } from '../../sim/match.ts';
import type { ClassId, FighterInput, MatchState } from '../../sim/types.ts';
import { sanitizeInput } from '../net-input.ts';

export const HUMAN_CLASSES: readonly ClassId[] = ['cleaver', 'gale', 'bloodpact'];

/** 三个真人（0～2 号）+ 五个电脑，人人有职业。 */
export function newMatch(seed = 20261231, humans = 3): MatchState {
  return createMatch({ seed, humanCount: humans, classes: 'auto', humanClasses: HUMAN_CLASSES.slice(0, humans), humanNames: ['甲', '乙', '丙'].slice(0, humans) });
}

/**
 * 脚本真人这一步按什么：沿着圈里靠外的地方绕着走（快出圈了就往里走），走走停停；
 * 隔一会儿按一次拾取、冲刺、技能；窗口开着就隔一会儿选一次替换或分解。和真人一样，操作都过一遍 sanitizeInput。
 */
export function scriptInput(state: MatchState, seat: number): FighterInput {
  const f = state.fighters[seat]!;
  const t = state.tick;
  const r = Math.hypot(f.x, f.z) || 1;
  const inward = r > state.circle.radius - 25;
  // 切线方向（座位单双数各绕一边）加一点摆动；要出圈了就朝圆心。
  const tangent = seat % 2 === 0 ? Math.atan2(-f.z, f.x) : Math.atan2(f.z, -f.x);
  const angle = inward ? Math.atan2(-f.x, -f.z) : tangent + Math.sin(t / 97 + seat * 2) * 0.9;
  const walking = t % 260 < 170 || inward;
  const looting = f.looting;
  const raw = {
    moveX: walking && looting === null ? Math.sin(angle) : 0,
    moveZ: walking && looting === null ? Math.cos(angle) : 0,
    dash: t % 431 === 17 + seat,
    whirlwind: t % 307 === 5 + seat * 3,
    interact: t % 37 === seat,
    lootChoice: looting !== null && t % 23 === 0 ? (t % 46 === 0 ? 'dismantle' : 'replace') : 'none',
    ...(t === 1 ? { autoDismantleBelow: 1, autoKeepMain: true } : {}),
  };
  return sanitizeInput(raw, { lootUid: looting?.itemUid ?? 0, looting });
}

const inputs: (FighterInput | undefined)[] = [];

/** 走一步：前 humans 个座位用脚本，其余由规则层的电脑自己走。 */
export function stepScripted(state: MatchState, humans = 3): void {
  for (let seat = 0; seat < humans; seat++) inputs[seat] = state.fighters[seat]!.alive ? scriptInput(state, seat) : undefined;
  inputs.length = humans;
  stepMatch(state, inputs);
}

/** 一直走到第 tick 步（或者对局结束）。 */
export function runTo(state: MatchState, tick: number, humans = 3): void {
  while (state.tick < tick && state.phase === 'running') stepScripted(state, humans);
}

/** 发出去再收进来。 */
export function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 深比较（纯 JSON 数据；0 和 -0 相等）。 */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  let n = 0;
  for (const key in x) {
    if (!same(x[key], y[key])) return false;
    n++;
  }
  for (const key in y) n--;
  return n === 0;
}

/** 两份数据第一处不一样的地方（给失败信息用）；一样返回 ''。 */
export function firstDiff(a: unknown, b: unknown, path = ''): string {
  if (same(a, b)) return '';
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${path || '(根)'}：${JSON.stringify(a)?.slice(0, 120)} ≠ ${JSON.stringify(b)?.slice(0, 120)}`;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
    const inner = firstDiff(x[key], y[key], path === '' ? key : `${path}.${key}`);
    if (inner !== '') return inner;
  }
  return `${path}：长度不同`;
}

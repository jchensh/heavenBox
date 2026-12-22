/**
 * 余烬与阶位：余烬只来自分解装备；累计余烬够了当场自动升阶位（不读条），一次够升几层就连升几层。
 */
import { REALM_MAX_LEVEL, REALMS } from './config.ts';
import { copyStats, refreshFighterStats } from './gear.ts';
import type { Fighter, MatchState, RealmProgress } from './types.ts';

/** 累计余烬 → 阶位层数 0～8（能达到的最高一层）。 */
export function realmLevelForExp(exp: number): number {
  let level = 0;
  for (let i = 1; i < REALMS.length; i++) {
    if (exp >= REALMS[i]!.expRequired) level = i;
    else break;
  }
  return level;
}

/** 阶位进度：当前层、这一层里攒了多少、这一层一共要多少。 */
export function realmProgress(exp: number): RealmProgress {
  const level = realmLevelForExp(exp);
  if (level >= REALM_MAX_LEVEL) return { level, expInto: 0, expSpan: 0, fraction: 1 };
  const base = REALMS[level]!.expRequired;
  const expSpan = REALMS[level + 1]!.expRequired - base;
  const expInto = exp - base;
  return { level, expInto, expSpan, fraction: expSpan > 0 ? expInto / expSpan : 1 };
}

/**
 * 加余烬并发 exp-gain；够了就升阶位（可连升），每升一层重算属性并发一条 realm-up（从低到高）。
 * amount ≤ 0 时什么都不做。只往 state.events 里写，不碰对局的别的东西（结算预演会传一个空的事件列表进来，见 settle.ts）。
 */
export function grantExp(state: Pick<MatchState, 'events'>, f: Fighter, amount: number, source: 'dismantle' | 'replace'): void {
  if (!(amount > 0)) return;
  f.exp += amount;
  const target = realmLevelForExp(f.exp);
  state.events.push({ type: 'exp-gain', fighterId: f.id, amount, source, exp: f.exp, realmLevel: target > f.realmLevel ? target : f.realmLevel });
  while (f.realmLevel < target) {
    const powerBefore = f.power;
    const statsBefore = copyStats(f.stats);
    const from = REALMS[f.realmLevel]!;
    f.realmLevel++;
    refreshFighterStats(f);
    state.events.push({
      type: 'realm-up',
      fighterId: f.id,
      level: f.realmLevel,
      major: REALMS[f.realmLevel]!.major !== from.major,
      powerBefore,
      powerAfter: f.power,
      statsBefore,
      statsAfter: copyStats(f.stats),
      x: f.x,
      z: f.z,
    });
  }
}

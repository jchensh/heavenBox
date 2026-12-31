/**
 * 王冠决战（只剩最后两人）→ HUD 的数据组装：
 * - buildHudShowdown：HudState.showdown（走到哪一步、还剩几秒、两名决战者、对手离自己多远）；
 * - showdownHudEvent：每进入新的一步发一条全场播报（横幅、战报、声音都由 HUD 决定）。
 * 只搬运模拟层的数，不写规则（规则在 sim/showdown.ts）。
 */
import { TICKS_PER_SECOND } from '../sim/config.ts';
import type { MatchState, SimEvent } from '../sim/types.ts';
import type { HudEvent, HudShowdown } from '../shared/royale-protocol.ts';
import { selfId } from './self-id.ts';

/** 自己（self-id.ts）的对手的 id；自己不在决战里为 -1。 */
function opponentOfSelf(fighterIds: readonly [number, number]): number {
  const me = selfId();
  if (fighterIds[0] === me) return fighterIds[1];
  return fighterIds[1] === me ? fighterIds[0] : -1;
}

/** 还没开始为 null。比赛结束以后照发（停在结束那一刻）：不然小地图会在分出胜负的那一瞬间突然缩回去、金圈消失。 */
export function buildHudShowdown(state: MatchState): HudShowdown | null {
  const s = state.showdown;
  if (s === null) return null;
  const nameOf = (id: number) => state.fighters[id]?.name ?? '';
  const foe = state.fighters[opponentOfSelf(s.fighterIds)];
  const self = state.fighters[selfId()]!;
  return {
    stage: s.stage,
    secondsLeft: Math.ceil(state.circle.ticksToNextChange / TICKS_PER_SECOND),
    arenaRadius: s.arenaRadius,
    names: [nameOf(s.fighterIds[0]), nameOf(s.fighterIds[1])],
    opponent: foe === undefined ? null : { name: foe.name, distance: Math.round(Math.hypot(foe.x - self.x, foe.z - self.z)) },
  };
}

export function showdownHudEvent(event: Extract<SimEvent, { type: 'showdown' }>, state: MatchState, matchId: number): HudEvent {
  const nameOf = (id: number) => state.fighters[id]?.name ?? '';
  const foe = opponentOfSelf(event.fighterIds);
  return {
    type: 'br-event', matchId, kind: 'showdown',
    stage: event.stage,
    seconds: Math.round(event.seconds),
    names: [nameOf(event.fighterIds[0]), nameOf(event.fighterIds[1])],
    opponent: foe < 0 ? '' : nameOf(foe),
  };
}

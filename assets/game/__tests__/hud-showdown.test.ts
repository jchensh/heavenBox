/** 王冠决战 → HUD 数据：HudState.showdown 和全场播报（hud-showdown.ts，经 hud-bridge.ts 发出去）。 */
import { describe, expect, it } from 'vitest';
import type { HudEvent } from '../../shared/royale-protocol.ts';
import { SHOWDOWN, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch, stepMatch } from '../../sim/index.ts';
import type { MatchState } from '../../sim/types.ts';
import { minimapFocus } from '../../ui/minimap.ts';
import { buildHudState, toHudEvent } from '../hud-bridge.ts';

const project = () => ({ sx: 0.5, sy: 0.5, dist: 10, front: true, onScreen: true });
const flat = () => 0;

/** 只留 a、b 两个人（都当成真人，站着不动）；没有怪。 */
function twoLeft(a: number, b: number): MatchState {
  const state = createMatch({ seed: 11, humanCount: 8 });
  for (const m of state.monsters) m.alive = false;
  for (const f of state.fighters) f.alive = f.id === a || f.id === b;
  Object.assign(state.fighters[a]!, { x: -20, z: 0 });
  Object.assign(state.fighters[b]!, { x: 10, z: 40 });
  return state;
}

function step(state: MatchState): HudEvent[] {
  stepMatch(state, []);
  return state.events.map((e) => toHudEvent(e, state, 4, project, flat)).filter((e): e is HudEvent => e !== null && e.kind === 'showdown');
}

describe('王冠决战的 HUD 数据', () => {
  it('还没开始为 null；开始后带阶段、倒计时、两人名字，和对手离自己多少米', () => {
    const state = twoLeft(0, 3);
    expect(buildHudState(state, 4, 0, []).showdown).toBeNull();
    const events = step(state);
    const names = [state.fighters[0]!.name, state.fighters[3]!.name];
    expect(events).toEqual([
      { type: 'br-event', matchId: 4, kind: 'showdown', stage: 'warning', seconds: SHOWDOWN.warningSeconds, names, opponent: names[1] },
    ]);
    expect(buildHudState(state, 4, 0, []).showdown).toEqual({
      stage: 'warning', secondsLeft: SHOWDOWN.warningSeconds, arenaRadius: SHOWDOWN.arenaRadius, names, opponent: { name: names[1], distance: 50 },
    });
    for (let i = 0; i < 3 * TICKS_PER_SECOND; i++) step(state);
    expect(buildHudState(state, 4, 0, []).showdown!.secondsLeft).toBe(SHOWDOWN.warningSeconds - 3);
  });

  it('自己已经淘汰、在看别人决战：对手为空', () => {
    const state = twoLeft(2, 5);
    const [first] = step(state);
    expect(first).toMatchObject({ names: [state.fighters[2]!.name, state.fighters[5]!.name], opponent: '' });
    expect(buildHudState(state, 4, 0, []).showdown!.opponent).toBeNull();
  });

  it('比赛结束后停在结束那一刻（小地图不会在分出胜负的瞬间突然缩回去）；是不是还在打由 phase 说', () => {
    const state = twoLeft(0, 3);
    step(state);
    const before = buildHudState(state, 4, 0, []);
    state.fighters[3]!.alive = false;
    state.phase = 'finished';
    state.winnerId = 0;
    const after = buildHudState(state, 4, 0, []);
    expect(after.phase).toBe('finished');
    expect(after.showdown).toEqual(before.showdown);
    expect(minimapFocus(after)).toEqual(minimapFocus(before));
  });
});

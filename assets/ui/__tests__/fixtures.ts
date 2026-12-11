/** 测试用的示例 HudState：开局第 30 秒，8 人存活，自己满血、没装备。 */
import type { HudLabel, HudState } from '../../shared/royale-protocol.ts';

type DeepPartial<T> = { [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object | null ? DeepPartial<T[K]> : T[K] };

export function makeState(over: DeepPartial<HudState> = {}): HudState {
  const base: HudState = {
    type: 'br-hud',
    matchId: 1,
    phase: 'running',
    timeSec: 30,
    alive: 8,
    total: 8,
    mapRadius: 300,
    self: {
      alive: true, name: '玩家1', hp: 1000, maxHp: 1000, atk: 50, def: 0, speed: 7, power: 300,
      gear: [-1, -1, -1, -1], skillCd: [0, 0], kills: 0, monsterKills: 0,
      x: 0, z: 270, yaw: Math.PI, cameraYaw: Math.PI, outsideCircle: false, rank: 0, killedBy: '',
    },
    circle: {
      cx: 0, cz: 0, radius: 300, toRadius: 240, phase: 0, totalPhases: 7, shrinking: false,
      secondsToNextChange: 90, damagePercentPerSecond: 1,
    },
    labels: [],
    minimap: { fighters: [], monsters: [], loot: [] },
    result: null,
  };
  return {
    ...base,
    ...over,
    self: { ...base.self, ...(over.self ?? {}) },
    circle: { ...base.circle, ...(over.circle ?? {}) },
    minimap: { ...base.minimap, ...(over.minimap ?? {}) },
    labels: (over.labels as HudLabel[] | undefined) ?? base.labels,
    result: over.result === undefined ? base.result : (over.result as HudState['result']),
  } as HudState;
}

export function makeLabel(over: Partial<HudLabel> = {}): HudLabel {
  return { kind: 'fighter', id: 1, name: '青龙', sx: 0.5, sy: 0.5, dist: 10, hpFraction: 1, power: 300, targeted: false, ...over };
}

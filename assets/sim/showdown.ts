/**
 * 王冠决战：只剩两名存活者时，把“满地图慢慢等缩圈”换成一场有时限的决战。
 *   预告（风暴停在原地）→ 匀速收拢到决战场 → 停一会儿 → 合拢到 0。
 * 数值全在 config.ts 的 SHOWDOWN。各个时刻在开始那一步就定好，之后安全区只由步数决定（确定、可存档）。
 *
 * “走得到的安全路线”靠一条不等式保证：风暴收拢的速度 < 最慢的人的跑速，圆心又不动，
 * 所以开始时在圈里、一直往里走的人，不管从哪出发都不会被风暴追上（showdown.test.ts 有核对）。
 */
import { SHOWDOWN, TICKS_PER_SECOND } from './config.ts';
import { countAlive } from './damage.ts';
import type { MatchState, ShowdownStage, ShowdownState } from './types.ts';

const ticks = (seconds: number): number => Math.round(seconds * TICKS_PER_SECOND);

/** 正好剩两名存活者、而且还有安全区时开始决战；已经开始了也返回 true，还不该开始返回 false。 */
export function beginShowdown(state: MatchState): boolean {
  if (state.showdown !== null) return true;
  if (!SHOWDOWN.enabled || countAlive(state) !== 2) return false;
  const c = state.circle;
  // 风暴已经合拢到 0：没有决战场可言，照原来的样子打完。
  if (c.radius <= 0) return false;
  const [a, b] = state.fighters.filter((f) => f.alive);
  const arenaRadius = Math.min(SHOWDOWN.arenaRadius, c.radius);
  const shrinkTick = state.tick + ticks(SHOWDOWN.warningSeconds);
  // 向上取整：宁可慢一点点，也不能让风暴比 stormMaxSpeed 更快。
  const fastest = Math.ceil(((c.radius - arenaRadius) / SHOWDOWN.stormMaxSpeed) * TICKS_PER_SECOND);
  const holdTick = shrinkTick + Math.max(ticks(SHOWDOWN.shrinkMinSeconds), fastest);
  const closeTick = holdTick + ticks(SHOWDOWN.holdSeconds);
  state.showdown = {
    startTick: state.tick,
    fighterIds: [a!.id, b!.id],
    stage: 'warning',
    fromRadius: c.radius,
    arenaRadius,
    shrinkTick,
    holdTick,
    closeTick,
    closedTick: closeTick + ticks(SHOWDOWN.closeSeconds),
  };
  return true;
}

function stageAt(s: ShowdownState, tick: number): ShowdownStage {
  if (tick < s.shrinkTick) return 'warning';
  if (tick < s.holdTick) return 'shrink';
  if (tick < s.closeTick) return 'hold';
  return tick < s.closedTick ? 'close' : 'closed';
}

/** 每一步的安全区：从多大、到多大、从第几步开始、到第几步结束、圈外伤害至少多少。 */
function stageSpan(s: ShowdownState, stage: ShowdownStage): { from: number; to: number; start: number; end: number; damage: number } {
  switch (stage) {
    case 'warning':
      return { from: s.fromRadius, to: s.fromRadius, start: s.startTick, end: s.shrinkTick, damage: 0 };
    case 'shrink':
      return { from: s.fromRadius, to: s.arenaRadius, start: s.shrinkTick, end: s.holdTick, damage: SHOWDOWN.shrinkDamagePercent };
    case 'hold':
      return { from: s.arenaRadius, to: s.arenaRadius, start: s.holdTick, end: s.closeTick, damage: SHOWDOWN.shrinkDamagePercent };
    case 'close':
      return { from: s.arenaRadius, to: 0, start: s.closeTick, end: s.closedTick, damage: SHOWDOWN.closeDamagePercent };
    case 'closed':
      return { from: 0, to: 0, start: s.closedTick, end: s.closedTick, damage: SHOWDOWN.closedDamagePercent };
  }
}

/** 按现在的步数推进决战的圈；进入新的一步时发 'showdown' 事件。beginShowdown 返回 true 之后每步调用一次。 */
export function stepShowdown(state: MatchState): void {
  const s = state.showdown;
  if (s === null) return;
  const c = state.circle;
  const tick = state.tick;
  const stage = stageAt(s, tick);
  const span = stageSpan(s, stage);
  const moving = stage === 'shrink' || stage === 'close';
  c.shrinking = moving;
  c.fromRadius = span.from;
  c.radius = moving ? span.from + ((span.to - span.from) * (tick - span.start)) / (span.end - span.start) : span.to;
  // 停着的时候 toRadius = 下一次要收到多大（和平时缩圈的约定一样，画面和小地图据此画“下一圈”）。
  c.toRadius = stage === 'warning' ? s.arenaRadius : stage === 'hold' ? 0 : span.to;
  c.ticksToNextChange = stage === 'closed' ? 0 : span.end - tick;
  if (span.damage > c.damagePercentPerSecond) c.damagePercentPerSecond = span.damage;
  if (stage !== s.stage || tick === s.startTick) {
    s.stage = stage;
    state.events.push({
      type: 'showdown', stage, fighterIds: [s.fighterIds[0], s.fighterIds[1]],
      radius: c.radius, toRadius: c.toRadius, seconds: (span.end - span.start) / TICKS_PER_SECOND,
    });
  }
}

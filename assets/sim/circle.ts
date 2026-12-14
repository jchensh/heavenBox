/**
 * 缩圈（凋零风暴）日程。圆心固定在地图中心。
 * stepCircle 完全由“当前是第几步”决定圈的状态，所以不怕跳步、也方便测试。
 */
import {
  CIRCLE_PHASES,
  INITIAL_CIRCLE_DAMAGE_PERCENT,
  MAP_RADIUS,
  SHRINK_DURATION_SECONDS,
  TICKS_PER_SECOND,
} from './config.ts';
import type { CircleState } from './types.ts';

const SHRINK_TICKS = SHRINK_DURATION_SECONDS * TICKS_PER_SECOND;

function phaseStartTick(i: number): number {
  return CIRCLE_PHASES[i]!.startSecond * TICKS_PER_SECOND;
}

/** 第 i 轮缩完后的半径；i = -1 表示还没缩过（整张地图）。 */
function phaseRadius(i: number): number {
  return i < 0 ? MAP_RADIUS : CIRCLE_PHASES[i]!.radiusFraction * MAP_RADIUS;
}

export function createCircle(): CircleState {
  return {
    phase: 0,
    cx: 0,
    cz: 0,
    radius: MAP_RADIUS,
    fromRadius: MAP_RADIUS,
    toRadius: phaseRadius(0),
    shrinking: false,
    ticksToNextChange: phaseStartTick(0),
    damagePercentPerSecond: INITIAL_CIRCLE_DAMAGE_PERCENT,
  };
}

/**
 * 把圈更新到第 tick 步的状态。
 * 返回这一步是否正好是“开始缩”或“缩完”的那一步（用来发事件）。
 */
export function stepCircle(circle: CircleState, tick: number): 'none' | 'shrink-start' | 'shrink-end' {
  const total = CIRCLE_PHASES.length;
  let started = 0;
  while (started < total && tick >= phaseStartTick(started)) started++;

  if (started === 0) {
    circle.ticksToNextChange = phaseStartTick(0) - tick;
    return 'none';
  }

  const i = started - 1;
  const start = phaseStartTick(i);
  const end = start + SHRINK_TICKS;
  const from = phaseRadius(i - 1);
  const to = phaseRadius(i);
  circle.phase = started;
  circle.damagePercentPerSecond = CIRCLE_PHASES[i]!.damagePercentPerSecond;

  if (tick < end) {
    circle.shrinking = true;
    circle.fromRadius = from;
    circle.toRadius = to;
    circle.radius = from + ((to - from) * (tick - start)) / SHRINK_TICKS;
    circle.ticksToNextChange = end - tick;
    return tick === start ? 'shrink-start' : 'none';
  }

  circle.shrinking = false;
  circle.radius = to;
  circle.fromRadius = to;
  if (started < total) {
    circle.toRadius = phaseRadius(started);
    circle.ticksToNextChange = phaseStartTick(started) - tick;
  } else {
    circle.toRadius = 0;
    circle.ticksToNextChange = 0;
  }
  return tick === end ? 'shrink-end' : 'none';
}

/**
 * 对准辅助（纯函数，可单测）：键盘只有 8 个方向，相邻两个方向之间隔着 45 度。
 * 东西不在这 8 条线上时，只能一会儿按直的、一会儿按斜的，走“之”字过去；追一个会动的人尤其别扭。
 * 这里补上中间的角度：按的方向和“我 → 它”差得不多（ASSIST.coneDegrees 以内）时，直接朝它走。
 *  - 22.5 度正好是相邻两个方向之间空档的一半，所以够得着的东西，朝它那一边按就一定能走成直线；
 *  - “它”只有三种：地上的散装备、遗物（死人掉的包）、别的玩家。怪不算——怪满地都是，穿过怪群时不能被它们带偏；
 *  - 只管附近的（各自的 reach），走到跟前（stop 以内）就放手，照按键原样走；
 *  - 往别处按（差 45 度以上）它完全不插手：逃跑、绕圈、路过都不受影响；
 *  - 冲刺也跟着对准走（制作人 2026-12-28 定）：朝目标那边按着方向键按空格，是朝目标冲，不是朝按键的正方向冲。
 *    想朝按键的正方向冲，就往离目标更远的那个方向按（差出 23 度；已经在对准的要差出 32 度）；
 *  - 已经在对准的那个有一点“粘性”（keepDegrees、STICKY_BONUS）：两个东西差不多时不会来回换。
 * 只改“往哪走”，不改走多快。规则层（assets/sim）不知道这回事。只在“顺滑＋对准”手感下用（见 move-feel.ts）。
 */
import type { MatchState } from '../sim/types.ts';
import { angleDelta } from './move-steer.ts';

/** 所有能调的数。距离单位是米。 */
export const ASSIST = {
  /** 按的方向和“我 → 它”的夹角在这以内才对准（比 22.5 多半度，正好落在两个方向正中间的也算）。 */
  coneDegrees: 23,
  /** 已经在对准的那个，夹角放宽到这么多才放手。 */
  keepDegrees: 32,
  /** 散装备：8 米以内开始对准，走到 1.2 米以内放手（3 米以内就能按 F）。 */
  loot: { reach: 8, stop: 1.2 },
  /** 遗物。 */
  bag: { reach: 10, stop: 1.2 },
  /** 别的玩家：11 米以内开始对准（默认镜头下大约是画面中心到上下边的距离），走到 2 米以内放手（普攻够得着 3.2 米）。 */
  fighter: { reach: 11, stop: 2 },
} as const;

/** 选谁：夹角越小越好；同样的夹角，每远 1 米算多偏 0.3 度；已经在对准的那个减 6 度。 */
const DISTANCE_WEIGHT = (0.3 * Math.PI) / 180;
const STICKY_BONUS = (6 * Math.PI) / 180;
const CONE = (ASSIST.coneDegrees * Math.PI) / 180;
const KEEP = (ASSIST.keepDegrees * Math.PI) / 180;

/** 一个可以对准的东西。key = 身份（粘性用）：散装备是它的 id，遗物 1e6 + id，玩家 2e6 + id。 */
export interface AssistTarget {
  key: number;
  x: number;
  z: number;
  reach: number;
  stop: number;
}

export interface MoveAssist {
  /** 现在正对准着谁（AssistTarget.key）；没有为 -1。 */
  key: number;
}

export function createMoveAssist(): MoveAssist {
  return { key: -1 };
}

/** 把 selfId 附近可以对准的东西收进 out（先清空）并返回它。每个模拟步调用一次。 */
export function collectAssistTargets(state: MatchState, selfId: number, out: AssistTarget[]): AssistTarget[] {
  out.length = 0;
  const self = state.fighters[selfId];
  if (self === undefined || !self.alive) return out;
  const near = (x: number, z: number, reach: number): boolean => {
    const dx = x - self.x, dz = z - self.z;
    return dx * dx + dz * dz <= reach * reach;
  };
  for (const loot of state.loot) {
    if (loot.alive && near(loot.x, loot.z, ASSIST.loot.reach)) out.push({ key: loot.id, x: loot.x, z: loot.z, ...ASSIST.loot });
  }
  for (const bag of state.bags) {
    if (bag.alive && near(bag.x, bag.z, ASSIST.bag.reach)) out.push({ key: 1e6 + bag.id, x: bag.x, z: bag.z, ...ASSIST.bag });
  }
  for (const other of state.fighters) {
    if (other.id !== selfId && other.alive && near(other.x, other.z, ASSIST.fighter.reach)) {
      out.push({ key: 2e6 + other.id, x: other.x, z: other.z, ...ASSIST.fighter });
    }
  }
  return out;
}

/**
 * (x, z) = 按键给的方向（世界坐标，不能是零）。返回这一步想走的方向（长度不变）：
 * 有合适的东西就是“我 → 它”，没有就原样返回。
 */
export function assistMove(assist: MoveAssist, x: number, z: number, selfX: number, selfZ: number, targets: readonly AssistTarget[]): { x: number; z: number } {
  const wanted = Math.atan2(x, z);
  let best: AssistTarget | null = null;
  let bestScore = Infinity;
  let bestDistance = 0;
  for (const target of targets) {
    const dx = target.x - selfX, dz = target.z - selfZ;
    const distance = Math.hypot(dx, dz);
    if (distance > target.reach || distance <= target.stop) continue;
    const off = Math.abs(angleDelta(wanted, Math.atan2(dx, dz)));
    const sticky = target.key === assist.key;
    if (off > (sticky ? KEEP : CONE)) continue;
    const score = off + distance * DISTANCE_WEIGHT - (sticky ? STICKY_BONUS : 0);
    if (score < bestScore) {
      best = target;
      bestScore = score;
      bestDistance = distance;
    }
  }
  if (best === null) {
    assist.key = -1;
    return { x, z };
  }
  assist.key = best.key;
  const k = Math.hypot(x, z) / bestDistance;
  return { x: (best.x - selfX) * k + 0, z: (best.z - selfZ) * k + 0 };
}

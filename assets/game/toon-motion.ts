/**
 * 卡通动作用的小数学（纯函数，可单测）：挤压拉伸、冲过头再回来、受击的“压扁 → 拉长 → 回正”、挥砍的手臂角度。
 * 角色（actor-view.ts）和怪物（monster-view.ts）共用。这里只算“怎么摆”，时间点仍然读规则层的状态。
 */

export const smoothstep = (t: number): number => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};

/**
 * 保持体积的挤压拉伸：竖向乘 s 时横向乘 1/√s。返回 [x, y, z] 三个方向的缩放。
 * s < 1 = 压扁变宽，s > 1 = 拉长变瘦。
 */
export function squash(s: number): [number, number, number] {
  const k = Math.max(0.05, s);
  const wide = 1 / Math.sqrt(k);
  return [wide, k, wide];
}

/** “弹出来”：t 从 0 到 1，大小从 0 冲到 1.15 再回到 1。 */
export function popIn(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.6 ? 1.15 * smoothstep(t / 0.6) : 1.15 - 0.15 * smoothstep((t - 0.6) / 0.4);
}

/** 受击的竖向拉伸：u 从 0 到 1，先压到 0.85、再拉到 1.15、最后回到 1。 */
export function flinchStretch(u: number): number {
  if (u <= 0 || u >= 1) return 1;
  if (u < 0.25) return 1 - 0.15 * smoothstep(u / 0.25);
  if (u < 0.6) return 0.85 + 0.3 * smoothstep((u - 0.25) / 0.35);
  return 1.15 - 0.15 * smoothstep((u - 0.6) / 0.4);
}

/** 一次挥砍动作的总时长（秒）：预备 → 劈下 → 收。 */
export const STRIKE_SECONDS = 0.42;
/** 预备（手再往后拉一点、身体压低）的时长，和劈到底的时刻。 */
export const STRIKE_WINDUP = 0.06;
export const STRIKE_IMPACT = 0.2;
/** 手臂平时垂着的角度（弧度，负 = 往前）。 */
export const ARM_REST = -0.15;

/**
 * 挥砍时右臂绕肩的角度（弧度；-2.6 = 举过头顶，0 = 垂着）。age = 出手后过了多少秒。
 * 0～0.06 秒：举着的手再往后拉一点（预备）；0.06～0.2 秒：快速劈下；之后甩过头再弹回垂手的位置。
 */
export function strikeAngle(age: number): number {
  if (age < STRIKE_WINDUP) return -2.6 - 0.3 * smoothstep(age / STRIKE_WINDUP);
  if (age < STRIKE_IMPACT) {
    const k = (age - STRIKE_WINDUP) / (STRIKE_IMPACT - STRIKE_WINDUP);
    return -2.9 + 2.65 * k * k;
  }
  const u = Math.min(1, (age - STRIKE_IMPACT) / (STRIKE_SECONDS - STRIKE_IMPACT));
  return ARM_REST - 0.1 * (1 - u) + 0.45 * Math.sin(u * Math.PI) * (1 - u);
}

/** 挥砍时身体的竖向拉伸：预备时压到 0.92，劈下时拉到 1.12，然后弹回 1。 */
export function strikeStretch(age: number): number {
  if (age < 0 || age >= STRIKE_SECONDS) return 1;
  if (age < STRIKE_WINDUP) return 0.92;
  if (age < STRIKE_IMPACT) return 0.92 + 0.2 * smoothstep((age - STRIKE_WINDUP) / (STRIKE_IMPACT - STRIKE_WINDUP));
  return 1.12 - 0.12 * smoothstep((age - STRIKE_IMPACT) / 0.12);
}

/** 挥砍时上身的前后倾（弧度，正 = 前倾）：预备时后仰，劈下时前压，然后回正。 */
export function strikeLean(age: number): number {
  if (age < 0 || age >= STRIKE_SECONDS) return 0;
  if (age < STRIKE_WINDUP) return -0.14;
  if (age < STRIKE_IMPACT) return -0.14 + 0.46 * smoothstep((age - STRIKE_WINDUP) / (STRIKE_IMPACT - STRIKE_WINDUP));
  return 0.32 * (1 - smoothstep((age - STRIKE_IMPACT) / (STRIKE_SECONDS - STRIKE_IMPACT)));
}

/** 换装时那个部件“鼓一下”的时长（秒）和倍数曲线（开头和结尾都是 1）。 */
export const GEAR_BUMP_SECONDS = 0.22;
export function gearBump(age: number): number {
  if (age <= 0 || age >= GEAR_BUMP_SECONDS) return 1;
  return 1 + 0.32 * Math.sin((age / GEAR_BUMP_SECONDS) * Math.PI);
}

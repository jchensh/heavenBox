/**
 * “自己”（0 号玩家）在画面上怎么更显眼（制作人 2026-12-24：主角太不明显，要大一点、颜色更跳）。
 * 只管画面：碰撞、攻击距离和规则都不变，其他 7 个玩家也不变。另一半是跟着主角的两盏灯，在 glow-lights.ts（heroIntensity / heroRim…）。
 */
import type { Rgb } from './mesh-kit.ts';
import type { NodeTintPlan } from './model-vertex-tint.ts';

/** 自己永远是 0 号。 */
export const SELF_ID = 0;

export const SELF_LOOK = {
  /** 模型放大几倍。1.3 在平时的镜头距离（36 米）里还是不够显眼；1.4 仍明显小于兽人、禁卫和古龙。 */
  scale: 1.4,
  /** 身上每一处的底色乘多少（写在网格的顶点色里，不占材质）。 */
  gain: [1.6, 1.6, 1.6] as Rgb,
} as const;

let enabled = true;
/** 只给测试用：关掉以后 0 号和别人一样，好量模型原本的尺寸和颜色（只影响之后新建的模型）。 */
export function setSelfLook(on: boolean): void {
  enabled = on;
}

/** 这个玩家是不是要特别画得显眼。 */
export const standsOut = (fighterId: number): boolean => enabled && fighterId === SELF_ID;

/** 这个玩家在画面上放大几倍。 */
export const bodyScale = (fighterId: number): number => (standsOut(fighterId) ? SELF_LOOK.scale : 1);

/** 把一个节点的染色计划整个提亮：没染色的材质位也写上顶点色，所以身体和布料一起亮。 */
export function brighten(plan: NodeTintPlan): NodeTintPlan {
  const { gain } = SELF_LOOK;
  return {
    ...plan,
    variant: `${plan.variant}.self`,
    colored: true,
    tints: plan.tints.map((tint): Rgb => (tint === null ? gain : [tint[0] * gain[0], tint[1] * gain[1], tint[2] * gain[2]])),
  };
}

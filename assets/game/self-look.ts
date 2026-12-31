/**
 * “自己”（单机是 0 号玩家；联机时是几号见 self-id.ts）在画面上怎么更显眼（制作人 2026-12-24：主角太不明显，要大一点、颜色更跳）。
 * 只管画面：碰撞、攻击距离和规则都不变，其他 7 个玩家也不变。另一半是跟着主角的两盏灯，在 glow-lights.ts（heroIntensity / heroRim…）。
 */
import type { Rgb } from './mesh-kit.ts';
import type { NodeTintPlan } from './model-vertex-tint.ts';
import { selfId } from './self-id.ts';

export const SELF_LOOK = {
  /** 模型放大几倍。1.3 在平时的镜头距离（36 米）里还是不够显眼；1.4 仍明显小于兽人、禁卫和古龙。 */
  scale: 1.4,
  /** 身上每一处的底色乘多少（写在网格的顶点色里，不占材质）。 */
  gain: [1.6, 1.6, 1.6] as Rgb,
  /**
   * 有职业的主角，队伍布（斗篷、披肩、飘带和裙片）乘这个数：整片大布再乘 1.6 会发白，褶子也看不见，在枯黄的原野上反而和草地糊在一起。
   * 他身上另有两盏灯照着，压到 1 以下仍然比别人的布亮，而且是沉一点的金色，草地上才跳得出来。
   */
  cloth: [0.9, 0.9, 0.9] as Rgb,
  /** 标志件上不染色的部分（旧钢肩甲、骨牙、皮带）：本来就亮，不提亮，还压一点，免得成了一块白板。 */
  sign: [0.62, 0.62, 0.62] as Rgb,
} as const;

let enabled = true;
/** 只给测试用：关掉以后自己和别人一样，好量模型原本的尺寸和颜色（只影响之后新建的模型）。 */
export function setSelfLook(on: boolean): void {
  enabled = on;
}

/** 这个玩家是不是要特别画得显眼。 */
export const standsOut = (fighterId: number): boolean => enabled && fighterId === selfId();

/** 这个玩家在画面上放大几倍。 */
export const bodyScale = (fighterId: number): number => (standsOut(fighterId) ? SELF_LOOK.scale : 1);

/**
 * 把一个节点的染色计划整个提亮：没染色的材质位也写上顶点色，所以身体和布料一起亮。
 * cloth = 这是有职业的主角身上的布（标志件、裙片）：布用 SELF_LOOK.cloth，不染色的材质位用 SELF_LOOK.sign。
 */
export function brighten(plan: NodeTintPlan, cloth = false): NodeTintPlan {
  const dyed = cloth ? SELF_LOOK.cloth : SELF_LOOK.gain, plain = cloth ? SELF_LOOK.sign : SELF_LOOK.gain;
  return {
    ...plan,
    variant: `${plan.variant}.${cloth ? 'cloth' : 'self'}`,
    colored: true,
    tints: plan.tints.map((tint): Rgb => (tint === null ? plain : [tint[0] * dyed[0], tint[1] * dyed[1], tint[2] * dyed[2]])),
  };
}

/**
 * 职业的地面预警和持续圈长什么样（纯函数：给一个点，答什么颜色）。形状和大小在 class-patch.ts，谁在什么时候亮在 class-view.ts。
 *
 * 颜色的规矩：8 档品质色和 8 种队伍色已经把色相占满了，所以预警只用骨白和墨黑，靠形状和亮度说话——
 *   别人的：粗的亮边 + 压暗的底 + 从施法者往外推的亮面，推到头就是打下来的那一刻。在哪种地面上都比地面亮、也比地面暗，一眼看得出“这块地方不能站”；
 *   自己的：一道细的淡边，填充很淡，只告诉你打得到哪；
 *   大招：边粗将近一倍、亮一半。
 * 赤潮的范围是干涸的暗红（比龙血品质色暗得多、不发光），躺在地上，不往人身上盖。长风和千雾不打人，没有圈，它们长什么样见 class-ult-gale.ts / class-ult-mist.ts。
 */
import { CLASSES } from '../sim/config.ts';
import { FRONT_SOFT, type PatchPaint, type PatchShape, shapeReach } from './class-patch.ts';
import { hex, shade, type Rgb } from './mesh-kit.ts';
import { CREAM, INK } from './palette.ts';

export const CAST_LOOK = {
  /** 边线多粗（米）、多亮（1.1 以上开始泛光）、多实；还没填到的地面压多暗；填满的亮面多实。下标 0 = Q，1 = 大招。 */
  threat: { edge: [0.17, 0.32], gain: [1.7, 2.6], solid: [0.92, 1], ground: [0.42, 0.52], fill: [0.46, 0.6] },
  own: { edge: [0.07, 0.12], gain: [0.95, 1.1], solid: [0.5, 0.62], ground: [0, 0], fill: [0.15, 0.22] },
  /** 不打人的大招（长风、千雾）前摇时，脚边一个小圈收满就放出来。 */
  selfRadius: 1.2,
  /** 赤潮的范围里面的底色用多少秒淡入（边线不淡入）；整个范围用多少秒淡出。 */
  fadeIn: 0.15,
  fadeOut: 0.45,
} as const;

const BONE: Rgb = hex(CREAM);
const DARK: Rgb = hex(INK);
const TIDE_EDGE: Rgb = [0.4, 0.016, 0.02];
const TIDE_POOL: Rgb = [0.2, 0.008, 0.012];

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
export const smooth01 = (v: number): number => {
  const k = clamp01(v);
  return k * k * (3 - 2 * k);
};

/** 前沿后面 FRONT_SOFT 米的渐变：0 = 前沿后面很远，1 = 正在前沿上，前面是 0。 */
export const frontGlow = (along: number, front: number): number => (along > front ? 0 : smooth01(1 - (front - along) / FRONT_SOFT));

/** 预警的边线多粗（米）。 */
export const castEdge = (threat: boolean, ult: boolean): number => (threat ? CAST_LOOK.threat : CAST_LOOK.own).edge[ult ? 1 : 0];

/** 前摇的预警。front = 亮面推到了多远（米）。 */
export function castPaint(threat: boolean, ult: boolean, front: number): PatchPaint {
  const look = threat ? CAST_LOOK.threat : CAST_LOOK.own, k = ult ? 1 : 0;
  const edge = look.edge[k]!, line = shade(BONE, look.gain[k]!), solid = look.solid[k]!, ground = look.ground[k]!, fill = look.fill[k]!;
  return (p, out) => {
    const [color, alpha] = p.inset < edge ? [line, solid] : p.along <= front ? [BONE, fill * (0.4 + 0.6 * frontGlow(p.along, front))] : [DARK, ground];
    out[0] = color[0];
    out[1] = color[1];
    out[2] = color[2];
    out[3] = alpha;
  };
}

const TIDE = CLASSES.bloodpact.ult;
/** 赤潮的圈边线多粗（米）。 */
export const TIDE_RIM = 0.2;
/** 赤潮每跳一次，一圈暗浪从脚下推到圈边（米）。age = 放出来多少秒。 */
export const tideFront = (age: number): number => shapeReach(TIDE.shape as PatchShape) * ((age / TIDE.tickSeconds) % 1);

/**
 * 赤潮的伤害范围。age = 放出来多少秒，left = 还剩多少秒；threat = 别人的（边更亮）。
 * 第一跳伤害就在放出来那一步，所以边线当场就在，只有里面的底色慢慢铺开；不然预警收掉以后整个圈会灭掉 0.1 秒。
 * 这里只负责“哪里会挨打”：一条边线、很淡的底和每一跳推出去的一层暗；旋臂、浪头和往里滴的血边是贴图特效（class-ult-bloodpact.ts），盖在上面。
 */
export function tidePaint(age: number, left: number, threat: boolean): PatchPaint {
  const show = smooth01(left / CAST_LOOK.fadeOut), pool = smooth01(age / CAST_LOOK.fadeIn), front = tideFront(age), rim = threat ? 0.95 : 0.6;
  return (p, out) => {
    const edge = p.inset < TIDE_RIM, color = edge ? TIDE_EDGE : TIDE_POOL;
    for (let i = 0; i < 3; i += 1) out[i] = color[i]!;
    out[3] = show * (edge ? rim : pool * (0.12 + 0.16 * frontGlow(p.along, front)));
  };
}

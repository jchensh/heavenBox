/**
 * 职业的地面预警和持续圈长什么样（纯函数：给一个点，答什么颜色）。形状和大小在 class-patch.ts，谁在什么时候亮在 class-view.ts。
 *
 * 颜色的规矩：8 档品质色和 8 种队伍色已经把色相占满了，所以预警只用骨白和墨黑，靠形状和亮度说话——
 *   别人的：粗的亮边 + 压暗的底 + 从施法者往外推的亮面，推到头就是打下来的那一刻。在哪种地面上都比地面亮、也比地面暗，一眼看得出“这块地方不能站”；
 *   自己的：一道细的淡边，填充很淡，只告诉你打得到哪；
 *   大招：边粗将近一倍、亮一半。
 * 赤潮是干涸的暗红（比龙血品质色暗得多、不发光），长风和千雾是脚边的灰白，都躺在地上，不往人身上盖。
 */
import { CLASS_MECHANICS, CLASSES } from '../sim/config.ts';
import { FRONT_SOFT, type PatchPaint, type PatchShape, shapeReach } from './class-patch.ts';
import { hex, shade, type Rgb } from './mesh-kit.ts';
import { CREAM, INK } from './palette.ts';

export const CAST_LOOK = {
  /** 边线多粗（米）、多亮（1.1 以上开始泛光）、多实；还没填到的地面压多暗；填满的亮面多实。下标 0 = Q，1 = 大招。 */
  threat: { edge: [0.17, 0.32], gain: [1.7, 2.6], solid: [0.92, 1], ground: [0.42, 0.52], fill: [0.46, 0.6] },
  own: { edge: [0.07, 0.12], gain: [0.95, 1.1], solid: [0.5, 0.62], ground: [0, 0], fill: [0.15, 0.22] },
  /** 不打人的大招（长风、千雾）前摇时，脚边一个小圈收满就放出来。 */
  selfRadius: 1.2,
  /** 长风、千雾的脚下圈多大（米；放大的主角再乘 bodyScale）。 */
  feetRadius: 1.7,
  /** 持续圈淡入、淡出各多少秒。 */
  fadeIn: 0.15,
  fadeOut: 0.45,
} as const;

const BONE: Rgb = hex(CREAM);
const DARK: Rgb = hex(INK);
const TIDE_EDGE: Rgb = [0.4, 0.016, 0.02];
const TIDE_POOL: Rgb = [0.2, 0.008, 0.012];
const WIND: Rgb = shade(BONE, 0.95);
export const FOG: Rgb = [0.56, 0.62, 0.68];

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

export type Aura = 'tide' | 'gale' | 'mist';
const TIDE = CLASSES.bloodpact.ult;
/** 赤潮的圈边线多粗（米）。 */
const TIDE_RIM = 0.2;

/** 持续圈的形状：赤潮是真实的伤害范围，长风和千雾只是脚边一圈。 */
export function auraShape(aura: Aura, scale: number): PatchShape {
  return aura === 'tide' ? (TIDE.shape as PatchShape) : { kind: 'circle', radius: CAST_LOOK.feetRadius * scale };
}
/** 赤潮每跳一次，一圈暗浪从脚下推到圈边（米）；另外两种没有浪。age = 放出来多少秒。 */
export function auraFront(aura: Aura, age: number): number {
  return aura === 'tide' ? shapeReach(TIDE.shape as PatchShape) * ((age / TIDE.tickSeconds) % 1) : 0;
}
export const auraEdge = (aura: Aura): number => (aura === 'tide' ? TIDE_RIM : 0.01);

/** 持续圈。age = 放出来多少秒，left = 还剩多少秒；threat = 别人的（赤潮的边更亮）。 */
export function auraPaint(aura: Aura, age: number, left: number, reach: number, threat: boolean): PatchPaint {
  const show = smooth01(age / CAST_LOOK.fadeIn) * smooth01(left / CAST_LOOK.fadeOut);
  if (aura === 'tide') {
    const front = auraFront(aura, age), rim = threat ? 0.95 : 0.6;
    return (p, out) => {
      const edge = p.inset < TIDE_RIM, color = edge ? TIDE_EDGE : TIDE_POOL;
      // 圈里是几股慢慢转的暗流，加上每一跳推出去的浪；都很淡，地上的东西看得清。
      const flow = Math.max(0, Math.sin(p.turn * 5 + p.along * 1.1 - age * 2.6));
      for (let i = 0; i < 3; i += 1) out[i] = color[i]!;
      out[3] = show * (edge ? rim : 0.22 + 0.16 * flow + 0.26 * frontGlow(p.along, front));
    };
  }
  if (aura === 'gale') {
    const spin = age * 9 * CLASS_MECHANICS.gust.galeSpeedFactor;
    return (p, out) => {
      // 三道绕着脚转的风痕，中间空着。
      const t = p.along / reach, arm = Math.max(0, Math.sin(p.turn * 3 + t * 5 - spin));
      for (let i = 0; i < 3; i += 1) out[i] = WIND[i]!;
      out[3] = show * 0.62 * arm * arm * smooth01((t - 0.38) / 0.25) * smooth01((1 - t) / 0.18);
    };
  }
  return (p, out) => {
    const t = p.along / reach, wisp = 0.7 + 0.3 * Math.sin(p.turn * 4 + age * 1.3) * Math.sin(p.turn * 2 - age * 0.9);
    for (let i = 0; i < 3; i += 1) out[i] = FOG[i]!;
    out[3] = show * 0.42 * wisp * smooth01((t - 0.3) / 0.3) * smooth01((1 - t) / 0.35);
  };
}

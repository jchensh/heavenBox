/**
 * 背饰：每个职业背后一件剪影不同的小件，从俯视 36 米的镜头看得出是谁（制作人 2026-12-25：职业靠形状区分，不靠颜色）。
 * 是替身：战士模型里有这个职业的标志件（sign_…，model-hero-layer.ts）时不画；占位木偶、缺标志件的模型才用它。
 *   裁锋  斜背一把平头的宽剑：柄从右肩上方探出来，剑身斜过整个背；
 *   血契  一块只到腰的破披风，下摆参差不齐；
 *   逐风  两条长飘带，从肩胛往后拖出一米多，跑起来就飘平；
 *   雾影  立起来的高领连着兜帽，把后脑和头顶罩住。
 * 颜色全是压暗的皮革、旧钢和布，不碰队伍色和品质色。坐标以“背后的挂点”为原点（战士模型的 socket_back，离地 1.4 米、在脊柱后面 0.16 米），
 * +Y 朝上、+Z 朝脸的方向，按真人大小（1.85 米高）做；主角放大 1.4 倍由挂着的骨骼带着一起放大。
 */
import type { ClassId } from '../sim/types.ts';
import { shape } from './actor-parts.ts';
import { hex, MeshKit, mix, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { HERO } from './palette.ts';

const STEEL: Rgb = hex('#7c828a');
const STEEL_DARK: Rgb = hex('#3b3f46');
const LEATHER: Rgb = hex(HERO.wood[0]);
const WINE: Rgb = hex('#2e1013');
const WINE_EDGE: Rgb = hex('#59211f');
const LINEN: Rgb = hex('#b9ae95');
const LINEN_DARK: Rgb = hex('#6f6a5c');
const SLATE: Rgb = hex('#39424b');
const SLATE_DARK: Rgb = hex('#1b2026');

/** 一片布：rows × cols 个点（从上到下、从左到右），正反两面都看得见。 */
function cloth(kit: MeshKit, rows: number, cols: number, at: (u: number, v: number) => Vec3, tone: (u: number, v: number) => Rgb): void {
  const point = (r: number, c: number): Vec3 => at(c / (cols - 1), r / (rows - 1));
  for (let r = 0; r + 1 < rows; r += 1) {
    for (let c = 0; c + 1 < cols; c += 1) {
      const color = tone((c + 0.5) / (cols - 1), (r + 0.5) / (rows - 1));
      for (const face of [-1, 1] as const) {
        const [a, b, d, e] = [point(r, c), point(r, c + 1), point(r + 1, c + 1), point(r + 1, c)];
        // 里面那一层暗一些，看得出布的厚薄。
        const shown = face < 0 ? color : shade(color, 0.6);
        kit.quad(a, b, d, e, shown, [0, face * 0.2, face]);
      }
    }
  }
}

/** 裁锋：平头宽剑。先竖着做好（柄在上），再斜过来贴到背上。 */
function sword(): MeshKit {
  const kit = new MeshKit();
  const upright = shape((k) => {
    // 剑身：上窄下宽，平头；一侧开一道缺口。
    k.box(0, -0.66, 0, 0.36, 1.06, 0.045, STEEL, 0.78);
    k.box(0, -0.62, 0, 0.08, 0.9, 0.06, STEEL_DARK);
    k.box(0.16, -1, 0, 0.1, 0.13, 0.07, STEEL_DARK);
    // 护手是一根短横条，柄缠皮，末端一个方环。
    k.box(0, -0.1, 0, 0.42, 0.07, 0.09, STEEL_DARK);
    k.box(0, 0.12, 0, 0.055, 0.38, 0.055, LEATHER);
    k.box(0, 0.35, 0, 0.13, 0.09, 0.07, STEEL);
    // 背带。
    k.box(0, -0.4, 0.05, 0.38, 0.09, 0.05, LEATHER);
  }, { rz: 0.72 });
  kit.append(upright, { x: -0.16, y: 0.3, z: -0.13 });
  return kit;
}

/** 下摆每一处垂到多低（占全长的比例）：撕破的边，不对称。 */
const TORN = [0.62, 0.95, 0.55, 0.84, 0.7, 1, 0.5, 0.88, 0.66] as const;
function cape(): MeshKit {
  const kit = new MeshKit();
  cloth(
    kit, 5, TORN.length,
    (u, v) => {
      const long = 0.86 * v * TORN[Math.round(u * (TORN.length - 1))]!, wide = 0.31 + 0.2 * v;
      return [(u - 0.5) * 2 * wide, 0.1 - long, -0.08 - 0.34 * v * v - 0.05 * Math.cos((u - 0.5) * Math.PI * 4) * v + 0.1 * Math.abs(u - 0.5)];
    },
    (_u, v) => (v > 0.75 ? WINE_EDGE : mix(WINE, WINE_EDGE, v * 0.3)),
  );
  // 肩上一道卷起来的领边。
  kit.append(shape((k) => k.lathe(0, 0, 0, [[0, -0.33], [0.055, -0.28], [0.065, 0], [0.055, 0.28], [0, 0.33]], WINE, WINE_EDGE, 6), { rz: Math.PI / 2 }), { x: 0, y: 0.1, z: -0.06 });
  return kit;
}

function ribbons(): MeshKit {
  const kit = new MeshKit();
  for (const side of [-1, 1] as const) {
    cloth(
      kit, 9, 2,
      (u, v) => {
        // 往后拖、往两边分开，带两道波浪；越往后越窄，末端剪成斜角。
        const wide = 0.15 * (1 - 0.35 * v), tail = u > 0.5 ? 1 : 0.9;
        return [side * (0.13 + 0.42 * v) + (u - 0.5) * wide, 0.06 - 0.62 * v * tail + 0.07 * Math.sin(v * 9), -0.09 - 1.25 * v * tail];
      },
      (_u, v) => mix(LINEN, LINEN_DARK, v),
    );
  }
  kit.box(0, 0.05, -0.08, 0.34, 0.07, 0.06, LEATHER);
  return kit;
}

function hood(): MeshKit {
  const kit = new MeshKit();
  // 立领：绕着脖子大半圈，前面敞着，两个领角比后面高。
  cloth(
    kit, 3, 11,
    (u, v) => {
      const a = (u - 0.5) * 4.3, r = 0.19 + 0.1 * v;
      return [Math.sin(a) * r * 1.2, -0.02 + (0.2 + 0.16 * Math.abs(u - 0.5) * 2) * v, 0.13 - Math.cos(a) * r];
    },
    (_u, v) => mix(SLATE_DARK, SLATE, v),
  );
  // 兜帽：像折叠的篷子，一条条从左耳绕到右耳，从后颈一直翻到额头；头顶靠后的地方往后拖出一个尖。
  cloth(
    kit, 8, 9,
    (u, v) => {
      const lift = -0.5 + v * 2.45, over = Math.sin(u * Math.PI), peak = 0.17 * Math.exp(-(((v - 0.42) / 0.2) ** 2)) * over ** 4;
      const r = (0.27 + peak) * over;
      return [Math.cos(u * Math.PI) * 0.235, 0.3 + Math.sin(lift) * r * 1.02, 0.15 - Math.cos(lift) * r];
    },
    (_u, v) => mix(SLATE_DARK, SLATE, 0.3 + 0.7 * v),
  );
  return kit;
}

const BUILD: Readonly<Record<ClassId, () => MeshKit>> = { cleaver: sword, bloodpact: cape, gale: ribbons, mist: hood };
/** 某个职业的背饰网格。 */
export const backKit = (id: ClassId): MeshKit => BUILD[id]();

/** 布做的那两件会往后飘：站着垂多少、全速跑时抬多少（弧度，绕着肩膀往后）。别的两件是硬的，不动。 */
const SWAY: Readonly<Partial<Record<ClassId, readonly [number, number]>>> = { bloodpact: [0.05, 0.75], gale: [-0.35, 0.42] };
/** 跑得多快、第几秒 → 背饰往后抬多少（弧度）。 */
export function backSway(id: ClassId, moveSpeed: number, now: number): number {
  const sway = SWAY[id];
  if (sway === undefined) return 0;
  const run = Math.min(1, moveSpeed / 7);
  return sway[0] + (sway[1] - sway[0]) * run + 0.07 * Math.sin(now * (3 + 6 * run));
}

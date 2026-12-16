/**
 * 首领（第 6 档，BOSS_TIER）：烬冠古龙「埃兹戈拉」（中心龙眠王座的首领）。原创设计，见 docs/art-direction.md 第 6 节。
 * 四足趴踞的巨龙：体长约 9 米（含尾）、头高约 3.2 米。暗牛血红的鳞（背脊烧成炭黑、肚皮是旧骨色），长颈往前上方探出，
 * 头上一对后掠的骨角和一排眉刺；两扇半张的翼从肩后往两侧和身后展开（从高处看是身体两边两大片带翼骨的暗色翼膜，一眼是龙）；
 * 粗尾在身后甩出一个弯，尾尖一片骨色的尾刃；从后颈到尾巴一排背刺。
 * 第 5 轮返修：颜色从整块番茄红压成暗牛血红 + 炭黑背 + 旧骨色；脖子、腿、尾巴从“一串圆球”改成光滑的锥形管（actor-parts.ts 的 chain）。
 * 喉咙、眼睛、翼根和胸口的鳞缝透出橙色的火光（单独一个不受光的发光实体，跟着身体一起动、明暗呼吸）。
 * 身体是 1 个部件（1 个网格实体）+ 发光 1 个。没有描边。脚印的主体落在规则的碰撞圆（半径 2.2 米）里，尾和翼伸在外面。
 *
 * 首领会换代（每次被打死，下一次缩圈缩完来一只更强的）：buildBoss(heat) 的 heat = 0～1 是“烧得多旺”——
 * 鳞从暗牛血红往烧红的铁色靠、背脊的炭黑里透出暗红，鳞缝的火光更亮更宽，背上多出一排火点。
 * 只改顶点色和发光部件的大小，轮廓和三角形数基本不变（多出的火点在发光部件里）；不新建材质。第几代用哪个 heat 见 monster-view.ts。
 */
import { chain, leaf, part, shape, tones, type ActorModel } from './actor-parts.ts';
import { hex, mix, shade, type MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';
import { INK, MONSTERS } from './palette.ts';

/** 第 5 轮起不描边（保留导出：厚度 0）。 */
export const BOSS_OUTLINE = 0;
export const BOSS_TRIANGLE_CAP = 9000;
/** 火光的亮度倍数（画面是 HDR 的，超过泛光阈值才有光晕）。 */
const EMBER_GLOW = 3.2;

/** 一根往某个方向斜着戳出去的尖刺（四棱锥）：rx 负 = 往后仰，rz = 往两边撇。 */
function spike(k: MeshKit, at: Vec3, radius: number, height: number, rx: number, rz: number, color: Rgb, tip: Rgb): void {
  k.append(shape((b) => b.prism(0, 0, 0, radius, 0, height, 4, color, tip), { rx, rz }), { x: at[0], y: at[1], z: at[2] });
}

/** heat = 1 时鳞色往它靠多少（烧红的铁色，sRGB）。 */
const HOT_SCALE = '#c2401a';

export function buildBoss(heat = 0): ActorModel {
  const h = Math.min(1, Math.max(0, heat));
  const look = MONSTERS[MONSTERS.length - 1]!;
  const hot = hex(HOT_SCALE);
  const [coldDark, coldMain, coldLight] = tones(look.body);
  // 越往后的代越“烧红”：暗部只染一点（还要留住体积感），主色和亮部染得多。
  const dark = mix(coldDark, hot, h * 0.3);
  const main = mix(coldMain, hot, h * 0.55);
  const light = mix(coldLight, shade(hot, 1.25), h * 0.6);
  const belly = hex(look.belly);
  const horn = hex(look.accent);
  const hornDark = shade(horn, 0.55);
  const ink = hex(INK);
  const ember = shade(hex(look.glow), EMBER_GLOW * (1 + h * 0.9));
  // 鳞缝随热度变宽。
  const wide = 1 + h * 0.7;
  const membrane = mix(shade(dark, 0.75), hex(look.glow), 0.06 + h * 0.16);
  // 背脊的炭黑：躯干、脖子、尾巴朝上的一面往它靠（从高处看到的主要是背）。
  const back = mix(dark, ink, 0.45 - h * 0.25);
  const flank = mix(main, dark, 0.35);
  // 脖子和尾巴的走向（都从身体里伸出来）。
  const neck: Vec3[] = [[0, 1.75, 1.45], [0, 2.35, 2.35], [0, 2.75, 3.0]];
  const tail: Vec3[] = [[0, 1.25, -1.9], [0.35, 0.85, -3.1], [1.15, 0.55, -4.1], [2.15, 0.42, -4.6]];
  return {
    rig: 'brute',
    height: 4.4,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        // 躯干：前胸高、后腰低的两团，下面露出骨金色的腹甲。
        k.ball(0, 1.55, 0.55, 1.12, 1.0, 1.35, main, back, 12, 7);
        k.ball(0, 1.35, -0.85, 1.0, 0.88, 1.45, main, back, 12, 7);
        k.ball(0, 0.95, 0.1, 0.8, 0.55, 1.9, shade(belly, 0.7), belly, 10, 5, 1.4);
        // 四条蜷着的腿：大腿是一团鼓出来的肌肉，小腿往前下方折，爪子朝前，各三根金爪。
        for (const side of [-1, 1]) {
          for (const [z, big] of [[1.15, 0.9], [-1.35, 1.1]] as const) {
            k.ball(side * 1.12, 1.05, z, 0.5 * big, 0.72 * big, 0.68 * big, flank, back, 8, 5);
            chain(k, [[side * 1.3, 1.0, z + 0.05], [side * 1.5, 0.6, z + 0.3], [side * 1.57, 0.24, z + 0.62]], 0.36 * big, 0.2 * big, 8, dark, flank, 8);
            k.ball(side * 1.58, 0.16, z + 0.82, 0.3 * big, 0.17, 0.42 * big, shade(dark, 0.8), main, 8, 4, 1.4);
            for (const toe of [-1, 0, 1]) spike(k, [side * 1.58 + toe * 0.17 * big, 0.1, z + 1.12 * big], 0.07, 0.34, 1.25, 0, hornDark, horn);
          }
        }
        // 长颈：由粗到细的一串，腹侧一条骨金色。
        chain(k, neck, 0.74, 0.38, 12, flank, back, 10);
        chain(k, [[0, 1.4, 1.6], [0, 2.02, 2.5], [0, 2.45, 3.05]], 0.5, 0.26, 10, shade(belly, 0.7), belly, 8);
        // 头：扁长的头骨 + 往前收窄的吻 + 下颌；两个鼻孔，眉骨上一排短刺。
        k.ball(0, 2.92, 3.3, 0.44, 0.36, 0.56, main, mix(light, back, 0.4), 10, 6, 1.3);
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.36, 0], [0.3, 0.42], [0.22, 0.86], [0.12, 1.08], [0, 1.14]], main, light, 10, 'z'), { sy: 0.66, rx: 0.12 }), { x: 0, y: 2.9, z: 3.55 });
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.3, 0], [0.24, 0.45], [0.14, 0.88], [0, 0.98]], shade(belly, 0.65), belly, 8, 'z'), { sy: 0.4, rx: 0.22 }), { x: 0, y: 2.62, z: 3.45 });
        for (const side of [-1, 1]) {
          k.ball(side * 0.09, 2.86, 4.58, 0.04, 0.03, 0.05, ink, ink, 5, 3);
          // 一对后掠的长角 + 一对小角。
          k.append(shape((b) => b.lathe(0, 0, 0, [[0.15, 0], [0.11, 0.5], [0.05, 1.05], [0, 1.3]], hornDark, horn, 6), { rx: -1.08, rz: -side * 0.32 }), { x: side * 0.27, y: 3.12, z: 3.05 });
          spike(k, [side * 0.4, 2.98, 3.3], 0.07, 0.5, -1.2, -side * 0.75, hornDark, horn);
          for (let i = 0; i < 3; i += 1) spike(k, [side * (0.3 - i * 0.03), 3.12 - i * 0.03, 3.5 + i * 0.22], 0.05, 0.2 - i * 0.03, -0.5, -side * 0.3, hornDark, horn);
          // 露在外面的上排牙。
          for (let i = 0; i < 3; i += 1) k.prism(side * (0.24 - i * 0.05), 2.66 - i * 0.03, 3.86 + i * 0.25, 0.03, 0, -0.14, 3, hex('#f2e6c9'));
        }
        // 背刺：从后颈沿脊背排到尾根，中段最高。
        const spine: readonly (readonly [number, number, number])[] = [
          [2.98, 2.55, 0.34], [2.72, 2.1, 0.42], [2.5, 1.55, 0.5], [2.52, 0.9, 0.58], [2.5, 0.25, 0.62], [2.3, -0.45, 0.6], [2.15, -1.1, 0.52], [1.95, -1.7, 0.44], [1.7, -2.25, 0.36],
        ];
        for (const [y, z, h] of spine) spike(k, [0, y, z], 0.13, h, -0.55, 0, hornDark, horn);
        // 粗尾：甩向右后方的一道弯，尾尖一片金色的尾刃。
        chain(k, tail, 0.8, 0.12, 18, flank, back, 8);
        for (const [x, y, z, h] of [[0.25, 1.42, -2.9, 0.34], [0.85, 1.05, -3.75, 0.28], [1.6, 0.8, -4.35, 0.22]] as const) spike(k, [x, y, z], 0.1, h, -0.4, 0, hornDark, horn);
        leaf(k, [2.1, 0.42, -4.6], [2.75, 0.75, -4.55], [2.85, 0.3, -5.05], horn);
        leaf(k, [2.1, 0.42, -4.6], [2.85, 0.3, -5.05], [2.45, 0.12, -4.95], hornDark);
        // 收拢的双翼：肩后一根往后上方斜的翼臂，翼腕处三根翼骨往后扫到尾根，骨间是暗红的翼膜。
        for (const side of [-1, 1]) {
          // 半张的翼：翼臂从肩后往外上方伸到翼腕，四根翼骨像扇骨一样往外、往后撒开；骨间的翼膜后缘是内凹的弧（蝙蝠翼的扇贝边）。
          const shoulder: Vec3 = [side * 0.75, 2.2, 0.75];
          const wrist: Vec3 = [side * 2.05, 3.0, 0.35];
          const tips: readonly Vec3[] = [[side * 3.3, 2.2, 0.9], [side * 3.4, 1.75, -1.0], [side * 2.7, 1.55, -2.7], [side * 1.35, 1.6, -3.6]];
          const root: Vec3 = [side * 0.55, 2.0, -1.5];
          chain(k, [shoulder, [side * 1.4, 2.85, 0.75], wrist], 0.27, 0.16, 6, dark, flank, 6);
          spike(k, wrist, 0.1, 0.55, 0.5, -side * 0.6, hornDark, horn);
          for (const tip of tips) chain(k, [wrist, tip], 0.12, 0.04, 5, dark, flank, 5);
          const rim = [...tips, root];
          for (let i = 0; i + 1 < rim.length; i += 1) {
            const a = rim[i]!, b = rim[i + 1]!;
            // 两根翼骨之间：后缘的中点往翼腕缩 22%，切成两片，边缘就是内凹的。
            const m: Vec3 = [(a[0] + b[0]) / 2 * 0.78 + wrist[0] * 0.22, (a[1] + b[1]) / 2 * 0.78 + wrist[1] * 0.22 - 0.12, (a[2] + b[2]) / 2 * 0.78 + wrist[2] * 0.22];
            leaf(k, wrist, a, m, shade(membrane, 1 - i * 0.07));
            leaf(k, wrist, m, b, shade(membrane, 0.9 - i * 0.07));
          }
          leaf(k, wrist, root, shoulder, shade(membrane, 0.62));
        }
      }),
      // 火光（部件名是旧的）：眼睛、喉咙的鳞缝、胸口和翼根透出来的橙光。只是鳞缝里的一点光，不是一排灯。
      part('halo', 'body', [0, 0, 0], 'glow', (k) => {
        for (const side of [-1, 1]) {
          k.ball(side * 0.37, 3.02, 3.62, 0.05 * wide, 0.045 * wide, 0.09 * wide, ember, ember, 5, 3);
          k.ball(side * 0.78, 2.28, 0.72, 0.16 * wide, 0.12 * wide, 0.2 * wide, shade(ember, 0.6), shade(ember, 0.6), 6, 3);
        }
        // 喉咙到胸口：一排越来越大的发光鳞缝。
        const slits: readonly (readonly [number, number, number])[] = [[1.02, 1.92, 0.19], [1.28, 2.22, 0.17], [1.5, 2.5, 0.15], [1.7, 2.76, 0.13], [1.93, 3.0, 0.11]];
        for (const [y, z, r] of slits) k.ball(0, y, z, r * 1.5 * wide, r * 0.45 * wide, r * wide, shade(ember, 0.8), ember, 6, 3);
        // 背上鳞缝里的几点火光（从高处看得到）。
        for (const side of [-1, 1]) {
          for (const [x, y, z] of [[0.3, 2.5, 0.2], [0.32, 2.46, 0.92], [0.3, 2.17, -0.9], [0.26, 2.05, -1.5]] as const) k.ball(side * x, y, z, 0.035 * wide, 0.03, 0.13 * wide, shade(ember, 0.35), shade(ember, 0.5), 5, 3);
        }
        // 第 2 代起：沿脊背两侧再多一排火点（热度越高越多、越亮），从高处一眼看得出“这只烧得更旺”。
        const extra = Math.round(h * 8);
        // 火点贴在背上：按躯干那两团椭球算出背面的高度。
        const backY = (x: number, z: number): number => {
          let y = 0;
          for (const [cy, cz, rx, ry, rz] of [[1.55, 0.55, 1.12, 1.0, 1.35], [1.35, -0.85, 1.0, 0.88, 1.45]] as const) {
            y = Math.max(y, cy + ry * Math.sqrt(Math.max(0, 1 - (x / rx) ** 2 - ((z - cz) / rz) ** 2)));
          }
          return y;
        };
        for (let i = 0; i < extra; i += 1) {
          const z = 1.3 - i * 0.42;
          const x = 0.55 + (i % 2) * 0.16;
          for (const side of [-1, 1]) k.ball(side * x, backY(x, z), z, 0.06 * wide, 0.035, 0.16 * wide, shade(ember, 0.55), shade(ember, 0.8), 5, 3);
        }
        // 嘴缝里的一线火光。
        k.ball(0, 2.74, 4.0, 0.2, 0.025 * wide, 0.42, ember, ember, 6, 3);
      }),
    ],
  };
}

/**
 * 二档怪：荒牙狼（中环荒风原野）。原创设计，见 docs/art-direction.md 第 6 节。
 * 写实比例的巨狼：体长约 1.9 米、肩高约 1 米。长吻、竖耳、粗颈上一圈炸开的鬃毛、深胸细腰、低垂的尾；
 * 冷灰蓝的背、浅色的腹和吻，霜色的眼，两颗露在外面的长牙。在金色的原野上是冷色的剪影。
 * 整只是 1 个部件（1 个网格实体），哑光的 actor 材质，没有描边。
 */
import { chain, part, shape, tones, type ActorModel } from './actor-parts.ts';
import { hex, mix, shade } from './mesh-kit.ts';
import { CREAM, INK, MONSTERS } from './palette.ts';

/** 第 5 轮起不描边（保留导出：厚度 0）。 */
export const WOLF_OUTLINE = 0;
export const WOLF_TRIANGLE_CAP = 1800;

export function buildWolf(): ActorModel {
  const look = MONSTERS[1];
  const [dark, main, light] = tones(look.body);
  const belly = mix(hex(look.belly), main, 0.35);
  const eye = shade(hex(look.accent), 1.5);
  const ink = hex(INK);
  const fang = hex(CREAM);
  return {
    rig: 'quadruped',
    height: 1.9,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        // 四条腿：大腿粗、小腿细，爪子略往前。
        for (const side of [-1, 1]) {
          for (const [z, r, top] of [[0.42, 0.075, 0.74], [-0.5, 0.085, 0.7]] as const) {
            k.lathe(side * 0.17, 0, z, [[0.045, 0.03], [0.04, 0.2], [0.05, 0.36], [r, 0.52], [r * 1.25, top], [0, top + 0.1]], dark, main, 6);
            k.ball(side * 0.17, 0.045, z + 0.05, 0.06, 0.045, 0.09, shade(dark, 0.8), dark, 6, 3);
          }
        }
        // 躯干：深胸、细腰、窄胯（三团咬在一起），腹部一条浅色。
        k.ball(0, 0.8, 0.34, 0.27, 0.3, 0.42, dark, light, 10, 6);
        k.ball(0, 0.8, -0.14, 0.21, 0.23, 0.42, dark, light, 8, 5);
        k.ball(0, 0.78, -0.52, 0.23, 0.25, 0.3, dark, light, 8, 5);
        k.ball(0, 0.62, 0.2, 0.17, 0.12, 0.5, belly, belly, 8, 4);
        // 脖子和头：脖子往前上方伸，头略低。
        chain(k, [[0, 0.9, 0.6], [0, 1.0, 0.86]], 0.23, 0.17, 3, main, light, 8);
        k.ball(0, 1.0, 0.98, 0.15, 0.14, 0.18, main, light, 8, 5, 1.2);
        // 长吻（上亮下浅）和黑鼻头。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.105, 0], [0.085, 0.16], [0.06, 0.32], [0, 0.38]], mix(main, belly, 0.4), belly, 8, 'z'), { sy: 0.8 }), { x: 0, y: 0.95, z: 1.08 });
        k.ball(0, 0.97, 1.45, 0.03, 0.026, 0.026, ink, ink, 5, 3);
        // 竖耳。
        for (const side of [-1, 1]) {
          k.append(shape((b) => b.prism(0, 0, 0, 0.06, 0, 0.19, 4, main, light), { rz: -side * 0.3, rx: -0.2, sz: 0.6 }), { x: side * 0.095, y: 1.1, z: 0.9 });
        }
        // 鬃毛：颈背上几簇往后上方炸开的尖毛，再沿脊背排到肩后。
        const hackles: readonly (readonly [number, number, number, number, number])[] = [
          [0, 1.14, 0.78, 0.22, 0.75], [-0.11, 1.1, 0.7, 0.2, 0.8], [0.11, 1.1, 0.7, 0.2, 0.8], [0, 1.08, 0.56, 0.24, 0.95],
          [-0.13, 1.03, 0.5, 0.2, 1.0], [0.13, 1.03, 0.5, 0.2, 1.0], [0, 1.03, 0.34, 0.2, 1.1], [0, 0.99, 0.14, 0.15, 1.2],
        ];
        for (const [x, y, z, h, lean] of hackles) {
          k.append(shape((b) => b.prism(0, 0, 0, 0.075, 0, h, 4, main, light), { rx: -lean, rz: -x * 2.2 }), { x, y, z });
        }
        // 尾巴：从胯后低垂下去，尾尖略浅。
        chain(k, [[0, 0.82, -0.76], [0, 0.6, -1.0], [0, 0.4, -1.12]], 0.1, 0.045, 6, dark, light, 6);
        // 霜色的眼睛和两颗长牙。
        for (const side of [-1, 1]) {
          k.ball(side * 0.08, 1.05, 1.11, 0.026, 0.02, 0.02, eye, eye, 5, 3);
          k.prism(side * 0.05, 0.84, 1.33, 0.018, 0, 0.09, 3, fang);
        }
      }),
    ],
  };
}

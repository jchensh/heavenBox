/**
 * 三档怪：灰疤兽人（内环残垣废堡）。原创设计，见 docs/art-direction.md 第 6 节。文件名是旧的。
 * 驼背的巨汉，高约 2.6 米、肩宽约 1.3 米：灰橄榄色的皮肤（第 5 轮返修：不再是亮绿），粗腿、长臂（光滑的锥形管，不是一串圆球）、往前探的小头和一对朝上的短獠牙；
 * 左肩一块很大的带刺铁肩甲，腰上一圈皮甲和皮裙，脸上一道红色战纹；双手拖着一根包铁的钉棒，棒头搭在身前的地上。
 * 从高处看是“灰橄榄的宽肩 + 一边一大块铁 + 身前一根长棒”。整只是 1 个部件（1 个网格实体），哑光的 actor 材质，没有描边。
 */
import { chain, part, shape, tones, type ActorModel } from './actor-parts.ts';
import { hex, mix, shade } from './mesh-kit.ts';
import { CREAM, HERO, INK, MONSTERS, PROPS } from './palette.ts';

/** 第 5 轮起不描边（保留导出：厚度 0）。 */
export const GOLEM_OUTLINE = 0;
export const GOLEM_TRIANGLE_CAP = 2800;

export function buildGolem(): ActorModel {
  const look = MONSTERS[2];
  const [dark, main, light] = tones(look.body);
  const leather = hex(look.belly);
  const paint = hex(look.accent);
  // 眼睛只是眉骨阴影里的一点暗火色（不发光、不画眼白，免得像卡通脸）。
  const eye = shade(hex(look.glow), 0.7);
  const [ironDark, iron, ironLight] = tones(PROPS.rock);
  const [woodDark, wood] = tones(HERO.wood);
  const tusk = shade(hex(CREAM), 0.6);
  const ink = hex(INK);
  return {
    rig: 'brute',
    height: 3.2,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        for (const side of [-1, 1]) {
          // 粗腿（皮裤）和大脚。
          k.lathe(side * 0.33, 0, -0.05, [[0.17, 0.05], [0.15, 0.3], [0.19, 0.55], [0.25, 0.9], [0.2, 1.12], [0, 1.2]], shade(leather, 0.7), leather, 8);
          k.ball(side * 0.33, 0.09, 0.06, 0.18, 0.09, 0.27, shade(leather, 0.55), shade(leather, 0.8), 8, 4, 1.4);
        }
        // 皮裙：腰下一圈往外张的下摆。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.58, 0.62], [0.56, 0.72], [0.5, 1.08], [0.46, 1.16]], shade(leather, 0.6), leather, 10), { sz: 0.8 }));
        // 躯干：前倾驼背，肚子大、胸更宽。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.4, 0], [0.5, 0.15], [0.52, 0.45], [0.62, 0.85], [0.6, 1.1], [0.38, 1.3], [0, 1.38]], dark, main, 10), { sz: 0.8, rx: 0.3 }), { x: 0, y: 1.05, z: -0.08 });
        // 斜挎的皮带和铁环腰带。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.49, 0], [0.53, 0.04], [0.53, 0.16], [0.49, 0.2]], ironDark, iron, 10), { sz: 0.82 }), { x: 0, y: 1.08, z: -0.04 });
        // 驼起的后背和肩（两团），头从两肩之间往前探。
        k.ball(0, 2.2, 0.16, 0.66, 0.36, 0.44, main, light, 10, 5, 1.3);
        k.ball(0, 2.42, 0.5, 0.22, 0.2, 0.22, main, light, 8, 4);
        k.ball(0, 2.45, 0.68, 0.23, 0.25, 0.25, main, light, 8, 5, 1.3);
        // 下颌更宽 + 两颗朝上的獠牙；眉骨压着一对烙铁色的小眼；从左额到右颊一道红战纹；头顶一撮黑发髻。
        k.ball(0, 2.3, 0.76, 0.21, 0.12, 0.2, dark, main, 8, 4, 1.5);
        for (const side of [-1, 1]) {
          k.prism(side * 0.12, 2.33, 0.92, 0.028, 0, 0.11, 4, tusk);
          k.ball(side * 0.09, 2.5, 0.9, 0.022, 0.014, 0.015, eye, eye, 5, 3);
        }
        k.append(shape((b) => b.ball(0, 0, 0, 0.22, 0.045, 0.06, dark, dark, 6, 3, 2)), { x: 0, y: 2.55, z: 0.86 });
        k.append(shape((b) => b.ball(0, 0, 0, 0.035, 0.2, 0.03, paint, paint, 5, 3), { rz: 0.55 }), { x: 0.02, y: 2.47, z: 0.925 });
        k.ball(0, 2.72, 0.56, 0.09, 0.1, 0.1, ink, shade(ink, 2), 6, 4);
        // 左肩的大铁肩甲：两层叠片 + 三根尖刺。
        k.ball(-0.72, 2.34, 0.14, 0.42, 0.3, 0.44, ironDark, ironLight, 10, 5, 1.4);
        k.ball(-0.9, 2.12, 0.14, 0.3, 0.2, 0.38, ironDark, iron, 8, 4, 1.4);
        for (const [x, z] of [[-0.74, 0.14], [-0.95, 0.3], [-0.9, -0.08]] as const) {
          k.append(shape((b) => b.prism(0, 0, 0, 0.07, 0, 0.34, 4, iron, ironLight), { rz: 0.45 }), { x, y: 2.56, z });
        }
        // 右肩只有一块皮垫。
        k.ball(0.72, 2.3, 0.14, 0.3, 0.2, 0.32, shade(leather, 0.8), leather, 8, 4, 1.3);
        // 手臂：从肩垂到身前，双手握在棒柄上。
        chain(k, [[-0.78, 2.1, 0.2], [-0.72, 1.45, 0.42], [-0.3, 1.05, 0.72]], 0.23, 0.15, 10, dark, main, 8);
        chain(k, [[0.78, 2.1, 0.2], [0.74, 1.45, 0.4], [0.32, 1.12, 0.66]], 0.23, 0.15, 10, dark, main, 8);
        // 前臂的皮护腕。
        chain(k, [[-0.6, 1.33, 0.5], [-0.38, 1.12, 0.67]], 0.2, 0.19, 4, shade(leather, 0.7), leather, 8);
        chain(k, [[0.62, 1.36, 0.47], [0.4, 1.18, 0.62]], 0.2, 0.19, 4, shade(leather, 0.7), leather, 8);
        k.ball(-0.26, 1.02, 0.76, 0.17, 0.16, 0.17, mix(dark, main, 0.5), light, 8, 4, 1.4);
        k.ball(0.28, 1.1, 0.7, 0.17, 0.16, 0.17, mix(dark, main, 0.5), light, 8, 4, 1.4);
        // 钉棒：木柄从双手斜着伸向身前的地面，棒头包铁、带一圈钉。
        const club = shape((b) => {
          b.lathe(0, 0, 0, [[0, -0.5], [0.06, -0.46], [0.065, 0.5], [0.1, 0.9], [0.2, 1.25], [0.23, 1.7], [0.16, 1.86], [0, 1.9]], woodDark, wood, 8, 'z');
          b.lathe(0, 0, 0, [[0.22, 1.2], [0.25, 1.28], [0.25, 1.42], [0.22, 1.5]], ironDark, ironLight, 8, 'z');
          for (let i = 0; i < 6; i += 1) {
            const a = (i / 6) * Math.PI * 2;
            b.append(shape((s) => s.prism(0, 0, 0, 0.05, 0, 0.17, 4, iron, ironLight), { rz: -a }), { x: Math.sin(a) * 0.2, y: Math.cos(a) * 0.2, z: 1.62 });
          }
        }, { rx: 0.48 });
        k.append(club, { x: 0.02, y: 1.08, z: 0.74, yaw: -0.12 });
      }),
    ],
  };
}

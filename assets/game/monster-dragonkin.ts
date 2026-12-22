/**
 * 四档怪：烬鳞龙裔（王座外围的第一圈守卫）。这是用现成的小工具拼的占位造型：2026-12-22 起平时画的是美术模型（assets/models/monsters/ember_dragonkin.glb），模型加载不出来、或者同屏的龙裔多过模型上限时才轮到它。
 * 直立的龙人矛卫，比灰疤兽人高一点（头顶约 3.1 米，矛尖约 3.3 米）、站得直、腰细：橙红的鳞（全场唯一的橙红色，一眼和灰橄榄的兽人、黑钢的禁卫分开），
 * 沙色的腹甲，反关节的后腿，身后拖一条粗尾，长吻的龙头上一对后掠的角，从头顶到尾巴一排烧亮的背鳍；
 * 右手竖着一杆长矛（一根高过头顶的竖线），左臂挂一面小圆盾。
 * 从高处看是“橙红的窄身子 + 身后一条尾巴 + 一根竖着的长矛”——兽人是“灰绿的宽肩 + 身前一根横着的钉棒”，轮廓和颜色都不一样。
 * 整只是 1 个部件（1 个网格实体），哑光的 actor 材质，没有描边、没有发光部件（眼睛和背鳍只是亮色，不占发光实体）。
 * 脚印的主体落在规则的碰撞圆（半径 1.2 米）里，尾巴伸在外面。
 */
import { chain, part, shape, tones, type ActorModel } from './actor-parts.ts';
import { hex, mix, shade } from './mesh-kit.ts';
import { CREAM, HERO, MONSTERS, PROPS } from './palette.ts';

export const DRAGONKIN_TRIANGLE_CAP = 2400;

export function buildDragonkin(): ActorModel {
  const look = MONSTERS[3];
  const [dark, main, light] = tones(look.body);
  const belly = hex(look.belly);
  const leather = hex(look.accent);
  // 背鳍和眼睛：烧亮的橙黄（受光材质上的亮色，不是发光体）。
  const fin = shade(hex(look.glow), 1.15);
  const horn = shade(hex(CREAM), 0.75);
  const hornDark = shade(horn, 0.5);
  const [ironDark, iron, ironLight] = tones(PROPS.rock);
  const [woodDark, wood] = tones(HERO.wood);
  const [bronzeDark, bronze] = tones(PROPS.gold);
  return {
    rig: 'brute',
    height: 3.7,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        for (const side of [-1, 1]) {
          // 反关节的后腿：大腿往前、小腿往后折、脚掌再往前，三根爪。
          chain(k, [[side * 0.36, 1.3, -0.05], [side * 0.42, 0.8, 0.3], [side * 0.4, 0.38, -0.1], [side * 0.4, 0.1, 0.14]], 0.27, 0.11, 10, dark, main, 8);
          k.ball(side * 0.4, 0.08, 0.3, 0.16, 0.08, 0.28, shade(dark, 0.8), main, 8, 4, 1.4);
          for (const toe of [-1, 0, 1]) k.append(shape((b) => b.prism(0, 0, 0, 0.035, 0, 0.16, 4, hornDark, horn), { rx: 1.3 }), { x: side * 0.4 + toe * 0.09, y: 0.06, z: 0.52 });
        }
        // 皮裙（腰下一圈深色的皮片）。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.5, 0.95], [0.48, 1.05], [0.42, 1.36], [0.38, 1.42]], shade(leather, 0.7), leather, 10), { sz: 0.82 }));
        // 躯干：站得直，腰细、胸宽，略往前探。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.34, 0], [0.4, 0.2], [0.38, 0.5], [0.5, 0.9], [0.52, 1.12], [0.34, 1.32], [0, 1.4]], dark, main, 10), { sz: 0.78, rx: 0.12 }), { x: 0, y: 1.18, z: -0.02 });
        // 沙色的腹甲（从小腹到胸口三片）。
        for (const [y, z, r] of [[1.5, 0.27, 0.24], [1.85, 0.33, 0.28], [2.2, 0.36, 0.3]] as const) k.ball(0, y, z, r, 0.2, 0.12, shade(belly, 0.65), belly, 8, 4, 1.4);
        // 两肩各一片叠起来的大鳞。
        for (const side of [-1, 1]) k.ball(side * 0.56, 2.42, 0.04, 0.26, 0.17, 0.28, main, light, 8, 4, 1.3);
        // 脖子往前上方探，扁长的龙头、长吻、下颌。
        chain(k, [[0, 2.42, 0.12], [0, 2.7, 0.32], [0, 2.84, 0.52]], 0.25, 0.18, 5, dark, main, 8);
        k.ball(0, 2.88, 0.62, 0.2, 0.17, 0.25, main, light, 8, 5, 1.2);
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.17, 0], [0.13, 0.22], [0.08, 0.42], [0, 0.5]], main, light, 8, 'z'), { sy: 0.7 }), { x: 0, y: 2.86, z: 0.76 });
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.14, 0], [0.1, 0.2], [0, 0.42]], shade(belly, 0.6), belly, 6, 'z'), { sy: 0.45 }), { x: 0, y: 2.74, z: 0.74 });
        for (const side of [-1, 1]) {
          // 一对后掠的角、烧亮的小眼。
          k.append(shape((b) => b.lathe(0, 0, 0, [[0.07, 0], [0.05, 0.25], [0, 0.5]], hornDark, horn, 5), { rx: -1.05, rz: -side * 0.35 }), { x: side * 0.13, y: 2.98, z: 0.5 });
          k.ball(side * 0.13, 2.93, 0.82, 0.03, 0.022, 0.03, fin, fin, 5, 3);
        }
        // 背鳍：从后脑沿脊背到尾根一排烧亮的三角鳍，中段最高。
        const fins: readonly (readonly [number, number, number])[] = [[2.98, 0.4, 0.2], [2.72, 0.12, 0.26], [2.5, -0.16, 0.32], [2.15, -0.3, 0.34], [1.8, -0.34, 0.3], [1.45, -0.36, 0.24]];
        for (const [y, z, h] of fins) k.append(shape((b) => b.prism(0, 0, 0, 0.08, 0, h, 4, mix(main, fin, 0.5), fin), { rx: -0.8, sx: 0.45 }), { x: 0, y, z });
        // 粗尾：从腰后垂下去，拖在身后往右甩一点；尾巴上接着排三片小鳍。
        chain(k, [[0, 1.3, -0.3], [0, 0.85, -0.95], [0.18, 0.45, -1.55], [0.5, 0.36, -2.0]], 0.3, 0.06, 14, dark, main, 8);
        for (const [x, y, z] of [[0, 1.18, -0.75], [0.06, 0.82, -1.25], [0.26, 0.56, -1.7]] as const) k.append(shape((b) => b.prism(0, 0, 0, 0.06, 0, 0.18, 4, mix(main, fin, 0.5), fin), { rx: -0.9, sx: 0.45 }), { x, y, z });
        // 右臂：握着一杆竖着的长矛（木杆 + 铁矛头 + 矛头下面一圈铜箍）。
        chain(k, [[0.56, 2.3, 0.05], [0.74, 1.8, 0.26], [0.64, 1.55, 0.56]], 0.17, 0.12, 8, dark, main, 8);
        k.ball(0.64, 1.52, 0.6, 0.12, 0.12, 0.12, mix(dark, main, 0.5), light, 6, 4, 1.4);
        k.lathe(0.64, 0, 0.6, [[0.04, 0.02], [0.04, 2.78], [0, 2.8]], woodDark, wood, 6);
        k.lathe(0.64, 0, 0.6, [[0.07, 2.66], [0.075, 2.72], [0.07, 2.8]], bronzeDark, bronze, 6);
        k.append(shape((b) => b.prism(0, 0, 0, 0.11, 0, 0.52, 4, iron, ironLight), { sz: 0.4 }), { x: 0.64, y: 2.8, z: 0.6 });
        // 左臂：小臂上挂一面铜边的小圆盾，盾心一颗烧亮的铆钉。
        chain(k, [[-0.56, 2.3, 0.05], [-0.76, 1.82, 0.3], [-0.6, 1.58, 0.58]], 0.17, 0.12, 8, dark, main, 8);
        k.lathe(-0.64, 1.6, 0.66, [[0, 0], [0.36, 0.02], [0.38, 0.06], [0.2, 0.1], [0, 0.12]], ironDark, iron, 10, 'z');
        k.lathe(-0.64, 1.6, 0.66, [[0.34, 0.05], [0.39, 0.07], [0.34, 0.1]], bronzeDark, bronze, 10, 'z');
        k.ball(-0.64, 1.6, 0.79, 0.07, 0.07, 0.04, fin, fin, 6, 3);
      }),
    ],
  };
}

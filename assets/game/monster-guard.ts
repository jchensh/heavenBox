/**
 * 五档怪：烬冠禁卫（紧贴龙眠王座的最里一圈，普通怪里最强的一档）。这是用现成的小工具拼的占位造型：2026-12-22 起平时画的是美术模型（assets/models/monsters/ember_guard.glb），模型加载不出来、或者同屏的禁卫多过模型上限时才轮到它。
 * 全身重甲的巨人卫士，普通怪里个头最大（盔顶约 3.3 米、戟尖约 3.55 米，肩宽约 2.6 米）：黑钢的板甲镶旧金边，
 * 两肩各一块带刺的大肩甲，头盔上一圈金色的冠刺（“烬冠”），面甲的眼缝、胸口的炉心和戟刃根部是烧亮的余烬色；
 * 左手一面等身高的塔盾立在身前，右手拄一杆长戟，背后垂一幅暗红的披风。
 * 从高处看是“一大块黑钢 + 一圈金冠 + 一面长方的盾 + 背后一片暗红”——全场唯一的黑金配色，一眼是精英。
 * 整只是 1 个部件（1 个网格实体），哑光的 actor 材质，没有描边、没有发光部件（余烬色只是亮色，不占发光实体）。
 * 脚印的主体落在规则的碰撞圆（半径 1.4 米）里。
 */
import { chain, leaf, part, shape, tones, type ActorModel } from './actor-parts.ts';
import { hex, mix, shade } from './mesh-kit.ts';
import { HERO, MONSTERS } from './palette.ts';

export const GUARD_TRIANGLE_CAP = 2200;

export function buildGuard(): ActorModel {
  const look = MONSTERS[4];
  const [dark, main, light] = tones(look.body);
  const cape = hex(look.belly);
  const gold = hex(look.accent);
  const goldDark = shade(gold, 0.55);
  // 烧亮的余烬色（受光材质上的亮色，不是发光体）。
  const ember = shade(hex(look.glow), 1.3);
  const [woodDark, wood] = tones(HERO.wood);
  return {
    rig: 'brute',
    height: 4.0,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        for (const side of [-1, 1]) {
          // 板甲的粗腿、铁靴、金色的护膝。
          k.lathe(side * 0.42, 0, 0, [[0.23, 0.04], [0.21, 0.35], [0.26, 0.62], [0.31, 1.0], [0.27, 1.3], [0, 1.38]], dark, main, 8);
          k.ball(side * 0.42, 0.1, 0.1, 0.22, 0.1, 0.34, shade(dark, 0.8), main, 8, 4, 1.6);
          k.ball(side * 0.42, 0.68, 0.22, 0.14, 0.14, 0.1, goldDark, gold, 6, 4, 1.3);
        }
        // 裙甲：腰下一圈往外张的甲片，下沿一道金边。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.74, 1.02], [0.7, 1.18], [0.6, 1.5], [0.54, 1.6]], dark, main, 10), { sz: 0.82 }));
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.73, 1.0], [0.76, 1.04], [0.73, 1.1]], goldDark, gold, 10), { sz: 0.82 }));
        // 胸甲：桶一样的躯干，站得笔直。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.52, 0], [0.6, 0.2], [0.62, 0.5], [0.74, 0.9], [0.72, 1.14], [0.46, 1.34], [0, 1.4]], dark, main, 10), { sz: 0.8 }), { x: 0, y: 1.48, z: 0 });
        // 腰带和胸口的一圈金边；胸口正中一颗烧亮的炉心。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.6, 0], [0.64, 0.05], [0.6, 0.12]], goldDark, gold, 10), { sz: 0.8 }), { x: 0, y: 1.55, z: 0 });
        k.lathe(0, 2.34, 0.5, [[0.2, 0], [0.22, 0.05], [0.14, 0.1], [0, 0.11]], goldDark, gold, 8, 'z');
        k.ball(0, 2.34, 0.61, 0.11, 0.11, 0.05, ember, ember, 6, 3);
        // 背后的披风：从两肩垂到小腿的一片暗红，下摆略往外飘。
        k.append(shape((b) => b.ball(0, 0, 0, 0.78, 1.15, 0.1, shade(cape, 0.55), cape, 8, 5, 1.6), { rx: 0.14 }), { x: 0, y: 1.72, z: -0.6 });
        for (const side of [-1, 1]) {
          // 大肩甲：两层叠片 + 金边 + 一根朝外上方的刺。
          k.ball(side * 0.98, 2.72, 0, 0.46, 0.32, 0.5, dark, light, 10, 5, 1.4);
          k.ball(side * 1.16, 2.5, 0, 0.3, 0.2, 0.42, dark, main, 8, 4, 1.4);
          k.append(shape((b) => b.lathe(0, 0, 0, [[0.44, 0], [0.48, 0.04], [0.44, 0.09]], goldDark, gold, 10), { sz: 1.08 }), { x: side * 0.98, y: 2.66, z: 0 });
          k.append(shape((b) => b.prism(0, 0, 0, 0.08, 0, 0.36, 4, main, light), { rz: -side * 0.55 }), { x: side * 1.06, y: 2.94, z: 0 });
          // 手臂（臂甲）和铁手套。
          chain(k, [[side * 1.02, 2.5, 0.05], [side * 1.12, 1.9, 0.22], [side * 1.0, 1.55, 0.52]], 0.24, 0.18, 8, dark, main, 8);
          k.ball(side * 1.0, 1.52, 0.56, 0.17, 0.16, 0.17, shade(dark, 0.9), light, 8, 4, 1.5);
        }
        // 头盔：桶盔，面甲上一道烧亮的眼缝；盔顶一圈金色的冠刺（前面三根最高）。
        k.lathe(0, 2.84, 0.04, [[0.25, 0], [0.28, 0.15], [0.26, 0.32], [0.15, 0.44], [0, 0.48]], dark, light, 10);
        k.ball(0, 3.02, 0.29, 0.17, 0.028, 0.04, ember, ember, 6, 3);
        k.lathe(0, 3.1, 0.04, [[0.27, 0], [0.29, 0.04], [0.26, 0.09]], goldDark, gold, 10);
        for (let i = 0; i < 7; i += 1) {
          const a = (i / 7) * Math.PI * 2;
          const tall = 0.2 + 0.1 * Math.max(0, Math.cos(a));
          k.append(shape((b) => b.prism(0, 0, 0, 0.05, 0, tall, 4, goldDark, gold), { rx: 0.25 }), { x: Math.sin(a) * 0.24, y: 3.16, z: 0.04 + Math.cos(a) * 0.24, yaw: a });
        }
        // 左手：一面等身高的塔盾立在身前偏左（黑钢的盾面、金边、盾心一个烧亮的冠徽）。
        const shield = shape((b) => {
          b.box(0, 1.25, 0, 0.92, 2.2, 0.1, main, 0.82);
          b.box(0, 1.25, 0.03, 0.78, 2.02, 0.1, dark, 0.82);
          b.box(0, 0.16, 0.04, 0.94, 0.1, 0.12, gold);
          b.box(0, 2.33, 0.04, 0.78, 0.1, 0.12, gold);
          b.ball(0, 1.4, 0.09, 0.16, 0.2, 0.05, goldDark, gold, 6, 4);
          b.ball(0, 1.4, 0.13, 0.07, 0.09, 0.03, ember, ember, 5, 3);
        }, { rx: -0.08 });
        k.append(shield, { x: -0.86, y: 0, z: 0.82, yaw: 0.22 });
        // 右手：拄着一杆长戟（木杆 + 金箍 + 朝外的斧刃 + 朝上的矛尖，刃根一点余烬色）。
        const hx = 1.0, hz = 0.6;
        k.lathe(hx, 0, hz, [[0.05, 0.02], [0.05, 3.02], [0, 3.04]], woodDark, wood, 6);
        k.lathe(hx, 0, hz, [[0.08, 2.5], [0.09, 2.56], [0.08, 2.62]], goldDark, gold, 6);
        k.append(shape((b) => b.prism(0, 0, 0, 0.1, 0, 0.54, 4, main, light), { sz: 0.4 }), { x: hx, y: 3.02, z: hz });
        leaf(k, [hx + 0.04, 2.62, hz], [hx + 0.48, 2.5, hz], [hx + 0.52, 3.0, hz], light);
        leaf(k, [hx + 0.04, 2.62, hz], [hx + 0.52, 3.0, hz], [hx + 0.04, 2.98, hz], mix(main, light, 0.5));
        k.ball(hx + 0.08, 2.8, hz, 0.06, 0.12, 0.04, ember, ember, 5, 3);
      }),
    ],
  };
}

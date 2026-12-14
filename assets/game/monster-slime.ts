/**
 * 一档怪：棘妖（外环苍翠古林）。原创设计，见 docs/art-direction.md 第 6 节。文件名是旧的。
 * 枯枝拼成的小个子人形，及腰高（约 0.9 米）：弓着背的树皮身体、两条往外张的枯枝手臂、背上一排尖刺、头顶一朵暗红的花、琥珀色的眼。
 * 从高处看是“一团带刺的枯木色 + 一点暗红”，成群时像会动的灌木；和绿色的林地是对比色。
 * 整只是 1 个部件（1 个网格实体），哑光的 actor 材质，没有描边。
 */
import { leaf, part, shape, tones, type ActorModel } from './actor-parts.ts';
import { hex, mix, shade, type Vec3 } from './mesh-kit.ts';
import { MONSTERS, PROPS } from './palette.ts';

/** 第 5 轮起不描边（保留导出：厚度 0）。 */
export const SLIME_OUTLINE = 0;
export const SLIME_TRIANGLE_CAP = 640;

export function buildSlime(): ActorModel {
  const look = MONSTERS[0];
  const [dark, main, light] = tones(look.body);
  const pale = hex(look.belly);
  const bloom = hex(look.accent);
  const eye = shade(hex(look.glow), 1.6);
  const moss = hex(PROPS.bush[1]);
  return {
    rig: 'slime',
    height: 1.3,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        // 两条树根一样的短腿。
        for (const side of [-1, 1]) {
          k.append(shape((b) => b.lathe(0, 0, 0, [[0.1, 0], [0.075, 0.12], [0.06, 0.3], [0.07, 0.36]], shade(dark, 0.8), dark, 6), { rz: side * 0.22 }), { x: side * 0.17, y: 0, z: 0 });
          k.prism(side * 0.2, 0, 0.1, 0.1, 0.03, 0.07, 5, shade(dark, 0.7), dark);
        }
        // 弓着背的树皮身体：下细上粗，整体前倾。
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.13, 0], [0.19, 0.08], [0.23, 0.26], [0.2, 0.42], [0.12, 0.5], [0, 0.53]], dark, main, 8), { rx: 0.42, sz: 0.85 }), { x: 0, y: 0.3, z: -0.06 });
        // 头：一个往前探的木疙瘩，下巴尖。
        k.ball(0, 0.7, 0.24, 0.16, 0.14, 0.17, main, light, 8, 5, 1.2);
        k.prism(0, 0.5, 0.3, 0.07, 0, 0.12, 4, pale, main, Math.PI / 4);
        for (const side of [-1, 1]) k.ball(side * 0.075, 0.72, 0.385, 0.03, 0.024, 0.02, eye, eye, 5, 3);
        // 两条往外张的枯枝手臂，末端分叉成爪。
        for (const side of [-1, 1]) {
          k.append(shape((b) => b.lathe(0, 0, 0, [[0.055, 0], [0.04, 0.2], [0.03, 0.42], [0, 0.5]], dark, light, 5), { rz: -side * 1.25, rx: 0.5 }), { x: side * 0.15, y: 0.62, z: 0.04 });
          for (const fork of [-0.5, 0.45]) {
            k.append(shape((b) => b.prism(0, 0, 0, 0.022, 0, 0.2, 3, main, light), { rz: -side * (1.5 + fork * 0.5), rx: 0.5 + fork }), { x: side * 0.5, y: 0.74, z: 0.22 });
          }
        }
        // 背上一排尖刺（从后颈到尾椎，中间最高），往后上方戳。
        const spikes: readonly (readonly [number, number, number, number])[] = [[0.74, 0.02, 0.2, 0.3], [0.68, -0.14, 0.3, 0.55], [0.56, -0.26, 0.26, 0.8], [0.42, -0.3, 0.18, 1.05]];
        for (const [y, z, h, lean] of spikes) {
          k.append(shape((b) => b.prism(0, 0, 0, 0.05, 0, h, 4, dark, pale), { rx: -lean }), { x: 0, y, z });
          for (const side of [-1, 1]) k.append(shape((b) => b.prism(0, 0, 0, 0.035, 0, h * 0.7, 4, dark, light), { rx: -lean, rz: -side * 0.5 }), { x: side * 0.1, y: y - 0.04, z: z + 0.02 });
        }
        // 头顶一朵暗红的花：五片摊开的花瓣 + 琥珀色的花芯；肩上两片苔绿的叶子。
        const top: Vec3 = [0, 0.86, 0.2];
        for (let i = 0; i < 5; i += 1) {
          const a = (i / 5) * Math.PI * 2, b = a + 0.75;
          leaf(k, top, [top[0] + Math.sin(a) * 0.17, top[1] + 0.05, top[2] + Math.cos(a) * 0.17], [top[0] + Math.sin(b) * 0.17, top[1] + 0.03, top[2] + Math.cos(b) * 0.17], i % 2 === 0 ? bloom : shade(bloom, 0.75));
        }
        k.ball(top[0], top[1] + 0.02, top[2], 0.045, 0.035, 0.045, hex(look.glow), hex(look.glow), 5, 3);
        for (const side of [-1, 1]) leaf(k, [side * 0.12, 0.66, -0.02], [side * 0.3, 0.72, -0.12], [side * 0.26, 0.64, 0.06], mix(moss, dark, 0.25));
      }),
    ],
  };
}

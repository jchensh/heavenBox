/**
 * 战士（真人和 7 个 AI 共用）的占位模型：接近真人比例的人类战士，原创设计（见 docs/art-direction.md 第 5 节）。
 * 约 6.8 头身：腿 0.9 米、躯干 0.62 米、头 0.27 米，总高约 1.82 米；肩宽 0.5 米。没有描边、没有大头和豆豆眼。
 * 14 个部件的名字、父子关系和 slot / showFrom / grow 的含义都没变（actor-view.ts 按名字摆动作、换材质）。
 * 脸朝 +Z，脚底在 y = 0。装备部件的顶点色接近白色（只做明暗），颜色交给品质材质（钢灰掺品质色）。
 *
 * 从高处的固定镜头看，主要看到头顶、双肩、后背和武器，所以识别点都放在“上面和后面”：
 *  - 队伍色（cape 部件，染布）：围在肩上的一圈兜帽领 + 垂到膝弯的披风；
 *  - 头盔：圆顶铁盔，带护鼻、护颊和护颈；辉金以上加一道盔脊和一对后掠的角饰（crest）；
 *  - 肩甲：霜银以上才有，两层叠片，把肩撑宽；
 *  - 立领（nimbus 这个部件名是旧的）：星陨以上的铠甲在颈后竖起一圈扇形的高护领，胸口一颗宝石；
 *  - 左臂一面包铁的木盾，右手一把平着拿的长剑（全长约 1.15 米）。
 * 正式模型到位后整个文件由 assets/models 的 glb 取代（见 model-hero-layer.ts）。
 */
import { part, shape, tones, type ActorModel, type PartDef } from './actor-parts.ts';
import { hex, MeshKit, mix, shade, type Rgb } from './mesh-kit.ts';
import { HERO, PROPS } from './palette.ts';

/** 第 5 轮起不再描边（保留这个导出给旧代码和测试：厚度 0）。 */
export const HERO_OUTLINE = 0;
/** 头顶标签（血条、名字）的高度。 */
export const HERO_LABEL_HEIGHT = 2.15;
/** 头不再后仰（写实比例下不需要“仰着脸给镜头看”）。保留导出。 */
export const HEAD_TILT = 0;

const SKIN = tones(HERO.skin);
const HAIR = tones(HERO.hair);
const CLOTH = tones(HERO.cloth);
const PANTS = tones(HERO.pants);
const WOOD = tones(HERO.wood);
const IRON = tones(PROPS.rock);
const EYE = hex(HERO.eye);
/** 装备部件的底色：近白（颜色交给品质材质），低处和接缝压暗，做出体积和叠片。 */
const PLATE: Rgb = [1, 1, 1];
const PLATE_LOW = shade(PLATE, 0.7);
const PLATE_DARK = shade(PLATE, 0.46);
const LEATHER = mix(WOOD[0], WOOD[1], 0.5);

/** 一条腿（关节在胯）：大腿 + 小腿，裤子色。 */
function leg(k: MeshKit): void {
  k.lathe(0, 0, 0, [[0, -0.86], [0.05, -0.85], [0.052, -0.74], [0.066, -0.56], [0.058, -0.44], [0.082, -0.24], [0.092, -0.04], [0.07, 0.04], [0, 0.06]], PANTS[0], PANTS[2], 8);
}

/** 一只靴子（挂在腿上，关节在小腿中段）：胫甲 + 护膝 + 往前伸的鞋面。 */
function boot(k: MeshKit): void {
  k.lathe(0, 0, 0, [[0.06, -0.34], [0.066, -0.28], [0.074, -0.1], [0.07, 0.06], [0.05, 0.1]], PLATE_DARK, PLATE, 8);
  k.ball(0, 0.08, 0.035, 0.062, 0.06, 0.05, PLATE_LOW, PLATE, 6, 4);
  k.ball(0, -0.345, 0.055, 0.06, 0.05, 0.125, PLATE_DARK, PLATE_LOW, 8, 4, 1.5);
}

/** 一条手臂（关节在肩）：上臂 + 皮护腕的前臂 + 手。left = 左臂，外侧多一面包铁木盾。 */
function arm(left: boolean): (k: MeshKit) => void {
  return (k) => {
    k.ball(0, 0, 0, 0.085, 0.08, 0.085, CLOTH[1], CLOTH[2], 8, 4);
    k.lathe(0, 0, 0, [[0, -0.6], [0.04, -0.59], [0.046, -0.5], [0.056, -0.34], [0.05, -0.29], [0.066, -0.14], [0.07, 0], [0, 0.05]], CLOTH[0], CLOTH[2], 8);
    // 皮护腕。
    k.lathe(0, 0, 0, [[0.05, -0.54], [0.054, -0.5], [0.062, -0.36], [0.056, -0.34]], shade(LEATHER, 0.8), LEATHER, 8);
    k.ball(0, -0.635, 0.01, 0.048, 0.06, 0.05, SKIN[0], SKIN[1], 6, 4);
    if (!left) return;
    // 木盾：鸢形（上圆下尖），贴在前臂外侧；一圈铁箍 + 中间一颗盾钮。
    const x = -0.085;
    k.append(shape((b) => b.lathe(0, 0, 0, [[0, -0.36], [0.1, -0.24], [0.2, -0.02], [0.215, 0.14], [0.16, 0.25], [0, 0.29]], WOOD[0], WOOD[2], 10), { sx: 0.16, rz: 0.4 }), { x: x - 0.03, y: -0.36, z: 0.02 });
    k.append(shape((b) => b.lathe(0, 0, 0, [[0, -0.39], [0.115, -0.26], [0.225, -0.02], [0.24, 0.15], [0.18, 0.275], [0, 0.315]], IRON[0], IRON[1], 10), { sx: 0.1, rz: 0.4 }), { x: x - 0.018, y: -0.36, z: 0.02 });
    k.ball(x - 0.07, -0.34, 0.02, 0.03, 0.05, 0.05, IRON[1], IRON[2], 6, 4);
  };
}

export function buildHumanoid(): ActorModel {
  const parts: PartDef[] = [
    // 躯干（关节在胯）：收腰、宽肩的桶 + 腰带 + 垂到大腿的甲裙。没穿铠甲时是亚麻衬甲色，穿了就是钢灰掺品质色。
    part('torso', '', [0, 0.9, 0], 'gear', (k) => {
      k.append(shape((b) => b.lathe(0, 0, 0, [[0, -0.05], [0.16, -0.04], [0.185, 0.03], [0.172, 0.13], [0.2, 0.3], [0.245, 0.45], [0.25, 0.53], [0.17, 0.59], [0.075, 0.625], [0, 0.635]], PLATE_LOW, PLATE, 10), { sz: 0.64 }));
      // 甲裙：四片下摆（前后左右），比胸甲暗一档。
      k.append(shape((b) => b.lathe(0, 0, 0, [[0.215, -0.3], [0.225, -0.27], [0.2, -0.05], [0.18, 0.06]], PLATE_DARK, PLATE_LOW, 10), { sz: 0.7 }));
      // 腰带和带扣。
      k.append(shape((b) => b.lathe(0, 0, 0, [[0.176, 0.05], [0.198, 0.07], [0.198, 0.12], [0.176, 0.14]], PLATE_DARK, PLATE_DARK, 10), { sz: 0.68 }));
      k.octa(0, 0.095, 0.135, 0.035, 0.035, 0.015, PLATE);
      // 胸甲正中一道棱（让胸口有个受光的转折）。
      k.append(shape((b) => b.ball(0, 0, 0, 0.03, 0.17, 0.03, PLATE_LOW, PLATE, 6, 4)), { x: 0, y: 0.38, z: 0.145 });
    }, { slot: 2 }),
    // 头：脖子 + 略长的头 + 短发，脸上只画两只小眼睛和眉骨的暗影。
    part('head', 'torso', [0, 0.62, 0], 'actor', (k) => {
      k.lathe(0, 0, 0, [[0.055, -0.02], [0.05, 0.05], [0.052, 0.09]], SKIN[0], SKIN[1], 8);
      k.ball(0, 0.185, 0.005, 0.094, 0.13, 0.104, SKIN[0], SKIN[2], 10, 7, 1.15);
      k.ball(0, 0.225, -0.02, 0.101, 0.1, 0.105, HAIR[0], HAIR[2], 10, 6, 1.15);
      for (const side of [-1, 1]) k.ball(side * 0.036, 0.195, 0.1, 0.013, 0.01, 0.008, EYE, EYE, 5, 3);
      k.ball(0, 0.165, 0.108, 0.014, 0.024, 0.016, SKIN[1], SKIN[2], 5, 3);
    }),
    // 头盔：圆顶铁盔，盔沿一圈暗边，前面一条护鼻，两侧护颊，后面一片护颈。
    part('helmet', 'head', [0, 0, 0], 'gear', (k) => {
      k.append(shape((b) => b.lathe(0, 0, 0, [[0.118, 0.17], [0.121, 0.24], [0.106, 0.3], [0.066, 0.335], [0, 0.345]], PLATE_LOW, PLATE, 10), { sz: 1.08 }));
      k.append(shape((b) => b.lathe(0, 0, 0, [[0.118, 0.15], [0.128, 0.16], [0.128, 0.185], [0.118, 0.195]], PLATE_DARK, PLATE_DARK, 10), { sz: 1.08 }));
      k.box(0, 0.165, 0.123, 0.024, 0.1, 0.016, PLATE_LOW);
      for (const side of [-1, 1]) k.ball(side * 0.1, 0.12, 0.03, 0.02, 0.06, 0.06, PLATE_DARK, PLATE_LOW, 6, 4, 1.6);
      k.ball(0, 0.13, -0.1, 0.095, 0.07, 0.03, PLATE_DARK, PLATE_LOW, 8, 4, 1.6);
    }, { slot: 1, showFrom: 0, grow: 0.04 }),
    // 盔饰：辉金以上的头盔才有。盔顶一道从前到后的盔脊 + 两只后掠的角。
    part('crest', 'helmet', [0, 0.33, 0], 'gear', (k) => {
      k.append(shape((b) => b.ball(0, 0, 0, 0.016, 0.05, 0.13, PLATE_LOW, PLATE, 6, 5)), { x: 0, y: 0.005, z: -0.01 });
      for (const side of [-1, 1]) {
        k.append(shape((b) => b.lathe(0, 0, 0, [[0.03, 0], [0.024, 0.08], [0.012, 0.17], [0, 0.23]], PLATE_DARK, PLATE, 6), { rz: -side * 0.95, rx: -0.55 }), { x: side * 0.09, y: -0.1, z: -0.01 });
      }
    }, { slot: 1, showFrom: 4, grow: 0.16 }),
    // 肩甲：霜银以上的铠甲才有。每边两层叠片（上大下小），品质越高越大。
    part('pauldrons', 'torso', [0, 0.52, 0], 'gear', (k) => {
      for (const side of [-1, 1]) {
        k.ball(side * 0.275, 0.025, 0, 0.125, 0.085, 0.135, PLATE_LOW, PLATE, 8, 5, 1.3);
        k.ball(side * 0.325, -0.06, 0, 0.09, 0.07, 0.115, PLATE_DARK, PLATE_LOW, 8, 4, 1.3);
        k.ball(side * 0.25, 0.1, 0, 0.03, 0.03, 0.09, PLATE_LOW, PLATE, 6, 3);
      }
    }, { slot: 2, showFrom: 2, grow: 0.1 }),
    // 高护领（部件名是旧的）：星陨以上的铠甲才有。颈后竖起的五片扇形护领 + 胸口一颗宝石。
    part('nimbus', 'torso', [0, 0.56, -0.02], 'gear', (k) => {
      for (const angle of [-1.0, -0.5, 0, 0.5, 1.0]) {
        k.append(shape((b) => b.ball(0, 0.1, 0, 0.055, 0.13, 0.014, PLATE_LOW, PLATE, 6, 4), { rx: -0.5 }), { x: Math.sin(angle) * 0.17, y: 0, z: -0.1 - Math.cos(angle) * 0.07, yaw: angle });
      }
      k.octa(0, -0.14, 0.185, 0.05, 0.06, 0.03, PLATE);
    }, { slot: 2, showFrom: 6, grow: 0.12 }),
    // 队伍色的染布：围在肩上的兜帽领 + 垂到膝弯的披风（下摆略宽，中间一道暗褶）。整个部件绕领口这条横轴摆动：跑起来往后飘。
    part('cape', 'torso', [0, 0.57, -0.1], 'identity', (k) => {
      k.append(shape((b) => b.lathe(0, 0, 0, [[0.14, -0.05], [0.235, -0.03], [0.24, 0.02], [0.13, 0.07], [0.075, 0.075]], shade(PLATE, 0.7), PLATE, 12), { sz: 0.74 }), { x: 0, y: 0, z: 0.1 });
      k.append(shape((b) => b.lathe(0, 0, 0, [[0, -0.98], [0.26, -0.96], [0.3, -0.88], [0.27, -0.4], [0.23, -0.04], [0, 0]], shade(PLATE, 0.55), PLATE, 12), { sz: 0.2 }), { x: 0, y: 0, z: -0.035 });
      for (const side of [-1, 0, 1]) {
        k.append(shape((b) => b.ball(0, -0.5, 0, 0.022, 0.4, 0.02, shade(PLATE, 0.45), shade(PLATE, 0.6), 6, 4)), { x: side * 0.12, y: 0, z: -0.085 });
      }
    }),
    part('armL', 'torso', [-0.295, 0.5, 0], 'actor', arm(true)),
    part('armR', 'torso', [0.295, 0.5, 0], 'actor', arm(false)),
    // 武器：单手长剑（握柄 + 配重球 + 十字护手 + 扁平的剑身），平着拿、剑尖朝前，从高处看得到整个剑面。只是外观，命中范围由规则决定。
    part('weapon', 'armR', [0, -0.63, 0.02], 'gear', (k) => {
      k.lathe(0, 0, 0, [[0, -0.16], [0.03, -0.14], [0.018, -0.1], [0.02, 0.1]], PLATE_DARK, PLATE_DARK, 6, 'z');
      k.box(0, 0, 0.115, 0.27, 0.035, 0.04, PLATE_LOW);
      k.append(shape((b) => b.lathe(0, 0, 0, [[0, 0.12], [0.072, 0.14], [0.066, 0.72], [0.046, 0.9], [0, 1.0]], shade(PLATE, 0.8), PLATE, 8, 'z'), { sy: 0.22 }));
      // 血槽：剑身中间一道暗线。
      k.box(0, 0.015, 0.44, 0.02, 0.006, 0.5, PLATE_DARK);
    }, { slot: 0, grow: 0.08 }),
    part('legL', '', [-0.1, 0.9, 0], 'actor', leg),
    part('legR', '', [0.1, 0.9, 0], 'actor', leg),
    part('bootL', 'legL', [0, -0.5, 0], 'gear', boot, { slot: 3, grow: 0.06 }),
    part('bootR', 'legR', [0, -0.5, 0], 'gear', boot, { slot: 3, grow: 0.06 }),
  ];
  return { rig: 'humanoid', parts, height: HERO_LABEL_HEIGHT };
}

/**
 * 角色和怪物的外形：全部用代码拼出来的低模“刚体分件”模型（不带骨骼蒙皮）。
 * 每个部件是一个小网格，原点放在它的关节上（比如手臂的原点在肩膀），
 * 画面层只要转动部件就能做出走路、挥砍的动作。所有模型脸朝 +Z，脚底在 y = 0。
 *
 * 同一种模型全场共用一套网格；颜色写在顶点色里。装备部件的顶点色接近白色，
 * 真正的颜色来自“品质材质”，所以换装只是换材质。
 */
import { hex, MeshKit, shade, type Rgb, type Vec3 } from './mesh-kit.ts';

/** 部件用哪类材质：身体（顶点色）、装备（按品质）、识别色（按玩家）、发光。 */
export type PartMaterial = 'actor' | 'gear' | 'identity' | 'glow';

export interface PartDef {
  readonly name: string;
  /** 父部件的名字；空串 = 直接挂在角色根上。 */
  readonly parent: string;
  /** 关节在父部件坐标系里的位置。 */
  readonly pivot: Vec3;
  readonly kit: MeshKit;
  readonly material: PartMaterial;
  /** 装备部件对应的槽位下标（同 SLOTS：0 武器 1 头盔 2 铠甲 3 靴子）。 */
  readonly slot?: number;
  /** 这个槽位的品质至少到几才显示这个部件（不写 = 一直显示）。例：肩甲要绿装以上，盔缨要蓝装以上。 */
  readonly showFrom?: number;
  /** 品质每高一档，部件放大多少（缩放 = 1 + grow × 品质；没穿时品质按 -1 算）。让好装备的轮廓更大。 */
  readonly grow?: number;
}

/** 部件的可选项（槽位、从哪档品质开始显示、随品质放大多少）。 */
interface PartOptions {
  readonly slot?: number;
  readonly showFrom?: number;
  readonly grow?: number;
}

/** 动作套路：人形、史莱姆（弹跳）、四足、巨人。 */
export type RigKind = 'humanoid' | 'slime' | 'quadruped' | 'brute';

export interface ActorModel {
  readonly rig: RigKind;
  readonly parts: readonly PartDef[];
  /** 头顶标签的高度（米）。 */
  readonly height: number;
}

const SKIN = hex('#e6b48c');
const HAIR = hex('#2e2622');
const SLEEVE = hex('#75624e');
const PANTS = hex('#3c3843');
const DARK = hex('#15131a');
/** 装备部件的底色：近白，带一点明暗，颜色交给品质材质。 */
const PLATE: Rgb = [1, 1, 1];

function part(name: string, parent: string, pivot: Vec3, material: PartMaterial, build: (kit: MeshKit) => void, options: PartOptions = {}): PartDef {
  const kit = new MeshKit();
  build(kit);
  return { name, parent, pivot, kit, material, ...options };
}

/** 玩家（真人和 AI 共用）。身高约 1.9 米。 */
export function buildHumanoid(): ActorModel {
  const parts: PartDef[] = [
    part('torso', '', [0, 0.9, 0], 'gear', (k) => {
      k.box(0, 0.4, 0, 0.6, 0.72, 0.34, PLATE, 0.92);
      k.box(0, 0.06, 0, 0.56, 0.14, 0.36, shade(PLATE, 0.55));
      k.box(-0.36, 0.7, 0, 0.2, 0.16, 0.3, shade(PLATE, 0.8));
      k.box(0.36, 0.7, 0, 0.2, 0.16, 0.3, shade(PLATE, 0.8));
      k.box(0, 0.5, 0.18, 0.26, 0.3, 0.04, shade(PLATE, 0.7));
    }, { slot: 2 }),
    part('head', 'torso', [0, 0.78, 0], 'actor', (k) => {
      k.box(0, 0.2, 0, 0.36, 0.38, 0.36, SKIN);
      k.box(0, 0.36, -0.04, 0.4, 0.14, 0.4, HAIR);
      k.box(0, 0.2, -0.19, 0.4, 0.34, 0.06, HAIR);
      k.box(-0.09, 0.22, 0.185, 0.07, 0.07, 0.02, DARK);
      k.box(0.09, 0.22, 0.185, 0.07, 0.07, 0.02, DARK);
    }),
    part('helmet', 'head', [0, 0, 0], 'gear', (k) => {
      k.box(0, 0.33, -0.02, 0.46, 0.24, 0.46, PLATE, 0.85);
      k.box(0, 0.14, -0.21, 0.46, 0.3, 0.08, shade(PLATE, 0.75));
      k.box(-0.22, 0.16, 0, 0.06, 0.26, 0.3, shade(PLATE, 0.75));
      k.box(0.22, 0.16, 0, 0.06, 0.26, 0.3, shade(PLATE, 0.75));
      k.prism(0, 0.44, -0.04, 0.07, 0, 0.3, 4, PLATE);
    }, { slot: 1, showFrom: 0, grow: 0.05 }),
    // 盔缨：蓝装以上的头盔才有，竖在头顶，从高处看最显眼。
    part('crest', 'helmet', [0, 0.46, -0.04], 'gear', (k) => {
      k.box(0, 0.16, -0.06, 0.07, 0.32, 0.46, PLATE, 0.7);
      k.box(0, 0.3, -0.22, 0.09, 0.2, 0.3, shade(PLATE, 0.85));
    }, { slot: 1, showFrom: 2, grow: 0.22 }),
    // 肩甲：绿装以上的铠甲才有，品质越高越宽，改变上半身的轮廓。
    part('pauldrons', 'torso', [0, 0.74, 0], 'gear', (k) => {
      k.box(-0.42, 0.04, 0, 0.3, 0.2, 0.4, PLATE, 0.75);
      k.box(0.42, 0.04, 0, 0.3, 0.2, 0.4, PLATE, 0.75);
      k.prism(-0.46, 0.12, 0, 0.09, 0, 0.26, 4, PLATE);
      k.prism(0.46, 0.12, 0, 0.09, 0, 0.26, 4, PLATE);
    }, { slot: 2, showFrom: 1, grow: 0.16 }),
    part('cape', 'torso', [0, 0.7, -0.19], 'identity', (k) => {
      k.box(0, -0.46, -0.03, 0.42, 0.92, 0.05, PLATE);
      k.box(0, -0.02, -0.01, 0.62, 0.12, 0.1, shade(PLATE, 0.8));
      // 下摆做宽一点，从背后一眼能认出是谁。
      k.box(0, -0.86, -0.04, 0.62, 0.2, 0.05, shade(PLATE, 0.85));
    }),
    part('armL', 'torso', [-0.4, 0.64, 0], 'actor', (k) => {
      k.box(0, -0.22, 0, 0.17, 0.44, 0.19, SLEEVE);
      k.box(0, -0.52, 0, 0.14, 0.18, 0.16, SKIN);
    }),
    part('armR', 'torso', [0.4, 0.64, 0], 'actor', (k) => {
      k.box(0, -0.22, 0, 0.17, 0.44, 0.19, SLEEVE);
      k.box(0, -0.52, 0, 0.14, 0.18, 0.16, SKIN);
    }),
    part('weapon', 'armR', [0, -0.56, 0.06], 'gear', (k) => {
      k.box(0, 0, -0.02, 0.06, 0.06, 0.3, shade(PLATE, 0.45));
      k.box(0, 0, 0.16, 0.3, 0.08, 0.06, shade(PLATE, 0.7));
      k.box(0, 0, 0.72, 0.05, 0.17, 1.06, PLATE);
      k.box(0, 0, 1.3, 0.04, 0.1, 0.12, PLATE, 0.3);
    }, { slot: 0, grow: 0.16 }),
    part('legL', '', [-0.16, 0.9, 0], 'actor', (k) => k.box(0, -0.31, 0, 0.21, 0.62, 0.23, PANTS)),
    part('legR', '', [0.16, 0.9, 0], 'actor', (k) => k.box(0, -0.31, 0, 0.21, 0.62, 0.23, PANTS)),
    part('bootL', 'legL', [0, -0.6, 0], 'gear', (k) => k.box(0, -0.15, 0.04, 0.25, 0.3, 0.36, shade(PLATE, 0.85)), { slot: 3, grow: 0.06 }),
    part('bootR', 'legR', [0, -0.6, 0], 'gear', (k) => k.box(0, -0.15, 0.04, 0.25, 0.3, 0.36, shade(PLATE, 0.85)), { slot: 3, grow: 0.06 }),
  ];
  return { rig: 'humanoid', parts, height: 2.15 };
}

/** 一档怪：史莱姆。一团会弹的果冻。 */
export function buildSlime(): ActorModel {
  const body = hex('#4fd08a');
  return {
    rig: 'slime',
    height: 1.25,
    parts: [
      part('body', '', [0, 0, 0], 'actor', (k) => {
        k.blob(0, 0.46, 0, 0.66, 0.5, 0.66, 7, 4, shade(body, 0.55), shade(body, 1.25));
        k.box(-0.2, 0.55, 0.52, 0.13, 0.17, 0.08, DARK);
        k.box(0.2, 0.55, 0.52, 0.13, 0.17, 0.08, DARK);
        k.octa(0, 0.98, 0, 0.12, 0.14, 0.12, shade(body, 1.6));
      }),
    ],
  };
}

/** 二档怪：荒原狼。四足，前后两对腿各一个部件。 */
export function buildWolf(): ActorModel {
  const fur = hex('#8c8478');
  const furDark = hex('#57514b');
  const legPair = (k: MeshKit) => {
    k.box(-0.19, -0.3, 0, 0.15, 0.62, 0.17, furDark);
    k.box(0.19, -0.3, 0, 0.15, 0.62, 0.17, furDark);
  };
  return {
    rig: 'quadruped',
    height: 1.55,
    parts: [
      part('body', '', [0, 0.62, 0], 'actor', (k) => {
        k.box(0, 0.12, 0, 0.5, 0.5, 1.3, fur, 0.85);
        k.box(0, 0.3, 0.3, 0.56, 0.3, 0.6, furDark, 0.8);
        k.box(0, 0.34, 0.86, 0.4, 0.4, 0.46, fur);
        k.box(0, 0.26, 1.18, 0.22, 0.2, 0.3, furDark);
        k.prism(-0.14, 0.52, 0.76, 0.08, 0, 0.24, 3, furDark);
        k.prism(0.14, 0.52, 0.76, 0.08, 0, 0.24, 3, furDark);
        k.box(-0.11, 0.42, 1.1, 0.06, 0.06, 0.03, hex('#ff4a2e'));
        k.box(0.11, 0.42, 1.1, 0.06, 0.06, 0.03, hex('#ff4a2e'));
        k.box(0, 0.28, -0.86, 0.14, 0.14, 0.56, furDark, 0.5);
      }),
      part('legsFront', 'body', [0, -0.06, 0.44], 'actor', legPair),
      part('legsBack', 'body', [0, -0.06, -0.46], 'actor', legPair),
    ],
  };
}

interface BrutePalette {
  readonly stone: Rgb;
  readonly dark: Rgb;
  readonly core: Rgb;
}

/** 巨人骨架（石像魔和 Boss 共用），scale 控制个头。 */
function buildBrute(scale: number, palette: BrutePalette, boss: boolean): ActorModel {
  const s = scale;
  const { stone, dark, core } = palette;
  const arm = (side: number) => (k: MeshKit) => {
    k.box(0, -0.45 * s, 0, 0.42 * s, 0.9 * s, 0.46 * s, stone, 0.85);
    k.box(0, -1.15 * s, 0.04 * s, 0.56 * s, 0.6 * s, 0.6 * s, dark);
    k.box(side * 0.1 * s, 0.12 * s, 0, 0.62 * s, 0.34 * s, 0.6 * s, dark, 0.8);
    if (boss && side > 0) {
      // Boss 右手一把巨剑，剑刃朝前。
      k.box(0, -1.2 * s, 1.3 * s, 0.12 * s, 0.42 * s, 2.3 * s, hex('#d9c9a0'));
      k.box(0, -1.2 * s, 0.26 * s, 0.7 * s, 0.16 * s, 0.14 * s, core);
    }
  };
  const leg = (k: MeshKit) => {
    k.box(0, -0.5 * s, 0, 0.48 * s, 1.0 * s, 0.52 * s, stone, 1.15);
    k.box(0, -1.08 * s, 0.08 * s, 0.6 * s, 0.24 * s, 0.74 * s, dark);
  };
  const parts: PartDef[] = [
    part('body', '', [0, 1.2 * s, 0], 'actor', (k) => {
      k.box(0, 0.25 * s, 0, 1.0 * s, 0.5 * s, 0.7 * s, dark);
      k.box(0, 0.95 * s, 0, 1.5 * s, 1.0 * s, 0.95 * s, stone, 0.82);
      k.box(0, 0.95 * s, 0.49 * s, 0.4 * s, 0.4 * s, 0.06 * s, core);
      k.box(0, 1.68 * s, 0.1 * s, 0.5 * s, 0.46 * s, 0.5 * s, dark);
      k.box(-0.12 * s, 1.72 * s, 0.36 * s, 0.1 * s, 0.08 * s, 0.04 * s, core);
      k.box(0.12 * s, 1.72 * s, 0.36 * s, 0.1 * s, 0.08 * s, 0.04 * s, core);
      if (boss) {
        // 肩甲上的尖刺和背后的翼板。
        k.prism(-0.7 * s, 1.4 * s, 0, 0.22 * s, 0, 0.7 * s, 4, hex('#d9c9a0'));
        k.prism(0.7 * s, 1.4 * s, 0, 0.22 * s, 0, 0.7 * s, 4, hex('#d9c9a0'));
        k.box(-0.75 * s, 1.3 * s, -0.55 * s, 0.9 * s, 1.5 * s, 0.08 * s, dark, 0.4, 0.5);
        k.box(0.75 * s, 1.3 * s, -0.55 * s, 0.9 * s, 1.5 * s, 0.08 * s, dark, 0.4, -0.5);
      }
    }),
    part('armL', 'body', [-0.98 * s, 1.25 * s, 0], 'actor', arm(-1)),
    part('armR', 'body', [0.98 * s, 1.25 * s, 0], 'actor', arm(1)),
    part('legL', '', [-0.4 * s, 1.2 * s, 0], 'actor', leg),
    part('legR', '', [0.4 * s, 1.2 * s, 0], 'actor', leg),
  ];
  if (boss) {
    parts.push(
      part('halo', 'body', [0, 2.55 * s, 0], 'glow', (k) => {
        const glow = shade(hex('#ffb040'), 5);
        for (let i = 0; i < 8; i += 1) {
          const a = (i / 8) * Math.PI * 2;
          k.box(Math.sin(a) * 0.62 * s, 0, Math.cos(a) * 0.62 * s, 0.42 * s, 0.07 * s, 0.09 * s, glow, 1, a);
        }
      }),
    );
  }
  return { rig: 'brute', parts, height: (boss ? 3.1 : 3.15) * s };
}

/** 三档怪：石像魔，约 3 米高。 */
export function buildGolem(): ActorModel {
  return buildBrute(1, { stone: hex('#7d8794'), dark: hex('#4a505c'), core: hex('#49e0ff') }, false);
}

/** 四档怪：天宫守卫（Boss），约 6 米高，暗金甲、头顶光环、手持巨剑。 */
export function buildBoss(): ActorModel {
  return buildBrute(1.95, { stone: hex('#8a6f3a'), dark: hex('#2c2733'), core: hex('#ffb040') }, true);
}

/** 怪物档位（1～4）→ 模型。 */
export function buildMonsterModels(): readonly ActorModel[] {
  return [buildSlime(), buildWolf(), buildGolem(), buildBoss()];
}

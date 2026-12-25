/**
 * 职业技能放出来那一下的地面特效：剑痕、风痕、薄刃、开大时推出去的一圈，和两种空格留在路上的痕迹。都是一闪就没的，由 fx.ts 的 FxView 收事件、每帧更新。
 *   裁决斩      一道笔直的剑痕，两边各一条细的剑风
 *   终裁        更宽的剑痕，褪掉以后地上留两道裂纹，一秒内消失
 *   掠风斩      三道又细又长的风痕，追着人往前抹过去
 *   雾刃        一片薄弧刃，从身前推到扇形的边
 *   赤潮        一圈暗红从脚下推到伤害范围的边（之后的 4 秒归 class-view.ts）
 *   长风 / 千雾  脚边推开一圈风 / 一圈雾，不超过两米多，不挡人
 *   血影冲      沿路一道暗红拖痕；雾步 起点留一团贴地的淡雾
 * 钢刃回旋不在这里：它照旧发 whirlwind 事件，用 fx.ts 现成的那圈刃光，不能放两遍。
 *
 * 剑痕、薄刃、赤潮的大小直接取技能的判定范围；都贴着地形（class-patch.ts），颜色里带透明度，所以能真的淡出。
 * 一共 STRIKES 块轮着用，第一次有人放职业技能时才建；没有职业的对局一块也不建。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import { CLASS_MECHANICS, CLASSES } from '../sim/config.ts';
import { skillConfig } from '../sim/classes.ts';
import type { ClassSkillId } from '../sim/types.ts';
import { FOG, frontGlow, smooth01 } from './class-looks.ts';
import { GroundPatch, PATCH_COLS, PATCH_LIFT, type PatchField, type PatchLayout, type PatchPaint, type PatchShape, ribbonLayout, type Ribbon, shapeLayout } from './class-patch.ts';
import type { RoyaleMaterials } from './materials.ts';
import { hex, shade, type Rgb } from './mesh-kit.ts';
import { CREAM, FX, INK } from './palette.ts';
import { hash2 } from './terrain-mesh.ts';

/** 同时最多几块。终裁最长留 1 秒，其余半秒以内；8 个人一起放也只是顶掉最老的那块。 */
export const STRIKES = 8;

export type StrikeKind = Exclude<ClassSkillId, 'whirl'> | 'blood-dash' | 'mist-dash';

const STEEL: Rgb = shade(hex(FX.hitHot), 2.1);
const WIND: Rgb = shade(hex(CREAM), 1.25);
const BLOOD: Rgb = [0.4, 0.016, 0.02];
const CRACK: Rgb = hex(INK);

type ShapeOf<K extends PatchShape['kind']> = Extract<PatchShape, { readonly kind: K }>;

/** 某一刻怎么铺点、怎么上色。 */
interface Frame {
  readonly layout: PatchLayout;
  readonly paint: PatchPaint;
}
interface StrikeSpec {
  readonly seconds: number;
  /** 离地比平时再高多少（米）。 */
  readonly rise?: number;
  /** t = 已经过了几成（0～1），age = 已经过了多少秒。 */
  readonly frame: (t: number, age: number) => Frame;
}

const put = (out: [number, number, number, number], color: Rgb, alpha: number): void => {
  out[0] = color[0];
  out[1] = color[1];
  out[2] = color[2];
  out[3] = Math.max(0, alpha);
};
/** 带子横着的浓淡：中线最实，两边是 0（相邻两条带子之间是连着的，边上必须全透明）。 */
const across = (turn: number): number => 1 - turn * turn;
/** 两头收尖：u = 沿长度的位置 0～1，尾巴短、头也短，中段是实的。 */
const taper = (u: number): number => smooth01(u / 0.12) * smooth01((1 - u) / 0.22);
const straight = (centre: number, half: number): Ribbon => ({ centre: () => centre, half: (col) => half * (0.35 + 0.65 * taper(col / (PATCH_COLS - 1))) });

/** 裂纹：一段一段折着往前走，越往前越细。 */
function crack(side: number, drift: number, seed: number): Ribbon {
  const at = (col: number): number => {
    const knot = Math.floor(col / 5), k = (col % 5) / 5, bend = (i: number): number => (hash2(i, seed) - 0.5) * 0.5;
    return side + drift * (col / (PATCH_COLS - 1)) + bend(knot) * (1 - k) + bend(knot + 1) * k;
  };
  return { centre: at, half: (col) => 0.13 * (1 - 0.6 * (col / (PATCH_COLS - 1))) };
}

function slash(shape: ShapeOf<'line'>, grand: boolean): StrikeSpec {
  const { length, width } = shape, blade = straight(0, width * (grand ? 0.34 : 0.24));
  const strips = grand ? [blade, crack(-0.12, -0.5, 3), crack(0.12, 0.55, 8)] : [blade, straight(-width * 0.43, 0.09), straight(width * 0.43, 0.09)];
  const layout = ribbonLayout(length, strips), flash = grand ? 0.42 : 1;
  return {
    seconds: grand ? 1 : 0.36,
    frame: (t) => {
      // 一刀到头：0.05 秒左右就铺满全长，然后越来越细地褪掉。
      const front = length * smooth01(t / (grand ? 0.06 : 0.14)), blaze = Math.max(0, 1 - t / flash);
      return {
        layout,
        paint: (p, out) => {
          const u = p.along / length, reach = p.along <= front + 0.01 ? 1 : 0;
          if (grand && p.strip > 0) put(out, CRACK, 0.85 * reach * across(p.turn) * taper(u) * smooth01((1 - t) / 0.45));
          else put(out, STEEL, reach * taper(u) * Math.pow(across(p.turn), 1 + 3 * t) * blaze * (p.strip > 0 ? 0.5 : 0.95));
        },
      };
    },
  };
}

function skim(shape: ShapeOf<'rush'>): StrikeSpec {
  const layout = ribbonLayout(shape.length, [straight(0, 0.13), straight(-0.62, 0.08), straight(0.62, 0.08)]);
  const run = CLASS_MECHANICS.gust.skimSeconds;
  return {
    seconds: run + 0.25,
    frame: (_t, age) => {
      // 头跟着人往前抹，尾巴晚一点追上来。
      const head = shape.length * Math.min(1, age / run), tail = shape.length * smooth01((age - 0.12) / (run + 0.1));
      return {
        layout,
        paint: (p, out) => {
          const back = p.strip === 0 ? 0 : 0.9;
          put(out, WIND, p.along > head - back || p.along < tail ? 0 : 0.7 * across(p.turn) * taper(p.along / shape.length) * smooth01((p.along - tail) / 1.5));
        },
      };
    },
  };
}

function blade(shape: ShapeOf<'fan'>): StrikeSpec {
  const half = (shape.halfAngleDegrees * Math.PI) / 180, long = shape.radius;
  return {
    seconds: 0.32,
    rise: 0.25,
    frame: (t) => {
      const front = long * (0.25 + 0.75 * smooth01(t / 0.75)), fade = smooth01((1 - t) / 0.35);
      return {
        layout: shapeLayout(shape, 0.01, front),
        paint: (p, out) => put(out, STEEL, 0.9 * fade * Math.pow(frontGlow(p.along, front), 2) * (1 - Math.pow(Math.abs(p.turn) / half, 4))),
      };
    },
  };
}

/** 从脚下推开、到 radius 米为止的一圈。 */
function burst(radius: number, color: Rgb, alpha: number, seconds: number): StrikeSpec {
  const shape: PatchShape = { kind: 'circle', radius };
  return {
    seconds,
    frame: (t) => {
      const front = radius * (1 - (1 - t) * (1 - t)), fade = smooth01((1 - t) / 0.5);
      return { layout: shapeLayout(shape, 0.01, front), paint: (p, out) => put(out, color, alpha * fade * frontGlow(p.along, front)) };
    },
  };
}

function trail(length: number): StrikeSpec {
  const layout = ribbonLayout(length, [straight(0, 0.32), straight(-0.4, 0.07), straight(0.4, 0.07)]);
  return {
    seconds: 0.55,
    frame: (t) => {
      const head = length * Math.min(1, t / 0.45);
      return { layout, paint: (p, out) => put(out, BLOOD, p.along > head ? 0 : 0.75 * across(p.turn) * taper(p.along / length) * smooth01((1 - t) / 0.55)) };
    },
  };
}

function haze(): StrikeSpec {
  const radius = 1.5, layout = shapeLayout({ kind: 'circle', radius }, 0.01, 0);
  return {
    seconds: 0.9,
    frame: (t, age) => ({
      layout,
      paint: (p, out) => put(out, FOG, 0.5 * smooth01(t / 0.1) * (1 - t) * smooth01((radius - p.along) / 0.8) * (0.75 + 0.25 * Math.sin(p.turn * 3 + age * 2 + p.along * 2))),
    }),
  };
}

const shapeOf = <K extends PatchShape['kind']>(id: ClassSkillId, _kind: K): ShapeOf<K> => skillConfig(id).shape as ShapeOf<K>;
const SPECS: Readonly<Record<StrikeKind, StrikeSpec>> = {
  verdict: slash(shapeOf('verdict', 'line'), false),
  finale: slash(shapeOf('finale', 'line'), true),
  skim: skim(shapeOf('skim', 'rush')),
  'mist-blade': blade(shapeOf('mist-blade', 'fan')),
  'crimson-tide': burst(shapeOf('crimson-tide', 'circle').radius, BLOOD, 0.9, 0.4),
  'long-gale': burst(2.6, WIND, 0.7, 0.4),
  'thousand-mist': burst(2.4, FOG, 0.7, 0.5),
  'blood-dash': trail(CLASSES.bloodpact.dash.distance),
  'mist-dash': haze(),
};

interface Strike {
  readonly patch: GroundPatch;
  spec: StrikeSpec | null;
  start: number;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
}

export class ClassStrikes {
  private readonly strikes: Strike[];
  private next = 0;
  /** 累计放了几次（测试用）。 */
  emitted = 0;

  constructor(world: World, assets: AssetRegistry, materials: RoyaleMaterials, field: PatchField) {
    this.strikes = Array.from({ length: STRIKES }, () => ({ patch: new GroundPatch(world, assets, materials.glowSoft, field), spec: null, start: 0, x: 0, z: 0, dirX: 0, dirZ: 1 }));
  }

  get meshEntityCount(): number {
    return this.strikes.length;
  }
  /** 现在显示着几块。 */
  get shown(): number {
    return this.strikes.filter((s) => s.patch.shown).length;
  }

  /** 从 (x, z) 朝 (dirX, dirZ)（已归一化）放一个。 */
  emit(kind: StrikeKind, x: number, z: number, dirX: number, dirZ: number, now: number): void {
    const s = this.strikes[this.next]!;
    this.next = (this.next + 1) % this.strikes.length;
    this.emitted += 1;
    Object.assign(s, { spec: SPECS[kind], start: now, x, z, dirX, dirZ });
  }

  update(now: number): void {
    for (const s of this.strikes) {
      if (s.spec === null) continue;
      const age = now - s.start, t = age / s.spec.seconds;
      // 播完了，或者画面时间倒退了（换了一局）。
      if (t >= 1 || age < 0) {
        s.spec = null;
        s.patch.hide();
        continue;
      }
      const { layout, paint } = s.spec.frame(t, age);
      s.patch.draw(s.x, s.z, s.dirX, s.dirZ, layout, paint, PATCH_LIFT + (s.spec.rise ?? 0));
    }
  }

  reset(): void {
    for (const s of this.strikes) {
      s.spec = null;
      s.patch.hide();
    }
  }

  dispose(): void {
    for (const s of this.strikes.splice(0)) s.patch.dispose();
  }
}

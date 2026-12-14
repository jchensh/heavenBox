/**
 * 平躺的胖星星 / 圆片（卡通特效的基本形状之一）：一个扇形网格，中心一个颜色、边缘一个颜色，可以带透明度。
 * 战力光环上的小星、头顶的眩晕星都用它。法线朝上；配的都是不受光、双面的发光材质，所以从哪边看都在。
 */
import type { MeshKit, Rgb } from './mesh-kit.ts';

export interface StarStyle {
  /** 尖角数；内半径 = 外半径时就是一个圆片。 */
  readonly points: number;
  readonly outer: number;
  readonly inner: number;
  /** 中心和边缘的颜色、透明度。 */
  readonly core: Rgb;
  readonly rim: Rgb;
  readonly coreAlpha?: number;
  readonly rimAlpha?: number;
  /** 绕竖轴转多少（弧度）。 */
  readonly spin?: number;
}

/** 在 (cx, cy, cz) 加一颗平躺的星星。 */
export function flatStar(kit: MeshKit, cx: number, cy: number, cz: number, style: StarStyle): void {
  const count = style.points * 2;
  const centre = kit.vert([cx, cy, cz], [0, 1, 0], style.core, style.coreAlpha ?? 1);
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2 + (style.spin ?? 0);
    const r = i % 2 === 0 ? style.outer : style.inner;
    kit.vert([cx + Math.sin(a) * r, cy, cz + Math.cos(a) * r], [0, 1, 0], style.rim, style.rimAlpha ?? 1);
  }
  for (let i = 0; i < count; i += 1) kit.indices.push(centre, centre + 1 + i, centre + 1 + ((i + 1) % count));
}

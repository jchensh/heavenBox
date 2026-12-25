/**
 * 预警边线上的一点职业笔触：裁锋的直边带凿痕，血契的圆边往里滴，雾影的边上串着一段段菱形。
 * 预警本身（形状、大小、粗亮边、压暗的底、填满的时刻）还是 class-patch.ts / class-looks.ts 画的，这里只在边线里侧加东西，颜色和亮度跟着那条边线走：
 * 只会让边更显眼，不会更弱；总图加载不出来时少的也只是笔触。长风、千雾不打人，不加，免得像要躲的东西。
 */
import { skillConfig } from '../sim/classes.ts';
import type { ClassSkillId } from '../sim/types.ts';
import { CAST_LOOK, castEdge } from './class-looks.ts';
import { TAU, type UltCanvas } from './class-ult-canvas.ts';
import { rnd, smooth01 } from './class-ult-common.ts';
import { CELLS } from './class-ult-sheet.ts';
import { hex, type Rgb, shade } from './mesh-kit.ts';
import { CREAM } from './palette.ts';

const LIFT = 0.17;
/** 一段一段的菱形：每段中间最宽、两头收成零。 */
const diamond = (k: number, count: number): number => 1 - Math.abs(((k * count) % 1) * 2 - 1);

/** p = 前摇走了几成；threat = 别人放的（边更粗更亮，笔触也更重）。 */
export function castStroke(c: UltCanvas, skill: ClassSkillId, x: number, z: number, dirX: number, dirZ: number, p: number, threat: boolean): void {
  const { shape, ult } = skillConfig(skill), look = threat ? CAST_LOOK.threat : CAST_LOOK.own, edge = castEdge(threat, ult);
  const color: Rgb = shade(hex(CREAM), look.gain[ult ? 1 : 0]), alpha = look.solid[ult ? 1 : 0] * smooth01(p * 5) * 0.9, thick = threat ? 1 : 0.65;
  if (shape.kind === 'line') {
    const { length, width } = shape, count = ult ? 9 : 6;
    for (let i = 0; i < count * 2; i += 1) {
      const side = i % 2 === 0 ? 1 : -1, long = (0.22 + 0.3 * rnd(i, 101)) * thick, deep = (0.1 + 0.14 * rnd(i, 102)) * thick * (ult ? 1.4 : 1), fwd = ((Math.floor(i / 2) + 0.2 + 0.6 * rnd(i, 103)) / count) * (length - 0.6) + 0.3, off = side * (width / 2 - edge - deep / 2);
      c.decal(CELLS.solid, x + fwd * dirX + off * dirZ, z + fwd * dirZ - off * dirX, dirX, dirZ, long, deep, color, alpha, 1, LIFT);
    }
  } else if (shape.kind === 'circle') {
    const deep = (ult ? 1.15 : 0.8) * thick;
    c.ring(CELLS.drip, x, z, [{ r: shape.radius - deep, lift: LIFT, color, alpha, v: 0 }, { r: shape.radius - edge * 0.5, lift: LIFT, color, alpha, v: 0.94 }], 0.4, 0.4 + TAU, 48, 2);
  } else if (shape.kind === 'fan') {
    const half = (shape.halfAngleDegrees * Math.PI) / 180, heading = Math.atan2(dirX, dirZ), { radius } = shape, wide = 0.3 * thick;
    c.arc(CELLS.solid, x, z, 36, (k, out) => {
      out.angle = heading + (k * 2 - 1) * half;
      out.outer = radius - edge * 0.5;
      out.inner = out.outer - wide * diamond(k, 9);
      out.lift = LIFT;
      out.color = color;
      out.alpha = alpha;
    });
    for (const side of [-1, 1]) {
      const a = heading + side * half, dx = Math.sin(a), dz = Math.cos(a), inX = -side * dz * (edge + wide / 2), inZ = side * dx * (edge + wide / 2);
      c.lane(CELLS.solid, x + inX, z + inZ, dx, dz, 1, radius - 0.4, wide / 2, 20, 1, LIFT, (u, out) => {
        out.half = (wide / 2) * diamond(u, 5);
        out.color = color;
        out.alpha = alpha;
      });
    }
  }
}

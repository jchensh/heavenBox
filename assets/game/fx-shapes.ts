/**
 * 特效的四种基本形状（docs/art-direction.md 第 9.2 节）：星芒、圆环、水滴火花、圆片（烟团 / 光斑的平面版）。
 * 形状工具是第 4 轮留下的；第 5 轮（写实方向）各处调用时把星芒收得很细、亮度压低，见 fx-meshes.ts。
 * 全部是“躺平”的薄片（在 XZ 平面里，法线朝上），颜色从中心渐变到边缘，写在顶点色里：
 *  - 贴地的特效（光环、地面光斑）直接用；
 *  - 要正对镜头的特效（命中星、暴击星芒）由 fx.ts 整体朝镜头立起来。
 * 配的材质都是双面、不受光的（glow / glowSoft / glowAdd / lootBeam），所以不讲究三角形的正反面。
 * 边缘想“淡出”时，颜色和透明度都要降：半透明材质看透明度，叠加材质看颜色。
 */
import { MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';

const UP: Vec3 = [0, 1, 0];

/** 圆片：中心 core 色，边缘 edge 色。 */
export function flatDisc(
  kit: MeshKit, cx: number, y: number, cz: number, radius: number, sides: number,
  core: Rgb, coreAlpha: number, edge: Rgb, edgeAlpha: number,
): void {
  const centre = kit.vert([cx, y, cz], UP, core, coreAlpha);
  const first = kit.vertexCount;
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    kit.vert([cx + Math.sin(a) * radius, y, cz + Math.cos(a) * radius], UP, edge, edgeAlpha);
  }
  for (let i = 0; i < sides; i += 1) kit.indices.push(centre, first + i, first + ((i + 1) % sides));
}

/**
 * 胖星芒：points 个尖，尖端半径 outer、凹处半径 inner（inner / outer 取 0.45～0.6 就是“胖乎乎”的星）。
 * altOuter 给了的话，尖端一长一短交替（暴击的大星芒用）。rot 是第一个尖的方向（0 = +Z）。
 */
export function flatStar(
  kit: MeshKit, cx: number, y: number, cz: number, points: number, outer: number, inner: number,
  core: Rgb, coreAlpha: number, tip: Rgb, tipAlpha: number, rot = 0, altOuter = outer,
): void {
  const centre = kit.vert([cx, y, cz], UP, core, coreAlpha);
  const first = kit.vertexCount;
  const count = points * 2;
  for (let i = 0; i < count; i += 1) {
    const a = rot + (i / count) * Math.PI * 2;
    const isTip = i % 2 === 0;
    const r = isTip ? ((i / 2) % 2 === 0 ? outer : altOuter) : inner;
    // 凹处取中间色：星的“肚子”是亮的，只有尖端淡出。
    const c: Rgb = isTip ? tip : [(core[0] + tip[0]) / 2, (core[1] + tip[1]) / 2, (core[2] + tip[2]) / 2];
    kit.vert([cx + Math.sin(a) * r, y, cz + Math.cos(a) * r], UP, c, isTip ? tipAlpha : (coreAlpha + tipAlpha) / 2);
  }
  for (let i = 0; i < count; i += 1) kit.indices.push(centre, first + i, first + ((i + 1) % count));
}

/** 环带：内缘（半径 r0）到外缘（r1）渐变；y1 不同于 y 时外缘抬高（做成一圈矮矮的光幕）。 */
export function flatBand(
  kit: MeshKit, cx: number, y: number, cz: number, r0: number, r1: number, sides: number,
  c0: Rgb, a0: number, c1: Rgb, a1: number, y1 = y,
): void {
  const first = kit.vertexCount;
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    const s = Math.sin(a), c = Math.cos(a);
    kit.vert([cx + s * r0, y, cz + c * r0], UP, c0, a0);
    kit.vert([cx + s * r1, y1, cz + c * r1], UP, c1, a1);
  }
  for (let i = 0; i < sides; i += 1) {
    const a = first + i * 2, b = first + ((i + 1) % sides) * 2;
    kit.indices.push(a, b, b + 1, a, b + 1, a + 1);
  }
}

/**
 * 水滴形火花：(cx, cz) 是尖尾巴的位置，朝 heading 方向（0 = +Z）飞，圆头在前。
 * length 是总长，width 是圆头的直径。圆头用 head 色，尾巴尖用 tail 色。
 */
export function flatDrop(
  kit: MeshKit, cx: number, y: number, cz: number, heading: number, length: number, width: number,
  head: Rgb, headAlpha: number, tail: Rgb, tailAlpha: number,
): void {
  const r = width / 2;
  const hx = cx + Math.sin(heading) * (length - r), hz = cz + Math.cos(heading) * (length - r);
  const centre = kit.vert([hx, y, hz], UP, head, headAlpha);
  const tip = kit.vert([cx, y, cz], UP, tail, tailAlpha);
  const first = kit.vertexCount;
  const arc = 6;
  for (let i = 0; i <= arc; i += 1) {
    const a = heading - Math.PI / 2 + (i / arc) * Math.PI;
    kit.vert([hx + Math.sin(a) * r, y, hz + Math.cos(a) * r], UP, head, headAlpha);
  }
  kit.indices.push(centre, tip, first);
  for (let i = 0; i < arc; i += 1) kit.indices.push(centre, first + i, first + i + 1);
  kit.indices.push(centre, first + arc, tip);
}

/**
 * “冲过头再回来”的出现曲线：t = 0 → 0，约 t = 0.3 时冲到 1 + over，t = 0.55 回到 1，之后保持 1。
 * 卡通特效和掉落物出现时都用它（不做匀速放大）。
 */
export function popIn(t: number, over = 0.2): number {
  if (t <= 0) return 0;
  if (t >= 0.55) return 1;
  if (t < 0.3) {
    const k = t / 0.3;
    return (1 + over) * (1 - (1 - k) * (1 - k));
  }
  const k = (t - 0.3) / 0.25;
  return 1 + over * (1 - k * k * (3 - 2 * k));
}

/** 特效的整条大小曲线：弹出来（冲过头）→ 停一下 → 最后 30% 的时间缩没。t 是 0～1 的进度。 */
export function popOut(t: number, over = 0.2): number {
  const grow = popIn(t, over);
  if (t <= 0.7) return grow;
  const k = Math.min(1, (t - 0.7) / 0.3);
  return grow * (1 - k * k);
}

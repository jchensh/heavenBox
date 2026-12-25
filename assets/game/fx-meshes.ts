/**
 * 战斗特效的网格（纯数据）。第 5 轮的特效语言（docs/art-direction.md 第 9.2 节）：克制、少而准——
 * 细长的十字闪光（钢的火花）、细环、细长的火星、尘土色的烟团；每个特效最多三层颜色（白热的芯 → 一个主色 → 淡出），亮度只略过泛光阈值。
 * “正对镜头”的那几种（命中星、暴击星芒、闪避、吸血）在这里是躺平画的，mesh 的 +Z = 屏幕上方，由 fx.ts 整体立起来。
 * 怎么放、怎么动在 fx.ts；这里只管长什么样。
 */
import { flatBand, flatDisc, flatDrop, flatStar } from './fx-shapes.ts';
import { hex, MeshKit, mix, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { FX, MONSTERS } from './palette.ts';

const UP: Vec3 = [0, 1, 0];
const NONE: Rgb = [0, 0, 0];
const gray = (v: number): Rgb => [v, v, v];
/**
 * 白热的芯、暖橙的主色（命中）、亮黄（暴击）。刚过泛光阈值（带一点光晕就够）：
 * 这几种是叠加发光的，乘得太高会连同泛光把旁边的角色一起洗白（特效不能盖过角色的轮廓）。
 */
const HOT: Rgb = shade(hex(FX.hitHot), 2.3);
const WARM: Rgb = shade(hex(FX.hitWarm), 1.8);
const CRIT: Rgb = shade(hex(FX.crit), 2.1);

/** 命中：一颗四角胖星（白芯 + 橙边）+ 四颗朝受击方向（mesh 的 +Z）甩出去的水滴火花。 */
export function sparkKit(): MeshKit {
  const kit = new MeshKit();
  flatStar(kit, 0, 0, 0, 4, 0.6, 0.07, WARM, 1, shade(WARM, 0.3), 0.1);
  flatStar(kit, 0, 0.01, 0, 4, 0.3, 0.05, HOT, 1, WARM, 0.9, Math.PI / 4);
  const drops: readonly (readonly [number, number, number])[] = [[-0.95, 0.5, 0.3], [-0.3, 0.62, 0.38], [0.35, 0.56, 0.34], [1.0, 0.48, 0.28]];
  for (const [heading, from, length] of drops) {
    flatDrop(kit, Math.sin(heading) * from, 0, Math.cos(heading) * from, heading, length, length * 0.16, HOT, 1, shade(WARM, 0.4), 0);
  }
  return kit;
}

/** 暴击：一颗八角的大星芒（尖端一长一短）+ 白热的四角芯 + 外面一圈亮环。黄色。 */
export function critKit(): MeshKit {
  const kit = new MeshKit();
  flatStar(kit, 0, 0, 0, 8, 1, 0.1, CRIT, 1, shade(CRIT, 0.3), 0.1, 0, 0.55);
  flatStar(kit, 0, 0.01, 0, 4, 0.45, 0.07, HOT, 1, CRIT, 1, Math.PI / 4);
  flatBand(kit, 0, 0.02, 0, 0.84, 0.89, 24, NONE, 0, CRIT, 0.6);
  flatBand(kit, 0, 0.02, 0, 0.89, 0.92, 24, CRIT, 0.6, NONE, 0);
  return kit;
}

/** 闪避：一左一右两道淡蓝的月牙（像人影闪开时带起的风）+ 三团小烟。配半透明材质。 */
export function whiffKit(): MeshKit {
  const kit = new MeshKit();
  const pale: Rgb = shade(hex(FX.dodge), 2.2);
  const segments = 8;
  for (const side of [-1, 1] as const) {
    const first = kit.vertexCount;
    for (let i = 0; i <= segments; i += 1) {
      const t = i / segments;
      const bulge = Math.sin(t * Math.PI);
      const z = -0.75 + t * 1.5;
      // 内缘实、外缘淡出；两头收尖。
      kit.vert([side * (0.3 + bulge * 0.26), 0, z], UP, pale, 0.8 * bulge);
      kit.vert([side * (0.3 + bulge * 0.52), 0, z], UP, pale, 0);
    }
    for (let i = 0; i < segments; i += 1) {
      const a = first + i * 2;
      kit.indices.push(a, a + 2, a + 3, a, a + 3, a + 1);
    }
  }
  for (const [x, z, r] of [[0, 0.05, 0.22], [-0.12, 0.42, 0.14], [0.14, -0.38, 0.16]] as const) flatDisc(kit, x, 0.01, z, r, 10, pale, 0.7, pale, 0);
  return kit;
}

/**
 * 职业机制触发的提示：都很小（半径 0.45 米以内）、骨白色，靠形状分——颜色已经被品质和队伍占满了。竖着正对镜头，+Z = 屏幕上方。
 *   必暴  一道斜着的利口，劈开一个缺了口的环（“破绽”）
 *   风势  三道朝一边叠着的弯钩
 *   反隙  两道利口折成一个尖角（打过来、还回去）
 *   落空  一圈断开的虚线（“这儿没人”）
 */
const PROC: Rgb = shade(hex(FX.hitHot), 1.9);
const PROC_TIP: Rgb = shade(PROC, 0.25);
/** 两头尖的一道利口：从 (x0, z0) 到 (x1, z1)，最宽 width。 */
function sliver(kit: MeshKit, x0: number, z0: number, x1: number, z1: number, width: number): void {
  const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz), nx = (-dz / l) * (width / 2), nz = (dx / l) * (width / 2);
  const mx = x0 + dx * 0.45, mz = z0 + dz * 0.45;
  const a = kit.vert([x0, 0, z0], UP, PROC_TIP, 0.2), b = kit.vert([mx + nx, 0, mz + nz], UP, PROC, 1), c = kit.vert([x1, 0, z1], UP, PROC_TIP, 0.2), d = kit.vert([mx - nx, 0, mz - nz], UP, PROC, 1);
  kit.indices.push(a, b, d, b, c, d);
}
/** 一段圆弧，中间粗、两头尖。from / to 是方位角（0 = +Z）。 */
function hook(kit: MeshKit, cx: number, cz: number, radius: number, from: number, to: number, width: number): void {
  const first = kit.vertexCount, segments = 8;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments, a = from + (to - from) * t, w = width * Math.sin(t * Math.PI);
    for (const r of [radius - w / 2, radius + w / 2]) kit.vert([cx + Math.sin(a) * r, 0, cz + Math.cos(a) * r], UP, PROC, 0.3 + 0.7 * Math.sin(t * Math.PI));
  }
  for (let i = 0; i < segments; i += 1) kit.indices.push(first + i * 2, first + i * 2 + 1, first + i * 2 + 3, first + i * 2, first + i * 2 + 3, first + i * 2 + 2);
}
export function openingKit(): MeshKit {
  const kit = new MeshKit();
  hook(kit, 0, 0, 0.36, 1.15, Math.PI * 2 + 0.35, 0.09);
  sliver(kit, -0.4, -0.42, 0.46, 0.48, 0.11);
  return kit;
}
export function gustKit(): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < 3; i += 1) hook(kit, -0.42 + i * 0.26, 0, 0.3, 0.35, Math.PI - 0.35, 0.1);
  return kit;
}
export function riposteKit(): MeshKit {
  const kit = new MeshKit();
  sliver(kit, -0.42, 0.4, 0.02, -0.3, 0.13);
  sliver(kit, 0.44, 0.46, -0.02, -0.3, 0.13);
  return kit;
}
export function evadeKit(): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < 6; i += 1) hook(kit, 0, 0, 0.38, (i / 6) * Math.PI * 2, ((i + 0.55) / 6) * Math.PI * 2, 0.07);
  return kit;
}

/** 吸血：三颗往上飘的绿色水滴（圆头朝上）+ 一颗小星。 */
export function healKit(): MeshKit {
  const kit = new MeshKit();
  const green: Rgb = shade(hex(FX.heal), 2.4);
  const core: Rgb = mix(green, HOT, 0.45);
  for (const [x, z, length] of [[0, -0.2, 0.5], [0.36, 0.05, 0.34], [-0.34, 0.2, 0.3]] as const) {
    flatDrop(kit, x, 0, z, 0, length * 1.3, length * 0.14, core, 0.9, shade(green, 0.35), 0);
  }
  return kit;
}

/**
 * 怪物倒下扬起的土：三小团贴地的暗土色尘（比第 5 轮初版小四成、暗一半，不再是三颗奶白的大球）+ 七块这只怪主色的碎屑往外崩（整体放大 = 崩开）。
 * tier = 怪物档位的下标（档位 - 1：0～4 是五档普通怪，5 是首领；颜色取 palette 的 MONSTERS）。配不受光的顶点色材质，明暗画在顶点色里。
 */
export function burstKit(tier: number): MeshKit {
  const kit = new MeshKit();
  const smokeLow: Rgb = shade(hex(FX.dust), 0.14);
  const smokeHigh: Rgb = shade(hex(FX.dust), 0.34);
  for (const [x, y, z, r] of [[0.3, 0.04, 0.08, 0.17], [-0.28, 0.03, 0.16, 0.15], [0.0, 0.08, -0.2, 0.16]] as const) {
    kit.ball(x, y, z, r, r * 0.6, r, smokeLow, smokeHigh, 10, 5);
  }
  const body = MONSTERS[Math.min(MONSTERS.length - 1, Math.max(0, tier))]!.body;
  const main: Rgb = shade(hex(body[0]), 0.7);
  const light: Rgb = shade(hex(body[1]), 0.7);
  for (let i = 0; i < 7; i += 1) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    const r = i % 2 === 0 ? 0.06 : 0.04;
    // 有棱角的碎块（八面体），不是圆球。
    kit.octa(Math.sin(a) * (0.6 + (i % 3) * 0.14), 0.1 + (i % 2) * 0.34, Math.cos(a) * (0.6 + (i % 3) * 0.14), r, r * 0.7, r * 1.3, main, light);
  }
  return kit;
}

/** 贴地的光环：往里淡出的环带 + 一条细的外沿（第 5 轮返修：外沿从 7% 半径收到 3%、透明度降三成，“变强了”的环不再是一圈粗荧光）。半径 1。 */
function groundRing(kit: MeshKit, color: Rgb, rim: Rgb): void {
  const sides = 40;
  flatBand(kit, 0, 0.1, 0, 0.86, 0.97, sides, color, 0, color, 0.2);
  flatBand(kit, 0, 0.1, 0, 0.97, 1, sides, rim, 0.7, rim, 0.6);
  flatBand(kit, 0, 0.1, 0, 1, 1.03, sides, color, 0.2, color, 0);
}

/**
 * 钢刃回旋：一道扩散的细刃痕（暖钢色，里侧很快淡没）+ 六道顺着圈甩出去的刃光（整圈会转，看得出是“卷起来”的）。
 * 第 5 轮返修：原来是一圈很宽的纯白环，是画面里最亮的东西；现在外沿只有 3 厘米宽、不到泛光阈值。
 */
export function whirlKit(): MeshKit {
  const kit = new MeshKit();
  const color: Rgb = shade(hex('#a89c8a'), 0.8);
  const hot: Rgb = shade(hex(FX.hitHot), 0.95);
  const sides = 40;
  flatBand(kit, 0, 0.1, 0, 0.9, 0.97, sides, color, 0, color, 0.22);
  flatBand(kit, 0, 0.1, 0, 0.97, 1, sides, hot, 0.6, hot, 0.5);
  flatBand(kit, 0, 0.1, 0, 1, 1.03, sides, color, 0.2, color, 0);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    flatDrop(kit, Math.sin(a) * 0.84, 0.14, Math.cos(a) * 0.84, a + Math.PI / 2 + 0.25, 0.5, 0.045, hot, 0.7, color, 0);
  }
  return kit;
}

/**
 * “变强了”的地面光环 / 大冲击环：一圈光环 + 环上均匀分布的四角小星。
 * strength = 亮度（顶点色只有亮度，颜色交给品质材质）；stars = 几颗星；starSize = 星的大小（环半径为 1 时）。
 */
export function haloKit(strength: number, stars: number, starSize: number): MeshKit {
  const kit = new MeshKit();
  groundRing(kit, gray(strength), gray(strength * 1.3));
  for (let i = 0; i < stars; i += 1) {
    const a = (i / stars) * Math.PI * 2;
    flatStar(kit, Math.sin(a) * 0.97, 0.13, Math.cos(a) * 0.97, 2, starSize, starSize * 0.22, gray(strength * 1.5), 1, gray(strength * 1.1), 0.8, a);
  }
  return kit;
}

/** 冲刺 / 倒地的烟团：四颗半透明的圆球，下暗上亮。球分得细（轮廓是圆的，不是多边形）。 */
export function puffKit(): MeshKit {
  const kit = new MeshKit();
  const low: Rgb = shade(hex(FX.dust), 0.45);
  const high: Rgb = shade(hex(FX.dust), 0.85);
  kit.ball(0, 0, 0, 0.58, 0.5, 0.58, low, high, 18, 9);
  kit.ball(0.45, 0.2, 0.1, 0.36, 0.32, 0.36, low, high, 14, 7);
  kit.ball(-0.4, 0.1, -0.2, 0.32, 0.3, 0.32, low, high, 14, 7);
  kit.ball(0.05, 0.42, -0.1, 0.3, 0.28, 0.3, low, high, 14, 7);
  // 半透明材质读顶点色里的透明度：烟团整体半透明。
  for (let i = 3; i < kit.colors.length; i += 4) kit.colors[i] = 0.3;
  return kit;
}

/**
 * 刀光：朝 +Z 的一道细长的弧形刃痕（张角约 125°，最宽处只有半径的四分之一），半径 1，贴着水平面。
 * 外沿是最亮的一条边，往里很快淡出，两头收尖。浅灰（颜色交给品质材质；没有武器时配白色半透明材质，是一道淡淡的钢灰色）。
 * 第 5 轮返修：原来最宽处是半径的四分之三、近乎不透明的白，实战里每砍一下都是一大块白月牙盖在怪身上。
 */
export function slashKit(): MeshKit {
  const kit = new MeshKit();
  const segments = 14;
  const spread = (125 * Math.PI) / 180;
  const first = kit.vertexCount;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const a = (t - 0.5) * spread;
    const width = 0.26 * Math.pow(Math.sin(t * Math.PI), 0.9);
    const solid = Math.sqrt(Math.sin(t * Math.PI));
    const s = Math.sin(a), c = Math.cos(a);
    for (const [r, v, alpha] of [[1 - width, 0.7, 0], [1 - width * 0.35, 0.85, 0.4 * solid], [1, 1.15, 0.8 * solid], [1 + 0.04 * solid, 0.9, 0]] as const) {
      kit.vert([s * r, 0, c * r], UP, gray(v), alpha);
    }
  }
  for (let i = 0; i < segments; i += 1) {
    const a = first + i * 4, b = a + 4;
    for (let k = 0; k < 3; k += 1) kit.indices.push(a + k, b + k, b + k + 1, a + k, b + k + 1, a + k + 1);
  }
  return kit;
}

/** 光柱里往上升的光条有几根。 */
export const PILLAR_STREAKS = 7;

/**
 * “变强了”的光柱：脚下一圈往外淡出的光 + 围着人往上升的几根细光条（半径 1、高 1，用缩放拉高；底部亮、往上淡出）。
 * 故意不做成一整圈光幕、中间也没有芯：光幕是半透明的，一整圈罩下来会把里面的人洗成一个发光的影子；
 * 光条之间留着空，人的脸、装备的颜色和描边都还看得见。
 */
export function pillarKit(): MeshKit {
  const kit = new MeshKit();
  flatBand(kit, 0, 0, 0, 0.9, 1.05, 24, gray(1), 0, gray(1.2), 0.5);
  flatBand(kit, 0, 0, 0, 1.05, 1.45, 24, gray(1.2), 0.5, gray(1), 0);
  for (let i = 0; i < PILLAR_STREAKS; i += 1) {
    const a = (i / PILLAR_STREAKS) * Math.PI * 2;
    // 一高一矮交替；每根是一片朝外的窄梯形，上窄下宽。
    const top = i % 2 === 0 ? 1 : 0.62;
    const half = 0.09;
    const base = kit.vertexCount;
    const at = (da: number, y: number, r: number): Vec3 => [Math.sin(a + da) * r, y, Math.cos(a + da) * r];
    const out: Vec3 = [Math.sin(a), 0, Math.cos(a)];
    kit.vert(at(-half, 0, 1), out, gray(1.4), 0.75);
    kit.vert(at(half, 0, 1), out, gray(1.4), 0.75);
    kit.vert(at(half * 0.5, top * 0.55, 1), out, gray(1.2), 0.4);
    kit.vert(at(-half * 0.5, top * 0.55, 1), out, gray(1.2), 0.4);
    kit.vert(at(0, top, 1), out, gray(1), 0);
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3, base + 3, base + 2, base + 4);
  }
  return kit;
}

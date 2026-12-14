/**
 * 掉落物 / 遗物用到的网格（纯数据，用代码拼出来）。第 5 轮：写实比例的占位造型（原创设计），没有描边。
 *  - 四个部位的散件（长剑、铁盔、胸甲、胫甲靴）：受光的金属（钢灰掺品质色 + 一点品质色微光，材质 lootGem），顶点色只做明暗；
 *  - 普通光柱（颜色交给品质材质）和烬冠档的金 / 余烬光柱（不用额外材质）；光柱很细，立在图标身后 0.3 米，不罩住图标；
 *    光柱的网格里自带：脚下一块半透明的深褐圆垫、一圈细的品质色环、中间一条细芯。不多占实体；
 *  - 烬冠档的图标和小宝石是“下余烬红、上金”的两色渐变（按高度分层染色的网格），不是彩虹；
 *  - 遗物：一个鼓鼓的朱红布袋，扎着金绳、打着补丁，和“单件装备的小图标”明显不是一种东西；
 *  - 遗物的光环（贴地的一圈亮环 + 小星，没有立起来的筒）和代表“包里还有几件”的小宝石；
 *  - 够得着的那一件脚下的提示圈。
 *
 * 散件 / 宝石配的 lootGem 是受光的金属材质，顶点色 0.22～1 只做明暗（高光点 1.5）；“这是哪一档”主要靠光柱、脚下的光环和 HUD 标签。
 * 烬冠档的散件仍然是不受光 × 顶点色（lootRainbow）。
 */
import { flatBand, flatDisc, flatStar } from './fx-shapes.ts';
import { hex, MeshKit, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { FX, HERO, INK, PROPS } from './palette.ts';

const UP: Vec3 = [0, 1, 0];
/**
 * 烬冠档（最高档）的配色：从暗余烬红烧到金、再到炽白的一道“余烬 → 金”渐变（从下到上）。
 * 第 5 轮返修：以前是七道彩虹色（规则层的 RAINBOW_COLORS；它现在也改成了余烬 → 金，给 HUD 的流动色用），在写实的画面里是最“糖果”的一样东西；
 * 画面层改成和题材同名的“烬 + 冠（金）”，仍然是八档里唯一的多色、唯一会流动的。
 */
export const EMBER_CROWN_COLORS = ['#6e1c0e', '#b23a16', '#de7a22', '#efb445', '#f6dc8a'] as const;
const gray = (v: number): Rgb => [v, v, v];

/** 图标的明暗（乘在品质色 × 5 上）。 */
const ICON_LO = gray(0.5);
const ICON_MID = gray(0.75);
const ICON_HI = gray(1);
const ICON_DARK = gray(0.22);
const ICON_GLINT = gray(1.5);

/** 四个部位的小图标：剑、盔、甲、靴（下标同 SLOTS）。原点在图标中心，正面朝 +Z，约 0.8～1.2 米高。 */
export function iconKits(): MeshKit[] {
  // 剑：细长的扁剑身（带一道血槽的暗线）+ 十字护手 + 握柄 + 配重球。剑尖朝上。
  const sword = new MeshKit();
  sword.ball(0, 0.22, 0, 0.075, 0.5, 0.022, ICON_LO, ICON_HI, 8, 6, 1.6);
  sword.box(0, -0.27, 0, 0.36, 0.05, 0.06, ICON_MID);
  sword.lathe(0, 0, 0, [[0.03, -0.5], [0.026, -0.3]], ICON_DARK, ICON_DARK, 6);
  sword.ball(0, -0.54, 0, 0.055, 0.055, 0.055, ICON_MID, ICON_HI, 6, 4);
  for (const side of [-1, 1] as const) sword.ball(0, 0.26, 0.024 * side, 0.014, 0.36, 0.006, ICON_GLINT, ICON_GLINT, 5, 3);

  // 盔：圆顶铁盔 + 盔沿 + 护鼻 + 两片护颊 + 盔顶一道脊。
  const helmet = new MeshKit();
  helmet.lathe(0, 0, 0, [[0.34, -0.06], [0.35, 0.08], [0.3, 0.25], [0.18, 0.36], [0, 0.4]], ICON_LO, ICON_HI, 10);
  helmet.lathe(0, 0, 0, [[0.34, -0.1], [0.38, -0.08], [0.38, -0.02], [0.34, 0]], ICON_DARK, ICON_MID, 10);
  helmet.box(0, -0.12, 0.34, 0.07, 0.3, 0.04, ICON_MID);
  for (const side of [-1, 1] as const) helmet.ball(0.3 * side, -0.2, 0.08, 0.05, 0.16, 0.16, ICON_LO, ICON_MID, 6, 4, 1.6);
  helmet.ball(0, 0.38, -0.02, 0.03, 0.06, 0.26, ICON_MID, ICON_HI, 6, 4);
  helmet.ball(-0.14, 0.24, 0.2, 0.07, 0.04, 0.04, ICON_GLINT, ICON_GLINT, 6, 3);

  // 甲：收腰的胸甲 + 两片叠层肩甲 + 腰带 + 领口，胸口一道棱。
  const armor = new MeshKit();
  armor.lathe(0, 0, 0, [[0.2, -0.4], [0.27, -0.36], [0.25, -0.2], [0.3, 0.02], [0.35, 0.2], [0.3, 0.32], [0.14, 0.38]], ICON_LO, ICON_HI, 10);
  for (const side of [-1, 1] as const) {
    armor.ball(0.38 * side, 0.24, 0, 0.16, 0.1, 0.19, ICON_MID, ICON_HI, 6, 4, 1.4);
    armor.ball(0.44 * side, 0.12, 0, 0.11, 0.08, 0.16, ICON_LO, ICON_MID, 6, 4, 1.4);
  }
  armor.lathe(0, 0, 0, [[0.26, -0.26], [0.285, -0.24], [0.285, -0.18], [0.26, -0.16]], ICON_DARK, ICON_DARK, 10);
  armor.ball(0, 0.36, 0, 0.13, 0.04, 0.12, ICON_DARK, ICON_DARK, 6, 3);
  for (const side of [-1, 1] as const) armor.ball(0, 0.06, 0.31 * side, 0.03, 0.2, 0.02, ICON_GLINT, ICON_GLINT, 5, 3);

  // 靴：一双带护膝的胫甲靴。
  const boots = new MeshKit();
  for (const side of [-1, 1] as const) {
    const x = 0.16 * side;
    boots.lathe(x, 0, -0.05, [[0.1, -0.22], [0.1, 0.0], [0.12, 0.26], [0.09, 0.32]], ICON_LO, ICON_HI, 7);
    boots.ball(x, 0.27, 0.04, 0.09, 0.08, 0.07, ICON_MID, ICON_HI, 6, 3);
    boots.ball(x, -0.25, 0.07, 0.1, 0.08, 0.24, ICON_LO, ICON_MID, 7, 4, 1.5);
    boots.ball(x, -0.32, 0.07, 0.11, 0.03, 0.25, ICON_DARK, ICON_DARK, 6, 3, 2);
  }
  for (const side of [-1, 1] as const) boots.ball(0.16 * side, -0.2, 0.26, 0.04, 0.03, 0.05, ICON_GLINT, ICON_GLINT, 5, 3);
  return [sword, helmet, armor, boots];
}

/**
 * 烬冠档的图标（函数名是旧的）：形状和普通图标一样，颜色按高度从暗余烬红烧到金（EMBER_CROWN_COLORS，从下到上），高光点是暖白。
 * 配白色不受光 × 顶点色的单面材质（lootRainbow）。和任何一档单色品质都不会混：只有它是“下红上金”的两色。
 */
export function rainbowIconKits(): MeshKit[] {
  return iconKits().map((kit) => rainbowTint(kit, 0.95));
}

/** 把“只有明暗”的网格染成按高度分层的“余烬 → 金”（见 rainbowIconKits）。gain = 明暗乘多少。 */
function rainbowTint(kit: MeshKit, gain: number): MeshKit {
  const hues = EMBER_CROWN_COLORS.map((c) => hex(c));
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < kit.positions.length; i += 3) {
    lo = Math.min(lo, kit.positions[i]!);
    hi = Math.max(hi, kit.positions[i]!);
  }
  const span = Math.max(1e-6, hi - lo);
  for (let v = 0; v < kit.vertexCount; v += 1) {
    const g = kit.colors[v * 4]! * gain;
    // 高光点保持白色；其余按高度取色（相邻两色之间平滑过渡）。
    if (kit.colors[v * 4]! > 1.2) {
      kit.colors[v * 4] = kit.colors[v * 4 + 1] = kit.colors[v * 4 + 2] = g;
      continue;
    }
    const t = ((kit.positions[v * 3 + 1]! - lo) / span) * (hues.length - 1);
    const i = Math.min(hues.length - 2, Math.floor(t));
    const k = t - i;
    const a = hues[i]!, b = hues[i + 1]!;
    for (let c = 0; c < 3; c += 1) kit.colors[v * 4 + c] = (a[c]! + (b[c]! - a[c]!) * k) * g;
  }
  return kit;
}

/** 光柱的基础高度（米）：实际高度 = 它 × rarity-look.ts 的 BEAM_HEIGHT[品质]。 */
export const BEAM_BASE_HEIGHT = 4;
/** 地面光斑离地多高（米；光柱竖向会被拉长，所以这里给得很低）。 */
const GLOW_LIFT = 0.04;
/** 光柱底部的半径、地面光斑（四角星）的尖端 / 凹处半径（米，再乘 BEAM_WIDTH[品质]）。 */
const BEAM_RADIUS = 0.13;
/** 光柱立在图标身后多远（米，+Z = 远离镜头）：半透明的光柱不再罩在图标前面把它染成一块果冻。 */
export const BEAM_BACK = 0.3;
const GLOW_TIP = 0.8;
const GLOW_NOTCH = 0.64;
const GLOW_MID = 0.42;

/** 脚下墨色圆垫的半径（米，再乘 BEAM_WIDTH[品质]）。 */
export const LOOT_PAD_RADIUS = 0.4;

/**
 * 脚下的墨色圆垫 + 地面光斑：正中是一块实心的墨色圆垫（不管地面是什么颜色，图标都有一块深色的底衬着），
 * 圆垫外一圈亮色的边，再淡出成一个圆角的四角星。
 * 在和品质色撞色的地面上（粗铁在龙眠王座、翠铜绿在草地、辉金在沙地、霜银 / 紫晶在废堡），靠这块“墨垫 + 亮边”把掉落物托出来。
 * colorAt(i) = 第 i 个方向（共 16 个）上亮圈的颜色。
 */
function groundGlow(kit: MeshKit, colorAt: (i: number) => Rgb): void {
  // 圆垫是暖的深褐（和全场的暗部同色），半透明：像一小块影子，不是一个黑洞。
  const dark: Rgb = [0.011, 0.009, 0.007];
  const sides = 16;
  const centre = kit.vert([0, GLOW_LIFT, 0], UP, dark, 0.5);
  const ring = (radiusAt: (i: number) => number, color: (i: number) => Rgb, alpha: number): number => {
    const first = kit.vertexCount;
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2, r = radiusAt(i);
      kit.vert([Math.sin(a) * r, GLOW_LIFT, Math.cos(a) * r], UP, color(i), alpha);
    }
    return first;
  };
  const pad = ring(() => LOOT_PAD_RADIUS, () => dark, 0.4);
  // 品质色的环：细（3.5 厘米）、亮度减半，外面只带一圈很淡的晕。
  const lit = ring(() => LOOT_PAD_RADIUS + 0.035, (i) => shade(colorAt(i), 0.55), 0.8);
  const mid = ring(() => GLOW_MID + 0.1, (i) => shade(colorAt(i), 0.5), 0.2);
  // 四角星：尖在 0° / 90° / 180° / 270°。
  const rim = ring((i) => GLOW_NOTCH + (GLOW_TIP - GLOW_NOTCH) * Math.max(0, Math.cos((i / sides) * Math.PI * 4)) ** 2, () => [0, 0, 0], 0);
  for (let i = 0; i < sides; i += 1) {
    const j = (i + 1) % sides;
    kit.indices.push(centre, pad + i, pad + j);
    for (const [a, b] of [[pad, lit], [lit, mid], [mid, rim]] as const) kit.indices.push(a + i, b + i, b + j, a + i, b + j, a + j);
  }
}

/** 光柱的筒：底粗顶细，底部实、往上变淡，最上面三分之一淡到完全看不见（不会在画面上顶到 HUD）。colorAt(i) = 第 i 条棱的颜色。 */
function beamTube(kit: MeshKit, sides: number, colorAt: (i: number) => Rgb): void {
  const first = kit.vertexCount;
  const layers: readonly (readonly [number, number, number])[] = [[0, 1, 0.42], [0.35, 0.7, 0.24], [0.68, 0.5, 0.07], [1, 0.4, 0]];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2;
    const s = Math.sin(a), c = Math.cos(a);
    for (const [h, r, alpha] of layers) kit.vert([s * BEAM_RADIUS * r, BEAM_BASE_HEIGHT * h, BEAM_BACK + c * BEAM_RADIUS * r], [s, 0, c], colorAt(i), alpha);
  }
  const n = layers.length;
  for (let i = 0; i < sides; i += 1) {
    const a = first + i * n, b = first + ((i + 1) % sides) * n;
    for (let l = 0; l + 1 < n; l += 1) kit.indices.push(a + l, b + l, b + l + 1, a + l, b + l + 1, a + l + 1);
  }
}

/** 光柱中间的亮芯：一片正对镜头（镜头固定朝北）的细长薄片，到六成高就淡没了；crossed = 再加一片垂直的（会转的七彩光柱用）。 */
function beamCore(kit: MeshKit, color: Rgb, crossed: boolean): void {
  const w = 0.035;
  const planes: readonly Vec3[] = crossed ? [[1, 0, 0], [0, 0, 1]] : [[1, 0, 0]];
  for (const [dx, , dz] of planes) {
    const base = kit.vertexCount;
    kit.vert([-dx * w, 0, BEAM_BACK - dz * w], UP, color, 0.7);
    kit.vert([dx * w, 0, BEAM_BACK + dz * w], UP, color, 0.7);
    kit.vert([dx * w * 0.4, BEAM_BASE_HEIGHT * 0.6, BEAM_BACK + dz * w * 0.4], UP, color, 0);
    kit.vert([-dx * w * 0.4, BEAM_BASE_HEIGHT * 0.6, BEAM_BACK - dz * w * 0.4], UP, color, 0);
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/** 普通光柱：墨色圆垫 + 四角星光斑 + 圆筒 + 亮芯。白色（颜色交给品质材质，芯只是更亮）。 */
export function beamKit(): MeshKit {
  const kit = new MeshKit();
  groundGlow(kit, () => gray(1));
  beamTube(kit, 5, () => gray(1));
  beamCore(kit, gray(1.7), false);
  return kit;
}

/**
 * 烬冠档的光柱（函数名是旧的）：六个面在“金”和“余烬红”之间交替，中间一根暖白的芯；脚下的环是金和余烬一段一段相间。
 * 配“白色半透明 × 顶点色”的材质；不绕竖轴转（光柱立在图标身后，转起来会扫到图标前面），靠呼吸的粗细显出“在烧”。
 */
export function rainbowBeamKit(): MeshKit {
  const kit = new MeshKit();
  const sides = 6;
  const gold = shade(hex(EMBER_CROWN_COLORS[3]), 1.5), ember = shade(hex(EMBER_CROWN_COLORS[1]), 1.6);
  const hue = (i: number): Rgb => (i % 2 === 0 ? gold : ember);
  // 地面的环有 16 个方向：每两个方向换一次，一圈是八段金 / 余烬相间。
  groundGlow(kit, (i) => shade(hue(Math.floor(i / 2)), 1.5));
  beamTube(kit, sides, hue);
  beamCore(kit, shade(hex(FX.hitHot), 1.8), true);
  return kit;
}

/**
 * 遗物：倒下的战士留下的行装——一个鼓鼓的皮背囊（翻盖、两条扣带、顶上一卷铺盖），后面斜插着一把长剑，侧面靠着一面褪色绯红的圆盾。
 * 脚底在 y = 0，约 1.2 米高。配受光的顶点色材质，没有描边。和“单件装备的小图标”明显不是一种东西。
 */
export function bagKit(): MeshKit {
  const kit = new MeshKit();
  const [redDark, red] = PROPS.pillarRed.map((c) => hex(c)) as [Rgb, Rgb, Rgb];
  const [goldDark, gold, goldLight] = PROPS.gold.map((c) => hex(c)) as [Rgb, Rgb, Rgb];
  const [woodDark, wood, woodLight] = HERO.wood.map((c) => hex(c)) as [Rgb, Rgb, Rgb];
  const [ironDark, iron, ironLight] = PROPS.rock.map((c) => hex(c)) as [Rgb, Rgb, Rgb];
  const canvas = hex(HERO.cloth[2]);
  // 背囊：鼓鼓的皮囊 + 翻盖 + 两条扣带和铜扣，顶上横着一卷铺盖。
  kit.ball(0, 0.34, 0, 0.44, 0.35, 0.36, woodDark, wood, 10, 6, 1.5);
  kit.ball(0, 0.56, 0.05, 0.42, 0.16, 0.34, wood, woodLight, 10, 4, 1.6);
  for (const side of [-1, 1] as const) {
    kit.box(0.17 * side, 0.4, 0.345, 0.07, 0.4, 0.03, shade(woodDark, 0.7));
    kit.octa(0.17 * side, 0.36, 0.37, 0.05, 0.05, 0.02, gold, goldLight);
  }
  kit.lathe(0, 0.78, -0.02, [[0, -0.42], [0.13, -0.4], [0.14, 0.4], [0, 0.42]], shade(canvas, 0.6), canvas, 8, 'z');
  kit.lathe(0, 0.78, -0.02, [[0.15, -0.2], [0.155, -0.14]], goldDark, goldDark, 8, 'z');
  kit.lathe(0, 0.78, -0.02, [[0.15, 0.14], [0.155, 0.2]], goldDark, goldDark, 8, 'z');
  // 斜插在背囊后面的长剑（剑柄朝上）。
  const sword = new MeshKit();
  sword.ball(0, 0.1, 0, 0.055, 0.62, 0.018, ironDark, ironLight, 6, 5, 1.6);
  sword.box(0, 0.76, 0, 0.3, 0.05, 0.05, goldDark);
  sword.lathe(0, 0, 0, [[0.025, 0.78], [0.028, 0.98]], woodDark, wood, 6);
  sword.ball(0, 1.02, 0, 0.05, 0.05, 0.05, gold, goldLight, 6, 3);
  const tilt = 0.5;
  for (let i = 0; i < sword.positions.length; i += 3) {
    const x = sword.positions[i]!, y = sword.positions[i + 1]!;
    sword.positions[i] = x * Math.cos(tilt) + y * Math.sin(tilt);
    sword.positions[i + 1] = -x * Math.sin(tilt) + y * Math.cos(tilt);
    const nx = sword.normals[i]!, ny = sword.normals[i + 1]!;
    sword.normals[i] = nx * Math.cos(tilt) + ny * Math.sin(tilt);
    sword.normals[i + 1] = -nx * Math.sin(tilt) + ny * Math.cos(tilt);
  }
  kit.append(sword, { x: -0.3, y: 0.28, z: -0.3 });
  // 靠在背囊一侧的圆盾：褪色绯红的盾面、铁箍、铁盾钮。
  const shield = new MeshKit();
  shield.ball(0, 0, 0, 0.36, 0.36, 0.05, redDark, red, 12, 5, 1.2);
  shield.lathe(0, 0, 0, [[0.34, -0.035], [0.39, 0], [0.34, 0.035]], ironDark, iron, 12, 'z');
  shield.ball(0, 0, 0.05, 0.09, 0.09, 0.06, iron, ironLight, 6, 3);
  kit.append(shield, { x: 0.36, y: 0.36, z: 0.26, yaw: 0.9 });
  return kit;
}

/** 遗物光环的竖向倍数（光环是平的，这个数只是保留给 bag-view.ts 的缩放用）。 */
export const BAG_GLOW_HEIGHT = 1.1;

/**
 * 遗物的光环：贴地的一圈亮环（里外都淡出）+ 环上六颗一大一小的四角小星。半径 1。
 * 白色（颜色交给品质材质）。以前这里是一圈立起来的光筒，半透明的筒壁是一块块平面，盖在圆滚滚的袋子上很扎眼，所以改成全贴地的。
 */
export function bagGlowKit(): MeshKit {
  const kit = new MeshKit();
  const sides = 28;
  flatBand(kit, 0, 0, 0, 0.62, 0.92, sides, gray(0.9), 0, gray(1), 0.4);
  flatBand(kit, 0, 0, 0, 0.92, 1.02, sides, gray(1.3), 0.95, gray(1.3), 0.95);
  flatBand(kit, 0, 0, 0, 1.02, 1.22, sides, gray(1), 0.4, gray(0.9), 0);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const size = i % 2 === 0 ? 0.2 : 0.13;
    flatStar(kit, Math.sin(a) * 1.16, 0.02, Math.cos(a) * 1.16, 2, size, size * 0.22, gray(1.8), 1, gray(1.1), 0.8, a);
  }
  return kit;
}

/** 遗物上方的小宝石：一颗 = 包里还有一件（颜色 = 那件的品质）。切面钻石形 + 高光点，没有描边。 */
export function gemKit(): MeshKit {
  const kit = new MeshKit();
  kit.lathe(0, 0, 0, [[0, -0.22], [0.1, -0.1], [0.17, 0.03], [0.12, 0.15], [0, 0.19]], gray(0.5), gray(1), 8);
  kit.ball(0.06, 0.1, 0.1, 0.04, 0.035, 0.03, ICON_GLINT, ICON_GLINT, 5, 3);
  return kit;
}

/** 烬冠档的小宝石：下余烬红、上金（配白色不受光 × 顶点色的材质，见 rainbowIconKits）。 */
export function rainbowGemKit(): MeshKit {
  return rainbowTint(gemKit(), 0.95);
}

/**
 * 够得着的那一件脚下的提示圈：一圈带墨色衬底的细金环 + 四个朝里的小箭头（“就是这个，按 F”）。半径 1，贴地。
 * 配“白色半透明 × 顶点色”的材质。墨色衬底让它在浅色的龙眠王座 / 沙地上也看得清。
 */
export function reachRingKit(): MeshKit {
  const kit = new MeshKit();
  const ink = hex(INK);
  // 第 5 轮返修：金色压到泛光阈值上下、环宽减半（原来是一圈 ×3 的白热粗环，比画面里任何东西都亮）。
  const gold: Rgb = shade(hex(FX.levelUp), 1.15);
  const hot: Rgb = shade(hex(FX.hitHot), 1.3);
  const sides = 32;
  flatBand(kit, 0, 0, 0, 0.82, 1.04, sides, ink, 0.5, ink, 0.5);
  flatBand(kit, 0, 0.012, 0, 0.88, 0.93, sides, gold, 0.9, hot, 0.95);
  flatBand(kit, 0, 0.012, 0, 0.93, 0.98, sides, hot, 0.95, gold, 0.9);
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const at = (da: number, r: number, y: number): Vec3 => [Math.sin(a + da) * r, y, Math.cos(a + da) * r];
    kit.tri(at(0, 0.5, 0.006), at(-0.2, 0.8, 0.006), at(0.2, 0.8, 0.006), ink, UP, 0.5);
    kit.tri(at(0, 0.58, 0.016), at(-0.12, 0.78, 0.016), at(0.12, 0.78, 0.016), hot, UP, 0.9);
  }
  // 中心一片很淡的光，把要捡的东西脚下托亮一点。
  flatDisc(kit, 0, 0.004, 0, 0.8, 16, gold, 0.07, gold, 0.01);
  return kit;
}

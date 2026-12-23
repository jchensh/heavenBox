/**
 * 地面装饰：草丛、野花、碎石、落叶、矮灌木、蘑菇，外加贴地的色斑和小路。纯装饰，没有碰撞（规则层不知道它们），所以都很矮（不到 1 米）。
 * 位置由坐标哈希决定（和对局种子无关），只是躲开石头和废墟（不然会从石头里戳出来）。
 * 第 5 轮（西方史诗奇幻 / 手绘写实）：都是低饱和的大地色，不抢角色和掉落物；草是细长的一丛，花很小、很少。
 * 按环带换内容：外环古林是密的草丛、蕨一样的灌木、零星的野花和暗红的蘑菇；中环原野是成片的高枯草、落叶、暖色碎石；
 * 内环废堡是石缝里的苔草、冷色碎石和瓦砾，偶尔一小簇符文水晶（受光，不发光）；王座上什么都不放（那里是首领战的场地，要干净）。
 * 第 5 轮返修：原来空着的格子里多了两样东西——露出地面的老树根 / 枯枝、倒塌的墙留下的散落方石（原野和废堡的空地因此密了三成左右）。
 * 候选位置的间距没动（3.6 米）：试过加密到 3.4 米，最密的一块会到 5.97 万个三角形，超出每块 5.6 万的预算。
 * 另外三样让画面“不空”：
 *  - 色斑：两三个椭圆叠成的一团，外圈一道浅边、里面是主色；颜色有四种（这一环的深 / 浅 + 两种不同色相的点缀），像一笔笔铺上去的底色；
 *  - 小路：从王座通向地图边的五条弯弯曲曲的土路（一串连起来的圆片），告诉人“往里走是中心”；
 *  - 每棵树、每块石头脚下再围一小圈东西（灌木、蘑菇、草、碎石），树和石头不是孤零零地戳在平地上。
 * 色斑和小路是沿着地形三角面切出来的贴花（ground-patch.ts），和地面处处平行，不会抢深度。
 * 全图分成 4×4 块，每块拼成一个带顶点色的网格（用 scenery 材质，一块一次绘制）。
 */
import { MAP_RADIUS } from '../sim/config.ts';
import type { Obstacle } from '../sim/types.ts';
import { chain } from './actor-parts.ts';
import { addDecal, ellipseOutline, type Point2 } from './ground-patch.ts';
import { hex, MeshKit, mix, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { GROUND, GROUND_ALT, PATH, PROPS } from './palette.ts';
import { GROUND_GAIN, groundRing, hash2, RING_ARENA, type HeightField } from './terrain-mesh.ts';

/** 装饰分成几乘几块。 */
export const DECOR_GRID = 4;
/** 每隔这么多米一个候选位置（位置在格子里再随机偏一点），每格最多放一件。 */
const SPACING = 3.6;

export type Tone = readonly [Rgb, Rgb, Rgb];
export const tone = (t: readonly [string, string, string]): Tone => [hex(t[0]), hex(t[1]), hex(t[2])];
export const GRASS = tone(PROPS.grassTuft);
/** 原野上的枯草：暖色石头的亮色到秋叶的金黄。 */
export const DRY_GRASS: Tone = [hex(GROUND[1].dark), hex(PROPS.rockWarm[2]), hex(PROPS.leafAutumn[2])];
/** 三种花色：暗红、黄、白（都是低饱和的）。 */
const PETALS: readonly Rgb[] = PROPS.flower.map((c) => hex(c));
const FLOWER_CORE = hex(GROUND[0].accent);
const FLOWER_CORE_DARK = hex(PROPS.leafAutumn[1]);
const LEAF_SCRAP = hex(GROUND[1].accent);
export const PEBBLE: readonly Tone[] = [tone(PROPS.rock), tone(PROPS.rockWarm), tone(PROPS.rock)];
const CRYSTAL = tone(PROPS.crystal);
export const BUSH = tone(PROPS.bush);
const BUSH_AUTUMN = tone(PROPS.leafAutumn);
const MUSHROOM = tone(PROPS.mushroom);
/** 废堡石缝里的苔草：这一环地面的点缀色（灰绿），从暗到亮。 */
export const MOSS_GRASS: Tone = [shade(hex(GROUND[2].accent), 0.55), hex(GROUND[2].accent), mix(hex(GROUND[2].accent), hex(PROPS.grassTuft[2]), 0.5)];
/** 废堡的瓦砾：风化石灰岩的碎块。 */
export const RUBBLE: Tone = [shade(hex(PROPS.marble[0]), 0.7), shade(hex(PROPS.marble[1]), 0.72), shade(hex(PROPS.marble[2]), 0.72)];
/** 露出地面的树根 / 枯枝：树干的颜色。 */
export const TRUNK = tone(PROPS.trunk);
/** 贴地色斑的间距（米）。 */
const PATCH_SPACING = 12;
/** 色斑外圈、内芯、小路各抬高多少（米）：三层互相差 1.5 厘米，都在脚下软阴影（0.07）的下面。 */
export const PATCH_RIM_LIFT = 0.02;
export const PATCH_CORE_LIFT = 0.035;
export const PATH_LIFT = 0.05;
const dim = (c: string): Rgb => shade(hex(c), GROUND_GAIN);
/**
 * 每一环四种色斑：[这一环的深色, 浅色, 点缀 A, 点缀 B]（点缀是不同色相的第二组颜色，见 palette.ts 的 GROUND_ALT）。
 * 深 / 浅两种落在这一环地面色的明暗范围里；点缀和主色各掺一半，不会跳得比角色还显眼。
 */
export const PATCH_TONES: readonly (readonly Rgb[])[] = GROUND.slice(0, 3).map((g, ring) => [
  mix(dim(g.base), dim(g.dark), 0.5),
  mix(dim(g.base), dim(g.light), 0.45),
  mix(dim(g.base), dim(GROUND_ALT[ring]![0]), 0.32),
  mix(dim(g.base), dim(GROUND_ALT[ring]![1]), 0.36),
]);
export const RING_BASE: readonly Rgb[] = GROUND.slice(0, 3).map((g) => dim(g.base));
export const PATH_TONES: readonly Rgb[] = PATH.map((c, ring) => mix(dim(c), RING_BASE[ring]!, 0.25));
/** 小路：几条、每隔多少米一个圆片、圆片的半径（米）。 */
export const PATH_COUNT = 5;
const PATH_STEP = 1.6;
const PATH_RADIUS = 1.25;

/**
 * 一丛草：三到五片细长的叶子，从中心向外歪。每片是一个三棱的尖锥（封闭的，从哪边看都有面）。
 * 法线故意偏向正上方：草叶和地面一样受光，不会一半亮一半黑。
 */
export function addTuft(kit: MeshKit, x: number, y: number, z: number, rnd: number, color: Tone, scale = 1): void {
  const blades = 3 + Math.floor(rnd * 2.99);
  for (let b = 0; b < blades; b += 1) {
    const k = hash2(Math.round(x * 9) + b * 31, Math.round(z * 9) - b * 17);
    const a = rnd * Math.PI * 2 + (b / blades) * Math.PI * 2;
    const sin = Math.sin(a), cos = Math.cos(a);
    const h = (0.3 + k * 0.24) * scale, w = 0.07 * scale, lean = (0.12 + k * 0.2) * scale;
    const bx = x + sin * (0.08 + k * 0.1) * scale, bz = z + cos * (0.08 + k * 0.1) * scale;
    const first = kit.vertexCount;
    for (let i = 0; i < 3; i += 1) {
      const u = a + (i / 3) * Math.PI * 2;
      kit.vert([bx + Math.sin(u) * w, y - 0.06, bz + Math.cos(u) * w], [Math.sin(u) * 0.5, 0.85, Math.cos(u) * 0.5], color[0]);
    }
    kit.vert([bx + sin * lean, y + h, bz + cos * lean], [sin * 0.3, 1, cos * 0.3], mix(color[1], color[2], 0.15 + k * 0.45));
    // 三个侧面；按 (i, i+1, 尖) 的顺序面朝外（world-look.test 核对过没有翻反的面）。
    for (let i = 0; i < 3; i += 1) kit.indices.push(first + i, first + ((i + 1) % 3), first + 3);
  }
}

/**
 * 一朵贴地的小花：五片圆头花瓣摊成一圈（一整片微微鼓起的扇面，花瓣之间有凹口）+ 一颗鼓出来的花芯。俯视看是一朵带芯的小花。
 * 镜头永远在高处，所以花瓣不用做成一颗颗球：一片扇面的三角形数只有原来的三分之一。
 */
export function addFlower(kit: MeshKit, x: number, y: number, z: number, kind: number, scale = 1): void {
  // 写实比例下花很小：整体再缩到六成半。
  const size = scale * 0.65;
  const petal = PETALS[kind % PETALS.length]!;
  // 黄花用橙色的芯，其他用黄芯。
  const core = kind % PETALS.length === 1 ? FLOWER_CORE_DARK : FLOWER_CORE;
  const turn = hash2(Math.round(x * 7), Math.round(z * 7)) * 1.2;
  const step = (Math.PI * 2) / 5;
  const centre = kit.vert([x, y + 0.13 * size, z], [0, 1, 0], mix(petal, [0, 0, 0], 0.18));
  const first = kit.vertexCount;
  for (let i = 0; i < 5; i += 1) {
    const a = turn + i * step;
    // 每片花瓣四个点：凹口、左肩、瓣尖、右肩。
    for (const [da, r, lift] of [[-0.5, 0.1, 0.09], [-0.3, 0.24, 0.06], [0, 0.29, 0.05], [0.3, 0.24, 0.06]] as const) {
      const u = a + da * step;
      kit.vert([x + Math.sin(u) * r * size, y + lift * size, z + Math.cos(u) * r * size], [Math.sin(u) * 0.35, 1, Math.cos(u) * 0.35], petal);
    }
  }
  for (let i = 0; i < 20; i += 1) kit.indices.push(centre, first + i, first + ((i + 1) % 20));
  kit.ball(x, y + 0.14 * size, z, 0.085 * size, 0.07 * size, 0.085 * size, core, core, 5, 2);
}

/**
 * 一块贴地的色斑：两三个椭圆叠成的一团。每个椭圆画两层——外圈（色斑的颜色和地面主色各半，一道柔和的浅边）和缩小一圈的内芯（色斑的颜色），
 * 所有外圈在一个高度、所有内芯在更高一点的高度，所以叠在一起时轮廓是几个椭圆的并集，中间没有边。
 * 每一片都是沿地形三角面切出来的贴花，轮廓是 16 边的椭圆（看着是圆的）。
 */
export function addPatch(kit: MeshKit, field: HeightField, x: number, z: number, radius: number, rnd: number, color: Rgb, edge: Rgb): void {
  const lobes = 2 + Math.floor(rnd * 1.99);
  for (let i = 0; i < lobes; i += 1) {
    const k = hash2(Math.round(x * 3) + i * 17, Math.round(z * 3) - i * 29);
    const a = rnd * 6.3 + i * 2.2, d = i === 0 ? 0 : radius * (0.45 + k * 0.25);
    const cx = x + Math.sin(a) * d, cz = z + Math.cos(a) * d;
    const rx = radius * (i === 0 ? 0.8 : 0.5 + k * 0.2), rz = rx * (0.62 + ((k * 7) % 1) * 0.33);
    const turn = a + k * 2;
    addDecal(kit, field, ellipseOutline(cx, cz, rx, rz, turn, 16), PATCH_RIM_LIFT, edge);
    addDecal(kit, field, ellipseOutline(cx, cz, Math.max(0.1, rx - 0.22), Math.max(0.1, rz - 0.22), turn, 16), PATCH_CORE_LIFT, color);
  }
}

/** 小路上的一个圆片（12 边，单色；一串圆片互相压着连成路）。 */
export function addPathDisc(kit: MeshKit, field: HeightField, x: number, z: number, radius: number, color: Rgb): void {
  addDecal(kit, field, ellipseOutline(x, z, radius, radius, 0, 12), PATH_LIFT, color);
}

/** 第 k 条小路在离中心 d 米处的位置：大体沿一条半径往外走，左右慢慢摆（摆幅按“米”给：十几米，离中心远近都一样弯）。 */
export function pathPoint(k: number, d: number): readonly [number, number] {
  const sway = 14 * Math.sin(d / 41 + k * 1.7) + 4 * Math.sin(d / 13 + k * 0.9);
  const angle = 0.4 + (k / PATH_COUNT) * Math.PI * 2 + sway / Math.max(20, d);
  return [Math.sin(angle) * d, Math.cos(angle) * d];
}

/** 一丛矮灌木：三团挤在一起的叶簇（下暗上亮），最高约 0.8 米。人可以直接趟过去（没有碰撞）。 */
export function addBush(kit: MeshKit, x: number, y: number, z: number, rnd: number, color: Tone, scale = 1): void {
  const balls: readonly (readonly [number, number, number])[] = [[0, 0, 0.42], [0.36, 0.08, 0.3], [-0.3, -0.14, 0.27]];
  const cos = Math.cos(rnd * 6.3), sin = Math.sin(rnd * 6.3);
  for (const [bx, bz, r] of balls) {
    const px = x + (bx * cos + bz * sin) * scale, pz = z + (-bx * sin + bz * cos) * scale;
    const br = r * scale;
    kit.ball(px, y + br * 0.55, pz, br, br * 0.82, br, color[0], mix(color[1], color[2], 0.35 + rnd * 0.5), 7, 4);
  }
}

/** 一小簇蘑菇：两三朵，粗短的白柄 + 圆鼓鼓的伞盖（盖顶一个浅色的点）。cap = 伞盖的“暗 / 亮”两色。 */
export function addMushrooms(kit: MeshKit, x: number, y: number, z: number, rnd: number, capLow: Rgb, capHigh: Rgb): void {
  const count = 2 + Math.floor(rnd * 1.99);
  for (let i = 0; i < count; i += 1) {
    const a = rnd * 9 + i * 2.4, d = i === 0 ? 0 : 0.26 + i * 0.06;
    const s = (i === 0 ? 1 : 0.68) * (0.8 + rnd * 0.4);
    const px = x + Math.sin(a) * d, pz = z + Math.cos(a) * d;
    kit.lathe(px, y - 0.04, pz, [[0.07 * s, 0], [0.06 * s, 0.2 * s]], MUSHROOM[2], MUSHROOM[2], 5);
    kit.ball(px, y + 0.24 * s, pz, 0.17 * s, 0.11 * s, 0.17 * s, capLow, capHigh, 7, 3);
    if (i === 0) kit.ball(px + 0.05 * s, y + 0.33 * s, pz + 0.04 * s, 0.045 * s, 0.02 * s, 0.045 * s, MUSHROOM[2], MUSHROOM[2], 4, 2);
  }
}

/** 一颗碎石：压扁的小圆角块。 */
export function addPebble(kit: MeshKit, x: number, y: number, z: number, rnd: number, color: Tone): void {
  const r = 0.16 + rnd * 0.2;
  // 一大一小两块挨着的石头，顶面只到“主色”（不用最亮的那一档：俯视下一片亮顶面会像白色的圆片）。
  kit.ball(x, y + r * 0.15, z, r, r * 0.6, r * (0.7 + rnd * 0.3), shade(color[0], 0.8), color[1], 5, 3, 1.4);
  kit.ball(x + r * 0.9, y + r * 0.05, z + r * (rnd - 0.5), r * 0.5, r * 0.34, r * 0.45, shade(color[0], 0.8), mix(color[0], color[1], 0.6), 5, 3, 1.4);
}

/** 几片落叶：贴地的小菱形（中圈的橙色点缀）。 */
export function addLeafScraps(kit: MeshKit, x: number, y: number, z: number, rnd: number): void {
  const count = 3 + Math.floor(rnd * 2.99);
  for (let i = 0; i < count; i += 1) {
    const k = hash2(Math.round(x * 5) + i * 7, Math.round(z * 5) + i * 3);
    const a = k * Math.PI * 2, d = 0.25 + k * 0.5;
    const cx = x + Math.sin(a * 3) * d, cz = z + Math.cos(a * 3) * d;
    const l = 0.16, w = 0.09;
    const p = (u: number, v: number): Vec3 => [cx + Math.sin(a) * u + Math.cos(a) * v, y + 0.05, cz + Math.cos(a) * u - Math.sin(a) * v];
    kit.quad(p(-l, 0), p(0, w), p(l, 0), p(0, -w), mix(LEAF_SCRAP, hex(PROPS.leafAutumn[2]), k * 0.6), [0, 1, 0]);
  }
}

/** 一小簇水晶：两三根尖柱（废堡里极少的符文水晶；是受光的，不发光）。 */
export function addCrystals(kit: MeshKit, x: number, y: number, z: number, rnd: number): void {
  const count = 2 + Math.floor(rnd * 1.99);
  for (let i = 0; i < count; i += 1) {
    const a = rnd * 7 + i * 2.3, d = i === 0 ? 0 : 0.2;
    const h = (i === 0 ? 0.7 : 0.42) * (0.75 + rnd * 0.35), w = h * 0.3;
    kit.lathe(x + Math.sin(a) * d, y - 0.05, z + Math.cos(a) * d, [[w * 0.8, 0], [w, h * 0.5], [0, h]], CRYSTAL[0], CRYSTAL[2], 5);
  }
}

/** 一截露出地面的老树根 / 枯枝：一根贴地拱起来的弯管（最高二十来厘米），一头粗一头细。古林和原野里用。 */
export function addRoot(kit: MeshKit, x: number, y: number, z: number, rnd: number, color: Tone): void {
  const a = rnd * Math.PI * 2, len = 0.7 + rnd * 0.7;
  const dx = Math.sin(a) * len, dz = Math.cos(a) * len, bx = Math.cos(a) * len * 0.22, bz = -Math.sin(a) * len * 0.22;
  chain(kit, [[x - dx, y - 0.05, z - dz], [x - dx * 0.3 + bx, y + 0.1 + rnd * 0.08, z - dz * 0.3 + bz], [x + dx * 0.4 - bx, y + 0.06, z + dz * 0.4 - bz], [x + dx, y - 0.06, z + dz]], 0.11 + rnd * 0.05, 0.04, 6, color[0], color[1], 5);
}

/** 一两块散落的方石（倒塌的墙留下的条石）：歪着半埋在土里，不到四十厘米高。原野和废堡里用。 */
export function addStoneBlock(kit: MeshKit, x: number, y: number, z: number, rnd: number, color: Tone): void {
  const w = 0.5 + rnd * 0.35, h = 0.26 + rnd * 0.14, d = 0.32 + rnd * 0.18;
  kit.box(x, y + h * 0.3, z, w, h, d, mix(color[0], color[1], 0.35 + rnd * 0.3), 0.92, rnd * 6.3);
  if (rnd > 0.45) kit.box(x + Math.sin(rnd * 9) * w * 0.9, y + h * 0.12, z + Math.cos(rnd * 9) * w * 0.9, w * 0.55, h * 0.6, d * 0.7, mix(color[0], color[1], 0.2), 0.9, rnd * 11);
}

/** 一件地面装饰是哪一类（= 用哪个 add* 函数画）。 */
export type DecorKind = 'tuft' | 'root' | 'flower' | 'pebble' | 'bush' | 'mushrooms' | 'leaves' | 'crystals' | 'block' | 'patch' | 'path' | 'step';

/**
 * 规划出来的一件地面装饰：画它要的全部参数（位置、随机量、大小、颜色）。
 * 把“规划”（哪里放什么）和“绘制”（拼成网格）拆成两步，是为了让环境套件能认领其中的一部分（外环的灌木、蘑菇换成美术模型，
 * 见 env-plan-decor.ts）：被认领的那几件不画，其余照旧，顺序不变。
 */
export interface DecorItem {
  readonly kind: DecorKind;
  /** 画进哪一块（0 ～ DECOR_GRID × DECOR_GRID - 1）。 */
  readonly cell: number;
  /** 所在的环带（groundRing：0 外环、1 中环、2 内环）。 */
  readonly ring: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 这一件自己的随机量（0～1）：决定朝向、片数这些。 */
  readonly rnd: number;
  /** 大小的倍数（草丛、灌木、花）；色斑和小路圆片是半径（米）；其余没用到的是 1。 */
  readonly scale: number;
  /** 三档颜色（草丛、树根、碎石、灌木、方石）。 */
  readonly tone?: Tone;
  /** 花色（只有花用）。 */
  readonly flower?: number;
  /** 色斑的主色和外圈色、小路圆片的颜色。 */
  readonly color?: Rgb;
  readonly edge?: Rgb;
  /** 路面不画圆片，画这块凸多边形（世界地形的路是一节节接起来的带子）；lift = 离地多高（米）。 */
  readonly outline?: readonly Point2[];
  /** 土坎（只有世界地形用）：[起点, 终点, 起点处上坡的方向, 终点处上坡的方向]，和两头各有多高（米）。 */
  readonly step?: { readonly line: readonly [Point2, Point2, Point2, Point2]; readonly high: readonly [number, number]; /** 地面的颜色：起点、终点往坡上 STEP_DEPTH 米处，和起点、终点本身（顶面从前者渐变到后者再提亮）。 */ readonly ground: readonly [Rgb, Rgb, Rgb, Rgb] };
  readonly lift?: number;
}

/** 土坎的顶面往坡上伸多远才接回地面（米）。 */
export const STEP_DEPTH = 0.85;
/** 主光从哪一边照过来（水平方向 [x, z]，environment.ts 的太阳）。 */
const SUN_SIDE: Point2 = [0.754, -0.657];

/**
 * 坡上的一小段土坎：顶面往坡上缓缓接回地面，朝下的一面是露出来的深色土。不到半膝高，人直接踩过去。
 * 它是给俯视镜头看的：缓坡从高处看和平地一个样，一道道顺着等高线的土坎一出来，哪边高、坡有多陡就都有了。
 */
export function addTurfStep(kit: MeshKit, field: HeightField, item: DecorItem): void {
  const { line: [a, b, ua, ub], high, ground } = item.step!;
  const at = (p: Point2, up: Point2, along: number, lift: number): Vec3 => {
    const x = p[0] + up[0] * along, z = p[1] + up[1] * along;
    return [x, field.sample(x, z) + lift, z];
  };
  const normalAt = (p: Point2): Vec3 => {
    const d = 1.5;
    return [-(field.sample(p[0] + d, p[1]) - field.sample(p[0] - d, p[1])) / (2 * d), 1, -(field.sample(p[0], p[1] + d) - field.sample(p[0], p[1] - d)) / (2 * d)];
  };
  const na = normalAt(a), nb = normalAt(b);
  // 顶面：里沿和地面同色同法线，外沿亮一点——看不出是贴上去的一块，只看得见坎沿。颜色和法线都按端点给，首尾相接的两段之间没有接缝。
  const lip = (c: Rgb, h: number): Rgb => shade(c, 1 + h * 1.3);
  const back0 = kit.vert(at(a, ua, STEP_DEPTH, 0.02), na, ground[0]), back1 = kit.vert(at(b, ub, STEP_DEPTH, 0.02), nb, ground[1]);
  const top0 = kit.vert(at(a, ua, 0, 0.012 + high[0]), na, lip(ground[2], high[0])), top1 = kit.vert(at(b, ub, 0, 0.012 + high[1]), nb, lip(ground[3], high[1]));
  // 朝哪边绕由上坡方向定：保证面朝上。
  const up = (b[0] - a[0]) * ua[1] - (b[1] - a[1]) * ua[0] > 0;
  if (up) kit.indices.push(top0, back1, top1, top0, back0, back1);
  else kit.indices.push(top0, top1, back1, top0, back1, back0);
  // 立面：露出来的褐土；坎脚再往外一条慢慢淡掉的软影。收到 0 的那一头和地面同色，所以两头是渐隐的，不是地上的一条裂缝。
  // 背着光的坡本来就暗，立面再压一遍就成了地上的一条黑线：越背光压得越轻。
  const weight = (u: Point2): number => 1 - 0.65 * Math.min(1, Math.max(0, u[0] * SUN_SIDE[0] + u[1] * SUN_SIDE[1]) * 1.3);
  const wa = weight(ua), wb = weight(ub);
  const face = (c: Rgb, h: number, w: number): Rgb => mix(c, [c[0] * 0.5, c[1] * 0.42, c[2] * 0.4], Math.min(1, h * 4) * w);
  const shadow = (c: Rgb, h: number, w: number): Rgb => shade(c, 1 - Math.min(0.42, h * 1.5) * w);
  // 法线往上抬：背着光的坡上立面只是暗一点的土，不会变成一条全黑的带子。
  const fa: Vec3 = [-ua[0], 1.7, -ua[1]], fb: Vec3 = [-ub[0], 1.7, -ub[1]];
  const edge0 = kit.vert(at(a, ua, 0, 0.012 + high[0]), fa, face(ground[2], high[0], wa)), edge1 = kit.vert(at(b, ub, 0, 0.012 + high[1]), fb, face(ground[3], high[1], wb));
  const out0 = -0.16 - high[0] * 0.75, out1 = -0.16 - high[1] * 0.75;
  const foot0 = kit.vert(at(a, ua, out0, 0.008), fa, face(ground[2], high[0], wa)), foot1 = kit.vert(at(b, ub, out1, 0.008), fb, face(ground[3], high[1], wb));
  const near0 = kit.vert(at(a, ua, out0, 0.022), na, shadow(ground[2], high[0], wa)), near1 = kit.vert(at(b, ub, out1, 0.022), nb, shadow(ground[3], high[1], wb));
  const far0 = kit.vert(at(a, ua, out0 - 0.6, 0.02), na, ground[2]), far1 = kit.vert(at(b, ub, out1 - 0.6, 0.02), nb, ground[3]);
  if (up) kit.indices.push(edge0, edge1, foot1, edge0, foot1, foot0, near0, near1, far1, near0, far1, far0);
  else kit.indices.push(edge0, foot1, edge1, edge0, foot0, foot1, near0, far1, near1, near0, far0, far1);
}

/** 画一件装饰（和拆成两步之前调的是同一个函数、同样的参数）。 */
export function drawDecorItem(kit: MeshKit, field: HeightField, item: DecorItem): void {
  const { x, y, z, rnd } = item;
  switch (item.kind) {
    case 'tuft': addTuft(kit, x, y, z, rnd, item.tone!, item.scale); break;
    case 'root': addRoot(kit, x, y, z, rnd, item.tone!); break;
    case 'flower': addFlower(kit, x, y, z, item.flower!, item.scale); break;
    case 'pebble': addPebble(kit, x, y, z, rnd, item.tone!); break;
    case 'bush': addBush(kit, x, y, z, rnd, item.tone!, item.scale); break;
    case 'mushrooms': addMushrooms(kit, x, y, z, rnd, MUSHROOM[0], MUSHROOM[1]); break;
    case 'leaves': addLeafScraps(kit, x, y, z, rnd); break;
    case 'crystals': addCrystals(kit, x, y, z, rnd); break;
    case 'block': addStoneBlock(kit, x, y, z, rnd, item.tone!); break;
    case 'patch': addPatch(kit, field, x, z, item.scale, rnd, item.color!, item.edge!); break;
    case 'path':
      if (item.outline !== undefined) addDecal(kit, field, item.outline, item.lift ?? PATH_LIFT, item.color!);
      else addPathDisc(kit, field, x, z, item.scale, item.color!);
      break;
    case 'step': addTurfStep(kit, field, item); break;
  }
}

/** 把规划好的装饰画成 DECOR_GRID × DECOR_GRID 块网格。claims[i] = 1 的那一件不画（已经由美术模型画了）；不传 = 全画。 */
export function drawDecor(field: HeightField, items: readonly DecorItem[], claims: Uint8Array | null = null): MeshKit[] {
  const kits: MeshKit[] = Array.from({ length: DECOR_GRID * DECOR_GRID }, () => new MeshKit());
  for (let i = 0; i < items.length; i += 1) {
    if (claims !== null && claims[i] === 1) continue;
    const item = items[i]!;
    drawDecorItem(kits[item.cell]!, field, item);
  }
  return kits;
}

/** 每一块里有哪些装饰（规划结果里的序号，按原来的先后）。下标 = 块号。 */
export function decorCells(items: readonly DecorItem[]): number[][] {
  const cells: number[][] = Array.from({ length: DECOR_GRID * DECOR_GRID }, () => []);
  for (let i = 0; i < items.length; i += 1) cells[items[i]!.cell]!.push(i);
  return cells;
}

/**
 * 只画一块：indices = 这一块里的装饰（decorCells 给的那一列）。结果和 drawDecor 画出来的那一块逐顶点相同——
 * 各块互不相干，所以接管表变了以后可以一块一块地重画（scenery.ts 把它摊到十几帧里做，免得一帧卡三四百毫秒）。
 */
export function drawDecorCell(field: HeightField, items: readonly DecorItem[], indices: readonly number[], claims: Uint8Array | null = null): MeshKit {
  const kit = new MeshKit();
  for (const i of indices) {
    if (claims !== null && claims[i] === 1) continue;
    drawDecorItem(kit, field, items[i]!);
  }
  return kit;
}

/**
 * 全图的装饰，按 DECOR_GRID × DECOR_GRID 块分好（每块一个网格）。obstacles 只用来躲开石头和废墟。
 * = planDecor（规划）+ drawDecor（绘制）。输出和拆成两步之前逐顶点相同（金样测试守着）。
 */
export function buildDecorKits(field: HeightField, obstacles: readonly Obstacle[]): MeshKit[] {
  return drawDecor(field, planDecor(field, obstacles));
}

/** 规划全图的装饰：哪里放什么（纯算位置，不拼网格）。同一张地图每次结果一样，顺序固定——接管表（SceneryClaims.decor）就是按这个顺序的下标。 */
export function planDecor(field: HeightField, obstacles: readonly Obstacle[]): DecorItem[] {
  const items: DecorItem[] = [];
  const cellOf = (v: number) => Math.min(DECOR_GRID - 1, Math.max(0, Math.floor(((v + MAP_RADIUS) / (MAP_RADIUS * 2)) * DECOR_GRID)));
  const solid = obstacles.filter((o) => o.kind !== 'tree');
  const limit = (MAP_RADIUS - 1.5) * (MAP_RADIUS - 1.5);
  const steps = Math.floor((MAP_RADIUS * 2) / SPACING);
  for (let j = 0; j < steps; j += 1) {
    for (let i = 0; i < steps; i += 1) {
      const pick = hash2(i * 3 + 11, j * 3 - 5);
      // 先掷骰子再算别的：大多数格子是空的。
      if (pick > 0.64) continue;
      const x = -MAP_RADIUS + (i + 0.15 + hash2(i, j) * 0.7) * SPACING;
      const z = -MAP_RADIUS + (j + 0.15 + hash2(j + 977, i - 311) * 0.7) * SPACING;
      if (x * x + z * z > limit) continue;
      const ring = groundRing(x, z);
      if (ring === 3) continue;
      let blocked = false;
      for (const o of solid) {
        const reach = o.r + 0.3;
        if ((x - o.x) * (x - o.x) + (z - o.z) * (z - o.z) < reach * reach) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const cell = cellOf(z) * DECOR_GRID + cellOf(x);
      const y = field.sample(x, z);
      const rnd = hash2(i * 7 + 3, j * 5 + 1);
      const put = (kind: DecorKind, more: Partial<DecorItem> = {}) => items.push({ kind, cell, ring, x, y, z, rnd, scale: 1, ...more });
      if (ring === 0) {
        // 古林：四成多的格子有草丛，零星的野花、碎石和灌木。
        if (pick < 0.36) put('tuft', { tone: GRASS, scale: 0.75 + rnd * 0.35 });
        else if (pick < 0.42) put('root', { tone: TRUNK });
        else if (pick < 0.47) {
          const kind = Math.floor(rnd * 2.99);
          const count = 2 + Math.floor(hash2(i, j * 13) * 2.99);
          for (let f = 0; f < count; f += 1) {
            const a = rnd * 6 + f * 2.2, d = f === 0 ? 0 : 0.42 + hash2(i + f, j) * 0.3;
            const fx = x + Math.sin(a) * d, fz = z + Math.cos(a) * d;
            put('flower', { x: fx, y: field.sample(fx, fz), z: fz, flower: kind, scale: 0.55 + hash2(i, j + f) * 0.25 });
          }
        } else if (pick < 0.56) put('pebble', { tone: PEBBLE[0]! });
        else if (pick < 0.61) put('bush', { tone: BUSH, scale: 0.8 + rnd * 0.4 });
        else put('mushrooms');
      } else if (ring === 1) {
        // 原野：成片的高枯草、落叶、暖色碎石、秋色的灌木。
        if (pick < 0.2) put('tuft', { tone: DRY_GRASS, scale: 0.95 + rnd * 0.35 });
        else if (pick < 0.3) put('leaves');
        else if (pick < 0.4) put('pebble', { tone: PEBBLE[1]! });
        else if (pick < 0.45) put('bush', { tone: BUSH_AUTUMN, scale: 0.75 + rnd * 0.35 });
        else if (pick < 0.5) put('block', { tone: RUBBLE });
        else if (pick < 0.55) put('root', { tone: TRUNK });
      } else {
        // 废堡：石缝里的苔草、冷色碎石、石灰岩瓦砾，极少的符文水晶。
        if (pick < 0.14) put('tuft', { tone: MOSS_GRASS, scale: 0.6 + rnd * 0.3 });
        else if (pick < 0.27) put('pebble', { tone: PEBBLE[2]! });
        else if (pick < 0.36) put('pebble', { tone: RUBBLE });
        else if (pick < 0.375) put('crystals');
        else if (pick < 0.48) put('block', { tone: RUBBLE });
        else if (pick < 0.53) put('tuft', { tone: MOSS_GRASS, scale: 0.5 + rnd * 0.3 });
      }
    }
  }
  // 每棵树、每块石头脚下围一小圈东西（位置由障碍自己的坐标决定）。
  for (const o of obstacles) {
    if (o.kind === 'ruin') continue;
    const ring = groundRing(o.x, o.z);
    if (ring === 3) continue;
    const cell = cellOf(o.z) * DECOR_GRID + cellOf(o.x);
    const seed = hash2(Math.round(o.x * 11), Math.round(o.z * 11));
    const count = o.kind === 'tree' ? 2 : 3;
    for (let n = 0; n < count; n += 1) {
      const k = hash2(Math.round(o.x * 5) + n * 13, Math.round(o.z * 5) - n * 7);
      const a = seed * 6.3 + (n / count) * Math.PI * 2 + k;
      const d = o.r + 0.55 + k * 1.1;
      const x = o.x + Math.sin(a) * d, z = o.z + Math.cos(a) * d;
      if (x * x + z * z > limit || groundRing(x, z) === 3) continue;
      let inside = false;
      for (const other of solid) {
        if (other !== o && (x - other.x) * (x - other.x) + (z - other.z) * (z - other.z) < (other.r + 0.3) * (other.r + 0.3)) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      const y = field.sample(x, z);
      const kind = (n + Math.floor(seed * 4)) % 4;
      const put = (what: DecorKind, more: Partial<DecorItem> = {}) => items.push({ kind: what, cell, ring, x, y, z, rnd: k, scale: 1, ...more });
      if (ring === 0) {
        if (kind === 0) put('bush', { tone: BUSH, scale: 0.75 + k * 0.4 });
        else if (kind === 1) put('mushrooms');
        else if (kind === 2) put('flower', { flower: Math.floor(k * 2.99), scale: 0.6 + k * 0.2 });
        else put('tuft', { tone: GRASS, scale: 1 + k * 0.3 });
      } else if (ring === 1) {
        if (kind === 0) put('bush', { tone: BUSH_AUTUMN, scale: 0.7 + k * 0.35 });
        else if (kind === 1) put('leaves');
        else if (kind === 2) put('pebble', { tone: PEBBLE[1]! });
        else put('tuft', { tone: DRY_GRASS, scale: 0.9 + k * 0.3 });
      } else {
        if (kind === 0) put('tuft', { tone: MOSS_GRASS, scale: 0.7 + k * 0.3 });
        else if (kind === 1) put('pebble', { tone: RUBBLE });
        else put('pebble', { tone: PEBBLE[2]! });
      }
    }
  }
  // 贴地的色斑：每 12 米一个候选位置，六成多的位置有；王座上不放。
  const patchSteps = Math.floor((MAP_RADIUS * 2) / PATCH_SPACING);
  for (let j = 0; j < patchSteps; j += 1) {
    for (let i = 0; i < patchSteps; i += 1) {
      const pick = hash2(i * 5 - 23, j * 7 + 41);
      if (pick > 0.66) continue;
      const x = -MAP_RADIUS + (i + 0.1 + hash2(i + 61, j - 7) * 0.8) * PATCH_SPACING;
      const z = -MAP_RADIUS + (j + 0.1 + hash2(j - 19, i + 87) * 0.8) * PATCH_SPACING;
      const rnd = hash2(i * 11 + 1, j * 13 + 5);
      const radius = 1.8 + rnd * 2;
      // 几个椭圆叠起来最远伸到 1.6 倍半径。
      const reach = radius * 1.6;
      if (Math.hypot(x, z) + reach > MAP_RADIUS - 2) continue;
      const ring = groundRing(x, z);
      if (ring === 3 || Math.hypot(x, z) - reach < (RING_ARENA + 0.004) * MAP_RADIUS) continue;
      // 不铺到石头和废墟的正下方（那里看不见，还会和它们的底面打架）。
      let covered = false;
      for (const o of solid) {
        const reach2 = o.r * 0.5 + reach;
        if ((x - o.x) * (x - o.x) + (z - o.z) * (z - o.z) < reach2 * reach2) {
          covered = true;
          break;
        }
      }
      if (covered) continue;
      const tones = PATCH_TONES[ring]!;
      const color = tones[pick < 0.2 ? 0 : pick < 0.36 ? 1 : pick < 0.52 ? 2 : 3]!;
      items.push({ kind: 'patch', cell: cellOf(z) * DECOR_GRID + cellOf(x), ring, x, y: 0, z, rnd, scale: radius, color, edge: mix(color, RING_BASE[ring]!, 0.5) });
    }
  }
  // 小路：五条，从王座边一直到离地图边 8 米；遇到石头和废墟就断开一截。
  for (let k = 0; k < PATH_COUNT; k += 1) {
    for (let d = RING_ARENA * MAP_RADIUS + 2.5; d < MAP_RADIUS - 8; d += PATH_STEP) {
      const [x, z] = pathPoint(k, d);
      const ring = groundRing(x, z);
      if (ring === 3) continue;
      let blocked = false;
      for (const o of solid) {
        const reach = o.r * 0.5 + PATH_RADIUS;
        if ((x - o.x) * (x - o.x) + (z - o.z) * (z - o.z) < reach * reach) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const wobble = hash2(Math.round(d * 3) + k * 131, k * 17);
      items.push({ kind: 'path', cell: cellOf(z) * DECOR_GRID + cellOf(x), ring, x, y: 0, z, rnd: 0, scale: PATH_RADIUS * (0.85 + wobble * 0.4), color: PATH_TONES[ring]! });
    }
  }
  return items;
}

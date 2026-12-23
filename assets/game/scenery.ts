/**
 * 场景摆设：把模拟层给的障碍物（树 / 石头 / 废墟）画出来，再撒上不挡路的草丛、野花、碎石（ground-decor.ts）。
 * 每局地图的障碍位置不同，所以每开一局重建一次。
 * 做法：按位置分成 4×4 块，每块把所有摆设拼成一个带顶点色的网格（一块一个实体、一次绘制），
 * 比“一个障碍一个实体”省四百个实体，每棵树还能有自己的颜色。地面装饰另外分 4×4 块（不投影子）。
 *
 * 第 5 轮的样子（西方史诗奇幻 / 手绘写实，颜色来自 palette.ts 的 PROPS）。这些都是**占位模型**：
 * 正式的树 / 石 / 废墟由美术团队提供（docs/asset-list.md），到时只换 addTree / addRock / addRuin 这三个入口。
 *  - 树：按环带是三个树种，都是“真树的比例”（树干细、树冠是几团不规则的叶簇，不是圆球）：
 *    外环古橡树（粗干、板根、宽而扁的深绿树冠）；中环桦树（细而浅色的干、竖长的金褐叶簇）；内环霜松（一层层下垂的蓝灰针叶）。
 *  - 石头：有棱有面的岩块（平面着色），一大一小靠在一起，顶上一块斜的岩板；古林和废堡里的石头顶上长苔。
 *  - 废墟：风化石灰岩的残垣——一圈旧地基上立着一段越塌越矮的断墙（带转角）、一座半塌的石拱、断柱和倒下的柱鼓、
 *    碎石堆；大的废墟边上还插着一面褪色的绯红破旗。
 *
 * 和碰撞对齐：规则层的障碍是圆（半径 o.r）。树干、石头、废墟地基的占地都不超过这个圆（石头最多鼓出一成），
 * 只有树冠比碰撞圆大——人可以走到树冠底下。
 * 高度限制：镜头固定从南边高处往下看（俯角约 57°），高 h 的东西会挡住它北边约 0.65 × h 米的地面。
 * 合并网格做不了“挡住主角时变透明”（没有逐物体的透明度），所以所有摆设都压到 5 米以内，最多挡住约 3 米的一条。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, MobilityKindValue, Transform } from '@forgeax/engine/scene';
import { MAP_RADIUS } from '../sim/config.ts';
import type { Obstacle } from '../sim/types.ts';
import type { SceneryClaims } from './env-plan-obstacles.ts';
import { PROP_MAX_HEIGHT, RUIN_FLOOR, RUIN_SMALL_RADIUS, ruinSectionBit } from './env-rules.ts';
import { decorCells, drawDecor, drawDecorCell, planDecor, type DecorItem } from './ground-decor.ts';
import type { MaterialHandle } from './materials.ts';
import { hex, MeshKit, mix, shade, type Rgb } from './mesh-kit.ts';
import { CREAM, GROUND, PROPS } from './palette.ts';
import { groundRing, hash2, type HeightField } from './terrain-mesh.ts';

const GRID = 4;
/** 所有摆设的最高点都不超过这个高度（米）。占位模型和美术套件（env-rules.ts）是同一个数。 */
export const SCENERY_MAX_HEIGHT = PROP_MAX_HEIGHT;

type Tone = readonly [Rgb, Rgb, Rgb];
const tone = (t: readonly [string, string, string]): Tone => [hex(t[0]), hex(t[1]), hex(t[2])];
const TRUNK = tone(PROPS.trunk);
/** 桦树的浅色树皮：暖色石头掺羊皮纸白，根部还是树干的深褐。 */
const BIRCH_BARK: Tone = [TRUNK[1], mix(hex(PROPS.rockWarm[2]), hex(CREAM), 0.25), mix(hex(PROPS.rockWarm[2]), hex(CREAM), 0.55)];
/** 树冠按环带换色：下标 = groundRing()（3 = 王座，那里没有障碍，按霜松算）。 */
const LEAVES: readonly Tone[] = [tone(PROPS.leafGreen), tone(PROPS.leafAutumn), tone(PROPS.leafSpirit), tone(PROPS.leafSpirit)];
const ROCKS: readonly Tone[] = [tone(PROPS.rock), tone(PROPS.rockWarm), tone(PROPS.rock), tone(PROPS.rock)];
/** 石头顶上的苔：古林里是灌木的绿，废堡里是石缝里那种灰绿；原野上的石头是干的，不长。 */
const MOSS: readonly (readonly [Rgb, Rgb] | null)[] = [
  [hex(PROPS.bush[0]), hex(PROPS.bush[1])],
  null,
  [shade(hex(GROUND[2].accent), 0.7), hex(GROUND[2].accent)],
  null,
];
const STONE = tone(PROPS.marble);
const BANNER = tone(PROPS.pillarRed);
const COPPER = tone(PROPS.roofTeal);

/** 一团叶簇：位置和半径都以“树冠半径 R”为单位，down 是它的中心比树顶低多少。 */
type Clump = readonly [x: number, down: number, z: number, rx: number, ry: number];
/** 古橡树：一团大的在正中，四团小的错落地围着，整体宽而扁。最高的一团顶在树顶。 */
const OAK_CROWN: readonly Clump[] = [
  [0, 0.72, 0, 1, 0.7],
  [0.62, 1.0, 0.3, 0.6, 0.48],
  [-0.55, 0.9, 0.35, 0.58, 0.46],
  [-0.1, 1.05, -0.65, 0.62, 0.45],
  [0.35, 0.5, -0.3, 0.5, 0.42],
];
/** 桦树：竖长的叶簇从上到下错开，整体窄而高。 */
const BIRCH_CROWN: readonly Clump[] = [
  [0, 0.95, 0, 0.8, 0.95],
  [0.45, 1.7, 0.2, 0.6, 0.6],
  [-0.4, 1.5, -0.25, 0.55, 0.62],
  [0.1, 2.2, -0.3, 0.5, 0.45],
];

/** 把一组叶簇画出来：底下暗、朝天的一面亮，每一团的亮度略有不同（像一笔一笔画上去的）。 */
function addCrown(tree: MeshKit, clumps: readonly Clump[], top: number, crownR: number, leaf: Tone, seed: number): void {
  for (let i = 0; i < clumps.length; i += 1) {
    const [cx, down, cz, rx, ry] = clumps[i]!;
    const k = hash2(Math.round(seed * 977) + i * 31, i * 7 + 3);
    // 第 5 轮返修：整体压暗一档（树冠是画面里最大的色块，原来偏亮偏匀，像一团团橡皮泥）。
    const low = shade(i === 0 ? leaf[0] : mix(leaf[0], leaf[1], 0.25), 0.8);
    const high = mix(leaf[1], leaf[2], 0.04 + k * 0.34);
    // 方一点（1.6）：叶簇是有块面的一团，不是光溜溜的球。
    tree.ball(cx * crownR, top - down * crownR, cz * crownR, rx * crownR, ry * crownR, rx * crownR * (0.86 + k * 0.2), low, high, i === 0 ? 12 : 9, i === 0 ? 7 : 5, 1.6);
    // 每一团外面再鼓出两小簇深浅不一的叶子，把光滑的大轮廓打碎成不规则的叶团。
    for (let n = 0; n < 2; n += 1) {
      const h = hash2(Math.round(seed * 613) + i * 17 + n * 5, n * 11 + i);
      const a = h * Math.PI * 2 + n * 2.1, r = rx * crownR;
      const sr = r * (0.3 + h * 0.2);
      tree.ball(cx * crownR + Math.sin(a) * r * 0.82, top - down * crownR + (h - 0.35) * ry * crownR * 0.9, cz * crownR + Math.cos(a) * r * 0.82, sr, sr * 0.8, sr, shade(low, 0.9), mix(leaf[1], leaf[2], h * 0.45), 5, 3, 1.5);
    }
  }
}

/** 一棵树（占位模型）。树干根部的占地 = 碰撞圆；树冠在两米以上向外伸，人可以从底下走过。 */
export function addTree(kit: MeshKit, o: Obstacle, y: number): void {
  const ring = groundRing(o.x, o.z);
  const rnd = hash2(Math.round(o.x * 7), Math.round(o.z * 7));
  const leaf = LEAVES[ring]!;
  const tree = new MeshKit();
  // 镜头是固定的高处俯视：树太高就会把树后面的人挡住，所以三种树都在 5 米以内。
  if (ring === 0) {
    // 古橡树：粗干、根部外张成板根的样子，约 3.9～4.8 米。
    const height = 3.9 + o.variant * 0.9;
    tree.lathe(0, 0, 0, [[o.r * 0.98, -0.4], [o.r * 0.8, 0.15], [o.r * 0.62, 0.7], [o.r * 0.55, height * 0.4], [o.r * 0.42, height * 0.62]], TRUNK[0], TRUNK[2], 9);
    addCrown(tree, OAK_CROWN, height, 1.25 + o.variant * 0.4, leaf, rnd);
  } else if (ring === 1) {
    // 桦树：细而浅色的树干，约 4.0～4.9 米。
    const height = 4 + o.variant * 0.9;
    tree.lathe(0, 0, 0, [[o.r * 0.8, -0.4], [o.r * 0.55, 0.2], [o.r * 0.42, height * 0.5], [o.r * 0.3, height * 0.78]], BIRCH_BARK[0], BIRCH_BARK[2], 8);
    addCrown(tree, BIRCH_CROWN, height, 0.85 + o.variant * 0.3, leaf, rnd);
  } else {
    // 霜松：四层下垂的针叶裙，越往上越小，顶上收成一个尖，约 4.1～4.9 米。
    const height = 4.1 + o.variant * 0.8;
    const skirt = 1.25 + o.variant * 0.3;
    tree.lathe(0, 0, 0, [[o.r * 0.75, -0.4], [o.r * 0.5, 0.3], [o.r * 0.32, height * 0.5], [o.r * 0.2, height * 0.72]], TRUNK[0], TRUNK[1], 7);
    for (let i = 0; i < 4; i += 1) {
      const base = height * (0.24 + i * 0.17);
      const tier = Math.min(height * 0.3, height - base);
      const radius = skirt * (1 - i * 0.22);
      const k = hash2(Math.round(o.x * 3) + i * 13, Math.round(o.z * 3));
      // 轮廓从裙底的中心出发：先往外到裙边（朝下的底面，暗），再往上收到尖（朝天的一面，亮）。
      tree.lathe(0, 0, 0, [[0, base + 0.1], [radius, base], [radius * 0.45, base + tier * 0.5], [0, base + tier]], shade(leaf[0], 0.8), mix(leaf[1], leaf[2], 0.2 + k * 0.4 + i * 0.1), 8);
    }
  }
  kit.append(tree, { x: o.x, y, z: o.z, yaw: rnd * Math.PI * 2 });
}

/** 一块石头（占位模型）：有棱有面的岩块，下半截埋在土里；大石头旁边靠一块小的，顶上压一块斜的岩板。 */
export function addRock(kit: MeshKit, o: Obstacle, y: number): void {
  const ring = groundRing(o.x, o.z);
  const rnd = hash2(Math.round(o.x * 5), Math.round(o.z * 5));
  const c = ROCKS[ring]!;
  const rock = new MeshKit();
  const h = o.r * (0.5 + o.variant * 0.45);
  // 主体：平面着色的低面数椭球（一个个朝向不同的面，受光后自然有明暗）。半径取 0.95：不超出碰撞圆。
  const rx = o.r * 0.95, rz = o.r * (0.7 + rnd * 0.16);
  rock.blob(0, h * 0.2, 0, rx, h * 0.8, rz, 7, 4, c[0], mix(c[1], c[2], 0.55));
  // 顶上一块斜压着的岩板，颜色亮一点（受光面）。
  const slab = new MeshKit();
  slab.blob(0, 0, 0, o.r * 0.5, h * 0.3, o.r * 0.4, 6, 3, c[1], c[2]);
  rock.append(slab, { x: -o.r * 0.15, y: h * 0.72, z: o.r * 0.1, yaw: rnd * 4 });
  if (o.r > 1.2) {
    const side = new MeshKit();
    side.blob(0, h * 0.08, 0, o.r * 0.5, h * 0.5, o.r * 0.4, 6, 3, c[0], c[1]);
    rock.append(side, { x: o.r * 0.38, y: 0, z: o.r * 0.26, yaw: rnd * 5 });
  }
  const moss = MOSS[ring];
  if (moss && rnd > 0.3) rock.blob(o.r * 0.1, h * 0.92, -o.r * 0.12, rx * 0.5, h * 0.13, rz * 0.5, 7, 3, moss[0], moss[1]);
  kit.append(rock, { x: o.x, y, z: o.z, yaw: rnd * Math.PI * 2 });
}

/** 废墟六个段落在接管表位掩码里各占的那一位（env-rules.ts 的 RUIN_SECTIONS）。 */
const SKIP_WALL = ruinSectionBit('wall');
const SKIP_CORNER = ruinSectionBit('corner');
const SKIP_ARCH = ruinSectionBit('arch');
const SKIP_PILLAR = ruinSectionBit('pillar');
const SKIP_RUBBLE = ruinSectionBit('rubble');
const SKIP_BANNER = ruinSectionBit('banner');
/** 接管表里多出来的一位：不画那块铜绿屋面板（段落只用到低六位）。 */
export const RUIN_NO_SLAB = 64;

/** 一块石灰岩方料：k（0～1）决定它偏暗还是偏亮，越高的地方越亮一点（风吹日晒的顶面）。 */
function block(ruin: MeshKit, x: number, bottom: number, z: number, sx: number, sy: number, sz: number, k: number, yaw = 0): void {
  const lift = Math.min(1, (bottom + sy) / 4);
  ruin.box(x, bottom + sy / 2, z, sx, sy, sz, mix(mix(STONE[0], STONE[1], k), STONE[2], lift * 0.45), 1, yaw);
}

/**
 * 一处废墟（占位模型）：旧地基（占地 = 碰撞圆）+ 断墙、半塌的石拱、断柱、碎石、破旗。全部在碰撞圆以内、5 米以下。
 *
 * 画的顺序是“地基 → 断墙 → 转角 → 石拱 → 断柱 → 碎石 → 铜绿屋面板 → 破旗”。skip 是位掩码（env-rules.ts 的 ruinSectionBit）：
 * 哪几个段落已经由美术模型画了（废墟配方，env-plan-ruins.ts），这里就不画那几段；不传 = 全画，输出和接美术套件之前逐顶点相同（金样测试守着）。
 * 地基和屋面板不在掩码里，永远由程序画——地基是“占地 = 碰撞圆”的依据。小废墟（半径不到 RUIN_SMALL_RADIUS）不分段，skip 对它不起作用。
 */
export function addRuin(kit: MeshKit, o: Obstacle, y: number, skip = 0): void {
  const rnd = hash2(Math.round(o.x * 3), Math.round(o.z * 3));
  const rand = (n: number) => hash2(Math.round(o.x * 3) + n * 17, Math.round(o.z * 3) - n * 5);
  const r = o.r;
  const ruin = new MeshKit();
  // 地基：一圈磨圆了边的旧石板台，埋进土里半米。
  ruin.lathe(0, 0, 0, [[r, -0.5], [r, 0.14], [r * 0.985, 0.24], [r * 0.93, RUIN_FLOOR], [0, RUIN_FLOOR]], STONE[0], mix(STONE[0], STONE[1], 0.7), 28);
  const column = Math.min(0.45, Math.max(0.2, r * 0.12));
  if (r < RUIN_SMALL_RADIUS) {
    // 小废墟：一根断柱、一块方料、两块碎石。
    ruin.lathe(0, 0, 0, [[column * 1.4, RUIN_FLOOR], [column * 1.4, RUIN_FLOOR + 0.18], [column, RUIN_FLOOR + 0.3], [column * 0.94, 1.5 + o.variant], [column * 0.5, 1.6 + o.variant], [0, 1.6 + o.variant]], STONE[0], STONE[2], 10);
    block(ruin, r * 0.45, RUIN_FLOOR, -r * 0.3, r * 0.4, 0.3, r * 0.3, rand(1), rnd * 3);
    ruin.blob(-r * 0.4, RUIN_FLOOR + 0.05, r * 0.35, r * 0.2, 0.16, r * 0.16, 5, 3, STONE[0], STONE[1]);
    kit.append(ruin, { x: o.x, y, z: o.z, yaw: rnd * Math.PI * 2 });
    return;
  }
  // 左右镜像：一半的废墟高的一头在左，一半在右。
  const dir = rnd > 0.5 ? 1 : -1;
  // 断墙：沿 x 方向的五段，从一头的整墙高一段段塌到另一头只剩墙脚；每段顶上再压一块小一圈的方料（参差的墙头）。
  const wallHeight = 3.2 + o.variant * 0.9;
  const thick = Math.min(0.6, r * 0.16);
  const wallZ = -r * 0.42;
  const span = (r * 1.24) / 5;
  const steps = [1, 0.82, 0.55, 0.3, 0.12] as const;
  for (let i = 0; i < 5 && (skip & SKIP_WALL) === 0; i += 1) {
    const x = dir * (r * 0.62 - span * (i + 0.5));
    const hgt = wallHeight * steps[i]! * (0.92 + rand(i) * 0.12) - 0.3;
    block(ruin, x, RUIN_FLOOR, wallZ, span, hgt, thick * (0.9 + rand(i + 9) * 0.1), rand(i + 20));
    if (i < 4) block(ruin, x + dir * span * 0.12, RUIN_FLOOR + hgt, wallZ, span * 0.62, 0.3, thick * 0.85, rand(i + 30));
  }
  // 转角：高的那一头往里拐出两段。
  for (let i = 0; i < 2 && (skip & SKIP_CORNER) === 0; i += 1) {
    const hgt = wallHeight * (i === 0 ? 0.86 : 0.42);
    block(ruin, dir * (r * 0.62 - thick / 2), RUIN_FLOOR, wallZ + thick / 2 + r * 0.15 * (i + 0.5), thick, hgt, r * 0.15, rand(i + 40));
  }
  // 石拱：两根门墩 + 叠涩的拱券（一块块往中间探的方料）。一半的废墟只剩半边拱。
  const half = Math.min(r * 0.34, 1.2);
  const pier = Math.min(0.7, r * 0.2);
  const archZ = r * 0.38;
  const spring = RUIN_FLOOR + 2.3 + o.variant * 0.5;
  const whole = rand(50) > 0.5;
  for (const side of (skip & SKIP_ARCH) === 0 ? [-1, 1] : []) {
    const standing = whole || side === dir;
    block(ruin, side * half, RUIN_FLOOR, archZ, pier, (standing ? spring : spring * (0.3 + rand(51) * 0.25)) - RUIN_FLOOR, pier, rand(side + 52));
    if (!standing) continue;
    // 拱券：从门墩顶往中间三步，每步探出去一点、抬高一点。
    for (let n = 0; n < 2; n += 1) {
      const a = ((n + 0.5) / 3) * (Math.PI / 2);
      if (n === 2 && !whole) break;
      block(ruin, side * half * Math.cos(a), spring + half * Math.sin(a) - 0.2, archZ, half * 0.5, 0.4, pier * 0.9, rand(n + 60 + side));
    }
  }
  // 拱心石（只有整拱才有）。
  if (whole && (skip & SKIP_ARCH) === 0) block(ruin, 0, spring + half - 0.1, archZ, half * 0.5, 0.45, pier, 0.8);
  // 一根断柱，和倒在地基上的一截柱鼓。
  if ((skip & SKIP_PILLAR) === 0) {
    const stump = 0.9 + rand(70) * 1.1;
    ruin.lathe(-dir * r * 0.34, 0, -r * 0.02, [[column * 1.4, RUIN_FLOOR], [column * 1.4, RUIN_FLOOR + 0.2], [column, RUIN_FLOOR + 0.34], [column * 0.94, RUIN_FLOOR + stump], [column * 0.6, RUIN_FLOOR + stump + 0.1], [0, RUIN_FLOOR + stump + 0.1]], STONE[0], STONE[2], 10);
    const drum = new MeshKit();
    drum.lathe(0, 0, 0, [[0, -r * 0.2], [column * 0.94, -r * 0.2], [column, r * 0.2], [0, r * 0.2]], STONE[1], STONE[2], 10, 'z');
    ruin.append(drum, { x: dir * r * 0.18, y: RUIN_FLOOR + column, z: r * 0.02, yaw: 0.6 + rnd * 2 });
  }
  // 碎石：墙脚和拱下散着几块。
  for (let i = 0; i < 4 && (skip & SKIP_RUBBLE) === 0; i += 1) {
    const a = rand(80 + i) * Math.PI * 2, d = r * (0.2 + rand(84 + i) * 0.5);
    const size = 0.22 + rand(88 + i) * 0.25;
    ruin.blob(Math.sin(a) * d, RUIN_FLOOR + size * 0.25, Math.cos(a) * d, size, size * 0.6, size * 0.8, 5, 3, STONE[0], STONE[1]);
  }
  // 一块掉下来的铜绿屋面板（平放在地基上）。它和地基一样由程序画；换成美术模型以后它显得突兀，世界地形上不画（RUIN_NO_SLAB）。
  if ((skip & RUIN_NO_SLAB) === 0) block(ruin, -dir * r * 0.5, RUIN_FLOOR, r * 0.3, r * 0.2, 0.07, r * 0.13, 0, rnd * 2);
  if ((skip & RUIN_NO_SLAB) === 0) ruin.box(-dir * r * 0.5, RUIN_FLOOR + 0.1, r * 0.3, r * 0.18, 0.05, r * 0.11, COPPER[1], 1, rnd * 2);
  if (r >= 2.4 && (skip & SKIP_BANNER) === 0) {
    // 破旗：一根木旗杆+ 横杆 + 两条长短不一的褪色绯红布。
    const px = -dir * r * 0.62, pz = -r * 0.1;
    const pole = Math.min(4.3, wallHeight + 0.5);
    ruin.prism(px, RUIN_FLOOR, pz, 0.08, 0.05, pole, 6, TRUNK[0], TRUNK[2]);
    ruin.box(px, RUIN_FLOOR + pole - 0.25, pz + 0.3, 0.07, 0.07, 0.8, TRUNK[1]);
    ruin.box(px, RUIN_FLOOR + pole - 0.95, pz + 0.2, 0.04, 1.3, 0.34, BANNER[1]);
    ruin.box(px, RUIN_FLOOR + pole - 0.75, pz + 0.52, 0.04, 0.9, 0.26, BANNER[0]);
  }
  kit.append(ruin, { x: o.x, y, z: o.z, yaw: rnd * Math.PI * 2 });
}

export interface SceneryView {
  /** 全部实体：摆设块在前，装饰块在后。 */
  readonly entities: readonly EntityHandle[];
  /** 还有几块装饰等着重画（见 setClaims 的 spread）。 */
  readonly pending: number;
  /**
   * 换一张接管表（哪些占位已经由美术模型画了，见 env-plan-obstacles.ts 的 SceneryClaims；null = 都不接管）。
   * 只重建变了的部分：障碍那一栏变了重建摆设块；装饰那一栏变了，只重画里面有装饰换了主的那几块（装饰的位置不用重算，只是少画被接管的那几件）。
   * spread = true：装饰块不在这一下里重画，而是排队——之后每调一次 step() 重画一块。环境套件加载完成的那一帧用它：
   * 十几块装饰一口气重画要三四百毫秒，摊开以后每帧只多十几二十毫秒；那零点几秒里个别灌木会“模型和占位叠在一起”，看不出来。
   */
  setClaims(claims: SceneryClaims | null, spread?: boolean): void;
  /** 重画排着队的装饰块里的下一块（没有排队的就什么都不做）。返回还剩几块。 */
  step(): number;
  dispose(): void;
}

/**
 * 占位摆设按 4×4 块拼好的网格（纯拼装，不碰引擎）。claims = 接管表，不传 = 全部都画：
 * 树 / 石头那一格是 1 的整个跳过；废墟那一格是“哪几个段落由模型画”的位掩码，只少画那几段（地基和屋面板照画）。
 */
export function buildSceneryKits(field: HeightField, obstacles: readonly Obstacle[], claims: SceneryClaims | null = null): MeshKit[] {
  const kits: MeshKit[] = Array.from({ length: GRID * GRID }, () => new MeshKit());
  const cellOf = (v: number) => Math.min(GRID - 1, Math.max(0, Math.floor(((v + MAP_RADIUS) / (MAP_RADIUS * 2)) * GRID)));
  for (let i = 0; i < obstacles.length; i += 1) {
    const o = obstacles[i]!;
    const claim = claims === null ? 0 : (claims.obstacles[i] ?? 0);
    if (o.kind !== 'ruin' && claim === 1) continue;
    const kit = kits[cellOf(o.z) * GRID + cellOf(o.x)]!;
    const y = field.sample(o.x, o.z);
    if (o.kind === 'tree') addTree(kit, o, y);
    else if (o.kind === 'rock') addRock(kit, o, y);
    else addRuin(kit, o, y, claim);
  }
  return kits;
}

/** 两张接管表（某一栏）是不是一样：null 和“全是 0”算一样。 */
function sameMask(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean {
  const n = Math.max(a?.length ?? 0, b?.length ?? 0);
  for (let i = 0; i < n; i += 1) if ((a?.[i] ?? 0) !== (b?.[i] ?? 0)) return false;
  return true;
}

/**
 * claims = 开局就已经由美术模型接管的占位（不传 = 没有，和接美术套件之前完全一样）。
 * decorItems = 这张地图的装饰规划（ground-decor.ts 的 planDecor）；调用方已经算过的话传进来，省得再算一遍；不传就在这里算。
 */
export function createScenery(
  world: World,
  assets: AssetRegistry,
  material: MaterialHandle,
  field: HeightField,
  obstacles: readonly Obstacle[],
  claims: SceneryClaims | null = null,
  decorItems: readonly DecorItem[] | null = null,
): SceneryView {
  const spawn = (into: EntityHandle[], kit: MeshKit, cast: boolean) => {
    if (kit.triangleCount === 0) return;
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    into.push(
      world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: ShadowParticipation, data: { cast, receive: true } },
          { component: Mobility, data: { kind: MobilityKindValue.static } },
        )
        .unwrap(),
    );
    assets.release(mesh).unwrap();
  };
  /** 建一个块实体（空的块不建，返回 null）。 */
  const spawnOne = (kit: MeshKit, cast: boolean): EntityHandle | null => {
    const made: EntityHandle[] = [];
    spawn(made, kit, cast);
    return made[0] ?? null;
  };
  const props: EntityHandle[] = [];
  /** 装饰块：下标 = 块号，空的块是 null（entities 里跳过）。 */
  let decor: (EntityHandle | null)[] = [];
  const items = decorItems ?? planDecor(field, obstacles);
  /** 每一块里有哪些装饰：第一次要“只重画几块”时才算。 */
  let cells: number[][] | null = null;
  /** 排队等着重画的装饰块（块号）。 */
  let queue: number[] = [];
  let current = claims;
  let disposed = false;
  const buildProps = (now: SceneryClaims | null) => {
    for (const kit of buildSceneryKits(field, obstacles, now)) spawn(props, kit, true);
  };
  // 草丛 / 野花 / 碎石：太小，影子只会在地上变成噪点，所以不投影子（也省掉三级阴影里的重复绘制）。
  const rebuildCell = (cell: number) => {
    cells ??= decorCells(items);
    // 先建新的、再拆旧的：同一帧里换完，画面不会空一帧。
    const old = decor[cell] ?? null;
    decor[cell] = spawnOne(drawDecorCell(field, items, cells[cell]!, current?.decor ?? null), false);
    if (old !== null) world.despawn(old).unwrap();
  };
  buildProps(claims);
  decor = drawDecor(field, items, claims?.decor ?? null).map((kit) => spawnOne(kit, false));
  return {
    get entities() {
      return [...props, ...decor.filter((e): e is EntityHandle => e !== null)];
    },
    get pending() {
      return queue.length;
    },
    setClaims(next, spread = false) {
      if (disposed) return;
      if (!sameMask(current?.obstacles, next?.obstacles)) {
        // 先建新的、再拆旧的。
        const old = props.splice(0);
        buildProps(next);
        for (const e of old) world.despawn(e).unwrap();
      }
      const before = current?.decor ?? null, after = next?.decor ?? null;
      current = next;
      if (!sameMask(before, after)) {
        cells ??= decorCells(items);
        // 只有“里面有装饰换了主”的块要重画；已经在排队的块留在队里（轮到它时按最新的表画）。
        for (let cell = 0; cell < cells.length; cell += 1) {
          if (queue.includes(cell)) continue;
          if (cells[cell]!.some((i) => (before?.[i] ?? 0) !== (after?.[i] ?? 0))) queue.push(cell);
        }
      }
      if (!spread) while (queue.length > 0) rebuildCell(queue.shift()!);
    },
    step() {
      if (disposed || queue.length === 0) return 0;
      rebuildCell(queue.shift()!);
      return queue.length;
    },
    dispose() {
      disposed = true;
      queue = [];
      for (const e of [...props.splice(0), ...decor.splice(0)]) if (e !== null) world.despawn(e).unwrap();
    },
  };
}

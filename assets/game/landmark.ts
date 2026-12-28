/**
 * 地图中心的地标「龙眠王座」（每局都一样，只建一次）。原创设计：一座被龙焰烧黑的露天王庭，烬冠古龙睡在正中。
 * **占位模型**：正式的王座套件（env.throne_landmark）由美术团队提供（docs/asset-list.md）。套件到货后，场地外的立体构件
 *（王座、宝藏堆、断拱、方尖碑）一座一座换成美术模型（env-plan-landmark.ts 摆，位置常量在 landmark-layout.ts，两边共用）；
 * 哪一座换了，这里就不再画哪一座（buildThrone / buildThroneGlow 的 skip，LandmarkView.applyClaims）。王庭地面和贴地的发光图案一直由这里画。
 * 这里的东西都没有碰撞（规则层不知道它们），所以分两类摆：
 *  - 首领场地以内（半径 30 米）只有贴地的东西，不挡路、不挡视线：
 *    · 王庭的地面（buildDais）：一圈圈错缝的焦黑石板（缺了几块，露出底下的黑土），越靠中心烧得越黑；
 *      一道断断续续的旧青铜嵌线、四条磨得发白的甬道、一圈风化石灰岩的矮台沿，正中是一枚发黑的青铜“烬冠”八角徽；
 *    · 发光的贴地图案（buildGroundGlow）：从龙身下向外爬的橙色余烬裂纹，和两圈青蓝色的符文线、四个符文徽。
 *  - 场地以外（buildThrone，受光、投影子）：
 *    · 正北（画面上方）是破碎的石王座：三级台基、座、高靠背，靠背顶上是三根冠齿（断了一根）；两侧各一根方尖石柱，脚下两堆旧金宝藏；
 *    · 围着场地一圈六座巨型断拱：靠近王座的两座还架着拱，越往南塌得越厉害（南边的只剩矮墩——镜头从南往北看，南边的东西高了会挡住场地）；
 *    · 四个斜角上各一座玄武岩的符文方尖碑（南边两座是断的），碑身的符文带和王座靠背上的余烬宝石发光（buildThroneGlow）。
 *  - 正中一道很淡的橙色热气柱（半透明，下亮上淡）。
 * 已知的占位期缺点：场地外这些石头没有碰撞，人能穿过去；王座靠背后面约 5 米的一条地面会被它挡住。
 * 颜色全部来自 palette.ts；受光的部分用 ground / scenery 材质 × 顶点色，发光的部分用 glow / glowSoft。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { MAP_RADIUS } from '../sim/config.ts';
import {
  ARCH_COUNT, ARCH_HALF, ARCH_RADIUS, ARENA, archAngle, OBELISK, obelisk, OBELISK_COUNT, SINK, southern, THRONE_BACK, THRONE_FLOOR, THRONE_RADIUS, THRONE_STEPS,
  type LandmarkPartId,
} from './landmark-layout.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import { hex, MeshKit, mix, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { GROUND, PROPS } from './palette.ts';
import { hash2, RING_INNER, type HeightField } from './terrain-mesh.ts';

// 净空线和王座限高搬到了 landmark-layout.ts（占位和美术模型共用），这里照旧转出去。
export { THRONE_CLEARANCE, THRONE_MAX_HEIGHT } from './landmark-layout.ts';

/** 哪些构件不画（已经由美术模型接管）；不传 / 空 = 全画。 */
export type LandmarkSkip = ReadonlySet<LandmarkPartId>;
const NO_SKIP: LandmarkSkip = new Set<LandmarkPartId>();
/** 发光体的亮度倍数（泛光阈值 1.1）：裂纹和符文只要“亮一点、带一圈淡淡的光晕”，不能亮到发白丢掉颜色。 */
const EMBER: Rgb = shade(hex(GROUND[3].accent), 0.8);
const RUNE: Rgb = shade(hex(PROPS.crystal[1]), 0.9);
const HEAT: Rgb = shade(hex(GROUND[3].accent), 1.2);
/** 裂纹里平时的颜色：深余烬红（不泛光）；裂纹两边烧焦的黑缝；刻进石板的符文槽（冷的深灰）和槽底那一线淡青光。 */
const EMBER_DEEP: Rgb = mix(hex('#3a0f08'), hex(GROUND[3].accent), 0.3);
const CRACK_CHAR: Rgb = shade(hex(GROUND[3].dark), 0.22);
const GROOVE: Rgb = shade(hex(PROPS.rock[0]), 0.3);
const RUNE_FAINT: Rgb = mix(GROOVE, hex(PROPS.crystal[1]), 0.5);

const FLOOR = { base: hex(GROUND[3].base), light: hex(GROUND[3].light), dark: hex(GROUND[3].dark) };
const GROUT = shade(hex(GROUND[3].dark), 0.6);
/** 龙焰烧过的焦黑。 */
const CHAR = shade(hex(GROUND[3].dark), 0.45);
const BRONZE = PROPS.gold.map((c) => hex(c));
const LIME = PROPS.marble.map((c) => hex(c));
const BASALT = PROPS.rock.map((c) => shade(hex(c), 0.7));

/**
 * 贴地图案的三层高度（米）：石板缝的底色 < 石板 < 镶嵌（青铜线、甬道、圆徽，内部再按 0.006 一层叠三层）。
 * 整块图案最高 0.06 米：必须低于脚下软阴影圆片的高度（blob-shadow.ts 的 BLOB_SHADOW_LIFT = 0.07），否则会把影子盖住。
 */
export const DAIS_GROUT_Y = 0.012;
export const DAIS_TILE_Y = 0.024;
export const DAIS_INLAY_Y = 0.036;
/** 王庭地面图案（含台沿）的最高点（米）。 */
export const DAIS_TOP = 0.06;
/** 发光的贴地线条抬高这么多，避免和地面抢深度。 */
const GLOW_LIFT = 0.14;

/** 一段贴地的圆环（法线朝上）：半径 r0～r1、角度 a0～a1，切成 steps 段。 */
function arcBand(kit: MeshKit, r0: number, r1: number, a0: number, a1: number, y: number, color: Rgb, steps: number): void {
  for (let s = 0; s < steps; s += 1) {
    const u0 = a0 + ((a1 - a0) * s) / steps, u1 = a0 + ((a1 - a0) * (s + 1)) / steps;
    const p = (r: number, u: number): Vec3 => [Math.sin(u) * r, y, Math.cos(u) * r];
    if (r0 <= 1e-6) kit.tri(p(0, u0), p(r1, u0), p(r1, u1), color, [0, 1, 0]);
    else kit.quad(p(r0, u0), p(r1, u0), p(r1, u1), p(r0, u1), color, [0, 1, 0]);
  }
}

/** 一圈错缝的石板：每块四周各缩进一点，露出下面的缝；越靠中心烧得越黑；偶尔缺一块。 */
function tileRing(kit: MeshKit, index: number, r0: number, r1: number): void {
  const mid = (r0 + r1) / 2, gap = 0.08;
  const count = Math.max(8, Math.round((Math.PI * 2 * mid) / 3.2));
  const span = (Math.PI * 2) / count;
  // 离中心 6 米以内全黑，16 米以外不受影响。
  const burn = Math.min(1, Math.max(0, (16 - mid) / 10));
  for (let t = 0; t < count; t += 1) {
    const a0 = (t + (index % 2) * 0.5) * span;
    const k = hash2(index * 17 + 5, t * 3 + 1);
    if (hash2(index * 29 + 3, t * 7 + 11) > 0.93) continue;
    const stone = k < 0.22 ? FLOOR.light : k > 0.86 ? mix(FLOOR.base, FLOOR.dark, 0.6) : mix(FLOOR.base, FLOOR.light, (k - 0.22) * 0.4);
    arcBand(kit, r0 + gap, r1 - gap, a0 + gap / mid, a0 + span - gap / mid, DAIS_TILE_Y, mix(stone, CHAR, burn * 0.8), 2);
  }
}

/** 贴地的长方形（u 沿 angle 方向往外，v 横向）。 */
function radialRect(kit: MeshKit, angle: number, u0: number, u1: number, v0: number, v1: number, y: number, color: Rgb): void {
  const sin = Math.sin(angle), cos = Math.cos(angle);
  const p = (u: number, v: number): Vec3 => [sin * u + cos * v, y, cos * u - sin * v];
  kit.quad(p(u0, v0), p(u1, v0), p(u1, v1), p(u0, v1), color, [0, 1, 0]);
}

/** 贴地的星形：points 个尖，外半径 outer、内半径 inner，中心在 (cx, cz)。相邻的两瓣用两种颜色。 */
function star(kit: MeshKit, cx: number, cz: number, y: number, points: number, outer: number, inner: number, a: Rgb, b: Rgb, turn = 0): void {
  for (let i = 0; i < points; i += 1) {
    const u = turn + (i / points) * Math.PI * 2, half = Math.PI / points;
    const tip: Vec3 = [cx + Math.sin(u) * outer, y, cz + Math.cos(u) * outer];
    const left: Vec3 = [cx + Math.sin(u - half) * inner, y, cz + Math.cos(u - half) * inner];
    const right: Vec3 = [cx + Math.sin(u + half) * inner, y, cz + Math.cos(u + half) * inner];
    kit.tri([cx, y, cz], left, tip, a, [0, 1, 0]);
    kit.tri([cx, y, cz], tip, right, b, [0, 1, 0]);
  }
}

/** 王庭的地面（受光，接收影子）。场地范围内地形是平的（高度 0），所以整块图案是一张平面。 */
/** 王庭的地面（受光，接收影子）。场地范围内地形是平的（高度 0），所以整块图案是一张平面。 */
export function buildDais(): MeshKit {
  const kit = new MeshKit();
  const full = Math.PI * 2;
  // 最底下一整片石板缝的颜色。
  arcBand(kit, 0, ARENA - 0.4, 0, full, DAIS_GROUT_Y, GROUT, 64);
  // 石板：里面 4 圈、外面 6 圈，中间隔一道青铜嵌线。
  const innerEdge = 4.5, inlay = 13.3, outerStart = 13.7, outerEdge = ARENA - 2.5;
  for (let k = 0; k < 4; k += 1) tileRing(kit, k, innerEdge + ((inlay - innerEdge) * k) / 4, innerEdge + ((inlay - innerEdge) * (k + 1)) / 4);
  for (let k = 0; k < 6; k += 1) tileRing(kit, k + 4, outerStart + ((outerEdge - outerStart) * k) / 6, outerStart + ((outerEdge - outerStart) * (k + 1)) / 6);
  // 青铜嵌线：发黑、断断续续（十二段里缺三段）。
  for (let i = 0; i < 12; i += 1) {
    if (i % 4 === 2) continue;
    arcBand(kit, inlay, outerStart, (i / 12) * full + 0.02, ((i + 1) / 12) * full - 0.02, DAIS_INLAY_Y, mix(BRONZE[0]!, CHAR, 0.35), 6);
  }
  // 外沿：一圈磨旧的石灰岩镶边，夹一道暗青铜线。
  arcBand(kit, outerEdge, outerEdge + 0.3, 0, full, DAIS_INLAY_Y, BRONZE[0]!, 96);
  arcBand(kit, outerEdge + 0.3, outerEdge + 1.9, 0, full, DAIS_INLAY_Y, mix(LIME[0]!, FLOOR.base, 0.45), 96);
  // 台沿：一圈矮矮的圆边石（高 6 厘米，只是看着有一点厚度，不挡路，也不盖住脚下的软阴影）。
  kit.lathe(0, 0, 0, [[ARENA - 0.62, 0], [ARENA - 0.5, DAIS_TOP * 0.85], [ARENA, DAIS_TOP], [ARENA + 0.5, DAIS_TOP * 0.7], [ARENA + 0.7, -0.12]], LIME[0]!, LIME[1]!, 72);
  // 四个正方向的甬道：被走得发白的石板，一道道横缝。
  const lane = mix(LIME[0]!, FLOOR.light, 0.5);
  for (let d = 0; d < 4; d += 1) {
    const angle = (d / 4) * full;
    const u0 = outerStart + 0.5, u1 = outerEdge - 0.2, half = 2.2;
    radialRect(kit, angle, u0, u1, -half, half, DAIS_INLAY_Y, GROUT);
    for (let u = u0 + 0.12; u < u1 - 0.5; u += 1.5) {
      const k = hash2(d * 13 + 1, Math.round(u * 10));
      radialRect(kit, angle, u, Math.min(u1 - 0.12, u + 1.38), -half + 0.12, half - 0.12, DAIS_INLAY_Y + 0.006, mix(lane, FLOOR.base, k * 0.5));
    }
  }
  // 正中：一片烧焦的圆，上面一枚发黑的青铜“烬冠”八角徽。
  arcBand(kit, 0, innerEdge, 0, full, DAIS_INLAY_Y, mix(BRONZE[0]!, CHAR, 0.5), 40);
  arcBand(kit, 0, innerEdge - 0.35, 0, full, DAIS_INLAY_Y + 0.006, CHAR, 40);
  star(kit, 0, 0, DAIS_INLAY_Y + 0.012, 8, 3.7, 1.7, mix(BRONZE[1]!, CHAR, 0.45), mix(BRONZE[0]!, CHAR, 0.45));
  arcBand(kit, 0, 0.9, 0, full, DAIS_INLAY_Y + 0.018, CHAR, 16);
  return kit;
}

/**
 * 贴地的一条带子：沿折线走，每个点有自己的半宽和颜色（顶点色在段内渐变），拐点处用两边走向的平均做斜接，没有缝也没有圆点。
 * 第 5 轮返修：以前是“等宽的亮线 + 每个拐点一个圆点”，看着像一张网络拓扑图盖在石板上。
 */
function band(kit: MeshKit, field: HeightField, points: readonly (readonly [number, number])[], halfAt: (i: number) => number, colorAt: (i: number) => Rgb, lift: number): void {
  const n = points.length;
  if (n < 2) return;
  const first = kit.vertexCount;
  for (let i = 0; i < n; i += 1) {
    const [x, z] = points[i]!;
    const [px, pz] = points[Math.max(0, i - 1)]!, [qx, qz] = points[Math.min(n - 1, i + 1)]!;
    const len = Math.hypot(qx - px, qz - pz) || 1;
    const h = halfAt(i), nx = (-(qz - pz) / len) * h, nz = ((qx - px) / len) * h;
    const c = colorAt(i);
    kit.vert([x - nx, field.sample(x - nx, z - nz) + lift, z - nz], [0, 1, 0], c);
    kit.vert([x + nx, field.sample(x + nx, z + nz) + lift, z + nz], [0, 1, 0], c);
  }
  for (let i = 0; i + 1 < n; i += 1) {
    const k = first + i * 2;
    // glow 材质是双面的，所以不用管折线往哪边拐（绕向不影响能不能看见）。
    kit.indices.push(k, k + 2, k + 3, k, k + 3, k + 1);
  }
}

/** 把折线每段再切成几小段，并横向抖一点：裂纹是毛糙的，不是尺子画的直线。两端不动。 */
export function jagged(points: readonly (readonly [number, number])[], seed: number, pieces: number, wobble: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [x0, z0] = points[i]!, [x1, z1] = points[i + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0) || 1;
    const nx = -(z1 - z0) / len, nz = (x1 - x0) / len;
    for (let p = 0; p < pieces; p += 1) {
      const t = p / pieces;
      const j = p === 0 ? 0 : (hash2(seed * 31 + i * 7 + p, 3) - 0.5) * 2 * wobble;
      out.push([x0 + (x1 - x0) * t + nx * j, z0 + (z1 - z0) * t + nz * j]);
    }
  }
  const last = points[points.length - 1]!;
  out.push([last[0], last[1]]);
  return out;
}

/**
 * 一道余烬裂纹：底下一条烧焦的黑缝（宽一点，两头收尖），缝里一线暗红的余烬，只有零星几小段是烧得发亮的“热点”。
 * width = 最宽处的缝宽（米）；heat = 整条的冷热（0～1，越靠王庭中心越热）。
 */
export function emberCrack(kit: MeshKit, field: HeightField, raw: readonly (readonly [number, number])[], seed: number, width: number, heat: number): void {
  const points = jagged(raw, seed, 4, width * 1.6);
  const n = points.length;
  // 两头收尖、中间鼓，再叠一层逐点的粗细抖动。
  const taper = (i: number): number => Math.pow(Math.sin(((i + 0.35) / (n - 0.3)) * Math.PI), 0.6) * (0.55 + hash2(seed * 13 + i, 71) * 0.9);
  band(kit, field, points, (i) => width * 0.26 * taper(i), () => CRACK_CHAR, GLOW_LIFT);
  // 热点：每隔一段出现一次，前后各一两个点渐亮渐暗。
  const hot = (i: number): number => {
    const k = hash2(seed * 17 + Math.floor(i / 3), 5);
    return k > 0.72 ? Math.pow(Math.sin(((i % 3) + 0.5) / 3 * Math.PI), 2) * (k - 0.72) / 0.28 : 0;
  };
  // 余烬线比黑缝高 3 厘米：只差几毫米的话远处会和黑缝抢深度，余烬线时有时无。
  band(kit, field, points, (i) => width * 0.1 * taper(i) * (1 + hot(i) * 0.8), (i) => mix(shade(EMBER_DEEP, 0.55 + heat * 0.6), HEAT, hot(i) * heat), GLOW_LIFT + 0.03);
}

/** 一段刻进石板的符文槽：一道深色的槽，槽底一线很淡的青光（不是霓虹灯管）。width = 槽宽（米）。 */
function runeGroove(kit: MeshKit, field: HeightField, points: readonly (readonly [number, number])[], width: number): void {
  band(kit, field, points, () => width * 0.5, () => GROOVE, GLOW_LIFT);
  band(kit, field, points, (i) => width * (0.1 + 0.05 * Math.sin(i * 1.7)), (i) => shade(RUNE_FAINT, 0.75 + 0.25 * Math.sin(i * 0.9)), GLOW_LIFT + 0.03);
}

/** 王庭里外那 52 道余烬裂纹各从哪裂到哪（world 坐标的折线）、是不是在王庭里、有多热（0～1）。throne-mood.ts 也照它画裂纹边上的光晕、撒火星。 */
export function courtCracks(): readonly { readonly points: readonly (readonly [number, number])[]; readonly near: boolean; readonly heat: number }[] {
  const outer = RING_INNER * MAP_RADIUS;
  return Array.from({ length: 52 }, (_, c) => {
    const near = c < 36;
    let r = near ? 5 + hash2(c, 23) * (ARENA - 8) : ARENA + 3 + hash2(c, 23) * (outer - ARENA) * 0.45;
    let a = hash2(c, 11) * Math.PI * 2;
    const points: [number, number][] = [];
    const steps = 3 + Math.floor(hash2(c, 37) * 4);
    for (let s = 0; s <= steps; s += 1) {
      points.push([Math.sin(a) * r, Math.cos(a) * r]);
      r = Math.min(outer, r + 1.6 + hash2(c, 50 + s) * 2.2);
      a += ((hash2(c, 90 + s) - 0.5) * 6) / r;
    }
    return { points, near, heat: near ? 0.6 + hash2(c, 7) * 0.4 : 0.25 + hash2(c, 7) * 0.2 };
  });
}

/** 贴地的图案：从王庭中心向外爬的余烬裂纹（焦黑的缝 + 暗红的余烬），和两圈刻出来的符文槽、四个符文徽（深槽 + 淡青光）。 */
export function buildGroundGlow(field: HeightField): MeshKit {
  const kit = new MeshKit();
  // 余烬裂纹：大部分从王庭里出发往外走，越往外越细、越暗；一小部分散在废堡环带靠里的地方。
  courtCracks().forEach(({ points, near, heat }, c) => emberCrack(kit, field, points, c, (near ? 0.2 : 0.15) + hash2(c, 5) * 0.14, heat));
  // 符文槽：外圈压在石灰岩镶边上，内圈在青铜嵌线里面一点；每隔几段留一个缺口，像刻出来的。
  for (const [radius, width] of [[ARENA - 1.55, 0.2], [11.2, 0.16]] as const) {
    const points: [number, number][] = [];
    for (let i = 0; i <= 96; i += 1) {
      const a = (i / 96) * Math.PI * 2;
      points.push([Math.sin(a) * radius, Math.cos(a) * radius]);
      if (i % 12 === 10) {
        runeGroove(kit, field, points, width);
        points.length = 0;
      }
    }
    runeGroove(kit, field, points, width);
  }
  // 四个斜角上的符文徽：一圈细槽套一颗四角星。
  for (let d = 0; d < 4; d += 1) {
    const a = (d / 4) * Math.PI * 2 + Math.PI / 4;
    const cx = Math.sin(a) * 20.5, cz = Math.cos(a) * 20.5;
    const points: [number, number][] = [];
    for (let i = 0; i <= 20; i += 1) points.push([cx + Math.sin((i / 20) * Math.PI * 2) * 1.7, cz + Math.cos((i / 20) * Math.PI * 2) * 1.7]);
    runeGroove(kit, field, points, 0.14);
    star(kit, cx, cz, field.sample(cx, cz) + GLOW_LIFT, 4, 1.1, 0.36, GROOVE, shade(GROOVE, 0.8), a);
    star(kit, cx, cz, field.sample(cx, cz) + GLOW_LIFT + 0.03, 4, 0.7, 0.16, shade(RUNE_FAINT, 0.9), shade(RUNE_FAINT, 0.7), a);
  }
  return kit;
}

/** 摆一块方料：a 是它所在的方位角（0 = 正北 +Z），radial / along 是沿半径 / 沿切线的位置，尺寸是（切向宽, 高, 径向深）。 */
function slab(kit: MeshKit, a: number, radial: number, along: number, bottom: number, wide: number, tall: number, deep: number, color: Rgb, taper = 1): void {
  const x = Math.sin(a) * radial + Math.cos(a) * along, z = Math.cos(a) * radial - Math.sin(a) * along;
  kit.box(x, bottom + tall / 2, z, wide, tall, deep, color, taper, a);
}

/**
 * 场地外的立体构件：破碎的石王座、宝藏堆、六座断拱、四座方尖碑。坐标相对王庭中心的地面。
 * skip = 不画哪些构件（已经由美术模型接管，见 landmark-layout.ts 的 LandmarkPartId）；不传 = 全画，输出和接美术套件之前逐顶点相同（金样测试守着）。
 */
export function buildThrone(skip: LandmarkSkip = NO_SKIP): MeshKit {
  const kit = new MeshKit();
  const stone = (k: number, lift: number) => mix(mix(LIME[0]!, LIME[1]!, k), LIME[2]!, Math.min(1, lift) * 0.5);
  const steps = THRONE_STEPS;
  if (!skip.has('throne')) {
    // —— 王座（正北）：三级台基 → 座 → 高靠背 → 三根冠齿。
    let top = -SINK;
    steps.forEach(([wide, deep], i) => {
      const tall = i === 0 ? SINK + 0.5 : 0.5;
      // 每一级都靠北对齐，南边露出台阶。
      slab(kit, 0, THRONE_RADIUS + (steps[0]![1] - deep) / 2, 0, top, wide, tall, deep, stone(0.2 + i * 0.25, 0.1 + i * 0.1));
      top += tall;
    });
    const back = THRONE_BACK;
    slab(kit, 0, back - 1.1, 0, top, 3.2, 1.1, 1.6, stone(0.6, 0.3));
    for (const side of [-1, 1]) slab(kit, 0, back - 1.1, side * 2, top, 0.8, 1.9, 1.6, stone(0.4, 0.35));
    // 靠背：下宽上窄的一整块，左上角崩掉了一块（右半边比左半边高）。
    slab(kit, 0, back, 0, top, 3.8, 4.6, 1, stone(0.5, 0.6), 0.86);
    slab(kit, 0, back, 0.75, top + 4.6, 1.75, 1.3, 0.8, stone(0.7, 0.9), 0.9);
    slab(kit, 0, back, -0.95, top + 4.6, 1.2, 0.5, 0.8, stone(0.3, 0.8));
    // 冠齿：中间和右边的还在，左边的断了，只剩一个桩。
    const crown = top + 5.9;
    kit.prism(0.3, crown, back, 0.32, 0, 1.9, 4, stone(0.8, 1), LIME[2]!);
    kit.prism(1.2, crown, back, 0.28, 0, 1.3, 4, stone(0.7, 1), LIME[2]!);
    kit.prism(-0.95, top + 5.1, back, 0.3, 0.2, 0.4, 4, stone(0.4, 0.9));
    // 两侧的方尖石柱（一高一矮）。
    kit.prism(5.2, -SINK, back - 0.6, 0.75, 0.3, SINK + 6.2, 4, LIME[0]!, LIME[2]!);
    kit.prism(-5.2, -SINK, back - 0.6, 0.75, 0.42, SINK + 3.6, 4, LIME[0]!, LIME[1]!);
  }
  // 宝藏堆：台基脚下左右各一堆旧金（不发光），旁边一口倒扣的箱子。
  for (const side of skip.has('hoard') ? [] : [-1, 1]) {
    const cx = side * 4.4, cz = THRONE_RADIUS - steps[0]![1] / 2 - 1.5;
    kit.blob(cx, 0.05, cz, 1.3, 0.55, 1.1, 8, 4, BRONZE[0]!, BRONZE[2]!);
    kit.blob(cx + side * 1.1, 0.02, cz + 0.5, 0.6, 0.3, 0.55, 6, 3, BRONZE[0]!, BRONZE[1]!);
    kit.box(cx - side * 1.2, 0.3, cz + 0.6, 0.9, 0.6, 0.6, hex(PROPS.trunk[1]), 0.9, side * 0.5);
  }
  // —— 六座断拱：靠北的两座还架着半边 / 整个拱，东西两座只剩高墩，南边两座只剩矮墩。
  for (let i = 0; i < ARCH_COUNT; i += 1) {
    if (skip.has(`arch${i}`)) continue;
    const a = archAngle(i);
    const south = southern(a), north = Math.cos(a) > 0.5;
    for (const side of [-1, 1]) {
      const k = hash2(i * 7 + side, 41);
      const shaft = south ? 2.2 + k * 1.2 : north ? 6 : 3.6 + k * 2;
      slab(kit, a, ARCH_RADIUS, side * ARCH_HALF, -SINK, 2.3, SINK + 0.9, 2.3, stone(0.15, 0.1));
      slab(kit, a, ARCH_RADIUS, side * ARCH_HALF, 0.9, 1.7, shaft, 1.7, stone(0.3 + k * 0.3, 0.5), 0.92);
      if (!north) continue;
      slab(kit, a, ARCH_RADIUS, side * ARCH_HALF, 0.9 + shaft, 2.1, 0.5, 2.1, stone(0.6, 0.9));
      // 叠涩的拱券：i 为偶数的那座只剩一边。
      if (i % 2 === 0 && side < 0) continue;
      for (let n = 0; n < 3; n += 1) {
        const u = ((n + 0.5) / 3.5) * (Math.PI / 2);
        slab(kit, a, ARCH_RADIUS, side * ARCH_HALF * Math.cos(u), 1.4 + shaft + Math.sin(u) * 1.5, 1.5, 0.6, 1.5, stone(0.5 + n * 0.12, 1));
      }
      // 整拱再压一块拱心石。
      if (i % 2 === 1 && side > 0) slab(kit, a, ARCH_RADIUS, 0, 1.4 + shaft + 1.75, 1.8, 0.6, 1.6, stone(0.85, 1));
    }
  }
  // —— 四座方尖碑：玄武岩的方锥，碑顶一个小尖（断的那两座没有）。
  for (let i = 0; i < OBELISK_COUNT; i += 1) {
    if (skip.has(`obelisk${i}`)) continue;
    const o = obelisk(i);
    const whole = o.height === OBELISK.height;
    const topR = OBELISK.base + (OBELISK.top - OBELISK.base) * (o.height / OBELISK.height);
    kit.prism(o.x, -SINK, o.z, OBELISK.base, OBELISK.base, SINK, 4, BASALT[0]!, BASALT[0]!);
    kit.prism(o.x, 0, o.z, OBELISK.base, topR, o.height, 4, BASALT[0]!, BASALT[2]!);
    if (whole) kit.prism(o.x, o.height, o.z, topR, 0, 0.9, 4, BASALT[1]!, BASALT[2]!);
  }
  return kit;
}

/** 场地外的发光件：方尖碑身上的符文带（青蓝）和王座靠背上的余烬宝石（橙）。skip 同 buildThrone：哪座碑 / 王座不画了，它身上的发光件也不画。 */
export function buildThroneGlow(skip: LandmarkSkip = NO_SKIP): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < OBELISK_COUNT; i += 1) {
    if (skip.has(`obelisk${i}`)) continue;
    const o = obelisk(i);
    for (const h of [1.2, 2.0, 3.6, 4.4]) {
      if (h + 0.2 > o.height) continue;
      const at = (y: number) => OBELISK.base + (OBELISK.top - OBELISK.base) * (y / OBELISK.height) + 0.03;
      kit.prism(o.x, h, o.z, at(h), at(h + 0.14), 0.14, 4, RUNE, RUNE);
    }
  }
  // 余烬宝石：嵌在靠背朝南的一面、离座面约 2.8 米。
  if (!skip.has('throne')) kit.octa(0, THRONE_FLOOR + 2.8, THRONE_BACK - 0.55, 0.34, 0.5, 0.12, EMBER, shade(EMBER, 1.2));
  return kit;
}

/** 正中的热气柱：下亮上淡（顶点色里的透明度从下往上降到 0），很淡，只是让人远远知道“龙在那儿”。 */
function buildBeacon(): MeshKit {
  const kit = new MeshKit();
  const sides = 12, radius = 1.8, height = 140;
  for (let i = 0; i < sides; i += 1) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const b0: Vec3 = [Math.sin(a0) * radius, 0, Math.cos(a0) * radius], b1: Vec3 = [Math.sin(a1) * radius, 0, Math.cos(a1) * radius];
    const t0: Vec3 = [b0[0] * 0.5, height, b0[2] * 0.5], t1: Vec3 = [b1[0] * 0.5, height, b1[2] * 0.5];
    // 手写两个三角形，才能让上下两端的透明度不同。
    const base = kit.vertexCount;
    for (const [p, alpha] of [[b0, 0.16], [b1, 0.16], [t1, 0], [t0, 0]] as const) {
      kit.positions.push(p[0], p[1], p[2]);
      kit.normals.push(Math.sin((a0 + a1) / 2), 0, Math.cos((a0 + a1) / 2));
      kit.colors.push(HEAT[0], HEAT[1], HEAT[2], alpha);
    }
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return kit;
}

/** 热气柱：镜头离中心多少米开始收细 / 多少米以内完全不画。 */
export const BEACON_FAR = 44;
export const BEACON_NEAR = 34;
export function beaconWidth(away: number): number {
  return Math.min(1, Math.max(0, (away - BEACON_NEAR) / (BEACON_FAR - BEACON_NEAR)));
}

export interface LandmarkView {
  /** 现在的全部实体（最多 5 个：王庭地面、贴地发光图案、立体构件、立体构件上的发光件、热气柱；立体构件全被接管时没有中间那两个）。 */
  readonly entities: readonly EntityHandle[];
  /**
   * 每帧调用；(focusX, focusZ) = 镜头盯着的位置。王座本身是静止的，只管热气柱：它是给远处的人看的（“龙在那儿”），
   * 走到跟前时它正好罩在龙身上，把整条龙洗成橙色，所以离中心 BEACON_FAR 米开始收细、BEACON_NEAR 米以内没有。
   */
  update(elapsed: number, focusX?: number, focusZ?: number): void;
  /**
   * 换一张“哪些立体构件已经由美术模型画了”的表（env-props.ts 在环境套件到货 / 失效时调）：只重建立体构件和它上面的发光件这两个实体，
   * 王庭地面、贴地图案、热气柱不动。空表 = 全部由这里画（和接美术套件之前一样）。
   */
  applyClaims(skip: LandmarkSkip): void;
  /** 王庭的石板地换一个材质（地面细节材质加载好以后和地形一起换，见 ground-material-view.ts）。不调就一直用 materials.ground。 */
  setFloorMaterial(material: MaterialHandle): void;
  dispose(): void;
}

export function createLandmark(world: World, assets: AssetRegistry, materials: RoyaleMaterials, field: HeightField): LandmarkView {
  const y0 = field.sample(0, 0);
  let disposed = false;
  /** 一个网格是空的（构件全被接管）就不建实体。 */
  const spawn = (kit: MeshKit, material: MaterialHandle, pos: Vec3, cast: boolean, receive = false): EntityHandle | null => {
    if (kit.triangleCount === 0) return null;
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    const e = world
      .spawn(
        { component: Transform, data: { pos: [pos[0], pos[1], pos[2]] } },
        { component: MeshFilter, data: { assetHandle: mesh } },
        { component: MeshRenderer, data: { materials: [material] } },
        { component: ShadowParticipation, data: { cast, receive } },
      )
      .unwrap();
    assets.release(mesh).unwrap();
    return e;
  };
  const dais = spawn(buildDais(), materials.ground, [0, y0, 0], false, true);
  const groundGlow = spawn(buildGroundGlow(field), materials.glow, [0, 0, 0], false);
  let throne = spawn(buildThrone(), materials.scenery, [0, y0, 0], true, true);
  let throneGlow = spawn(buildThroneGlow(), materials.glow, [0, y0, 0], false);
  const beacon = spawn(buildBeacon(), materials.glowSoft, [0, y0, 0], false);
  let skipKey = '';
  let beaconNow = 1;
  return {
    get entities() {
      return disposed ? [] : [dais, groundGlow, throne, throneGlow, beacon].filter((e): e is EntityHandle => e !== null);
    },
    update(_elapsed, focusX = Infinity, focusZ = Infinity) {
      const width = beaconWidth(Math.hypot(focusX, focusZ));
      if (disposed || beacon === null || width === beaconNow) return;
      beaconNow = width;
      // 收到 0 时整根挪到地下（和别处“藏起来”的做法一样，不会留一条看不见的线）。
      world.set(beacon, Transform, { pos: [0, width > 0 ? y0 : -500, 0], scale: [Math.max(0.001, width), 1, Math.max(0.001, width)] }).unwrap();
    },
    applyClaims(skip) {
      if (disposed) return;
      const key = [...skip].sort().join(',');
      if (key === skipKey) return;
      skipKey = key;
      // 先建新的、再拆旧的：同一帧里换完，画面不会空一帧。
      const old = [throne, throneGlow];
      throne = spawn(buildThrone(skip), materials.scenery, [0, y0, 0], true, true);
      throneGlow = spawn(buildThroneGlow(skip), materials.glow, [0, y0, 0], false);
      for (const e of old) if (e !== null) world.despawn(e).unwrap();
    },
    setFloorMaterial(material) {
      if (disposed || dais === null) return;
      world.set(dais, MeshRenderer, { materials: [material] }).unwrap();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const e of [dais, groundGlow, throne, throneGlow, beacon]) if (e !== null) world.despawn(e).unwrap();
      throne = null;
      throneGlow = null;
    },
  };
}

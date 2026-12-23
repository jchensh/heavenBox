/**
 * 展台（showcase.ts）里看环境套件的几档站在哪：废墟（11）、王座地标（12）、原野（13），以及“树后面”（10）的几个变体；怪物动作（14）用的空地也在这里挑。
 * 全是纯函数：吃障碍表，给站位。每次打开网页地图都不一样，所以站位要在任何一张地图上都站得下人（2026-12-22 拿 2000 张地图试过）。
 *
 * 镜头永远对着主角、从南往北俯视，所以“站位”就是构图：
 *  - 要看的东西放到主角的北边或左边（屏幕左 = 世界 +X）；
 *  - HUD 有三块一直在：顶上正中的缩圈条、右上角的小地图、底下正中的状态栏。要看的东西靠站位躲开它们，不去改 HUD。
 */
import type { Obstacle } from '../sim/types.ts';
import { pickObstacleRule } from './env-plan-obstacles.ts';
import { pickRuinRecipe } from './env-plan-ruins.ts';
import { landmarkSpots } from './landmark-layout.ts';
import { CAMERA_FOV, cameraOffset, DEFAULT_DISTANCE, MAX_DISTANCE } from './royale-camera.ts';
import { createProjector } from './screen-projection.ts';
import { groundRing } from './terrain-mesh.ts';

/** (x, z) 在哪个环带。默认是旧地图的正圆环带；游戏里传世界地形的（sim 的 worldRing），和套件换树换石头用的是同一个。 */
export type RingAt = (x: number, z: number) => number;

export interface Station {
  readonly x: number;
  readonly z: number;
}

// ── 废墟（showcase=11）：残垣式和塔基式各一处，&spot=0 / 1。 ─────────────────────────────────────────

/** 第几个变体看哪种配方（env-rules.ts 的 RUIN_RECIPES）。一张图装不下两处：地图上离得最近的一对残垣和塔，一般也隔着二十来米。 */
export const RUIN_VIEW_RECIPES = ['remnant', 'tower'] as const;
/** 镜头距离（米）：半径 5 米的废墟连 5 米高的石拱正好整个在画面左半边。 */
export const RUIN_VIEW_DISTANCE = 32;
/** 主角站在废墟碰撞圆的右边（屏幕上）多远、比圆心偏南多少（米）。 */
export const RUIN_VIEW_GAP = 2.2;
export const RUIN_VIEW_SOUTH = 1.5;
/** 废墟南边（镜头这一侧）这个范围里的树会挡住它：离圆心最远算到多远（米）。 */
const RUIN_VIEW_CLEAR = 9;

/** 废墟这一档，主角站在哪：废墟在屏幕左边，人站它右边，不挡它。 */
export function ruinViewStation(ruin: Obstacle): Station {
  return { x: ruin.x - ruin.r - RUIN_VIEW_GAP, z: ruin.z - RUIN_VIEW_SOUTH };
}

type Circle = Pick<Obstacle, 'x' | 'z' | 'r'>;
/** 站得下人：不在任何障碍的碰撞圆里。 */
const standable = (obstacles: readonly Circle[], { x, z }: Station): boolean => obstacles.every((o) => Math.hypot(o.x - x, o.z - z) > o.r + 0.6);

/** 位置写死的站位（王座、断拱）在有的地图上正好长着一棵树：挪到最近的站得下人的地方（每圈远半米、12 个方向，最远 8 米；都不行就不挪）。 */
export function clearStation(obstacles: readonly Circle[], at: Station): Station {
  if (standable(obstacles, at)) return at;
  for (let away = 0.5; away <= 8; away += 0.5) {
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * Math.PI * 2, near = { x: at.x + Math.sin(angle) * away, z: at.z + Math.cos(angle) * away };
      if (standable(obstacles, near)) return near;
    }
  }
  return at;
}

/**
 * 挑一处这种配方的废墟：南边挡着它的树最少的，一样少时挑大的（看得清楚；破旗也是半径 2.4 米以上才有），再一样取障碍表里靠前的。
 * 这张地图没有这种废墟时退回随便一处废墟；一处都没有返回 null。
 */
export function pickRuinView(obstacles: readonly Obstacle[], recipe: (typeof RUIN_VIEW_RECIPES)[number]): Obstacle | null {
  const ruins = obstacles.filter((o) => pickRuinRecipe(o) !== null);
  const wanted = ruins.filter((o) => pickRuinRecipe(o)!.id === recipe);
  let best: Obstacle | null = null;
  let bestScore = -Infinity;
  for (const ruin of wanted.length > 0 ? wanted : ruins) {
    const blockers = obstacles.filter((o) => o !== ruin && o.kind === 'tree' && o.z < ruin.z + 1 && Math.hypot(o.x - ruin.x, o.z - ruin.z) < ruin.r + RUIN_VIEW_CLEAR).length;
    const score = -blockers * 10 + ruin.r - (standable(obstacles, ruinViewStation(ruin)) ? 0 : 100);
    if (score > bestScore) {
      bestScore = score;
      best = ruin;
    }
  }
  return best;
}

// ── 王座地标（showcase=12）：从首领场地这一侧往北看，&spot=0 / 1 / 2。 ─────────────────────────────

/**
 * 王座、宝藏堆、两座断拱、两座方尖碑从东到西铺开四十多米。镜头拉到玩家能拉到的最远（48 米），16:9 的窗口也只有三十多米宽，所以分三个站位：
 *  0 = 正中：王座、宝藏堆和左右两座断拱（21:9 的宽窗口里连两座方尖碑也进来）；1 / 2 = 往两边挪 9 米：王座、宝藏堆、那一边的断拱和方尖碑。
 * 南北位置：再往北站，王座的尖顶不会更清楚，但方尖碑会掉到画面外；再往南站，王座的尖顶会钻到顶上的缩圈条底下。
 */
export const THRONE_VIEW_STATIONS: readonly Station[] = [{ x: 0, z: 30 }, { x: -9, z: 30 }, { x: 9, z: 30 }];
/** 每个站位上，另外两个角色排在主角的哪一边（1 = 右，-1 = 左）：宝藏堆在王座右前方，站到它那边就把它挡住了。 */
export const THRONE_VIEW_SIDES: readonly (1 | -1)[] = [-1, 1, -1];
export const THRONE_VIEW_DISTANCE = MAX_DISTANCE;

// ── 原野（showcase=13）：两款桦树和石冢同时在画面里。 ───────────────────────────────────────────────

export const PLAINS_VIEW_DISTANCE = DEFAULT_DISTANCE;
/**
 * 主角站在选中的那个障碍的哪边：[往屏幕左右偏多少, 离碰撞圆的南边多远]（米）。
 * 先只试正南 3 米；有的地图（二十来张里有一张）石冢稀，这样站画面里一堆都没有，再依次试后面几种，凑齐三种摆设为止。
 * 试过 2000 张地图：还有不到 1% 凑不齐，画面里少一种，刷新一下换张地图就好。
 */
const PLAINS_STANDS: readonly (readonly [number, number])[] = [[0, 3], [6, 3], [-6, 3], [6, -3], [-6, -3], [10, 0], [-10, 0], [-12, -7.5]];
const PLAINS_RING = 1;
/** 画面上被 HUD 盖着的三块（占画面宽高的比例，1600×900 时量的）：[左, 右, 上, 下]。 */
const HUD_BOXES: readonly (readonly [number, number, number, number])[] = [[0.36, 0.64, 0, 0.14], [0.79, 1, 0, 0.36], [0.2, 0.8, 0.745, 1]];
/** 原野里最高的摆设（桦树）约 5 米。 */
const PLAINS_TOP = 4.5;

/** 从这个站位看，各种原野摆设各有几处整个露在 HUD 外面（16:9）。 */
export function plainsInView(obstacles: readonly Obstacle[], at: Station, ringAt: RingAt = groundRing): Readonly<Record<'birch_a' | 'birch_b' | 'cairn_a', number>> {
  const look: [number, number, number] = [at.x, 1, at.z];
  const off = cameraOffset(PLAINS_VIEW_DISTANCE);
  const project = createProjector({ eye: [look[0] + off[0], look[1] + off[1], look[2] + off[2]], look, fovY: CAMERA_FOV, aspect: 16 / 9 });
  const free = (x: number, y: number, z: number): boolean => {
    const { sx, sy } = project(x, y, z);
    return sx > 0.04 && sx < 0.96 && sy > 0.04 && sy < 0.96 && HUD_BOXES.every(([l, r, t, b]) => sx < l || sx > r || sy < t || sy > b);
  };
  const seen = { birch_a: 0, birch_b: 0, cairn_a: 0 };
  for (const o of obstacles) {
    if (o.kind === 'ruin' || ringAt(o.x, o.z) !== PLAINS_RING || Math.hypot(o.x - at.x, o.z - at.z) > 30) continue;
    const node = pickObstacleRule(o, PLAINS_RING)?.node;
    if (node !== 'birch_a' && node !== 'birch_b' && node !== 'cairn_a') continue;
    if (free(o.x, 0, o.z) && free(o.x, node === 'cairn_a' ? 1.5 : PLAINS_TOP, o.z)) seen[node] += 1;
  }
  return seen;
}

/**
 * 原野这一档站在哪：挨个试“每个中环障碍的旁边”（人也要站在中环里），要画面里三种摆设都有，再比谁的数量多（多到五棵树、三堆石头就够了）。
 * 地图上没有中环的树石（正常地图不会）返回 null。
 */
export function pickPlainsView(obstacles: readonly Obstacle[], ringAt: RingAt = groundRing): Station | null {
  let best: Station | null = null;
  let bestScore = -Infinity;
  for (const [side, south] of PLAINS_STANDS) {
    for (const o of obstacles) {
      if (o.kind === 'ruin' || ringAt(o.x, o.z) !== PLAINS_RING) continue;
      const at = { x: o.x + side, z: o.z - (o.r + south) };
      if (ringAt(at.x, at.z) !== PLAINS_RING || !standable(obstacles, at)) continue;
      const { birch_a, birch_b, cairn_a } = plainsInView(obstacles, at, ringAt);
      const kinds = Number(birch_a > 0) + Number(birch_b > 0) + Number(cairn_a > 0);
      const score = kinds * 100 + Math.min(birch_a + birch_b, 5) * 3 + Math.min(cairn_a, 3) * 4;
      if (score > bestScore) {
        bestScore = score;
        best = at;
      }
    }
    if (bestScore >= 300) break;
  }
  return best;
}

// ── 树后面（showcase=10）的变体：&spot=0 橡树 / 1 桦树 / 2 霜松 / 3 王座的断拱。 ────────────────────

/** 前三个变体各看哪个环带的树（groundRing：0 古林、1 原野、2 废堡）；最后一个看断拱。 */
export const COVER_RINGS = [0, 1, 2] as const;
export const COVER_ARCH_SPOT = COVER_RINGS.length;
/**
 * 断拱后面：人站在第 0 座断拱（东北角）中心的哪儿（世界坐标，米）。拿正式模型的三角形算过，这两处从头到脚都被拱墩挡住（见 fade-cover.test.ts）。
 */
const ARCH_COVER: readonly (readonly [number, number])[] = [[0, 3], [1, 1]];
/** 两个人站在断拱背后哪儿。obstacles = 这张地图的障碍：正好有树长在那儿时往旁边挪一点（不传 = 不管障碍，就是上面那两处）。 */
export function archCoverSpots(obstacles: readonly Circle[] = []): Station[] {
  const arch = landmarkSpots('arch')[0]!;
  const out: Station[] = [];
  // 已经站了人的地方也当成障碍，免得两个人挪到一起。
  for (const [dx, dz] of ARCH_COVER) out.push(clearStation([...obstacles, ...out.map((at) => ({ ...at, r: 1 }))], { x: arch.x + dx, z: arch.z + dz }));
  return out;
}

// ── 怪物动作（showcase=14）：找一块空地，&spot=0～3 = 四个环带的地面。 ─────────────────────────────────────

/** 空地有多大（米）：主角左边、右边（屏幕上）、北边（怪跑过来）和南边（人往后退）各要这么多。 */
const FIELD = { left: 16, right: 9, north: 11, south: 8 } as const;

/** 在离地图中心 distance 米的那一圈上，挑一块障碍最少的空地（正常地图上都找得到一个障碍都没有的；一样少时取先试到的，从正南边试起）。 */
/** clear = 这一处开不开阔（世界地形上还要避开水、岩坎和桥；不传 = 哪里都行）。 */
export function pickOpenField(obstacles: readonly Circle[], distance: number, clear: (at: Station) => boolean = () => true): Station {
  let best: Station = { x: 0, z: -distance }, fewest = Infinity;
  for (let ring = 0; ring < 5 && fewest > 0; ring += 1) {
    // 先试正中那一圈，再往里往外各挪几米。
    const r = distance + [0, 4, -4, 8, -8][ring]!;
    for (let i = 0; i < 120 && fewest > 0; i += 1) {
      const angle = (i / 120) * Math.PI * 2, at = { x: Math.sin(angle) * r, z: -Math.cos(angle) * r };
      if (!clear(at)) continue;
      const blocking = obstacles.filter((o) => o.x - at.x < FIELD.left + o.r && at.x - o.x < FIELD.right + o.r && o.z - at.z < FIELD.north + o.r && at.z - o.z < FIELD.south + o.r).length;
      if (blocking < fewest) [best, fewest] = [at, blocking];
    }
  }
  return best;
}

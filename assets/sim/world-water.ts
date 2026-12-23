/**
 * 深水的规则：人和怪走不进去；被水隔开时怎么绕（过桥、走浅滩、绕过泉眼）。
 * 只对用世界地形的地图起作用（GameMap.terrain === 'world'）；旧的平地地图没有水，这里的函数一律当作“没有水”。
 *
 * 绕路的做法：沿着深水的岸边每隔几米放一个路标，加上每座桥、每处浅滩的两头；看得见彼此（中间不隔深水）的路标连起来，
 * 开局前算好任意两个路标之间最短怎么走。真要绕路时，从自己看得见的几个路标里挑“走过去 + 剩下的路”最短的那一个。
 * 树和石头不管（走近了再躲，见 bots.ts 的 steer）。纯计算、和种子无关，第一次用到时算一次。
 */
import { MAP_RADIUS } from './config.ts';
import type { GameMap } from './types.ts';
import { WATER_REACH, WORLD_CELL, worldTerrain, type Vec2, type WorldTerrain } from './world-terrain.ts';

/** 走路时身体中心离深水至少留这么宽（米）：人的半径 0.5，再加一点余量。 */
const CLEARANCE = 0.9;
/** 路标放在离深水多远的地方、沿岸每隔多少米一个（米）。 */
const POST_OFFSET = 2.3;
const POST_STEP = 8;
/** 两个路标离得比这还远就不直接相连（米）。 */
const LINK_REACH = 70;
/** 找路标时最多看离得最近的几个。 */
const NEAREST = 14;

/** 这张地图有没有深水。 */
export const hasWater = (map: GameMap): boolean => map.terrain === 'world';

const slopeOut = { x: 0, z: 0 };
/** 深水距离变大最快的方向（单位向量），写进 slopeOut。 */
function outward(world: WorldTerrain, x: number, z: number): void {
  const e = WORLD_CELL * 0.5;
  const gx = world.deepDistance(x + e, z) - world.deepDistance(x - e, z);
  const gz = world.deepDistance(x, z + e) - world.deepDistance(x, z - e);
  const len = Math.sqrt(gx * gx + gz * gz);
  slopeOut.x = len > 1e-9 ? gx / len : 1;
  slopeOut.z = len > 1e-9 ? gz / len : 0;
}

/** 把一个半径 radius 的东西从深水里推到岸上（原地改坐标）；本来就在岸上就不动。 */
export function pushOutOfWater(map: GameMap, unit: { x: number; z: number }, radius: number): void {
  if (!hasWater(map)) return;
  const world = worldTerrain();
  for (let i = 0; i < 12; i++) {
    const short = radius - world.deepDistance(unit.x, unit.z);
    if (short <= 0) return;
    outward(world, unit.x, unit.z);
    unit.x += slopeOut.x * (short + 0.01);
    unit.z += slopeOut.z * (short + 0.01);
  }
}

/** 从 a 直着走到 b，中间会不会碰到深水。 */
export function waterBetween(map: GameMap, ax: number, az: number, bx: number, bz: number): boolean {
  return hasWater(map) && blocked(worldTerrain(), ax, az, bx, bz);
}

function blocked(world: WorldTerrain, ax: number, az: number, bx: number, bz: number): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const d = Math.sqrt(dx * dx + dz * dz);
  const start = world.deepDistance(ax, az);
  // 绝大多数情况到这里就结束：离水比要走的路还远。
  if (start >= d + CLEARANCE || start >= WATER_REACH - 0.01 && d < WATER_REACH - CLEARANCE) return false;
  if (d < 1e-6) return false;
  const end = world.deepDistance(bx, bz);
  // 人已经贴着岸站、或者东西就在岸边：余量跟着缩小，不然永远算“被挡住”。
  const room = Math.max(0.05, Math.min(CLEARANCE, start - 0.05, end - 0.05));
  for (let t = 0; t < d; ) {
    const s = world.deepDistance(ax + (dx / d) * t, az + (dz / d) * t);
    if (s < room) return true;
    t += Math.max(0.3, (s - room) * 0.9);
  }
  return end < 0;
}

interface Route {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly count: number;
  /** 任意两个路标之间最短走多远；走不通是 Infinity。 */
  readonly far: Float64Array;
}

let route: Route | null = null;

function buildRoute(world: WorldTerrain): Route {
  const posts: Vec2[] = [];
  /** 沿着“离深水多远”的方向挪到离岸 POST_OFFSET 的地方；挪不到合适的位置、或者和已有的挤在一起就不要。 */
  const add = (x: number, z: number, spacing = POST_STEP * 0.55) => {
    const p = { x, z };
    for (let i = 0; i < 6; i++) {
      const off = POST_OFFSET - world.deepDistance(p.x, p.z);
      if (Math.abs(off) < 0.05) break;
      outward(world, p.x, p.z);
      p.x += slopeOut.x * off;
      p.z += slopeOut.z * off;
    }
    if (Math.abs(world.deepDistance(p.x, p.z) - POST_OFFSET) > 0.6 || Math.hypot(p.x, p.z) > MAP_RADIUS - 1.5) return;
    for (const q of posts) if (Math.hypot(q.x - p.x, q.z - p.z) < spacing) return;
    posts.push(p);
  };
  for (const c of world.crossings) {
    const reach = c.half + (c.kind === 'bridge' ? 1.2 : 0);
    for (const side of [-1, 1]) {
      // 桥头和浅滩口的路标要放在正中，不挪。
      posts.push({ x: c.x + c.dx * reach * side, z: c.z + c.dz * reach * side });
    }
  }
  for (const river of world.rivers) {
    const line = river.points;
    if (line.every((p) => p.deep <= 0)) continue;
    let walked = POST_STEP;
    for (let i = 0; i < line.length; i++) {
      const a = line[Math.max(0, i - 1)]!;
      const b = line[Math.min(line.length - 1, i + 1)]!;
      const p = line[i]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const nx = (b.z - a.z) / len;
      const nz = -(b.x - a.x) / len;
      if (i === 0) {
        // 泉眼：绕过它的尖。
        for (const turn of [-0.9, 0, 0.9]) add(p.x + (-(b.x - a.x) / len + nx * turn) * 3, p.z + (-(b.z - a.z) / len + nz * turn) * 3, 1.5);
      }
      if (i > 0) walked += Math.hypot(p.x - line[i - 1]!.x, p.z - line[i - 1]!.z);
      if (walked < POST_STEP) continue;
      walked = 0;
      for (const side of [-1, 1]) {
        // 河穿过湖的那一段，从中线往外要走到湖岸才到得了岸上。
        let out = p.deep + POST_OFFSET;
        while (out < 60 && world.deepDistance(p.x + nx * out * side, p.z + nz * out * side) < POST_OFFSET - 0.5) out += 1;
        add(p.x + nx * out * side, p.z + nz * out * side);
      }
    }
  }
  const n = posts.length;
  const far = new Float64Array(n * n).fill(Infinity);
  for (let i = 0; i < n; i++) {
    far[i * n + i] = 0;
    for (let j = i + 1; j < n; j++) {
      const d = Math.hypot(posts[i]!.x - posts[j]!.x, posts[i]!.z - posts[j]!.z);
      if (d > LINK_REACH || blocked(world, posts[i]!.x, posts[i]!.z, posts[j]!.x, posts[j]!.z)) continue;
      far[i * n + j] = d;
      far[j * n + i] = d;
    }
  }
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      const ik = far[i * n + k]!;
      if (ik === Infinity) continue;
      for (let j = 0; j < n; j++) {
        const through = ik + far[k * n + j]!;
        if (through < far[i * n + j]!) far[i * n + j] = through;
      }
    }
  }
  return { x: Float64Array.from(posts, (p) => p.x), z: Float64Array.from(posts, (p) => p.z), count: n, far };
}

/** 路标（测试和调试用）。 */
export function waterPosts(): readonly Vec2[] {
  route ??= buildRoute(worldTerrain());
  return Array.from({ length: route.count }, (_, i) => ({ x: route!.x[i]!, z: route!.z[i]! }));
}

const nearA = { index: new Int32Array(NEAREST), d: new Float64Array(NEAREST), n: 0 };
const nearB = { index: new Int32Array(NEAREST), d: new Float64Array(NEAREST), n: 0 };

/** 离 (x, z) 最近、而且直着走得到的几个路标（先按距离取最近的一批，再去掉隔着水的）。 */
function visiblePosts(world: WorldTerrain, r: Route, x: number, z: number, out: typeof nearA): void {
  let n = 0;
  for (let i = 0; i < r.count; i++) {
    const dx = r.x[i]! - x;
    const dz = r.z[i]! - z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (n === NEAREST && d >= out.d[n - 1]!) continue;
    let k = n < NEAREST ? n++ : NEAREST - 1;
    while (k > 0 && out.d[k - 1]! > d) {
      out.d[k] = out.d[k - 1]!;
      out.index[k] = out.index[k - 1]!;
      k--;
    }
    out.d[k] = d;
    out.index[k] = i;
  }
  let kept = 0;
  for (let k = 0; k < n; k++) {
    const i = out.index[k]!;
    if (out.d[k]! > 1.2 && blocked(world, x, z, r.x[i]!, r.z[i]!)) continue;
    out.index[kept] = i;
    out.d[kept] = out.d[k]!;
    kept++;
  }
  out.n = kept;
}

export interface WaterDetour {
  /** 先往哪走。 */
  x: number;
  z: number;
  /** 绕过去一共要走多远（米）；没有路是 Infinity（不该出现，测试守着）。 */
  length: number;
}

/**
 * 从 a 到 b 隔着深水时怎么绕：out 里写第一站和总路程。不隔水（或地图没有水）时第一站就是 b 本身。
 * 返回要不要绕。
 */
export function detourAroundWater(map: GameMap, ax: number, az: number, bx: number, bz: number, out: WaterDetour): boolean {
  out.x = bx;
  out.z = bz;
  out.length = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az));
  if (!waterBetween(map, ax, az, bx, bz)) return false;
  const world = worldTerrain();
  route ??= buildRoute(world);
  const r = route;
  // 目的地掉在深水里（随手定的游走点）：按岸上离它最近的地方算。
  if (world.deepDistance(bx, bz) < CLEARANCE) {
    shore.x = bx;
    shore.z = bz;
    pushOutOfWater(map, shore, CLEARANCE + 0.3);
    bx = shore.x;
    bz = shore.z;
    out.x = bx;
    out.z = bz;
    if (!blocked(world, ax, az, bx, bz)) return true;
  }
  visiblePosts(world, r, ax, az, nearA);
  visiblePosts(world, r, bx, bz, nearB);
  let best = Infinity;
  for (let i = 0; i < nearA.n; i++) {
    const a = nearA.index[i]!;
    // 已经站在路标上了：看它的下一站，别原地打转。
    for (let j = 0; j < nearB.n; j++) {
      const b = nearB.index[j]!;
      const total = nearA.d[i]! + r.far[a * r.count + b]! + nearB.d[j]!;
      if (total < best - 1e-9 && nearA.d[i]! > 0.6) {
        best = total;
        out.x = r.x[a]!;
        out.z = r.z[a]!;
      }
    }
  }
  out.length = best;
  return true;
}
const shore = { x: 0, z: 0 };

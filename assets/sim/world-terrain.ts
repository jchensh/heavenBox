/**
 * 世界地形：把 config.ts 的 WORLD（山、台地、河、湖、路）推成一张 1.5 米一格的表，规则层和画面层都从这里读。
 * 纯计算、和对局种子无关：每局同一张地形，第一次用到时算一次（几十毫秒），之后只查表。
 *
 * 哪些是规则、哪些只是画面：
 *  - 高度 height：只管画面（和以前一样，移动、战斗都按平面算），规则层只在摆废墟时拿它挑平地；
 *  - 深水和岩坎 blockedDistance：是规则。人和怪都走不进去，只能从桥、浅滩、坎的缺口过；
 *  - 浅水（岸边一条、整条芦溪、湿地的水塘、浅滩）只是画面，随便走，不减速。
 * 为什么这么定：全图可以蹚水的话，河只是一条蓝颜色，桥没有用；深水挡路，桥和浅滩才成了要抢、要守、能甩开追兵的地方。
 * 不做减速，是因为割草要一路顺畅，而且电脑玩家和怪不用为“慢一点的路”重新算账，平衡不动。
 * 过河的地方隔得不远（每条河 4～5 处），离中心 80 米以内没有水，所以缩圈后期和王冠决战不受影响。
 *
 * 岩坎是台地边上一段段的矮崖：镜头从高处往下看，缓坡看着和平地差不多，有了坎才一眼分得清哪边高；路和缺口就是上山的地方。
 * 推的顺序：台地和丘陵（macro）→ 河面高度（沿着河取地面高度、只降不升）→ 河谷（岸边往水面收）→ 岩坎 → 路（沿路把高度抹匀）→ 太陡的地方塌平 → 河床。
 */
import { MAP_RADIUS, SPAWN_POINT_COUNT, SPAWN_RADIUS_FRACTION, WORLD, type PolarPoint } from './config.ts';

/** 表的格子（米）、半宽（米）、每边多少个点。 */
export const WORLD_CELL = 1.5;
export const WORLD_HALF = 345;
export const WORLD_POINTS = (WORLD_HALF * 2) / WORLD_CELL + 1;
/** 离水、离路超过这么远（米）就不再细算，表里一律记成这个数。 */
export const WATER_REACH = 40;
export const ROAD_REACH = 16;

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

/** 过河的地方。 */
export interface Crossing extends Vec2 {
  readonly kind: 'bridge' | 'ford';
  /** 是哪条河（WORLD.rivers 的下标）。 */
  readonly river: number;
  /** 过河的方向（单位向量；浅滩垂直于河，桥朝着路的方向斜一点）。 */
  readonly dx: number;
  readonly dz: number;
  /** 桥：桥面半长；浅滩：半径（米）。 */
  readonly half: number;
  /** 桥两头桥面的高度（-方向那头、+方向那头）和桥中间的水面高度（米）。浅滩两头都是水面高度。 */
  readonly ends: readonly [number, number];
  readonly level: number;
}

/** 河的中线：每个点的位置、水面高度、深水半宽（米）、水面半宽（米）。 */
export interface RiverLine {
  readonly name: string;
  readonly points: readonly (Vec2 & { readonly level: number; readonly deep: number; readonly wide: number })[];
}

/** 一段岩坎：中线上的点、坎有多高（两头收到 0）、哪边是高处（单位向量）。 */
export interface LedgeLine {
  readonly points: readonly (Vec2 & { readonly drop: number; readonly upX: number; readonly upZ: number })[];
}

export interface WorldTerrain {
  /** 地面高度（米；桥底下是河床）。 */
  height(x: number, z: number): number;
  /** 离看得见的水边多远（米，负数 = 在水里，最远记到 WATER_REACH）。 */
  waterDistance(x: number, z: number): number;
  /** 附近那片水的水面高度（米；离水超过 WATER_REACH 的地方没有意义）。 */
  waterLevel(x: number, z: number): number;
  /** 离走不进去的地方（深水、岩坎）多远（米，负数 = 在里面；桥面和浅滩已经挖掉）。 */
  blockedDistance(x: number, z: number): number;
  /** 离路中线多远（米，最远记到 ROAD_REACH）。 */
  roadDistance(x: number, z: number): number;
  /** 坡度（每走 1 米升降几米）。 */
  slope(x: number, z: number): number;
  readonly rivers: readonly RiverLine[];
  readonly roads: readonly (readonly Vec2[])[];
  readonly crossings: readonly Crossing[];
  readonly ledges: readonly LedgeLine[];
  /** 高度表原样（WORLD_POINTS × WORLD_POINTS，先 z 后 x）。画面层建地形网格时隔点取。 */
  readonly heights: Float32Array;
}

export const polar = ([degrees, distance]: PolarPoint): Vec2 => ({ x: Math.sin((degrees * Math.PI) / 180) * distance, z: Math.cos((degrees * Math.PI) / 180) * distance });

function smoothstep(edge0: number, edge1: number, v: number): number {
  let t = (v - edge0) / (edge1 - edge0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  t = t * t * (3 - 2 * t);
  return t;
}
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function hash(x: number, z: number): number {
  let h = (Math.imul(x | 0, 668265263) + Math.imul(z | 0, 374761393)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 平滑噪声（-1～1），size = 一个起伏的大致尺寸（米）。 */
export function worldNoise(x: number, z: number, size: number): number {
  const fx = x / size;
  const fz = z / size;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  let tx = fx - ix;
  let tz = fz - iz;
  tx = tx * tx * (3 - 2 * tx);
  tz = tz * tz * (3 - 2 * tz);
  const a = lerp(hash(ix, iz), hash(ix + 1, iz), tx);
  const b = lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), tx);
  return lerp(a, b, tz) * 2 - 1;
}

/** 点到线段最近处：距离和在线段上的比例，写进 near。 */
const near = { d: 0, t: 0 };
function nearSegment(x: number, z: number, a: Vec2, b: Vec2): void {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-9 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = x - a.x - dx * t;
  const ez = z - a.z - dz * t;
  near.d = Math.sqrt(ex * ex + ez * ez);
  near.t = t;
}

/** 过各个控制点的平滑曲线（Catmull-Rom），大约每 step 米一个点。at = 在控制点序列里的位置（0 ～ 点数 - 1）。 */
function curve(points: readonly Vec2[], step: number): (Vec2 & { at: number })[] {
  const out: (Vec2 & { at: number })[] = [];
  const get = (i: number) => points[Math.min(points.length - 1, Math.max(0, i))]!;
  for (let i = 0; i + 1 < points.length; i++) {
    const [p0, p1, p2, p3] = [get(i - 1), get(i), get(i + 1), get(i + 2)];
    const n = Math.max(1, Math.round(Math.hypot(p2.x - p1.x, p2.z - p1.z) / step));
    const axis = (a: number, b: number, c: number, d: number, t: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: axis(p0.x, p1.x, p2.x, p3.x, t), z: axis(p0.z, p1.z, p2.z, p3.z, t), at: i + t });
    }
  }
  out.push({ ...get(points.length - 1), at: points.length - 1 });
  return out;
}

const SPAWN_RADIUS = MAP_RADIUS * SPAWN_RADIUS_FRACTION;
const SPAWNS: readonly Vec2[] = Array.from({ length: SPAWN_POINT_COUNT }, (_, i) => polar([(i * 360) / SPAWN_POINT_COUNT, SPAWN_RADIUS]));
const HILLS = WORLD.hills.map((h) => ({ ...h, a: polar(h.from), b: polar(h.to) }));

/** 按台地的边“掰直”以后离中心多远：拿它和 WORLD.terraces 的 inner / outer 比，就知道在哪一级台地的坡上。 */
function terraceDistance(x: number, z: number): number {
  const r = Math.sqrt(x * x + z * z);
  const angle = Math.atan2(x, z);
  // 台地的边偏离正圆：几个大弯，再加一点随位置变的小弯；越靠中心偏得越少。
  const bend = Math.sin(angle * 2 + 0.7) * 0.55 + Math.sin(angle * 3 + 2.4) * 0.45;
  const ease = smoothstep(WORLD.summitRadius, 130, r);
  return r * (1 + bend * WORLD.terraceWobble * ease) + worldNoise(x, z, 64) * 9 * ease;
}

/** 台地、丘陵和起伏（还没有河和路）。 */
function rawMacro(x: number, z: number): number {
  const r = Math.sqrt(x * x + z * z);
  const at = terraceDistance(x, z);
  let h: number = WORLD.lowland;
  for (const t of WORLD.terraces) h += t.rise * (1 - smoothstep(t.inner, t.outer, at));
  for (const hill of HILLS) {
    nearSegment(x, z, hill.a, hill.b);
    const reach = hill.halfWidth * (1 + worldNoise(x + 90, z - 40, 30) * 0.16);
    if (near.d < reach) h += hill.rise * (1 - smoothstep(hill.flat, 1, near.d / reach));
  }
  const wild = smoothstep(WORLD.summitRadius + 4, WORLD.summitRadius + 60, r);
  h += (worldNoise(x - 300, z + 170, WORLD.rolling[1]) * WORLD.rolling[0] + worldNoise(x + 40, z + 700, WORLD.bumps[1]) * WORLD.bumps[0]) * wild;
  return Math.max(0.8, h);
}

const SPAWN_HEIGHTS = SPAWNS.map((s) => rawMacro(s.x, s.z));
/** 王座平顶的高度（米）。 */
export const SUMMIT_HEIGHT = WORLD.lowland + WORLD.terraces.reduce((sum, t) => sum + t.rise, 0);

function macro(x: number, z: number): number {
  const r = Math.sqrt(x * x + z * z);
  let h = r <= WORLD.summitRadius ? SUMMIT_HEIGHT : rawMacro(x, z);
  for (let i = 0; i < SPAWNS.length; i++) {
    const s = SPAWNS[i]!;
    const d = Math.sqrt((x - s.x) * (x - s.x) + (z - s.z) * (z - s.z));
    if (d < WORLD.spawnFlat[1]) h = lerp(SPAWN_HEIGHTS[i]!, h, smoothstep(WORLD.spawnFlat[0], WORLD.spawnFlat[1], d));
  }
  return h;
}

interface Lake extends Vec2 {
  readonly deep: boolean;
  readonly level: number;
  readonly shape: (x: number, z: number, grow: number) => number;
  readonly reach: number;
}

/** 椭圆湖的岸线带一点弯。返回离岸多远（只会估近、不会估远；岸边很准）。 */
function lakeShape(center: Vec2, radii: readonly [number, number], turn: number): (x: number, z: number, grow: number) => number {
  const cos = Math.cos((turn * Math.PI) / 180);
  const sin = Math.sin((turn * Math.PI) / 180);
  const small = Math.min(radii[0], radii[1]);
  return (x, z, grow) => {
    const dx = x - center.x;
    const dz = z - center.z;
    const u = (dx * cos + dz * sin) / (radii[0] + grow);
    const v = (dz * cos - dx * sin) / (radii[1] + grow);
    return (Math.sqrt(u * u + v * v) - 1 + worldNoise(x, z, small * 0.9) * 0.09) * (small + grow);
  };
}

/** 水边往外多远以内地面压平到水面高度、到多远恢复原样（米）。 */
const SHORE_FLAT = [2.4, 6] as const;

/** 沿着台地的边找出每一段岩坎（只看台地，不看丘陵和起伏）。 */
function traceLedges(rivers: readonly RiverLine[], lakes: readonly Lake[]): LedgeLine[] {
  const { clear, drop, shortest } = WORLD.ledges;
  const roads = WORLD.roads.map((points) => curve(points.map(polar), 4));
  const open = (x: number, z: number): boolean => {
    for (const s of SPAWNS) if (Math.hypot(x - s.x, z - s.z) < clear.spawn) return false;
    for (const line of roads) for (const p of line) if (Math.hypot(x - p.x, z - p.z) < clear.road + 2) return false;
    for (const river of rivers) for (const p of river.points) if (Math.hypot(x - p.x, z - p.z) < p.wide + clear.water) return false;
    for (const lake of lakes) if (lake.shape(x, z, 0) < clear.water) return false;
    return true;
  };
  const out: LedgeLine[] = [];
  for (const { terrace, spans } of WORLD.ledges.spans) {
    const edge = WORLD.terraces[terrace]!;
    const want = (edge.inner + edge.outer) / 2;
    for (const [from, to] of spans) {
      const run: Vec2[] = [];
      const finish = () => {
        const length = run.reduce((sum, p, i) => sum + (i === 0 ? 0 : Math.hypot(p.x - run[i - 1]!.x, p.z - run[i - 1]!.z)), 0);
        if (length >= shortest) {
          let walked = 0;
          out.push({
            points: run.map((p, i) => {
              if (i > 0) walked += Math.hypot(p.x - run[i - 1]!.x, p.z - run[i - 1]!.z);
              const a = run[Math.max(0, i - 1)]!;
              const b = run[Math.min(run.length - 1, i + 1)]!;
              const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
              // 垂直于坎、朝着地图中心的那一边是高处。
              let upX = (b.z - a.z) / len;
              let upZ = -(b.x - a.x) / len;
              if (upX * p.x + upZ * p.z > 0) {
                upX = -upX;
                upZ = -upZ;
              }
              const height = lerp(drop[1], drop[0], smoothstep(-0.35, 0.45, upZ)) * (0.9 + 0.1 * worldNoise(p.x, p.z, 11));
              return { ...p, upX, upZ, drop: height * smoothstep(-1.5, 5, walked) * smoothstep(-1.5, 5, length - walked) };
            }),
          });
        }
        run.length = 0;
      };
      const steps = Math.ceil(((to - from) * Math.PI * want) / 180 / 2.2);
      for (let i = 0; i <= steps; i++) {
        const degrees = from + ((to - from) * i) / steps;
        // 这个方位上，从里往外二分找“掰直”以后正好是 want 的地方。
        let low = want * 0.6;
        let high = want * 1.5;
        for (let k = 0; k < 24; k++) {
          const middle = (low + high) / 2;
          const p = polar([degrees, middle]);
          if (terraceDistance(p.x, p.z) < want) low = middle;
          else high = middle;
        }
        const p = polar([degrees, low]);
        if (open(p.x, p.z)) run.push(p);
        else finish();
      }
      finish();
    }
  }
  return out;
}

/** 湿地水塘、浅溪没有深水；深水湖的岸边也有一条能踩的浅水。 */
const LAKE_SHALLOW = 1.8;
/** 岸边比水面高多少（米），以及河谷从水边往外多宽才回到原来的地面（米）：河、湖、浅溪和水塘。 */
const BANK = { river: [0.6, 27], lake: [0.35, 32], brook: [0.22, 15] } as const;

function build(): WorldTerrain {
  const n = WORLD_POINTS;
  const total = n * n;
  const water = new Float32Array(total).fill(WATER_REACH);
  const level = new Float32Array(total);
  /** 离走不进去的地方多远：深水、岩坎。 */
  const blocked = new Float32Array(total).fill(WATER_REACH);
  const road = new Float32Array(total).fill(ROAD_REACH);
  const roadHeight = new Float32Array(total);
  // 几片水的河谷叠在一起时按远近混合（见 addValley）：岸边高度的加权和、权重和、“一点都不受水影响”的比例。
  const bankSum = new Float32Array(total);
  const bankWeight = new Float32Array(total);
  const untouched = new Float32Array(total).fill(1);
  const bedDepth = new Float32Array(total);
  const heights = new Float32Array(total);
  const coord = (i: number) => -WORLD_HALF + i * WORLD_CELL;
  /** 对一个方框里的每个格点调一次 visit。 */
  const stamp = (x0: number, x1: number, z0: number, z1: number, visit: (index: number, x: number, z: number) => void) => {
    const lo = (v: number) => Math.max(0, Math.ceil((v + WORLD_HALF) / WORLD_CELL));
    const hi = (v: number) => Math.min(n - 1, Math.floor((v + WORLD_HALF) / WORLD_CELL));
    for (let j = lo(z0); j <= hi(z1); j++) for (let i = lo(x0); i <= hi(x1); i++) visit(j * n + i, coord(i), coord(j));
  };

  // ── 湖：水面 = 湖一圈最低的岸再低一点。 ──
  const lakes: Lake[] = WORLD.lakes.map((cfg) => {
    const c = polar(cfg.at);
    const shape = lakeShape(c, cfg.radii, cfg.turn);
    const reach = Math.max(...cfg.radii);
    let lowest = macro(c.x, c.z);
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      lowest = Math.min(lowest, macro(c.x + Math.sin(a) * reach, c.z + Math.cos(a) * reach) + (cfg.deep ? 1 : 0.4));
    }
    return { ...c, deep: cfg.deep, level: lowest - (cfg.deep ? 1.6 : 0.5), shape, reach };
  });

  // ── 河：中线、宽度、只降不升的水面。 ──
  const rivers: RiverLine[] = WORLD.rivers.map((cfg) => {
    const line = curve(cfg.points.map(polar), 4);
    const brook = cfg.deepHalfWidth[1] <= 0;
    const last = cfg.points.length - 1;
    // 先沿河取两岸较低一侧的地面高度，往下挖一点；再从源头往下游走，保证只降不升；进湖以后等于湖面。
    const raw = line.map((p) => Math.min(macro(p.x, p.z), macro(p.x + 7, p.z), macro(p.x - 7, p.z), macro(p.x, p.z + 7), macro(p.x, p.z - 7)) - (brook ? 0.45 : 1.5));
    const levels: number[] = [];
    let flow = Infinity;
    for (let i = 0; i < line.length; i++) {
      let sum = 0;
      let count = 0;
      for (let k = Math.max(0, i - 3); k <= Math.min(line.length - 1, i + 3); k++) {
        sum += raw[k]!;
        count++;
      }
      let h = Math.min(flow, sum / count);
      for (const lake of lakes) if (lake.shape(line[i]!.x, line[i]!.z, 4) < 0) h = Math.min(flow, lake.level);
      flow = h;
      levels.push(h);
    }
    return {
      name: cfg.name,
      points: line.map((p, i) => {
        const half = brook ? 0 : lerp(cfg.deepHalfWidth[0], cfg.deepHalfWidth[1], p.at / last) * (0.92 + 0.08 * Math.sin(p.at * 5.1));
        // 泉眼收成一个尖，出口（地图外）不收。
        const mouth = smoothstep(-0.02, 0.28, p.at);
        return { x: p.x, z: p.z, level: levels[i]!, deep: half * mouth, wide: (half + cfg.shallowMargin * (brook ? 0.9 + 0.25 * Math.sin(p.at * 4) : 1)) * (0.35 + 0.65 * mouth) };
      }),
    };
  });
  // 河流到湖面比湖还低的情况不该出现：湖跟着上游的水面走。
  const lakeLevel = lakes.map((lake) => {
    let h = lake.level;
    for (const river of rivers) for (const p of river.points) if (lake.shape(p.x, p.z, 4) < 0) h = Math.min(h, p.level);
    // 湿地的水塘和旁边的溪是同一片地下水：水面差不多高。各按各的地势算的话，挨着的两片水能差出四五米，中间就是一堵土墙。
    if (!lake.deep) {
      let near = 45;
      let beside = h;
      for (const river of rivers) for (const p of river.points) {
        const d = Math.hypot(p.x - lake.x, p.z - lake.z);
        if (d >= near) continue;
        near = d;
        beside = p.level + 0.25;
      }
      h = Math.min(h, beside);
    }
    return h;
  });

  /** 一片水（一条河或一个湖）自己离每个格点多远、水面多高：先在这两张草稿上算完，再并进总表。 */
  const ownDistance = new Float32Array(total).fill(WATER_REACH);
  const ownLevel = new Float32Array(total);
  const touched: number[] = [];
  const note = (at: number, d: number, h: number) => {
    if (d >= ownDistance[at]!) return;
    if (ownDistance[at] === WATER_REACH) touched.push(at);
    ownDistance[at] = d;
    ownLevel[at] = h;
  };
  const merge = (bank: readonly [number, number], depth: number) => {
    for (const at of touched) {
      const d = ownDistance[at]!;
      const h = ownLevel[at]!;
      ownDistance[at] = WATER_REACH;
      const pull = 1 - smoothstep(0, 1, Math.max(0, d) / bank[1]);
      if (pull > 0) {
        // 越贴着水权重越大（到水边时大到别的水完全插不上话），所以每片水自己的岸总是对得上自己的水面。
        const weight = pull / (1.0005 - pull);
        bankSum[at] = bankSum[at]! + weight * (h + bank[0]);
        bankWeight[at] = bankWeight[at]! + weight;
        untouched[at] = untouched[at]! * (1 - pull);
      }
      if (d >= water[at]!) continue;
      water[at] = d;
      level[at] = h;
      bedDepth[at] = depth;
    }
    touched.length = 0;
  };

  rivers.forEach((river, r) => {
    const brook = WORLD.rivers[r]!.deepHalfWidth[1] <= 0;
    for (let i = 0; i + 1 < river.points.length; i++) {
      const a = river.points[i]!;
      const b = river.points[i + 1]!;
      const pad = WATER_REACH + Math.max(a.wide, b.wide);
      stamp(Math.min(a.x, b.x) - pad, Math.max(a.x, b.x) + pad, Math.min(a.z, b.z) - pad, Math.max(a.z, b.z) + pad, (at, x, z) => {
        nearSegment(x, z, a, b);
        if (!brook) blocked[at] = Math.min(blocked[at]!, near.d - lerp(a.deep, b.deep, near.t));
        note(at, near.d - lerp(a.wide, b.wide, near.t), lerp(a.level, b.level, near.t));
      });
    }
    merge(brook ? BANK.brook : BANK.river, brook ? WORLD.depths.brook : WORLD.depths.deep);
  });
  lakes.forEach((lake, k) => {
    const pad = WATER_REACH + lake.reach + 4;
    stamp(lake.x - pad, lake.x + pad, lake.z - pad, lake.z + pad, (at, x, z) => {
      if (lake.deep) blocked[at] = Math.min(blocked[at]!, lake.shape(x, z, -LAKE_SHALLOW));
      note(at, lake.shape(x, z, 0), lakeLevel[k]!);
    });
    merge(lake.deep ? BANK.lake : BANK.brook, lake.deep ? WORLD.depths.deep : WORLD.depths.brook);
  });

  /** 有河谷、还没有路和河床的地面。 */
  const valley = (at: number, ground: number): number => (bankWeight[at]! > 0 ? lerp(bankSum[at]! / bankWeight[at]!, ground, untouched[at]!) : ground);
  const sampleGrid = (grid: Float32Array, x: number, z: number): number => {
    let gx = (x + WORLD_HALF) / WORLD_CELL;
    let gz = (z + WORLD_HALF) / WORLD_CELL;
    if (gx < 0) gx = 0;
    else if (gx > n - 1.000001) gx = n - 1.000001;
    if (gz < 0) gz = 0;
    else if (gz > n - 1.000001) gz = n - 1.000001;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const tx = gx - i;
    const tz = gz - j;
    const k = j * n + i;
    const top = grid[k]! + (grid[k + 1]! - grid[k]!) * tx;
    const bottom = grid[k + n]! + (grid[k + n + 1]! - grid[k + n]!) * tx;
    return top + (bottom - top) * tz;
  };

  // ── 岩坎：沿着台地的边走一遍，避开路、水和出生点；坎顶抬高、坎脚压低。 ──
  const ledges = traceLedges(rivers, lakes);
  /** 离坎的中线多远（带正负：正 = 高的一边），和这一处坎有多高。 */
  const ledgeSide = new Float32Array(total).fill(WATER_REACH);
  const ledgeDrop = new Float32Array(total);
  const { skirt, halfThickness } = WORLD.ledges;
  for (const ledge of ledges) {
    for (let i = 0; i + 1 < ledge.points.length; i++) {
      const a = ledge.points[i]!;
      const b = ledge.points[i + 1]!;
      const solid = Math.min(a.drop, b.drop) > 1;
      // “离走不进去的地方多远”要一直记到 WATER_REACH：绕路时拿它判断前面有没有东西，少记了就会以为一路畅通。
      const pad = WATER_REACH + 1;
      stamp(Math.min(a.x, b.x) - pad, Math.max(a.x, b.x) + pad, Math.min(a.z, b.z) - pad, Math.max(a.z, b.z) + pad, (at, x, z) => {
        nearSegment(x, z, a, b);
        if (solid) blocked[at] = Math.min(blocked[at]!, near.d - halfThickness);
        if (near.d >= Math.abs(ledgeSide[at]!)) return;
        const px = x - lerp(a.x, b.x, near.t);
        const pz = z - lerp(a.z, b.z, near.t);
        ledgeSide[at] = px * a.upX + pz * a.upZ >= 0 ? near.d : -near.d;
        ledgeDrop[at] = lerp(a.drop, b.drop, near.t);
      });
    }
  }

  const limit = WORLD_HALF + WORLD_CELL;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = coord(i);
      const z = coord(j);
      const at = j * n + i;
      let h = x * x + z * z > limit * limit ? 0 : valley(at, macro(x, z));
      const side = ledgeSide[at]!;
      if (side < skirt && side > -skirt) h += (side >= 0 ? 0.5 : -0.5) * ledgeDrop[at]! * (1 - smoothstep(1, skirt, Math.abs(side)));
      heights[at] = h;
    }
  }

  // ── 路：和深水相交的地方架桥；沿路把高度抹匀，桥头垫高到桥面。 ──
  const roads: Vec2[][] = WORLD.roads.map((points) => curve(points.map(polar), 3));
  const crossings: Crossing[] = [];
  const bridgeAt = (roadIndex: number, pointIndex: number): Crossing | undefined => bridgeOfRoad.get(roadIndex * 10000 + pointIndex);
  const bridgeOfRoad = new Map<number, Crossing>();
  /** 每条路上架了哪几座桥（按走过的先后）。 */
  const bridgesOn: Crossing[][] = roads.map(() => []);
  roads.forEach((line, roadIndex) => {
    for (let i = 0; i + 1 < line.length; i++) {
      const p = line[i]!;
      const q = line[i + 1]!;
      rivers.forEach((river, riverIndex) => {
        if (WORLD.rivers[riverIndex]!.deepHalfWidth[1] <= 0) return;
        for (let k = 0; k + 1 < river.points.length; k++) {
          const a = river.points[k]!;
          const b = river.points[k + 1]!;
          const den = (q.x - p.x) * (b.z - a.z) - (q.z - p.z) * (b.x - a.x);
          if (Math.abs(den) < 1e-9) continue;
          const s = ((a.x - p.x) * (b.z - a.z) - (a.z - p.z) * (b.x - a.x)) / den;
          const t = ((a.x - p.x) * (q.z - p.z) - (a.z - p.z) * (q.x - p.x)) / den;
          if (s < 0 || s >= 1 || t < 0 || t >= 1) continue;
          const len = Math.hypot(b.x - a.x, b.z - a.z);
          // 先取垂直于河的方向，朝着路往前走的那一头。
          let dx = (b.z - a.z) / len;
          let dz = -(b.x - a.x) / len;
          if (dx * (q.x - p.x) + dz * (q.z - p.z) < 0) {
            dx = -dx;
            dz = -dz;
          }
          // 路斜着过来时，桥也朝路的方向斜一半：桥头的路就不用急拐弯。
          const stride = Math.hypot(q.x - p.x, q.z - p.z) || 1;
          const nx = dx;
          const nz = dz;
          dx += ((q.x - p.x) / stride) * 0.9;
          dz += ((q.z - p.z) / stride) * 0.9;
          const size = Math.hypot(dx, dz);
          dx /= size;
          dz /= size;
          const half = lerp(a.deep, b.deep, t) / Math.max(0.75, dx * nx + dz * nz) + WORLD.bridge.overhang;
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          const h = lerp(a.level, b.level, t);
          const end = (side: number) => Math.max(h + WORLD.bridge.clearance, Math.min(h + WORLD.bridge.clearance + 1.2, sampleGrid(heights, x + dx * half * 1.6 * side, z + dz * half * 1.6 * side)));
          const bridge: Crossing = { kind: 'bridge', river: riverIndex, x, z, dx, dz, half, ends: [end(-1), end(1)], level: h };
          crossings.push(bridge);
          bridgesOn[roadIndex]!.push(bridge);
        }
      });
    }
  });
  // 把桥头附近的路改成先对正桥头再上桥。
  bridgesOn.forEach((bridges, roadIndex) => {
    for (const c of bridges) {
      const line = roads[roadIndex]!;
      const clear = c.half + 16;
      const first = line.findIndex((p) => Math.hypot(p.x - c.x, p.z - c.z) < clear);
      let last = first;
      while (last + 1 < line.length && Math.hypot(line[last + 1]!.x - c.x, line[last + 1]!.z - c.z) < clear) last++;
      const on = (along: number): Vec2 => ({ x: c.x + c.dx * along, z: c.z + c.dz * along });
      const middle = curve([line[Math.max(0, first - 4)]!, line[Math.max(0, first - 1)]!, on(-c.half - 4), on(-c.half), on(c.half), on(c.half + 4), line[Math.min(line.length - 1, last + 1)]!, line[Math.min(line.length - 1, last + 4)]!], 2.5);
      const kept = middle.filter((p) => p.at >= 1 && p.at <= 6);
      roads[roadIndex] = [...line.slice(0, Math.max(0, first - 1)), ...kept.map(({ x, z }) => ({ x, z })), ...line.slice(last + 2)];
    }
    roads[roadIndex]!.forEach((p, m) => {
      for (const c of bridges) if (Math.hypot(p.x - c.x, p.z - c.z) < c.half + 1.5) bridgeOfRoad.set(roadIndex * 10000 + m, c);
    });
  });
  const roadLevels = roads.map((line, roadIndex) => {
    const raw = line.map((p, i) => {
      const bridge = bridgeAt(roadIndex, i);
      if (bridge === undefined) return Math.max(sampleGrid(heights, p.x, p.z), sampleGrid(water, p.x, p.z) < 1 ? sampleGrid(level, p.x, p.z) - 0.1 : -Infinity);
      const along = ((p.x - bridge.x) * bridge.dx + (p.z - bridge.z) * bridge.dz) / bridge.half;
      return along < 0 ? bridge.ends[0] : bridge.ends[1];
    });
    return raw.map((own, i) => {
      if (bridgeAt(roadIndex, i) !== undefined) return own;
      let sum = 0;
      let weight = 0;
      for (let k = -6; k <= 6; k++) {
        const v = raw[i + k];
        if (v === undefined) continue;
        const w = 7 - Math.abs(k);
        sum += v * w;
        weight += w;
      }
      return sum / weight;
    });
  });
  roads.forEach((line, roadIndex) => {
    const h = roadLevels[roadIndex]!;
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      stamp(Math.min(a.x, b.x) - ROAD_REACH, Math.max(a.x, b.x) + ROAD_REACH, Math.min(a.z, b.z) - ROAD_REACH, Math.max(a.z, b.z) + ROAD_REACH, (at, x, z) => {
        nearSegment(x, z, a, b);
        if (near.d >= road[at]!) return;
        road[at] = near.d;
        roadHeight[at] = lerp(h[i]!, h[i + 1]!, near.t);
      });
    }
  });

  // ── 浅滩：吸到最近的河段上。 ──
  for (const at of WORLD.fords) {
    const want = polar(at);
    let best = Infinity;
    let ford: Crossing | null = null;
    rivers.forEach((river, riverIndex) => {
      if (WORLD.rivers[riverIndex]!.deepHalfWidth[1] <= 0) return;
      for (let k = 0; k + 1 < river.points.length; k++) {
        const a = river.points[k]!;
        const b = river.points[k + 1]!;
        nearSegment(want.x, want.z, a, b);
        if (near.d >= best) continue;
        best = near.d;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const h = lerp(a.level, b.level, near.t);
        ford = {
          kind: 'ford', river: riverIndex, x: lerp(a.x, b.x, near.t), z: lerp(a.z, b.z, near.t), dx: (b.z - a.z) / len, dz: -(b.x - a.x) / len,
          half: lerp(a.deep, b.deep, near.t) + WORLD.fordExtra, ends: [h, h], level: h,
        };
      }
    });
    if (ford !== null) crossings.push(ford);
  }

  // ── 把桥面和浅滩从深水里挖掉；浅滩的河床垫高。 ──
  for (const c of crossings) {
    const pad = c.half + 14;
    stamp(c.x - pad, c.x + pad, c.z - pad, c.z + pad, (at, x, z) => {
      const rx = x - c.x;
      const rz = z - c.z;
      if (c.kind === 'ford') {
        const d = Math.sqrt(rx * rx + rz * rz);
        blocked[at] = Math.max(blocked[at]!, c.half - d);
        const shallow = 1 - smoothstep(c.half - 1.5, c.half + 4, d);
        bedDepth[at] = lerp(bedDepth[at]!, WORLD.depths.ford, shallow);
      } else {
        const along = Math.abs(rx * c.dx + rz * c.dz) - c.half;
        const side = Math.abs(rx * c.dz - rz * c.dx) - WORLD.bridge.halfWidth;
        blocked[at] = Math.max(blocked[at]!, -Math.max(along, side));
      }
    });
  }

  // ── 合成：路肩 → 太陡的坡往下塌 → 河床。 ──
  const { halfWidth, shoulder } = WORLD.road;
  /** 桥头的引道不许塌（桥面要和它对齐）。 */
  const fixed = new Uint8Array(total);
  for (const c of crossings) {
    if (c.kind !== 'bridge') continue;
    const pad = c.half + 4;
    stamp(c.x - pad, c.x + pad, c.z - pad, c.z + pad, (at) => {
      if (road[at]! <= halfWidth + WORLD_CELL) fixed[at] = 1;
    });
  }
  for (let at = 0; at < total; at++) {
    const d = road[at]!;
    if (d < shoulder) heights[at] = lerp(roadHeight[at]!, heights[at]!, smoothstep(halfWidth, shoulder, d));
  }
  // 坎的两边不许互相塌平。
  const cut = new Uint8Array(total);
  for (let at = 0; at < total; at++) if (Math.abs(ledgeSide[at]!) < 2.4 && ledgeDrop[at]! > 0.6) cut[at] = 1;
  settle(heights, fixed, cut);
  for (let at = 0; at < total; at++) {
    let h = heights[at]!;
    const w = water[at]!;
    // 河床从水边往里斜下去：浅水一条，再往里才深。水边往外两三米的地面也压到比水面低一指——
    // 地形是 3 米一格的，拿它和水面相交会切出锯齿；这样水边在哪由水面自己画（water.wgsl 按离岸远近淡掉），岸线才是顺的。
    // 路和桥头的引道本来就垫高了，那里不压平（慢慢过渡，不留台阶）。
    if (w < SHORE_FLAT[1]) {
      // 走得进去的浅水最深到大腿；进了深水再一米一米地往下沉。
      const wade = WORLD.depths.wade + Math.max(0, -blocked[at]!) * 0.55;
      const bed = level[at]! - 0.05 - Math.min(wade, bedDepth[at]! * smoothstep(0.1, 3.4, -w));
      const embanked = 1 - smoothstep(halfWidth + 0.5, halfWidth + 7, road[at]!);
      h = lerp(bed, h, Math.max(smoothstep(SHORE_FLAT[0], SHORE_FLAT[1], w), embanked * smoothstep(-0.2, 1.2, w)));
    } else if (w < 10) {
      // 水边的地不会比水面还低（河斜着穿过山坡时，下坡那一侧会有这种地方）：补成一道矮堤，往外慢慢接回去。
      h = lerp(Math.max(h, level[at]! + 0.15), h, smoothstep(7, 10, w));
    }
    heights[at] = h;
    // 水里和水边那一条已经定了，下面再塌一遍时不许动。
    if (w < SHORE_FLAT[0]) fixed[at] = 1;
  }
  // 河岸收得急的地方再塌一遍。
  settle(heights, fixed, cut);
  // 桥头垫一块和桥面一样高的土台：河斜着过来时，桥头有一角还在水里，不垫的话人上桥那一步会跳起来一米。
  for (const c of crossings) {
    if (c.kind !== 'bridge') continue;
    const pad = c.half + 10;
    stamp(c.x - pad, c.x + pad, c.z - pad, c.z + pad, (at, x, z) => {
      const along = (x - c.x) * c.dx + (z - c.z) * c.dz;
      const out = Math.abs(along) - c.half;
      const side = Math.abs((x - c.x) * c.dz - (z - c.z) * c.dx) - WORLD.bridge.halfWidth - 2.8;
      // 岸上那头平着伸出去两米再慢慢接回地面，河里那头收得快一些。
      const away = out < 0 ? Math.hypot(Math.max(0, -out - 2.6) * 1.6, Math.max(0, side + 1.4) * 1.3) : Math.hypot(Math.max(0, out - 3), Math.max(0, side));
      const pull = 1 - smoothstep(0, 5, away);
      if (pull > 0) heights[at] = lerp(heights[at]!, c.ends[along < 0 ? 0 : 1], pull);
    });
  }
  // 王座的平顶一丝不差地平：路的尽头不许把它带歪。
  const flat = WORLD.summitRadius + WORLD_CELL;
  stamp(-flat, flat, -flat, flat, (at, x, z) => {
    if (x * x + z * z <= flat * flat) heights[at] = SUMMIT_HEIGHT;
  });

  const height = (x: number, z: number) => sampleGrid(heights, x, z);
  return {
    height,
    waterDistance: (x, z) => sampleGrid(water, x, z),
    waterLevel: (x, z) => sampleGrid(level, x, z),
    blockedDistance: (x, z) => sampleGrid(blocked, x, z),
    roadDistance: (x, z) => sampleGrid(road, x, z),
    slope(x, z) {
      const dx = height(x + WORLD_CELL, z) - height(x - WORLD_CELL, z);
      const dz = height(x, z + WORLD_CELL) - height(x, z - WORLD_CELL);
      return Math.sqrt(dx * dx + dz * dz) / (2 * WORLD_CELL);
    },
    rivers,
    roads,
    crossings,
    ledges,
    heights,
  };
}

/** 坡最陡到多少（每走 1 米升降几米）。再陡的地方往下塌：高的一头削掉一点、低的一头垫高一点，来回扫几遍。 */
const MAX_SLOPE = 0.47;
const SETTLE_PASSES = 32;

/** fixed = 这个点不许动；cut = 岩坎上的点，两个都是坎上的点之间不管多陡都不塌。 */
function settle(heights: Float32Array, fixed: Uint8Array, cut: Uint8Array): void {
  const n = WORLD_POINTS;
  const most = MAX_SLOPE * WORLD_CELL;
  const pull = (a: number, b: number): boolean => {
    if (cut[a] === 1 && cut[b] === 1) return false;
    const gap = heights[a]! - heights[b]!;
    const over = Math.abs(gap) - most;
    if (over <= 0) return false;
    const share = fixed[a] === fixed[b] ? 0.5 : 1;
    const move = (gap > 0 ? over : -over) * share * 0.9;
    if (fixed[a] === 0) heights[a] = heights[a]! - move;
    if (fixed[b] === 0) heights[b] = heights[b]! + move;
    return true;
  };
  for (let pass = 0; pass < SETTLE_PASSES; pass++) {
    let moved = 0;
    // 单数遍正着扫、双数遍倒着扫，不会总往一个方向歪。
    for (let k = 0; k < n * n; k++) {
      const at = pass % 2 === 0 ? k : n * n - 1 - k;
      if (at % n !== n - 1 && pull(at, at + 1)) moved++;
      if (at < n * (n - 1) && pull(at, at + n)) moved++;
    }
    if (moved === 0) return;
  }
}

let built: WorldTerrain | null = null;
/** 世界地形（第一次调用时算好，之后一直是同一份）。 */
export function worldTerrain(): WorldTerrain {
  built ??= build();
  return built;
}

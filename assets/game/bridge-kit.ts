/**
 * 桥和浅滩的样子（代码拼的，材质用公共的 scenery，全部拼成一张网格、只占 1 个实体）。
 *  - 桥：旧石板桥。微微拱起的石板桥面、两边断断续续的矮栏、四根桥头柱，朝外的两面是带拱洞的石墙，桥墩一直埋进河床；
 *  - 浅滩：河心两排露出水面的平石头，告诉人“这里能蹚过去”。
 * 桥架在哪、多长多高由规则层算（sim/world-terrain.ts 的 crossings），桥面高度和人踩的是同一个函数（world-field.ts 的 deckHeight）。
 * 栏杆只有一米高：镜头从南边高处看，不会挡住桥上的人。
 */
import { WORLD } from '../sim/config.ts';
import type { Crossing } from '../sim/index.ts';
import { worldTerrain } from '../sim/index.ts';
import { hex, MeshKit, mix, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { PROPS } from './palette.ts';
import { hash2 } from './terrain-mesh.ts';
import { deckHeight } from './world-field.ts';

const STONE: readonly [Rgb, Rgb, Rgb] = [shade(hex(PROPS.marble[0]), 0.62), shade(hex(PROPS.marble[1]), 0.66), shade(hex(PROPS.marble[2]), 0.7)];
const SLAB: readonly [Rgb, Rgb, Rgb] = [hex(PROPS.rockWarm[0]), mix(hex(PROPS.rockWarm[1]), hex(PROPS.marble[0]), 0.5), hex(PROPS.marble[0])];
const MOSS = hex(PROPS.bush[1]);
const WET = shade(hex(PROPS.rock[0]), 0.6);

/** 栏杆的高和厚（米），桥头柱的粗细和高。 */
export const RAIL = { height: 0.72, thick: 0.42, post: 0.78, postHeight: 1.45 } as const;
/** 桥面外沿离中线多远（米）。 */
const EDGE = WORLD.bridge.halfWidth + RAIL.thick;

/** 一座桥，直接拼进 kit（世界坐标）。 */
export function addBridge(kit: MeshKit, bridge: Crossing): void {
  const { dx, dz, half, level } = bridge;
  /** 桥自己的坐标（along 沿桥、side 往右、y 世界高度）→ 世界坐标。 */
  const at = (along: number, side: number, y: number): Vec3 => [bridge.x + dx * along + dz * side, y, bridge.z + dz * along - dx * side];
  const deck = (along: number): number => deckHeight(bridge, bridge.x + dx * along * 0.9999, bridge.z + dz * along * 0.9999) ?? bridge.ends[0];
  const yaw = Math.atan2(dx, dz);
  const seed = Math.round(bridge.x * 3 + bridge.z * 7);
  const rand = (n: number) => hash2(seed + n * 13, n * 7 - seed);
  // 桥面：一排排横铺的石板，每排三块，深浅不一，排与排之间留缝。
  const rows = Math.round((half * 2) / 1.05), step = (half * 2) / rows;
  for (let i = 0; i < rows; i += 1) {
    const a0 = -half + i * step + 0.03, a1 = -half + (i + 1) * step - 0.03;
    let side = -EDGE;
    for (let k = 0; k < 3; k += 1) {
      const width = k === 2 ? EDGE - side : ((EDGE * 2) / 3) * (0.8 + rand(i * 5 + k) * 0.4);
      const s0 = side + 0.03, s1 = side + width - 0.03, tone = rand(i * 11 + k * 3), drop = rand(i * 17 + k) * 0.035;
      const color = tone < 0.12 ? mix(SLAB[1], MOSS, 0.3) : mix(SLAB[0], SLAB[2], 0.25 + tone * 0.6);
      kit.quad(at(a0, s0, deck(a0) - drop), at(a1, s0, deck(a1) - drop), at(a1, s1, deck(a1) - drop), at(a0, s1, deck(a0) - drop), color, [0, 1, 0]);
      side += width;
    }
  }
  // 缝里露出来的底：比石板低两指。
  for (let i = 0; i < rows; i += 1) {
    const a0 = -half + i * step, a1 = a0 + step;
    kit.quad(at(a0, -EDGE, deck(a0) - 0.05), at(a1, -EDGE, deck(a1) - 0.05), at(a1, EDGE, deck(a1) - 0.05), at(a0, EDGE, deck(a0) - 0.05), shade(STONE[0], 0.5), [0, 1, 0]);
  }
  // 两侧的石墙：中间一个拱洞，两头是实心的桥墩，一直伸到水底。
  const arch = half - WORLD.bridge.overhang + 0.6, crown = deck(0) - 0.5, foot = level - 2.6;
  const under = (along: number): number => (Math.abs(along) >= arch ? foot : Math.min(crown, level - 0.6 + (crown - level + 0.6) * Math.sqrt(1 - (along / arch) * (along / arch))));
  const cuts = 28;
  for (const side of [-1, 1]) {
    const out: Vec3 = [dz * side, 0, -dx * side];
    for (let i = 0; i < cuts; i += 1) {
      const a0 = -half + (i / cuts) * half * 2, a1 = -half + ((i + 1) / cuts) * half * 2;
      const tone = mix(STONE[0], STONE[1], 0.2 + rand(i * 3 + side) * 0.5);
      const top0 = deck(a0) - 0.02, top1 = deck(a1) - 0.02, low0 = under(a0), low1 = under(a1);
      const mid0 = Math.max(low0, level + 0.25), mid1 = Math.max(low1, level + 0.25);
      kit.quad(at(a0, EDGE * side, mid0), at(a1, EDGE * side, mid1), at(a1, EDGE * side, top1), at(a0, EDGE * side, top0), tone, out);
      // 水线以下和刚出水的一截发黑。
      if (low0 < mid0 || low1 < mid1) kit.quad(at(a0, EDGE * side, low0), at(a1, EDGE * side, low1), at(a1, EDGE * side, mid1), at(a0, EDGE * side, mid0), mix(tone, WET, 0.7), out);
      // 拱洞边上一圈凸出来的拱石。
      if (Math.abs(a0 + a1) / 2 < arch) {
        const lip = EDGE * side + 0.09 * side;
        kit.quad(at(a0, lip, low0), at(a1, lip, low1), at(a1, lip, low1 + 0.36), at(a0, lip, low0 + 0.36), STONE[2], out);
      }
    }
    // 拱洞的内顶：从侧面看得见一点。
    for (let i = 0; i < cuts; i += 1) {
      const a0 = -arch + (i / cuts) * arch * 2, a1 = -arch + ((i + 1) / cuts) * arch * 2;
      if (side > 0) kit.quad(at(a0, -EDGE, under(a0 * 0.999)), at(a1, -EDGE, under(a1 * 0.999)), at(a1, EDGE, under(a1 * 0.999)), at(a0, EDGE, under(a0 * 0.999)), shade(STONE[0], 0.55), [0, -1, 0]);
    }
    // 栏杆：一段段的矮石墙，缺了一两段。
    const blocks = Math.round((half * 2 - RAIL.post * 2) / 1.5), length = (half * 2 - RAIL.post * 2) / blocks;
    for (let i = 0; i < blocks; i += 1) {
      const middle = -half + RAIL.post + (i + 0.5) * length, k = rand(i * 7 + side * 31);
      const tall = k > 0.86 ? RAIL.height * 0.3 : RAIL.height * (0.9 + k * 0.14);
      const p = at(middle, (WORLD.bridge.halfWidth + RAIL.thick / 2) * side, deck(middle) + tall / 2 - 0.08);
      kit.box(p[0], p[1], p[2], RAIL.thick, tall + 0.16, length - 0.07, mix(STONE[1], STONE[2], k * 0.7), 0.94, yaw);
      if (tall > RAIL.height * 0.5) kit.box(p[0], p[1] + tall / 2 + 0.1, p[2], RAIL.thick + 0.12, 0.13, length - 0.03, STONE[2], 0.96, yaw);
    }
    // 桥头柱。
    for (const end of [-1, 1]) {
      const along = (half - RAIL.post / 2) * end, k = rand(end * 3 + side * 5);
      const tall = RAIL.postHeight * (k > 0.8 ? 0.62 : 1);
      // 柱子比栏杆粗，往外让：不占能走的宽度。
      const p = at(along, (WORLD.bridge.halfWidth + RAIL.post / 2) * side, deck(along));
      kit.box(p[0], p[1] + tall / 2 - 0.4, p[2], RAIL.post, tall + 0.8, RAIL.post, mix(STONE[1], STONE[2], 0.3), 0.9, yaw);
      kit.box(p[0], p[1] + tall + 0.08, p[2], RAIL.post + 0.12, 0.2, RAIL.post + 0.12, STONE[2], 0.7, yaw);
    }
  }
  // 桥头两端的墙：桥面比地面高出来的那一截不露空。
  for (const end of [-1, 1]) {
    const y = deck(half * end);
    kit.quad(at(half * end, -EDGE, y - 2.4), at(half * end, EDGE, y - 2.4), at(half * end, EDGE, y - 0.02), at(half * end, -EDGE, y - 0.02), STONE[0], [dx * end, 0, dz * end]);
  }
}

/** 一处浅滩：横着河的两排平石头，顶面刚好露出水面。 */
export function addFord(kit: MeshKit, ford: Crossing): void {
  const world = worldTerrain();
  const seed = Math.round(ford.x * 5 - ford.z * 3);
  for (let row = -1; row <= 1; row += 1) {
    for (let along = -ford.half; along <= ford.half; along += 1.5) {
      const n = Math.round(along * 7) + row * 101, k = hash2(seed + n, seed - n * 3);
      if (k > 0.8) continue;
      const a = along + (k - 0.4) * 0.7, side = row * 1.9 + (hash2(n, seed) - 0.5) * 1.1;
      const x = ford.x + ford.dx * a + ford.dz * side, z = ford.z + ford.dz * a - ford.dx * side;
      if (world.waterDistance(x, z) > -0.2) continue;
      const r = 0.42 + k * 0.4, top = world.waterLevel(x, z) + 0.05 + k * 0.05;
      kit.blob(x, top - 0.22, z, r, 0.24, r * (0.75 + k * 0.25), 7, 4, WET, mix(SLAB[1], SLAB[2], k));
    }
  }
}

/** 河面每走一米降这么多以上算跌水；两岸各放几块水冲石（盖住水和陡岸相交的尖角）。 */
const FALL_SLOPE = 0.3;
export function addRapids(kit: MeshKit): void {
  const world = worldTerrain();
  for (const river of world.rivers) for (let i = 0; i + 1 < river.points.length; i += 1) {
    const a = river.points[i]!, b = river.points[i + 1]!, len = Math.hypot(b.x - a.x, b.z - a.z);
    if ((a.level - b.level) / len < FALL_SLOPE || Math.hypot(b.x, b.z) > 294) continue;
    const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len;
    for (const side of [-1, 1]) for (let n = 0; n < 5; n += 1) {
      const k = hash2(Math.round(a.x * 9) + n * 17, Math.round(a.z * 9) + side * 5), along = len * (n / 4) + k * 0.5, off = (a.wide + b.wide) / 2 + 0.1 + (hash2(n * 7 + side, Math.round(a.x)) - 0.4) * 1.3;
      const x = a.x + dx * along + dz * side * off, z = a.z + dz * along - dx * side * off, r = 0.55 + k * 0.6;
      kit.blob(x, Math.max(world.height(x, z), world.waterLevel(x, z) - 0.2) + r * 0.1, z, r, r * 0.7, r * (0.8 + k * 0.3), 7, 4, WET, mix(STONE[0], SLAB[1], k));
    }
  }
}

/** 全部的桥和浅滩（连同跌水两边的石头）拼成一张网格。 */
export function buildCrossingsKit(): MeshKit {
  const kit = new MeshKit();
  addRapids(kit);
  for (const c of worldTerrain().crossings) {
    if (c.kind === 'bridge') addBridge(kit, c);
    else addFord(kit, c);
  }
  return kit;
}

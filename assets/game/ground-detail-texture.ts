/**
 * 地表细节贴图（代码生成，可平铺，不依赖任何图片文件）：草 / 土 / 碎石 / 岩面各一张。
 *
 * 每张存的不是颜色，是“地面的小起伏”：
 *   R、G = 两个方向的坡度（0.5 是平地）—— 着色器拿它去掰法线，斜着照过来的太阳才打得出明暗；
 *   B    = 高低（平均 0.5）—— 凸处亮一点、凹处暗一点，两层交界时“谁高谁先露出来”；
 *   A    = 色调（平均 0.5）—— 每层自己的第二种明暗：草里的落叶和苔斑、土里的小石子、碎石的石面和石缝、岩面的裂纹和灰斑。
 * 存坡度而不存高度是为了远看不闪：显卡把贴图逐级缩小时坡度直接取平均，远处自己变平。所以贴图必须是线性格式（不能是 sRGB）。
 * 三个通道的平均值都做成中性的：乘上去以后地面的平均颜色不变，只多了细节。
 *
 * 可平铺的办法：噪声的格点、石头和裂纹的格子都按整数周期绕回；一笔笔画上去的草叶和落叶，出界的部分画到另一边；求坡度时相邻像素也绕回。
 * 纯函数、确定（种子固定），可以单测。512 见方四张在浏览器里一共约 0.5 秒（2026-12-28 无界面 Chrome 实测 495～525 毫秒），只在加载时算一次（ground-material-view.ts）。
 */
import type { TextureAsset } from '@forgeax/engine/types';
import { GROUND_LOOK, type GroundLayer } from './ground-look.ts';

/** 坡度的编码范围：每层的坡度先除以自己的均方根，贴图里的 0～1 对应 ±3 倍均方根（再陡的削平）。 */
export const SLOPE_RANGE = 3;
/** 高低和色调存进贴图时，一个标准差占多少（0.16 = 正负三个标准差正好装满 0～1）。 */
const SPREAD = 0.16;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 可平铺的平滑噪声（0～1）：period 个格子铺满一张图。 */
function noise(size: number, wanted: number, seed: number): Float32Array {
  const period = Math.max(1, Math.min(Math.round(wanted), size));
  const rand = rng(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const fy = (y / size) * period, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
    const r0 = (iy % period) * period, r1 = ((iy + 1) % period) * period;
    for (let x = 0; x < size; x += 1) {
      const fx = (x / size) * period, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
      const c0 = ix % period, c1 = (ix + 1) % period;
      const a = grid[r0 + c0]!, b = grid[r0 + c1]!, c = grid[r1 + c0]!, d = grid[r1 + c1]!;
      out[y * size + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
  }
  return out;
}

/** 几层噪声叠起来（每层格子加倍、幅度减半），结果以 0 为中心。 */
function layered(size: number, period: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  let gain = 1;
  for (let o = 0; o < octaves; o += 1) {
    const n = noise(size, period * 2 ** o, seed + o * 17);
    for (let i = 0; i < out.length; i += 1) out[i] = out[i]! + (n[i]! - 0.5) * gain;
    gain *= 0.5;
  }
  return out;
}

/** 可平铺的“一格一个点”的格子图：每个像素离最近的点多远、离格子边多远、落在哪一格里、相对那个点的位置。距离都以格子边长为 1。 */
interface Cells {
  readonly near: Float32Array;
  readonly edge: Float32Array;
  readonly cell: Int32Array;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  /** 每一格三个随机数（0～1）。 */
  readonly pick: readonly [Float32Array, Float32Array, Float32Array];
}

function cells(size: number, wanted: number, seed: number, warp = 0): Cells {
  const count = Math.max(1, Math.min(Math.round(wanted), size));
  // warp = 把取样的位置先抖开多少格：格子的直边变成弯的，石头和裂纹才不像拼出来的马赛克。
  const bendX = warp > 0 ? layered(size, Math.max(2, count / 3), 2, seed + 101) : null, bendY = warp > 0 ? layered(size, Math.max(2, count / 3), 2, seed + 202) : null;
  const rand = rng(seed);
  const px = new Float32Array(count * count), py = new Float32Array(count * count);
  const pick: [Float32Array, Float32Array, Float32Array] = [new Float32Array(count * count), new Float32Array(count * count), new Float32Array(count * count)];
  for (let i = 0; i < px.length; i += 1) {
    px[i] = 0.08 + rand() * 0.84;
    py[i] = 0.08 + rand() * 0.84;
    pick[0][i] = rand();
    pick[1][i] = rand();
    pick[2][i] = rand();
  }
  const n = size * size;
  const near = new Float32Array(n), edge = new Float32Array(n), cell = new Int32Array(n), dx = new Float32Array(n), dy = new Float32Array(n);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const u = (x / size) * count + (bendX === null ? 0 : bendX[i]! * warp), v = (y / size) * count + (bendY === null ? 0 : bendY[i]! * warp);
      const cx = Math.floor(u), cy = Math.floor(v);
      let best = Infinity, second = Infinity, at = 0, bx = 0, by = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        const gy = cy + oy, row = (((gy % count) + count) % count) * count;
        for (let ox = -1; ox <= 1; ox += 1) {
          const gx = cx + ox, id = row + (((gx % count) + count) % count);
          const ex = u - gx - px[id]!, ey = v - gy - py[id]!, d = ex * ex + ey * ey;
          if (d < best) {
            second = best;
            best = d;
            at = id;
            bx = ex;
            by = ey;
          } else if (d < second) second = d;
        }
      }
      near[i] = Math.sqrt(best);
      edge[i] = Math.sqrt(second) - near[i]!;
      cell[i] = at;
      dx[i] = bx;
      dy[i] = by;
    }
  }
  return { near, edge, cell, dx, dy, pick };
}

/** 画一个斜着的椭圆（出界的绕回另一边）：paint(像素下标, 沿长轴的位置 −1～1, 沿短轴的位置 −1～1)。 */
function stamp(size: number, cx: number, cy: number, long: number, short: number, angle: number, paint: (i: number, u: number, v: number) => void): void {
  const cos = Math.cos(angle), sin = Math.sin(angle), reach = Math.ceil(Math.max(long, short)) + 1;
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  for (let oy = -reach; oy <= reach; oy += 1) {
    for (let ox = -reach; ox <= reach; ox += 1) {
      const ex = x0 + ox - cx, ey = y0 + oy - cy;
      const u = (ex * cos + ey * sin) / long, v = (-ex * sin + ey * cos) / short;
      if (u < -1 || u > 1 || v <= -1 || v >= 1) continue;
      paint((((y0 + oy) % size) + size) % size * size + ((((x0 + ox) % size) + size) % size), u, v);
    }
  }
}

/** 还没规整的一层：高低和色调，数值范围随意。 */
interface Raw {
  readonly height: Float32Array;
  readonly tone: Float32Array;
}

/**
 * 草：一丛丛从根往梢翘起来的草叶，全场一个缓慢摆动的倒伏方向（变得太快会像一个个旋）；丛与丛之间是压实的枯草垫；
 * 上面零星几片落叶（平的、略亮），几块苔斑（低而平、略暗）。
 */
function grass(size: number): Raw {
  const k = size / 512, n = size * size;
  const height = new Float32Array(n), tone = new Float32Array(n);
  const thatch = layered(size, 9, 3, 0x9a01);
  for (let i = 0; i < n; i += 1) height[i] = 0.1 + thatch[i]! * 0.12;
  const lean = noise(size, 2, 0x9a02);
  const rand = rng(0x9a03);
  // 一丛草要有巴掌到小臂那么大：默认镜头下一个像素是地上一两厘米，草叶比这还细的话远看就是一片平的。
  const tufts = Math.round(560 * k * k);
  for (let t = 0; t < tufts; t += 1) {
    const rx = rand() * size, ry = rand() * size;
    const toward = 0.6 + (lean[Math.floor(ry) * size + Math.floor(rx)]! - 0.5) * 2.4;
    const base = rand() * 0.42, blades = 4 + Math.floor(rand() * 5);
    for (let b = 0; b < blades; b += 1) {
      const angle = toward + (rand() - 0.5) * 1.1;
      const half = (10 + rand() * 14) * k, wide = (2.2 + rand() * 2.3) * k, top = base + 0.35 + rand() * 0.35;
      stamp(size, rx + Math.cos(angle) * half, ry + Math.sin(angle) * half, half, wide, angle, (i, u, v) => {
        // 叶子从根到梢越来越窄、越来越高；横着看是一道圆脊。
        const along = (u + 1) / 2, across = v / (1 - along * 0.62);
        if (across <= -1 || across >= 1) return;
        const h = base + (top - base) * (0.25 + 0.75 * along) * Math.sqrt(1 - across * across);
        if (h > height[i]!) height[i] = h;
      });
    }
  }
  // 苔斑：一小片一小片，把草压平。
  const moss = layered(size, 4, 3, 0x9a04), mossFine = noise(size, 61, 0x9a05);
  for (let i = 0; i < n; i += 1) {
    const m = smooth(0.2, 0.3, moss[i]!);
    height[i] = height[i]! + (0.3 + mossFine[i]! * 0.14 - height[i]!) * m * 0.8;
    tone[i] = -m * 0.7;
  }
  // 落叶：平平的一小片，盖在草上。
  const leaves = Math.round(190 * k * k);
  for (let l = 0; l < leaves; l += 1) {
    const level = 0.62 + rand() * 0.2;
    stamp(size, rand() * size, rand() * size, (3.2 + rand() * 2.8) * k, (1.8 + rand() * 1.4) * k, rand() * Math.PI, (i, u, v) => {
      const cover = Math.min(1, (1 - (u * u + v * v)) * 3);
      if (cover <= 0) return;
      height[i] = height[i]! + (level - Math.abs(v) * 0.12 - height[i]!) * cover;
      tone[i] = tone[i]! + (1 - tone[i]!) * cover;
    });
  }
  return { height, tone };
}

/** 土：大小两种不规则的土块、细颗粒，零星几颗半埋的小石子（色调通道里是亮的）。 */
function soil(size: number): Raw {
  const n = size * size;
  const height = layered(size, 3, 5, 0x5011), tone = new Float32Array(n);
  const big = cells(size, 19, 0x5012, 0.9), small = cells(size, 47, 0x5013, 0.8), stones = cells(size, 27, 0x5014, 0.5);
  const grain = noise(size, 170, 0x5015), dust = layered(size, 5, 3, 0x5016);
  for (let i = 0; i < n; i += 1) {
    const bigId = big.cell[i]!, smallId = small.cell[i]!;
    // 不是每一格都鼓起来：一半是土块，一半是平地。
    const clod = big.pick[0][bigId]! > 0.45 ? smooth(0, 0.42, big.edge[i]!) * (0.4 + 0.6 * big.pick[1][bigId]!) : 0;
    const crumb = small.pick[0][smallId]! > 0.5 ? smooth(0, 0.4, small.edge[i]!) * small.pick[1][smallId]! : 0;
    let h = height[i]! * 0.8 + clod * 0.42 + crumb * 0.2 + (grain[i]! - 0.5) * 0.1;
    const id = stones.cell[i]!;
    let pebble = 0;
    if (stones.pick[0][id]! > 0.86) {
      const r = 0.2 + stones.pick[1][id]! * 0.22, d = stones.near[i]! / r;
      if (d < 1) pebble = Math.sqrt(1 - d * d);
    }
    h += pebble * 0.5;
    height[i] = h;
    tone[i] = Math.min(1, pebble * 2.5) + dust[i]! * 0.6;
  }
  return { height, tone };
}

/**
 * 碎石：成片的大石块（有棱面，各自歪向不同的方向，所以受光各不相同），之间散着圆一点的小石子，再往下是土。
 * 石头之间留着空，不是一格挨一格（那样是马赛克）；粗粝靠中小尺寸的棱面，不靠大起伏（否则像揉皱的锡纸）。
 */
function stone(size: number): Raw {
  const n = size * size;
  const height = new Float32Array(n), tone = new Float32Array(n);
  const big = cells(size, 11, 0x7001, 0.55), mid = cells(size, 24, 0x7002, 0.5), small = cells(size, 46, 0x7006, 0.4);
  const where = layered(size, 3, 3, 0x7003), grain = noise(size, 150, 0x7005), bed = layered(size, 6, 4, 0x7007);
  const rockAt = (c: Cells, i: number, keep: number, tilt: number): [number, number] => {
    const id = c.cell[i]!;
    if (c.pick[0][id]! > keep) return [0, 0];
    const top = smooth(0.07, 0.34, c.edge[i]!);
    const lean = (c.dx[i]! * (c.pick[1][id]! - 0.5) + c.dy[i]! * (c.pick[2][id]! - 0.5)) * 2 * tilt;
    return [top * (0.55 + 0.45 * c.pick[2][id]! + lean), top];
  };
  const pebbleAt = (c: Cells, i: number, keep: number): [number, number] => {
    const id = c.cell[i]!;
    if (c.pick[0][id]! > keep) return [0, 0];
    const d = c.near[i]! / (0.24 + c.pick[1][id]! * 0.2);
    return d < 1 ? [Math.sqrt(1 - d * d) * (0.5 + 0.5 * c.pick[2][id]!), 1] : [0, 0];
  };
  for (let i = 0; i < n; i += 1) {
    const present = smooth(-0.08, 0.1, where[i]!);
    const [a, aTop] = rockAt(big, i, 0.78 * present, 0.9), [b, bTop] = rockAt(mid, i, 0.62, 0.8), [c, cTop] = pebbleAt(small, i, 0.6);
    const ground = bed[i]! * 0.16 + (grain[i]! - 0.5) * 0.06;
    let h = ground, top = 0;
    if (c * 0.34 > h) [h, top] = [c * 0.34, cTop * 0.7];
    if (b * 0.62 > h) [h, top] = [b * 0.62, bTop * 0.85];
    if (a > h) [h, top] = [a, aTop];
    height[i] = h;
    tone[i] = top;
  }
  return { height, tone };
}

/** 岩面：大块石板各自略歪一点，面上是麻点和小坑；裂纹只出现在一部分地方（处处都有就成了龟壳），旁边带着细的支纹；灰斑让它一块深一块浅。 */
function rock(size: number): Raw {
  const n = size * size;
  const height = new Float32Array(n), tone = new Float32Array(n);
  const plates = cells(size, 5, 0x4c01, 0.35), veins = cells(size, 12, 0x4c02, 0.45), pits = cells(size, 41, 0x4c03);
  const pitted = layered(size, 14, 5, 0x4c04), crackHere = noise(size, 3, 0x4c05), veinHere = noise(size, 5, 0x4c06), ash = layered(size, 4, 3, 0x4c07);
  for (let i = 0; i < n; i += 1) {
    const id = plates.cell[i]!;
    let h = (plates.dx[i]! * (plates.pick[1][id]! - 0.5) + plates.dy[i]! * (plates.pick[2][id]! - 0.5)) * 0.5 + plates.pick[0][id]! * 0.16 + pitted[i]! * 0.5;
    const pit = pits.cell[i]!;
    if (pits.pick[0][pit]! > 0.8) {
      const d = pits.near[i]! / (0.18 + pits.pick[1][pit]! * 0.2);
      if (d < 1) h -= Math.sqrt(1 - d * d) * 0.4;
    }
    const main = (1 - smooth(0, 0.05, plates.edge[i]!)) * smooth(0.42, 0.56, crackHere[i]!);
    const fine = (1 - smooth(0, 0.07, veins.edge[i]!)) * smooth(0.56, 0.7, veinHere[i]!) * 0.6;
    const crack = Math.max(main, fine);
    height[i] = h - crack * 1.05;
    tone[i] = ash[i]! * 0.55 - crack * 0.9;
  }
  return { height, tone };
}

const PAINTERS: Readonly<Record<GroundLayer, (size: number) => Raw>> = { grass, soil, stone, rock };

/** 一层细节的数值（没压成 8 位以前）：坡度已经除以均方根并削到 ±SLOPE_RANGE，高低和色调是 0～1、平均 0.5。 */
export interface GroundDetailField {
  readonly size: number;
  readonly slopeX: Float32Array;
  readonly slopeZ: Float32Array;
  readonly height: Float32Array;
  readonly tone: Float32Array;
}

/** 把任意范围的一张图规整成“平均 0.5、一个标准差占 SPREAD”的 0～1。削顶以后平均值会偏一点，再挪回来一次。 */
function centered(values: Float32Array): Float32Array {
  const n = values.length;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += values[i]!;
  mean /= n;
  let spread = 0;
  for (let i = 0; i < n; i += 1) spread += (values[i]! - mean) ** 2;
  spread = Math.sqrt(spread / n) || 1;
  const out = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    out[i] = Math.min(1, Math.max(0, 0.5 + ((values[i]! - mean) / spread) * SPREAD));
    sum += out[i]!;
  }
  const drift = 0.5 - sum / n;
  for (let i = 0; i < n; i += 1) out[i] = Math.min(1, Math.max(0, out[i]! + drift));
  return out;
}

/** 生成一层（纯函数）。size 不传 = 正式的边长；测试里传小的。 */
export function groundDetailField(layer: GroundLayer, size: number = GROUND_LOOK.textureSize): GroundDetailField {
  const raw = PAINTERS[layer](size), n = size * size;
  // 先轻轻抹一遍（3×3）：一笔盖一笔留下的一像素台阶不抹掉，坡度图里就是一圈毛刺，远看会闪。
  const soft = new Float32Array(n);
  const wrap = (v: number) => (v + size) % size;
  for (let y = 0; y < size; y += 1) {
    const up = wrap(y - 1) * size, at = y * size, down = wrap(y + 1) * size;
    for (let x = 0; x < size; x += 1) {
      const l = wrap(x - 1), r = wrap(x + 1), h = raw.height;
      soft[at + x] = (h[at + x]! * 4 + (h[at + l]! + h[at + r]! + h[up + x]! + h[down + x]!) * 2 + h[up + l]! + h[up + r]! + h[down + l]! + h[down + r]!) / 16;
    }
  }
  const slopeX = new Float32Array(n), slopeZ = new Float32Array(n);
  let power = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      slopeX[i] = soft[y * size + wrap(x + 1)]! - soft[y * size + wrap(x - 1)]!;
      slopeZ[i] = soft[wrap(y + 1) * size + x]! - soft[wrap(y - 1) * size + x]!;
      power += slopeX[i]! ** 2 + slopeZ[i]! ** 2;
    }
  }
  // 两个方向合起来的均方根是 1：着色器里乘上 GROUND_LOOK.bump 就是“坡度的均方根”。
  const scale = 1 / (Math.sqrt(power / n) || 1);
  for (let i = 0; i < n; i += 1) {
    slopeX[i] = Math.min(SLOPE_RANGE, Math.max(-SLOPE_RANGE, slopeX[i]! * scale));
    slopeZ[i] = Math.min(SLOPE_RANGE, Math.max(-SLOPE_RANGE, slopeZ[i]! * scale));
  }
  return { size, slopeX, slopeZ, height: centered(soft), tone: centered(raw.tone) };
}

/** 生成引擎贴图（线性 RGBA8，引擎在显卡上逐级缩小）。 */
export function buildGroundDetailTexture(layer: GroundLayer, size: number = GROUND_LOOK.textureSize): TextureAsset {
  const field = groundDetailField(layer, size);
  const data = new Uint8Array(size * size * 4);
  const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = byte(field.slopeX[i]! / SLOPE_RANGE / 2 + 0.5);
    data[i * 4 + 1] = byte(field.slopeZ[i]! / SLOPE_RANGE / 2 + 0.5);
    data[i * 4 + 2] = byte(field.height[i]!);
    data[i * 4 + 3] = byte(field.tone[i]!);
  }
  return {
    kind: 'texture',
    shape: { viewDimension: '2d', extent: { width: size, height: size } },
    format: 'rgba8unorm',
    data,
    colorSpace: 'linear',
    mips: { kind: 'generate' },
  };
}

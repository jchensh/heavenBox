/**
 * 枝叶图案（样片，2026-12-28）：代码画的一张 1024 图，四格里用了三格——密叶枝、疏叶枝、秃枝。画法照隔壁 RTS 项目的树木（只读参考，这里是重写的）。
 * 只存两样东西：红通道 = 明暗（0.1 左右是枝条，0.35 以上是叶），绿通道 = 这里有没有东西（覆盖率）。颜色在着色器里给，所以换季换色不用重画。
 * 没有枝叶的地方明暗填中间值：缩小显示时边缘会混进来，填黑的话叶子会有一圈黑边。
 * 纯函数、确定（种子固定）；不依赖任何图片文件，也不进构建。
 */
import type { SamplerAsset, TextureAsset } from '@forgeax/engine/types';

export const SPRAY_ATLAS_SIZE = 1024;
const CELL = SPRAY_ATLAS_SIZE / 2;

/** 采样器：三线性 + 各向异性，不重复（一格一枝，出格就是空的）。 */
export const SPRAY_SAMPLER: SamplerAsset = {
  kind: 'sampler',
  magFilter: 'linear',
  minFilter: 'linear',
  mipmapFilter: 'linear',
  addressModeU: 'clamp-to-edge',
  addressModeV: 'clamp-to-edge',
  maxAnisotropy: 4,
};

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

type Bud = readonly [number, number, number];

/** 画图案，返回 RGBA 字节（R 明暗、G 覆盖率、B 没用、A 255）。 */
export function paintSprays(seed = 977): Uint8Array {
  const size = SPRAY_ATLAS_SIZE;
  const px = new Uint8Array(size * size * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = 120;
    px[i + 3] = 255;
  }
  const rand = rng(seed);
  let ox = 0, oy = 0;
  /** 一笔：从 (x0,y0) 到 (x1,y1) 的梭形或线条，w0 / w1 是两端半宽，belly 是中间鼓出多少（叶片）。坐标 0..1。 */
  const stroke = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, belly: number, tone: number): void => {
    const ax = x0 * CELL, ay = y0 * CELL, dx = (x1 - x0) * CELL, dy = (y1 - y0) * CELL, l2 = dx * dx + dy * dy + 1e-6;
    const pad = (Math.max(w0, w1) + belly) * CELL + 1.5;
    const xa = Math.max(8, Math.floor(Math.min(ax, ax + dx) - pad)), xb = Math.min(CELL - 9, Math.ceil(Math.max(ax, ax + dx) + pad));
    const ya = Math.max(4, Math.floor(Math.min(ay, ay + dy) - pad)), yb = Math.min(CELL - 9, Math.ceil(Math.max(ay, ay + dy) + pad));
    for (let y = ya; y <= yb; y += 1) {
      for (let x = xa; x <= xb; x += 1) {
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2));
        const w = (w0 + (w1 - w0) * t + belly * 4 * t * (1 - t) * (1.25 - 0.5 * t)) * CELL;
        const a = Math.min(1, Math.max(0, w + 0.5 - Math.hypot(x - ax - dx * t, y - ay - dy * t)));
        if (a <= 0) continue;
        const o = ((oy + y) * size + ox + x) * 4;
        px[o] = Math.round(px[o]! + (tone * 255 - px[o]!) * a);
        px[o + 1] = Math.max(px[o + 1]!, Math.round(a * 255));
      }
    }
  };
  /** 弯弯曲曲往外长的枝条，沿途记下可以长叶的位置。 */
  const grow = (x: number, y: number, ang: number, len: number, w: number, depth: number, buds: Bud[]): void => {
    const step = 0.055, n = Math.max(2, Math.round(len / step));
    let side = rand() < 0.5 ? 1 : -1, a = ang;
    for (let i = 0; i < n; i += 1) {
      a += (rand() - 0.5) * 0.42;
      const nx = x + Math.sin(a) * step, ny = y + Math.cos(a) * step, k = 1 - (0.65 * i) / n;
      stroke(x, y, nx, ny, w * k, w * (k - 0.5 / n), 0, 0.1 + rand() * 0.08);
      x = nx;
      y = ny;
      if (depth < 2) buds.push([x, y, a]);
      if (depth > 0 && i > 0 && rand() < 0.85) {
        grow(x, y, a + side * (0.55 + rand() * 0.5), len * (0.62 - (0.3 * i) / n), w * 0.62, depth - 1, buds);
        side = -side;
      }
    }
  };
  const inside = (x: number, y: number): boolean => ((x - 0.5) / 0.46) ** 2 + ((y - 0.54) / 0.45) ** 2 < 1;
  // 第 0、1 格：阔叶枝，一密一疏。叶子按从暗到亮的顺序叠上去，上层的叶受光。
  for (const [cell, keep] of [[0, 0.78], [1, 0.45]] as const) {
    ox = cell * CELL;
    oy = 0;
    const buds: Bud[] = [];
    grow(0.5, 0.0, 0, 0.8, 0.018, 2, buds);
    const leaves: [number, number, number, number][] = [];
    for (const [x, y, a] of buds) {
      for (let k = 0; k < 3; k += 1) {
        const leaf: [number, number, number, number] = [x, y, a + (rand() - 0.5) * 3.0, rand()];
        if (rand() < keep && inside(x, y) && y > 0.14) leaves.push(leaf);
      }
    }
    leaves.sort((p, q) => p[3] - q[3]);
    for (const [x, y, a, t] of leaves) {
      // 叶子比原版大一圈：我们的镜头更近，树也更少，太碎的叶子拉远了只剩噪点。
      const l = 0.05 + rand() * 0.045;
      stroke(x, y, x + Math.sin(a) * l, y + Math.cos(a) * l, 0.002, 0.001, l * (0.2 + rand() * 0.1), 0.38 + 0.6 * t);
    }
  }
  // 第 3 格：秃枝。画得粗一点，否则拉远后整根消失。
  ox = CELL;
  oy = CELL;
  grow(0.5, 0.0, 0.05, 0.9, 0.022, 2, []);
  return px;
}

/** 生成引擎贴图（RGBA8 线性，引擎在显卡上生成缩小版）。 */
export function buildSprayTexture(): TextureAsset {
  return {
    kind: 'texture',
    shape: { viewDimension: '2d', extent: { width: SPRAY_ATLAS_SIZE, height: SPRAY_ATLAS_SIZE } },
    format: 'rgba8unorm',
    data: paintSprays(),
    colorSpace: 'linear',
    mips: { kind: 'generate' },
  };
}

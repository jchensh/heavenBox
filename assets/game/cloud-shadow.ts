/**
 * 云影：一大片缓慢飘过地面的软边暗斑，让整张地图不再是“一个亮度的草地”。
 *
 * 做法：一个罩住整张地图的投影贴花（引擎的 ProjectedDecal），贴图的透明度是一张低频的“云量”噪声；
 * 有云的地方把地面、摆设、角色的底色一起往冷暗色压一档（所以云影下的人也跟着暗，不会像贴在地上的假影子）。
 * 贴花只改不透明受光表面的底色：发光的品质光、特效、风暴墙不受影响，在云影里反而更显眼。
 * 飘动 = 整个贴花沿一个很大的圆慢慢平移（约 1 米 / 秒，13 分钟一圈，一局里看不出是在绕圈）。
 *
 * 浓度集中在 CLOUD_LOOK 里，对着截图调；0 就是完全关掉（引擎不会为它多画一遍）。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { Materials, ProjectedDecal } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { SamplerAsset, TextureAsset } from '@forgeax/engine/types';
import { MAP_RADIUS } from '../sim/config.ts';

export const CLOUD_LOOK = {
  /** 云影最浓处把底色压掉几成（0.34 = 剩 66%）。 */
  opacity: 0.38,
  /**
   * 云影的颜色（线性）：接近黑、只带一点蓝。贴花是把底色“往这个颜色混”，而地面的底色本身就很暗（线性 0.03～0.12），
   * 这个颜色只要比地面亮，云影就会变成一层发灰的雾（第一次截图就是这样），所以必须比最暗的地面还暗。
   */
  color: [0.004, 0.007, 0.016],
  /** 天上有云的比例（0～1）：0.42 ≈ 四成地面在云影里。 */
  coverage: 0.42,
  /** 云边的软硬（越大越软）。 */
  softness: 0.2,
  /** 绕圈的半径（米）和角速度（弧度 / 秒）：线速度 = 两者相乘，约 1.1 米 / 秒。 */
  driftRadius: 140,
  driftSpeed: 0.008,
} as const;

/** 贴图边长（像素）。一张贴图盖住整个贴花，约 1.8 米一个像素：云边本来就要很软，不需要更细。 */
export const CLOUD_TEXTURE_SIZE = 512;
/** 贴花的边长（米）：地图直径 + 两倍绕圈半径 + 一点余量，飘到哪儿都盖得住整张地图。 */
export const CLOUD_EXTENT = (MAP_RADIUS + CLOUD_LOOK.driftRadius) * 2 + 40;
/** 贴花盒子的高度（米）：从崖下到树顶以上都包住。 */
const CLOUD_BOX_HEIGHT = 400;

const CLOUD_SAMPLER: SamplerAsset = {
  kind: 'sampler',
  magFilter: 'linear',
  minFilter: 'linear',
  mipmapFilter: 'linear',
  addressModeU: 'clamp-to-edge',
  addressModeV: 'clamp-to-edge',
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

/** 一层平滑的值噪声：cells 个格子铺满一张图。 */
function valueNoise(size: number, cells: number, seed: number): Float32Array {
  const rand = rng(seed);
  const stride = cells + 1;
  const grid = new Float32Array(stride * stride);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const fy = (y / size) * cells, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < size; x += 1) {
      const fx = (x / size) * cells, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
      const a = grid[iy * stride + ix]!, b = grid[iy * stride + ix + 1]!;
      const c = grid[(iy + 1) * stride + ix]!, d = grid[(iy + 1) * stride + ix + 1]!;
      out[y * size + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
  }
  return out;
}

/**
 * 云量图（每像素一个 0～1 的数，1 = 云影最浓）。纯函数、确定，给测试和 buildCloudTexture 共用。
 * 三层噪声叠出“大团 + 碎边”，再按 coverage 切一刀、用 softness 把边抹软；最外一圈渐隐到 0，贴花的边缘不会露出一条直线。
 */
export function cloudField(size = CLOUD_TEXTURE_SIZE, seed = 0xc10d, coverage: number = CLOUD_LOOK.coverage, softness: number = CLOUD_LOOK.softness): Float32Array {
  // 一张图盖约 900 米：11 格 ≈ 80 米一团的大云，25 格 ≈ 35 米的中等起伏，60 格 ≈ 15 米的碎边。
  const big = valueNoise(size, 11, seed + 1), mid = valueNoise(size, 25, seed + 2), fine = valueNoise(size, 60, seed + 3);
  const out = new Float32Array(size * size);
  const cut = 1 - coverage;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      // 值噪声的平均是 0.5、分布偏窄；先拉开到大致 0～1 再切。
      const v = Math.min(1, Math.max(0, ((big[i]! * 0.6 + mid[i]! * 0.28 + fine[i]! * 0.12) - 0.5) * 2.4 + 0.5));
      const t = Math.min(1, Math.max(0, (v - cut + softness / 2) / softness));
      const edge = Math.min(x, y, size - 1 - x, size - 1 - y) / (size * 0.04);
      out[i] = t * t * (3 - 2 * t) * Math.min(1, edge);
    }
  }
  return out;
}

/** 引擎贴图：颜色全白（真正的颜色在材质的底色里），透明度 = 云量。 */
export function buildCloudTexture(): TextureAsset {
  const size = CLOUD_TEXTURE_SIZE;
  const field = cloudField(size);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = 255;
    data[i * 4 + 1] = 255;
    data[i * 4 + 2] = 255;
    data[i * 4 + 3] = Math.round(field[i]! * 255);
  }
  return {
    kind: 'texture',
    shape: { viewDimension: '2d', extent: { width: size, height: size } },
    format: 'rgba8unorm-srgb',
    data,
    colorSpace: 'srgb',
    mips: { kind: 'generate' },
  };
}

/** 第 elapsed 秒时贴花中心在世界里的水平位置。 */
export function cloudOffset(elapsed: number): { x: number; z: number } {
  const a = elapsed * CLOUD_LOOK.driftSpeed;
  return { x: Math.cos(a) * CLOUD_LOOK.driftRadius, z: Math.sin(a) * CLOUD_LOOK.driftRadius };
}

export interface CloudShadow {
  /** 每帧调用：让云影往前飘一点。 */
  update(elapsed: number): void;
  dispose(): void;
}

export function createCloudShadow(world: World, assets: AssetRegistry): CloudShadow {
  const texture = assets.createOwned(buildCloudTexture()).unwrap();
  const sampler = assets.create(CLOUD_SAMPLER).unwrap();
  const material = assets
    .create(Materials.decal({ baseColor: [CLOUD_LOOK.color[0], CLOUD_LOOK.color[1], CLOUD_LOOK.color[2], 1], baseColorTexture: { texture, sampler } }))
    .unwrap();
  // 贴花的单位盒子 +Z 要朝着被投影的表面的法线（地面朝上）：绕 X 轴转 -90°，盒子的 Z 就立起来成了世界的 Y。
  const quat: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const scale: [number, number, number] = [CLOUD_EXTENT, CLOUD_EXTENT, CLOUD_BOX_HEIGHT];
  const start = cloudOffset(0);
  const entity: EntityHandle = world
    .spawn(
      { component: Transform, data: { pos: [start.x, 0, start.z], quat, scale } },
      // 只改底色；法线门槛放到 -1：树干、墙面、角色的侧面也一起变暗（默认只压朝上的面）。
      { component: ProjectedDecal, data: { material, opacity: CLOUD_LOOK.opacity, normalThreshold: -1, colorOpacity: 1, normalOpacity: 0, roughnessOpacity: 0 } },
    )
    .unwrap();
  return {
    update(elapsed) {
      const at = cloudOffset(elapsed);
      world.set(entity, Transform, { pos: [at.x, 0, at.z], quat, scale }).unwrap();
    },
    dispose() {
      world.despawn(entity).unwrap();
      assets.release(material).unwrap();
      assets.release(sampler).unwrap();
      assets.release(texture).unwrap();
    },
  };
}

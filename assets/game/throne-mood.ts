/**
 * 王座山顶的光影（2026-12-24 的样片）：让“龙和王座在的地方”一眼就和别处不一样。五样东西，各自能单独开关（?light=…，见 light-lab-message.ts）：
 *  - mist   贴着地面打转的热雾：引擎的体积雾，太阳照得进去、断拱和王座挡得住，所以看得见一道道光和影；
 *  - beam   从天上斜打在王座上的一束光：一盏会投影的聚光灯 + 光束里的浮尘（第二团体积雾）；
 *  - embers 从裂纹里飘起来的火星：一张点网格，1 个实体，位置是时间的函数（不存状态），每帧重写一遍；
 *  - cracks 裂纹两边被烤红的光晕（贴地、叠加发光），1 个实体，和更亮的火光；
 *  - mood   走进山顶时太阳变成偏红的残阳、天光压暗、轮廓光变冷变亮——在 environment.ts 里，这里只给出“离得多近”。
 * 体积雾第一次出现时引擎要现编一套着色器，那半秒整个画面定住：所以开头 VOLUME_SAMPLE_SECONDS 秒先在镜头旁边放一团淡到看不见的（和 model-monster-layer.ts 的预热是一回事）。
 * 材质一个都不新建（借公共的 glowAdd）；带网格的实体 +2。体积雾和聚光灯只在镜头靠近山顶时才存在，别处不花钱。
 * 只是画面，不碰规则。数值集中在 THRONE_LOOK，对着截图调。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { createMeshBuilder } from '@forgeax/engine/geometry';
import {
  MeshFilter, MeshRenderer, Points, PointShapeValue, PointSizeUnitsValue, ShadowParticipation, SpotLight, Visibility, VisibilityStateValue, VolumetricFog, VolumetricFogSamplingValue,
} from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle, TextureAsset } from '@forgeax/engine/types';
import { LIGHT_PARTS, type LightPart } from '../shared/light-lab-message.ts';
import { courtCracks, jagged } from './landmark.ts';
import { ARENA, THRONE_RADIUS } from './landmark-layout.ts';
import type { MaterialHandle } from './materials.ts';
import { MeshKit } from './mesh-kit.ts';
import { hash2, type HeightField } from './terrain-mesh.ts';

export const THRONE_LOOK = {
  /** 离王庭中心多近算“完全在山顶”、多远算“完全不在”（米）：中间平滑过渡。 */
  near: 52,
  far: 96,
  /** 雾和光束在镜头离中心多近时才放出来（米）。镜头最远 48 米时画面最上沿的地面离焦点约 50 米。 */
  active: 118,
  /** 光束只在镜头盯着的地方比这条线更靠北时才放（世界 Z，米；再往南，王座和光束都在画面上沿以外）：省得白算。收的线往南退两米，免得在线上来回走时反复开关。 */
  beamFrontZ: 5,
  /** 热雾：罩多大（半径，米）、多高（米）；越往上越稀，每升高这么多米只剩三分之一；浓度；颜色；往回散射（光从镜头身后来，负数才亮）。 */
  mistRadius: 62,
  mistHeight: 11,
  mistFalloff: 3.4,
  mistExtinction: 0.0036,
  mistAlbedo: [1, 0.68, 0.46],
  mistEmission: [0.004, 0.0009, 0.0001],
  mistAnisotropy: -0.35,
  /** 光束：从哪照过来（相对王座，米）、强度（坎德拉）、颜色、内外锥角（半角，度）、里面浮尘的浓度。 */
  beamFrom: [15, 40, 15],
  beamIntensity: 10500,
  beamColor: [1, 0.84, 0.56],
  beamInner: 5,
  beamOuter: 8,
  beamExtinction: 0.012,
  /** 火星：多少颗、个头（米）、颜色从新到旧。 */
  sparks: 900,
  sparkSize: 0.12,
  sparkHot: [3.6, 0.82, 0.08],
  sparkCold: [1.5, 0.16, 0.015],
  /** 裂纹：两边烤红的光晕（半宽，米；最亮处叠加上去的颜色，线性）、缝里烧得发亮的那一线。 */
  haloWidth: 0.7,
  haloColor: [0.6, 0.075, 0.006],
  coreWidth: 0.085,
  coreColor: [4.4, 0.92, 0.09],
} as const;

/** 开头多少秒里放着那团看不见的雾：要盖过加载和选职业的那一段（引擎编着色器的时候不画，游戏的时间照走）。 */
export const VOLUME_SAMPLE_SECONDS = 20;
/** 这团雾多大（半宽，米）、多淡（真雾的几千分之一，画面上一个色阶都不到）。 */
const VOLUME_SAMPLE_SIZE = 6;
const VOLUME_SAMPLE_EXTINCTION = 1e-6;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const fract = (x: number): number => x - Math.floor(x);

/** 镜头盯着的地方离王庭中心 distance 米时，山顶的光影占几成（0～1，纯函数）。 */
export function throneAmount(distance: number): number {
  return 1 - smooth(THRONE_LOOK.near, THRONE_LOOK.far, distance);
}

/** 平滑的三维噪声（0～1）：hash2 拼的格点值，三线性插值。 */
function noise3(x: number, y: number, z: number, salt: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const s = (t: number): number => t * t * (3 - 2 * t);
  const fx = s(x - ix), fy = s(y - iy), fz = s(z - iz);
  const at = (i: number, j: number, k: number): number => hash2(ix + i + (iy + j) * 57 + salt, iz + k + (iy + j) * 131);
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
  return mix(
    mix(mix(at(0, 0, 0), at(1, 0, 0), fx), mix(at(0, 1, 0), at(1, 1, 0), fx), fy),
    mix(mix(at(0, 0, 1), at(1, 0, 1), fx), mix(at(0, 1, 1), at(1, 1, 1), fx), fy),
    fz,
  );
}

export interface DensityField {
  readonly size: readonly [number, number, number];
  readonly data: Uint8Array;
}

/** 按格子中心取样填一张三维浓度表（0～255）。 */
function fill(size: readonly [number, number, number], at: (u: number, v: number, w: number) => number): DensityField {
  const [nx, ny, nz] = size, data = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k += 1) for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
    // 最外面一层一律是 0：盒子的边在画面上看不出来。
    const edge = i === 0 || k === 0 || j === ny - 1 || i === nx - 1 || k === nz - 1;
    data[i + nx * (j + ny * k)] = edge ? 0 : Math.round(255 * Math.min(1, Math.max(0, at((i + 0.5) / nx, (j + 0.5) / ny, (k + 0.5) / nz))));
  }
  return { size, data };
}

/** 热雾的浓度表：贴地最浓、往上变稀；王庭正中淡（别把龙糊住），断拱那一圈最浓，到边上收没；叠两层大小不同的团块。 */
export function mistField(): DensityField {
  const { mistRadius: R, mistHeight: H, mistFalloff } = THRONE_LOOK;
  return fill([64, 14, 64], (u, v, w) => {
    const x = (u * 2 - 1) * R, z = (w * 2 - 1) * R, y = v * H, r = Math.hypot(x, z);
    const ring = 0.3 + 0.7 * smooth(12, ARENA + 2, r);
    const rim = 1 - smooth(R * 0.72, R * 0.97, r);
    const puffs = 0.65 * noise3(x / 11, y / 5, z / 11, 5) + 0.35 * noise3(x / 4.5, y / 3, z / 4.5, 77);
    return ring * rim * Math.exp((-y * Math.log(3)) / mistFalloff) * smooth(0.28, 0.72, puffs);
  });
}

/** 光束里浮尘的浓度表：盒子里沿着光的方向的一根圆锥，轴上最浓、到边上收没。box = 盒子的两个角（相对王座脚下）。 */
export function beamField(box: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] }): DensityField {
  const [ax, ay, az] = THRONE_LOOK.beamFrom, long = Math.hypot(ax, ay, az), spread = Math.tan((THRONE_LOOK.beamOuter * Math.PI) / 180);
  return fill([40, 40, 40], (u, v, w) => {
    const p = [box.min[0] + (box.max[0] - box.min[0]) * u, box.min[1] + (box.max[1] - box.min[1]) * v, box.min[2] + (box.max[2] - box.min[2]) * w] as const;
    const along = (p[0] * ax + p[1] * ay + p[2] * az) / long;
    const off = Math.sqrt(Math.max(0, p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - along ** 2));
    const radius = Math.max(0.5, (long - along) * spread);
    // 沿着光的方向拉长的浓淡：离轴的方向 ÷ 这一段光锥的粗细，沿光不变，所以看着是一缕一缕的光，不是一团雾。
    const qx = (p[0] - (ax / long) * along) / radius, qz = (p[2] - (az / long) * along) / radius;
    const rays = 0.12 + 0.88 * smooth(0.38, 0.72, noise3(qx * 2.6 + 9, 0.5, qz * 2.6 + 4, 31));
    return (1 - smooth(radius * 0.55, radius, off)) * rays * (1 - smooth(long * 0.4, long * 0.8, along) * 0.75) * (1 - smooth(long * 0.7, long * 0.86, along));
  });
}

const texture3d = (field: DensityField): TextureAsset => ({
  kind: 'texture',
  shape: { viewDimension: '3d', extent: { width: field.size[0], height: field.size[1], depth: field.size[2] } },
  format: 'r8unorm',
  data: field.data,
  colorSpace: 'linear',
  mips: { kind: 'none' },
});

/** 裂纹的横截面：离中线几成宽、有多亮（中间亮、两边收到全黑；叠加发光，黑 = 什么也不加）。 */
const HALO_CUT: readonly (readonly [number, number])[] = [[-1, 0], [-0.55, 0.12], [-0.22, 0.5], [0, 1], [0.22, 0.5], [0.55, 0.12], [1, 0]];
const CORE_CUT: readonly (readonly [number, number])[] = [[-1, 0], [0, 1], [1, 0]];

/** 裂纹两边烤红的光晕和缝里烧亮的一线：顺着 landmark.ts 画的那几道裂纹（同样的抖动）各铺一条带子。 */
export function buildCrackHalo(field: HeightField): MeshKit {
  const kit = new MeshKit();
  courtCracks().forEach(({ points: raw, near, heat }, c) => {
    // 和 emberCrack 里同样的参数，才会正好压在那道缝上。
    const points = jagged(raw, c, 4, ((near ? 0.2 : 0.15) + hash2(c, 5) * 0.14) * 1.6), n = points.length;
    const strip = (cut: readonly (readonly [number, number])[], width: number, color: readonly [number, number, number], lift: number, glow: (i: number) => number): void => {
      const first = kit.vertexCount, row = cut.length;
      points.forEach(([x, z], i) => {
        const [px, pz] = points[Math.max(0, i - 1)]!, [qx, qz] = points[Math.min(n - 1, i + 1)]!, len = Math.hypot(qx - px, qz - pz) || 1;
        const taper = Math.sin(((i + 0.3) / (n - 0.4)) * Math.PI) ** 0.7, h = width * (0.45 + 0.55 * taper), k = glow(i) * taper;
        for (const [side, bright] of cut) {
          const vx = x - ((qz - pz) / len) * h * side, vz = z + ((qx - px) / len) * h * side, b = k * bright;
          kit.vert([vx, field.sample(vx, vz) + lift, vz], [0, 1, 0], [color[0] * b, color[1] * b, color[2] * b]);
        }
      });
      for (let i = 0; i + 1 < n; i += 1) for (let s = 0; s + 1 < row; s += 1) {
        const a = first + i * row + s, b = a + row;
        kit.indices.push(a, b, b + 1, a, b + 1, a + 1);
      }
    };
    // 一段热一段冷：烧得最旺的几段才发亮，其余只剩暗红——像地底下的岩浆，不是一道闪电。
    const hot = (i: number): number => {
      const at = i / 4.5, k = Math.floor(at), t = at - k, a = hash2(c * 7 + k, 19), b = hash2(c * 7 + k + 1, 19);
      return smooth(0.3, 0.9, a + (b - a) * t * t * (3 - 2 * t));
    };
    strip(HALO_CUT, THRONE_LOOK.haloWidth, THRONE_LOOK.haloColor, 0.11, (i) => heat * (0.3 + 0.9 * hot(i)));
    // 发亮的那一线忽粗忽细、忽明忽暗：不是一根霓虹灯管。
    strip(CORE_CUT, THRONE_LOOK.coreWidth, THRONE_LOOK.coreColor, 0.19, (i) => heat * hot(i) * (0.45 + 0.85 * hash2(c * 11 + i, 23)));
  });
  return kit;
}

/** 火星：第 i 颗在 t 秒时在哪、多亮、多大（写进 out 的第 i 格）。每颗循环：从某道裂纹里冒出来 → 打着旋往上飘 → 变红变暗熄掉。 */
export class SparkField {
  readonly position: Float32Array;
  readonly color: Float32Array;
  readonly size: Float32Array;
  private readonly seeds: { x: number; z: number; y: number; life: number; phase: number; rise: number; turn: number; size: number }[] = [];

  constructor(readonly count: number, field: HeightField) {
    this.position = new Float32Array(count * 3);
    this.color = new Float32Array(count * 4);
    this.size = new Float32Array(count * 2);
    const cracks = courtCracks();
    for (let i = 0; i < count; i += 1) {
      const crack = cracks[Math.floor(hash2(i, 3) ** 1.3 * cracks.length)]!;
      const at = hash2(i, 13) * (crack.points.length - 1), k = Math.min(crack.points.length - 2, Math.floor(at)), t = at - k;
      const [x0, z0] = crack.points[k]!, [x1, z1] = crack.points[k + 1]!;
      const x = x0 + (x1 - x0) * t + (hash2(i, 29) - 0.5) * 0.8, z = z0 + (z1 - z0) * t + (hash2(i, 31) - 0.5) * 0.8;
      this.seeds.push({ x, z, y: field.sample(x, z), life: 3 + hash2(i, 41) * 4.5, phase: hash2(i, 43), rise: 0.9 + hash2(i, 47) * 1.5, turn: hash2(i, 53) * Math.PI * 2, size: 0.45 + hash2(i, 59) ** 3 * 1.5 });
    }
    this.update(0);
  }

  update(time: number): void {
    const { position, color, size } = this, [h0, h1, h2] = THRONE_LOOK.sparkHot, [c0, c1, c2] = THRONE_LOOK.sparkCold;
    for (let i = 0; i < this.count; i += 1) {
      const s = this.seeds[i]!, age = fract(time / s.life + s.phase), t = age * s.life;
      const swirl = 0.25 + 0.5 * age, a = s.turn + t * (1.1 + s.phase);
      position[i * 3] = s.x + Math.sin(a) * swirl - t * 0.28;
      position[i * 3 + 1] = s.y + 0.32 + s.rise * t * (0.6 + 0.4 * age);
      position[i * 3 + 2] = s.z + Math.cos(a * 0.9) * swirl + t * 0.22;
      // 一冒头就亮，飘一半开始暗；再带一点忽明忽暗。
      const glow = Math.min(1, age / 0.06) * (1 - age) ** 1.4 * (0.7 + 0.3 * Math.sin(time * 9 + s.turn * 7));
      color[i * 4] = (h0 + (c0 - h0) * age) * glow;
      color[i * 4 + 1] = (h1 + (c1 - h1) * age) * glow;
      color[i * 4 + 2] = (h2 + (c2 - h2) * age) * glow;
      color[i * 4 + 3] = 1;
      size[i * 2] = s.size * (1 - 0.45 * age);
    }
  }
}

const ALL: ReadonlySet<LightPart> = new Set<LightPart>(LIGHT_PARTS);

export class ThroneMood {
  /** 带网格的实体：火星和裂纹光晕。 */
  readonly meshEntityCount = 2;
  private readonly sparks: SparkField;
  private readonly sparkMesh: AssetHandle<'mesh'>;
  private readonly sparkEntity: EntityHandle;
  private readonly haloEntity: EntityHandle;
  private readonly mistTexture: AssetHandle<'texture'>;
  private readonly beamTexture: AssetHandle<'texture'>;
  private readonly beamBox: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  private readonly y0: number;
  private parts: ReadonlySet<LightPart> = ALL;
  /** 只在山顶附近才有的那几个实体；null = 现在没放出来。 */
  private mist: EntityHandle | null = null;
  private beam: { readonly light: EntityHandle; readonly dust: EntityHandle } | null = null;
  private shown = { embers: true, cracks: true };
  /** 开头那团看不见的雾（见 VOLUME_SAMPLE_SECONDS），和它从什么时候开始放的。 */
  private sample: EntityHandle | null = null;
  private sampleFrom = Number.NaN;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, material: MaterialHandle, field: HeightField, private readonly sun: EntityHandle) {
    this.y0 = field.sample(0, 0);
    this.sparks = new SparkField(THRONE_LOOK.sparks, field);
    this.sparkMesh = assets.createOwned(
      createMeshBuilder({
        attributes: { position: this.sparks.position, uv1: this.sparks.size, color: this.sparks.color },
        submeshes: [{ indexOffset: 0, indexCount: 0, vertexCount: this.sparks.count, topology: 'point-list', materialSlot: 0 }],
      }).build().unwrap(),
    ).unwrap();
    this.sparkEntity = this.spawnGlow(this.sparkMesh, material, true);
    const halo = assets.createOwned(buildCrackHalo(field).toMeshAsset()).unwrap();
    this.haloEntity = this.spawnGlow(halo, material, false);
    assets.release(halo).unwrap();
    this.mistTexture = assets.createOwned(texture3d(mistField())).unwrap();
    // 光束的盒子：从王座脚下一直包到灯附近（相对王座脚下的坐标）。
    const [fx, fy, fz] = THRONE_LOOK.beamFrom;
    this.beamBox = { min: [-8, -1.5, -8], max: [fx + 1, fy * 0.86, fz + 4] };
    this.beamTexture = assets.createOwned(texture3d(beamField(this.beamBox))).unwrap();
  }

  private spawnGlow(mesh: AssetHandle<'mesh'>, material: MaterialHandle, points: boolean): EntityHandle {
    const shared = [
      { component: Transform, data: { pos: [0, 0, 0] } },
      { component: MeshFilter, data: { assetHandle: mesh } },
      { component: MeshRenderer, data: { materials: [material] } },
      { component: Visibility, data: { state: VisibilityStateValue.inherited } },
      { component: ShadowParticipation, data: { cast: false, receive: false } },
    ] as const;
    const e = points
      ? this.world.spawn(...shared, { component: Points, data: { size: THRONE_LOOK.sparkSize, sizeUnits: PointSizeUnitsValue.world, shape: PointShapeValue.soft, minPixelSize: 1.5 } })
      : this.world.spawn(...shared);
    return e.unwrap();
  }

  /** 开哪几样（调试比较用）；默认全开。 */
  setParts(parts: readonly LightPart[] | null): void {
    this.parts = parts === null ? ALL : new Set(parts);
    // 正放着的雾和光束收掉，下一帧按新的开关重新放。
    this.clearMedia();
  }

  has(part: LightPart): boolean {
    return this.parts.has(part);
  }

  private show(part: 'embers' | 'cracks', e: EntityHandle, on: boolean): void {
    if (this.shown[part] === on) return;
    this.shown[part] = on;
    this.world.set(e, Visibility, { state: on ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  /** 每帧调用。(focusX, focusZ) = 镜头盯着的位置。 */
  update(elapsed: number, focusX: number, focusZ: number): void {
    const { world, y0 } = this, near = Math.hypot(focusX, focusZ) < THRONE_LOOK.active;
    this.show('embers', this.sparkEntity, near && this.has('embers'));
    this.show('cracks', this.haloEntity, near && this.has('cracks'));
    if (this.shown.embers) {
      this.sparks.update(elapsed);
      this.assets.writeRange(this.sparkMesh, [
        { attribute: 'position', first: 0, values: this.sparks.position },
        { attribute: 'uv1', first: 0, values: this.sparks.size },
        { attribute: 'color', first: 0, values: this.sparks.color },
      ]).unwrap();
    }
    const wantMist = near && this.has('mist');
    if (Number.isNaN(this.sampleFrom)) this.sampleFrom = elapsed;
    this.showSample(!wantMist && this.has('mist') && elapsed - this.sampleFrom < VOLUME_SAMPLE_SECONDS, focusX, focusZ);
    if (wantMist && this.mist === null) {
      const R = THRONE_LOOK.mistRadius;
      this.mist = world.spawn({
        component: VolumetricFog,
        data: {
          light: this.sun, density: this.mistTexture, sampling: VolumetricFogSamplingValue.density,
          boundsMin: [-R, y0 - 0.6, -R], boundsMax: [R, y0 - 0.6 + THRONE_LOOK.mistHeight, R],
          extinction: [THRONE_LOOK.mistExtinction, THRONE_LOOK.mistExtinction, THRONE_LOOK.mistExtinction],
          albedo: [...THRONE_LOOK.mistAlbedo], emission: [...THRONE_LOOK.mistEmission], anisotropy: THRONE_LOOK.mistAnisotropy, maxDistance: 120,
        },
      }).unwrap();
    } else if (!wantMist && this.mist !== null) {
      world.despawn(this.mist).unwrap();
      this.mist = null;
    }
    if (this.mist !== null) {
      // 整团雾慢慢来回漂（浓度表不变，挪的是盒子），看着像在流动。
      const R = THRONE_LOOK.mistRadius, dx = Math.sin(elapsed * 0.11) * 3.2, dz = Math.cos(elapsed * 0.083) * 3.2;
      world.set(this.mist, VolumetricFog, { boundsMin: [dx - R, y0 - 0.6, dz - R], boundsMax: [dx + R, y0 - 0.6 + THRONE_LOOK.mistHeight, dz + R] }).unwrap();
    }
    const wantBeam = near && this.has('beam') && focusZ > THRONE_LOOK.beamFrontZ - (this.beam === null ? 0 : 2);
    if (wantBeam && this.beam === null) this.beam = this.spawnBeam();
    else if (!wantBeam && this.beam !== null) {
      world.despawn(this.beam.dust).unwrap();
      world.despawn(this.beam.light).unwrap();
      this.beam = null;
    }
  }

  private showSample(on: boolean, x: number, z: number): void {
    const { world, y0 } = this, s = VOLUME_SAMPLE_SIZE;
    if (!on) {
      if (this.sample !== null) world.despawn(this.sample).unwrap();
      this.sample = null;
      return;
    }
    const box = { boundsMin: [x - s, y0 - 30, z - s] as [number, number, number], boundsMax: [x + s, y0 + 10, z + s] as [number, number, number] };
    if (this.sample !== null) {
      world.set(this.sample, VolumetricFog, box).unwrap();
      return;
    }
    const thin = VOLUME_SAMPLE_EXTINCTION;
    this.sample = world.spawn({
      component: VolumetricFog,
      data: { light: this.sun, density: this.mistTexture, sampling: VolumetricFogSamplingValue.density, ...box, extinction: [thin, thin, thin], albedo: [...THRONE_LOOK.mistAlbedo], emission: [0, 0, 0], anisotropy: THRONE_LOOK.mistAnisotropy, maxDistance: 120 },
    }).unwrap();
  }

  private spawnBeam(): { light: EntityHandle; dust: EntityHandle } {
    const { world, y0 } = this, [fx, fy, fz] = THRONE_LOOK.beamFrom, long = Math.hypot(fx, fy, fz), aim = 3;
    const light = world.spawn(
      { component: Transform, data: { pos: [fx, y0 + aim + fy, THRONE_RADIUS + fz] } },
      {
        component: SpotLight,
        data: {
          direction: [-fx / long, -fy / long, -fz / long], color: [...THRONE_LOOK.beamColor], intensity: THRONE_LOOK.beamIntensity, range: long + 24,
          innerConeDeg: THRONE_LOOK.beamInner, outerConeDeg: THRONE_LOOK.beamOuter, castShadow: true, mapSize: 1024,
        },
      },
    ).unwrap();
    const { min, max } = this.beamBox;
    const dust = world.spawn({
      component: VolumetricFog,
      data: {
        light, density: this.beamTexture, sampling: VolumetricFogSamplingValue.density,
        boundsMin: [min[0], y0 + aim + min[1], THRONE_RADIUS + min[2]], boundsMax: [max[0], y0 + aim + max[1], THRONE_RADIUS + max[2]],
        extinction: [THRONE_LOOK.beamExtinction, THRONE_LOOK.beamExtinction, THRONE_LOOK.beamExtinction], albedo: [1, 0.95, 0.85], emission: [0, 0, 0], anisotropy: 0, maxDistance: 120,
      },
    }).unwrap();
    return { light, dust };
  }

  private clearMedia(): void {
    const { world } = this;
    if (this.beam !== null) {
      world.despawn(this.beam.dust).unwrap();
      world.despawn(this.beam.light).unwrap();
    }
    if (this.mist !== null) world.despawn(this.mist).unwrap();
    if (this.sample !== null) world.despawn(this.sample).unwrap();
    this.sample = null;
    this.beam = null;
    this.mist = null;
  }

  dispose(): void {
    const { world, assets } = this;
    this.clearMedia();
    world.despawn(this.haloEntity).unwrap();
    world.despawn(this.sparkEntity).unwrap();
    assets.release(this.sparkMesh).unwrap();
    assets.release(this.beamTexture).unwrap();
    assets.release(this.mistTexture).unwrap();
  }
}

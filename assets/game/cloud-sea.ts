/**
 * 世界断崖下的雾海：地图外面一圈冷灰白的雾团（每局都一样，只建一次）。
 * 走到地图边上时，镜头里能看到崖壁往下掉、下面是一层缓慢流动的雾，而不是一片空的背景色。
 * 雾团是受光的扁椭球（scenery 材质 × 顶点色，不发光），压得很扁、互相叠着，像一层雾而不是一朵朵云；
 * 不投影子也不接影子；整圈极慢地转。再远的地方交给 environment.ts 的距离雾压淡。
 * 分成 4 个实体（东南西北各一段），离得远的那几段会被引擎的视锥剔除掉。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { MAP_RADIUS } from '../sim/config.ts';
import type { MaterialHandle } from './materials.ts';
import { hex, MeshKit, mix, shade } from './mesh-kit.ts';
import { CLIFF } from './palette.ts';
import { hash2 } from './terrain-mesh.ts';

export const CLOUD_SECTORS = 4;
/** 两排云：[离中心多远, 云顶大概在地面以下多少米, 云团的大小]。里面一排贴着崖壁，外面一排更低、更大。 */
const ROWS = [[MAP_RADIUS + 24, 20, 1], [MAP_RADIUS + 48, 36, 1.35]] as const;
/** 一排里相邻两团云的间距（米）。 */
const SPACING = 18;
/** 整圈云转动的角速度（弧度 / 秒）：在云那里约每秒半米。 */
const DRIFT = 0.0015;

// 雾顶压到七成：斜阳下是一层偏冷的灰白，不抢画面。
const CLOUD_TOP = shade(hex(CLIFF.cloud), 0.7);
const CLOUD_BOTTOM = mix(shade(hex(CLIFF.cloud), 0.6), hex(CLIFF.deep), 0.45);

/** 雾海的网格，按扇区分好（下标 = 第几个扇区）。 */
export function buildCloudKits(): MeshKit[] {
  const kits: MeshKit[] = Array.from({ length: CLOUD_SECTORS }, () => new MeshKit());
  ROWS.forEach(([radius, depth, size], row) => {
    const count = Math.round((Math.PI * 2 * radius) / SPACING);
    for (let i = 0; i < count; i += 1) {
      const k = hash2(i * 5 + row * 131, row * 17 + 3);
      const a = ((i + (row % 2) * 0.5 + (k - 0.5) * 0.4) / count) * Math.PI * 2;
      const r = radius + (hash2(i, row + 40) - 0.5) * 10;
      const cx = Math.sin(a) * r, cz = Math.cos(a) * r;
      const big = (6.5 + k * 3.5) * size;
      const top = -depth - hash2(i + 9, row) * 6;
      const kit = kits[Math.min(CLOUD_SECTORS - 1, Math.floor((i / count) * CLOUD_SECTORS))]!;
      // 一团雾 = 一个大的扁椭球 + 左右两个小的（沿着圆周排开），互相叠着连成一层。
      kit.ball(cx, top - big * 0.3, cz, big * 1.25, big * 0.3, big * 1.25, CLOUD_BOTTOM, CLOUD_TOP, 8, 4);
      for (const side of [-1, 1]) {
        const small = big * (0.55 + hash2(i * 3 + side, row + 7) * 0.2);
        const off = (big * 0.85 * side) / r;
        kit.ball(Math.sin(a + off) * (r - side * 1.5), top - big * 0.3 - small * 0.15, Math.cos(a + off) * (r - side * 1.5), small * 1.2, small * 0.3, small * 1.2, CLOUD_BOTTOM, CLOUD_TOP, 7, 4);
      }
    }
  });
  return kits;
}

export interface CloudSeaView {
  readonly entities: readonly EntityHandle[];
  /** 每帧调用：整圈云慢慢转。 */
  update(elapsed: number): void;
  dispose(): void;
}

export function createCloudSea(world: World, assets: AssetRegistry, material: MaterialHandle): CloudSeaView {
  const entities: EntityHandle[] = [];
  for (const kit of buildCloudKits()) {
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    entities.push(
      world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: ShadowParticipation, data: { cast: false, receive: false } },
        )
        .unwrap(),
    );
    assets.release(mesh).unwrap();
  }
  return {
    entities,
    update(elapsed) {
      const half = elapsed * DRIFT * 0.5;
      const quat: [number, number, number, number] = [0, Math.sin(half), 0, Math.cos(half)];
      for (const e of entities) world.set(e, Transform, { pos: [0, 0, 0], quat }).unwrap();
    },
    dispose() {
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
    },
  };
}

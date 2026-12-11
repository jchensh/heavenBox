/**
 * 天空、太阳、雾和镜头实体。
 * 配方沿用引擎 game-3d 模板的“晴天”：一盏带阴影的平行光 + 物理大气（Atmosphere）+ 天光（Skylight）+ 薄雾，
 * 镜头用 ACES 色调映射、FXAA 抗锯齿，开一点泛光（只让比白更亮的发光体起光晕）。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import {
  ANTIALIAS_FXAA,
  Atmosphere,
  BLOOM_ENABLED,
  Camera,
  DirectionalLight,
  Fog,
  perspective,
  Skylight,
  TONEMAP_ACES_FILMIC,
} from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { CAMERA_FOV } from './royale-camera.ts';

/** 平行光的方向：从太阳射向场景（斜着照，影子拉得出来）。 */
export const SUN_DIRECTION = [-0.46, -0.78, -0.42] as const;

export interface Environment {
  readonly camera: EntityHandle;
  dispose(): void;
}

export function createEnvironment(world: World): Environment {
  const entities: EntityHandle[] = [];
  const keep = (e: EntityHandle): EntityHandle => {
    entities.push(e);
    return e;
  };
  keep(world.spawn({
    component: DirectionalLight,
    data: {
      direction: [...SUN_DIRECTION],
      color: [1, 0.94, 0.84],
      intensity: 12,
      castShadow: true,
      cascadeCount: 3,
      // 阴影只铺到 70 米：固定俯视镜头最远只看得到四十来米，省下的精度留给画面里的东西。
      shadowDistance: 70,
      // 这个值是按每级阴影的深度范围归一化的，大了小东西的影子会消失（模板默认值偏大）。
      depthBias: 0.00002,
      normalBias: 0,
    },
  }).unwrap());
  keep(world.spawn({ component: Skylight, data: {} }).unwrap());
  keep(world.spawn({ component: Atmosphere, data: { mieScattering: 1.998e-6, mieAbsorption: 0.222e-6 } }).unwrap());
  // 有大气时雾的颜色保持默认（由大气决定），只调浓度：够把 300 米外的东西推远，又不糊住近处。
  keep(world.spawn({ component: Fog, data: { density: 0.00022 } }).unwrap());
  const camera = keep(world.spawn(
    { component: Transform, data: { pos: [0, 10, 10] } },
    {
      component: Camera,
      data: {
        ...perspective({ fov: CAMERA_FOV, aspect: 16 / 9, near: 1, far: 1600 }),
        tonemap: TONEMAP_ACES_FILMIC,
        antialias: ANTIALIAS_FXAA,
        clearColor: [0.45, 0.62, 0.85, 1],
        bloom: BLOOM_ENABLED,
        bloomThreshold: 1.6,
        bloomIntensity: 0.28,
      },
    },
  ).unwrap());
  return {
    camera,
    dispose() {
      for (const e of entities.splice(0).reverse()) world.despawn(e).unwrap();
    },
  };
}

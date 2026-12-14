/**
 * 灯光、天空、雾和镜头实体（第 5 轮：西方史诗奇幻 / 手绘写实，数值依据见 docs/art-direction.md 第 7 节的方案 A）。
 *
 * 一套固定的“午后斜阳”布光（不用物理大气：第 4 轮试过，Atmosphere 会把地面洗成发白的米色；这一轮没有重新试）：
 *  - 主光：低角度（仰角约 35°）的金色平行光，从镜头身后的左上方照向前方，拉出清楚的长影子；影子比上一轮实；
 *  - 轮廓光：第二盏冷色平行光，不投影，强度只有上一轮的一半，只勾头盔和肩甲的边；
 *  - 天光：上冷下暖的半球环境光，强度压低，让影子里偏冷、偏暗但不死黑（阳光下 : 影子里 ≈ 1 : 0.4）；
 *  - 雾：带一点蓝的灰色线性雾，45 米开外才开始——主角周围通透，画面上沿（约 40 米外）开始有空气感，远处的崖和雾海被压淡；
 *  - 贴地阴影 + 引擎默认开着的屏幕空间环境遮蔽，把人和摆设“踩”在地上；
 *  - 镜头：电影感的 ACES 色调映射、克制的泛光（只有符文、龙焰、品质光、风暴墙起晕）、FXAA。
 *
 * 方向的约定：镜头固定看向 +Z，屏幕右边是世界 -X（见 player-input.ts）。
 * 第 5 轮返修（对着截图调过）：主光更金（暖）、更强，天光更蓝、略强——亮部偏暖、影子里偏冷，这是“史诗奇幻的午后”最主要的气氛来源；
 * 雾从 40 米开始。暗角、画面上沿的远景薄雾和暖 / 冷的角落着色在 HUD 的调色层里（assets/ui/hud.ui.css 的 .vignette，引擎的后期里没有这几样）。
 * 色调映射、曝光、影子浓度都集中在 LOOK 里。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import {
  ANTIALIAS_FXAA,
  BLOOM_ENABLED,
  Camera,
  DirectionalLight,
  DirectionalShadowFilterValue,
  Fog,
  FogModeValue,
  perspective,
  Skylight,
  TONEMAP_ACES_FILMIC,
} from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { ensureModelComponents } from './model-registry.ts';
import { LIGHT } from './palette.ts';
import { CAMERA_FOV } from './royale-camera.ts';

/** 主光的方向（光线前进的方向）：从镜头身后（-Z）的屏幕左上方（+X）射向前方偏右，仰角约 35°，影子落向画面右上、长度约是物体高度的 1.4 倍。 */
export const SUN_DIRECTION = [-0.62, -0.57, 0.54] as const;
/** 轮廓光的方向：从前方的屏幕右上方往镜头这边照（和主光大致相对）。 */
export const RIM_DIRECTION = [0.3, -0.5, -0.81] as const;

/**
 * 整套布光和后期的数值，集中在这里方便对着截图调。
 * 亮度估算（朝上的面，线性，绿色通道）：主光 4.0 × 0.86 × 0.57 / π ≈ 0.62，天光 0.28 × 0.66 ≈ 0.18，轮廓光 0.5 × 0.8 × 0.5 / π ≈ 0.06，
 * 合计约 0.87：地面的颜色基本就是调色板上的颜色。影子里主光只剩 22%：0.14 + 0.18 + 0.06 ≈ 0.38，是亮部的四成多。
 */
export const LOOK = {
  sunIntensity: 4.3,
  /** 影子的浓度（1 = 全黑的影子）。 */
  shadowIntensity: 0.82,
  /** 脚下贴地小影的长度（米）。 */
  contactShadowLength: 0.3,
  rimIntensity: 0.5,
  skyIntensity: 0.34,
  fogNear: 40,
  fogFar: 220,
  fogMaxOpacity: 0.7,
  /** ACES 曲线会把中间调压暗一点，曝光略大于 1 补回来。 */
  exposure: 1.2,
  /** 比这个亮的才起光晕：受光的地面和角色最亮不到 0.6，都在阈值以下。 */
  bloomThreshold: 1.1,
  bloomIntensity: 0.16,
} as const;
/** 色调映射：电影感的 ACES。如果截图里队伍色 / 品质色发灰得厉害，换回 TONEMAP_NEUTRAL 并把 LOOK.exposure 调回 1。 */
const TONEMAP = TONEMAP_ACES_FILMIC;

export interface Environment {
  readonly camera: EntityHandle;
  dispose(): void;
}

export function createEnvironment(world: World): Environment {
  const entities: EntityHandle[] = [];
  // 让这个 World 认识“蒙皮”组件：美术交来的带骨骼模型要用（引擎默认不装）。环境是最先建、最后拆的模块，放这里最稳。
  const releaseModelComponents = ensureModelComponents(world);
  const keep = (e: EntityHandle): EntityHandle => {
    entities.push(e);
    return e;
  };
  // 主光必须第一个建：引擎让第一盏开了阴影的平行光负责级联阴影。
  keep(world.spawn({
    component: DirectionalLight,
    data: {
      direction: [...SUN_DIRECTION],
      color: [...LIGHT.sunColor],
      intensity: LOOK.sunIntensity,
      castShadow: true,
      cascadeCount: 3,
      // 阴影只铺到 70 米：固定俯视镜头最远只看得到四十来米，省下的精度留给画面里的东西。
      // 过滤先保持 pcfSoft：pcssMedium（近实远虚）更写实，但更费，要有截图和帧率对比才换。
      shadowDistance: 70,
      shadowFilter: DirectionalShadowFilterValue.pcfSoft,
      shadowIntensity: LOOK.shadowIntensity,
      contactShadowLength: LOOK.contactShadowLength,
      // 这个值是按每级阴影的深度范围归一化的，大了小东西的影子会消失（模板默认值偏大）。
      depthBias: 0.00002,
      normalBias: 0,
    },
  }).unwrap());
  keep(world.spawn({
    component: DirectionalLight,
    data: { direction: [...RIM_DIRECTION], color: [...LIGHT.rimColor], intensity: LOOK.rimIntensity, castShadow: false },
  }).unwrap());
  keep(world.spawn({
    component: Skylight,
    data: { color: [...LIGHT.skyColor], groundColor: [...LIGHT.bounceColor], intensity: LOOK.skyIntensity },
  }).unwrap());
  keep(world.spawn({
    component: Fog,
    data: { mode: FogModeValue.linear, near: LOOK.fogNear, far: LOOK.fogFar, color: [...LIGHT.fogColor], maxOpacity: LOOK.fogMaxOpacity },
  }).unwrap());
  const camera = keep(world.spawn(
    { component: Transform, data: { pos: [0, 10, 10] } },
    {
      component: Camera,
      data: {
        ...perspective({ fov: CAMERA_FOV, aspect: 16 / 9, near: 1, far: 1600 }),
        tonemap: TONEMAP,
        exposure: LOOK.exposure,
        antialias: ANTIALIAS_FXAA,
        clearColor: [LIGHT.clearColor[0], LIGHT.clearColor[1], LIGHT.clearColor[2], 1],
        bloom: BLOOM_ENABLED,
        bloomThreshold: LOOK.bloomThreshold,
        bloomIntensity: LOOK.bloomIntensity,
      },
    },
  ).unwrap());
  return {
    camera,
    dispose() {
      for (const e of entities.splice(0).reverse()) world.despawn(e).unwrap();
      releaseModelComponents();
    },
  };
}

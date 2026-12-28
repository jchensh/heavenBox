/**
 * 灯光、天空、雾和镜头实体（第 6 轮：重调光照；美术方向仍是第 5 轮的西方史诗奇幻 / 手绘写实，见 docs/art-direction.md 第 7、15 节）。
 *
 * 一套固定的“午后斜阳”布光（不用物理大气：第 4 轮试过，Atmosphere 会把地面洗成发白的米色）：
 *  - 主光：低角度（仰角约 35°）的金色平行光，从镜头身后的左上方照向前方，拉出清楚的长影子；
 *  - 轮廓光：第二盏冷色平行光，不投影，从前方往镜头这边照，勾出头盔、肩甲和怪物背脊的亮边；
 *  - 天光：上冷下暖的半球环境光，让影子里偏冷、偏暗但不死黑（阳光下 : 影子里 ≈ 1 : 0.35）；
 *  - 雾：带一点蓝的灰色线性雾，40 米开外才开始——主角周围通透，远处的崖和雾海被压淡；
 *  - 贴地阴影 + 加强过的屏幕空间环境遮蔽，把人和摆设“踩”在地上；
 *  - 镜头：电影感的 ACES 色调映射、克制的泛光（只有符文、龙焰、品质光、风暴墙起晕）、FXAA；
 *  - 曝光按镜头所在的环带分四档（见 LOOK.ringExposure 和 exposureAt）；2026-12-24 制作人嫌写实版太暗，四档都调高了，山顶的天光也加了一倍。
 * 这里只管“全场一样”的光。会动的部分在另外两个文件：飘过地面的云影（cloud-shadow.ts）、
 * 发光体打出来的小光源和主角补光（glow-lights.ts）。
 *
 * 方向的约定：镜头固定看向 +Z，屏幕右边是世界 -X（见 player-input.ts）。
 * 第 6 轮对着截图改了什么：第 5 轮的画面中间调全挤在一起（截图的亮度中位数 0.34，最亮的 5% 也只有 0.5），看着发闷。
 * 主光 4.3 → 5.8、轮廓光 0.5 → 1.0、环境遮蔽加浓；HUD 调色层（assets/ui/hud.ui.css 的 .vignette）原来盖在画面上沿的
 * 一层 30% 的灰蓝薄雾和四角 50% 的压暗减到 10% / 36%——那两层是“发灰”的主要来源之一。
 * 色调映射、曝光、影子浓度都集中在 LOOK 里。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import {
  AmbientOcclusion,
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
import { MAP_RADIUS } from '../sim/config.ts';
import { LIGHT } from './palette.ts';
import { CAMERA_FOV } from './royale-camera.ts';
import { buildGradeLut } from './grade-lut.ts';
import { buildSkyEquirect } from './sky-env.ts';
import { RING_ARENA, RING_INNER, RING_MID } from './terrain-mesh.ts';
import { throneAmount } from './throne-mood.ts';

/** 主光的方向（光线前进的方向）：从镜头身后（-Z）的屏幕左上方（+X）射向前方偏右，仰角约 35°，影子落向画面右上、长度约是物体高度的 1.4 倍。 */
export const SUN_DIRECTION = [-0.62, -0.57, 0.54] as const;
/** 轮廓光的方向：从前方的屏幕右上方往镜头这边照（和主光大致相对）。 */
export const RIM_DIRECTION = [0.3, -0.5, -0.81] as const;

/**
 * 整套布光和后期的数值，集中在这里方便对着截图调。
 * 亮度估算（朝上的面，线性，绿色通道，未乘曝光）：主光 5.8 × 0.82 × 0.57 / π ≈ 0.86，天光 0.33 × 0.58 ≈ 0.19，轮廓光 1.0 × 0.8 × 0.5 / π ≈ 0.13，
 * 合计约 1.18。影子里主光只剩 14%：0.12 + 0.19 + 0.13 ≈ 0.44，不到亮部的四成。
 */
export const LOOK = {
  sunIntensity: 5.8,
  /**
   * 阴影铺到离镜头多远（米，沿视线方向量）。镜头拉到最远（48 米）时，16:9 画面里最远的地面约 60 米，留 10 米给地形起伏；
   * 再远没必要：铺得越远，每一处影子越粗糙。
   */
  shadowDistance: 70,
  /** 影子的浓度（1 = 全黑的影子）。 */
  shadowIntensity: 0.86,
  /** 脚下贴地小影的长度（米）。 */
  contactShadowLength: 0.35,
  rimIntensity: 1.0,
  skyIntensity: 0.33,
  /** 用环境天空图时天光的倍数：图的亮度已经对齐到上面那个纯色天光，所以 1 = 和纯色时一样亮。 */
  skyImageIntensity: 1,
  /**
   * 雾从离镜头多远开始、到多远最浓（米）。镜头拉远以后（默认 36 米、最远 48 米），画面里的地面离镜头 32～66 米，
   * 所以两个数都比原来（40 / 220）往后挪了 28 米：正常画面里的地面和角色不蒙雾，颜色和拉远之前一样；只有超宽屏拉到最远时的左右上角沾一点点。
   */
  fogNear: 68,
  fogFar: 248,
  fogMaxOpacity: 0.7,
  /**
   * 曝光按镜头所在的环带分四档（下标 0 外环古林、1 中环原野、2 内环废堡、3 中心王座），走过去时平滑过渡（见 exposureAt）。
   * 原因：四环地面的底色深浅差三四倍（古林是深绿，原野是浅金），一个固定曝光要么古林发闷、要么原野发白。
   * 古林 / 王座的地面暗，曝光高；原野 / 废堡的地面亮，曝光低。引擎的自动曝光试过：会把四环拉成一样亮，王座的压抑气氛没了，所以不用。
   */
  ringExposure: [1.55, 1.14, 1.28, 1.95],
  /** 两个环带交界处，曝光在这么多米里过渡完；镜头换人看（一下跳很远）时每秒最多追上差距的六成。 */
  exposureBlendMeters: 24,
  exposureFollow: 0.9,
  /** 比这个亮的才起光晕（乘过曝光以后比）：受光的地面和角色都在阈值以下。 */
  bloomThreshold: 1.15,
  bloomIntensity: 0.2,
  /** 环境遮蔽：比引擎默认（强度 0.5、半径 2 米）更浓、更贴近物体，专门压出“脚下 / 墙根 / 草丛根部”的暗角。 */
  aoIntensity: 0.85,
  aoRadius: 1.1,
  aoPower: 2.4,
} as const;

/** 山顶那一片的光（样片，2026-12-24）：太阳变成偏红的残阳、天光压暗、轮廓光变冷变亮——暗下来，发光的东西才显得亮。走近时从上面那一套平滑过渡过来。 */
export const THRONE_LIGHT = {
  sunColor: [1.0, 0.51, 0.25],
  sunIntensity: 3.8,
  rimColor: [0.4, 0.58, 1.0],
  rimIntensity: 2.6,
  skyIntensity: 0.8,
} as const;
/**
 * 远处的薄雾（制作人 2026-12-24 定，治“画面平”）：主角和他身边一点没有，越往画面上沿越淡，前后分得开。
 * 数都是“镜头距离的几倍”，滚轮拉近拉远时画面里的雾一个样。山顶用偏暗的暖灰，不然暗的地面上浮一层白。
 */
export const HAZE = { near: 1.06, span: 1.8, color: [0.5, 0.6, 0.72], throneColor: [0.23, 0.17, 0.2] } as const;
/** 离镜头 line 米的地方有几成被雾盖住（纯函数，和引擎的线性雾同一个算法）。 */
export const hazeAt = (line: number, cameraDistance: number): number => Math.min(LOOK.fogMaxOpacity, Math.max(0, (line / cameraDistance - HAZE.near) / HAZE.span));

/** 色调映射：电影感的 ACES。如果截图里队伍色 / 品质色发灰得厉害，换回 TONEMAP_NEUTRAL 并把 LOOK.ringExposure 四档各降两成。 */
const TONEMAP = TONEMAP_ACES_FILMIC;

/** 平滑阶梯：x 从 edge - width/2 到 edge + width/2，结果从 0 滑到 1。 */
function blend(x: number, edge: number, width: number): number {
  const t = Math.min(1, Math.max(0, (x - edge) / width + 0.5));
  return t * t * (3 - 2 * t);
}

/** 离地图中心 distance 米处的曝光倍数（纯函数，可单测）：从中心往外依次是王座、废堡、原野、古林，交界处平滑过渡。 */
export function exposureAt(distance: number): number {
  const [forest, plains, ruins, throne] = LOOK.ringExposure;
  const w = LOOK.exposureBlendMeters;
  let e = throne;
  // 王座的焦岩地面比规则上的场地半径再往外铺一段，所以交界放在场地半径外 15 米。
  e += (ruins - e) * blend(distance, RING_ARENA * MAP_RADIUS + 15, w);
  e += (plains - e) * blend(distance, RING_INNER * MAP_RADIUS, w);
  e += (forest - e) * blend(distance, RING_MID * MAP_RADIUS, w);
  return e;
}

export interface Environment {
  readonly camera: EntityHandle;
  /** 主光（体积雾要指明是哪盏灯照进去的）。 */
  readonly sun: EntityHandle;
  /** 山顶的残阳开不开（比效果用，见 light-lab-message.ts）。默认开。 */
  setMood(on: boolean): void;
  /** 要不要雾（只有“看风景”的全图俯瞰会关掉）。 */
  setFog(on: boolean): void;
  /** 曝光再乘多少（大时刻微微一亮，见 impact.ts）；1 = 平时。 */
  setPulse(multiplier: number): void;
  /** 每帧调用：按镜头正在看的位置把曝光慢慢调到那一环的档位。dt = 这一帧的秒数；cameraDistance = 镜头离注视点多远（米，镜头自己的距离，不是“镜头减目标”）。 */
  update(focusX: number, focusZ: number, dt: number, cameraDistance: number): void;
  dispose(): void;
}

/**
 * assets 可以不给（没有资产注册表的测试）：那样天光退回纯色的“上冷下暖”，画面的整体明暗一样，只是金属照不出天空。
 */
export function createEnvironment(world: World, assets?: AssetRegistry): Environment {
  const entities: EntityHandle[] = [];
  // 环境天空图（sky-env.ts）：亮度对齐到原来纯色天光“朝上的面”的亮度，所以换不换图，地面和影子一样亮。
  const skyRadiance = [LIGHT.skyColor[0] * LOOK.skyIntensity, LIGHT.skyColor[1] * LOOK.skyIntensity, LIGHT.skyColor[2] * LOOK.skyIntensity] as const;
  const sky = assets?.createOwned(
    buildSkyEquirect({
      toSun: [-SUN_DIRECTION[0], -SUN_DIRECTION[1], -SUN_DIRECTION[2]],
      sunColor: [...LIGHT.sunColor],
      upwardLuminance: 0.2126 * skyRadiance[0] + 0.7152 * skyRadiance[1] + 0.0722 * skyRadiance[2],
    }),
  ).unwrap();
  const lut = assets?.createOwned(buildGradeLut()).unwrap();
  // 让这个 World 认识“蒙皮”组件：美术交来的带骨骼模型要用（引擎默认不装）。环境是最先建、最后拆的模块，放这里最稳。
  const releaseModelComponents = ensureModelComponents(world);
  const keep = (e: EntityHandle): EntityHandle => {
    entities.push(e);
    return e;
  };
  // 主光必须第一个建：引擎让第一盏开了阴影的平行光负责级联阴影。
  const sun = keep(world.spawn({
    component: DirectionalLight,
    data: {
      direction: [...SUN_DIRECTION],
      color: [...LIGHT.sunColor],
      intensity: LOOK.sunIntensity,
      castShadow: true,
      cascadeCount: 3,
      // 三级阴影按距离平均分（分界约在离镜头 24 / 47 / 70 米）。引擎默认的分法偏向镜头跟前，给第一人称用的：分界在 14 / 32 / 70 米，
      // 而我们的镜头在天上，跟前那十几米是空气，精度白白浪费，默认距离的画面会整个落进最粗的那一级。
      // 平均分以后，默认距离时影子的细腻程度和拉远之前差不多（还略好一点）。
      splitLambda: 0,
      // 近实远虚的 pcssMedium 试过（2026-12-24，2560×1440，RTX 2060）：每帧多花约 1.9 毫秒，俯视镜头下几乎看不出区别，所以不换。
      shadowDistance: LOOK.shadowDistance,
      shadowFilter: DirectionalShadowFilterValue.pcfSoft,
      shadowIntensity: LOOK.shadowIntensity,
      contactShadowLength: LOOK.contactShadowLength,
      // 这个值是按每级阴影的深度范围归一化的，大了小东西的影子会消失（模板默认值偏大）。
      depthBias: 0.00002,
      normalBias: 0,
    },
  }).unwrap());
  const rim = keep(world.spawn({
    component: DirectionalLight,
    data: { direction: [...RIM_DIRECTION], color: [...LIGHT.rimColor], intensity: LOOK.rimIntensity, castShadow: false },
  }).unwrap());
  const skylight = keep(world.spawn({
    component: Skylight,
    // 有天空图：颜色和明暗都在图里（上蓝下暖），这里不再染色；没有：纯色的半球环境光。
    data: sky !== undefined
      ? { equirect: sky, color: [1, 1, 1], intensity: LOOK.skyImageIntensity }
      : { color: [...LIGHT.skyColor], groundColor: [...LIGHT.bounceColor], intensity: LOOK.skyIntensity },
  }).unwrap());
  const fog = keep(world.spawn({
    component: Fog,
    // near / far / 颜色由 update 每帧按镜头距离写（见 HAZE）。
    data: { mode: FogModeValue.linear, near: LOOK.fogNear, far: LOOK.fogFar, color: [...LIGHT.fogColor], maxOpacity: LOOK.fogMaxOpacity },
  }).unwrap());
  const camera = keep(world.spawn(
    { component: Transform, data: { pos: [0, 10, 10] } },
    {
      component: Camera,
      data: {
        ...perspective({ fov: CAMERA_FOV, aspect: 16 / 9, near: 1, far: 1600 }),
        tonemap: TONEMAP,
        exposure: exposureAt(0),
        antialias: ANTIALIAS_FXAA,
        ...(lut === undefined ? {} : { colorLut: lut }),
        clearColor: [LIGHT.clearColor[0], LIGHT.clearColor[1], LIGHT.clearColor[2], 1],
        bloom: BLOOM_ENABLED,
        bloomThreshold: LOOK.bloomThreshold,
        bloomIntensity: LOOK.bloomIntensity,
      },
    },
    { component: AmbientOcclusion, data: { enabled: true, intensity: LOOK.aoIntensity, radius: LOOK.aoRadius, power: LOOK.aoPower } },
  ).unwrap());
  // 第一帧直接跳到所在环带的曝光（开局不要有“慢慢变亮”的过程）。
  let exposure = -1;
  let pulse = 1;
  /** 镜头里现在写着的曝光（含一亮）和雾按多远的镜头算的。 */
  let written = -1;
  let hazeDistance = -1;
  let hazeThrone = -1;
  /** 山顶的光现在占几成（0～1）；-1 = 还没写过。 */
  let throne = -1;
  let moodOn = true;
  const skyBase = sky !== undefined ? LOOK.skyImageIntensity : LOOK.skyIntensity;
  const applyMood = (k: number): void => {
    if (Math.abs(k - throne) < 0.004 && !(k === 0 && throne !== 0) && !(k === 1 && throne !== 1)) return;
    throne = k;
    const lerp = (a: number, b: number): number => a + (b - a) * k;
    const lerp3 = (a: readonly number[], b: readonly number[]): [number, number, number] => [lerp(a[0]!, b[0]!), lerp(a[1]!, b[1]!), lerp(a[2]!, b[2]!)];
    world.set(sun, DirectionalLight, { color: lerp3(LIGHT.sunColor, THRONE_LIGHT.sunColor), intensity: lerp(LOOK.sunIntensity, THRONE_LIGHT.sunIntensity) }).unwrap();
    world.set(rim, DirectionalLight, { color: lerp3(LIGHT.rimColor, THRONE_LIGHT.rimColor), intensity: lerp(LOOK.rimIntensity, THRONE_LIGHT.rimIntensity) }).unwrap();
    world.set(skylight, Skylight, { intensity: skyBase * lerp(1, THRONE_LIGHT.skyIntensity) }).unwrap();
  };
  return {
    camera,
    sun,
    setMood(on) {
      moodOn = on;
    },
    setPulse(multiplier) {
      pulse = multiplier;
    },
    setFog(on) {
      world.set(fog, Fog, { maxOpacity: on ? LOOK.fogMaxOpacity : 0 }).unwrap();
    },
    update(focusX, focusZ, dt, cameraDistance) {
      const away = Math.hypot(focusX, focusZ), goal = exposureAt(away);
      applyMood(moodOn ? throneAmount(away) : 0);
      const next = exposure < 0 ? goal : exposure + (goal - exposure) * (1 - Math.exp(-Math.max(0, dt) * LOOK.exposureFollow));
      // 雾跟着镜头距离走。只认镜头自己的距离：以前拿“镜头位置减目标位置”反推，镜头追着人往南走（往屏幕下方冲刺、观战换人）时会算小，整个画面白一下。
      const k = moodOn ? throneAmount(away) : 0, distance = Math.max(10, cameraDistance);
      if (Math.abs(distance - hazeDistance) > 0.05 || Math.abs(k - hazeThrone) > 0.004) {
        hazeDistance = distance;
        hazeThrone = k;
        const tone = HAZE.color.map((v, i) => v + (HAZE.throneColor[i]! - v) * k) as [number, number, number];
        world.set(fog, Fog, { near: HAZE.near * distance, far: (HAZE.near + HAZE.span) * distance, color: tone }).unwrap();
      }
      if (Math.abs(next - exposure) >= 0.0005) exposure = next;
      if (Math.abs(exposure * pulse - written) < 0.0005) return;
      written = exposure * pulse;
      world.set(camera, Camera, { exposure: written }).unwrap();
    },
    dispose() {
      for (const e of entities.splice(0).reverse()) world.despawn(e).unwrap();
      if (lut !== undefined) assets!.release(lut).unwrap();
      if (sky !== undefined) assets!.release(sky).unwrap();
      releaseModelComponents();
    },
  };
}

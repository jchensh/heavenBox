/**
 * 地面细节材质的装卸：把资源包里编好的那一个材质加载进来，写上代码现算的四张细节贴图和 ground-look.ts 的数，
 * 然后交给地形和王庭的石板地换上，再把旧的地面材质还掉——材质总数一进一出，不变。
 *
 * 开局地形先挂着旧的地面材质（materials.ground）：
 *  - 加载好了（正式运行在加载阶段就到，第一帧画面出来之前）→ 换上细节材质；
 *  - 加载不出来（资源包不在、着色器没编好、贴图换不上去）→ 什么都不换，画面和加细节以前一样，控制台留一行 [ground]。
 * 测试里没有资源包，用 __tests__/ground-fixtures.ts 的现建版顶替（不顶替就走退路，材质数也一样）。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { AssetHandle } from '@forgeax/engine/types';
import { GROUND_MATERIAL_GUID, GROUND_TEXTURE_NAMES } from '../materials/ground-material.ts';
import { buildGroundDetailTexture, SLOPE_RANGE } from './ground-detail-texture.ts';
import { GROUND_LAYERS, GROUND_LOOK, type GroundLook } from './ground-look.ts';
import type { MaterialHandle } from './materials.ts';
import { PAINT_GROUND_METERS } from './paint-texture.ts';

type GroundLoad = { readonly ok: true; readonly value: MaterialHandle } | { readonly ok: false; readonly error: unknown };
export type GroundMaterialSource = (assets: AssetRegistry) => Promise<GroundLoad>;
const catalogSource: GroundMaterialSource = async (assets) => await assets.load(GROUND_MATERIAL_GUID, 'material');
let override: GroundMaterialSource | null = null;
let textureSize: number = GROUND_LOOK.textureSize;
/** 只给测试用：换掉材质的来源和细节贴图的边长（null = 恢复正式的）。测试里贴图只要有就行，用很小的，省掉每次装机几百毫秒。 */
export function setGroundMaterialSource(source: GroundMaterialSource | null, size: number = GROUND_LOOK.textureSize): void {
  override = source;
  textureSize = source === null ? GROUND_LOOK.textureSize : size;
}

const turn = (degrees: number): [number, number] => [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];

/**
 * ground-look.ts 的数 → 写进材质的数值参数（纯函数；名字和含义见 assets/materials/ground.wgsl 开头）。
 * strength = 总开关再乘一个倍数（调试对比用，1 = 原样）。
 */
export function groundValues(look: GroundLook = GROUND_LOOK, strength = 1): Record<string, number | number[]> {
  return {
    paintScale: 1 / PAINT_GROUND_METERS,
    paintKeep: look.paintKeep,
    baseRoughness: 0.95,
    detail: Math.min(1, Math.max(0, look.detail * strength)),
    lift: [...look.lift],
    maxSlope: look.maxSlope,
    occlusion: look.occlusion,
    tiles: look.meters.map((m) => 1 / m),
    turnA: [...turn(look.turnDegrees[0]), ...turn(look.turnDegrees[1])],
    turnB: [...turn(look.turnDegrees[2]), ...turn(look.turnDegrees[3])],
    // 贴图里的 ±1 是 SLOPE_RANGE 倍均方根，乘回来以后 bump 就是坡度的均方根。
    bump: look.bump.map((b) => b * SLOPE_RANGE),
    shade: [...look.shade],
    tone: [...look.tone],
    rough: [...look.roughness],
    gloss: [...look.gloss],
    wet: [look.wet.roughness, look.wet.darken, look.wet.from, look.wet.full],
    fade: [look.fade.from, look.fade.to, look.steep.flatFrom, look.steep.flatFull],
    wideTile: [1 / look.macro.meters, ...turn(look.macro.turnDegrees), 0],
    wideLook: [look.macro.bald, look.macro.vary, 0, 0],
    bare: [...look.bare],
  };
}

export interface GroundDetailHooks {
  /** 手绘笔触贴图和采样器（materials.paint）。 */
  readonly paint: { readonly texture: AssetHandle<'texture'>; readonly sampler: AssetHandle<'sampler'> };
  /** 细节材质好了：把地形和石板地换过去。 */
  apply(material: MaterialHandle): void;
  /** 都换完了：旧的地面材质可以还了。 */
  retire(): void;
  /** 调试对比用：把旧的地面材质再建回来，返回它（materials.reviveGround）。 */
  revive(): MaterialHandle;
}

export interface GroundDetailView {
  /** 这里新占了几个材质（细节材质换上了 = 1；还没好或走了退路 = 0）。 */
  readonly materialCount: number;
  /** 加载有了结果（成了或者败了）。 */
  readonly settled: boolean;
  /** 加载完到换上一共花了多少毫秒（主要是现算四张贴图）；还没好是 0。 */
  readonly prepareMs: number;
  /** 调试对比用（?ground=0～1）：细节整体乘一个倍数，0 = 画成加细节以前的样子。材质还没好时先记着，好了再写进去。 */
  setStrength(strength: number): void;
  /**
   * 调试对比用（?ground=old）：true = 地形和石板地换回旧的地面材质（原样再建一份），false = 换回细节材质。
   * 开着的时候细节材质还留着没还，材质总数会多 1 个——只是调试时这样。材质还没到时先记着。
   */
  setOld(old: boolean): void;
  dispose(): void;
}

export function createGroundDetail(assets: AssetRegistry, hooks: GroundDetailHooks): GroundDetailView {
  let material: MaterialHandle | null = null;
  const textures: AssetHandle<'texture'>[] = [];
  let disposed = false, settled = false, prepareMs = 0, strength = 1, showOld = false;
  const giveUp = (reason: string) => {
    settled = true;
    if (disposed) return;
    console.warn(`[ground] 地面细节材质加载不出来（${reason}）：地面照旧用原来的材质，画面和加细节以前一样。`);
  };
  const code = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? error);
  (override ?? catalogSource)(assets).then(
    (result) => {
      if (!result.ok) return giveUp(code(result.error));
      if (disposed) {
        assets.release(result.value);
        return;
      }
      const started = performance.now();
      // 构建好的那一个是大家共用的原件：复制一份自己的，再往上写贴图和数（和树木淡化材质同一个做法）。
      const copy = assets.copy(result.value);
      assets.release(result.value);
      if (!copy.ok) return giveUp(`复制不出来（${copy.error.code}）`);
      for (const layer of GROUND_LAYERS) textures.push(assets.createOwned(buildGroundDetailTexture(layer, textureSize)).unwrap());
      const bind = (texture: AssetHandle<'texture'>) => ({ texture, sampler: hooks.paint.sampler });
      const maps = Object.fromEntries(GROUND_TEXTURE_NAMES.map((name, i) => [name, bind(i === 0 ? hooks.paint.texture : textures[i - 1]!)]));
      const dressed = assets.update(copy.value, { values: { ...maps, ...groundValues(GROUND_LOOK, strength) } } as never);
      if (!dressed.ok) {
        assets.release(copy.value);
        for (const texture of textures.splice(0)) assets.release(texture).unwrap();
        return giveUp(`贴图和数值写不上去（${dressed.error.code}）`);
      }
      material = copy.value;
      // 调试时点了“旧画法”：细节材质备好了但先不换。
      if (!showOld) {
        hooks.apply(material);
        hooks.retire();
      }
      prepareMs = performance.now() - started;
      settled = true;
      // 只在正式运行时留一行（测试里用的是顶替的来源，每次装机都打一行太吵）：加载阶段为它多花了多久，量卡顿时要对这个数。
      if (override === null) console.log(`[ground] 地面细节就绪：四张 ${textureSize} 见方的贴图现算加换上 ${prepareMs.toFixed(0)} 毫秒。`);
    },
    (error: unknown) => giveUp(String(error)),
  );
  return {
    get materialCount() {
      return material === null ? 0 : 1;
    },
    get settled() {
      return settled;
    },
    get prepareMs() {
      return prepareMs;
    },
    setStrength(next) {
      strength = next;
      if (material !== null) assets.update(material, { values: { detail: groundValues(GROUND_LOOK, strength).detail } } as never).unwrap();
    },
    setOld(old) {
      if (old === showOld) return;
      showOld = old;
      if (material === null) return;
      if (old) hooks.apply(hooks.revive());
      else {
        hooks.apply(material);
        hooks.retire();
      }
    },
    dispose() {
      disposed = true;
      if (material !== null) assets.release(material).unwrap();
      material = null;
      for (const texture of textures.splice(0)) assets.release(texture).unwrap();
    },
  };
}

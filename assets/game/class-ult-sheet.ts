/**
 * 职业特效的总图（assets/fx/class-fx.png）和用它的那 1 个材质。八个人、四个职业的特效全用这一张图、这一个材质：
 * 图是灰度加透明（灰度 = 一笔一笔的明暗，透明 = 形状），颜色由每个点的顶点色给，所以换颜色不用换材质，也不占材质名额。
 *
 * 图是美术平台画的，拼图和去底由 tools/class-fx-sheet.py 做；格子的位置那边和这里各写一份（class-ult-sheet.test.ts 核对两边一样）。
 * 从资源包里加载，好了才能画。加载不出来时职业特效就不画，控制台留一行 [fx]；地面预警和赤潮的伤害范围不靠这张图，照样看得见。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { Materials } from '@forgeax/engine/render';
import type { AssetHandle, SamplerAsset } from '@forgeax/engine/types';
import { RenderQueue } from '@forgeax/engine/types';
import { CLASS_FX_TEXTURE_GUID } from '../fx/class-fx-guid.ts';
import type { MaterialHandle } from './materials.ts';

export const SHEET_WIDTH = 2048;
export const SHEET_HEIGHT = 1536;

/** 图上的一格：贴图坐标的四条边。 */
export interface Cell {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

/** 每一格的像素位置：[左, 上, 宽, 高]。wrap = 横向能无缝接着铺（占满整张图的宽，靠采样器横向重复）。 */
export const CELL_PIXELS = {
  /** 裂缝（墨色的那一层）和缝里烧红的芯：从左（脚下）往右（远处）。 */
  crack: [0, 0, 1024, 256],
  core: [1024, 0, 1024, 256],
  /** 风带、往里滴的血边：横着能接。 */
  wind: [0, 256, 2048, 128],
  drip: [0, 384, 2048, 128],
  /** 三条旋臂的血涡，中间空。 */
  vortex: [0, 512, 512, 512],
  /** 雾团，一张比一张散。 */
  fog0: [512, 512, 256, 256],
  fog1: [768, 512, 256, 256],
  fog2: [512, 768, 256, 256],
  fog3: [768, 768, 256, 256],
  /** 雾影的分身：站着、跑、出刀、背对镜头站着。前三张脸朝屏幕右边。 */
  mistStand: [1024, 512, 256, 256],
  mistRun: [1280, 512, 256, 256],
  mistStrike: [1024, 768, 256, 256],
  mistBack: [1280, 768, 256, 256],
  /** 逐风的残影：朝屏幕右边跑、往画面里跑、朝镜头跑、朝右掠出去。 */
  galeSide: [1536, 512, 256, 256],
  galeAway: [1792, 512, 256, 256],
  galeToward: [1536, 768, 256, 256],
  galeDash: [1792, 768, 256, 256],
  /** 方头的刀光（头在右边，平切）、菱形雾刃（尖在右边）、钩子形的划痕。 */
  slash: [0, 1024, 1024, 128],
  blade: [1024, 1024, 512, 128],
  hook: [1536, 1024, 256, 128],
  /** 一滴血（尖在右边）、一圈柔光、纯白（纯色的碎片用）。 */
  bead: [1792, 1024, 128, 128],
  soft: [1920, 1024, 64, 64],
  solid: [1984, 1024, 32, 32],
  /** 平头大剑的剑身（剑尖在右边）。 */
  sword: [0, 1152, 1024, 256],
  /** 扬起来的土。 */
  dust0: [1024, 1152, 256, 256],
  dust1: [1280, 1152, 256, 256],
  dust2: [1536, 1152, 256, 256],
  dust3: [1792, 1152, 256, 256],
  /** 羽形的光片（尖在右边）。 */
  feather: [0, 1408, 512, 128],
} as const satisfies Record<string, readonly [number, number, number, number]>;

export type CellName = keyof typeof CELL_PIXELS;
/** 横着能无缝接的几格。 */
export const WRAPPED: readonly CellName[] = ['wind', 'drip'];
/** 每格四边往里缩几个像素：远处用小一号的图时，隔壁格子的边不会渗进来。 */
const INSET = 3;

export const CELLS: Readonly<Record<CellName, Cell>> = Object.fromEntries(
  Object.entries(CELL_PIXELS).map(([name, [x, y, w, h]]) => {
    const wrap = (WRAPPED as readonly string[]).includes(name), side = wrap ? 0 : INSET;
    return [name, { u0: (x + side) / SHEET_WIDTH, u1: (x + w - side) / SHEET_WIDTH, v0: (y + INSET) / SHEET_HEIGHT, v1: (y + h - INSET) / SHEET_HEIGHT }];
  }),
) as Record<CellName, Cell>;

type Loaded = { readonly ok: true; readonly value: AssetHandle<'texture'> } | { readonly ok: false; readonly error: unknown };
export type SheetSource = (assets: AssetRegistry) => Promise<Loaded>;
const catalogSource: SheetSource = async (assets) => await assets.load(CLASS_FX_TEXTURE_GUID, 'texture');
let override: SheetSource | null = null;
/** 只给测试用：换掉总图的来源（null = 恢复正式的）。 */
export function setUltSheetSource(source: SheetSource | null): void {
  override = source;
}

const SAMPLER: SamplerAsset = { kind: 'sampler', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge', maxAnisotropy: 4 };

export class UltSheet {
  /** 画特效用的材质；还没加载好（或加载不出来）为 null。 */
  material: MaterialHandle | null = null;
  private texture: AssetHandle<'texture'> | null = null;
  private sampler: AssetHandle<'sampler'> | null = null;
  private state: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  private disposed = false;

  constructor(private readonly assets: AssetRegistry) {}

  /** 占几个材质（算进 royale.pack.ts 的预算）。 */
  get count(): number {
    return this.material === null ? 0 : 1;
  }

  /** 开始加载；重复叫没有副作用。 */
  load(): void {
    if (this.state !== 'idle') return;
    this.state = 'loading';
    void (override ?? catalogSource)(this.assets)
      .catch((error: unknown): Loaded => ({ ok: false, error }))
      .then((got) => {
        if (!got.ok) {
          this.state = 'failed';
          if (!this.disposed) console.warn(`[fx] 职业特效的总图加载不出来，这一次只有地面预警和伤害范围：${String((got.error as { code?: string } | null)?.code ?? got.error)}`);
          return;
        }
        if (this.disposed) return void this.assets.release(got.value).unwrap();
        this.state = 'ready';
        this.texture = got.value;
        this.sampler = this.assets.create(SAMPLER).unwrap() as AssetHandle<'sampler'>;
        this.material = this.assets
          .create(
            Materials.unlit([1, 1, 1, 1], {
              baseColorTexture: { texture: this.texture, sampler: this.sampler },
              renderState: {
                blend: {
                  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                },
                depthWriteEnabled: false,
                cullMode: 'none',
              },
              queue: RenderQueue.Transparent,
            }),
          )
          .unwrap() as MaterialHandle;
      });
  }

  dispose(): void {
    this.disposed = true;
    for (const handle of [this.material, this.sampler, this.texture]) if (handle !== null) this.assets.release(handle).unwrap();
    this.material = this.sampler = this.texture = null;
  }
}

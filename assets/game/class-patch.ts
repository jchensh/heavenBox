/**
 * 贴着地形的一块“会变的色块”：职业的地面预警、赤潮 / 长风 / 千雾的脚下圈、剑痕和风痕都用它（各占 1 个实体，谁用谁拿一块）。
 *
 * 为什么不用现成的贴花（ground-patch.ts）：那是开场切好就不动的；预警要跟着人走、还要一帧一帧地填满。
 * 做法：每块有一张固定格数的网格（PATCH_ROWS × PATCH_COLS 个点），每帧按形状重新摆点、重新上色，用引擎的 writeRange 原地改写——
 * 顶点数不变，不新建资源，所以不会漏放，也不会在混战里反复建网格。每个点都自己取地面高度，再抬高几厘米，所以坡上不会被地面吃掉。
 *
 * 形状的尺寸就是规则的判定范围（config.ts 的 SkillShape），方向的写法和 classes.ts 的 skillReaches 一致（class-telegraph.test.ts 随机取点对照）。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import type { SkillShape } from '../sim/config.ts';
import type { MaterialHandle } from './materials.ts';
import { MeshKit } from './mesh-kit.ts';
import type { HeightField } from './terrain-mesh.ts';

export const PATCH_ROWS = 16;
export const PATCH_COLS = 45;
/** 离地多高（米）。再低的话坡顶会从色块中间戳出来（量过 400 处、4.8 万个点：0.12 时有 12 个点露头）。 */
export const PATCH_LIFT = 0.15;
/** 颜色要“一刀切”的地方，线两边各放一排点，相隔这么远（米）。 */
const SPLIT = 0.006;
/** 填充的前沿往回多远是渐变的（米）。 */
export const FRONT_SOFT = 0.7;

/** 世界地形（world-field.ts）多给一个 seen：水面盖住河床。桥头和岸边放的预警要画在水面上。 */
export type PatchField = HeightField & { seen?(x: number, z: number): number };

/** 有大小的形状（self 类没有判定范围，不用画）。 */
export type PatchShape = Exclude<SkillShape, { readonly kind: 'self' }>;

/** 色块上的一个点。 */
export interface PatchPoint {
  /** 往前多少米、往旁边多少米（以人为原点）。 */
  fwd: number;
  side: number;
  /** 离形状的边线多远（米，在里面为正）。带子（ribbonLayout）不用它，恒为 0。 */
  inset: number;
  /** 沿“填充的方向”走了多少米：长条从脚下往前，圆和扇形从里往外。 */
  along: number;
  /** 圆 / 扇形：方位角（弧度，0 = 正前方）；长条和带子：横着的位置，-1～1。 */
  turn: number;
  /** 第几条带子（只有 ribbonLayout 用）。 */
  strip: number;
}
export type Rgba = [number, number, number, number];
/** 第 row 排第 col 个点摆在哪。 */
export type PatchLayout = (row: number, col: number, out: PatchPoint) => void;
export type PatchPaint = (p: Readonly<PatchPoint>, out: Rgba) => void;

/** 0～max 之间放 count 条线：marks 里的几条一定要有，其余的均匀铺开；从小到大。 */
function lines(count: number, max: number, marks: readonly number[]): number[] {
  const out = marks.map((m) => Math.min(max, Math.max(0, m)));
  const plain = count - marks.length;
  for (let i = 0; i < plain; i += 1) out.push((max * i) / (plain - 1));
  return out.sort((a, b) => a - b);
}

/** 这个形状沿填充方向一共多长（米）。 */
export const shapeReach = (shape: PatchShape): number => (shape.kind === 'line' || shape.kind === 'rush' ? shape.length : shape.radius);

/** 按技能的形状铺点。edge = 边线多粗（米），front = 填充到哪了（米，沿填充方向）；这两处两边的颜色可以一刀切。 */
export function shapeLayout(shape: PatchShape, edge: number, front: number): PatchLayout {
  const fill = [front - FRONT_SOFT, front - SPLIT, front + SPLIT];
  if (shape.kind === 'line' || shape.kind === 'rush') {
    const { length, width } = shape, half = width / 2;
    const across = lines(PATCH_ROWS, width, [edge - SPLIT, edge + SPLIT, width - edge - SPLIT, width - edge + SPLIT]);
    const along = lines(PATCH_COLS, length, [edge - SPLIT, edge + SPLIT, length - edge - SPLIT, length - edge + SPLIT, ...fill]);
    return (row, col, p) => {
      p.fwd = p.along = along[col]!;
      p.side = across[row]! - half;
      p.turn = p.side / half;
      p.inset = Math.min(p.fwd, length - p.fwd, half - Math.abs(p.side));
    };
  }
  const { radius } = shape;
  const out = lines(PATCH_ROWS, radius, [radius - edge - SPLIT, radius - edge + SPLIT, ...fill]);
  const round = shape.kind === 'circle', half = round ? Math.PI : (shape.halfAngleDegrees * Math.PI) / 180;
  // 扇形的两条直边也要一样粗：离边 d 米的那条线，在半径 r 处偏多少角度。
  const lean = (d: number, r: number): number => (d >= r ? half : Math.min(half, Math.asin(d / r)));
  return (row, col, p) => {
    const r = out[row]!, back = PATCH_COLS - 1 - col;
    let turn: number;
    if (round) turn = -half + (2 * half * col) / (PATCH_COLS - 1);
    else if (Math.min(col, back) < 3) turn = (half - (Math.min(col, back) === 0 ? 0 : lean(edge + (Math.min(col, back) === 1 ? -SPLIT : SPLIT), r))) * (col < back ? -1 : 1);
    else turn = (half - lean(edge + SPLIT, r)) * (-1 + (2 * (col - 2)) / (PATCH_COLS - 5));
    p.fwd = Math.cos(turn) * r;
    p.side = Math.sin(turn) * r;
    p.along = r;
    p.turn = turn;
    p.inset = round ? radius - r : Math.min(radius - r, Math.sin(half - Math.abs(turn)) * r);
  };
}

/** 一条带子：中线往旁边偏多少、半宽多少（米）；col = 沿长度的第几个点（0～PATCH_COLS - 1）。 */
export interface Ribbon {
  readonly centre: (col: number) => number;
  readonly half: (col: number) => number;
}
/** 几排点铺一条带子：两边、半腰、中线。 */
const RIBBON_ROWS = 5;
const RIBBON_ACROSS = [-1, -0.4, 0, 0.4, 1] as const;
export const RIBBONS = Math.floor(PATCH_ROWS / RIBBON_ROWS);

/** 沿正前方拉几条带子（剑痕、裂痕、风痕），最多 RIBBONS 条。上色时两边（|turn| = 1）必须是全透明的：相邻两条带子之间是连着的。 */
export function ribbonLayout(length: number, ribbons: readonly Ribbon[]): PatchLayout {
  return (row, col, p) => {
    p.strip = Math.min(ribbons.length - 1, Math.floor(row / RIBBON_ROWS));
    p.turn = row >= ribbons.length * RIBBON_ROWS ? 1 : RIBBON_ACROSS[row % RIBBON_ROWS]!;
    const ribbon = ribbons[p.strip]!;
    p.fwd = p.along = (length * col) / (PATCH_COLS - 1);
    p.side = ribbon.centre(col) + ribbon.half(col) * p.turn;
    p.inset = 0;
  };
}

/** 一张格子网格的样板：点都在原点，位置和颜色由 GroundPatch.draw 每帧填。 */
function gridKit(): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < PATCH_ROWS * PATCH_COLS; i += 1) kit.vert([0, 0, 0], [0, 1, 0], [1, 1, 1], 0);
  for (let row = 0; row + 1 < PATCH_ROWS; row += 1) {
    for (let col = 0; col + 1 < PATCH_COLS; col += 1) {
      const a = row * PATCH_COLS + col, b = a + PATCH_COLS;
      kit.indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  return kit;
}

export class GroundPatch {
  readonly entity: EntityHandle;
  private readonly mesh: AssetHandle<'mesh'>;
  /** 最近一次画的点（相对 entity 的位置）和颜色，给测试量。 */
  readonly positions = new Float32Array(PATCH_ROWS * PATCH_COLS * 3);
  readonly colors = new Float32Array(PATCH_ROWS * PATCH_COLS * 4);
  private readonly point: PatchPoint = { fwd: 0, side: 0, inset: 0, along: 0, turn: 0, strip: 0 };
  private readonly rgba: Rgba = [0, 0, 0, 0];
  shown = false;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, material: MaterialHandle, private readonly field: PatchField) {
    this.mesh = assets.createOwned(gridKit().toMeshAsset()).unwrap();
    this.entity = world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0] } },
        { component: MeshFilter, data: { assetHandle: this.mesh } },
        { component: MeshRenderer, data: { materials: [material] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: false, receive: false } },
      )
      .unwrap();
  }

  /** 画在 (x, z)，正前方是 (dirX, dirZ)（已归一化）。调一次就显示出来；不要了调 hide。 */
  draw(x: number, z: number, dirX: number, dirZ: number, layout: PatchLayout, paint: PatchPaint, lift = PATCH_LIFT): void {
    const { field, point: p, rgba, positions, colors } = this;
    const top = field.seen ?? field.sample, base = top(x, z);
    let i = 0;
    for (let row = 0; row < PATCH_ROWS; row += 1) {
      for (let col = 0; col < PATCH_COLS; col += 1, i += 1) {
        layout(row, col, p);
        const dx = p.fwd * dirX + p.side * dirZ, dz = p.fwd * dirZ - p.side * dirX;
        positions[i * 3] = dx;
        positions[i * 3 + 1] = top(x + dx, z + dz) + lift - base;
        positions[i * 3 + 2] = dz;
        paint(p, rgba);
        colors[i * 4] = rgba[0];
        colors[i * 4 + 1] = rgba[1];
        colors[i * 4 + 2] = rgba[2];
        colors[i * 4 + 3] = rgba[3];
      }
    }
    this.assets.writeRange(this.mesh, [{ attribute: 'position', first: 0, values: positions }, { attribute: 'color', first: 0, values: colors }]).unwrap();
    this.world.set(this.entity, Transform, { pos: [x, base, z] }).unwrap();
    this.show(true);
  }

  hide(): void {
    this.show(false);
  }

  private show(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    this.world.set(this.entity, Visibility, { state: shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  dispose(): void {
    this.world.despawn(this.entity).unwrap();
    this.assets.release(this.mesh).unwrap();
  }
}

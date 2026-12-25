/**
 * 职业特效的“画布”：一个人的全部技能特效（地上的裂缝、血涡，空中的剑影、风带、分身、碎片）每帧画进同一张网格，只占 1 个实体、共用 1 个材质。
 *
 * 做法和 class-patch.ts 一样：格子数固定的网格，每帧用 writeRange 原地改写点的位置、贴图坐标和颜色，不新建资源。
 * 区别是这里的四边形各摆各的，每个都从特效总图（class-ult-sheet.ts）里取一格：所以一张网格里能同时有贴地的和立着的东西，先画的在下面。
 * 位置一律传世界坐标；颜色是线性 RGB（大于 1.1 会泛光），透明度另给，能真的淡出。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { PATCH_LIFT, type PatchField } from './class-patch.ts';
import { type Cell, CELLS } from './class-ult-sheet.ts';
import type { MaterialHandle } from './materials.ts';
import { MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';
import { CAMERA_PITCH } from './royale-camera.ts';
import { hash2 } from './terrain-mesh.ts';

/** 一张画布最多几个四边形。最费的是赤潮（约 560 个），再留出同时放一个 Q、一次冲刺和血珠的量；真满了后画的不画，不报错。 */
export const CANVAS_QUADS = 1400;
const VERTS = CANVAS_QUADS * 4;

/** 镜头角度固定：屏幕右 = 世界 -X；屏幕上 = 这个方向；朝镜头 = 这个方向。立着的面片照它摆。 */
const UP_Y = Math.cos(CAMERA_PITCH), UP_Z = Math.sin(CAMERA_PITCH);
export const TO_EYE: Vec3 = [0, Math.sin(CAMERA_PITCH), -Math.cos(CAMERA_PITCH)];

export const TAU = Math.PI * 2;
const WHITE: Rgb = [1, 1, 1];
const SQUARE: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

/** 沿一条线画带子时，每个点的样子（由调用的人填）。 */
export interface RibbonPoint {
  x: number;
  y: number;
  z: number;
  /** 半宽（米）和透明度。 */
  half: number;
  alpha: number;
  /** 贴图沿长度走到哪（0～1 = 一整格；横向能无缝接的那几条可以超过 1）。 */
  u: number;
  color: Rgb;
}

const blankPoint = (): RibbonPoint => ({ x: 0, y: 0, z: 0, half: 0, alpha: 0, u: 0, color: WHITE });

/** 贴地环带的一圈：半径、离地多高、颜色、透明度、贴图从里到外的位置（0～1）。 */
export interface RingEdge {
  readonly r: number;
  readonly lift: number;
  readonly color: Rgb;
  readonly alpha: number;
  readonly v?: number;
}

/** 弧光上一列的样子。 */
export interface ArcPoint {
  angle: number;
  inner: number;
  outer: number;
  lift: number;
  color: Rgb;
  alpha: number;
}

function sheetKit(): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < VERTS; i += 1) kit.vert([0, 0, 0], [0, 1, 0], [1, 1, 1], 0);
  for (let i = 0; i < VERTS; i += 4) kit.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  return kit;
}

export class UltCanvas {
  readonly entity: EntityHandle;
  private readonly mesh: AssetHandle<'mesh'>;
  /** 最近一次画的点（相对 entity）、贴图坐标和颜色，给测试量。 */
  readonly positions = new Float32Array(VERTS * 3);
  readonly uvs = new Float32Array(VERTS * 2);
  readonly colors = new Float32Array(VERTS * 4);
  /** 这一帧画了几个四边形；放不下丢掉了几个（累计）。 */
  quads = 0;
  dropped = 0;
  shown = false;
  /** 以后画的都乘上这个透明度（前摇被打断时整个散掉）。 */
  fade = 1;
  private written = 0;
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private v = 0;
  private readonly heights = new Float32Array(64);
  private readonly a: RibbonPoint = blankPoint();
  private readonly b: RibbonPoint = blankPoint();
  private readonly arcA: ArcPoint = { angle: 0, inner: 0, outer: 0, lift: PATCH_LIFT, color: WHITE, alpha: 0 };
  private readonly arcB: ArcPoint = { angle: 0, inner: 0, outer: 0, lift: PATCH_LIFT, color: WHITE, alpha: 0 };

  constructor(private readonly world: World, private readonly assets: AssetRegistry, material: MaterialHandle, private readonly field: PatchField) {
    this.mesh = assets.createOwned(sheetKit().toMeshAsset()).unwrap();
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

  /** 看得见的地面有多高（水面、桥面都算）。 */
  ground(x: number, z: number): number {
    return this.field.seen?.(x, z) ?? this.field.sample(x, z);
  }

  /** 开始画这一帧；(x, z) = 人站的地方。 */
  begin(x: number, z: number): void {
    this.ox = x;
    this.oz = z;
    this.oy = this.ground(x, z);
    this.quads = 0;
    this.v = 0;
    this.fade = 1;
  }

  /** 画完：把这一帧写进网格。什么都没画就藏起来。 */
  end(): void {
    const used = this.quads * 4, count = Math.max(used, this.written);
    if (used === 0) return this.hide();
    // 上一帧画过、这一帧没用到的四边形缩成一个点。
    for (let i = used; i < count; i += 1) {
      this.positions[i * 3] = this.positions[i * 3 + 1] = this.positions[i * 3 + 2] = 0;
      this.colors[i * 4 + 3] = 0;
    }
    this.written = used;
    this.assets
      .writeRange(this.mesh, [
        { attribute: 'position', first: 0, values: this.positions.subarray(0, count * 3) },
        { attribute: 'uv', first: 0, values: this.uvs.subarray(0, count * 2) },
        { attribute: 'color', first: 0, values: this.colors.subarray(0, count * 4) },
      ])
      .unwrap();
    this.world.set(this.entity, Transform, { pos: [this.ox, this.oy, this.oz] }).unwrap();
    this.show(true);
  }

  hide(): void {
    this.quads = 0;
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

  /** 还放得下 n 个四边形吗。 */
  private room(n: number): boolean {
    if (this.quads + n <= CANVAS_QUADS) return true;
    this.dropped += n;
    return false;
  }

  private corner(x: number, y: number, z: number, u: number, v: number, c: Rgb, alpha: number): void {
    const i = this.v;
    this.v += 1;
    this.positions[i * 3] = x - this.ox;
    this.positions[i * 3 + 1] = y - this.oy;
    this.positions[i * 3 + 2] = z - this.oz;
    this.uvs[i * 2] = u;
    this.uvs[i * 2 + 1] = v;
    this.colors[i * 4] = c[0];
    this.colors[i * 4 + 1] = c[1];
    this.colors[i * 4 + 2] = c[2];
    this.colors[i * 4 + 3] = Math.min(1, Math.max(0, alpha * this.fade));
  }

  /** 正对镜头的面片：中心 (x, y, z)，宽 w 高 h，在屏幕平面里转 roll。mirror = 左右翻过来。 */
  sprite(cell: Cell, x: number, y: number, z: number, w: number, h: number, color: Rgb, alpha: number, roll = 0, mirror = false): void {
    if (alpha <= 0.004 || !this.room(1)) return;
    const c = Math.cos(roll), s = Math.sin(roll), [u0, v0, u1, v1] = mirror ? [cell.u1, cell.v0, cell.u0, cell.v1] : [cell.u0, cell.v0, cell.u1, cell.v1];
    // 屏幕平面里的 (右, 上) → 世界。
    const put = (sx: number, sy: number, u: number, v: number): void => {
      const right = sx * c - sy * s, up = sx * s + sy * c;
      this.corner(x - right, y + up * UP_Y, z + up * UP_Z, u, v, color, alpha);
    };
    put(-w / 2, -h / 2, u0, v1);
    put(w / 2, -h / 2, u1, v1);
    put(w / 2, h / 2, u1, v0);
    put(-w / 2, h / 2, u0, v0);
    this.quads += 1;
  }

  /** 站在 (x, y, z) 的人影：脚在底边，正对镜头，往镜头这边挪一点，免得下半截被地面切掉。 */
  figure(cell: Cell, x: number, y: number, z: number, size: number, color: Rgb, alpha: number, mirror: boolean): void {
    const half = size / 2, lift = half * 0.86, near = 0.35;
    this.sprite(cell, x, y + lift * UP_Y + TO_EYE[1] * near, z + lift * UP_Z + TO_EYE[2] * near, size, size, color, alpha, 0, mirror);
  }

  /** 平躺在地上的一块（贴着地形）：中心 (x, z)，长轴朝 (dirX, dirZ) 长 long，宽 wide。cols = 沿长度分几段。 */
  decal(cell: Cell, x: number, z: number, dirX: number, dirZ: number, long: number, wide: number, color: Rgb, alpha: number, cols = 1, lift = PATCH_LIFT): void {
    this.lane(cell, x - (dirX * long) / 2, z - (dirZ * long) / 2, dirX, dirZ, 0, long, wide / 2, cols, 1, lift, (_u, out) => {
      out.color = color;
      out.alpha = alpha;
    });
  }

  /**
   * 从 (x, z) 朝 (dirX, dirZ) 铺一条贴地的长条：从 from 米到 to 米，半宽 half。贴图沿长度铺满 0～1（按 from～to 算）。
   * look 给每一列的颜色、透明度（half 不为 0 时换掉半宽）；rows = 横着分几格（宽的地方要多分，坡上才贴得住）。
   */
  lane(cell: Cell, x: number, z: number, dirX: number, dirZ: number, from: number, to: number, half: number, cols: number, rows: number, lift: number, look: (u: number, out: RibbonPoint) => void): void {
    if (to - from < 0.02 || !this.room(cols * rows)) return;
    let p = this.a, q = this.b;
    const at = (k: number, out: RibbonPoint): void => {
      out.half = half;
      out.color = WHITE;
      out.alpha = 1;
      out.u = k;
      look(k, out);
    };
    at(0, p);
    for (let col = 0; col < cols; col += 1) {
      const k0 = col / cols, k1 = (col + 1) / cols, f0 = from + (to - from) * k0, f1 = from + (to - from) * k1;
      at(k1, q);
      if (p.alpha > 0.004 || q.alpha > 0.004) {
        for (let row = 0; row < rows; row += 1) {
          const s0 = (row / rows) * 2 - 1, s1 = ((row + 1) / rows) * 2 - 1;
          this.onGround(cell, x, z, dirX, dirZ, f0, s0 * p.half, lift, p, s0);
          this.onGround(cell, x, z, dirX, dirZ, f1, s0 * q.half, lift, q, s0);
          this.onGround(cell, x, z, dirX, dirZ, f1, s1 * q.half, lift, q, s1);
          this.onGround(cell, x, z, dirX, dirZ, f0, s1 * p.half, lift, p, s1);
          this.quads += 1;
        }
      }
      [p, q] = [q, p];
    }
  }

  private onGround(cell: Cell, x: number, z: number, dirX: number, dirZ: number, fwd: number, side: number, lift: number, p: RibbonPoint, s: number): void {
    const wx = x + fwd * dirX + side * dirZ, wz = z + fwd * dirZ - side * dirX;
    this.corner(wx, this.ground(wx, wz) + lift, wz, cell.u0 + (cell.u1 - cell.u0) * p.u, cell.v0 + (cell.v1 - cell.v0) * (0.5 + s / 2), p.color, p.alpha);
  }

  /** 贴着地形的一张圆图（血涡、地上的雾）：半径 radius，转了 turn 弧度，分成 n × n 格，四个角上碰不到圆的格子不画。flip = 左右翻过来（旋臂反着卷）。 */
  disc(cell: Cell, x: number, z: number, radius: number, turn: number, n: number, color: Rgb, alpha: number, lift = PATCH_LIFT, flip = false): void {
    if (alpha <= 0.004 || radius < 0.05 || !this.room(n * n)) return;
    const c = Math.cos(turn), s = Math.sin(turn), h = this.heights;
    const point = (i: number, j: number): [number, number] => {
      const px = ((i / n) * 2 - 1) * radius, pz = ((j / n) * 2 - 1) * radius;
      return [x + px * c - pz * s, z + px * s + pz * c];
    };
    // 每个格点只量一次地面高度：h 里存着上一排和这一排。
    const row = n + 1;
    for (let i = 0; i <= n; i += 1) h[i] = this.ground(...point(i, 0));
    for (let j = 0; j < n; j += 1) {
      for (let i = 0; i <= n; i += 1) h[row + i] = this.ground(...point(i, j + 1));
      for (let i = 0; i < n; i += 1) {
        const nx = Math.max(0, Math.abs((i + 0.5) / n - 0.5) - 0.5 / n) * 2, nz = Math.max(0, Math.abs((j + 0.5) / n - 0.5) - 0.5 / n) * 2;
        if (nx * nx + nz * nz >= 1) continue;
        for (const [di, dj] of SQUARE) {
          const [px, pz] = point(i + di, j + dj), u = (i + di) / n;
          this.corner(px, h[dj * row + i + di]! + lift, pz, cell.u0 + (cell.u1 - cell.u0) * (flip ? 1 - u : u), cell.v0 + (cell.v1 - cell.v0) * ((j + dj) / n), color, alpha);
        }
        this.quads += 1;
      }
      h.copyWithin(0, row, row * 2);
    }
  }

  /**
   * 贴着地形的环（浪、判定圆的边、贴地扫过的弧光）：edges 从里到外一圈一圈，相邻两圈之间铺一层。
   * from～to = 从哪个方位角画到哪个（弧度，0 = +Z，往 +X 转）；贴图沿圆周铺 wraps 遍；shade 给每个方位角上再乘多少透明度（k = 0～1，沿 from → to）。
   */
  ring(cell: Cell, x: number, z: number, edges: readonly RingEdge[], from: number, to: number, cols: number, wraps: number, shade: ((k: number) => number) | null = null): void {
    if (!this.room(cols * (edges.length - 1))) return;
    for (let col = 0; col < cols; col += 1) {
      const k0 = col / cols, k1 = (col + 1) / cols, a0 = from + (to - from) * k0, a1 = from + (to - from) * k1;
      const s0 = Math.sin(a0), c0 = Math.cos(a0), s1 = Math.sin(a1), c1 = Math.cos(a1), m0 = shade === null ? 1 : shade(k0), m1 = shade === null ? 1 : shade(k1);
      if (m0 <= 0.004 && m1 <= 0.004) continue;
      const u0 = cell.u0 + (cell.u1 - cell.u0) * k0 * wraps, u1 = cell.u0 + (cell.u1 - cell.u0) * k1 * wraps;
      for (let e = 0; e + 1 < edges.length; e += 1) {
        const p = edges[e]!, q = edges[e + 1]!, vp = cell.v0 + (cell.v1 - cell.v0) * (p.v ?? e / (edges.length - 1)), vq = cell.v0 + (cell.v1 - cell.v0) * (q.v ?? (e + 1) / (edges.length - 1));
        this.around(x, z, s0, c0, p, u0, vp, m0);
        this.around(x, z, s1, c1, p, u1, vp, m1);
        this.around(x, z, s1, c1, q, u1, vq, m1);
        this.around(x, z, s0, c0, q, u0, vq, m0);
        this.quads += 1;
      }
    }
  }

  /**
   * 贴地的一段弧光：和 ring 一样绕着 (x, z)，但每一列的角度、里外半径、颜色都由 look 给，所以能画两头尖的月牙和往外甩的弧。
   * 贴图从 k = 0（尾）铺到 k = 1（头）。
   */
  arc(cell: Cell, x: number, z: number, cols: number, look: (k: number, out: ArcPoint) => void): void {
    if (!this.room(cols)) return;
    let p = this.arcA, q = this.arcB;
    look(0, p);
    for (let col = 0; col < cols; col += 1) {
      look((col + 1) / cols, q);
      if (p.alpha > 0.004 || q.alpha > 0.004) {
        const u0 = cell.u0 + ((cell.u1 - cell.u0) * col) / cols, u1 = cell.u0 + ((cell.u1 - cell.u0) * (col + 1)) / cols;
        this.onArc(x, z, p, p.inner, u0, cell.v0);
        this.onArc(x, z, q, q.inner, u1, cell.v0);
        this.onArc(x, z, q, q.outer, u1, cell.v1);
        this.onArc(x, z, p, p.outer, u0, cell.v1);
        this.quads += 1;
      }
      [p, q] = [q, p];
    }
  }

  private onArc(x: number, z: number, p: ArcPoint, r: number, u: number, v: number): void {
    const wx = x + Math.sin(p.angle) * r, wz = z + Math.cos(p.angle) * r;
    this.corner(wx, this.ground(wx, wz) + p.lift, wz, u, v, p.color, p.alpha);
  }

  private around(x: number, z: number, s: number, c: number, e: RingEdge, u: number, v: number, m: number): void {
    const wx = x + s * e.r, wz = z + c * e.r;
    this.corner(wx, this.ground(wx, wz) + e.lift, wz, u, v, e.color, e.alpha * m);
  }

  /**
   * 空中的带子：at 给第 k（0～1）处的点。宽的那一面永远朝着镜头，所以从哪边看都是一条带子，不会侧过去变成一条线。
   */
  ribbon(cell: Cell, cols: number, at: (k: number, out: RibbonPoint) => void): void {
    if (!this.room(cols)) return;
    let p = this.a, q = this.b;
    at(0, p);
    let lx = 0, ly = 0, lz = 0, started = false;
    for (let col = 0; col < cols; col += 1) {
      at((col + 1) / cols, q);
      // 宽度方向 = 走向 × 朝镜头。
      const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z;
      let nx = dy * TO_EYE[2] - dz * TO_EYE[1], ny = dz * TO_EYE[0] - dx * TO_EYE[2], nz = dx * TO_EYE[1] - dy * TO_EYE[0];
      const long = Math.hypot(nx, ny, nz);
      if (long < 1e-6) [nx, ny, nz] = started ? [lx, ly, lz] : [1, 0, 0];
      else [nx, ny, nz] = [nx / long, ny / long, nz / long];
      if (!started) [lx, ly, lz] = [nx, ny, nz];
      if (p.alpha > 0.004 || q.alpha > 0.004) {
        const v0 = cell.v0, v1 = cell.v1, u0 = cell.u0 + (cell.u1 - cell.u0) * p.u, u1 = cell.u0 + (cell.u1 - cell.u0) * q.u;
        this.corner(p.x - lx * p.half, p.y - ly * p.half, p.z - lz * p.half, u0, v0, p.color, p.alpha);
        this.corner(q.x - nx * q.half, q.y - ny * q.half, q.z - nz * q.half, u1, v0, q.color, q.alpha);
        this.corner(q.x + nx * q.half, q.y + ny * q.half, q.z + nz * q.half, u1, v1, q.color, q.alpha);
        this.corner(p.x + lx * p.half, p.y + ly * p.half, p.z + lz * p.half, u0, v1, p.color, p.alpha);
        this.quads += 1;
      }
      [lx, ly, lz] = [nx, ny, nz];
      started = true;
      [p, q] = [q, p];
    }
  }

  /** 四个角随便给的一片（剑影、刃光）：a、b 是贴图左边的上、下角，c、d 是右边的下、上角。 */
  sheet(cell: Cell, a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb, alpha: number, u0 = 0, u1 = 1, farColor = color, farAlpha = alpha): void {
    if ((alpha <= 0.004 && farAlpha <= 0.004) || !this.room(1)) return;
    const l = cell.u0 + (cell.u1 - cell.u0) * u0, r = cell.u0 + (cell.u1 - cell.u0) * u1;
    this.corner(a[0], a[1], a[2], l, cell.v0, color, alpha);
    this.corner(b[0], b[1], b[2], l, cell.v1, color, alpha);
    this.corner(c[0], c[1], c[2], r, cell.v1, farColor, farAlpha);
    this.corner(d[0], d[1], d[2], r, cell.v0, farColor, farAlpha);
    this.quads += 1;
  }

  /** 一小块石头：正对镜头的四边形，四个角长短不一（shape 决定样子，turn = 转到哪了）。 */
  chip(x: number, y: number, z: number, size: number, turn: number, shape: number, color: Rgb, alpha: number): void {
    if (alpha <= 0.004 || !this.room(1)) return;
    const u = (CELLS.solid.u0 + CELLS.solid.u1) / 2, v = (CELLS.solid.v0 + CELLS.solid.v1) / 2;
    for (let i = 0; i < 4; i += 1) {
      const a = turn + (i + 0.5 * hash2(shape, i)) * (TAU / 4), r = size * (0.55 + 0.55 * hash2(shape + 7, i)), up = Math.sin(a) * r;
      this.corner(x - Math.cos(a) * r, y + up * UP_Y, z + up * UP_Z, u, v, color, alpha);
    }
    this.quads += 1;
  }

  /** 一片菱形（草屑、雾刃碎片）：中心、沿 (ax, ay, az) 的半长、垂直于它又朝着镜头的半宽；纯色。 */
  shard(x: number, y: number, z: number, ax: number, ay: number, az: number, half: number, color: Rgb, alpha: number, tail = alpha): void {
    if ((alpha <= 0.004 && tail <= 0.004) || !this.room(1)) return;
    let nx = ay * TO_EYE[2] - az * TO_EYE[1], ny = az * TO_EYE[0] - ax * TO_EYE[2], nz = ax * TO_EYE[1] - ay * TO_EYE[0];
    const long = Math.hypot(nx, ny, nz) || 1, k = half / long;
    nx *= k;
    ny *= k;
    nz *= k;
    const u = (CELLS.solid.u0 + CELLS.solid.u1) / 2, v = (CELLS.solid.v0 + CELLS.solid.v1) / 2, mid = (alpha + tail) / 2;
    this.corner(x + ax, y + ay, z + az, u, v, color, alpha);
    this.corner(x + nx, y + ny, z + nz, u, v, color, mid);
    this.corner(x - ax, y - ay, z - az, u, v, color, tail);
    this.corner(x - nx, y - ny, z - nz, u, v, color, mid);
    this.quads += 1;
  }
}

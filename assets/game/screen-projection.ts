/**
 * 世界坐标 ↔ 屏幕坐标（纯函数，可单测）。
 *  - createProjector：世界 → 屏幕。HUD 的头顶标签和伤害飘字是 DOM 画的，需要知道角色在屏幕上的位置；
 *  - screenToGround：屏幕 → 地面。按住鼠标左键“朝指针走”时，要知道指针指着地上的哪一点。
 * 两者都只用镜头的位置、看向的点、视角和画面宽高比自己算，不依赖渲染器。
 */

export type Point3 = readonly [number, number, number];

export interface CameraPose {
  readonly eye: Point3;
  readonly look: Point3;
  /** 竖直方向的视角（弧度）。 */
  readonly fovY: number;
  /** 画面宽 ÷ 高。 */
  readonly aspect: number;
}

export interface ScreenPoint {
  /** 0～1，左上角为原点。 */
  sx: number;
  sy: number;
  /** 离镜头的距离（米）。 */
  dist: number;
  /** 在镜头前方。 */
  front: boolean;
  /** 在镜头前方并且落在画面里。 */
  onScreen: boolean;
}

export interface Projector {
  (x: number, y: number, z: number): ScreenPoint;
  /** 这个换算用的是哪个镜头（createProjector 会带上；手写的假换算可以没有）。小地图的视野框靠它知道镜头在看哪一块。 */
  readonly pose?: CameraPose;
}

/** 镜头的三个单位方向：前、右、上（右手系：右 = 前 × 世界上方，上 = 右 × 前）。 */
export interface CameraBasis {
  readonly forward: Point3;
  readonly right: Point3;
  readonly up: Point3;
}

export function cameraBasis(pose: CameraPose): CameraBasis {
  let fx = pose.look[0] - pose.eye[0], fy = pose.look[1] - pose.eye[1], fz = pose.look[2] - pose.eye[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  let rx = -fz, rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  return { forward: [fx, fy, fz], right: [rx, 0, rz], up: [-rz * fy, rz * fx - rx * fz, rx * fy] };
}

export function createProjector(pose: CameraPose): Projector {
  const { forward, right, up } = cameraBasis(pose);
  const tan = Math.tan(pose.fovY / 2);
  const project = (x: number, y: number, z: number): ScreenPoint => {
    const dx = x - pose.eye[0], dy = y - pose.eye[1], dz = z - pose.eye[2];
    const depth = dx * forward[0] + dy * forward[1] + dz * forward[2];
    const dist = Math.hypot(dx, dy, dz);
    if (depth <= 0.05) return { sx: 0.5, sy: 0.5, dist, front: false, onScreen: false };
    const sx = 0.5 + (dx * right[0] + dz * right[2]) / (depth * tan * pose.aspect) / 2;
    const sy = 0.5 - (dx * up[0] + dy * up[1] + dz * up[2]) / (depth * tan) / 2;
    return { sx, sy, dist, front: true, onScreen: sx >= 0 && sx <= 1 && sy >= 0 && sy <= 1 };
  };
  return Object.assign(project, { pose });
}

/**
 * 屏幕上的一点（sx, sy 为 0～1，左上角为原点）沿视线打到高度为 planeY 的水平面上，落在哪。
 * 视线不朝下（打不到地面）时返回 null。和 createProjector 互为逆运算。
 */
export function screenToGround(pose: CameraPose, sx: number, sy: number, planeY: number): { x: number; z: number } | null {
  const { forward, right, up } = cameraBasis(pose);
  const tan = Math.tan(pose.fovY / 2);
  const a = (sx * 2 - 1) * tan * pose.aspect;
  const b = (1 - sy * 2) * tan;
  const dx = forward[0] + right[0] * a + up[0] * b;
  const dy = forward[1] + right[1] * a + up[1] * b;
  const dz = forward[2] + right[2] * a + up[2] * b;
  if (dy > -1e-4) return null;
  const t = (planeY - pose.eye[1]) / dy;
  if (t <= 0) return null;
  return { x: pose.eye[0] + dx * t, z: pose.eye[2] + dz * t };
}

/**
 * 画面四角落在高度为 planeY 的地面上的位置：[x, z] × 4，依次是左上、右上、右下、左下。
 * 有哪个角看不到地面（镜头太平）就返回 null。
 */
export function viewGroundCorners(pose: CameraPose, planeY: number): number[] | null {
  const corners: number[] = [];
  for (const [sx, sy] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
    const hit = screenToGround(pose, sx, sy, planeY);
    if (hit === null) return null;
    corners.push(hit.x, hit.z);
  }
  return corners;
}

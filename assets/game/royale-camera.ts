/**
 * 暗黑破坏神 4 式的镜头：固定角度从高处斜着往下看，永远不转。
 *  - 水平朝向固定看向 +Z（北），和“北朝上”的小地图一致；俯角约 57°；视角收窄，看起来接近等距视图；
 *  - 镜头只做两件事：平滑地跟着目标走、滚轮在一个范围里拉远拉近；鼠标不转镜头，指针永远是自由的；
 *  - 镜头位置 = 注视点 + 固定偏移，所以无论怎么跟、怎么缩放，角度都不变。
 * 跟谁（“自己”是几号见 self-id.ts）：自己活着就跟自己；自己死了先看完倒地（约 1.5 秒，等结算界面盖满），再跟杀死自己的人（或离得最近的幸存者）；
 * 正在看的人也死了，就接着看杀死他的人（或离他最近的幸存者）；比赛结束跟冠军（自己正好是最后倒下的那个，也先看完自己倒地）。
 * 新目标太远就直接切过去（JUMP_DISTANCE），不横穿地图。观战时角度同样不变。
 * 这里只有计算，真正把结果写进镜头实体的是 royale.pack.ts。
 *
 * 方向约定（引擎是右手系、+Y 朝上）：镜头看向 +Z 时，屏幕右边是世界的 -X，屏幕上方是 +Z。
 * 所以“往屏幕右走”= 往 -X 走。SCREEN_RIGHT / SCREEN_UP 就是这两个方向，输入换算只认它们。
 */
import { TICKS_PER_SECOND } from '../sim/config.ts';
import type { Fighter, MatchState } from '../sim/types.ts';
import { selfId } from './self-id.ts';

/** 竖直视角：收窄到 30°，配合较远的距离，透视变形很小。 */
export const CAMERA_FOV = (30 * Math.PI) / 180;
/** 俯角：镜头视线和地面的夹角。 */
export const CAMERA_PITCH = (57 * Math.PI) / 180;
/** 镜头水平朝向（模拟层的角度约定：0 = 朝 +Z）。固定不变，HUD 的小地图也用它。 */
export const CAMERA_YAW_SIM = 0;
/**
 * 镜头距离（米）：默认 / 滚轮拉到最近 / 滚轮拉到最远。候选表和选它的理由见 docs/camera-and-minimap.md。
 *   距离  画面中央看到的地面（16:9，宽 × 深）  主角占画面高度
 *    21        21.1 × 14.6 米                    9.2%   ← 以前的默认；现在是“拉到最近”，想看清换装就滚到这里
 *    36        35.4 × 24.5 米                    5.4%   ← 默认：宽度是以前的 1.7 倍，面积 2.8 倍
 *    48        46.9 × 32.4 米                    4.0%   ← 最远：宽度是以前默认的 2.2 倍
 * 改这三个数时要一起核对：阴影距离和雾（environment.ts 的 LOOK）、怪物身体池（monster-view.ts 的 MONSTER_BODY_POOL）、
 * 风暴边界的弧长、压暗的地面铺多远（storm-ground.ts、circle-view.ts）、掉落物打光范围（glow-lights.ts）、标签的远近淡化（assets/ui/hud-format.ts）。
 */
export const DEFAULT_DISTANCE = 36;
export const MIN_DISTANCE = 21;
export const MAX_DISTANCE = 48;
/** 滚轮每格改变多少米：从默认往外 4 格到最远，往里 5 格到最近。 */
const ZOOM_STEP = 3;
/** 注视点在目标脚底以上多高（大约腰部）。 */
const TARGET_HEIGHT = 1.0;
/** 跟随和缩放的平滑系数（越大越紧）。 */
const FOLLOW = 9;
const ZOOM_FOLLOW = 10;
/** 正在看的人死后，镜头再停留这么多步（看完倒地动作）才换人。自己倒下时结算界面 1 秒开始浮现、约 1.3 秒盖满（hud.ui.css 的 .result）：要等它盖满，不然看得见镜头飞走。 */
export const SPECTATE_DELAY_TICKS = Math.round(TICKS_PER_SECOND * 1.5);
/** 换人时新目标离现在看的地方超过这么多米就直接切过去，不一路飞（飞过去要扫过大半张地图，又晃又花）。 */
export const JUMP_DISTANCE = 40;

/** 屏幕右方 / 上方在世界水平面（x, z）上的方向。 */
export const SCREEN_RIGHT = { x: -1, z: 0 } as const;
export const SCREEN_UP = { x: 0, z: 1 } as const;

export interface CameraRig {
  /** 当前（已平滑）的镜头距离和滚轮想要的距离。 */
  distance: number;
  distanceGoal: number;
  eye: [number, number, number];
  look: [number, number, number];
  /** 下一帧直接跳到目标位置（开局 / 重开时用）。 */
  snap: boolean;
  /** 当前跟着的玩家 id。 */
  targetId: number;
}

/** 镜头相对注视点的偏移：在目标的南边（-Z）上方，所以视线朝北（+Z）往下。 */
export function cameraOffset(distance: number): [number, number, number] {
  return [0, Math.sin(CAMERA_PITCH) * distance, -Math.cos(CAMERA_PITCH) * distance];
}

export function createCameraRig(): CameraRig {
  return { distance: DEFAULT_DISTANCE, distanceGoal: DEFAULT_DISTANCE, eye: cameraOffset(DEFAULT_DISTANCE), look: [0, 0, 0], snap: true, targetId: selfId() };
}

/** 镜头抖动：古龙砸地 / 落地 / 怒吼、主角打出或挨到重的一下时轻轻抖一下（多重见 impact.ts），越远越轻，最远 SHAKE_REACH 米。只平移镜头，不改注视点的跟随逻辑，也不影响操作。 */
export const SHAKE_REACH = 34;
export interface CameraShake {
  /** 什么时候开始的（画面时间，秒）、多久抖完、最多偏多少米。 */
  at: number;
  seconds: number;
  size: number;
}
export function startShake(shake: CameraShake, now: number, size: number, seconds: number, away: number): void {
  const felt = size * Math.max(0, 1 - away / SHAKE_REACH);
  // 正抖着更重的一下时，不被轻的顶掉。
  if (felt <= 0.005 || (now - shake.at < shake.seconds && shake.size * (1 - (now - shake.at) / shake.seconds) > felt)) return;
  shake.at = now;
  shake.size = felt;
  shake.seconds = seconds;
}
/** 这一刻镜头偏多少（米，屏幕左右 / 竖直）；没在抖是 [0, 0]。 */
export function shakeOffset(shake: CameraShake, now: number): readonly [number, number] {
  const t = (now - shake.at) / shake.seconds;
  if (!(t >= 0 && t < 1)) return [0, 0];
  const a = shake.size * (1 - t) ** 2, s = now - shake.at;
  return [a * 0.6 * Math.sin(s * 61), a * Math.cos(s * 74)];
}

/**
 * 这一帧镜头真正摆在哪：跟随的位置 + 抖动（整体平移）+ 推近 pull 成（沿视线凑近注视点，rig 的距离不动，滚轮不受影响）。
 * 画面、鼠标点地面、头顶标签的投影都用它给的这一份。
 */
export function framedView(rig: CameraRig, shake: readonly [number, number], pull: number): { eye: [number, number, number]; look: [number, number, number] } {
  const look: [number, number, number] = [rig.look[0] + shake[0], rig.look[1] + shake[1], rig.look[2]];
  const at = (axis: 0 | 1 | 2): number => look[axis] + (rig.eye[axis] - rig.look[axis]) * (1 - pull);
  return { eye: [at(0), at(1), at(2)], look };
}

/** 开局 / 重开：距离回到默认，下一帧直接跳到目标身上。 */
export function resetCamera(rig: CameraRig): void {
  rig.distance = DEFAULT_DISTANCE;
  rig.distanceGoal = DEFAULT_DISTANCE;
  rig.snap = true;
}

/** 画面四角之外再多算这么多米（地形起伏、影子、怪物体型）。 */
const VISIBLE_MARGIN = 6;

/** 镜头比注视点所在的地面高多少（注视点在腰部，所以要加回 TARGET_HEIGHT）。 */
const cameraHeight = (distance: number): number => Math.sin(CAMERA_PITCH) * distance + TARGET_HEIGHT;

/**
 * 画面里能看到的地面，离注视点最远有多少米（已含余量）。最远的是画面上方的两个角。
 * distance = 当前镜头距离，aspect = 画面宽 ÷ 高。怪物“画面外不更新”和头顶标签的粗筛都用它，
 * 所以超宽屏、拉远镜头时范围会自动变大，不会出现角落里的怪不显示。
 */
export function visibleGroundRadius(distance: number, aspect: number): number {
  const half = CAMERA_FOV / 2;
  const height = cameraHeight(distance);
  // 画面上边缘那条视线和地面的夹角。
  const edge = CAMERA_PITCH - half;
  const north = height / Math.tan(edge) - Math.cos(CAMERA_PITCH) * distance;
  const depth = (height / Math.sin(edge)) * Math.cos(half);
  const halfWidth = depth * Math.tan(half) * Math.max(0.1, aspect);
  return Math.hypot(north, halfWidth) + VISIBLE_MARGIN;
}

/** 画面上下边缘看到的地面，离注视点往北（+Z，画面上方）、往南（-Z，画面下方）各多少米（不含余量）。和画面多宽无关。 */
export function visibleGroundDepth(distance: number): { north: number; south: number } {
  const half = CAMERA_FOV / 2;
  const height = cameraHeight(distance);
  const back = Math.cos(CAMERA_PITCH) * distance;
  return { north: height / Math.tan(CAMERA_PITCH - half) - back, south: back - height / Math.tan(CAMERA_PITCH + half) };
}

/** 拉到最远时画面上下边缘外各留一圈余量：镜头永远不转，所以这条横着的长带子以外的东西，不管屏幕多宽都不可能进画面。 */
const FAR_DEPTH = visibleGroundDepth(MAX_DISTANCE);
const VIEW_NORTH = FAR_DEPTH.north + VISIBLE_MARGIN;
const VIEW_SOUTH = FAR_DEPTH.south + VISIBLE_MARGIN;

/**
 * 地上的一点（dx, dz = 相对注视点）可不可能在画面里：离注视点 range 米以内（range 用 visibleGroundRadius 算），并且在上面说的那条横带子里。
 * 画面是横着的长方形，只按圆来筛的话，圆的上下两大块其实都在画面外；屏幕越宽、镜头越远，白算的越多。
 */
export function inGroundView(dx: number, dz: number, range: number): boolean {
  return dz < VIEW_NORTH && dz > -VIEW_SOUTH && dx * dx + dz * dz < range * range;
}

/** 镜头该跟谁（见文件开头的规则）。current = 现在跟着的人，尽量不来回换；afterEnd = 比赛结束后过了多少秒（结束后 state.tick 不再走，“刚死”要靠它接着算）。 */
export function chooseCameraTarget(state: MatchState, current: number, afterEnd = 0): number {
  const me = selfId(), self = state.fighters[me];
  if (self === undefined) return me;
  const justDied = (f: Fighter): boolean => !f.alive && f.deathTick >= 0 && state.tick - f.deathTick + afterEnd * TICKS_PER_SECOND < SPECTATE_DELAY_TICKS;
  if (state.phase === 'finished' && state.winnerId >= 0) return current === me && justDied(self) ? me : state.winnerId;
  if (self.alive) return me;
  // 正在看的人（一开始就是自己）：还活着就不换；刚死就先停一会儿。
  const watched = state.fighters[current] ?? self;
  if (watched.alive) return watched.id;
  if (justDied(watched)) return watched.id;
  // 换人：优先杀死他的人，其次离他最近的幸存者（镜头不会横跨整张地图）。
  const killer = state.fighters.find((f) => f.alive && f.name === watched.killedBy);
  if (killer !== undefined) return killer.id;
  let best = watched.id;
  let bestDistance = Infinity;
  for (const f of state.fighters) {
    if (!f.alive) continue;
    const d = Math.hypot(f.x - watched.x, f.z - watched.z);
    if (d < bestDistance) {
      bestDistance = d;
      best = f.id;
    }
  }
  return best;
}

/**
 * 推进一帧。(tx, ty, tz) = 目标脚底位置；wheel = 这一帧的滚轮格数（正 = 往后滚 = 拉远）。
 * 注视点平滑追向目标，镜头位置始终 = 注视点 + 固定偏移（角度不变）。
 */
export function stepCamera(rig: CameraRig, tx: number, ty: number, tz: number, dt: number, wheel: number): void {
  if (wheel !== 0) rig.distanceGoal = Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, rig.distanceGoal + wheel * ZOOM_STEP));
  const followK = rig.snap ? 1 : 1 - Math.exp(-FOLLOW * dt);
  const zoomK = rig.snap ? 1 : 1 - Math.exp(-ZOOM_FOLLOW * dt);
  rig.distance += (rig.distanceGoal - rig.distance) * zoomK;
  const target = [tx, ty + TARGET_HEIGHT, tz] as const;
  const offset = cameraOffset(rig.distance);
  for (let axis = 0; axis < 3; axis += 1) {
    rig.look[axis] = rig.look[axis]! + (target[axis]! - rig.look[axis]!) * followK;
    rig.eye[axis] = rig.look[axis]! + offset[axis]!;
  }
  rig.snap = false;
}

/**
 * 龙眠王座地标“场地外那一圈立体构件”摆在哪（纯数字，不碰引擎）：王座、宝藏堆、六座断拱、四座方尖碑。
 * 代码拼的占位地标（landmark.ts）和美术套件（env.throne_landmark，由 env-plan-landmark.ts 摆）共用这一份，
 * 所以套件到货换上模型以后，每个构件还在原来的位置上。
 *
 * 坐标都相对王庭中心：+Z 是正北（画面上方），方位角 a 从正北起、朝 +X 转（镜头从南往北看，+X 在画面左边）。
 */
import { MAP_RADIUS } from '../sim/config.ts';
import { RING_ARENA } from './terrain-mesh.ts';

/** 王庭的半径（米）= 规则层的首领场地半径。 */
export const ARENA = RING_ARENA * MAP_RADIUS;
/** 场地外的立体构件离圆心最近也有这么远（米）：都在首领的活动范围之外。 */
export const THRONE_CLEARANCE = ARENA + 0.5;
/** 王座（正北）最高点的上限（米）。它在场地北边，只会挡住更北的一小条地面。 */
export const THRONE_MAX_HEIGHT = 10;

/** 六座断拱离圆心的距离、两根拱墩的间距（米）。 */
export const ARCH_COUNT = 6;
export const ARCH_RADIUS = ARENA + 5;
export const ARCH_HALF = 3.4;
/** 四座方尖碑离圆心的距离、碑身的高度和上下半径（米）。 */
export const OBELISK_COUNT = 4;
export const OBELISK_RADIUS = ARENA + 2.5;
export const OBELISK = { height: 5.4, base: 0.9, top: 0.45 } as const;
/** 王座台基正中离圆心的距离（米）；三级台基各自的（宽, 深）；靠背正中离圆心的距离。 */
export const THRONE_RADIUS = ARENA + 6.5;
export const THRONE_STEPS: readonly (readonly [number, number])[] = [[12, 5], [9.4, 3.8], [7, 2.6]];
export const THRONE_BACK = THRONE_RADIUS + THRONE_STEPS[0]![1] / 2 - 0.7;
/** 三级台基垒完以后的高度（米）。 */
export const THRONE_FLOOR = 1.5;
/** 占位构件往地下埋这么深（米）：场地外的地面开始有一点起伏，埋一截才不会悬空。 */
export const SINK = 0.6;

/**
 * 方位角 a 的构件是不是在南半圈（镜头这一侧）。镜头从南往北俯视，高 h 的东西会挡住它北边约 0.65 × h 米的地面，
 * 所以南半圈的占位构件都做矮（断的），保证被挡住的那一条地面仍然在首领场地以外（world-look.test 守着）。
 */
export const southern = (a: number): boolean => Math.cos(a) < -0.1;

/**
 * 美术模型的断拱左右不对称（一边的拱墩是断的）。只绕圆心转的话，断口全朝同一个方向；
 * 后一半（画面右边那三座）再转 180 度，左右就对称了（制作人 2026-12-24 定）。占位的断拱两边一样，不受影响。
 */
const archFlip = (i: number): number => (i >= ARCH_COUNT / 2 ? Math.PI : 0);

/** 第 i 座断拱的方位角（弧度）。 */
export const archAngle = (i: number): number => ((i + 0.5) / ARCH_COUNT) * Math.PI * 2;
/** 第 i 座方尖碑的方位角（弧度）：四个斜角。 */
export const obeliskAngle = (i: number): number => (i / OBELISK_COUNT) * Math.PI * 2 + Math.PI / 4;

/** 第 i 座方尖碑的位置和占位碑身的高度（南边两座是断的）。 */
export function obelisk(i: number): { height: number; x: number; z: number } {
  const a = obeliskAngle(i);
  return { height: southern(a) ? OBELISK.height * 0.5 : OBELISK.height, x: Math.sin(a) * OBELISK_RADIUS, z: Math.cos(a) * OBELISK_RADIUS };
}

/**
 * 美术模型的宝藏堆摆在哪（相对王庭中心，米）：王座台基朝场地一侧的右前角外（画面上看在王座的右下方）。
 * 规格里它是一堆、直径 5 米；占位那两小堆的位置（台基正前方）放不下它——那里离净空线只有 3.5 米宽，直径 5 米的一堆会伸进首领场地。
 * 这个位置上，直径 5 米的一堆离圆心最近也有 31 米多（净空线 30.5）。
 */
export const HOARD_SPOT: readonly [number, number] = [-7.2, THRONE_RADIUS - 2.9];

/**
 * 占位地标可以单独拿掉的构件（美术模型接管哪个，占位就不画哪个）：
 * throne = 王座（台基、座、靠背、冠齿、两侧的石柱，连靠背上发光的余烬宝石）；hoard = 两堆宝藏；
 * arch0～5 = 六座断拱；obelisk0～3 = 四座方尖碑（连碑身上发光的符文带）。
 */
export type LandmarkPartId = 'throne' | 'hoard' | `arch${number}` | `obelisk${number}`;
/** 全部构件，按占位里画的先后。 */
export const LANDMARK_PARTS: readonly LandmarkPartId[] = [
  'throne',
  'hoard',
  ...Array.from({ length: ARCH_COUNT }, (_, i): LandmarkPartId => `arch${i}`),
  ...Array.from({ length: OBELISK_COUNT }, (_, i): LandmarkPartId => `obelisk${i}`),
];

/** 美术模型的一处摆放：顶替占位的哪个构件、摆在哪（相对王庭中心）、转向（弧度；模型按约定脸朝 +Z，这里都转成脸朝圆心，只有后三座断拱背朝圆心，见 archFlip）。 */
export interface LandmarkSpot {
  readonly part: LandmarkPartId;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

/** 某一类构件的全部摆放（按序号）。 */
export function landmarkSpots(kind: 'throne' | 'hoard' | 'arch' | 'obelisk'): LandmarkSpot[] {
  if (kind === 'throne') return [{ part: 'throne', x: 0, z: THRONE_RADIUS, yaw: Math.PI }];
  if (kind === 'hoard') return [{ part: 'hoard', x: HOARD_SPOT[0], z: HOARD_SPOT[1], yaw: Math.atan2(HOARD_SPOT[0], HOARD_SPOT[1]) + Math.PI }];
  if (kind === 'arch') {
    return Array.from({ length: ARCH_COUNT }, (_, i): LandmarkSpot => {
      const a = archAngle(i);
      return { part: `arch${i}`, x: Math.sin(a) * ARCH_RADIUS, z: Math.cos(a) * ARCH_RADIUS, yaw: a + Math.PI + archFlip(i) };
    });
  }
  return Array.from({ length: OBELISK_COUNT }, (_, i): LandmarkSpot => {
    const a = obeliskAngle(i);
    return { part: `obelisk${i}`, x: Math.sin(a) * OBELISK_RADIUS, z: Math.cos(a) * OBELISK_RADIUS, yaw: a + Math.PI };
  });
}

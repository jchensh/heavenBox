/**
 * “树挡住人就开个洞”的公式和形状参数（纯函数，不碰引擎）。
 *
 * 想象从人的身体中点到镜头拉一根管子：管子里的叶子和枝干按网点抽掉大部分（看起来是半透明），管子边上由稀到密过渡，管子外面原样。
 * 有两种东西在管子里也不动：
 *  - 人背后再远一点的和身边的——不然人会像站在一个被挖空的树坑里。“前后”是把人当成一块面朝镜头立着的纸板来分的（顺着视线从纸板往镜头走多少米），
 *    不是按离身体中点多远：那样算的话，贴着小腿前面的叶子会被当成“在人身后”而留下来；
 *    紧贴背后的那一小段（水平不到 0.9 米）也抽：人站在树冠底下时，同一棵树的前半边没了、后半边还在，头顶上会飘着几团黑叶子；
 *  - 贴地的（脚底往上 floor 米以内的）——树根和树干底部要留着，碰撞圆就在那里，抽掉了玩家会莫名其妙撞上“看不见的东西”。
 *    只留朝外的那一面：树干是空心的，前面的皮抽掉以后会看见里面背光的内壁，黑乎乎一个坑，所以内壁一直抽到底、直接看见地面。
 *
 * 画面上真正算的是着色器 assets/materials/tree-fade.wgsl 里的 cutBy；这里是一模一样的一份，给测试在 CPU 上核对“人有没有露出来”。
 * 数值（FADE_SHAPE）只有这一处，着色器从材质参数里读，改数值不用重新编着色器。
 */
import { FIGHTER_RADIUS } from '../sim/config.ts';

export const FADE_SHAPE = {
  /** 管子外面的过渡带有多宽（米）。窄于 0.7 米能看出一个圆圈的边，太宽旁边的树也跟着糊。 */
  soft: 0.8,
  /** 最稀的地方还留几成网点：留一点才看得出“这里有棵树”，不是凭空缺了一块；0.15 时瘦一点的橡树几乎整棵没了，0.35 时阴影里的人又看不清。 */
  minOpacity: 0.2,
  /** 从哪里开始抽 / 抽满（米，顺着视线，从身体中间那个立面量起，负数 = 背后）。-1.6 折合水平 0.87 米：够清掉头顶那几团叶子，又够不着背后隔着碰撞圆的另一棵树的树干。 */
  aheadStart: -1.6,
  aheadEnd: -0.6,
  /** 脚底往上多少米以内不抽，再往上多少米抽满。 */
  floor: 0.5,
  rise: 0.4,
} as const;

/** 角色的身高（米）；战士模型和占位木偶都是 1.8 上下。 */
export const FIGHTER_HEIGHT = 1.8;
/** 镜头跟着的那个人，洞开得比一般人大一圈（米）：他是玩家一直盯着的，走动时周围也要看得见。身体只要 0.9 米就全露出来，再大就是白白多抽掉树。 */
export const PRIMARY_RADIUS = 1.2;
/** 洞的半径上限（米）：再大就不是“开个洞”，而是整棵树没了。 */
export const MAX_RADIUS = 2.6;

/** 高 height 米、身体半径 bodyRadius 米的东西，要开多大的洞才整个露出来（按俯角 57° 推的：斜着看，身高只算约一半）。 */
export function fadeRadius(height: number, bodyRadius: number): number {
  return Math.min(MAX_RADIUS, 0.27 * height + 0.84 * bodyRadius + 0.2);
}
/** 一般角色的洞有多大。 */
export const FIGHTER_FADE_RADIUS = fadeRadius(FIGHTER_HEIGHT, FIGHTER_RADIUS);

/** 交给材质的一个保护点。 */
export interface FadePoint {
  /** 身体中点。 */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  /** 这个高度以下不抽。 */
  readonly floorY: number;
  /** 淡入淡出的进度，0～1。 */
  readonly strength: number;
}

function smoothstep(from: number, to: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** 一个保护点把 (px, py, pz) 处的树抽掉多少（0 = 不动，1 = 抽到最稀）。和着色器里的 cutBy 逐项一致。inner = 看到的是树干内壁 / 叶子背面。 */
export function cutBy(px: number, py: number, pz: number, point: FadePoint, eye: readonly [number, number, number], inner = false): number {
  if (point.strength <= 0) return 0;
  const ex = eye[0] - point.x, ey = eye[1] - point.y, ez = eye[2] - point.z;
  const far = Math.max(Math.hypot(ex, ey, ez), 1e-4);
  const ax = ex / far, ay = ey / far, az = ez / far;
  const rx = px - point.x, ry = py - point.y, rz = pz - point.z;
  const along = rx * ax + ry * ay + rz * az;
  const away = Math.hypot(rx - ax * along, ry - ay * along, rz - az * along);
  const flat = Math.max(Math.hypot(ex, ez), 1e-4);
  const ahead = ((rx * ex + rz * ez) / flat) * (far / flat);
  const side = 1 - smoothstep(point.radius, point.radius + FADE_SHAPE.soft, away);
  const front = smoothstep(FADE_SHAPE.aheadStart, FADE_SHAPE.aheadEnd, ahead);
  const above = inner ? 1 : smoothstep(point.floorY, point.floorY + FADE_SHAPE.rise, py);
  return point.strength * side * front * above;
}

/** 全部保护点合起来，(px, py, pz) 处的树还留几成（1 = 原样，FADE_SHAPE.minOpacity = 最稀）。 */
export function keepAt(px: number, py: number, pz: number, points: readonly FadePoint[], eye: readonly [number, number, number]): number {
  let cut = 0;
  for (const point of points) cut = Math.max(cut, cutBy(px, py, pz, point, eye));
  return 1 - cut * (1 - FADE_SHAPE.minOpacity);
}

/**
 * 只给量画面用的调试消息，正式玩法没有入口（和 showcase-message.ts 一样不是玩法协议的一部分）：
 *   ?probe=1          → 引擎每帧把画面里的角色、怪、掉落物“在屏幕的哪里”报出来（ProbeReport），HUD 原样放到页面上给量数工具读
 *   ?probe=1&dist=N   → 另外把镜头固定在 N 米（21～48，和滚轮的范围一样）；展台各档本来各有各的距离，量“默认镜头”和“最远”时用它统一
 * 默认关：网址不带 probe=1 时 HUD 不发请求，引擎一条都不报，镜头也不动。
 * 量数工具截图的那一下还会让对局“停住”（hold）：截图要一两百毫秒，人和怪在走的话，报来的位置和拍到的画面就对不上了。
 * 停住只是那几百毫秒不往下走规则，位置全停在上一步，动作和特效照常播；松开以后接着走，对局结果不受影响。
 * 用它的是 tools/readability.mjs（量“活的东西比脚下的地面亮多少”）。
 */

/**
 * HUD → 引擎：打开报位置；distance = 镜头固定在几米，null = 不管镜头。每一局发一次（展台摆好之后）。
 * hold = true：对局先停住（量数工具截图前发），false 或不带 = 照常走。每条请求都会重新定一次停不停。
 */
export interface ProbeRequest {
  type: 'br-debug';
  kind: 'probe';
  distance: number | null;
  hold?: boolean;
}

/** 量的是谁：自己（0 号）/ 别的战士 / 怪 / 地上的散件 / 遗物。 */
export type ProbeKind = 'self' | 'fighter' | 'monster' | 'loot' | 'bag';

/**
 * 一个对象在屏幕上的位置。屏幕坐标都是 0～1，左上角为原点（和头顶标签同一套）。
 *   fx, fy：脚底；hx, hy：头顶（挂血条的那个高度）；
 *   mx：脚底那里往屏幕右边走 1 米，屏幕横坐标变多少；mz：往北（屏幕上方）走 1 米，屏幕纵坐标变多少（量数工具靠这两个数把“脚下几米的一圈”画成屏幕上的椭圆）；
 *   radius：身体有多宽（米，规则里的碰撞半径；主角已乘放大倍数）；tier：怪的档位 / 掉落物的品质，战士是 0；boss：是不是首领；
 *   ring：脚下是哪个环带（0 古林 / 1 原野 / 2 废堡 / 3 王座）；dist：离镜头多少米。
 */
export interface ProbeItem {
  kind: ProbeKind;
  id: number;
  tier: number;
  boss: boolean;
  ring: number;
  fx: number;
  fy: number;
  hx: number;
  hy: number;
  mx: number;
  mz: number;
  radius: number;
  dist: number;
}

/** 引擎 → HUD：这一帧画面里的对象。frame 每报一次加 1（工具靠它知道截图前后有没有换过帧）；distance = 这一帧镜头的距离（米）。 */
export interface ProbeReport {
  type: 'br-probe';
  frame: number;
  tick: number;
  distance: number;
  items: ProbeItem[];
}

/** 镜头能固定的范围（米）：和 royale-camera.ts 的 MIN_DISTANCE / MAX_DISTANCE 一样，引擎那头还会再按它自己的范围夹一次。 */
export const PROBE_DISTANCE_MIN = 21;
export const PROBE_DISTANCE_MAX = 48;

const validDistance = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= PROBE_DISTANCE_MIN && v <= PROBE_DISTANCE_MAX;

export function isProbeRequest(data: unknown): data is ProbeRequest {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; distance?: unknown; hold?: unknown };
  return m.type === 'br-debug' && m.kind === 'probe' && (m.distance === null || validDistance(m.distance)) && (m.hold === undefined || typeof m.hold === 'boolean');
}

export function isProbeReport(data: unknown): data is ProbeReport {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; items?: unknown };
  return m.type === 'br-probe' && Array.isArray(m.items);
}

/** 从网址参数里读：probe=1 才算开；dist 没写或不在范围里就是不管镜头。没开返回 null（不用发）。 */
export function parseProbe(search: string): ProbeRequest | null {
  const params = new URLSearchParams(search);
  if (params.get('probe') !== '1') return null;
  const raw = params.get('dist');
  const n = raw === null || raw.trim() === '' ? Number.NaN : Number(raw);
  return { type: 'br-debug', kind: 'probe', distance: validDistance(n) ? n : null };
}

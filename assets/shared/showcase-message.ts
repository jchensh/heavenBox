/**
 * 只给看画面用的调试消息（HUD → 引擎）：网址带 ?showcase=N 时，HUD 每局发一次。
 * 它不是玩法协议的一部分（royale-protocol.ts 不认它，正式玩法没有入口），所以单独放一个文件。
 *   stage：1 = 外环古林，2 = 中环原野，3 = 内环废堡，4 = 中心王座，5 = 特效台（草地上只站角色，所有特效每 1.5 秒一起放一遍），
 *          6 = 凋零风暴边（只站角色；把圈临时收到草甸上，圈的亮边在画面上半部、下一圈的小圆点在脚边），7 = 地图边（只站角色：看悬崖和雾海），
 *          8 = 废墟旁（只站角色：站在离出生点最近的一处废墟南边），9 = 树林里（只站角色：站在古林环带——外环——里树最密的那片树丛南边），
 *         10 = 树后面（主角、另一个角色和几只怪各站在一棵树的北边，全被树冠盖住；每 4 秒换一种画法：套件自带材质 / 淡化材质不开洞 / 开洞），
 *         11 = 废墟全景（一处废墟整个在画面左半边），12 = 王座地标（从首领场地这一侧往北看），13 = 原野（两款桦树和石冢），
 *         14 = 怪物动作（五档普通怪各一只，按真实的速度和距离跑过来、边跑边打、追着打、挨打、眩晕、出手时被打死，11.5 秒一轮，见 showcase-motion.ts）。
 *         15 = 古龙动作（在王座对着主角把全套动作演一遍：伸展翅膀、怒吼着追来、咬 / 喷火 / 拍地、挨打、倒下、下一代从天而降，27 秒一轮），
 *         16 = 职业（主角按固定节拍循环放空格、Q、大招、机制触发，14 秒一轮，前摇放慢好截图，见 showcase-class.ts）；
 *   spot：同一档里的第几个站位（网址带 &spot=K，不写 = 0）。有几个站位的只有五档，别的档写了也不起作用：
 *         第 10 档 0 橡树 / 1 桦树 / 2 霜松 / 3 王座的断拱；第 11 档 0 残垣式 / 1 塔基式；第 12 档 0 正中 / 1、2 往两边挪 9 米；第 14 档 0 古林 / 1 原野 / 2 废堡 / 3 王座的地面；
 *         第 16 档 0 裁锋 / 1 血契 / 2 逐风 / 3 雾影（原野的草地上）/ 4 四个职业并排看背饰 / 5 一个敌人朝主角挨个放四种 Q 的预警 / 6 八个人围成一圈同时放大招，
 *                  7～10、11～14、15～18 = 把 0～3 搬到古林 / 废堡 / 王座的地面上演。
 */
export interface ShowcaseMessage {
  type: 'br-debug';
  kind: 'showcase';
  stage: number;
  spot?: number;
}

export const SHOWCASE_STAGES = 16;
/** 一档里最多有几个站位（现在最多的是第 16 档，19 个）。 */
export const SHOWCASE_SPOTS = 19;

const inRange = (value: unknown, from: number, to: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= from && value <= to;

export function isShowcaseMessage(data: unknown): data is ShowcaseMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; stage?: unknown; spot?: unknown };
  // 引擎这边也只认范围以内的整数（不能只靠 HUD 那头的解析把关：这条消息会直接改当前这一局的状态）。
  return m.type === 'br-debug' && m.kind === 'showcase' && inRange(m.stage, 1, SHOWCASE_STAGES) && (m.spot === undefined || inRange(m.spot, 0, SHOWCASE_SPOTS - 1));
}

/** 从网址参数里读 showcase：1～SHOWCASE_STAGES 的整数才算，其它一律 0（关）。 */
export function parseShowcaseStage(search: string): number {
  const raw = new URLSearchParams(search).get('showcase');
  const n = raw === null ? 0 : Number(raw);
  return inRange(n, 1, SHOWCASE_STAGES) ? n : 0;
}

/** 从网址参数里读 spot：0～SHOWCASE_SPOTS - 1 的整数才算，其它一律 0（第一个站位）。 */
export function parseShowcaseSpot(search: string): number {
  const n = Number(new URLSearchParams(search).get('spot') ?? 0);
  return inRange(n, 0, SHOWCASE_SPOTS - 1) ? n : 0;
}

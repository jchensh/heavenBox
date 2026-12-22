/**
 * 只给看画面用的调试消息（HUD → 引擎）：网址带 ?showcase=N 时，HUD 每局发一次。
 * 它不是玩法协议的一部分（royale-protocol.ts 不认它，正式玩法没有入口），所以单独放一个文件。
 *   stage：1 = 外环古林，2 = 中环原野，3 = 内环废堡，4 = 中心王座，5 = 特效台（草地上只站角色，所有特效每 1.5 秒一起放一遍），
 *          6 = 凋零风暴边（只站角色；把圈临时收到草甸上，圈的亮边在画面上半部、下一圈的小圆点在脚边），7 = 地图边（只站角色：看悬崖和雾海），
 *          8 = 废墟旁（只站角色：站在离出生点最近的一处废墟南边），9 = 树林里（只站角色：站在古林环带——外环——里树最密的那片树丛南边），
 *         10 = 树后面（主角、另一个角色和几只怪各站在一棵树的北边，全被树冠盖住；每 4 秒换一种画法：套件自带材质 / 淡化材质不开洞 / 开洞）。
 */
export interface ShowcaseMessage {
  type: 'br-debug';
  kind: 'showcase';
  stage: number;
}

export const SHOWCASE_STAGES = 10;

export function isShowcaseMessage(data: unknown): data is ShowcaseMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as { type?: unknown; kind?: unknown; stage?: unknown };
  // 引擎这边也只认 1～N 的整数（不能只靠 HUD 那头的解析把关：这条消息会直接改当前这一局的状态）。
  return m.type === 'br-debug' && m.kind === 'showcase' && typeof m.stage === 'number' && Number.isInteger(m.stage) && m.stage >= 1 && m.stage <= SHOWCASE_STAGES;
}

/** 从网址参数里读 showcase：1～SHOWCASE_STAGES 的整数才算，其它一律 0（关）。 */
export function parseShowcaseStage(search: string): number {
  const raw = new URLSearchParams(search).get('showcase');
  const n = raw === null ? 0 : Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= SHOWCASE_STAGES ? n : 0;
}

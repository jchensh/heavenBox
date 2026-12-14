/**
 * “余烬 +N”飘字的数据（纯逻辑）：分解装备得到余烬时，在余烬条上方冒一个数字落进余烬条。
 * 短时间内连着得到几次（自动分解一口气拆了好几件）合并成一个数字，不会刷屏。
 */
export const EXP_MERGE_MS = 1200;

export interface ExpGain {
  /** 每次内容变化加 1（界面用它决定要不要重播动画）。 */
  seq: number;
  lastMs: number;
  /** 这一串一共得了多少余烬。 */
  total: number;
  /** 合并了几次。 */
  count: number;
}

export function pushExpGain(current: ExpGain | null, amount: number, nowMs: number): ExpGain {
  const add = Math.max(0, Math.round(Number.isFinite(amount) ? amount : 0));
  if (current !== null && nowMs - current.lastMs <= EXP_MERGE_MS) {
    return { seq: current.seq + 1, lastMs: nowMs, total: current.total + add, count: current.count + 1 };
  }
  return { seq: (current?.seq ?? 0) + 1, lastMs: nowMs, total: add, count: 1 };
}

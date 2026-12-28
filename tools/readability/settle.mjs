// 把截图前后读到的两份位置合成一份（纯计算）：截图那一刻正在走动的对象量不准，要挑出来。

/** 截图前后挪动超过这么多像素的对象，算“正在走动”，不量。 */
export const MOVE_LIMIT = 3;

/**
 * 把截图前后两份位置合成一份：两份里都有的对象才要，位置取中间；挪动太多的标上 moved。
 * 返回 ProbeItem 数组（多带 moved 和 shift = 挪了多少像素）。
 */
export function settleItems(before, after, width, height) {
  if (!before || !after) return [];
  const key = (item) => `${item.kind}:${item.id}`;
  const later = new Map(after.items.map((item) => [key(item), item]));
  const settled = [];
  for (const a of before.items) {
    const b = later.get(key(a));
    if (b === undefined) continue;
    const shift = Math.max(Math.hypot((a.fx - b.fx) * width, (a.fy - b.fy) * height), Math.hypot((a.hx - b.hx) * width, (a.hy - b.hy) * height));
    settled.push({
      ...a,
      fx: (a.fx + b.fx) / 2, fy: (a.fy + b.fy) / 2, hx: (a.hx + b.hx) / 2, hy: (a.hy + b.hy) / 2,
      shift: Math.round(shift * 10) / 10, moved: shift > MOVE_LIMIT,
    });
  }
  return settled;
}

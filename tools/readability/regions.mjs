// 取样区域（纯计算）：给一个对象在屏幕上的脚底、头顶和“1 米在屏幕上多长”，算出要量的两块——
//   身体：脚到头这条线上中间的一段、左右各半个身宽的窄条（避开脚边的光圈 / 影子和头顶的血条）；
//   地面：以脚底为圆心、离身体 INNER～OUTER 米的一圈（画到屏幕上是个扁的环），再挖掉所有对象（包括它自己）身体占的地方。
// 屏幕坐标一律是像素，左上角为原点。对象的数据格式见 assets/shared/probe-message.ts 的 ProbeItem。

/** 各类对象的取样参数。from / to = 沿“脚 → 头”取哪一段（0 脚、1 头）；width = 窄条的半宽是身体半径的几成。 */
export const BODY_SPAN = {
  self: { from: 0.28, to: 0.86, width: 0.42 },
  fighter: { from: 0.28, to: 0.86, width: 0.42 },
  monster: { from: 0.22, to: 0.8, width: 0.45 },
  loot: { from: 0.12, to: 0.7, width: 0.7 },
  bag: { from: 0.12, to: 0.7, width: 0.7 },
};
/** 地面那一圈：从身体边上往外 INNER 米到 OUTER 米（INNER 留够，避开脚下的战力光环和影子）。 */
export const GROUND_INNER = 0.9;
export const GROUND_OUTER = 2;
/** 挖掉别人的身体时，沿脚 → 头多留多少、左右留几倍身宽（把头顶的东西和武器也让开）。 */
export const KEEP_OUT = { from: -0.12, to: 1.2, width: 1.25 };
/** 掉落物头上有一根光柱（最高的品质有 8 米多）：让开的时候往上一直让到光柱顶，不然别人脚下的地面会混进光柱。 */
export const KEEP_OUT_LOOT = { from: -0.3, to: 7, width: 1.6 };
/** 窄条最窄也有这么多像素（很远的小怪也能量到几列）。 */
const MIN_HALF_WIDTH = 1.5;

/** 把 ProbeItem（0～1 的比例）换成像素。 */
export function toPixels(item, width, height) {
  return {
    footX: item.fx * width, footY: item.fy * height, headX: item.hx * width, headY: item.hy * height,
    perMeterX: item.mx * width, perMeterY: item.mz * height,
  };
}

/** 一个沿“脚 → 头”的窄条：返回它的判断函数和外接矩形（都按像素中心算）。 */
function strip(px, from, to, halfWidth) {
  const ax = px.headX - px.footX, ay = px.headY - px.footY;
  const len2 = ax * ax + ay * ay || 1, len = Math.sqrt(len2);
  const half = Math.max(MIN_HALF_WIDTH, halfWidth);
  const xs = [px.footX + ax * from, px.footX + ax * to], ys = [px.footY + ay * from, px.footY + ay * to];
  return {
    box: [Math.floor(Math.min(...xs) - half), Math.floor(Math.min(...ys) - half), Math.ceil(Math.max(...xs) + half), Math.ceil(Math.max(...ys) + half)],
    has(x, y) {
      const dx = x + 0.5 - px.footX, dy = y + 0.5 - px.footY;
      const t = (dx * ax + dy * ay) / len2;
      if (t < from || t > to) return false;
      return Math.abs(dx * ay - dy * ax) / len <= half;
    },
  };
}

/** 身体的取样窄条。 */
export function bodyRegion(item, width, height) {
  const px = toPixels(item, width, height), span = BODY_SPAN[item.kind] ?? BODY_SPAN.monster;
  return strip(px, span.from, span.to, item.radius * span.width * px.perMeterX);
}

/** 这个对象的身体大概占了屏幕的哪一块（量别人脚下的地面时要让开它）。 */
export function keepOutRegion(item, width, height) {
  const px = toPixels(item, width, height);
  const keep = item.kind === 'loot' || item.kind === 'bag' ? KEEP_OUT_LOOT : KEEP_OUT;
  return strip(px, keep.from, keep.to, item.radius * keep.width * px.perMeterX);
}

/** 脚下那一圈地面（还没挖掉身体）。 */
export function groundRing(item, width, height) {
  const px = toPixels(item, width, height);
  const inner = item.radius + GROUND_INNER, outer = item.radius + GROUND_OUTER;
  const a = Math.max(1e-6, px.perMeterX), b = Math.max(1e-6, px.perMeterY);
  return {
    box: [Math.floor(px.footX - outer * a), Math.floor(px.footY - outer * b), Math.ceil(px.footX + outer * a), Math.ceil(px.footY + outer * b)],
    has(x, y) {
      const u = (x + 0.5 - px.footX) / a, v = (y + 0.5 - px.footY) / b, d2 = u * u + v * v;
      return d2 >= inner * inner && d2 <= outer * outer;
    },
  };
}

/** 把一块区域里、画面以内、不在 blocked 里的像素列出来（返回像素下标 y * width + x）。blocked = 一组“有这个点就不要”的区域。 */
export function pixelsOf(region, width, height, blocked = []) {
  const [x0, y0, x1, y1] = region.box, picked = [];
  const near = blocked.filter((r) => r.box[0] <= x1 && r.box[2] >= x0 && r.box[1] <= y1 && r.box[3] >= y0);
  for (let y = Math.max(0, y0); y <= Math.min(height - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(width - 1, x1); x++) {
      if (!region.has(x, y)) continue;
      let hit = false;
      for (const r of near) {
        if (r.has(x, y)) {
          hit = true;
          break;
        }
      }
      if (!hit) picked.push(y * width + x);
    }
  }
  return picked;
}

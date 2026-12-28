// 示意图（纯计算）：把“量的是哪块”画回截图上，方便人检查量对了没有。
//   身体的取样窄条：描一圈实线边（主角青色、其他战士品红、怪橙色、掉落物绿色）；
//   脚下那一圈地面：黄色网点（隔两个像素点一个，底下的地面还看得见）；
//   没算数的对象（取样不够 / 截图时在走动）：整块改成红色。脚底和头顶各画一个小十字。
const COLORS = { self: [0, 255, 255], fighter: [255, 60, 255], monster: [255, 150, 0], loot: [60, 255, 90], bag: [60, 255, 90] };
const GROUND = [255, 235, 0];
const BAD = [255, 30, 30];

function put(image, x, y, color, alpha = 1) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const k = (y * image.width + x) * 4;
  for (let c = 0; c < 3; c++) image.data[k + c] = Math.round(image.data[k + c] * (1 - alpha) + color[c] * alpha);
}

function cross(image, cx, cy, color) {
  for (let d = -4; d <= 4; d++) {
    put(image, Math.round(cx) + d, Math.round(cy), color);
    put(image, Math.round(cx), Math.round(cy) + d, color);
  }
}

/** 返回一张新图（不改原图）。results = measureItems 的结果（要带 bodyPixels / groundPixels）。 */
export function drawOverlay(image, results) {
  const out = { width: image.width, height: image.height, data: new Uint8Array(image.data) }, w = image.width;
  for (const r of results) {
    const bad = !r.ok || r.moved === true;
    for (const p of r.groundPixels) {
      const x = p % w, y = (p - x) / w;
      if ((x + y * 2) % 3 === 0) put(out, x, y, bad ? BAD : GROUND, 0.75);
    }
    const body = new Set(r.bodyPixels), color = bad ? BAD : (COLORS[r.kind] ?? COLORS.monster);
    for (const p of r.bodyPixels) {
      const x = p % w, y = (p - x) / w;
      const edge = !body.has(p - 1) || !body.has(p + 1) || !body.has(p - w) || !body.has(p + w);
      if (edge) put(out, x, y, color);
    }
    cross(out, r.fx * image.width, r.fy * image.height, color);
    cross(out, r.hx * image.width, r.hy * image.height, color);
  }
  return out;
}

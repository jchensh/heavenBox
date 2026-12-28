// 量数工具的自检：造一张已知答案的合成图片（纯色地面上摆几个纯色的“人”），存成 PNG、读回来、照正常流程量一遍，
// 量出来的差值要和按公式直接算的对得上。不开浏览器、不要预览，一两秒跑完。
// 用法：node tools/readability/selfcheck.mjs [输出目录]   # 给了目录就把合成图和示意图存下来看
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng, encodePng } from '../lib/png-io.mjs';
import { lightness } from './color.mjs';
import { measureItems, screenStats } from './measure.mjs';
import { drawOverlay } from './overlay.mjs';
import { markdownSummary, summarize } from './summarize.mjs';

const W = 1920, H = 1080;
const GROUNDS = [[58, 78, 44], [120, 132, 70], [96, 92, 86], [70, 52, 48]]; // 四个环带各一种地面色（左到右四条竖带）
const data = new Uint8Array(W * H * 4).fill(255);
const paint = (x0, y0, x1, y1, c) => {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) data.set(c, (y * W + x) * 4);
};
GROUNDS.forEach((c, i) => paint((i * W) / 4, 0, ((i + 1) * W) / 4, H, c));

// 每条带里摆三个：一个比地面亮约 10 级的战士、一个更亮的主角 / 掉落物、一个比地面暗的怪。
const PER_METER_X = 34, PER_METER_Y = 22, items = [], want = [];
const place = (kind, id, tier, ring, footX, footY, tall, radius, color) => {
  const half = Math.ceil(radius * PER_METER_X * 0.8);
  paint(footX - half, footY - tall, footX + half, footY + 4, color);
  items.push({ kind, id, tier, boss: false, ring, radius, dist: 36, fx: footX / W, fy: footY / H, hx: footX / W, hy: (footY - tall) / H, mx: PER_METER_X / W, mz: PER_METER_Y / H });
  want.push(lightness(...color) - lightness(...GROUNDS[ring]));
};
/** 把地面色整体调亮 / 调暗到 L* 差大约 dl。 */
const shade = (c, dl) => {
  let best = c, err = Infinity;
  for (let k = -120; k <= 160; k++) {
    const t = c.map((v) => Math.max(0, Math.min(255, v + k))), e = Math.abs(lightness(...t) - lightness(...c) - dl);
    if (e < err) [best, err] = [t, e];
  }
  return best;
};
GROUNDS.forEach((ground, ring) => {
  const left = (ring * W) / 4;
  // 三个都站在这条带的正中，上下错开，取样圈互不相碰、也不越过带的边。
  place(ring === 0 ? 'self' : 'fighter', ring, 0, ring, left + 240, 260, 70, 0.5, shade(ground, 10));
  place('monster', 10 + ring, ring + 1, ring, left + 240, 580, 60, 0.8, shade(ground, -12));
  place('loot', 20 + ring, 5, ring, left + 240, 900, 40, 0.45, shade(ground, 30));
});

const file = encodePng({ width: W, height: H, data });
const image = decodePng(file);
const results = measureItems(image, items.map((i) => ({ ...i, moved: false })));
let worst = 0, failed = 0;
results.forEach((r, i) => {
  const error = r.ok ? Math.abs(r.delta - want[i]) : Infinity;
  worst = Math.max(worst, error);
  // 允许 0.05 级的出入（结果四舍五入到两位小数）。
  if (!(error <= 0.05) || r.groundStd !== 0) failed += 1;
  console.log(`${r.kind.padEnd(8)} 环带 ${r.ring}：应当 ${want[i].toFixed(2)}，量到 ${r.ok ? r.delta.toFixed(2) : '没算数（' + r.why + '）'}，地面起伏 ${r.groundStd ?? '—'}`);
});
const screen = screenStats(image, 1);
console.log(`整屏平均亮度 ${screen.luma}，近白 ${(screen.nearWhite * 100).toFixed(2)}%`);
console.log('\n' + markdownSummary(summarize(results), '合成图片自检'));
if (process.argv[2]) {
  mkdirSync(process.argv[2], { recursive: true });
  writeFileSync(join(process.argv[2], 'selfcheck.png'), file);
  writeFileSync(join(process.argv[2], 'selfcheck-marked.png'), encodePng(drawOverlay(image, results)));
  console.log(`\n图存在 ${process.argv[2]}`);
}
console.log(failed === 0 ? `\n自检通过：${results.length} 个对象，最大误差 ${worst.toFixed(3)} 级` : `\n自检没过：${failed} 个对象对不上`);
process.exit(failed === 0 ? 0 : 1);

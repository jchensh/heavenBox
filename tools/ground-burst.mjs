// 连拍：镜头跟着人走的时候隔很短的时间连拍几张，用来看远处的地面闪不闪（全程不打开任何可见窗口）。
// 用法（在项目根目录）：
//   node tools/ground-burst.mjs <输出目录> --url <preview_url> [--query "auto=1&seed=11"] [--label 名字] [--at 14] [--frames 8] [--every 0.2]
//                               [--width 2560 --height 1440] [--clip x,y,宽,高]
// 做了什么：打开场景，加载完等 --at 秒，然后每隔 --every 秒截一张，共 --frames 张，存成 <label>-f<序号>.png。
// 整屏 2560×1440 截一张要 0.8 秒左右，镜头早走远了；要拍得密就用 --clip 只截一小块（1280×480 约 0.2 秒一张）。间隔只是大致的；两次连拍（比如 ?ground=old 和不带）之间只比“闪不闪”，不逐像素对。
// 拍完用眼睛看：把相邻两张的同一块地面放大对着看，有没有一粒粒跳动的亮点、游动的纹路。这是重活，跑之前先抢全机的构建锁。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchHeadless, waitReady } from './lib/headless-chrome.mjs';

const argv = process.argv.slice(2), options = {}, positional = [];
const FLAGS = ['--url', '--query', '--label', '--at', '--frames', '--every', '--width', '--height', '--clip'];
for (let i = 0; i < argv.length; i++) {
  if (FLAGS.includes(argv[i]) && i + 1 < argv.length) options[argv[i]] = argv[++i];
  else if (argv[i].startsWith('--')) {
    console.error(`不认识或缺少值的参数：${argv[i]}`);
    process.exit(2);
  } else positional.push(argv[i]);
}
const url = options['--url'];
if (positional.length !== 1 || !url || !/^https?:\/\//.test(url)) {
  console.error('用法：node tools/ground-burst.mjs <输出目录> --url <preview_url> [--query 参数] [--label 名字] [--at 14] [--frames 8] [--every 0.2] [--width 2560 --height 1440] [--clip x,y,宽,高]');
  process.exit(2);
}
const num = (name, fallback) => {
  const v = Number(options[name] ?? fallback);
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`${name} 必须是大于 0 的数字`);
    process.exit(2);
  }
  return v;
};
const outDir = resolve(positional[0]);
const query = (options['--query'] ?? 'auto=1&seed=11').replace(/^[?&]+/, '');
const label = options['--label'] ?? 'burst';
const at = num('--at', 14), frames = Math.round(num('--frames', 8)), every = num('--every', 0.2);
const width = Math.round(num('--width', 2560)), height = Math.round(num('--height', 1440));
const clipParts = (options['--clip'] ?? '').split(',').map(Number);
const clip = clipParts.length === 4 && clipParts.every((v) => Number.isFinite(v) && v >= 0) ? { x: clipParts[0], y: clipParts[1], width: clipParts[2], height: clipParts[3] } : undefined;
if (options['--clip'] !== undefined && clip === undefined) {
  console.error('--clip 要写成 x,y,宽,高（四个数）');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const { browser } = await launchHeadless();
const stamps = [];
try {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(url + (url.includes('?') ? '&' : '?') + query, { waitUntil: 'load', timeout: 60000 });
  const { ready } = await waitReady(page, 90000);
  if (!ready) console.log('警告：没等到“加载完成”的信号，照样拍');
  await page.waitForTimeout(at * 1000);
  const started = Date.now();
  for (let i = 0; i < frames; i++) {
    const due = started + i * every * 1000;
    if (Date.now() < due) await page.waitForTimeout(due - Date.now());
    stamps.push(Date.now() - started);
    writeFileSync(join(outDir, `${label}-f${i}.png`), await page.screenshot({ type: 'png', ...(clip === undefined ? {} : { clip }) }));
  }
} finally {
  await browser.close();
}
console.log(`${label}：${frames} 张，${width}×${height}，各在第 ${stamps.map((ms) => (ms / 1000).toFixed(2)).join('、')} 秒（从第一张算）；存在 ${outDir}`);

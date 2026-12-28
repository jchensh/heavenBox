// 读帧率：用无界面 Chrome 打开一个场景，隔一会儿读一次画面左下角的 Render FPS，给出范围（全程不打开任何可见窗口）。
// 用法（在项目根目录）：
//   node tools/fps-read.mjs --url <preview_url> [--query "showcase=4&seed=11"] [--label 名字] [--reads 8] [--every 2] [--warmup 12]
//                           [--width 2560 --height 1440] [--out 结果.json]
// 这是无界面读数：没有显示器的垂直同步，也不是玩家前台窗口的帧率，只能拿来比“同一台机器、同一个场景”的改前改后。
// 量的时候机器上不能有别的重活（构建、别的无界面 Chrome），否则读数会被拉低。
import { writeFileSync } from 'node:fs';
import { launchHeadless, probePage, waitReady } from './lib/headless-chrome.mjs';

const argv = process.argv.slice(2), options = {};
const FLAGS = ['--url', '--query', '--label', '--reads', '--every', '--warmup', '--width', '--height', '--out'];
for (let i = 0; i < argv.length; i++) {
  if (!FLAGS.includes(argv[i]) || i + 1 >= argv.length) {
    console.error(`不认识或缺少值的参数：${argv[i]}\n用法：node tools/fps-read.mjs --url <preview_url> [--query 参数] [--label 名字] [--reads 8] [--every 2] [--warmup 12] [--width 2560 --height 1440] [--out 文件]`);
    process.exit(2);
  }
  options[argv[i]] = argv[++i];
}
const url = options['--url'];
if (!url || !/^https?:\/\//.test(url)) {
  console.error('缺少 --url（预览地址由 forgeax_run_current_game 给出）');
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
const query = (options['--query'] ?? '').replace(/^[?&]+/, '');
const target = query ? url + (url.includes('?') ? '&' : '?') + query : url;
const reads = Math.round(num('--reads', 8)), every = num('--every', 2), warmup = num('--warmup', 12);
const width = Math.round(num('--width', 2560)), height = Math.round(num('--height', 1440));
const label = options['--label'] ?? query ?? 'fps';

const { browser } = await launchHeadless();
let values = [];
try {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(target, { waitUntil: 'load', timeout: 60000 });
  const { ready } = await waitReady(page, 90000);
  if (!ready) console.log('警告：没等到“加载完成”的信号，照样读');
  await page.waitForTimeout(warmup * 1000);
  for (let i = 0; i < reads; i++) {
    const state = await page.evaluate(probePage).catch(() => null);
    values.push(state?.renderFps ?? null);
    if (i + 1 < reads) await page.waitForTimeout(every * 1000);
  }
} finally {
  await browser.close();
}
const good = values.filter((v) => v !== null);
const result = {
  label, url: target, width, height, warmupSeconds: warmup, everySeconds: every, reads: values,
  min: good.length > 0 ? Math.min(...good) : null, max: good.length > 0 ? Math.max(...good) : null,
  mean: good.length > 0 ? Math.round((good.reduce((a, b) => a + b, 0) / good.length) * 10) / 10 : null,
};
console.log(`${label}：${width}×${height}，加载完等 ${warmup} 秒后每 ${every} 秒读一次 Render FPS：${values.map((v) => v ?? '读不到').join('、')} → ${result.min}～${result.max}（平均 ${result.mean}）`);
if (options['--out']) writeFileSync(options['--out'], JSON.stringify(result, null, 1) + '\n');
process.exit(good.length === reads ? 0 : 1);

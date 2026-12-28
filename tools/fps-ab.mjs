// 同一个页面里来回切“旧的地面材质 / 新的地面细节”读帧率（全程不打开任何可见窗口）。
// 为什么要这样量：机器上常有别的活（别的会话的无界面浏览器、构建），帧率自己就会上下晃十几帧；
// 分两次打开页面各读一遍，差出来的多半是那一刻机器忙不忙。在同一个页面里几秒一换、来回十几轮，两边摊到的干扰一样多，差出来的才是材质的。
// 用法（在项目根目录）：
//   node tools/fps-ab.mjs --url <preview_url> [--query "showcase=4&seed=11"] [--label 名字] [--rounds 12] [--settle 3] [--reads 2] [--warmup 12]
//                         [--a old --b 1] [--width 2560 --height 1440] [--out 结果.json]
// 做了什么：打开 <url>?<query>&ground=<a>（带 ground= 页面上才有切换入口，见 assets/ui/ground-detail-sink.ts），加载完等 --warmup 秒；
//           然后每一轮：切到 a → 等 --settle 秒 → 隔 1 秒读 --reads 次左下角的 Render FPS；切到 b → 同样读。两轮之间次序对调（a b / b a），抵消先后的影响。
// a、b 的写法和网址参数 ground= 一样：old = 旧的地面材质，1 = 新的细节（原样），0 = 新材质但细节关掉。
// 这是无界面读数，只能比同一台机器、同一个场景里的 a 和 b。这是重活，跑之前先抢全机的构建锁。
import { writeFileSync } from 'node:fs';
import { launchHeadless, probePage, waitReady } from './lib/headless-chrome.mjs';

const argv = process.argv.slice(2), options = {};
const FLAGS = ['--url', '--query', '--label', '--rounds', '--settle', '--reads', '--warmup', '--a', '--b', '--width', '--height', '--out'];
for (let i = 0; i < argv.length; i++) {
  if (!FLAGS.includes(argv[i]) || i + 1 >= argv.length) {
    console.error(`不认识或缺少值的参数：${argv[i]}\n用法：node tools/fps-ab.mjs --url <preview_url> [--query 参数] [--label 名字] [--rounds 12] [--settle 3] [--reads 2] [--warmup 12] [--a old --b 1] [--width 2560 --height 1440] [--out 文件]`);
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
const a = options['--a'] ?? 'old', b = options['--b'] ?? '1';
const query = (options['--query'] ?? 'showcase=4&seed=11').replace(/^[?&]+/, '');
const label = options['--label'] ?? query;
const rounds = Math.round(num('--rounds', 12)), settle = num('--settle', 3), reads = Math.round(num('--reads', 2)), warmup = num('--warmup', 12);
const width = Math.round(num('--width', 2560)), height = Math.round(num('--height', 1440));

const { browser } = await launchHeadless();
const samples = { [a]: [], [b]: [] }, pairs = [];
try {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(`${url}${url.includes('?') ? '&' : '?'}${query}&ground=${encodeURIComponent(a)}`, { waitUntil: 'load', timeout: 60000 });
  const { ready } = await waitReady(page, 90000);
  if (!ready) console.log('警告：没等到“加载完成”的信号，照样读');
  await page.waitForTimeout(warmup * 1000);
  const measure = async (mode) => {
    const ok = await page.evaluate((value) => typeof window.__brGroundDetail === 'function' && window.__brGroundDetail(value), mode);
    if (!ok) throw new Error(`页面上没有切换入口，或者不认 ${mode}（网址要带 ground=）`);
    await page.waitForTimeout(settle * 1000);
    const got = [];
    for (let i = 0; i < reads; i++) {
      const state = await page.evaluate(probePage).catch(() => null);
      if (state?.renderFps != null) got.push(state.renderFps);
      if (i + 1 < reads) await page.waitForTimeout(1000);
    }
    samples[mode].push(...got);
    return got.length > 0 ? got.reduce((x, y) => x + y, 0) / got.length : null;
  };
  // 先各切一次不算数：第一次换上去要现编那个材质的着色器。
  await measure(b);
  await measure(a);
  samples[a].length = 0;
  samples[b].length = 0;
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 === 0 ? [a, b] : [b, a], got = {};
    for (const mode of order) got[mode] = await measure(mode);
    if (got[a] !== null && got[b] !== null) pairs.push([got[a], got[b]]);
  }
} finally {
  await browser.close();
}
const mean = (list) => (list.length > 0 ? list.reduce((x, y) => x + y, 0) / list.length : null);
const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const diffs = pairs.map(([x, y]) => y - x), meanDiff = mean(diffs);
// 每一轮“b 比 a 快多少”的平均，和它的标准误（轮与轮之间的抖动 ÷ 轮数的平方根）。
const spread = diffs.length > 1 ? Math.sqrt(diffs.reduce((s, d) => s + (d - meanDiff) ** 2, 0) / (diffs.length - 1)) / Math.sqrt(diffs.length) : null;
const result = {
  label, url, query, width, height, a, b, rounds: pairs.length, settleSeconds: settle, readsPerSwitch: reads,
  meanA: round1(mean(samples[a])), meanB: round1(mean(samples[b])), minA: Math.min(...samples[a]), maxA: Math.max(...samples[a]), minB: Math.min(...samples[b]), maxB: Math.max(...samples[b]),
  meanDiff: round1(meanDiff), standardError: round1(spread), percent: meanDiff === null || !mean(samples[a]) ? null : round1((meanDiff / mean(samples[a])) * 100), pairs,
};
console.log(
  `${label}：${width}×${height}，来回 ${pairs.length} 轮。${a} 平均 ${result.meanA}（${result.minA}～${result.maxA}），${b} 平均 ${result.meanB}（${result.minB}～${result.maxB}）；` +
    `${b} 比 ${a} ${meanDiff >= 0 ? '快' : '慢'} ${Math.abs(result.meanDiff)} 帧（${result.percent}%），每轮差值的标准误 ±${result.standardError}`,
);
if (options['--out']) writeFileSync(options['--out'], JSON.stringify(result, null, 1));

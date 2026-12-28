// 无界面截图工具（全程不打开任何可见窗口）。改了画面 / HUD 之后用它看一眼游戏真实的样子。
// 用法（在项目根目录）：
//   node tools/headless-shot.mjs <输出目录> --url <preview_url> [--query "auto=1&speed=8"] [--label shot]
//                                [--times 15,45,90] [--width 1600 --height 900] [--ready-timeout 90]
// 做了什么：
//   1. 用 Playwright 自带的 Chrome for Testing 以新版无头模式（带 WebGPU 参数）打开 <preview_url>?<query>；
//   2. 等游戏加载完（"Preparing scene" 消失并且 HUD 已挂上；等不到就退回固定等待，不会卡死）；
//   3. 在加载完成后的第 N 秒各截一张 PNG（<label>-t<秒>.png），同时记下当时 HUD 上的文字；
//   4. 把控制台消息和页面报错写进 <label>-console.txt，把时间线写进 <label>-run.txt。
// 本脚本不启动也不停止 Preview：预览地址由 forgeax MCP 工具 forgeax_run_current_game 给出（preview_url）。
// 截完一定要打开 PNG 看一眼（确认是游戏画面，不是黑屏或报错页）。声音和手感仍要真人在前台 Chrome 确认。
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const USAGE = `用法：node tools/headless-shot.mjs <输出目录> --url <preview_url> [选项]

必填：
  <输出目录>            截图和日志写到这里（不存在会自动创建）
  --url <地址>          已在运行的 Preview 地址（forgeax_run_current_game 返回的 preview_url）

选项：
  --query <参数>        追加到地址后面的查询参数，例如 "auto=1&speed=8"
  --label <名字>        输出文件名前缀，默认 shot
  --times <秒,秒,...>   加载完成后第几秒截图，默认 15,45,90
  --width <像素>        画面宽，默认 1600
  --height <像素>       画面高，默认 900
  --ready-timeout <秒>  最多等多久算加载完成，默认 90；超时后照样按 --times 截图
  --hide-ui             截图前把界面藏起来（只看场景时用）
  --on <正则>           秒数改成从“控制台出现这句话”算起（例如展台换阶段的那一行），用来拍一闪就没的特效；
                        这句话每出现一次就接着拍还没拍的时刻，一次拍不完等下一轮；最多等 --on-timeout 秒（默认 240）
  --help                显示这段说明

输出：<label>-t<秒>.png、<label>-console.txt（控制台和页面报错）、<label>-run.txt（时间线）
退出码：0 = 截图全部完成；1 = 中途失败；2 = 参数不对。控制台报错只统计显示，不影响退出码。`;

// ---------- 0. 读参数 ----------
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const VALUE_FLAGS = ['--url', '--query', '--label', '--times', '--width', '--height', '--ready-timeout', '--on', '--on-timeout'];
const options = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--hide-ui') {
    options[arg] = true;
  } else if (VALUE_FLAGS.includes(arg)) {
    if (i + 1 >= argv.length) fail(`${arg} 后面缺少值`);
    options[arg] = argv[++i];
  } else if (arg.startsWith('--')) {
    fail(`不认识的选项：${arg}`);
  } else {
    positional.push(arg);
  }
}
function fail(message) {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}
const positiveNumber = (name, fallback) => {
  const value = Number(options[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) fail(`${name} 必须是大于 0 的数字`);
  return value;
};

const outDir = positional[0];
if (!outDir) fail('缺少输出目录');
if (positional.length > 1) fail(`多余的参数：${positional.slice(1).join(' ')}`);
const previewUrl = options['--url'];
if (!previewUrl) fail('缺少 --url（本工具不自己启动 Preview，请先用 forgeax_run_current_game 拿到 preview_url）');
if (!/^https?:\/\//.test(previewUrl)) fail('--url 必须以 http:// 或 https:// 开头');
const label = options['--label'] ?? 'shot';
if (!/^[\w.-]+$/.test(label)) fail('--label 只能用字母、数字、下划线、点和连字符');
const width = Math.round(positiveNumber('--width', 1600));
const height = Math.round(positiveNumber('--height', 900));
const readyTimeoutMs = positiveNumber('--ready-timeout', 90) * 1000;
const times = (options['--times'] ?? '15,45,90').split(',').map((s) => s.trim()).filter(Boolean).map(Number);
if (times.length === 0 || times.some((n) => !Number.isFinite(n) || n < 0)) fail('--times 要写成用逗号分开的秒数，例如 15,45,90');
times.sort((a, b) => a - b);
const onPattern = options['--on'] === undefined ? null : new RegExp(options['--on']);
const onTimeoutMs = positiveNumber('--on-timeout', 240) * 1000;
const query = (options['--query'] ?? '').replace(/^[?&]+/, '');
const targetUrl = query ? previewUrl + (previewUrl.includes('?') ? '&' : '?') + query : previewUrl;

// ---------- 1. 找 playwright-core 和 Chrome for Testing ----------
function findPlaywrightCore() {
  const globalRoot = join(process.env.APPDATA ?? '', 'npm', 'node_modules');
  const direct = join(globalRoot, 'playwright-core');
  if (existsSync(direct)) return direct;
  for (const name of existsSync(globalRoot) ? readdirSync(globalRoot) : []) {
    const nested = join(globalRoot, name, 'node_modules', 'playwright-core');
    if (existsSync(nested)) return nested;
  }
  throw new Error(`在 ${globalRoot} 下找不到 playwright-core（需要一个全局安装的、带 playwright-core 的 npm 包）`);
}
function findChrome() {
  const pwRoot = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  const dirs = existsSync(pwRoot) ? readdirSync(pwRoot).filter((d) => /^chromium-\d+$/.test(d)) : [];
  dirs.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])); // 版本号大的在前
  for (const d of dirs) {
    const exe = join(pwRoot, d, 'chrome-win64', 'chrome.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error(`在 ${pwRoot} 下找不到 Chrome for Testing（chromium-<版本>\\chrome-win64\\chrome.exe）`);
}

// ---------- 2. 在页面里读状态（HUD 挂在 Host 的影子 DOM 里，body.innerText 看不到，要逐层进 shadowRoot） ----------
function probePage() {
  const texts = [];
  let hudNodes = 0;
  const walk = (root, insideUi) => {
    for (const el of root.querySelectorAll('*')) {
      const inUi = insideUi || el.id === 'game-ui';
      if (el.shadowRoot) {
        texts.push(el.shadowRoot.textContent ?? '');
        if (inUi) hudNodes += el.shadowRoot.querySelectorAll('*').length;
        walk(el.shadowRoot, inUi);
      }
    }
  };
  texts.push(document.body?.textContent ?? '');
  walk(document, false);
  const text = texts.join('\n').replace(/\s+/g, ' ').trim();
  return {
    preparing: /Preparing scene/i.test(text),
    canvas: document.querySelector('canvas') !== null,
    hudNodes,
    // 要在整页文字上判断：开头几百个字是加载页自己的说明，截短以后就看不到 HUD 的字了。
    hudText: /存活/.test(text) && /Render FPS\s*\d/.test(text),
    text: text.slice(0, 600),
  };
}

// ---------- 3. 无头打开 + 截图 ----------
mkdirSync(outDir, { recursive: true });
const logs = [];
const run = [];
const startedAt = Date.now();
const stamp = () => `+${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
const note = (line) => {
  run.push(`${stamp()} ${line}`);
  console.log(`${stamp()} ${line}`);
};
run.push(`地址：${targetUrl}`, `画面：${width}x${height}`, `截图时刻（加载完成后，秒）：${times.join(', ')}`, `开始：${new Date(startedAt).toISOString()}`);

let exitCode = 0;
let shots = 0;
try {
  const require = createRequire(import.meta.url);
  const { chromium } = require(findPlaywrightCore());
  const chromePath = findChrome();
  note(`浏览器：${chromePath}`);
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true, // 写死：绝不打开可见窗口
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--use-angle=d3d11', '--enable-gpu'],
  });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    /** 上一次出现 --on 那句话的时刻（毫秒）；0 = 还没出现过。 */
    let cueAt = 0;
    page.on('console', (m) => {
      logs.push(`${stamp()} [${m.type()}] ${m.text()}`);
      if (onPattern?.test(m.text())) cueAt = Date.now();
    });
    page.on('pageerror', (e) => logs.push(`${stamp()} [pageerror] ${e.message}`));
    page.on('crash', () => logs.push(`${stamp()} [pageerror] 页面崩溃`));
    page.on('requestfailed', (r) => logs.push(`${stamp()} [requestfailed] ${r.url()} ${r.failure()?.errorText ?? ''}`));
    await page.goto(targetUrl, { waitUntil: 'load', timeout: 60000 });
    note('页面 load 事件完成');
    logs.push(`${stamp()} [gpu] ${await page.evaluate(() => (navigator.gpu ? 'navigator.gpu present' : 'no navigator.gpu'))}`);

    // 就绪判断：有画布、"Preparing scene" 不见了、HUD 里有内容，并且连续两次都成立。
    // 判断本身出错（比如页面正在跳转）就当作还没好；超时后不报错，直接按固定等待继续。
    const readyDeadline = Date.now() + readyTimeoutMs;
    let stable = 0;
    let last = null;
    while (Date.now() < readyDeadline && stable < 2) {
      last = await page.evaluate(probePage).catch(() => null);
      // HUD 实际不在影子 DOM 里（hudNodes 恒为 0），所以也认 HUD 文字“存活”加上画面已经在出帧（左下角 Render FPS 后面是数字，没出帧时是 --）。
      stable = last && last.canvas && !last.preparing && (last.hudNodes > 0 || last.hudText) ? stable + 1 : 0;
      if (stable < 2) await page.waitForTimeout(500);
    }
    if (stable >= 2) {
      note(`加载完成（HUD 节点 ${last.hudNodes} 个）`);
    } else {
      note(`警告：${readyTimeoutMs / 1000} 秒内没等到"加载完成"的信号，改为直接按时间截图。最后看到：${JSON.stringify(last)}`);
    }

    const readyAt = Date.now();
    if (onPattern !== null) {
      const left = [...times], giveUp = Date.now() + onTimeoutMs;
      if (options['--hide-ui']) await page.addStyleTag({ content: '#game-ui { visibility: hidden !important; }' });
      cueAt = 0;
      let seen = 0;
      while (left.length > 0 && Date.now() < giveUp) {
        // 这一轮里还赶得上的最早一张。
        const next = cueAt === 0 ? -1 : left.findIndex((t) => cueAt + t * 1000 >= Date.now());
        if (next < 0) {
          await page.waitForTimeout(8);
          continue;
        }
        const [t] = left.splice(next, 1), cue = cueAt;
        if (cue !== seen) note(`第 ${t} 秒起的这一轮：控制台出现了 ${options['--on']}`);
        seen = cue;
        await page.waitForTimeout(Math.max(0, cue + t * 1000 - Date.now()));
        const from = Date.now() - cue;
        await page.screenshot({ path: join(outDir, `${label}-t${t}.png`) });
        shots++;
        note(`截图 ${label}-t${t}.png（那句话之后 ${(from / 1000).toFixed(2)}～${((Date.now() - cue) / 1000).toFixed(2)} 秒之间的某一帧）`);
      }
      if (left.length > 0) note(`警告：等了 ${onTimeoutMs / 1000} 秒，这几个时刻没拍到：${left.join(', ')}`);
    }
    for (const t of onPattern === null ? times : []) {
      const waitMs = readyAt + t * 1000 - Date.now();
      if (waitMs > 0) await page.waitForTimeout(waitMs);
      const file = `${label}-t${t}.png`;
      if (options['--hide-ui']) await page.addStyleTag({ content: '#game-ui { visibility: hidden !important; }' });
      await page.screenshot({ path: join(outDir, file) });
      shots++;
      const state = await page.evaluate(probePage).catch(() => null);
      note(`截图 ${file}（加载完成后 ${((Date.now() - readyAt) / 1000).toFixed(1)} 秒）HUD 文字：${state ? state.text : '读不到'}`);
    }
  } finally {
    await browser.close();
    note('浏览器已关闭');
  }
} catch (error) {
  exitCode = 1;
  note(`失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  const errors = logs.filter((l) => /\[(error|pageerror)\]/.test(l));
  const warnings = logs.filter((l) => /\[warning\]/.test(l));
  run.push(`截图 ${shots}/${times.length} 张；控制台 ${logs.length} 行：错误 ${errors.length}，警告 ${warnings.length}`, `总耗时：${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`);
  writeFileSync(join(outDir, `${label}-console.txt`), logs.join('\n') + '\n');
  writeFileSync(join(outDir, `${label}-run.txt`), run.join('\n') + '\n');
  console.log(`截图 ${shots}/${times.length} 张，输出目录 ${resolve(outDir)}`);
  console.log(`控制台 ${logs.length} 行：错误 ${errors.length}，警告 ${warnings.length}（全文见 ${resolve(outDir, `${label}-console.txt`)}）`);
  for (const l of [...errors, ...warnings].slice(0, 20)) console.log('  ' + l.slice(0, 300));
}
if (shots < times.length) exitCode = exitCode || 1;
process.exit(exitCode);

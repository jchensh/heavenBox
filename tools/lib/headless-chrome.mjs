// 无界面 Chrome 的公共部分：找浏览器、带 WebGPU 参数启动、判断游戏加载完没有。
// tools/headless-shot.mjs（截图）、tools/readability.mjs（量可读性）、tools/fps-read.mjs（读帧率）共用，保证三个工具看到的是同一种画面。
// 全程不打开任何可见窗口（headless 写死）。
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** 启动参数：让无界面模式也用真显卡跑 WebGPU。 */
export const CHROME_ARGS = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--use-angle=d3d11', '--enable-gpu'];

/** playwright-core 从全局安装的 npm 包里找（项目自己不装）。 */
export function findPlaywrightCore() {
  const globalRoot = join(process.env.APPDATA ?? '', 'npm', 'node_modules');
  const direct = join(globalRoot, 'playwright-core');
  if (existsSync(direct)) return direct;
  for (const name of existsSync(globalRoot) ? readdirSync(globalRoot) : []) {
    const nested = join(globalRoot, name, 'node_modules', 'playwright-core');
    if (existsSync(nested)) return nested;
  }
  throw new Error(`在 ${globalRoot} 下找不到 playwright-core（需要一个全局安装的、带 playwright-core 的 npm 包）`);
}

/** Playwright 自带的 Chrome for Testing，版本号大的优先。 */
export function findChrome() {
  const pwRoot = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  const dirs = existsSync(pwRoot) ? readdirSync(pwRoot).filter((d) => /^chromium-\d+$/.test(d)) : [];
  dirs.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])); // 版本号大的在前
  for (const d of dirs) {
    const exe = join(pwRoot, d, 'chrome-win64', 'chrome.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error(`在 ${pwRoot} 下找不到 Chrome for Testing（chromium-<版本>\\chrome-win64\\chrome.exe）`);
}

/** 启动无界面 Chrome。返回 { browser, chromePath }；用完要自己 browser.close()。extraArgs = 额外的启动参数（比如验证局域网入口时不验自签证书）。 */
export async function launchHeadless(extraArgs = []) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(findPlaywrightCore());
  const chromePath = findChrome();
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true, // 写死：绝不打开可见窗口
    args: [...CHROME_ARGS, ...extraArgs],
  });
  return { browser, chromePath };
}

/**
 * 在页面里读状态（要原样传给 page.evaluate，所以不能引用外面的东西）。
 * HUD 挂在 Host 的影子 DOM 里，body.innerText 看不到，要逐层进 shadowRoot。
 */
export function probePage() {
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
  const fps = /Render FPS\s*(\d+(?:\.\d+)?)/.exec(text);
  return {
    preparing: /Preparing scene/i.test(text),
    canvas: document.querySelector('canvas') !== null,
    hudNodes,
    // 要在整页文字上判断：开头几百个字是加载页自己的说明，截短以后就看不到 HUD 的字了。
    hudText: /存活/.test(text) && /Render FPS\s*\d/.test(text),
    // 左下角的 Render FPS（没出帧时读不到，是 null）。
    renderFps: fps === null ? null : Number(fps[1]),
    text: text.slice(0, 600),
  };
}

/**
 * 等游戏加载完：有画布、"Preparing scene" 不见了、HUD 里有内容，并且连续两次都成立。
 * 判断本身出错（比如页面正在跳转）就当作还没好；超时不报错。返回 { ready, last }（last = 最后一次读到的状态）。
 */
export async function waitReady(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let stable = 0;
  let last = null;
  while (Date.now() < deadline && stable < 2) {
    last = await page.evaluate(probePage).catch(() => null);
    // HUD 实际不在影子 DOM 里（hudNodes 恒为 0），所以也认 HUD 文字“存活”加上画面已经在出帧（左下角 Render FPS 后面是数字，没出帧时是 --）。
    stable = last && last.canvas && !last.preparing && (last.hudNodes > 0 || last.hudText) ? stable + 1 : 0;
    if (stable < 2) await page.waitForTimeout(500);
  }
  return { ready: stable >= 2, last };
}

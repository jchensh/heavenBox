// 拍一个场景并读出“谁在屏幕的哪里”（要浏览器，不是纯计算）。
// 每个时刻拍两张：
//   seen  ：玩家真正看到的样子（HUD 全在）；
//   clean ：把 HUD 里除了四周压暗（.vignette）和受击红边以外的层临时藏掉再拍——名牌、血条、伤害数字、面板都不在，
//           调色、薄雾、压暗都还在。身体和地面的亮度在这一张上量。
// 拍 clean 之前先叫对局停住（window.__brProbeHold，游戏在 ?probe=1 时才有）：位置不再变，报来的位置和拍到的画面才对得上；拍完接着走。
// clean 那一张前后各读一次位置（window.__brProbe）：万一前后还是挪了位置（没停住、镜头没停稳），这个对象量数时不算。
import { waitReady } from '../lib/headless-chrome.mjs';

/** 页面里的变量名和函数名：和 assets/ui/probe-sink.ts 的 PROBE_GLOBAL / PROBE_HOLD_GLOBAL 是同一对，改一处要改两处。 */
const PROBE_GLOBAL = '__brProbe';
const PROBE_HOLD_GLOBAL = '__brProbeHold';
/** 叫对局停住以后等这么久再拍：镜头是慢慢跟过去的，要等它停稳（毫秒）。 */
const HOLD_SETTLE_MS = 700;

/** 在页面里跑：藏掉 HUD 里会盖住角色的层（压暗层留着）。返回找没找到压暗层、藏了几个。 */
function hideHud() {
  const find = (root) => {
    const hit = root.querySelector('[data-ui-part="vignette"]');
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
      const inner = el.shadowRoot ? find(el.shadowRoot) : null;
      if (inner) return inner;
    }
    return null;
  };
  const vignette = find(document);
  if (!vignette || !vignette.parentNode) return { found: false, hidden: 0 };
  const host = vignette.parentNode;
  const style = document.createElement('style');
  style.setAttribute('data-br-probe-style', '');
  style.textContent = '[data-br-probe-hide] { opacity: 0 !important; transition: none !important; }';
  host.appendChild(style);
  let hidden = 0;
  for (const el of host.children) {
    const part = el.getAttribute('data-ui-part');
    if (el === vignette || el === style || part === 'hurt-edge' || el.tagName === 'STYLE' || el.tagName === 'LINK') continue;
    el.setAttribute('data-br-probe-hide', '');
    hidden += 1;
  }
  globalThis.__brProbeUnhide = () => {
    for (const el of host.querySelectorAll('[data-br-probe-hide]')) el.removeAttribute('data-br-probe-hide');
    style.remove();
  };
  return { found: true, hidden };
}

async function inAnyFrame(page, fn, arg) {
  for (const frame of page.frames()) {
    const value = await frame.evaluate(fn, arg).catch(() => null);
    if (value !== null && value !== undefined && value.found !== false) return value;
  }
  return null;
}

const readProbe = (page) => inAnyFrame(page, (name) => globalThis[name] ?? null, PROBE_GLOBAL);

/** 叫对局停住 / 接着走。返回页面上有没有这个入口（旧版本没有：那就只能靠“前后挪没挪”把走动的挑出去）。 */
async function setHold(page, hold) {
  const done = await inAnyFrame(page, ([name, on]) => (typeof globalThis[name] === 'function' ? (globalThis[name](on), { found: true }) : { found: false }), [PROBE_HOLD_GLOBAL, hold]);
  return done !== null;
}

/**
 * 打开一个场景，在每个时刻拍照。返回 { ready, console, shots: [{ t, seen, clean, before, after, hud }] }。
 * seen / clean 是 PNG 文件内容；before / after 是拍 clean 前后各读到的一份 ProbeReport（读不到是 null）。
 */
export async function captureScene(browser, { url, times, width, height, readyTimeoutMs, log }) {
  const page = await browser.newPage({ viewport: { width, height } });
  const lines = [];
  try {
    page.on('console', (m) => lines.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => lines.push(`[pageerror] ${e.message}`));
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    const { ready } = await waitReady(page, readyTimeoutMs);
    if (!ready) log('警告：没等到“加载完成”的信号，照样按时间拍');
    const readyAt = Date.now(), shots = [];
    for (const t of [...times].sort((a, b) => a - b)) {
      const waitMs = readyAt + t * 1000 - Date.now();
      if (waitMs > 0) await page.waitForTimeout(waitMs);
      const seen = await page.screenshot();
      // 先让对局停住（位置不再变，动作照常播），等镜头停稳，再藏 HUD、读位置、拍照。
      const held = await setHold(page, true);
      if (held) await page.waitForTimeout(HOLD_SETTLE_MS);
      const hud = { ...((await inAnyFrame(page, hideHud)) ?? { found: false, hidden: 0 }), held };
      // 等两三帧，让藏掉的层真的从画面上消失。
      await page.waitForTimeout(120);
      const before = await readProbe(page);
      const clean = await page.screenshot();
      const after = await readProbe(page);
      // 藏的时候是在哪个框架里藏的不一定，所有框架都叫一遍还原。
      for (const frame of page.frames()) await frame.evaluate(() => globalThis.__brProbeUnhide?.()).catch(() => undefined);
      if (held) await setHold(page, false);
      shots.push({ t, seen, clean, before, after, hud });
    }
    return { ready, console: lines, shots };
  } finally {
    await page.close();
  }
}

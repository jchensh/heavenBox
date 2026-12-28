// 可读性量数工具：量“活的东西比它脚下的地面亮多少”，给画面改动把关（全程不打开任何可见窗口）。
// 用法（在项目根目录）：
//   node tools/readability.mjs <输出目录> --url <preview_url> [--only ring0-d36,match] [--scenes 清单.json]
//                              [--width 1920 --height 1080] [--ready-timeout 90] [--compare 以前的/readability.json]
//   node tools/readability.mjs --list          # 只列出默认的场景清单
//   node tools/readability.mjs <输出目录> --from <以前的输出目录>   # 不开浏览器，拿以前存的 -clean.png 和位置重新量一遍（改了取样办法以后用）
// 做了什么：
//   1. 按场景清单（tools/readability/scenes.mjs）逐个用无界面 Chrome 打开 <preview_url>?<场景参数>&seed=<固定种子>&probe=1；
//      probe=1 是游戏里默认关着的调试入口：打开后引擎每帧报出画面里每个角色、怪、掉落物的脚底和头顶在屏幕的哪里（assets/shared/probe-message.ts）；
//   2. 每个时刻拍两张：玩家看到的原样（-seen）和藏掉名牌 / 血条 / 面板、只留四周压暗的（-clean，在这张上量）；
//   3. 每个对象量：身体中段的平均亮度、脚下一圈地面的平均亮度、两者的差（L*，0 黑 100 白）、地面自己的明暗起伏；
//   4. 输出 readability.json（全部原始数）、readability.md（白话的表）、每个场景一张 -marked.png（把量的是哪块画在截图上）。
// 本工具不启动也不停止 Preview：预览地址由 forgeax MCP 工具 forgeax_run_current_game 给出。跑完要打开几张 -marked.png 看圈对了没有。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchHeadless } from './lib/headless-chrome.mjs';
import { decodePng, encodePng } from './lib/png-io.mjs';
import { captureScene } from './readability/capture.mjs';
import { measureItems, screenStats } from './readability/measure.mjs';
import { drawOverlay } from './readability/overlay.mjs';
import { buildReport, compareMarkdown, reportMarkdown } from './readability/report.mjs';
import { DEFAULT_SCENES, SEED, sceneQuery } from './readability/scenes.mjs';
import { settleItems } from './readability/settle.mjs';

const USAGE = `用法：node tools/readability.mjs <输出目录> --url <preview_url> [选项]

必填：
  <输出目录>            图和报告写到这里（不存在会自动创建）
  --url <地址>          已在运行的 Preview 地址（forgeax_run_current_game 返回的 preview_url）

选项：
  --only <id,id,...>    只跑清单里的这几个场景
  --scenes <文件>       用自己的场景清单（JSON 数组，格式见 tools/readability/scenes.mjs）
  --seed <数字>         地图种子，默认 ${SEED}（改前改后必须用同一个）
  --width <像素>        画面宽，默认 1920
  --height <像素>       画面高，默认 1080
  --ready-timeout <秒>  最多等多久算加载完成，默认 90
  --compare <文件>      和以前存的 readability.json 并排比（改前 → 改后）
  --from <目录>         不开浏览器：拿这个目录里以前存的截图和位置重新量一遍（不用 --url；输出目录可以就是它自己）
  --list                只列出场景清单，不打开浏览器
  --help                显示这段说明

输出：readability.json、readability.md、<场景>-t<秒>-seen.png / -clean.png / -marked.png、<场景>-console.txt
退出码：0 = 全部场景都量到了；1 = 有场景失败或一个对象都没量到；2 = 参数不对。`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
function fail(message) {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}
const VALUE_FLAGS = ['--url', '--only', '--scenes', '--seed', '--width', '--height', '--ready-timeout', '--compare', '--from'];
const options = {}, positional = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--list') options[arg] = true;
  else if (VALUE_FLAGS.includes(arg)) {
    if (i + 1 >= argv.length) fail(`${arg} 后面缺少值`);
    options[arg] = argv[++i];
  } else if (arg.startsWith('--')) fail(`不认识的选项：${arg}`);
  else positional.push(arg);
}
const positive = (name, fallback) => {
  const value = Number(options[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) fail(`${name} 必须是大于 0 的数字`);
  return value;
};

let scenes = DEFAULT_SCENES;
if (options['--scenes'] !== undefined) {
  try {
    scenes = JSON.parse(readFileSync(options['--scenes'], 'utf8'));
  } catch (error) {
    fail(`读不了场景清单 ${options['--scenes']}：${error.message}`);
  }
  if (!Array.isArray(scenes) || scenes.some((s) => typeof s?.id !== 'string' || typeof s?.query !== 'string' || !Array.isArray(s?.times))) fail('场景清单要是数组，每项有 id、query、times');
}
if (options['--only'] !== undefined) {
  const want = options['--only'].split(',').map((s) => s.trim()).filter(Boolean);
  const missing = want.filter((id) => !scenes.some((s) => s.id === id));
  if (missing.length > 0) fail(`清单里没有这些场景：${missing.join(', ')}`);
  scenes = scenes.filter((s) => want.includes(s.id));
}
const seed = Math.round(positive('--seed', SEED));
if (options['--list']) {
  for (const s of scenes) console.log(`${s.id.padEnd(12)} ${String(s.set ?? '').padEnd(8)} ?${sceneQuery(s, seed)}  第 ${s.times.join('、')} 秒  ${s.note ?? ''}`);
  process.exit(0);
}

const outDir = positional[0];
if (!outDir) fail('缺少输出目录');
if (positional.length > 1) fail(`多余的参数：${positional.slice(1).join(' ')}`);
const fromDir = options['--from'];
const previewUrl = options['--url'] ?? (fromDir === undefined ? undefined : 'http://(重新量，没开浏览器)');
if (!previewUrl) fail('缺少 --url（本工具不自己启动 Preview，请先用 forgeax_run_current_game 拿到 preview_url）');
if (!/^https?:\/\//.test(previewUrl)) fail('--url 必须以 http:// 或 https:// 开头');
const width = Math.round(positive('--width', 1920)), height = Math.round(positive('--height', 1080));
const readyTimeoutMs = positive('--ready-timeout', 90) * 1000;
let previous = null;
if (options['--compare'] !== undefined) {
  try {
    previous = JSON.parse(readFileSync(options['--compare'], 'utf8'));
  } catch (error) {
    fail(`读不了 ${options['--compare']}：${error.message}`);
  }
}

mkdirSync(outDir, { recursive: true });
const startedAt = Date.now();
const log = (line) => console.log(`+${((Date.now() - startedAt) / 1000).toFixed(1)}s ${line}`);
/** 存进 JSON 的每个对象不带像素清单（太大）。 */
const slim = ({ bodyPixels, groundPixels, ...rest }) => ({ ...rest, bodyCount: bodyPixels.length, groundCount: groundPixels.length });

const records = [];
let failed = 0;
if (fromDir !== undefined) {
  // 重新量：位置用当时存下来的（已经是截图前后合成过的那一份），图用当时的 -clean.png / -seen.png。
  const old = JSON.parse(readFileSync(join(fromDir, 'readability.json'), 'utf8'));
  for (const s of old.scenes) {
    if (s.error !== undefined) {
      records.push(s);
      continue;
    }
    const name = `${s.id}-t${s.t}`;
    const clean = decodePng(readFileSync(join(fromDir, `${name}-clean.png`))), seen = decodePng(readFileSync(join(fromDir, `${name}-seen.png`)));
    const results = measureItems(clean, s.items);
    writeFileSync(join(outDir, `${name}-marked.png`), encodePng(drawOverlay(clean, results)));
    const used = results.filter((r) => r.ok && !r.moved).length;
    records.push({ ...s, screenSeen: screenStats(seen), screenClean: screenStats(clean), measured: used, skipped: results.length - used, items: results.map(slim) });
    log(`重新量 ${name}：量到 ${used} 个，没算数 ${results.length - used} 个`);
  }
  const report = buildReport(records, { ...old.meta, remeasured: new Date(startedAt).toISOString() });
  writeFileSync(join(outDir, 'readability.json'), JSON.stringify(report, null, 1));
  let markdown = reportMarkdown(report);
  if (previous !== null) markdown += '\n\n' + compareMarkdown(previous, report);
  writeFileSync(join(outDir, 'readability.md'), markdown + '\n');
  console.log(`\n重新量完，输出目录 ${resolve(outDir)}`);
  process.exit(0);
}
const { browser, chromePath } = await launchHeadless();
log(`浏览器：${chromePath}`);
try {
  for (const scene of scenes) {
    const url = previewUrl + (previewUrl.includes('?') ? '&' : '?') + sceneQuery(scene, seed);
    log(`场景 ${scene.id}：${url}`);
    try {
      const shot = await captureScene(browser, { url, times: scene.times, width, height, readyTimeoutMs, log });
      writeFileSync(join(outDir, `${scene.id}-console.txt`), shot.console.join('\n') + '\n');
      for (const s of shot.shots) {
        const name = `${scene.id}-t${s.t}`;
        writeFileSync(join(outDir, `${name}-seen.png`), s.seen);
        writeFileSync(join(outDir, `${name}-clean.png`), s.clean);
        const clean = decodePng(s.clean), seen = decodePng(s.seen);
        const items = settleItems(s.before, s.after, clean.width, clean.height);
        const results = measureItems(clean, items);
        writeFileSync(join(outDir, `${name}-marked.png`), encodePng(drawOverlay(clean, results)));
        const used = results.filter((r) => r.ok && !r.moved).length;
        const problems = [];
        if (s.before === null || s.after === null) problems.push('没读到位置报告（游戏没带 probe=1 的调试入口，或页面没加载完）');
        if (!s.hud.found) problems.push('没找到四周压暗那一层，HUD 没藏掉：名牌和血条可能混进了取样');
        if (!s.hud.held) problems.push('没能让对局停住：正在走动的对象没算数');
        records.push({
          id: scene.id, set: scene.set ?? 'default', note: scene.note ?? '', query: sceneQuery(scene, seed), t: s.t, width: clean.width, height: clean.height,
          tick: s.after?.tick ?? null, distance: s.after?.distance ?? null, frames: [s.before?.frame ?? null, s.after?.frame ?? null], hudHidden: s.hud.hidden,
          screenSeen: screenStats(seen), screenClean: screenStats(clean), measured: used, skipped: results.length - used, problems,
          items: results.map(slim),
        });
        log(`  第 ${s.t} 秒：量到 ${used} 个，没算数 ${results.length - used} 个${problems.length > 0 ? '；' + problems.join('；') : ''}`);
        if (used === 0) failed += 1;
      }
    } catch (error) {
      failed += 1;
      log(`  失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      records.push({ id: scene.id, set: scene.set ?? 'default', note: scene.note ?? '', query: sceneQuery(scene, seed), error: String(error), items: [] });
    }
  }
} finally {
  await browser.close();
}

const report = buildReport(records, { url: previewUrl, seed, width, height, when: new Date(startedAt).toISOString() });
writeFileSync(join(outDir, 'readability.json'), JSON.stringify(report, null, 1));
let markdown = reportMarkdown(report);
if (previous !== null) markdown += '\n\n' + compareMarkdown(previous, report);
writeFileSync(join(outDir, 'readability.md'), markdown + '\n');
console.log('\n' + markdown);
console.log(`\n输出目录 ${resolve(outDir)}；耗时 ${((Date.now() - startedAt) / 1000).toFixed(0)} 秒。记得打开几张 -marked.png 看圈对了没有。`);
process.exit(failed > 0 ? 1 : 0);

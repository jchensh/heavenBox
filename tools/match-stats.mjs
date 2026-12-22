/**
 * 对局统计：用固定种子跑很多局全 AI 对局（humanCount: 0），量出时长、领先者夺冠率、古龙、搜刮、最后两人阶段等指标。
 * 不需要引擎、不开窗口、不构建；Node 22.18+ / 24 能直接读 assets/sim 里的 .ts 文件。
 *
 *   node tools/match-stats.mjs                                         # 种子 1～64，打印指标表
 *   node tools/match-stats.mjs --seeds 1001-1064 --workers 4           # 换一批种子；最多用几个线程（默认 4，上限 6）
 *   node tools/match-stats.mjs --out before.json --label 改前           # 把每局的原始记录存下来
 *   node tools/match-stats.mjs --sim <另一份 assets/sim 目录>           # 量另一个版本的规则（比如从旧提交导出来的）
 *   node tools/match-stats.mjs --compare before.json after.json        # 把存下来的几批结果并排成一张表（不重新跑）
 *
 * 想比较“改规则前后”：先把旧提交的规则导出来，再用同一批种子各跑一遍：
 *   git archive --format=tar --output old.tar <旧提交> assets/sim ，解压后用 --sim 指过去。
 * 指标的口径写在 tools/match-stats/collect.mjs（怎么量）和 summarize.mjs（怎么汇总）里。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { collectMatch } from './match-stats/collect.mjs';
import { markdownTable, summarize } from './match-stats/summarize.mjs';

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_SIM = resolve(dirname(SELF), '../assets/sim');
/** 线程上限：这台机器上常常同时在跑别的东西，不把核占满。 */
const MAX_WORKERS = 6;

async function loadSim(dir) {
  const url = (file) => pathToFileURL(resolve(dir, file)).href;
  return { api: await import(url('index.ts')), config: await import(url('config.ts')) };
}

/** "1-64" / "1,5,9" / "1-8,42" → 种子数组。 */
export function parseSeeds(text) {
  const seeds = [];
  for (const part of text.split(',')) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (m === null) throw new Error(`看不懂的种子写法：${part}（写成 1-64 或 1,5,9）`);
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    for (let s = from; s <= to; s++) seeds.push(s);
  }
  return seeds;
}

function parseArgs(argv) {
  const options = { seeds: '1-64', workers: 4, sim: DEFAULT_SIM, out: '', label: '', compare: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--compare') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) options.compare.push(argv[++i]);
    } else if (arg.startsWith('--') && Object.hasOwn(options, arg.slice(2)) && i + 1 < argv.length) {
      options[arg.slice(2)] = argv[++i];
    } else {
      throw new Error(`不认识的参数：${arg}`);
    }
  }
  options.workers = Math.min(MAX_WORKERS, Math.max(1, Math.floor(Number(options.workers)) || 1));
  return options;
}

/** 把种子一局一局派给几个线程（谁空了谁拿下一局），结果按种子原来的顺序返回。 */
function runAll(simDir, seeds, workerCount) {
  return new Promise((done, fail) => {
    const results = new Array(seeds.length);
    let next = 0;
    let left = seeds.length;
    const workers = Array.from({ length: Math.min(workerCount, seeds.length) }, () => new Worker(SELF, { workerData: { simDir } }));
    const feed = (worker) => (next < seeds.length ? worker.postMessage({ index: next, seed: seeds[next++] }) : worker.postMessage(null));
    for (const worker of workers) {
      worker.on('message', (m) => {
        if (m.ready !== true) {
          results[m.index] = m.record;
          left--;
          if (left === 0) done(results);
        }
        feed(worker);
      });
      worker.on('error', fail);
    }
  });
}

async function workerMain() {
  const sim = await loadSim(workerData.simDir);
  parentPort.on('message', (job) => {
    if (job === null) parentPort.close();
    else parentPort.postMessage({ index: job.index, record: collectMatch(sim, job.seed) });
  });
  parentPort.postMessage({ ready: true });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.compare.length > 0) {
    const groups = options.compare.map((file) => {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      return { label: saved.label, rows: summarize(saved.records) };
    });
    console.log(markdownTable(groups));
    return;
  }
  const seeds = parseSeeds(options.seeds);
  const label = options.label || `种子 ${options.seeds}`;
  const t0 = performance.now();
  const records = await runAll(resolve(options.sim), seeds, options.workers);
  if (options.out) writeFileSync(options.out, JSON.stringify({ label, seeds: options.seeds, records }));
  console.log(markdownTable([{ label, rows: summarize(records) }]));
  console.log(`\n${records.length} 局，用时 ${((performance.now() - t0) / 1000).toFixed(0)} 秒，${options.workers} 个线程`);
  const unfinished = records.filter((r) => !r.finished).map((r) => r.seed);
  if (unfinished.length > 0) {
    console.error(`没有正常结束的种子：${unfinished.join(', ')}`);
    process.exitCode = 1;
  }
}

if (isMainThread) await main();
else await workerMain();

/**
 * 对局统计：用固定种子跑很多局全 AI 对局（humanCount: 0），量出时长、领先者夺冠率、古龙、搜刮、最后两人阶段等指标。
 * 不需要引擎、不开窗口、不构建；Node 22.18+ / 24 能直接读 assets/sim 里的 .ts 文件。
 *
 *   node tools/match-stats.mjs                                         # 种子 1～64，打印指标表
 *   node tools/match-stats.mjs --seeds 1001-1064 --workers 4           # 换一批种子；最多用几个线程（默认 4，上限 12）
 *   node tools/match-stats.mjs --classes                               # 每个人都有职业，多打印职业的几张表
 *   node tools/match-stats.mjs --classes --set CLASSES.mist.q.damageMultiplier=2 CLASS_SYSTEM.favourWeight=4   # 临时改数，不动 config.ts
 *   node tools/match-stats.mjs --out before.json --label 改前           # 把每局的原始记录存下来
 *   node tools/match-stats.mjs --sim <另一份 assets/sim 目录>           # 量另一个版本的规则（比如从旧提交导出来的）
 *   node tools/match-stats.mjs --compare before.json after.json        # 把存下来的几批结果并排成一张表（不重新跑；有职业和没有职业的可以一起比）
 *
 * 想比较“改规则前后”：先把旧提交的规则导出来，再用同一批种子各跑一遍：
 *   git archive --format=tar --output old.tar <旧提交> assets/sim ，解压后用 --sim 指过去。
 * 指标的口径写在 tools/match-stats/collect.mjs（怎么量）和 summarize.mjs（怎么汇总）里，职业的在 class-collect.mjs 和 class-summary.mjs。
 * 职业胜率的误差：64 局约 ±5%，1000 局约 ±1.3%。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, workerData } from 'node:worker_threads';
import { parseOptions } from './match-stats/args.mjs';
import { classReport } from './match-stats/class-summary.mjs';
import { collectMatch } from './match-stats/collect.mjs';
import { runJobs, serveJobs } from './match-stats/pool.mjs';
import { DEFAULT_SIM, describeChanges, loadConfig, loadSim } from './match-stats/sim.mjs';
import { markdownTable, summarize } from './match-stats/summarize.mjs';

const DEFAULTS = { seeds: '1-64', workers: 4, sim: DEFAULT_SIM, classes: false, set: [], out: '', label: '', compare: [] };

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

/** 几批结果的表：原来的指标表，有职业的批次后面再加职业的表。groups = [{ label, records }]。 */
function report(groups, config) {
  console.log(markdownTable(groups.map((g) => ({ label: g.label, rows: summarize(g.records) }))));
  const classes = classReport(groups, config);
  if (classes !== '') console.log(`\n${classes}`);
}

async function main() {
  const options = parseOptions(process.argv.slice(2), DEFAULTS);
  const simDir = resolve(options.sim);
  const { config, changes } = await loadConfig(simDir, options.set);
  if (options.compare.length > 0) {
    report(options.compare.map((file) => JSON.parse(readFileSync(file, 'utf8'))), config);
    return;
  }
  const seeds = parseSeeds(options.seeds);
  const label = options.label || `种子 ${options.seeds}`;
  const t0 = performance.now();
  const records = await runJobs(fileURLToPath(import.meta.url), { simDir, sets: options.set, classes: options.classes }, seeds, options.workers);
  const saved = { label, seeds: options.seeds, records };
  if (changes.length > 0) saved.set = changes;
  if (options.out) writeFileSync(options.out, JSON.stringify(saved));
  if (options.classes && records[0].players === undefined) console.error('这份规则没有职业（或总开关关着），按没有职业量。');
  if (changes.length > 0) console.log(describeChanges(changes));
  report([saved], config);
  console.log(`\n${records.length} 局，用时 ${((performance.now() - t0) / 1000).toFixed(0)} 秒，${options.workers} 个线程`);
  const unfinished = records.filter((r) => !r.finished).map((r) => r.seed);
  if (unfinished.length > 0) {
    console.error(`没有正常结束的种子：${unfinished.join(', ')}`);
    process.exitCode = 1;
  }
}

if (isMainThread) await main();
else {
  const sim = await loadSim(workerData.simDir, workerData.sets);
  serveJobs((seed) => collectMatch(sim, seed, workerData.classes));
}

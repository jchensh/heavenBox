/**
 * 职业一对一：在真规则里让两个 AI 同装备、同阶位地单挑，打出 4×4 胜率表和一场打多久。只用来调职业数值；
 * 整局的胜率看 match-stats.mjs --classes。不需要引擎、不开窗口、不构建。
 *
 *   node tools/class-duel.mjs                                          # 开局 / 第 4 分钟 / 第 8 分钟三档，每对职业每档 800 场
 *   node tools/class-duel.mjs --stage mid --rounds 200                 # 只看一档（early / mid / late，可以写 early,late），少打几场快速看一眼
 *   node tools/class-duel.mjs --set CLASSES.mist.q.damageMultiplier=2 CLASSES.gale.tierAt=[0.15,0.25]   # 临时改数，不动 config.ts
 *   node tools/class-duel.mjs --json out.json --label 雾刃2倍           # 结果另存一份
 *   node tools/class-duel.mjs --seed 10001 --workers 8                 # 换一批种子；最多用几个线程（默认 4，上限 12）
 *   node tools/class-duel.mjs --sim <另一份 assets/sim 目录>            # 量另一份规则
 *
 * 场地、三档的装备怎么来的写在 match-stats/duel.mjs。它和真对局的差别：没有怪、没有别人、不能逃，
 * 两边都站着打到死，所以绝对数字只能当参考，看改数前后谁涨谁跌更可靠。
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, workerData } from 'node:worker_threads';
import { parseOptions } from './match-stats/args.mjs';
import { runDuelPair, STAGES } from './match-stats/duel.mjs';
import { stageReport, stageScore } from './match-stats/duel-summary.mjs';
import { runJobs, serveJobs } from './match-stats/pool.mjs';
import { DEFAULT_SIM, describeChanges, loadConfig, loadSim } from './match-stats/sim.mjs';

const DEFAULTS = { stage: Object.keys(STAGES).join(), rounds: 800, seed: 1, workers: 4, sim: DEFAULT_SIM, set: [], json: '', label: '' };

async function main() {
  const options = parseOptions(process.argv.slice(2), DEFAULTS);
  const stages = options.stage.split(',');
  for (const s of stages) if (!Object.hasOwn(STAGES, s)) throw new Error(`没有 ${s} 这一档，可以写 ${Object.keys(STAGES).join(' / ')}`);
  /** 一个种子打两场（对调编号）。 */
  const seeds = Math.ceil(Number(options.rounds) / 2);
  const firstSeed = Number(options.seed);
  if (!(seeds >= 1) || !Number.isInteger(firstSeed)) throw new Error('--rounds 要写正数，--seed 要写整数');
  const simDir = resolve(options.sim);
  const { config, changes } = await loadConfig(simDir, options.set);
  if (config.CLASSES === undefined || !config.CLASS_SYSTEM.enabled) throw new Error('这份规则没有职业（或总开关关着）');
  const classes = config.CLASS_IDS.map((id) => ({ id, name: config.CLASSES[id].name }));

  const t0 = performance.now();
  const matchups = stages.flatMap((stage) => classes.flatMap((a, i) => classes.slice(i + 1).map((b) => ({ stage, a: a.id, b: b.id }))));
  const jobs = matchups.flatMap((m) => Array.from({ length: seeds }, (_, k) => ({ ...m, seed: firstSeed + k })));
  const results = await runJobs(fileURLToPath(import.meta.url), { simDir, sets: options.set }, jobs, options.workers);
  const scored = matchups.map((m, i) => ({ ...m, pairs: results.slice(i * seeds, (i + 1) * seeds) }));

  const scores = Object.fromEntries(stages.map((stage) => [stage, stageScore(scored.filter((m) => m.stage === stage))]));
  if (options.json) writeFileSync(options.json, JSON.stringify({ label: options.label, rounds: seeds * 2, seed: firstSeed, set: changes, stages: scores }, null, 1));
  if (options.label) console.log(`${options.label}\n`);
  if (changes.length > 0) console.log(describeChanges(changes));
  console.log(stages.map((stage) => stageReport(STAGES[stage].name, scores[stage], classes)).join('\n\n'));
  console.log(`\n${jobs.length * 2} 场，用时 ${((performance.now() - t0) / 1000).toFixed(0)} 秒，${options.workers} 个线程`);
}

if (isMainThread) await main();
else {
  const sim = await loadSim(workerData.simDir, workerData.sets);
  serveJobs((job) => runDuelPair(sim, job));
}

/**
 * 统计工具的自检，十来秒。全对打印“自检通过”，不对就报错退出。
 *
 *   node tools/match-stats/selfcheck.mjs                               # 核对这份规则
 *   node tools/match-stats/selfcheck.mjs --sim <另一份 assets/sim 目录>
 *
 *  1. --set 真的改得到，包括规则文件加载时就换算成步数的冷却、前摇、冲刺：在真规则里按一次键，量出来和改的一样；
 *  2. 有职业的记录前后对得上（每个职业 2 人、冠军 1 个、击杀数对得上、胜率合计 100%）；
 *  3. “机制加强”认得出是哪一下；4. 一对一同样的种子打两遍结果一样（场地是反复用的，不能串）。
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, workerData } from 'node:worker_threads';
import { parseOptions } from './args.mjs';
import { boostedAttacks } from './class-collect.mjs';
import { winRate } from './class-summary.mjs';
import { collectMatch } from './collect.mjs';
import { duelArena, runDuel, STAGES } from './duel.mjs';
import { runJobs, serveJobs } from './pool.mjs';
import { applySets, DEFAULT_SIM, loadConfig, loadSim } from './sim.mjs';

/** 雾影在空场地上按一次空格、一次 Q，量出冷却（步）、前摇（步）、冲多远（米）。casts = 规则接上职业技能没有。 */
function probe({ api, config }) {
  const start = () => {
    const state = duelArena({ api, config }, ['mist', 'mist'], STAGES.mid, 1);
    for (const f of state.fighters) f.isBot = false;
    Object.assign(state.fighters[4], { x: 0, z: 200 });
    state.fighters[0].cls.fury = 0;
    return { state, f: state.fighters[0] };
  };
  const press = (state, input) => api.stepMatch(state, [{ ...api.NO_INPUT, ...input }]);

  const dash = start();
  const x = dash.f.x;
  press(dash.state, { dash: true, moveX: 1 });
  const dashCooldown = dash.f.skillCdTicks[0];
  while (dash.f.dashTicks > 0) press(dash.state, {});

  const q = start();
  press(q.state, { whirlwind: true });
  const casts = q.state.events.some((e) => e.type === 'cast-start');
  const qCooldown = q.f.skillCdTicks[1];
  let windup = 0;
  for (; casts && !q.state.events.some((e) => e.type === 'cast-release'); windup++) press(q.state, {});
  return { casts, dashCooldown, dashMeters: dash.f.x - x, qCooldown, windup };
}

const near = (got, want, slack, what) => assert.ok(Math.abs(got - want) <= slack, `${what}：量出来 ${got}，应该是 ${want}`);

async function checkSets(run, config) {
  // 旧的冲刺 / 回旋和雾影的一起改：职业技能接没接上，按键用到的都是改过的数。
  const sets = ['SKILL_DASH', 'CLASSES.mist.dash'].flatMap((p) => [`${p}.cooldownSeconds=3`, `${p}.distance=4`]);
  sets.push('SKILL_WHIRLWIND.cooldownSeconds=5', 'CLASSES.mist.q.cooldownSeconds=5', 'CLASSES.mist.q.windupSeconds=1');
  const [before] = await run([], ['probe']);
  const [after] = await run(sets, ['probe']);
  const T = config.TICKS_PER_SECOND;
  const dash = before.casts ? config.CLASSES.mist.dash : config.SKILL_DASH;
  const q = before.casts ? config.CLASSES.mist.q : { ...config.SKILL_WHIRLWIND, windupSeconds: 0 };
  for (const [got, want, what] of [
    [before, { dashCooldown: dash.cooldownSeconds, dashMeters: dash.distance, qCooldown: q.cooldownSeconds, windup: q.windupSeconds }, '不改'],
    [after, { dashCooldown: 3, dashMeters: 4, qCooldown: 5, windup: before.casts ? 1 : 0 }, '--set 以后'],
  ]) {
    near(got.dashCooldown, want.dashCooldown * T, 1, `${what}，空格冷却（步）`);
    near(got.dashMeters, want.dashMeters, 0.01, `${what}，冲多远（米）`);
    near(got.qCooldown, want.qCooldown * T, 1, `${what}，Q 冷却（步）`);
    near(got.windup, want.windup * T, 1, `${what}，前摇（步）`);
  }
  console.log(`--set：不改 ${JSON.stringify(before)}\n       改后 ${JSON.stringify(after)}`);
  if (!before.casts) console.log('       规则还没接职业技能，核对的是旧的冲刺和回旋；前摇没法核对');

  assert.throws(() => applySets(config, ['CLASSES.mist.q.cooldown=3']), /没有/);
  assert.throws(() => applySets(config, ['CLASSES.mist.tierAt=[0.1]']), /不能改成/);
  assert.throws(() => applySets(config, ['CLASSES.mist.q.damageMultiplier=abc']), /不能改成/);
}

async function checkRecords(run, config) {
  const records = await run([], [1, 2, 3, 4, 5, 6]);
  for (const r of records) {
    const at = `种子 ${r.seed}`;
    for (const id of config.CLASS_IDS) assert.equal(r.players.filter((p) => p.classId === id).length, config.CLASS_SYSTEM.perMatch, `${at}：${id} 的人数`);
    assert.deepEqual(r.players.map((p) => p.rank).sort(), [1, 2, 3, 4, 5, 6, 7, 8], `${at}：名次`);
    assert.equal(r.players[r.winnerId].rank, 1, `${at}：冠军`);
    r.players.forEach((p, id) => {
      assert.equal(p.kills, r.deaths.filter((d) => d.killerId === id).length, `${at}：${id} 号的击杀`);
      assert.equal(p.life, r.deaths.find((d) => d.id === id)?.second ?? r.end, `${at}：${id} 号的存活时间`);
    });
  }
  const players = records.flatMap((r) => r.players);
  const rates = config.CLASS_IDS.map((id) => winRate(players.filter((p) => p.classId === id), records.length).rate * config.CLASS_SYSTEM.perMatch);
  near(rates.reduce((a, b) => a + b, 0), 1, 1e-9, '四个职业的胜率 × 每局人数');
  console.log(`记录：${records.length} 局对得上`);
}

function checkBoosted() {
  const hit = (more) => ({ type: 'attack', attackerKind: 'fighter', attackerId: 1, skill: false, combo: false, counter: false, dodged: false, crit: true, ...more });
  const basic = hit();
  const combo = hit({ combo: true });
  const plain = hit({ crit: false });
  const proc = (kind) => ({ type: 'class-proc', fighterId: 1, proc: kind });
  const picked = (events) => events.filter((e) => boostedAttacks(events).has(e));
  assert.deepEqual(picked([basic, proc('opening'), combo, proc('opening')]), [basic, combo]);
  assert.deepEqual(picked([proc('opening'), plain, combo]), [combo]);
  assert.deepEqual(picked([proc('gust'), basic, combo]), [basic]);
  assert.deepEqual(picked([hit({ attackerId: 2 }), basic, combo, proc('riposte'), proc('evade')]), [basic]);
  console.log('机制加强：认得对');
}

if (isMainThread) {
  const options = parseOptions(process.argv.slice(2), { sim: DEFAULT_SIM, workers: 4 });
  const simDir = resolve(options.sim);
  const { config } = await loadConfig(simDir);
  const run = (sets, jobs) => runJobs(fileURLToPath(import.meta.url), { simDir, sets }, jobs, options.workers);
  checkBoosted();
  await checkSets(run, config);
  await checkRecords(run, config);
  const [again] = await run([], ['duel']);
  assert.deepEqual(again[0], again[1], '一对一：同样的种子两遍结果不一样');
  console.log('一对一：同样的种子打两遍一样\n自检通过');
} else {
  const sim = await loadSim(workerData.simDir, workerData.sets);
  const duel = (seed) => runDuel(sim, ['gale', 'mist'], STAGES.late, seed, false);
  serveJobs((job) => {
    if (job === 'probe') return probe(sim);
    if (job === 'duel') {
      const first = duel(3);
      duel(4);
      return [first, duel(3)];
    }
    return collectMatch(sim, job, true);
  });
}

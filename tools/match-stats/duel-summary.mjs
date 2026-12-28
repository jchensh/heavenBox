/** 把一对一的结果汇总成每档一张 4×4 胜率表。 */
import { quantile } from './summarize.mjs';

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const percent = (v) => `${(v * 100).toFixed(1)}%`;

/**
 * 一对职业在一档里的成绩。pairs = [[第一场, 第二场], …]（duel.mjs 的 runDuelPair）。
 * 同一对的两场用同一个种子、不是互不相干的，所以误差按“每对的平均分”算。
 */
export function pairScore(pairs) {
  const fights = pairs.flat();
  const scores = pairs.map((p) => mean(p.map((f) => f.score)));
  const win = mean(scores);
  const variance = scores.length > 1 ? scores.reduce((a, s) => a + (s - win) ** 2, 0) / (scores.length - 1) : 0;
  const seconds = fights.map((f) => f.seconds);
  return {
    win,
    error: 1.96 * Math.sqrt(variance / scores.length),
    fights: fights.length,
    /** 一场打几秒：10% / 中位 / 90%。 */
    seconds: [0.1, 0.5, 0.9].map((q) => quantile(seconds, q)),
    timeouts: fights.filter((f) => f.timeout).length,
  };
}

/** 一档的全部结果：matchups = [{ a, b, pairs }]（每两个职业一条）→ { cells[a][b], fairness, … }。b 打 a 就是反过来，不另外打。 */
export function stageScore(matchups) {
  const cells = {};
  for (const { a, b, pairs } of matchups) {
    const s = pairScore(pairs);
    (cells[a] ??= {})[b] = s;
    (cells[b] ??= {})[a] = { ...s, win: 1 - s.win };
  }
  const decided = matchups.flatMap((m) => m.pairs.flat()).filter((f) => f.seat !== null);
  return {
    cells,
    /** 编号小的、站左边的各赢几成。对调过，不影响上面的胜率；离 50% 很远说明场地或先手有偏差，值得查。 */
    firstSeat: decided.filter((f) => f.seat === 0).length / decided.length,
    leftSide: decided.filter((f) => f.left).length / decided.length,
  };
}

/** 一档的文字报告。classes = [{ id, name }]，顺序就是克制圈：每个克下一个，最后一个克第一个。 */
export function stageReport(name, { cells, firstSeat, leftSide }, classes) {
  const all = classes.flatMap((a, i) => classes.slice(i + 1).map((b) => cells[a.id][b.id]));
  const lines = [
    `| ${name}：行打列的胜率（中位几秒） | ${classes.map((c) => c.name).join(' | ')} | 对其余三家平均 |`,
    `| --- |${' ---: |'.repeat(classes.length + 1)}`,
    ...classes.map((a) => {
      const others = classes.filter((b) => b !== a).map((b) => cells[a.id][b.id]);
      const row = classes.map((b) => (a === b ? '—' : `${percent(cells[a.id][b.id].win)}（${Math.round(cells[a.id][b.id].seconds[1])} 秒）`));
      return `| ${a.name} | ${row.join(' | ')} | ${percent(mean(others.map((o) => o.win)))} |`;
    }),
    '',
    `克制圈（目标 55%～60%）：${classes.map((a, i) => [a, classes[(i + 1) % classes.length]]).map(([a, b]) => `${a.name}打${b.name} ${percent(cells[a.id][b.id].win)}`).join('，')}`,
    `每格 ${all[0].fights} 场，误差最多 ±${percent(Math.max(...all.map((s) => s.error)))}；${all.reduce((n, s) => n + s.timeouts, 0)} 场打到点没分出来，按血量判；编号小的赢 ${percent(firstSeat)}，站左边的赢 ${percent(leftSide)}`,
  ];
  return lines.join('\n');
}

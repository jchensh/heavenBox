/**
 * 把有职业的对局（记录里带 players，见 class-collect.mjs）汇总成三张表：
 * 每个职业的成绩、谁杀了谁、最后两人谁赢。没有职业的批次在成绩表里显示 —，不出后两张。
 */
import { upperMedian } from './summarize.mjs';

const sum = (list, pick) => list.reduce((a, x) => a + pick(x), 0);
const mean = (list, pick) => sum(list, pick) / list.length;
const percent = (v, digits = 1) => `${(v * 100).toFixed(digits)}%`;
const seconds = (v) => (v === null ? '—' : `${Math.round(v)} 秒`);
/** 占比；分母是 0 时为 —。 */
const share = (hit, all, digits) => (all > 0 ? percent(hit / all, digits) : '—');

/** 制作人定的合格线（2026-12-25）。成绩表里出了线的数后面带 ↓ / ↑。 */
const PASS = { win: [0.095, 0.155], rank: [4.2, 4.8] };
const flag = (v, [low, high]) => (v < low ? ' ↓' : v > high ? ' ↑' : '');

/**
 * 胜率（每人每局）和 95% 误差。一局只有一个冠军，同职业的两个人不会一起赢，所以按“这一局的冠军是不是这个职业”算误差，
 * 再摊到每个人头上；把 2 × 局数 当成互不相干的样本会把误差算大。
 */
export function winRate(players, matches) {
  const wins = players.filter((p) => p.rank === 1).length;
  const s = wins / matches;
  return { rate: wins / players.length, error: (1.96 * Math.sqrt((s * (1 - s)) / matches) * matches) / players.length };
}

const DAMAGE_SOURCES = ['basic', 'combo', 'counter', 'q', 'ult', 'boosted'];

/** 大招会直接打人的那些人次（长风、千雾是给自己加状态，谈不上打没打中）。 */
const strikers = (P, config) => P.filter((p) => config.CLASSES[p.classId].ult.shape.kind !== 'self');

/** 成绩表的行：[名字, 观察区间, (这个职业的全部人次, 局数, 规则的数值) → 文字]。 */
const METRICS = [
  ['人次', '', (P) => String(P.length)],
  ['胜率（± 95% 误差）', '9.5%～15.5%', (P, matches) => {
    const { rate, error } = winRate(P, matches);
    return `${percent(rate)} ±${(error * 100).toFixed(1)}${flag(rate, PASS.win)}`;
  }],
  ['平均名次', '4.2～4.8', (P) => `${mean(P, (p) => p.rank).toFixed(2)}${flag(mean(P, (p) => p.rank), PASS.rank)}`],
  ['场均击杀', '', (P) => mean(P, (p) => p.kills).toFixed(2)],
  ['存活时间（中位）', '', (P) => seconds(upperMedian(P.map((p) => p.life)))],
  ...[['一', '约 180 秒'], ['二', '约 360～480 秒']].flatMap(([level, target], t) => [
    [`流派${level}级：多少人做到`, '', (P) => share(P.filter((p) => p.tierAt[t] !== null).length, P.length, 0)],
    [`流派${level}级：第几秒（做到的人里的中位）`, target, (P) => seconds(upperMedian(P.map((p) => p.tierAt[t])))],
  ]),
  ['大招解锁：第几秒（中位）', '', (P) => seconds(upperMedian(P.map((p) => p.ultAt)))],
  ['每局放几次：空格 / Q / 大招', '', (P) => ['dash', 'q', 'ult'].map((k) => mean(P, (p) => p.casts[k]).toFixed(1)).join(' / ')],
  ['打人的大招：打中过玩家的占几成', '', (P, _, config) => {
    const S = strikers(P, config);
    return share(sum(S, (p) => p.ultLanded), sum(S, (p) => p.casts.ult), 0);
  }],
  ['打人的大招：每局打中玩家几下', '', (P, _, config) => {
    const S = strikers(P, config);
    return S.length > 0 ? mean(S, (p) => p.ultHits).toFixed(1) : '—';
  }],
  ['第 3 分钟的余烬（活着的人的中位）', '', (P) => String(upperMedian(P.map((p) => p.exp3m)) ?? '—')],
  ['打玩家的伤害：普攻 / 连击 / 反击 / Q / 大招 / 机制加强（%）', '', (P) => {
    const by = DAMAGE_SOURCES.map((k) => sum(P, (p) => p.damage[k]));
    const all = by.reduce((a, b) => a + b, 0);
    return all > 0 ? by.map((v) => Math.round((v / all) * 100)).join(' / ') : '—';
  }],
  ['打中玩家的每一下里碰到单次封顶', '', (P) => share(sum(P, (p) => p.capped), sum(P, (p) => p.hits), 2)],
];

const row = (cells) => `| ${cells.join(' | ')} |`;
const head = (cells) => [row(cells), row(cells.map((_, i) => (i === 0 ? '---' : '---:')))];

/** 成绩表：一列一个职业；比较几批时，每个指标下面一批一行。 */
function scoreTable(groups, classes, config) {
  const batches = groups.length > 1;
  const lines = head(['职业成绩', ...(batches ? ['批次'] : []), ...classes.map((c) => c.name), '全体', '观察区间']);
  const split = groups.map((g) => {
    const records = g.records.filter((r) => r.players !== undefined);
    const all = records.flatMap((r) => r.players);
    return { label: g.label, matches: records.length, columns: [...classes.map((c) => all.filter((p) => p.classId === c.id)), all] };
  });
  for (const [name, target, text] of METRICS) {
    split.forEach((g, i) => {
      const cells = g.columns.map((P) => (P.length > 0 ? text(P, g.matches, config) : '—'));
      lines.push(row([i === 0 ? name : '', ...(batches ? [g.label] : []), ...cells, i === 0 ? target : '']));
    });
  }
  return lines.join('\n');
}

/** 职业对职业的次数表：pairs = [[赢的职业, 输的职业], …] → counts[赢][输]。 */
export function countPairs(pairs) {
  const counts = {};
  for (const [win, lose] of pairs) {
    counts[win] ??= {};
    counts[win][lose] = (counts[win][lose] ?? 0) + 1;
  }
  return counts;
}

/** “行赢列”的 4×4 表：每格是“行赢的次数 ÷ 两边合计”；对角线是同职业，只写次数。 */
function pairTable(title, pairs, classes) {
  const counts = countPairs(pairs);
  const n = (a, b) => counts[a.id]?.[b.id] ?? 0;
  const lines = head([title, ...classes.map((c) => c.name)]);
  for (const a of classes) {
    lines.push(row([a.name, ...classes.map((b) => (a === b ? `${n(a, a)} 次` : `${share(n(a, b), n(a, b) + n(b, a), 0)}（${n(a, b)}/${n(a, b) + n(b, a)}）`))]));
  }
  return lines.join('\n');
}

/** 几批结果的职业表；一批有职业的都没有时返回空串。config = 规则的 config.ts（查职业的名字和顺序）。 */
export function classReport(groups, config) {
  const withClasses = groups.map((g) => ({ label: g.label, records: g.records.filter((r) => r.players !== undefined) })).filter((g) => g.records.length > 0);
  if (withClasses.length === 0) return '';
  if (config.CLASSES === undefined) throw new Error('这几批结果有职业，但 --sim 指的规则没有职业，查不到名字');
  const classes = config.CLASS_IDS.map((id) => ({ id, name: config.CLASSES[id].name }));
  const parts = [scoreTable(groups, classes, config)];
  for (const { label, records } of withClasses) {
    const suffix = groups.length > 1 ? `（${label}）` : '';
    const kills = records.flatMap((r) => r.deaths.filter((d) => d.by === 'fighter').map((d) => [r.players[d.killerId].classId, r.players[d.id].classId]));
    const finals = records.filter((r) => r.duel !== null).map((r) => {
      const loser = r.duel.ids[0] === r.winnerId ? r.duel.ids[1] : r.duel.ids[0];
      return [r.players[r.winnerId].classId, r.players[loser].classId];
    });
    parts.push(pairTable(`行杀列${suffix}`, kills, classes), pairTable(`最后两人行赢列${suffix}`, finals, classes));
  }
  return parts.join('\n\n');
}

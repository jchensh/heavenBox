// 汇总（纯计算）：把每个对象的量数按“是谁”和“站在哪个环带”分组，出平均、最小、最大，再排成白话的 Markdown 表。

export const RING_NAMES = ['古林', '原野', '废堡', '王座'];
export const MONSTER_NAMES = ['', '棘妖', '荒牙狼', '灰疤兽人', '烬鳞龙裔', '烬冠禁卫'];
/** 合格线（隔壁 RTS 的验收线）：活的东西比脚下的地面亮 8～14 级。 */
export const DELTA_MIN = 8;
export const DELTA_MAX = 14;

/** 这个对象归哪一组（表里的一行）。 */
export function groupOf(item) {
  if (item.kind === 'self') return '主角';
  if (item.kind === 'fighter') return '其他战士';
  if (item.kind === 'monster') return item.boss ? '首领古龙' : `${item.tier} 档怪·${MONSTER_NAMES[item.tier] ?? '怪'}`;
  if (item.kind === 'loot') return '掉落·散件';
  return '掉落·遗物';
}
/** 表里各行的先后。 */
export function groupOrder(name) {
  const fixed = ['主角', '其他战士'];
  if (fixed.includes(name)) return fixed.indexOf(name);
  if (name.startsWith('首领')) return 20;
  if (name.startsWith('掉落')) return name.endsWith('散件') ? 30 : 31;
  return 10 + Number.parseInt(name, 10);
}

const mean = (values) => (values.length === 0 ? Number.NaN : values.reduce((a, b) => a + b, 0) / values.length);
const median = (values) => {
  if (values.length === 0) return Number.NaN;
  const s = [...values].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (v) => Math.round(v * 10) / 10;

/** 一组量数 → 一行汇总。只算取样够的（ok）而且截图前后没挪动的（moved 不为 true）。 */
export function summarizeGroup(results) {
  const used = results.filter((r) => r.ok && !r.moved);
  const deltas = used.map((r) => r.delta);
  return {
    count: used.length,
    skipped: results.length - used.length,
    delta: round1(mean(deltas)),
    // 不分亮暗，和地面差多少级（这个游戏的草地很亮，很多东西是靠“比地面暗”分出来的）。
    contrast: round1(mean(deltas.map(Math.abs))),
    deltaMin: round1(Math.min(...deltas)),
    deltaMax: round1(Math.max(...deltas)),
    bodyL: round1(mean(used.map((r) => r.bodyL))),
    groundL: round1(mean(used.map((r) => r.groundL))),
    groundStd: round1(median(used.map((r) => r.groundStd))),
    groundFine: Math.round(median(used.map((r) => r.groundFine ?? 0)) * 100) / 100,
    pop: Math.round(mean(used.map((r) => r.pop)) * 100) / 100,
    nearWhite: Math.round(mean(used.map((r) => r.nearWhite)) * 1000) / 1000,
    darker: used.filter((r) => r.delta < 0).length,
  };
}

/** 判一句话：达标 / 偏低 / 比地面暗 / 偏高。 */
export function verdict(delta) {
  if (!Number.isFinite(delta)) return '没量到';
  if (delta < 0) return '比地面暗';
  if (delta < DELTA_MIN) return '偏低';
  if (delta > DELTA_MAX) return '偏高';
  return '达标';
}

/**
 * 全部量数 → 分组表：rows[组名][环带] = 一行汇总，另有每个环带的地面起伏。
 * results 里每条要带 ring（0～3）和 groupOf 用到的字段。
 */
export function summarize(results) {
  const rows = new Map();
  for (const r of results) {
    const name = groupOf(r), ring = r.ring;
    if (!rows.has(name)) rows.set(name, new Map());
    const byRing = rows.get(name);
    if (!byRing.has(ring)) byRing.set(ring, []);
    byRing.get(ring).push(r);
  }
  const names = [...rows.keys()].sort((a, b) => groupOrder(a) - groupOrder(b));
  const table = names.map((name) => ({
    name,
    rings: RING_NAMES.map((_, ring) => summarizeGroup(rows.get(name).get(ring) ?? [])),
    all: summarizeGroup([...rows.get(name).values()].flat()),
  }));
  const ground = RING_NAMES.map((_, ring) => {
    const used = results.filter((r) => r.ring === ring && r.ok && !r.moved);
    return {
      count: used.length, groundL: round1(mean(used.map((r) => r.groundL))), groundStd: round1(median(used.map((r) => r.groundStd))),
      groundFine: Math.round(median(used.map((r) => r.groundFine ?? 0)) * 100) / 100,
    };
  });
  return { table, ground };
}

const cell = (s) => (s.count === 0 ? '—' : `${s.delta >= 0 ? '+' : ''}${s.delta.toFixed(1)}（${s.count} 个，${s.deltaMin.toFixed(1)}～${s.deltaMax.toFixed(1)}）${verdict(s.delta) === '达标' ? '' : ' ' + verdict(s.delta)}`);

/** 分组表 → Markdown（白话）。title = 这张表量的是什么。 */
export function markdownSummary(summary, title) {
  const lines = [`### ${title}`, '', `身体比脚下的地面亮多少级（L*，0 黑 100 白）。合格线 +${DELTA_MIN}～+${DELTA_MAX}；括号里是量了几个、最小～最大。`, ''];
  lines.push(`| 对象 | ${RING_NAMES.join(' | ')} | 四环合计 |`, `|:--|${RING_NAMES.map(() => ':--').join('|')}|:--|`);
  for (const row of summary.table) lines.push(`| ${row.name} | ${row.rings.map(cell).join(' | ')} | ${cell(row.all)} |`);
  lines.push('', '不分亮暗，和地面差多少（前一个数 = 明暗差的绝对值，L* 级；后一个数 = 身体取样里有多大比例的像素和地面的色差大到一眼分得开）：', '');
  const apart = (s) => (s.count === 0 ? '—' : `${s.contrast.toFixed(1)} 级 / ${Math.round(s.pop * 100)}%`);
  lines.push(`| 对象 | ${RING_NAMES.join(' | ')} | 四环合计 |`, `|:--|${RING_NAMES.map(() => ':--').join('|')}|:--|`);
  for (const row of summary.table) lines.push(`| ${row.name} | ${row.rings.map(apart).join(' | ')} | ${apart(row.all)} |`);
  lines.push('', '脚下那一圈地面自己的情况（给“地面细节”用：加了细节以后“细碎纹理”应该变大，上面“和地面差多少”不能变小）：', '');
  lines.push(`| | ${RING_NAMES.join(' | ')} |`, `|:--|${RING_NAMES.map(() => ':--').join('|')}|`);
  lines.push(`| 地面平均亮度 L* | ${summary.ground.map((g) => (g.count === 0 ? '—' : g.groundL.toFixed(1))).join(' | ')} |`);
  lines.push(`| 地面细碎纹理（隔几个像素的明暗差，L* 级，各取样圈的中位数） | ${summary.ground.map((g) => (g.count === 0 ? '—' : g.groundFine.toFixed(2))).join(' | ')} |`);
  lines.push(`| 地面明暗起伏（L* 标准差，含影子和深浅渐变，各取样圈的中位数） | ${summary.ground.map((g) => (g.count === 0 ? '—' : g.groundStd.toFixed(1))).join(' | ')} |`);
  lines.push(`| 量了几圈 | ${summary.ground.map((g) => g.count).join(' | ')} |`);
  return lines.join('\n');
}

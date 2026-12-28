// 报告（纯计算）：每个场景的量数 → 一份汇总（按“哪张表”分）→ 白话的 Markdown；另有改前改后并排比。
import { DELTA_MAX, DELTA_MIN, markdownSummary, RING_NAMES, summarize } from './summarize.mjs';
import { SET_TITLES } from './scenes.mjs';

/** records = 每个场景每个时刻一条（见 tools/readability.mjs）；meta = 这次是怎么量的。 */
export function buildReport(records, meta) {
  const sets = {};
  for (const name of [...new Set(records.map((r) => r.set))]) {
    const items = records.filter((r) => r.set === name).flatMap((r) => r.items);
    sets[name] = summarize(items);
  }
  return { meta, line: { min: DELTA_MIN, max: DELTA_MAX }, sets, scenes: records };
}

const pct = (v) => `${(v * 100).toFixed(2)}%`;

export function reportMarkdown(report) {
  const { meta } = report, lines = [];
  lines.push('# 可读性量数', '', `预览 ${meta.url}，地图种子 ${meta.seed}，画面 ${meta.width}×${meta.height}，${meta.when}。`, '');
  for (const [name, summary] of Object.entries(report.sets)) lines.push(markdownSummary(summary, SET_TITLES[name] ?? name), '');
  lines.push('### 每个场景', '', '整屏平均亮度是 0～255；“玩家看到的”带着 HUD，“只留压暗”是藏掉名牌、血条和面板以后（身体和地面在这张上量）。', '');
  lines.push('| 场景 | 说的是 | 第几秒 | 镜头 | 整屏平均亮度（玩家看到的 / 只留压暗） | 近白像素（玩家看到的 / 只留压暗） | 量到 | 没算数 |', '|:--|:--|--:|--:|:--|:--|--:|--:|');
  for (const s of report.scenes) {
    if (s.error !== undefined) {
      lines.push(`| ${s.id} | ${s.note} | — | — | 失败：${s.error} | — | 0 | 0 |`);
      continue;
    }
    lines.push(`| ${s.id} | ${s.note} | ${s.t} | ${s.distance === null ? '—' : s.distance.toFixed(0) + ' 米'} | ${s.screenSeen.luma.toFixed(1)} / ${s.screenClean.luma.toFixed(1)} | ${pct(s.screenSeen.nearWhite)} / ${pct(s.screenClean.nearWhite)} | ${s.measured} | ${s.skipped} |`);
  }
  const problems = report.scenes.filter((s) => (s.problems ?? []).length > 0);
  if (problems.length > 0) {
    lines.push('', '**要注意：**', '');
    for (const s of problems) lines.push(`- ${s.id} 第 ${s.t} 秒：${s.problems.join('；')}`);
  }
  return lines.join('\n');
}

const signed = (v) => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}` : '—');

/** 改前改后并排：每张表里每类对象的差值（四环合计和各环），以及各环地面的明暗起伏。 */
export function compareMarkdown(before, after) {
  const lines = ['# 和上一次比（改前 → 改后）', ''];
  for (const [name, now] of Object.entries(after.sets)) {
    const old = before.sets?.[name];
    if (old === undefined) continue;
    lines.push(`### ${SET_TITLES[name] ?? name}`, '', `| 对象 | ${RING_NAMES.join(' | ')} | 四环合计 |`, `|:--|${RING_NAMES.map(() => ':--').join('|')}|:--|`);
    for (const row of now.table) {
      const was = old.table.find((r) => r.name === row.name);
      const pair = (a, b) => (b.count === 0 ? '—' : `${a === undefined || a.count === 0 ? '—' : signed(a.delta)} → ${signed(b.delta)}`);
      lines.push(`| ${row.name} | ${row.rings.map((r, i) => pair(was?.rings[i], r)).join(' | ')} | ${pair(was?.all, row.all)} |`);
    }
    lines.push(`| 地面细碎纹理 | ${now.ground.map((g, i) => (g.count === 0 ? '—' : `${old.ground[i]?.count > 0 && old.ground[i].groundFine !== undefined ? old.ground[i].groundFine.toFixed(2) : '—'} → ${g.groundFine.toFixed(2)}`)).join(' | ')} | |`);
    lines.push(`| 地面明暗起伏 | ${now.ground.map((g, i) => (g.count === 0 ? '—' : `${old.ground[i]?.count > 0 ? old.ground[i].groundStd.toFixed(1) : '—'} → ${g.groundStd.toFixed(1)}`)).join(' | ')} | |`);
    lines.push(`| 地面平均亮度 | ${now.ground.map((g, i) => (g.count === 0 ? '—' : `${old.ground[i]?.count > 0 ? old.ground[i].groundL.toFixed(1) : '—'} → ${g.groundL.toFixed(1)}`)).join(' | ')} | |`, '');
  }
  return lines.join('\n');
}

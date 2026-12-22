/**
 * 把很多局的原始记录（collect.mjs）汇总成一张指标表，并能把两批结果并排比较。
 * 每个指标是一行：{ key, name, value（数字或 null）, text（给人看的写法）, target（评审文档的观察区间，没有为空串） }。
 */

/** 上中位数：排序后取第 floor(n/2)+1 个（64 个样本取第 33 个），和评审文档附录第 4 条一致。 */
export function upperMedian(values) {
  const v = values.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return v.length > 0 ? v[Math.floor(v.length / 2)] : null;
}

/** 分位数（0～1），用来看“大多数对局”落在哪。 */
export function quantile(values, q) {
  const v = values.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return v.length > 0 ? v[Math.min(v.length - 1, Math.floor(v.length * q))] : null;
}

const mean = (values) => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null);
const seconds = (v) => (v === null ? '—' : `${Math.round(v)} 秒`);
const percent = (hit, all) => (all > 0 ? `${((hit / all) * 100).toFixed(1)}%（${hit}/${all}）` : '—');

function secondsRow(key, name, value, target = '') {
  return { key, name, value, text: seconds(value), target };
}
function shareRow(key, name, list, test, target = '') {
  const hit = list.filter(test).length;
  return { key, name, value: list.length > 0 ? hit / list.length : null, text: percent(hit, list.length), target };
}

/** 一批对局 → 指标行。 */
export function summarize(records) {
  const duels = records.map((r) => r.duel).filter((d) => d !== null);
  const rows = [];
  const deathSeconds = (n) => records.map((r) => r.deaths[n]?.second ?? null);
  const pvp = records.flatMap((r) => r.deaths.filter((d) => d.by === 'fighter'));
  const windows = records.reduce((a, r) => a + r.loot.windows, 0);
  const windowsHit = records.reduce((a, r) => a + r.loot.windowsHit, 0);

  rows.push({ key: 'matches', name: '统计局数', value: records.length, text: String(records.length), target: '' });

  // ── 整局 ──
  const ends = records.map((r) => r.end);
  rows.push(secondsRow('match-seconds', '单局时长（上中位数）', upperMedian(ends), '480～720 秒'));
  rows.push({ key: 'match-spread', name: '单局时长（最短 / 10% / 90% / 最长）', value: null, text: `${[Math.min(...ends), quantile(ends, 0.1), quantile(ends, 0.9), Math.max(...ends)].map((v) => Math.round(v)).join(' / ')} 秒`, target: '' });
  rows.push(shareRow('match-in-range', '单局时长落在 480～720 秒', records, (r) => r.end >= 480 && r.end <= 720));
  rows.push(secondsRow('first-item', '首次穿上装备（上中位数，按人）', upperMedian(records.flatMap((r) => r.firstItem)), '10～20 秒'));
  rows.push(secondsRow('first-pvp-damage', '首次玩家间有效伤害', upperMedian(records.map((r) => r.firstPvpDamage))));
  rows.push(secondsRow('first-death', '首次淘汰', upperMedian(deathSeconds(0)), '100～180 秒'));

  // ── 领先与夺冠 ──
  for (const minute of [3, 5, 7]) {
    const live = records.filter((r) => r.minuteRanks[minute] !== undefined);
    rows.push(shareRow(`power-first-${minute}m`, `第 ${minute} 分钟战力第一最终夺冠`, live, (r) => r.minuteRanks[minute].first === r.winnerId, minute === 5 ? '45%～60%' : ''));
  }
  rows.push(shareRow('pvp-higher-power', '玩家淘汰中战力更高者完成的比例', pvp, (d) => d.powerRatio > 1));

  // ── 首领（现在会换代，所以“击杀者夺冠”分三种量法） ──
  const withBoss = records.filter((r) => r.bossKills.length > 0);
  rows.push(shareRow('boss-first-killer-wins', '第 1 代古龙击杀者夺冠', withBoss, (r) => r.bossKills[0].killerId === r.winnerId, '40%～55%'));
  rows.push(shareRow('boss-last-killer-wins', '最后一只古龙击杀者夺冠', withBoss, (r) => r.bossKills[r.bossKills.length - 1].killerId === r.winnerId));
  rows.push(shareRow('winner-killed-boss', '冠军至少打死过一只古龙', withBoss, (r) => r.bossKills.some((k) => k.killerId === r.winnerId)));
  rows.push({ key: 'boss-kills', name: '每局打死几只古龙（平均）', value: mean(records.map((r) => r.bossKills.length)), text: mean(records.map((r) => r.bossKills.length)).toFixed(2), target: '' });
  rows.push(secondsRow('boss-first-death', '第 1 代古龙死亡', upperMedian(records.map((r) => r.bossKills[0]?.second ?? null)), '300～420 秒'));
  rows.push(shareRow('boss-contested', '至少两名玩家攻击过同一只古龙（按只算）', records.flatMap((r) => r.bossKills), (k) => k.attackers >= 2, '50% 以上'));

  // ── 搜刮 ──
  rows.push({ key: 'loot-hit', name: '搜刮窗口内受到玩家伤害', value: windows > 0 ? windowsHit / windows : null, text: percent(windowsHit, windows), target: '5%～12%' });

  // ── 最后两人 ──
  const durations = duels.map((d) => d.duration);
  rows.push({ key: 'duel-matches', name: '出现过“最后两人”的局数', value: duels.length, text: String(duels.length), target: '' });
  rows.push(secondsRow('duel-start', '进入最后两人的时刻', upperMedian(duels.map((d) => d.start))));
  rows.push(secondsRow('duel-seconds', '最后两人阶段时长（上中位数）', upperMedian(durations), '45～90 秒'));
  rows.push({ key: 'duel-spread', name: '最后两人阶段时长（10% / 25% / 75% / 90% / 最长）', value: null, text: `${[0.1, 0.25, 0.75, 0.9].map((q) => Math.round(quantile(durations, q))).join(' / ')} / ${Math.round(Math.max(...durations))} 秒`, target: '' });
  rows.push(shareRow('duel-in-range', '最后两人阶段落在 45～90 秒', duels, (d) => d.duration >= 45 && d.duration <= 90));
  rows.push(shareRow('duel-short', '最后两人阶段短于 45 秒', duels, (d) => d.duration < 45));
  rows.push(shareRow('duel-long', '最后两人阶段超过 90 秒', duels, (d) => d.duration > 90));
  rows.push(secondsRow('duel-contact', '最后两人到首次交手机会（相距 12 米内）', upperMedian(duels.map((d) => d.contact ?? d.duration)), '15～25 秒'));
  rows.push(shareRow('duel-contact-25', '25 秒内出现交手机会', duels, (d) => d.contact !== null && d.contact <= 25, '大多数'));
  // 附录没写“一直没互相打中”怎么算：按整个阶段的时长算（等于一直在等），免得把最糟的几局漏掉。
  rows.push(secondsRow('duel-first-damage', '最后两人到首次互相伤害的等待', upperMedian(duels.map((d) => d.firstDamage ?? d.duration))));
  rows.push(shareRow('duel-wait-60', '等待超过 60 秒的局', duels, (d) => (d.firstDamage ?? d.duration) > 60));
  rows.push(shareRow('duel-wait-120', '等待超过 120 秒的局', duels, (d) => (d.firstDamage ?? d.duration) > 120));
  const uneven = duels.filter((d) => d.winnerHadHigherPower !== null);
  rows.push(shareRow('duel-higher-power-wins', '进入最后两人时战力较高者获胜', uneven, (d) => d.winnerHadHigherPower, '60%～75%'));
  for (const [by, name] of [['fighter', '玩家'], ['monster', '怪物'], ['circle', '凋零风暴'], ['time-limit', '15 分钟到点判定']]) {
    rows.push(shareRow(`duel-end-${by}`, `决赛结束于${name}`, duels, (d) => d.endedBy === by));
  }
  rows.push(secondsRow('duel-storm', '决赛里每人待在风暴里的时间（平均）', mean(duels.flatMap((d) => d.stormSeconds))));
  const weaker = duels.map((d) => Math.min(...d.hpFractions));
  rows.push({ key: 'duel-low-hp', name: '进入决赛时血少的一方剩多少血（上中位数）', value: upperMedian(weaker), text: weaker.length > 0 ? `${Math.round(upperMedian(weaker) * 100)}%` : '—', target: '' });
  rows.push({ key: 'duel-distance', name: '进入决赛时两人相距（10% / 上中位数 / 90%）', value: upperMedian(duels.map((d) => d.distance)), text: duels.length > 0 ? `${[quantile(duels.map((d) => d.distance), 0.1), upperMedian(duels.map((d) => d.distance)), quantile(duels.map((d) => d.distance), 0.9)].map((v) => Math.round(v)).join(' / ')} 米` : '—', target: '' });
  rows.push(shareRow('duel-boss-alive', '进入决赛时古龙活着', duels, (d) => d.bossAlive));
  return rows;
}

/** 一批或几批结果并排的 Markdown 表。groups = [{ label, rows }]，行按第一批的顺序对齐。 */
export function markdownTable(groups) {
  const head = ['指标', ...groups.map((g) => g.label), '观察区间'];
  const lines = [`| ${head.join(' | ')} |`, `| --- | ${groups.map(() => '---:').join(' | ')} | ---: |`];
  for (const row of groups[0].rows) {
    const cells = groups.map((g) => g.rows.find((r) => r.key === row.key)?.text ?? '—');
    lines.push(`| ${row.name} | ${cells.join(' | ')} | ${row.target} |`);
  }
  return lines.join('\n');
}

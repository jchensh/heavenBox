/**
 * 核对一局局域网对战的录像：照录像里记的操作把这一局原样重放一遍，看状态指纹对不对得上，再列出名次和每个真人的操作统计。
 * 录像是试玩服务写的（<服务目录>/replays/*.ndjson，见 tools/play-host.mjs）；怎么记、怎么重放在 assets/net/net-log.ts。
 *
 *   node tools/replay-check.mjs <录像文件.ndjson> [--root <服务目录>]
 *
 * 用哪一版规则重放：录像开头写着它是哪个发布目录里的规则（dir），就从 <服务目录>/releases/<dir>/host/ 里装载那一版；
 * 那个目录已经删了，就按开头里的 12 位版本号再找一遍；还找不到，改用项目里现在的规则，并说明“规则改过的话结果会对不上”。
 * 服务目录不写的话：录像就在某个服务目录的 replays/ 里时用那个，否则用 <项目>/.play。
 *
 * 退出码：0 = 从头到尾都核对过、对得上；1 = 对不上、没法核对、录像读不了；2 = 用法不对；
 *         3 = 有指纹的部分对得上，但最后一个指纹以后还有一段没有东西可以对（服务被强行停掉的一局会这样，最多差 599 步；
 *             有人把后面的指纹和结束行删掉、再改后面的操作，也是这个样子——所以这一段里的操作统计不能当真）。
 * 核对不了的：录像开头的对局编号、开局时刻、版本号（不在对局状态里，改了查不出）；指纹没有密钥，防不了认真的造假。
 * 统计只出数字，不下“谁用了外挂”的结论。录像里有种子和密钥，不要发给别人。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildStamp, hostDir } from './play-host.mjs';

const TOOLS = dirname(fileURLToPath(import.meta.url));
const TICKS_PER_SECOND = 60;

/** 这个目录里有没有重放要用的两个文件。 */
function hasRules(dir) {
  return existsSync(join(dir, 'net', 'net-log.ts')) && existsSync(join(dir, 'sim', 'match.ts'));
}

/** 录像的第一行（读不了返回 null；真正的核对在 replayLog 里，这里只是为了找规则）。 */
function readHead(text) {
  try {
    const head = JSON.parse(text.split('\n').find((line) => line.trim() !== '') ?? '');
    return head !== null && typeof head === 'object' && !Array.isArray(head) ? head : null;
  } catch {
    return null;
  }
}

/** 用哪里的规则重放：{ dir, note, exact }。exact = 就是录这一局时的那一版。 */
export function findRules(root, head, project = join(TOOLS, '..')) {
  const releases = join(root, 'releases');
  const named = head?.dir;
  if (typeof named === 'string' && /^[\w.-]+$/.test(named) && !named.startsWith('.') && hasRules(hostDir(root, named))) {
    return { dir: hostDir(root, named), note: `录这一局时发布的那一版（${named}）`, exact: true };
  }
  const stamp = typeof head?.release === 'string' ? head.release : '';
  if (stamp !== '') {
    let names = [];
    try {
      names = readdirSync(releases, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort().reverse();
    } catch { /* 没有这个目录就当没有 */ }
    for (const name of names) {
      if (!hasRules(hostDir(root, name))) continue;
      try {
        if (buildStamp(readFileSync(join(releases, name, 'index.html'), 'utf8')) === stamp) return { dir: hostDir(root, name), note: `版本号相同的一版（${name}）；录的时候那个发布目录已经不在了`, exact: false };
      } catch { /* 这一版没有首页，跳过 */ }
    }
  }
  const local = join(project, 'assets');
  // 说明里不写目录：这段输出常被整段贴给别人看，不该带着这台电脑上的盘符和路径。
  if (hasRules(local)) return { dir: local, note: '项目里现在的规则', exact: false };
  return null;
}

// ───────────────────────── 排版 ─────────────────────────

/** 一段字在等宽终端里占几格（汉字、全角符号占两格）。 */
function width(text) {
  let n = 0;
  for (const ch of text) n += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return n;
}
function table(rows) {
  const widths = [];
  for (const row of rows) row.forEach((cell, i) => { widths[i] = Math.max(widths[i] ?? 0, width(cell)); });
  return rows.map((row) => `  ${row.map((cell, i) => cell + ' '.repeat(widths[i] - width(cell))).join('  ').trimEnd()}`).join('\n');
}
const percent = (share) => `${Math.round(share * 100)}%`;
const seconds = (ticks) => `${(ticks / TICKS_PER_SECOND).toFixed(1)} 秒`;

/** classNames = 职业代号 → 中文名（从重放用的那一版规则里读的；读不到的照代号写）。 */
function standingsText(standings, classNames = {}) {
  const rows = [['名次', '名字', '座位', '职业', '击败']];
  for (const s of standings) rows.push([s.rank > 0 ? String(s.rank) : '没打完', s.name, String(s.seat), s.classId === null || s.classId === undefined ? '无' : (classNames[s.classId] ?? s.classId), String(s.kills)]);
  return table(rows);
}

/** 那一版规则里每个职业叫什么（config.ts 的 CLASSES）；读不到返回空的。 */
async function loadClassNames(url) {
  const names = {};
  try {
    const { CLASSES } = await import(url);
    for (const [id, row] of Object.entries(CLASSES ?? {})) if (typeof row?.name === 'string' && row.name !== '') names[id] = row.name;
  } catch { /* 旧的规则里没有职业：照代号写 */ }
  return names;
}

function auditText(seats) {
  const rows = [['座位', '名字', '自己操作', '电脑代打', '按键/分钟', '冲刺', '技能', '拾取', '替换', '分解', '在走', '变向/秒', '朝他来的预警', '有反应', '反应中位数', '不到 100 毫秒']];
  for (const a of seats) {
    rows.push([
      String(a.seat), a.name, seconds(a.ticks), seconds(a.botTicks), a.apm.toFixed(1),
      String(a.dashes), String(a.skills), String(a.interacts), String(a.lootReplace), String(a.lootDismantle),
      percent(a.moveShare), a.turnsPerSecond.toFixed(2), String(a.threats), String(a.reactions),
      a.reactionMedianTicks === null ? '—' : `${a.reactionMedianTicks} 步（${Math.round((a.reactionMedianTicks * 1000) / TICKS_PER_SECOND)} 毫秒）`,
      `${a.reactionFast} 次（${percent(a.reactionFastShare)}）`,
    ]);
  }
  return table(rows);
}

/** 核对的结论：一句话，和它算不算通过。 */
function verdict(result) {
  if (result.problem !== null) return `没法核对：${result.problem}`;
  if (result.firstMismatchTick !== null) {
    return `核对不上：第 ${result.firstMismatchTick} 步的状态和录像里记的不一样（岔开的地方在它前面 600 步之内）。录像被改过，或者重放用的规则不是录的时候那一版。`;
  }
  if (result.checked === 0) return `没法核对：录像里一个指纹都没有（这一局不到 600 步就停了）。重放了 ${result.ticks} 步。`;
  if (result.complete) return `核对通过：重放了 ${result.ticks} 步，${result.checked} 个指纹全部对得上，赢家和名次和录像里记的一样。`;
  const why = result.aborted !== null ? `中断了（${result.aborted}）` : '服务中途停了';
  const unverified = result.unverifiedTicks ?? 0;
  if (unverified === 0) return `核对通过：重放了 ${result.ticks} 步，${result.checked} 个指纹全部对得上，一直对到停下的那一步。这一局没有打完：${why}。`;
  return `只核对了前 ${result.ticks - unverified} 步：${result.checked} 个指纹全部对得上，但最后 ${unverified} 步没有指纹可以对（这一局没有打完：${why}）。`
    + '这一段里的操作是真是假说不了，下面的名次和统计把这一段也算进去了，不能当真。';
}

/** 退出码（见文件开头）。 */
export function exitCode(result) {
  if (!result.ok) return 1;
  return (result.unverifiedTicks ?? 0) > 0 ? 3 : 0;
}

// ───────────────────────── 入口 ─────────────────────────

async function main(argv) {
  const rootAt = argv.indexOf('--root');
  const rootOption = rootAt < 0 ? undefined : argv[rootAt + 1];
  const files = argv.filter((arg, i) => !arg.startsWith('--') && (rootAt < 0 || i !== rootAt + 1));
  // 不认识的选项不能悄悄当没看见：写错了的人会以为它生效了。
  const unknown = argv.filter((arg) => arg.startsWith('--') && arg !== '--root');
  if (files.length !== 1 || unknown.length > 0 || (rootAt >= 0 && (rootOption === undefined || rootOption.startsWith('--')))) {
    if (unknown.length > 0) console.error(`不认识的选项：${unknown.join(' ')}`);
    console.error('用法：node tools/replay-check.mjs <录像文件.ndjson> [--root <服务目录>]');
    return 2;
  }
  const file = resolve(files[0]);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') console.error(`找不到这个录像文件：${files[0]}（录像在 <服务目录>\\replays\\ 里，文件名是 年月日-时分秒-对局编号.ndjson）`);
    else if (error?.code === 'EISDIR') console.error(`给的是一个文件夹，不是录像文件：${files[0]}（要给里面的某一个 .ndjson 文件）`);
    else console.error(`读不了录像：${error.message}`);
    return 1;
  }
  // 录像就在某个服务目录的 replays/ 里：那个目录就是服务目录。
  const beside = dirname(dirname(file));
  const root = resolve(rootOption ?? (basename(dirname(file)) === 'replays' && existsSync(join(beside, 'releases')) ? beside : join(TOOLS, '..', '.play')));
  const head = readHead(text);
  // 第一行就不是录像的开头：直接说给错了文件，不往下找规则（免得先看到两行讲“规则是哪一版”的话，以为是录像坏了）。
  if (head === null || head.k !== 'head') {
    console.log(`没法核对：这不是对战录像文件（${basename(file)}）。录像是试玩服务写在 <服务目录>\\replays\\ 里的 .ndjson 文件。`);
    return 1;
  }
  const rules = findRules(root, head);
  if (rules === null) {
    console.error(`找不到重放要用的规则：${root} 里没有这一版，项目里也没有 assets/net 和 assets/sim。`);
    return 1;
  }

  console.log(`录像：${basename(file)}`);
  if (head !== null && typeof head.matchId === 'number') {
    const started = typeof head.startedAt === 'number' ? new Date(head.startedAt).toLocaleString('zh-CN', { hour12: false }) : '不知道';
    console.log(`对局：编号 ${head.matchId}，${started} 开打，版本号 ${head.release === '' || head.release === undefined ? '（没有）' : head.release}，真人 ${head.options?.humanCount ?? '?'} 个`);
  }
  console.log(`规则：${rules.note}`);
  if (!rules.exact) console.log('【注意】这不一定是录这一局时的那一版规则：规则改过的话，下面会报“对不上”，那不说明录像有问题。');

  const at = (path) => pathToFileURL(join(rules.dir, path)).href;
  let result;
  try {
    const [log, sim] = await Promise.all([import(at('net/net-log.ts')), import(at('sim/match.ts'))]);
    result = log.replayLog(text, { createMatch: sim.createMatch, stepMatch: sim.stepMatch });
  } catch (error) {
    console.error(`规则装载不了：${error.message}`);
    return 1;
  }
  const classNames = await loadClassNames(at('sim/config.ts'));

  console.log('');
  console.log(verdict(result));
  if (result.standings.length > 0) {
    console.log('');
    console.log(`名次（重放出来的${result.complete ? '' : '；这一局没打完，还活着的没有名次'}）：`);
    console.log(standingsText(result.standings, classNames));
  }
  if (result.seats.length > 0) {
    console.log('');
    console.log('每个真人的操作统计（只算他自己在操作、而且活着的时间；电脑代打的另算）：');
    console.log(auditText(result.seats));
    console.log('  “反应”= 别人朝他放技能的预警出现以后，到他下一次按冲刺或者变方向用了几步（60 步是 1 秒，最快 1 步；1.5 秒内没动算没反应）。');
    console.log('  这些只是数字，不说明谁用了外挂。');
  }
  return exitCode(result);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));

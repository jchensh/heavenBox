/**
 * 把构建好的 dist 发布到长期试玩服务（http://localhost:8800/ ，见 play-server.mjs）。
 *
 *   node tools/play-publish.mjs                              # 发布本目录的 dist
 *   node tools/play-publish.mjs --dist <另一份 dist>          # 发布别处构建的
 *   node tools/play-publish.mjs --root <.play 目录> --keep 3  # 发到哪里、一共留几份（默认 <项目>/.play、3 份）
 *   node tools/play-publish.mjs --force                       # 成品和规则源码核对不上也照发（见下）
 *
 * 先整份拷好、核对过大小，最后才改 current.json，所以网址不会断，也不会有一半新一半旧的时候。
 * 服务不用重启：刷新网页就是新版。先跑 `forgeax project build`，本工具不构建。
 *
 * 【成品和规则源码必须是同一版】成品来自 dist（构建那一刻的代码），规则源码拷的是本工具所在项目里现在的 assets。发布前核对：
 * 成品首页里写的 12 位版本号是这个仓库里的一个提交，而且 assets 下 sim、net、shared 三个目录里要拷的文件和那个提交一模一样
 * （构建以后又改过、没提交的改动、另一个目录构建的成品，都会对不上）。对不上就不发布并说明差在哪：网页一版、裁判另一版，
 * 两边互报的版本号却相同，谁也拦不住，对战里会出现画面和实际对不上这类很难查的问题。先重新构建；确实要发就加 --force。
 *
 * 【清旧版本】留着现在这份和最近几份。更早的：
 *  - 有一局正在用它打（replays/ 里它的录像两分钟内还在写）：整份留着，这一局里开着旧网页的人还会来要旧文件；
 *  - replays/ 里还有录像是用它的规则录的：只删成品，留下 host/（每份不到 1 MB），tools/replay-check.mjs 才能用当时那一版规则核对；
 *  - 都不是：整份删掉。
 * 发布到一半被打断留下的半成品目录（名字以点开头）下一次发布时清掉。
 *
 * 除了成品，每一版还带一份 host/：局域网对战时服务器走的规则源码（本项目 assets 下 sim、net、shared 三个目录里不是测试的 .ts，
 * 外加一个写着 "type": "module" 的 package.json）。服务器按“现在发的是哪一版”装载那一版的规则（tools/play-host.mjs），
 * 所以规则和网页永远是同一版。拷完会核对 host/ 里每一处引入都落在拷过去的文件上，对不上就不发布。
 * 四个服务脚本（server / lan / ws / host）也一起换成仓库里现在的；已经在跑的服务要重启才用上新脚本（pwsh tools/play-service.ps1 install）。
 */
import { execFileSync } from 'node:child_process';
import { closeSync, copyFileSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentRelease } from './play-server.mjs';

const TOOLS = dirname(fileURLToPath(import.meta.url));
/** 服务器走规则要用的三个目录（assets 底下）。 */
export const HOST_PARTS = ['sim', 'net', 'shared'];
/** 这个时间以内还在写的录像算“这一局正在打”（毫秒）：对局中每 10 秒至少写一行指纹。 */
export const LIVE_REPLAY_MS = 120_000;
const REPLAY_NAME = /^\d{8}-\d{6}-\d+\.ndjson$/;
const RELEASE_NAME = /^\d{8}-\d{6}-[\w]+$/;
/** 拷进服务目录的脚本：仓库里的名字 → 服务目录里的名字。 */
export const PLAY_SCRIPTS = [['play-server.mjs', 'server.mjs'], ['play-lan.mjs', 'lan.mjs'], ['play-ws.mjs', 'ws.mjs'], ['play-host.mjs', 'host.mjs']];

/** 一个目录里所有文件：相对路径 → 大小。 */
function sizes(dir, prefix = '', out = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) sizes(join(dir, entry.name), `${path}/`, out);
    else out.set(path, statSync(join(dir, entry.name)).size);
  }
  return out;
}

/** 把规则源码拷进 hostDir：三个目录顶层的 .ts，不要测试。返回拷了几个文件。 */
export function copyHostSources(assets, hostDir) {
  let count = 0;
  for (const part of HOST_PARTS) {
    const from = join(assets, part);
    if (!existsSync(from)) throw new Error(`找不到规则源码：${from}`);
    mkdirSync(join(hostDir, part), { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts') || entry.name.endsWith('.d.ts')) continue;
      copyFileSync(join(from, entry.name), join(hostDir, part, entry.name));
      count++;
    }
  }
  // Node 靠它知道这些 .ts 是 ES 模块。
  writeFileSync(join(hostDir, 'package.json'), '{"type":"module"}\n');
  return count;
}

/** 一段源码里引入了哪些模块（import … from、export … from、import '…'、import('…')）。注释里的不算。 */
export function importSpecifiers(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const found = [];
  for (const m of code.matchAll(/\bfrom\s*(['"])([^'"\n]+)\1|\bimport\s*\(\s*(['"])([^'"\n]+)\3\s*\)|\bimport\s*(['"])([^'"\n]+)\5/g)) found.push(m[2] ?? m[4] ?? m[6]);
  return found;
}

/** host/ 里对不上的引入：每条一句话；全对得上是空的。服务器上只有这些文件，引入别的东西装载时就会失败。 */
export function hostImportProblems(hostDir) {
  const problems = [];
  for (const part of readdirSync(hostDir, { withFileTypes: true })) {
    if (!part.isDirectory()) continue;
    for (const name of readdirSync(join(hostDir, part.name))) {
      if (!name.endsWith('.ts')) continue;
      const file = join(hostDir, part.name, name);
      for (const target of importSpecifiers(readFileSync(file, 'utf8'))) {
        const where = `${part.name}/${name} 引入 ${target}`;
        if (!target.startsWith('./') && !target.startsWith('../')) problems.push(`${where}：不是相对路径，服务器上没有这个模块`);
        else if (!target.endsWith('.ts')) problems.push(`${where}：没写 .ts，Node 找不到`);
        else {
          const hit = resolve(dirname(file), target);
          if (relative(hostDir, hit).startsWith('..') || !hit.startsWith(hostDir + sep)) problems.push(`${where}：跑到规则源码外面去了`);
          else if (!existsSync(hit)) problems.push(`${where}：没有这个文件（只拷 sim、net、shared 三个目录顶层不是测试的 .ts）`);
        }
      }
    }
  }
  return problems;
}

/** 留着现在这份和最近发布的几份，别的删掉；只删 releases 底下由本工具命名的目录。 */
export function staleReleases(names, current, keep) {
  const ours = names.filter((name) => RELEASE_NAME.test(name)).sort().reverse();
  const kept = new Set([current, ...ours.filter((name) => name !== current).slice(0, Math.max(0, keep - 1))]);
  return ours.filter((name) => !kept.has(name));
}

/**
 * replays/ 里的录像还指着哪些发布目录（录像第一行开头的 dir，试玩服务写的）：
 * used = 有录像是用它的规则录的；live = 其中有一局现在还在打（没有结束 / 中断那一行，而且 LIVE_REPLAY_MS 以内还在写）。
 * 读不了的录像不算。now = 现在的时刻（毫秒）。
 */
export function releasesInReplays(root, now = Date.now()) {
  const used = new Set(), live = new Set();
  const dir = join(root, 'replays');
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => REPLAY_NAME.test(name));
  } catch { /* 没有录像目录 */ }
  for (const name of names) {
    let fd = null;
    try {
      fd = openSync(join(dir, name), 'r');
      const { size, mtimeMs } = fstatSync(fd);
      const head = Buffer.alloc(Math.min(size, 512));
      readSync(fd, head, 0, head.length, 0);
      const release = /^\{"dir":"([\w.-]+)"/.exec(head.toString('utf8'))?.[1];
      if (release === undefined || release.startsWith('.')) continue;
      used.add(release);
      const tail = Buffer.alloc(Math.min(size, 2048));
      readSync(fd, tail, 0, tail.length, size - tail.length);
      const last = tail.toString('utf8').trimEnd().split('\n').pop() ?? '';
      if (!/^\{"k":"(end|abort)"/.test(last) && now - mtimeMs < LIVE_REPLAY_MS) live.add(release);
    } catch { /* 读不了的录像不拦着清理 */ } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  return { used, live };
}

/**
 * 成品和要拷的规则源码是不是同一版（见文件开头）：全对得上返回空的，否则每条一句话。
 *   stamp  成品首页里的 12 位版本号（没有是 undefined）
 *   repo   规则源码所在的项目目录（里面有 assets/）
 *   git    (参数) => 输出的文字；出错就抛。测试里换成假的
 */
export function sourceProblems({ stamp, repo, git }) {
  if (stamp === undefined || stamp === '') return ['成品的首页里没有版本号，没法核对它和规则源码是不是同一版。'];
  const paths = HOST_PARTS.map((part) => `assets/${part}`);
  // 只看真的会拷进 host/ 的文件：三个目录顶层不是测试的 .ts。
  const copied = (path) => new RegExp(`(^|/)assets/(${HOST_PARTS.join('|')})/[^/]+\\.ts$`).test(path) && !path.endsWith('.test.ts') && !path.endsWith('.d.ts');
  let changed, fresh;
  try {
    changed = git(['-C', repo, 'diff', '--name-only', stamp, '--', ...paths]).split(/\r?\n/).filter(copied);
  } catch {
    return [`这个仓库里找不到成品的版本 ${stamp}：成品不是用这里的代码构建的（另一个目录构建的，或者那个提交这里没有）。`];
  }
  try {
    fresh = git(['-C', repo, 'status', '--porcelain', '--untracked-files=all', '--', ...paths]).split(/\r?\n/)
      .filter((line) => line.startsWith('?? ')).map((line) => line.slice(3).replace(/^"|"$/g, '')).filter(copied);
  } catch {
    fresh = [];
  }
  const files = [...new Set([...changed, ...fresh])];
  if (files.length === 0) return [];
  const shown = files.slice(0, 8).join('、');
  return [`规则源码和成品（${stamp}）不是同一版，这 ${files.length} 个文件构建以后改过或者是新加的：${shown}${files.length > 8 ? ' 等' : ''}。`];
}

/** assets = 规则源码从哪个项目的 assets 目录拷（默认是本工具所在的项目）。 */
export function publish({ dist, root, keep = 3, label, now = new Date(), assets = join(TOOLS, '..', 'assets') }) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`没有构建好的成品：${dist}（先跑 forgeax project build）`);
  if (existsSync(join(dist, 'host'))) throw new Error(`成品里已经有一个 host 目录：${dist}（这个名字留给对战的规则源码）`);
  const releases = join(root, 'releases');
  mkdirSync(releases, { recursive: true });
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const name = `${stamp}-${label}`;
  const target = join(releases, name);
  const staging = join(releases, `.${name}`);
  // 以前发布到一半被打断留下的半成品（“点 + 发布目录名”，名字里带着秒数，不会和这一次同名）先清掉：试玩服务不发它们，只占磁盘。
  for (const entry of readdirSync(releases, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('.') && RELEASE_NAME.test(entry.name.slice(1))) rmSync(join(releases, entry.name), { recursive: true, force: true });
  }
  let hostFiles = 0;
  try {
    cpSync(dist, staging, { recursive: true });
    const from = sizes(dist), to = sizes(staging);
    for (const [path, size] of from) if (to.get(path) !== size) throw new Error(`拷贝不完整：${path}`);
    // 对战的规则源码：和成品一起进这一版，改名之前就位、核对过。
    hostFiles = copyHostSources(assets, join(staging, 'host'));
    const problems = hostImportProblems(join(staging, 'host'));
    if (problems.length > 0) throw new Error(`规则源码里有服务器装载不了的引入，没有发布：\n  ${problems.slice(0, 10).join('\n  ')}`);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  const files = sizes(dist).size;
  renameSync(staging, target);
  // 四个服务脚本一起换（装成后台服务时跑的是这些副本）：免得一新一旧对不上。先写到旁边再改名，不会被读到半截的。
  for (const [from, to] of PLAY_SCRIPTS) {
    copyFileSync(join(TOOLS, from), join(root, `${to}.next`));
    renameSync(join(root, `${to}.next`), join(root, to));
  }
  const next = join(root, 'current.next.json');
  writeFileSync(next, `${JSON.stringify({ release: name, publishedAt: now.toISOString() })}\n`);
  renameSync(next, join(root, 'current.json'));
  // 清旧版本（见文件开头）：正在打的那一版整份留着；还有录像指着的只删成品、留下规则源码；别的整份删。
  const { used, live } = releasesInReplays(root, now.getTime());
  const removed = [], trimmed = [], busy = [...live].filter((old) => old !== name).sort();
  for (const old of staleReleases(readdirSync(releases), currentRelease(root), keep)) {
    if (live.has(old)) continue;
    const dir = join(releases, old);
    if (used.has(old) && existsSync(join(dir, 'host'))) {
      const extra = readdirSync(dir).filter((entry) => entry !== 'host');
      for (const entry of extra) rmSync(join(dir, entry), { recursive: true, force: true });
      if (extra.length > 0) trimmed.push(old);
    } else {
      rmSync(dir, { recursive: true, force: true });
      removed.push(old);
    }
  }
  return { name, files, host: hostFiles, removed, trimmed, busy };
}

function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(name);
    return at < 0 ? fallback : argv[at + 1];
  };
  const project = resolve(TOOLS, '..');
  const dist = resolve(option('--dist', join(project, 'dist')));
  // 引擎把提交号写在成品的首页里：以它为准（dist 可能是别的提交构建的），没有再问 git。
  const stamped = /[0-9a-f]{12}/.exec(/Game\D{0,40}([0-9a-f]{12})/.exec(readFileSync(join(dist, 'index.html'), 'utf8'))?.[0] ?? '')?.[0];
  const label = option('--label', stamped ?? execFileSync('git', ['-C', dirname(dist), 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim());
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`没有构建好的成品：${dist}（先跑 forgeax project build）`);
  // 网页是成品里的，裁判走的规则是这个项目里现在的源码：两样必须是同一版（见文件开头）。
  const problems = sourceProblems({ stamp: stamped, repo: project, git: (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) });
  if (problems.length > 0) {
    if (!argv.includes('--force')) {
      console.error(`没有发布：${problems.join(' ')}\n先重新构建（npx --no-install forgeax project build --json）再发布；确实要照这样发，加 --force。`);
      process.exitCode = 1;
      return;
    }
    console.error(`【注意】照 --force 发布了，但是：${problems.join(' ')}`);
  }
  const result = publish({ dist, root: resolve(option('--root', join(project, '.play'))), keep: Number(option('--keep', 3)), label });
  console.log(JSON.stringify(result));
  if (result.busy.length > 0) {
    console.error(`【注意】有一局正在用旧版本打（${result.busy.join('、')}）：这一局照常能打完，但里面的人这时刷新页面就回不来了。以后等对局打完再发布。`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

/**
 * 把构建好的 dist 发布到长期试玩服务（http://localhost:8800/ ，见 play-server.mjs）。
 *
 *   node tools/play-publish.mjs                              # 发布本目录的 dist
 *   node tools/play-publish.mjs --dist <另一份 dist>          # 发布别处构建的
 *   node tools/play-publish.mjs --root <.play 目录> --keep 3  # 发到哪里、一共留几份（默认 <项目>/.play、3 份）
 *
 * 先整份拷好、核对过大小，最后才改 current.json，所以网址不会断，也不会有一半新一半旧的时候。
 * 服务不用重启：刷新网页就是新版。先跑 `forgeax project build`，本工具不构建。
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentRelease } from './play-server.mjs';

const TOOLS = dirname(fileURLToPath(import.meta.url));

/** 一个目录里所有文件：相对路径 → 大小。 */
function sizes(dir, prefix = '', out = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) sizes(join(dir, entry.name), `${path}/`, out);
    else out.set(path, statSync(join(dir, entry.name)).size);
  }
  return out;
}

/** 留着现在这份和最近发布的几份，别的删掉；只删 releases 底下由本工具命名的目录。 */
export function staleReleases(names, current, keep) {
  const ours = names.filter((name) => /^\d{8}-\d{6}-[\w]+$/.test(name)).sort().reverse();
  const kept = new Set([current, ...ours.filter((name) => name !== current).slice(0, Math.max(0, keep - 1))]);
  return ours.filter((name) => !kept.has(name));
}

export function publish({ dist, root, keep = 3, label, now = new Date() }) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`没有构建好的成品：${dist}（先跑 forgeax project build）`);
  const releases = join(root, 'releases');
  mkdirSync(releases, { recursive: true });
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const name = `${stamp}-${label}`;
  const target = join(releases, name);
  const staging = join(releases, `.${name}`);
  cpSync(dist, staging, { recursive: true });
  const from = sizes(dist), to = sizes(staging);
  for (const [path, size] of from) if (to.get(path) !== size) throw new Error(`拷贝不完整：${path}`);
  renameSync(staging, target);
  copyFileSync(join(TOOLS, 'play-server.mjs'), join(root, 'server.mjs'));
  // 局域网入口的副本（装成后台服务时跑的是它，见 play-lan.mjs）：和 server.mjs 一起换，免得一新一旧对不上。
  copyFileSync(join(TOOLS, 'play-lan.mjs'), join(root, 'lan.mjs'));
  const next = join(root, 'current.next.json');
  writeFileSync(next, `${JSON.stringify({ release: name, publishedAt: now.toISOString() })}\n`);
  renameSync(next, join(root, 'current.json'));
  const removed = staleReleases(readdirSync(releases), currentRelease(root), keep);
  for (const old of removed) rmSync(join(releases, old), { recursive: true, force: true });
  return { name, files: from.size, removed };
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
  const result = publish({ dist, root: resolve(option('--root', join(project, '.play'))), keep: Number(option('--keep', 3)), label });
  console.log(JSON.stringify(result));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

/**
 * 长期试玩服务：固定网址 http://localhost:8800/ ，只给这台电脑自己用。
 *
 * 它只发“已经发布好的成品”（tools/play-publish.mjs 拷进来的 dist），和正在开发的目录没有关系：
 * 改代码、重新构建、删工作副本，都不会让这个网址断掉或变成半新半旧。
 *
 * 目录长这样（根目录默认是本文件所在的目录，安装以后就是 <项目>/.play）：
 *   server.mjs            本文件的副本，开机自启跑的是它
 *   current.json          { "release": "<发布目录名>" }，换版本只改这一个文件
 *   releases/<目录名>/     一份完整的 dist
 *
 * 换版本时已经开着的网页还会来要旧版的文件（文件名带摘要，新版里没有）：在 current 里找不到就去别的 release 里找。
 *
 *   node server.mjs [--root <目录>] [--port 8800]
 */
import { createReadStream, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 8800;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.webm': 'video/webm', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

/** 和引擎自带的预览发的一样：没有前两行，引擎的多线程（SharedArrayBuffer）起不来，游戏会停在加载画面。 */
const ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

/** 现在发的是哪一份；没有发布过返回 null。 */
export function currentRelease(root) {
  try {
    const name = JSON.parse(readFileSync(join(root, 'current.json'), 'utf8')).release;
    return typeof name === 'string' && /^[\w.-]+$/.test(name) && !name.startsWith('.') ? name : null;
  } catch {
    return null;
  }
}

function fileIn(dir, path) {
  const file = normalize(join(dir, path));
  // 结尾带分隔符的不认：Windows 上“文件名 + 斜杠”照样打得开那个文件，/./ 这样的网址会借此拿到 dir 旁边的东西。
  if (!file.startsWith(dir + sep) || file.endsWith(sep)) return null;
  try {
    const stat = statSync(file);
    return stat.isFile() ? { file, stat } : null;
  } catch {
    return null;
  }
}

/** 网址里的路径 → 磁盘上的文件：先找 current，再找别的 release；都没有返回 null。 */
export function resolveFile(root, urlPath) {
  let path;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (path.includes('\0')) return null;
  const releases = join(root, 'releases');
  const current = currentRelease(root);
  if (current === null) return null;
  if (path === '/' || path === '/index.html') return fileIn(join(releases, current), 'index.html');
  const hit = fileIn(join(releases, current), path);
  if (hit !== null) return hit;
  let others = [];
  try {
    // 只认目录：直接放在 releases 底下的散文件不是哪一版的东西，不发。
    others = readdirSync(releases, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== current && !entry.name.startsWith('.')).map((entry) => entry.name);
  } catch { /* 目录没了就当没有 */ }
  for (const name of others) {
    const old = fileIn(join(releases, name), path);
    if (old !== null) return old;
  }
  return null;
}

/** "bytes=a-b" → [起, 止]；看不懂返回 null（整份发），超出范围返回 'bad'。视频要靠它拖动和循环。 */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (m === null || (m[1] === '' && m[2] === '')) return null;
  const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
  return start > end || start >= size ? 'bad' : [start, end];
}

/** 处理一个请求的函数：本机的 http 服务和局域网的 https 入口（tools/play-lan.mjs）用同一个。 */
export function playHandler(root) {
  return (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, ISOLATION).end();
      return;
    }
    if (path === '/__play') {
      res.writeHead(200, { ...ISOLATION, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ release: currentRelease(root), pid: process.pid, upSeconds: Math.round(process.uptime()) }));
      return;
    }
    const hit = resolveFile(root, path);
    if (hit === null) {
      res.writeHead(404, { ...ISOLATION, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(currentRelease(root) === null ? '还没有发布过任何版本。' : '没有这个文件。');
      return;
    }
    const { file, stat } = hit;
    const etag = `W/"${stat.size}-${Math.round(stat.mtimeMs)}"`;
    // no-cache = 每次都回来问一声“变了没有”，没变就 304：换了版本，刷新一下就是新的。
    const headers = { ...ISOLATION, 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag, 'Accept-Ranges': 'bytes' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    const range = parseRange(req.headers.range, stat.size);
    if (range === 'bad') {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    if (range === null) res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    else res.writeHead(206, { ...headers, 'Content-Length': range[1] - range[0] + 1, 'Content-Range': `bytes ${range[0]}-${range[1]}/${stat.size}` });
    if (req.method === 'HEAD' || stat.size === 0) {
      res.end();
      return;
    }
    const stream = createReadStream(file, range === null ? {} : { start: range[0], end: range[1] });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };
}

export function createPlayServer(root) {
  return createServer(playHandler(root));
}

function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(name);
    return at < 0 ? fallback : argv[at + 1];
  };
  const root = realpathSync(option('--root', dirname(fileURLToPath(import.meta.url))));
  const port = Number(option('--port', DEFAULT_PORT));
  // 只听本机：别的电脑连不进来（浏览器也只在 localhost 或 https 下才给显卡用，局域网地址本来就玩不了）。
  for (const host of ['127.0.0.1', '::1']) {
    const server = createPlayServer(root);
    server.on('error', (error) => {
      console.error(`${host}:${port} 起不来：${error.message}`);
      // 端口被占 = 已经有一份在跑了，这一份退出就行；没有 IPv6 的机器只听 127.0.0.1。
      if (host === '127.0.0.1') process.exit(1);
    });
    server.listen(port, host, () => console.log(`${host}:${port} → ${root}（现在是 ${currentRelease(root)}）`));
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));

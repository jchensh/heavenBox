/**
 * 长期试玩服务：固定网址 http://localhost:8800/ ，只给这台电脑自己用。
 *
 * 它只发“已经发布好的成品”（tools/play-publish.mjs 拷进来的 dist），和正在开发的目录没有关系：
 * 改代码、重新构建、删工作副本，都不会让这个网址断掉或变成半新半旧。
 *
 * 目录长这样（根目录默认是本文件所在的目录，安装以后就是 <项目>/.play）：
 *   server.mjs            本文件的副本，开机自启跑的是它
 *   host.mjs / ws.mjs     对战用的两个脚本（tools/play-host.mjs、play-ws.mjs 的副本）；lan.mjs 是局域网入口
 *   current.json          { "release": "<发布目录名>" }，换版本只改这一个文件
 *   releases/<目录名>/     一份完整的 dist，外加 host/（对战时服务器走的规则源码，和这一版的网页是同一版）
 *   replays/              对战的录像（只留在这台电脑上，本服务不发）
 *
 * 换版本时已经开着的网页还会来要旧版的文件（文件名带摘要，新版里没有）：在 current 里找不到就去别的 release 里找。
 *
 * 对战（网址带 ?vs=1）：浏览器连 /__vs，由旁边的 host 脚本接（见 play-host.mjs）。本机的两个监听（127.0.0.1 和 ::1）是同一个房间。
 * 旁边没有 host 脚本、或者它装载不了：照常发文件，只是没有对战，/__play 里 vs 是 false。
 * /__play（状态页，JSON）：release、pid、upSeconds、vs，外加 vsWhy（不带对战的原因，一个词，见 play-host.mjs 的 versusStatus）、
 * playing（房间里有一局正在打）、players（房间里几个人）——tools/play-service.ps1 的 status 靠它说清楚该做什么，install 靠它不掐断正在打的一局。
 * 每一版里的 host/ 目录只给服务器自己装载，不发。
 *
 *   node server.mjs [--root <目录>] [--port 8800] [--per-address <几个>]
 *   --per-address：对战里同一个地址最多进几个人（默认 2；本机回环不受它限，见 play-host.mjs）。
 */
import { createReadStream, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 8800;

/** 旁边的脚本：仓库里叫 play-<名>.mjs，拷进服务目录以后叫 <名>.mjs；自己是哪一种，旁边的就是哪一种。三个脚本里是同一行。 */
const sibling = (name) => new URL(`${/\/play-[^/]*$/.test(import.meta.url) ? 'play-' : ''}${name}.mjs`, import.meta.url).href;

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

/** 每一版里放规则源码的目录名（tools/play-publish.mjs 拷进去的）：服务器自己装载用，不发给任何人。 */
const HOST_DIR = 'host';

function fileIn(dir, path) {
  const file = normalize(join(dir, path));
  // 结尾带分隔符的不认：Windows 上“文件名 + 斜杠”照样打得开那个文件，/./ 这样的网址会借此拿到 dir 旁边的东西。
  if (!file.startsWith(dir + sep) || file.endsWith(sep)) return null;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return null;
    // 规则源码不发：对战不靠藏源码，但也没必要把“服务器怎么限速、谁能看到什么”的细节递给想找漏洞的人。
    // 照磁盘上真正的路径比（Windows 上 HOST、“host.”、“host::$INDEX_ALLOCATION”这些写法打开的是同一个目录）。
    const inside = realpathSync.native(file).toLowerCase();
    if (inside.startsWith(`${realpathSync.native(dir).toLowerCase()}${sep}${HOST_DIR}${sep}`)) return null;
    return { file, stat };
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

/**
 * 装载旁边的对战脚本（play-host.mjs）。没有、太旧、装载不了都返回 null：记一行，服务照常发文件，只是没有对战。
 * 用到的时候才装载，不写在文件开头：对战脚本也要用本文件的 currentRelease，两边在开头互相等会卡死。
 */
export async function loadVersus(logger = console) {
  try {
    const versus = await import(sibling('host'));
    if (typeof versus.attachHost !== 'function' || typeof versus.versusReady !== 'function') throw new Error('旁边的对战脚本太旧');
    return versus;
  } catch (error) {
    logger.error(`对战没接上（${error.message}），照常发文件。重跑一次 pwsh tools/play-service.ps1 install 把脚本换成一套。`);
    return null;
  }
}

/** 状态页里和对战有关的几样。对战脚本没接上（null）、或者是没有 versusStatus 的旧脚本，都说得出来。 */
function versusInfo(root, versus) {
  const none = { vs: false, vsWhy: 'script', playing: false, players: 0 };
  if (versus === null) return none;
  try {
    const vs = versus.versusReady(root) === true;
    if (typeof versus.versusStatus !== 'function') return { ...none, vs, vsWhy: vs ? '' : 'release' };
    const info = versus.versusStatus(root);
    return { vs, vsWhy: vs ? '' : String(info.why || 'release'), playing: info.playing === true, players: Number.isInteger(info.players) ? info.players : 0 };
  } catch {
    return none;
  }
}

/**
 * 处理一个请求的函数：本机的 http 服务和局域网的 https 入口（tools/play-lan.mjs）用同一个。
 * versus = loadVersus() 拿到的对战脚本；只用来回答 /__play 里的 vs（现在连对战进不进得去），不给就是 false。
 */
export function playHandler(root, versus = null) {
  return (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, ISOLATION).end();
      return;
    }
    if (path === '/__play') {
      res.writeHead(200, { ...ISOLATION, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ release: currentRelease(root), pid: process.pid, upSeconds: Math.round(process.uptime()), ...versusInfo(root, versus) }));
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

/** 一个发文件的服务。给了 versus（loadVersus() 拿到的）就把对战也接上；hostOptions 原样递给 attachHost（日志往哪记、测试用的数）。 */
export function createPlayServer(root, versus = null, hostOptions = {}) {
  const server = createServer(playHandler(root, versus));
  if (versus !== null) versus.attachHost(server, { ...hostOptions, root });
  return server;
}

async function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(name);
    return at < 0 ? fallback : argv[at + 1];
  };
  const root = realpathSync(option('--root', dirname(fileURLToPath(import.meta.url))));
  const port = Number(option('--port', DEFAULT_PORT));
  const perAddress = Number(option('--per-address', 0));
  const versus = await loadVersus();
  // 只听本机：别的电脑连不进来（浏览器也只在 localhost 或 https 下才给显卡用，局域网地址本来就玩不了）。
  for (const host of ['127.0.0.1', '::1']) {
    // 两个监听接的是同一个房间（对战脚本按根目录只开一个）。
    const server = createPlayServer(root, versus, { perAddress });
    server.on('error', (error) => {
      console.error(`${host}:${port} 起不来：${error.message}`);
      // 端口被占 = 已经有一份在跑了，这一份退出就行；没有 IPv6 的机器只听 127.0.0.1。
      if (host === '127.0.0.1') process.exit(1);
    });
    server.listen(port, host, () => console.log(`${host}:${server.address().port} → ${root}（现在是 ${currentRelease(root)}${versus !== null && versus.versusReady(root) ? '，带对战' : '，不带对战'}）`));
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  // 不在这里等它：对战脚本装载时要回头用本文件，本文件要是还卡在这一行没读完，两边就互相等死了。
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

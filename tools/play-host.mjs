/**
 * 局域网对战接到试玩服务上的那一层：认升级请求、按“现在发的是哪一版”装载那一版的规则、走表、写录像。
 * 房间本身（谁在、谁是房主、每一步喂什么、发给谁什么）是 assets/net/net-room.ts，这里只管把它和网络、时钟、磁盘接起来。
 *
 *   const host = attachHost(server, { root });      // http 和 https 的服务都一样；同一个进程里接几个监听都是同一个房间
 *   host.ready()                                    // 现在连 /__vs 进不进得去（/__play 里的 vs 就是它）
 *   host.close()                                    // 不接了：这个监听上的连接全关掉；最后一个监听也不接了，房间和定时器一起收掉
 *   关服务（server.close()）会自动先做 host.close()。
 *
 * 规矩：
 *  - 只接路径 /__vs 的升级请求，别的路径回 404。
 *  - 别的网站上的网页连不上（403）：网页自己的网址和它连的必须是同一个主机，而且这个主机名得是这台电脑自己的
 *    （localhost、127.x、::1、这台电脑的名字、它网卡上的地址）。光比“是不是同一个主机”不够：别的网站把自己的域名改成指向
 *    这台电脑（DNS 重绑定），两边的主机名就一样了。不是浏览器（没带 Origin）的照常接。
 *    同事要是用别的名字打开（公司内网给这台电脑起的长域名），网页打得开、对战连不上：让他改用地址
 *    （握手被拒的原因浏览器不给网页看；浏览器那一头连着几次没连上会在界面上提示“请用地址打开”，见 assets/game/net-client.ts）。
 *    主机名结尾带一个点（“电脑名.”，完整域名的写法）和不带点算同一个。
 *  - 连接的名额：还没报到的连接单独算，同一个地址最多 3 条、一共最多 24 条，超了回 503。报到了的由房间自己管
 *    （房间只坐 8 个人，同一个地址最多 2 个）。这样一个脚本占不满名额，带口令连回来的人总有位置。
 *    本机回环（127.x、::1）不按地址限：能从回环连进来的只有开服务器的这台电脑自己（同一台电脑开好几个标签页测试不受限）。
 *  - 每条连接一秒最多收 256 KiB（正常一秒不到 20 KiB），ping 帧一秒最多 20 个，超了断开（tools/play-ws.mjs）。
 *  - 一个进程一个房间。房间和它走的规则都从 <根目录>/releases/<版本>/host/ 里装载（tools/play-publish.mjs 发布时拷进去的源码，
 *    Node 24 直接读 .ts），所以规则和网页永远是同一版。
 *  - 房间钉在建它的那一版上。换了版本以后，下一个人来的时候：
 *    · 旧房间里没在打（在选职业，或者打完了）：旧房间当场收掉，里面的人被断开（他们的网页自动连回来，新房间告诉他们
 *      “游戏更新了，请刷新页面”——对他们是真话），来的人进新版的房间。不这样的话，只要有一个没人管的旧标签页挂着，
 *      拿到新网页的人就一直进不来，刷新多少次都没用。
 *    · 旧房间里的一局还在打：接着用旧的，打完再说。拿着新网页进来的人被拒，说的是“上一局还在用旧版本打，打完才能进”
 *      （不是“请刷新”）。所以对局中途不要发布新版：这时刷新页面的人，这一局就回不来了。
 *  - 现在这一版没有 host 目录（用旧工具发布的）：升级请求回 503，/__play 里 vs 是 false。
 *  - 走表：对局在打的时候每 4 毫秒醒一次（Windows 上实际约 15 毫秒，房间自己看表补步数），每收到一条消息也看一次表；
 *    没在打但有人连着，每秒看一次（清掉不报到、不说话的连接）；一个人都没有就没有定时器。定时器都不拦着进程退出。
 *  - 录像：<根目录>/replays/<年月日-时分秒>-<对局编号>.ndjson，边打边写，留最新的 30 份。里面有种子和密钥，只留在这台电脑上：
 *    试玩服务只发 releases/ 里的文件，发不到它。第一行比房间给的多一个 dir（规则是哪个发布目录里的），tools/replay-check.mjs 靠它找规则。
 *  - 房间里出了没料到的错不会带垮服务：记一行，断开惹事的那条连接，或者把房间整个重开。
 *
 * 只用 node: 自带的东西和旁边的脚本（常驻服务跑的是拷到项目外面的副本，带不了依赖）。
 */
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 旁边的脚本：仓库里叫 play-<名>.mjs，拷进服务目录以后叫 <名>.mjs；自己是哪一种，旁边的就是哪一种。三个脚本里是同一行。 */
const sibling = (name) => new URL(`${/\/play-[^/]*$/.test(import.meta.url) ? 'play-' : ''}${name}.mjs`, import.meta.url).href;
const { acceptWebSocket, rejectUpgrade } = await import(sibling('ws'));
const { currentRelease } = await import(sibling('server'));

/** 对战挂在哪个路径上（浏览器那一头是 assets/game/net-client.ts 的 NET_PATH）。 */
export const VS_PATH = '/__vs';
/** 录像留几份。 */
export const REPLAY_KEEP = 30;
/** 对局在打的时候多久看一次表（毫秒）。 */
const TICK_TIMER_MS = 4;
/** 没在打、但有人连着的时候多久看一次表（毫秒）：只为了清掉不报到、不说话的连接。 */
const WATCH_TIMER_MS = 1000;
/** 多久问一声“还在吗”（毫秒）：上一声没人答就当线断了。 */
const PING_MS = 5000;
/** 还没报到的连接：同一个地址最多几条、一共最多几条（报到了的不占这里的名额，由房间管）。 */
export const PENDING_PER_ADDRESS = 3;
export const PENDING_TOTAL = 24;
/** 所有连接一共最多几条（只是给内存兜底：房间 8 个人，加上正在换连接的和还没报到的，到不了这个数）。 */
const MAX_PEERS = 64;
/** 一条连接一秒最多收多少字节 = 一条消息的上限 × 这个数（一秒最多 120 条消息，留一点余量）。 */
const BYTES_PER_SECOND_FACTOR = 128;
/** 这台电脑自己的名字和地址多久重新读一次（毫秒；换了网络地址会变）。 */
const OWN_NAMES_TTL_MS = 5000;
/** 关服务时等连接自己断开多久，过了就硬断（毫秒）。 */
const LINGER_MS = 500;
/** 客户端一条消息最多多少字节：以那一版的 NET_LIMITS.messageBytes 为准，读不到用这个。 */
const FALLBACK_MESSAGE_BYTES = 2048;
const REPLAY_NAME = /^\d{8}-\d{6}-\d+\.ndjson$/;

const TEXT = {
  noPath: '这里没有这条线。',
  noHost: '现在发的这一版不带对战（用旧工具发布的）：重新发布一次。',
  crowded: '连接太多了，等一会儿再试。',
  stopping: '服务正在停。',
};

const noop = () => {};

/** 成品首页里的 12 位版本号（和浏览器那一头 assets/ui/net-join.ts 读页脚用的是同一条规则）；没有是空串。 */
export function buildStamp(html) {
  return /Game\D{0,40}([0-9a-f]{12})/.exec(String(html))?.[1] ?? '';
}

/** 这一版的规则源码放在哪。 */
export function hostDir(root, release) {
  return join(root, 'releases', release, 'host');
}

/** 这一版带不带对战要用的规则源码。 */
export function hasHostSources(root, release) {
  if (typeof release !== 'string' || release === '') return false;
  const dir = hostDir(root, release);
  return existsSync(join(dir, 'net', 'net-room.ts')) && existsSync(join(dir, 'sim', 'match.ts'));
}

/** 录像文件名里的时刻：本地时间，和发布目录的写法一样。 */
function timeStamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** 留最新的 keep 份录像，别的删掉；只删本工具命名的文件，刚开的这一份（keepName）不删。返回删掉了哪些。 */
export function pruneReplays(dir, keep = REPLAY_KEEP, keepName = '') {
  // 文件名开头是时刻，按名字排就是按先后排。
  const ours = readdirSync(dir).filter((name) => REPLAY_NAME.test(name)).sort().reverse();
  const kept = new Set(ours.slice(0, Math.max(0, keep)));
  const removed = ours.filter((name) => !kept.has(name) && name !== keepName);
  for (const name of removed) rmSync(join(dir, name), { force: true });
  return removed;
}

/** 请求要的路径（问号前面那段）；请求行里写完整网址的先去掉“协议://主机”。和 play-ws.mjs 认路径的办法一样。 */
function requestPath(url) {
  if (url.startsWith('/')) return url.split('?')[0];
  const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?]*/i, '');
  return rest === url ? null : rest.split('?')[0] || '/';
}

/** 对方的地址，写成好比较的样子（IPv4 借 IPv6 的写法时去掉前缀）；拿不到是空串。 */
export function addressKey(address) {
  return typeof address === 'string' ? address.toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '').replace(/%.*$/, '') : '';
}

/** 是不是本机回环的地址。 */
export function isLoopback(address) {
  return /^127\.\d+\.\d+\.\d+$/.test(address) || address === '::1';
}

let ownNames = null;
let ownNamesAt = -Infinity;
/** 这台电脑自己的名字和网卡上的地址（小写）。 */
function ownHostNames() {
  const now = performance.now();
  if (ownNames !== null && now - ownNamesAt < OWN_NAMES_TTL_MS) return ownNames;
  const names = new Set(['localhost']);
  try {
    const name = hostname().toLowerCase();
    if (name !== '') names.add(name);
    for (const list of Object.values(networkInterfaces())) for (const item of list ?? []) names.add(addressKey(item.address));
  } catch { /* 读不到就只认 localhost 和回环 */ }
  ownNames = names;
  ownNamesAt = now;
  return names;
}

/** 主机名结尾的那个点去掉（“电脑名.”是完整域名的写法，和“电脑名”是同一台）；后面跟着端口的也认。 */
const rootless = (host) => host.replace(/\.(?=(:\d+)?$)/, '');

/**
 * 让不让这个网页连：没带 Origin（不是浏览器）的让；带了的，网页的网址和它连的要是同一个主机，而且主机名是这台电脑自己的。
 * names = 这台电脑自己的名字和地址（不给就现读，测试里可以给）。
 */
export function ownOrigin(origin, req, names = ownHostNames()) {
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    if (rootless(url.host) !== rootless(String(req.headers.host ?? '').toLowerCase())) return false;
    const name = rootless(url.hostname.toLowerCase()).replace(/^\[|\]$/g, '');
    return isLoopback(name) || names.has(name);
  } catch {
    return false;
  }
}

const oneLine = (value) => String(value instanceof Error ? (value.stack ?? value.message) : value).replace(/\s*\n\s*/g, ' | ').slice(0, 800);

/** 根目录 → 那里的对战（一个进程里一个根目录只有一份）。 */
const hubs = new Map();

function createHub(root, options) {
  const logger = options.logger ?? console;
  const perAddress = Number.isInteger(options.perAddress) && options.perAddress > 0 ? { perAddress: options.perAddress } : {};
  const tunables = { ...perAddress, ...options.test?.tunables };
  /** 只给测试用：本机回环也按地址限（测试只能从回环连）。 */
  const countLoopback = options.test?.countLoopback === true;
  const replays = join(root, 'replays');
  /** 接着的监听 → 怎么把它拆下来。 */
  const servers = new Map();
  /** 挂着的连接。 */
  const peers = new Set();
  /** 现在的房间：{ dir, release, room, maxPayload, peers, files（还开着的录像）}；还没有是 null。 */
  let active = null;
  /** 正在装载的那一版：{ dir, promise }。 */
  let loading = null;
  /** 装载不了的版本（源码有错）：不再试，也不说自己带对战。 */
  const broken = new Set();
  let tickTimer = null;
  let watchTimer = null;
  let closed = false;

  function say(text) {
    try {
      logger.log?.(`[对战] ${text}`);
    } catch { /* 记日志的人出错不能影响服务 */ }
  }
  function complain(what, error) {
    try {
      logger.error?.(`[对战] ${what}：${oneLine(error)}`);
    } catch { /* 同上 */ }
  }

  // ───────────── 录像 ─────────────

  /** 给房间一个“收录像的人”：一行一行追加到文件里。写不了就抛错，房间会记一笔、这一局不再录。 */
  function openLog(rec, info) {
    mkdirSync(replays, { recursive: true });
    const name = `${timeStamp(info.startedAt)}-${info.matchId}.ndjson`;
    let fd = openSync(join(replays, name), 'a');
    try {
      pruneReplays(replays, REPLAY_KEEP, name);
    } catch (error) {
      complain('清旧录像时出错', error);
    }
    let first = true;
    const sink = {
      write(line) {
        if (fd === null) return;
        // 第一行是开头：补上“规则是哪个发布目录里的”（房间只知道 12 位的版本号，同一个版本号可能发布过好几次）。
        const text = first && line.startsWith('{') ? `{"dir":${JSON.stringify(rec.dir)},${line.slice(1)}` : line;
        first = false;
        writeSync(fd, `${text}\n`);
      },
      // 关几次都行：文件只关一次。
      close() {
        if (fd === null) return;
        const was = fd;
        fd = null;
        rec.files.delete(sink);
        closeSync(was);
      },
    };
    rec.files.add(sink);
    return sink;
  }

  // ───────────── 房间 ─────────────

  /** 装载这一版的规则，建一个房间。装载不了返回 null（记一行，这一版以后不再试）。 */
  async function load(dir) {
    const mine = loading;
    try {
      const at = (path) => pathToFileURL(join(hostDir(root, dir), path)).href;
      const [roomModule, sim, protocol] = await Promise.all([import(at('net/net-room.ts')), import(at('sim/match.ts')), import(at('net/net-protocol.ts'))]);
      if (typeof roomModule.createRoom !== 'function' || typeof sim.createMatch !== 'function' || typeof sim.stepMatch !== 'function') throw new Error('这一版的规则源码里没有要用的函数');
      let release = '';
      try {
        release = buildStamp(readFileSync(join(root, 'releases', dir, 'index.html'), 'utf8'));
      } catch { /* 读不到首页就不核对版本 */ }
      const rec = { dir, release, room: null, maxPayload: FALLBACK_MESSAGE_BYTES, peers: new Set(), files: new Set() };
      const bytes = protocol.NET_LIMITS?.messageBytes;
      if (Number.isInteger(bytes) && bytes > 0) rec.maxPayload = bytes;
      rec.room = roomModule.createRoom({
        sim: { createMatch: sim.createMatch, stepMatch: sim.stepMatch },
        now: () => performance.now(),
        secureRandom: { uint32: () => randomBytes(4).readUInt32LE(0) },
        release,
        openLog: (info) => openLog(rec, info),
        report: (kind, detail) => complain(`房间报告 ${kind}`, detail),
        wallClock: () => Date.now(),
        // 已经换了新版、这个房间还钉在旧的上（里面的一局没打完）：版本对不上的人收到的是“等这一局打完”。
        superseded: () => currentRelease(root) !== dir,
        tunables,
      });
      // 装载的中途服务停了，或者又换了版本：这个房间不要了。
      if (closed || loading !== mine) {
        retire(rec);
        return null;
      }
      loading = null;
      active = rec;
      say(`房间开了，规则是 ${dir} 这一版的${release === '' ? '' : `（版本号 ${release}）`}`);
      return rec;
    } catch (error) {
      if (loading === mine) loading = null;
      broken.add(dir);
      complain(`${dir} 这一版的对战规则装载不了`, error);
      return null;
    }
  }

  /** 房间里一个人都没有（连着的、掉线还留着座位的都没有）。 */
  function idle(rec) {
    return rec.peers.size === 0 && rec.room.snapshot().players.length === 0;
  }

  /** 这个房间里的一局正在打。 */
  function inMatch(rec) {
    return rec.room.snapshot().phase === 'playing';
  }

  /** 新来的人该进哪个房间：现成的记录、正在装载的（Promise）、或者 null（这一版不带对战）。 */
  function roomFor() {
    const dir = currentRelease(root);
    const loadable = dir !== null && !broken.has(dir) && hasHostSources(root, dir);
    if (active !== null) {
      if (active.dir === dir) return active;
      // 换了版本。旧房间里的一局还在打：接着用旧的。新的一版装载不了（没带规则源码）而旧房间里还有人：也先用着。
      if (!idle(active) && (inMatch(active) || !loadable)) return active;
      // 没在打：旧房间收掉，里面的人断开后自动连回来，被新房间请去刷新。
      if (!idle(active)) say(`换了版本（${active.dir} → ${dir}），旧房间没在打，收掉`);
      retire(active);
    }
    if (!loadable) return null;
    if (loading === null || loading.dir !== dir) {
      loading = { dir, promise: null };
      loading.promise = load(dir);
    }
    return loading.promise;
  }

  /** 这个房间不要了：正在打的一局在录像里记成中断，连接全关掉。 */
  function retire(rec) {
    if (active === rec) active = null;
    try {
      rec.room?.shutdown();
    } catch (error) {
      complain('关房间时出错', error);
    }
    for (const peer of [...rec.peers]) peer.conn.close(1012, 'room closed');
    // 房间关的时候已经把录像收了尾；万一它出了错没收，这里把文件放开。
    for (const sink of [...rec.files]) {
      try {
        sink.close();
      } catch { /* 关不掉也没办法 */ }
    }
    rec.files.clear();
    syncTimers();
  }

  /** 看一眼表。房间自己说了不抛错；真抛了就把房间整个重开（连着的人会自动重连进新的）。 */
  function pump() {
    const rec = active;
    if (rec === null) {
      syncTimers();
      return;
    }
    try {
      rec.room.pump();
    } catch (error) {
      complain('房间走表时出错，房间重开', error);
      retire(rec);
      return;
    }
    syncTimers();
  }

  function syncTimers() {
    let playing = false;
    if (!closed && active !== null) {
      try {
        playing = active.room.snapshot().phase === 'playing';
      } catch (error) {
        complain('读房间状态时出错', error);
      }
    }
    if (playing && tickTimer === null) {
      tickTimer = setInterval(pump, TICK_TIMER_MS);
      tickTimer.unref();
    } else if (!playing && tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    const watching = !closed && !playing && peers.size > 0;
    if (watching && watchTimer === null) {
      watchTimer = setInterval(pump, WATCH_TIMER_MS);
      watchTimer.unref();
    } else if (!watching && watchTimer !== null) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  }

  // ───────────── 连接 ─────────────

  function upgrade(server, req, socket, head) {
    // 一定要挂：没有人听 'error' 的话，对方强行断线会让整个服务崩掉。
    socket.on('error', noop);
    if (requestPath(req.url ?? '/') !== VS_PATH) {
      rejectUpgrade(socket, 404, TEXT.noPath);
      return;
    }
    let found;
    try {
      found = roomFor();
    } catch (error) {
      complain('找房间时出错', error);
      found = null;
    }
    if (found !== null && typeof found.then === 'function') {
      found.then((rec) => admit(rec, server, req, socket, head), (error) => {
        complain('装载房间时出错', error);
        rejectUpgrade(socket, 503, TEXT.noHost);
      });
    } else admit(found, server, req, socket, head);
  }

  function admit(rec, server, req, socket, head) {
    try {
      if (closed || !servers.has(server)) return rejectUpgrade(socket, 503, TEXT.stopping);
      if (rec === null || rec.room === null) return rejectUpgrade(socket, 503, TEXT.noHost);
      // 名额：只数还没报到的连接（按地址和总数）。占着不报到的脚本最多占自己那几条，挤不掉带口令连回来的人。
      const address = addressKey(socket.remoteAddress);
      const limited = countLoopback || !isLoopback(address);
      let pendingAll = 0;
      let pendingHere = 0;
      for (const other of peers) {
        if (other.joined) continue;
        pendingAll++;
        if (other.address === address) pendingHere++;
      }
      if (peers.size >= MAX_PEERS || pendingAll >= PENDING_TOTAL || (limited && pendingHere >= PENDING_PER_ADDRESS)) return rejectUpgrade(socket, 503, TEXT.crowded);
      const conn = acceptWebSocket(req, socket, head, {
        path: VS_PATH, maxPayload: rec.maxPayload, pingIntervalMs: PING_MS, allowOrigin: ownOrigin,
        maxBytesPerSecond: rec.maxPayload * BYTES_PER_SECOND_FACTOR,
      });
      if (conn === null) return;
      const peer = { conn, socket, server, rec, address, joined: false };
      peers.add(peer);
      rec.peers.add(peer);
      let link = null;
      conn.onMessage((data, isBinary) => {
        if (link === null) return;
        if (isBinary) {
          conn.close(1003, 'text only');
          return;
        }
        try {
          link.receive(data);
        } catch (error) {
          complain('房间收消息时出错，这条连接断开', error);
          conn.close(1011, 'server error');
        }
        if (rec === active) pump();
      });
      conn.onClose(() => {
        peers.delete(peer);
        rec.peers.delete(peer);
        try {
          link?.disconnected();
        } catch (error) {
          complain('房间处理断线时出错，房间重开', error);
          retire(rec);
        }
        if (rec === active) pump();
        else syncTimers();
      });
      try {
        link = rec.room.connect({
          // 发不出去（已经断了、对方太久不收）不用告诉房间：连接的 onClose 马上会来。
          send(text) { conn.send(text); },
          close(code, reason) { conn.close(code, reason); },
          // 房间按这个数“同一个地址进了几个人”；本机回环不给（不限，见文件开头）。
          remote: limited ? address : undefined,
          admitted() { peer.joined = true; },
        });
      } catch (error) {
        complain('房间接新连接时出错，这条连接断开', error);
        conn.close(1011, 'server error');
      }
      syncTimers();
    } catch (error) {
      complain('接连接时出错', error);
      socket.destroy();
    }
  }

  // ───────────── 监听 ─────────────

  /** 现在连 /__vs 进不进得去。 */
  function ready() {
    if (closed) return false;
    try {
      if (active !== null && !idle(active)) return true;
      const dir = currentRelease(root);
      return dir !== null && !broken.has(dir) && hasHostSources(root, dir);
    } catch {
      return false;
    }
  }

  /** 状态页（/__play）要的那几样：进不进得去、进不去是因为什么（一个词，不带路径和报错原文）、房间里有没有一局在打、有几个人。 */
  function status() {
    const info = { ready: ready(), why: '', playing: false, players: 0 };
    try {
      if (!info.ready) {
        const dir = currentRelease(root);
        info.why = dir === null ? 'unpublished' : broken.has(dir) ? 'rules' : 'release';
      }
      if (active !== null) {
        const room = active.room.snapshot();
        info.playing = room.phase === 'playing';
        info.players = room.players.length;
      }
    } catch (error) {
      complain('读房间状态时出错', error);
    }
    return info;
  }

  function snapshot() {
    return {
      dir: active === null ? null : active.dir,
      release: active === null ? null : active.release,
      peers: peers.size,
      ticking: tickTimer !== null,
      watching: watchTimer !== null,
      room: active === null ? null : active.room.snapshot(),
    };
  }

  function detach(server) {
    const undo = servers.get(server);
    if (undo === undefined) return;
    servers.delete(server);
    undo();
    const mine = [...peers].filter((peer) => peer.server === server);
    if (servers.size === 0) {
      closed = true;
      hubs.delete(root);
      loading = null;
      if (active !== null) retire(active);
      syncTimers();
    } else for (const peer of mine) peer.conn.close(1001, 'server closing');
    // 客气地关过了；对方不回话的，过一会儿硬断，不让它拦着服务停下来。
    if (mine.length > 0) setTimeout(() => { for (const peer of mine) peer.socket.destroy(); }, LINGER_MS).unref();
  }

  function attach(server) {
    if (!servers.has(server)) {
      const onUpgrade = (req, socket, head) => upgrade(server, req, socket, head);
      const onClosed = () => detach(server);
      const close = server.close;
      server.on('upgrade', onUpgrade);
      server.once('close', onClosed);
      // 关服务 = 先把这个监听上的对战连接关掉：升级过的连接不归 http 服务管，不关的话 server.close() 永远等不到头。
      server.close = function closeWithVersus(...args) {
        detach(server);
        return close.apply(this, args);
      };
      servers.set(server, () => {
        server.off('upgrade', onUpgrade);
        server.off('close', onClosed);
        server.close = close;
      });
    }
    return { ready, snapshot, close: () => detach(server) };
  }

  return { attach, ready, status };
}

/**
 * 把对战接到一个 http / https 服务上。options：
 *   root    服务目录（里面有 current.json 和 releases/）
 *   logger  往哪记日志（要有 log 和 error；不给就是 console）
 *   perAddress  同一个地址最多进几个人（不给就是房间的默认：2）。本机回环不受它限
 *   test    只给测试用：{ tunables } 原样递给房间（见 net-room.ts 的 ROOM_DEFAULTS）；{ countLoopback: true } 本机回环也按地址限
 * 同一个根目录接几个监听都是同一个房间；logger、perAddress 和 test 以第一次接的为准。
 */
export function attachHost(server, options) {
  const root = resolve(options.root);
  let hub = hubs.get(root);
  if (hub === undefined) {
    hub = createHub(root, options);
    hubs.set(root, hub);
  }
  return hub.attach(server);
}

/** 这个进程在这个根目录上接了对战、而且现在进得去（/__play 里的 vs）。没接过是 false。 */
export function versusReady(root) {
  return hubs.get(resolve(root))?.ready() === true;
}

/**
 * 状态页（/__play）里和对战有关的几样（给 tools/play-service.ps1 的 status / install 看的）：
 *   ready    现在连对战进不进得去
 *   why      进不去的原因，一个词：unpublished 还没发布过 · release 现在这一版没带规则源码（用旧工具发布的）· rules 这一版的规则源码装载不了
 *            · script 这个进程没接对战。进得去是空串。只给词，不给路径和报错原文（状态页局域网里谁都看得到）
 *   playing  房间里有一局正在打（这时重装服务会把它掐断）
 *   players  房间里有几个人（含掉线还留着座位的）
 */
export function versusStatus(root) {
  return hubs.get(resolve(root))?.status() ?? { ready: false, why: 'script', playing: false, players: 0 };
}

/**
 * 试玩服务用的 WebSocket 服务端：联机时浏览器和这台电脑之间那条“一直连着、两边随时能说话”的线。
 *
 * 为什么自己写：装好的试玩服务跑的是拷到项目外面的脚本副本，旁边没有 node_modules，项目也不许加依赖；
 * Node 自带 WebSocket 的客户端，没有服务端。所以这里只用 node: 自带的东西，把协议（RFC 6455）的服务端这一半写全，整份就这一个文件。
 * 不做压缩、不认子协议：客户端提了也不答应，照样连得上。
 *
 * 用法（http 和 https 的服务都一样，接在 'upgrade' 事件上）：
 *
 *   server.on('upgrade', (req, socket, head) => {
 *     const conn = acceptWebSocket(req, socket, head, { path: '/ws' });
 *     if (conn === null) return;                    // 不合规矩的已经回了错误、断开了，这里什么都不用做
 *     conn.onMessage((data, isBinary) => { ... });  // 文字是 string，二进制是 Uint8Array（自己的一块内存，可以留着）
 *     conn.onClose((code, reason) => { ... });      // 不管怎么断的，只叫一次
 *   });
 *
 * 两个 on… 要在拿到连接的同一步里挂上（各只留最后挂的那一个）：跟着握手一起到的数据下一步就会交上来，晚挂就漏了。
 * 处理函数里抛了错不会让服务崩：打一行日志，这条连接按 1011 关掉。async 的处理函数晚一点才出的错也一样接得住。
 *
 * 连接上有：
 *   send(data)            发一条（string = 文字，Uint8Array = 二进制）。连接已关、或者对方太久不收被丢掉时返回 false
 *   sendFrame(frame)      发一份 encodeFrame 做好的成品。同一条消息发给很多人时先 encodeFrame 一次，再挨个 sendFrame，不用每人重做一遍
 *   close(code?, reason?) 客气地关：告诉对方原因，等它回话再断；它不回，closeTimeoutMs 以后硬断
 *   ping()                问一声“还在吗”（对方的浏览器会自己答）
 *   open                  还能不能发
 *   bufferedBytes         还压在这边没发出去的字节数
 *   remoteAddress         对方的地址
 *
 * onClose 收到的 code：对方先说关 = 它给的（没给是 1005）；这边先关 = 这边给的（包括下面几种自动关）；线直接断了 = 1006。
 * 自动关：不守协议 1002、文字不是合法的 UTF-8 1007、发得太猛 1008（见下面三个“一秒最多”）、消息太大 1009、
 * 对方太久不收 1013（这一种直接断线，对方那边看到的是 1006）。
 *
 * 对方发来的 ping：一块数据里连着好几个时只答最后一个（协议允许），而且先攒着，等这一块读完、或者轮到交一条消息之前才答。
 * 不这样的话，一条连接每秒发十几万个 6 字节的 ping，这边就要一个一个地答、一次一次地写网络，别的事全排不上。
 *
 * 选项（都可以不写）：
 *   path            只接这个路径（和网址问号前面那段一字不差），别的回 404；不写就哪个路径都接。
 *                   请求行里写完整网址的（经代理来的会这样写）先去掉前面的“协议://主机”再比
 *   allowOrigin     (origin, req) => boolean，决定让不让这个网页连。不写 = 只让“网页自己的网址和它连的是同一个主机”的进，
 *                   没带 Origin 的（不是浏览器，比如测试脚本）也进；别的网站上的网页连不上。它只比主机名：要更严（比如只认这台电脑的地址）就自己写一个
 *   maxPayload      一条消息最多多少字节，默认 1 MiB；超了不等它发完、也不先留地方，直接按 1009 关
 *   maxBuffered     压着没发出去的超过这么多就丢掉这条连接，默认 4 MiB：卡住不收的客户端不能把服务的内存越撑越大
 *   pingIntervalMs  每隔这么久问一声，上一声到现在没人答就断线（1006）；默认 0 = 不问
 *   maxPingsPerSecond    对方一秒最多发几个 ping，默认 20；超了按 1008 关。浏览器自己不会发 ping，正常的客户端一秒到不了一个
 *   maxControlPerSecond  对方一秒最多发几个控制帧（ping 和 pong 合起来），默认 200；超了按 1008 关
 *   maxBytesPerSecond    对方一秒最多发多少字节（什么帧都算），默认 0 = 不限；超了按 1008 关。知道自己的消息有多大的服务应该给一个数
 *   closeTimeoutMs  说了要关以后最多等多久，默认 2000
 */
import { createHash } from 'node:crypto';

export const DEFAULT_MAX_PAYLOAD = 1024 * 1024;
export const DEFAULT_MAX_BUFFERED = 4 * 1024 * 1024;
const DEFAULT_CLOSE_TIMEOUT_MS = 2000;
export const DEFAULT_MAX_PINGS_PER_SECOND = 20;
export const DEFAULT_MAX_CONTROL_PER_SECOND = 200;

/** 协议规定的固定字符串：和客户端给的钥匙拼在一起算摘要，证明“这边真的懂 WebSocket”。 */
const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP_CONTINUE = 0, OP_TEXT = 1, OP_BINARY = 2, OP_CLOSE = 8, OP_PING = 9, OP_PONG = 10;
const STATUS_TEXT = { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 426: 'Upgrade Required', 500: 'Internal Server Error', 503: 'Service Unavailable' };
/** 一条消息的内存先留这么多，不够再翻倍：不按对方“声称”的长度一次留足。 */
const FIRST_CHUNK = 64 * 1024;
const EMPTY = Buffer.alloc(0);
const noop = () => {};

/** 握手回话里的 Sec-WebSocket-Accept。 */
function acceptKey(key) {
  return createHash('sha1').update(key + HANDSHAKE_GUID).digest('base64');
}

/** 能不能写在关闭帧里发出去的原因码（1005 / 1006 这些只是“本地记一笔”用的，不能发）。 */
function sendableCloseCode(code) {
  return Number.isInteger(code) && ((code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) || (code >= 3000 && code <= 4999));
}

/** 一帧：头 + 内容，服务端发的不加掩码。 */
function frame(opcode, payload) {
  const size = payload.length;
  const headSize = size < 126 ? 2 : size < 65536 ? 4 : 10;
  const out = Buffer.allocUnsafe(headSize + size);
  out[0] = 0x80 | opcode;
  if (size < 126) out[1] = size;
  else if (size < 65536) {
    out[1] = 126;
    out.writeUInt16BE(size, 2);
  } else {
    out[1] = 127;
    out.writeUInt32BE(Math.floor(size / 2 ** 32), 2);
    out.writeUInt32BE(size >>> 0, 6);
  }
  out.set(payload, headSize);
  return out;
}

/** 关闭帧的内容：2 字节原因码 + 说明（协议只给 123 字节，长了从整字的地方截断）。 */
function closePayload(code, reason) {
  let text = Buffer.from(reason, 'utf8');
  if (text.length > 123) {
    let end = 123;
    while (end > 0 && (text[end] & 0xc0) === 0x80) end--;
    text = text.subarray(0, end);
  }
  const out = Buffer.allocUnsafe(2 + text.length);
  out.writeUInt16BE(code, 0);
  out.set(text, 2);
  return out;
}

/** 交给上层的二进制消息：正好那么大、只属于这条消息的一块内存（data.buffer 里没有别的东西）。 */
function ownBytes(body) {
  if (body.length === body.buffer.byteLength) return body;
  const out = Buffer.allocUnsafeSlow(body.length);
  body.copy(out);
  return out;
}

/** 把一条消息做成可以直接发的成品（string = 文字，Uint8Array = 二进制），交给连接的 sendFrame。成品可以反复发、发给很多人。 */
export function encodeFrame(data) {
  if (typeof data === 'string') return frame(OP_TEXT, Buffer.from(data, 'utf8'));
  if (data instanceof Uint8Array) return frame(OP_BINARY, data);
  throw new TypeError('只能发 string 或 Uint8Array');
}

/** 不接这个升级请求：回一句普通的 HTTP 错误就断开。服务上还有别的升级路径时，轮不到的也用它回绝。 */
export function rejectUpgrade(socket, status, text = '', headers = {}) {
  try {
    socket.on('error', noop);
    if (socket.destroyed || !socket.writable) {
      socket.destroy();
      return;
    }
    const body = Buffer.from(text, 'utf8');
    const lines = [`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Error'}`, 'Connection: close', 'Content-Type: text/plain; charset=utf-8', `Content-Length: ${body.length}`];
    for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
    socket.once('finish', () => socket.destroy());
    socket.end(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), body]));
  } catch {
    socket.destroy();
  }
}

/** 默认让谁连：网页自己的网址和它要连的是同一个主机，或者根本没带 Origin（不是浏览器）。 */
function sameHost(origin, req) {
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === String(req.headers.host ?? '').toLowerCase();
  } catch {
    return false;
  }
}

/**
 * 请求要的路径（问号前面那段）。请求行里一般只写路径；写完整网址的（HTTP/1.1 规定要认，经代理来的会这样写）
 * 先去掉前面的“协议://主机”，只有主机的算根路径。两样都不是的（比如一个 *）返回 null。
 */
function requestPath(url) {
  if (url.startsWith('/')) return url.split('?')[0];
  const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?]*/i, '');
  if (rest === url) return null;
  return rest.split('?')[0] || '/';
}

/** 这个升级请求哪里不合规矩：合规矩返回 null，否则返回 [状态码, 说明, 多带的响应头]。 */
function refusal(req, options) {
  if (options.path !== undefined && requestPath(req.url ?? '/') !== options.path) return [404, '这里没有这条线。'];
  if (req.method !== 'GET') return [400, '只接 GET。'];
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return [400, '这里只接 WebSocket。'];
  const connection = String(req.headers.connection ?? '').toLowerCase().split(',').map((part) => part.trim());
  if (!connection.includes('upgrade')) return [400, '请求头 Connection 里没有 Upgrade。'];
  if (req.headers['sec-websocket-version'] !== '13') return [426, '只认第 13 版的 WebSocket。', { 'Sec-WebSocket-Version': '13' }];
  // 钥匙是 16 个随机字节的 base64：固定 24 个字符，最后两个是等号。
  if (!/^[A-Za-z0-9+/]{22}==$/.test(String(req.headers['sec-websocket-key'] ?? ''))) return [400, '请求头 Sec-WebSocket-Key 不对。'];
  const allowed = options.allowOrigin ?? sameHost;
  if (allowed(req.headers.origin, req) !== true) return [403, '不接别的网站上的网页。'];
  return null;
}

/**
 * 处理函数是 async 的时候，错不是当场抛出来的，而是晚一点从它交回来的 Promise 里冒出来：
 * 没人接的话 Node 会让整个进程退出，所以这里替它接住。不是 Promise 的什么都不做。
 */
function catchLater(result, onError) {
  if (result !== null && typeof result === 'object' && typeof result.then === 'function') result.then(undefined, onError);
}

/** 握手已经过了：在这条线上收发帧。 */
function createConnection(socket, settings) {
  const { maxPayload, maxBuffered, pingIntervalMs, closeTimeoutMs, maxPingsPerSecond, maxControlPerSecond, maxBytesPerSecond } = settings;
  const remoteAddress = socket.remoteAddress;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  let open = true;
  /** 不再看对方发来的东西（它犯了规，或者它已经说过要关）。照样把数据读走扔掉：留着不读，断线时对方可能收不到这边最后那句话。 */
  let deaf = false;
  let closeSent = false;
  let closeCode;
  let closeReason = '';
  let onMessage = null;
  let onClose = null;
  let killTimer = null;
  let pingTimer = null;
  let awaitingPong = false;

  // 正在读的这一帧。帧头最多 14 字节：2 + 长度 8 + 掩码 4。
  const header = Buffer.allocUnsafe(14);
  let headerLength = 0;
  let headerNeed = 2;
  let inPayload = false;
  let opcode = 0;
  let fin = false;
  let remaining = 0;
  let maskStart = 0;
  let maskAt = 0;
  let control = EMPTY;
  // 正在拼的这一条消息（可能分好几帧到）。messageOpcode 是 0 = 现在没有拼到一半的消息。
  let messageOpcode = 0;
  let message = null;
  let messageLength = 0;
  // 对方发得猛不猛：按秒数（从 windowStart 起的一秒里来了几个 ping、几个控制帧、多少字节）。
  let windowStart = 0;
  let pingsInWindow = 0;
  let controlInWindow = 0;
  let bytesInWindow = 0;
  /** 还没答的那个 ping 的内容（只留最后一个）；null = 没有要答的。 */
  let pongDue = null;

  function record(code, reason) {
    if (closeCode === undefined) {
      closeCode = code;
      closeReason = reason;
    }
    open = false;
    if (pingTimer !== null) clearInterval(pingTimer);
    pingTimer = null;
  }

  function armKill() {
    if (killTimer !== null) return;
    killTimer = setTimeout(() => socket.destroy(), closeTimeoutMs);
    killTimer.unref();
  }

  function writeClose(code, reason) {
    if (closeSent || socket.destroyed || !socket.writable) return;
    closeSent = true;
    socket.write(frame(OP_CLOSE, code === undefined ? EMPTY : closePayload(code, reason)));
  }

  /** 这边主动关，而且不等对方回话：对方犯规了。 */
  function fail(code, reason) {
    record(code, reason);
    deaf = true;
    writeClose(code, reason);
    socket.end();
    armKill();
  }

  /** 直接断线，不打招呼（招呼也送不到）。 */
  function drop(code, reason) {
    record(code, reason);
    deaf = true;
    socket.destroy();
  }

  function close(code = 1000, reason = '') {
    if (!open) return;
    // 写错了原因码不能让服务崩：按“服务端出错”关。
    const usable = sendableCloseCode(code);
    record(usable ? code : 1011, usable ? String(reason) : '');
    writeClose(closeCode, closeReason);
    armKill();
  }

  function sendFrame(data) {
    if (!open || socket.destroyed) return false;
    if (socket.writableLength > maxBuffered) {
      drop(1013, '对方太久不收');
      return false;
    }
    socket.write(data);
    return true;
  }

  function messageFailed(error) {
    console.error('[play-ws] 处理消息时出错，这条连接关掉：', error);
    close(1011, '服务端出错');
  }

  function closeFailed(error) {
    console.error('[play-ws] 处理断线时出错：', error);
  }

  function deliver(data, isBinary) {
    if (onMessage === null) return;
    try {
      catchLater(onMessage(data, isBinary), messageFailed);
    } catch (error) {
      messageFailed(error);
    }
  }

  /** 给这条消息留地方：从 64 KiB 起翻倍；到了最后一帧就知道整条多长，不会多留；永远不超过 maxPayload。 */
  function reserve(take) {
    const need = messageLength + take;
    const capacity = message === null ? 0 : message.length;
    if (capacity >= need) return;
    const bound = fin ? messageLength + remaining : maxPayload;
    const next = Buffer.allocUnsafeSlow(Math.max(need, Math.min(bound, Math.max(capacity * 2, FIRST_CHUNK))));
    if (message !== null) message.copy(next, 0, 0, messageLength);
    message = next;
  }

  /** 帧头的前两个字节到了：先把能判的都判了，再算帧头一共多长。 */
  function readFirstBytes() {
    const short = header[1] & 0x7f;
    opcode = header[0] & 0x0f;
    fin = (header[0] & 0x80) !== 0;
    if ((header[0] & 0x70) !== 0) return fail(1002, '用了没商量过的扩展位');
    if ((header[1] & 0x80) === 0) return fail(1002, '客户端的帧必须加掩码');
    if (opcode >= OP_CLOSE) {
      if (opcode > OP_PONG) return fail(1002, '不认识的帧');
      if (!fin || short > 125) return fail(1002, '控制帧不能分片，也不能超过 125 字节');
    } else if (opcode > OP_BINARY) return fail(1002, '不认识的帧');
    else if (opcode === OP_CONTINUE ? messageOpcode === 0 : messageOpcode !== 0) return fail(1002, '分片的次序不对');
    headerNeed = 2 + (short === 126 ? 2 : short === 127 ? 8 : 0) + 4;
  }

  /** 整个帧头到了：读出长度。太大的在这里就拒掉，一个字节的地方都还没留。 */
  function readHeader() {
    const short = header[1] & 0x7f;
    let length = short;
    if (short === 126) length = header.readUInt16BE(2);
    else if (short === 127) {
      const high = header.readUInt32BE(2);
      if (high >= 0x80000000) return fail(1002, '长度的最高位必须是 0');
      // 高 32 位超过 0x1fffff = 比 JS 能精确表示的整数还大。
      if (high > 0x1fffff) return fail(1009, '消息太大');
      length = high * 2 ** 32 + header.readUInt32BE(6);
    }
    if (opcode >= OP_CLOSE) control = length === 0 ? EMPTY : Buffer.allocUnsafe(length);
    else {
      if (messageLength + length > maxPayload) return fail(1009, '消息太大');
      if (opcode !== OP_CONTINUE) messageOpcode = opcode;
    }
    maskStart = headerNeed - 4;
    maskAt = 0;
    remaining = length;
    inPayload = true;
    headerLength = 0;
    headerNeed = 2;
    if (remaining === 0) endFrame();
  }

  function onCloseFrame(payload) {
    if (payload.length === 1) return fail(1002, '关闭帧的原因码不完整');
    let code = 1005;
    let reason = '';
    if (payload.length >= 2) {
      code = payload.readUInt16BE(0);
      if (!sendableCloseCode(code)) return fail(1002, '关闭帧的原因码不对');
      try {
        reason = decoder.decode(payload.subarray(2));
      } catch {
        return fail(1007, '关闭原因不是合法的 UTF-8');
      }
    }
    // 这边先说的关，这是对方的回话：记的还是这边的原因。否则照它的原因码回一句。
    record(code, reason);
    deaf = true;
    writeClose(payload.length >= 2 ? code : undefined, '');
    socket.end();
    armKill();
  }

  /** 把攒着的那个 ping 答掉。 */
  function flushPong() {
    if (pongDue === null) return;
    const payload = pongDue;
    pongDue = null;
    if (open) sendFrame(frame(OP_PONG, payload));
  }

  function endFrame() {
    inPayload = false;
    if (opcode === OP_CLOSE) return onCloseFrame(control);
    if (opcode >= OP_PING) {
      controlInWindow += 1;
      if (opcode === OP_PING) pingsInWindow += 1;
      if (pingsInWindow > maxPingsPerSecond || controlInWindow > maxControlPerSecond) return fail(1008, '控制帧发得太多太快');
      // ping 先攒着（只留最后一个），见文件开头。
      if (opcode === OP_PING) pongDue = control;
      else awaitingPong = false;
      return;
    }
    if (!fin) return;
    // 排在这条消息前面的 ping 先答，先后不乱。
    flushPong();
    const isBinary = messageOpcode === OP_BINARY;
    const body = message === null ? EMPTY : message.subarray(0, messageLength);
    messageOpcode = 0;
    message = null;
    messageLength = 0;
    // 这边已经说了要关：后面到的消息不再往上交。
    if (!open) return;
    if (isBinary) {
      deliver(ownBytes(body), true);
      return;
    }
    let text;
    try {
      text = decoder.decode(body);
    } catch {
      return fail(1007, '文字消息不是合法的 UTF-8');
    }
    deliver(text, false);
  }

  /** 网络送来的一块字节：从哪里断开都行，一块里有好几帧也行。 */
  function feed(chunk) {
    const now = performance.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      pingsInWindow = controlInWindow = bytesInWindow = 0;
    }
    bytesInWindow += chunk.length;
    if (maxBytesPerSecond > 0 && bytesInWindow > maxBytesPerSecond && !deaf) {
      fail(1008, '发得太多太快');
      return;
    }
    feedBytes(chunk);
    flushPong();
  }

  function feedBytes(chunk) {
    let at = 0;
    while (at < chunk.length && !deaf) {
      if (!inPayload) {
        const take = Math.min(headerNeed - headerLength, chunk.length - at);
        chunk.copy(header, headerLength, at, at + take);
        headerLength += take;
        at += take;
        if (headerLength < headerNeed) return;
        if (headerLength === 2) readFirstBytes();
        else readHeader();
        continue;
      }
      const take = Math.min(remaining, chunk.length - at);
      let target = control;
      let offset = control.length - remaining;
      if (opcode < OP_CLOSE) {
        reserve(take);
        target = message;
        offset = messageLength;
        messageLength += take;
      }
      for (let i = 0; i < take; i++) target[offset + i] = chunk[at + i] ^ header[maskStart + ((maskAt + i) & 3)];
      maskAt = (maskAt + take) & 3;
      remaining -= take;
      at += take;
      if (remaining === 0) endFrame();
    }
  }

  socket.on('end', () => {
    // 对方不发了。没打招呼就走 = 1006，直接断；打过招呼的把这边剩下的话发完再断。
    if (closeCode === undefined) drop(1006, '');
    else {
      socket.end();
      armKill();
    }
  });
  // 'close' 每条线只来一次，所以 onClose 也只叫一次。
  socket.on('close', () => {
    record(1006, '');
    deaf = true;
    message = null;
    if (killTimer !== null) clearTimeout(killTimer);
    killTimer = null;
    if (onClose === null) return;
    try {
      catchLater(onClose(closeCode, closeReason), closeFailed);
    } catch (error) {
      closeFailed(error);
    }
  });

  function askAlive() {
    awaitingPong = true;
    sendFrame(frame(OP_PING, EMPTY));
  }
  if (pingIntervalMs > 0) {
    pingTimer = setInterval(() => {
      if (!awaitingPong) {
        askAlive();
        return;
      }
      // 没等到回答，也可能只是服务自己忙过头了（比如算了很久的一步），对方的回答还躺在网络里没读：
      // 定时器排在读网络的前面，所以等这一轮网络读完再下结论，别冤枉好好的客户端。
      setImmediate(() => {
        if (!open) return;
        if (awaitingPong) drop(1006, '');
        else askAlive();
      }).unref();
    }, pingIntervalMs);
    pingTimer.unref();
  }

  return {
    feed,
    connection: {
      send: (data) => sendFrame(encodeFrame(data)),
      sendFrame,
      close,
      ping: () => sendFrame(frame(OP_PING, EMPTY)),
      onMessage(handler) { onMessage = handler; },
      onClose(handler) { onClose = handler; },
      get open() { return open; },
      get bufferedBytes() { return socket.destroyed ? 0 : socket.writableLength; },
      remoteAddress,
    },
  };
}

/**
 * 接一个升级请求。合规矩：回 101、返回连接；不合规矩：回一句错误（400 / 403 / 404 / 426）、断开、返回 null。
 * 不会把错抛给调用的人。
 */
export function acceptWebSocket(req, socket, head, options = {}) {
  try {
    // 一定要挂：没有人听 'error' 的话，对方强行断线会让整个服务崩掉。断线的善后都在连接自己的 'close' 里。
    socket.on('error', noop);
    const refused = refusal(req, options);
    if (refused !== null) {
      rejectUpgrade(socket, ...refused);
      return null;
    }
    if (socket.destroyed || !socket.writable) {
      socket.destroy();
      return null;
    }
    // 扩展和子协议一概不答应：响应里只有这四行。
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key'])}\r\n\r\n`);
    socket.setTimeout(0);
    // 小包立刻发，不攒：操作和状态都是又小又急的消息。
    socket.setNoDelay(true);
    const { feed, connection } = createConnection(socket, {
      maxPayload: options.maxPayload ?? DEFAULT_MAX_PAYLOAD,
      maxBuffered: options.maxBuffered ?? DEFAULT_MAX_BUFFERED,
      pingIntervalMs: options.pingIntervalMs ?? 0,
      closeTimeoutMs: options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS,
      maxPingsPerSecond: options.maxPingsPerSecond ?? DEFAULT_MAX_PINGS_PER_SECOND,
      maxControlPerSecond: options.maxControlPerSecond ?? DEFAULT_MAX_CONTROL_PER_SECOND,
      maxBytesPerSecond: options.maxBytesPerSecond ?? 0,
    });
    // 跟着握手一起到的字节先处理，排在网络后面送来的前面；放到下一步，是等调用的人把处理函数挂上。
    if (head !== undefined && head.length > 0) process.nextTick(feed, head);
    socket.on('data', feed);
    return connection;
  } catch (error) {
    console.error('[play-ws] 握手时出错：', error);
    rejectUpgrade(socket, 500, '服务端出错。');
    return null;
  }
}

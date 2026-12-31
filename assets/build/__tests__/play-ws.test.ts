// 试玩服务的 WebSocket 服务端（tools/play-ws.mjs）：正常的客户端收发无误；乱来的客户端只会被关掉，带不垮服务、也撑不大内存。
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error 工具脚本是纯 .mjs，没有类型声明
import { acceptWebSocket, DEFAULT_MAX_BUFFERED, encodeFrame, rejectUpgrade } from '../../../tools/play-ws.mjs';

// 这里没有一条该超过 2 秒：超了就是哪里在干等。
vi.setConfig({ testTimeout: 2000 });

type Data = string | Uint8Array;
interface Conn {
  send(data: Data): boolean;
  sendFrame(frame: Uint8Array): boolean;
  close(code?: number, reason?: string): void;
  ping(): boolean;
  onMessage(handler: (data: Data, isBinary: boolean) => void | Promise<void>): void;
  onClose(handler: (code: number, reason: string) => void | Promise<void>): void;
  readonly open: boolean;
  readonly bufferedBytes: number;
  readonly remoteAddress: string | undefined;
}
/** 服务端接下来的一条连接，和它身上发生过的事。 */
interface Accepted {
  conn: Conn;
  socket: Socket;
  messages: Data[];
  binary: boolean[];
  closes: Array<[number, string]>;
  closed: Promise<[number, string]>;
}
interface Fixture {
  port: number;
  accepted: Accepted[];
  headLengths: number[];
  next(): Promise<Accepted>;
}
interface Frame { fin: boolean; opcode: number; payload: Buffer }
interface Raw {
  socket: Socket;
  status: number;
  head: string;
  /** 服务端发来的下一帧；线断了还没等到就是 null。 */
  next(): Promise<Frame | null>;
  /** 握手被拒时跟在响应头后面的那句话。 */
  rest(): Promise<string>;
  closed: Promise<void>;
}

const OP = { continue: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 };
const SAMPLE_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
  vi.restoreAllMocks();
});

const turn = (): Promise<void> => new Promise((done) => setImmediate(done));
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 1500;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`没等到：${what}`);
    await turn();
  }
}

/** 起一个只接 WebSocket 的服务；默认收到什么回什么。 */
async function serve(options: object = {}, behave: (accepted: Accepted, data: Data, isBinary: boolean) => void | Promise<void> = (a, data) => { a.conn.send(data); }): Promise<Fixture> {
  const server = createServer((_req, res) => { res.writeHead(404).end(); });
  const sockets = new Set<Socket>();
  const waiting: Array<(accepted: Accepted) => void> = [];
  const fresh: Accepted[] = [];
  const fixture: Fixture = {
    port: 0,
    accepted: [],
    headLengths: [],
    next: () => new Promise((done) => {
      const ready = fresh.shift();
      if (ready !== undefined) done(ready);
      else waiting.push(done);
    }),
  };
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    fixture.headLengths.push(head.length);
    const conn: Conn | null = acceptWebSocket(req, socket, head, options);
    if (conn === null) return;
    let report: (value: [number, string]) => void = () => {};
    const accepted: Accepted = { conn, socket: socket as Socket, messages: [], binary: [], closes: [], closed: new Promise((done) => { report = done; }) };
    conn.onMessage((data, isBinary) => {
      accepted.messages.push(data);
      accepted.binary.push(isBinary);
      // 原样交回去：处理函数是 async 的时候，它晚一点才出的错要由连接自己接住。
      return behave(accepted, data, isBinary);
    });
    conn.onClose((code, reason) => {
      accepted.closes.push([code, reason]);
      report([code, reason]);
    });
    fixture.accepted.push(accepted);
    const waiter = waiting.shift();
    if (waiter !== undefined) waiter(accepted);
    else fresh.push(accepted);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  // 升级以后的连接不归 http 服务管，closeAllConnections 关不到，要自己一条条断。
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    server.close();
  });
  fixture.port = (server.address() as AddressInfo).port;
  return fixture;
}

// —— 正常的客户端：Node 自带的 WebSocket ——

function client(port: number, path = '/'): WebSocket {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  ws.binaryType = 'arraybuffer';
  cleanups.push(() => ws.close());
  return ws;
}
const happened = <T extends Event>(ws: WebSocket, name: 'open' | 'close'): Promise<T> => new Promise((done) => ws.addEventListener(name, (event) => done(event as T), { once: true }));
/** 按到达的先后一条条取消息。 */
function inbox(ws: WebSocket): () => Promise<unknown> {
  const queue: unknown[] = [];
  let wake: (() => void) | undefined;
  ws.addEventListener('message', (event) => {
    queue.push(event.data);
    wake?.();
  });
  return async () => {
    while (queue.length === 0) await new Promise<void>((done) => { wake = done; });
    return queue.shift();
  };
}

// —— 乱来的客户端：直接在 TCP 上手写字节 ——

/** 一点点地读服务端发来的字节。 */
function reader(socket: Socket): { take(count: number): Promise<Buffer | null>; line(): Promise<string | null>; all(): Promise<Buffer> } {
  let buffer: Buffer = Buffer.alloc(0);
  let over = false;
  let wake: (() => void) | undefined;
  const finish = (): void => {
    over = true;
    wake?.();
  };
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    wake?.();
  });
  socket.on('end', finish);
  socket.on('close', finish);
  socket.on('error', finish);
  const more = (): Promise<void> => new Promise((done) => { wake = done; });
  const cut = (count: number): Buffer => {
    const out = buffer.subarray(0, count);
    buffer = buffer.subarray(count);
    return out;
  };
  return {
    async take(count) {
      while (buffer.length < count) {
        if (over) return null;
        await more();
      }
      return cut(count);
    },
    /** 读到空行为止（HTTP 的响应头）。 */
    async line() {
      for (;;) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end >= 0) return cut(end + 4).toString('latin1');
        if (over) return null;
        await more();
      }
    },
    async all() {
      while (!over) await more();
      return cut(buffer.length);
    },
  };
}

interface RawOptions {
  path?: string;
  /** 改掉或去掉（null）默认的请求头。 */
  headers?: Record<string, string | null>;
  /** 紧跟在握手后面、同一次发出去的字节。 */
  extra?: Buffer;
  /** 握手一个字节一个字节地发。 */
  drip?: boolean;
}

async function raw(port: number, options: RawOptions = {}): Promise<Raw> {
  const headers: Record<string, string | null> = {
    Host: `127.0.0.1:${port}`, Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': SAMPLE_KEY, 'Sec-WebSocket-Version': '13', ...options.headers,
  };
  const lines = [`GET ${options.path ?? '/'} HTTP/1.1`];
  for (const [name, value] of Object.entries(headers)) if (value !== null) lines.push(`${name}: ${value}`);
  const request = Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), options.extra ?? Buffer.alloc(0)]);
  const socket = connect(port, '127.0.0.1');
  socket.setNoDelay(true);
  cleanups.push(() => socket.destroy());
  const closed = new Promise<void>((done) => socket.on('close', () => done()));
  const read = reader(socket);
  await new Promise<void>((done) => socket.on('connect', () => done()));
  if (options.drip === true) {
    for (const byte of request) {
      socket.write(Buffer.from([byte]));
      await turn();
    }
  } else socket.write(request);
  const head = (await read.line()) ?? '';
  return {
    socket,
    status: Number(head.split(' ')[1]),
    head,
    closed,
    rest: async () => (await read.all()).toString('utf8'),
    async next() {
      const start = await read.take(2);
      if (start === null) return null;
      // 服务端发的帧不能加掩码。
      expect(start[1]! & 0x80).toBe(0);
      let length = start[1]! & 0x7f;
      if (length === 126) length = (await read.take(2))?.readUInt16BE(0) ?? -1;
      else if (length === 127) length = Number((await read.take(8))?.readBigUInt64BE(0) ?? -1n);
      const payload = length < 0 ? null : await read.take(length);
      if (payload === null) return null;
      return { fin: (start[0]! & 0x80) !== 0, opcode: start[0]! & 0x0f, payload };
    },
  };
}

interface FrameOptions { fin?: boolean; rsv?: number; masked?: boolean }
const MASK = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);

/** 客户端帧的头：长度可以随便“声称”，也可以指定用 7 / 16 / 64 位哪种写法。 */
function frameHeader(opcode: number, declared: number | bigint, form: 7 | 16 | 64, options: FrameOptions = {}): Buffer {
  const masked = options.masked ?? true;
  const lengthBytes = form === 7 ? 0 : form === 16 ? 2 : 8;
  const out = Buffer.alloc(2 + lengthBytes + (masked ? 4 : 0));
  out[0] = ((options.fin ?? true) ? 0x80 : 0) | (options.rsv ?? 0) | opcode;
  out[1] = (masked ? 0x80 : 0) | (form === 7 ? Number(declared) : form === 16 ? 126 : 127);
  if (form === 16) out.writeUInt16BE(Number(declared), 2);
  if (form === 64) out.writeBigUInt64BE(BigInt(declared), 2);
  if (masked) MASK.copy(out, 2 + lengthBytes);
  return out;
}

/** 一整个客户端帧。 */
function frame(opcode: number, content: Uint8Array | string = '', options: FrameOptions = {}): Buffer {
  const payload = Buffer.from(typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
  const header = frameHeader(opcode, payload.length, payload.length < 126 ? 7 : payload.length < 65536 ? 16 : 64, options);
  if (options.masked ?? true) for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ MASK[i & 3]!;
  return Buffer.concat([header, payload]);
}

const closeCode = (got: Frame | null): number | undefined => (got !== null && got.opcode === OP.close && got.payload.length >= 2 ? got.payload.readUInt16BE(0) : undefined);

/** 发一串字节，服务端应该按这个原因码关掉这条连接：先收到关闭帧，然后线断开，服务端那头的 onClose 只叫一次。 */
async function expectClosedWith(code: number, bytes: Buffer, options: object = {}): Promise<Accepted> {
  const server = await serve(options);
  const peer = await raw(server.port);
  const accepted = await server.next();
  peer.socket.write(bytes);
  let got = await peer.next();
  while (got !== null && got.opcode !== OP.close) got = await peer.next();
  expect(closeCode(got)).toBe(code);
  await peer.closed;
  expect((await accepted.closed)[0]).toBe(code);
  expect(accepted.closes).toHaveLength(1);
  expect(accepted.conn.open).toBe(false);
  return accepted;
}

describe('WebSocket 服务端：正常的客户端', () => {
  it('文字和二进制原样来回，空消息也行；二进制交上来的是只属于这条消息的一块内存', async () => {
    const server = await serve();
    const ws = client(server.port);
    const next = inbox(ws);
    await happened(ws, 'open');
    const accepted = await server.next();
    expect(accepted.conn.remoteAddress).toBe('127.0.0.1');
    ws.send('你好，烬冠 🔥');
    expect(await next()).toBe('你好，烬冠 🔥');
    ws.send(new Uint8Array([0, 1, 2, 254, 255]));
    expect(new Uint8Array(await next() as ArrayBuffer)).toEqual(new Uint8Array([0, 1, 2, 254, 255]));
    ws.send('');
    expect(await next()).toBe('');
    ws.send(new Uint8Array(0));
    expect((await next() as ArrayBuffer).byteLength).toBe(0);
    expect(accepted.binary).toEqual([false, true, false, true]);
    const bytes = accepted.messages[1] as Uint8Array;
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([bytes.byteOffset, bytes.buffer.byteLength]).toEqual([0, 5]);
    expect(accepted.conn.open).toBe(true);
    expect(accepted.closes).toEqual([]);
  });

  it('200 kB 的消息（文字和二进制）一个字节不差', async () => {
    const server = await serve();
    const ws = client(server.port);
    const next = inbox(ws);
    await happened(ws, 'open');
    const text = '烬冠之争-'.repeat(200_000 / 5).slice(0, 200_000);
    ws.send(text);
    expect(await next() === text).toBe(true);
    const bytes = new Uint8Array(200_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
    ws.send(bytes);
    expect(Buffer.from(await next() as ArrayBuffer).equals(bytes)).toBe(true);
    const got = (await server.next()).messages[1] as Uint8Array;
    expect([got.byteOffset, got.buffer.byteLength]).toEqual([0, 200_000]);
  });

  it('服务端先关：客户端收到原因，服务端的 onClose 只叫一次，之后 send 返回 false', async () => {
    const server = await serve({}, (accepted, data) => { if (data === 'bye') accepted.conn.close(4000, '房间解散了'); });
    const ws = client(server.port);
    await happened(ws, 'open');
    const accepted = await server.next();
    const closing = happened<CloseEvent>(ws, 'close');
    ws.send('bye');
    const event = await closing;
    expect([event.code, event.reason, event.wasClean]).toEqual([4000, '房间解散了', true]);
    expect(await accepted.closed).toEqual([4000, '房间解散了']);
    expect(accepted.conn.open).toBe(false);
    expect(accepted.conn.send('太晚了')).toBe(false);
    expect(accepted.conn.ping()).toBe(false);
    accepted.conn.close();
    await sleep(30);
    expect(accepted.closes).toHaveLength(1);
  });

  it('客户端先关：服务端拿到它给的原因码和说明，照原因码回话', async () => {
    const server = await serve();
    const ws = client(server.port);
    await happened(ws, 'open');
    const accepted = await server.next();
    const closing = happened<CloseEvent>(ws, 'close');
    ws.close(4001, '我走了');
    expect(await accepted.closed).toEqual([4001, '我走了']);
    const event = await closing;
    expect([event.code, event.wasClean]).toEqual([4001, true]);
    await sleep(30);
    expect(accepted.closes).toHaveLength(1);
  });

  it('定时问“还在吗”不打扰正常的客户端', async () => {
    const server = await serve({ pingIntervalMs: 20 });
    const ws = client(server.port);
    const next = inbox(ws);
    await happened(ws, 'open');
    const accepted = await server.next();
    await sleep(150);
    expect(accepted.conn.open).toBe(true);
    ws.send('还在');
    expect(await next()).toBe('还在');
    expect(accepted.closes).toEqual([]);
  });

  it('同一条消息发给很多人：encodeFrame 做一次，每条连接 sendFrame', async () => {
    expect(encodeFrame('hi')).toEqual(Buffer.from([0x81, 2, 0x68, 0x69]));
    expect(encodeFrame(new Uint8Array(126)).subarray(0, 4)).toEqual(Buffer.from([0x82, 126, 0, 126]));
    expect(encodeFrame(new Uint8Array(65536)).subarray(0, 10)).toEqual(Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 1, 0, 0]));
    expect(() => encodeFrame(42)).toThrow(TypeError);
    const server = await serve();
    const sockets = [client(server.port), client(server.port), client(server.port)];
    const boxes = sockets.map(inbox);
    await Promise.all(sockets.map((ws) => happened(ws, 'open')));
    await until(() => server.accepted.length === 3, '三条连接');
    const packed = encodeFrame('第 3 轮缩圈开始');
    for (const accepted of server.accepted) expect(accepted.conn.sendFrame(packed)).toBe(true);
    for (const next of boxes) expect(await next()).toBe('第 3 轮缩圈开始');
  });

  it('处理消息的函数抛了错：只关这一条（1011），服务照常接别人', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = await serve({}, (accepted, data) => {
      if (data === 'boom') throw new Error('写坏了');
      accepted.conn.send(data);
    });
    const bad = client(server.port);
    await happened(bad, 'open');
    const closing = happened<CloseEvent>(bad, 'close');
    bad.send('boom');
    expect((await closing).code).toBe(1011);
    expect(logged).toHaveBeenCalledTimes(1);
    const good = client(server.port);
    const next = inbox(good);
    await happened(good, 'open');
    good.send('还能用');
    expect(await next()).toBe('还能用');
  });

  it('处理函数是 async 的、晚一点才出错：一样只关这一条（1011），不会变成没人接的错把整个服务带崩', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // 没人接的 Promise 失败在 Node 里默认就是进程退出：这里一条都不许有。
    const stray: unknown[] = [];
    const note = (reason: unknown): void => { stray.push(reason); };
    process.on('unhandledRejection', note);
    cleanups.push(() => process.off('unhandledRejection', note));
    const server = await serve({}, async (accepted, data) => {
      await sleep(1);
      if (data === 'boom') throw new Error('写坏了');
      accepted.conn.send(data);
    });
    const bad = client(server.port);
    await happened(bad, 'open');
    const first = await server.next();
    const closing = happened<CloseEvent>(bad, 'close');
    bad.send('boom');
    expect((await closing).code).toBe(1011);
    expect(await first.closed).toEqual([1011, '服务端出错']);
    expect(logged).toHaveBeenCalledTimes(1);
    // 不出错的 async 处理函数照常用。
    const good = client(server.port);
    const next = inbox(good);
    await happened(good, 'open');
    const second = await server.next();
    good.send('还能用');
    expect(await next()).toBe('还能用');
    // 连接已经断了才冒出来的错、断线的处理函数里晚出的错：都只记一行。
    let late = false;
    second.conn.onMessage(async () => {
      late = true;
      await sleep(15);
      throw new Error('断了以后才出的错');
    });
    second.conn.onClose(async () => {
      await sleep(1);
      throw new Error('断线时出的错');
    });
    good.send('再来一条');
    await until(() => late, '服务端收到第二条');
    second.socket.destroy();
    await until(() => logged.mock.calls.length === 3, '两处晚出的错都记了下来');
    await sleep(20);
    expect(logged).toHaveBeenCalledTimes(3);
    expect(stray).toEqual([]);
  });
});

describe('WebSocket 服务端：握手', () => {
  it('回的摘要是对的，客户端提的压缩和子协议一概不答应', async () => {
    const server = await serve();
    const peer = await raw(server.port, { headers: { 'Sec-WebSocket-Extensions': 'permessage-deflate; client_max_window_bits', 'Sec-WebSocket-Protocol': 'chat, superchat' } });
    expect(peer.status).toBe(101);
    // 协议文档里的例子：这把钥匙对应的就是这个摘要。
    expect(peer.head).toMatch(/\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\r\n/);
    expect(peer.head.toLowerCase()).not.toContain('sec-websocket-extensions');
    expect(peer.head.toLowerCase()).not.toContain('sec-websocket-protocol');
    peer.socket.write(frame(OP.text, '通了'));
    expect((await peer.next())?.payload.toString()).toBe('通了');
  });

  it('握手和帧都一个字节一个字节地到，照样通', async () => {
    const server = await serve();
    const peer = await raw(server.port, { drip: true });
    expect(peer.status).toBe(101);
    const accepted = await server.next();
    let arrived = accepted.socket.bytesRead;
    for (const byte of frame(OP.text, '一个字节一个字节地来'.repeat(6))) {
      peer.socket.write(Buffer.from([byte]));
      arrived += 1;
      await until(() => accepted.socket.bytesRead >= arrived, '服务端收到这个字节');
    }
    const echo = await peer.next();
    expect([echo?.opcode, echo?.payload.toString()]).toEqual([OP.text, '一个字节一个字节地来'.repeat(6)]);
    expect(accepted.messages).toHaveLength(1);
  });

  it('不合规矩的握手：回对应的状态码，然后断开，不产生连接', async () => {
    const server = await serve({ path: '/ws' });
    const cases: Array<[number, RawOptions]> = [
      [426, { path: '/ws', headers: { 'Sec-WebSocket-Version': '8' } }],
      [426, { path: '/ws', headers: { 'Sec-WebSocket-Version': null } }],
      [400, { path: '/ws', headers: { 'Sec-WebSocket-Key': null } }],
      [400, { path: '/ws', headers: { 'Sec-WebSocket-Key': 'c2hvcnQ=' } }],
      [400, { path: '/ws', headers: { Upgrade: 'h2c' } }],
      [404, { path: '/other' }],
      [404, { path: '/ws/' }],
      [403, { path: '/ws', headers: { Origin: 'http://evil.example' } }],
      [403, { path: '/ws', headers: { Origin: `http://127.0.0.1:${server.port + 1}` } }],
      [403, { path: '/ws', headers: { Origin: 'null' } }],
    ];
    for (const [status, options] of cases) {
      const peer = await raw(server.port, options);
      expect(peer.status, JSON.stringify(options)).toBe(status);
      expect(peer.head).toContain('Connection: close');
      if (status === 426) expect(peer.head).toContain('Sec-WebSocket-Version: 13');
      expect((await peer.rest()).length).toBeGreaterThan(0);
      await peer.closed;
    }
    expect(server.accepted).toHaveLength(0);
    // 同一个主机上的网页、带查询串的路径都接。
    const same = await raw(server.port, { path: '/ws?room=1', headers: { Origin: `http://127.0.0.1:${server.port}` } });
    expect(same.status).toBe(101);
  });

  it('请求行里写完整网址的（经代理来的会这样写）：照里面的路径认，不会因为前面多了“协议://主机”就当成路径不对', async () => {
    const server = await serve({ path: '/ws' });
    const host = `127.0.0.1:${server.port}`;
    for (const target of [`http://${host}/ws`, `ws://${host}/ws`, `HTTP://${host}/ws?room=1`]) {
      const peer = await raw(server.port, { path: target });
      expect(peer.status, target).toBe(101);
      peer.socket.write(frame(OP.text, '通了'));
      expect((await peer.next())?.payload.toString()).toBe('通了');
    }
    expect(server.accepted).toHaveLength(3);
    // 路径真的不对的照样 404：别的路径、多一截、只有主机没有路径、根本不是网址。
    for (const target of [`http://${host}/other`, `http://${host}/ws/`, `http://${host}/ws/../ws`, `http://${host}`, `http://${host}?room=1`, '*']) {
      const peer = await raw(server.port, { path: target });
      expect(peer.status, target).toBe(404);
      await peer.closed;
    }
    expect(server.accepted).toHaveLength(3);
    // 没设 path 的服务哪种写法都接，只有主机的算根路径。
    const any = await serve();
    for (const target of [`http://127.0.0.1:${any.port}`, `http://127.0.0.1:${any.port}/anything`, '*']) expect((await raw(any.port, { path: target })).status, target).toBe(101);
    const root = await serve({ path: '/' });
    for (const target of [`http://127.0.0.1:${root.port}`, `http://127.0.0.1:${root.port}?room=1`, '/']) expect((await raw(root.port, { path: target })).status, target).toBe(101);
  });

  it('让谁连可以自己定；自己定的函数抛了错也只是拒掉这一个', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: Array<string | undefined> = [];
    const server = await serve({
      allowOrigin: (origin: string | undefined) => {
        seen.push(origin);
        if (origin === 'http://bug.example') throw new Error('写坏了');
        return origin === 'http://friend.example';
      },
    });
    expect((await raw(server.port, { headers: { Origin: 'http://friend.example' } })).status).toBe(101);
    expect((await raw(server.port)).status).toBe(403);
    expect((await raw(server.port, { headers: { Origin: 'http://bug.example' } })).status).toBe(500);
    expect(seen).toEqual(['http://friend.example', undefined, 'http://bug.example']);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('rejectUpgrade：服务自己不想接的时候，回一句话就断开', async () => {
    const server = createServer();
    server.on('upgrade', (_req, socket) => rejectUpgrade(socket, 503, '房间满了。', { 'Retry-After': '5' }));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const peer = await raw((server.address() as AddressInfo).port);
    expect(peer.status).toBe(503);
    expect(peer.head).toContain('Retry-After: 5');
    expect(await peer.rest()).toBe('房间满了。');
    await peer.closed;
  });
});

describe('WebSocket 服务端：乱来的客户端', () => {
  it('一帧从任何一个位置断成两块到，都拼得回来', async () => {
    const server = await serve();
    const peer = await raw(server.port);
    const accepted = await server.next();
    const text = '断在哪里都一样·'.repeat(6);
    const bytes = frame(OP.text, text);
    // 126 字节以上才会用到 16 位的长度写法：帧头里每个字段都会被断开一次。
    expect(bytes[1]! & 0x7f).toBe(126);
    let arrived = accepted.socket.bytesRead;
    for (let cut = 1; cut < bytes.length; cut++) {
      peer.socket.write(bytes.subarray(0, cut));
      arrived += cut;
      await until(() => accepted.socket.bytesRead >= arrived, `前 ${cut} 个字节先到`);
      peer.socket.write(bytes.subarray(cut));
      arrived += bytes.length - cut;
      const echo = await peer.next();
      if (echo?.payload.toString() !== text) throw new Error(`断在第 ${cut} 个字节时回来的不对`);
    }
    expect(accepted.messages).toHaveLength(bytes.length - 1);
    expect(accepted.closes).toEqual([]);
  });

  it('一块里有两帧、还有跟着握手一起到的帧：一条不漏，先后不乱', async () => {
    const server = await serve();
    const early = Buffer.concat([frame(OP.text, '甲'), frame(OP.binary, new Uint8Array([7, 8]))]);
    const peer = await raw(server.port, { extra: early });
    const accepted = await server.next();
    // 那两帧确实是随握手一起交给 acceptWebSocket 的。
    expect(server.headLengths).toEqual([early.length]);
    peer.socket.write(Buffer.concat([frame(OP.text, '丙'), frame(OP.text, '丁')]));
    const echoes: string[] = [];
    for (let i = 0; i < 4; i++) echoes.push((await peer.next())?.payload.toString('hex') ?? '');
    expect(echoes).toEqual([Buffer.from('甲').toString('hex'), '0708', Buffer.from('丙').toString('hex'), Buffer.from('丁').toString('hex')]);
    expect(accepted.binary).toEqual([false, true, false, false]);
  });

  it('没加掩码的帧 → 1002', async () => {
    const accepted = await expectClosedWith(1002, frame(OP.text, 'hi', { masked: false }));
    expect(accepted.messages).toEqual([]);
  });

  it('用了扩展位（RSV）→ 1002', async () => {
    for (const rsv of [0x40, 0x20, 0x10]) expect((await expectClosedWith(1002, frame(OP.text, 'hi', { rsv }))).messages).toEqual([]);
  });

  it('别的不守协议的写法 → 1002', async () => {
    const cases: Array<[string, Buffer]> = [
      ['不认识的数据帧', frame(3, 'x')],
      ['不认识的控制帧', frame(11, 'x')],
      ['没头没脑的续帧', frame(OP.continue, 'x')],
      ['上一条还没发完又起新的', Buffer.concat([frame(OP.text, 'a', { fin: false }), frame(OP.text, 'b')])],
      ['控制帧超过 125 字节', frameHeader(OP.ping, 126, 16)],
      ['关闭帧只有半个原因码', frame(OP.close, new Uint8Array([3]))],
      ['关闭帧用了不能发的原因码', frame(OP.close, new Uint8Array([0x03, 0xed]))],
      ['64 位长度的最高位是 1', frameHeader(OP.binary, 1n << 63n, 64)],
    ];
    for (const [name, bytes] of cases) {
      const accepted = await expectClosedWith(1002, bytes);
      expect(accepted.messages, name).toEqual([]);
    }
  });

  it('声称的长度超过上限 → 1009，头一到就拒，不为它留内存（16 位和 64 位两种写法）', async () => {
    // 16 位写法：上限 1000，声称 2000，只发帧头。
    await expectClosedWith(1009, frameHeader(OP.binary, 2000, 16), { maxPayload: 1000 });
    // 64 位写法：默认上限 1 MiB，声称 1 GiB，只发帧头。
    const before = process.memoryUsage();
    const started = Date.now();
    await expectClosedWith(1009, frameHeader(OP.binary, 1024 ** 3, 64));
    const after = process.memoryUsage();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(after.arrayBuffers - before.arrayBuffers).toBeLessThan(16 * 1024 * 1024);
    expect(after.rss - before.rss).toBeLessThan(256 * 1024 * 1024);
    // 比 JS 能精确表示的整数还大的长度：就算有人把上限设成“不限”，也不收。
    await expectClosedWith(1009, frameHeader(OP.binary, (1n << 53n) + 5n, 64), { maxPayload: Number.POSITIVE_INFINITY });
    // 分片加起来超了也算：600 + 600 > 1000。
    await expectClosedWith(1009, Buffer.concat([frame(OP.binary, new Uint8Array(600), { fin: false }), frameHeader(OP.continue, 600, 16)]), { maxPayload: 1000 });
  });

  it('正好等于上限的消息照收', async () => {
    const server = await serve({ maxPayload: 1000 });
    const peer = await raw(server.port);
    peer.socket.write(Buffer.concat([frame(OP.binary, new Uint8Array(400).fill(1), { fin: false }), frame(OP.continue, new Uint8Array(600).fill(2))]));
    const echo = await peer.next();
    expect(echo?.payload.length).toBe(1000);
    expect([echo?.payload[399], echo?.payload[400]]).toEqual([1, 2]);
  });

  it('文字消息不是合法的 UTF-8 → 1007', async () => {
    const accepted = await expectClosedWith(1007, frame(OP.text, new Uint8Array([0x61, 0xc3, 0x28])));
    expect(accepted.messages).toEqual([]);
    // 半个字也不行。
    await expectClosedWith(1007, frame(OP.text, Buffer.from('好').subarray(0, 2)));
  });

  it('分片的文字中间夹一个 ping：ping 当场回（内容原样），文字照样拼完整，一个字断在两片之间也没事', async () => {
    const server = await serve();
    const peer = await raw(server.port);
    const accepted = await server.next();
    const bytes = Buffer.from('烬冠之争', 'utf8');
    peer.socket.write(Buffer.concat([
      frame(OP.text, bytes.subarray(0, 4), { fin: false }),
      frame(OP.ping, '到哪了'),
      frame(OP.continue, bytes.subarray(4, 5), { fin: false }),
      frame(OP.pong, '没人问的回答也不碍事'),
      frame(OP.continue, bytes.subarray(5)),
    ]));
    const pong = await peer.next();
    expect([pong?.opcode, pong?.payload.toString()]).toEqual([OP.pong, '到哪了']);
    const echo = await peer.next();
    expect([echo?.opcode, echo?.fin, echo?.payload.toString()]).toEqual([OP.text, true, '烬冠之争']);
    expect(accepted.messages).toEqual(['烬冠之争']);
    // 分片的二进制拼好以后，交上来的同样是正好那么大的一块内存。
    peer.socket.write(Buffer.concat([frame(OP.binary, new Uint8Array([1, 2, 3]), { fin: false }), frame(OP.continue, new Uint8Array([4, 5]))]));
    expect((await peer.next())?.payload.toString('hex')).toBe('0102030405');
    const joined = accepted.messages[1] as Uint8Array;
    expect([joined.byteOffset, joined.buffer.byteLength, joined[4]]).toEqual([0, 5, 5]);
  });

  it('控制帧分片 → 1002', async () => {
    await expectClosedWith(1002, frame(OP.ping, 'x', { fin: false }));
  });

  it('关闭的握手：客户端发关闭帧，服务端照原因码回一帧再断；没带原因码的记 1005', async () => {
    const server = await serve();
    const peer = await raw(server.port);
    const accepted = await server.next();
    peer.socket.write(frame(OP.close, Buffer.concat([Buffer.from([0x03, 0xe9]), Buffer.from('下班了')])));
    const reply = await peer.next();
    expect([reply?.opcode, reply?.payload.toString('hex')]).toEqual([OP.close, '03e9']);
    await peer.closed;
    expect(await accepted.closed).toEqual([1001, '下班了']);
    const bare = await raw(server.port);
    const second = await server.next();
    bare.socket.write(frame(OP.close));
    expect((await bare.next())?.payload.length).toBe(0);
    await bare.closed;
    expect(await second.closed).toEqual([1005, '']);
    expect([accepted.closes.length, second.closes.length]).toEqual([1, 1]);
  });

  it('帧发到一半线断了（强行重置或直接挂断）：onClose(1006) 只叫一次，服务不受影响', async () => {
    const server = await serve();
    for (const hangUp of [(socket: Socket) => socket.resetAndDestroy(), (socket: Socket) => socket.destroy(), (socket: Socket) => socket.end()]) {
      const peer = await raw(server.port);
      const accepted = await server.next();
      const bytes = frame(OP.text, '话说到一半'.repeat(20));
      const before = accepted.socket.bytesRead;
      peer.socket.write(bytes.subarray(0, 40));
      await until(() => accepted.socket.bytesRead >= before + 40, '服务端收到半帧');
      hangUp(peer.socket);
      expect(await accepted.closed).toEqual([1006, '']);
      await sleep(20);
      expect(accepted.closes).toHaveLength(1);
      expect(accepted.messages).toEqual([]);
      expect(accepted.conn.send('没人听了')).toBe(false);
    }
    // 服务还活着。
    const peer = await raw(server.port);
    peer.socket.write(frame(OP.text, '还在'));
    expect((await peer.next())?.payload.toString()).toBe('还在');
  });

  it('客户端一直不收：发到压着的超过上限就丢掉它，send 开始返回 false，内存不会跟着涨', async () => {
    const server = await serve();
    const peer = await raw(server.port);
    const accepted = await server.next();
    peer.socket.pause();
    const chunk = new Uint8Array(64 * 1024).fill(0x5a);
    const started = Date.now();
    const results: boolean[] = [];
    let peak = 0;
    // 8 MiB，一口气发：对方一个字节都不收。
    for (let i = 0; i < 128; i++) {
      results.push(accepted.conn.send(chunk));
      peak = Math.max(peak, accepted.conn.bufferedBytes);
    }
    const firstRefused = results.indexOf(false);
    expect(firstRefused).toBeGreaterThan(0);
    expect(results.slice(firstRefused).every((sent) => !sent)).toBe(true);
    // 压着的最多是上限再加一条消息。
    expect(peak).toBeLessThanOrEqual(DEFAULT_MAX_BUFFERED + chunk.length + 16);
    expect(accepted.conn.open).toBe(false);
    expect(accepted.conn.bufferedBytes).toBe(0);
    expect((await accepted.closed)[0]).toBe(1013);
    expect(Date.now() - started).toBeLessThan(1000);
    await sleep(20);
    expect(accepted.closes).toHaveLength(1);
  });

  it('定时问“还在吗”：一直不答的客户端被断线（1006）', async () => {
    const server = await serve({ pingIntervalMs: 25 });
    const peer = await raw(server.port);
    const accepted = await server.next();
    const ping = await peer.next();
    expect([ping?.opcode, ping?.payload.length]).toEqual([OP.ping, 0]);
    expect(await accepted.closed).toEqual([1006, '']);
    await peer.closed;
    expect(accepted.closes).toHaveLength(1);
  });

  it('服务自己忙过头、来不及读对方早就发来的回答：不冤枉它', async () => {
    const server = await serve({ pingIntervalMs: 30 });
    const peer = await raw(server.port);
    const accepted = await server.next();
    expect((await peer.next())?.opcode).toBe(OP.ping);
    // 回答已经发出去了，服务却原地忙了两个间隔还多：下一次定时器先于读网络到来。
    peer.socket.write(frame(OP.pong));
    const busyUntil = Date.now() + 80;
    while (Date.now() < busyUntil) { /* 占着不放 */ }
    await sleep(20);
    expect(accepted.conn.open).toBe(true);
    expect(accepted.closes).toEqual([]);
  });

  it('服务端说了要关、对方装没听见：到时间硬断，记的还是服务端给的原因', async () => {
    const server = await serve({ closeTimeoutMs: 40 });
    const peer = await raw(server.port);
    const accepted = await server.next();
    accepted.conn.close(4002, '踢出房间');
    // 话一出口就不能再发了，不用等线真的断开。
    expect([accepted.conn.open, accepted.conn.send('补一句')]).toEqual([false, false]);
    const told = await peer.next();
    expect([closeCode(told), told?.payload.subarray(2).toString()]).toEqual([4002, '踢出房间']);
    // 说了要关以后到的消息不再往上交。
    peer.socket.write(frame(OP.text, '我不走'));
    expect(await accepted.closed).toEqual([4002, '踢出房间']);
    await peer.closed;
    expect(accepted.messages).toEqual([]);
    // 原因码写错了不会崩，按“服务端出错”关。
    const other = await raw(server.port);
    const second = await server.next();
    second.conn.close(1006, '不能发的码');
    expect(closeCode(await other.next())).toBe(1011);
  });

  it('一块里连着好几个 ping：只答最后一个，而且排在后面那条消息的回话之前', async () => {
    const server = await serve();
    const peer = await raw(server.port);
    await server.next();
    const pings = Array.from({ length: 10 }, (_, i) => frame(OP.ping, `第${i}个`));
    peer.socket.write(Buffer.concat([...pings, frame(OP.text, '说完了')]));
    const got: Frame[] = [];
    for (;;) {
      const next = await peer.next();
      if (next === null) throw new Error('线断了');
      got.push(next);
      if (next.opcode === OP.text) break;
    }
    expect(got.map((f) => [f.opcode, f.payload.toString()])).toEqual([[OP.pong, '第9个'], [OP.text, '说完了']]);
  });

  it('一秒里的 ping 超过上限 → 1008；这之前没有一个一个地答（一个脚本猛发 ping 卡不住服务）', async () => {
    const server = await serve();
    const peer = await raw(server.port);
    const accepted = await server.next();
    // 约 30 KB、5000 个 ping：改之前是答 5000 个 pong、各写一次网络。
    peer.socket.write(Buffer.concat(Array.from({ length: 5000 }, () => frame(OP.ping))));
    const got: Frame[] = [];
    for (let next = await peer.next(); next !== null; next = await peer.next()) got.push(next);
    expect(closeCode(got.at(-1) ?? null)).toBe(1008);
    expect(got.filter((f) => f.opcode === OP.pong).length).toBeLessThanOrEqual(2);
    expect((await accepted.closed)[0]).toBe(1008);
    expect(accepted.closes).toHaveLength(1);
  });

  it('不用回话的 pong 发得太多也一样 → 1008；上限以内的不碍事', async () => {
    await expectClosedWith(1008, Buffer.concat(Array.from({ length: 300 }, () => frame(OP.pong))));
    const server = await serve({ maxPingsPerSecond: 3, maxControlPerSecond: 8 });
    const peer = await raw(server.port);
    const accepted = await server.next();
    peer.socket.write(Buffer.concat([frame(OP.pong), frame(OP.pong), frame(OP.ping, 'a'), frame(OP.pong), frame(OP.text, '还在')]));
    expect((await peer.next())?.payload.toString()).toBe('a');
    expect((await peer.next())?.payload.toString()).toBe('还在');
    expect(accepted.conn.open).toBe(true);
    // 自己定的上限：第 4 个 ping 就关。
    peer.socket.write(Buffer.concat([frame(OP.ping), frame(OP.ping), frame(OP.ping)]));
    expect((await accepted.closed)[0]).toBe(1008);
  });

  it('给了“一秒最多多少字节”：超了 → 1008，那一块里的东西一条都不往上交；过了这一秒重新算', async () => {
    const server = await serve({ maxBytesPerSecond: 2000 });
    const peer = await raw(server.port);
    const accepted = await server.next();
    peer.socket.write(frame(OP.text, 'x'.repeat(900)));
    expect((await peer.next())?.payload.length).toBe(900);
    await sleep(1050);
    peer.socket.write(frame(OP.text, 'y'.repeat(1500)));
    expect((await peer.next())?.payload.length).toBe(1500);
    peer.socket.write(frame(OP.text, 'z'.repeat(900)));
    expect((await accepted.closed)[0]).toBe(1008);
    expect(accepted.messages).toHaveLength(2);
  });
});

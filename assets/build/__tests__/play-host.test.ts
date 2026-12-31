// 局域网对战接进试玩服务（tools/play-host.mjs、play-publish.mjs 的 host 目录、tools/replay-check.mjs）：
// 真的起一个服务、用 Node 自带的 WebSocket 客户端照真协议说话；发布到临时目录，从不碰项目自己的 .play 和固定端口。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClassId, FighterInput, MatchState } from '../../sim/types.ts';
import { NET_PROTOCOL, type ServerBegin, type ServerMessage, type ServerRefuse, type ServerRoom, type ServerTick, type ServerWelcome } from '../../net/net-protocol.ts';
import { applyTick, createReplica } from '../../net/net-replica.ts';
// @ts-expect-error 工具脚本是纯 .mjs，没有类型声明
import { createPlayServer, loadVersus } from '../../../tools/play-server.mjs';
// @ts-expect-error 同上
import { HOST_PARTS, PLAY_SCRIPTS, hostImportProblems, importSpecifiers, publish } from '../../../tools/play-publish.mjs';
// @ts-expect-error 同上
import { findRules } from '../../../tools/replay-check.mjs';

// ───────────────────────── 工具 ─────────────────────────

interface RoomSnapshot { phase: string; players: unknown[]; connections: number; matchId: number | null; matchTick: number | null }
interface HostHandle {
  ready(): boolean;
  snapshot(): { dir: string | null; release: string | null; peers: number; ticking: boolean; watching: boolean; room: RoomSnapshot | null };
  close(): void;
}
interface Versus {
  attachHost(server: Server, options: { root: string; logger?: unknown; perAddress?: number; test?: { tunables?: Record<string, number>; countLoopback?: boolean } }): HostHandle;
  versusReady(root: string): boolean;
  ownOrigin(origin: string | undefined, req: { headers: { host?: string } }, names?: Set<string>): boolean;
  addressKey(address: unknown): string;
  isLoopback(address: string): boolean;
  PENDING_PER_ADDRESS: number;
  pruneReplays(dir: string, keep?: number, keepName?: string): string[];
  buildStamp(html: string): string;
}
interface WsLike {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void;
}
const WebSocketClient = (globalThis as unknown as { WebSocket: new (url: string) => WsLike }).WebSocket;

const ASSETS = resolve('assets');
const TOOLS = resolve('tools');
const STAMP_ONE = 'aaaaaaaaaaaa';
const STAMP_TWO = 'bbbbbbbbbbbb';

/** 一个临时的服务目录和它旁边的假成品。 */
let base = '';
let root = '';
let dist = '';
/**
 * “整条线”和“录像”那两组测试共用的一个服务目录，里面先发布好一版 one：在测试进程里装载一版规则要半秒，不值得每条测试重来。
 * 每条测试用完把 current.json 指回 one，录像只看自己这一条新写的。
 */
let sharedBase = '';
let sharedOne = '';
let versus: Versus;
const cleanups: Array<() => void> = [];
const logged: string[] = [];
const complaints: string[] = [];
const logger = { log: (text: string) => { logged.push(text); }, error: (text: string) => { complaints.push(text); } };

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
/**
 * 等到 check 给出东西为止（每一轮事件循环看一次）；超时就报错，说明等的是什么。
 * 时限给得宽：全量并行跑的时候机器很忙，第一次装载规则就可能要好几秒。平时都是几毫秒就等到了，不影响测试跑多久。
 */
async function until<T>(what: string, check: () => T | undefined | null | false, ms = 10_000): Promise<T> {
  const deadline = performance.now() + ms;
  for (;;) {
    const hit = check();
    if (hit !== undefined && hit !== null && hit !== false) return hit;
    if (performance.now() > deadline) throw new Error(`没等到：${what}`);
    await sleep(2);
  }
}

function build(mark: string, stamp: string): void {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(join(dist, 'assets'), { recursive: true });
  // 版本号的写法和引擎宿主页脚打的那一行一样（assets/ui/net-join.ts 读的就是它）。
  writeFileSync(join(dist, 'index.html'), `<!doctype html>${mark}<div id="forgeax-status">Game ${stamp} | Engine 0.7.0</div>`);
  writeFileSync(join(dist, 'assets', `app-${mark}.js`), `// ${mark}`);
}
const at = (second: number): Date => new Date(2026, 11, 31, 9, 0, second);
/** 发布一版。assets = 规则源码从哪拷（不给就是项目里真的那一份）。 */
function release(mark: string, stamp: string, second: number, assets?: string): string {
  build(mark, stamp);
  // 留的份数给足：共用的那个目录里，后面的测试再发布几版也不能把开头那一版清掉。
  return (publish({ dist, root, label: mark, now: at(second), keep: 20, ...(assets === undefined ? {} : { assets }) }) as { name: string }).name;
}

interface Served { server: Server; port: number; host: HostHandle; url: string }
/**
 * 起一个带对战的服务（127.0.0.1，端口让系统挑）。tunables 只在测试里给：房间的可调数。
 * countLoopback = 本机回环也按地址限名额（平时不限；测试只能从回环连，要测“同一个地址”就得打开它）。
 */
async function serve(tunables?: Record<string, number>, countLoopback = false): Promise<Served> {
  const server = createPlayServer(root, versus, { logger, test: { tunables, countLoopback } }) as Server;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  let open = true;
  cleanups.push(() => {
    if (!open) return;
    open = false;
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  // 同一个根目录再接一次，拿到的就是那一份对战的把手。
  return { server, port, host: versus.attachHost(server, { root }), url: `http://127.0.0.1:${port}` };
}
function closeServer(served: Served): Promise<void> {
  return new Promise((done) => {
    served.server.closeAllConnections();
    served.server.close(() => done());
  });
}

interface TimedTick { tick: ServerTick; at: number }
/** 一个照真协议说话的客户端：收到的东西全记下来。 */
class Client {
  readonly texts: string[] = [];
  readonly messages: ServerMessage[] = [];
  readonly ticks: TimedTick[] = [];
  closed: { code: number; reason: string } | null = null;
  private readonly socket: WsLike;
  private seq = 0;

  constructor(port: number, path = '/__vs') {
    this.socket = new WebSocketClient(`ws://127.0.0.1:${port}${path}`);
    this.socket.addEventListener('message', (event) => {
      const text = String(event.data);
      this.texts.push(text);
      const message = JSON.parse(text) as ServerMessage;
      if (message.t === 'tick') this.ticks.push({ tick: message, at: performance.now() });
      else this.messages.push(message);
    });
    this.socket.addEventListener('close', (event) => { this.closed = { code: event.code ?? 0, reason: event.reason ?? '' }; });
    this.socket.addEventListener('error', () => { /* 连不上、被拒都会跟着来一个 close */ });
    cleanups.push(() => this.close());
  }

  opened(): Promise<unknown> {
    return until('连接打开', () => this.socket.readyState === 1 || this.closed !== null);
  }
  send(message: unknown): void {
    this.socket.send(typeof message === 'string' ? message : JSON.stringify(message));
  }
  sendBytes(bytes: Uint8Array): void {
    this.socket.send(bytes);
  }
  async hello(name: string, build: string): Promise<void> {
    await this.opened();
    this.send({ t: 'hello', protocol: NET_PROTOCOL, build, name, aspect: 16 / 9 });
  }
  input(moveX: number, moveZ: number): number {
    const input: FighterInput = { moveX, moveZ, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
    this.send({ t: 'in', seq: ++this.seq, input, lootUid: 0 });
    return this.seq;
  }
  close(): void {
    if (this.socket.readyState < 2) this.socket.close();
  }
  first<K extends ServerMessage['t']>(t: K): Promise<Extract<ServerMessage, { t: K }>> {
    return until(`${t} 消息`, () => this.messages.find((m): m is Extract<ServerMessage, { t: K }> => m.t === t));
  }
  room(check: (room: ServerRoom) => boolean, what: string): Promise<ServerRoom> {
    return until(what, () => {
      for (let i = this.messages.length - 1; i >= 0; i--) {
        const m = this.messages[i]!;
        if (m.t === 'room' && check(m)) return m;
      }
      return null;
    });
  }
  gone(): Promise<{ code: number; reason: string }> {
    return until('连接关掉', () => this.closed);
  }
  lastTick(): number {
    return this.ticks.length === 0 ? -1 : this.ticks[this.ticks.length - 1]!.tick.tick;
  }
}

/** 两个人进房间、选好职业、房主开战，等两边都收到底稿。 */
async function startMatch(port: number, stamp: string): Promise<{ a: Client; b: Client; beginA: ServerBegin; beginB: ServerBegin; welcomeA: ServerWelcome; welcomeB: ServerWelcome }> {
  const a = new Client(port);
  await a.hello('甲', stamp);
  const welcomeA = await a.first('welcome');
  const b = new Client(port);
  await b.hello('乙', stamp);
  const welcomeB = await b.first('welcome');
  const pickA: ClassId = 'cleaver';
  const pickB: ClassId = 'mist';
  a.send({ t: 'pick', classId: pickA });
  b.send({ t: 'pick', classId: pickB });
  await a.room((room) => room.players.length === 2 && room.players.every((p) => p.ready), '两个人都准备好了');
  a.send({ t: 'start' });
  const beginA = await a.first('begin');
  const beginB = await b.first('begin');
  return { a, b, beginA, beginB, welcomeA, welcomeB };
}

/** 发一个原始的升级请求，返回状态码和后面那句话（握手成了是 101，那时不等它关）。 */
function rawUpgrade(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const lines = [`GET ${path} HTTP/1.1`, 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='];
    for (const [name, value] of Object.entries({ Host: `127.0.0.1:${port}`, ...headers })) lines.push(`${name}: ${value}`);
    const socket = connect(port, '127.0.0.1', () => socket.write(`${lines.join('\r\n')}\r\n\r\n`));
    let text = '';
    const finish = (): void => {
      socket.destroy();
      done({ status: Number(text.split(' ')[1]), body: text.split('\r\n\r\n').slice(1).join('\r\n\r\n') });
    };
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8');
      if (text.startsWith('HTTP/1.1 101')) finish();
    });
    socket.on('end', finish);
    socket.on('error', fail);
  });
}

function replayFiles(): string[] {
  const dir = join(root, 'replays');
  return existsSync(dir) ? readdirSync(dir).filter((name) => /^\d{8}-\d{6}-\d+\.ndjson$/.test(name)).sort() : [];
}
/** 这条测试开始以后新写的录像。 */
function newReplays(before: readonly string[]): string[] {
  return replayFiles().filter((name) => !before.includes(name));
}
function useSite(dir: string): void {
  base = dir;
  root = join(dir, '.play');
  dist = join(dir, 'dist');
}
function pointTo(name: string): void {
  writeFileSync(join(root, 'current.json'), `${JSON.stringify({ release: name })}\n`);
}
const removeDir = (dir: string): void => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
function replayCheck(file: string, ...more: string[]): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [join(TOOLS, 'replay-check.mjs'), file, '--root', root, ...more], { encoding: 'utf8', timeout: 30_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

beforeAll(async () => {
  const loaded = (await loadVersus(logger)) as Versus | null;
  if (loaded === null) throw new Error(`对战脚本装载不了：${complaints.join(' ')}`);
  versus = loaded;
  sharedBase = mkdtempSync(join(tmpdir(), 'play-host-'));
  useSite(sharedBase);
  sharedOne = release('one', STAMP_ONE, 1);
});
afterAll(() => removeDir(sharedBase));
beforeEach(() => {
  logged.length = 0;
  complaints.length = 0;
});
afterEach(() => {
  // 先关客户端和服务（服务一关，录像文件也就放开了）。
  for (const clean of cleanups.splice(0).reverse()) clean();
});
/** 这一组每条测试各用一个全新的临时目录。 */
function freshSiteEachTest(): void {
  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'play-host-'));
    useSite(dir);
    cleanups.push(() => removeDir(dir));
  });
}
/** 这一组共用开头发布好的那个目录；每条测试用完把“现在发的版本”指回 one。 */
function sharedSite(): void {
  beforeEach(() => {
    useSite(sharedBase);
    cleanups.push(() => pointTo(sharedOne));
  });
}

// ───────────────────────── 发布 ─────────────────────────

describe('发布时带上对战要用的规则源码和四个脚本', () => {
  freshSiteEachTest();

  it('host 目录齐全：三个目录里不是测试的 .ts 一个不少、一个不多，每一处引入都落在拷过去的文件上；四个脚本和仓库里的一字不差', () => {
    const name = release('one', STAMP_ONE, 1);
    const host = join(root, 'releases', name, 'host');
    expect(readdirSync(host).sort()).toEqual(['net', 'package.json', 'shared', 'sim']);
    expect(JSON.parse(readFileSync(join(host, 'package.json'), 'utf8'))).toEqual({ type: 'module' });
    let total = 0;
    for (const part of HOST_PARTS as string[]) {
      const expected = readdirSync(join(ASSETS, part), { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
        .map((entry) => entry.name).sort();
      expect(readdirSync(join(host, part)).sort(), part).toEqual(expected);
      for (const file of expected) expect(readFileSync(join(host, part, file)).equals(readFileSync(join(ASSETS, part, file))), `${part}/${file}`).toBe(true);
      total += expected.length;
    }
    expect(total).toBeGreaterThan(30);
    for (const need of ['net/net-room.ts', 'net/net-log.ts', 'net/net-protocol.ts', 'sim/match.ts']) expect(existsSync(join(host, need)), need).toBe(true);
    expect(hostImportProblems(host)).toEqual([]);
    for (const [from, to] of PLAY_SCRIPTS as [string, string][]) expect(readFileSync(join(root, to)).equals(readFileSync(join(TOOLS, from))), to).toBe(true);
    expect(readdirSync(root).filter((file) => file.endsWith('.next'))).toEqual([]);
  });

  it('规则源码里有服务器装载不了的引入：不发布，现在这一版不动，也不留半成品', () => {
    const first = release('one', STAMP_ONE, 1);
    const fake = join(base, 'fake-assets');
    for (const part of HOST_PARTS as string[]) mkdirSync(join(fake, part), { recursive: true });
    writeFileSync(join(fake, 'sim', 'good.ts'), "// import { x } from './nowhere.ts';\n/* export * from '@forgeax/engine'; */\nexport const good = 1;\n");
    writeFileSync(join(fake, 'net', 'bad.ts'), [
      "import { good } from '../sim/good.ts';",
      "import { Mesh } from '@forgeax/engine';",
      "import type { Hud } from '../ui/hud.ts';",
      "import { readFileSync } from 'node:fs';",
      "export { other } from './other';",
      "const late = await import('./missing.ts');",
      'export const bad = [good, Mesh, readFileSync, late];',
    ].join('\n'));
    expect(importSpecifiers(readFileSync(join(fake, 'sim', 'good.ts'), 'utf8'))).toEqual([]);
    expect(importSpecifiers(readFileSync(join(fake, 'net', 'bad.ts'), 'utf8'))).toEqual(['../sim/good.ts', '@forgeax/engine', '../ui/hud.ts', 'node:fs', './other', './missing.ts']);
    build('two', STAMP_TWO);
    let message = '';
    try {
      publish({ dist, root, label: 'two', now: at(2), assets: fake });
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).toContain('没有发布');
    for (const part of ['@forgeax/engine', '../ui/hud.ts', 'node:fs', './other', './missing.ts']) expect(message, part).toContain(part);
    expect(message).not.toContain('good.ts 引入');
    expect(JSON.parse(readFileSync(join(root, 'current.json'), 'utf8')).release).toBe(first);
    expect(readdirSync(join(root, 'releases'))).toEqual([first]);
    // 成品自己带着一个 host 目录也不发：那个名字留给规则源码。
    mkdirSync(join(dist, 'host'));
    expect(() => publish({ dist, root, label: 'two', now: at(3) })).toThrow('host');
  });

  it('光靠服务目录里的东西，另起一个 Node 就能开服务、进房间、开打、关干净：自己退出，标准错误里一个字都没有', { timeout: 30_000 }, () => {
    release('one', STAMP_ONE, 1);
    // 这段脚本只引入服务目录里的 server.mjs（它自己去找旁边的 host.mjs、ws.mjs 和 releases 里的规则）；不调 process.exit，
    // 所以只要还有没关的连接、没停的定时器、没放开的文件，它就退不出去，测试会超时。
    writeFileSync(join(root, 'self-check.mjs'), `
      import { createPlayServer, loadVersus } from './server.mjs';
      const versus = await loadVersus();
      if (versus === null) throw new Error('对战脚本没接上');
      const server = createPlayServer(process.cwd(), versus, { logger: { log() {}, error(text) { console.error(text); } } });
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      const port = server.address().port;
      const info = await (await fetch('http://127.0.0.1:' + port + '/__play')).json();
      const socket = new WebSocket('ws://127.0.0.1:' + port + '/__vs');
      let ticks = 0, started = false, begun = false;
      socket.addEventListener('open', () => socket.send(JSON.stringify({ t: 'hello', protocol: ${NET_PROTOCOL}, build: '${STAMP_ONE}', name: '自检', aspect: 1.6 })));
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        if (message.t === 'welcome') socket.send(JSON.stringify({ t: 'pick', classId: 'gale' }));
        if (message.t === 'room' && message.phase === 'lobby' && message.players[0].ready && !started) {
          started = true;
          socket.send(JSON.stringify({ t: 'start' }));
        }
        if (message.t === 'begin') begun = true;
        if (message.t === 'tick' && ++ticks === 5) {
          server.closeAllConnections();
          server.close();
        }
      });
      socket.addEventListener('close', (event) => process.stdout.write('OK vs=' + info.vs + ' begun=' + begun + ' ticks=' + ticks + ' closed=' + event.code));
    `);
    const run = spawnSync(process.execPath, ['self-check.mjs'], { cwd: root, encoding: 'utf8', timeout: 20_000 });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^OK vs=true begun=true ticks=\d+ closed=4006$/);
    // 关服务时这一局在录像里记成了中断，文件是完整的。
    const files = replayFiles();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{8}-\d{6}-\d+\.ndjson$/);
    const lines = readFileSync(join(root, 'replays', files[0]!), 'utf8').trim().split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({ k: 'head', release: STAMP_ONE, dir: '20261231-090001-one' });
    expect(JSON.parse(lines[lines.length - 1]!)).toMatchObject({ k: 'abort', why: '服务停了' });
  });
});

// ───────────────────────── 整条线 ─────────────────────────

describe('对战接在试玩服务上', { timeout: 40_000 }, () => {
  sharedSite();

  it('两个人进房间、选职业、开战：每秒约 60 步、一步不跳；自己的操作让自己的角色动起来；别人的口令到不了自己手里；关服务关得干净', async () => {
    const before = replayFiles();
    const served = await serve();
    // 状态页：进得去；房间里有没有一局在打、有几个人（开关脚本靠它提醒“这时不要重装”）。
    expect(await (await fetch(`${served.url}/__play`)).json()).toMatchObject({ vs: true, vsWhy: '', playing: false, players: 0 });
    const { a, b, beginA, beginB, welcomeA, welcomeB } = await startMatch(served.port, STAMP_ONE);
    expect(await (await fetch(`${served.url}/__play`)).json()).toMatchObject({ vs: true, vsWhy: '', playing: true, players: 2 });
    expect(welcomeA).toMatchObject({ protocol: NET_PROTOCOL, release: STAMP_ONE, host: true });
    expect(welcomeB.host).toBe(false);
    expect([beginA.seat, beginB.seat]).toEqual([0, 1]);
    expect(beginA.matchId).toBe(beginB.matchId);
    expect(served.host.snapshot()).toMatchObject({ dir: '20261231-090001-one', release: STAMP_ONE, peers: 2, ticking: true, watching: false });

    // 复制品：照底稿建，收到的每一步都打得上。
    const replica: MatchState = createReplica(beginA.base);
    let applied = 0;
    const catchUp = (): void => {
      for (; applied < a.ticks.length; applied++) expect(applyTick(replica, a.ticks[applied]!.tick), `第 ${applied} 条补丁`).toBeNull();
    };

    // 真的过一秒：数这一秒里到了几步。
    await until('开打后的头几步', () => a.ticks.length >= 3);
    const from = performance.now();
    await sleep(1000);
    const inWindow = a.ticks.filter((entry) => entry.at >= from && entry.at < from + 1000).length;
    expect(inWindow).toBeGreaterThanOrEqual(50);
    expect(inWindow).toBeLessThanOrEqual(70);
    catchUp();

    // 甲朝一个方向走 30 步（一步发一条）：他自己的复制品里，自己的位置变了。朝地图中间走；正好被挡住就换个方向再走 30 步。
    const me = (): { x: number; z: number } => replica.fighters[beginA.seat]!;
    const start = { x: me().x, z: me().z };
    const length = Math.hypot(start.x, start.z) || 1;
    let moved = 0;
    let lastSeq = 0;
    for (const [dx, dz] of [[-start.x / length, -start.z / length], [start.z / length, -start.x / length], [start.x / length, start.z / length]] as const) {
      for (let step = 0; step < 30; step++) {
        const seen = a.ticks.length;
        lastSeq = a.input(dx, dz);
        await until('下一步', () => a.ticks.length > seen);
      }
      await until('服务器用到了最后一条操作', () => a.ticks.length > 0 && a.ticks[a.ticks.length - 1]!.tick.ack >= lastSeq);
      catchUp();
      moved = Math.hypot(me().x - start.x, me().z - start.z);
      if (moved > 0.5) break;
    }
    expect(moved).toBeGreaterThan(0.5);

    // 每个人收到的步数都是连着的，从底稿的下一步起。
    for (const [client, begin] of [[a, beginA], [b, beginB]] as const) {
      const numbers = client.ticks.map((entry) => entry.tick.tick);
      expect(numbers.length).toBeGreaterThan(60);
      expect(numbers[0]).toBe(begin.tick + 1);
      for (let i = 1; i < numbers.length; i++) expect(numbers[i], `第 ${i} 条`).toBe(numbers[i - 1]! + 1);
    }

    // 口令只给本人；录像（里面有种子和密钥）不在能下载的地方。
    expect(welcomeA.token).toMatch(/^[0-9a-f]{48}$/);
    expect(welcomeB.token).not.toBe(welcomeA.token);
    expect(b.texts.some((text) => text.includes(welcomeA.token))).toBe(false);
    expect(a.texts.some((text) => text.includes(welcomeB.token))).toBe(false);
    const [file] = newReplays(before);
    expect(file).toBeDefined();
    const key = (JSON.parse(readFileSync(join(root, 'replays', file!), 'utf8').split('\n')[0]!) as { key: string }).key;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    for (const client of [a, b]) expect(client.texts.some((text) => text.includes(key))).toBe(false);
    for (const path of [`/replays/${file}`, `/../replays/${file}`, `/..%2freplays%2f${file}`]) expect((await fetch(served.url + path)).status, path).toBe(404);

    // 关服务：两条连接都被告知“服务停了”，定时器停了，录像收了尾。
    await closeServer(served);
    expect((await a.gone()).code).toBe(4006);
    expect((await b.gone()).code).toBe(4006);
    await until('连接都清掉了', () => served.host.snapshot().peers === 0);
    expect(served.host.snapshot()).toMatchObject({ peers: 0, ticking: false, watching: false, room: null });
    expect(served.host.ready()).toBe(false);
    expect(versus.versusReady(root)).toBe(false);
    expect(readFileSync(join(root, 'replays', file!), 'utf8').trim().split('\n').at(-1)).toContain('"k":"abort"');
    expect(complaints).toEqual([]);
  });

  it('别的路径 404；别的网站上的网页 403；乱发的客户端只是自己被关掉，房间照常', async () => {
    const served = await serve();
    expect((await rawUpgrade(served.port, '/')).status).toBe(404);
    expect((await rawUpgrade(served.port, '/__vs/extra')).status).toBe(404);
    expect((await rawUpgrade(served.port, '/__play')).status).toBe(404);
    expect((await rawUpgrade(served.port, '/__vs', { Origin: 'http://evil.example' })).status).toBe(403);
    expect((await rawUpgrade(served.port, '/__vs?x=1', { Origin: `http://127.0.0.1:${served.port}` })).status).toBe(101);
    // 别的网站把自己的域名改成指向这台电脑（DNS 重绑定）：网页的网址和它连的主机名一样了，但那不是这台电脑自己的名字，照样 403。
    expect((await rawUpgrade(served.port, '/__vs', { Host: `evil.example:${served.port}`, Origin: `http://evil.example:${served.port}` })).status).toBe(403);
    expect((await rawUpgrade(served.port, '/__vs', { Host: 'evil.example', Origin: 'http://evil.example' })).status).toBe(403);
    // 这台电脑自己的名字照常接；不是浏览器（没带 Origin）的不管它写的是什么主机。
    expect((await rawUpgrade(served.port, '/__vs', { Host: `localhost:${served.port}`, Origin: `http://localhost:${served.port}` })).status).toBe(101);
    expect((await rawUpgrade(served.port, '/__vs', { Host: `evil.example:${served.port}` })).status).toBe(101);
    const own = new Set(['localhost', 'my-pc', '192.168.1.20', 'fe80::1']);
    const asked = (origin: string, host: string): boolean => versus.ownOrigin(origin, { headers: { host } }, own);
    expect([
      asked('https://192.168.1.20:8843', '192.168.1.20:8843'), asked('https://MY-PC:8843', 'my-pc:8843'), asked('https://localhost:8843', 'localhost:8843'),
      asked('http://127.0.0.1:8800', '127.0.0.1:8800'), asked('http://[::1]:8800', '[::1]:8800'), asked('https://[fe80::1]:8843', '[fe80::1]:8843'),
    ]).toEqual([true, true, true, true, true, true]);
    // 主机名结尾带一个点（完整域名的写法，有的系统 / 习惯会这么写）和不带点是同一台电脑。
    expect([
      asked('https://my-pc.:8843', 'my-pc.:8843'), asked('https://MY-PC.:8843', 'my-pc.:8843'), asked('https://localhost.:8843', 'localhost.:8843'),
      asked('https://192.168.1.20:8843', '192.168.1.20.:8843'),
    ]).toEqual([true, true, true, true]);
    // 带点也救不了别人的名字；端口不一样、点了两个点的照样不认。
    expect([asked('https://evil.example.:8843', 'evil.example.:8843'), asked('https://my-pc.:8843', 'my-pc.:9999'), asked('https://my-pc..:8843', 'my-pc..:8843')]).toEqual([false, false, false]);
    expect([
      asked('https://192.168.1.21:8843', '192.168.1.21:8843'), asked('https://my-pc.evil.example:8843', 'my-pc.evil.example:8843'),
      asked('https://192.168.1.20:8843', '192.168.1.20:9999'), asked('null', '192.168.1.20:8843'), asked('', '192.168.1.20:8843'),
    ]).toEqual([false, false, false, false, false]);

    // 第一句不是报到：被拒（4001）。
    const rude = new Client(served.port);
    await rude.opened();
    rude.send('{"t":"start"}');
    expect(((await rude.first('refuse')) as ServerRefuse).reason).toBe('bad-hello');
    expect((await rude.gone()).code).toBe(4001);
    // 二进制消息：1003。超过协议上限（2048 字节）的消息：1009，连解析都不解析。
    const binary = new Client(served.port);
    await binary.opened();
    binary.sendBytes(new Uint8Array([1, 2, 3]));
    expect((await binary.gone()).code).toBe(1003);
    const huge = new Client(served.port);
    await huge.hello('大', STAMP_ONE);
    await huge.first('welcome');
    huge.send(JSON.stringify({ t: 'ping', at: 1, pad: 'x'.repeat(3000) }));
    expect((await huge.gone()).code).toBe(1009);
    // 版本号对不上：房间请他刷新。
    const stale = new Client(served.port);
    await stale.hello('旧', STAMP_TWO);
    expect(((await stale.first('refuse')) as ServerRefuse).reason).toBe('build');
    expect((await stale.gone()).code).toBe(4001);

    // 这些都过去以后，正常人照样进得来，房间里只有他一个；没在打的时候没有走表的定时器。
    const fine = new Client(served.port);
    await fine.hello('好', STAMP_ONE);
    await fine.first('welcome');
    expect((await fine.room((room) => room.players.length === 1, '房间里只有一个人')).players[0]!.name).toBe('好');
    fine.send({ t: 'ping', at: 7 });
    expect((await fine.first('pong')).at).toBe(7);
    await until('别的连接都清掉了', () => served.host.snapshot().peers === 1);
    expect(served.host.snapshot()).toMatchObject({ ticking: false, watching: true });
    fine.close();
    await until('人走光了', () => served.host.snapshot().peers === 0);
    expect(served.host.snapshot()).toMatchObject({ ticking: false, watching: false });
  });

  it('同一个进程里的两个监听是同一个房间；关掉其中一个，另一个上的人还在', async () => {
    const first = await serve();
    const second = await serve();
    expect(second.port).not.toBe(first.port);
    const a = new Client(first.port);
    await a.hello('甲', STAMP_ONE);
    const b = new Client(second.port);
    await b.hello('乙', STAMP_ONE);
    const room = await a.room((seen) => seen.players.length === 2, '甲看到两个人');
    expect(room.players.map((p) => p.name)).toEqual(['甲', '乙']);
    expect(first.host.snapshot().peers).toBe(2);
    await closeServer(first);
    expect((await a.gone()).code).toBe(1001);
    expect((await b.room((seen) => seen.players.length === 1, '乙看到只剩自己')).players[0]!.name).toBe('乙');
    expect(second.host.ready()).toBe(true);
    await closeServer(second);
    expect((await b.gone()).code).toBe(4006);
  });

  it('换版本，旧房间没在打：哪怕里面还挂着一个没人管的旧页面，拿着新网页的人也当场进得了新版的房间；旧页面被断开，连回来时被请去刷新', async () => {
    const served = await serve();
    const idle = new Client(served.port);
    await idle.hello('挂着的旧页面', STAMP_ONE);
    expect((await idle.first('welcome')).release).toBe(STAMP_ONE);
    const two = release('two', STAMP_TWO, 2);
    expect(await (await fetch(`${served.url}/__play`)).json()).toMatchObject({ release: two, vs: true });

    const fresh = new Client(served.port);
    await fresh.hello('新', STAMP_TWO);
    expect(await fresh.first('welcome')).toMatchObject({ release: STAMP_TWO, you: 1, host: true });
    expect(served.host.snapshot()).toMatchObject({ dir: two, release: STAMP_TWO });
    // 旧页面：房间关了（4006）；它自己会连回来，这时听到的是真话。
    expect((await idle.gone()).code).toBe(4006);
    const back = new Client(served.port);
    await back.hello('挂着的旧页面', STAMP_ONE);
    const told = (await back.first('refuse')) as ServerRefuse;
    expect([told.reason, told.text]).toEqual(['build', '游戏更新了，请刷新页面。']);
    expect((await fresh.room((room) => room.players.length === 1, '新房间里只有新来的人')).players[0]!.name).toBe('新');
    expect(complaints).toEqual([]);
  });

  it('换版本，旧房间里的一局还在打：接着用旧的；拿着新网页的人被告知“等这一局打完”，不是“请刷新”；人走光了，下一个人进的是新版的房间', async () => {
    const one = sharedOne;
    const served = await serve({ reconnectGraceMs: 0 });
    const { a, b } = await startMatch(served.port, STAMP_ONE);
    const two = release('two-again', STAMP_TWO, 6);

    const fresh = new Client(served.port);
    await fresh.hello('新', STAMP_TWO);
    const told = (await fresh.first('refuse')) as ServerRefuse;
    expect(told.reason).toBe('old-room');
    expect(told.text).toContain('打完');
    expect(told.text).not.toContain('请刷新');
    await fresh.gone();
    // 旧网页的人照常进（等下一局）；这一局照常走。
    const old = new Client(served.port);
    await old.hello('旧', STAMP_ONE);
    expect((await old.first('welcome')).release).toBe(STAMP_ONE);
    expect(served.host.snapshot()).toMatchObject({ dir: one, room: { phase: 'playing' } });
    const seen = a.lastTick();
    await until('对局还在走', () => a.lastTick() > seen + 5);

    a.close();
    b.close();
    old.close();
    await until('人走光了', () => served.host.snapshot().peers === 0 && served.host.snapshot().room?.players.length === 0);
    const next = new Client(served.port);
    await next.hello('新', STAMP_TWO);
    expect(await next.first('welcome')).toMatchObject({ release: STAMP_TWO, you: 1, host: true });
    expect(served.host.snapshot()).toMatchObject({ dir: two, release: STAMP_TWO, peers: 1 });
    expect(complaints).toEqual([]);
  });

  it('连接的名额：占着不报到的，同一个地址最多 3 条，第 4 条 503；报到了的不占名额；同一个地址进房间的人最多 2 个', async () => {
    const served = await serve(undefined, true);
    // 两个老实人先进房间。
    const a = new Client(served.port);
    await a.hello('甲', STAMP_ONE);
    const welcomeA = await a.first('welcome');
    const b = new Client(served.port);
    await b.hello('乙', STAMP_ONE);
    await b.first('welcome');
    // 一个脚本连上不报到，想把名额占满：只占得住 3 条。
    const squat: Client[] = [];
    for (let i = 0; i < versus.PENDING_PER_ADDRESS; i++) {
      const s = new Client(served.port);
      await s.opened();
      expect(s.closed).toBeNull();
      squat.push(s);
    }
    await until('三条都挂上了', () => served.host.snapshot().peers === 5);
    const blocked = await rawUpgrade(served.port, '/__vs');
    expect([blocked.status, blocked.body]).toEqual([503, '连接太多了，等一会儿再试。']);
    // 放掉一条，又能连一条；这一条带着甲的口令报到（连回来）：进得去，而且报到以后不再占“没报到”的名额。
    squat[0]!.close();
    await until('空出一条', () => served.host.snapshot().peers === 4);
    const back = new Client(served.port);
    await back.opened();
    back.send({ t: 'hello', protocol: NET_PROTOCOL, build: STAMP_ONE, name: '甲', aspect: 16 / 9, token: welcomeA.token });
    expect((await back.first('welcome')).you).toBe(welcomeA.you);
    expect((await a.gone()).code).toBe(4002);
    expect((await rawUpgrade(served.port, '/__vs')).status).toBe(101);
    // 同一个地址已经有甲、乙两个人：第三个人报到被拒（crowded）。
    squat[1]!.send({ t: 'hello', protocol: NET_PROTOCOL, build: STAMP_ONE, name: '丙', aspect: 16 / 9 });
    expect(((await squat[1]!.first('refuse')) as ServerRefuse).reason).toBe('crowded');
    expect(complaints).toEqual([]);
  });

  it('本机回环不按地址限：同一台电脑开好几个标签页测试不受影响', async () => {
    const served = await serve();
    const tabs: Client[] = [];
    for (let i = 0; i < 5; i++) {
      const tab = new Client(served.port);
      await tab.hello(`标签${i}`, STAMP_ONE);
      await tab.first('welcome');
      tabs.push(tab);
    }
    const waiting: Client[] = [];
    for (let i = 0; i < 5; i++) {
      const w = new Client(served.port);
      await w.opened();
      waiting.push(w);
    }
    await until('十条都挂着', () => served.host.snapshot().peers === 10);
    expect(served.host.snapshot().room!.players).toHaveLength(5);
    expect([versus.isLoopback('127.0.0.1'), versus.isLoopback('::1'), versus.isLoopback('192.168.1.7'), versus.addressKey('::ffff:192.168.1.7'), versus.addressKey(undefined)])
      .toEqual([true, true, false, '192.168.1.7', '']);
  });

  it('一条没报到的连接猛发 ping 帧：被关掉（1008），不是一个一个地回；房间里的人照常', async () => {
    const served = await serve();
    const a = new Client(served.port);
    await a.hello('甲', STAMP_ONE);
    await a.first('welcome');
    const got = await new Promise<Buffer>((done, fail) => {
      const socket = connect(served.port, '127.0.0.1', () => {
        socket.write(`GET /__vs HTTP/1.1\r\nHost: 127.0.0.1:${served.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
      });
      let all = Buffer.alloc(0);
      let flooded = false;
      socket.on('data', (chunk) => {
        all = Buffer.concat([all, chunk]);
        if (flooded || !all.includes('\r\n\r\n')) return;
        flooded = true;
        all = Buffer.alloc(0);
        // 2000 个加了掩码的空 ping。
        socket.write(Buffer.concat(Array.from({ length: 2000 }, () => Buffer.from([0x89, 0x80, 1, 2, 3, 4]))));
      });
      socket.on('close', () => done(all));
      socket.on('error', fail);
    });
    // 回来的东西里：至多一两个 pong，然后是 1008 的关闭帧。
    expect(got.length).toBeLessThan(200);
    const close = got.indexOf(Buffer.from([0x88]));
    expect(close).toBeGreaterThanOrEqual(0);
    expect(got.readUInt16BE(close + 2)).toBe(1008);
    a.send({ t: 'ping', at: 3 });
    expect((await a.first('pong')).at).toBe(3);
    expect(complaints).toEqual([]);
  });

  it('现在这一版没有 host 目录（旧工具发布的）：升级请求 503，/__play 说 vs 是 false；换回带 host 的一版就又进得去', async () => {
    const served = await serve();
    const a = new Client(served.port);
    await a.hello('甲', STAMP_ONE);
    await a.first('welcome');
    a.close();
    await until('人走光了', () => served.host.snapshot().peers === 0);

    const bare = release('bare', STAMP_TWO, 3);
    rmSync(join(root, 'releases', bare, 'host'), { recursive: true, force: true });
    // 不带对战的原因是一个词（这一版没带规则源码）：status 照着它说“重新发布一次”。
    expect(await (await fetch(`${served.url}/__play`)).json()).toMatchObject({ release: bare, vs: false, vsWhy: 'release', playing: false });
    const refused = await rawUpgrade(served.port, '/__vs');
    expect(refused.status).toBe(503);
    expect(refused.body).toContain('不带对战');
    const blocked = new Client(served.port);
    expect((await blocked.gone()).code).toBe(1006);
    expect(served.host.snapshot().room).toBeNull();

    // 没接对战的服务（只发文件）：vs 也是 false。
    const plain = createPlayServer(root) as Server;
    await new Promise<void>((done) => plain.listen(0, '127.0.0.1', done));
    cleanups.push(() => { plain.closeAllConnections(); plain.close(); });
    expect(await (await fetch(`http://127.0.0.1:${(plain.address() as AddressInfo).port}/__play`)).json()).toMatchObject({ vs: false, vsWhy: 'script' });

    pointTo(sharedOne);
    expect(await (await fetch(`${served.url}/__play`)).json()).toMatchObject({ release: sharedOne, vs: true });
    const back = new Client(served.port);
    await back.hello('甲', STAMP_ONE);
    expect((await back.first('welcome')).you).toBe(1);
  });

  it('房间自己出了错带不垮服务：收消息出错只断那一条连接；走表出错把房间重开；规则源码装载不了就当这一版不带对战', async () => {
    // 一版“规则有毛病”的：规则源码是这里现写的几行，房间是假的，叫它出错它就出错。
    const fake = join(base, 'faulty-assets');
    for (const part of HOST_PARTS as string[]) mkdirSync(join(fake, part), { recursive: true });
    writeFileSync(join(fake, 'sim', 'match.ts'), 'export function createMatch() { return {}; }\nexport function stepMatch() {}\n');
    writeFileSync(join(fake, 'net', 'net-protocol.ts'), 'export const NET_LIMITS = { messageBytes: 64 };\n');
    writeFileSync(join(fake, 'net', 'net-room.ts'), `
      export function createRoom() {
        let failPump = false;
        return {
          connect(transport) {
            return {
              receive(text) {
                if (text === 'boom') throw new Error('收消息时炸了');
                if (text === 'pump') failPump = true;
                transport.send(JSON.stringify({ t: 'notice', kind: 'echo', text }));
              },
              disconnected() {},
            };
          },
          pump() {
            if (!failPump) return 0;
            failPump = false;
            throw new Error('走表时炸了');
          },
          snapshot() { return { phase: 'lobby', players: [], connections: 0, matchId: null, matchTick: null }; },
          shutdown() {},
        };
      }
    `);
    release('faulty', STAMP_ONE, 4, fake);
    const served = await serve();
    const echo = async (client: Client, text: string): Promise<void> => {
      client.send(text);
      await until(`回声 ${text}`, () => client.messages.some((m) => m.t === 'notice' && m.text === text));
    };
    const calm = new Client(served.port);
    await calm.opened();
    await echo(calm, 'hi');
    // 收消息出错：只有发那条消息的人被断开（1011），别人不受影响。
    const loud = new Client(served.port);
    await loud.opened();
    loud.send('boom');
    expect((await loud.gone()).code).toBe(1011);
    await echo(calm, 'still here');
    expect(complaints.filter((line) => line.includes('收消息时炸了'))).toHaveLength(1);
    // 走表出错：房间整个重开，连着的人被断开；再来的人进的是新开的房间。
    calm.send('pump');
    expect((await calm.gone()).code).toBe(1012);
    expect(complaints.filter((line) => line.includes('走表时炸了'))).toHaveLength(1);
    await until('旧房间没了', () => served.host.snapshot().room === null && served.host.snapshot().peers === 0);
    const next = new Client(served.port);
    await next.opened();
    await echo(next, 'again');
    expect(served.host.ready()).toBe(true);
    // 一条消息最多多少字节，听的是这一版自己的协议文件（这里写的是 64）。
    next.send('x'.repeat(65));
    expect((await next.gone()).code).toBe(1009);
    await until('人走光了', () => served.host.snapshot().peers === 0);

    // 规则源码根本读不了（语法错）：升级请求 503，状态页说不带对战，文件照发；只记一行，不反复试。
    writeFileSync(join(fake, 'net', 'net-room.ts'), 'export function (\n');
    const broken = release('broken', STAMP_ONE, 5, fake);
    complaints.length = 0;
    expect((await rawUpgrade(served.port, '/__vs')).status).toBe(503);
    expect((await rawUpgrade(served.port, '/__vs')).status).toBe(503);
    expect(complaints.filter((line) => line.includes('装载不了'))).toHaveLength(1);
    // 原因只给一个词：报错原文里有这台电脑上的路径，状态页局域网里谁都看得到。
    const info = await (await fetch(`${served.url}/__play`)).json() as Record<string, unknown>;
    expect(info).toMatchObject({ release: broken, vs: false, vsWhy: 'rules' });
    expect(JSON.stringify(info)).not.toContain(base.replace(/\\/g, '\\\\'));
    expect(Object.keys(info).sort()).toEqual(['pid', 'players', 'playing', 'release', 'upSeconds', 'vs', 'vsWhy']);
    expect((await fetch(served.url)).status).toBe(200);
  });
});

// ───────────────────────── 录像 ─────────────────────────

describe('录像', { timeout: 60_000 }, () => {
  sharedSite();

  it('一局的录像能原样重放核对：replay-check 退出码 0；改掉一行操作就对不上，退出码不是 0；密钥没发给任何人', async () => {
    const before = replayFiles();
    // 只在测试里：把表拨快（一秒 1200 步），好在一秒之内走过第一个指纹（第 600 步）；人一断开座位立刻作废，人都走了这一局就收尾。
    const served = await serve({ ticksPerSecond: 1200, catchUpTicks: 200, reconnectGraceMs: 0 });
    const { a, b } = await startMatch(served.port, STAMP_ONE);
    a.input(1, 0);
    await until('走过第一个指纹', () => a.lastTick() >= 640 && b.lastTick() >= 640, 15_000);
    a.close();
    b.close();
    const [file] = await until('录像文件', () => (newReplays(before).length > 0 ? newReplays(before) : null));
    const path = join(root, 'replays', file!);
    const text = await until('录像收尾', () => {
      const now = readFileSync(path, 'utf8');
      return now.includes('"k":"abort"') ? now : null;
    });
    const lines = text.trim().split('\n');
    const head = JSON.parse(lines[0]!) as { k: string; dir: string; release: string; key: string; options: { humanCount: number; humanNames: string[] } };
    expect(head).toMatchObject({ k: 'head', dir: '20261231-090001-one', release: STAMP_ONE, options: { humanCount: 2, humanNames: ['甲', '乙'] } });
    expect(lines.some((line) => line.startsWith('{"k":"hash","tick":600,'))).toBe(true);
    expect(JSON.parse(lines[lines.length - 1]!)).toMatchObject({ k: 'abort', why: '人都走了' });
    for (const client of [a, b]) expect(client.texts.some((line) => line.includes(head.key))).toBe(false);
    await until('房间回到没人的样子', () => served.host.snapshot().peers === 0 && served.host.snapshot().ticking === false);
    expect(complaints).toEqual([]);

    const good = replayCheck(path);
    expect(good.stderr).toBe('');
    expect(good.stdout).toContain('核对通过');
    expect(good.stdout).toContain('一直对到停下的那一步');
    expect(good.stdout).toContain('录这一局时发布的那一版（20261231-090001-one）');
    expect(good.stdout).toContain('这一局没有打完：中断了（人都走了）');
    // 中断那一行带着停下那一刻的指纹，所以最后一个 600 步的指纹以后的那一段也对过了。
    expect(typeof (JSON.parse(lines[lines.length - 1]!) as { hash?: unknown }).hash).toBe('number');
    expect(good.stdout).toMatch(/名次（/);
    // 职业写中文名（重放用的那一版规则里的名字），不写程序里的代号；录像那一行只写文件名，不带这台电脑上的目录。
    expect(good.stdout).toMatch(/甲\s+0\s+(裁锋|血契|逐风|雾影)\s/);
    expect(good.stdout).not.toMatch(/cleaver|bloodpact|gale|mist/);
    expect(good.stdout).toContain(`录像：${file!}`);
    expect(good.stdout).not.toContain(root);
    expect(good.stdout).toMatch(/0\s+甲\s/);
    expect(good.stdout).toMatch(/1\s+乙\s/);
    expect(good.stdout).toContain('按键/分钟');
    expect(good.status).toBe(0);

    // 把甲“往右走”的那一条改成“往左走”：重放到第 600 步，状态和录像里记的指纹对不上。
    let edited = false;
    const changed = lines.map((line) => {
      if (edited || !line.startsWith('[')) return line;
      const row = JSON.parse(line) as [number, ...unknown[]];
      for (let k = 1; k < row.length; k += 2) {
        const code = row[k + 1];
        if (row[k] === 0 && Array.isArray(code) && code[0] === 1 && code[1] === 0) {
          code[0] = -1;
          edited = true;
        }
      }
      return JSON.stringify(row);
    });
    expect(edited).toBe(true);
    const tampered = join(root, 'replays', 'tampered.ndjson');
    cleanups.push(() => rmSync(tampered, { force: true }));
    writeFileSync(tampered, `${changed.join('\n')}\n`);
    const bad = replayCheck(tampered);
    expect(bad.stdout).toContain('核对不上：第 600 步');
    expect(bad.status).toBe(1);
    // 把中断那一行删掉（服务被强行停掉的录像就是这样），再把第 600 步以后的一条操作改掉：指纹“全对”，
    // 但最后一个指纹以后的那一段没有东西可对——不能说核对通过，退出码 3，并写明有几步没核对。
    let forged = false;
    const tail = lines.slice(0, -1).map((line) => {
      if (forged || !line.startsWith('[')) return line;
      const row = JSON.parse(line) as [number, ...unknown[]];
      if (row[0] <= 600) return line;
      forged = true;
      return JSON.stringify([row[0], 0, [-1, 0, 1]]);
    });
    if (!forged) tail.push(JSON.stringify([620, 0, [-1, 0, 1]]));
    writeFileSync(tampered, `${tail.join('\n')}\n`);
    const partial = replayCheck(tampered);
    expect(partial.stdout).toMatch(/只核对了前 600 步：1 个指纹全部对得上，但最后 \d+ 步没有指纹可以对/);
    expect(partial.stdout).not.toContain('核对通过');
    expect(partial.status).toBe(3);
    // 同样改法、但留着中断那一行：停下那一刻的指纹对不上，退出码 1。
    writeFileSync(tampered, `${[...tail, lines[lines.length - 1]!].join('\n')}\n`);
    const caught = replayCheck(tampered);
    expect(caught.stdout).toContain('核对不上');
    expect(caught.status).toBe(1);
    // 根本不是录像的文件也不算通过：直接说给错了文件，不先讲“规则是哪一版”。
    for (const text of ['not a log\n', '# 说明\n这是一份文档\n', '{"name":"game","version":"1.0.0"}\n', '']) {
      writeFileSync(tampered, text);
      const garbage = replayCheck(tampered);
      expect(garbage.stdout, text).toContain('没法核对：这不是对战录像文件');
      expect(garbage.stdout, text).not.toContain('规则：');
      expect(garbage.stdout, text).not.toContain('JSON');
      expect(garbage.status, text).toBe(1);
    }
    // 文件不存在、给的是文件夹：各有一句中文，不是系统的英文报错。
    const missing = replayCheck(join(root, 'replays', 'no-such.ndjson'));
    expect(missing.stderr).toContain('找不到这个录像文件');
    expect(missing.stderr).not.toMatch(/ENOENT|no such file/);
    expect(missing.status).toBe(1);
    const folder = replayCheck(join(root, 'replays'));
    expect(folder.stderr).toContain('给的是一个文件夹');
    expect(folder.stderr).not.toMatch(/EISDIR|illegal operation/);
    expect(folder.status).toBe(1);
    // 写错的选项不能悄悄当没看见：用法不对，退出码 2。
    const typo = replayCheck(path, '--verbose');
    expect(typo.stderr).toContain('不认识的选项：--verbose');
    expect(typo.stderr).toContain('用法：');
    expect(typo.stdout).toBe('');
    expect(typo.status).toBe(2);
  });

  it('重放用哪一版规则：录像开头写的那个发布目录 → 版本号相同的一版 → 项目里现在的规则（要说清楚不一定是同一版）', () => {
    const rules = (head: unknown, at = root): { dir: string; note: string; exact: boolean } | null => findRules(at, head);
    expect(rules({ dir: sharedOne, release: STAMP_ONE })).toMatchObject({ dir: join(root, 'releases', sharedOne, 'host'), exact: true });
    // 那个目录不在了（留的份数满了被清掉）：按版本号找。
    const byStamp = rules({ dir: '20200101-000000-gone', release: STAMP_ONE });
    expect(byStamp).toMatchObject({ dir: join(root, 'releases', sharedOne, 'host'), exact: false });
    expect(byStamp!.note).toContain('版本号相同');
    // 想借 dir 跑到服务目录外面去的不认；版本号也对不上的，用项目里现在的规则。
    for (const head of [{ dir: '../../x', release: '' }, { dir: 'nothing', release: 'cccccccccccc' }, null, 'text']) {
      const local = rules(head);
      expect(local, JSON.stringify(head)).toMatchObject({ dir: ASSETS, exact: false });
      // 说明里只说是哪一种，不带这台电脑上的目录（这段输出常被整段贴给别人看）。
      expect(local!.note).toBe('项目里现在的规则');
    }
    expect(rules({ dir: sharedOne, release: STAMP_ONE }, join(base, 'no-such-root'))).toMatchObject({ dir: ASSETS, exact: false });
  });

  it('只留最新的 30 份；不是本工具命名的文件不动', () => {
    const dir = join(base, 'prune-replays');
    mkdirSync(dir, { recursive: true });
    const names: string[] = [];
    for (let i = 0; i < 34; i++) names.push(`20261231-0900${String(i).padStart(2, '0')}-${1000 + i}.ndjson`);
    for (const name of [...names, 'notes.txt', 'tampered.ndjson']) writeFileSync(join(dir, name), 'x');
    expect(versus.pruneReplays(dir).sort()).toEqual(names.slice(0, 4));
    expect(readdirSync(dir).sort()).toEqual([...names.slice(4), 'notes.txt', 'tampered.ndjson'].sort());
    // 刚开的这一份就算排在最后（表被往回拨过）也不删。
    expect(versus.pruneReplays(dir, 2, names[4]).sort()).toEqual(names.slice(5, 32));
    expect(readdirSync(dir).filter((name) => name.startsWith('2026')).sort()).toEqual([names[4], names[32], names[33]]);
    expect(versus.buildStamp('<div id="forgeax-status">Game a808b5226c72 | Engine 0.7.0</div>')).toBe('a808b5226c72');
    expect(versus.buildStamp('<!doctype html>没有版本号')).toBe('');
  });
});

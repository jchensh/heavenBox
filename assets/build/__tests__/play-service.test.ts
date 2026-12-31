// 长期试玩服务（tools/play-server.mjs、play-publish.mjs）：发得对、换版本不断、别人连不到别的文件。
// 对战接进来以后（tools/play-host.mjs，整条线的测试在 play-host.test.ts）这里守着：不接对战时一切照旧；四个脚本在两种摆法下都找得到彼此；开关脚本拷的是一整套。
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error 工具脚本是纯 .mjs，没有类型声明
import { createPlayServer, currentRelease, parseRange } from '../../../tools/play-server.mjs';
// @ts-expect-error 同上
import { publish, staleReleases } from '../../../tools/play-publish.mjs';
// @ts-expect-error 同上
import { certificateCovers, lanAddresses } from '../../../tools/play-lan.mjs';

let base = '';
let root = '';
let dist = '';
let close: (() => void) | undefined;

function build(mark: string): void {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), `<!doctype html>${mark}`);
  writeFileSync(join(dist, 'assets', `app-${mark}.js`), `// ${mark}`);
  writeFileSync(join(dist, 'assets', 'clip.webm'), '0123456789');
}
async function serve(): Promise<string> {
  const server = createPlayServer(root);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  close = () => { server.closeAllConnections(); server.close(); };
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const at = (second: number): Date => new Date(2026, 11, 28, 15, 0, second);
/** 不经整理地把路径原样发出去，返回状态码。 */
function rawStatus(port: number, path: string): Promise<number> {
  return new Promise((done, fail) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (chunk) => { text += chunk.toString('latin1'); });
    socket.on('end', () => done(Number(text.split(' ')[1])));
    socket.on('error', fail);
  });
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'play-'));
  root = join(base, '.play');
  dist = join(base, 'dist');
});
afterEach(() => {
  close?.();
  close = undefined;
  rmSync(base, { recursive: true, force: true });
});

describe('长期试玩服务', () => {
  it('发首页和文件，带上多线程要的两条响应头；没有的文件是 404，不拿首页糊弄', async () => {
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    const url = await serve();
    const home = await fetch(`${url}/?class=mist`);
    expect(await home.text()).toContain('one');
    expect(home.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(home.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    const script = await fetch(`${url}/assets/app-one.js`);
    expect(script.headers.get('content-type')).toBe('text/javascript');
    expect(script.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect((await fetch(`${url}/assets/none.js`)).status).toBe(404);
    const again = await fetch(`${url}/assets/app-one.js`, { headers: { 'if-none-match': script.headers.get('etag')! } });
    expect(again.status).toBe(304);
    // 状态页：只发文件、没接对战的服务说 vs 是 false（浏览器靠它知道“这个地址没有对战服务”）。
    const info = await fetch(`${url}/__play`);
    expect(info.headers.get('cache-control')).toBe('no-store');
    expect(await info.json()).toEqual({ release: '20261228-150001-one', pid: process.pid, upSeconds: expect.any(Number), vs: false });
  });

  it('换版本不用重启：首页立刻是新的，开着旧网页的人还拿得到旧文件', async () => {
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    const url = await serve();
    build('two');
    publish({ dist, root, label: 'two', now: at(2) });
    expect(await (await fetch(url)).text()).toContain('two');
    expect((await fetch(`${url}/assets/app-one.js`)).status).toBe(200);
    expect((await (await fetch(`${url}/__play`)).json()).release).toBe('20261228-150002-two');
  });

  it('视频按段取：206 和正确的那一段；超出范围 416', async () => {
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    const url = await serve();
    const part = await fetch(`${url}/assets/clip.webm`, { headers: { range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(await part.text()).toBe('234');
    expect((await fetch(`${url}/assets/clip.webm`, { headers: { range: 'bytes=99-' } })).status).toBe(416);
    expect(parseRange('bytes=-3', 10)).toEqual([7, 9]);
    expect(parseRange(undefined, 10)).toBeNull();
  });

  it('拿不到发布目录以外的文件，也不能写', async () => {
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    writeFileSync(join(base, 'secret.txt'), 'secret');
    const url = await serve();
    for (const path of ['/..%2f..%2f..%2fsecret.txt', '/..%5c..%5c..%5csecret.txt', '/%2e%2e/%2e%2e/%2e%2e/secret.txt', '/../../current.json', '/%00', '/%']) {
      expect((await fetch(url + path)).status, path).toBe(404);
    }
    expect((await fetch(url, { method: 'POST', body: 'x' })).status).toBe(405);
    // 直接放在 releases 底下的散文件（不属于哪一版）也拿不到；要发原始请求，fetch 会自己把 /./ 整理掉。
    writeFileSync(join(root, 'releases', 'aaa-notes.txt'), 'secret');
    const port = Number(new URL(url).port);
    for (const path of ['/./', '//', '/%5c', '/%2e/', '/assets/app-one.js/']) expect(await rawStatus(port, path), path).toBe(404);
  });

  it('发布：没构建过就报错、不动现在这一版；只留最近几份，正在发的那份永远不删', () => {
    expect(() => publish({ dist, root, label: 'none' })).toThrow('forgeax project build');
    expect(currentRelease(root)).toBeNull();
    for (const [i, mark] of ['a1', 'b2', 'c3', 'd4'].entries()) {
      build(mark);
      publish({ dist, root, label: mark, keep: 2, now: at(i) });
    }
    expect(readdirSync(join(root, 'releases')).sort()).toEqual(['20261228-150002-c3', '20261228-150003-d4']);
    expect(readFileSync(join(root, 'server.mjs'), 'utf8')).toContain('createPlayServer');
    // 局域网入口的副本靠旁边这一份提供 playHandler。
    expect(readFileSync(join(root, 'server.mjs'), 'utf8')).toContain('export function playHandler');
    // 对战要用的两个脚本也一起拷了；每一版里带着服务器走的规则源码。
    expect(readFileSync(join(root, 'host.mjs'), 'utf8')).toContain('export function attachHost');
    expect(readFileSync(join(root, 'ws.mjs'), 'utf8')).toContain('export function acceptWebSocket');
    expect(readdirSync(join(root, 'releases', '20261228-150003-d4', 'host')).sort()).toEqual(['net', 'package.json', 'shared', 'sim']);
    expect(staleReleases(['20261228-150001-a', '20261228-150002-b', '别人的目录'], '20261228-150001-a', 1)).toEqual(['20261228-150002-b']);
  });

  it('局域网入口：只认真网卡的地址；发布时拷一份到服务目录，那一份加载得起来（找得到旁边的 server.mjs，里面有它要的函数）', () => {
    const card = (address: string, internal = false) => ({ address, family: 'IPv4', internal });
    expect(lanAddresses({
      以太网: [card('192.168.50.7'), { address: 'fe80::1', family: 'IPv6', internal: false }],
      'vEthernet (WSL)': [card('172.30.0.1')],
      'Loopback Pseudo-Interface 1': [card('127.0.0.1', true)],
      没插网线: [card('169.254.3.4')],
    })).toEqual(['192.168.50.7']);
    // 读不出来的证书一律算“没写这个地址”，下一次启动会重做。
    expect(certificateCovers('不是证书', ['192.168.50.7'])).toBe(false);
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    const urls = (file: string): string => execFileSync(process.execPath, [file, '--urls', '--port', '9443'], { encoding: 'utf8' });
    const installed = urls(join(root, 'lan.mjs'));
    expect(installed).toBe(urls(resolve('tools/play-lan.mjs')));
    for (const line of installed.split('\n').filter(Boolean)) expect(line).toMatch(/^https:\/\/\d+\.\d+\.\d+\.\d+:9443\/$/);
  });

  it('脚本互相找：仓库里叫 play-<名>.mjs，服务目录里叫 <名>.mjs，三个脚本用的是一字不差的同一行；两种摆法下对战都接得上', () => {
    const rule = (name: string): string => {
      const lines = readFileSync(resolve('tools', name), 'utf8').split(/\r?\n/).filter((line) => line.startsWith('const sibling = '));
      expect(lines, name).toHaveLength(1);
      return lines[0]!;
    };
    expect(rule('play-lan.mjs')).toBe(rule('play-server.mjs'));
    expect(rule('play-host.mjs')).toBe(rule('play-server.mjs'));
    // 除了这一行，谁都不再自己拼旁边脚本的文件名。
    for (const name of ['play-server.mjs', 'play-lan.mjs', 'play-host.mjs']) {
      const code = readFileSync(resolve('tools', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code.match(/import\(/g)?.length ?? 0, name).toBe([...code.matchAll(/import\(sibling\('(server|host|ws)'\)\)/g)].length + (name === 'play-host.mjs' ? 3 : 0));
    }
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    // 各起一个 Node 装载：对战脚本要回头用 server、还要找 ws，哪一个找不到都会是 null。
    const probe = join(base, 'probe.mjs');
    writeFileSync(probe, "const { loadVersus } = await import(process.argv[2]); const versus = await loadVersus({ error() {} }); process.stdout.write(String(versus !== null && typeof versus.attachHost === 'function' && versus.versusReady(process.argv[3]) === false));");
    const load = (file: string): string => execFileSync(process.execPath, [probe, pathToFileURL(file).href, root], { encoding: 'utf8' });
    expect(load(join(root, 'server.mjs'))).toBe('true');
    expect(load(resolve('tools/play-server.mjs'))).toBe('true');
    // 旁边的对战脚本没了（只拷了一半）：服务照常起得来，只是没有对战。
    rmSync(join(root, 'host.mjs'));
    expect(load(join(root, 'server.mjs'))).toBe('false');
  });

  it('开关脚本：带着 BOM（Windows PowerShell 靠它认中文）；install 拷的是一整套四个脚本；说明里写着局域网对战的两个网址', () => {
    const bytes = readFileSync(resolve('tools/play-service.ps1'));
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString('utf8');
    expect(text).toContain("foreach ($name in 'server', 'lan', 'ws', 'host')");
    expect(text).toContain('Copy-Item (Join-Path $PSScriptRoot "play-$name.mjs") (Join-Path $Root "$name.mjs") -Force');
    // 拷脚本不分本机入口还是局域网入口：那几行不在 if ($Lan) 里面。
    expect(text).not.toMatch(/if \(\$Lan\) \{\s*(#.*\s*)*(foreach|Copy-Item)/);
    expect(text).toContain('https://<这台电脑的地址>:8843/?vs=1');
    expect(text).toContain('https://localhost:8843/?vs=1');
    // 停服务只停自己的：听着这个端口、命令行里是服务目录里那个入口文件的进程；别的程序占着端口就报错，不动它。
    expect(text).toContain("if ($command -like \"*$entry*\" -and $command -like '*.play*') { Stop-Process -Id $id -Force -Confirm:$false }");
    expect(text.match(/Stop-Process/g)).toHaveLength(1);
  });
});

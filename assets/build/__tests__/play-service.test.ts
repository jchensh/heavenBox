// 长期试玩服务（tools/play-server.mjs、play-publish.mjs）：发得对、换版本不断、别人连不到别的文件。
// 对战接进来以后（tools/play-host.mjs，整条线的测试在 play-host.test.ts）这里守着：不接对战时一切照旧；四个脚本在两种摆法下都找得到彼此；开关脚本拷的是一整套。
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error 工具脚本是纯 .mjs，没有类型声明
import { createPlayServer, currentRelease, parseRange } from '../../../tools/play-server.mjs';
// @ts-expect-error 同上
import { LIVE_REPLAY_MS, publish, releasesInReplays, sourceProblems, staleReleases } from '../../../tools/play-publish.mjs';
// @ts-expect-error 同上
import { findRules } from '../../../tools/replay-check.mjs';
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
    // 复审后补：不带对战的原因（一个词）、房间里有没有一局在打、有几个人——开关脚本的 status / install 靠它说清楚该做什么。
    expect(await info.json()).toEqual({ release: '20261228-150001-one', pid: process.pid, upSeconds: expect.any(Number), vs: false, vsWhy: 'script', playing: false, players: 0 });
  });

  it('每一版里的 host/（服务器走的规则源码）不发给任何人：换着写法要也是 404；网页自己的文件照常发', async () => {
    build('one');
    const { name } = publish({ dist, root, label: 'one', now: at(1) }) as { name: string };
    // 旧的一版里的也不发（找不到的文件会去别的版本里找）。
    build('two');
    publish({ dist, root, label: 'two', now: at(2) });
    expect(existsSync(join(root, 'releases', name, 'host', 'sim', 'match.ts'))).toBe(true);
    const url = await serve();
    const port = Number(new URL(url).port);
    for (const path of ['/host/sim/match.ts', '/host/net/net-rng-veil.ts', '/host/package.json', '/HOST/sim/match.ts', '/Host/Package.json', '/host%2Fsim%2Fmatch.ts', '/host%5csim%5cmatch.ts', '/assets/%2e%2e/host/sim/match.ts']) {
      expect((await fetch(url + path)).status, path).toBe(404);
    }
    // Windows 上这些写法打开的是同一个目录；要发原始请求，fetch 会自己整理路径。
    for (const path of ['/host./sim/match.ts', '/host%20/sim/match.ts', '/host::$INDEX_ALLOCATION/sim/match.ts', '/assets/../host/package.json', '/./host/package.json', '//host/package.json']) {
      expect(await rawStatus(port, path), path).toBe(404);
    }
    expect((await fetch(`${url}/assets/app-two.js`)).status).toBe(200);
    expect((await fetch(`${url}/assets/app-one.js`)).status).toBe(200);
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

  it('发布到一半被打断留下的半成品目录（点 + 发布目录名）：下一次发布清掉；别的以点开头的东西不动', () => {
    const releases = join(root, 'releases');
    mkdirSync(join(releases, '.20261228-145900-x', 'assets'), { recursive: true });
    writeFileSync(join(releases, '.20261228-145900-x', 'assets', 'half.js'), 'x');
    mkdirSync(join(releases, '.20261227-090000-old'), { recursive: true });
    mkdirSync(join(releases, '.keep'), { recursive: true });
    writeFileSync(join(releases, '.note'), 'x');
    build('one');
    publish({ dist, root, label: 'one', now: at(1) });
    // 改之前只清和这一次同名的那一个，而名字里带着秒数，永远不会同名：每打断一次就多占一份（真实成品一份约 144 MB）。
    expect(readdirSync(releases).sort()).toEqual(['.keep', '.note', '20261228-150001-one']);
  });

  it('清旧版本：还有录像指着的只删成品、留下规则源码（录像还能用当时那一版核对）；正在打的那一版整份留着；都不是才整份删', () => {
    const replays = join(root, 'replays');
    mkdirSync(replays, { recursive: true });
    const dirOf = (mark: string, second: number): string => `20261228-1500${String(second).padStart(2, '0')}-${mark}`;
    const replay = (file: string, dir: string, ended: boolean, whenMs: number): void => {
      writeFileSync(join(replays, file), `{"dir":"${dir}","k":"head","v":1,"release":"x","matchId":7}\n[0]\n{"k":"hash","tick":600,"hash":1}\n${ended ? '{"k":"end","tick":900,"hash":2,"winnerSeat":0,"standings":[]}\n' : ''}`);
      utimesSync(join(replays, file), whenMs / 1000, whenMs / 1000);
    };
    const go = (mark: string, second: number) => {
      build(mark);
      return publish({ dist, root, label: mark, keep: 2, now: at(second) }) as { removed: string[]; trimmed: string[]; busy: string[] };
    };
    const inside = (mark: string, second: number): string[] => (existsSync(join(root, 'releases', dirOf(mark, second))) ? readdirSync(join(root, 'releases', dirOf(mark, second))).sort() : []);
    go('a1', 1);
    go('b2', 2);
    // a1：打完了的一局是用它录的。b2：有一局正在用它打（没有结尾，刚刚还在写）。不是试玩服务命名的文件不算。
    replay('20261228-150001-7.ndjson', dirOf('a1', 1), true, at(1).getTime());
    replay('20261228-150002-8.ndjson', dirOf('b2', 2), false, at(4).getTime() - 5000);
    replay('notes.ndjson', dirOf('c3', 3), false, at(4).getTime());
    expect(releasesInReplays(root, at(4).getTime())).toEqual({ used: new Set([dirOf('a1', 1), dirOf('b2', 2)]), live: new Set([dirOf('b2', 2)]) });
    // 接着发第 3、4、5 版（留 2 份）。改之前：a1、b2 的目录连同规则源码整个没了，正在打的那一局的人再要旧文件是 404。
    expect(go('c3', 3)).toMatchObject({ removed: [], trimmed: [dirOf('a1', 1)], busy: [dirOf('b2', 2)] });
    expect(go('d4', 4)).toMatchObject({ removed: [], trimmed: [], busy: [dirOf('b2', 2)] });
    expect(go('e5', 5)).toMatchObject({ removed: [dirOf('c3', 3)], trimmed: [], busy: [dirOf('b2', 2)] });
    expect(inside('a1', 1)).toEqual(['host']);
    expect(inside('b2', 2)).toEqual(['assets', 'host', 'index.html']);
    expect(inside('c3', 3)).toEqual([]);
    expect(findRules(root, { dir: dirOf('a1', 1), release: 'x' })).toMatchObject({ dir: join(root, 'releases', dirOf('a1', 1), 'host'), exact: true });
    // 那一局打完了（或者服务停了、两分钟没再写）：下一次发布只留它的规则源码。
    appendFileSync(join(replays, '20261228-150002-8.ndjson'), '{"k":"abort","tick":700,"why":"人都走了"}\n');
    expect(go('f6', 6)).toMatchObject({ trimmed: [dirOf('b2', 2)], busy: [] });
    expect(inside('b2', 2)).toEqual(['host']);
    replay('20261228-150003-9.ndjson', dirOf('e5', 5), false, at(9).getTime() - LIVE_REPLAY_MS - 1000);
    expect(releasesInReplays(root, at(9).getTime()).live.size).toBe(0);
    // 录像被清掉（只留最新 30 份）以后，没人指着的规则源码也跟着删。
    rmSync(join(replays, '20261228-150001-7.ndjson'));
    expect(go('g7', 7).removed).toContain(dirOf('a1', 1));
    expect(inside('a1', 1)).toEqual([]);
    expect(inside('b2', 2)).toEqual(['host']);
    expect(currentRelease(root)).toBe(dirOf('g7', 7));
  });

  it('发布前核对成品和规则源码是不是同一版：构建以后改过规则、有没提交的新文件、成品是别处构建的，都说得出来；改的是测试或别的目录不算', () => {
    const calls: string[][] = [];
    const git = (diff: string, status: string) => (args: string[]): string => {
      calls.push(args);
      if (args.includes('diff')) return diff;
      if (args.includes('status')) return status;
      throw new Error('没想到的命令');
    };
    const repo = 'C:/work/game';
    expect(sourceProblems({ stamp: 'aaaaaaaaaaaa', repo, git: git('', '') })).toEqual([]);
    expect(calls[0]).toEqual(['-C', repo, 'diff', '--name-only', 'aaaaaaaaaaaa', '--', 'assets/sim', 'assets/net', 'assets/shared']);
    expect(calls[1]).toEqual(['-C', repo, 'status', '--porcelain', '--untracked-files=all', '--', 'assets/sim', 'assets/net', 'assets/shared']);
    // 只有测试、子目录里的东西、别的目录变了：这些不拷进 host/，不算。
    expect(sourceProblems({ stamp: 'aaaaaaaaaaaa', repo, git: git('assets/sim/__tests__/match.test.ts\nassets/net/net-room.test.ts\nassets/net/README.md\n', '?? assets/net/__tests__/new.test.ts\n M assets/game/fx.ts\n') })).toEqual([]);
    const changed = sourceProblems({ stamp: 'aaaaaaaaaaaa', repo, git: git('assets/sim/combat.ts\nassets/net/net-room.ts\n', '?? assets/shared/new-message.ts\n') });
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('不是同一版');
    for (const file of ['assets/sim/combat.ts', 'assets/net/net-room.ts', 'assets/shared/new-message.ts']) expect(changed[0]).toContain(file);
    // 成品的版本这个仓库里没有（git 报错）、成品里根本没有版本号。
    const foreign = sourceProblems({ stamp: 'bbbbbbbbbbbb', repo, git: () => { throw new Error('fatal: bad revision'); } });
    expect(foreign[0]).toContain('找不到成品的版本 bbbbbbbbbbbb');
    expect(sourceProblems({ stamp: undefined, repo, git: git('', '') })[0]).toContain('没有版本号');
    // 命令行入口真的做了这道核对，而且留了 --force。
    const main = readFileSync(resolve('tools/play-publish.mjs'), 'utf8');
    expect(main).toMatch(/const problems = sourceProblems\(\{ stamp: stamped, repo: project,/);
    expect(main).toContain("if (!argv.includes('--force')) {");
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

  it('开关脚本（复审后补）：旧 powershell 先看到“请用 pwsh”；服务目录不在、自启任务指着别的目录、有一局正在打，都先停下来说明；-PerAddress 传给 node', () => {
    const text = readFileSync(resolve('tools/play-service.ps1'), 'utf8');
    const at = (needle: string): number => {
      const index = text.indexOf(needle);
      expect(index, needle).toBeGreaterThan(0);
      return index;
    };
    // 版本检查排在最前面：连“服务目录在哪”都放在它后面算（旧 powershell 下那一句可能先出错）。
    const version = at("if ($PSVersionTable.PSVersion.Major -lt 7) { throw '请用 pwsh（PowerShell 7）运行本脚本");
    expect(version).toBeLessThan(at("if ($Root -eq '') { $Root = Join-Path $PSScriptRoot '..\\.play' }"));
    expect(text).toContain("[string]$Root = '', [int]$Port = 0, [switch]$Lan, [int]$PerAddress = 0, [switch]$Force)");
    // install 里：三道检查都在“拷脚本、停进程”之前，-Force 才能越过后两道。
    const missing = at('if (-not (Test-Path $Root)) { throw "找不到服务目录：$Root');
    const moved = at("if ($was -and ($was.TrimEnd('\\') -ne $Root.TrimEnd('\\')) -and -not $Force) {");
    const busy = at('if ($before -and $before.playing -eq $true -and -not $Force) {');
    const copy = at("foreach ($name in 'server', 'lan', 'ws', 'host')");
    const stop = text.indexOf('Stop-PlayServer', copy);
    expect(missing).toBeLessThan(moved);
    expect(moved).toBeLessThan(busy);
    expect(busy).toBeLessThan(copy);
    expect(copy).toBeLessThan(stop);
    expect(text).toContain('-Root 指到主目录的 .play');
    // 同一个地址最多进几个人：写了才传。
    expect(text).toContain('$limit = if ($PerAddress -gt 0) { " --per-address $PerAddress" } else { \'\' }');
    expect(text).toContain('--port $Port$limit"');
    // status：不带对战时照状态页的原因说该做什么。
    for (const why of ["'unpublished'", "'release'", "'rules'", "'script'"]) expect(text).toContain(`    ${why} {`);
    // PowerShell 把弯引号也当引号：双引号字符串里不能夹着它（夹了整个脚本解析不了）。
    const code = text.replace(/<#[\s\S]*?#>/, '').split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#'));
    expect(code.length).toBeGreaterThan(40);
    for (const line of code) for (const quoted of line.match(/"[^"\n]*"/g) ?? []) expect(quoted, line).not.toMatch(/[“”]/);
  });

  it('压缩包（play-pack）不带规则源码：包里没有 Node，只能单机，用不到 host/', () => {
    const text = readFileSync(resolve('tools/play-pack.mjs'), 'utf8');
    expect(text).toContain("cpSync(game, join(folder, 'game'), { recursive: true, filter: (from) => from !== join(game, 'host') });");
  });
});

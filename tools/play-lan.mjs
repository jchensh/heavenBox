/**
 * 局域网试玩入口：让同一个局域网里的同事用浏览器直接玩，网址是 https://<这台电脑的地址>:8843/ 。
 *
 * 为什么要 https：游戏要用浏览器的显卡功能，浏览器只在 localhost 或 https 下才给用，http://<局域网地址> 打开会直接报显卡不可用。
 * 证书是自己签的（第一次运行时用 openssl 现做，放在 <根目录>/lan/，不进仓库）：同事第一次打开会看到安全警告，点“高级 → 继续前往”就行。
 * 不要把这张证书导入系统的“受信任的根证书”：点“继续前往”就够了。证书本身也限定了只能给这个网站用，不能拿去签别的。
 * 发的东西和本机的 http://localhost:8800/ 是同一份（<根目录>/current.json 指着的那一版），用 tools/play-publish.mjs 更新，同事刷新就是新的。
 *
 *   node tools/play-lan.mjs [--root <项目>/.play] [--port 8843]     在这个窗口里跑，关窗口就停
 *   node tools/play-lan.mjs --urls                                  只打印同事该打开的网址，不启动
 *
 * 要它登录 Windows 就自己在后台跑：pwsh tools/play-service.ps1 install -Lan（跑的是拷进 <根目录> 的副本 lan.mjs，和工作副本无关）。
 * 这台电脑的地址变了（换了网络）以后，下一次启动会发现证书里没有新地址，自动重做一张；同事要再点一次“继续前往”。
 */
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** 装好以后本文件是 <根目录>/lan.mjs，旁边的试玩服务叫 server.mjs；在仓库里它叫 play-server.mjs。 */
const INSTALLED = !existsSync(join(HERE, 'play-server.mjs')) && existsSync(join(HERE, 'server.mjs'));
const { currentRelease, playHandler } = await import(pathToFileURL(join(HERE, INSTALLED ? 'server.mjs' : 'play-server.mjs')).href);
if (typeof playHandler !== 'function') {
  // 旁边那份 server.mjs 是旧版发布留下的（比如从旧提交发布过一次）：当场说清楚，不要等到启动才崩在看不见的后台里。
  console.error('旁边的 server.mjs 太旧，没有局域网入口要用的函数：重跑一次 pwsh tools/play-service.ps1 install -Lan');
  process.exit(1);
}

export const LAN_PORT = 8843;

/** 这台电脑在局域网里的 IPv4 地址（不算本机回环和虚拟机的网卡）。 */
export function lanAddresses(interfaces = networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (/vEthernet|WSL|Loopback|VMware|VirtualBox/i.test(name)) continue;
    for (const item of list ?? []) if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) found.push(item.address);
  }
  return found;
}

/** 这张证书还能不能用：写全了这些地址，而且不是“能给别的证书签名”的那种（早先做的是那种，见到就重做）。证书坏了、读不出来算不能用。 */
export function certificateCovers(certPem, addresses) {
  try {
    const parsed = new X509Certificate(certPem);
    if (parsed.ca) return false;
    const names = parsed.subjectAltName ?? '';
    const listed = new Set(names.split(',').map((part) => part.trim()).filter((part) => part.startsWith('IP Address:')).map((part) => part.slice('IP Address:'.length)));
    return addresses.every((address) => listed.has(address));
  } catch {
    return false;
  }
}

/** openssl 在哪：先用 PATH 里的，没有再找 Git for Windows 自带的。 */
function openssl() {
  const bundled = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean)
    .flatMap((base) => ['ucrt64', 'mingw64', 'usr'].map((part) => join(base, 'Git', part, 'bin', 'openssl.exe')));
  return ['openssl', ...bundled.filter((file) => existsSync(file))];
}

/** 做一张新证书（两年有效，写明这台电脑的地址和名字）。先做到临时文件，成了才换上去：做到一半失败不会弄坏原来那张。 */
function makeCertificate(key, cert, addresses) {
  const names = [...addresses.map((a) => `IP:${a}`), `DNS:${hostname()}`, 'DNS:localhost', 'IP:127.0.0.1'].join(',');
  const nextKey = `${key}.next`, nextCert = `${cert}.next`;
  let lastError = new Error('找不到 openssl');
  for (const program of openssl()) {
    try {
      execFileSync(program, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '730', '-keyout', nextKey, '-out', nextCert, '-subj', `/CN=${hostname()}`, '-addext', `subjectAltName=${names}`,
        // 只能当这个网站的服务器证书用，不能给别的证书签名：万一有人把它导入了系统信任区，拿到私钥的人也签不出别的网站。
        '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment', '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
      renameSync(nextKey, key);
      renameSync(nextCert, cert);
      return;
    } catch (error) {
      lastError = error;
      rmSync(nextKey, { force: true });
      rmSync(nextCert, { force: true });
    }
  }
  throw lastError;
}

/** 取证书：没有就现做；有但没写现在的地址就重做，重做不成接着用旧的（同事照样点“继续前往”就能玩）。 */
function certificate(dir, addresses) {
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
  mkdirSync(dir, { recursive: true });
  if (!existsSync(key) || !existsSync(cert)) makeCertificate(key, cert, addresses);
  else if (!certificateCovers(readFileSync(cert), addresses)) {
    try {
      makeCertificate(key, cert, addresses);
      console.log('证书已重做（这台电脑的地址变了，或者原来那张是旧式的）。');
    } catch (error) {
      console.error(`证书没能重做（${error.message}），接着用旧的。`);
    }
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(name);
    return at < 0 ? fallback : argv[at + 1];
  };
  const port = Number(option('--port', LAN_PORT));
  const addresses = lanAddresses();
  if (argv.includes('--urls')) {
    for (const address of addresses) console.log(`https://${address}:${port}/`);
    return;
  }
  const root = realpathSync(option('--root', INSTALLED ? HERE : join(HERE, '..', '.play')));
  let options;
  try {
    options = certificate(join(root, 'lan'), addresses);
  } catch (error) {
    console.error(`做不出证书：${error.message}（要装 openssl，Git for Windows 自带一份）`);
    process.exit(1);
  }
  const server = createServer(options, playHandler(root));
  server.on('error', (error) => {
    // 端口被占 = 已经有一份在跑了，这一份退出就行。
    console.error(`局域网入口起不来：${error.message}`);
    process.exit(1);
  });
  server.listen(port, '0.0.0.0', () => {
    console.log(`局域网入口在跑（现在是 ${currentRelease(root)}）：`);
    for (const address of addresses) console.log(`  https://${address}:${port}/`);
  });
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));

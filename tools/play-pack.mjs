/**
 * 打一个能发给同事的试玩压缩包：解压后双击 start.bat，就在他自己的电脑上用 http://localhost:8801/ 玩，不用装任何东西。
 * 包里是已经发布到长期试玩网址的那一版（<根目录>/current.json 指着的），加上 tools/play-pack/ 里的启动脚本和说明。
 *
 *   node tools/play-pack.mjs [--root <项目>/.play] [--out <目录>]     默认输出到 <根目录>/packs/
 *
 * 包里的文件名一律用英文：中文文件名在一些解压软件里会变乱码。
 * 每一版里的 host/（局域网对战时服务器走的规则源码）不进包：压缩包里没有 Node，只能单机，用不到它。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentRelease } from './play-server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const option = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : process.argv[at + 1];
};
const root = realpathSync(option('--root', join(here, '..', '.play')));
const release = currentRelease(root);
if (release === null) {
  console.error('还没有发布过：先跑 node tools/play-publish.mjs');
  process.exit(1);
}
const outDir = option('--out', join(root, 'packs'));
mkdirSync(outDir, { recursive: true });
const name = `embercrown-royale-${release}`;
const stage = mkdtempSync(join(tmpdir(), 'play-pack-'));
try {
  // 包里顶层文件夹的名字要短：解压位置深的时候，游戏文件的完整路径容易超过 Windows 的 260 个字符。版本号只写在压缩包的名字上。
  const folder = join(stage, 'embercrown-royale');
  const game = join(root, 'releases', release);
  cpSync(game, join(folder, 'game'), { recursive: true, filter: (from) => from !== join(game, 'host') });
  for (const file of ['serve.ps1', 'start.bat', 'README.txt']) cpSync(join(here, 'play-pack', file), join(folder, file));
  const zip = join(outDir, `${name}.zip`);
  if (existsSync(zip)) rmSync(zip);
  // 游戏文件本身已经压过了，这里不再费时间压。
  execFileSync('pwsh', ['-NoProfile', '-Command', 'Compress-Archive -Path $env:PACK_FROM -DestinationPath $env:PACK_TO -CompressionLevel Fastest'], { stdio: 'inherit', env: { ...process.env, PACK_FROM: folder, PACK_TO: zip } });
  console.log(`${zip}（${(statSync(zip).size / 1048576).toFixed(0)} MB，版本 ${release}）`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}

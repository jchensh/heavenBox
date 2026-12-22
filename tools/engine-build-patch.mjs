// 给引擎的构建工具（@forgeax/engine-devkit 0.7.0）打本机补丁：成品包的压缩档位从 19 调到 9，让构建快很多。
// 用法（在项目根目录）：
//   node tools/engine-build-patch.mjs            打补丁（已经打过就什么都不做）
//   node tools/engine-build-patch.mjs --check    只检查打没打，不写文件（没打时退出码 1）
//   node tools/engine-build-patch.mjs --restore  还原成官方原版
// 什么时候要跑：装过 / 重装过依赖之后（重装会把补丁冲掉）。打完或还原后的第一次构建会慢一次，因为模型缓存要重新生成。
// 为什么：引擎把打包压缩写死在最高档（zstd 19，单线程、没有缓存），占构建的大头，而预览工具“构建 + 起预览”只给 150 秒。
//   调到 9 之后包大约大一成，解压出来的内容完全一样，不影响画质和玩法。这条是制作人 2026-12-22 同意的。
// 注意：引擎文件在硬盘上和 pnpm 仓库、隔壁项目是同一份（硬链接），所以这里绝不原地改写，
//   而是先写一个新文件、再改名顶替，只有本项目用到的这一份会变。
import { copyFileSync, existsSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.7.0';
const FROM = 19;
const TO = 9;

const mode = process.argv[2] ?? '--apply';
if (!['--apply', '--check', '--restore'].includes(mode) || process.argv.length > 3) {
  console.error('只认 --check 或 --restore；不带参数就是打补丁。');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const engine = realpathSync(join(root, 'node_modules', '@forgeax', 'engine'));
const devkit = realpathSync(join(engine, 'node_modules', '@forgeax', 'engine-devkit'));
const version = JSON.parse(readFileSync(join(devkit, 'package.json'), 'utf8')).version;
if (version !== VERSION) {
  console.error(`引擎构建工具是 ${version}，不是这个补丁对应的 ${VERSION}。官方可能已经改了压缩方式，请先人工核对，不要直接套用。`);
  process.exit(1);
}

/** 构建时用到的三处压缩：清单文档、着色器分组、资源包里的每一项。 */
const sites = (level) => [
  `const result = await compressZstd(plain, { level: ${level} });`,
  `const compressed = await compressZstd(bytes, { level: ${level} });`,
  `return compressZstd(bytes, { level: ${level} });`,
];
const count = (text, part) => text.split(part).length - 1;
const matches = (text, level) => sites(level).every((site) => count(text, site) === 1);

const dist = join(devkit, 'dist');
const found = readdirSync(dist)
  .filter((name) => /^chunk-[A-Z0-9]+\.mjs$/.test(name))
  .map((name) => join(dist, name))
  .filter((file) => {
    const text = readFileSync(file, 'utf8');
    return matches(text, FROM) || matches(text, TO);
  });
if (found.length !== 1) {
  console.error(`应该恰好有 1 个文件带着那三处压缩设置，实际 ${found.length} 个。引擎代码可能变了，请人工核对。`);
  process.exit(1);
}
const target = found[0];
const text = readFileSync(target, 'utf8');
const patched = matches(text, TO);

if (mode === '--check') {
  console.log(patched ? `补丁在：压缩档位 ${TO}。` : `补丁不在：压缩档位还是 ${FROM}，构建会慢。运行 node tools/engine-build-patch.mjs 打上。`);
  process.exit(patched ? 0 : 1);
}

const [from, to] = mode === '--restore' ? [TO, FROM] : [FROM, TO];
if (patched === (to === TO)) {
  console.log(`压缩档位已经是 ${to}，没有改动。`);
  process.exit(0);
}

let next = text;
const wanted = sites(to);
sites(from).forEach((site, i) => {
  next = next.replace(site, () => wanted[i]);
});

// 语法检查过了才顶替；中途失败就删掉临时文件，原文件一个字节都不动。
const temp = join(dist, 'engine-build-patch.tmp.mjs');
const backup = `${target}.orig-${VERSION}`;
try {
  writeFileSync(temp, next);
  const syntax = spawnSync(process.execPath, ['--check', temp], { encoding: 'utf8', windowsHide: true });
  if (syntax.status !== 0) throw new Error(`改完的文件语法检查没过：\n${syntax.stderr || syntax.stdout}`);
  if (mode === '--apply' && !existsSync(backup)) copyFileSync(target, backup);
  renameSync(temp, target);
} catch (error) {
  rmSync(temp, { force: true });
  console.error(`没有改动引擎文件：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
console.log(`压缩档位 ${from} → ${to}。下一次构建会慢一次（重新生成模型缓存），之后恢复。`);

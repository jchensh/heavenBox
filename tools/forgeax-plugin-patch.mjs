// 给全局安装的 forgeax 插件（@forgeax/game 0.4.2）重新打本机补丁。
// 用法（在项目根目录）：node tools/forgeax-plugin-patch.mjs [--engine 0.7.0] [--commit <引擎提交号>] [--check]
//   --check 只检查当前插件是否已带全部补丁，不写文件。
// 做了什么：从插件原版文件 dist/main.js.orig-0.4.2 出发，打三处补丁后写回 dist/main.js（写之前先备份、做语法检查）：
//   1. win32：原版只会用 Linux 的 /proc 或 ps 核对预览进程，在 Windows 上 forgeax_run_current_game 必然失败；改用 PowerShell 读进程创建时间。
//   2. 游戏引擎版本：插件把"游戏依赖的引擎版本"写死成 0.4.8；补丁让它接受 --engine 指定的版本（插件自带的 SDK 仍是 0.4.8，不动）。
//   3. skill-links：0.5.1 起的 `forgeax project skill install` 用链接挂载技能，原版插件只数真实文件夹，会误报"0 个技能已安装"。
// 打完补丁要重启 Claude（关掉所有会话再开），已经在运行的插件进程不会自动换成新代码。
// 背景和回滚办法见 CLAUDE.md 与 docs/feedback.md。
import { readFileSync, writeFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
// 默认值 = 项目当前的引擎版本，和它的 engineCommit（引擎包 authoring/engine-authoring.json；0.5.1 时在 SDK 的 sdk-manifest.json）。
const ENGINE = opt('--engine', '0.7.0');
const COMMIT = opt('--commit', 'bdd52b77bb020a4515b13a49e1a9cd54f8065751');
const CHECK_ONLY = args.includes('--check');
if (!/^\d+\.\d+\.\d+$/.test(ENGINE) || !/^[0-9a-f]{40}$/.test(COMMIT)) {
  console.error('引擎版本必须是精确版本号（如 0.7.0），提交号必须是 40 位十六进制。');
  process.exit(2);
}

const pluginRoot = join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@forgeax', 'game');
const pluginVersion = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8')).version;
const dist = join(pluginRoot, 'dist');
const target = join(dist, 'main.js');
const orig = join(dist, `main.js.orig-${pluginVersion}`);

if (pluginVersion !== '0.4.2') {
  console.error(`插件版本是 ${pluginVersion}，不是这些补丁对应的 0.4.2。官方可能已修复部分问题，请先人工核对，不要直接套用。`);
  process.exit(1);
}

const current = readFileSync(target, 'utf8');
if (!existsSync(orig)) {
  if (current.includes('LOCAL-PATCH')) {
    console.error(`找不到原版备份 ${orig}，而当前 main.js 已带补丁，无法安全重打。`);
    process.exit(1);
  }
  if (!CHECK_ONLY) copyFileSync(target, orig);
}
let text = existsSync(orig) ? readFileSync(orig, 'utf8') : current;

const WIN32_BLOCK = [
  '  // LOCAL-PATCH win32 processStartIdentity: Windows has neither /proc nor ps; use the process creation time.',
  '  if (process.platform === "win32") {',
  '    const shell = join4(process.env.SystemRoot ?? "C:\\\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");',
  '    const win = spawnSync2(shell, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`], {',
  '      encoding: "utf8",',
  '      timeout: 8000,',
  '      windowsHide: true',
  '    });',
  '    const ticks = win.status === 0 ? String(win.stdout).trim() : "";',
  '    return /^[0-9]+$/.test(ticks) ? `win:${ticks}` : undefined;',
  '  }',
  '',
].join('\n');

const edits = [
  ['win32',
    'function processStartIdentity(pid) {\n  if (!Number.isInteger(pid) || pid <= 0)\n    return;\n  try {\n',
    'function processStartIdentity(pid) {\n  if (!Number.isInteger(pid) || pid <= 0)\n    return;\n' + WIN32_BLOCK + '  try {\n'],
  ['engine constants',
    'var SDK_MANIFEST_SCHEMA = "1.9.0";\n',
    'var SDK_MANIFEST_SCHEMA = "1.9.0";\n' +
      `// LOCAL-PATCH engine-${ENGINE}: identity of the Engine release the GAME depends on. ENGINE_VERSION/ENGINE_COMMIT above stay the identity of the bundled SDK carrier (@forgeax/engine-sdk 0.4.8).\n` +
      `var GAME_ENGINE_VERSION = "${ENGINE}";\nvar GAME_ENGINE_COMMIT = "${COMMIT}";\n`],
  ['game declares',
    '  if (declared !== ENGINE_VERSION) {\n    throw new Error(`engine_release_mismatch: game declares @forgeax/engine=${String(declared)}, expected ${ENGINE_VERSION}`);',
    '  if (declared !== GAME_ENGINE_VERSION) { // LOCAL-PATCH game-engine\n    throw new Error(`engine_release_mismatch: game declares @forgeax/engine=${String(declared)}, expected ${GAME_ENGINE_VERSION}`);'],
  ['installed engine',
    '  if (engine.manifest.name !== "@forgeax/engine" || engine.manifest.version !== ENGINE_VERSION) {\n    throw new Error(`engine_release_mismatch: installed Engine must be @forgeax/engine@${ENGINE_VERSION} from ${ENGINE_COMMIT}`);',
    '  if (engine.manifest.name !== "@forgeax/engine" || engine.manifest.version !== GAME_ENGINE_VERSION) { // LOCAL-PATCH game-engine\n    throw new Error(`engine_release_mismatch: installed Engine must be @forgeax/engine@${GAME_ENGINE_VERSION} from ${GAME_ENGINE_COMMIT}`);'],
  ['declared commit',
    '  if (declaredCommit !== undefined && declaredCommit !== carrierCommit) {\n    throw new Error(`engine_release_mismatch: installed Engine declares ${String(declaredCommit)}, expected ${String(carrierCommit)}`);',
    '  if (declaredCommit !== undefined && declaredCommit !== GAME_ENGINE_COMMIT) { // LOCAL-PATCH game-engine\n    throw new Error(`engine_release_mismatch: installed Engine declares ${String(declaredCommit)}, expected ${GAME_ENGINE_COMMIT}`);'],
  ['release identity',
    '    carrierRoot: carrier.root,\n    version: ENGINE_VERSION,\n    commit: ENGINE_COMMIT\n',
    '    carrierRoot: carrier.root,\n    version: GAME_ENGINE_VERSION, // LOCAL-PATCH game-engine\n    commit: GAME_ENGINE_COMMIT\n'],
  ['preview reuse',
    'state.engineVersion === ENGINE_VERSION && state.engineCommit === ENGINE_COMMIT && state.buildDigest === desiredDigest)',
    'state.engineVersion === GAME_ENGINE_VERSION && state.engineCommit === GAME_ENGINE_COMMIT && state.buildDigest === desiredDigest) // LOCAL-PATCH game-engine'],
  ['skill links',
    '      if (!entry.isDirectory() || !isEngineSkill(entry.name))\n',
    '      if (!(entry.isDirectory() || entry.isSymbolicLink()) || !isEngineSkill(entry.name)) // LOCAL-PATCH skill-links: engine 0.5.1 mounts skills as links\n'],
];

for (const [name, from, to] of edits) {
  const count = text.split(from).length - 1;
  if (count !== 1) {
    console.error(`补丁「${name}」：原版文件里应该恰好出现 1 次，实际 ${count} 次。插件代码可能变了，请人工核对。`);
    process.exit(1);
  }
  text = text.replace(from, () => to);
}

if (CHECK_ONLY) {
  const ok = current === text;
  console.log(ok ? `当前插件已带全部补丁（游戏引擎 ${ENGINE}）。` : '当前插件和"原版 + 补丁"不一致：需要重新运行本脚本（不带 --check）。');
  process.exit(ok ? 0 : 1);
}

const probe = join(dist, 'main.patch-check.js');
writeFileSync(probe, text);
const syntax = spawnSync(process.execPath, ['--check', probe], { encoding: 'utf8' });
rmSync(probe, { force: true });
if (syntax.status !== 0) {
  console.error('补丁后的文件语法检查失败，未写入：\n' + (syntax.stderr || syntax.stdout));
  process.exit(1);
}
if (current !== text) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  copyFileSync(target, join(dist, `main.js.bak-${stamp}`));
  writeFileSync(target, text);
  console.log(`已写入补丁（游戏引擎 ${ENGINE}，提交 ${COMMIT.slice(0, 12)}）。旧文件备份为 main.js.bak-${stamp}。`);
} else {
  console.log('插件已是最新补丁状态，没有改动。');
}
console.log('下一步：关掉所有 Claude 会话后重新打开，再运行 `node "%APPDATA%\\npm\\node_modules\\@forgeax\\game\\dist\\main.js" doctor` 核对。');

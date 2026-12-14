/**
 * 模型入库：把 assets/models/ 下的模型文件（.glb / .gltf / .fbx）登记进引擎，并刷新游戏用的索引。
 *
 * 美术交来新模型（或覆盖了旧模型）以后，在项目根目录跑一次：
 *
 *     node tools/models-sync.mjs
 *
 * 它做三件事：
 *  1. 对每个新的 / 改过的模型文件调用引擎的导入命令（`forgeax asset import`），
 *     在模型旁边生成 / 更新 `<文件名>.meta.json`（资产的“身份证”，要和模型一起提交，不要手改）；
 *  2. 读所有的 .meta.json，重新生成 assets/models/imported.generated.ts
 *     （文件 → 场景 / 动画 / 材质的资产编号，游戏代码按它加载）；
 *  3. 打印每个槽位现在是用美术模型还是占位模型，以及缺什么。
 *
 * 选项：
 *   --all     不管新旧，全部重新导入一遍
 *   --check   什么都不写，只检查索引是不是最新的（不是最新的话退出码为 1）
 *
 * 不会打开任何窗口，不会启动预览，不会构建。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODELS = join(ROOT, 'assets', 'models');
const INDEX = join(MODELS, 'imported.generated.ts');
const CLI = join(ROOT, 'node_modules', '@forgeax', 'engine', 'dist', 'bin', 'forgeax.mjs');
const EXTENSIONS = ['.glb', '.gltf', '.fbx'];
const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const importAll = args.has('--all');

const slash = (p) => p.replaceAll('\\', '/');

function findModels(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) findModels(full, out);
    else if (EXTENSIONS.some((ext) => entry.name.toLowerCase().endsWith(ext))) out.push(full);
  }
  return out.sort();
}

/** 需要（重新）导入：没有 meta，或者模型比 meta 新。 */
function needsImport(file) {
  const meta = `${file}.meta.json`;
  if (!existsSync(meta)) return true;
  return statSync(file).mtimeMs > statSync(meta).mtimeMs;
}

function runImport(file) {
  const rel = slash(relative(ROOT, file));
  const result = spawnSync(process.execPath, [CLI, 'asset', 'import', rel, '--root', '.', '--json'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  const line = (result.stdout ?? '').split(/\r?\n/).find((l) => l.trim().startsWith('{')) ?? '';
  let parsed = null;
  try {
    parsed = JSON.parse(line);
  } catch {
    /* 下面按失败处理 */
  }
  if (result.status === 0 && parsed?.ok === true) return { ok: true };
  return { ok: false, error: parsed?.error ?? (result.stderr || result.stdout || `退出码 ${result.status}`).toString().trim().slice(0, 2000) };
}

function readMeta(file) {
  const meta = JSON.parse(readFileSync(`${file}.meta.json`, 'utf8'));
  const subs = Array.isArray(meta.subAssets) ? meta.subAssets : [];
  const byKind = (kind) => subs.filter((s) => s.kind === kind);
  const named = (kind) => {
    const out = {};
    for (const s of byKind(kind)) if (typeof s.name === 'string' && s.name !== '') out[s.name] = s.guid;
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  };
  const scenes = byKind('scene');
  const wanted = meta.importSettings?.defaultSceneIndex ?? 0;
  const scene = scenes.find((s) => s.sourceIndex === wanted) ?? scenes[0];
  return {
    importer: String(meta.importer ?? ''),
    scene: scene?.guid ?? '',
    clips: named('animation-clip'),
    materials: named('material'),
    nodes: [...new Set(meta.importSettings?.diagnostics?.nodeNames ?? [])],
    counts: { meshes: byKind('mesh').length, textures: byKind('texture').length, skeletons: byKind('skeleton').length },
  };
}

function renderIndex(index) {
  const rows = Object.keys(index).sort().map((file) => {
    const m = index[file];
    return `  ${JSON.stringify(file)}: ${JSON.stringify({ importer: m.importer, scene: m.scene, clips: m.clips, materials: m.materials, nodes: m.nodes })},`;
  });
  return [
    '/**',
    ' * 自动生成，不要手改：由 `node tools/models-sync.mjs` 根据 assets/models/ 下各模型的 .meta.json 生成。',
    ' * 内容：模型文件（相对 assets/models/）→ 场景 / 动画片段 / 材质的资产编号，和文件里的节点名。',
    ' * 游戏代码（assets/game/model-registry.ts）按这里的编号加载模型；这里没有的文件 = 还没导入，对应槽位用占位模型。',
    ' */',
    "import type { ImportedIndex } from '../game/model-slots.ts';",
    '',
    'export const IMPORTED_MODELS: ImportedIndex = {',
    ...rows,
    '};',
    '',
  ].join('\n');
}

const files = findModels(MODELS);
const failures = [];
const imported = [];
if (!checkOnly) {
  for (const file of files) {
    if (!importAll && !needsImport(file)) continue;
    const result = runImport(file);
    if (result.ok) imported.push(slash(relative(MODELS, file)));
    else failures.push({ file: slash(relative(MODELS, file)), error: result.error });
  }
}

const index = {};
const summary = [];
for (const file of files) {
  const key = slash(relative(MODELS, file));
  if (!existsSync(`${file}.meta.json`)) {
    summary.push({ file: key, state: '未导入' });
    continue;
  }
  try {
    const m = readMeta(file);
    index[key] = m;
    summary.push({ file: key, state: m.scene === '' ? '导入了但没有场景' : '已导入', clips: Object.keys(m.clips), materials: Object.keys(m.materials), nodes: m.nodes.length, ...m.counts });
  } catch (error) {
    failures.push({ file: key, error: `读 .meta.json 失败：${String(error)}` });
  }
}

const text = renderIndex(index);
const current = existsSync(INDEX) ? readFileSync(INDEX, 'utf8') : '';
const upToDate = current === text;
if (!checkOnly && !upToDate) writeFileSync(INDEX, text);

// 槽位对照（Node 22.18+ / 24 可以直接读 .ts；读不了就跳过，不影响上面的结果）。
let slots = null;
try {
  const slotsModule = await import(pathToFileURL(join(ROOT, 'assets', 'game', 'model-slots.ts')).href);
  const manifestModule = await import(pathToFileURL(join(MODELS, 'manifest.ts')).href);
  slots = slotsModule.slotReport(manifestModule.MODEL_MANIFEST, index);
} catch (error) {
  slots = `（没能读取 manifest.ts：${String(error).slice(0, 200)}）`;
}

console.log(JSON.stringify({ ok: failures.length === 0 && (!checkOnly || upToDate), mode: checkOnly ? 'check' : 'sync', files: summary, importedNow: imported, indexUpToDate: checkOnly ? upToDate : true, indexWritten: !checkOnly && !upToDate, failures, slots }, null, 2));
process.exit(failures.length === 0 && (!checkOnly || upToDate) ? 0 : 1);

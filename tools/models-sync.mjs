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
 * 另外每次都会核对每个 .meta.json 能不能过引擎构建时的检查（和构建用的是同一个函数）。
 * 已知的坑：覆盖同名模型、而新文件里网格改了名字时，引擎会把旧网格的“覆盖项”留在 .meta.json 里（sourceOverrides 里的孤儿键）。
 * 导入本身照样报成功，但构建时这个模型会被整个拒收。所以导入完这里会自动清掉孤儿键（输出里的 cleanedOverrides），
 * --check 时发现孤儿键或别的不合格就报失败（failures），不动文件。
 *
 * 选项：
 *   --all     不管新旧，全部重新导入一遍
 *   --check   什么都不写，只检查入库是不是最新的；输出里的 wouldImport = 真跑的话会导入哪些文件。下面任何一种情况退出码为 1：
 *             - 索引和磁盘上的 .meta.json 对不上（indexUpToDate: false）；
 *             - 有该导入却从来没导入过的文件（notImportedYet：例如打开了调试开关却没跑本工具、新模型放进了正式文件夹还没入库）；
 *             - 有模型过不了引擎构建时的检查（failures）。
 *             只是“模型比 .meta.json 新”的不算失败（刚克隆仓库时文件时间是乱的），但会列在 wouldImport 里。
 *
 * 试验区 assets/models/_test/：里面放的是美术原件、返工中间稿、对照件，默认**不入库**（不生成 .meta.json，不进索引，不会被烘进游戏包）。
 * 试验区里的文件只有被点了名才会导入，点名的办法（规则在 assets/game/model-slots.ts 的 planModelSync）：
 *   - 清单 assets/models/manifest.ts 里点了它的名：某个槽位的 file；或者它的调试开关打开了——
 *     debug.probeAsHero 为 true 时的测试小人（debug.probeFile），debug.envProbe 里列着的槽位配的环境试验套件（debug.envProbeFiles）。
 *     开关关着时，这些调试件只是“写在清单里”，不算点名，照样跳过；
 *   - 或者运行时把它写在命令后面，例如：node tools/models-sync.mjs _test/rig_test.glb
 *     （可以写多个；路径相对 assets/models/、相对项目根目录、绝对路径都行）；
 *   - 以前导入过的（旁边已经有 .meta.json）以后会跟着正常更新——“以前导入过”只看旁边有没有 .meta.json。
 *     所以调试件用完要收拾：把开关改回去 → 删掉它的 .meta.json（模型文件留着）→ 再跑一次本工具，它才会从索引和游戏包里出去。
 *     不删的话它一直算“以前导入过”，每次构建都会被烘进游戏包（测试小人多约 18 秒，一个环境试验套件多约 30 秒）。
 * 正式文件夹（characters/ monsters/ props/ env/）不受影响：放进去就会入库。
 *
 * 不会打开任何窗口，不会启动预览，不会构建。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODELS = join(ROOT, 'assets', 'models');
const INDEX = join(MODELS, 'imported.generated.ts');
const CLI = join(ROOT, 'node_modules', '@forgeax', 'engine', 'dist', 'bin', 'forgeax.mjs');
const EXTENSIONS = ['.glb', '.gltf', '.fbx'];
const argv = process.argv.slice(2);
const args = new Set(argv.filter((a) => a.startsWith('--')));
const checkOnly = args.has('--check');
const importAll = args.has('--all');
/** 命令后面点名的文件（用来给试验区 _test/ 里的文件放行）。 */
const namedArgs = argv.filter((a) => !a.startsWith('--'));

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

/** 命令行里点名的文件 → 相对 assets/models/ 的路径；找不到 / 不在 assets/models/ 里的返回 null。 */
function namedKey(arg) {
  for (const base of [MODELS, process.cwd(), ROOT]) {
    const full = isAbsolute(arg) ? arg : resolve(base, arg);
    const rel = slash(relative(MODELS, full));
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && existsSync(full) && statSync(full).isFile()) return rel;
  }
  return null;
}

const files = findModels(MODELS);
const keyOf = (file) => slash(relative(MODELS, file));
const failures = [];
const imported = [];

// 规则和清单（Node 22.18+ / 24 可以直接读 .ts）。入库模式下读不了就不动手：没有规则就分不清试验区里哪些该入库。
let slotsModule = null;
let manifest = null;
let rulesError = '';
try {
  slotsModule = await import(pathToFileURL(join(ROOT, 'assets', 'game', 'model-slots.ts')).href);
  manifest = (await import(pathToFileURL(join(MODELS, 'manifest.ts')).href)).MODEL_MANIFEST;
} catch (error) {
  rulesError = String(error).slice(0, 300);
}

const named = [];
for (const arg of namedArgs) {
  const key = namedKey(arg);
  if (key === null) failures.push({ file: arg, error: '命令后面点名的这个文件找不到（要在 assets/models/ 里；路径可以相对 assets/models/ 或项目根目录）' });
  else named.push(key);
}

let skippedTrial = [];
/** 这一次该导入的文件（--check 时只列出来，不动手）。 */
let planned = [];
/** 该导入、但从来没导入过（没有 .meta.json）的文件：--check 时算不通过（规则见 model-slots.ts 的 neverImported）。 */
let notImportedYet = [];
if (slotsModule !== null && manifest !== null) {
  const candidates = files.map((file) => ({ file: keyOf(file), hasMeta: existsSync(`${file}.meta.json`), newerThanMeta: existsSync(`${file}.meta.json`) && needsImport(file) }));
  const plan = slotsModule.planModelSync(candidates, manifest, { all: importAll, named });
  skippedTrial = [...plan.skippedTrial];
  planned = [...plan.toImport];
  notImportedYet = slotsModule.neverImported(candidates, plan);
  // 点错名字（文件找不到）时一个都不导入，先让人把命令改对。
  if (!checkOnly && failures.length === 0) {
    const wanted = new Set(plan.toImport);
    for (const file of files) {
      if (!wanted.has(keyOf(file))) continue;
      const result = runImport(file);
      if (result.ok) imported.push(keyOf(file));
      else failures.push({ file: keyOf(file), error: result.error });
    }
  }
} else if (!checkOnly) {
  failures.push({ file: 'assets/models/manifest.ts', error: `读不了清单或规则，什么都没有导入（需要 Node 22.18 以上，并且 manifest.ts 没写错）：${rulesError}` });
}
const skipped = new Set(skippedTrial);

// 引擎构建时对登记文件做的那道检查（读不到这个函数时只做孤儿键的检查）。
let validateProducerContract = null;
try {
  validateProducerContract = (await import('@forgeax/engine/pack')).validateProducerContract ?? null;
} catch {
  /* 下面只查孤儿键 */
}
/** 清掉了孤儿键的登记文件（只在入库模式下会有）。 */
const cleanedOverrides = [];

/** 核对一个登记文件；入库模式下顺手清掉孤儿键。返回 null = 合格，否则是一句说明。 */
function auditMeta(file) {
  const path = `${file}.meta.json`;
  let meta = JSON.parse(readFileSync(path, 'utf8'));
  const stale = slotsModule?.staleSourceOverrideKeys ? slotsModule.staleSourceOverrideKeys(meta) : [];
  if (stale.length > 0) {
    if (checkOnly) return `sourceOverrides 里有过期的键 [${stale.join(', ')}]（旧版本文件留下的，现在的文件里已经没有这些子资产）。构建时引擎会把这个模型整个拒收。跑一次 node tools/models-sync.mjs 会自动清掉`;
    for (const key of stale) delete meta.sourceOverrides[key];
    writeFileSync(path, `${JSON.stringify(meta, null, 2)}\n`);
    cleanedOverrides.push({ file: keyOf(file), removed: stale });
    meta = JSON.parse(readFileSync(path, 'utf8'));
  }
  if (validateProducerContract !== null) {
    const verdict = validateProducerContract(meta);
    if (verdict?.ok !== true) return `引擎构建时会拒收这个登记文件：${verdict?.error?.code ?? '未知原因'}（${String(verdict?.error?.actual ?? '')}）${verdict?.error?.hint ? `；引擎的提示：${verdict.error.hint}` : ''}`;
  }
  return null;
}

const index = {};
const summary = [];
for (const file of files) {
  const key = keyOf(file);
  if (!existsSync(`${file}.meta.json`)) {
    summary.push({ file: key, state: skipped.has(key) ? '试验件，默认不入库（要入库：在清单里点它的名——写成某个槽位的 file，或打开它的调试开关——或者把它写在命令后面）' : '未导入' });
    continue;
  }
  try {
    const problem = auditMeta(file);
    if (problem !== null) failures.push({ file: key, error: problem });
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

// 槽位对照（清单读不了就只给一句说明，不影响上面的结果）。
const slots = slotsModule !== null && manifest !== null ? slotsModule.slotReport(manifest, index) : `（没能读取 manifest.ts：${rulesError.slice(0, 200)}）`;

// --check 通过 = 没有失败项、索引和磁盘一致、没有“该导入却还没导入过”的文件。
const pass = failures.length === 0 && (!checkOnly || (upToDate && notImportedYet.length === 0));
const hint = checkOnly && notImportedYet.length > 0 ? { hint: '有文件该入库但还没入库（见 notImportedYet）：跑一次 node tools/models-sync.mjs；在那之前，用它的槽位在游戏里是占位模型' } : {};
console.log(JSON.stringify({ ok: pass, mode: checkOnly ? 'check' : 'sync', files: summary, importedNow: imported, ...(checkOnly ? { wouldImport: planned, notImportedYet, ...hint } : {}), cleanedOverrides, metaCheck: validateProducerContract !== null ? '引擎的构建检查' : '只查了孤儿键（没读到引擎的检查函数）', skippedTrial, indexUpToDate: checkOnly ? upToDate : true, indexWritten: !checkOnly && !upToDate, failures, slots }, null, 2));
process.exit(pass ? 0 : 1);

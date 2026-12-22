/**
 * 生成环境“试验套件”模型 assets/models/_test/env_probe_*.glb（纯代码生成，不依赖任何外部素材）。
 *
 * 用途：正式的环境套件（env/forest_kit.glb 等，docs/asset-list.md 第 3.5 节）到货之前，
 * 用按规格命名、方块拼的假套件验证“场景摆设读美术模型”这条路。套件里有什么、故意埋了哪些不规范，见 tools/env-probe-kits.mjs。
 *
 * 用法（项目根目录）：
 *   node tools/make-env-probe-glb.mjs            生成全部试验套件（古林、原野、废堡、王座四个）
 *   node tools/make-env-probe-glb.mjs --check    不写文件，只核对磁盘上的文件和现在生成的是不是同样的字节（不一样时退出码 1）
 * 生成出来的 glb 平时不入库（不进索引、不进游戏包）：入了库每次构建都要多烘它，构建会变慢（一个套件多花约 30 秒）。自动测试直接读这些 glb 的字节，不需要入库。
 * 想在游戏里看：按 assets/models/manifest.ts 里 debug.envProbe 旁边写的步骤打开（写上槽位 → 跑 node tools/models-sync.mjs → 构建），
 * 看完按那里写的步骤关掉（改回空 → 删 _test/env_probe_*.glb.meta.json → 再跑一次 models-sync）。
 *
 * 同样的输入永远得到同样的字节（没有时间戳和随机数）。
 * 测试（assets/game/__tests__/env-probe-files.test.ts）会引入这个文件、调 buildEnvProbeGlb 和磁盘上的字节对照，所以它被引入时什么都不做，直接运行才写文件。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV_PROBE_FILES, envProbeKit } from './env-probe-kits.mjs';
import { buildStaticGlb } from './lib/glb-builder.mjs';

// 测试要拿套件的内容改一改再生成（比如把某个节点挪到分组下面），所以把这两个也转出去。
export { ENV_PROBE_FILES, envProbeKit } from './env-probe-kits.mjs';
export { buildStaticGlb } from './lib/glb-builder.mjs';

const MODELS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'models');

/** 一个试验套件的 glb 字节。options 见 env-probe-kits.mjs（只给测试用）。 */
export function buildEnvProbeGlb(kit, options = {}) {
  return buildStaticGlb(envProbeKit(kit, options));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const rows = [];
  let stale = false;
  for (const [kit, file] of Object.entries(ENV_PROBE_FILES)) {
    const out = resolve(MODELS, file);
    const glb = buildEnvProbeGlb(kit);
    const same = existsSync(out) && Buffer.compare(readFileSync(out), glb) === 0;
    if (!same) stale = true;
    if (!check && !same) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, glb);
    }
    rows.push({ kit, file, bytes: glb.length, state: same ? '没有变化' : check ? '和磁盘上的不一样' : '已写入' });
  }
  console.log(JSON.stringify({ ok: !check || !stale, mode: check ? 'check' : 'write', files: rows }, null, 2));
  process.exit(check && stale ? 1 : 0);
}

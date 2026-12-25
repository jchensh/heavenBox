/**
 * 加载一份规则（assets/sim 目录），可以临时改 config.ts 里的数（--set 路径=值），不动源文件。
 *
 * 怎么保证改得到“加载时就换算成步数”的数（冷却、前摇……）：config.ts 不引用别的规则文件，所以先单独加载它、把数改掉，
 * 再加载其余的规则文件——它们换算的时候读到的已经是新数。因此改完才能加载 index.ts，而且一个线程只能用一套改法
 *（模块只算一次）；统计脚本每个线程各加载一次，正好满足。selfcheck.mjs 有核对。
 * 管不到的：config.ts 自己拿别的数算出来的常量（职业三段里没有这种），和不在对象里的单个常量。
 */
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_SIM = fileURLToPath(new URL('../../assets/sim', import.meta.url));

/** 新旧两个值是不是同一种东西：数对数、开关对开关、一样长的列表对列表。 */
function sameShape(a, b) {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameShape(v, b[i]));
  return typeof a === typeof b && typeof a !== 'object' && !Number.isNaN(b);
}

/** 把 ["CLASSES.mist.q.damageMultiplier=2", …] 写进 config，返回改了什么。路径写错、值的种类不对都直接报错，免得白跑一批。 */
export function applySets(config, sets) {
  return sets.map((text) => {
    const [, path, raw] = /^([^=]+)=(.+)$/.exec(text) ?? [];
    if (path === undefined) throw new Error(`--set 要写成 路径=值：${text}`);
    const keys = path.trim().split('.');
    const last = keys.pop();
    let owner = config;
    for (const key of keys) owner = owner !== null && typeof owner === 'object' && Object.hasOwn(owner, key) ? owner[key] : undefined;
    if (owner === undefined || !Object.hasOwn(owner, last)) throw new Error(`config.ts 里没有 ${path}`);
    if (keys.length === 0) throw new Error(`${path} 不在对象里，临时改不了；只能改 CLASSES.mist.q.cooldownSeconds 这样的`);
    const from = owner[last];
    let to = raw;
    try {
      to = JSON.parse(raw);
    } catch {
      // 不是数 / 列表 / 开关，就当成一段文字。
    }
    if (!sameShape(from, to)) throw new Error(`${path} 原来是 ${JSON.stringify(from)}，不能改成 ${raw}`);
    owner[last] = to;
    return { path, from, to };
  });
}

const load = (dir, file) => import(pathToFileURL(resolve(dir, file)).href);

/** 只加载数值（主线程用：查职业名字、提前核对 --set 写得对不对）。 */
export async function loadConfig(dir, sets = []) {
  const config = await load(dir, 'config.ts');
  return { config, changes: applySets(config, sets) };
}

/** 加载整份规则：{ api: index.ts 的导出, config: config.ts 的导出 }。 */
export async function loadSim(dir, sets = []) {
  const { config } = await loadConfig(dir, sets);
  return { api: await load(dir, 'index.ts'), config };
}

/** 报告开头的一行：临时改了哪些数（没改为空串）。 */
export function describeChanges(changes) {
  return changes.length === 0 ? '' : `临时改的数：${changes.map((c) => `${c.path} ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join('；')}\n`;
}

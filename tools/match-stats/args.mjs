/** 两个统计脚本（match-stats.mjs、class-duel.mjs）共用的命令行解析。 */

/** 线程上限：这台机器上常常同时在跑别的东西，不把核占满。默认值更保守，各脚本自己定。 */
export const MAX_WORKERS = 12;

/** 按默认值的类型认参数：开关（false）不带值；列表（[]）后面跟几个收几个，可以写多次；其余的跟一个值。 */
export function parseOptions(argv, defaults) {
  const options = structuredClone(defaults);
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].slice(2);
    if (!argv[i].startsWith('--') || !Object.hasOwn(defaults, name)) throw new Error(`不认识的参数：${argv[i]}`);
    if (defaults[name] === false) options[name] = true;
    else if (Array.isArray(defaults[name])) while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) options[name].push(argv[++i]);
    else if (i + 1 < argv.length) options[name] = argv[++i];
    else throw new Error(`${argv[i]} 后面要跟一个值`);
  }
  options.workers = Math.min(MAX_WORKERS, Math.max(1, Math.floor(Number(options.workers)) || 1));
  return options;
}

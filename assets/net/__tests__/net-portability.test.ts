/**
 * assets/net 能被服务器的 Node 直接读（Node 24 读 .ts 是把类型擦掉，不是编译）：
 *  - 真的拷到一个空目录里用 Node 跑一遍：每个文件都能装载，退出码 0，标准错误里一个字都没有；顺带走几步、发一份底稿和几个补丁；
 *  - 源码检查：不引入引擎、画面层、界面层、Node 自带模块；相对引入都写了 .ts；不用擦不掉的写法（enum、namespace、构造函数参数属性、装饰器）；不碰浏览器的全局对象。
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const NET = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(NET, '..');
const modules = readdirSync(NET).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts')).sort();

describe('assets/net 在纯 Node 里能跑', () => {
  it('文件齐全', () => {
    for (const name of ['net-hash.ts', 'net-input.ts', 'net-mask.ts', 'net-protocol.ts', 'net-replica.ts', 'net-rng-veil.ts', 'net-sync.ts', 'net-view-policy.ts', 'net-view.ts']) expect(modules).toContain(name);
  });

  it('拷到空目录用 Node 直接装载每个文件并跑几步：退出码 0，标准错误是空的', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'royale-net-'));
    try {
      for (const part of ['sim', 'shared', 'net']) {
        cpSync(join(ASSETS, part), join(dir, part), {
          recursive: true,
          filter: (source) => !source.includes('__tests__') && (!/\.[a-z]+$/i.test(source) || source.endsWith('.ts')) && !source.endsWith('.test.ts'),
        });
      }
      const script = `
        const names = ${JSON.stringify(modules)};
        const loaded = {};
        for (const name of names) loaded[name] = await import('./net/' + name);
        const { createMatch, stepMatch } = await import('./sim/match.ts');
        const { createBaseline } = loaded['net-view.ts'];
        const { createTickShare, createViewerSync } = loaded['net-sync.ts'];
        const { createReplica, applyTick } = loaded['net-replica.ts'];
        const { parseClientMessage } = loaded['net-protocol.ts'];
        const { sanitizeInput } = loaded['net-input.ts'];
        const { stateHash } = loaded['net-hash.ts'];
        const { veilRng, rngVeilKeyFromText } = loaded['net-rng-veil.ts'];
        const key = rngVeilKeyFromText('0123456789abcdef'.repeat(4));
        const state = createMatch({ seed: 5, humanCount: 2, classes: 'auto' });
        const baseline = createBaseline(state, 77);
        let share = createTickShare(state, baseline);
        const sync = createViewerSync({ seat: 1, aspect: 1.6, baseline });
        const replica = createReplica(JSON.parse(JSON.stringify(sync.begin(state, share))));
        const message = parseClientMessage('{"t":"in","seq":1,"input":{"moveX":1,"dash":true}}');
        for (let t = 0; t < 120; t++) {
          veilRng(state, key);
          stepMatch(state, [undefined, sanitizeInput(message.input, { lootUid: message.lootUid, looting: state.fighters[1].looting })]);
          share = createTickShare(state, baseline, share);
          const problem = applyTick(replica, JSON.parse(JSON.stringify(sync.tick(state, share))));
          if (problem !== null) throw new Error(problem);
        }
        if (replica.tick !== 120 || replica.fighters[1].x !== state.fighters[1].x) throw new Error('复制品没跟上');
        process.stdout.write('OK ' + names.length + ' ' + stateHash(state));
      `;
      writeFileSync(join(dir, 'main.mjs'), script);
      const run = spawnSync(process.execPath, ['main.mjs'], { cwd: dir, encoding: 'utf8' });
      expect(run.stderr).toBe('');
      expect(run.status).toBe(0);
      expect(run.stdout).toMatch(new RegExp(`^OK ${modules.length} \\d+$`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('源码：只引入 assets/sim 和自己；相对引入都带 .ts；没有擦不掉的写法；不碰浏览器和 Node 的东西', () => {
    for (const name of modules) {
      const source = readFileSync(join(NET, name), 'utf8');
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const imports = [...code.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)].map((m) => m[1]!);
      expect(imports.length, name).toBeGreaterThanOrEqual(0);
      for (const target of imports) {
        expect(target.startsWith('./') || target.startsWith('../sim/'), `${name} 引入了 ${target}`).toBe(true);
        expect(target.endsWith('.ts'), `${name} 引入 ${target} 没写 .ts`).toBe(true);
      }
      expect(code, name).not.toMatch(/\benum\s+\w/);
      expect(code, name).not.toMatch(/\bnamespace\s+\w/);
      expect(code, name).not.toMatch(/\bmodule\s+\w+\s*\{/);
      expect(code, name).not.toMatch(/constructor\s*\([^)]*\b(public|private|protected|readonly)\b/);
      expect(code, name).not.toMatch(/^\s*@\w+/m);
      expect(code, name).not.toMatch(/\bimport\s+\w+\s*=/);
      expect(code, name).not.toMatch(/\b(window|document|navigator|localStorage|WebSocket|require|process|Buffer|__dirname)\b/);
      expect(code, name).not.toMatch(/Math\.random|Date\.now|new Date/);
    }
  });
});

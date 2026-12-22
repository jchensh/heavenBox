/**
 * 着色器文件（.wgsl）不能带 Windows 换行（CR）。
 *
 * 2026-12-22 踩到的：在 Windows 上重新检出仓库，git 把 tree-fade.wgsl 换成了 CRLF，构建照样成功、测试照样全绿，
 * 但运行时报“no definition in scope for identifier”，所有树从画面上消失。根目录的 .gitattributes 把 .wgsl 锁成 LF；
 * 这条测试管住别的来路（编辑器另存、手工拷贝）。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const ASSETS = fileURLToPath(new URL('../../', import.meta.url));

it('assets 下的 .wgsl 都是 Unix 换行，.gitattributes 也锁着', () => {
  const files = readdirSync(ASSETS, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.wgsl'));
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((name) => readFileSync(join(ASSETS, name)).includes(13))).toEqual([]);
  expect(readFileSync(join(ASSETS, '..', '.gitattributes'), 'utf8')).toMatch(/^\*\.wgsl\s+text\s+eol=lf\r?$/m);
});

it('模型索引也锁成 Unix 换行（不锁的话，Windows 上重新检出后 models-sync --check 会误报“索引过期”）', () => {
  expect(readFileSync(join(ASSETS, 'models', 'imported.generated.ts')).includes(13)).toBe(false);
  expect(readFileSync(join(ASSETS, '..', '.gitattributes'), 'utf8')).toMatch(/^assets\/models\/imported\.generated\.ts\s+text\s+eol=lf\r?$/m);
});

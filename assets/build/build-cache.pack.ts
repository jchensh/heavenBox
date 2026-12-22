/**
 * 构建缓存的“开关”：一个什么都不做的构建插件。
 *
 * 为什么要有它：引擎只有在 forge.json 声明了构建根（roots.build）时，才会把每个 GLB 导入、编着色器的结果存进 .forgeax/ddc/build-cache。
 * 没有它，四个模型每次构建都从头编一遍（2026-12-22 实测 65 秒左右）；有了它，模型和着色器没变时这一段只剩几秒。
 * 它不提供任何东西、不改变游戏内容：加它前后的构建产物逐个比过，资源包的内容完全一样。
 *
 * 要注意的三件事：
 * - forge.json#roots.build 的 GUID 由下面的 packageId 和输出键 plugin/build 派生，改了 packageId 就要一起改；
 * - 缓存不进 git：新克隆、新 worktree、改了任何着色器（.wgsl）、重装或改了引擎以后，第一次构建都是“冷”的，要慢得多；
 * - 缓存目录可以放心删，删了只是下一次构建变慢。
 */
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { ok } from '@forgeax/engine/types';

export const build: Plugin = { name: 'tiangong-royale/build-cache', apply() {} };

export default definePack({
  schemaVersion: '2.0.0',
  plugins: true,
  packageId: definePackageId('019fb7ce-6b00-7000-8000-000000000000'),
  build: () => ok({ 'plugin/build': { kind: 'plugin', module: { specifier: './build-cache.pack.ts', export: 'build' } } }),
});

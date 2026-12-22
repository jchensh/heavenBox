/**
 * 构建插件，管两件事：打开构建缓存；把引擎的启动设置（engine-settings.ts）递给引擎。
 *
 * 构建缓存：引擎只有在 forge.json 声明了构建根（roots.build）时，才会把每个 GLB 导入、编着色器的结果存进 .forgeax/ddc/build-cache。
 * 没有它，四个模型每次构建都从头编一遍（2026-12-22 实测 65 秒左右）；有了它，模型和着色器没变时这一段只剩几秒。
 * 光是打开缓存不改变游戏内容：加它前后的构建产物逐个比过，资源包的内容完全一样。
 *
 * 启动设置：引擎规定这类设置只能由构建插件在构建时给出（游戏跑起来以后再设就晚了），所以放在这里递；设了什么、为什么，见 engine-settings.ts。
 *
 * 要注意的三件事：
 * - forge.json#roots.build 的 GUID 由下面的 packageId 和输出键 plugin/build 派生，改了 packageId 就要一起改；
 * - 缓存不进 git：新克隆、新 worktree、改了任何着色器（.wgsl）、重装或改了引擎以后，第一次构建都是“冷”的，要慢得多；
 *   给这个插件加上启动设置的那一次，缓存也整个作废了（只改注释不会）。2026-12-22 四套环境套件都在时，全冷实测约 4 分钟，超过预览工具给的 150 秒——
 *   所以这几种情况要先在命令行构建一次，再叫预览工具；
 * - 缓存目录可以放心删，删了只是下一次构建变慢。
 */
import type {} from '@forgeax/engine/devkit/plugin-build';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { ok } from '@forgeax/engine/types';
import { ENGINE_CONFIGURATION } from './engine-settings.ts';

export const build: Plugin = {
  name: 'tiangong-royale/build-cache',
  provide: ['devkitAppOptions'],
  apply(ctx) {
    ctx.provide('devkitAppOptions', { configuration: ENGINE_CONFIGURATION });
  },
};

export default definePack({
  schemaVersion: '2.0.0',
  plugins: true,
  packageId: definePackageId('019fb7ce-6b00-7000-8000-000000000000'),
  build: () => ok({ 'plugin/build': { kind: 'plugin', module: { specifier: './build-cache.pack.ts', export: 'build' } } }),
});

/**
 * 选职业 PV 的片子从哪来：引擎打包时把 hud.ui.html.meta.json 的 importSettings.resources 里列着的文件一起带上，
 * 运行时用界面实例的 resourceUrl() 换成真正的地址（换职业、加片子两处都要改；hud-ui-source.test.ts 守着）。
 * 整段取下来、自己标成 video/webm 再放：正式构建把它存成 .bin、按“未知文件”发（docs/feedback.md 2026-12-28），
 * 发布到别的服务器时也不用管它认不认 .webm、支不支持分段请求。
 */
import type { ClassId } from '../sim/types.ts';
import type { ClassPvSource } from './class-pv.ts';

export const pvFile = (id: ClassId) => `art/pv-${id}.webm`;

type Resolve = (reference: string) => { ok: true; value: string } | { ok: false; error: unknown };

export function createClassPvSource(resolve: Resolve): ClassPvSource {
  return {
    async load(id, signal) {
      const found = resolve(pvFile(id));
      if (!found.ok) throw found.error;
      const response = await fetch(found.value, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: 'video/webm' }));
    },
    release: (url) => URL.revokeObjectURL(url),
    reducedMotion: () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  };
}

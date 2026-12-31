/**
 * 烬冠之争的前端 HUD 插件（forge.json#roots.frontend 指向这里的 'plugin/host' 输出）。
 *
 * 跑在浏览器页面主线程里（不是引擎 Worker）：
 *  1) 加载 hud.ui.html 这份 UI 资源，挂到 Host 给的 uiRoot 上（不碰 document.body）；
 *  2) 通过 GameHost 的消息端口接收引擎发来的 HudState / HudEvent（格式见 assets/shared/royale-protocol.ts），
 *     更新文字、小地图、头顶标签、飘字、播报和结算界面（hud-view.ts）；
 *  3) 合成音效（sfx.ts）：玩家第一次按键 / 点击后才出声。
 *  镜头是固定俯视角、鼠标不锁定：HUD 整层不拦鼠标（只有“再来一局 / 换职业”、对比窗口的两个按钮、拾取提示条和设置能点；选职业界面开着时整屏归它），点击会落到下面的游戏画面上。
 *  4) 把浏览器的 localStorage 交给 HUD 记“自动分解”的设置和上次选的职业（拿不到就不记）。
 *  5) 局域网对战（网址带 vs=1）要报给服务器的两样页面上的东西也从这里给 HUD：窗口的宽高比、引擎宿主的页面（找页脚的版本号）。
 * 缺 uiRoot 或端口时直接报错，不悄悄跳过。
 */
import type {} from '@forgeax/engine/app';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { definePack, definePackageId } from '@forgeax/engine/pack/source';
import type { Plugin } from '@forgeax/engine/plugin';
import { ok } from '@forgeax/engine/types';
import { mountUi, uiAssetContribution } from '@forgeax/engine/ui';
import type { StorageLike } from './auto-dismantle-setting.ts';
import { followScreenPixels } from './canvas-sharpness.ts';
import { createClassPvSource } from './class-pv-source.ts';
import { installHud } from './hud-view.ts';
import { watchCurtain } from './loading-curtain.ts';
import { createSfx } from './sfx.ts';

/** HUD 在 uiRoot 里的层级（数字越大越靠上）。 */
export const HUD_LAYER = 50;
/** hud.ui.html 的资源 GUID（和 hud.ui.html.meta.json 里的一致）。 */
export const HUD_UI_GUID = '019fb7ce-3600-7000-8000-000000000001';

type WindowLike = {
  location?: { search?: string };
  devicePixelRatio?: number;
  innerWidth?: number;
  innerHeight?: number;
  requestAnimationFrame?: (callback: () => void) => unknown;
  localStorage?: StorageLike;
  sessionStorage?: StorageLike;
  addEventListener?: (type: string, listener: (event: never) => void, options?: unknown) => void;
  removeEventListener?: (type: string, listener: (event: never) => void, options?: unknown) => void;
};

/** 取 localStorage：有些环境（隐私模式、被禁用）一碰就抛错，那就当没有。 */
function safeStorage(win: WindowLike): StorageLike | null {
  try {
    return win.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 取 sessionStorage（局域网对战的口令按标签页记在这里）：同样一碰就抛错的当没有。 */
function safeTabStorage(win: WindowLike): StorageLike | null {
  try {
    return win.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export const ui: Plugin.Object<{ readonly hud: string }> = {
  name: 'tiangong-royale/ui',
  inject: ['assets', 'gameHost'],
  async apply(ctx, config) {
    const host = ctx.gameHost;
    if (host === undefined) throw new Error('tiangong-royale/ui 需要 GameHost');
    const assets = ctx.get('assets') as unknown as AssetRegistry;
    await ctx.effect(async function* () {
      const root = host.uiRoot;
      if (!root) throw new Error('tiangong-royale/ui 需要 GameHost.uiRoot（只能装在画面所在的线程里）');
      // 引擎和界面在同一个页面里时用 presentationPort，引擎在 Worker 里时用 port。
      const port = host.presentationPort ?? host.port;
      if (!port) throw new Error('tiangong-royale/ui 需要 GameHost.port 来接收 HUD 消息');

      const lease = assets.installDecoder(uiAssetContribution.kind, uiAssetContribution.decoder);
      yield () => lease.dispose();
      const loaded = await assets.load(config.hud, uiAssetContribution.kind);
      if (!loaded.ok) throw loaded.error;
      const handle = loaded.value;
      yield () => assets.release(handle).unwrap();

      const mounted = mountUi(assets.read(handle).unwrap(), { root, layer: HUD_LAYER });
      if (!mounted.ok) throw mounted.error;
      const instance = mounted.value;
      yield () => instance.dispose();
      const shadow = instance.host.shadowRoot;
      if (!shadow) throw new Error('tiangong-royale/ui：挂上的 UI 没有可访问的 ShadowRoot');

      const win = globalThis as unknown as WindowLike;
      yield followScreenPixels((root as { ownerDocument?: Document | null }).ownerDocument?.querySelector?.('canvas'), win as never);
      const keyTarget = typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function'
        ? { addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win) }
        : undefined;
      const sfx = createSfx(keyTarget as never);
      yield () => sfx.dispose();
      const hud = installHud(shadow, port, {
        search: win.location?.search ?? '',
        keyTarget,
        devicePixelRatio: win.devicePixelRatio ?? 1,
        sfx,
        requestFrame: typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : undefined,
        storage: safeStorage(win),
        tabStorage: safeTabStorage(win),
        pvSource: createClassPvSource((reference) => instance.resourceUrl(reference)),
        curtain: watchCurtain((root as { ownerDocument?: Document | null }).ownerDocument),
        aspect: () => (win.innerWidth ?? Number.NaN) / (win.innerHeight ?? Number.NaN),
        hostDocument: (root as { ownerDocument?: Document | null }).ownerDocument,
      });
      yield () => hud.dispose();
    }, 'tiangong-royale/ui');
  },
};

export default definePack({
  schemaVersion: '2.0.0', plugins: true,
  packageId: definePackageId('019fb7ce-3d00-7000-8000-000000000000'),
  build: () => ok({
    'plugin/host': {
      kind: 'plugin',
      module: { specifier: './ui.pack.ts', export: 'ui' },
      config: { hud: { $asset: '019fb7ce-3600-7000-8000-000000000001' } },
    },
  }),
});

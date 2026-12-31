/**
 * 局域网对战：进房间时发给引擎的那一条 'net-join'（页面打开后只发一次，见 hud-view.ts）。三样东西都是页面这边才知道的：
 *  - 名字：网址的 name 参数 → 浏览器里存的 → 空串（空串由服务器起名）；
 *  - 宽高比：当时窗口的宽 ÷ 高，服务器按它算“这个人的屏幕能看多远”；拿不到就按 16:9；
 *  - 版本号：引擎宿主在页脚打的那一行“Game a808b5226c72 | Engine …”里的 12 位十六进制，服务器拿它核对两边是不是同一版；找不到是空串。
 *  - 口令：这个标签页上一次进房间时服务器给的（net-token.ts）；有就带上，对局中刷新页面还是自己那个座位。没存过就不带这个字段。
 * 找版本号只读不写，页面长得不一样、被拦着不让读，都当没找到，绝不抛错。
 */
import type { HudCommand } from '../shared/royale-protocol.ts';
import type { StorageLike } from './auto-dismantle-setting.ts';
import { loadName } from './net-setting.ts';
import { loadToken } from './net-token.ts';
import { parseNameOption } from './url-options.ts';

export type NetJoinCommand = Extract<HudCommand, { kind: 'net-join' }>;

/** 引擎宿主页脚那个元素的 id（成品首页里是 <div id="forgeax-status">Game … | Engine … | Render FPS …</div>）。 */
export const BUILD_STAMP_ID = 'forgeax-status';
/** 和 tools/play-publish.mjs 读成品首页用的是同一条规则。 */
const BUILD_STAMP = /Game\D{0,40}([0-9a-f]{12})/;
/** 拿不到窗口大小时报的宽高比。 */
export const DEFAULT_ASPECT = 16 / 9;

interface TextNode {
  readonly textContent?: string | null;
}
/** 找版本号要用到的那一点点页面接口。 */
export interface BuildStampSource {
  getElementById?(id: string): TextNode | null;
  readonly body?: TextNode | null;
}

/** 页脚里的 12 位版本号；找不到、读的时候出错都是空串。先看页脚那个元素，没有再在整页的字里找。 */
export function findBuildStamp(doc: BuildStampSource | null | undefined): string {
  try {
    const footer = doc?.getElementById?.(BUILD_STAMP_ID)?.textContent;
    const inFooter = typeof footer === 'string' ? BUILD_STAMP.exec(footer) : null;
    if (inFooter) return inFooter[1]!;
    const page = doc?.body?.textContent;
    return (typeof page === 'string' ? BUILD_STAMP.exec(page)?.[1] : undefined) ?? '';
  } catch {
    return '';
  }
}

/** 宽 ÷ 高；不是正的有限数就按 16:9。保留三位小数。 */
export function safeAspect(read: (() => number) | undefined): number {
  let value = Number.NaN;
  try {
    value = read?.() ?? Number.NaN;
  } catch {
    value = Number.NaN;
  }
  return Math.round((Number.isFinite(value) && value > 0 ? value : DEFAULT_ASPECT) * 1000) / 1000;
}

/** 组装 'net-join'。search = 页面网址的 query；aspect = 现读的窗口宽高比；tabStorage = 这个标签页的 sessionStorage（存口令的地方）。 */
export function netJoinCommand(
  search: string, storage: StorageLike | null | undefined, aspect: (() => number) | undefined, doc: BuildStampSource | null | undefined,
  tabStorage?: StorageLike | null,
): NetJoinCommand {
  const token = loadToken(tabStorage);
  return {
    type: 'br-command', kind: 'net-join',
    name: parseNameOption(search) || loadName(storage),
    aspect: safeAspect(aspect),
    build: findBuildStamp(doc),
    ...(token === '' ? {} : { token }),
  };
}

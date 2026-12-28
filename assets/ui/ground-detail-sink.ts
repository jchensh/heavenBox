/**
 * 对比地表细节的调试模式（?ground=…，默认关，见 shared/ground-detail-message.ts）：在页面上挂一个 window.__brGroundDetail，
 * 量帧率的工具 tools/fps-ab.mjs 用它在同一个页面里来回切“旧画法 / 新画法”（写法和网址参数一样：'old'、'1'、'0.5'……）。
 * 只在网址带 ground= 时才挂，平时页面上没有这个名字。
 */
import { parseGroundDetail, type GroundDetailMessage } from '../shared/ground-detail-message.ts';

/** 页面上的函数名（工具那头写的是同一个名字，改一处要改两处）。 */
export const GROUND_DETAIL_GLOBAL = '__brGroundDetail';

export function installGroundDetailSwitch(send: (message: GroundDetailMessage) => void, target: Record<string, unknown> = globalThis as Record<string, unknown>): void {
  target[GROUND_DETAIL_GLOBAL] = (value: unknown) => {
    const message = parseGroundDetail(`?ground=${encodeURIComponent(String(value))}`);
    if (message !== null) send(message);
    return message !== null;
  };
}

/**
 * 量画面的调试模式（?probe=1，默认关，见 shared/probe-message.ts）：把引擎报来的“谁在屏幕的哪里”原样放到页面上，
 * 量数工具 tools/readability.mjs 用无界面 Chrome 从 window.__brProbe 读；另挂一个 window.__brProbeHold 给它在截图时叫对局停住。
 * 都只在网址带 probe=1 时才会被调用，平时页面上没有这两个名字。
 */
import type { ProbeReport } from '../shared/probe-message.ts';

/** 页面上的变量名（工具那头写的是同一个名字，改一处要改两处）。 */
export const PROBE_GLOBAL = '__brProbe';

/** 页面上的函数名：量数工具截图前调 window.__brProbeHold(true) 让对局停住，拍完调 (false) 接着走。 */
export const PROBE_HOLD_GLOBAL = '__brProbeHold';

export function installProbeHold(send: (hold: boolean) => void, target: Record<string, unknown> = globalThis as Record<string, unknown>): void {
  target[PROBE_HOLD_GLOBAL] = (hold: unknown) => send(hold === true);
}

export function publishProbe(report: ProbeReport, target: Record<string, unknown> = globalThis as Record<string, unknown>): void {
  target[PROBE_GLOBAL] = report;
}

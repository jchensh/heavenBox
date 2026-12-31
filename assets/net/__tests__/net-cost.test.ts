/**
 * 花多少：八个人都连着时，服务器每一步给所有人算补丁要多久、每人每步发多少字节、开局的底稿多大。
 * 量出来的数会打印出来（[net-cost] 开头的那几行）。上限给得很松，只为了抓“突然慢了十倍”这种事。
 */
import { describe, expect, it } from 'vitest';
import type { NetPatch } from '../net-protocol.ts';
import { createTickShare, createViewerSync } from '../net-sync.ts';
import { NEAR, createBaseline } from '../net-view.ts';
import { newMatch, runTo, stepScripted } from './net-fixtures.ts';

const ASPECTS = [16 / 9, 2.4, 16 / 10, 21 / 9];
/** 八个人合起来，一步最多平均这么多毫秒（一步的预算是 16.7 毫秒，规则自己用掉不到 0.1）。 */
const BUDGET_MS = 6;
const BASE_LIMIT = 400_000;

describe('八个人同时看', () => {
  it('每一步算补丁的时间、每人每步的字节数、底稿的大小', { timeout: 60_000 }, () => {
    const state = newMatch(20261231);
    const baseline = createBaseline(state, 8088);
    const lines: string[] = [];
    for (const from of [3600, 10800]) {
      runTo(state, from);
      let share = createTickShare(state, baseline);
      const viewers = [0, 1, 2, 3, 4, 5, 6, 7].map((seat) => createViewerSync({ seat, aspect: ASPECTS[seat % ASPECTS.length]!, baseline }));
      const beginStart = performance.now();
      const bases = viewers.map((v) => v.begin(state, share));
      const beginMs = (performance.now() - beginStart) / viewers.length;
      const baseBytes = bases.map((b) => JSON.stringify(b).length);
      for (const bytes of baseBytes) expect(bytes).toBeLessThan(BASE_LIMIT);

      // 先走 200 步热身（让 JS 引擎把代码编译好），再量 1800 步（半分钟）。
      const patches: NetPatch[] = [];
      for (let t = 0; t < 200; t++) {
        stepScripted(state);
        share = createTickShare(state, baseline, share);
        for (const v of viewers) JSON.stringify(v.tick(state, share));
      }
      let syncMs = 0;
      let textMs = 0;
      let worstMs = 0;
      let bytes = 0;
      let worstBytes = 0;
      let nearMonsters = 0;
      const steps = 1800;
      for (let t = 0; t < steps; t++) {
        stepScripted(state);
        const a = performance.now();
        share = createTickShare(state, baseline, share);
        patches.length = 0;
        for (const v of viewers) patches.push(v.tick(state, share));
        const b = performance.now();
        for (const patch of patches) {
          const size = JSON.stringify(patch).length;
          bytes += size;
          if (size > worstBytes) worstBytes = size;
        }
        const c = performance.now();
        syncMs += b - a;
        textMs += c - b;
        if (b - a > worstMs) worstMs = b - a;
        if (t % 300 === 0) for (const v of viewers) for (const tier of v.tiers.monsters) if (tier >= NEAR) nearMonsters++;
      }
      const meanSync = syncMs / steps;
      const meanText = textMs / steps;
      const perViewer = bytes / steps / viewers.length;
      lines.push(
        `[net-cost] 从第 ${from} 步起的 ${steps} 步，8 个人：算补丁平均 ${meanSync.toFixed(3)} 毫秒 / 步（最慢的一步 ${worstMs.toFixed(2)}），` +
        `转成文字另加 ${meanText.toFixed(3)} 毫秒 / 步；每人每步平均 ${Math.round(perViewer)} 字节（约 ${(perViewer * 60 / 1000).toFixed(1)} KB / 秒，最大的一包 ${worstBytes} 字节）；` +
        `底稿 ${Math.round(Math.min(...baseBytes) / 1000)}～${Math.round(Math.max(...baseBytes) / 1000)} KB，算一份 ${beginMs.toFixed(2)} 毫秒；` +
        `每人视野里平均 ${Math.round(nearMonsters / 6 / viewers.length)} 只怪，活着 ${state.fighters.filter((f) => f.alive).length} 人\n`,
      );
      expect(meanSync + meanText).toBeLessThan(BUDGET_MS);
      // 一个人一秒不该超过 150 KB（方案里估的上限）。
      expect(perViewer * 60).toBeLessThan(150_000);
    }
    process.stdout.write(lines.join(''));
  });
});

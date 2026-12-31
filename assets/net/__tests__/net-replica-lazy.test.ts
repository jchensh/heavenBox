/**
 * 复制品不变量，第二遍：远处用默认的更新间隔（角色 4 步、怪 30 步）。
 * 远处的位置允许晚，但不能晚过间隔；别的仍然每一步逐字段相等。这一局打到结束，再多发 150 步看镜头换到冠军身上。
 * 逐步核对的办法写在 replica-harness.ts 开头。
 */
import { describe, expect, it } from 'vitest';
import { replicaFocus } from '../net-replica.ts';
import { FAR_REFRESH_TICKS } from '../net-view-policy.ts';
import { harness } from './replica-harness.ts';

describe('远处隔一会儿才更新时，复制品仍然对', () => {
  it('另一局打到结束再多发 150 步，远处用默认的间隔：位置不会旧过间隔，别的逐字段相等；结束后镜头都到冠军身上', { timeout: 120_000 }, () => {
    const h = harness(7, { fighter: FAR_REFRESH_TICKS.fighter, monster: FAR_REFRESH_TICKS.monster });
    while (h.state.phase === 'running' && h.state.tick < 54000) h.advance(h.state.tick < 200);
    expect(h.state.phase).toBe('finished');
    for (let after = 1; after <= 150; after++) h.advance(after % 50 === 0, after);
    for (const w of h.watchers) {
      expect(replicaFocus(w.replica)).toBe(h.state.winnerId);
      expect(w.replica.winnerId).toBe(h.state.winnerId);
      expect(w.replica.phase).toBe('finished');
    }
    process.stdout.write(
      `[net-replica] 默认间隔的一局：${h.counts.ticks} 步 × 3 人，补丁平均 ${Math.round(h.counts.patchBytes / h.counts.ticks / 3)} 字节 / 人 / 步，` +
      `核对时碰到“远处位置还没更新”${h.counts.staleSeen} 次（都没超过间隔）\n`,
    );
    // 间隔确实起了作用（否则这一遍和上一遍没区别）。
    expect(h.counts.staleSeen).toBeGreaterThan(1000);
  });

});

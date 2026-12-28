/**
 * 键盘移动的手感，走完整的一条路：假键盘 → 根插件（royale.pack.ts）→ 对局驱动 → 模拟。
 * 三块逻辑各自的细节在 move-keys / move-steer / move-assist / move-feel 的测试里，这里只核“真的接上了”。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MOVE_FEEL_DEFAULT } from '../move-feel.ts';
import { disposeHarnesses, install } from './royale-harness.ts';

afterEach(disposeHarnesses);

describe('键盘移动的手感（整机）', () => {
  it('默认档位在这个分支上是“顺滑＋对准”；收到 move-feel 命令就换档', async () => {
    const h = install();
    await h.frame(2);
    expect(h.read().moveFeel).toBe(MOVE_FEEL_DEFAULT);
    h.send({ type: 'br-command', kind: 'move-feel', value: 0 });
    await h.frame(2);
    expect(h.read().moveFeel).toBe(0);
  });

  it('A 还按着就按了 D：经典档人站住不动，顺滑档立刻往右走', async () => {
    const walked = async (feel: number): Promise<number> => {
      const h = install();
      h.send({ type: 'br-command', kind: 'move-feel', value: feel });
      await h.frame(2);
      h.keyboard.down.add('KeyA');
      h.keyboard.pressed.add('KeyA');
      await h.frame(1);
      h.keyboard.pressed.clear();
      await h.frame(5);
      const before = h.read().self.x;
      h.keyboard.down.add('KeyD');
      h.keyboard.pressed.add('KeyD');
      await h.frame(1);
      h.keyboard.pressed.clear();
      await h.frame(30);
      return h.read().self.x - before;
    };
    // D = 屏幕右 = 世界 -X。
    expect(Math.abs(await walked(0))).toBeLessThan(0.3);
    expect(await walked(1)).toBeLessThan(-2);
  });
});

/**
 * “一击必杀!”小字：一刀秒掉怪物时，在它死的位置冒一下（比伤害数字小，不抢眼）。
 * 和伤害飘字共用同一个全屏图层，节点固定几个轮流复用。
 */
import { setStyle, setText } from './dom-util.ts';
import { ONE_HIT_TEXT } from './kill-streak.ts';

export const KILL_POP_COUNT = 8;

export interface KillPopView {
  /** sx / sy：屏幕位置 0～1。 */
  show(sx: number, sy: number): void;
  clear(): void;
}

export function createKillPopView(layer: HTMLElement): KillPopView {
  const doc = layer.ownerDocument!;
  const nodes: HTMLElement[] = [];
  let next = 0;
  return {
    show(sx, sy) {
      const index = next++ % KILL_POP_COUNT;
      let node = nodes[index];
      if (!node) {
        node = doc.createElement('span');
        setText(node, ONE_HIT_TEXT);
        nodes[index] = node;
        layer.append(node);
      }
      node.className = `kill-pop ${node.classList.contains('oa') ? 'ob' : 'oa'}`;
      setStyle(node, 'left', `${(sx * 100).toFixed(2)}%`);
      setStyle(node, 'top', `${(sy * 100).toFixed(2)}%`);
    },
    clear() {
      for (const node of nodes) if (node) node.className = 'kill-pop';
    },
  };
}

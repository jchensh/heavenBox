/**
 * 告诉引擎“鼠标指针现在在不在能点的界面上”（HudCommand 'ui-pointer'）。
 * 为什么需要：按住鼠标左键 = 朝指针走；不告诉引擎的话，点一下“替换”按钮，人就走开把对比窗口关了。
 * 规则：任何一个能点的区域被指针压着 → 发 1；全都离开了 → 发 0；只在变化时发。
 * 区域自己消失（窗口关了、按钮藏起来）时浏览器不一定给 pointerleave，所以视图要主动调 release。
 */
export interface UiPointerTracker {
  /** 指针进了某个区域。 */
  enter(region: string): void;
  /** 指针离开了某个区域，或者这个区域消失了。 */
  leave(region: string): void;
  /** 新的一局：引擎那边已经复位成 0；如果指针其实还压在某个区域上（比如设置按钮），补发一条 1。 */
  resync(): void;
  readonly over: boolean;
}

export function createUiPointerTracker(send: (over: 0 | 1) => void): UiPointerTracker {
  const regions = new Set<string>();
  return {
    enter(region) {
      const was = regions.size > 0;
      regions.add(region);
      if (!was) send(1);
    },
    leave(region) {
      if (!regions.delete(region)) return;
      if (regions.size === 0) send(0);
    },
    resync() {
      if (regions.size > 0) send(1);
    },
    get over() {
      return regions.size > 0;
    },
  };
}

interface Hoverable {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/** 把一个元素登记成“能点的区域”；返回解除登记的函数。 */
export function trackHover(tracker: UiPointerTracker, region: string, el: Hoverable): () => void {
  const onEnter = () => tracker.enter(region);
  const onLeave = () => tracker.leave(region);
  el.addEventListener('pointerenter', onEnter);
  el.addEventListener('pointerleave', onLeave);
  return () => {
    el.removeEventListener('pointerenter', onEnter);
    el.removeEventListener('pointerleave', onLeave);
    tracker.leave(region);
  };
}

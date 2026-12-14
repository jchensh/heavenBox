/** “指针在不在能点的界面上”的通知：只在变化时发，区域消失要补发 0。 */
import { describe, expect, it } from 'vitest';
import { createUiPointerTracker, trackHover } from '../ui-pointer.ts';
import { FakeElement } from './fake-dom.ts';

describe('ui-pointer', () => {
  it('进第一个区域发 1，全部离开才发 0；重复进出不重复发', () => {
    const sent: number[] = [];
    const t = createUiPointerTracker((over) => sent.push(over));
    t.enter('a');
    t.enter('a');
    t.enter('b');
    expect(sent).toEqual([1]);
    t.leave('a');
    expect(sent).toEqual([1]);
    expect(t.over).toBe(true);
    t.leave('b');
    t.leave('b');
    expect(sent).toEqual([1, 0]);
    expect(t.over).toBe(false);
  });
  it('离开一个没进过的区域：什么都不发', () => {
    const sent: number[] = [];
    createUiPointerTracker((over) => sent.push(over)).leave('x');
    expect(sent).toEqual([]);
  });
  it('新的一局补发：指针还压着就再发一条 1，否则不发', () => {
    const sent: number[] = [];
    const t = createUiPointerTracker((over) => sent.push(over));
    t.resync();
    expect(sent).toEqual([]);
    t.enter('settings-btn');
    t.resync();
    expect(sent).toEqual([1, 1]);
  });
  it('trackHover：听 pointerenter / pointerleave；解除时如果还压着就补发 0', () => {
    const sent: number[] = [];
    const t = createUiPointerTracker((over) => sent.push(over));
    const el = new FakeElement('button');
    const off = trackHover(t, 'btn', el);
    el.dispatch('pointerenter');
    el.dispatch('pointerleave');
    el.dispatch('pointerenter');
    expect(sent).toEqual([1, 0, 1]);
    off();
    expect(sent).toEqual([1, 0, 1, 0]);
    expect(el.listenerCount).toBe(0);
  });
});

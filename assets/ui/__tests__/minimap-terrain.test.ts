/** 小地图的地形底图，HUD 这一头：只在画得了的地方要一次图，收到以后垫在怪物点和圈线下面。引擎那一头见 game/__tests__/world-views.test.ts。 */
import { describe, expect, it } from 'vitest';
import { createGeo, createMinimapView, drawMinimap } from '../minimap.ts';
import { asEl, createFakeContext, FakeElement } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const sheet = { fake: 'terrain' } as unknown as CanvasImageSource;

describe('小地图的地形底图（HUD）', () => {
  it('整张图正好盖住地图圆，画在怪物点、圈线、玩家箭头之前；没收到时一次都不画', () => {
    const { ctx, calls } = createFakeContext();
    const geo = createGeo(208, 300, 0, 4);
    drawMinimap(ctx, geo, makeState(), 1, null, sheet);
    const at = calls.findIndex((c) => c.name === 'drawImage');
    // 可用半径 100 像素：左上角 (4, 4)，边长 200。
    expect(calls[at]!.args[0]).toBe(sheet);
    (calls[at]!.args.slice(1) as number[]).forEach((v, i) => expect(v).toBeCloseTo([4, 4, 200, 200][i]!, 6));
    expect(calls.filter((c) => c.name === 'drawImage')).toHaveLength(1);
    // 圈线（虚线）和自己的箭头都在它后面画。
    const after = calls.slice(at + 1).map((c) => c.name);
    expect(after).toContain('setLineDash');
    expect(after).toContain('fill');
    const plain = createFakeContext();
    drawMinimap(plain.ctx, geo, makeState(), 1);
    expect(plain.calls.some((c) => c.name === 'drawImage')).toBe(false);
  });

  it('画不了像素的地方（测试环境、拿不到画布）不去要图，也不报错', () => {
    const host = new FakeElement();
    Object.assign(host, { clientWidth: 196, clientHeight: 196 });
    const view = createMinimapView(asEl(host), 1)!;
    expect(view.wantsTerrain).toBe(false);
    view.setTerrain({ type: 'br-minimap', kind: 'terrain', size: 2, pixels: new Uint8ClampedArray(16) });
    view.draw(makeState());
  });
});

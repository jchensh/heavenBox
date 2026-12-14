import { describe, expect, it } from 'vitest';
import { arrowPoints, createGeo, createMinimapView, drawMinimap, minimapScale, monsterDotStyle, worldToMinimap, yawToMinimapDir } from '../minimap.ts';
import { asEl, createFakeContext, FakeElement } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const near = (a: readonly number[], b: readonly number[]) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));
};

describe('小地图坐标换算', () => {
  const geo = createGeo(208, 300, 0, 4); // 可用半径 100 像素 → 每 3 米 1 像素
  it('比例：地图半径正好贴到留边', () => {
    expect(minimapScale(geo)).toBeCloseTo(100 / 300, 9);
  });
  it('地图中心在画布正中', () => {
    near(worldToMinimap(geo, 0, 0), [104, 104]);
  });
  it('默认 +Z 朝上；右手系里面朝 +Z 时 +X 在左边', () => {
    near(worldToMinimap(geo, 0, 300), [104, 4]);
    near(worldToMinimap(geo, 0, -300), [104, 204]);
    near(worldToMinimap(geo, 300, 0), [4, 104]);
    near(worldToMinimap(geo, -150, 0), [154, 104]);
  });
  it('heading = 镜头朝向时，镜头前方在上、右边在右', () => {
    // 镜头朝 +X（yaw = π/2）：+X 在上；此时右手边是 +Z
    const rotated = createGeo(208, 300, Math.PI / 2, 4);
    near(worldToMinimap(rotated, 300, 0), [104, 4]);
    near(worldToMinimap(rotated, 0, 300), [204, 104]);
  });
  it('朝向 → 屏幕方向', () => {
    near(yawToMinimapDir(geo, 0), [0, -1]);
    near(yawToMinimapDir(geo, Math.PI), [0, 1]);
    near(yawToMinimapDir(geo, Math.PI / 2), [-1, 0]);
    // 和 worldToMinimap 一致：朝 yaw 走一步，屏幕上就是往这个方向动
    const yaw = 0.7;
    const [ax, ay] = worldToMinimap(geo, 10, 20);
    const [bx, by] = worldToMinimap(geo, 10 + Math.sin(yaw) * 3, 20 + Math.cos(yaw) * 3);
    const [dx, dy] = yawToMinimapDir(geo, yaw);
    near([bx - ax, by - ay], [dx, dy]);
  });
  it('箭头尖朝面向', () => {
    const pts = arrowPoints(geo, 0, 0, 0, 10);
    near(pts[0]!, [104, 94]);
    expect(pts[1]![1]).toBeGreaterThan(104);
    expect(pts[2]![1]).toBeGreaterThan(104);
    expect(pts[1]![0] + pts[2]![0]).toBeCloseTo(208, 6);
  });
  it('怪物点：档位越高越大，越界的档位取边界', () => {
    expect(monsterDotStyle(1).radius).toBeLessThan(monsterDotStyle(2).radius);
    expect(monsterDotStyle(3).radius).toBeLessThan(monsterDotStyle(4).radius);
    expect(monsterDotStyle(0)).toBe(monsterDotStyle(1));
    expect(monsterDotStyle(9)).toBe(monsterDotStyle(4));
  });
});

describe('小地图绘制', () => {
  it('画出安全区（白实线）、下一圈（虚线）、凋零风暴挖洞、红点、品质色掉落、首领菱形和自己的箭头', () => {
    const { ctx, calls } = createFakeContext();
    const geo = createGeo(208, 300, 0, 4);
    const state = makeState({
      circle: { radius: 240, toRadius: 186 },
      minimap: { fighters: [30, 60, 500, -90, 0, 800], monsters: [0, 0, 4, 150, 0, 1], loot: [10, 10, 3] },
    });
    drawMinimap(ctx, geo, state, 1);
    const names = calls.map((c) => c.name);
    expect(names[0]).toBe('clearRect');
    expect(calls.some((c) => c.name === 'fill' && c.args[0] === 'evenodd')).toBe(true);
    expect(calls.filter((c) => c.name === 'setLineDash')).toHaveLength(2);
    const strokes = calls.filter((c) => c.name === 'set:strokeStyle').map((c) => c.args[0]);
    expect(strokes).toContain('#ffffff');
    const fills = calls.filter((c) => c.name === 'set:fillStyle').map((c) => c.args[0]);
    expect(fills.filter((f) => f === '#ff3b3b')).toHaveLength(2);
    expect(fills).toContain('#b455ff');
    expect(fills).toContain('#ff8a2a');
    expect(fills.at(-1)).toBe('#4de1ff');
    // 安全区半径 240 米 → 80 像素
    expect(calls.some((c) => c.name === 'arc' && Math.abs((c.args[2] as number) - 80) < 1e-6)).toBe(true);
    // 下一圈 186 米 → 62 像素
    expect(calls.some((c) => c.name === 'arc' && Math.abs((c.args[2] as number) - 62) < 1e-6)).toBe(true);
  });
  it('最后一圈缩到 0：不画虚线圈，画圆心标记；自己死了箭头变灰', () => {
    const { ctx, calls } = createFakeContext();
    drawMinimap(ctx, createGeo(208, 300), makeState({ circle: { radius: 20, toRadius: 0 }, self: { alive: false } }), 1);
    expect(calls.filter((c) => c.name === 'setLineDash')).toHaveLength(0);
    expect(calls.filter((c) => c.name === 'set:fillStyle').at(-1)?.args[0]).toBe('#8a93a6');
  });
  it('createMinimapView：在占位元素里运行时创建 canvas，按占位大小 × 像素比定尺寸', () => {
    const host = new FakeElement();
    Object.assign(host, { clientWidth: 196, clientHeight: 196 });
    const view = createMinimapView(asEl(host), 2);
    expect(view).not.toBeNull();
    const canvas = host.children[0]!;
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas.attrs.get('aria-hidden')).toBe('true');
    expect([canvas.width, canvas.height]).toEqual([392, 392]);
    view!.draw(makeState());
    expect(canvas.drawing.calls.length).toBeGreaterThan(10);
  });
});

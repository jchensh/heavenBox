import { describe, expect, it } from 'vitest';
import { LabelPool } from '../label-pool.ts';
import { createLabelsView, labelClassName, labelKey, labelTransform, monsterLabelName, monsterTierClass } from '../labels-view.ts';
import { asEl, FakeElement } from './fake-dom.ts';
import { BOSS_TIER } from '../../sim/config.ts';
import { makeLabel } from './fixtures.ts';

describe('标签节点池', () => {
  const setup = () => {
    const released: number[] = [];
    let n = 0;
    const pool = new LabelPool<number>({ create: () => ++n, release: (node) => released.push(node) });
    return { pool, released };
  };
  it('同一个 key 每帧拿到同一个节点', () => {
    const { pool } = setup();
    const a = pool.acquire('fighter:1');
    pool.endFrame();
    const b = pool.acquire('fighter:1');
    expect(a).toEqual({ node: 1, fresh: true });
    expect(b).toEqual({ node: 1, fresh: false });
    expect(pool.createdCount).toBe(1);
  });
  it('这一帧没用到的节点被收回，下次给别的 key 复用（不新建）', () => {
    const { pool, released } = setup();
    pool.acquire('a');
    pool.acquire('b');
    expect(pool.endFrame()).toBe(0);
    pool.acquire('a');
    expect(pool.endFrame()).toBe(1);
    expect(released).toEqual([2]);
    expect([pool.activeCount, pool.freeCount]).toEqual([1, 1]);
    pool.acquire('a');
    expect(pool.acquire('c')).toEqual({ node: 2, fresh: true });
    pool.endFrame();
    expect(pool.createdCount).toBe(2);
  });
  it('同一帧里同一个 key 拿两次是同一个节点', () => {
    const { pool } = setup();
    expect(pool.acquire('a').node).toBe(pool.acquire('a').node);
  });
  it('retainOnly：先收回不要的，新 key 直接复用刚空出来的节点', () => {
    const { pool } = setup();
    pool.acquire('a');
    pool.endFrame();
    expect(pool.retainOnly(new Set(['b']))).toBe(1);
    expect(pool.acquire('b')).toEqual({ node: 1, fresh: true });
    pool.endFrame();
    expect(pool.createdCount).toBe(1);
  });
  it('clear 全部收回', () => {
    const { pool, released } = setup();
    pool.acquire('a');
    pool.acquire('b');
    pool.endFrame();
    pool.clear();
    expect(released.sort()).toEqual([1, 2]);
    expect([pool.activeCount, pool.freeCount]).toEqual([0, 2]);
  });
});

describe('标签的类名和位置（纯函数）', () => {
  it('小怪和精英只留细血条（mini）；首领 / 当前目标带名字', () => {
    expect(labelClassName(makeLabel({ kind: 'monster', power: 1 }), 1000, false)).toBe('label monster tier-1 mini');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 3 }), 1000, false)).toBe('label monster tier-3 mini');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 3, targeted: true }), 1000, false)).toBe('label monster tier-3 targeted');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 1, targeted: true }), 1000, false)).toBe('label monster tier-1 targeted');
    // 五档普通怪各有自己的类名（tier-1 ～ tier-5），首领是 boss。
    expect(labelClassName(makeLabel({ kind: 'monster', power: 2 }), 1000, false)).toBe('label monster tier-2 mini');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 4 }), 1000, false)).toBe('label monster tier-4 mini');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 5 }), 1000, false)).toBe('label monster tier-5 mini');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 5, targeted: true }), 1000, false)).toBe('label monster tier-5 targeted');
    expect(labelClassName(makeLabel({ kind: 'monster', power: BOSS_TIER }), 1000, false)).toBe('label monster boss');
    expect(labelClassName(makeLabel({ kind: 'monster', power: BOSS_TIER, generation: 3, stunned: true }), 1000, false)).toBe('label monster boss stunned');
  });
  it('档位类名：越界的取边界；首领及以上都是 boss', () => {
    expect([0, 1, 2, 3, 4, 5].map(monsterTierClass)).toEqual(['tier-1', 'tier-1', 'tier-2', 'tier-3', 'tier-4', 'tier-5']);
    expect(monsterTierClass(BOSS_TIER)).toBe('boss');
    expect(monsterTierClass(BOSS_TIER + 3)).toBe('boss');
    expect(monsterTierClass(Number.NaN)).toBe('tier-1');
  });
  it('怪物名字：首领带代数，普通怪不带；名字为空按档位补', () => {
    expect(monsterLabelName({ name: '烬冠古龙', power: BOSS_TIER })).toBe('烬冠古龙');
    expect(monsterLabelName({ name: '烬冠古龙', power: BOSS_TIER, generation: 1 })).toBe('烬冠古龙');
    expect(monsterLabelName({ name: '烬冠古龙', power: BOSS_TIER, generation: 2 })).toBe('烬冠古龙·二代');
    expect(monsterLabelName({ name: '', power: BOSS_TIER, generation: 7 })).toBe('烬冠古龙·七代');
    expect(monsterLabelName({ name: '', power: 4 })).toBe('烬鳞龙裔');
    expect(monsterLabelName({ name: '烬冠禁卫', power: 5, generation: 3 })).toBe('烬冠禁卫');
  });
  it('战力差 30% 以内不挂牌子', () => {
    expect(labelClassName(makeLabel({ power: 1250 }), 1000, false)).toBe('label fighter stronger');
    expect(labelClassName(makeLabel({ power: 800 }), 1000, false)).toBe('label fighter weaker');
  });
  it('玩家按战力对比上色；怪物带档位；目标高亮；新出现的直接跳到位', () => {
    expect(labelClassName(makeLabel({ power: 2000 }), 1000, false)).toBe('label fighter stronger danger');
    expect(labelClassName(makeLabel({ power: 500 }), 1000, false)).toBe('label fighter weaker prey');
    expect(labelClassName(makeLabel({ power: 1050, targeted: true }), 1000, false)).toBe('label fighter equal targeted');
    expect(labelClassName(makeLabel({ kind: 'monster', power: 3 }), 1000, true)).toBe('label monster tier-3 mini snap');
  });
  it('key 区分玩家和怪物', () => {
    expect(labelKey({ kind: 'fighter', id: 3 })).toBe('fighter:3');
    expect(labelKey({ kind: 'monster', id: 3 })).toBe('monster:3');
  });
  it('transform = 屏幕比例 × 图层大小 + 按距离缩放', () => {
    expect(labelTransform({ sx: 0.5, sy: 0.25, dist: 10 }, 1000, 500)).toBe('translate(500px, 125px) scale(1)');
    expect(labelTransform({ sx: 0.1234, sy: 1, dist: 500 }, 1000, 500)).toBe('translate(123.4px, 500px) scale(0.6)');
  });
});

describe('标签视图（假 DOM）', () => {
  const setup = () => {
    const layer = new FakeElement();
    Object.assign(layer, { clientWidth: 1000, clientHeight: 500 });
    return { layer, view: createLabelsView(asEl(layer)) };
  };
  it('显示名字、战力和血条；用 transform 定位', () => {
    const { layer, view } = setup();
    view.update([makeLabel({ id: 2, name: '赛琳', power: 1234, hpFraction: 0.5, sx: 0.2, sy: 0.4, dist: 10 })], 300);
    expect(layer.children).toHaveLength(1);
    const node = layer.children[0]!;
    expect(node.className).toBe('label fighter stronger danger snap');
    expect(node.find('label-tag')!.textContent).toBe('☠ 危险');
    expect(node.find('label-name')!.textContent).toBe('赛琳');
    expect(node.find('label-power')!.textContent).toBe('1234');
    expect(node.find('label-fill')!.style.getPropertyValue('transform')).toBe('scaleX(0.5)');
    expect(node.style.getPropertyValue('transform')).toBe('translate(200px, 200px) scale(1)');
    expect(node.style.getPropertyValue('opacity')).toBe('1');
  });
  it('怪物：名字为空时按档位补名字', () => {
    const { layer, view } = setup();
    view.update([makeLabel({ kind: 'monster', id: 9, name: '', power: 2 })], 300);
    expect(layer.children[0]!.find('label-name')!.textContent).toBe('荒牙狼');
    expect(layer.children[0]!.className).toBe('label monster tier-2 mini snap');
  });
  it('首领：不选中也带名字，名字里写第几代；换代后名字跟着变', () => {
    const { layer, view } = setup();
    const boss = (generation?: number) => makeLabel({ kind: 'monster', id: 1592, name: '烬冠古龙', power: BOSS_TIER, generation });
    view.update([boss()], 300);
    const node = layer.children[0]!;
    expect(node.className).toBe('label monster boss snap');
    expect(node.find('label-name')!.textContent).toBe('烬冠古龙');
    view.update([boss(3)], 300);
    expect(node.className).toBe('label monster boss');
    expect(node.find('label-name')!.textContent).toBe('烬冠古龙·三代');
  });
  it('新加的两档（烬鳞龙裔 / 烬冠禁卫）：平时只有血条，选中才亮名字', () => {
    const { layer, view } = setup();
    view.update([
      makeLabel({ kind: 'monster', id: 1, name: '烬鳞龙裔', power: 4, sx: 0.4 }),
      makeLabel({ kind: 'monster', id: 2, name: '烬冠禁卫', power: 5, sx: 0.6, targeted: true }),
    ], 300);
    const byClass = Object.fromEntries(layer.children.map((c) => [c.className, c.find('label-name')!.textContent]));
    expect(byClass).toEqual({ 'label monster tier-4 mini snap': '烬鳞龙裔', 'label monster tier-5 targeted snap': '烬冠禁卫' });
  });
  it('一群精英：选中哪只，哪只才亮出名字；换目标后原来那只收回成细血条', () => {
    const { layer, view } = setup();
    const orc = (id: number, targeted = false) => makeLabel({ kind: 'monster', id, name: '灰疤兽人', power: 3, sx: 0.3 + id * 0.1, targeted });
    view.update([orc(1), orc(2, true), orc(3)], 300);
    expect(layer.children.map((c) => c.className)).toEqual([
      'label monster tier-3 targeted snap', 'label monster tier-3 mini snap', 'label monster tier-3 mini snap',
    ]);
    view.update([orc(1, true), orc(2), orc(3)], 300);
    expect(layer.children.map((c) => c.className).sort()).toEqual([
      'label monster tier-3 mini', 'label monster tier-3 mini', 'label monster tier-3 targeted',
    ]);
  });
  it('第二帧去掉 snap；内容没变就不重写文字', () => {
    const { layer, view } = setup();
    const label = makeLabel({ id: 2 });
    view.update([label], 300);
    const node = layer.children[0]!;
    const writes = node.find('label-name')!.textWrites;
    view.update([{ ...label, sx: 0.6 }], 300);
    expect(node.className).toBe('label fighter equal');
    expect(node.find('label-name')!.textWrites).toBe(writes);
    expect(node.style.getPropertyValue('transform')).toBe('translate(600px, 250px) scale(1)');
  });
  it('消失的标签被藏起来，节点留给后来的标签复用', () => {
    const { layer, view } = setup();
    view.update([makeLabel({ id: 1 }), makeLabel({ id: 2 }), makeLabel({ id: 3 })], 300);
    expect(layer.children).toHaveLength(3);
    view.update([makeLabel({ id: 1 })], 300);
    expect(layer.children.filter((c) => c.className === 'label off')).toHaveLength(2);
    view.update([makeLabel({ id: 1 }), makeLabel({ kind: 'monster', id: 7, name: '棘妖', power: 1 }), makeLabel({ id: 8 })], 300);
    expect(layer.children).toHaveLength(3);
    expect(view.createdCount).toBe(3);
    expect(view.activeCount).toBe(3);
    for (let i = 0; i < 50; i++) view.update([makeLabel({ id: 100 + i })], 300);
    expect(view.createdCount).toBe(3);
  });
  it('clear 之后全部隐藏', () => {
    const { layer, view } = setup();
    view.update([makeLabel({ id: 1 }), makeLabel({ id: 2 })], 300);
    view.clear();
    expect(layer.children.every((c) => c.className === 'label off')).toBe(true);
    expect(view.activeCount).toBe(0);
  });
  it('近的盖在远的上面', () => {
    const { layer, view } = setup();
    view.update([makeLabel({ id: 1, dist: 5 }), makeLabel({ id: 2, dist: 60 })], 300);
    const z = layer.children.map((c) => Number(c.style.getPropertyValue('z-index')));
    expect(z[0]).toBeGreaterThan(z[1]!);
  });
});

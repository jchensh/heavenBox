/** 王冠决战在小地图上的三样提示：决战场的金圈、对手的“靶子”、收风暴时的亮边，以及放大得更多。平时（没有决战）一笔都不变。 */
import { describe, expect, it } from 'vitest';
import type { HudShowdown } from '../../shared/royale-protocol.ts';
import { BOSS_TIER, SHOWDOWN } from '../../sim/config.ts';
import {
  ARENA_BLINK_MS, ARENA_RING_COLOR, arenaRingRadius, blink, createGeo, createMinimapView, drawMinimap, minimapFocus, minimapScale, monsterDotStyle, NEXT_RING_COLOR,
  SAFE_RING_COLOR, STORM_FLASH_MS, worldToMinimap, type MinimapData,
} from '../minimap.ts';
import { installHud } from '../hud-view.ts';
import { asEl, createFakeContext, createFakeHudRoot, FakeElement, FakePort } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const ARENA = SHOWDOWN.arenaRadius;
const ENEMY = '#ff3b3b';
const showdown = (over: Partial<HudShowdown> = {}): HudShowdown => ({
  stage: 'warning', secondsLeft: 8, arenaRadius: ARENA, names: ['玩家1', '布兰德'], opponent: { name: '布兰德', distance: 43 }, ...over,
});
/** 决战里的一帧：安全区半径 radius，按阶段填好“下一圈”。 */
const duel = (stage: HudShowdown['stage'], radius: number, over: Parameters<typeof makeState>[0] = {}, sd: Partial<HudShowdown> = {}) => makeState({
  circle: { radius, toRadius: stage === 'warning' || stage === 'shrink' ? ARENA : 0 },
  minimap: { fighters: [20, 30, 500], monsters: [0, 0, BOSS_TIER], loot: [], bags: [] },
  showdown: showdown({ stage, ...sd }), ...over,
  // 站在场子里：站在圈外的话小地图会缩回去，大小就不是这里要量的了
  self: { x: 3, z: -4, ...over.self },
});

interface Stroke { radius: number; x: number; y: number; color: string; width: number; dash: boolean; alpha: number }
/** 画一帧，把每一次“描一个圆”的样子记下来。 */
function draw(data: MinimapData, nowMs: number | null = null, size = 208) {
  const { ctx, calls } = createFakeContext();
  const geo = createGeo(size, 300, 0, 4, minimapFocus(data));
  drawMinimap(ctx, geo, data, 1, nowMs);
  const strokes: Stroke[] = [];
  const now = { radius: 0, x: 0, y: 0, color: '', width: 1, dash: false, alpha: 1, arc: false };
  for (const c of calls) {
    if (c.name === 'beginPath') now.arc = false;
    else if (c.name === 'arc') Object.assign(now, { x: c.args[0], y: c.args[1], radius: c.args[2], arc: true });
    else if (c.name === 'setLineDash') now.dash = (c.args[0] as number[]).length > 0;
    else if (c.name === 'set:strokeStyle') now.color = c.args[0] as string;
    else if (c.name === 'set:lineWidth') now.width = c.args[0] as number;
    else if (c.name === 'set:globalAlpha') now.alpha = c.args[0] as number;
    else if (c.name === 'stroke' && now.arc) strokes.push({ radius: now.radius, x: now.x, y: now.y, color: now.color, width: now.width, dash: now.dash, alpha: now.alpha });
  }
  return { calls, geo, strokes, of: (color: string) => strokes.filter((s) => s.color === color), alphaAtEnd: now.alpha, dashAtEnd: now.dash };
}

describe('没有决战：和以前完全一样', () => {
  it('不带 showdown、为 null、给不给时间，画图指令都逐条相同，也没有金色', () => {
    const base = { circle: { radius: 90, toRadius: 54 }, minimap: { fighters: [20, 30, 500, 60, 0, 700], monsters: [0, 0, BOSS_TIER, 40, 40, 5], loot: [], bags: [] } };
    const plain = draw(makeState(base));
    expect(draw(makeState({ ...base, showdown: null }), 12_345).calls).toEqual(plain.calls);
    expect(plain.of(ARENA_RING_COLOR)).toEqual([]);
    expect(plain.of(NEXT_RING_COLOR).some((s) => s.dash)).toBe(true);
  });
  it('平时缩圈、图上只剩一个敌人时，也不会冒出决战的画法：风暴边还是那一条线，敌人还是小红点', () => {
    const d = draw(makeState({
      circle: { radius: 90, toRadius: 54, shrinking: true }, self: { x: 3, z: -4 }, minimap: { fighters: [20, 30, 500], monsters: [], loot: [], bags: [] },
    }), STORM_FLASH_MS / 2);
    expect(d.of(SAFE_RING_COLOR).map((s) => [s.width, s.alpha, s.dash])).toEqual([[2, 1, false]]);
    expect(d.of(ENEMY)).toEqual([]);
    const [px, py] = worldToMinimap(d.geo, 20, 30);
    expect(d.of('#ffffff').filter((s) => s.x === px && s.y === py).map((s) => s.radius)).toEqual([3.2]);
  });
});

describe('决战场的圈', () => {
  it('预告和收拢：真实大小的金色粗虚线，代替白色的“下一圈”', () => {
    for (const stage of ['warning', 'shrink'] as const) {
      const { of, geo, strokes } = draw(duel(stage, 60));
      const [ring, ...more] = of(ARENA_RING_COLOR);
      expect(more, stage).toEqual([]);
      expect(ring!.radius, stage).toBeCloseTo(ARENA * minimapScale(geo), 6);
      expect(ring!.dash).toBe(true);
      // 圆心就是安全区的圆心（决战时它在小地图正中），不是主角站的地方
      expect([ring!.x, ring!.y], stage).toEqual([104, 104]);
      // 平时的白虚线宽 1.5
      expect(ring!.width).toBeGreaterThan(2);
      expect(strokes.some((s) => s.dash && s.color === NEXT_RING_COLOR)).toBe(false);
    }
  });
  it('画在地面和风暴的紫色之上、首领标记之下：不会被涂掉', () => {
    const { calls } = draw(duel('warning', 60));
    const at = (name: string, value: unknown) => calls.flatMap((c, i) => (c.name === name && c.args[0] === value ? [i] : []));
    const ring = at('set:strokeStyle', ARENA_RING_COLOR)[0]!;
    expect(ring).toBeGreaterThan(at('fill', 'evenodd').at(-1)!);
    expect(ring).toBeLessThan(at('set:fillStyle', monsterDotStyle(BOSS_TIER).color)[0]!);
  });
  it('预告期慢闪：最暗也看得见，最亮不透明；收拢以后常亮', () => {
    const alpha = (stage: HudShowdown['stage'], t: number | null) => draw(duel(stage, 60), t).of(ARENA_RING_COLOR)[0]!.alpha;
    expect(alpha('warning', 0)).toBeCloseTo(0.35, 6);
    expect(alpha('warning', ARENA_BLINK_MS / 2)).toBeCloseTo(1, 6);
    expect(alpha('warning', ARENA_BLINK_MS)).toBeCloseTo(0.35, 6);
    for (const t of [0, 300, 700]) expect([alpha('shrink', t), alpha('hold', t)]).toEqual([1, 1]);
    // 一秒闪不到三次，不刺眼（两种闪动都算）
    expect(1000 / Math.min(ARENA_BLINK_MS, STORM_FLASH_MS)).toBeLessThan(3);
  });
  it('安全区还很大、决战场在图上只有几个像素时：圈画大一点，套在正中间的首领菱形外面，不会被盖住', () => {
    for (const size of [150, 208, 339, 414]) {
      const { of, geo, calls } = draw(duel('warning', 193), null, size);
      const ring = of(ARENA_RING_COLOR)[0]!;
      expect(ring.radius).toBeGreaterThan(ARENA * minimapScale(geo));
      // 菱形的上尖离中心多远（再加一半白边和一圈深色描边）
      const unit = ring.width / 2.6;
      const tip = monsterDotStyle(BOSS_TIER).radius * 1.3 * unit;
      expect(calls.some((c) => c.name === 'moveTo' && Math.abs((c.args[1] as number) - (size / 2 - tip)) < 1e-6)).toBe(true);
      expect(ring.radius - ring.width / 2).toBeGreaterThan(tip + unit * 2);
      // 但还远在安全区里面
      expect(ring.radius).toBeLessThan(193 * minimapScale(geo) * 0.5);
    }
  });
  it('停留：风暴边和决战场重合，金圈往里让一点，两条线都看得见；开始合拢后只剩风暴边', () => {
    const hold = draw(duel('hold', ARENA));
    const gold = hold.of(ARENA_RING_COLOR)[0]!;
    const storm = hold.of(SAFE_RING_COLOR)[0]!;
    expect(gold.radius + gold.width / 2).toBeLessThan(storm.radius - storm.width / 2);
    expect(gold.radius).toBeGreaterThan(storm.radius * 0.9);
    for (const stage of ['close', 'closed'] as const) expect(draw(duel(stage, stage === 'close' ? 9 : 0)).of(ARENA_RING_COLOR)).toEqual([]);
  });
  it('收拢全程金圈都在风暴边里面，大小连续变化', () => {
    let last = -1;
    for (let r = 193; r >= ARENA; r -= 0.5) {
      const data = duel('shrink', r);
      const s = minimapScale(createGeo(208, 300, 0, 4, minimapFocus(data)));
      const ring = arenaRingRadius(data.showdown, s, r * s, 1);
      expect(ring).toBeLessThan(r * s - 1);
      if (last >= 0) expect(Math.abs(ring - last)).toBeLessThan(1.5);
      last = ring;
    }
  });
});

describe('对手', () => {
  const enemyFill = (calls: { name: string; args: readonly unknown[] }[]) => calls.filter((c) => c.name === 'set:fillStyle' && c.args[0] === ENEMY).length;
  it('画成大一号的靶子：红点变大，白边外面再套一圈红环', () => {
    const { of, geo, calls } = draw(duel('warning', 60));
    const [px, py] = worldToMinimap(geo, 20, 30);
    const ring = of(ENEMY);
    expect(ring).toHaveLength(1);
    expect([ring[0]!.x, ring[0]!.y]).toEqual([px, py]);
    const dot = of('#ffffff').find((s) => s.x === px && s.y === py)!;
    expect(dot.radius).toBeGreaterThan(3.2 * 1.3);
    expect(ring[0]!.radius - ring[0]!.width / 2).toBeGreaterThan(dot.radius + dot.width / 2);
    expect(enemyFill(calls)).toBe(1);
    // 自己的箭头仍然最后画，不会被靶子盖住
    expect(calls.filter((c) => c.name === 'set:fillStyle').at(-1)!.args[0]).toBe('#4de1ff');
  });
  it('自己已经淘汰、在看别人决战：两个人都还是普通红点', () => {
    const { of, calls } = draw(duel('hold', ARENA, { self: { alive: false }, minimap: { fighters: [5, 5, 500, -5, -5, 600], monsters: [], loot: [], bags: [] } }, { opponent: null }));
    expect(of(ENEMY)).toEqual([]);
    expect(enemyFill(calls)).toBe(2);
  });
  it('对手跑出图外：不变小，整个靶子贴着边留在圆盘里；从图里走到图外不跳', () => {
    const at = (z: number) => {
      const { of } = draw(duel('hold', ARENA, { minimap: { fighters: [0, z, 500], monsters: [], loot: [], bags: [] } }));
      return of(ENEMY)[0]!;
    };
    const far = at(200);
    expect(far.radius).toBe(at(10).radius);
    expect(Math.hypot(far.x - 104, far.y - 104) + far.radius + far.width / 2).toBeLessThanOrEqual(100);
    expect(far.y).toBeLessThan(104);
    let last = at(0).y;
    for (let z = 0.5; z < 60; z += 0.5) {
      const y = at(z).y;
      expect(last - y).toBeLessThan(1.6);
      expect(y).toBeLessThanOrEqual(last + 1e-9);
      last = y;
    }
  });
});

describe('风暴边', () => {
  const glow = (stage: HudShowdown['stage'], r: number, t: number | null) => draw(duel(stage, r), t).of(SAFE_RING_COLOR).filter((s) => s.width > 4);
  it('收拢和合拢时一亮一暗地发光；预告、停留时只有平时那条线', () => {
    for (const [stage, r] of [['shrink', 60], ['close', 10]] as const) {
      expect(glow(stage, r, 0)[0]!.alpha).toBeCloseTo(0, 6);
      expect(glow(stage, r, STORM_FLASH_MS / 2)[0]!.alpha).toBeGreaterThan(0.5);
      // 平时那条线照画，而且不受闪动影响
      const line = draw(duel(stage, r), 0).of(SAFE_RING_COLOR).filter((s) => s.width <= 4);
      expect(line.map((s) => s.alpha)).toEqual([1]);
    }
    expect(glow('warning', 60, 400)).toEqual([]);
    expect(glow('hold', ARENA, 400)).toEqual([]);
  });
  it('不管哪一步，画完透明度和虚线都恢复原样；合拢到 0 也不出错', () => {
    for (const [stage, r] of [['warning', 193], ['shrink', 60], ['hold', ARENA], ['close', 3], ['close', 0.01], ['closed', 0]] as const) {
      for (const t of [null, 0, 137, 1_766_400_000_123]) {
        const d = draw(duel(stage, r), t);
        expect([d.alphaAtEnd, d.dashAtEnd], `${stage} ${r}`).toEqual([1, false]);
        for (const c of d.calls) for (const a of c.args) if (typeof a === 'number') expect(Number.isFinite(a), `${stage} ${c.name}`).toBe(true);
        for (const s of d.strokes) expect(s.radius).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('决战时放大得更多', () => {
  const focus = (radius: number, sd: HudShowdown | null, self = { x: 0, z: 0 }) =>
    minimapFocus({ mapRadius: 300, circle: { ...makeState().circle, cx: 0, cz: 0, radius }, self: { yaw: 0, alive: true, ...self }, showdown: sd }).radius;
  it('停留期决战场占小地图的一半（平时最多放大到三成）', () => {
    expect(ARENA / focus(ARENA, showdown({ stage: 'hold' }))).toBeCloseTo(0.5, 6);
    expect(ARENA / focus(ARENA, null)).toBeCloseTo(0.3, 6);
    expect(focus(0, showdown({ stage: 'closed' }))).toBeCloseTo(36, 6);
  });
  it('决战开始那一下不跳：安全区还大于 47 米时，显示范围和平时一样；之后一路连续放大', () => {
    for (const r of [193, 90, 54, 47]) expect(focus(r, showdown())).toBe(focus(r, null));
    let last = focus(193, showdown({ stage: 'shrink' }));
    for (let r = 192.9; r >= 0; r -= 0.1) {
      const now = focus(r, showdown({ stage: 'shrink' }));
      expect(now).toBeLessThanOrEqual(last + 1e-9);
      expect(last - now).toBeLessThan(0.2);
      last = now;
    }
  });
  it('自己在圈外照样框进来；决战场特别小或特别大时，显示范围夹在 36～60 米', () => {
    expect(focus(ARENA, showdown({ stage: 'hold' }), { x: 50, z: 0 })).toBeCloseTo(56, 6);
    expect(focus(5, showdown({ stage: 'hold', arenaRadius: 5 }))).toBeCloseTo(36, 6);
    expect(focus(40, showdown({ stage: 'hold', arenaRadius: 40 }))).toBeCloseTo(60, 6);
  });
});

describe('接到 HUD 上', () => {
  const goldAlpha = (el: FakeElement) => {
    const calls = el.drawing.calls;
    const i = calls.map((c) => c.name === 'set:strokeStyle' && c.args[0] === ARENA_RING_COLOR).lastIndexOf(true);
    return calls.slice(0, i).filter((c) => c.name === 'set:globalAlpha').at(-1)!.args[0] as number;
  };
  it('闪动跟着 HUD 的时钟走', () => {
    const dom = createFakeHudRoot();
    const port = new FakePort();
    const clock = { t: 0 };
    installHud(dom.root, port as unknown as MessagePort, { now: () => clock.t });
    const canvas = () => dom.parts.minimap!.children[0]!;
    port.deliver(duel('warning', 60));
    expect(goldAlpha(canvas())).toBeCloseTo(0.35, 6);
    clock.t = ARENA_BLINK_MS / 2;
    port.deliver(duel('warning', 60));
    expect(goldAlpha(canvas())).toBeCloseTo(1, 6);
    // 比赛结束以后停住，不再闪
    clock.t = ARENA_BLINK_MS;
    port.deliver(duel('warning', 60, { phase: 'finished' }));
    expect(goldAlpha(canvas())).toBe(1);
  });
  it('系统设了“减少动态效果”：不闪，停在最亮的样子', () => {
    const host = new FakeElement();
    Object.assign(host, { clientWidth: 208, clientHeight: 208 });
    Object.assign(host, { ownerDocument: { ...host.ownerDocument, defaultView: { devicePixelRatio: 1, matchMedia: () => ({ matches: true }) } } });
    const view = createMinimapView(asEl(host), 1)!;
    view.draw(duel('warning', 60), 0);
    expect(goldAlpha(host.children[0]!)).toBe(1);
    expect(blink(null, 800)).toBe(1);
  });
});

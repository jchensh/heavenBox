import { describe, expect, it } from 'vitest';
import { BOSS_TIER, MONSTER_TIERS, MONSTER_TOTAL_BUDGET, NORMAL_MONSTER_TIER_COUNT, RARITY_COLORS } from '../../sim/config.ts';
import {
  arrowPoints, BOSS_MARKER_MIN_TIER, createGeo, createMinimapView, drawMinimap, GROUND_BANDS, markerScale, minimapFocus, minimapScale, MONSTER_DOT_STYLE, monsterDotStyle,
  NEXT_RING_COLOR, pinToMinimap, rareStarPoints, SAFE_RING_COLOR, worldToMinimap, yawToMinimapDir,
} from '../minimap.ts';
import { asEl, createFakeContext, FakeElement } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const near = (a: readonly number[], b: readonly number[]) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));
};

/** "#rrggbb" → [r, g, b]。 */
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const colorDistance = (a: string, b: string) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]!));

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
  const NORMAL_TIERS = Array.from({ length: NORMAL_MONSTER_TIER_COUNT }, (_, i) => i + 1);

  it('怪物点：五档普通怪都很小、大小几乎一样（不靠大小分档）；首领的标记大得多；越界的档位取边界', () => {
    expect(NORMAL_TIERS).toEqual([1, 2, 3, 4, 5]);
    const radii = NORMAL_TIERS.map((t) => monsterDotStyle(t).radius);
    for (let i = 1; i < radii.length; i++) expect(radii[i]!).toBeGreaterThanOrEqual(radii[i - 1]!);
    expect(Math.max(...radii)).toBeLessThanOrEqual(1.25);
    expect(Math.max(...radii) / Math.min(...radii)).toBeLessThan(1.4);
    // 玩家的红点半径是 3：最大的怪物点也不到它的一半
    expect(Math.max(...radii)).toBeLessThan(3 / 2);
    expect(monsterDotStyle(BOSS_TIER).radius).toBeGreaterThanOrEqual(Math.max(...radii) * 3);
    expect(monsterDotStyle(0)).toBe(monsterDotStyle(1));
    expect(monsterDotStyle(9)).toBe(monsterDotStyle(BOSS_TIER));
  });
  it('怪物点：五档靠颜色分——两两差得开，也和玩家红点、自己的箭头、首领标记、各自环带的地面色差得开', () => {
    const colors = NORMAL_TIERS.map((t) => monsterDotStyle(t).color);
    for (const c of colors) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(colors).size).toBe(colors.length);
    for (let a = 0; a < colors.length; a++) {
      for (let b = a + 1; b < colors.length; b++) {
        expect(colorDistance(colors[a]!, colors[b]!), `${a + 1} 档 vs ${b + 1} 档`).toBeGreaterThan(55);
      }
      // 玩家红点 / 自己的青色箭头
      expect(colorDistance(colors[a]!, '#ff3b3b'), `${a + 1} 档 vs 玩家`).toBeGreaterThan(80);
      expect(colorDistance(colors[a]!, '#4de1ff'), `${a + 1} 档 vs 自己`).toBeGreaterThan(80);
      // 它所在环带的地面色（GROUND_BANDS[a] 就是第 a + 1 档的那一圈）
      expect(colorDistance(colors[a]!, GROUND_BANDS[a]!.color), `${a + 1} 档 vs 地面`).toBeGreaterThan(100);
    }
  });
  it('地面环带：每档普通怪一圈 + 王座，外沿就是配置里各档环带的内沿，从外到内', () => {
    expect(GROUND_BANDS).toHaveLength(NORMAL_MONSTER_TIER_COUNT + 1);
    expect(GROUND_BANDS.map((b) => b.outer)).toEqual([1, ...NORMAL_TIERS.map((t) => MONSTER_TIERS[t - 1]!.ringInner)]);
    expect(GROUND_BANDS.map((b) => b.outer)).toEqual([1, 0.68, 0.44, 0.26, 0.15, 0.07]);
    for (let i = 1; i < GROUND_BANDS.length; i++) expect(GROUND_BANDS[i]!.outer).toBeLessThan(GROUND_BANDS[i - 1]!.outer);
    expect(new Set(GROUND_BANDS.map((b) => b.color)).size).toBe(GROUND_BANDS.length);
    // 每档普通怪的环带正好落在自己那一圈里
    for (const t of NORMAL_TIERS) {
      const tier = MONSTER_TIERS[t - 1]!;
      expect(tier.ringOuter, tier.name).toBeLessThanOrEqual(GROUND_BANDS[t - 1]!.outer);
      expect(tier.ringInner, tier.name).toBeGreaterThanOrEqual(GROUND_BANDS[t]!.outer);
    }
  });
  it('怪物点：普通怪半透明、档位越高越实；首领不透明', () => {
    const alphas = MONSTER_DOT_STYLE.map((s) => s.alpha);
    expect(alphas[0]!).toBeLessThan(1);
    expect(alphas[0]!).toBeLessThanOrEqual(alphas[1]!);
    expect(alphas[1]!).toBeLessThanOrEqual(alphas[2]!);
    expect(alphas[2]!).toBeLessThanOrEqual(alphas[3]!);
    expect(alphas[3]!).toBeLessThanOrEqual(alphas[4]!);
    expect(alphas[4]!).toBeLessThan(1);
    expect(MONSTER_DOT_STYLE).toHaveLength(BOSS_TIER);
    expect(alphas[BOSS_TIER - 1]).toBe(1);
    expect(BOSS_MARKER_MIN_TIER).toBe(BOSS_TIER);
  });
  it('配置还是这一轮定的数量和环带（改了要回来重看小地图）', () => {
    expect(MONSTER_TIERS.map((t) => t.count)).toEqual([729, 527, 252, 60, 24, 1]);
    expect(MONSTER_TIERS.slice(0, NORMAL_MONSTER_TIER_COUNT).map((t) => [t.ringInner, t.ringOuter])).toEqual([
      [0.68, 0.97], [0.44, 0.68], [0.26, 0.44], [0.15, 0.26], [0.07, 0.15],
    ]);
    const total = MONSTER_TIERS.reduce((sum, t) => sum + t.count, 0);
    expect(total).toBe(1593);
    expect(total).toBeLessThanOrEqual(MONSTER_TOTAL_BUDGET);
  });
  it('按配置里的怪物数量，五个环带里点的总面积都不超过环带面积的四分之一（不会糊成一片）', () => {
    // 实际画布：CSS 边长 194～196 像素、留边 3 像素；点的半径和画布都乘同一个像素比，占比和像素比无关。
    // 窄屏（≤ 900 像素宽）时小地图缩到 150 像素，这时占比更高，放宽到四成半。
    for (const [css, limit] of [[196, 0.25], [150, 0.45]] as const) {
      const px = minimapScale(createGeo(css, 300, 0, 3)) * 300;
      let checked = 0;
      let dotsAll = 0;
      for (const tier of MONSTER_TIERS) {
        if (tier.tier >= BOSS_MARKER_MIN_TIER) continue;
        const ring = Math.PI * ((tier.ringOuter * px) ** 2 - (tier.ringInner * px) ** 2);
        const dots = tier.count * Math.PI * monsterDotStyle(tier.tier).radius ** 2;
        expect(dots / ring, `${css}px ${tier.name} 环带`).toBeLessThan(limit);
        dotsAll += dots;
        checked++;
      }
      expect(checked).toBe(NORMAL_MONSTER_TIER_COUNT);
      // 整张图：全部怪物点加起来不到地图面积的两成（留边 / 环带之间的空当不算，实际更低）
      expect(dotsAll / (Math.PI * px * px), `${css}px 全图`).toBeLessThan(limit * 0.8);
    }
  });
});

describe('小地图绘制', () => {
  it('画出安全区（淡紫实线）、下一圈（白虚线）、凋零风暴挖洞、红点、品质色掉落、首领菱形和自己的箭头', () => {
    const { ctx, calls } = createFakeContext();
    const geo = createGeo(208, 300, 0, 4);
    const state = makeState({
      circle: { radius: 240, toRadius: 186 },
      minimap: { fighters: [30, 60, 500, -90, 0, 800], monsters: [0, 0, BOSS_TIER, 150, 0, 1], loot: [10, 10, 3] },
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
  /** 按配置里的数量和环带造一整张图的怪（普通怪 + 1 只首领在正中）。 */
  const fullMapMonsters = (): number[] => {
    const out: number[] = [];
    for (const tier of MONSTER_TIERS) {
      for (let i = 0; i < tier.count; i++) {
        const a = (i / tier.count) * Math.PI * 2;
        const r = 300 * (tier.ringInner + ((tier.ringOuter - tier.ringInner) * ((i * 7) % 10)) / 10);
        out.push(Math.round(Math.sin(a) * r * 10) / 10, Math.round(Math.cos(a) * r * 10) / 10, tier.tier);
      }
    }
    return out;
  };
  const drawFull = () => {
    const { ctx, calls } = createFakeContext();
    const monsters = fullMapMonsters();
    const state = makeState({
      circle: { radius: 240, toRadius: 186 },
      minimap: { fighters: [30, 60, 500, -90, 0, 800], monsters, loot: [10, 10, 3, 20, 20, 0], bags: [40, 40, 5] },
    });
    drawMinimap(ctx, createGeo(208, 300, 0, 4), state, 1);
    return { calls, monsterCount: monsters.length / 3 };
  };
  const fillStyleAt = (calls: { name: string; args: readonly unknown[] }[], color: string) =>
    calls.flatMap((c, i) => (c.name === 'set:fillStyle' && c.args[0] === color ? [i] : []));

  it('整张图的怪：每档一条路径、一次填色，绘制调用数不随怪物数量成倍涨', () => {
    const { calls, monsterCount } = drawFull();
    expect(monsterCount).toBe(MONSTER_TIERS.reduce((sum, t) => sum + t.count, 0));
    // 每个普通怪一个圆，都在五条路径里（每档一条）；地面环带是 6 次 fill
    const smallArcs = calls.filter((c) => c.name === 'arc' && (c.args[2] as number) < 2);
    expect(smallArcs).toHaveLength(monsterCount - 1);
    for (const tier of [1, 2, 3, 4, 5]) expect(fillStyleAt(calls, monsterDotStyle(tier).color), `${tier} 档只设一次颜色`).toHaveLength(1);
    // 整帧的 beginPath / fill 是个位数到二十几次，和怪物数量无关
    expect(calls.filter((c) => c.name === 'beginPath').length).toBeLessThan(30);
    expect(calls.filter((c) => c.name === 'fill').length).toBeLessThan(30);
    // 怪物点那一段（最后一个地面环带之后、风暴之前）正好 5 次 beginPath + 5 次 fill
    const storm = calls.findIndex((c) => c.name === 'fill' && c.args[0] === 'evenodd');
    const firstDotColor = fillStyleAt(calls, monsterDotStyle(1).color)[0]!;
    const groundEnd = calls.slice(0, firstDotColor).map((c) => c.name).lastIndexOf('fill');
    // 风暴那一次 fill 之前还有它自己的一次 beginPath，所以数到风暴的 beginPath 为止
    const stormBegin = calls.slice(0, storm).map((c) => c.name).lastIndexOf('beginPath');
    const dotCalls = calls.slice(groundEnd + 1, stormBegin);
    expect(dotCalls.filter((c) => c.name === 'beginPath')).toHaveLength(NORMAL_MONSTER_TIER_COUNT);
    expect(dotCalls.filter((c) => c.name === 'fill')).toHaveLength(NORMAL_MONSTER_TIER_COUNT);
    expect(dotCalls.filter((c) => c.name === 'arc')).toHaveLength(monsterCount - 1);
  });
  it('整张图的怪：每档的点都落在自己那一圈地面里，画的个数就是配置里的数量', () => {
    const { calls } = drawFull();
    const geo = createGeo(208, 300, 0, 4);
    const mapR = minimapScale(geo) * 300;
    for (const tier of MONSTER_TIERS) {
      if (tier.tier >= BOSS_MARKER_MIN_TIER) continue;
      const r = monsterDotStyle(tier.tier).radius;
      const arcs = calls.filter((c) => c.name === 'arc' && c.args[2] === r);
      expect(arcs, tier.name).toHaveLength(tier.count);
      for (const arc of arcs) {
        const d = Math.hypot((arc.args[0] as number) - 104, (arc.args[1] as number) - 104) / mapR;
        expect(d).toBeGreaterThanOrEqual(tier.ringInner - 1e-3);
        expect(d).toBeLessThanOrEqual(tier.ringOuter + 1e-3);
      }
    }
  });
  it('层次：普通怪垫底 → 风暴 → 掉落 / 遗物 → 圈线和边界 → 首领 → 其他玩家 → 自己', () => {
    const { calls } = drawFull();
    const first = (pred: (c: { name: string; args: readonly unknown[] }) => boolean) => calls.findIndex(pred);
    const lastDot = Math.max(...[1, 2, 3, 4, 5].map((t) => fillStyleAt(calls, monsterDotStyle(t).color)[0]!));
    const storm = first((c) => c.name === 'fill' && c.args[0] === 'evenodd');
    const loot = first((c) => c.name === 'fillRect');
    const bag = first((c) => c.name === 'set:fillStyle' && c.args[0] === RARITY_COLORS[5]);
    const dashed = first((c) => c.name === 'setLineDash');
    const border = first((c) => c.name === 'set:strokeStyle' && c.args[0] === 'rgba(20, 26, 40, 0.95)');
    const boss = fillStyleAt(calls, monsterDotStyle(BOSS_TIER).color);
    const fighters = fillStyleAt(calls, '#ff3b3b');
    const self = fillStyleAt(calls, '#4de1ff');
    expect(boss).toHaveLength(1);
    expect(fighters).toHaveLength(2);
    expect(self).toHaveLength(1);
    const order = [lastDot, storm, loot, dashed, border, boss[0]!, fighters[0]!, self[0]!];
    expect(order.every((v) => v >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(bag).toBeGreaterThan(loot);
    expect(bag).toBeLessThan(dashed);
    expect(self[0]).toBe(calls.map((c) => c.name).lastIndexOf('set:fillStyle'));
  });
  it('普通怪的透明度只管怪物点：画完恢复成 1，风暴和后面的东西不受影响', () => {
    const { calls } = drawFull();
    const storm = calls.findIndex((c) => c.name === 'fill' && c.args[0] === 'evenodd');
    const alphaBefore = calls.slice(0, storm).filter((c) => c.name === 'set:globalAlpha').map((c) => c.args[0]);
    expect(alphaBefore).toEqual([...[1, 2, 3, 4, 5].map((t) => monsterDotStyle(t).alpha), 1]);
    // 首领、玩家、自己下笔时透明度是 1
    const boss = fillStyleAt(calls, monsterDotStyle(BOSS_TIER).color)[0]!;
    const lastAlpha = calls.slice(0, boss).filter((c) => c.name === 'set:globalAlpha').at(-1);
    expect(lastAlpha?.args[0]).toBe(1);
    expect(calls.slice(boss).some((c) => c.name === 'set:globalAlpha' && c.args[0] !== 1)).toBe(false);
  });
  it('没有怪：不画怪物路径也不出错；越界的档位（0 / 小数）按边界处理', () => {
    const none = createFakeContext();
    drawMinimap(none.ctx, createGeo(208, 300), makeState(), 1);
    for (const tier of [1, 2, 3, 4, 5, BOSS_TIER]) expect(fillStyleAt(none.calls, monsterDotStyle(tier).color)).toHaveLength(0);
    const odd = createFakeContext();
    drawMinimap(odd.ctx, createGeo(208, 300), makeState({ minimap: { monsters: [10, 10, 0, 20, 20, 9] } }), 1);
    expect(fillStyleAt(odd.calls, monsterDotStyle(1).color)).toHaveLength(1);
    expect(fillStyleAt(odd.calls, monsterDotStyle(BOSS_TIER).color)).toHaveLength(1);
  });
  it('普通怪的点和 worldToMinimap 落在同一个位置（镜头朝向不为 0 时也是）', () => {
    const { ctx, calls } = createFakeContext();
    const geo = createGeo(208, 300, 0.9, 4);
    drawMinimap(ctx, geo, makeState({ minimap: { monsters: [120, -45, 2] } }), 1);
    const [px, py] = worldToMinimap(geo, 120, -45);
    const dot = calls.find((c) => c.name === 'arc' && c.args[2] === monsterDotStyle(2).radius)!;
    near([dot.args[0] as number, dot.args[1] as number], [px, py]);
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
  it('不发糊：像素比每次从窗口重新读；边长 × 像素比不是整数时，反过来定 canvas 的 CSS 大小，一个画布像素正好对一个屏幕像素', () => {
    const host = new FakeElement();
    const win = { devicePixelRatio: 1.25 };
    Object.assign(host, { clientWidth: 226, clientHeight: 226 });
    Object.assign(host, { ownerDocument: { ...host.ownerDocument, defaultView: win } });
    // 传进来的 1 是开局时的旧值，应该以窗口现在的为准。
    const view = createMinimapView(asEl(host), 1)!;
    const canvas = host.children[0]!;
    const cssWidth = () => Number.parseFloat(canvas.style.getPropertyValue('width'));
    expect(canvas.width).toBe(Math.round(226 * 1.25));
    expect(cssWidth() * 1.25).toBeCloseTo(canvas.width, 6);
    // 窗口被拖到 200% 缩放的显示器上：下一次重画自动换成新的分辨率。
    win.devicePixelRatio = 2;
    view.draw(makeState());
    expect(canvas.width).toBe(452);
    expect(cssWidth()).toBeCloseTo(226, 6);
    // 窗口变大：refit 重新量。
    Object.assign(host, { clientWidth: 339, clientHeight: 339 });
    view.refit();
    expect(canvas.width).toBe(678);
  });
  it('两个圈一眼能分：当前安全区是淡紫实线，下一圈是白色虚线；两圈之间蒙一层薄紫，没有下一圈时不蒙', () => {
    expect(colorDistance(SAFE_RING_COLOR, NEXT_RING_COLOR)).toBeGreaterThan(75);
    const { ctx, calls } = createFakeContext();
    drawMinimap(ctx, createGeo(208, 300, 0, 4), makeState({ circle: { radius: 240, toRadius: 186 } }), 1);
    /** 半径为 r 的那个圆最后一次描边用的颜色，和描边时是不是虚线。 */
    const ringStroke = (r: number) => {
      let radius = -1, color = '', dash = false, found: { color: string; dash: boolean } | null = null;
      for (const c of calls) {
        if (c.name === 'arc') radius = c.args[2] as number;
        else if (c.name === 'setLineDash') dash = (c.args[0] as number[]).length > 0;
        else if (c.name === 'set:strokeStyle') color = c.args[0] as string;
        else if (c.name === 'stroke' && Math.abs(radius - r) < 1e-6) found = { color, dash };
      }
      return found;
    };
    expect(ringStroke(80)).toEqual({ color: SAFE_RING_COLOR, dash: false });
    expect(ringStroke(62)).toEqual({ color: NEXT_RING_COLOR, dash: true });
    const evenodd = (list: typeof calls) => list.filter((c) => c.name === 'fill' && c.args[0] === 'evenodd').length;
    expect(evenodd(calls)).toBe(2);
    const last = createFakeContext();
    drawMinimap(last.ctx, createGeo(208, 300, 0, 4), makeState({ circle: { radius: 20, toRadius: 0 } }), 1);
    expect(evenodd(last.calls)).toBe(1);
  });
  it('视野框：有镜头数据时按四个角画一个白框，压在圈线上、但不盖住敌人和自己；没有数据就不画', () => {
    const geo = createGeo(208, 300, 0, 4);
    const view = [40, 60, 0, 60, 6, 30, 34, 30];
    const draw = (withView: boolean) => {
      const { ctx, calls } = createFakeContext();
      drawMinimap(ctx, geo, makeState({ minimap: { fighters: [30, 60, 500], ...(withView ? { view } : {}) } }), 1);
      return calls;
    };
    const calls = draw(true);
    const at = (name: string, x: number, z: number) => {
      const [px, py] = worldToMinimap(geo, x, z);
      return calls.findIndex((c) => c.name === name && Math.abs((c.args[0] as number) - px) < 1e-6 && Math.abs((c.args[1] as number) - py) < 1e-6);
    };
    const corners = [at('moveTo', 40, 60), at('lineTo', 0, 60), at('lineTo', 6, 30), at('lineTo', 34, 30)];
    expect(corners.every((i) => i >= 0)).toBe(true);
    expect([...corners].sort((a, b) => a - b)).toEqual(corners);
    const border = calls.findIndex((c) => c.name === 'set:strokeStyle' && c.args[0] === 'rgba(20, 26, 40, 0.95)');
    expect(corners[0]!).toBeGreaterThan(border);
    expect(corners[3]!).toBeLessThan(fillStyleAt(calls, '#ff3b3b')[0]!);
    // 少画的正好是这一个框（一条路径、描两遍）。
    const strokes = (list: typeof calls) => list.filter((c) => c.name === 'stroke').length;
    expect(strokes(calls) - strokes(draw(false))).toBe(2);
  });
  it('大屏上标记跟着小地图放大（有上限），怪物点只放大一半：图越大，点之间越疏', () => {
    expect(markerScale(150)).toBe(1);
    expect(markerScale(208)).toBe(1);
    expect(markerScale(312)).toBeCloseTo(1.5, 9);
    expect(markerScale(2000)).toBeLessThanOrEqual(2);
    const radii = (size: number, dpr: number) => {
      const { ctx, calls } = createFakeContext();
      // 圆心在地图正中的都是地面和圈，所以怪和敌人放在别处来认。
      drawMinimap(ctx, createGeo(size, 300, 0, 4), makeState({ minimap: { monsters: [120, 0, 1], fighters: [0, 120, 500] } }), dpr);
      const off = calls.filter((c) => c.name === 'arc' && Math.hypot((c.args[0] as number) - size / 2, (c.args[1] as number) - size / 2) > 5);
      return { monster: off[0]!.args[2] as number, enemy: off[1]!.args[2] as number };
    };
    const base = radii(208, 1), big = radii(312, 1);
    expect(big.enemy / base.enemy).toBeCloseTo(1.5, 6);
    expect(big.monster / base.monster).toBeCloseTo(1.25, 6);
    // 同样大的小地图，高分屏只是像素更密，比例不变。
    expect(radii(416, 2).enemy / base.enemy).toBeCloseTo(2, 6);
    // 最大的怪物点也远小于敌人的红点。
    expect(base.enemy).toBeGreaterThan(monsterDotStyle(NORMAL_MONSTER_TIER_COUNT).radius * 2);
  });
  describe('圈缩小后自动放大', () => {
    const at = (radius: number, self: { x: number; z: number; alive?: boolean } = { x: 0, z: 0 }) =>
      minimapFocus({ mapRadius: 300, circle: { ...makeState().circle, cx: 0, cz: 0, radius }, self: { yaw: 0, alive: true, ...self } });
    it('开局和第一圈显示整张图；之后越缩越大，一直连续；放大有上限', () => {
      expect(at(300).radius).toBe(300);
      expect(at(240).radius).toBe(300);
      expect(at(135).radius).toBeCloseTo(175.5, 6);
      expect(at(0).radius).toBeCloseTo(60, 6);
      let last = at(300).radius;
      for (let r = 299; r >= 0; r--) {
        const now = at(r).radius;
        expect(now).toBeLessThanOrEqual(last);
        expect(last - now).toBeLessThan(2);
        // 安全区和它外面的一条边始终看得全
        expect(now).toBeGreaterThan(r);
        last = now;
      }
    });
    it('自己在圈外：缩回去把自己也框进来；死了只看安全区', () => {
      expect(at(54, { x: 200, z: 0 }).radius).toBeCloseTo(224, 6);
      expect(at(54, { x: 295, z: 0 }).radius).toBe(300);
      expect(at(54, { x: 200, z: 0, alive: false }).radius).toBeCloseTo(70.2, 6);
    });
    it('放大后：安全区画得更大；圈外的怪不画；图外的敌人钉在边上、小一号，图里的照常', () => {
      const data = makeState({
        circle: { radius: 54, toRadius: 24 }, self: { x: 0, z: 0 },
        minimap: { monsters: [30, 0, 1, 200, 0, 1], fighters: [0, 30, 500, 0, 250, 500], loot: [], bags: [] },
      });
      const geo = createGeo(208, 300, 0, 4, minimapFocus(data));
      const { ctx, calls } = createFakeContext();
      drawMinimap(ctx, geo, data, 1);
      const arcs = calls.filter((c) => c.name === 'arc').map((c) => c.args as number[]);
      expect(arcs.some((a) => Math.abs(a[2]! - (54 / 70.2) * 100) < 1e-6)).toBe(true);
      const has = (x: number, y: number, r: number) => arcs.some((a) => Math.hypot(a[0]! - x, a[1]! - y) < 1e-6 && Math.abs(a[2]! - r) < 1e-6);
      const dots = arcs.filter((a) => a[2] === monsterDotStyle(1).radius);
      expect(dots).toHaveLength(1);
      const [ix, iy] = worldToMinimap(geo, 0, 30);
      expect(has(ix, iy, 3.2)).toBe(true);
      const pin = pinToMinimap(geo, 0, 250, 3);
      expect(pin.off).toBe(true);
      near([pin.px, pin.py], [104, 7]);
      expect(has(pin.px, pin.py, 2)).toBe(true);
      // 放大后地图比圆盘大，必须裁掉，而且裁剪要成对还原
      const count = (n: string) => calls.filter((c) => c.name === n).length;
      expect([count('save'), count('clip'), count('restore')]).toEqual([1, 1, 1]);
    });
  });
  it('稀有掉落（星陨 / 烬冠）画成四角星，和散件的方块、遗物的三角、首领的菱形都不一样；画在普通散件之上', () => {
    const star = rareStarPoints(50, 50, 10);
    expect(star).toHaveLength(8);
    near(star[0]!, [50, 40]);
    near(star[2]!, [60, 50]);
    // 凹进去的四个点离中心不到尖的一半。
    for (const i of [1, 3, 5, 7]) expect(Math.hypot(star[i]![0] - 50, star[i]![1] - 50)).toBeLessThan(5);
    const { ctx, calls } = createFakeContext();
    drawMinimap(ctx, createGeo(208, 300, 0, 4), makeState({ minimap: { loot: [60, 60, 7, 30, 30, 1, 0, 30, 4] } }), 1);
    // 稀有的不走方块；方块只有另外两件，而且都先画。
    const rects = calls.flatMap((c, i) => (c.name === 'fillRect' ? [i] : []));
    expect(rects).toHaveLength(2);
    expect(fillStyleAt(calls, RARITY_COLORS[7]!)[0]!).toBeGreaterThan(rects.at(-1)!);
  });
});

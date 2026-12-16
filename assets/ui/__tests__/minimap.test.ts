import { describe, expect, it } from 'vitest';
import { BOSS_TIER, MONSTER_TIERS, MONSTER_TOTAL_BUDGET, NORMAL_MONSTER_TIER_COUNT, RARITY_COLORS } from '../../sim/config.ts';
import {
  arrowPoints, BOSS_MARKER_MIN_TIER, createGeo, createMinimapView, drawMinimap, GROUND_BANDS, minimapScale, MONSTER_DOT_STYLE, monsterDotStyle,
  worldToMinimap, yawToMinimapDir,
} from '../minimap.ts';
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
  const NORMAL_TIERS = Array.from({ length: NORMAL_MONSTER_TIER_COUNT }, (_, i) => i + 1);
  /** "#rrggbb" → [r, g, b]。 */
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const colorDistance = (a: string, b: string) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]!));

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
  it('画出安全区（白实线）、下一圈（虚线）、凋零风暴挖洞、红点、品质色掉落、首领菱形和自己的箭头', () => {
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
});

// 量画面的调试入口（?probe=1，默认关）：网址怎么读、消息怎么认、报告里报了谁、位置对不对。
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, FIGHTER_RADIUS } from '../../sim/config.ts';
import type { MatchState } from '../../sim/types.ts';
import { isProbeReport, isProbeRequest, parseProbe, PROBE_DISTANCE_MAX, PROBE_DISTANCE_MIN } from '../../shared/probe-message.ts';
import { parseUrlOptions } from '../../ui/url-options.ts';
import { installProbeHold, PROBE_GLOBAL, PROBE_HOLD_GLOBAL, publishProbe } from '../../ui/probe-sink.ts';
import { buildProbeItems, PROBE_LIMIT, PROBE_LOOT_HEIGHT, type ProbeView } from '../probe-report.ts';
import { CAMERA_FOV, cameraOffset, DEFAULT_DISTANCE, MAX_DISTANCE, MIN_DISTANCE } from '../royale-camera.ts';
import { createProjector } from '../screen-projection.ts';

describe('网址参数和消息', () => {
  it('默认关：不写 probe=1 就什么都不发', () => {
    expect(parseProbe('')).toBeNull();
    expect(parseProbe('?auto=1&speed=8')).toBeNull();
    expect(parseProbe('?probe=0&dist=36')).toBeNull();
    expect(parseProbe('?dist=36')).toBeNull();
  });
  it('probe=1 打开；dist 在滚轮范围里才管镜头', () => {
    expect(parseProbe('?probe=1')).toEqual({ type: 'br-debug', kind: 'probe', distance: null });
    expect(parseProbe('?showcase=2&probe=1&dist=36')).toEqual({ type: 'br-debug', kind: 'probe', distance: 36 });
    for (const bad of ['5', '90', 'abc', '']) expect(parseProbe(`?probe=1&dist=${bad}`)?.distance).toBeNull();
    // 和镜头自己的范围是同一对数。
    expect([PROBE_DISTANCE_MIN, PROBE_DISTANCE_MAX]).toEqual([MIN_DISTANCE, MAX_DISTANCE]);
  });
  it('引擎只认格式对的请求；别的调试消息不会被当成它', () => {
    expect(isProbeRequest({ type: 'br-debug', kind: 'probe', distance: null })).toBe(true);
    expect(isProbeRequest({ type: 'br-debug', kind: 'probe', distance: 48 })).toBe(true);
    expect(isProbeRequest({ type: 'br-debug', kind: 'probe', distance: 500 })).toBe(false);
    expect(isProbeRequest({ type: 'br-debug', kind: 'probe' })).toBe(false);
    expect(isProbeRequest({ type: 'br-debug', kind: 'probe', distance: 36, hold: true })).toBe(true);
    expect(isProbeRequest({ type: 'br-debug', kind: 'probe', distance: 36, hold: 'yes' })).toBe(false);
    expect(isProbeRequest({ type: 'br-debug', kind: 'showcase', stage: 1 })).toBe(false);
    expect(isProbeRequest(null)).toBe(false);
    expect(isProbeReport({ type: 'br-probe', frame: 1, tick: 2, distance: 36, items: [] })).toBe(true);
    expect(isProbeReport({ type: 'br-hud', items: [] })).toBe(false);
  });
  it('不影响别的网址参数', () => {
    expect(parseUrlOptions('?auto=1&probe=1&dist=36')).toEqual({ auto: true, speed: null, move: null });
  });
  it('HUD 收到报告只是原样放到页面上', () => {
    const page: Record<string, unknown> = {};
    const report = { type: 'br-probe' as const, frame: 3, tick: 9, distance: 36, items: [] };
    publishProbe(report, page);
    expect(page[PROBE_GLOBAL]).toBe(report);
  });
  it('页面上的“停住”入口：只把真 / 假传出去，别的值一律当假', () => {
    const page: Record<string, unknown> = {}, sent: boolean[] = [];
    installProbeHold((hold) => sent.push(hold), page);
    const hold = page[PROBE_HOLD_GLOBAL] as (v: unknown) => void;
    hold(true);
    hold(false);
    hold('true');
    hold(undefined);
    expect(sent).toEqual([true, false, false, false]);
  });
});

describe('报告：画面里的对象各在屏幕的哪里', () => {
  /** 默认镜头看着 (0, 1, 0)，16:9。 */
  const off = cameraOffset(DEFAULT_DISTANCE);
  const project = createProjector({ eye: [off[0], off[1] + 1, off[2]], look: [0, 1, 0], fovY: CAMERA_FOV, aspect: 16 / 9 });
  const view: ProbeView = { project, groundAt: () => 0, ringAt: (x) => (x < -3 ? 2 : 1), focusX: 0, focusZ: 0, range: 60, bodyScale: (id) => (id === 0 ? 1.4 : 1) };
  const fighter = (id: number, x: number, z: number, alive = true) => ({ id, alive, x, z });
  const monster = (id: number, tier: number, x: number, z: number, alive = true) => ({ id, tier, alive, x, z, radius: 0.6 + tier * 0.1 });
  const anchor = (x: number, z: number, height: number, drawn?: boolean) => ({ x, y: 0, z, model: { height }, ...(drawn === undefined ? {} : { drawn }) });
  const state = {
    fighters: [fighter(0, 0, 0), fighter(1, 4, 2), fighter(2, -6, 1, false)],
    monsters: [monster(0, 1, -5, 3), monster(1, 2, 3, -4), monster(2, 3, 2, 5), monster(3, BOSS_TIER, 0, 8), monster(4, 1, 900, 0)],
    loot: [{ id: 0, alive: true, x: -2, z: -3, item: { rarity: 4 } }, { id: 1, alive: false, x: 1, z: 1, item: { rarity: 7 } }],
    bags: [{ id: 0, alive: true, x: 6, z: -2, items: [{ rarity: 2 }, { rarity: 5 }] }],
  } as unknown as MatchState;
  const anchors = {
    fighters: [anchor(0, 0, 1.9), anchor(4, 2, 1.9), anchor(-6, 1, 1.9)],
    // 2 号怪没画出来（身体池满了）；4 号怪远在画面外。
    monsters: [anchor(-5, 3, 1.4), anchor(3, -4, 1.6), anchor(2, 5, 2.75, false), anchor(0, 8, 5.2), anchor(900, 0, 1.4)],
  };
  const items = buildProbeItems(state, anchors, view);
  const find = (kind: string, id: number) => items.find((i) => i.kind === kind && i.id === id);

  it('自己排第一；死了的、没画出来的、画面外的不报', () => {
    expect(items[0]).toMatchObject({ kind: 'self', id: 0, tier: 0, boss: false });
    expect(items.map((i) => `${i.kind}:${i.id}`).sort()).toEqual(['bag:0', 'fighter:1', 'loot:0', 'monster:0', 'monster:1', 'monster:3', 'self:0']);
  });
  it('档位、首领、环带、身宽照实报', () => {
    expect(find('monster', 1)).toMatchObject({ tier: 2, boss: false, radius: 0.8, ring: 1 });
    expect(find('monster', 3)).toMatchObject({ tier: BOSS_TIER, boss: true });
    expect(find('monster', 0)?.ring).toBe(2);
    expect(find('loot', 0)?.tier).toBe(4);
    // 遗物报里面最好的那件的品质。
    expect(find('bag', 0)?.tier).toBe(5);
    // 主角放大 1.4 倍：身宽跟着放大。
    expect(find('self', 0)?.radius).toBeCloseTo(FIGHTER_RADIUS * 1.4, 2);
    expect(find('fighter', 1)?.radius).toBe(FIGHTER_RADIUS);
  });
  it('屏幕位置和镜头投影对得上：头在脚的正上方，屏幕右边是世界的 -X', () => {
    const me = find('self', 0)!;
    const foot = project(0, 0, 0), head = project(0, 1.9 * 1.4, 0);
    expect(me.fx).toBeCloseTo(foot.sx, 3);
    expect(me.fy).toBeCloseTo(foot.sy, 3);
    expect(me.hx).toBeCloseTo(head.sx, 3);
    expect(me.hy).toBeCloseTo(head.sy, 3);
    expect(me.hy).toBeLessThan(me.fy);
    expect(find('fighter', 1)!.fx).toBeLessThan(me.fx);
    const lootHead = project(-2, PROBE_LOOT_HEIGHT, -3);
    expect(find('loot', 0)!.hy).toBeCloseTo(lootHead.sy, 3);
  });
  it('“1 米在屏幕上多长”：横着比竖着长（俯视压扁），36 米镜头下 1 米大约是画面宽的 1/35', () => {
    const me = find('self', 0)!;
    // mx 是画面宽的比例、mz 是画面高的比例；换成像素（16:9）以后，横着的 1 米比往里的 1 米长约 1 / sin(57°) = 1.19 倍。
    expect((me.mx * 16) / (me.mz * 9)).toBeGreaterThan(1.1);
    expect((me.mx * 16) / (me.mz * 9)).toBeLessThan(1.3);
    expect(1 / me.mx).toBeGreaterThan(32);
    expect(1 / me.mx).toBeLessThan(38);
  });
  it('太多的时候只报近的，自己一定在', () => {
    const many = {
      fighters: [fighter(0, 0, 0)],
      monsters: Array.from({ length: 200 }, (_, i) => monster(i, 1, ((i % 20) - 10) * 0.8, (Math.floor(i / 20) - 5) * 0.8)),
      loot: [], bags: [],
    } as unknown as MatchState;
    const out = buildProbeItems(many, { fighters: [anchor(0, 0, 1.9)], monsters: many.monsters.map((m) => anchor(m.x, m.z, 1.4)) }, view);
    expect(out.length).toBe(PROBE_LIMIT);
    expect(out[0]!.kind).toBe('self');
  });
  it('粗筛距离以外的不报', () => {
    const near = buildProbeItems(state, anchors, { ...view, range: 3 });
    expect(near.map((i) => `${i.kind}:${i.id}`)).toEqual(['self:0']);
  });
});

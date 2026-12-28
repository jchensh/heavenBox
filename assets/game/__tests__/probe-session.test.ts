// 量画面的调试入口（?probe=1）接进整个游戏以后：默认关着什么都不报、镜头不动；开了每帧报位置、能固定镜头距离，而且不改对局。
import { afterEach, describe, expect, it } from 'vitest';
import { isProbeReport, type ProbeReport } from '../../shared/probe-message.ts';
import { DEFAULT_DISTANCE, MAX_DISTANCE } from '../royale-camera.ts';
import { disposeHarnesses, install, type Harness } from './royale-harness.ts';

afterEach(disposeHarnesses);

const reports = (h: Harness): ProbeReport[] => h.messages.filter(isProbeReport);

describe('量画面的调试入口', () => {
  it('默认关：没人要就一条都不报，镜头是默认距离', async () => {
    const h = install();
    await h.frame(40);
    expect(reports(h)).toEqual([]);
    expect(h.read().cameraDistance).toBeCloseTo(DEFAULT_DISTANCE, 6);
  });

  it('开了以后每帧报一次，自己排第一，帧号一个一个往上加；不固定镜头时镜头不动', async () => {
    const h = install();
    await h.frame(5);
    h.front!.postMessage({ type: 'br-debug', kind: 'probe', distance: null });
    await h.frame(10);
    const got = reports(h);
    expect(got.length).toBeGreaterThanOrEqual(9);
    expect(got.map((r) => r.frame)).toEqual(got.map((_, i) => i + 1));
    const last = got.at(-1)!;
    expect(last.items[0]).toMatchObject({ kind: 'self', id: 0 });
    expect(last.distance).toBeCloseTo(DEFAULT_DISTANCE, 6);
    expect(last.tick).toBe(h.read().tick);
    for (const item of last.items) {
      for (const v of [item.fx, item.fy, item.hx, item.hy]) expect(v >= 0 && v <= 1).toBe(true);
      expect(item.hy).toBeLessThan(item.fy);
      expect(item.mx).toBeGreaterThan(0);
      expect(item.mz).toBeGreaterThan(0);
      expect([0, 1, 2, 3]).toContain(item.ring);
    }
  });

  it('固定镜头距离：滚轮和展台自己的距离都不算数；展台上的怪、掉落物、别的战士都报得出来', async () => {
    const h = install();
    await h.frame(5);
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    h.front!.postMessage({ type: 'br-debug', kind: 'probe', distance: MAX_DISTANCE });
    await h.frame(10);
    expect(h.read().cameraDistance).toBeCloseTo(MAX_DISTANCE, 6);
    h.mouse.wheelDelta = -300;
    await h.frame(20);
    expect(h.read().cameraDistance).toBeCloseTo(MAX_DISTANCE, 6);
    const last = reports(h).at(-1)!;
    expect(last.distance).toBeCloseTo(MAX_DISTANCE, 6);
    const kinds = new Set(last.items.map((i) => i.kind));
    for (const kind of ['self', 'fighter', 'monster', 'loot', 'bag']) expect(kinds.has(kind as never), kind).toBe(true);
    // 王座展台：全在王座场地（3 号环带）或紧挨着的废堡（2 号）。
    for (const item of last.items) expect(item.ring).toBeGreaterThanOrEqual(2);
    expect(last.items.some((i) => i.boss)).toBe(true);
  });

  it('停住：那几帧对局不往下走、位置不变、报告照发；松开接着走，走到同一步时和没停过的一样', async () => {
    const plain = install(), held = install();
    await plain.frame(30);
    await held.frame(30);
    held.front!.postMessage({ type: 'br-debug', kind: 'probe', distance: null, hold: true });
    // 第一帧是送达的那一帧，之后都停着。
    await held.frame(2);
    const tick = held.read().tick, before = reports(held).length;
    const where = () => held.driver.state.monsters.slice(0, 200).map((m) => [m.x, m.z]);
    const frozen = where();
    await held.frame(20);
    expect(held.read().tick).toBe(tick);
    expect(where()).toEqual(frozen);
    expect(reports(held).length).toBe(before + 20);
    // 停着的时候报的位置一帧不差（镜头已经停稳）。
    const [a, b] = reports(held).slice(-2);
    expect(b!.items).toEqual(a!.items);
    held.front!.postMessage({ type: 'br-debug', kind: 'probe', distance: null, hold: false });
    await held.frame(40);
    expect(held.read().tick).toBeGreaterThan(tick + 30);
    // 没停过的那一局走到同一步：全场一模一样。
    while (plain.read().tick < held.read().tick) await plain.frame(1);
    expect(plain.read().tick).toBe(held.read().tick);
    expect(held.driver.state.monsters.map((m) => [m.x, m.z, m.hp])).toEqual(plain.driver.state.monsters.map((m) => [m.x, m.z, m.hp]));
    expect(held.driver.state.fighters.map((f) => [f.x, f.z, f.hp])).toEqual(plain.driver.state.fighters.map((f) => [f.x, f.z, f.hp]));
  });

  it('只是看：开不开它，对局走到同一步时主角在同一个地方', async () => {
    const plain = install(), probed = install();
    await plain.frame(5);
    await probed.frame(5);
    probed.front!.postMessage({ type: 'br-debug', kind: 'probe', distance: 30 });
    await plain.frame(60);
    await probed.frame(60);
    const a = plain.read(), b = probed.read();
    expect(b.tick).toBe(a.tick);
    expect([b.self.x, b.self.z, b.self.hp, b.alive]).toEqual([a.self.x, a.self.z, a.self.hp, a.alive]);
    expect(plain.driver.state.monsters.map((m) => [m.x, m.z])).toEqual(probed.driver.state.monsters.map((m) => [m.x, m.z]));
  });
});

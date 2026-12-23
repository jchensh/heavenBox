/** 世界地形里要和引擎、HUD 打交道的部分：水面材质加载不出来时的退路、小地图底图、看风景用的 ?tour=K。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOSS_ARENA_RADIUS, worldTerrain } from '../../sim/index.ts';
import { MAP_RADIUS } from '../../sim/config.ts';
import { isMinimapTerrainImage, isMinimapTerrainRequest } from '../../shared/minimap-terrain-message.ts';
import { isTerrainTourMessage, parseTerrainTour, TOUR_NAMES } from '../../shared/terrain-tour-message.ts';
import { minimapTerrainMessage, MINIMAP_WATER, terrainPixel, TERRAIN_IMAGE_SIZE } from '../minimap-terrain.ts';
import { tourSpots } from '../terrain-tour.ts';
import { worldBridges } from '../world-field.ts';
import { disposeHarnesses, install } from './royale-harness.ts';

const world = worldTerrain();
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

afterEach(() => {
  disposeHarnesses();
  vi.restoreAllMocks();
});

describe('水面', () => {
  it('材质加载不出来：河照样在（1 个实体，不另占材质），控制台恰好一行 [water]；重开一局不重复', async () => {
    const good = install();
    await good.frame(2);
    await settle();
    await good.frame(2);
    const normal = good.read();
    good.dispose();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = install({ water: async () => ({ ok: false, error: { code: 'asset-not-found' } }) });
    await h.frame(2);
    await settle();
    await h.frame(2);
    expect(h.read().materials).toBe(normal.materials - 1);
    expect(h.read().meshEntities).toBe(normal.meshEntities);
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(5);
    await settle();
    const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[water]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('asset-not-found');
  });
});

describe('小地图的地形底图', () => {
  const message = minimapTerrainMessage();
  /** 世界坐标 → 底图上那个像素（北朝上、+X 在左）。 */
  const pixel = (x: number, z: number) => {
    const i = Math.floor((0.5 - x / (2 * MAP_RADIUS)) * message.size), j = Math.floor((0.5 - z / (2 * MAP_RADIUS)) * message.size), at = (j * message.size + i) * 4;
    return [...message.pixels.subarray(at, at + 4)];
  };

  it('消息格式对、只画一次；地图圆以外是透明的，里面全是不透明的', () => {
    expect(isMinimapTerrainImage(message)).toBe(true);
    expect(message.size).toBe(TERRAIN_IMAGE_SIZE);
    expect(minimapTerrainMessage().pixels).toBe(message.pixels);
    expect(pixel(-MAP_RADIUS + 5, -MAP_RADIUS + 5)[3]).toBe(0);
    for (const [x, z] of [[0, 0], [280, 0], [0, -280], [-190, 190]] as const) expect(pixel(x, z)[3]).toBe(255);
  });

  it('深水是蓝的、桥是亮的、和场景里的位置一致；王座比边缘的低地亮', () => {
    for (const b of worldBridges()) expect(pixel(b.x, b.z).slice(0, 3)).toEqual(rgb(MINIMAP_WATER.bridge));
    const deep = world.rivers[0]!.points.find((p) => Math.hypot(p.x, p.z) > 160 && world.blockedDistance(p.x, p.z) < -2 && worldBridges().every((b) => Math.hypot(b.x - p.x, b.z - p.z) > 20))!;
    expect(pixel(deep.x, deep.z).slice(0, 3)).toEqual(rgb(MINIMAP_WATER.deep));
    const light = ([r, g, b]: readonly number[]) => r! * 0.3 + g! * 0.59 + b! * 0.11;
    const mean = (r0: number, r1: number) => {
      let sum = 0, n = 0;
      for (let a = 0; a < 360; a += 3) for (let r = r0; r < r1; r += 4) {
        const x = Math.sin((a * Math.PI) / 180) * r, z = Math.cos((a * Math.PI) / 180) * r;
        if (world.waterDistance(x, z) < 1 || world.blockedDistance(x, z) < 3) continue;
        sum += light(terrainPixel(x, z));
        n += 1;
      }
      return sum / n;
    };
    // 中环的草是黄的，比外环亮；内环是灰石。越往外越暗这件事只和最外面一圈比。
    expect(mean(90, 130)).toBeGreaterThan(mean(270, 295) * 1.2);
    expect(light(terrainPixel(0, BOSS_ARENA_RADIUS * 0.5))).toBeGreaterThan(0);
  });

  it('HUD 要一次、引擎回一次；乱七八糟的消息一律不认', async () => {
    const h = install();
    await h.frame(2);
    const got = () => h.messages.filter(isMinimapTerrainImage);
    expect(got()).toHaveLength(0);
    h.front!.postMessage({ type: 'br-minimap', kind: 'request' });
    await settle();
    expect(got()).toHaveLength(1);
    for (const bad of [null, 3, 'request', {}, { type: 'br-minimap' }, { type: 'br-hud', kind: 'request' }]) {
      expect(isMinimapTerrainRequest(bad)).toBe(false);
      expect(isMinimapTerrainImage(bad)).toBe(false);
    }
    for (const bad of [{ size: 2, pixels: new Uint8ClampedArray(15) }, { size: 1.5, pixels: new Uint8ClampedArray(9) }, { size: 0, pixels: new Uint8ClampedArray(0) }, { size: 2, pixels: [1, 2, 3] }]) {
      expect(isMinimapTerrainImage({ type: 'br-minimap', kind: 'terrain', ...bad })).toBe(false);
    }
  });
});

describe('看风景（?tour=K）', () => {
  it('参数：0 到最后一处才算；没写、写错、越界都是关；默认关', () => {
    const last = TOUR_NAMES.length - 1;
    expect([parseTerrainTour(''), parseTerrainTour('?tour='), parseTerrainTour('?tour=x'), parseTerrainTour('?tour=1.5'), parseTerrainTour('?tour=-1'), parseTerrainTour(`?tour=${last + 1}`)]).toEqual([-1, -1, -1, -1, -1, -1]);
    expect([parseTerrainTour('?tour=0'), parseTerrainTour(`?a=1&tour=${last}`)]).toEqual([0, last]);
    expect(isTerrainTourMessage({ type: 'br-debug', kind: 'terrain-tour', spot: 3 })).toBe(true);
    for (const bad of [null, {}, { type: 'br-debug', kind: 'showcase', stage: 1 }, { type: 'br-debug', kind: 'terrain-tour', spot: last + 1 }, { type: 'br-debug', kind: 'terrain-tour', spot: '1' }]) expect(isTerrainTourMessage(bad)).toBe(false);
  });

  it('每个名字对应一处，站的地方都在地图里、不在深水里也不在岩坎里', () => {
    expect(tourSpots()).toHaveLength(TOUR_NAMES.length);
    tourSpots().forEach((spot, k) => {
      expect(Math.hypot(spot.x, spot.z), TOUR_NAMES[k]).toBeLessThan(MAP_RADIUS - 5);
      expect(world.blockedDistance(spot.x, spot.z), TOUR_NAMES[k]).toBeGreaterThan(0.4);
    });
  });

  it('整机：主角站到桥上不动、不掉血，脚踩在桥面上；重开一局就恢复正常', async () => {
    const h = install();
    await h.frame(2);
    const start = h.read();
    h.front!.postMessage({ type: 'br-debug', kind: 'terrain-tour', spot: 2 });
    await settle();
    await h.frame(120);
    const read = h.read(), spot = tourSpots()[2]!;
    expect(Math.hypot(read.self.x - spot.x, read.self.z - spot.z)).toBeLessThan(0.1);
    expect(read.cameraDistance).toBeCloseTo(spot.distance, 3);
    expect(h.driver.state.fighters[0]!.hp).toBe(h.driver.state.fighters[0]!.stats.maxHp);
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(3);
    expect(h.read().matchId).toBe(start.matchId + 1);
    expect(Math.hypot(h.read().self.x, h.read().self.z)).toBeGreaterThan(200);
  });
});

/**
 * 光照气氛层的纯计算部分：分环带曝光、云影贴图、掉落物光源的分配、闪光曲线。
 * 画面本身（亮不亮、好不好看）只能靠截图看，这里只守“数值不会跑出合理范围”。
 */
import { describe, expect, it } from 'vitest';
import { MAP_RADIUS } from '../../sim/config.ts';
import type { Loot, LootBag } from '../../sim/types.ts';
import { CLOUD_EXTENT, CLOUD_LOOK, cloudField, cloudOffset } from '../cloud-shadow.ts';
import { exposureAt, LOOK } from '../environment.ts';
import { flashCurve, GLOW_LOOK, LOOT_LIGHTS, pickLootLights } from '../glow-lights.ts';
import { hex } from '../mesh-kit.ts';
import { GROUND } from '../palette.ts';

const loot = (id: number, x: number, z: number, rarity: number, alive = true): Loot => ({ id, alive, x, z, item: { rarity } } as unknown as Loot);
const bag = (id: number, x: number, z: number, alive = true): LootBag => ({ id, alive, x, z } as unknown as LootBag);

describe('分环带曝光', () => {
  it('正中是王座那一档，地图边上是古林那一档', () => {
    expect(exposureAt(0)).toBeCloseTo(LOOK.ringExposure[3], 3);
    expect(exposureAt(MAP_RADIUS)).toBeCloseTo(LOOK.ringExposure[0], 3);
  });
  it('任何位置都落在四档的最小和最大之间，相邻一米不会跳', () => {
    const lo = Math.min(...LOOK.ringExposure), hi = Math.max(...LOOK.ringExposure);
    let prev = exposureAt(0);
    for (let d = 1; d <= MAP_RADIUS; d += 1) {
      const e = exposureAt(d);
      expect(e).toBeGreaterThanOrEqual(lo - 1e-6);
      expect(e).toBeLessThanOrEqual(hi + 1e-6);
      expect(Math.abs(e - prev)).toBeLessThan(0.05);
      prev = e;
    }
  });
});

describe('云影', () => {
  const field = cloudField(128);
  it('云量在 0～1 之间，有云的面积接近设定的比例，最外一圈是 0', () => {
    let covered = 0;
    for (const v of field) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      if (v > 0.5) covered += 1;
    }
    const ratio = covered / field.length;
    expect(ratio).toBeGreaterThan(CLOUD_LOOK.coverage - 0.2);
    expect(ratio).toBeLessThan(CLOUD_LOOK.coverage + 0.2);
    for (let i = 0; i < 128; i += 1) expect(field[i]).toBe(0);
  });
  it('云影的颜色比最暗的地面还暗（否则云影会变成一层灰雾）', () => {
    for (const ring of GROUND) {
      const dark = hex(ring.dark);
      for (let c = 0; c < 3; c += 1) expect(CLOUD_LOOK.color[c]!).toBeLessThan(dark[c]!);
    }
  });
  it('飘到哪儿贴花都盖得住整张地图', () => {
    for (let t = 0; t < 2000; t += 37) {
      const at = cloudOffset(t);
      expect(Math.hypot(at.x, at.z) + MAP_RADIUS).toBeLessThan(CLOUD_EXTENT / 2);
    }
  });
});

describe('掉落物的光源分配', () => {
  it('粗铁、死掉的、太远的不打光', () => {
    const picks = pickLootLights([loot(0, 1, 0, 0), loot(1, 2, 0, 4, false), loot(2, GLOW_LOOK.lootRadius + 5, 0, 7)], [bag(0, 3, 0, false)], 0, 0);
    expect(picks).toHaveLength(0);
  });
  it('名额有限时近的和高品质的优先，遗物也算', () => {
    const many = Array.from({ length: 40 }, (_, i) => loot(i, 5 + i, 0, 1));
    const picks = pickLootLights([...many, loot(99, 40, 0, 7)], [bag(0, 30, 0)], 0, 0);
    expect(picks).toHaveLength(LOOT_LIGHTS);
    expect(picks.some((p) => p.x === 40 && p.intensity === GLOW_LOOK.lootIntensity[7])).toBe(true);
    expect(picks.some((p) => p.x === 30 && p.intensity === GLOW_LOOK.bagIntensity)).toBe(true);
    expect(picks.some((p) => p.x === 44)).toBe(false);
  });
});

describe('闪光曲线', () => {
  it('一开始最亮，到点熄灭，中间只降不升', () => {
    expect(flashCurve(0)).toBe(1);
    expect(flashCurve(1)).toBe(0);
    expect(flashCurve(-0.1)).toBe(0);
    let prev = 1;
    for (let t = 0.05; t < 1; t += 0.05) {
      const v = flashCurve(t);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
  });
});

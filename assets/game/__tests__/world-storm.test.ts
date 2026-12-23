/**
 * 世界地形上的风暴压暗层：坡陡了、有了河谷和岩坎以后，“风暴里的地面一定是暗的”照样成立（旧地形上的同一条要求在 storm-ground.test.ts，标准一样：漏亮不到 3%）。
 */
import { Transform } from '@forgeax/engine/scene';
import { describe, expect, it } from 'vitest';
import type { CircleState } from '../../sim/types.ts';
import { CircleView } from '../circle-view.ts';
import { createMaterials } from '../materials.ts';
import type { MeshKit } from '../mesh-kit.ts';
import { DEFAULT_DISTANCE, visibleGroundRadius } from '../royale-camera.ts';
import { createWorldField } from '../world-field.ts';
import { assetWorld } from './asset-world.ts';

const field = createWorldField();
const circleOf = (radius: number, shrinking = false): CircleState => ({ cx: 0, cz: 0, radius, fromRadius: radius, toRadius: radius, phase: 1, shrinking, ticksToNextChange: 100, damagePercentPerSecond: 1 });
const RANGE = visibleGroundRadius(DEFAULT_DISTANCE, 16 / 9);

/** 压暗层在 (x, z) 处比“从天上看到的那一层”高多少米；没盖到返回 -Infinity。 */
function clearance(kit: MeshKit, scale: number): (x: number, z: number) => number {
  const cells = new Map<string, number[]>(), CELL = 6;
  const px = (v: number) => kit.positions[v * 3]! * scale, pz = (v: number) => kit.positions[v * 3 + 2]! * scale;
  for (let t = 0; t < kit.indices.length; t += 3) {
    const v = [kit.indices[t]!, kit.indices[t + 1]!, kit.indices[t + 2]!], xs = v.map(px), zs = v.map(pz);
    for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i += 1) for (let j = Math.floor(Math.min(...zs) / CELL); j <= Math.floor(Math.max(...zs) / CELL); j += 1) {
      const key = `${i},${j}`, list = cells.get(key);
      if (list) list.push(t);
      else cells.set(key, [t]);
    }
  }
  return (x, z) => {
    let best = -Infinity;
    for (const t of cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
      const [a, b, c] = [kit.indices[t]!, kit.indices[t + 1]!, kit.indices[t + 2]!];
      const d = (pz(b) - pz(c)) * (px(a) - px(c)) + (px(c) - px(b)) * (pz(a) - pz(c));
      if (Math.abs(d) < 1e-9) continue;
      const u = ((pz(b) - pz(c)) * (x - px(c)) + (px(c) - px(b)) * (z - pz(c))) / d, w = ((pz(c) - pz(a)) * (x - px(c)) + (px(a) - px(c)) * (z - pz(c))) / d;
      if (u < -1e-6 || w < -1e-6 || u + w > 1 + 1e-6) continue;
      best = Math.max(best, u * kit.positions[a * 3 + 1]! + w * kit.positions[b * 3 + 1]! + (1 - u - w) * kit.positions[c * 3 + 1]!);
    }
    return best - field.seen(x, z);
  };
}

describe('世界地形上的风暴', () => {
  it('站在圈外各处（河谷、岩坎、山脊、王座的坡上）：身边看得到的、在风暴里的地面漏亮不到 3%；圈在收的时候也一样', () => {
    const { world, assets, liveAssets } = assetWorld(), before = liveAssets(), materials = createMaterials(assets);
    const view = new CircleView(world, assets, materials, field.cover);
    const report: string[] = [];
    for (const shrinking of [false, true]) for (const radius of [240, 186, 135, 90, 54, 24]) for (let k = 0; k < 12; k += 1) {
      const angle = (k / 12) * Math.PI * 2 + radius * 0.01, out = radius + 14, fx = Math.sin(angle) * out, fz = Math.cos(angle) * out;
      if (out > 290) continue;
      const circle = circleOf(radius, shrinking);
      view.update(circle, 0, fx, fz);
      const scale = (world.get(view.edgeEntity, Transform).unwrap() as unknown as { scale: number[] }).scale[0]!;
      const above = clearance(view.edgeKit!, scale);
      let storm = 0, bright = 0;
      for (let i = -24; i <= 24; i += 1) for (let j = -24; j <= 24; j += 1) {
        const x = fx + (i / 24) * RANGE + 0.13, z = fz + (j / 24) * RANGE + 0.07;
        if (Math.hypot(x - fx, z - fz) > RANGE || Math.hypot(x, z) > 298 || Math.hypot(x, z) < radius + 1) continue;
        storm += 1;
        if (above(x, z) <= 0) bright += 1;
      }
      if (bright / storm >= 0.03) report.push(`圈 ${radius} 米、方位 ${Math.round((angle * 180) / Math.PI) % 360} 度${shrinking ? '、在收' : ''}：漏亮 ${((bright / storm) * 100).toFixed(1)}%`);
    }
    view.dispose();
    materials.dispose();
    expect(liveAssets()).toBe(before);
    expect(report).toEqual([]);
  }, 60_000);
});

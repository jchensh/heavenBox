/**
 * 焦土上的余烬裂纹：王座外的焦土和古龙吐息烧出来的那道疤里，零星的、还没凉透的裂缝。
 * 画法就是王庭地面上那种（landmark.ts 的 emberCrack），这里只决定裂在哪。用公共的 glow 材质，全部拼成一张网格，1 个实体。
 */
import { scorchedAt, worldTerrain } from '../sim/index.ts';
import { emberCrack } from './landmark.ts';
import { MeshKit } from './mesh-kit.ts';
import { hash2, type HeightField } from './terrain-mesh.ts';

/** 试多少个起点；焦到几成才裂。 */
const TRIES = 420;
const BURNT = 0.72;

export function buildEmberScarKit(field: HeightField): MeshKit {
  const world = worldTerrain(), kit = new MeshKit();
  const fine = (x: number, z: number): boolean => scorchedAt(x, z) > BURNT && world.roadDistance(x, z) > 3 && world.blockedDistance(x, z) > 2.6 && world.waterDistance(x, z) > 4;
  for (let c = 0; c < TRIES; c += 1) {
    const r0 = 47 + hash2(c, 401) * 128, a0 = hash2(c, 907) * Math.PI * 2;
    let x = Math.sin(a0) * r0, z = Math.cos(a0) * r0;
    if (!fine(x, z)) continue;
    // 顺着往外的方向歪歪扭扭地裂出去。
    let turn = Math.atan2(x, z) + (hash2(c, 53) - 0.5) * 2.4;
    const points: [number, number][] = [[x, z]];
    for (let s = 0; s < 3 + Math.floor(hash2(c, 37) * 3); s += 1) {
      const step = 1.5 + hash2(c, 60 + s) * 1.8;
      x += Math.sin(turn) * step;
      z += Math.cos(turn) * step;
      if (!fine(x, z)) break;
      points.push([x, z]);
      turn += (hash2(c, 80 + s) - 0.5) * 1.6;
    }
    if (points.length > 2) emberCrack(kit, field, points, c + 700, 0.2 + hash2(c, 5) * 0.16, 0.35 + hash2(c, 7) * 0.4);
  }
  return kit;
}

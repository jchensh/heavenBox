/**
 * 地表细节的权重（../ground-weights.ts）：和地面颜色用的是同一份地貌判定（world-ground.ts 的 landformAt），
 * 所以“颜色在哪里变，质地就在哪里变”。这里核三件事：数本身合规、配方盖的先后和颜色一样、和颜色的边对得上。
 */
import { describe, expect, it } from 'vitest';
import { MAP_RADIUS } from '../../sim/config.ts';
import { RECIPES, type GroundRecipe } from '../ground-look.ts';
import { groundWeights, weightsOf } from '../ground-weights.ts';
import { mix } from '../mesh-kit.ts';
import { ringColor } from '../terrain-mesh.ts';
import { landformAt, worldGroundColor, type Landforms } from '../world-ground.ts';

const NONE: Landforms = { plains: 0, ruins: 0, arena: 0, burnt: 0, wet: 0, lush: 0, rock: 0, beach: 0, lake: false, bed: 0, water: 99, cliff: 0 };
const flat = (r: GroundRecipe) => [r.grass, r.soil, r.stone, r.rock, r.wet];
const close = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-9);
/** 全图撒点（每 7 米一个，含断崖外面一圈）。 */
const points: [number, number][] = [];
for (let x = -340; x <= 340; x += 7) for (let z = -340; z <= 340; z += 7) points.push([x + 0.37, z - 0.21]);

describe('地表细节的权重', () => {
  it('每种配方四层加起来都是 1，湿度在 0～1', () => {
    for (const [name, r] of Object.entries(RECIPES)) {
      expect([name, Math.abs(r.grass + r.soil + r.stone + r.rock - 1) < 1e-9]).toEqual([name, true]);
      expect([name, r.wet >= 0 && r.wet <= 1]).toEqual([name, true]);
    }
  });

  it('全图每一处：四层都不是负的、加起来是 1，湿度在 0～1', () => {
    for (const [x, z] of points) {
      const w = groundWeights(x, z);
      const sum = w[0] + w[1] + w[2] + w[3];
      if (!(Math.abs(sum - 1) < 1e-9) || w.some((v) => v < -1e-12 || v > 1 + 1e-12)) throw new Error(`(${x}, ${z}) 的权重不对：${w.join(', ')}`);
    }
  });

  it('单一地貌就是那种地貌的配方；盖的先后和颜色一样（王座盖住焦土，断崖盖住一切）', () => {
    expect(close(weightsOf(NONE), flat(RECIPES.forest))).toBe(true);
    expect(close(weightsOf({ ...NONE, plains: 1 }), flat(RECIPES.plains))).toBe(true);
    expect(close(weightsOf({ ...NONE, plains: 1, ruins: 1 }), flat(RECIPES.ruins))).toBe(true);
    expect(close(weightsOf({ ...NONE, arena: 1, burnt: 1, ruins: 1 }), flat(RECIPES.arena))).toBe(true);
    expect(close(weightsOf({ ...NONE, bed: 1, beach: 1 }), flat(RECIPES.bed))).toBe(true);
    expect(close(weightsOf({ ...NONE, cliff: 1, arena: 1 }), flat(RECIPES.cliff))).toBe(true);
    // 浓度也照颜色那边：焦土最浓只盖 94%，湿地 90%，河岸湿草 72%，滩 85%。
    const burnt = weightsOf({ ...NONE, burnt: 1 });
    expect(burnt[0]).toBeCloseTo(RECIPES.forest.grass * 0.06, 9);
    expect(weightsOf({ ...NONE, wet: 1 })[4]).toBeCloseTo(0.9, 9);
    expect(weightsOf({ ...NONE, lush: 1 })[0]).toBeCloseTo(RECIPES.forest.grass + (1 - RECIPES.forest.grass) * 0.72, 9);
    // 湖滨是沙、河滩是卵石。
    expect(weightsOf({ ...NONE, beach: 1, lake: true })[1]).toBeGreaterThan(weightsOf({ ...NONE, beach: 1, lake: false })[1]);
    expect(weightsOf({ ...NONE, beach: 1, lake: false })[2]).toBeGreaterThan(0.6);
  });

  it('和颜色的边对得上：颜色只是四环主色的地方，权重也只是四环的配方；颜色被某种地貌盖过的地方，权重也跟着变了', () => {
    let plain = 0, painted = 0, cases = 0;
    for (const [x, z] of points) {
      const f = landformAt(x, z);
      const ringOnly = weightsOf({ ...NONE, plains: f.plains, ruins: f.ruins });
      const here = groundWeights(x, z);
      const anyLandform = f.arena + f.burnt + f.wet + f.lush + f.rock + f.beach + f.bed + f.cliff > 0;
      if (!anyLandform) {
        plain += 1;
        expect(close(here, ringOnly)).toBe(true);
        continue;
      }
      painted += 1;
      // 王座、焦土、湿地、碎石、水底、断崖的配方和哪个环带都不一样：这些地貌够浓的地方，权重必须明显偏离环带的配方。
      const strong = Math.max(f.arena, f.burnt, f.wet, f.rock, f.bed, f.cliff);
      if (strong > 0.5) {
        cases += 1;
        const moved = here.reduce((sum, v, i) => sum + Math.abs(v - ringOnly[i]!), 0);
        if (!(moved > 0.2)) throw new Error(`(${x}, ${z}) 颜色已经换成别的地貌，权重却没动：${here.join(', ')}`);
      }
    }
    // 两类点都量到了，不是空过。
    expect(plain).toBeGreaterThan(1000);
    expect(painted).toBeGreaterThan(1000);
    expect(cases).toBeGreaterThan(300);
  });

  it('颜色那一头确实是从同一份 landformAt 来的：没有任何地貌、离水远、地势平的地方，颜色只差高低明暗那一个倍数', () => {
    let checked = 0;
    for (const [x, z] of points) {
      const f = landformAt(x, z);
      if (f.arena + f.burnt + f.wet + f.lush + f.rock + f.beach + f.bed + f.cliff > 0 || f.water < 6 || Math.hypot(x, z) > MAP_RADIUS - 2) continue;
      const base = mix(mix(ringColor(0, x, z), ringColor(1, x, z), f.plains), ringColor(2, x, z), f.ruins), got = worldGroundColor(x, z);
      const k = got[1] / base[1];
      expect(Math.abs(got[0] - base[0] * k) + Math.abs(got[2] - base[2] * k)).toBeLessThan(1e-9);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('四个环带各有各的质地：古林以草为主，原野草和土各半，废堡以碎石和土为主，王座是岩面', () => {
    expect(RECIPES.forest.grass).toBeGreaterThan(0.7);
    expect(Math.abs(RECIPES.plains.grass - RECIPES.plains.soil)).toBeLessThan(0.2);
    expect(RECIPES.ruins.stone + RECIPES.ruins.soil).toBeGreaterThan(0.9);
    expect(RECIPES.arena.rock).toBe(1);
    // 王座场地正中。
    expect(close(groundWeights(0.5, 0.5), flat(RECIPES.arena))).toBe(true);
  });
});

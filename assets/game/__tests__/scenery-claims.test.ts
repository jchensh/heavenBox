/**
 * 占位那一头的“让位”：美术模型接管了哪一部分，代码拼的占位就少画哪一部分，其余的一个顶点都不变。
 *  - 废墟：addRuin 按段落位掩码少画（地基和铜绿屋面板永远画）；
 *  - 地标：buildThrone / buildThroneGlow 按构件少画，LandmarkView.applyClaims 只重建那两个实体；
 *  - 整张地图：createScenery.setClaims 只重建变了的那一半（摆设块 / 装饰块）。
 * “什么都不接管时和改动之前逐顶点相同”由 scenery-golden.test.ts 守着；这里守的是“接管一部分时，剩下的部分还是原样”。
 */
import { MeshFilter } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { RUIN_ALL_SECTIONS, RUIN_FLOOR, RUIN_SECTIONS, ruinSectionBit } from '../env-rules.ts';
import { planDecor } from '../ground-decor.ts';
import { LANDMARK_PARTS, type LandmarkPartId } from '../landmark-layout.ts';
import { buildThrone, buildThroneGlow, createLandmark } from '../landmark.ts';
import { createMaterials } from '../materials.ts';
import { MeshKit } from '../mesh-kit.ts';
import { addRuin, buildSceneryKits, createScenery } from '../scenery.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { entityFingerprint, kitFingerprint } from './scenery-golden-scenes.ts';

const field = createHeightField();
const golden = JSON.parse(readFileSync('assets/game/__tests__/scenery-golden.baseline.json', 'utf8')) as Record<string, string>;
const SEED = 20261214;
vi.setConfig({ testTimeout: 30_000 });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function ruin(o: Obstacle, skip?: number): MeshKit {
  const kit = new MeshKit();
  if (skip === undefined) addRuin(kit, o, 1.25);
  else addRuin(kit, o, 1.25, skip);
  return kit;
}

describe('占位废墟按段落少画', () => {
  const samples: Obstacle[] = [];
  for (const r of [3, 4, 5]) for (const z of [0, 13.5, 27]) for (const x of [60, 141]) samples.push({ kind: 'ruin', x, z, r, variant: 0.37 });

  it('不传位掩码 = 传 0 = 全画；每个段落各自画了东西；少画哪几段，三角形就正好少那几段的', () => {
    for (const o of samples) {
      const full = ruin(o);
      expect(kitFingerprint(ruin(o, 0))).toBe(kitFingerprint(full));
      let sum = 0;
      for (const section of RUIN_SECTIONS) {
        const without = ruin(o, ruinSectionBit(section));
        const own = full.triangleCount - without.triangleCount;
        // 破旗只有半径 2.4 以上的废墟才有；这里的样本都比它大，六个段落都有东西。
        expect(own, `${section} r=${o.r}`).toBeGreaterThan(0);
        sum += own;
      }
      const base = ruin(o, RUIN_ALL_SECTIONS);
      expect(full.triangleCount - base.triangleCount).toBe(sum);
      // 任意两段一起跳过 = 各自跳过的和。
      const two = ruin(o, ruinSectionBit('wall') | ruinSectionBit('pillar'));
      expect(full.triangleCount - two.triangleCount).toBe(2 * full.triangleCount - ruin(o, ruinSectionBit('wall')).triangleCount - ruin(o, ruinSectionBit('pillar')).triangleCount);
    }
  });

  it('六段全让出去以后，剩下的是地基圆台 + 那块铜绿屋面板：占地还是碰撞圆，最高不过地基面上 15 厘米', () => {
    for (const o of samples) {
      const base = ruin(o, RUIN_ALL_SECTIONS);
      expect(base.triangleCount).toBeGreaterThan(0);
      let far = 0, top = -Infinity;
      for (let i = 0; i < base.positions.length; i += 3) {
        far = Math.max(far, Math.hypot(base.positions[i]! - o.x, base.positions[i + 2]! - o.z));
        top = Math.max(top, base.positions[i + 1]! - 1.25);
      }
      expect(far / o.r).toBeGreaterThan(0.97);
      expect(far / o.r).toBeLessThanOrEqual(1.03);
      expect(top).toBeLessThanOrEqual(RUIN_FLOOR + 0.15);
      expect(top).toBeGreaterThanOrEqual(RUIN_FLOOR);
    }
  });

  it('少画的只是那几段：把全画的网格里那几段的顶点抽掉，就是少画以后的网格（位置、法线、颜色逐个相同，别的段落一个顶点都不动）', () => {
    for (const o of samples) {
      const full = ruin(o);
      const base = ruin(o, RUIN_ALL_SECTIONS);
      // 画的先后：地基 → 断墙 → 转角 → 石拱 → 断柱 → 碎石 → 屋面板 → 破旗。地基有几个顶点 = “全画”和“六段全跳过”开头相同的那一截。
      let foundation = 0;
      while (foundation < base.vertexCount && [0, 1, 2].every((k) => base.positions[foundation * 3 + k] === full.positions[foundation * 3 + k])) foundation += 1;
      expect(foundation).toBeGreaterThan(0);
      expect(foundation).toBeLessThan(base.vertexCount);
      const size = (section: (typeof RUIN_SECTIONS)[number]) => full.vertexCount - ruin(o, ruinSectionBit(section)).vertexCount;
      const roof = base.vertexCount - foundation;
      // 每一段在全画的网格里占哪一截顶点。
      const ranges = new Map<string, readonly [number, number]>();
      let at = foundation;
      for (const section of ['wall', 'corner', 'arch', 'pillar', 'rubble'] as const) {
        ranges.set(section, [at, at + size(section)]);
        at += size(section);
      }
      at += roof;
      ranges.set('banner', [at, at + size('banner')]);
      expect(at + size('banner')).toBe(full.vertexCount);
      const masks = [ruinSectionBit('wall'), ruinSectionBit('arch') | ruinSectionBit('banner'), ruinSectionBit('corner') | ruinSectionBit('pillar') | ruinSectionBit('rubble'), RUIN_ALL_SECTIONS, 59];
      for (const mask of masks) {
        const keep: number[] = [];
        for (let v = 0; v < full.vertexCount; v += 1) {
          const skipped = RUIN_SECTIONS.some((section) => (mask & ruinSectionBit(section)) !== 0 && v >= ranges.get(section)![0] && v < ranges.get(section)![1]);
          if (!skipped) keep.push(v);
        }
        const less = ruin(o, mask);
        expect(less.vertexCount, `mask ${mask}`).toBe(keep.length);
        expect(less.positions).toEqual(keep.flatMap((v) => full.positions.slice(v * 3, v * 3 + 3)));
        expect(less.normals).toEqual(keep.flatMap((v) => full.normals.slice(v * 3, v * 3 + 3)));
        expect(less.colors).toEqual(keep.flatMap((v) => full.colors.slice(v * 4, v * 4 + 4)));
      }
    }
  });

  it('小废墟（半径不到 1.6）不分段：位掩码对它不起作用', () => {
    const small: Obstacle = { kind: 'ruin', x: 60, z: 5, r: 1.4, variant: 0.5 };
    expect(kitFingerprint(ruin(small, RUIN_ALL_SECTIONS))).toBe(kitFingerprint(ruin(small)));
  });

  it('整张地图：接管表里废墟那一格是位掩码——照它少画段落；树和石头那一格是 1 的整个不画；全是 0 = 不传', () => {
    const obstacles = generateMap(SEED).obstacles;
    const total = (kits: readonly MeshKit[]) => kits.reduce((n, kit) => n + kit.triangleCount, 0);
    const all = buildSceneryKits(field, obstacles);
    expect(buildSceneryKits(field, obstacles, { obstacles: new Uint8Array(obstacles.length) }).map(kitFingerprint)).toEqual(all.map(kitFingerprint));
    // 每处废墟让出“断墙 + 石拱”。
    const mask = ruinSectionBit('wall') | ruinSectionBit('arch');
    const claims = Uint8Array.from(obstacles.map((o) => (o.kind === 'ruin' ? mask : 0)));
    const less = buildSceneryKits(field, obstacles, { obstacles: claims });
    const expected = obstacles.filter((o) => o.kind === 'ruin').reduce((n, o) => n + ruin(o).triangleCount - ruin(o, mask).triangleCount, 0);
    expect(expected).toBeGreaterThan(0);
    expect(total(all) - total(less)).toBe(expected);
    // 废墟那一格写 1（= 只让出断墙）不会把整处废墟拿掉：地基还在。
    const ones = buildSceneryKits(field, obstacles, { obstacles: Uint8Array.from(obstacles.map((o) => (o.kind === 'ruin' ? 1 : 0))) });
    expect(total(all) - total(ones)).toBe(obstacles.filter((o) => o.kind === 'ruin').reduce((n, o) => n + ruin(o).triangleCount - ruin(o, 1).triangleCount, 0));
    // 树和石头那一格是 1：这一棵 / 这一块整个不画（模型接管了，占位再画就是两个叠在一起）。隔一个接管一个：
    // 拼出来的每一块，和“把被接管的那些树石从障碍表里直接拿掉”拼出来的逐顶点相同——被接管的一个不剩，没接管的和废墟一个顶点都不动。
    const taken = Uint8Array.from(obstacles.map((o, i) => (o.kind !== 'ruin' && i % 2 === 0 ? 1 : 0)));
    const takenCount = taken.reduce((n, v) => n + v, 0);
    expect(takenCount).toBeGreaterThan(50);
    const without = buildSceneryKits(field, obstacles, { obstacles: taken });
    expect(without.map(kitFingerprint)).toEqual(buildSceneryKits(field, obstacles.filter((_, i) => taken[i] === 0)).map(kitFingerprint));
    // 少掉的三角形正好是被接管的那些树石自己的。
    const takenOnly = total(buildSceneryKits(field, obstacles.filter((_, i) => taken[i] === 1)));
    expect(takenOnly).toBeGreaterThan(0);
    expect(total(all) - total(without)).toBe(takenOnly);
    // 全部树石都被接管：占位里只剩废墟。
    const everyTreeRock = buildSceneryKits(field, obstacles, { obstacles: Uint8Array.from(obstacles.map((o) => (o.kind === 'ruin' ? 0 : 1))) });
    expect(everyTreeRock.map(kitFingerprint)).toEqual(buildSceneryKits(field, obstacles.filter((o) => o.kind === 'ruin')).map(kitFingerprint));
    expect(total(everyTreeRock)).toBeLessThan(total(all));
  });
});

describe('占位地标按构件少画', () => {
  const skip = (...parts: LandmarkPartId[]) => new Set<LandmarkPartId>(parts);

  it('不传 / 空表 = 全画（和样本逐顶点相同）；12 个构件各自画了东西，少画哪几个三角形就正好少那几个的', () => {
    expect(kitFingerprint(buildThrone(skip()))).toBe(golden['landmark/throne']);
    expect(kitFingerprint(buildThroneGlow(skip()))).toBe(golden['landmark/throneGlow']);
    expect(LANDMARK_PARTS).toHaveLength(12);
    const full = buildThrone().triangleCount;
    let sum = 0;
    for (const part of LANDMARK_PARTS) {
      const own = full - buildThrone(skip(part)).triangleCount;
      expect(own, part).toBeGreaterThan(0);
      sum += own;
    }
    expect(sum).toBe(full);
    // 全部让出去：一个三角形都不剩。
    expect(buildThrone(new Set(LANDMARK_PARTS)).triangleCount).toBe(0);
    expect(buildThroneGlow(new Set(LANDMARK_PARTS)).triangleCount).toBe(0);
  });

  it('发光件跟着主体走：王座让出去，靠背上的余烬宝石也不画；哪座方尖碑让出去，它身上的符文带也不画；宝藏堆和断拱身上没有发光件', () => {
    const full = buildThroneGlow().triangleCount;
    expect(buildThroneGlow(skip('throne')).triangleCount).toBeLessThan(full);
    for (let i = 0; i < 4; i += 1) expect(buildThroneGlow(skip(`obelisk${i}`)).triangleCount).toBeLessThan(full);
    expect(buildThroneGlow(skip('hoard', 'arch0', 'arch1', 'arch2', 'arch3', 'arch4', 'arch5')).triangleCount).toBe(full);
    expect(full - buildThroneGlow(skip('throne')).triangleCount + [0, 1, 2, 3].reduce((n, i) => n + full - buildThroneGlow(skip(`obelisk${i}`)).triangleCount, 0)).toBe(full);
  });

  it('applyClaims：只重建立体构件和它的发光件这两个实体；全让出去时这两个实体没有了（5 → 3）；还回来以后和样本逐顶点相同', () => {
    const { world, assets, liveAssets } = assetWorld();
    const materials = createMaterials(assets);
    const landmark = createLandmark(world, assets, materials, field);
    cleanups.push(() => {
      landmark.dispose();
      materials.dispose();
      const leaked = liveAssets();
      assets.dispose();
      if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
    });
    const names = new Map<number, string>([[materials.scenery as number, 'scenery'], [materials.ground as number, 'ground'], [materials.glow as number, 'glow'], [materials.glowSoft as number, 'glowSoft']]);
    const prints = () => landmark.entities.map((e) => entityFingerprint(world, assets, e, names));
    const baseline = [0, 1, 2, 3, 4].map((i) => golden[`landmark/entity${i}`]);
    expect(prints()).toEqual(baseline);
    const before = [...landmark.entities];
    // 空表：什么都不做，实体还是原来那 5 个。
    landmark.applyClaims(skip());
    expect([...landmark.entities]).toEqual(before);
    // 让出南边两座断拱：王庭地面、贴地图案、热气柱还是原来的实体；立体构件和发光件换了新的，旧的删掉了。
    landmark.applyClaims(skip('arch2', 'arch3'));
    const partial = [...landmark.entities];
    expect(partial).toHaveLength(5);
    expect([partial[0], partial[1], partial[4]]).toEqual([before[0], before[1], before[4]]);
    expect(partial[2]).not.toBe(before[2]);
    for (const old of [before[2]!, before[3]!]) expect(world.get(old, Transform).ok).toBe(false);
    expect(world.get(partial[2]!, MeshFilter).ok).toBe(true);
    // 同一张表再给一次：不重建。
    landmark.applyClaims(skip('arch3', 'arch2'));
    expect([...landmark.entities]).toEqual(partial);
    // 全让出去：只剩 3 个实体。
    landmark.applyClaims(new Set(LANDMARK_PARTS));
    expect([...landmark.entities]).toEqual([before[0], before[1], before[4]]);
    // 只让出王座和方尖碑（发光件全没了，立体构件还有断拱和宝藏堆）：4 个实体。
    landmark.applyClaims(skip('throne', 'obelisk0', 'obelisk1', 'obelisk2', 'obelisk3'));
    expect(landmark.entities).toHaveLength(4);
    // 还回来：和样本逐顶点相同。
    landmark.applyClaims(skip());
    expect(prints()).toEqual(baseline);
  });
});

describe('整张地图的占位按接管表重建', () => {
  it('setClaims：障碍那一栏变了只重建摆设块，装饰那一栏变了只重建装饰块；都没变什么都不动；还回去以后和样本逐顶点相同', () => {
    const { world, assets, liveAssets } = assetWorld();
    const materials = createMaterials(assets);
    const obstacles = generateMap(SEED).obstacles;
    const items = planDecor(field, obstacles);
    const scenery = createScenery(world, assets, materials.scenery, field, obstacles, null, items);
    cleanups.push(() => {
      scenery.dispose();
      materials.dispose();
      const leaked = liveAssets();
      assets.dispose();
      if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
    });
    const names = new Map<number, string>([[materials.scenery as number, 'scenery']]);
    const prints = () => scenery.entities.map((e) => entityFingerprint(world, assets, e, names));
    const baseline = Array.from({ length: 32 }, (_, i) => golden[`scenery/seed${SEED}/entity${i}`]);
    // 把规划传进去和让它自己算，结果一样（都是样本）。
    expect(prints()).toEqual(baseline);
    const first = [...scenery.entities];
    const none = new Uint8Array(obstacles.length);
    // 全是 0 的表 = 没有表：不重建。
    scenery.setClaims({ obstacles: none, decor: null });
    scenery.setClaims({ obstacles: none, decor: new Uint8Array(items.length) });
    expect([...scenery.entities]).toEqual(first);
    // 只动装饰：摆设块（前 16 个）还是原来的实体。
    const decor = Uint8Array.from(items.map((item) => (item.ring === 0 && item.kind === 'bush' ? 1 : 0)));
    scenery.setClaims({ obstacles: none, decor });
    const second = [...scenery.entities];
    expect(second.slice(0, 16)).toEqual(first.slice(0, 16));
    // 装饰块：里面有外环灌木的那些块换了新的实体（旧的删掉了），别的块（地图正中那几块）还是原来的实体。
    const dirty = new Set(items.filter((_, i) => decor[i] === 1).map((item) => item.cell));
    expect(dirty.size).toBeGreaterThanOrEqual(12);
    first.slice(16).forEach((old, cell) => {
      expect(world.get(old, Transform).ok, `装饰块 ${cell}`).toBe(!dirty.has(cell));
      expect(second[16 + cell] === old).toBe(!dirty.has(cell));
    });
    expect(prints().slice(0, 16)).toEqual(baseline.slice(0, 16));
    // 只动障碍：装饰块（后面那些）还是上一步的实体。
    const claimed = Uint8Array.from(obstacles.map((o) => (o.kind === 'ruin' ? RUIN_ALL_SECTIONS : 0)));
    scenery.setClaims({ obstacles: claimed, decor });
    const third = [...scenery.entities];
    const decorBlocks = second.length - 16;
    expect(third.slice(third.length - decorBlocks)).toEqual(second.slice(16));
    for (const old of second.slice(0, 16)) expect(world.get(old, Transform).ok).toBe(false);
    // 还回去。
    scenery.setClaims(null);
    expect(prints()).toEqual(baseline);
    expect(scenery.pending).toBe(0);
  });

  it('setClaims 摊开重画（spread）：装饰块先不动、排队，step() 一次重画一块；画完以后和一口气重画的结果逐顶点相同；只有里面有装饰换了主的块才排队', () => {
    const { world, assets, liveAssets } = assetWorld();
    const materials = createMaterials(assets);
    const obstacles = generateMap(SEED).obstacles;
    const items = planDecor(field, obstacles);
    const spread = createScenery(world, assets, materials.scenery, field, obstacles, null, items);
    const direct = createScenery(world, assets, materials.scenery, field, obstacles, null, items);
    cleanups.push(() => {
      spread.dispose();
      direct.dispose();
      materials.dispose();
      const leaked = liveAssets();
      assets.dispose();
      if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
    });
    const names = new Map<number, string>([[materials.scenery as number, 'scenery']]);
    const prints = (view: typeof spread) => view.entities.map((e) => entityFingerprint(world, assets, e, names));
    const none = new Uint8Array(obstacles.length);
    const decor = Uint8Array.from(items.map((item) => (item.ring === 0 && (item.kind === 'bush' || item.kind === 'mushrooms') ? 1 : 0)));
    // 有外环灌木 / 蘑菇的块才要重画。
    const dirty = new Set(items.filter((_, i) => decor[i] === 1).map((item) => item.cell));
    expect(dirty.size).toBeGreaterThanOrEqual(12);
    const first = [...spread.entities];
    spread.setClaims({ obstacles: none, decor }, true);
    expect(spread.pending).toBe(dirty.size);
    // 还没 step：一个实体都没换。
    expect([...spread.entities]).toEqual(first);
    for (let left = dirty.size - 1; left >= 0; left -= 1) {
      expect(spread.step()).toBe(left);
      expect(spread.entities.filter((e, i) => e !== first[i])).toHaveLength(dirty.size - left);
    }
    expect(spread.step()).toBe(0);
    direct.setClaims({ obstacles: none, decor });
    expect(direct.pending).toBe(0);
    expect(prints(spread)).toEqual(prints(direct));
    // 没排队的块（里面没有换主的装饰）还是原来的实体。
    expect(spread.entities.filter((e, i) => e === first[i])).toHaveLength(32 - dirty.size);
    // 排队途中表又变了（这里是全还回去）：轮到的块按最新的表画；最后和样本逐顶点相同。
    spread.setClaims({ obstacles: none, decor: null }, true);
    expect(spread.pending).toBe(dirty.size);
    spread.step();
    spread.setClaims({ obstacles: none, decor }, true);
    spread.setClaims(null, true);
    while (spread.pending > 0) spread.step();
    expect(prints(spread)).toEqual(Array.from({ length: 32 }, (_, i) => golden[`scenery/seed${SEED}/entity${i}`]));
  });
});

/**
 * 第 5 轮的场景外观（地面四环、树 / 石头 / 废墟、地面装饰、龙眠王座地标、雾海、凋零风暴亮边、布光）的硬约束：
 * 高度不挡镜头、占地和碰撞对齐、三角形数在预算内、面没有翻反、凋零风暴亮边跟得上半径。好不好看要靠截图。
 */
import { describe, expect, it } from 'vitest';
import { MAP_RADIUS } from '../../sim/config.ts';
import { createCircle } from '../../sim/circle.ts';
import { BOSS_ARENA_RADIUS, generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { buildEdgeKit, CircleView, EDGE_INSIDE, EDGE_OUTSIDE, EDGE_RANGE, edgeArc } from '../circle-view.ts';
import { buildCloudKits, CLOUD_SECTORS } from '../cloud-sea.ts';
import { LOOK, RIM_DIRECTION, SUN_DIRECTION } from '../environment.ts';
import { addCrystals, addFlower, addLeafScraps, addPebble, addTuft, buildDecorKits, DECOR_GRID } from '../ground-decor.ts';
import { BLOB_SHADOW_LIFT } from '../blob-shadow.ts';
import { buildDais, buildGroundGlow, buildThrone, buildThroneGlow, DAIS_TOP, THRONE_CLEARANCE, THRONE_MAX_HEIGHT } from '../landmark.ts';
import { createMaterials } from '../materials.ts';
import { hex, MeshKit, shade, type Rgb, type Vec3 } from '../mesh-kit.ts';
import { GROUND, LIGHT } from '../palette.ts';
import { CAMERA_PITCH } from '../royale-camera.ts';
import { addRock, addRuin, addTree, SCENERY_MAX_HEIGHT } from '../scenery.ts';
import { createHeightField, GROUND_GAIN, groundColor, groundRing, RING_INNER, RING_MID } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';

/** 每个三角形的面法线都和它三个顶点的法线同向（没有里外翻反的面）。 */
function facesAgreeWithNormals(kit: MeshKit): boolean {
  const p = (i: number): Vec3 => [kit.positions[i * 3]!, kit.positions[i * 3 + 1]!, kit.positions[i * 3 + 2]!];
  for (let t = 0; t < kit.indices.length; t += 3) {
    const [a, b, c] = [kit.indices[t]!, kit.indices[t + 1]!, kit.indices[t + 2]!];
    const pa = p(a), pb = p(b), pc = p(c);
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const face = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    let dot = 0;
    for (const i of [a, b, c]) for (let k = 0; k < 3; k += 1) dot += face[k]! * kit.normals[i * 3 + k]!;
    if (dot < -1e-9) return false;
  }
  return true;
}

function bounds(kit: MeshKit): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < kit.positions.length; i += 1) {
    min[i % 3] = Math.min(min[i % 3]!, kit.positions[i]!);
    max[i % 3] = Math.max(max[i % 3]!, kit.positions[i]!);
  }
  return { min, max };
}

/** 网格里离竖轴最远的点有多远；maxY 以下的点才算（量“贴地的占地”）。 */
function footprint(kit: MeshKit, maxY = Infinity): number {
  let far = 0;
  for (let i = 0; i < kit.positions.length; i += 3) {
    if (kit.positions[i + 1]! <= maxY) far = Math.max(far, Math.hypot(kit.positions[i]!, kit.positions[i + 2]!));
  }
  return far;
}

function close(a: Rgb, b: Rgb, tolerance: number): boolean {
  return Math.abs(a[0] - b[0]) < tolerance && Math.abs(a[1] - b[1]) < tolerance && Math.abs(a[2] - b[2]) < tolerance;
}

/** 放在原点、指定环带里的一个障碍（位置只决定环带和随机数，网格建好后再挪回原点量尺寸）。 */
function prop(kind: Obstacle['kind'], r: number, variant: number, distance: number, build: (kit: MeshKit, o: Obstacle, y: number) => void): MeshKit {
  const o: Obstacle = { kind, x: distance, z: 0, r, variant };
  const kit = new MeshKit();
  build(kit, o, 0);
  return kit.translate(-distance, 0, 0);
}

const MEADOW = MAP_RADIUS * (RING_MID + 0.15);
const SAND = MAP_RADIUS * ((RING_MID + RING_INNER) / 2);
const STONE = MAP_RADIUS * (RING_INNER * 0.6);

describe('地面四环', () => {
  it('每一环的颜色都落在调色板这一环的暗斑～亮斑之间，四环互不相同', () => {
    const samples: readonly (readonly [number, number])[] = [[MEADOW, 0], [SAND, 1], [STONE, 2], [BOSS_ARENA_RADIUS * 0.5, 3]];
    for (const [distance, ring] of samples) {
      const g = GROUND[ring]!;
      // 地面色整体乘了 GROUND_GAIN（压暗一点，见 terrain-mesh.ts）。
      const lo = shade(hex(g.dark), GROUND_GAIN), hi = shade(hex(g.light), GROUND_GAIN);
      for (let i = 0; i < 40; i += 1) {
        const a = i * 0.37;
        const x = Math.sin(a) * distance, z = Math.cos(a) * distance;
        expect(groundRing(x, z)).toBe(ring);
        const c = groundColor(x, z);
        for (let k = 0; k < 3; k += 1) {
          expect(c[k]!).toBeGreaterThanOrEqual(Math.min(lo[k]!, hi[k]!) - 1e-6);
          expect(c[k]!).toBeLessThanOrEqual(Math.max(lo[k]!, hi[k]!) + 1e-6);
        }
      }
    }
    // 地面不发光：任何一环都没有超过 1 的分量。
    for (let r = 0; r < MAP_RADIUS + 60; r += 7) expect(Math.max(...groundColor(r * 0.6, r * 0.8))).toBeLessThanOrEqual(1);
  });

  it('一环里既有主色，也有成片的亮斑和暗斑（不是一个纯色，也不是细碎噪点）', () => {
    let light = 0, dark = 0, base = 0, flips = 0, last = '';
    const g = GROUND[0];
    for (let i = 0; i < 600; i += 1) {
      const c = groundColor(MEADOW + 20, -150 + i * 0.5);
      const tone = (h: string) => shade(hex(h), GROUND_GAIN);
      const kind = close(c, tone(g.light), 0.004) ? 'light' : close(c, tone(g.dark), 0.004) ? 'dark' : close(c, tone(g.base), 0.004) ? 'base' : 'edge';
      if (kind === 'light') light += 1;
      if (kind === 'dark') dark += 1;
      if (kind === 'base') base += 1;
      if (kind !== 'edge' && kind !== last) flips += 1;
      if (kind !== 'edge') last = kind;
    }
    expect(light).toBeGreaterThan(20);
    expect(dark).toBeGreaterThan(20);
    expect(base).toBeGreaterThan(100);
    // 300 米的一条线上，色块换了不到 40 次：平均一块七八米以上。
    expect(flips).toBeLessThan(40);
  });
});

describe('树 / 石头 / 废墟', () => {
  it('都不超过 5 米高，面没有翻反；三个环带的树颜色不同', () => {
    const tints: number[][] = [];
    for (const distance of [MEADOW, SAND, STONE]) {
      for (const variant of [0, 0.5, 1]) {
        const tree = prop('tree', 0.9, variant, distance, addTree);
        expect(bounds(tree).max[1]).toBeLessThanOrEqual(SCENERY_MAX_HEIGHT);
        expect(facesAgreeWithNormals(tree)).toBe(true);
        expect(tree.triangleCount).toBeLessThan(900);
        const rock = prop('rock', 2.6, variant, distance, addRock);
        expect(bounds(rock).max[1]).toBeLessThanOrEqual(SCENERY_MAX_HEIGHT);
        expect(facesAgreeWithNormals(rock)).toBe(true);
        const ruin = prop('ruin', 5, variant, distance, addRuin);
        expect(bounds(ruin).max[1]).toBeLessThanOrEqual(SCENERY_MAX_HEIGHT);
        expect(facesAgreeWithNormals(ruin)).toBe(true);
        expect(ruin.triangleCount).toBeLessThan(2000);
      }
      // 树冠最亮的那个顶点的颜色。
      const tree = prop('tree', 0.7, 0.5, distance, addTree);
      let best = 0;
      for (let i = 1; i < tree.vertexCount; i += 1) if (tree.positions[i * 3 + 1]! > tree.positions[best * 3 + 1]!) best = i;
      tints.push([tree.colors[best * 4]!, tree.colors[best * 4 + 1]!, tree.colors[best * 4 + 2]!]);
    }
    // 外圈偏绿、中圈偏红、内圈偏蓝。
    expect(tints[0]![1]).toBeGreaterThan(tints[0]![0]!);
    expect(tints[1]![0]).toBeGreaterThan(tints[1]![2]!);
    expect(tints[2]![2]).toBeGreaterThan(tints[2]![1]!);
  });

  it('占地和碰撞圆对齐：树干、石头、废墟圆台都不明显超出规则层的半径', () => {
    for (const r of [0.5, 0.9]) {
      // 树：一米以下只有树干（树冠在上面），树干根部最粗处不超过碰撞半径。
      expect(footprint(prop('tree', r, 0.5, MEADOW, addTree), 1)).toBeLessThanOrEqual(r);
      expect(footprint(prop('tree', r, 0.5, MEADOW, addTree), 1)).toBeGreaterThan(r * 0.6);
    }
    for (const r of [1.2, 2.6]) {
      for (const distance of [MEADOW, SAND, STONE]) {
        const far = footprint(prop('rock', r, 0.7, distance, addRock));
        expect(far).toBeLessThanOrEqual(r * 1.12);
        expect(far).toBeGreaterThan(r * 0.8);
      }
    }
    for (const r of [3, 5]) {
      const far = footprint(prop('ruin', r, 0.3, STONE, addRuin));
      expect(far).toBeLessThanOrEqual(r * 1.03);
      expect(far).toBeGreaterThan(r * 0.97);
    }
  });
});

describe('地面装饰', () => {
  it('每一种都很矮（不到 1 米）、面没有翻反', () => {
    const tone: [Rgb, Rgb, Rgb] = [[0.1, 0.3, 0.1], [0.2, 0.5, 0.2], [0.4, 0.8, 0.3]];
    const builders: ((kit: MeshKit) => void)[] = [
      (kit) => addTuft(kit, 0, 0, 0, 0.7, tone, 1.3),
      (kit) => addFlower(kit, 0, 0, 0, 1, 1.25),
      (kit) => addPebble(kit, 0, 0, 0, 0.9, tone),
      (kit) => addLeafScraps(kit, 0, 0, 0, 0.5),
      (kit) => addCrystals(kit, 0, 0, 0, 0.99),
    ];
    for (const build of builders) {
      const kit = new MeshKit();
      build(kit);
      expect(kit.triangleCount).toBeGreaterThan(0);
      expect(bounds(kit).max[1]).toBeLessThan(1);
      expect(facesAgreeWithNormals(kit)).toBe(true);
    }
  });

  it('全图装饰：分 4×4 块、每块都有东西且不超过 5.6 万个三角形；王座石台上不放；同一张地图每次结果一样', () => {
    const field = createHeightField();
    const map = generateMap(20261214);
    const kits = buildDecorKits(field, map.obstacles);
    expect(kits.length).toBe(DECOR_GRID * DECOR_GRID);
    let total = 0;
    for (const kit of kits) {
      expect(kit.triangleCount).toBeGreaterThan(0);
      expect(kit.triangleCount).toBeLessThanOrEqual(56000);
      total += kit.triangleCount;
      for (let i = 0; i < kit.positions.length; i += 3) {
        const r = Math.hypot(kit.positions[i]!, kit.positions[i + 2]!);
        if (r < BOSS_ARENA_RADIUS - 1 || r > MAP_RADIUS) throw new Error(`装饰放到了不该放的地方：r = ${r}`);
      }
    }
    expect(total).toBeGreaterThan(40000);
    expect(buildDecorKits(field, map.obstacles).map((kit) => kit.triangleCount)).toEqual(kits.map((kit) => kit.triangleCount));
    // 石头和废墟里面不长草：每个实心障碍的正中附近没有装饰的顶点。
    const solid = map.obstacles.filter((o) => o.kind !== 'tree').slice(0, 30);
    for (const kit of kits) {
      for (let i = 0; i < kit.positions.length; i += 3) {
        for (const o of solid) {
          if (Math.hypot(kit.positions[i]! - o.x, kit.positions[i + 2]! - o.z) < o.r * 0.5) throw new Error('石头里面长了装饰');
        }
      }
    }
  });
});

describe('龙眠王座地标和雾海', () => {
  it('王座石台的图案是贴地的平面，范围不超出 Boss 场地一米；三角形数很少', () => {
    const dais = buildDais();
    const b = bounds(dais);
    // 整块图案都在脚下软阴影圆片的下面（不然会把影子盖住）。
    expect(b.max[1]).toBeLessThanOrEqual(DAIS_TOP + 1e-9);
    expect(DAIS_TOP).toBeLessThan(BLOB_SHADOW_LIFT);
    expect(footprint(dais)).toBeLessThanOrEqual(BOSS_ARENA_RADIUS + 1);
    expect(footprint(dais)).toBeGreaterThan(BOSS_ARENA_RADIUS - 1);
    expect(dais.triangleCount).toBeLessThan(6000);
    expect(facesAgreeWithNormals(dais)).toBe(true);
  });

  it('发光的贴地线条都贴着地面（离地不到 0.3 米）', () => {
    const field = createHeightField();
    const glow = buildGroundGlow(field);
    expect(glow.triangleCount).toBeGreaterThan(200);
    for (let i = 0; i < glow.positions.length; i += 3) {
      const lift = glow.positions[i + 1]! - field.sample(glow.positions[i]!, glow.positions[i + 2]!);
      expect(lift).toBeGreaterThan(-0.2);
      expect(lift).toBeLessThan(0.3);
    }
  });

  it('场地外的王座、断拱和方尖碑：都在首领场地以外，也不会挡住场地里的地面；不高过 10 米；面没有翻反', () => {
    const throne = buildThrone();
    expect(facesAgreeWithNormals(throne)).toBe(true);
    expect(facesAgreeWithNormals(buildThroneGlow())).toBe(true);
    expect(throne.triangleCount).toBeLessThan(4000);
    expect(THRONE_CLEARANCE).toBeGreaterThan(BOSS_ARENA_RADIUS);
    for (const kit of [throne, buildThroneGlow()]) {
      expect(kit.triangleCount).toBeGreaterThan(0);
      expect(bounds(kit).max[1]).toBeLessThanOrEqual(THRONE_MAX_HEIGHT);
      for (let i = 0; i < kit.positions.length; i += 3) {
        const x = kit.positions[i]!, y = kit.positions[i + 1]!, z = kit.positions[i + 2]!;
        if (Math.hypot(x, z) < THRONE_CLEARANCE) throw new Error(`王座的构件伸进了首领场地：r = ${Math.hypot(x, z)}`);
        // 镜头从南（-Z）往北俯视：高 y 的点会挡住它正北 y / tan(俯角) 米处的地面，那一点必须仍在场地以外。
        const hidden = Math.hypot(x, z + Math.max(0, y) / Math.tan(CAMERA_PITCH));
        if (hidden < BOSS_ARENA_RADIUS) throw new Error(`王座的构件挡住了首领场地：(${x}, ${y}, ${z})`);
      }
    }
  });

  it('雾海在地图外面、地面以下，分成 4 段', () => {
    const kits = buildCloudKits();
    expect(kits.length).toBe(CLOUD_SECTORS);
    let total = 0;
    for (const kit of kits) {
      total += kit.triangleCount;
      const b = bounds(kit);
      expect(b.max[1]).toBeLessThan(-10);
      for (let i = 0; i < kit.positions.length; i += 3) {
        if (Math.hypot(kit.positions[i]!, kit.positions[i + 2]!) < MAP_RADIUS + 6) throw new Error('云飘进地图里了');
      }
      expect(facesAgreeWithNormals(kit)).toBe(true);
    }
    expect(total).toBeLessThan(45000);
  });
});

describe('凋零风暴', () => {
  it('亮边：只在镜头焦点离圈近的时候画，画的是朝着焦点的那一段', () => {
    const circle = { ...createCircle(), radius: 200 };
    expect(edgeArc(circle, 0, 0).visible).toBe(false);
    expect(edgeArc(circle, 0, 200 - EDGE_RANGE + 1).visible).toBe(true);
    expect(edgeArc(circle, 0, 200 + EDGE_RANGE + 1).visible).toBe(false);
    const east = edgeArc(circle, 190, 0);
    expect(east.visible).toBe(true);
    expect(east.angle).toBeCloseTo(Math.PI / 2, 5);
    // 只画一段，不是整圈。镜头拉高以后要盖住超宽屏的左右两头，每侧从 42 米加长到 76 米（200 米半径上 0.38 弧度）。
    expect(east.half).toBeLessThan(0.4);
    expect(east.half * 200).toBeGreaterThan(60);
    // 小圈：整圈都画。
    expect(edgeArc({ ...circle, radius: 8 }, 0, 0).half).toBeCloseTo(Math.PI, 5);
    expect(edgeArc({ ...circle, radius: 0 }, 0, 0).visible).toBe(false);
  });

  it('墙外压暗的地面贴着地面：从圈线往里淡入、往外铺开，圈线上最浓；没有任何发亮的硬线', () => {
    const field = createHeightField();
    const kit = buildEdgeKit(field, 0, 0, 200, 0.8, 0.2);
    expect(facesAgreeWithNormals(kit)).toBe(true);
    let brightest = 0, densest = 0, densestAt = 0, innerAlpha = 1, outerAlpha = 1;
    for (let v = 0; v < kit.vertexCount; v += 1) {
      const x = kit.positions[v * 3]!, z = kit.positions[v * 3 + 2]!;
      const offset = Math.hypot(x, z) - 200;
      expect(offset).toBeGreaterThan(-EDGE_INSIDE - 1e-3);
      expect(offset).toBeLessThan(EDGE_OUTSIDE + 1e-3);
      expect(kit.positions[v * 3 + 1]! - field.sample(x, z)).toBeCloseTo(0.18, 4);
      const alpha = kit.colors[v * 4 + 3]!;
      brightest = Math.max(brightest, kit.colors[v * 4]!, kit.colors[v * 4 + 1]!, kit.colors[v * 4 + 2]!);
      if (alpha > densest) [densest, densestAt] = [alpha, offset];
      if (offset < -EDGE_INSIDE + 1e-3) innerAlpha = Math.min(innerAlpha, alpha);
      if (offset > EDGE_OUTSIDE - 1e-3) outerAlpha = Math.min(outerAlpha, alpha);
    }
    // 第 5 轮返修：是一片暗影（颜色远低于地面的亮度），不是“紫 · 白 · 紫”的发光带；最浓处在圈线上，两头淡到 0。
    expect(brightest).toBeLessThan(0.05);
    expect(densest).toBeGreaterThan(0.5);
    expect(densest).toBeLessThan(0.8);
    expect(Math.abs(densestAt)).toBeLessThan(1);
    expect(innerAlpha).toBe(0);
    expect(outerAlpha).toBe(0);
  });

  it('实体：三个（亮边、矮光幕、下一圈的小圆点）；圈缩小时亮边跟着重建，镜头走远了就藏起来；拆掉后不留网格', () => {
    const { world, assets, liveAssets } = assetWorld();
    const materials = createMaterials(assets);
    const field = createHeightField();
    const before = liveAssets();
    const view = new CircleView(world, assets, materials, field);
    expect(view.meshEntityCount).toBe(3);
    const circle = { ...createCircle(), radius: 250 };
    view.update(circle, 0, 0, 245);
    expect(view.edgeVisible).toBe(true);
    expect(view.edgeRebuilds).toBe(1);
    // 半径只变了一点：不重建（用缩放跟）。
    view.update({ ...circle, radius: 249.8 }, 0.1, 0, 245);
    expect(view.edgeRebuilds).toBe(1);
    for (let i = 1; i <= 20; i += 1) view.update({ ...circle, radius: 250 - i }, i, 0, 245 - i);
    // 每缩 1 米多重建一次（EDGE_REBUILD_RADIUS = 1）：20 米里重建十来次，不是每帧。
    expect(view.edgeRebuilds).toBeGreaterThan(8);
    expect(view.edgeRebuilds).toBeLessThanOrEqual(12);
    // 焦点沿着圈走到另一边：重建一次；回到圆心：藏起来。
    const rebuilt = view.edgeRebuilds;
    view.update({ ...circle, radius: 230 }, 30, 225, 0);
    expect(view.edgeRebuilds).toBe(rebuilt + 1);
    view.update({ ...circle, radius: 230 }, 31, 0, 0);
    expect(view.edgeVisible).toBe(false);
    view.dispose();
    expect(liveAssets()).toBe(before);
    materials.dispose();
  });
});

describe('布光', () => {
  it('主光从镜头身后照向前方（+Z）、往下照；轮廓光从前方照回来；影子实而不死黑、暗部偏冷；泛光只留给发光体', () => {
    expect(Math.hypot(...SUN_DIRECTION)).toBeCloseTo(1, 1);
    expect(Math.hypot(...RIM_DIRECTION)).toBeCloseTo(1, 1);
    expect(SUN_DIRECTION[1]).toBeLessThan(-0.5);
    expect(SUN_DIRECTION[2]).toBeGreaterThan(0);
    expect(RIM_DIRECTION[2]).toBeLessThan(0);
    // 主光和轮廓光在左右方向上相对。
    expect(SUN_DIRECTION[0] * RIM_DIRECTION[0]).toBeLessThan(0);
    // 影子要实（写实的斜阳），但不能全黑。
    expect(LOOK.shadowIntensity).toBeGreaterThanOrEqual(0.6);
    expect(LOOK.shadowIntensity).toBeLessThan(0.9);
    // 朝上的面收到的光（每个颜色通道）：阳光下 = 主光 / π + 天光 + 轮廓光 / π；影子里主光只剩 (1 - 影子浓度)。
    const light = (k: number, sun: number) =>
      (sun * LOOK.sunIntensity * LIGHT.sunColor[k]! * -SUN_DIRECTION[1]) / Math.PI +
      LOOK.skyIntensity * LIGHT.skyColor[k]! +
      (LOOK.rimIntensity * LIGHT.rimColor[k]! * -RIM_DIRECTION[1]) / Math.PI;
    // 四个环带里最亮的地面亮斑（原野的干草色）在阳光下：看得清（> 0.2），又远在泛光阈值以下（地面不起光晕）。
    let lit = 0;
    for (const g of GROUND) {
      const albedo = hex(g.light);
      for (let k = 0; k < 3; k += 1) lit = Math.max(lit, albedo[k]! * light(k, 1));
    }
    expect(lit).toBeLessThan(LOOK.bloomThreshold * 0.6);
    expect(lit).toBeGreaterThan(0.2);
    // 明暗比（绿色通道）：影子里是阳光下的三成到五成——影子清楚，暗部不死黑。
    const ratio = light(1, 1 - LOOK.shadowIntensity) / light(1, 1);
    expect(ratio).toBeGreaterThan(0.3);
    expect(ratio).toBeLessThan(0.5);
    // 暗部偏冷：影子里蓝光比红光多；亮部偏暖：阳光下红光比蓝光多。
    expect(light(2, 1 - LOOK.shadowIntensity)).toBeGreaterThan(light(0, 1 - LOOK.shadowIntensity));
    expect(light(0, 1)).toBeGreaterThan(light(2, 1));
    // 主角周围没有雾：镜头拉高以后离主角 36 米（最远 48 米），所以雾的起点从 40 米挪到 68 米，下限也跟着从 40 提到 60。
    expect(LOOK.fogNear).toBeGreaterThanOrEqual(60);
  });
});

/**
 * 拿真的三角形核对“人有没有露出来”：
 *  - 橡树：展台“树后面”那一档（showcase=10）的主角和第二个角色，本来被树整个盖住，开洞以后全身露出来；
 *  - 王座的残拱：它是方方正正的一大块，和树冠不是一个形状，单独核一遍“被它挡住的人认不认得出、开了洞露不露得出来”。
 * 从身上 15 个点（脚踝、膝、腰、胸、头 × 左中右）往镜头各拉一根线，数有几根被树挡住；开洞的公式用和着色器同一套的 CPU 版（fade-cut.ts）。
 *
 * 不算的：贴图上透明的那些像素（橡树的贴图裁不掉什么）、离身体立面 25 厘米以内的三角形（那是身体自己的厚度，在画面上被身体盖住）。
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { generateMap } from '../../sim/map.ts';
import { FIGHTER_RADIUS } from '../../sim/config.ts';
import { planLandmark } from '../env-plan-landmark.ts';
import { planObstacles, type PropBatch } from '../env-plan-obstacles.ts';
import { isFadeNode } from '../env-rules.ts';
import { FADE_SHAPE, fadeRadius, FIGHTER_FADE_RADIUS, FIGHTER_HEIGHT, keepAt, PRIMARY_RADIUS, type FadePoint } from '../fade-cut.ts';
import { buildFadeOccluders, coverDepth, coverShare, isCovered } from '../fade-occluders.ts';
import { cameraOffset, DEFAULT_DISTANCE, MAX_DISTANCE, MIN_DISTANCE } from '../royale-camera.ts';
import { coverSpots } from '../showcase.ts';
import { createHeightField, groundRing } from '../terrain-mesh.ts';
import { archTriangles, forestTriangles } from './fade-fixtures.ts';

const SEEDS = [20261214, 20261221, 20261211, 7] as const;
const DISTANCES = [MIN_DISTANCE, DEFAULT_DISTANCE, MAX_DISTANCE] as const;
const BODY = [0.15, 0.55, 0.95, 1.35, 1.7].flatMap((height) => [-0.35, 0, 0.35].map((side) => [side, height] as const));
/** 一层叶子留下的网点超过三成就算还挡着。 */
const CLEAR = 0.3;
const BODY_THICKNESS = 0.25;
const field = createHeightField();

let forest: Awaited<ReturnType<typeof forestTriangles>>;
let arch: Awaited<ReturnType<typeof archTriangles>>;
const triangles = new Map<string, Float32Array>();
beforeAll(async () => {
  forest = await forestTriangles();
  arch = await archTriangles();
  for (const [name, list] of forest.triangles) triangles.set(name, list);
  if (arch !== null) triangles.set('arch_ring_segment', arch.triangles);
}, 60_000);
afterAll(() => forest.release());

interface Tree {
  readonly matrix: Float32Array;
  readonly node: string;
}
/** 一张地图上的全部橡树 + 挡人判断用的那份表。 */
function trees(obstacles: Parameters<typeof planObstacles>[0]) {
  const plan = planObstacles(obstacles, { lookup: forest.lookup, sample: field.sample, ring: groundRing });
  const batches = plan.batches.filter((batch) => isFadeNode(batch.slot, batch.node));
  return { list: spread(batches), occluders: buildFadeOccluders(batches, forest.lookup) };
}
const spread = (batches: readonly PropBatch[]): Tree[] => batches.flatMap((batch) =>
  Array.from({ length: batch.transforms.length / 16 }, (_, i) => ({ node: batch.node, matrix: Float32Array.from(batch.transforms.slice(i * 16, i * 16 + 16)) })));

/** 从 from 往镜头的线上，每一处穿过树的三角形（只看附近的树），返回离 from 多少米。 */
function hits(list: readonly Tree[], from: readonly [number, number, number], eye: readonly [number, number, number]): number[] {
  const out: number[] = [];
  const dir = [eye[0] - from[0], eye[1] - from[1], eye[2] - from[2]] as const, far = Math.hypot(...dir);
  for (const { matrix: m, node } of list) {
    if (Math.hypot(m[12]! - from[0], m[14]! - from[2]) > 14) continue;
    // 实例矩阵 = 平移 × 转向 × 等比缩放：转进树自己的坐标系里求交，距离按比例还原。
    const k2 = m[0]! ** 2 + m[1]! ** 2 + m[2]! ** 2;
    const into = (v: readonly number[]) => [0, 4, 8].map((c) => (m[c]! * v[0]! + m[c + 1]! * v[1]! + m[c + 2]! * v[2]!) / k2);
    const o = into([from[0] - m[12]!, from[1] - m[13]!, from[2] - m[14]!]), d = into(dir);
    const t = triangles.get(node)!;
    for (let i = 0; i < t.length; i += 9) {
      const e1 = [t[i + 3]! - t[i]!, t[i + 4]! - t[i + 1]!, t[i + 5]! - t[i + 2]!] as const, e2 = [t[i + 6]! - t[i]!, t[i + 7]! - t[i + 1]!, t[i + 8]! - t[i + 2]!] as const;
      const p = [d[1]! * e2[2] - d[2]! * e2[1], d[2]! * e2[0] - d[0]! * e2[2], d[0]! * e2[1] - d[1]! * e2[0]] as const;
      const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
      if (Math.abs(det) < 1e-12) continue;
      const s = [o[0]! - t[i]!, o[1]! - t[i + 1]!, o[2]! - t[i + 2]!] as const;
      const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) / det;
      if (u < 0 || u > 1) continue;
      const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]] as const;
      const v = (d[0]! * q[0] + d[1]! * q[1] + d[2]! * q[2]) / det;
      if (v < 0 || u + v > 1) continue;
      const at = ((e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det) * far;
      if (at > BODY_THICKNESS && at < far) out.push(at);
    }
  }
  return out;
}

/** 站在 (x, z) 的人：开洞前 / 后各有几根线被挡住。 */
function blocked(list: readonly Tree[], x: number, z: number, point: FadePoint, eye: readonly [number, number, number]): { before: number; after: number } {
  const ground = field.sample(x, z);
  let before = 0, after = 0;
  for (const [side, height] of BODY) {
    const from = [x + side, ground + height, z] as const;
    const far = Math.hypot(eye[0] - from[0], eye[1] - from[1], eye[2] - from[2]);
    const keeps = hits(list, from, eye).map((at) => {
      const k = at / far;
      return keepAt(from[0] + (eye[0] - from[0]) * k, from[1] + (eye[1] - from[1]) * k, from[2] + (eye[2] - from[2]) * k, [point], eye);
    });
    if (keeps.length > 0) before += 1;
    if (keeps.some((keep) => keep > CLEAR)) after += 1;
  }
  return { before, after };
}

describe('树后面的人，开洞以后全身露出来（真的橡树三角形）', () => {
  it('四个种子 × 三个镜头距离：主角本来被挡住至少 13 / 15，第二个角色 14 / 15，开洞后都是 0；粗判断也都认出他们被挡住了', () => {
    const rows: string[] = [];
    for (const seed of SEEDS) {
      const obstacles = generateMap(seed).obstacles;
      const { list, occluders } = trees(obstacles);
      expect(occluders.count).toBe(list.length);
      const spots = coverSpots(obstacles);
      expect(spots.length).toBeGreaterThanOrEqual(4);
      for (const distance of DISTANCES) {
        const offset = cameraOffset(distance), hero = spots[0]!;
        const eye = [hero.x + offset[0], field.sample(hero.x, hero.z) + 1 + offset[1], hero.z + offset[2]] as const;
        const seen = [PRIMARY_RADIUS, FIGHTER_FADE_RADIUS].map((radius, i) => {
          const { x, z } = spots[i]!, ground = field.sample(x, z);
          expect(isCovered(occluders, x, ground, z, FIGHTER_HEIGHT, eye), `种子 ${seed}，第 ${i} 个站位`).toBe(true);
          // 洞开到几成按游戏里真的算法来：主角看被挡了多少，别人被挡住就开满。
          const strength = i === 0 ? coverShare(coverDepth(occluders, x, ground, z, FIGHTER_HEIGHT, eye)) : 1;
          return blocked(list, x, z, { x, y: ground + FIGHTER_HEIGHT / 2, z, radius, floorY: ground + FADE_SHAPE.floor, strength }, eye);
        });
        rows.push(`${seed} @${distance} 米：主角 ${seen[0]!.before} → ${seen[0]!.after}，第二个 ${seen[1]!.before} → ${seen[1]!.after}`);
        expect(seen[0]!.before).toBeGreaterThanOrEqual(13);
        expect(seen[1]!.before).toBeGreaterThanOrEqual(14);
        expect([seen[0]!.after, seen[1]!.after], rows.at(-1)).toEqual([0, 0]);
      }
    }
    console.log(`[树后面] 15 根身体视线里被树挡住的：\n  ${rows.join('\n  ')}`);
  }, 60_000);

  it('粗判断的准头：树旁边随便站，明明看得见的（真三角形挡不到 15%）误报不超过 6%，挡掉六成以上的一个不漏', () => {
    let r = 12345, visible = 0, wrong = 0, hidden = 0, missed = 0;
    const random = () => (r = (r * 1664525 + 1013904223) >>> 0) / 4294967296;
    const obstacles = generateMap(SEEDS[0]).obstacles;
    const { list, occluders } = trees(obstacles);
    for (let i = 0; i < 600; i += 1) {
      const tree = list[Math.floor(random() * list.length)]!.matrix;
      const angle = random() * Math.PI * 2, away = 0.8 + random() * 5;
      const x = tree[12]! + Math.cos(angle) * away, z = tree[14]! + Math.sin(angle) * away;
      if (obstacles.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + FIGHTER_RADIUS)) continue;
      const cx = x + (random() - 0.5) * 24, cz = z + (random() - 0.5) * 14, offset = cameraOffset(DISTANCES[i % 3]!);
      const eye = [cx + offset[0], field.sample(cx, cz) + 1 + offset[1], cz + offset[2]] as const;
      const ground = field.sample(x, z);
      const part = BODY.filter(([side, height]) => hits(list, [x + side, ground + height, z], eye).length > 0).length / BODY.length;
      const says = isCovered(occluders, x, ground, z, FIGHTER_HEIGHT, eye);
      if (part < 0.15) {
        visible += 1;
        if (says) wrong += 1;
      } else if (part >= 0.6) {
        hidden += 1;
        if (!says) missed += 1;
      }
    }
    console.log(`[树后面] 粗判断：看得见的 ${visible} 处里误报 ${wrong} 处；挡掉六成以上的 ${hidden} 处里漏报 ${missed} 处`);
    expect(visible).toBeGreaterThan(200);
    expect(hidden).toBeGreaterThan(20);
    expect(wrong / visible).toBeLessThan(0.06);
    expect(missed).toBe(0);
  }, 60_000);

  it('王座的残拱（真三角形）：拱旁边随便站，全身被挡住的一个不漏，挡掉六成以上的漏报不到 1%；开洞以后平均剩不到半根线；明明看得见的误报不超过 15%', () => {
    // 两份文件都不在（只克隆了仓库、美术原件没跟过来）时没法核，尺寸那一半在 fade-occluders.test.ts 里照样测。
    if (arch === null) return;
    const info = arch.info, lookup = (slot: string, name: string) => (slot === 'env.throne_landmark' && name === 'arch_ring_segment' ? info : null);
    const batches = planLandmark({ lookup, sample: field.sample, ring: groundRing }).batches;
    const list = spread(batches), occluders = buildFadeOccluders(batches, lookup);
    expect(list.length).toBeGreaterThanOrEqual(4);
    let r = 777, seen = 0, wrong = 0, hidden = 0, missed = 0, whole = 0, wholeMissed = 0, left = 0, heroShut = 0;
    const random = () => (r = (r * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < 2400; i += 1) {
      const m = list[Math.floor(random() * list.length)]!.matrix;
      const angle = random() * Math.PI * 2, away = 0.8 + random() * 8;
      const x = m[12]! + Math.cos(angle) * away, z = m[14]! + Math.sin(angle) * away, ground = field.sample(x, z), distance = DISTANCES[i % 3]!;
      const cx = x + (random() - 0.5) * distance * 0.9, cz = z + (random() - 0.5) * distance * 0.45, offset = cameraOffset(distance);
      const eye = [cx + offset[0], field.sample(cx, cz) + 1 + offset[1], cz + offset[2]] as const;
      const says = isCovered(occluders, x, ground, z, FIGHTER_HEIGHT, eye);
      const { before, after } = blocked(list, x, z, { x, y: ground + FIGHTER_HEIGHT / 2, z, radius: FIGHTER_FADE_RADIUS, floorY: ground + FADE_SHAPE.floor, strength: says ? 1 : 0 }, eye);
      if (before <= 2) {
        seen += 1;
        if (says) wrong += 1;
      }
      if (before >= 9) {
        hidden += 1;
        left += after;
        if (!says) missed += 1;
        if (coverShare(coverDepth(occluders, x, ground, z, FIGHTER_HEIGHT, eye)) < 0.9) heroShut += 1;
      }
      if (before === 15) {
        whole += 1;
        if (!says) wholeMissed += 1;
      }
    }
    console.log(`[残拱后面] 看得见的 ${seen} 处误报 ${wrong}；挡掉六成以上的 ${hidden} 处漏报 ${missed}（主角的洞没开满 ${heroShut}）；全身被挡的 ${whole} 处漏报 ${wholeMissed}；开洞后平均还剩 ${(left / hidden).toFixed(2)} 根`);
    expect(hidden).toBeGreaterThan(150);
    expect(whole).toBeGreaterThan(80);
    expect(wholeMissed).toBe(0);
    expect(missed / hidden).toBeLessThan(0.01);
    expect(heroShut / hidden).toBeLessThan(0.01);
    expect(left / hidden).toBeLessThan(0.6);
    expect(wrong / seen).toBeLessThan(0.15);
  }, 60_000);

  it('大一点的怪（兽人、龙裔）也按个头开洞', () => {
    expect(fadeRadius(3.2, 1.1)).toBeGreaterThan(FIGHTER_FADE_RADIUS + 0.8);
  });
});

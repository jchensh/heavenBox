/**
 * 测试辅助（不是测试文件）：把“代码拼的占位场景”现在的输出逐个算成指纹（sha1），给 scenery-golden.test.ts 和样本文件对照。
 *
 * 为什么要有：环境套件（env.*）接进来时要改 scenery.ts / landmark.ts / ground-decor.ts 这几个占位文件
 *（加“哪些障碍被模型接管了”的接管表、把摆设块和装饰块拆开重建……）。约定是“一个套件都没到货时，画面和现在完全一样”——
 * 这句话靠这里守：样本是在动这几个文件之前录的，之后任何重构只要让默认输出差了一个顶点、一个颜色分量、一个索引，指纹就对不上。
 *
 * 指纹怎么算：
 *  - MeshKit（还没变成引擎网格的那一步）：位置、法线、颜色按双精度原样取字节，索引按 32 位整数——比引擎里的 float32 还严一档；
 *  - 引擎里的实体（createScenery / createLandmark 建出来的）：把实体上的网格读回来，取它的顶点数据、索引、分段和包围盒的字节，
 *    再加上“投不投影子、收不收影子、是不是静态、位置、用的是不是传进去的那个材质”。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, Transform } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { MAP_RADIUS } from '../../sim/config.ts';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { buildDecorKits } from '../ground-decor.ts';
import { buildDais, buildGroundGlow, buildThrone, buildThroneGlow, createLandmark } from '../landmark.ts';
import { createMaterials } from '../materials.ts';
import type { MeshKit } from '../mesh-kit.ts';
import { MeshKit as Kit } from '../mesh-kit.ts';
import { addRock, addRuin, addTree, createScenery } from '../scenery.ts';
import { createHeightField, RING_INNER, RING_MID } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';

/** 录样本用的两张地图（种子）。 */
export const GOLDEN_SEEDS = [20261214, 7] as const;

const bytes = (array: Float64Array | Float32Array | Uint32Array | Uint16Array): Uint8Array => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

/** 一个 MeshKit 的指纹：顶点数、三角形数，和位置 / 法线 / 颜色 / 索引的 sha1。 */
export function kitFingerprint(kit: MeshKit): string {
  const hash = createHash('sha1');
  hash.update(bytes(new Float64Array(kit.positions)));
  hash.update(bytes(new Float64Array(kit.normals)));
  hash.update(bytes(new Float64Array(kit.colors)));
  hash.update(bytes(new Uint32Array(kit.indices)));
  return `${kit.vertexCount}v/${kit.triangleCount}t/${hash.digest('hex')}`;
}

interface MeshLike {
  readonly vertices?: Float32Array;
  readonly indices?: Uint16Array | Uint32Array;
  readonly submeshes?: readonly unknown[];
  readonly aabb?: Float32Array;
}

/** 一个带网格的实体的指纹：网格数据 + 影子 / 静态 / 位置 / 材质。materials = “材质句柄 → 名字”，对不上名字的记成 ?。 */
export function entityFingerprint(world: World, assets: AssetRegistry, entity: EntityHandle, materials: ReadonlyMap<number, string>): string {
  const handle = world.get(entity, MeshFilter).unwrap().assetHandle;
  const mesh = assets.read(handle as never).unwrap() as MeshLike;
  if (!(mesh.vertices instanceof Float32Array) || mesh.vertices.length === 0) throw new Error('读不出网格的顶点数据，没法算指纹');
  const hash = createHash('sha1');
  hash.update(bytes(mesh.vertices));
  if (mesh.indices !== undefined) hash.update(bytes(mesh.indices));
  hash.update(JSON.stringify(mesh.submeshes ?? []));
  if (mesh.aabb !== undefined) hash.update(bytes(mesh.aabb));
  const shadow = world.get(entity, ShadowParticipation).unwrap();
  const pos = [...world.get(entity, Transform).unwrap().pos];
  const mobility = world.hasComponent(entity, Mobility) ? String(world.get(entity, Mobility).unwrap().kind) : '-';
  const used = [...world.get(entity, MeshRenderer).unwrap().materials].map((m) => materials.get(m as number) ?? '?');
  return `${hash.digest('hex')}|cast=${String(shadow.cast)}|receive=${String(shadow.receive)}|mobility=${mobility}|pos=${pos.join(',')}|mat=${used.join(',')}`;
}

const MEADOW = MAP_RADIUS * (RING_MID + 0.15);
const SAND = MAP_RADIUS * ((RING_MID + RING_INNER) / 2);
const STONE = MAP_RADIUS * (RING_INNER * 0.6);

/** 全部指纹：键是人能看懂的名字，值是指纹。顺序固定。 */
export function goldenFingerprints(): Record<string, string> {
  const out: Record<string, string> = {};

  // ── 单个障碍：三种 × 三个环带 × 半径两端和中间 × 三个随机量 × 两个位置（位置决定转向、镜像、整拱还是半拱）。
  const radii = { tree: [0.5, 0.7, 0.9], rock: [1.2, 1.9, 2.6], ruin: [3, 4, 5] } as const;
  const builders = { tree: addTree, rock: addRock, ruin: addRuin } as const;
  for (const kind of ['tree', 'rock', 'ruin'] as const) {
    for (const [ring, distance] of [MEADOW, SAND, STONE].entries()) {
      for (const r of radii[kind]) {
        for (const variant of [0, 0.37, 1]) {
          for (const z of [0, 13.5]) {
            const o: Obstacle = { kind, x: distance, z, r, variant };
            const kit = new Kit();
            builders[kind](kit, o, 1.25);
            out[`${kind}/ring${ring}/r${r}/v${variant}/z${z}`] = kitFingerprint(kit);
          }
        }
      }
    }
  }

  // ── 地标的各个构件。
  const field = createHeightField();
  out['landmark/dais'] = kitFingerprint(buildDais());
  out['landmark/groundGlow'] = kitFingerprint(buildGroundGlow(field));
  out['landmark/throne'] = kitFingerprint(buildThrone());
  out['landmark/throneGlow'] = kitFingerprint(buildThroneGlow());

  // ── 整张地图：装饰块（16 块）和 createScenery 建出来的全部实体（摆设块在前、装饰块在后）。
  for (const seed of GOLDEN_SEEDS) {
    const obstacles = generateMap(seed).obstacles;
    buildDecorKits(field, obstacles).forEach((kit, i) => {
      out[`decor/seed${seed}/block${i}`] = kitFingerprint(kit);
    });
    const { world, assets, liveAssets } = assetWorld();
    const materials = createMaterials(assets);
    const names = new Map<number, string>([[materials.scenery as number, 'scenery'], [materials.ground as number, 'ground'], [materials.glow as number, 'glow'], [materials.glowSoft as number, 'glowSoft']]);
    const scenery = createScenery(world, assets, materials.scenery, field, obstacles);
    out[`scenery/seed${seed}/entities`] = String(scenery.entities.length);
    scenery.entities.forEach((entity, i) => {
      out[`scenery/seed${seed}/entity${i}`] = entityFingerprint(world, assets, entity, names);
    });
    if (seed === GOLDEN_SEEDS[0]) {
      const landmark = createLandmark(world, assets, materials, field);
      out['landmark/entities'] = String(landmark.entities.length);
      landmark.entities.forEach((entity, i) => {
        out[`landmark/entity${i}`] = entityFingerprint(world, assets, entity, names);
      });
      landmark.dispose();
    }
    scenery.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`录指纹的场景拆除后还有 ${leaked} 个资产句柄没有释放`);
  }
  return out;
}

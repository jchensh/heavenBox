/**
 * 测试辅助（不是测试文件）：按引擎的蒙皮算式把一个模型实例“现在这一帧”的顶点位置算出来。
 *
 * 算式和显卡上做的是同一个：每根骨骼的世界矩阵 × 逆绑定矩阵，再按顶点权重混合（引擎导出的 skinVertexPosition）。
 * 骨骼的世界矩阵是从实体的 Transform 一路乘到最上面的父级得到的（和引擎传播 Transform 的算法一样），
 * 所以清单里的缩放 / 转向、游戏每帧写的位置 / 朝向 / 放大倍数、动画播放器写的骨骼姿势全都算在内。
 * 用它能回答“模型在游戏里到底多高、多长、脸朝哪、脚踩没踩地”，不用等截图。证明不了的仍然是画面本身（贴图、明暗、帧率）。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import { skinVertexPosition } from '@forgeax/engine/skinning';
import type { ModelInstance } from '../model-instance.ts';

type Mat = number[];

function multiply(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) for (let k = 0; k < 4; k += 1) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/** 位置 / 旋转 / 缩放 → 列主序 4×4。 */
function localMatrix(world: World, entity: EntityHandle): Mat {
  const t = world.get(entity, Transform).unwrap();
  const [x, y, z, w] = [...t.quat] as [number, number, number, number];
  const [sx, sy, sz] = [...t.scale] as [number, number, number];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t.pos[0]!, t.pos[1]!, t.pos[2]!, 1,
  ];
}

/** 一个实体的世界矩阵：从它一路乘到最上面的父级。 */
export function worldMatrix(world: World, entity: EntityHandle): Mat {
  let matrix = localMatrix(world, entity);
  let parent = world.get(entity, ChildOf);
  while (parent.ok) {
    const up = (parent.value as { parent: EntityHandle }).parent;
    matrix = multiply(localMatrix(world, up), matrix);
    parent = world.get(up, ChildOf);
  }
  return matrix;
}

/**
 * 引擎的 glTF 解析器读出来的文件里，蒙皮计算要用的那几项。
 * meshes 里一项 = 一个“图元”（一个节点上用同一个材质的那部分三角面）：棘妖、古龙整个文件只有 1 个；
 * 战士有 10 个（body、team 各 1 个，四件装备各 2 个：金属 + 镶边），name = 它所在的节点名（body / team / weapon_a …）。
 */
export interface SkinnedDoc {
  readonly skeletons: readonly { readonly jointCount: number; readonly jointPaths: readonly string[]; readonly inverseBindMatrices: Float32Array }[];
  readonly meshes: readonly { readonly name?: string; readonly positions: Float32Array; readonly joints0: Uint16Array; readonly weights0: Float32Array }[];
}

export interface SkinnedBounds {
  /** 量了多少个顶点。 */
  readonly count: number;
  /** 全部顶点的世界坐标范围。 */
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  /** 全部顶点里，离 (cx, cz) 这根竖轴最远的水平距离（米）。 */
  readonly reach: number;
  /** 沿水平方向 (dx, dz)（单位向量）量：全部顶点相对 (cx, cz) 的最小 / 最大投影（米）。 */
  along(dx: number, dz: number): [number, number];
  /** 一根骨骼（或任意节点）的世界位置。注意是“调用的这一刻”现算的，不是量范围那一刻的：要留着对比就当场取出来。 */
  bone(name: string): [number, number, number];
}

/** 这一帧的“骨骼矩阵表”：每根骨骼的世界矩阵 × 逆绑定矩阵（显卡上蒙皮用的就是这张表）。 */
function buildPalette(world: World, instance: ModelInstance, doc: SkinnedDoc): Float32Array {
  const skeleton = doc.skeletons[0]!;
  const joints = skeleton.jointPaths.map((path) => instance.nodes.get(path.split('/').pop()!)!);
  const palette = new Float32Array(skeleton.jointCount * 16);
  joints.forEach((joint, j) => palette.set(multiply(worldMatrix(world, joint), [...skeleton.inverseBindMatrices.subarray(j * 16, j * 16 + 16)]), j * 16));
  return palette;
}

/**
 * 算出这个实例现在全部顶点的世界位置，返回范围。(cx, cz) = 量“离多远”时的中心（一般是怪物 / 角色的位置）。
 * only = 只量这几个节点上的网格（比如 ['body', 'team'] = 不穿装备时看得见的部分）；不传 = 文件里的全部网格。
 */
export function measureSkinned(world: World, instance: ModelInstance, doc: SkinnedDoc, cx = 0, cz = 0, only?: readonly string[]): SkinnedBounds {
  const palette = buildPalette(world, instance, doc);
  const out = new Float64Array(4);
  const xs: number[] = [], zs: number[] = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity, reach = 0;
  for (const mesh of doc.meshes) {
    if (only !== undefined && !only.includes(mesh.name ?? '')) continue;
    for (let v = 0; v < mesh.positions.length / 3; v += 1) {
      if (!skinVertexPosition(out, mesh.positions, mesh.joints0, mesh.weights0, palette, v)) throw new Error(`${mesh.name ?? '网格'} 的第 ${v} 个顶点蒙皮失败`);
      const x = out[0]! / out[3]!, y = out[1]! / out[3]!, z = out[2]! / out[3]!;
      xs.push(x - cx);
      zs.push(z - cz);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      reach = Math.max(reach, Math.hypot(x - cx, z - cz));
    }
  }
  const count = xs.length;
  if (count === 0) throw new Error(`没有量到任何顶点（only = ${JSON.stringify(only ?? null)}）`);
  return {
    count, minX, maxX, minY, maxY, minZ, maxZ, reach,
    along(dx, dz) {
      let lo = Infinity, hi = -Infinity;
      for (let v = 0; v < count; v += 1) {
        const d = xs[v]! * dx + zs[v]! * dz;
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
      return [lo, hi];
    },
    bone(name) {
      const m = worldMatrix(world, instance.nodes.get(name)!);
      return [m[12]!, m[13]!, m[14]!];
    },
  };
}

/**
 * 绑定姿势下，主要挂在 jointName 这根骨骼上的顶点里最靠前（+Z）的那一个的序号。古龙的 head → 鼻尖。
 * primitive = 在第几个图元里找（doc.meshes 的下标，默认第 0 个：棘妖、古龙只有这一个）。
 */
export function frontMostVertex(doc: SkinnedDoc, jointName: string, primitive = 0): number {
  return extremeVertex(doc, jointName, 2, primitive);
}

/** 同上，不过挑的是沿 axis（0 = X、1 = Y、2 = Z）坐标最大的那一个。古龙的 head、axis 1 → 角尖。 */
export function extremeVertex(doc: SkinnedDoc, jointName: string, axis: 0 | 1 | 2, primitive = 0): number {
  const skeleton = doc.skeletons[0]!, mesh = doc.meshes[primitive]!;
  const joint = skeleton.jointPaths.findIndex((path) => path.split('/').pop() === jointName);
  if (joint < 0) throw new Error(`骨架里没有 ${jointName}`);
  let best = -1, bestZ = -Infinity;
  for (let v = 0; v < mesh.positions.length / 3; v += 1) {
    let top = 0;
    for (let k = 1; k < 4; k += 1) if (mesh.weights0[v * 4 + k]! > mesh.weights0[v * 4 + top]!) top = k;
    if (mesh.joints0[v * 4 + top] !== joint) continue;
    const z = mesh.positions[v * 3 + axis]!;
    if (z > bestZ) [best, bestZ] = [v, z];
  }
  if (best < 0) throw new Error(`没有顶点主要挂在 ${jointName} 上`);
  return best;
}

/** 一个顶点现在这一帧的世界位置（和 measureSkinned 同一个算式，只算这一个点；用来逐帧跟踪鼻尖、剑尖之类的点）。primitive 同上。 */
export function skinnedVertex(world: World, instance: ModelInstance, doc: SkinnedDoc, vertex: number, primitive = 0): [number, number, number] {
  const skeleton = doc.skeletons[0]!, mesh = doc.meshes[primitive]!;
  const palette = new Float32Array(skeleton.jointCount * 16);
  for (let k = 0; k < 4; k += 1) {
    if (mesh.weights0[vertex * 4 + k] === 0) continue;
    const j = mesh.joints0[vertex * 4 + k]!;
    const joint = instance.nodes.get(skeleton.jointPaths[j]!.split('/').pop()!)!;
    palette.set(multiply(worldMatrix(world, joint), [...skeleton.inverseBindMatrices.subarray(j * 16, j * 16 + 16)]), j * 16);
  }
  const out = new Float64Array(4);
  if (!skinVertexPosition(out, mesh.positions, mesh.joints0, mesh.weights0, palette, vertex)) throw new Error(`第 ${vertex} 个顶点蒙皮失败`);
  return [out[0]! / out[3]!, out[1]! / out[3]!, out[2]! / out[3]!];
}

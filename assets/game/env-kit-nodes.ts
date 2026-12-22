/**
 * 从一个已经加载好的环境套件里，把规则表要用的节点“取出来”：网格、材质、尺寸（碰引擎的那一层）。
 *
 * 做法：把套件实例化一次 → 逐个节点读出网格句柄、材质位、自身的旋转缩放、包围盒 → 立刻把这份实例拆掉。
 * 不留常驻的模板：留着的话套件里每个带网格的节点都占一个实体（五个套件四十来个），而我们只要它的网格。
 *
 * 网格句柄的有效期：实例拆掉以后，网格本来是靠“场景资产还被登记处拿着”连带活着的——这是个隐含的假设。
 * 这里对每个取到的网格显式 retain 一次（多拿一份引用），release() 时归还，不依赖那个假设；
 * 所以后端可以放心地“这一局用不到的节点先删实体、下一局用到再建”。
 *
 * 尺寸怎么量（交给 env-fit.ts 的那份 NodeInfo）：
 *  - 旋转缩放 = 清单里槽位的 yawDeg / scale × 文件里各层父节点的旋转缩放 × 节点自己的旋转 × 节点自己的缩放；
 *    平移一律不要（节点自己的、父节点的都不要：各件在文件里排成一排没关系）；
 *  - 包围盒：读得到顶点数据时，把每个顶点乘上面的旋转缩放再量（准）；读不到就把网格包围盒的 8 个角乘一遍（转过的节点会量得偏大）；
 *  - 读得到顶点时顺便量出“离包围盒水平中心最远的水平距离”（石头这类按包围盒量占地的节点用它对碰撞圆），
 *    和“最底下那一截的水平中心”（树这类手填占地的节点用它核对原点是不是在树干底下）。
 * 节点不是顶层（挂在别的节点下面）：照用，父节点的旋转缩放一层层乘进去，并提示一句。
 * 导出工具常在最外面套一层“把 Z 朝上转成 Y 朝上（转 −90°）”或“厘米换成米（缩 0.01）”的节点：不乘的话整套件会躺倒或者大一百倍，
 * 而且躺倒的树照样量得出尺寸、照样接管占位，控制台却没有警告。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import type { AssetHandle, MeshAsset } from '@forgeax/engine/types';
import { TRUNK_BAND, type NodeInfo, type Vec3 } from './env-fit.ts';
import { envRuleNodes, type EnvSlotId } from './env-rules.ts';
import type { ModelRegistry } from './model-registry.ts';

type MaterialHandle = AssetHandle<'material'>;

/** 套件里一个可以拿来摆的节点。 */
export interface KitNode {
  readonly name: string;
  /** 节点的网格（这里多拿着一份引用，KitNodes.release 时归还）。 */
  readonly mesh: AssetHandle<'mesh'>;
  /** 每个材质位用的材质（套件自带的，登记处拿着；不复制、不染色）。 */
  readonly materials: readonly MaterialHandle[];
  /** 材质位的名字（= glb 里的材质名）。 */
  readonly slots: readonly string[];
  readonly info: NodeInfo;
  /** 尺寸是不是按真实顶点量的（false = 只有包围盒，占地是估的）。 */
  readonly measured: boolean;
}

export interface KitNodes {
  readonly slot: EnvSlotId;
  readonly nodes: ReadonlyMap<string, KitNode>;
  /** 取的时候发现的问题，给人看的（节点读不出来、不是顶层节点、规则表不认识的节点……）。 */
  readonly notes: readonly string[];
  /** 归还这里多拿的网格引用。归还以后这些 KitNode 就不能再用了。 */
  release(): void;
}

/** 四元数（x, y, z, w）→ 3×3 旋转矩阵，列主序。 */
function quatMatrix(q: readonly number[]): number[] {
  const [x, y, z, w] = [q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1];
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
  ];
}

/**
 * 节点最终的“旋转 × 缩放”矩阵（列主序 9 个数）：先节点自己的缩放、旋转，再整个文件的缩放和绕竖轴的转向（清单里槽位的 scale / yawDeg）。
 * 转向的约定和 env-fit.ts 的 composeInstance、mesh-kit.ts 的 append 一样。
 */
export function nodeRotationScale(quat: readonly number[], scale: readonly number[], slotScale: number, slotYaw: number): number[] {
  const r = quatMatrix(quat);
  const cos = Math.cos(slotYaw), sin = Math.sin(slotYaw);
  const out: number[] = [];
  for (let c = 0; c < 3; c += 1) {
    const s = (scale[c] ?? 1) * slotScale;
    const x = r[c * 3]! * s, y = r[c * 3 + 1]! * s, z = r[c * 3 + 2]! * s;
    out.push(x * cos + z * sin, y, -x * sin + z * cos);
  }
  return out;
}

/** 两个 3×3 矩阵相乘（列主序）：先做 b，再做 a。 */
function multiply3(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (let c = 0; c < 3; c += 1) {
    for (let r = 0; r < 3; r += 1) out.push(a[r]! * b[c * 3]! + a[3 + r]! * b[c * 3 + 1]! + a[6 + r]! * b[c * 3 + 2]!);
  }
  return out;
}

/** 一个节点自己的“旋转 × 缩放”。 */
export interface NodeTurn {
  readonly quat: readonly number[];
  readonly scale: readonly number[];
}

/**
 * 挂在父节点下面的节点最终的“旋转 × 缩放”矩阵（列主序 9 个数）。
 * parents = 它上面的各层父节点，从最外层到紧挨着它的那一层；一层都没有时和 nodeRotationScale 完全一样。
 * 顺序：先节点自己的缩放、旋转，再由里到外一层层乘父节点的，最后是整个文件的缩放和转向。平移都不算。
 */
export function chainRotationScale(parents: readonly NodeTurn[], node: NodeTurn, slotScale: number, slotYaw: number): number[] {
  if (parents.length === 0) return nodeRotationScale(node.quat, node.scale, slotScale, slotYaw);
  let m = nodeRotationScale(node.quat, node.scale, 1, 0);
  for (let i = parents.length - 1; i >= 0; i -= 1) m = multiply3(nodeRotationScale(parents[i]!.quat, parents[i]!.scale, 1, 0), m);
  const cos = Math.cos(slotYaw), sin = Math.sin(slotYaw);
  const out: number[] = [];
  for (let c = 0; c < 3; c += 1) {
    const x = m[c * 3]! * slotScale, y = m[c * 3 + 1]! * slotScale, z = m[c * 3 + 2]! * slotScale;
    out.push(x * cos + z * sin, y, -x * sin + z * cos);
  }
  return out;
}

/** 一个“旋转 × 缩放”矩阵是不是什么都没做（单位矩阵，容许浮点误差）。 */
function isIdentity3(m: readonly number[]): boolean {
  return m.every((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) < 1e-6);
}

/**
 * 一组点（每 3 个数一个）乘上 rs 以后，最底下那一截（从最低点往上 band × 整件高度）的水平中心（那一截自己的包围盒中心，相对原点）。
 * 取包围盒中心而不是平均值：平均值会被“哪一侧顶点多”带偏。没有点 / 压扁的返回 null。
 */
export function lowBandCenter(points: ArrayLike<number>, rs: readonly number[], band = TRUNK_BAND): readonly [number, number] | null {
  const count = Math.floor(points.length / 3);
  if (count === 0) return null;
  const moved = new Float64Array(count * 3);
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const px = points[i * 3]!, py = points[i * 3 + 1]!, pz = points[i * 3 + 2]!;
    for (let k = 0; k < 3; k += 1) moved[i * 3 + k] = rs[k]! * px + rs[3 + k]! * py + rs[6 + k]! * pz;
    minY = Math.min(minY, moved[i * 3 + 1]!);
    maxY = Math.max(maxY, moved[i * 3 + 1]!);
  }
  if (!(maxY - minY > 1e-6)) return null;
  const limit = minY + (maxY - minY) * band;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i += 1) {
    if (moved[i * 3 + 1]! > limit) continue;
    minX = Math.min(minX, moved[i * 3]!);
    maxX = Math.max(maxX, moved[i * 3]!);
    minZ = Math.min(minZ, moved[i * 3 + 2]!);
    maxZ = Math.max(maxZ, moved[i * 3 + 2]!);
  }
  const center: [number, number] = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  return center.every(Number.isFinite) ? center : null;
}

/** 一组点（每 3 个数一个）乘上 rs 以后的包围盒，和离包围盒水平中心最远的水平距离。没有点返回 null。 */
export function measurePoints(points: ArrayLike<number>, rs: readonly number[]): { min: Vec3; max: Vec3; reach: number } | null {
  if (points.length < 3) return null;
  const count = Math.floor(points.length / 3);
  const moved = new Float64Array(count * 3);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i += 1) {
    const px = points[i * 3]!, py = points[i * 3 + 1]!, pz = points[i * 3 + 2]!;
    for (let k = 0; k < 3; k += 1) {
      const v = rs[k]! * px + rs[3 + k]! * py + rs[6 + k]! * pz;
      moved[i * 3 + k] = v;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  const cx = (min[0]! + max[0]!) / 2, cz = (min[2]! + max[2]!) / 2;
  let reach = 0;
  for (let i = 0; i < count; i += 1) reach = Math.max(reach, Math.hypot(moved[i * 3]! - cx, moved[i * 3 + 2]! - cz));
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!], reach };
}

/** 网格包围盒（6 个数）的 8 个角。 */
function aabbCorners(aabb: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (const x of [aabb[0]!, aabb[3]!]) for (const y of [aabb[1]!, aabb[4]!]) for (const z of [aabb[2]!, aabb[5]!]) out.push(x, y, z);
  return out;
}

/** 量一个节点的网格。读不出包围盒（也读不出顶点）返回 null。 */
function measureMesh(assets: AssetRegistry, mesh: AssetHandle<'mesh'>, rs: readonly number[]): { info: NodeInfo; measured: boolean } | null {
  // 先试真实顶点（不带 usage:'render' 加载的网格读得到，见 model-registry.ts 的加载处）。
  const full = assets.read(mesh as never) as { ok: boolean; value?: MeshAsset };
  if (full.ok && full.value !== undefined) {
    try {
      const position = (meshAttributeChannels(full.value) as { position?: unknown }).position;
      if (position instanceof Float32Array && position.length >= 3) {
        const m = measurePoints(position, rs);
        if (m !== null && [...m.min, ...m.max].every(Number.isFinite)) {
          const base = lowBandCenter(position, rs);
          return { info: { min: m.min, max: m.max, rs, reach: m.reach, ...(base === null ? {} : { base }) }, measured: true };
        }
      }
    } catch {
      /* 读不出顶点：下面退到包围盒 */
    }
  }
  const box = assets.read(mesh, ['aabb'] as never) as { ok: boolean; value?: { aabb?: Float32Array } };
  const aabb = box.ok ? box.value?.aabb : undefined;
  if (aabb === undefined || aabb.length < 6 || ![...aabb].every(Number.isFinite) || aabb[0]! > aabb[3]!) return null;
  const m = measurePoints(aabbCorners(aabb), rs);
  return m === null ? null : { info: { min: m.min, max: m.max, rs }, measured: false };
}

/**
 * 取一个环境套件里规则表要用的全部节点。槽位没就绪、或实例化失败（登记处随即把槽位标成 failed）返回 null。
 * 规则表要用、但文件里没有 / 读不出来的节点不在结果里（规划时按“缺节点”处理，那一种摆设继续用占位）。
 */
export function readKitNodes(world: World, assets: AssetRegistry, registry: ModelRegistry, slot: EnvSlotId): KitNodes | null {
  const resolved = registry.resolved(slot);
  if (resolved === null || !registry.ready(slot)) return null;
  const instance = registry.create(slot);
  if (instance === null) return null;
  const nodes = new Map<string, KitNode>();
  const notes: string[] = [];
  const held: AssetHandle<'mesh'>[] = [];
  try {
    const wanted = envRuleNodes(slot);
    const meshNodes = instance.meshNodeNames();
    const unknown = meshNodes.filter((name) => !wanted.includes(name)).sort();
    if (unknown.length > 0) notes.push(`规则表（env-rules.ts）现在不用的节点：${unknown.join('、')}（忽略）`);
    for (const name of wanted) {
      const source = instance.nodeMesh(name);
      const entity = instance.nodes.get(name);
      if (source === null || entity === undefined) continue;
      // 顶层节点离实例的根正好 3 层：根 → 挂载点 → 场景根 → 节点。再深的就是挂在文件里别的节点下面：把那几层父节点的旋转缩放乘进去。
      const parents = parentTurns(world, entity, instance.root);
      if (parents === null) {
        notes.push(`节点 ${name} 找不到它在文件里的位置（不在这个模型下面）：这种摆设继续用占位`);
        continue;
      }
      const transform = world.get(entity, Transform).unwrap();
      const own: NodeTurn = { quat: [...transform.quat], scale: [...transform.scale] };
      const rs = chainRotationScale(parents, own, resolved.scale, resolved.yaw);
      if (parents.length > 0) {
        const turned = !isIdentity3(chainRotationScale(parents, { quat: [0, 0, 0, 1], scale: [1, 1, 1] }, 1, 0));
        notes.push(`节点 ${name} 不是顶层节点（挂在别的节点下面）：${turned ? '父节点带着旋转 / 缩放，已经乘进去了' : '父节点没有旋转缩放，照常用'}（父节点的平移不算）`);
      }
      const measure = measureMesh(assets, source.mesh, rs);
      if (measure === null) {
        notes.push(`节点 ${name} 的网格读不出包围盒：这种摆设继续用占位`);
        continue;
      }
      const materials: MaterialHandle[] = [];
      for (const slotName of source.slots) {
        const material = registry.baseMaterial(slot, slotName);
        if (material !== null) materials.push(material);
      }
      if (materials.length !== source.slots.length || materials.length === 0) {
        notes.push(`节点 ${name} 的材质位（${source.slots.join('、') || '无'}）在文件的材质里找不全：这种摆设继续用占位`);
        continue;
      }
      if (!assets.retain(source.mesh).ok) {
        notes.push(`节点 ${name} 的网格拿不住（retain 失败）：这种摆设继续用占位`);
        continue;
      }
      held.push(source.mesh);
      nodes.set(name, { name, mesh: source.mesh, materials, slots: source.slots, info: measure.info, measured: measure.measured });
    }
  } finally {
    instance.dispose();
  }
  let released = false;
  return {
    slot,
    nodes,
    notes,
    release() {
      if (released) return;
      released = true;
      for (const mesh of held.splice(0)) assets.release(mesh);
    },
  };
}

/** 实例的根下面有几层不是文件里的节点：根 → 挂载点 → 场景根，再往下才是文件里的顶层节点。 */
const WRAPPER_DEPTH = 3;

/**
 * entity 在文件里的各层父节点的旋转缩放，从最外层到紧挨着它的那一层（顶层节点返回空表）。
 * 实例自己套的那几层（根、挂载点、场景根）不算：槽位的 scale / yawDeg 由调用方另外乘。entity 不在 root 下面返回 null。
 */
function parentTurns(world: World, entity: EntityHandle, root: EntityHandle): NodeTurn[] | null {
  // 从 entity 往上一直走到 root，记下路过的每一层（不含 entity 自己）。
  const chain: EntityHandle[] = [];
  let at = entity;
  for (let depth = 0; depth < 64; depth += 1) {
    if (at === root) {
      // chain 现在是 [紧挨着的父节点, ……, 场景根, 挂载点, 根]：去掉最上面实例自己套的那 3 层，剩下的倒过来就是由外到里。
      const fileParents = chain.slice(0, Math.max(0, chain.length - WRAPPER_DEPTH)).reverse();
      const turns: NodeTurn[] = [];
      for (const parent of fileParents) {
        const transform = world.get(parent, Transform);
        if (!transform.ok) return null;
        turns.push({ quat: [...transform.value.quat], scale: [...transform.value.scale] });
      }
      return turns;
    }
    const parent = world.get(at, ChildOf);
    if (!parent.ok) return null;
    at = (parent.value as { parent: EntityHandle }).parent;
    chain.push(at);
  }
  return null;
}

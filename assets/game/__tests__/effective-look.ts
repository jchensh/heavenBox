/**
 * 测试辅助（不是测试文件）：算出一个实体“最终乘出来的样子”，用来证明“把颜色从材质搬进网格顶点色”前后画面不变。
 *
 * 着色器里底色 = 材质底色 × 贴图 × 顶点色（不受光的材质连透明度也这么乘；受光材质的自发光不乘顶点色）。
 * 所以不管颜色放在材质里还是放在顶点色里，只要“材质底色 × 顶点色”逐顶点、逐位（float32）相同，画出来就相同。
 * 这里对实体的每个材质位算三样东西：
 *   - look     材质底色 × 顶点色（每个索引一组 RGBA，按 float32 相乘）的指纹；网格没有顶点色按 1，材质没写底色按白；
 *   - material 材质除了底色 / 自发光以外的全部内容（着色器、混合方式、双面与否、队列、粗糙度、金属度……）的指纹，
 *              外加“自发光颜色 × 自发光强度”三个数；贴图只记“有没有”，不记句柄号（句柄号会随建的先后变）；
 *   - geometry 这一段网格的位置、法线和索引的指纹（形状没被动过）。
 * 比的全是“值”，不比句柄：重构以后金属会从“复制出来的材质”变回“模型自带的材质”，句柄必然不同。
 *
 * 注意：这个文件是“改前样本”的量尺。样本（look-parity.baseline.json）是用它在旧代码上录的，
 * 录完以后不许再改这里的算法；非改不可的话，要回到旧代码重新录一遍样本。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { MeshFilter, MeshRenderer } from '@forgeax/engine/render';
import { createHash } from 'node:crypto';

/** 一个材质位的样子。三个指纹都是 12 位十六进制。 */
export interface SlotLook {
  /** 材质位的名字（程序拼的网格是 Default，模型是 glb 里的材质名）。 */
  readonly slot: string;
  readonly look: string;
  readonly material: string;
  readonly geometry: string;
  /** 这一段有多少个索引（三角形数 × 3）。 */
  readonly indices: number;
  /** 这一段第一个索引那个顶点乘出来的 RGBA（给人看的，方便对不上时知道差在哪）。 */
  readonly first: readonly number[];
  /** 自发光颜色 × 强度（没有自发光的材质是 [0, 0, 0]）。 */
  readonly emissive: readonly number[];
}

/** 材质里给人看的那几项（样本文件里按指纹存一份，方便看懂“这个指纹是什么材质”）。 */
export interface MaterialSummary {
  readonly module: string;
  readonly queue: number | null;
  readonly cullMode: string;
  readonly blend: string;
  readonly roughness: number | null;
  readonly metallic: number | null;
}

interface MeshRead {
  readonly indices: ArrayLike<number>;
  readonly submeshes: readonly { readonly indexOffset: number; readonly indexCount: number; readonly materialSlot: number }[];
  readonly materialSlots: readonly { readonly slotName?: string }[];
}

interface MaterialRead {
  readonly passes?: readonly { readonly name?: string; readonly program?: { readonly module?: string }; readonly renderState?: { readonly blend?: unknown; readonly cullMode?: string; readonly queue?: number } }[];
  readonly values?: Record<string, unknown>;
}

const fingerprint = (data: Float32Array | Uint32Array | string): string => {
  const hash = createHash('sha1');
  hash.update(typeof data === 'string' ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return hash.digest('hex').slice(0, 12);
};

const f = Math.fround;

/** 材质除底色 / 自发光以外的内容，整理成稳定的文字（键按字母排；贴图引用只留“有”）。 */
function normalizeMaterial(material: MaterialRead): string {
  const strip = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) return value.map((v) => strip(v));
    if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
    if (value !== null && typeof value === 'object') {
      const object = value as Record<string, unknown>;
      // 贴图引用（{ texture, sampler }）：句柄号不稳定，只记“这里有一张贴图”。
      if ('texture' in object) return 'texture';
      const out: Record<string, unknown> = {};
      for (const name of Object.keys(object).sort()) {
        if (key === 'values' && (name === 'baseColor' || name === 'emissive' || name === 'emissiveIntensity')) continue;
        out[name] = strip(object[name], name);
      }
      return out;
    }
    return value;
  };
  return JSON.stringify(strip(material));
}

/** 材质里给人看的那几项。 */
export function summarizeMaterial(assets: AssetRegistry, handle: number): MaterialSummary {
  const read = assets.read(handle as never) as { ok: boolean; value?: MaterialRead };
  const material = read.ok ? (read.value ?? {}) : {};
  const forward = material.passes?.find((p) => p.name === 'forward') ?? material.passes?.[0];
  const values = material.values ?? {};
  return {
    module: String(forward?.program?.module ?? ''),
    queue: forward?.renderState?.queue ?? null,
    cullMode: String(forward?.renderState?.cullMode ?? 'default'),
    blend: forward?.renderState?.blend === undefined ? 'none' : JSON.stringify(forward.renderState.blend),
    roughness: typeof values['roughness'] === 'number' ? values['roughness'] : null,
    metallic: typeof values['metallic'] === 'number' ? values['metallic'] : null,
  };
}

/**
 * 这个实体每个材质位“最终乘出来的样子”。
 * baseMaterial：实体的替换材质列表是空的（= 用网格自带的材质）时，按材质位的名字去哪里找那个自带材质（模型节点才用得到）。
 * 返回的 handles 是每个材质位实际用的材质句柄（只给调用方做摘要用，不参与比较）。
 */
export function effectiveLook(
  world: World,
  assets: AssetRegistry,
  entity: EntityHandle,
  baseMaterial: (slotName: string) => number | null = () => null,
): { readonly slots: SlotLook[]; readonly handles: number[] } {
  const meshHandle = (world.get(entity, MeshFilter).unwrap() as { assetHandle: number }).assetHandle;
  const mesh = (assets.read(meshHandle as never) as { ok: boolean; value?: MeshRead }).value;
  if (mesh === undefined) throw new Error('读不出网格数据');
  const channels = meshAttributeChannels(mesh as never) as { position?: Float32Array; normal?: Float32Array; color?: Float32Array };
  const position = channels.position!, normal = channels.normal, color = channels.color;
  const overrides = [...(world.get(entity, MeshRenderer).unwrap() as { materials: readonly number[] }).materials];
  const slots: SlotLook[] = [];
  const handles: number[] = [];
  for (const sub of mesh.submeshes) {
    const slotName = mesh.materialSlots[sub.materialSlot]?.slotName ?? '';
    const handle = overrides[sub.materialSlot] ?? baseMaterial(slotName);
    if (handle === null || handle === undefined) throw new Error(`材质位 ${slotName} 找不到材质`);
    const read = assets.read(handle as never) as { ok: boolean; value?: MaterialRead };
    if (!read.ok || read.value === undefined) throw new Error(`材质位 ${slotName} 的材质读不出来（句柄可能已经归还）`);
    const values = read.value.values ?? {};
    const base = (values['baseColor'] as readonly number[] | undefined) ?? [1, 1, 1, 1];
    const glow = (values['emissive'] as readonly number[] | undefined) ?? [0, 0, 0];
    const intensity = (values['emissiveIntensity'] as number | undefined) ?? 1;
    const look = new Float32Array(sub.indexCount * 4);
    const shape = new Float32Array(sub.indexCount * 6);
    const order = new Uint32Array(sub.indexCount);
    for (let i = 0; i < sub.indexCount; i += 1) {
      const vertex = mesh.indices[sub.indexOffset + i]!;
      order[i] = vertex;
      for (let k = 0; k < 4; k += 1) look[i * 4 + k] = f(f(base[k] ?? 1) * f(color === undefined ? 1 : color[vertex * 4 + k]!));
      for (let k = 0; k < 3; k += 1) {
        shape[i * 6 + k] = position[vertex * 3 + k]!;
        shape[i * 6 + 3 + k] = normal === undefined ? 0 : normal[vertex * 3 + k]!;
      }
    }
    slots.push({
      slot: slotName,
      look: fingerprint(look),
      material: fingerprint(normalizeMaterial(read.value)),
      geometry: fingerprint(`${fingerprint(shape)}${fingerprint(order)}`),
      indices: sub.indexCount,
      first: [...look.subarray(0, 4)],
      emissive: [0, 1, 2].map((k) => f(f(glow[k] ?? 0) * f(intensity))),
    });
    handles.push(handle);
  }
  return { slots, handles };
}

/**
 * 测试辅助（不是测试文件）：不经过构建出来的资源包，直接把 glb 文件的字节用引擎自己的 glTF 解析器和转换函数
 * 变成内存里的资产（网格、材质、场景、动画片段、骨架），再交给模型登记处。
 *
 * 和正式运行的差别（正式运行是 assets.load(资产编号)，走构建时烘好的资源包）：
 *  - 不解贴图（材质只保留颜色和粗糙度这些数值）；
 *  - 蒙皮是这里在实例化之后自己按骨骼名绑上的（正式运行由引擎在加载场景时按骨骼路径绑）；
 *  - 没有经过压缩、烘焙和资源包校验。
 * 所以用它能证明的是：解析、实例化、按名字找节点、换材质、显示 / 隐藏、动画播放器取样这些“运行时逻辑”是通的；
 * “构建 → 资源包 → 按编号加载”那一段要靠真机构建和截图确认。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { gltfDocToSceneAsset, meshIrToMeshAsset, parseGlb, toMaterialAsset } from '@forgeax/engine/gltf';
import { Skin } from '@forgeax/engine/skinning';
import type { AssetHandle } from '@forgeax/engine/types';
import type { LoadedModel } from '../model-instance.ts';
import type { LoadResult, ModelSource } from '../model-registry.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function createGlbMemorySource(assets: AssetRegistry, files: Readonly<Record<string, Uint8Array>>, gate: Promise<unknown> = Promise.resolve()): ModelSource {
  return {
    async load(slot): Promise<LoadResult> {
      await gate;
      const bytes = files[slot.file];
      if (bytes === undefined) return { ok: false, error: `测试里没有给 ${slot.file} 的字节` };
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const parsed = await parseGlb(buffer, slot.file);
      if (!parsed.ok) return { ok: false, error: `解析失败：${String((parsed.error as { code?: unknown }).code)}` };
      const doc = parsed.value as any;
      const held: number[] = [];
      const make = (asset: unknown): number => {
        const created = assets.create(asset as never) as { ok: boolean; value?: number; error?: { code?: unknown } };
        if (!created.ok) throw new Error(`建资产失败：${String(created.error?.code)}`);
        held.push(created.value!);
        return created.value!;
      };
      try {
        const materialHandles = new Map<number, AssetHandle<'material'>>();
        const materials = new Map<string, AssetHandle<'material'>>();
        const nameByIndex = new Map<number, string>();
        doc.materials.forEach((material: any, i: number) => {
          // 贴图不解：去掉贴图引用，只留数值。
          const { baseColorTexture: _b, normalTexture: _n, metallicRoughnessTexture: _m, emissiveTexture: _e, occlusionTexture: _o, ...values } = material;
          const handle = make(toMaterialAsset(values)) as AssetHandle<'material'>;
          materialHandles.set(i, handle);
          if (typeof material.name === 'string') {
            materials.set(material.name, handle);
            nameByIndex.set(i, material.name);
          }
        });
        const primitives = new Map<number, any[]>();
        for (const prim of doc.meshes) primitives.set(prim.meshIndex, [...(primitives.get(prim.meshIndex) ?? []), prim]);
        const meshHandles = new Map<number, AssetHandle<'mesh'>>();
        for (const [index, prims] of primitives) {
          const mesh = meshIrToMeshAsset(prims, { nameByIndex });
          if (!mesh.ok) throw new Error(`网格转换失败：${String((mesh.error as { code?: unknown }).code)}`);
          meshHandles.set(index, make(mesh.value) as AssetHandle<'mesh'>);
        }
        const scene = make(gltfDocToSceneAsset(doc, { meshHandles, materialHandles })) as AssetHandle<'scene'>;
        const clips = doc.animationClips.map((clip: any) => ({
          name: String(clip.name),
          duration: Number(clip.duration),
          handle: make({ kind: 'animation-clip', ...clip }) as AssetHandle<'animation-clip'>,
        }));
        const skeletons: number[] = doc.skeletons.map((s: any) => make({ kind: 'skeleton', jointCount: s.jointCount, inverseBindMatrices: s.inverseBindMatrices }));
        const model: LoadedModel = {
          scene,
          clips,
          materials,
          finish(world: World, nodes: ReadonlyMap<string, EntityHandle>) {
            for (const node of doc.nodes) {
              if (node.skinIndex === null || node.skinIndex === undefined) continue;
              const entity = nodes.get(node.name);
              const skeleton = doc.skeletons[node.skinIndex];
              if (entity === undefined || skeleton === undefined) continue;
              const joints = (skeleton.jointPaths as string[]).map((path) => nodes.get(path.split('/').pop()!)!);
              world.addComponent(entity, { component: Skin, data: { skeleton: skeletons[node.skinIndex]!, joints } } as never).unwrap();
            }
          },
          release() {
            for (const handle of held.splice(0)) assets.release(handle);
          },
        };
        return { ok: true, value: model };
      } catch (error) {
        for (const handle of held.splice(0)) assets.release(handle);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

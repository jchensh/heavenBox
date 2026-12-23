/** 把一个拼好的 MeshKit 摆进世界：不会动、投影也接收影子的 1 个实体（桥和浅滩用）。空的就什么也不建。 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Mobility, MobilityKindValue, Transform } from '@forgeax/engine/scene';
import type { MaterialHandle } from './materials.ts';
import type { MeshKit } from './mesh-kit.ts';

export interface StaticKit {
  readonly entities: readonly EntityHandle[];
  dispose(): void;
}

export function spawnStaticKit(world: World, assets: AssetRegistry, material: MaterialHandle, kit: MeshKit): StaticKit {
  const entities: EntityHandle[] = [];
  if (kit.triangleCount > 0) {
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    entities.push(
      world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: ShadowParticipation, data: { cast: true, receive: true } },
          { component: Mobility, data: { kind: MobilityKindValue.static } },
        )
        .unwrap(),
    );
    assets.release(mesh).unwrap();
  }
  return {
    entities,
    dispose() {
      for (const e of entities.splice(0)) world.despawn(e).unwrap();
    },
  };
}

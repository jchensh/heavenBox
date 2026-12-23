/** 把一个拼好的 MeshKit 摆进世界：不会动的 1 个实体（桥、浅滩、岩坎、焦土上的裂纹用）。空的就什么也不建。 */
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

/** glowing = 自己发光的贴地图案：不投影也不接收影子。 */
export function spawnStaticKit(world: World, assets: AssetRegistry, material: MaterialHandle, kit: MeshKit, glowing = false): StaticKit {
  const entities: EntityHandle[] = [];
  if (kit.triangleCount > 0) {
    const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
    entities.push(
      world
        .spawn(
          { component: Transform, data: { pos: [0, 0, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: ShadowParticipation, data: { cast: !glowing, receive: !glowing } },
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

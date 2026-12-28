/**
 * “按 F 会先处理这一件”的地面提示圈：玩家够得着东西时，在那一件（散件或遗物）脚下画一圈会呼吸的粗亮环（带墨色衬底）加四个朝里的胖箭头；
 * 换了目标时圈会“弹”一下（从小冲过头再回来），提醒玩家现在按 F 处理的是另一件。
 * 只有 1 个实体；够不着任何东西、窗口已经开着、或者自己死了就藏起来。
 * 位置由调用方给（模拟层的 lootReach 算出来的那一件），这里不做任何规则判断。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { groundTilt } from './blob-shadow.ts';
import { mulQuat } from './class-mount.ts';
import { popIn } from './fx-shapes.ts';
import { reachRingKit } from './loot-meshes.ts';
import type { RoyaleMaterials } from './materials.ts';
import type { HeightField } from './terrain-mesh.ts';

/** 提示圈画在哪；null = 不画。bag = 遗物（圈画大一点）。 */
export interface ReachMark {
  readonly x: number;
  readonly z: number;
  readonly bag: boolean;
}

export class LootHighlight {
  private readonly entity: EntityHandle;
  private readonly mesh: AssetHandle<'mesh'>;
  readonly meshEntityCount = 1;
  /** 现在是否显示（给测试和状态摘要用）。 */
  shown = false;
  /** 现在圈着的位置和开始圈它的时间（换目标时“弹”一下用）。 */
  private markX = Number.NaN;
  private markZ = Number.NaN;
  private since = 0;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, materials: RoyaleMaterials, private readonly field: HeightField) {
    this.mesh = assets.createOwned(reachRingKit().toMeshAsset()).unwrap();
    this.entity = world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0] } },
        { component: MeshFilter, data: { assetHandle: this.mesh } },
        { component: MeshRenderer, data: { materials: [materials.glowSoft] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: false, receive: false } },
      )
      .unwrap();
  }

  /** 每帧调用。 */
  update(mark: ReachMark | null, now: number): void {
    const shown = mark !== null;
    if (shown !== this.shown) {
      this.shown = shown;
      this.world.set(this.entity, Visibility, { state: shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    }
    if (mark === null) {
      this.markX = Number.NaN;
      return;
    }
    if (mark.x !== this.markX || mark.z !== this.markZ) {
      this.markX = mark.x;
      this.markZ = mark.z;
      this.since = now;
    }
    const pop = 0.6 + 0.4 * popIn((now - this.since) / 0.25, 0.3);
    const size = (mark.bag ? 1.7 : 1.25) * (1 + Math.sin(now * 6) * 0.08) * pop;
    const spin = now * 1.2;
    this.world
      .set(this.entity, Transform, {
        pos: [mark.x, this.field.sample(mark.x, mark.z) + 0.12, mark.z],
        // 贴着坡面躺，不然坡高的那一边会埋进地里。
        quat: mulQuat(groundTilt(this.field, mark.x, mark.z), [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)]),
        scale: [size, 1, size],
      })
      .unwrap();
  }

  /** 新的一局。 */
  reset(): void {
    this.update(null, 0);
  }

  dispose(): void {
    this.world.despawn(this.entity).unwrap();
    this.assets.release(this.mesh).unwrap();
  }
}

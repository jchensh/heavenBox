/**
 * 环境摆设的“实例化”后端：一种摆设（套件里的一个节点）一个实体，它的每一处摆放是这个实体上的一个实例矩阵（引擎的 Instances 组件）。
 * 全图二百多棵树、一百来块石头只占十来个实体；重开一局只是把矩阵整列换掉，不用重拼网格。
 *
 * 实体上有：Transform（原点、不转不缩）+ MeshFilter（节点的网格）+ MeshRenderer（节点各材质位用的套件自带材质；会淡化的树换成淡化材质，见 env-props.ts）+ Instances + ShadowParticipation。
 * 不加 Mobility：静态阴影缓存没开，实例化的投影者本来也只走动态阴影层。
 *
 * 引擎的 ECS 不核对实例矩阵（长度不对、含 NaN 的数组照样写得进去），要到渲染器才报错、整种摆设消失；所以这里写之前自己核一遍，不合格就抛错。
 * 调用方（env-props.ts）在交给这里之前已经核过并把不合格的摆设退回了占位，这里的检查是最后一道保险。
 *
 * 放置逻辑（哪种摆设摆在哪）不在这里：这里只吃 env-plan-*.ts 给的批次。以后要换后端（比如把网格按块合并），换掉这个文件就行。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { Instances, MeshFilter, MeshRenderer, ShadowParticipation } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { checkInstanceTransforms } from './env-fit.ts';
import type { KitNode } from './env-kit-nodes.ts';
import type { PropBatch } from './env-plan-obstacles.ts';
import type { EnvSlotId } from './env-rules.ts';
import { type SampleSpot, withSample } from './first-sight.ts';

interface Entry {
  readonly entity: EntityHandle;
  /** 建这个实体时用的节点（套件重新加载以后节点对象会换，那时要重建实体）。 */
  readonly node: KitNode;
  readonly castShadow: boolean;
  count: number;
}

const keyOf = (slot: EnvSlotId, node: string): string => `${slot}|${node}`;

export class EnvInstances {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(private readonly world: World) {}

  /**
   * 让场景里的实例实体和这一组批次对上：批次里有、场景里没有的新建；都有的只换矩阵；批次里没有的删掉。
   * resolve = 查一个节点的网格和材质（查不到就抛错：批次里不该出现用不了的节点）。同一种节点至多一个实体。
   * sample = 每种摆设在这里的地下多摆一个看不见的小样，免得走近了第一次看见时整个画面卡住（见 first-sight.ts）；它不算进 instanceCount。
   */
  sync(batches: readonly PropBatch[], resolve: (slot: EnvSlotId, node: string) => KitNode | null, sample: SampleSpot | null = null): void {
    if (this.disposed) return;
    const world = this.world;
    // 先整组核对一遍、再动手：有一批不合格就整组拒收，不会留下“前几批已经建了实体”的半截状态。
    const keep = new Map<string, KitNode>();
    for (const batch of batches) {
      const key = keyOf(batch.slot, batch.node);
      if (keep.has(key)) throw new Error(`环境摆设的批次里 ${key} 出现了两次`);
      const problem = checkInstanceTransforms(batch.transforms);
      if (problem !== null) throw new Error(`环境摆设 ${key} 的实例矩阵不合格：${problem}`);
      const node = resolve(batch.slot, batch.node);
      if (node === null) throw new Error(`环境摆设 ${key} 没有可用的网格`);
      keep.set(key, node);
    }
    for (const batch of batches) {
      const key = keyOf(batch.slot, batch.node);
      const node = keep.get(key)!, transforms = withSample(batch.transforms, sample);
      let entry = this.entries.get(key);
      if (entry !== undefined && (entry.node !== node || entry.castShadow !== batch.castShadow)) {
        world.despawn(entry.entity).unwrap();
        this.entries.delete(key);
        entry = undefined;
      }
      if (entry === undefined) {
        const entity = world
          .spawn(
            { component: Transform, data: { pos: [0, 0, 0] } },
            { component: MeshFilter, data: { assetHandle: node.mesh } },
            { component: MeshRenderer, data: { materials: [...node.materials] } },
            { component: Instances, data: { transforms } },
            { component: ShadowParticipation, data: { cast: batch.castShadow, receive: true } },
          )
          .unwrap();
        this.entries.set(key, { entity, node, castShadow: batch.castShadow, count: batch.transforms.length / 16 });
      } else {
        world.set(entry.entity, Instances, { transforms }).unwrap();
        entry.count = batch.transforms.length / 16;
      }
    }
    for (const [key, entry] of [...this.entries]) {
      if (keep.has(key)) continue;
      world.despawn(entry.entity).unwrap();
      this.entries.delete(key);
    }
  }

  /** 只换一种摆设的材质，网格和矩阵都不动（没有这种摆设就什么也不做）。展台对比画面用。 */
  paint(slot: EnvSlotId, node: string, materials: readonly KitNode['materials'][number][]): void {
    const entry = this.entries.get(keyOf(slot, node));
    if (entry !== undefined && !this.disposed) this.world.set(entry.entity, MeshRenderer, { materials: [...materials] }).unwrap();
  }

  /** 现在有几个实例实体（预算统计用）。 */
  get entityCount(): number {
    return this.entries.size;
  }

  /** 现在一共画着多少处摆放。 */
  get instanceCount(): number {
    let n = 0;
    for (const entry of this.entries.values()) n += entry.count;
    return n;
  }

  /** 某种摆设的实体（没有返回 null；测试 / 调试用）。 */
  entityOf(slot: EnvSlotId, node: string): EntityHandle | null {
    return this.entries.get(keyOf(slot, node))?.entity ?? null;
  }

  /** 现在有实体的摆设，按建的先后（测试 / 调试用）。 */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) this.world.despawn(entry.entity).unwrap();
    this.entries.clear();
  }
}

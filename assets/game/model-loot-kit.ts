/**
 * 地上散件的美术模型：槽位 prop.loot_gear 有模型时，散件图标的网格换成“这个部位、这一档品质对应的那件装备”，
 * 并按品质染色（金属色和不发光的镶边色写在网格副本的顶点色里，会发光的镶边才另挂染色材质，见 model-registry.ts 的 tintPlan）；
 * 没有时什么也不做（继续用程序画的占位图标）。
 * loot-view.ts 在给池子里的一个位置换散件时调一次 apply；图标怎么转、怎么浮、光柱怎么画仍然归 loot-view。
 *
 * 摆法不归这里管：loot-view 会把它抬到离地 1 米、往后仰 30°、慢慢自转并上下浮动、按品质放大（1～1.49 倍）——
 * 所以散件模型要做成“竖直展示的姿势、原点在几何中心”（docs/asset-list.md 3.4），不是平放在地上的姿势。
 *
 * 这里不实例化模型，只“借网格”：模板模型在场景里藏着放一份，按节点名（weapon_a … boots_c）取它的网格。
 *
 * 材质账（散件模型到货后）：文件自带 2 个 + 会发光的镶边每档 1 个（第 1～7 档，常驻）= 最多 9 个；
 * 以前是自带 2 + 8 档 ×（金属 + 镶边）= 18 个。金属色改成了网格副本（每个部位每档一份，最多 4 × 8 = 32 份小网格，不计入材质预算）。
 * 散件是不蒙皮的静态网格，“不受光 / 受光材质 × 顶点色”这条路是屏幕上一直在用的老路，不依赖战士那边的蒙皮网格。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer } from '@forgeax/engine/render';
import type { AssetHandle } from '@forgeax/engine/types';
import { RARITY_COUNT } from '../sim/config.ts';
import { acquireModelRegistry, type ModelRegistryLease } from './model-registry.ts';
import { GEAR_SLOT_KEYS, gearNodeFor, type ModelSlotId } from './model-slots.ts';

const SLOT: ModelSlotId = 'prop.loot_gear';

export class LootGearKit {
  private readonly lease: ModelRegistryLease;
  /** 一共换上过几次美术模型（测试 / 调试用）。 */
  applied = 0;

  constructor(
    private readonly world: World,
    assets: AssetRegistry,
  ) {
    this.lease = acquireModelRegistry(world, assets);
  }

  /**
   * 把图标实体换成美术模型。slotIndex = 部位（0 武器 / 1 头盔 / 2 铠甲 / 3 靴子），rarity = 品质 0～7。
   * 返回 false = 没有可用的模型，什么都没改（调用方之前设的占位网格和材质保持原样）。
   */
  apply(icon: EntityHandle, slotIndex: number, rarity: number): boolean {
    const registry = this.lease.registry;
    if (!registry.ready(SLOT)) return false;
    const slot = registry.resolved(SLOT)!;
    const key = GEAR_SLOT_KEYS[slotIndex];
    if (slot.gear === null || key === undefined) return false;
    const template = registry.template(SLOT);
    if (template === null) return false;
    // 第一次拿到模板时，把四个部位各 8 档的染色网格排进预建的队（根插件每帧建一两份）。
    registry.prebuildTintedMeshes(SLOT, template, { rarities: Array.from({ length: RARITY_COUNT }, (_, r) => r) });
    const node = gearNodeFor(slot.gear, key, rarity, (name) => template.hasNode(name));
    const mesh = node === null ? null : template.nodeMesh(node);
    if (node === null || mesh === null) return false;
    // 怎么染由登记处定：能用顶点色的材质位写进网格副本，材质用文件自带的；必须靠材质的（会发光的镶边）挂染色材质。
    // 网格副本建不出来时整件退回材质染色（和以前一样，每档金属 + 镶边各一个）。
    let plan = registry.tintPlan(SLOT, mesh.slots, 0, rarity);
    let tinted = plan.colored ? registry.tintedMesh(SLOT, node, mesh, plan.variant, plan.tints) : null;
    if (plan.colored && tinted === null) {
      plan = registry.tintPlan(SLOT, mesh.slots, 0, rarity, true);
      tinted = null;
    }
    const materials: AssetHandle<'material'>[] = [];
    for (let i = 0; i < mesh.slots.length; i += 1) {
      const name = mesh.slots[i]!;
      const rule = plan.viaMaterial[i] ?? null;
      // 染色材质只能用这个文件自己的：引擎里一个材质要么给蒙皮网格用、要么给不蒙皮的用，战士文件里的装备材质是蒙皮的，
      // 套到这里的静态网格上会画不出来（material-skin-attr-missing）。
      // 这里用的是“常驻”的 tint()，不是战士身上那种按使用借还的 acquireTint：图标是池子里反复换用的实体，
      // loot-view 把它藏起来 / 换成占位图标时不会通知这里，没法可靠地知道哪一档已经没有图标在用了，还早了会画成粉色。
      // 所以散件的镶边染色建了就留到登记处拆除（最多第 1～7 档各 1 个）。
      const handle = rule === null ? registry.baseMaterial(SLOT, name) : registry.tint(SLOT, name, rule.by, rarity);
      if (handle === null) return false;
      materials.push(handle);
    }
    this.world.set(icon, MeshFilter, { assetHandle: tinted ?? mesh.mesh }).unwrap();
    this.world.set(icon, MeshRenderer, { materials }).unwrap();
    this.applied += 1;
    return true;
  }

  dispose(): void {
    this.lease.release();
  }
}

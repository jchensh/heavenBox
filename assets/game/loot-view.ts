/**
 * 地上的掉落物：一个会转的小图标（按部位用不同形状）+ 一根按品质上色的光柱，远处也能看见。
 * 实体是一个固定大小的池子：只画离镜头焦点最近的若干个，其余隐藏；捡走的立刻让出位置。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { SLOTS } from '../sim/config.ts';
import type { Loot } from '../sim/types.ts';
import type { RoyaleMaterials } from './materials.ts';
import { MeshKit, shade, type Rgb } from './mesh-kit.ts';
import type { HeightField } from './terrain-mesh.ts';

/** 同时最多画多少个掉落物。 */
export const LOOT_POOL = 48;
/** 光柱高度按品质加长：白、绿、蓝、紫。 */
const BEAM_SCALE = [1, 1.35, 1.8, 2.5] as const;
const WHITE: Rgb = [1, 1, 1];

/** 四个部位的小图标：剑、盔、甲、靴。 */
function iconKits(): MeshKit[] {
  const sword = new MeshKit();
  sword.octa(0, 0.15, 0, 0.1, 0.62, 0.05, WHITE);
  sword.box(0, -0.32, 0, 0.36, 0.07, 0.08, shade(WHITE, 0.7));
  sword.box(0, -0.48, 0, 0.07, 0.26, 0.07, shade(WHITE, 0.5));
  const helmet = new MeshKit();
  helmet.blob(0, 0, 0, 0.34, 0.36, 0.34, 6, 3, shade(WHITE, 0.7), WHITE);
  helmet.prism(0, 0.3, 0, 0.06, 0, 0.3, 4, WHITE);
  const armor = new MeshKit();
  armor.box(0, 0, 0, 0.6, 0.62, 0.3, WHITE, 1.25);
  armor.box(0, -0.36, 0, 0.44, 0.14, 0.28, shade(WHITE, 0.6));
  const boots = new MeshKit();
  boots.box(-0.17, 0, 0, 0.2, 0.42, 0.24, shade(WHITE, 0.8));
  boots.box(-0.17, -0.16, 0.12, 0.2, 0.14, 0.46, WHITE);
  boots.box(0.17, 0, 0, 0.2, 0.42, 0.24, shade(WHITE, 0.8));
  boots.box(0.17, -0.16, 0.12, 0.2, 0.14, 0.46, WHITE);
  return [sword, helmet, armor, boots];
}

interface LootSlot {
  readonly icon: EntityHandle;
  readonly beam: EntityHandle;
  lootId: number;
  slot: number;
  rarity: number;
  x: number;
  y: number;
  z: number;
}

export class LootView {
  private readonly slots: LootSlot[] = [];
  private readonly icons: AssetHandle<'mesh'>[];
  private readonly beamMesh: AssetHandle<'mesh'>;
  private readonly nearest: number[] = [];
  private frame = 0;
  readonly meshEntityCount = LOOT_POOL * 2;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    private readonly materials: RoyaleMaterials,
    private readonly field: HeightField,
  ) {
    this.icons = iconKits().map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
    const beam = new MeshKit();
    beam.prism(0, 0, 0, 0.2, 0.04, 6, 6, WHITE);
    this.beamMesh = assets.createOwned(beam.toMeshAsset()).unwrap();
    for (let i = 0; i < LOOT_POOL; i += 1) {
      const spawn = (mesh: AssetHandle<'mesh'>, material: AssetHandle<'material'>) =>
        world
          .spawn(
            { component: Transform, data: { pos: [0, -500, 0] } },
            { component: MeshFilter, data: { assetHandle: mesh } },
            { component: MeshRenderer, data: { materials: [material] } },
            { component: Visibility, data: { state: VisibilityStateValue.hidden } },
            { component: ShadowParticipation, data: { cast: false, receive: false } },
          )
          .unwrap();
      this.slots.push({
        icon: spawn(this.icons[0]!, materials.lootGem[0]!),
        beam: spawn(this.beamMesh, materials.lootBeam[0]!),
        lootId: -1, slot: 0, rarity: 0, x: 0, y: 0, z: 0,
      });
    }
  }

  /** 新的一局：全部隐藏。 */
  reset(): void {
    for (const slot of this.slots) this.assign(slot, undefined);
    this.frame = 0;
  }

  /** 每帧调用：每隔几帧重选一次“最近的那些”，图标每帧转动、上下浮动。 */
  update(loot: readonly Loot[], focusX: number, focusZ: number, now: number): void {
    if (this.frame % 8 === 0) this.reselect(loot, focusX, focusZ);
    this.frame += 1;
    for (const slot of this.slots) {
      if (slot.lootId < 0) continue;
      const item = loot[slot.lootId];
      if (item === undefined || !item.alive) {
        this.assign(slot, undefined);
        continue;
      }
      const half = now * 0.9 + slot.lootId;
      this.world
        .set(slot.icon, Transform, { pos: [slot.x, slot.y + 0.95 + Math.sin(now * 2.2 + slot.lootId) * 0.12, slot.z], quat: [0, Math.sin(half), 0, Math.cos(half)] })
        .unwrap();
    }
  }

  dispose(): void {
    for (const slot of this.slots.splice(0)) {
      this.world.despawn(slot.icon).unwrap();
      this.world.despawn(slot.beam).unwrap();
    }
    for (const mesh of this.icons.splice(0)) this.assets.release(mesh).unwrap();
    this.assets.release(this.beamMesh).unwrap();
  }

  private reselect(loot: readonly Loot[], focusX: number, focusZ: number): void {
    const alive = this.nearest;
    alive.length = 0;
    for (const item of loot) if (item.alive) alive.push(item.id);
    if (alive.length > LOOT_POOL) {
      const d = (id: number) => (loot[id]!.x - focusX) ** 2 + (loot[id]!.z - focusZ) ** 2;
      alive.sort((a, b) => d(a) - d(b));
      alive.length = LOOT_POOL;
    }
    const wanted = new Set(alive);
    // 已经在画的保持原位；不该画的腾出来。
    for (const slot of this.slots) {
      if (slot.lootId < 0) continue;
      if (wanted.has(slot.lootId)) wanted.delete(slot.lootId);
      else this.assign(slot, undefined);
    }
    if (wanted.size === 0) return;
    const pending = [...wanted];
    for (const slot of this.slots) {
      if (slot.lootId >= 0) continue;
      const id = pending.pop();
      if (id === undefined) break;
      this.assign(slot, loot[id]);
    }
  }

  private assign(slot: LootSlot, item: Loot | undefined): void {
    const world = this.world;
    if (item === undefined) {
      if (slot.lootId < 0) return;
      slot.lootId = -1;
      world.set(slot.icon, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
      world.set(slot.beam, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
      return;
    }
    const kind = Math.max(0, SLOTS.indexOf(item.item.slot));
    if (kind !== slot.slot) {
      slot.slot = kind;
      world.set(slot.icon, MeshFilter, { assetHandle: this.icons[kind]! }).unwrap();
    }
    if (item.item.rarity !== slot.rarity) {
      slot.rarity = item.item.rarity;
      world.set(slot.icon, MeshRenderer, { materials: [this.materials.lootGem[slot.rarity]!] }).unwrap();
      world.set(slot.beam, MeshRenderer, { materials: [this.materials.lootBeam[slot.rarity]!] }).unwrap();
    }
    slot.lootId = item.id;
    slot.x = item.x;
    slot.z = item.z;
    slot.y = this.field.sample(item.x, item.z);
    world.set(slot.beam, Transform, { pos: [slot.x, slot.y, slot.z], scale: [1, BEAM_SCALE[slot.rarity] ?? 1, 1] }).unwrap();
    world.set(slot.icon, Transform, { pos: [slot.x, slot.y + 0.95, slot.z] }).unwrap();
    world.set(slot.icon, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
    world.set(slot.beam, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
  }
}

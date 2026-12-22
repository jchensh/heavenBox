/**
 * 地上的散件：一件会慢慢转的装备（按部位用不同形状；不透明的钢，只带一点品质色）+ 身后一根按品质上色的细光柱，远处也能看见
 *（光柱的品质色烘在网格的顶点色里，每档一张网格，材质共用一个 beam，见 beam-tint.ts）。
 * 图标朝镜头的反方向仰着（镜头从南边的高处往下看，仰着才看得到全貌），绕自己的长轴慢慢转、上下浮动并跟着轻轻伸缩；
 * 刚掉出来时“弹”出来（冲过头再回来）。脚下的软阴影和地面光斑并在光柱的网格里，不多占实体。
 * 8 档品质靠三样东西分开：光柱和脚下细环的颜色、光柱的高度和粗细（越好越高越粗）、动静（龙血以上的光柱会呼吸；烬冠是金 / 余烬两色）。
 * 实体是一个固定大小的池子：只画离镜头焦点最近的若干个（高品质的会被当成“更近”，远一点也不让位），其余隐藏；
 * 被替换走 / 分解掉的立刻让出位置。玩家现在够得着的那一件（按 F 会先处理的）图标放大、转得更快。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { RAINBOW_RARITY, SLOTS } from '../sim/config.ts';
import type { Loot } from '../sim/types.ts';
import { beamTint, beamTintKits } from './beam-tint.ts';
import { popIn } from './fx-shapes.ts';
import { beamKit, iconKits, rainbowBeamKit, rainbowIconKits } from './loot-meshes.ts';
import type { RoyaleMaterials } from './materials.ts';
import { LootGearKit } from './model-loot-kit.ts';
import { BEAM_HEIGHT, BEAM_WIDTH, clampRarity } from './rarity-look.ts';
import type { HeightField } from './terrain-mesh.ts';

/** 同时最多画多少个散件。 */
export const LOOT_POOL = 48;
/** 从这一档起光柱会“呼吸”（每帧改粗细），更低的品质摆好就不再写。 */
export const LOOT_PULSE_FROM = 5;
/** 图标往后仰多少（弧度，绕 X 轴，顶部倒向 +Z = 远离镜头）：俯角 57° 的镜头里，竖着的东西只看得到一半长，仰 30° 能看到九成。 */
export const ICON_TILT = 0.52;
/** 图标中心离地多高（米）、上下浮动的幅度（米）。 */
const ICON_LIFT = 1.0;
const ICON_BOB = 0.12;
/** 光柱（连同脚下的墨垫和光斑）整体离地多高（米）：要在地面色斑和小路（最高 0.05）的上面。 */
export const BEAM_LIFT = 0.1;
/** 刚出现时“弹出来”用多久（秒）。 */
const ICON_POP_SECONDS = 0.28;
const TILT_SIN = Math.sin(ICON_TILT / 2);
const TILT_COS = Math.cos(ICON_TILT / 2);

/** 玩家现在按 F 会先处理的东西（给散件 / 遗物的画面做高亮）；kind = 'none' 表示够不着任何东西。 */
export interface LootFocus {
  readonly kind: 'none' | 'loot' | 'bag';
  readonly id: number;
}
export const NO_LOOT_FOCUS: LootFocus = { kind: 'none', id: -1 };

/**
 * 池子满了要挑谁画：返回“等效距离的平方”，越小越优先。
 * 高品质的打折（辉金起每高一档再近一半），所以远处的星陨 / 烬冠光柱不会因为脚边一地粗铁而消失。
 */
export function lootDrawPriority(distanceSq: number, rarity: number): number {
  const bonus = Math.max(0, rarity - 3);
  return distanceSq / 4 ** bonus;
}

interface LootSlot {
  readonly icon: EntityHandle;
  readonly beam: EntityHandle;
  lootId: number;
  /** 当前显示的部位图标、品质。 */
  slot: number;
  rarity: number;
  /** 现在画的是不是美术模型（是的话，下次换回占位图标时网格和材质都要重设）。 */
  modeled: boolean;
  /** 这个位置是什么时候开始画现在这一件的（秒；-1 = 下一帧记）。出现时的“弹一下”从这里算。 */
  born: number;
  x: number;
  y: number;
  z: number;
}

export class LootView {
  private readonly slots: LootSlot[] = [];
  private readonly icons: AssetHandle<'mesh'>[];
  /** 烬冠档“余烬红 → 金”的图标（下标同 icons）。 */
  private readonly rainbowIcons: AssetHandle<'mesh'>[];
  /** 普通光柱：7 张带品质色的网格（下标 = 品质 0～6；颜色和透明度在顶点色里，配白色的 beam 材质）。 */
  private readonly beamMeshes: AssetHandle<'mesh'>[];
  private readonly rainbowMesh: AssetHandle<'mesh'>;
  private readonly nearest: number[] = [];
  private frame = 0;
  /** 美术模型：assets/models 里有散件模型时，图标换成对应的那件装备；没有时什么也不做。见 model-loot-kit.ts。 */
  readonly gearKit: LootGearKit;
  readonly meshEntityCount = LOOT_POOL * 2;
  /** 这一帧正在画的散件数（给测试和状态摘要用）。 */
  shown = 0;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    private readonly materials: RoyaleMaterials,
    private readonly field: HeightField,
  ) {
    this.icons = iconKits().map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
    this.rainbowIcons = rainbowIconKits().map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
    this.beamMeshes = beamTintKits(beamKit).map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
    this.rainbowMesh = assets.createOwned(rainbowBeamKit().toMeshAsset()).unwrap();
    this.gearKit = new LootGearKit(world, assets);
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
        beam: spawn(this.beamMeshes[0]!, materials.beam),
        lootId: -1, slot: 0, rarity: 0, modeled: false, born: -1, x: 0, y: 0, z: 0,
      });
    }
  }

  /** 新的一局：全部隐藏。 */
  reset(): void {
    for (const slot of this.slots) this.assign(slot, undefined);
    this.frame = 0;
    this.shown = 0;
  }

  /** 池子里第 i 个位置现在画的是哪个散件（-1 = 空着）。给测试用。 */
  lootIdAt(index: number): number {
    return this.slots[index]?.lootId ?? -1;
  }

  /** 池子里第 i 个位置的图标实体。给测试用。 */
  iconEntityAt(index: number): EntityHandle {
    return this.slots[index]!.icon;
  }

  /** 每帧调用：每隔几帧重选一次“该画哪些”，图标每帧转动、上下浮动；高品质的光柱呼吸 / 旋转。 */
  update(loot: readonly Loot[], focusX: number, focusZ: number, now: number, focus: LootFocus = NO_LOOT_FOCUS): void {
    if (this.frame % 8 === 0) this.reselect(loot, focusX, focusZ);
    this.frame += 1;
    const world = this.world;
    let shown = 0;
    for (const slot of this.slots) {
      if (slot.lootId < 0) continue;
      const item = loot[slot.lootId];
      if (item === undefined || !item.alive) {
        this.assign(slot, undefined);
        continue;
      }
      shown += 1;
      const reach = focus.kind === 'loot' && focus.id === slot.lootId;
      if (slot.born < 0) slot.born = now;
      const half = now * (reach ? 2.2 : 0.9) + slot.lootId;
      const sy = Math.sin(half), cy = Math.cos(half);
      // 弹出来：从一半大小冲到 1.15 倍再回到 1。
      const pop = 0.5 + 0.5 * popIn((now - slot.born) / ICON_POP_SECONDS, 0.3);
      const size = (1 + slot.rarity * 0.07) * (reach ? 1.4 : 1) * pop;
      // 浮到高处时拉长一点、落到低处时压扁一点（果冻感）。
      const bob = Math.sin(now * 2.2 + slot.lootId);
      world
        .set(slot.icon, Transform, {
          pos: [slot.x, slot.y + ICON_LIFT + bob * ICON_BOB, slot.z],
          // 先绕自己的竖轴转，再整体往后仰（四元数 = 仰 × 转）。
          quat: [TILT_SIN * cy, TILT_COS * sy, TILT_SIN * sy, TILT_COS * cy],
          scale: [size, size, size],
        })
        .unwrap();
      if (slot.rarity < LOOT_PULSE_FROM) continue;
      // 龙血以上：光柱呼吸（烬冠的金 / 余烬光柱呼吸得最明显）。不转：光柱立在图标身后，转起来会扫到图标前面。
      const pulse = 1 + Math.sin(now * (3 + slot.rarity * 0.4) + slot.lootId) * 0.16;
      const width = BEAM_WIDTH[slot.rarity]! * pulse;
      world
        .set(slot.beam, Transform, {
          pos: [slot.x, slot.y + BEAM_LIFT, slot.z],
          quat: [0, 0, 0, 1],
          scale: [width, BEAM_HEIGHT[slot.rarity]!, width],
        })
        .unwrap();
    }
    this.shown = shown;
  }

  dispose(): void {
    for (const slot of this.slots.splice(0)) {
      this.world.despawn(slot.icon).unwrap();
      this.world.despawn(slot.beam).unwrap();
    }
    for (const mesh of this.icons.splice(0)) this.assets.release(mesh).unwrap();
    for (const mesh of this.rainbowIcons.splice(0)) this.assets.release(mesh).unwrap();
    for (const mesh of this.beamMeshes.splice(0)) this.assets.release(mesh).unwrap();
    this.assets.release(this.rainbowMesh).unwrap();
    this.gearKit.dispose();
  }

  private reselect(loot: readonly Loot[], focusX: number, focusZ: number): void {
    const alive = this.nearest;
    alive.length = 0;
    for (const item of loot) if (item.alive) alive.push(item.id);
    if (alive.length > LOOT_POOL) {
      const d = (id: number) => {
        const l = loot[id]!;
        return lootDrawPriority((l.x - focusX) ** 2 + (l.z - focusZ) ** 2, l.item.rarity);
      };
      alive.sort((a, b) => d(a) - d(b) || a - b);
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
    const rarity = clampRarity(item.item.rarity);
    const rainbow = rarity === RAINBOW_RARITY;
    const wasRainbow = slot.rarity === RAINBOW_RARITY;
    if (kind !== slot.slot || rainbow !== wasRainbow) {
      // 烬冠档：“余烬红 → 金”的图标（颜色在顶点色里）；其他档：只有明暗的图标，颜色交给品质材质。
      world.set(slot.icon, MeshFilter, { assetHandle: (rainbow ? this.rainbowIcons : this.icons)[kind]! }).unwrap();
    }
    slot.slot = kind;
    if (rarity !== slot.rarity) {
      slot.rarity = rarity;
      world.set(slot.icon, MeshRenderer, { materials: [rainbow ? this.materials.lootRainbow : this.materials.lootGem[rarity]!] }).unwrap();
      // 光柱：颜色都在网格里。烬冠档是金 / 余烬两色的网格，配 glowSoft；其他档是这一档品质色的网格，配 beam。
      // 两个材质都是白色半透明，分开用只是为了保住“叠在同一处时谁先画”的顺序（见 materials.ts 开头）；所以材质只在“是不是烬冠”变了才换。
      world.set(slot.beam, MeshFilter, { assetHandle: rainbow ? this.rainbowMesh : this.beamMeshes[beamTint(rarity)]! }).unwrap();
      if (rainbow !== wasRainbow) world.set(slot.beam, MeshRenderer, { materials: [rainbow ? this.materials.glowSoft : this.materials.beam] }).unwrap();
    }
    // 有美术模型时把图标换成这个部位、这一档对应的那件装备（会盖掉上面设的占位网格和材质）；没有时什么也不做。
    const modeled = this.gearKit.apply(slot.icon, kind, rarity);
    if (!modeled && slot.modeled) {
      // 上一件用的是美术模型、这一件没有对应的节点：上面“部位 / 品质没变就不重设”的捷径不成立，占位的网格和材质都要重新设一遍
      //（否则会出现“占位网格配着模型的染色材质”）。
      world.set(slot.icon, MeshFilter, { assetHandle: (rainbow ? this.rainbowIcons : this.icons)[kind]! }).unwrap();
      world.set(slot.icon, MeshRenderer, { materials: [rainbow ? this.materials.lootRainbow : this.materials.lootGem[rarity]!] }).unwrap();
    }
    slot.modeled = modeled;
    slot.lootId = item.id;
    slot.born = -1;
    slot.x = item.x;
    slot.z = item.z;
    slot.y = this.field.sample(item.x, item.z);
    world.set(slot.beam, Transform, { pos: [slot.x, slot.y + BEAM_LIFT, slot.z], quat: [0, 0, 0, 1], scale: [BEAM_WIDTH[rarity]!, BEAM_HEIGHT[rarity]!, BEAM_WIDTH[rarity]!] }).unwrap();
    world.set(slot.icon, Transform, { pos: [slot.x, slot.y + ICON_LIFT, slot.z] }).unwrap();
    world.set(slot.icon, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
    world.set(slot.beam, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
  }
}

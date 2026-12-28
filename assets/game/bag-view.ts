/**
 * 遗物（玩家死后掉的那个包）的画面：和单件散件明显不是一种东西——
 *  - 一个鼓鼓的朱红布袋，扎着金绳（不转、不飘，稳稳放在地上，比散件图标大一圈）；
 *    人倒下去 BAG_WAIT 秒以后才从小长到大，长的时候落地“墩”一下——当场就按完整大小摆的话，倒地的动作全被它盖住；
 *    玩家已经够得着的（贴身打倒的多半是这种）当场就露出一个小的，不用等就看得见，再和别的包一起长大。规则不等：掉出来就能按 F；
 *  - 脚下一圈贴地的光环（带小星），颜色 = 包里【现存】最高的品质（拿走最好的那件，光幕当场降档；烬冠档循环变色）；
 *  - 袋子上方绕圈的小宝石：一颗 = 包里还有一件，颜色 = 那件的品质。拿走 / 分解一件就少一颗，包空了整个消失。
 * 一局最多 7 个遗物（8 个人，冠军不死），池子按人数给够；每个遗物 2 + 4 个实体。
 * 玩家现在够得着的那个遗物（按 F 会先处理的）宝石转得更快、袋子一鼓一鼓地“喘气”（变宽的时候变矮，体积不变）。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { FIGHTER_COUNT, RAINBOW_RARITY, SLOTS } from '../sim/config.ts';
import type { LootBag } from '../sim/types.ts';
import { beamTint, beamTintKits } from './beam-tint.ts';
import { BAG_GLOW_HEIGHT, bagGlowKit, bagKit, gemKit, rainbowGemKit } from './loot-meshes.ts';
import { NO_LOOT_FOCUS, type LootFocus } from './loot-view.ts';
import type { RoyaleMaterials } from './materials.ts';
import { BEAM_WIDTH, bestRarity, clampRarity, colorRarity } from './rarity-look.ts';
import type { HeightField } from './terrain-mesh.ts';
import { smoothstep } from './toon-motion.ts';

/** 同时最多画多少个遗物。 */
export const BAG_POOL = FIGHTER_COUNT;
/** 一个遗物最多几颗宝石（= 装备部位数）。 */
export const BAG_GEMS = SLOTS.length;
/** 袋子的大小倍数（从高处的镜头里要一眼认得出）。 */
const BAG_SCALE = 1.25;
/**
 * 掉出来以后等多少秒才开始长、长多少秒；够得着的先露出多大（占完整大小的几成）。
 * 等多久是照倒地动作定的：人先跪一下（0.3～0.8 秒），1 秒时才趴平。等 0.45 秒试过，连拍看人还跪着就被袋子盖住了。
 */
export const BAG_WAIT = 0.9;
export const BAG_GROW = 0.25;
export const BAG_PEEK = 0.4;
/** 掉出来 age 秒时长到几成（0～1，不算提前露出来的那一点）。地上的金色灯（glow-lights.ts）也按它亮。 */
export const bagGrown = (age: number): number => smoothstep((age - BAG_WAIT) / BAG_GROW);
/** 落地“墩”一下（从开始长算起）用多久（秒）、压扁多少。 */
const LAND_SECONDS = 0.35;
const LAND_SQUASH = 0.22;

interface BagSlot {
  readonly body: EntityHandle;
  readonly glow: EntityHandle;
  readonly gems: EntityHandle[];
  bagId: number;
  /** 光幕正用着哪一档品质色的网格；-1 = 还没设过。 */
  glowRarity: number;
  /** 每颗宝石正显示的品质；-1 = 这颗藏着。 */
  gemRarity: number[];
  /** 袋子现在是不是处在“鼓动”的大小上。 */
  puffed: boolean;
  /** 什么时候掉出来的（画面时间，秒；NaN = 下一帧记）；peeked = 已经提前露出来过（走开了也不缩回去）；landed = 落地的那一下已经播完。 */
  born: number;
  peeked: boolean;
  landed: boolean;
  /** 袋子和光环现在是不是显示着。 */
  out: boolean;
  x: number;
  y: number;
  z: number;
}

export class BagView {
  private readonly slots: BagSlot[] = [];
  /** 袋子、宝石、烬冠档宝石的网格。 */
  private readonly meshes: AssetHandle<'mesh'>[];
  /** 光环：7 张带品质色的网格（下标 = 第几档颜色；配白色的 beam 材质，见 beam-tint.ts）。 */
  private readonly glowMeshes: AssetHandle<'mesh'>[];
  readonly meshEntityCount = BAG_POOL * (2 + BAG_GEMS);
  /** 这一帧占着位置的遗物数（还没长出来的也算）、画着的宝石数（给测试和状态摘要用）。 */
  shown = 0;
  gemsShown = 0;

  constructor(
    private readonly world: World,
    private readonly assets: AssetRegistry,
    private readonly materials: RoyaleMaterials,
    private readonly field: HeightField,
  ) {
    const [body, gem, rainbowGem] = [bagKit(), gemKit(), rainbowGemKit()].map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap()) as [AssetHandle<'mesh'>, AssetHandle<'mesh'>, AssetHandle<'mesh'>];
    this.meshes = [body, gem, rainbowGem];
    this.glowMeshes = beamTintKits(bagGlowKit).map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
    const spawn = (mesh: AssetHandle<'mesh'>, material: AssetHandle<'material'>, cast: boolean) =>
      world
        .spawn(
          { component: Transform, data: { pos: [0, -500, 0] } },
          { component: MeshFilter, data: { assetHandle: mesh } },
          { component: MeshRenderer, data: { materials: [material] } },
          { component: Visibility, data: { state: VisibilityStateValue.hidden } },
          { component: ShadowParticipation, data: { cast, receive: cast } },
        )
        .unwrap();
    for (let i = 0; i < BAG_POOL; i += 1) {
      this.slots.push({
        body: spawn(body, materials.actor, true),
        glow: spawn(this.glowMeshes[0]!, materials.beam, false),
        gems: Array.from({ length: BAG_GEMS }, () => spawn(gem, materials.lootGem[0]!, false)),
        bagId: -1, glowRarity: -1, gemRarity: Array.from({ length: BAG_GEMS }, () => -1), puffed: false, born: Number.NaN, peeked: false, landed: true, out: false, x: 0, y: 0, z: 0,
      });
    }
  }

  /** 新的一局：全部隐藏。 */
  reset(): void {
    for (const slot of this.slots) this.release(slot);
    this.shown = 0;
    this.gemsShown = 0;
  }

  /** 池子里第 i 个位置现在画的是哪个遗物（-1 = 空着）。给测试用。 */
  bagIdAt(index: number): number {
    return this.slots[index]?.bagId ?? -1;
  }

  /** 每帧调用：新掉的遗物占一个位置，空了的让出来；光幕颜色和宝石颗数跟着包里的内容变。 */
  update(bags: readonly LootBag[], now: number, focus: LootFocus = NO_LOOT_FOCUS): void {
    const world = this.world;
    // 让位：包空了（或换了一局）。
    for (const slot of this.slots) {
      if (slot.bagId < 0) continue;
      const bag = bags[slot.bagId];
      if (bag === undefined || !bag.alive || bag.items.length === 0) this.release(slot);
    }
    // 占位：还没画的活遗物（数量很少，直接两层循环）。
    for (const bag of bags) {
      if (!bag.alive || bag.items.length === 0) continue;
      if (this.slots.some((s) => s.bagId === bag.id)) continue;
      const free = this.slots.find((s) => s.bagId < 0);
      if (free === undefined) break;
      this.claim(free, bag);
    }
    let shown = 0;
    let gems = 0;
    for (const slot of this.slots) {
      if (slot.bagId < 0) continue;
      const bag = bags[slot.bagId]!;
      shown += 1;
      const reach = focus.kind === 'bag' && focus.id === slot.bagId;
      if (Number.isNaN(slot.born)) slot.born = now;
      slot.peeked ||= reach;
      const age = now - slot.born, grow = Math.max(slot.peeked ? BAG_PEEK : 0, bagGrown(age));
      // 还没开始长：连同宝石一起藏着。
      if (grow <= 0) continue;
      if (!slot.out) {
        slot.out = true;
        world.set(slot.body, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
        world.set(slot.glow, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
      }
      const best = bestRarity(bag.items);
      // 光幕：颜色 = 现存最高品质（烬冠档在品质色之间轮换）；越好越粗越高，一直慢慢转、轻轻呼吸。
      const tint = colorRarity(best, now, slot.bagId);
      if (tint !== slot.glowRarity) {
        slot.glowRarity = tint;
        // 换色 = 换成那一档颜色的网格（材质一直是 beam）。
        world.set(slot.glow, MeshFilter, { assetHandle: this.glowMeshes[beamTint(tint)]! }).unwrap();
      }
      const radius = (0.85 + BEAM_WIDTH[best]! * 0.25) * (1 + Math.sin(now * 2.4 + slot.bagId) * 0.06) * grow;
      const spin = now * 0.5 + slot.bagId;
      world
        .set(slot.glow, Transform, {
          pos: [slot.x, slot.y + 0.05, slot.z],
          quat: [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)],
          scale: [radius, BAG_GLOW_HEIGHT * (0.8 + best * 0.16) * grow, radius],
        })
        .unwrap();
      const landing = (age - BAG_WAIT) / LAND_SECONDS;
      if (reach || slot.puffed || !slot.landed) {
        // 够得着的那个包一鼓一鼓；刚掉下来的包从小长大、落地压扁再弹回；都不是的时候摆回原来的大小（只写这一次）。
        let wide = 1;
        if (reach) wide = 1 + Math.sin(now * 7) * 0.06;
        else if (landing > 0 && landing < 1) wide = 1 + LAND_SQUASH * Math.sin(Math.PI * landing) * (1 - landing);
        slot.puffed = reach;
        slot.landed = landing >= 1;
        // 变宽多少，就按体积不变变矮多少。
        const size = BAG_SCALE * grow;
        world.set(slot.body, Transform, { pos: [slot.x, slot.y, slot.z], scale: [size * wide, size / (wide * wide), size * wide] }).unwrap();
      }
      // 宝石：前 n 颗 = 包里的 n 件，绕着袋子上方转。
      const count = Math.min(BAG_GEMS, bag.items.length);
      for (let i = 0; i < BAG_GEMS; i += 1) {
        const rarity = i < count ? clampRarity(bag.items[i]!.rarity) : -1;
        const entity = slot.gems[i]!;
        if (rarity !== slot.gemRarity[i]) {
          if ((rarity < 0) !== (slot.gemRarity[i]! < 0)) {
            world.set(entity, Visibility, { state: rarity < 0 ? VisibilityStateValue.hidden : VisibilityStateValue.inherited }).unwrap();
          }
          if (rarity >= 0) {
            // 烬冠档的宝石是“余烬红 → 金”的网格（白色材质 × 顶点色）；其他档是只有明暗的网格 × 品质色材质。
            const rainbow = rarity === RAINBOW_RARITY;
            world.set(entity, MeshFilter, { assetHandle: this.meshes[rainbow ? 2 : 1]! }).unwrap();
            world.set(entity, MeshRenderer, { materials: [rainbow ? this.materials.lootRainbow : this.materials.lootGem[rarity]!] }).unwrap();
          }
          slot.gemRarity[i] = rarity;
        }
        if (rarity < 0) continue;
        gems += 1;
        const a = now * (reach ? 2.6 : 1.1) + slot.bagId + (i / count) * Math.PI * 2;
        const size = (1 + rarity * 0.08) * grow;
        world
          .set(entity, Transform, {
            pos: [slot.x + Math.sin(a) * 0.9 * grow, slot.y + (1.8 + Math.sin(now * 2 + i) * 0.1) * grow, slot.z + Math.cos(a) * 0.9 * grow],
            quat: [0, Math.sin(a), 0, Math.cos(a)],
            scale: [size, size, size],
          })
          .unwrap();
      }
    }
    this.shown = shown;
    this.gemsShown = gems;
  }

  dispose(): void {
    for (const slot of this.slots.splice(0)) {
      this.world.despawn(slot.body).unwrap();
      this.world.despawn(slot.glow).unwrap();
      for (const gem of slot.gems) this.world.despawn(gem).unwrap();
    }
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
    for (const mesh of this.glowMeshes.splice(0)) this.assets.release(mesh).unwrap();
  }

  private claim(slot: BagSlot, bag: LootBag): void {
    const world = this.world;
    slot.bagId = bag.id;
    slot.puffed = false;
    slot.born = Number.NaN;
    slot.peeked = false;
    slot.landed = false;
    slot.out = false;
    slot.x = bag.x;
    slot.z = bag.z;
    slot.y = this.field.sample(bag.x, bag.z);
    // 每个包朝向不同一点，免得一堆包看起来像复制粘贴的。
    const yaw = bag.id * 1.7;
    world.set(slot.body, Transform, { pos: [slot.x, slot.y, slot.z], quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], scale: [BAG_SCALE, BAG_SCALE, BAG_SCALE] }).unwrap();
  }

  private release(slot: BagSlot): void {
    if (slot.bagId < 0) return;
    const world = this.world;
    slot.bagId = -1;
    slot.out = false;
    world.set(slot.body, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
    world.set(slot.glow, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
    for (let i = 0; i < BAG_GEMS; i += 1) {
      if (slot.gemRarity[i]! < 0) continue;
      slot.gemRarity[i] = -1;
      world.set(slot.gems[i]!, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
    }
  }
}

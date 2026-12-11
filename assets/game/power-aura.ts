/**
 * 战力光环：每个玩家脚下一圈光，战力越高越大越亮，让人一眼看出“我变强了 / 那个人很强”。
 *  - 档位只看战力（0 = 没有光环，1 = 脚下淡淡一圈，2 = 明亮的光环，3 = 双环 + 往上升的光幕）；
 *    档位线按“光着身子的战力”到“全身紫装的战力”之间的比例划，数值全部从 sim 的装备表算出来，不写死；
 *  - 颜色看身上装备的平均品质（白 / 绿 / 蓝 / 紫）；
 *  - 每个玩家只用 1 个实体：换档 = 换网格，换色 = 换材质（共用掉落光柱那 4 个品质色材质），不加灯。
 * 这里只读模拟，绝不改它。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { computePower, computeStats } from '../sim/gear.ts';
import type { Fighter, MatchState } from '../sim/types.ts';
import type { RoyaleMaterials } from './materials.ts';
import { MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';

export type AuraTier = 0 | 1 | 2 | 3;

/** 各档的起点：战力在“裸装 → 全紫”之间走了多少比例。 */
export const AURA_THRESHOLDS = [0.06, 0.3, 0.6] as const;

/** 裸装和全紫的战力（从装备表算，装备数值改了这里自动跟着变）。 */
export function powerRange(): { base: number; max: number } {
  return { base: computePower(computeStats([-1, -1, -1, -1])), max: computePower(computeStats([3, 3, 3, 3])) };
}

/** 战力 → 光环档位。 */
export function auraTier(power: number, range = powerRange()): AuraTier {
  const span = Math.max(1, range.max - range.base);
  const t = (power - range.base) / span;
  if (t >= AURA_THRESHOLDS[2]) return 3;
  if (t >= AURA_THRESHOLDS[1]) return 2;
  if (t >= AURA_THRESHOLDS[0]) return 1;
  return 0;
}

/** 身上装备的平均品质（四舍五入到 0～3）；一件都没穿返回 0。 */
export function auraRarity(gear: Fighter['gear']): number {
  let sum = 0;
  let count = 0;
  for (const rarity of gear) {
    if (rarity < 0) continue;
    sum += rarity;
    count += 1;
  }
  return count === 0 ? 0 : Math.min(3, Math.round(sum / count));
}

/** 往网格里加一圈贴地的环带：内外半径 + 内外缘的亮度和透明度。 */
function band(kit: MeshKit, r0: number, r1: number, y: number, c0: number, a0: number, c1: number, a1: number, y1 = y): void {
  const sides = 24;
  for (let i = 0; i < sides; i += 1) {
    const u0 = (i / sides) * Math.PI * 2, u1 = ((i + 1) / sides) * Math.PI * 2;
    const p = (u: number, r: number, h: number): Vec3 => [Math.sin(u) * r, h, Math.cos(u) * r];
    const base = kit.vertexCount;
    for (const [pos, c, a] of [[p(u0, r0, y), c0, a0], [p(u1, r0, y), c0, a0], [p(u1, r1, y1), c1, a1], [p(u0, r1, y1), c1, a1]] as const) {
      kit.positions.push(pos[0], pos[1], pos[2]);
      kit.normals.push(0, 1, 0);
      kit.colors.push(c, c, c, a);
    }
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/** 三档光环的网格（顶点色只有亮度和透明度，颜色交给品质材质）。 */
export function auraKits(): MeshKit[] {
  // 1 档：脚下淡淡的一片光 + 一圈细边。
  const faint = new MeshKit();
  band(faint, 0.25, 1.0, 0, 0.7, 0.0, 0.7, 0.3);
  band(faint, 1.0, 1.15, 0, 0.9, 0.45, 0.9, 0);
  // 2 档：更大更亮的光环。
  const ring = new MeshKit();
  band(ring, 0.3, 1.25, 0, 0.8, 0.05, 1.0, 0.5);
  band(ring, 1.25, 1.45, 0, 1.5, 0.9, 1.5, 0.9);
  band(ring, 1.45, 1.75, 0, 1.2, 0.5, 1.0, 0);
  // 3 档：双环 + 一圈往上升的光幕 + 8 根光刺。
  const blaze = new MeshKit();
  band(blaze, 0.3, 1.5, 0, 1.0, 0.1, 1.3, 0.6);
  band(blaze, 1.5, 1.75, 0, 2.2, 1, 2.2, 1);
  band(blaze, 1.75, 2.1, 0, 1.4, 0.55, 1.0, 0);
  band(blaze, 2.3, 2.42, 0, 1.8, 0.8, 1.8, 0.8);
  band(blaze, 1.62, 1.45, 0, 1.8, 0.55, 1.2, 0, 2.6);
  const spike: Rgb = [2.2, 2.2, 2.2];
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    blaze.prism(Math.sin(a) * 1.62, 0, Math.cos(a) * 1.62, 0.09, 0, 0.9 + (i % 2) * 0.5, 4, spike);
  }
  return [faint, ring, blaze];
}

/** 画面上某个角色这一帧的位置（由 ActorView 提供，带插值）。 */
export interface AuraAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface AuraSlot {
  readonly entity: EntityHandle;
  tier: number;
  rarity: number;
}

/** 光环比脚底高一点，免得和地面打架。 */
const AURA_LIFT = 0.14;

export class PowerAuraView {
  private readonly slots: AuraSlot[] = [];
  private readonly meshes: AssetHandle<'mesh'>[];
  private readonly range = powerRange();

  constructor(private readonly world: World, private readonly assets: AssetRegistry, private readonly materials: RoyaleMaterials) {
    this.meshes = auraKits().map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
  }

  get meshEntityCount(): number {
    return this.slots.length;
  }

  /** 某个玩家当前显示的档位（给测试和状态摘要用）。 */
  tierOf(fighterId: number): number {
    return this.slots[fighterId]?.tier ?? 0;
  }

  /** 每帧调用：按战力换档 / 换色，跟着角色走，慢慢转、轻轻呼吸。 */
  update(state: MatchState, anchors: readonly AuraAnchor[], now: number): void {
    const world = this.world;
    while (this.slots.length < state.fighters.length) {
      this.slots.push({
        entity: world
          .spawn(
            { component: Transform, data: { pos: [0, -500, 0] } },
            { component: MeshFilter, data: { assetHandle: this.meshes[0]! } },
            { component: MeshRenderer, data: { materials: [this.materials.lootBeam[0]!] } },
            { component: Visibility, data: { state: VisibilityStateValue.hidden } },
            { component: ShadowParticipation, data: { cast: false, receive: false } },
          )
          .unwrap(),
        tier: 0,
        rarity: 0,
      });
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      const f = state.fighters[i];
      const anchor = anchors[i];
      const tier = f === undefined || anchor === undefined || !f.alive ? 0 : auraTier(f.power, this.range);
      if (tier !== slot.tier) {
        if (tier > 0) world.set(slot.entity, MeshFilter, { assetHandle: this.meshes[tier - 1]! }).unwrap();
        if ((tier > 0) !== (slot.tier > 0)) {
          world.set(slot.entity, Visibility, { state: tier > 0 ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
        }
        slot.tier = tier;
      }
      if (tier === 0 || f === undefined || anchor === undefined) continue;
      const rarity = auraRarity(f.gear);
      if (rarity !== slot.rarity) {
        slot.rarity = rarity;
        world.set(slot.entity, MeshRenderer, { materials: [this.materials.lootBeam[rarity]!] }).unwrap();
      }
      const spin = now * (0.3 + tier * 0.25) + i;
      const breathe = 1 + Math.sin(now * (2 + tier) + i * 1.3) * (0.02 + tier * 0.015);
      world
        .set(slot.entity, Transform, {
          pos: [anchor.x, anchor.y + AURA_LIFT, anchor.z],
          quat: [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)],
          scale: [breathe, 1, breathe],
        })
        .unwrap();
    }
  }

  dispose(): void {
    for (const slot of this.slots.splice(0)) this.world.despawn(slot.entity).unwrap();
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }
}

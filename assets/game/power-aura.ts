/**
 * 战力光环：每个玩家脚下一圈光，战力越高越大越亮，让人一眼看出“我变强了 / 那个人很强”。
 *  - 档位只看战力（0 = 没有光环，1 = 脚下淡淡一圈，2 = 明亮的光环 + 6 颗小星，3 = 双环 + 8 颗大星 + 一圈矮矮的光幕）。
 *    第 5 轮（写实方向）：细的贴地环 + 环上几道细的符文刻痕，边缘是柔的，转得慢；比第 4 轮细一半、暗一半，不抢人物。
 *    战力已经包含装备主属性、六个战斗属性和阶位加成，所以装备和阶位都会把光环往上推；
 *    档位线按“光着身子”到“一身龙血 + 骑士高阶”（一局里比较强的水平）之间的比例划，
 *    数值全部从 sim 的装备表和阶位表算出来，不写死；
 *    有职业的人另有一套（classPowerRange）：四个职业共用，因为光环是用来一眼比谁强的，战力一样光环就得一样；没有职业的人还是原来那套；
 *  - 颜色看身上装备的平均品质（8 档；平均到烬冠档就循环变色）；
 *  - 阶位：每高一个大阶位（扈从 → 骑士 → 领主）光环再大一圈、转得更快，所以同样战力下也看得出“这个人阶位高”；
 *  - 每个玩家只用 1 个实体：换档、换色都是换网格（3 档 × 7 种品质色 = 21 张小网格，颜色烘在顶点色里，见 beam-tint.ts），
 *    材质固定是和掉落光柱共用的那 1 个白色半透明材质（beam），不加灯。
 * 这里只读模拟，绝不改它。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { CLASS_IDS, REALMS, SLOTS } from '../sim/config.ts';
import { baseItem, computePower, computeStats } from '../sim/index.ts';
import type { ClassId, Fighter, Gear, MatchState, Rarity } from '../sim/types.ts';
import { BEAM_TINTS, beamTint, beamTintKits } from './beam-tint.ts';
import { groundTilt } from './blob-shadow.ts';
import { mulQuat } from './class-mount.ts';
import type { RoyaleMaterials } from './materials.ts';
import { MeshKit, type Rgb, type Vec3 } from './mesh-kit.ts';
import { averageRarity, colorRarity } from './rarity-look.ts';
import { flatStar } from './star-shape.ts';
import type { HeightField } from './terrain-mesh.ts';

export type AuraTier = 0 | 1 | 2 | 3;

/** 各档的起点：战力在“光身 → 参考的强者”之间走了多少比例。 */
export const AURA_THRESHOLDS = [0.06, 0.3, 0.6] as const;
/** 档位线的上端参考：一身这个品质的标准件 + 这一层阶位。 */
export const AURA_REFERENCE_RARITY: Rarity = 5;
export const AURA_REFERENCE_REALM = 5;
/** 每高一个大阶位，光环放大多少。 */
export const AURA_REALM_SCALE = 0.14;

/** 四件同品质的标准件（主属性取中心值、没有词条）。 */
export function fullSet(rarity: Rarity): Gear {
  return [baseItem(SLOTS[0], rarity), baseItem(SLOTS[1], rarity), baseItem(SLOTS[2], rarity), baseItem(SLOTS[3], rarity)];
}

/** 光身和“参考的强者”的战力（从装备表、阶位表算，数值改了这里自动跟着变）。 */
export function powerRange(classId: ClassId | null = null): { base: number; max: number } {
  return {
    base: computePower(computeStats([null, null, null, null], 0, classId), classId),
    max: computePower(computeStats(fullSet(AURA_REFERENCE_RARITY), AURA_REFERENCE_REALM, classId), classId),
  };
}

/** 有职业的人共用的一套：两头各取四个职业里最高的（职业自带的加成有多有少，取最高的才不会有谁光着身子就亮光环）。 */
export function classPowerRange(): { base: number; max: number } {
  const ranges = CLASS_IDS.map((id) => powerRange(id));
  return { base: Math.max(...ranges.map((r) => r.base)), max: Math.max(...ranges.map((r) => r.max)) };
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

/** 身上装备的平均品质（四舍五入到 0～7）；一件都没穿返回 0。 */
export function auraRarity(gear: Fighter['gear']): number {
  return averageRarity(gear);
}

/** 阶位层数 → 光环的大小倍数（只看大阶位：扈从 1，骑士 1.14，领主 1.28）。 */
export function auraRealmScale(realmLevel: number): number {
  const major = REALMS[Math.min(REALMS.length - 1, Math.max(0, Math.round(realmLevel)))]?.major ?? 0;
  return 1 + AURA_REALM_SCALE * major;
}

/** 光环整体的透明度和大小倍数：写实方向下光环是“脚下一圈符文的微光”，不是一圈荧光。 */
const AURA_ALPHA = 0.42;
export const AURA_SIZE = 0.8;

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
      kit.colors.push(c, c, c, a * AURA_ALPHA);
    }
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/** 在半径 radius 的圆上均匀摆 count 颗平躺的胖五角星（中心白热、边缘是品质色；大小可以交替）。 */
function starRing(kit: MeshKit, count: number, radius: number, y: number, size: number, alternate: number, glow: number): void {
  const core: Rgb = [glow * 1.6, glow * 1.6, glow * 1.6];
  const rim: Rgb = [glow, glow, glow];
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2;
    const outer = i % 2 === 0 ? size : size * alternate;
    flatStar(kit, Math.sin(a) * radius, y, Math.cos(a) * radius, { points: 2, outer, inner: outer * 0.3, core, rim, coreAlpha: 1, rimAlpha: 0.9, spin: a });
  }
}

/** 三档光环的网格（这里的顶点色只有亮度和透明度；品质色由 PowerAuraView 用 beamTintKits 再烘进去）。 */
export function auraKits(): MeshKit[] {
  // 1 档：脚下一圈细细的柔边环。
  const faint = new MeshKit();
  band(faint, 0.8, 0.87, 0, 0.6, 0, 0.7, 0.4);
  band(faint, 0.87, 0.9, 0, 0.7, 0.4, 0.6, 0);
  // 2 档：一圈清楚的亮环（里面只有很淡的一层光），环上均匀 6 颗小星。
  const ring = new MeshKit();
  band(ring, 0.7, 1.05, 0, 0.6, 0, 0.7, 0.08);
  band(ring, 1.05, 1.11, 0, 0.8, 0.8, 0.8, 0.8);
  band(ring, 1.11, 1.23, 0, 0.8, 0.25, 0.7, 0);
  starRing(ring, 6, 1.08, 0.03, 0.12, 1, 0.8);
  // 3 档：双环 + 外环上 8 颗一大一小交替的星（不再有升起来的光幕：它会把人糊住）。
  const blaze = new MeshKit();
  band(blaze, 0.7, 1.11, 0, 0.7, 0, 0.8, 0.1);
  band(blaze, 1.11, 1.18, 0, 0.9, 0.9, 0.9, 0.9);
  band(blaze, 1.18, 1.27, 0, 0.9, 0.3, 0.8, 0);
  band(blaze, 1.5, 1.535, 0, 0.85, 0.6, 0.85, 0.6);
  starRing(blaze, 8, 1.518, 0.03, 0.17, 0.62, 0.9);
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
  /** 现在挂的是哪张网格（(档位 - 1) × 7 + 颜色档）：档位或颜色任何一个变了才换。 */
  mesh: number;
}

/** 光环比脚底高一点，免得和地面打架。 */
const AURA_LIFT = 0.14;

export class PowerAuraView {
  private readonly slots: AuraSlot[] = [];
  /** 下标 = (档位 - 1) × 7 + 颜色档：三档光环各 7 种品质色。 */
  private readonly meshes: AssetHandle<'mesh'>[];
  private readonly range = powerRange();
  private readonly classRange = classPowerRange();

  constructor(private readonly world: World, private readonly assets: AssetRegistry, private readonly materials: RoyaleMaterials, private readonly field?: HeightField) {
    this.meshes = [0, 1, 2].flatMap((tier) => beamTintKits(() => auraKits()[tier]!)).map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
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
            { component: MeshRenderer, data: { materials: [this.materials.beam] } },
            { component: Visibility, data: { state: VisibilityStateValue.hidden } },
            { component: ShadowParticipation, data: { cast: false, receive: false } },
          )
          .unwrap(),
        tier: 0,
        rarity: 0,
        mesh: 0,
      });
    }
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      const f = state.fighters[i];
      const anchor = anchors[i];
      const tier = f === undefined || anchor === undefined || !f.alive ? 0 : auraTier(f.power, f.classId === null ? this.range : this.classRange);
      if (tier !== slot.tier) {
        if ((tier > 0) !== (slot.tier > 0)) {
          world.set(slot.entity, Visibility, { state: tier > 0 ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
        }
        slot.tier = tier;
      }
      if (tier === 0 || f === undefined || anchor === undefined) continue;
      const rarity = colorRarity(auraRarity(f.gear), now, i);
      slot.rarity = rarity;
      // 换档 / 换色：换成“这一档、这种颜色”的那张网格（材质一直是 beam）。
      const mesh = (tier - 1) * BEAM_TINTS + beamTint(rarity);
      if (mesh !== slot.mesh) {
        slot.mesh = mesh;
        world.set(slot.entity, MeshFilter, { assetHandle: this.meshes[mesh]! }).unwrap();
      }
      const realm = auraRealmScale(f.realmLevel);
      // 转得慢（快转的光环会闪眼）：1 档约 20 秒一圈，3 档约 11 秒一圈，阶位高的略快。
      const spin = now * (0.2 + tier * 0.12) * realm * realm + i;
      const breathe = realm * (1 + Math.sin(now * (2 + tier) + i * 1.3) * (0.02 + tier * 0.015));
      const turn: [number, number, number, number] = [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)];
      world
        .set(slot.entity, Transform, {
          pos: [anchor.x, anchor.y + AURA_LIFT, anchor.z],
          // 贴着坡面躺：平放的话，坡高的那一边会埋进地里，光环缺一块。
          quat: this.field === undefined ? turn : mulQuat(groundTilt(this.field, anchor.x, anchor.z), turn),
          scale: [breathe * AURA_SIZE, 1, breathe * AURA_SIZE],
        })
        .unwrap();
    }
  }

  dispose(): void {
    for (const slot of this.slots.splice(0)) this.world.despawn(slot.entity).unwrap();
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }
}

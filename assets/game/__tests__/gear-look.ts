/**
 * 测试辅助（不是测试文件）：从画面这头核对“战士模型的一个装备节点现在是不是第 N 档的样子”。
 * 看的是节点上真挂着的东西——网格、网格里的顶点色、每个材质位的材质——不经过借还的账本，
 * 所以账本要是记错了（比如挂着一份已经归还的材质、或者换了档却没换网格），这里会对不上。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer } from '@forgeax/engine/render';
import { expect } from 'vitest';
import { CLASS_IDS } from '../../sim/config.ts';
import { WEAPON_GLOW } from '../materials.ts';
import type { ModelInstance } from '../model-instance.ts';
import { tintColor, type ModelRegistry } from '../model-registry.ts';
import { SELF_LOOK } from '../self-look.ts';
import { asVertexColor, nodeSlotColors } from './node-colors.ts';

const SLOT = 'character.hero';
/** 主角身上的每一处都再乘这么多（self-look.ts）。 */
const lit = (rgb: readonly number[]): number[] => rgb.map((v, k) => v * SELF_LOOK.gain[k]!);

export interface GearLookContext {
  readonly world: World;
  readonly assets: AssetRegistry;
  readonly registry: ModelRegistry;
}

/** 一个装备节点用的两个材质：职业自己的那几件（weapon_gale……）用职业自己的，其余用公共的。 */
function gearMaterials(name: string): [metal: string, trim: string] {
  const own = CLASS_IDS.find((id) => name.endsWith(`_${id}`)), tail = own === undefined ? '' : `_${own}`;
  return [`gear_metal${tail}`, `gear_trim${tail}`];
}

/**
 * 核对装备节点 name 现在是“第 tier 档”的样子：
 *  - 网格是这个节点第 tier 档的那份带色副本（不是模型自带的那张）；
 *  - 金属位：材质是模型自带的 gear_metal，颜色在顶点色里，逐位等于“钢灰掺第 tier 档品质色”；不为它建染色材质；
 *  - 镶边位，第 0 档（不发光）：同样是自带的 gear_trim + 顶点色（纯品质色），不建材质；
 *    第 1 档以上（要发光）：顶点色是白，材质是账本上此刻还在的那一档镶边染色——底色是品质色、自发光是“品质色 × 这一档的强度”。
 * 主角（0 号）挂的是提亮的那一份：每个顶点色都再乘 SELF_LOOK.gain，其余一样。
 */
export function expectGearLook({ world, assets, registry }: GearLookContext, model: ModelInstance, name: string, tier: number): void {
  const entity = model.nodes.get(name)!, [metalName, trimName] = gearMaterials(name);
  const colors = nodeSlotColors(world, assets, entity);
  expect(colors.map((c) => c.slot)).toEqual([metalName, trimName]);
  const mesh = (world.get(entity, MeshFilter).unwrap() as { assetHandle: number }).assetHandle;
  const own = mesh === registry.peekTintedMesh(SLOT, name, `r${tier}.self`), shade = own ? lit : (rgb: readonly number[]) => rgb;
  expect(mesh).toBe(registry.peekTintedMesh(SLOT, name, own ? `r${tier}.self` : `r${tier}`));
  expect(mesh).not.toBe(model.nodeMesh(name)!.mesh);
  const [metal, trim] = [...(world.get(entity, MeshRenderer).unwrap() as { materials: readonly number[] }).materials];
  expect(metal).toBe(registry.baseMaterial(SLOT, metalName));
  expect(colors[0]!.color).toEqual(asVertexColor(shade(tintColor('rarity-metal', tier))));
  expect(registry.peekTint(SLOT, metalName, 'rarity-metal', tier)).toBeNull();
  const lent = registry.peekTint(SLOT, trimName, 'rarity-trim', tier);
  if (WEAPON_GLOW[tier]! > 0) {
    expect(lent).not.toBeNull();
    expect(trim).toBe(lent);
    expect(colors[1]!.color).toEqual(asVertexColor(shade([1, 1, 1])));
    const values = (assets.read(lent as never).unwrap() as { values: { baseColor: number[]; emissive?: number[]; emissiveIntensity?: number } }).values;
    expect(values.baseColor.slice(0, 3)).toEqual(tintColor('rarity-trim', tier).map((c) => expect.closeTo(c, 5)));
    expect(values.emissive).toEqual(tintColor('rarity-trim', tier).map((c) => expect.closeTo(c, 5)));
    expect(values.emissiveIntensity).toBe(WEAPON_GLOW[tier]);
  } else {
    expect(lent).toBeNull();
    expect(trim).toBe(registry.baseMaterial(SLOT, trimName));
    expect(colors[1]!.color).toEqual(asVertexColor(shade(tintColor('rarity-trim', tier))));
  }
}

/** 装备节点 name 的金属位现在染的是第几档（看顶点色；没染 / 对不上任何一档返回 -1）。 */
export function gearTierOf({ world, assets }: GearLookContext, model: ModelInstance, name: string): number {
  const color = nodeSlotColors(world, assets, model.nodes.get(name)!)[0]?.color ?? null;
  if (color === null) return -1;
  const is = (rgb: readonly number[]): boolean => asVertexColor(rgb).every((c, i) => Object.is(c, color[i]));
  return [0, 1, 2, 3, 4, 5, 6, 7].findIndex((k) => is(tintColor('rarity-metal', k)) || is(lit(tintColor('rarity-metal', k))));
}

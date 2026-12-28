/**
 * 第 3 轮新增 / 改过的画面模块：散件光柱（8 档品质）、遗物、够得着的提示圈、眩晕和搜刮的状态标记、品质外观换算。
 * 在没有渲染器的 World 里真的建出实体，改模拟状态，读实体的 Visibility / 网格 / 材质 / Transform。
 * 重点是预算：池子大小固定，掉再多东西实体数也不变；新的一局全部藏起来；拆除后不漏资产。
 */
import type { World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, PointLight, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { FIGHTER_COUNT, LOOT_HIT_FLASH_SECONDS, RAINBOW_COLORS, RAINBOW_RARITY, RARITY_COUNT, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/index.ts';
import type { Gear, MatchState } from '../../sim/types.ts';
import { BAG_GEMS, BAG_PEEK, BAG_POOL, BagView } from '../bag-view.ts';
import { GLOW_LOOK, GlowLights } from '../glow-lights.ts';
import { LootHighlight } from '../loot-highlight.ts';
import { bagGlowKit, bagKit, beamKit, iconKits, rainbowBeamKit } from '../loot-meshes.ts';
import { LOOT_POOL, lootDrawPriority, LootView } from '../loot-view.ts';
import { createMaterials } from '../materials.ts';
import { averageRarity, BEAM_HEIGHT, BEAM_WIDTH, bestRarity, clampRarity, colorRarity, gearRarity, lookLevel, RAINBOW_CYCLE } from '../rarity-look.ts';
import { lootingMarkKit, MONSTER_STUN_POOL, StatusView } from '../status-view.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { beamTintOf, expectedBeamColors, meshColors } from './beam-mesh.ts';
import { newItem, placeBag, placeLoot } from './loot-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const field = createHeightField();
  const loot = new LootView(world, assets, materials, field);
  const bags = new BagView(world, assets, materials, field);
  const highlight = new LootHighlight(world, assets, materials, field);
  const status = new StatusView(world, assets, materials);
  cleanups.push(() => {
    status.dispose();
    highlight.dispose();
    bags.dispose();
    loot.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  const hidden = (entity: unknown) => world.get(entity as never, Visibility).unwrap().state === VisibilityStateValue.hidden;
  const materialOf = (entity: unknown) => world.get(entity as never, MeshRenderer).unwrap().materials[0]!;
  const meshOf = (entity: unknown) => world.get(entity as never, MeshFilter).unwrap().assetHandle;
  const transformOf = (entity: unknown) => world.get(entity as never, Transform).unwrap();
  /** 这个实体挂的网格是 build 这个形状的第几档品质光（0～6；-1 = 没烘颜色的原样；-9 = 都不是）。 */
  const tintOf = (entity: unknown, build: Parameters<typeof beamTintOf>[2]) => beamTintOf(assets, meshOf(entity), build);
  return { world, assets, materials, field, loot, bags, highlight, status, hidden, materialOf, meshOf, tintOf, transformOf };
}

interface LootSlotView { icon: number; beam: number; lootId: number }
const lootSlots = (view: LootView) => (view as unknown as { slots: LootSlotView[] }).slots;
interface BagSlotView { body: number; glow: number; gems: number[]; bagId: number }
const bagSlots = (view: BagView) => (view as unknown as { slots: BagSlotView[] }).slots;

describe('品质外观换算（纯函数）', () => {
  it('光柱：8 档一档比一档高，粗细不减，最高两档明显更粗', () => {
    expect(BEAM_HEIGHT.length).toBe(RARITY_COUNT);
    expect(BEAM_WIDTH.length).toBe(RARITY_COUNT);
    for (let r = 1; r < RARITY_COUNT; r += 1) {
      expect(BEAM_HEIGHT[r]!).toBeGreaterThan(BEAM_HEIGHT[r - 1]! * 1.15);
      expect(BEAM_WIDTH[r]!).toBeGreaterThanOrEqual(BEAM_WIDTH[r - 1]!);
    }
    expect(BEAM_WIDTH[6]!).toBeGreaterThan(BEAM_WIDTH[4]! * 1.5);
    expect(BEAM_HEIGHT[7]! / BEAM_HEIGHT[0]!).toBeGreaterThan(4);
  });

  it('彩色档按时间在六个品质色之间轮换；其他档不变；phase 让不同的东西错开', () => {
    for (let r = 0; r < RARITY_COUNT - 1; r += 1) expect(colorRarity(r, 12.3, 5)).toBe(r);
    const seen = new Set<number>();
    for (let t = 0; t < 3; t += 0.05) seen.add(colorRarity(RAINBOW_RARITY, t));
    expect([...seen].sort()).toEqual([...RAINBOW_CYCLE].sort());
    expect(seen.has(0)).toBe(false);
    expect(seen.has(RAINBOW_RARITY)).toBe(false);
    expect(colorRarity(RAINBOW_RARITY, 1, 0)).not.toBe(colorRarity(RAINBOW_RARITY, 1, 1));
    expect(clampRarity(-3)).toBe(0);
    expect(clampRarity(99)).toBe(RARITY_COUNT - 1);
    expect(clampRarity(Number.NaN)).toBe(0);
  });

  it('外观等级：没穿 -1，粗铁 0，烬冠 3（第 2 轮紫装的大小）；平均 / 最高品质', () => {
    expect(lookLevel(-1)).toBe(-1);
    expect(lookLevel(0)).toBe(0);
    expect(lookLevel(7)).toBe(3);
    for (let r = 1; r < RARITY_COUNT; r += 1) expect(lookLevel(r)).toBeGreaterThan(lookLevel(r - 1));
    const state = createMatch({ seed: 1 });
    const gear: Gear = [newItem(state, 'weapon', 6), null, newItem(state, 'armor', 3), null];
    expect(gearRarity(gear, 0)).toBe(6);
    expect(gearRarity(gear, 1)).toBe(-1);
    expect(averageRarity(gear)).toBe(5);
    expect(averageRarity([null, null, null, null])).toBe(0);
    expect(bestRarity([{ rarity: 2 }, { rarity: 6 }, { rarity: 4 }])).toBe(6);
    expect(bestRarity([])).toBe(0);
  });

  it('池子满了挑谁画：同品质近的优先；高品质远一点也不让位', () => {
    expect(lootDrawPriority(100, 0)).toBeLessThan(lootDrawPriority(400, 0));
    expect(lootDrawPriority(100, 3)).toBe(lootDrawPriority(100, 0));
    // 30 米外的烬冠 比 5 米外的粗铁 更优先；星陨比龙血优先。
    expect(lootDrawPriority(900, 7)).toBeLessThan(lootDrawPriority(25, 0));
    expect(lootDrawPriority(900, 6)).toBeLessThan(lootDrawPriority(900, 5));
  });

  it('网格：烬冠档的光柱是金和余烬两色相间（不是七彩）；遗物比散件图标大一圈', () => {
    const rainbow = rainbowBeamKit();
    const hues = new Set<string>();
    for (let i = 0; i < rainbow.colors.length; i += 4) hues.add(`${rainbow.colors[i]!.toFixed(2)},${rainbow.colors[i + 1]!.toFixed(2)},${rainbow.colors[i + 2]!.toFixed(2)}`);
    expect(hues.size).toBeGreaterThanOrEqual(3);
    expect(RAINBOW_COLORS).toHaveLength(7);
    const extent = (positions: readonly number[]) => {
      let r = 0;
      for (let i = 0; i < positions.length; i += 3) r = Math.max(r, Math.abs(positions[i]!), Math.abs(positions[i + 2]!));
      return r;
    };
    expect(extent(bagKit().positions)).toBeGreaterThan(Math.max(...iconKits().map((kit) => extent(kit.positions))) * 1.05);
    // 光柱的网格里带着脚下的墨垫和四角星光斑（16 个方向、四圈）。
    expect(beamKit().triangleCount).toBeLessThan(160);
    expect(rainbow.triangleCount).toBeLessThan(180);
  });
});

describe('材质预算', () => {
  it('8 档品质不让材质爆掉：一共 35 个；图标 7 个（烬冠用 lootRainbow，不另建）；品质光只有 1 个 beam（颜色在网格里）；防具 / 武器各 8 个（布衣或木棍 + 粗铁～星陨；烬冠在它们之间轮换，不另建）', () => {
    const { assets, materials, loot } = setup();
    expect(materials.count).toBeLessThanOrEqual(60);
    expect(materials.lootGem.length).toBe(RARITY_COUNT - 1);
    expect(materials.gear.length).toBe(RARITY_COUNT);
    expect(materials.weapon.length).toBe(RARITY_COUNT);
    // 52 → 42：lootBeam 8 个并成 beam 1 个（-7）、lootGem 去掉没人用的烬冠那一个（-1）、没人用的 toy 改成用到才建（-1）、零引用的 trim 删掉（-1）。
    // 42 → 35：占位战士披风的 8 个队伍色并成 1 个白材质，颜色搬进各队的网格（-7，actor-view.test 核着颜色逐位没变）。
    expect(materials.count).toBe(35);
    expect(materials.identity.length).toBe(1);
    for (const group of [materials.lootGem, materials.gear, materials.weapon]) expect(new Set(group).size).toBe(group.length);
    // beam 是单独的一个材质（参数和 glowSoft 一样，但不是同一个）。
    expect(new Set([materials.glowSoft, materials.glowAdd, materials.blobShadow, materials.beam, materials.wall]).size).toBe(5);
    // 颜色搬到了网格里：7 档光柱的网格颜色两两不同，每张都等于“原形状 × 那一档的颜色和透明度”。
    const beamMeshes = (loot as unknown as { beamMeshes: number[] }).beamMeshes;
    expect(beamMeshes).toHaveLength(RARITY_COUNT - 1);
    beamMeshes.forEach((mesh, r) => expect([...meshColors(assets, mesh)]).toEqual([...expectedBeamColors(beamKit(), r)]));
    expect(new Set(beamMeshes.map((mesh) => meshColors(assets, mesh).join(','))).size).toBe(RARITY_COUNT - 1);
  });

  it('半透明材质建的先后（= 句柄大小）不能变：glowSoft < glowAdd < blobShadow < beam < wall——叠在同一处时引擎按它决定谁先画', () => {
    // 脚下的软阴影先画、品质光环盖在上面；风暴的压暗带（glowSoft）先画、品质光（beam）其次、雾墙（wall）最后。
    // beam 顶替的是原来 8 个 lootBeam 的位置；要是有人把它挪到别处或者直接借用 glowSoft，这些先后会变。
    const { materials } = setup();
    const order = [materials.glowSoft, materials.glowAdd, materials.blobShadow, materials.beam, materials.wall] as number[];
    for (let i = 1; i < order.length; i += 1) expect(order[i]!).toBeGreaterThan(order[i - 1]!);
    // 图标的 7 个材质在 blobShadow 和 beam 之间（和原来一样）。
    for (const gem of materials.lootGem as readonly number[]) {
      expect(gem).toBeGreaterThan(materials.blobShadow as number);
      expect(gem).toBeLessThan(materials.beam as number);
    }
  });

  it('toy（半光滑的白材质）现在没人用，不预先建；有人读到它才建：总数 +1，再读是同一个，拆除时一起还', () => {
    const { materials } = setup();
    const before = materials.count;
    expect(before).toBe(35);
    const toy = materials.toy;
    expect(materials.count).toBe(before + 1);
    expect(materials.toy).toBe(toy);
    expect(materials.count).toBe(before + 1);
    // 和别的材质都不是同一个；有没有漏放由 afterEach 里的 liveAssets() 核对。
    expect([materials.actor, materials.ground, materials.scenery, materials.glow]).not.toContain(toy);
  });
});

describe('散件：8 档品质的光柱', () => {
  it('每档品质的图标用自己的材质、光柱用自己那一档颜色的网格（材质共用 beam），光柱一档比一档高；烬冠档换成金 / 余烬两色的网格并且一直在呼吸', () => {
    const { materials, loot, hidden, materialOf, meshOf, tintOf, transformOf } = setup();
    const state = createMatch({ seed: 5 });
    for (let r = 0; r < RARITY_COUNT; r += 1) placeLoot(state, r * 4, 0, 'weapon', r);
    loot.update(state.loot, 0, 0, 1);
    expect(loot.shown).toBe(RARITY_COUNT);
    const slotOf = (lootId: number) => lootSlots(loot).find((s) => s.lootId === lootId)!;
    const heights: number[] = [];
    const meshes = new Set<unknown>();
    for (let r = 0; r < RARITY_COUNT; r += 1) {
      const slot = slotOf(r);
      expect(hidden(slot.icon)).toBe(false);
      expect(hidden(slot.beam)).toBe(false);
      heights.push(transformOf(slot.beam).scale[1]!);
      meshes.add(meshOf(slot.beam));
      if (r === RAINBOW_RARITY) {
        expect(materialOf(slot.beam)).toBe(materials.glowSoft);
        // 烬冠的图标是七彩的网格，配白色的发光材质（不是在单色之间轮换）。
        expect(materialOf(slot.icon)).toBe(materials.lootRainbow);
      } else {
        // 光柱：材质是共用的 beam，颜色看网格——正好是第 r 档的品质光。
        expect(materialOf(slot.beam)).toBe(materials.beam);
        expect(tintOf(slot.beam, beamKit)).toBe(r);
        expect(materialOf(slot.icon)).toBe(materials.lootGem[r]);
      }
    }
    for (let r = 1; r < RARITY_COUNT; r += 1) expect(heights[r]!).toBeGreaterThan(heights[r - 1]!);
    // 7 档普通光柱各一张网格（颜色在网格里），烬冠光柱是另一种网格。
    expect(meshes.size).toBe(RARITY_COUNT);
    expect(meshOf(slotOf(7).beam)).not.toBe(meshOf(slotOf(6).beam));
    // 烬冠：光柱在呼吸（粗细每帧变；第 5 轮返修后不再绕竖轴转），图标一直是同一个材质；粗铁的光柱摆好就不动。
    const rainbow = slotOf(7);
    const plain = slotOf(0);
    const scaleBefore = [...transformOf(rainbow.beam).scale];
    const plainBefore = [...transformOf(plain.beam).scale];
    const gems = new Set<unknown>();
    for (let i = 1; i <= 12; i += 1) {
      loot.update(state.loot, 0, 0, 1 + i * 0.25);
      gems.add(materialOf(rainbow.icon));
    }
    expect([...transformOf(rainbow.beam).scale]).not.toEqual(scaleBefore);
    expect([...transformOf(plain.beam).scale]).toEqual(plainBefore);
    expect(gems.size).toBe(1);
    // 这个位置以后换成普通品质：网格和材质都换回来。
    state.loot[7]!.alive = false;
    for (let i = 0; i < 9; i += 1) loot.update(state.loot, 0, 0, 5 + i * 0.01);
    expect(hidden(rainbow.beam)).toBe(true);
    const next = placeLoot(state, 40, 0, 'boots', 2);
    for (let i = 0; i < 9; i += 1) loot.update(state.loot, 0, 0, 6 + i * 0.01);
    const reused = slotOf(next.id);
    expect(materialOf(reused.beam)).toBe(materials.beam);
    expect(tintOf(reused.beam, beamKit)).toBe(2);
    expect(meshOf(reused.beam)).toBe(meshOf(slotOf(2).beam));
  });

  it('池子固定：掉 300 件也只画 48 个；脚边一地粗铁时远处的烬冠光柱照样在；被处理掉的立刻让位', () => {
    const { loot, hidden } = setup();
    const state = createMatch({ seed: 5 });
    for (let i = 0; i < 300; i += 1) placeLoot(state, (i % 20) * 1.5 - 15, Math.floor(i / 20) * 1.5 - 11, 'armor', i % 2);
    const far = placeLoot(state, 60, 0, 'weapon', 7);
    loot.update(state.loot, 0, 0, 1);
    expect(loot.meshEntityCount).toBe(LOOT_POOL * 2);
    expect(loot.shown).toBe(LOOT_POOL);
    expect(lootSlots(loot).some((s) => s.lootId === far.id)).toBe(true);
    // 画着的普通散件都是离焦点最近的那一批。
    const drawn = lootSlots(loot).filter((s) => s.lootId !== far.id).map((s) => Math.hypot(state.loot[s.lootId]!.x, state.loot[s.lootId]!.z));
    const all = state.loot.filter((l) => l.id !== far.id).map((l) => Math.hypot(l.x, l.z)).sort((a, b) => a - b);
    expect(Math.max(...drawn)).toBeLessThanOrEqual(all[LOOT_POOL - 1]! + 1e-9);
    // 拿走一件：下一帧它的位置就藏起来，几帧内补上别的。
    const taken = lootSlots(loot)[0]!;
    state.loot[taken.lootId]!.alive = false;
    loot.update(state.loot, 0, 0, 1.02);
    expect(hidden(taken.icon)).toBe(true);
    expect(loot.shown).toBe(LOOT_POOL - 1);
    for (let i = 0; i < 9; i += 1) loot.update(state.loot, 0, 0, 1.1 + i * 0.02);
    expect(loot.shown).toBe(LOOT_POOL);
    // 新的一局：全部藏起来。
    loot.reset();
    expect(loot.shown).toBe(0);
    for (const s of lootSlots(loot)) {
      expect(s.lootId).toBe(-1);
      expect(hidden(s.icon)).toBe(true);
      expect(hidden(s.beam)).toBe(true);
    }
  });

  it('够得着的那一件：图标放大', () => {
    const { loot, transformOf } = setup();
    const state = createMatch({ seed: 5 });
    const a = placeLoot(state, 1, 0, 'helmet', 2);
    const b = placeLoot(state, 2, 0, 'helmet', 2);
    loot.update(state.loot, 0, 0, 1, { kind: 'loot', id: a.id });
    const size = (id: number) => transformOf(lootSlots(loot).find((s) => s.lootId === id)!.icon).scale[0]!;
    expect(size(a.id)).toBeGreaterThan(size(b.id) * 1.3);
    // 高亮的是遗物时，散件都不放大。
    loot.update(state.loot, 0, 0, 1.1, { kind: 'bag', id: a.id });
    expect(size(a.id)).toBeCloseTo(size(b.id), 6);
  });
});

describe('遗物', () => {
  it('和散件不是一种东西；宝石颗数 = 包里还剩几件，光幕颜色 = 现存最高品质；拿走会变，搜刮空就消失', () => {
    const { materials, loot, bags, hidden, materialOf, meshOf, tintOf } = setup();
    const state = createMatch({ seed: 9 });
    const owner = state.fighters[2]!;
    const bag = placeBag(state, 5, 5, owner, [['weapon', 6], ['helmet', 1], ['armor', 3]]);
    bags.update(state.bags, 1);
    // 人快趴平时才长出来，掉出来 1.25 秒落稳（2026-12-28 以前当帧就是完整大小）。
    bags.update(state.bags, 3);
    expect(bags.shown).toBe(1);
    expect(bags.gemsShown).toBe(3);
    const slot = bagSlots(bags).find((s) => s.bagId === bag.id)!;
    expect(hidden(slot.body)).toBe(false);
    expect(hidden(slot.glow)).toBe(false);
    // 袋子是受光的实体模型，不是发光小图标；网格也不是任何一种散件图标 / 光柱。
    expect(materialOf(slot.body)).toBe(materials.actor);
    const lootMeshes = new Set(lootSlots(loot).flatMap((s) => [meshOf(s.icon), meshOf(s.beam)]));
    expect(lootMeshes.has(meshOf(slot.body))).toBe(false);
    expect(lootMeshes.has(meshOf(slot.glow))).toBe(false);
    expect(materialOf(slot.glow)).toBe(materials.beam);
    expect(tintOf(slot.glow, bagGlowKit)).toBe(6);
    expect(slot.gems.map((g) => hidden(g))).toEqual([false, false, false, true]);
    expect(slot.gems.slice(0, 3).map((g) => materialOf(g))).toEqual([materials.lootGem[6], materials.lootGem[1], materials.lootGem[3]]);
    // 最好的那件被拿走：光幕降档，宝石少一颗，剩下的颜色跟着包里的顺序。
    bag.items.shift();
    bags.update(state.bags, 3.1);
    expect(bags.gemsShown).toBe(2);
    expect(materialOf(slot.glow)).toBe(materials.beam);
    expect(tintOf(slot.glow, bagGlowKit)).toBe(3);
    expect(slot.gems.map((g) => hidden(g))).toEqual([false, false, true, true]);
    expect(slot.gems.slice(0, 2).map((g) => materialOf(g))).toEqual([materials.lootGem[1], materials.lootGem[3]]);
    // 搜刮空：整个消失，位置让出来。
    bag.items.length = 0;
    bag.alive = false;
    bags.update(state.bags, 3.2);
    expect(bags.shown).toBe(0);
    expect(slot.bagId).toBe(-1);
    expect([slot.body, slot.glow, ...slot.gems].every((e) => hidden(e))).toBe(true);
  });

  it('池子够一整局用（最多 7 个遗物）；实体数固定；烬冠档的光幕循环变色；新的一局全部藏起来', () => {
    const { materials, bags, hidden, materialOf, meshOf, tintOf } = setup();
    const state = createMatch({ seed: 9 });
    expect(BAG_POOL).toBeGreaterThanOrEqual(FIGHTER_COUNT - 1);
    expect(bags.meshEntityCount).toBe(BAG_POOL * (2 + BAG_GEMS));
    for (let i = 1; i < FIGHTER_COUNT; i += 1) placeBag(state, i * 6, 0, state.fighters[i]!, [['weapon', i], ['boots', 0]]);
    bags.update(state.bags, 1);
    expect(bags.shown).toBe(FIGHTER_COUNT - 1);
    bags.update(state.bags, 3);
    expect(bags.gemsShown).toBe((FIGHTER_COUNT - 1) * 2);
    const rainbow = bagSlots(bags).find((s) => s.bagId === state.bags.length - 1)!;
    // 轮换的是网格（每档颜色一张），材质一直是 beam。
    const seen = new Set<unknown>();
    const tints = new Set<number>();
    for (let i = 0; i < 12; i += 1) {
      bags.update(state.bags, 4 + i * 0.25);
      seen.add(meshOf(rainbow.glow));
      tints.add(tintOf(rainbow.glow, bagGlowKit));
      expect(materialOf(rainbow.glow)).toBe(materials.beam);
    }
    expect(seen.size).toBe(RAINBOW_CYCLE.length);
    expect([...tints].sort()).toEqual([...RAINBOW_CYCLE].sort());
    bags.reset();
    expect(bags.shown).toBe(0);
    for (const s of bagSlots(bags)) expect([s.body, s.glow, ...s.gems].every((e) => hidden(e))).toBe(true);
    // 重置后同一批遗物还能再画出来（下一局的遗物 id 从 0 重新开始）。
    bags.update(state.bags, 9);
    expect(bags.shown).toBe(FIGHTER_COUNT - 1);
  });

  it('够得着的那个遗物轻轻鼓动，不再够得着时摆回原来的大小', () => {
    const { bags, transformOf } = setup();
    const state = createMatch({ seed: 9 });
    const bag = placeBag(state, 3, 3, state.fighters[1]!, [['weapon', 2]]);
    bags.update(state.bags, 1);
    // 长满、落稳以后的大小才是原来的大小。
    bags.update(state.bags, 3);
    const slot = bagSlots(bags).find((s) => s.bagId === bag.id)!;
    const rest = transformOf(slot.body).scale[0]!;
    const sizes = new Set<number>();
    for (let i = 0; i < 10; i += 1) {
      bags.update(state.bags, 3 + i * 0.07, { kind: 'bag', id: bag.id });
      sizes.add(Math.round(transformOf(slot.body).scale[0]! * 1000));
    }
    expect(sizes.size).toBeGreaterThan(3);
    bags.update(state.bags, 4);
    expect(transformOf(slot.body).scale[0]!).toBeCloseTo(rest, 6);
  });

  it('人刚倒下时不盖住他：先藏着，快趴平了（0.9 秒）才从小长到大，每帧只大一点；够得着的当场先露出一个小的，走开了也不缩回去', () => {
    for (const close of [false, true]) {
      const { bags, hidden, transformOf } = setup(), state = createMatch({ seed: 9 }), bag = placeBag(state, 3, 3, state.fighters[1]!, [['weapon', 6], ['boots', 2]]);
      const focus = { kind: 'bag', id: bag.id } as const, slot = (): BagSlotView => bagSlots(bags).find((s) => s.bagId === bag.id)!;
      /** 星陨（6）的光环和宝石长满时多大。 */
      const GLOW_FULL = 0.85 + BEAM_WIDTH[6]! * 0.25, GEM_FULL = 1 + 6 * 0.08;
      /** 离掉出来 age 秒：袋子、光环、宝石各多大（藏着算 0），取完整大小的几成。 */
      const full = 1.25, size = (age: number, reach: boolean): number => {
        bags.update(state.bags, 10 + age, reach ? focus : undefined);
        expect(bags.shown).toBe(1);
        const s = slot(), parts = [s.body, s.glow, s.gems[0]!];
        expect(new Set(parts.map((e) => hidden(e))).size).toBe(1);
        if (hidden(s.body)) return 0;
        // 袋子落地时会压扁，体积不变，所以按体积算大小；光环自己会轻轻呼吸（上下 6%）。
        const [body, glow, gem] = parts.map((e) => transformOf(e).scale) as readonly ArrayLike<number>[], grown = Math.cbrt(body![0]! * body![1]! * body![2]!) / full;
        expect(Math.abs(glow![0]! / GLOW_FULL / grown - 1), `第 ${age.toFixed(2)} 秒，光环和袋子一样长到几成`).toBeLessThan(0.07);
        expect(gem![0]! / GEM_FULL / grown, `第 ${age.toFixed(2)} 秒，宝石和袋子一样长到几成`).toBeCloseTo(1, 6);
        return grown;
      };
      let last = size(0, close);
      expect(last).toBeCloseTo(close ? BAG_PEEK : 0, 1);
      for (let k = 1; k <= 90; k += 1) {
        const age = k / 60, at = size(age, close && age < 0.2);
        // 秒数写死，不拿 BAG_WAIT 当标准：人在 0.3～0.8 秒跪着、1 秒才趴平，这段时间里袋子不许盖住他。
        if (age <= 0.8) expect(at, `第 ${age.toFixed(2)} 秒`).toBeLessThan(0.5);
        if (age <= 0.8) expect(at > 0, `第 ${age.toFixed(2)} 秒`).toBe(close);
        if (age >= 1.3) expect(at, `第 ${age.toFixed(2)} 秒`).toBeCloseTo(1, 6);
        expect(Math.abs(at - last), `第 ${age.toFixed(2)} 秒`).toBeLessThan(0.2);
        last = at;
      }
    }
  });

  it('遗物的金色灯跟着袋子一起亮：袋子没长出来时不照着倒地的人，按袋子现在的体积亮（还埋在人身子里时几乎不亮）；换一局重新算', () => {
    const { world, field, bags, hidden, transformOf } = setup(), lights = new GlowLights(world as World, field), state = createMatch({ seed: 9 });
    const slots = (lights as unknown as { lootSlots: Parameters<World['get']>[0][] }).lootSlots, brightest = (): number => Math.max(...slots.map((e) => world.get(e, PointLight).unwrap().intensity));
    // 第二轮是同一个编号的遗物，出现在新的一局里。
    for (const start of [10, 40]) {
      state.bags.length = 0;
      bags.reset();
      lights.reset();
      const bag = placeBag(state, 3, 3, state.fighters[1]!, [['weapon', 6]]), slot = (): BagSlotView => bagSlots(bags).find((s) => s.bagId === bag.id)!;
      for (let k = 0; k <= 90; k += 1) {
        const age = k / 60, now = start + age;
        bags.update(state.bags, now);
        // 镜头先离得远，灯不归它；掉出来多久照样从掉出来那一刻算。
        lights.update([], state.bags, k < 20 ? 500 : 0, 0, 0, now);
        const scale = hidden(slot().body) ? [0, 0, 0] : [...transformOf(slot().body).scale], grown = Math.cbrt(scale[0]! * scale[1]! * scale[2]!) / 1.25;
        expect(brightest(), `第 ${age.toFixed(2)} 秒`).toBeCloseTo(GLOW_LOOK.bagIntensity * grown ** 3, 3);
        if (age <= 0.8) expect(brightest()).toBe(0);
        if (age >= 1.3) expect(brightest()).toBeCloseTo(GLOW_LOOK.bagIntensity, 6);
      }
    }
    lights.dispose();
  });

  it('掉出来一会儿以后才走到跟前：没长出来的当场露出来', () => {
    const { bags, hidden } = setup(), state = createMatch({ seed: 9 }), bag = placeBag(state, 3, 3, state.fighters[1]!, [['weapon', 6]]);
    bags.update(state.bags, 1);
    const slot = bagSlots(bags).find((s) => s.bagId === bag.id)!;
    expect(hidden(slot.body)).toBe(true);
    bags.update(state.bags, 1.1, { kind: 'bag', id: bag.id });
    expect([slot.body, slot.glow, slot.gems[0]].map((e) => hidden(e))).toEqual([false, false, false]);
  });
});

describe('够得着的提示圈', () => {
  it('有目标时显示在它脚下（遗物的圈更大），没有就藏起来', () => {
    const { highlight, field, hidden, transformOf } = setup();
    const entity = (highlight as unknown as { entity: number }).entity;
    expect(hidden(entity)).toBe(true);
    expect(highlight.shown).toBe(false);
    highlight.update({ x: 12, z: -7, bag: false }, 0);
    expect(highlight.shown).toBe(true);
    const t = transformOf(entity);
    expect(t.pos[0]).toBeCloseTo(12, 6);
    expect(t.pos[2]).toBeCloseTo(-7, 6);
    expect(t.pos[1]!).toBeGreaterThan(field.sample(12, -7));
    const small = t.scale[0]!;
    highlight.update({ x: 12, z: -7, bag: true }, 0);
    expect(transformOf(entity).scale[0]!).toBeGreaterThan(small * 1.2);
    highlight.update(null, 1);
    expect(hidden(entity)).toBe(true);
    highlight.update({ x: 1, z: 1, bag: false }, 2);
    highlight.reset();
    expect(highlight.shown).toBe(false);
    expect(highlight.meshEntityCount).toBe(1);
  });
});

describe('状态标记：眩晕的星星、搜刮的光圈（对所有玩家都画）', () => {
  const anchorsOf = (state: MatchState) => ({
    fighters: state.fighters.map((f) => ({ x: f.x, y: 2, z: f.z, model: { height: 2.15 } })),
    monsters: state.monsters.map((m) => ({ x: m.x, y: 1, z: m.z, model: { height: 1.5 } })),
  });
  type Marks = { fighterStun: { entity: number }[]; fighterLoot: { entity: number }[]; monsterStun: { entity: number }[] };
  const marks = (view: StatusView) => view as unknown as Marks;

  it('谁被晕了谁头顶冒星星，晕完就没了；死人不画', () => {
    const { status, hidden, transformOf } = setup();
    const state = createMatch({ seed: 4 });
    const { fighters, monsters } = anchorsOf(state);
    status.update(state, fighters, monsters, 1, 0, 0, 40);
    expect(status.stunnedFighters).toBe(0);
    expect(marks(status).fighterStun.length).toBe(state.fighters.length);
    expect(marks(status).fighterStun.every((m) => hidden(m.entity))).toBe(true);
    state.fighters[3]!.stunTicks = 30;
    state.fighters[6]!.stunTicks = 5;
    status.update(state, fighters, monsters, 1.1, 0, 0, 40);
    expect(status.stunnedFighters).toBe(2);
    const star = marks(status).fighterStun[3]!.entity;
    expect(hidden(star)).toBe(false);
    expect(hidden(marks(status).fighterStun[0]!.entity)).toBe(true);
    // 在头顶上方，跟着这个人。
    const pos = transformOf(star).pos;
    expect(pos[0]).toBeCloseTo(fighters[3]!.x, 6);
    expect(pos[1]!).toBeGreaterThan(fighters[3]!.y + 2.15);
    state.fighters[3]!.stunTicks = 0;
    state.fighters[6]!.alive = false;
    status.update(state, fighters, monsters, 1.2, 0, 0, 40);
    expect(status.stunnedFighters).toBe(0);
    expect(hidden(star)).toBe(true);
  });

  it('谁开着对比窗口谁脚下有光圈；刚挨了打的换成红色，过一会儿变回来；关窗就没了', () => {
    const { materials, status, hidden, materialOf, tintOf, transformOf } = setup();
    const state = createMatch({ seed: 4 });
    state.tick = 600;
    const { fighters, monsters } = anchorsOf(state);
    const bot = state.fighters[5]!;
    bot.looting = { sourceKind: 'bag', sourceId: 0, itemUid: 9, windowOpenTick: 590, itemTick: 590, decideTick: 640, moveArmed: true, lastHitTick: -1, handled: 0 };
    status.update(state, fighters, monsters, 1, 0, 0, 40);
    expect(status.lootingFighters).toBe(1);
    const ring = marks(status).fighterLoot[5]!.entity;
    expect(hidden(ring)).toBe(false);
    expect(materialOf(ring)).toBe(materials.glowSoft);
    expect(tintOf(ring, lootingMarkKit)).toBe(-1);
    // 光圈在脚下（原点 = 这个人的脚底）。
    expect(transformOf(ring).pos[0]).toBeCloseTo(fighters[5]!.x, 6);
    expect(transformOf(ring).pos[1]).toBeCloseTo(fighters[5]!.y, 6);
    expect(marks(status).fighterLoot.filter((m) => !hidden(m.entity)).length).toBe(1);
    bot.looting.lastHitTick = state.tick;
    status.update(state, fighters, monsters, 1.1, 0, 0, 40);
    // 变红：换成烘了龙血色（第 5 档）的那张网格，配 beam。
    expect(materialOf(ring)).toBe(materials.beam);
    expect(tintOf(ring, lootingMarkKit)).toBe(5);
    state.tick += Math.round(LOOT_HIT_FLASH_SECONDS * TICKS_PER_SECOND) + 2;
    status.update(state, fighters, monsters, 1.7, 0, 0, 40);
    expect(materialOf(ring)).toBe(materials.glowSoft);
    expect(tintOf(ring, lootingMarkKit)).toBe(-1);
    bot.looting = null;
    status.update(state, fighters, monsters, 1.8, 0, 0, 40);
    expect(status.lootingFighters).toBe(0);
    expect(hidden(ring)).toBe(true);
  });

  it('怪物的眩晕星用小池子：只画镜头范围内的，被晕的再多也不超过池子；比赛结束 / 新的一局全部藏起来', () => {
    const { status, hidden } = setup();
    const state = createMatch({ seed: 4 });
    const { fighters, monsters } = anchorsOf(state);
    expect(marks(status).monsterStun.length).toBe(MONSTER_STUN_POOL);
    const near = state.monsters[0]!;
    near.stunTicks = 20;
    // 范围内 1 只。
    status.update(state, fighters, monsters, 1, near.x, near.z, 30);
    expect(status.stunnedMonsters).toBe(1);
    // 镜头看别处：一只都不画。
    status.update(state, fighters, monsters, 1.1, near.x + 500, near.z, 30);
    expect(status.stunnedMonsters).toBe(0);
    expect(marks(status).monsterStun.every((m) => hidden(m.entity))).toBe(true);
    // 全图的怪都被晕：最多画池子那么多，实体数不变。
    const before = status.meshEntityCount;
    for (const m of state.monsters) m.stunTicks = 20;
    status.update(state, fighters, monsters, 1.2, 0, 0, 9999);
    expect(status.stunnedMonsters).toBe(MONSTER_STUN_POOL);
    expect(status.meshEntityCount).toBe(before);
    expect(before).toBe(state.fighters.length * 2 + MONSTER_STUN_POOL);
    // 死掉的怪不画。
    for (const m of state.monsters) m.alive = false;
    status.update(state, fighters, monsters, 1.3, 0, 0, 9999);
    expect(status.stunnedMonsters).toBe(0);
    // 没有身体的怪（身体池满了没画上，MonsterPuppet.drawn = false）不画星：星不能飘在一只看不见的怪头上。
    for (const m of state.monsters) m.alive = true;
    const bodiless = monsters.map((a, i) => ({ ...a, drawn: i === 3 }));
    status.update(state, fighters, bodiless, 1.35, 0, 0, 9999);
    expect(status.stunnedMonsters).toBe(1);
    for (const m of state.monsters) m.alive = false;
    for (const m of state.monsters) m.alive = true;
    state.fighters[1]!.stunTicks = 9;
    status.update(state, fighters, monsters, 1.4, 0, 0, 9999);
    expect(status.stunnedMonsters + status.stunnedFighters).toBe(MONSTER_STUN_POOL + 1);
    status.reset();
    const all = [...marks(status).fighterStun, ...marks(status).fighterLoot, ...marks(status).monsterStun];
    expect(all.every((m) => hidden(m.entity))).toBe(true);
    // 比赛结束后不再画状态。
    state.phase = 'finished';
    status.update(state, fighters, monsters, 2, 0, 0, 9999);
    expect(status.stunnedMonsters + status.stunnedFighters + status.lootingFighters).toBe(0);
  });
});

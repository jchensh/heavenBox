/**
 * 战士模型按职业换装（清单的 classes → model-slots.ts 的规则 → model-hero-layer.ts 摆出来）：真的引擎 World + 假的第 4 版战士（class-dress-fixture.ts），没有渲染器。
 * 守的是：每个人只露自己职业的那一套，颜色按自己的队伍和品质；换职业、换装备、死亡、重开、模型失效都不留旧的、不漏材质；
 * 用不上的节点不占带网格的实体；代码拼的背饰和模型自带的标志件不同时出现。好不好看、真机上的样子这里证明不了。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { Skin } from '@forgeax/engine/skinning';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { CLASS_IDS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import type { ClassId, Slot } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { ClassView } from '../class-view.ts';
import { IMPACT } from '../impact.ts';
import { createMaterials } from '../materials.ts';
import { HERO_DEATH_LINGER } from '../model-hero-layer.ts';
import { acquireModelRegistry, tintColor } from '../model-registry.ts';
import { classNodeNames, dressNodeFor, GEAR_SLOT_KEYS, type ModelManifest, nodeTints, resolveSlot, wardrobeOf } from '../model-slots.ts';
import { BARE_IRON } from '../model-vertex-tint.ts';
import { SELF_LOOK } from '../self-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass } from './class-fixtures.ts';
import { HERO_FILE, heroEntry, heroV3, heroWithClasses, importedWithHero } from './class-dress-fixture.ts';
import { expectGearLook } from './gear-look.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { attackEvent, newItem } from './loot-fixtures.ts';
import { asVertexColor, nodeSlotColors } from './node-colors.ts';

const SLOT = 'character.hero', DT = 1 / 60;
const GEAR: readonly Slot[] = ['weapon', 'helmet', 'armor', 'boots'];
const FULL = heroWithClasses();
/** 八个人的职业：四种各两个，1 号和 5 号同职业。 */
const TWO_EACH: readonly (ClassId | null)[] = [0, 1, 2, 3, 0, 1, 2, 3].map((i) => CLASS_IDS[i]!);
const NOBODY: readonly (ClassId | null)[] = Array.from({ length: 8 }, () => null);
/** 没有职业的人带着的节点；有职业的人带着的。 */
const PLAIN = ['armor_a', 'body', 'boots_a', 'helmet_a', 'shield', 'team', 'weapon_a'];
const kitOf = (id: ClassId): string[] => ['body', 'boots_a', 'team', ...classNodeNames(MODEL_MANIFEST.slots[SLOT].classes!, id)].sort();

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.restoreAllMocks();
});

async function stage(classes: readonly (ClassId | null)[], bytes = FULL, manifest: ModelManifest = MODEL_MANIFEST) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const lease = acquireModelRegistry(world, assets, { manifest, imported: importedWithHero(bytes, {}), source: createGlbMemorySource(assets, { [HERO_FILE]: bytes }) });
  const materials = createMaterials(assets), field = createHeightField();
  const actors = new ActorView(world, assets, materials, field), view = new ClassView(world, assets, materials, field), registry = lease.registry;
  cleanups.push(() => {
    view.dispose();
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    expect(leaked, '收摊以后没有漏放的句柄').toBe(0);
  });
  await registry.settled;
  const deal = (seed: number, each: readonly (ClassId | null)[]) => {
    const state = createMatch({ seed });
    state.tick = 600;
    state.fighters.forEach((f, i) => giveClass(f, each[i] ?? null));
    actors.beginMatch(state);
    view.beginMatch(state);
    return state;
  };
  const game = { state: deal(7, classes), now: 1 };
  const frame = (n = 1): void => {
    for (let i = 0; i < n; i += 1) {
      game.now += DT;
      actors.update(game.state, 1, DT, game.now, 0);
      view.update(game.state, actors.fighters, game.now, game.state.tick / TICKS_PER_SECOND);
      world.update(DT).unwrap();
    }
  };
  const modelOf = (id: number) => actors.heroModels.instanceOf(id)!;
  const entityOf = (id: number, node: string) => modelOf(id).nodes.get(node)!;
  const hidden = (id: number, node: string): boolean => world.get(entityOf(id, node), Visibility).unwrap().state === VisibilityStateValue.hidden;
  return {
    world, assets, liveAssets, actors, view, registry, game, frame, modelOf, entityOf, hidden,
    context: { world, assets, registry },
    restart: (each: readonly (ClassId | null)[]) => void (game.state = deal(9, each)),
    wear: (id: number, slot: Slot, rarity: number | null) => void (game.state.fighters[id]!.gear[GEAR.indexOf(slot)] = rarity === null ? null : newItem(game.state, slot, rarity)),
    /** 这个人身上画得出来的节点（带着网格、没藏着）。 */
    seen: (id: number): string[] => modelOf(id).meshNodeNames().filter((name) => !hidden(id, name)).sort(),
    colors: (id: number, node: string) => nodeSlotColors(world, assets, entityOf(id, node)),
    meshOf: (id: number, node: string) => (world.get(entityOf(id, node), MeshFilter).unwrap() as { assetHandle: number }).assetHandle,
    materialsOf: (id: number, node: string) => [...world.get(entityOf(id, node), MeshRenderer).unwrap().materials] as number[],
  };
}
type Stage = Awaited<ReturnType<typeof stage>>;

/** 每个人都只带着、只露着自己该有的：带网格的节点一个不多，露出来的 = 一直显示的 + 身上穿着的；布是自己的队伍色，装备是自己的品质色。 */
function expectDressed(s: Stage): void {
  s.game.state.fighters.forEach((f, id) => {
    const model = s.modelOf(id), own = f.classId, name = (slot: string): string => (own === null || slot === 'boots' ? `${slot}_a` : `${slot}_${own}`);
    expect(model.meshNodeNames().sort(), `${id} 号带着的`).toEqual(own === null ? PLAIN : kitOf(own));
    expect(model.issues).toEqual([]);
    const worn = GEAR.filter((slot, k) => f.gear[k] != null || (slot === 'weapon' && own !== null)).map(name);
    expect(s.seen(id), `${id} 号露着的`).toEqual([...(own === null ? ['body', 'shield', 'team'] : ['body', `sign_${own}`, 'team']), ...worn].sort());
    // 收起来的节点：没有网格、没有材质、没有蒙皮，而且是藏着的。
    for (const [node, entity] of model.nodes) {
      if (!/^(sign|weapon|helmet|armor|boots)_|^shield$/.test(node) || model.meshNodeNames().includes(node)) continue;
      expect([MeshFilter, MeshRenderer, Skin].map((c) => s.world.hasComponent(entity, c)), `${id} 号的 ${node}`).toEqual([false, false, false]);
      expect(s.hidden(id, node)).toBe(true);
    }
    // 主角提亮：没有职业的整身一样；有职业的，布少提一点，标志件上不染色的部分压一点（大块的浅色会发白）。
    const lit = own === null ? SELF_LOOK.gain : SELF_LOOK.cloth, cloth = tintColor('team', id).map((v, k) => (id === 0 ? v * lit[k]! : v));
    if (own !== null) expect(s.colors(id, `sign_${own}`)[1]!.color, `${id} 号标志件上的金属`).toEqual(asVertexColor(id === 0 ? SELF_LOOK.sign : [1, 1, 1]));
    for (const node of ['team', own === null ? 'shield' : `sign_${own}`]) expect(s.colors(id, node)[0], `${id} 号的 ${node}`).toEqual({ slot: 'team_cloth', color: asVertexColor(cloth) });
    GEAR.forEach((slot, k) => {
      const item = f.gear[k];
      if (item != null) expectGearLook(s.context, model, name(slot), item.rarity);
    });
  });
}

describe('规则（纯数据）', () => {
  const slot = resolveSlot(SLOT, MODEL_MANIFEST, importedWithHero(FULL))!, has = (name: string): boolean => slot.nodes.includes(name);

  it('清单里的四个职业就是规则层的四个；节点和材质的名字和模型接口一字不差；文件齐全时缺的只有乙丙套', () => {
    const rule = MODEL_MANIFEST.slots[SLOT].classes!;
    expect(rule.ids).toEqual(CLASS_IDS);
    expect(classNodeNames(rule, 'gale')).toEqual(['sign_gale', 'weapon_gale', 'helmet_gale', 'armor_gale']);
    expect(slot.issues.filter((line) => !/缺装备节点 \w+_[bc]$/.test(line))).toEqual([]);
    expect(slot.tints.slice(3)).toEqual(CLASS_IDS.flatMap((id) => [{ material: `gear_metal_${id}`, by: 'rarity-metal' }, { material: `gear_trim_${id}`, by: 'rarity-trim' }]));
  });

  it('选节点：职业优先；没装备时只有武器还在；靴子不变；没有职业、文件里没有，都退回甲乙丙套', () => {
    const all = (): boolean => true, pick = (id: ClassId | null, rarity: number, hasNode = has) => GEAR_SLOT_KEYS.map((key) => dressNodeFor(slot, id, key, rarity, hasNode));
    expect(pick('mist', 7)).toEqual(['weapon_mist', 'helmet_mist', 'armor_mist', 'boots_a']);
    expect(pick('mist', -1)).toEqual(['weapon_mist', null, null, null]);
    expect(pick(null, -1)).toEqual([null, null, null, null]);
    expect(pick(null, 7, all)).toEqual(['weapon_c', 'helmet_c', 'armor_c', 'boots_c']);
    expect(pick('mist', 7, (name) => name !== 'helmet_mist')).toEqual(['weapon_mist', 'helmet_c', 'armor_mist', 'boots_c']);
    expect(pick('mist', -1, (name) => name.endsWith('_a'))).toEqual([null, null, null, null]);
  });

  it('盾：没有职业的人带着；有职业的不带，清单里写了保留的职业除外', () => {
    const keep = { ...slot, classes: { ...slot.classes!, keepShield: ['cleaver'] as const } };
    expect(wardrobeOf(slot, null, has).unused.has('shield')).toBe(false);
    for (const id of CLASS_IDS) expect([wardrobeOf(slot, id, has).unused.has('shield'), wardrobeOf(keep, id, has).unused.has('shield')]).toEqual([true, id !== 'cleaver']);
  });

  it('标志件只认队伍色；同一个职业金属材质在武器上照样按品质染', () => {
    expect(nodeTints(slot, 'sign_gale').map((rule) => rule.by)).toEqual(['team']);
    expect(nodeTints(slot, 'weapon_gale')).toBe(slot.tints);
  });

  it('入库时说清楚缺什么：整套没有是一句话；交了一部分的，逐个职业、逐个节点、逐个材质地列', () => {
    const issues = (nodes: (all: readonly string[]) => readonly string[], drop = ''): string[] => {
      const entry = heroEntry(FULL), materials = Object.fromEntries(Object.entries(entry.materials).filter(([name]) => name !== drop));
      return resolveSlot(SLOT, MODEL_MANIFEST, { [HERO_FILE]: { ...entry, materials, nodes: nodes(entry.nodes) } })!.issues.filter((line) => !line.startsWith('缺装备节点'));
    };
    expect(resolveSlot(SLOT, MODEL_MANIFEST, importedWithHero(heroV3()))!.issues.at(-1)).toContain('缺职业装束');
    expect(issues((all) => all.filter((n) => !/_(gale|mist)$/.test(n) && n !== 'sign_cleaver' && n !== 'shield'), 'gear_trim_bloodpact')).toEqual([
      '缺职业节点 sign_cleaver', '缺材质 gear_trim_bloodpact（这一块不会染色）', '缺职业 gale 的装束', '缺职业 mist 的装束', '缺节点 shield（盾没有单独拆出来，有职业的人也会带着它）',
    ]);
  });
});

describe('摆出来', () => {
  it('四个职业各两个：每人只带 7 个带网格的节点，标志件和武器一直露着，盾和别的职业的都没有；不画代码拼的背饰', async () => {
    const s = await stage(TWO_EACH);
    s.frame(2);
    expectDressed(s);
    expect([s.registry.meshEntityCount, s.view.shown.backs, s.view.meshEntityCount]).toEqual([8 * 7, 0, 16]);
    // 没装备的武器是旧铁色（贴图是给品质色乘的浅钢灰，不压会比装备了还亮）：写在顶点色里，材质是自带的；主角全身提亮，武器也跟着亮。
    const iron = [BARE_IRON['rarity-metal'], BARE_IRON['rarity-trim']];
    expect(s.colors(5, 'weapon_bloodpact').map((c) => c.color)).toEqual(iron.map((rgb) => asVertexColor(rgb)));
    expect(s.materialsOf(5, 'weapon_bloodpact')).toEqual(['gear_metal_bloodpact', 'gear_trim_bloodpact'].map((name) => s.registry.baseMaterial(SLOT, name)));
    expect(s.colors(0, 'weapon_cleaver').map((c) => c.color)).toEqual(iron.map((rgb) => asVertexColor(rgb.map((v, k) => v * SELF_LOOK.gain[k]!))));
    expect([s.registry.borrowedMaterialCount, s.registry.vertexTintFallbacks, s.registry.vertexTintBlocked]).toEqual([0, 0, []]);
  });

  it('没有职业的人：和第 3 版逐项相同，只是盾成了单独的节点（照样露着、染队伍色）', async () => {
    const s = await stage(NOBODY), old = await stage(NOBODY, heroV3());
    for (const each of [s, old]) {
      each.wear(3, 'weapon', 4);
      each.frame(2);
    }
    expectDressed(s);
    expect(old.seen(3)).toEqual(s.seen(3).filter((name) => name !== 'shield'));
    expect(s.colors(3, 'shield')).toEqual([{ slot: 'team_cloth', color: asVertexColor(tintColor('team', 3)) }]);
    expect([old.registry.meshEntityCount, s.registry.meshEntityCount]).toEqual([48, 56]);
    expect(old.registry.materialCount).toBe(4 + 1);
  });

  it('穿上按品质染色、镶边借一份材质；换档、脱下时当场还，武器变回旧铁色而不是消失', async () => {
    const s = await stage(TWO_EACH);
    s.frame();
    const bare = [s.meshOf(5, 'weapon_bloodpact'), s.materialsOf(5, 'weapon_bloodpact')], assets = s.liveAssets(), meshes = s.registry.tintedMeshCount;
    for (const [weapon, helmet] of [[5, 2], [0, 6], [3, null], [null, 1], [null, null]] as const) {
      s.wear(5, 'weapon', weapon);
      s.wear(5, 'helmet', helmet);
      s.frame();
      expectDressed(s);
      const glowing = [weapon, helmet].filter((r) => (r ?? 0) > 0).length;
      // 账本和引擎两头都对得上：句柄数 = 原来的 + 借着的材质 + 新建的染色网格。
      expect([s.registry.borrowedMaterialCount, s.liveAssets()]).toEqual([glowing, assets + glowing + s.registry.tintedMeshCount - meshes]);
    }
    expect([s.meshOf(5, 'weapon_bloodpact'), s.materialsOf(5, 'weapon_bloodpact')]).toEqual(bare);
  });

  it('同职业的两个人各用各的队伍色和品质；标志件上的金属不跟着品质变色', async () => {
    const s = await stage(TWO_EACH);
    for (const slot of GEAR) {
      s.wear(1, slot, 2);
      s.wear(5, slot, 5);
    }
    s.frame();
    expectDressed(s);
    for (const id of [1, 5]) {
      const [cloth, metal] = s.colors(id, 'sign_bloodpact');
      expect(cloth).toEqual({ slot: 'team_cloth', color: asVertexColor(tintColor('team', id)) });
      expect(metal).toEqual({ slot: 'gear_metal_bloodpact', color: [1, 1, 1, 1] });
      expect(s.materialsOf(id, 'sign_bloodpact')).toEqual(['team_cloth', 'gear_metal_bloodpact'].map((name) => s.registry.baseMaterial(SLOT, name)));
    }
    // 两个人穿成同一档，用的就是同一份网格和同一份发光镶边（自己职业的材质，不是公共那份）。
    s.wear(1, 'weapon', 5);
    s.frame();
    expect([s.meshOf(1, 'weapon_bloodpact'), s.materialsOf(1, 'weapon_bloodpact')]).toEqual([s.meshOf(5, 'weapon_bloodpact'), s.materialsOf(5, 'weapon_bloodpact')]);
    expect(s.materialsOf(1, 'weapon_bloodpact')[1]).toBe(s.registry.peekTint(SLOT, 'gear_trim_bloodpact', 'rarity-trim', 5));
  });

  it('中途换职业：当帧换成新的一套，身上的装备照旧按品质染；换回来时蒙皮原样接上；去掉职业就回到甲套和盾', async () => {
    const s = await stage(TWO_EACH), f = s.game.state.fighters[3]!;
    for (const slot of GEAR) s.wear(3, slot, 6);
    s.frame();
    const skin = () => s.world.get(s.entityOf(3, 'weapon_mist'), Skin).unwrap(), copy = () => [skin().skeleton, [...skin().joints], skin().affinePoint], before = copy();
    const model = s.modelOf(3), trims = s.registry.borrowedMaterialCount;
    for (const id of ['gale', null, 'mist'] as const) {
      giveClass(f, id);
      s.frame();
      expectDressed(s);
      expect(s.registry.borrowedMaterialCount).toBe(id === null ? 1 : trims);
    }
    expect(s.modelOf(3)).toBe(model);
    expect(copy()).toEqual(before);
    expect(s.registry.meshEntityCount).toBe(8 * 7);
  });

  it('模型加载好时人正倒在地上：武器也在手上', async () => {
    const s = await stage(TWO_EACH), f = s.game.state.fighters[6]!;
    f.alive = false;
    f.deathTick = s.game.state.tick;
    s.frame();
    expect(s.seen(6)).toEqual(['body', 'sign_gale', 'team', 'weapon_gale']);
  });

  it('倒地时保持死前的样子，躺够了消失并把材质还掉；重开一局换个职业，照新的来', async () => {
    const s = await stage(TWO_EACH), f = s.game.state.fighters[2]!;
    for (const slot of GEAR) s.wear(2, slot, 4);
    s.frame();
    f.alive = false;
    f.deathTick = s.game.state.tick;
    f.gear = [null, null, null, null];
    s.frame();
    expect(s.seen(2)).toEqual(kitOf('gale'));
    expectGearLook(s.context, s.modelOf(2), 'weapon_gale', 4);
    s.game.state.tick += Math.ceil((HERO_DEATH_LINGER + 3) * TICKS_PER_SECOND);
    s.frame();
    expect([s.modelOf(2).isShown, s.registry.borrowedMaterialCount]).toEqual([false, 0]);
    const next = [...TWO_EACH].reverse();
    s.restart(next);
    s.frame(2);
    expectDressed(s);
    expect(s.modelOf(2).isShown).toBe(true);
    // 同一批人原样再来一局：武器还在手上。
    s.restart(next);
    s.frame(2);
    expectDressed(s);
  });

  it('闪白：只动自己带着的节点，标志件的金属照深色材质闪；闪到一半换职业不留白、不报错；闪完原样', async () => {
    const s = await stage(TWO_EACH), { gain, pale } = IMPACT.flash;
    s.wear(1, 'weapon', 3);
    s.frame();
    const look = () => s.modelOf(1).meshNodeNames().map((name) => [name, s.meshOf(1, name), s.materialsOf(1, name)]), before = look();
    const hit = () => s.actors.onEvent(attackEvent({ targetKind: 'fighter', targetId: 1, attackerId: 2 }), s.game.now);
    hit();
    s.frame();
    expect(s.colors(1, 'sign_bloodpact').map((c) => c.color)).toEqual([asVertexColor(gain.map((v) => v * pale)), asVertexColor(gain)]);
    expect(s.colors(1, 'weapon_bloodpact').map((c) => c.color)).toEqual([0, 1].map(() => asVertexColor(gain.map((v) => v * pale))));
    s.frame(12);
    expect([s.modelOf(1).isFlashing, look()]).toEqual([false, before]);
    hit();
    s.frame();
    giveClass(s.game.state.fighters[1]!, 'cleaver');
    s.frame();
    expect(s.modelOf(1).isFlashing).toBe(true);
    s.frame(12);
    expectDressed(s);
  });
});

describe('背饰、退路和预建', () => {
  it('缺哪一件就只有那一处退回：没有标志件的职业画代码拼的背饰，没有武器的用短剑；同一个人不会两样都有', async () => {
    const s = await stage(TWO_EACH, heroWithClasses(['sign_gale', 'weapon_mist', 'shield']));
    s.wear(3, 'weapon', 2);
    s.frame(2);
    const backs = s.game.state.fighters.map((_f, id) => s.view.backOf(id) !== null), signs = s.game.state.fighters.map((_f, id) => s.seen(id).some((name) => name.startsWith('sign_')));
    expect(backs).toEqual(TWO_EACH.map((id) => id === 'gale'));
    expect(signs).toEqual(backs.map((back) => !back));
    expect([s.seen(3).filter((name) => name.startsWith('weapon')), s.seen(7).filter((name) => name.startsWith('weapon'))]).toEqual([['weapon_a'], []]);
    expectGearLook(s.context, s.modelOf(3), 'weapon_a', 2);
    // 有标志件 ↔ 没有标志件来回换：背饰跟着来去。
    giveClass(s.game.state.fighters[2]!, 'mist');
    giveClass(s.game.state.fighters[3]!, 'gale');
    s.frame();
    expect([s.view.backOf(2), s.view.backOf(3) !== null, s.view.shown.backs]).toEqual([null, true, 2]);
  });

  it('模型中途失效：退回占位木偶，背饰挂回来；恢复以后背饰收掉、装束重新配好', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await stage(TWO_EACH);
    s.wear(4, 'armor', 5);
    s.frame(2);
    const ready = s.registry.ready.bind(s.registry);
    s.registry.ready = (id) => id !== SLOT && ready(id);
    s.frame();
    expect([s.actors.heroModels.count, s.actors.retiredPuppets, s.view.shown.backs, s.registry.borrowedMaterialCount]).toEqual([0, 0, 8, 0]);
    s.registry.ready = ready;
    s.frame();
    expect([s.actors.heroModels.count, s.actors.retiredPuppets, s.view.shown.backs]).toEqual([8, 8, 0]);
    expectDressed(s);
  });

  it('清单里写了保留盾的职业：盾露着、染自己的队伍色，别的职业还是没有', async () => {
    const slots = { ...MODEL_MANIFEST.slots, [SLOT]: { ...MODEL_MANIFEST.slots[SLOT], classes: { ...MODEL_MANIFEST.slots[SLOT].classes!, keepShield: ['cleaver'] as const } } };
    const s = await stage(TWO_EACH, FULL, { ...MODEL_MANIFEST, slots });
    s.frame();
    expect(s.game.state.fighters.map((_f, id) => s.seen(id).includes('shield'))).toEqual(TWO_EACH.map((id) => id === 'cleaver'));
    expect(s.colors(4, 'shield')[0]!.color).toEqual(asVertexColor(tintColor('team', 4)));
  });

  it('预建只排场上有的职业：排完以后把每一档都穿一遍、每人挨一下打，一份网格都不用现建', async () => {
    const s = await stage(['cleaver', 'gale', 'gale', 'cleaver', 'gale', 'cleaver', 'gale', 'cleaver']);
    s.frame();
    while (s.registry.tintPrebuildPending > 0) expect(s.registry.pumpTintPrebuild()).toBeLessThanOrEqual(2);
    // 8 人的裙片和标志件 + 靴子和两个职业各三件 × 7 档 + 两个职业的旧铁武器；主角提亮的：身体、裙片、标志件、旧铁武器 + 四件 × 7 档。
    const meshes = [s.registry.tintedMeshCount, s.registry.flashMeshCount];
    expect(meshes[0]).toBe(8 + 8 + 7 * (1 + 2 * 3) + 2 + (4 + 7 * 4));
    for (const id of ['bloodpact', 'mist'] as const) expect(s.registry.peekTintedMesh(SLOT, `weapon_${id}`, 'r3')).toBeNull();
    for (let rarity = 0; rarity <= 6; rarity += 1) {
      for (let id = 0; id < 8; id += 1) for (const slot of GEAR) s.wear(id, slot, rarity);
      for (let id = 0; id < 8; id += 1) s.actors.onEvent(attackEvent({ targetKind: 'fighter', targetId: id, attackerId: (id + 1) % 8 }), s.game.now);
      s.frame(12);
      expectDressed(s);
    }
    expect([s.registry.tintedMeshCount, s.registry.flashMeshCount]).toEqual(meshes);
    // 再把一局换成另外两个职业：补排的只有它们的。
    s.restart(['bloodpact', 'mist', 'mist', 'mist', 'mist', 'mist', 'mist', 'mist']);
    s.frame();
    expect(s.registry.tintPrebuildPending).toBeGreaterThan(0);
    while (s.registry.tintPrebuildPending > 0) s.registry.pumpTintPrebuild();
    expect(s.registry.peekTintedMesh(SLOT, 'weapon_mist', 'r3')).not.toBeNull();
    expect(s.registry.vertexTintFallbacks).toBe(0);
  });
});

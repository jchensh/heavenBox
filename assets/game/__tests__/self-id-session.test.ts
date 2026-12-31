/**
 * “自己是几号”（self-id.ts）里要动到引擎的那一半：按身份【建好就定下来】的东西，两局之间自己换了号以后会不会跟着重建。
 *  - 战士模型：放大 1.4 倍是每帧现算的，全身提亮是建实例时定的（model-hero-layer.ts 的 Hero.own）；
 *  - 背饰：提亮是建的时候定的（class-view.ts 的 Back.own）；前摇预警“是别人的才画成危险”和特效的“自己的淡一些”每帧现问；
 *  - 整机（真的根插件）：重开一局以后镜头、HUD、对局摘要都认新的自己。
 * 每一步都核对实体和材质的数没变、改回 0 号和没改过一样；收摊时核对没有漏放的句柄（重建不能漏）。不碰引擎的那一半在 self-id.test.ts。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle, type World } from '@forgeax/engine/ecs';
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { MeshFilter, renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLASS_IDS, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import { ActorView } from '../actor-view.ts';
import { setUltSheetSource } from '../class-ult-sheet.ts';
import { ClassView } from '../class-view.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { setSelfId } from '../self-id.ts';
import { SELF_LOOK } from '../self-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { HERO_FILE, heroV3, importedWithHero } from './class-dress-fixture.ts';
import { giveClass, startCast, tones } from './class-fixtures.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { quiet } from './loot-fixtures.ts';
import { asVertexColor, nodeSlotColors } from './node-colors.ts';
import { installReal, registryOf, releaseRegistries } from './real-session-tools.ts';
import { disposeHarnesses, hudStates, type Harness } from './royale-harness.ts';
import { memorySheetSource } from './ult-fixtures.ts';

const DT = 1 / 60;
const ME = 3;
const IDS = [0, 1, 2, 3, 4, 5, 6, 7];
/** 第 who 个是 1.4 / true，其余是 1 / false。 */
const only = <T>(who: number, yes: T, no: T): T[] => IDS.map((id) => (id === who ? yes : no));
const scaleOf = (world: World, entity: EntityHandle): number => Number([...world.get(entity, Transform).unwrap().scale][0]!.toFixed(5));
const meshOf = (world: World, entity: EntityHandle): number => (world.get(entity, MeshFilter).unwrap() as { assetHandle: number }).assetHandle;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

vi.setConfig({ testTimeout: 240_000 });
const cleanups: (() => void)[] = [];
afterEach(() => {
  setSelfId(0);
  for (const fn of cleanups.splice(0).reverse()) fn();
  releaseRegistries();
  setUltSheetSource(null);
  disposeHarnesses();
});

/** 一张网格所有顶点的颜色加起来（背饰的提亮是整件乘一个数，比这个和就够了）。 */
function glow(world: World, assets: AssetRegistry, entity: EntityHandle): number {
  const read = assets.read(meshOf(world, entity) as never) as { ok: boolean; value?: unknown };
  if (!read.ok) throw new Error('读不出背饰的网格');
  const color = (meshAttributeChannels(read.value as never) as { color?: Float32Array }).color!;
  let sum = 0;
  for (let i = 0; i < color.length; i += 4) sum += color[i]! + color[i + 1]! + color[i + 2]!;
  return sum;
}

/**
 * 8 个战士（4 个真人）每个职业 2 个：0 和 4 同职业、3 和 7 同职业，好拿来两两对比。用没有职业标志件的第 3 版战士，所以背饰是代码拼的那一件。
 * withModel = false：模型加载不出来，画占位木偶（背饰挂在木偶的根上）。
 */
async function stage(withModel = true) {
  setUltSheetSource(memorySheetSource);
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const bytes = heroV3();
  const lease = acquireModelRegistry(world, assets, { imported: importedWithHero(bytes), source: createGlbMemorySource(assets, withModel ? { [HERO_FILE]: bytes } : {}) });
  const registry = lease.registry, materials = createMaterials(assets), field = createHeightField();
  const actors = new ActorView(world, assets, materials, field), view = new ClassView(world, assets, materials, field);
  const state = createMatch({ seed: 7, humanCount: 4 });
  state.tick = 600;
  state.fighters.forEach((f, i) => giveClass(f, CLASS_IDS[i % 4]!));
  let now = 1;
  const frame = (n = 1): void => {
    for (let i = 0; i < n; i += 1) {
      now += DT;
      actors.update(state, 1, DT, now, 0);
      view.update(state, actors.fighters, now, state.tick / TICKS_PER_SECOND);
      world.update(DT).unwrap();
    }
  };
  /** 新的一局：和根插件的 enterMatch 一样，各画面模块各调一次 beginMatch。 */
  const enterMatch = (): void => {
    actors.beginMatch(state);
    view.beginMatch(state);
  };
  enterMatch();
  await registry.settled;
  // 特效总图是异步加载的：等它好了，画布才建得出来。
  frame(2);
  await wait(10);
  frame(30);
  cleanups.push(() => {
    view.dispose();
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    expect(leaked, '收摊以后没有漏放的句柄').toBe(0);
  });
  const model = (id: number) => actors.heroModels.instanceOf(id)!;
  const solid = (id: number): number => Math.max(...tones(view.patchesOf(id)!.cast).map((t) => t.alpha));
  const back = (id: number): number => glow(world, assets, view.backOf(id)!);
  /** 同职业的两个人，背饰谁比谁亮多少倍：[0 号比 4 号, 3 号比 7 号]。 */
  const backGain = (): number[] => [back(0) / back(4), back(ME) / back(7)].map((v) => Number(v.toFixed(3)));
  /** 此刻画面上每个人的样子，和占了多少实体、材质。 */
  const look = () => ({
    scale: IDS.map((id) => scaleOf(world, model(id).root)),
    // 身体不染色：提亮过的每个材质位就是 gain 本身，没提亮的没有顶点色（或全是 1）。
    bodyLit: IDS.map((id) => nodeSlotColors(world, assets, model(id).nodes.get('body')!).every(({ color }) => color !== null && color.every((v, k) => v === asVertexColor(SELF_LOOK.gain)[k]))),
    backGain: backGain(),
    // 特效画布记的“是不是自己”。
    ultOwn: (view.ults as unknown as { slots: { body: { own: boolean } }[] }).slots.map((s) => s.body.own),
    entities: { backs: view.shown.backs, classView: view.meshEntityCount, models: registry.meshEntityCount, instances: registry.instanceCount },
    materials: { shared: materials.count, models: registry.materialCount, classView: view.materialCount },
  });
  return { world, actors, view, state, registry, frame, enterMatch, look, solid, backGain };
}

describe('两局之间换了自己：建好就定下来的东西跟着重建', () => {
  it('模型的放大和提亮、背饰的提亮、特效的“自己的淡一些”都换到 3 号身上，0 号变回普通人；实体和材质一个不多；改回 0 号和原来一样', async () => {
    const { view, state, frame, enterMatch, look, solid } = await stage();
    const gain = SELF_LOOK.gain[0];
    const first = look();
    expect(first.scale).toEqual(only(0, SELF_LOOK.scale, 1));
    expect(first.bodyLit).toEqual(only(0, true, false));
    expect(first.backGain).toEqual([gain, 1]);
    expect(first.ultOwn).toEqual(only(0, true, false));
    expect(first.entities).toEqual({ backs: 8, classView: 32, models: first.entities.models, instances: 8 });
    const [back0, back1, back3] = [view.backOf(0), view.backOf(1), view.backOf(ME)];

    // 下一局自己是 3 号。
    setSelfId(ME);
    enterMatch();
    frame(2);
    const second = look();
    expect(second.scale).toEqual(only(ME, SELF_LOOK.scale, 1));
    expect(second.bodyLit).toEqual(only(ME, true, false));
    expect(second.backGain).toEqual([1, gain]);
    expect(second.ultOwn).toEqual(only(ME, true, false));
    expect([second.entities, second.materials]).toEqual([first.entities, first.materials]);
    // 只有身份变了的两个人重建了背饰，别人的原封不动。
    expect([view.backOf(0) !== back0, view.backOf(ME) !== back3, view.backOf(1) === back1]).toEqual([true, true, true]);

    // 前摇预警：别人的画成危险（实心更浓），自己的只是一道淡边。3 号和 7 号放同一个技能，现在 3 号是自己。
    const q = CLASSES.mist.q.id;
    for (const id of [ME, 7]) startCast(state.fighters[id]!, q, 0, 1, 0.5);
    frame();
    expect(solid(ME)).toBeLessThan(solid(7));

    // 再下一局改回 0 号：和一开始逐项相同，3 号的预警也和 7 号一样是“别人的”。
    setSelfId(0);
    enterMatch();
    frame(2);
    expect(look()).toEqual(first);
    expect(solid(ME)).toBe(solid(7));
  });

  it('没有模型、画占位木偶时也一样：放大和背饰的提亮换到 3 号身上，只重建身份变了的那两件', async () => {
    const { world, actors, view, frame, enterMatch, backGain } = await stage(false);
    const gain = SELF_LOOK.gain[0];
    const facts = () => ({ scale: IDS.map((id) => scaleOf(world, actors.fighters[id]!.root)), backGain: backGain(), entities: [view.shown.backs, view.meshEntityCount, actors.meshEntityCount] });
    const first = facts();
    expect([actors.heroModels.count, first.scale, first.backGain]).toEqual([0, only(0, SELF_LOOK.scale, 1), [gain, 1]]);
    const [back0, back1, back3] = [view.backOf(0), view.backOf(1), view.backOf(ME)];

    setSelfId(ME);
    enterMatch();
    frame(2);
    expect(facts()).toEqual({ scale: only(ME, SELF_LOOK.scale, 1), backGain: [1, gain], entities: first.entities });
    expect([view.backOf(0) !== back0, view.backOf(ME) !== back3, view.backOf(1) === back1]).toEqual([true, true, true]);
    expect([world.get(back0!, Transform).ok, world.get(back3!, Transform).ok]).toEqual([false, false]);

    setSelfId(0);
    enterMatch();
    frame(2);
    expect(facts()).toEqual(first);
  });
});

describe('整机：重开一局以后认新的自己', () => {
  /** 这个战士的模型：按队伍布上挂的是哪一份染色网格认人（提亮的那一份名字后面带 .self）。每个人正好找到一个。 */
  const hero = (h: Harness, registry: ReturnType<typeof registryOf>, id: number): { lit: boolean; scale: number } => {
    const found = ['.self', ''].flatMap((suffix) => {
      const cloth = registry.peekTintedMesh('character.hero', 'team', `t${id}${suffix}`);
      if (cloth === null) return [];
      return registry.instancesOf('character.hero').filter((m) => meshOf(h.world, m.nodes.get('team')!) === cloth).map((m) => ({ lit: suffix !== '', scale: scaleOf(h.world, m.root) }));
    });
    expect(found, `${id} 号战士的模型`).toHaveLength(1);
    return found[0]!;
  };
  const restart = async (h: Harness): Promise<void> => {
    h.driver.state.phase = 'finished';
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(1);
    // 都站着不动：谁也不去捡装备，材质数才和开局一样。
    quiet(h.driver.state);
    await h.frame(20);
  };
  const dot = (h: Harness, id: number): number[] => {
    const f = h.driver.state.fighters[id]!;
    return [Math.round(f.x * 10) / 10, Math.round(f.z * 10) / 10, f.power];
  };
  /** 小地图上“别的玩家”里有没有这个人。 */
  const onMinimap = (h: Harness, id: number): boolean => {
    const dots = hudStates(h).at(-1)!.minimap.fighters, [x, z, power] = dot(h, id);
    for (let i = 0; i + 2 < dots.length; i += 3) if (dots[i] === x && dots[i + 1] === z && dots[i + 2] === power) return true;
    return false;
  };
  const facts = (h: Harness, registry: ReturnType<typeof registryOf>) => {
    const read = h.read(), state = h.driver.state, packet = hudStates(h).at(-1)!;
    return {
      camera: read.cameraTarget,
      // 对局摘要和 HUD 里的“自己”是几号（按名字和位置认）。
      readSelf: state.fighters.findIndex((f) => f.x === read.self.x && f.z === read.self.z),
      hudSelf: state.fighters.findIndex((f) => f.name === packet.self.name),
      minimap: [packet.minimap.fighters.length / 3, onMinimap(h, 0), onMinimap(h, ME)],
      lit: IDS.filter((id) => hero(h, registry, id).lit),
      big: IDS.filter((id) => hero(h, registry, id).scale === Number(SELF_LOOK.scale.toFixed(5))),
      // 身份怎么换，战士都是 8 个模型、每个 7 个带网格的节点，开局的材质数也不变。
      heroes: registry.instancesOf('character.hero').map((m) => m.meshEntityCount),
      materials: read.materials,
    };
  };

  it('默认 0 号 → 下一局 3 号 → 再下一局 0 号：镜头、HUD、小地图、提亮和放大每次都跟上，实体和材质的数不变', async () => {
    const h = await installReal([]), registry = registryOf(h);
    quiet(h.driver.state);
    await h.frame(20);
    const first = facts(h, registry);
    expect(first).toEqual({
      camera: 0, readSelf: 0, hudSelf: 0, minimap: [7, false, true], lit: [0], big: [0],
      heroes: IDS.map(() => 7), materials: first.materials,
    });

    setSelfId(ME);
    await restart(h);
    expect(facts(h, registry)).toEqual({ ...first, camera: ME, readSelf: ME, hudSelf: ME, minimap: [7, true, false], lit: [ME], big: [ME] });

    setSelfId(0);
    await restart(h);
    expect(facts(h, registry)).toEqual(first);
  });
});

/** 挨打闪白和“顿”落到美术模型上：真的引擎 World + 真的模型文件，没有渲染器。闪起来好不好看、着色器第一次用卡不卡，这里证明不了。 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createMatch } from '../../sim/match.ts';
import type { MatchState } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { hitLag, IMPACT } from '../impact.ts';
import { createMaterials } from '../materials.ts';
import type { ModelInstance } from '../model-instance.ts';
import { BODY_WARM_FRAMES, FLASH_WARM_FRAMES } from '../model-monster-layer.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { MonsterView } from '../monster-view.ts';
import { SELF_LOOK } from '../self-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass, release } from './class-fixtures.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { attackEvent, newItem } from './loot-fixtures.ts';
import { asVertexColor, nodeSlotColors } from './node-colors.ts';

const DT = 1 / 60;
const GEAR_SLOTS = ['weapon', 'helmet', 'armor', 'boots'] as const;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/** 雾影（0 号）站在 (x, z) 朝 +Z 放出雾刃，打中正前方 5 米的人或怪：事件，和刃尖要飞多久。 */
function bladeHit(state: MatchState, x: number, z: number, targetKind: 'fighter' | 'monster', targetId: number) {
  const f = giveClass(state.fighters[0]!, 'mist');
  Object.assign(f, { x, z, yaw: 0 });
  release(state, f, 'mist-blade', 0, 1);
  const event = attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind, targetId, skill: true, x, z: z + 5 }), lag = hitLag(event, state);
  expect(lag).toBeGreaterThan(0.08);
  return { event, lag };
}

async function stage(...files: string[]) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const bytes = Object.fromEntries(files.map((file) => [file, new Uint8Array(readFileSync(`assets/models/${file}`))]));
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, bytes) });
  const materials = createMaterials(assets);
  const actors = new ActorView(world, assets, materials, createHeightField());
  const monsters = new MonsterView(world, assets, materials, createHeightField());
  cleanups.push(() => {
    monsters.dispose();
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  await lease.registry.settled;
  const state = createMatch({ seed: 7 });
  state.tick = 600;
  actors.beginMatch(state);
  monsters.beginMatch(state);
  /** 一个模型现在每个网格节点挂着什么（网格 + 材质）。 */
  const worn = (model: ModelInstance) =>
    model.meshNodeNames().map((name) => {
      const e = model.nodes.get(name)!;
      return [name, (world.get(e, MeshFilter).unwrap() as { assetHandle: number }).assetHandle, [...world.get(e, MeshRenderer).unwrap().materials]];
    });
  const colors = (model: ModelInstance, node: string) => nodeSlotColors(world, assets, model.nodes.get(node)!);
  const posOf = (e: EntityHandle) => [...world.get(e, Transform).unwrap().pos] as number[];
  return { world, assets, registry: lease.registry, actors, monsters, state, worn, colors, posOf };
}

describe('战士', () => {
  it('挨打：身体换上提亮的网格，主角比别人更亮；闪完逐个节点原样还回，不多占材质；闪开的不闪', async () => {
    const { actors, state, worn, colors, registry } = await stage('characters/hero_warrior.glb');
    for (const id of [0, 1]) GEAR_SLOTS.forEach((slot, s) => { state.fighters[id]!.gear[s] = newItem(state, slot, 3); });
    const frame = (now: number) => actors.update(state, 1, DT, now, 0);
    const hit = (id: number, now: number, over = {}) => actors.onEvent(attackEvent({ attackerKind: 'monster', attackerId: 9, targetKind: 'fighter', targetId: id, damage: 5, ...over }), now);
    frame(1);
    const models = [0, 1].map((id) => actors.heroModels.instanceOf(id)!);
    const before = models.map(worn), materials = registry.materialCount;
    hit(0, 2, { dodged: true });
    frame(2);
    expect(models.map(worn)).toEqual(before);

    hit(0, 3);
    hit(1, 3);
    frame(3);
    const gain = IMPACT.flash.gain;
    expect(colors(models[1]!, 'body')[0]!.color).toEqual(asVertexColor(gain));
    expect(colors(models[0]!, 'body')[0]!.color).toEqual(asVertexColor(gain.map((v, k) => v * SELF_LOOK.gain[k]!)));
    // 每个显示着的节点都换了网格；材质位上挂的东西一个没动。
    models.forEach((model, i) => worn(model).forEach(([name, mesh, mats], k) => {
      expect(mesh, String(name)).not.toBe(before[i]![k]![1]);
      if ((before[i]![k]![2] as unknown[]).length > 0) expect(mats).toEqual(before[i]![k]![2]);
    }));
    expect([registry.materialCount, registry.vertexTintFallbacks]).toEqual([materials, 0]);
    frame(3 + IMPACT.flash.seconds + 0.001);
    expect(models.map(worn)).toEqual(before);
    // 暴击闪得久一点。
    hit(1, 4, { crit: true });
    frame(4 + IMPACT.flash.seconds + 0.001);
    expect(models[1]!.isFlashing).toBe(true);
    frame(4 + IMPACT.flash.critSeconds + 0.001);
    expect(worn(models[1]!)).toEqual(before[1]);
  });

  it('雾刃打中的：刃尖没到之前网格还是原样，到了才换成闪白，闪完还回', async () => {
    const { actors, state, worn, colors } = await stage('characters/hero_warrior.glb'), { event, lag } = bladeHit(state, 0, 0, 'fighter', 1);
    Object.assign(state.fighters[1]!, { x: 0, z: 5 });
    actors.captureBeforeStep(state);
    const frame = (now: number) => actors.update(state, 1, DT, now, 0);
    frame(1);
    const model = actors.heroModels.instanceOf(1)!, before = worn(model);
    actors.onEvent(event, 2);
    for (const now of [2, 2 + lag - 0.01]) {
      frame(now);
      expect([model.isFlashing, worn(model)], `打中后 ${(now - 2).toFixed(3)} 秒`).toEqual([false, before]);
    }
    frame(2 + lag + 0.01);
    expect(model.isFlashing).toBe(true);
    expect(colors(model, 'body')[0]!.color).toEqual(asVertexColor(IMPACT.flash.gain));
    frame(2 + lag + IMPACT.flash.seconds + 0.01);
    expect([model.isFlashing, worn(model)]).toEqual([false, before]);
  });

  it('闪到一半换装、脱装、重开一局：露出来的就是现在该穿的，没有残留', async () => {
    const { actors, state, worn } = await stage('characters/hero_warrior.glb');
    const self = state.fighters[1]!;
    const wear = (rarity: number | null) => { self.gear[0] = rarity === null ? null : newItem(state, GEAR_SLOTS[0]!, rarity); };
    const frame = (now: number) => actors.update(state, 1, DT, now, 0);
    const hit = (now: number) => actors.onEvent(attackEvent({ attackerKind: 'monster', attackerId: 9, targetKind: 'fighter', targetId: 1, damage: 5 }), now);
    // 另一个人一直穿着这一档，借来的镶边材质就不会还掉重建，前后可以逐个句柄比。
    state.fighters[2]!.gear[0] = newItem(state, 'weapon', 5);
    wear(5);
    frame(1);
    const model = actors.heroModels.instanceOf(1)!, dressed = worn(model);
    wear(2);
    frame(1.1);
    hit(2);
    frame(2);
    wear(5);
    frame(2.03);
    expect(model.isFlashing).toBe(true);
    frame(2.2);
    expect(worn(model)).toEqual(dressed);
    hit(3);
    frame(3);
    wear(null);
    frame(3.02);
    frame(3.2);
    const bare = worn(model);
    hit(4);
    frame(4);
    actors.beginMatch(state);
    frame(4.01);
    expect([model.isFlashing, worn(model)]).toEqual([false, bare]);
  });

  it('顿：位置照走，朝向和动作停住；停完接着播', async () => {
    const { actors, state } = await stage('characters/hero_warrior.glb');
    const f = state.fighters[0]!;
    f.lastAttackTick = 599;
    f.moveSpeed = 0;
    let now = 1;
    const frame = () => {
      now += DT;
      state.tick += 1;
      actors.captureBeforeStep(state);
      f.x += 0.1;
      actors.update(state, 1, DT, now, 0);
    };
    frame();
    const p = actors.fighters[0]!, driver = actors.heroModels.instanceOf(0)!.driver!;
    actors.hold(0, now, IMPACT.hold.kill, 0);
    f.yaw += 1;
    const yaw = p.yaw, times = [...driver.times], weights = [...driver.weights];
    for (let i = 0; i < 4; i += 1) {
      frame();
      expect(p.x).toBeCloseTo(f.x, 6);
      expect(p.yaw).toBeCloseTo(yaw, 9);
      driver.times.forEach((t, k) => expect(t).toBeCloseTo(times[k]!, 9));
      driver.weights.forEach((w, k) => expect(w).toBeCloseTo(weights[k]!, 9));
    }
    for (let i = 0; i < 4; i += 1) frame();
    expect(Math.abs(p.yaw - yaw)).toBeGreaterThan(0.1);
    expect(Math.max(...driver.times.map((t, k) => t - times[k]!))).toBeGreaterThan(DT);
  });
});

describe('怪', () => {
  const FILES = ['monsters/thornling.glb', 'monsters/ember_dragon.glb'];
  it('挨打闪白、闪完还回；模型收回池子再给别的怪时不带着白', async () => {
    const { monsters, state, worn, colors } = await stage(...FILES);
    const m = state.monsters.find((o) => o.tier === 1)!;
    const frame = (now: number, away = 0) => monsters.update(state, 1, DT, now, m.x + away, m.z, 0, 8);
    frame(1);
    const model = monsters.tierModels.instanceOf(1, m.id)!, node = model.meshNodeNames()[0]!, before = worn(model);
    const hit = (now: number) => monsters.onEvent(attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: m.id, damage: 5 }), now);
    hit(2);
    frame(2);
    for (const { color } of colors(model, node)) expect(color).toEqual(asVertexColor(IMPACT.flash.gain));
    frame(2.08);
    expect(worn(model)).toEqual(before);
    hit(3);
    frame(3);
    frame(3.01, 900);
    expect([model.isShown, model.isFlashing, worn(model)]).toEqual([false, false, before]);
  });

  it('雾刃打中的怪也一样：刃尖没到之前网格还是原样，到了才闪', async () => {
    const { monsters, state, worn } = await stage(...FILES), m = state.monsters.find((o) => o.tier === 1)!, { event, lag } = bladeHit(state, m.x, m.z - 5, 'monster', m.id);
    const frame = (now: number) => monsters.update(state, 1, DT, now, m.x, m.z, 0, 8);
    frame(1);
    const model = monsters.tierModels.instanceOf(1, m.id)!, before = worn(model);
    monsters.onEvent(event, 2);
    for (const now of [2, 2 + lag - 0.01]) {
      frame(now);
      expect([model.isFlashing, worn(model)], `打中后 ${(now - 2).toFixed(3)} 秒`).toEqual([false, before]);
    }
    frame(2 + lag + 0.01);
    expect(model.isFlashing).toBe(true);
    worn(model).forEach(([name, mesh], k) => expect(mesh, String(name)).not.toBe(before[k]![1]));
    frame(2 + lag + IMPACT.flash.seconds + 0.01);
    expect([model.isFlashing, worn(model)]).toEqual([false, before]);
  });

  it('预热：到货的每种怪各拿一个模型，在脚下的地底先画一会儿平时的样子、再画一会儿提亮的样子，然后原样还给池子', async () => {
    const { monsters, registry, posOf, worn } = await stage(...FILES);
    const slots = ['monster.thornling', 'monster.ember_dragon'] as const;
    const plain: number[] = [], flash: number[] = [];
    for (let i = 0; i < BODY_WARM_FRAMES + FLASH_WARM_FRAMES + 20; i += 1) {
      monsters.warmUp(3, 10, 4);
      registry.pumpTintPrebuild();
      const models = slots.map((id) => registry.instancesOf(id)[0]!);
      if (!models.every((model) => model.isShown)) continue;
      for (const model of models) expect(posOf(model.root)).toEqual([3, 6, 4]);
      expect(models[0]!.isFlashing).toBe(models[1]!.isFlashing);
      (models[0]!.isFlashing ? flash : plain).push(i);
      // 平时的样子 = 模型自带的网格：没预热过它的话，第一次走近这种怪，整个画面会定住（制作人 2026-12-28 报的）。
      if (!models[0]!.isFlashing) for (const model of models) for (const [name, mesh] of worn(model)) expect(mesh).toBe(model.nodeMesh(String(name))!.mesh);
    }
    expect(plain[0]).toBe(0);
    expect(plain.length).toBeGreaterThanOrEqual(BODY_WARM_FRAMES - 1);
    expect(flash.length).toBeGreaterThanOrEqual(FLASH_WARM_FRAMES - 2);
    expect(plain.at(-1)!).toBeLessThan(flash[0]!);
    expect([registry.instanceCount, registry.flashMeshCount, registry.vertexTintFallbacks]).toEqual([2, 2, 0]);
    for (const id of slots) {
      const model = registry.instancesOf(id)[0]!;
      expect([model.isShown, model.isFlashing]).toEqual([false, false]);
      for (const [name, mesh] of worn(model)) expect(mesh).toBe(model.nodeMesh(String(name))!.mesh);
    }
  });
});

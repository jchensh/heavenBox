/**
 * 背饰（class-back.ts / class-mount.ts，由 class-view.ts 挂上去）：挂在战士背后的骨骼上、摆得正、跟着主角放大、跟着人一起消失；
 * 模型没有或用不了时挂在占位木偶的根上；四件的剪影在平时的镜头里差得够开。原创性和好不好看要真人看。
 * 用的是没有职业标志件的第 3 版战士（有标志件就不画背饰，那一头在 class-dress.test.ts）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { MeshRenderer, renderComponentsPlugin } from '@forgeax/engine/render';
import { ChildOf, scenePlugin, Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import { ActorView } from '../actor-view.ts';
import { boneWorldPoint } from '../bone-world.ts';
import { backKit, backSway } from '../class-back.ts';
import { ClassView } from '../class-view.ts';
import { createMaterials } from '../materials.ts';
import type { Vec3 } from '../mesh-kit.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { CAMERA_PITCH } from '../royale-camera.ts';
import { SELF_LOOK } from '../self-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass } from './class-fixtures.ts';
import { HERO_FILE, heroV3, importedWithHero } from './class-dress-fixture.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';

const DT = 1 / 60;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

/** withModel = 战士用正式模型画；false = 模型加载不出来，画占位木偶。 */
async function setup(withModel: boolean) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const bytes = heroV3();
  const lease = acquireModelRegistry(world, assets, { imported: importedWithHero(bytes), source: createGlbMemorySource(assets, withModel ? { [HERO_FILE]: bytes } : {}) });
  const materials = createMaterials(assets), field = createHeightField();
  const actors = new ActorView(world, assets, materials, field), view = new ClassView(world, assets, materials, field);
  const state = createMatch({ seed: 7 });
  state.tick = 600;
  state.fighters.forEach((f, i) => giveClass(f, CLASS_IDS[i % 4]!));
  actors.beginMatch(state);
  view.beginMatch(state);
  await lease.registry.settled;
  let now = 1;
  const frame = (n = 1): void => {
    for (let i = 0; i < n; i += 1) {
      now += DT;
      actors.update(state, 1, DT, now, 0);
      view.update(state, actors.fighters, now, state.tick / TICKS_PER_SECOND);
      world.update(DT).unwrap();
    }
  };
  cleanups.push(() => {
    view.dispose();
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    expect(leaked, '收摊以后没有漏放的句柄').toBe(0);
  });
  const parentOf = (id: number) => (world.get(view.backOf(id)!, ChildOf).unwrap() as { parent: number }).parent;
  /** 背饰坐标里的一点，现在相对这个人脚底在哪（世界方向）。 */
  const at = (id: number, p: Vec3): number[] => {
    const [x, y, z] = boneWorldPoint(world, view.backOf(id)!, p), a = actors.fighters[id]!;
    return [x - a.x, y - a.y, z - a.z];
  };
  return { world, actors, view, state, materials, frame, parentOf, at };
}

describe('挂在哪', () => {
  it('正式模型：挂在 socket_back 骨骼上，摆得正（上是上、前是前），在背后、胸口的高度；主角跟着放大 1.4 倍；材质是公共的不蒙皮材质', async () => {
    const { world, actors, view, state, materials, frame, parentOf, at } = await setup(true);
    for (const f of state.fighters) f.yaw = 0;
    frame(30);
    expect(view.shown.backs).toBe(8);
    expect(view.meshEntityCount).toBe(24);
    for (const id of [0, 1, 3]) {
      expect(parentOf(id)).toBe(actors.heroModels.instanceOf(id)!.nodes.get('socket_back'));
      const size = id === 0 ? SELF_LOOK.scale : 1, [o, up, ahead] = [at(id, [0, 0, 0]), at(id, [0, 1, 0]), at(id, [0, 0, 1])];
      expect(o[1]! / size).toBeGreaterThan(1.15);
      expect(o[1]! / size).toBeLessThan(1.5);
      const long = Math.hypot(up[0]! - o[0]!, up[1]! - o[1]!, up[2]! - o[2]!);
      expect(long).toBeCloseTo(size, 2);
      // 站立动作里身子会歪一点，不超过 35 度就算正；布做的两件自己还会垂。
      expect((up[1]! - o[1]!) / long, `${id} 上`).toBeGreaterThan(0.8);
      expect((ahead[2]! - o[2]!) / long, `${id} 前`).toBeGreaterThan(0.8);
      expect([...world.get(view.backOf(id)!, MeshRenderer).unwrap().materials]).toEqual([materials.actor]);
    }
  });

  it('跟着上半身动：攻击动作里，背饰和骨骼一起转', async () => {
    const { state, frame, at } = await setup(true);
    const f = state.fighters[4]!;
    f.yaw = 0;
    frame(30);
    const still = at(4, [0, 1, 0]);
    f.lastAttackTick = state.tick;
    let moved = 0;
    for (let i = 0; i < 20; i += 1) {
      state.tick += 1;
      frame();
      const p = at(4, [0, 1, 0]);
      moved = Math.max(moved, Math.hypot(p[0]! - still[0]!, p[1]! - still[1]!, p[2]! - still[2]!));
    }
    expect(moved).toBeGreaterThan(0.05);
  });

  it('人躺够了消失，背饰跟着藏起来（挂在身体下面，不用另外管）；换职业当帧换一件；去掉职业就拆掉', async () => {
    const { world, actors, view, state, frame, parentOf } = await setup(true);
    frame(2);
    const first = view.backOf(5)!;
    giveClass(state.fighters[5]!, 'mist');
    frame();
    expect(view.backOf(5)).not.toBe(first);
    expect(world.get(first, Transform).ok).toBe(false);
    giveClass(state.fighters[5]!, null);
    frame();
    expect([view.backOf(5), view.meshEntityCount]).toEqual([null, 23]);
    const dead = state.fighters[6]!;
    dead.alive = false;
    dead.deathTick = state.tick - 600;
    frame(2);
    expect(actors.heroModels.instanceOf(6)!.isShown).toBe(false);
    expect(parentOf(6)).toBe(actors.heroModels.instanceOf(6)!.nodes.get('socket_back'));
  });

  it('没有模型：挂在占位木偶的根上，位置在背后；身体拆掉重建也不会出错', async () => {
    const { actors, view, state, frame, parentOf, at } = await setup(false);
    for (const f of state.fighters) f.yaw = 0;
    frame(30);
    for (const id of [0, 2]) {
      expect(parentOf(id)).toBe(actors.fighters[id]!.root);
      const [, y, z] = at(id, [0, 0, 0]), size = id === 0 ? SELF_LOOK.scale : 1;
      expect(y! / size).toBeCloseTo(1.36, 2);
      expect(z! / size).toBeCloseTo(-0.16, 2);
    }
    // 下一局人少了：多出来的木偶先删，背饰已经跟着没了，再收也不报错。
    state.fighters.length = 5;
    actors.beginMatch(state);
    view.beginMatch(state);
    frame(2);
    expect([view.shown.backs, view.meshEntityCount]).toEqual([5, 15]);
  });
});

describe('身体中途换掉（美术模型失效、退回木偶）', () => {
  it('旧身体连同背饰一起被删：下一帧在新身体上重新挂一件，不报错也不留旧的', () => {
    const { world, assets, liveAssets } = assetWorld(), materials = createMaterials(assets), before = liveAssets();
    const view = new ClassView(world, assets, materials, createHeightField()), state = createMatch({ seed: 7 });
    giveClass(state.fighters[1]!, 'cleaver');
    const body = () => world.spawn({ component: Transform, data: { pos: [0, 0, 0] } }).unwrap();
    const draw = (parent: ReturnType<typeof body>): void => {
      const back = { parent, pos: [0, 1, 0] as const, quat: [0, 0, 0, 1] as const, scale: 1 };
      view.update(state, state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, yaw: 0, shown: true, back })), 1, 0);
    };
    const [old, fresh] = [body(), body()];
    draw(old);
    const first = view.backOf(1)!;
    draw(old);
    expect(view.backOf(1)).toBe(first);
    world.despawn(old).unwrap();
    draw(fresh);
    expect(view.backOf(1)).not.toBe(first);
    expect((world.get(view.backOf(1)!, ChildOf).unwrap() as { parent: number }).parent).toBe(fresh);
    view.dispose();
    expect(liveAssets()).toBe(before);
    materials.dispose();
    assets.dispose();
  });
});

describe('认得出是谁', () => {
  /** 从平时的镜头（俯角 57 度）看过去，一件背饰盖住哪些 4 厘米见方的格子。人背对镜头站着。 */
  const outline = (id: (typeof CLASS_IDS)[number]): Set<string> => {
    const kit = backKit(id), cells = new Set<string>(), p = kit.positions, step = 0.04, s = Math.sin(CAMERA_PITCH), c = Math.cos(CAMERA_PITCH);
    const flat = (i: number): [number, number] => [p[i * 3]!, p[i * 3 + 1]! * c + p[i * 3 + 2]! * s];
    for (let t = 0; t < kit.indices.length; t += 3) {
      const [a, b, d] = [flat(kit.indices[t]!), flat(kit.indices[t + 1]!), flat(kit.indices[t + 2]!)];
      const n = Math.max(1, Math.ceil(Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1])) / (step / 2)));
      for (let i = 0; i <= n; i += 1) for (let j = 0; i + j <= n; j += 1) cells.add(`${Math.round((a[0] + ((b[0] - a[0]) * i + (d[0] - a[0]) * j) / n) / step)},${Math.round((a[1] + ((b[1] - a[1]) * i + (d[1] - a[1]) * j) / n) / step)}`);
    }
    return cells;
  };

  it('四件的剪影两两重合不到四成；都不小（最长处半米以上），也不夸张（两米以内）；面数很省', () => {
    const shapes = CLASS_IDS.map(outline);
    for (let i = 0; i < 4; i += 1) {
      const cells = [...shapes[i]!].map((key) => key.split(',').map(Number) as [number, number]), span = (k: 0 | 1): number => (Math.max(...cells.map((v) => v[k])) - Math.min(...cells.map((v) => v[k]))) * 0.04;
      expect(Math.max(span(0), span(1)), CLASSES[CLASS_IDS[i]!].name).toBeGreaterThan(0.5);
      expect(Math.max(span(0), span(1))).toBeLessThan(2);
      expect(backKit(CLASS_IDS[i]!).triangleCount).toBeLessThan(600);
      for (let j = 0; j < i; j += 1) {
        const both = [...shapes[i]!].filter((key) => shapes[j]!.has(key)).length;
        // 重合的格子占两件合起来的几成（披风面积大，剑斜在它前面，光看“剑有多少落在披风里”会偏高）。
        expect(both / (shapes[i]!.size + shapes[j]!.size - both), `${CLASS_IDS[i]} / ${CLASS_IDS[j]}`).toBeLessThan(0.4);
      }
    }
  });

  it('跑起来披风和飘带往后抬，剑和兜帽不动', () => {
    for (const id of ['bloodpact', 'gale'] as const) expect(backSway(id, 7, 0)).toBeGreaterThan(backSway(id, 0, 0) + 0.4);
    for (const id of ['cleaver', 'mist'] as const) expect([backSway(id, 7, 1), backSway(id, 0, 2)]).toEqual([0, 0]);
  });
});

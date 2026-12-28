/**
 * 怪物画面（MonsterView）的测试：在没有渲染器的 World 里真的建出怪物实体，改模拟状态，读 Transform / Visibility / 材质。
 * 覆盖：身体池（实体数量只跟池子大小走，不跟怪物总数走；五档各一池；发身体 / 收回 / 池子不够时近的优先、正在打的那只一定画、没画上的标 drawn = false / 重生 / 首领一定画）、
 * 首领换代（同一套实体换网格、放大、标签抬高；死了藏好、新一代从地里拔起来；不漏实体和资产）、
 * 省写（站着不动 / 画面外不写，走近补写）、挨打闪白 + 鼓一下、死亡 0.24 秒爆开后隐藏。
 */
import { MeshFilter, MeshRenderer, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { BOSS_TIER, MONSTER_TIERS, NORMAL_MONSTER_TIER_COUNT, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import { buildMonsterModels } from '../actor-models.ts';
import { createMaterials } from '../materials.ts';
import { BODY_WARM_FRAMES, FLASH_WARM_FRAMES, WARM_DEPTH } from '../model-monster-layer.ts';
import { buildMergedMonsterModels } from '../monster-models.ts';
import {
  BOSS_LOOK_LEVELS, BOSS_SCALE_MAX, BOSS_SCALE_STEP, BOSS_SPAWN_POP_SECONDS, bossLookLevel, bossScale,
  MONSTER_BODY_POOL, MONSTER_POP_SECONDS, MONSTER_SPAWN_POP_SECONDS, MONSTER_VIEW_RANGE, MonsterView, type MonsterBody,
} from '../monster-view.ts';
import { inGroundView } from '../royale-camera.ts';
import { MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { attackEvent } from './loot-fixtures.ts';

const DT = 1 / 60;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup(seed = 7) {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const view = new MonsterView(world, assets, materials, createHeightField());
  cleanups.push(() => {
    view.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  const state = createMatch({ seed });
  state.tick = 10 * TICKS_PER_SECOND;
  view.beginMatch(state);
  type Puppet = (typeof view.monsters)[number];
  const transform = (p: Puppet) => world.get(p.body!.root, Transform).unwrap();
  const entityHidden = (body: MonsterBody) => world.get(body.root, Visibility).unwrap().state === VisibilityStateValue.hidden;
  /** 这只怪现在没在画：没有身体。 */
  const hidden = (p: Puppet) => p.body === null;
  const material = (p: Puppet) => world.get(p.body!.root, MeshRenderer).unwrap().materials[0]!;
  /** 全部身体（各档池子里的，含首领专用的）。 */
  const bodies = () => (view as unknown as { pools: { all: MonsterBody[] }[] }).pools.flatMap((pool) => pool.all);
  /**
   * 池子的不变量：一个身体最多给一只怪；有主的身体显示着，没主的全部藏着、不带闪白材质。
   * 返回正在用的身体数。
   */
  const checkPool = (): number => {
    const owned = new Set<MonsterBody>();
    for (const p of view.monsters) {
      if (p.body === null) continue;
      expect(owned.has(p.body)).toBe(false);
      owned.add(p.body);
      expect(entityHidden(p.body)).toBe(false);
    }
    for (const body of bodies()) {
      if (owned.has(body)) continue;
      expect(entityHidden(body)).toBe(true);
      expect(body.flashing).toBe(false);
      expect(world.get(body.root, MeshRenderer).unwrap().materials[0]).toBe(body.material);
      if (body.shadow !== null) expect(world.get(body.shadow, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    }
    return owned.size;
  };
  /** 把某一档的前 n 只怪排成一条线：第 i 只在 (x0 + i * step, z0)，站着不动。返回这些怪。 */
  const lineUp = (tier: number, n: number, x0: number, z0: number, step: number) => {
    const picked = state.monsters.filter((m) => m.tier === tier).slice(0, n);
    picked.forEach((m, i) => {
      m.x = x0 + i * step;
      m.z = z0;
      m.moveSpeed = 0;
    });
    view.captureBeforeStep(state);
    return picked;
  };
  return { world, view, state, materials, transform, hidden, material, bodies, checkPool, lineUp, entityHidden };
}

describe('一体式怪物模型', () => {
  it('每档怪拼成一个网格，三角形一个不少；只有首领多一个发光部件', () => {
    const parts = buildMonsterModels();
    const merged = buildMergedMonsterModels();
    expect(merged.length).toBe(parts.length);
    merged.forEach((model, i) => {
      const lit = parts[i]!.parts.filter((p) => p.material !== 'glow').reduce((sum, p) => sum + p.kit.triangleCount, 0);
      expect(model.body.triangleCount).toBe(lit);
      expect(model.height).toBe(parts[i]!.height);
      expect(model.glow !== undefined).toBe(i === merged.length - 1);
    });
  });
});

describe('怪物画面：数量和预算', () => {
  it('记录数量 = 这一局的怪物数；带网格的实体只有身体池那么多（每档一池）+ 每只首领 3 个（身体 + 光环 + 软阴影圆片）', () => {
    const { view, state, bodies, checkPool } = setup();
    expect(view.monsters.length).toBe(state.monsters.length);
    const bosses = state.monsters.filter((m) => m.tier === BOSS_TIER).length;
    expect(bosses).toBeGreaterThan(0);
    const pooled = MONSTER_BODY_POOL.reduce((sum, size, k) => sum + Math.min(size, state.monsters.filter((m) => m.tier === k + 1).length), 0);
    expect(view.meshEntityCount).toBe(pooled + bosses * 3);
    expect(bodies().length).toBe(pooled + bosses);
    expect(bodies().filter((b) => b.glow !== null && b.shadow !== null).length).toBe(bosses);
    // 池子表正好是五档普通怪，每档一格；这一局每档的怪都不比池子少，所以池子都建满了。
    expect(MONSTER_BODY_POOL).toHaveLength(NORMAL_MONSTER_TIER_COUNT);
    for (let tier = 1; tier <= NORMAL_MONSTER_TIER_COUNT; tier += 1) {
      expect(MONSTER_TIERS[tier - 1]!.count).toBeGreaterThanOrEqual(MONSTER_BODY_POOL[tier - 1]!);
      expect(view.poolSize(tier)).toBe(MONSTER_BODY_POOL[tier - 1]);
    }
    expect(view.poolSize(BOSS_TIER)).toBe(bosses);
    // 这就是这次改动的目的：实体数量远小于怪物总数，而且在全场预算里只占一小块。
    expect(view.meshEntityCount).toBeLessThan(state.monsters.length / 4);
    expect(view.meshEntityCount).toBeLessThanOrEqual(MESH_ENTITY_BUDGET / 4);
    // 开局还没更新过：一个都不显示。
    expect(checkPool()).toBe(0);
  });

  it('实体数量不随怪物总数涨：把这一局的怪物表翻一倍，实体一个不多', () => {
    const { view, state } = setup();
    const before = view.meshEntityCount;
    const doubled = createMatch({ seed: 7 });
    const normal = doubled.monsters.filter((m) => m.tier < BOSS_TIER);
    const extra = normal.map((m, i) => ({ ...m, id: doubled.monsters.length + i, x: m.x + 3, z: m.z + 3, prevX: m.x + 3, prevZ: m.z + 3 }));
    doubled.monsters = [...doubled.monsters, ...extra];
    expect(doubled.monsters.length).toBe(state.monsters.length * 2 - 1);
    view.beginMatch(doubled);
    expect(view.monsters.length).toBe(doubled.monsters.length);
    expect(view.meshEntityCount).toBe(before);
    // 画起来也不出错：镜头放在最后一只多出来的怪身上。
    const last = doubled.monsters.at(-1)!;
    view.update(doubled, 1, DT, 1, last.x, last.z);
    expect(view.bodyOf(last.id)).not.toBeNull();
  });

  it('怪物表变了（数量 / 档位）：下一局按新表补齐和裁掉（某一档的怪比池子还少时，池子只建那么多）', () => {
    const { view, state, bodies } = setup();
    const full = view.meshEntityCount;
    const next = createMatch({ seed: 99 });
    next.monsters = next.monsters.slice(0, 40);
    expect(next.monsters.every((m) => m.tier === 1)).toBe(true);
    view.beginMatch(next);
    expect(view.monsters.length).toBe(40);
    expect(view.meshEntityCount).toBe(40);
    expect(bodies().length).toBe(40);
    view.beginMatch(state);
    expect(view.monsters.length).toBe(state.monsters.length);
    expect(view.meshEntityCount).toBe(full);
  });
});

describe('怪物画面：身体池', () => {
  it('发身体：画面里的怪每只拿到一个身体并摆到位；镜头走了身体全部收回，到新地方再发给那里的怪', () => {
    const { view, state, transform, checkPool, bodies } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    // “画面里” = 可见半径以内，并且没有超出画面上下边缘（镜头拉高以后才加的第二个条件，见 inGroundView）。
    const nearOf = (x: number, z: number) => state.monsters.filter((m) => inGroundView(m.x - x, m.z - z, MONSTER_VIEW_RANGE));
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    const here = nearOf(wolf.x, wolf.z);
    expect(here.length).toBeGreaterThan(0);
    expect(view.lastShown).toBe(here.length);
    expect(view.lastOverflow).toBe(0);
    expect(checkPool()).toBe(here.length);
    for (const m of here) {
      expect(transform(view.monsters[m.id]!).pos[0]).toBeCloseTo(m.x, 3);
      expect(transform(view.monsters[m.id]!).pos[2]).toBeCloseTo(m.z, 3);
    }
    const usedHere = new Set(here.map((m) => view.bodyOf(m.id)!));
    // 镜头去了没有怪的地方：全部收回。
    view.update(state, 1, DT, 1 + DT, 5000, 5000);
    expect(view.lastShown).toBe(0);
    expect(checkPool()).toBe(0);
    // 镜头到另一档怪那里：那里的怪拿到身体，位置是它们自己的。
    const thorn = state.monsters.find((m) => m.tier === 1 && Math.hypot(m.x - wolf.x, m.z - wolf.z) > 3 * MONSTER_VIEW_RANGE)!;
    view.update(state, 1, DT, 1 + 2 * DT, thorn.x, thorn.z);
    const there = nearOf(thorn.x, thorn.z);
    expect(checkPool()).toBe(there.length);
    for (const m of there) expect(transform(view.monsters[m.id]!).pos[0]).toBeCloseTo(m.x, 3);
    for (const m of here) expect(view.bodyOf(m.id)).toBeNull();
    // 身体是复用的：整个过程没有新建实体。
    for (const body of usedHere) expect(bodies()).toContain(body);
    expect(view.meshEntityCount).toBe(bodies().reduce((sum, b) => sum + 1 + (b.glow === null ? 0 : 1) + (b.shadow === null ? 0 : 1), 0));
  });

  it('画面里的怪比池子多：近的优先，远的那几只不画，不报错；近处的死了，位置让给后面的', () => {
    const { view, state, checkPool, lineUp, transform } = setup();
    const size = MONSTER_BODY_POOL[0]!;
    const total = size + 30;
    // 一百来只棘妖排成一条线（每只间隔 0.5 米），镜头盯着线的起点。
    const line = lineUp(1, total, 2000, 2000, 0.5);
    expect(line.length).toBe(total);
    view.update(state, 1, DT, 1, 2000, 2000, 0, 200);
    expect(view.lastShown).toBe(size);
    expect(view.lastOverflow).toBe(30);
    expect(checkPool()).toBe(size);
    line.forEach((m, i) => expect(view.bodyOf(m.id) !== null).toBe(i < size));
    // 没画的怪，记录里的位置照样跟着模拟（头顶标签 / 状态标记读它）。
    expect(view.monsters[line[total - 1]!.id]!.x).toBeCloseTo(line[total - 1]!.x, 6);
    // 多跑几帧：结果稳定，不来回换。
    for (let f = 1; f <= 5; f += 1) view.update(state, 1, DT, 1 + f * DT, 2000, 2000, 0, 200);
    line.forEach((m, i) => expect(view.bodyOf(m.id) !== null).toBe(i < size));
    // 最近的 10 只死透了：它们的身体让给第 size ～ size + 9 只。
    for (const m of line.slice(0, 10)) {
      m.alive = false;
      m.deathTick = state.tick - 10 * TICKS_PER_SECOND;
    }
    view.update(state, 1, DT, 2, 2000, 2000, 0, 200);
    expect(view.lastShown).toBe(size);
    expect(view.lastOverflow).toBe(20);
    expect(checkPool()).toBe(size);
    line.forEach((m, i) => expect(view.bodyOf(m.id) !== null).toBe(i >= 10 && i < size + 10));
    const taker = line[size + 5]!;
    expect(transform(view.monsters[taker.id]!).pos[0]).toBeCloseTo(taker.x, 3);
    // 镜头挪到线的另一头：换成那一头的近的优先。
    const endX = line[total - 1]!.x;
    view.update(state, 1, DT, 2 + DT, endX, 2000, 0, 200);
    expect(view.lastShown).toBe(size);
    expect(checkPool()).toBe(size);
    line.forEach((m, i) => expect(view.bodyOf(m.id) !== null).toBe(i >= total - size));
  });

  it('各档的池子互不占用：棘妖挤爆了自己的池子，旁边的狼和兽人照样画', () => {
    const { view, state, checkPool, lineUp } = setup();
    const thorns = lineUp(1, MONSTER_BODY_POOL[0]! + 20, 2000, 2000, 0.3);
    const wolves = lineUp(2, 10, 2000, 2003, 0.5);
    const orcs = lineUp(3, 10, 2000, 2006, 0.5);
    view.update(state, 1, DT, 1, 2000, 2000, 0, 100);
    expect(view.lastOverflow).toBe(20);
    expect(thorns.filter((m) => view.bodyOf(m.id) !== null).length).toBe(MONSTER_BODY_POOL[0]);
    for (const m of [...wolves, ...orcs]) expect(view.bodyOf(m.id)).not.toBeNull();
    expect(checkPool()).toBe(MONSTER_BODY_POOL[0]! + 20);
  });

  it('首领不走池子：身边挤满了小怪（前三档的池子全满），首领照样画，光环和软阴影都在；走出画面才藏', () => {
    const { view, state, world, checkPool, lineUp, transform } = setup();
    const boss = state.monsters.find((m) => m.tier === BOSS_TIER)!;
    boss.moveSpeed = 0;
    for (let tier = 1; tier <= 3; tier += 1) lineUp(tier, MONSTER_BODY_POOL[tier - 1]! + 15, boss.x - 20, boss.z + tier, 0.4);
    // 首领比所有小怪都离镜头远。
    view.update(state, 1, DT, 1, boss.x - 20, boss.z, 0, 60);
    // 每档至少多出 15 只（首领住在地图中心，本来就在那一带的兽人也算在里面，所以是“至少”）。
    expect(view.lastOverflow).toBeGreaterThanOrEqual(45);
    const body = view.bodyOf(boss.id)!;
    expect(body).not.toBeNull();
    expect(body.glow).not.toBeNull();
    expect(body.shadow).not.toBeNull();
    expect(world.get(body.root, Visibility).unwrap().state).not.toBe(VisibilityStateValue.hidden);
    expect(world.get(body.shadow!, Visibility).unwrap().state).not.toBe(VisibilityStateValue.hidden);
    expect(transform(view.monsters[boss.id]!).pos[0]).toBeCloseTo(boss.x, 3);
    expect(world.get(body.shadow!, Transform).unwrap().pos[0]).toBeCloseTo(boss.x, 3);
    // 前三档的池子全满；后两档（龙裔 / 禁卫本来就住在首领周围）画面里有几只画几只；再加首领自己的一套。
    const inView = (tier: number) => state.monsters.filter((m) => m.tier === tier && m.alive && inGroundView(m.x - (boss.x - 20), m.z - boss.z, 60)).length;
    const expected = [1, 2, 3, 4, 5].reduce((sum, tier) => sum + Math.min(MONSTER_BODY_POOL[tier - 1]!, inView(tier)), 0);
    expect(inView(1)).toBeGreaterThan(MONSTER_BODY_POOL[0]!);
    expect(checkPool()).toBe(expected + 1);
    // 首领走出画面：身体和软阴影一起藏。
    view.update(state, 1, DT, 1 + DT, boss.x + 5000, boss.z, 0, 60);
    expect(view.bodyOf(boss.id)).toBeNull();
    expect(world.get(body.root, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    expect(world.get(body.shadow!, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    // 回来：还是那一套身体。
    view.update(state, 1, DT, 1 + 2 * DT, boss.x, boss.z, 0, 60);
    expect(view.bodyOf(boss.id)).toBe(body);
  });

  it('重生：死透后身体收回；原地复活时重新拿到身体，从很小弹出来再回到正常大小', () => {
    const { view, state, transform, checkPool } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    wolf.moveSpeed = 0;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    const shownAlive = view.lastShown;
    wolf.alive = false;
    wolf.deathTick = state.tick - 5 * TICKS_PER_SECOND;
    view.update(state, 1, DT, 2, wolf.x, wolf.z);
    expect(puppet.body).toBeNull();
    expect(view.lastShown).toBe(shownAlive - 1);
    // 复活（同一个 id）。
    wolf.alive = true;
    wolf.deathTick = -1;
    view.update(state, 1, DT, 3, wolf.x, wolf.z);
    expect(puppet.body).not.toBeNull();
    expect(transform(puppet).scale[0]).toBeLessThan(0.2);
    expect(transform(puppet).pos[0]).toBeCloseTo(wolf.x, 3);
    view.update(state, 1, DT, 3 + MONSTER_SPAWN_POP_SECONDS * 0.6, wolf.x, wolf.z);
    expect(transform(puppet).scale[0]).toBeGreaterThan(0.5);
    view.update(state, 1, DT, 3.5, wolf.x, wolf.z);
    expect(transform(puppet).scale[0]).toBeCloseTo(1, 6);
    expect(checkPool()).toBe(shownAlive);
  });

  it('闪白不会跟着身体串到别的怪身上：挨打的怪走出画面后，它用过的身体发给别的怪时是正常材质、正常大小', () => {
    const { view, state, materials, material, transform, lineUp, checkPool } = setup();
    const [a, b] = lineUp(3, 2, 3000, 3000, 400);
    // 只有 a 在画面里，挨了一下，正在闪白。
    view.update(state, 1, DT, 1, a!.x, a!.z, 0, 30);
    view.onEvent(attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: a!.id, damage: 5, x: a!.x, z: a!.z }), 1);
    view.update(state, 1, DT, 1 + DT, a!.x, a!.z, 0, 30);
    const used = view.bodyOf(a!.id)!;
    expect(material(view.monsters[a!.id]!)).toBe(materials.flash);
    // 镜头跳到 b：a 的身体被收回（这一档刚才只发出去这一个，池子是后进先出，所以 b 拿到的就是它）。
    view.update(state, 1, DT, 1 + 2 * DT, b!.x, b!.z, 0, 30);
    expect(view.bodyOf(a!.id)).toBeNull();
    expect(view.bodyOf(b!.id)).toBe(used);
    expect(material(view.monsters[b!.id]!)).toBe(materials.actor);
    expect(transform(view.monsters[b!.id]!).scale[0]).toBeCloseTo(1, 6);
    expect(transform(view.monsters[b!.id]!).pos[0]).toBeCloseTo(b!.x, 3);
    checkPool();
  });
});

describe('怪物画面：五档普通怪', () => {
  it('五档各用各的网格和池子：把五档各 3 只摆到一起，每只都画出来，五种网格互不相同，首领是第六种', () => {
    const { view, state, world, lineUp, checkPool } = setup();
    const groups = [1, 2, 3, 4, 5].map((tier) => lineUp(tier, 3, 4000, 4000 + tier * 3, 2));
    const boss = state.monsters.find((m) => m.tier === BOSS_TIER)!;
    boss.x = 4000;
    boss.z = 3990;
    view.captureBeforeStep(state);
    view.update(state, 1, DT, 1, 4000, 4000, 0, 30);
    expect(view.lastOverflow).toBe(0);
    expect(checkPool()).toBe(16);
    const meshOf = (id: number) => world.get(view.bodyOf(id)!.root, MeshFilter).unwrap().assetHandle;
    const meshes = groups.map((group) => {
      const used = new Set(group.map((m) => meshOf(m.id)));
      expect(used.size).toBe(1);
      for (const m of group) expect(view.monsters[m.id]!.drawn).toBe(true);
      return [...used][0]!;
    });
    expect(new Set([...meshes, meshOf(boss.id)]).size).toBe(6);
    // 头顶标签的高度一档比一档高（个头越来越大）。
    const heights = [...groups.map((g) => view.monsters[g[0]!.id]!.model.height), view.monsters[boss.id]!.model.height];
    for (let i = 1; i < heights.length; i += 1) expect(heights[i]!).toBeGreaterThan(heights[i - 1]!);
    // 新加的两档：身体各只占 1 个实体（没有光环、没有软阴影圆片）。
    for (const m of [...groups[3]!, ...groups[4]!]) {
      expect(view.bodyOf(m.id)!.glow).toBeNull();
      expect(view.bodyOf(m.id)!.shadow).toBeNull();
    }
  });

  it('预热：借一个空闲身体在镜头脚下的地底画一会儿闪白的样子，然后藏好、换回原来的材质；池子正好用满时不抢真怪的身体', () => {
    const { world, view, state, lineUp, bodies, checkPool } = setup(), frames = BODY_WARM_FRAMES + FLASH_WARM_FRAMES;
    const out = (): MonsterBody[] => bodies().filter((b) => world.get(b.root, Visibility).unwrap().state !== VisibilityStateValue.hidden);
    const plain = world.get(bodies()[0]!.root, MeshRenderer).unwrap().materials[0]!;
    view.warmUp(3, 10, 4);
    expect(out().length).toBe(1);
    const body = out()[0]!;
    expect([...world.get(body.root, Transform).unwrap().pos]).toEqual([3, 10 - WARM_DEPTH, 4]);
    expect(world.get(body.root, MeshRenderer).unwrap().materials[0]!).not.toBe(plain);
    // 预热到一半，这一档的怪把池子占满：每只都有自己的身体，借的那个也交出去、换回平时的材质。
    const size = MONSTER_BODY_POOL[0]!, line = lineUp(1, size, 4000, 4000, 0.5);
    view.update(state, 1, DT, 1, 4000, 4000, 0, 200);
    for (const m of line) expect(view.monsters[m.id]!.drawn).toBe(true);
    view.warmUp(3, 10, 4);
    expect(checkPool()).toBeGreaterThanOrEqual(size);
    expect(world.get(body.root, MeshRenderer).unwrap().materials[0]!).toBe(plain);
    // 怪走光了：接着预热完，最后一个露面的也没有，也不留闪白的材质。
    view.update(state, 1, DT, 2, -5000, -5000, 0, 200);
    for (let i = 0; i < frames + 5; i += 1) view.warmUp(3, 10, 4);
    expect(out()).toEqual([]);
    expect(checkPool()).toBe(0);
  });

  it('池子满了没画上的怪 drawn = false（标签和眩晕星看它），画上的是 true；出了画面 / 死透的也是 false', () => {
    const { view, state, lineUp } = setup();
    const size = MONSTER_BODY_POOL[3]!;
    const line = lineUp(4, size + 12, 4000, 4000, 0.5);
    expect(line.length).toBe(size + 12);
    view.update(state, 1, DT, 1, 4000, 4000, 0, 200);
    expect(view.lastOverflow).toBe(12);
    expect(view.totalOverflow).toBe(12);
    expect(view.peakWanted[3]).toBe(size + 12);
    line.forEach((m, i) => {
      expect(view.monsters[m.id]!.drawn).toBe(i < size);
      expect(view.bodyOf(m.id) !== null).toBe(i < size);
    });
    // 死透的那只：不画，drawn 也是 false；它的位置让给下一只。
    line[0]!.alive = false;
    line[0]!.deathTick = state.tick - 10 * TICKS_PER_SECOND;
    view.update(state, 1, DT, 1 + DT, 4000, 4000, 0, 200);
    expect(view.monsters[line[0]!.id]!.drawn).toBe(false);
    expect(view.monsters[line[size]!.id]!.drawn).toBe(true);
    // 镜头走了：全部 false。
    view.update(state, 1, DT, 1 + 2 * DT, -5000, -5000, 0, 200);
    for (const m of line) expect(view.monsters[m.id]!.drawn).toBe(false);
  });

  it('自己正在打的那只怪排在最前：它离镜头最远、池子又满，照样有身体', () => {
    const { view, state, lineUp, checkPool } = setup();
    const size = MONSTER_BODY_POOL[2]!;
    const line = lineUp(3, size + 10, 4000, 4000, 0.5);
    const far = line[line.length - 1]!;
    view.update(state, 1, DT, 1, 4000, 4000, 0, 200);
    expect(view.bodyOf(far.id)).toBeNull();
    const self = state.fighters[0]!;
    self.targetKind = 'monster';
    self.targetId = far.id;
    view.update(state, 1, DT, 1 + DT, 4000, 4000, 0, 200);
    expect(view.bodyOf(far.id)).not.toBeNull();
    expect(view.monsters[far.id]!.drawn).toBe(true);
    // 让出位置的是原来排在最后的那一只；总数还是池子那么多。
    expect(view.bodyOf(line[size - 1]!.id)).toBeNull();
    expect(checkPool()).toBe(size);
    expect(view.lastOverflow).toBe(10);
    // 自己死了就不再照顾它的目标。
    self.alive = false;
    view.update(state, 1, DT, 1 + 2 * DT, 4000, 4000, 0, 200);
    expect(view.bodyOf(far.id)).toBeNull();
  });
});

describe('怪物画面：首领换代', () => {
  it('第几代 → 外观：热度一代升一级到顶为止，个头一代大一圈、有上限', () => {
    expect(bossLookLevel(1)).toBe(0);
    expect(bossScale(1)).toBe(1);
    for (let g = 2; g <= 12; g += 1) {
      expect(bossLookLevel(g)).toBeGreaterThanOrEqual(bossLookLevel(g - 1));
      expect(bossScale(g)).toBeGreaterThanOrEqual(bossScale(g - 1));
      expect(bossLookLevel(g)).toBeLessThanOrEqual(BOSS_LOOK_LEVELS - 1);
      expect(bossScale(g)).toBeLessThanOrEqual(BOSS_SCALE_MAX);
    }
    // 规则里一局最多到第 7 代：前 5 代每代的热度都不一样，前 6 代每代的个头都不一样。
    expect(new Set([1, 2, 3, 4, 5].map(bossLookLevel)).size).toBe(5);
    expect(new Set([1, 2, 3, 4, 5, 6].map((g) => bossScale(g).toFixed(3))).size).toBe(6);
    expect(bossScale(2)).toBeCloseTo(1 + BOSS_SCALE_STEP, 9);
    expect(bossLookLevel(99)).toBe(BOSS_LOOK_LEVELS - 1);
    expect(bossScale(99)).toBe(BOSS_SCALE_MAX);
    // 乱七八糟的数不出错。
    for (const bad of [0, -3, Number.NaN, Infinity]) {
      expect(bossLookLevel(bad)).toBe(0);
      expect(bossScale(bad)).toBe(1);
    }
  });

  it('死了藏好；下一代回来时还是那 3 个实体：换了网格（身体和火光）、整体更大、软阴影和头顶标签跟着变，从很小拔起来', () => {
    const { view, state, world, transform, checkPool, bodies } = setup();
    const boss = state.monsters.find((m) => m.tier === BOSS_TIER)!;
    boss.moveSpeed = 0;
    const puppet = view.monsters[boss.id]!;
    const entities = view.meshEntityCount;
    const bodyCount = bodies().length;
    const far = () => view.update(state, 1, DT, 0, boss.x, boss.z, 0, 8);
    far();
    const body = view.bodyOf(boss.id)!;
    const mesh1 = world.get(body.root, MeshFilter).unwrap().assetHandle;
    const glow1 = world.get(body.glow!, MeshFilter).unwrap().assetHandle;
    const height1 = puppet.model.height;
    expect(transform(puppet).scale[0]).toBeCloseTo(1, 6);
    const shadow1 = world.get(body.shadow!, Transform).unwrap().scale[0]!;
    // 第 1 代被打死：爆开后身体、软阴影都藏起来，不留在原地。
    boss.alive = false;
    boss.deathTick = state.tick - 5 * TICKS_PER_SECOND;
    view.update(state, 1, DT, 1, boss.x, boss.z, 0, 8);
    expect(view.bodyOf(boss.id)).toBeNull();
    expect(puppet.drawn).toBe(false);
    expect(world.get(body.root, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    expect(world.get(body.shadow!, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    // 第 2 代出现（规则层：同一个 id，generation + 1，回到满血）。
    boss.alive = true;
    boss.deathTick = -1;
    boss.generation = 2;
    view.update(state, 1, DT, 2, boss.x, boss.z, 0, 8);
    expect(view.bodyOf(boss.id)).toBe(body);
    expect(view.meshEntityCount).toBe(entities);
    expect(bodies().length).toBe(bodyCount);
    expect(world.get(body.root, MeshFilter).unwrap().assetHandle).not.toBe(mesh1);
    expect(world.get(body.glow!, MeshFilter).unwrap().assetHandle).not.toBe(glow1);
    expect(world.get(body.root, MeshRenderer).unwrap().materials[0]).toBe(body.material);
    // 出场：第一帧很小，过一会儿长到这一代的大小（比第 1 代大一圈），出场比小怪慢。
    expect(transform(puppet).scale[0]).toBeLessThan(0.2);
    expect(BOSS_SPAWN_POP_SECONDS).toBeGreaterThan(MONSTER_SPAWN_POP_SECONDS * 2);
    view.update(state, 1, DT, 2 + BOSS_SPAWN_POP_SECONDS + 0.2, boss.x, boss.z, 0, 8);
    // 首领的火光在呼吸，身体本身不呼吸：大小正好是这一代的倍数。
    expect(transform(puppet).scale[0]).toBeCloseTo(bossScale(2), 5);
    expect(transform(puppet).scale[1]).toBeCloseTo(bossScale(2), 5);
    expect(world.get(body.shadow!, Transform).unwrap().scale[0]).toBeCloseTo(shadow1 * bossScale(2), 5);
    expect(puppet.model.height).toBeCloseTo(height1 * bossScale(2), 9);
    expect(checkPool()).toBe(1);
    // 一直换到很后面的代：每一代都不比上一代小；实体一个不多；热度到顶以后不再建新网格。
    let last = bossScale(2);
    const meshes = new Set([mesh1, world.get(body.root, MeshFilter).unwrap().assetHandle]);
    for (let g = 3; g <= 9; g += 1) {
      boss.generation = g;
      view.update(state, 1, DT, 10 + g, boss.x, boss.z, 0, 8);
      const scale = transform(puppet).scale[0]!;
      expect(scale).toBeGreaterThanOrEqual(last - 1e-6);
      expect(scale).toBeLessThanOrEqual(BOSS_SCALE_MAX + 1e-6);
      last = scale;
      meshes.add(world.get(body.root, MeshFilter).unwrap().assetHandle);
      expect(view.meshEntityCount).toBe(entities);
    }
    expect(last).toBeCloseTo(BOSS_SCALE_MAX, 5);
    expect(meshes.size).toBe(BOSS_LOOK_LEVELS);
    // 新的一局：首领回到第 1 代的样子（同一套实体，网格换回来、大小回到 1）。
    const next = createMatch({ seed: 7 });
    next.tick = 10 * TICKS_PER_SECOND;
    view.beginMatch(next);
    const nextBoss = next.monsters.find((m) => m.tier === BOSS_TIER)!;
    nextBoss.moveSpeed = 0;
    view.update(next, 1, DT, 30, nextBoss.x, nextBoss.z, 0, 8);
    const again = view.bodyOf(nextBoss.id)!;
    expect(again).toBe(body);
    expect(world.get(again.root, MeshFilter).unwrap().assetHandle).toBe(mesh1);
    expect(world.get(again.glow!, MeshFilter).unwrap().assetHandle).toBe(glow1);
    expect(world.get(again.root, Transform).unwrap().scale[0]).toBeCloseTo(1, 6);
    expect(view.monsters[nextBoss.id]!.model.height).toBe(height1);
    expect(view.meshEntityCount).toBe(entities);
    // 拆除时由 afterEach 核对：各代的网格全部释放，没有漏掉的资产句柄。
  });

  it('新一代在画面外出现：镜头过去时直接是新的样子，不闪一下旧的', () => {
    const { view, state, world, transform } = setup();
    const boss = state.monsters.find((m) => m.tier === BOSS_TIER)!;
    boss.moveSpeed = 0;
    view.update(state, 1, DT, 0, boss.x, boss.z, 0, 8);
    const body = view.bodyOf(boss.id)!;
    const mesh1 = world.get(body.root, MeshFilter).unwrap().assetHandle;
    boss.alive = false;
    boss.deathTick = state.tick - 5 * TICKS_PER_SECOND;
    view.update(state, 1, DT, 1, boss.x + 900, boss.z, 0, 8);
    boss.alive = true;
    boss.deathTick = -1;
    boss.generation = 3;
    // 它在画面外活过来，很久以后镜头才过去：不再播出场，大小直接是第 3 代的。
    view.update(state, 1, DT, 2, boss.x + 900, boss.z, 0, 8);
    expect(view.bodyOf(boss.id)).toBeNull();
    view.update(state, 1, DT, 20, boss.x, boss.z, 0, 8);
    expect(view.bodyOf(boss.id)).toBe(body);
    expect(world.get(body.root, MeshFilter).unwrap().assetHandle).not.toBe(mesh1);
    expect(transform(view.monsters[boss.id]!).scale[0]).toBeCloseTo(bossScale(3), 5);
  });
});

describe('怪物画面：重开一局', () => {
  it('上一局显示过的怪不会作为“幽灵”留在旧位置：重开后身体全部收回藏好，进了画面的摆在新位置', () => {
    const { view, state, hidden, transform, checkPool } = setup(7);
    // 上一局：镜头在某只狼身边，附近的怪都显示出来了，其中一只还在闪白。
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    view.onEvent(attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: wolf.id, damage: 5, x: wolf.x, z: wolf.z }), 1);
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    const shownBefore = view.monsters.filter((p) => !hidden(p)).length;
    expect(shownBefore).toBeGreaterThan(0);
    // 新的一局（另一个种子：怪物位置全变了）。
    const next = createMatch({ seed: 12345 });
    next.tick = 10 * TICKS_PER_SECOND;
    view.beginMatch(next);
    // 重开那一刻：一只都不显示，也没有留着闪白材质的。
    expect(view.monsters.filter((p) => !hidden(p)).length).toBe(0);
    expect(checkPool()).toBe(0);
    // 新一局第一帧：镜头在新主角身边。
    const self = next.fighters[0]!;
    view.update(next, 1, DT, 2, self.x, self.z);
    let shown = 0;
    next.monsters.forEach((m, i) => {
      const p = view.monsters[i]!;
      if (!inGroundView(m.x - self.x, m.z - self.z, MONSTER_VIEW_RANGE)) {
        expect(hidden(p)).toBe(true);
        return;
      }
      shown += 1;
      expect(hidden(p)).toBe(false);
      expect(transform(p).pos[0]).toBeCloseTo(m.x, 3);
      expect(transform(p).pos[2]).toBeCloseTo(m.z, 3);
    });
    // 走到远处一只新怪身边：它这时才显示，位置是新一局的。
    const far = next.monsters.find((m) => Math.hypot(m.x - self.x, m.z - self.z) >= MONSTER_VIEW_RANGE)!;
    view.update(next, 1, DT, 2 + DT, far.x, far.z);
    expect(hidden(view.monsters[far.id]!)).toBe(false);
    expect(transform(view.monsters[far.id]!).pos[0]).toBeCloseTo(far.x, 3);
    expect(shown).toBeLessThan(next.monsters.length);
  });
});

describe('怪物画面：省写', () => {
  it('画面外的怪完全不写；站着不动的怪（狼 / 灰疤兽人）摆好一次就不再写', () => {
    const { view, state, world } = setup();
    for (const m of state.monsters) m.moveSpeed = 0;
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    const first = view.lastWrites;
    expect(first).toBeGreaterThan(0);
    // 只有焦点附近的才写：远少于全场怪物数。
    const near = state.monsters.filter((m) => inGroundView(m.x - wolf.x, m.z - wolf.z, MONSTER_VIEW_RANGE)).length;
    expect(first).toBe(near);
    expect(first).toBeLessThan(state.monsters.length);
    view.update(state, 1, DT, 1 + DT, wolf.x, wolf.z);
    // 第二帧：只剩“站着也要动”的（棘妖 / 首领）。
    const always = state.monsters.filter((m) => (m.tier === 1 || m.tier === BOSS_TIER) && inGroundView(m.x - wolf.x, m.z - wolf.z, MONSTER_VIEW_RANGE)).length;
    expect(view.lastWrites).toBe(always);
    // 手动把这只狼挪走：如果还在写，位置会被写回来。
    world.set(puppet.body!.root, Transform, { pos: [1, 2, 3] }).unwrap();
    view.update(state, 1, DT, 1 + 2 * DT, wolf.x, wolf.z);
    expect(Array.from(world.get(puppet.body!.root, Transform).unwrap().pos)).toEqual([1, 2, 3]);
  });

  it('可见范围由调用方给：范围越大（超宽屏 / 拉远镜头），更新的怪越多', () => {
    const { view, state } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    const within = (range: number) => state.monsters.filter((m) => inGroundView(m.x - wolf.x, m.z - wolf.z, range)).length;
    view.update(state, 1, DT, 1, wolf.x, wolf.z, 0, 15);
    expect(view.lastWrites).toBe(within(15));
    // 范围扩大：新进范围的怪补写（原来的还在动的也会写，所以至少多出这么多只）。
    view.update(state, 1, DT, 1 + DT, wolf.x, wolf.z, 0, 45);
    expect(within(45)).toBeGreaterThan(within(15));
    expect(view.lastWrites).toBeGreaterThanOrEqual(within(45) - within(15));
    expect(view.lastOverflow).toBe(0);
    expect(view.monsters.filter((p) => p.body !== null).length).toBe(within(45));
    expect(view.lastShown).toBe(within(45));
  });

  it('怪在画面外走动不写（身体已收回），镜头回来时重新拿身体、直接摆到新位置', () => {
    const { view, state, transform, hidden } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    expect(hidden(puppet)).toBe(false);
    // 镜头去了很远的地方，狼自己走了 5 米。
    view.captureBeforeStep(state);
    wolf.x += 5;
    view.update(state, 1, DT, 1 + DT, wolf.x + 500, wolf.z);
    expect(hidden(puppet)).toBe(true);
    expect(view.lastWrites).toBe(0);
    // 记录里的位置照样跟着模拟。
    expect(puppet.x).toBeCloseTo(wolf.x, 6);
    // alpha = 0.5：如果做了插值会落在旧位置和新位置中间；刚拿到身体的第一帧必须直接到位。
    view.update(state, 0.5, DT, 1 + 2 * DT, wolf.x, wolf.z);
    expect(hidden(puppet)).toBe(false);
    // 位置存成 32 位浮点：坐标一两百米时只准到 1e-5 左右，所以比到小数点后 4 位（差 2.5 米的“插了值”照样抓得住）。
    expect(transform(puppet).pos[0]).toBeCloseTo(wolf.x, 4);
  });
});

describe('怪物画面：打击感', () => {
  it('挨打：闪白 + 鼓一下，随后恢复', () => {
    const { view, state, materials, transform, material } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    wolf.moveSpeed = 0;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    expect(transform(puppet).scale[0]).toBeCloseTo(1, 6);
    expect(material(puppet)).toBe(materials.actor);
    view.onEvent(attackEvent({ attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: wolf.id, damage: 80, x: wolf.x, z: wolf.z }), 1);
    view.update(state, 1, DT, 1 + DT, wolf.x, wolf.z);
    expect(transform(puppet).scale[0]).toBeGreaterThan(1.04);
    expect(material(puppet)).toBe(materials.flash);
    view.update(state, 1, DT, 1.5, wolf.x, wolf.z);
    expect(transform(puppet).scale[0]).toBeCloseTo(1, 6);
    expect(material(puppet)).toBe(materials.actor);
    // 打玩家的事件不影响怪物。
    view.onEvent(attackEvent({ attackerKind: 'monster', attackerId: wolf.id, targetKind: 'fighter', targetId: wolf.id, damage: 80, x: 0, z: 0 }), 2);
    expect(puppet.hitAt).toBe(1);
  });

  it('死亡：先压扁鼓胀，0.24 秒内缩没并隐藏；死透的怪不占写入', () => {
    const { view, state, transform, hidden } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    wolf.moveSpeed = 0;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    wolf.alive = false;
    wolf.deathTick = state.tick;
    // 死后约 0.07 秒：扁而宽。
    state.tick += 5;
    view.update(state, 0.2, DT, 1.07, wolf.x, wolf.z);
    expect(hidden(puppet)).toBe(false);
    expect(transform(puppet).scale[1]).toBeLessThan(0.75);
    expect(transform(puppet).scale[0]).toBeGreaterThan(1.25);
    // 快结束时已经很小。
    state.tick += 8;
    view.update(state, 0.2, DT, 1.2, wolf.x, wolf.z);
    expect(hidden(puppet)).toBe(false);
    expect(transform(puppet).scale[0]).toBeLessThan(0.5);
    // 过了爆开时长：隐藏。
    state.tick += Math.ceil(MONSTER_POP_SECONDS * TICKS_PER_SECOND);
    view.update(state, 1, DT, 1.5, wolf.x, wolf.z);
    expect(hidden(puppet)).toBe(true);
    expect(MONSTER_POP_SECONDS).toBeLessThanOrEqual(0.3);
  });

  it('死在画面外的怪直接隐藏', () => {
    const { view, state, hidden } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    wolf.alive = false;
    wolf.deathTick = state.tick;
    view.update(state, 1, DT, 1 + DT, wolf.x + 500, wolf.z);
    expect(hidden(puppet)).toBe(true);
  });
});

/**
 * 怪物画面（MonsterView）的测试：在没有渲染器的 World 里真的建出怪物实体，改模拟状态，读 Transform / Visibility / 材质。
 * 覆盖：每只怪 1 个网格实体（数量跟着 state.monsters 走）、省写（站着不动 / 画面外不写，走近补写）、
 * 挨打闪白 + 鼓一下、死亡 0.24 秒爆开后隐藏。
 */
import { MeshRenderer, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import { buildMonsterModels } from '../actor-models.ts';
import { createMaterials } from '../materials.ts';
import { buildMergedMonsterModels } from '../monster-models.ts';
import { MONSTER_POP_SECONDS, MONSTER_VIEW_RANGE, MonsterView } from '../monster-view.ts';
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
  const transform = (p: Puppet) => world.get(p.root, Transform).unwrap();
  const hidden = (p: Puppet) => world.get(p.root, Visibility).unwrap().state === VisibilityStateValue.hidden;
  const material = (p: Puppet) => world.get(p.root, MeshRenderer).unwrap().materials[0]!;
  return { world, view, state, materials, transform, hidden, material };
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
      expect(model.glow !== undefined).toBe(i === 3);
    });
  });
});

describe('怪物画面：数量和预算', () => {
  it('木偶数量 = 这一局的怪物数；每只 1 个网格实体（首领 3 个：身体 + 光环 + 脚下的软阴影圆片）', () => {
    const { view, state } = setup();
    expect(view.monsters.length).toBe(state.monsters.length);
    const bosses = view.monsters.filter((p) => p.glow !== null).length;
    expect(view.monsters.filter((p) => p.shadow !== null).length).toBe(bosses);
    expect(view.meshEntityCount).toBe(state.monsters.length + bosses * 2);
    expect(bosses).toBe(state.monsters.filter((m) => m.tier === 4).length);
  });

  it('怪物表变了（数量 / 档位）：下一局按新表补齐和裁掉', () => {
    const { view, state } = setup();
    const next = createMatch({ seed: 99 });
    next.monsters = next.monsters.slice(0, 40);
    view.beginMatch(next);
    expect(view.monsters.length).toBe(40);
    view.beginMatch(state);
    expect(view.monsters.length).toBe(state.monsters.length);
  });
});

describe('怪物画面：重开一局', () => {
  it('上一局显示过的怪不会作为“幽灵”留在旧位置：重开后画面外的木偶全部隐藏，进了画面的摆在新位置', () => {
    const { view, state, hidden, transform } = setup(7);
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
    expect(view.monsters.every((p) => !p.flashing)).toBe(true);
    // 新一局第一帧：镜头在新主角身边。
    const self = next.fighters[0]!;
    view.update(next, 1, DT, 2, self.x, self.z);
    let shown = 0;
    next.monsters.forEach((m, i) => {
      const p = view.monsters[i]!;
      if (Math.hypot(m.x - self.x, m.z - self.z) >= MONSTER_VIEW_RANGE) {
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
    const near = state.monsters.filter((m) => Math.hypot(m.x - wolf.x, m.z - wolf.z) < MONSTER_VIEW_RANGE).length;
    expect(first).toBe(near);
    expect(first).toBeLessThan(state.monsters.length);
    view.update(state, 1, DT, 1 + DT, wolf.x, wolf.z);
    // 第二帧：只剩“站着也要动”的（棘妖 / 首领）。
    const always = state.monsters.filter((m) => (m.tier === 1 || m.tier === 4) && Math.hypot(m.x - wolf.x, m.z - wolf.z) < MONSTER_VIEW_RANGE).length;
    expect(view.lastWrites).toBe(always);
    // 手动把这只狼挪走：如果还在写，位置会被写回来。
    world.set(puppet.root, Transform, { pos: [1, 2, 3] }).unwrap();
    view.update(state, 1, DT, 1 + 2 * DT, wolf.x, wolf.z);
    expect(Array.from(world.get(puppet.root, Transform).unwrap().pos)).toEqual([1, 2, 3]);
  });

  it('可见范围由调用方给：范围越大（超宽屏 / 拉远镜头），更新的怪越多', () => {
    const { view, state } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    const within = (range: number) => state.monsters.filter((m) => Math.hypot(m.x - wolf.x, m.z - wolf.z) < range).length;
    view.update(state, 1, DT, 1, wolf.x, wolf.z, 0, 25);
    expect(view.lastWrites).toBe(within(25));
    // 范围扩大：新进范围的怪补写（原来的还在动的也会写，所以至少多出这么多只）。
    view.update(state, 1, DT, 1 + DT, wolf.x, wolf.z, 0, 80);
    expect(within(80)).toBeGreaterThan(within(25));
    expect(view.lastWrites).toBeGreaterThanOrEqual(within(80) - within(25));
    expect(view.monsters.filter((p) => p.shown).length).toBe(within(80));
  });

  it('怪在画面外走动不写，镜头回来时补写到新位置', () => {
    const { view, state, transform, hidden } = setup();
    const wolf = state.monsters.find((m) => m.tier === 2)!;
    const puppet = view.monsters[wolf.id]!;
    view.update(state, 1, DT, 1, wolf.x, wolf.z);
    expect(hidden(puppet)).toBe(false);
    const before = transform(puppet).pos[0]!;
    // 镜头去了很远的地方，狼自己走了 5 米。
    view.captureBeforeStep(state);
    wolf.x += 5;
    view.update(state, 1, DT, 1 + DT, wolf.x + 500, wolf.z);
    expect(transform(puppet).pos[0]).toBeCloseTo(before, 5);
    view.update(state, 1, DT, 1 + 2 * DT, wolf.x, wolf.z);
    expect(transform(puppet).pos[0]).toBeCloseTo(wolf.x, 5);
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

/**
 * “我变强了”的画面反馈：战力光环的档位和颜色（power-aura.ts）、换装光柱和刀光（fx.ts）。
 * 在没有渲染器的 World 里真的建出实体，读它们的 Visibility / 网格 / 材质 / Transform。
 */
import { MeshFilter, MeshRenderer, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { computePower, computeStats } from '../../sim/gear.ts';
import { createMatch } from '../../sim/match.ts';
import type { Fighter, SimEvent } from '../../sim/types.ts';
import { FxView, slashSize } from '../fx.ts';
import { createMaterials } from '../materials.ts';
import { AURA_THRESHOLDS, auraKits, auraRarity, auraTier, PowerAuraView, powerRange } from '../power-aura.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const auras = new PowerAuraView(world, assets, materials);
  const fx = new FxView(world, assets, materials, createHeightField());
  cleanups.push(() => {
    fx.dispose();
    auras.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  return { world, materials, auras, fx };
}

const equip = (f: Fighter, gear: Fighter['gear']) => {
  f.gear = gear;
  f.stats = computeStats(gear);
  f.power = computePower(f.stats);
};

describe('战力光环：档位和颜色（纯计算）', () => {
  it('裸装没有光环，全紫是最高档；档位随战力只升不降', () => {
    const range = powerRange();
    expect(range.max).toBeGreaterThan(range.base);
    expect(auraTier(range.base)).toBe(0);
    expect(auraTier(range.max)).toBe(3);
    let last = 0;
    for (let i = 0; i <= 50; i += 1) {
      const tier = auraTier(range.base + ((range.max - range.base) * i) / 50);
      expect(tier).toBeGreaterThanOrEqual(last);
      last = tier;
    }
    const at = (t: number) => range.base + (range.max - range.base) * t;
    expect(auraTier(at(AURA_THRESHOLDS[0] + 0.01))).toBe(1);
    expect(auraTier(at(AURA_THRESHOLDS[1] + 0.01))).toBe(2);
    expect(auraTier(at(AURA_THRESHOLDS[2] + 0.01))).toBe(3);
  });

  it('按真实装备表：一身白装就有光环，一身蓝装至少 2 档，一身紫装 3 档', () => {
    const power = (gear: Fighter['gear']) => computePower(computeStats(gear));
    expect(auraTier(power([0, 0, 0, 0]))).toBeGreaterThanOrEqual(1);
    expect(auraTier(power([2, 2, 2, 2]))).toBeGreaterThanOrEqual(2);
    expect(auraTier(power([3, 3, 3, 3]))).toBe(3);
  });

  it('颜色 = 身上装备的平均品质', () => {
    expect(auraRarity([-1, -1, -1, -1])).toBe(0);
    expect(auraRarity([3, -1, -1, -1])).toBe(3);
    expect(auraRarity([0, 0, 1, 1])).toBe(1);
    expect(auraRarity([3, 3, 2, 2])).toBe(3);
    expect(auraRarity([2, 2, 2, 0])).toBe(2);
  });

  it('三档光环一档比一档大', () => {
    const radius = auraKits().map((kit) => {
      let r = 0;
      for (let i = 0; i < kit.positions.length; i += 3) r = Math.max(r, Math.hypot(kit.positions[i]!, kit.positions[i + 2]!));
      return r;
    });
    expect(radius[1]!).toBeGreaterThan(radius[0]! + 0.3);
    expect(radius[2]!).toBeGreaterThan(radius[1]! + 0.3);
  });
});

describe('战力光环：实体', () => {
  it('每个玩家 1 个实体；穿上装备后出现、换档换网格、换品质换材质；死了消失', () => {
    const { world, materials, auras } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 1, z: f.z }));
    auras.update(state, anchors, 1);
    expect(auras.meshEntityCount).toBe(state.fighters.length);
    expect(auras.tierOf(0)).toBe(0);
    const entity = (auras as unknown as { slots: { entity: number }[] }).slots[0]!.entity as never;
    const hidden = () => world.get(entity, Visibility).unwrap().state === VisibilityStateValue.hidden;
    const mesh = () => world.get(entity, MeshFilter).unwrap().assetHandle;
    const material = () => world.get(entity, MeshRenderer).unwrap().materials[0]!;
    expect(hidden()).toBe(true);
    const self = state.fighters[0]!;
    equip(self, [1, 1, 1, 1]);
    auras.update(state, anchors, 2);
    const greenTier = auras.tierOf(0);
    expect(greenTier).toBeGreaterThanOrEqual(1);
    expect(hidden()).toBe(false);
    expect(material()).toBe(materials.lootBeam[1]);
    const greenMesh = mesh();
    const pos = world.get(entity, Transform).unwrap().pos;
    expect(pos[0]).toBeCloseTo(anchors[0]!.x, 4);
    expect(pos[1]).toBeGreaterThan(1);
    equip(self, [3, 3, 3, 3]);
    auras.update(state, anchors, 3);
    expect(auras.tierOf(0)).toBe(3);
    expect(auras.tierOf(0)).toBeGreaterThan(greenTier);
    expect(mesh()).not.toBe(greenMesh);
    expect(material()).toBe(materials.lootBeam[3]);
    // 别人没装备：没有光环。
    expect(auras.tierOf(1)).toBe(0);
    self.alive = false;
    auras.update(state, anchors, 4);
    expect(hidden()).toBe(true);
    expect(auras.tierOf(0)).toBe(0);
  });
});

describe('特效：换装光柱、刀光、怪物爆开', () => {
  const stats = { maxHp: 1000, atk: 50, def: 0, speed: 7 };
  const pickup = (overrides: Partial<Extract<SimEvent, { type: 'loot-pickup' }>>): SimEvent => ({
    type: 'loot-pickup', lootId: 0, fighterId: 0, item: { slot: 'weapon', rarity: 2 }, replaced: -1, equipped: true,
    powerBefore: 300, powerAfter: 460, statsBefore: stats, statsAfter: stats, ...overrides,
  });

  it('换上更强的装备：放一根光柱和一圈地面光环；没换上 / 战力没涨不放', () => {
    const { fx } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(pickup({ equipped: false, powerAfter: 300 }), 1, state);
    fx.onEvent(pickup({ powerAfter: 300 }), 1, state);
    expect(fx.emitted.pillar).toBe(0);
    fx.onEvent(pickup({}), 1, state);
    expect(fx.emitted.pillar).toBe(1);
    expect(fx.emitted.halo).toBe(1);
    // 别的玩家换装也有（让人看见“他变强了”）。
    fx.onEvent(pickup({ fighterId: 3 }), 1, state);
    expect(fx.emitted.pillar).toBe(2);
    fx.update(1.2);
    fx.update(3);
  });

  it('光柱用品质色材质，并且跟着角色走', () => {
    const { world, materials, fx } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(pickup({ item: { slot: 'armor', rarity: 3 } }), 1, state);
    const slot = (fx as unknown as { pools: { pillar: { slots: { entity: number }[] } } }).pools.pillar.slots[0]!.entity as never;
    expect(world.get(slot, MeshRenderer).unwrap().materials[0]).toBe(materials.lootBeam[3]);
    fx.update(1.1);
    expect(world.get(slot, Transform).unwrap().pos[0]).toBeCloseTo(anchors[0]!.x, 4);
    anchors[0]!.x += 4;
    fx.update(1.3);
    expect(world.get(slot, Transform).unwrap().pos[0]).toBeCloseTo(anchors[0]!.x, 4);
    // 光柱是竖着拉高的。
    const scale = world.get(slot, Transform).unwrap().scale;
    expect(scale[1]!).toBeGreaterThan(scale[0]! * 3);
    fx.update(2.5);
    expect(world.get(slot, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
  });

  it('刀光：玩家每次普攻都有，品质越高越大，颜色跟武器品质走；怪物打人没有刀光', () => {
    const { world, materials, fx } = setup();
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    const hit = (skill = false): SimEvent => ({ type: 'attack', attackerKind: 'fighter', attackerId: 0, targetKind: 'monster', targetId: 1, damage: 50, x: self.x + 2, z: self.z, skill });
    const slots = (fx as unknown as { pools: { slash: { slots: { entity: number; size: number; yaw: number }[] } } }).pools.slash.slots;
    fx.onEvent(hit(), 1, state);
    expect(fx.emitted.slash).toBe(1);
    expect(fx.emitted.spark).toBe(1);
    expect(world.get(slots[0]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.glowSoft);
    // 目标在 +X 方向：刀光朝 +X（yaw = π/2）。
    expect(slots[0]!.yaw).toBeCloseTo(Math.PI / 2, 5);
    self.gear[0] = 3;
    fx.onEvent(hit(), 1, state);
    expect(world.get(slots[1]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.lootBeam[3]);
    expect(slots[1]!.size).toBeGreaterThan(slots[0]!.size * 1.5);
    expect(slashSize(3)).toBeGreaterThan(slashSize(2));
    expect(slashSize(0)).toBeGreaterThan(slashSize(-1));
    // 技能（旋风斩）的伤害只有火花，没有刀光；怪物打人也没有。
    fx.onEvent(hit(true), 1, state);
    fx.onEvent({ type: 'attack', attackerKind: 'monster', attackerId: 1, targetKind: 'fighter', targetId: 0, damage: 9, x: self.x, z: self.z, skill: false }, 1, state);
    expect(fx.emitted.slash).toBe(2);
    expect(fx.emitted.spark).toBe(4);
    fx.update(1.05);
  });

  it('怪物死亡：每只都放一圈碎片，档位越高越大；池子循环复用不报错', () => {
    const { fx } = setup();
    for (let i = 0; i < 40; i += 1) fx.onEvent({ type: 'monster-death', monsterId: i, tier: (i % 4) + 1, killerFighterId: 0, x: i, z: 0 }, 1 + i * 0.01);
    expect(fx.emitted.burst).toBe(40);
    fx.update(1.45);
    fx.reset();
    fx.update(1.5);
  });
});

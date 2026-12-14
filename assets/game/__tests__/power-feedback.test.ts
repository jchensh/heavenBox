/**
 * “我变强了”的画面反馈：战力光环的档位 / 颜色 / 阶位（power-aura.ts）、替换和升阶位的光柱、刀光和战斗属性的打击特效（fx.ts）。
 * 在没有渲染器的 World 里真的建出实体，读它们的 Visibility / 网格 / 材质 / Transform。
 */
import { MeshFilter, MeshRenderer, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { RAINBOW_RARITY, RARITY_COUNT, REALMS } from '../../sim/config.ts';
import { computePower, computeStats, createMatch, refreshFighterStats } from '../../sim/index.ts';
import type { Rarity, SimEvent } from '../../sim/types.ts';
import { FxView, REALM_FX_RARITY, slashSize, NOVA_RADIUS } from '../fx.ts';
import { createMaterials } from '../materials.ts';
import { AURA_THRESHOLDS, auraKits, auraRarity, auraRealmScale, auraTier, fullSet, PowerAuraView, powerRange } from '../power-aura.ts';
import { RAINBOW_CYCLE } from '../rarity-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { attackEvent, newItem, wear, wearSet } from './loot-fixtures.ts';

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

const setPower = (rarity: Rarity, realm = 0) => computePower(computeStats(fullSet(rarity), realm));

describe('战力光环：档位和颜色（纯计算）', () => {
  it('光身没有光环，参考的强者（一身龙血 + 骑士高阶）是最高档；档位随战力只升不降', () => {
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

  it('按真实装备表：一身粗铁就有光环，一身紫晶至少 2 档，一身龙血以上 3 档；8 档品质档位只升不降', () => {
    expect(auraTier(setPower(0))).toBeGreaterThanOrEqual(1);
    expect(auraTier(setPower(3))).toBeGreaterThanOrEqual(2);
    expect(auraTier(setPower(5))).toBe(3);
    expect(auraTier(setPower(7))).toBe(3);
    let last = 0;
    for (let r = 0; r < RARITY_COUNT; r += 1) {
      const tier = auraTier(setPower(r as Rarity));
      expect(tier).toBeGreaterThanOrEqual(last);
      last = tier;
    }
  });

  it('阶位也推光环：同一身装备，阶位高战力高，档位不会更低；大阶位让光环更大', () => {
    for (let r = 0; r < RARITY_COUNT; r += 1) {
      expect(setPower(r as Rarity, 8)).toBeGreaterThan(setPower(r as Rarity, 0));
      expect(auraTier(setPower(r as Rarity, 8))).toBeGreaterThanOrEqual(auraTier(setPower(r as Rarity, 0)));
    }
    // 一身辉金：扈从还不到最高档，升到领主就到了。
    expect(auraTier(setPower(4, 6))).toBe(3);
    expect(auraRealmScale(0)).toBe(1);
    expect(auraRealmScale(2)).toBe(1);
    expect(auraRealmScale(3)).toBeGreaterThan(1.1);
    expect(auraRealmScale(6)).toBeGreaterThan(auraRealmScale(3) + 0.1);
    expect(auraRealmScale(99)).toBe(auraRealmScale(REALMS.length - 1));
  });

  it('颜色 = 身上装备的平均品质（0～7）', () => {
    const state = createMatch({ seed: 7 });
    const gear = (...rarities: number[]) => rarities.map((r) => (r < 0 ? null : newItem(state, 'weapon', r))) as ReturnType<typeof fullSet>;
    expect(auraRarity(gear(-1, -1, -1, -1))).toBe(0);
    expect(auraRarity(gear(3, -1, -1, -1))).toBe(3);
    expect(auraRarity(gear(0, 0, 1, 1))).toBe(1);
    expect(auraRarity(gear(7, 7, 6, 6))).toBe(7);
    expect(auraRarity(gear(5, 5, 5, 2))).toBe(4);
    expect(auraRarity(gear(7, 7, 7, 7))).toBe(RAINBOW_RARITY);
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
  it('每个玩家 1 个实体；穿上装备后出现、换档换网格、换品质换材质；升大阶位变大；死了消失', () => {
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
    wearSet(state, self, 1);
    auras.update(state, anchors, 2);
    const bronzeTier = auras.tierOf(0);
    expect(bronzeTier).toBeGreaterThanOrEqual(1);
    expect(hidden()).toBe(false);
    expect(material()).toBe(materials.lootBeam[1]);
    const bronzeMesh = mesh();
    const pos = world.get(entity, Transform).unwrap().pos;
    expect(pos[0]).toBeCloseTo(anchors[0]!.x, 4);
    expect(pos[1]).toBeGreaterThan(1);
    wearSet(state, self, 5);
    auras.update(state, anchors, 3);
    expect(auras.tierOf(0)).toBe(3);
    expect(auras.tierOf(0)).toBeGreaterThan(bronzeTier);
    expect(mesh()).not.toBe(bronzeMesh);
    expect(material()).toBe(materials.lootBeam[5]);
    // 同一时刻对比：扈从和领主的光环大小（时间相同，呼吸相位相同）。
    const scaleAt = () => world.get(entity, Transform).unwrap().scale[0]!;
    const mortal = scaleAt();
    self.realmLevel = 6;
    refreshFighterStats(self);
    auras.update(state, anchors, 3);
    expect(scaleAt()).toBeGreaterThan(mortal * 1.2);
    // 一身烬冠：在品质色之间轮换（不是固定一个颜色，也不会用到粗铁 / 烬冠的保底色）。
    wearSet(state, self, 7);
    const seen = new Set<unknown>();
    for (let i = 0; i < 12; i += 1) {
      auras.update(state, anchors, 4 + i * 0.25);
      seen.add(material());
    }
    expect(seen.size).toBe(RAINBOW_CYCLE.length);
    for (const m of seen) expect(RAINBOW_CYCLE.some((r) => materials.lootBeam[r] === m)).toBe(true);
    // 别人没装备：没有光环。
    expect(auras.tierOf(1)).toBe(0);
    self.alive = false;
    auras.update(state, anchors, 9);
    expect(hidden()).toBe(true);
    expect(auras.tierOf(0)).toBe(0);
  });
});

describe('特效：替换 / 升阶位的光柱、刀光、战斗属性、怪物爆开', () => {
  const stats = computeStats([null, null, null, null], 0);
  type Replace = Extract<SimEvent, { type: 'loot-replace' }>;
  type RealmUp = Extract<SimEvent, { type: 'realm-up' }>;
  const scratch = createMatch({ seed: 3 });
  const replace = (overrides: Partial<Replace> = {}): SimEvent => ({
    type: 'loot-replace', fighterId: 0, sourceKind: 'loot', sourceId: 0, item: newItem(scratch, 'weapon', 2), replaced: null, expGained: 0,
    powerBefore: 300, powerAfter: 460, statsBefore: stats, statsAfter: stats, ...overrides,
  });
  const realmUp = (overrides: Partial<RealmUp> = {}): SimEvent => ({
    type: 'realm-up', fighterId: 0, level: 1, major: false, powerBefore: 460, powerAfter: 480, statsBefore: stats, statsAfter: stats, x: 0, z: 0, ...overrides,
  });
  type Slots = { entity: number; size: number; yaw: number; y: number }[];
  const pool = (fx: FxView, kind: string) => (fx as unknown as { pools: Record<string, { slots: Slots }> }).pools[kind]!.slots;

  it('替换上更强的装备：放一根光柱和一圈地面光环；战力没涨 / 降了不放；别人换装也有', () => {
    const { fx } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(replace({ powerAfter: 300 }), 1, state);
    fx.onEvent(replace({ powerAfter: 250 }), 1, state);
    expect(fx.emitted.pillar).toBe(0);
    fx.onEvent(replace(), 1, state);
    expect(fx.emitted.pillar).toBe(1);
    expect(fx.emitted.halo).toBe(1);
    expect(fx.emitted.nova).toBe(0);
    fx.onEvent(replace({ fighterId: 3 }), 1, state);
    expect(fx.emitted.pillar).toBe(2);
    // 分解、被别人拿走、开窗关窗都不放“变强了”的特效。
    fx.onEvent({ type: 'loot-dismantle', fighterId: 0, sourceKind: 'loot', sourceId: 1, item: newItem(scratch, 'armor', 1), exp: 16, auto: false }, 1, state);
    fx.onEvent({ type: 'loot-close', fighterId: 0, reason: 'moved' }, 1, state);
    expect(fx.emitted.pillar).toBe(2);
    fx.update(1.2);
    fx.update(3);
  });

  it('光柱用品质色材质（8 档各不相同），并且跟着角色走', () => {
    const { world, materials, fx } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(replace({ item: newItem(scratch, 'armor', 6) }), 1, state);
    const slot = pool(fx, 'pillar')[0]!.entity as never;
    expect(world.get(slot, MeshRenderer).unwrap().materials[0]).toBe(materials.lootBeam[6]);
    expect(new Set(materials.lootBeam).size).toBe(RARITY_COUNT);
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
    // 好装备的光柱更大；烬冠档用的是轮换到的某个品质色。
    fx.onEvent(replace({ item: newItem(scratch, 'armor', 0) }), 3, state);
    fx.onEvent(replace({ item: newItem(scratch, 'armor', 7) }), 3, state);
    const pillars = pool(fx, 'pillar');
    expect(pillars[2]!.size).toBeGreaterThan(pillars[1]!.size * 1.4);
    const rainbow = world.get(pillars[2]!.entity as never, MeshRenderer).unwrap().materials[0];
    expect(RAINBOW_CYCLE.some((r) => materials.lootBeam[r] === rainbow)).toBe(true);
  });

  it('升阶位：小阶段一根光柱；跨大阶位更粗的光柱 + 两圈光环 + 一圈大冲击环，颜色按大阶位', () => {
    const { world, materials, fx } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(realmUp({ level: 1 }), 1, state);
    expect(fx.emitted).toMatchObject({ pillar: 1, halo: 1, nova: 0 });
    const pillars = pool(fx, 'pillar');
    const materialOf = (i: number) => world.get(pillars[i]!.entity as never, MeshRenderer).unwrap().materials[0];
    expect(materialOf(0)).toBe(materials.lootBeam[REALM_FX_RARITY[0]]);
    fx.onEvent(realmUp({ level: 3, major: true }), 1, state);
    expect(fx.emitted).toMatchObject({ pillar: 2, halo: 3, nova: 1 });
    // 跨大阶位大一号，但不再是原来的近两倍（特效不能盖住旁边的人）。
    expect(pillars[1]!.size).toBeGreaterThan(pillars[0]!.size * 1.2);
    expect(pillars[1]!.size).toBeLessThan(pillars[0]!.size * 1.6);
    expect(materialOf(1)).toBe(materials.lootBeam[REALM_FX_RARITY[1]]);
    // 骑士里的小阶段：还是骑士的颜色，但只是小的一套。
    fx.onEvent(realmUp({ level: 4 }), 1, state);
    expect(fx.emitted).toMatchObject({ pillar: 3, halo: 4, nova: 1 });
    expect(materialOf(2)).toBe(materials.lootBeam[REALM_FX_RARITY[1]]);
    fx.onEvent(realmUp({ level: 6, major: true, fighterId: 5 }), 1, state);
    expect(materialOf(3)).toBe(materials.lootBeam[REALM_FX_RARITY[2]]);
    expect(new Set(REALM_FX_RARITY).size).toBe(3);
    // 冲击环贴地放大，留在原地。
    const nova = pool(fx, 'nova')[0]!.entity as never;
    fx.update(1.5);
    const scale = world.get(nova, Transform).unwrap().scale;
    // 放大到两个多角色宽就停（NOVA_RADIUS），不会铺满半个屏幕。
    expect(scale[0]!).toBeGreaterThan(2.2);
    expect(scale[0]!).toBeLessThanOrEqual(NOVA_RADIUS);
    expect(scale[1]!).toBe(1);
    fx.update(5);
    expect(world.get(nova, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
  });

  it('刀光：玩家每次普攻都有，品质越高越大，颜色跟武器品质走；怪物打人没有刀光', () => {
    const { world, materials, fx } = setup();
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    const hit = (overrides = {}) => attackEvent({ x: self.x + 2, z: self.z, ...overrides });
    const slots = pool(fx, 'slash');
    fx.onEvent(hit(), 1, state);
    expect(fx.emitted.slash).toBe(1);
    expect(fx.emitted.spark).toBe(1);
    expect(world.get(slots[0]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.glowSoft);
    // 目标在 +X 方向：刀光朝 +X（yaw = π/2）。
    expect(slots[0]!.yaw).toBeCloseTo(Math.PI / 2, 5);
    wear(state, self, 'weapon', 6);
    fx.onEvent(hit(), 1, state);
    expect(world.get(slots[1]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.lootBeam[6]);
    expect(slots[1]!.size).toBeGreaterThan(slots[0]!.size * 1.5);
    for (let r = 0; r < RARITY_COUNT; r += 1) expect(slashSize(r)).toBeGreaterThan(slashSize(r - 1));
    expect(slashSize(7)).toBeLessThan(2);
    // 技能（钢刃回旋）的伤害只有火花，没有刀光；怪物打人也没有。
    fx.onEvent(hit({ skill: true }), 1, state);
    fx.onEvent(attackEvent({ attackerKind: 'monster', attackerId: 1, targetKind: 'fighter', targetId: 0, damage: 9, x: self.x, z: self.z }), 1, state);
    expect(fx.emitted.slash).toBe(2);
    expect(fx.emitted.spark).toBe(4);
    fx.update(1.05);
  });

  it('战斗属性各有各的样子：暴击多一个星芒且更大；闪避是残影没有火花；连击斜着再来一道；反击是红的；打晕头顶再炸一下；吸血飘绿十字', () => {
    const { world, materials, fx } = setup();
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    wear(state, self, 'weapon', 2);
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    const hit = (overrides = {}) => attackEvent({ targetKind: 'fighter', targetId: 1, x: self.x, z: self.z + 2, ...overrides });
    const slashes = pool(fx, 'slash');
    const sparks = pool(fx, 'spark');
    const slashMaterial = (i: number) => world.get(slashes[i]!.entity as never, MeshRenderer).unwrap().materials[0];
    fx.onEvent(hit(), 1, state);
    expect(fx.emitted).toMatchObject({ slash: 1, spark: 1, crit: 0, whiff: 0, heal: 0 });
    // 暴击：星芒 + 更大的火花和刀光。
    fx.onEvent(hit({ crit: true }), 1, state);
    expect(fx.emitted).toMatchObject({ slash: 2, spark: 2, crit: 1 });
    expect(sparks[1]!.size).toBeGreaterThan(sparks[0]!.size * 1.2);
    expect(slashes[1]!.size).toBeGreaterThan(slashes[0]!.size * 1.2);
    // 闪避：出手的人照样挥了一刀，但没有火花，多一道残影。
    fx.onEvent(hit({ dodged: true, damage: 0 }), 1, state);
    expect(fx.emitted).toMatchObject({ slash: 3, spark: 2, whiff: 1 });
    // 连击：和第一道不同方向、更高。
    fx.onEvent(hit({ combo: true }), 1, state);
    expect(Math.abs(slashes[3]!.yaw - slashes[0]!.yaw)).toBeGreaterThan(0.5);
    expect(slashes[3]!.y).toBeGreaterThan(slashes[0]!.y + 0.2);
    expect(slashMaterial(3)).toBe(materials.lootBeam[2]);
    // 反击：红色刀光（不是出手的人武器的颜色）。
    fx.onEvent(hit({ attackerId: 1, targetId: 0, counter: true, x: self.x, z: self.z }), 1, state);
    expect(slashMaterial(4)).toBe(materials.lootBeam[5]);
    // 打晕：除了命中火花，头顶再炸一个更大的。
    const before = fx.emitted.spark;
    fx.onEvent(hit({ stun: true }), 1, state);
    expect(fx.emitted.spark).toBe(before + 2);
    // 吸血：出手的人身上飘绿十字，跟着他走。
    fx.onEvent(hit({ lifesteal: 12 }), 1, state);
    expect(fx.emitted.heal).toBe(1);
    const heal = pool(fx, 'heal')[0]!.entity as never;
    anchors[0]!.x += 3;
    fx.update(1.1);
    expect(world.get(heal, Transform).unwrap().pos[0]).toBeCloseTo(anchors[0]!.x, 4);
    // 怪物打人被闪掉：只有残影。
    const sparkCount = fx.emitted.spark;
    fx.onEvent(attackEvent({ attackerKind: 'monster', attackerId: 4, targetKind: 'fighter', targetId: 0, damage: 0, dodged: true, x: self.x, z: self.z }), 1, state);
    expect(fx.emitted.spark).toBe(sparkCount);
    expect(fx.emitted.whiff).toBe(2);
    fx.update(1.2);
    fx.update(4);
  });

  it('怪物死亡：每只都放一圈碎片，档位越高越大；池子循环复用不报错；重置后全部藏起来', () => {
    const { world, fx } = setup();
    for (let i = 0; i < 40; i += 1) fx.onEvent({ type: 'monster-death', monsterId: i, tier: (i % 4) + 1, killerFighterId: 0, x: i, z: 0 }, 1 + i * 0.01);
    expect(fx.emitted.burst).toBe(40);
    // 各种特效猛放一轮（远超池子大小）也不报错。
    for (let i = 0; i < 40; i += 1) {
      fx.onEvent(attackEvent({ crit: true, stun: true, lifesteal: 3, x: i, z: 1 }), 1.3);
      fx.onEvent(attackEvent({ dodged: true, x: i, z: 2 }), 1.3);
      fx.onEvent(realmUp({ major: i % 2 === 0, level: 3 }), 1.3);
    }
    fx.update(1.45);
    fx.reset();
    fx.update(1.5);
    for (const kind of Object.keys(fx.emitted)) {
      for (const slot of pool(fx, kind)) expect(world.get(slot.entity as never, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    }
  });
});

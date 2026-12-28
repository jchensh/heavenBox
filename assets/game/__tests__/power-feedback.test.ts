/**
 * “我变强了”的画面反馈：战力光环的档位 / 颜色 / 阶位（power-aura.ts）、替换和升阶位的光柱、刀光和战斗属性的打击特效（fx.ts）。
 * 在没有渲染器的 World 里真的建出实体，读它们的 Visibility / 网格 / 材质 / Transform。
 */
import { MeshFilter, MeshRenderer, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { BOSS_TIER, CIRCLE_PHASES, CLASS_IDS, RAINBOW_RARITY, RARITY_COUNT, REALMS, SHRINK_DURATION_SECONDS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { computePower, computeStats, createMatch, refreshFighterStats } from '../../sim/index.ts';
import type { ClassId, Rarity, SimEvent } from '../../sim/types.ts';
import { BEAM_TINTS, beamRgba, beamTint } from '../beam-tint.ts';
import { haloKit, pillarKit, slashKit } from '../fx-meshes.ts';
import {
  BOSS_FX_RARITY, BOSS_OMEN_SECONDS, BOSS_SPAWN_RADIUS, BOSS_SPAWN_RADIUS_MAX, bossSpawnRadius, FxView, HALO_STRENGTH, REALM_FX_RARITY, slashSize, NOVA_RADIUS,
} from '../fx.ts';
import { createMaterials } from '../materials.ts';
import { AURA_THRESHOLDS, auraKits, auraRarity, auraRealmScale, auraTier, classPowerRange, fullSet, PowerAuraView, powerRange } from '../power-aura.ts';
import { RAINBOW_CYCLE } from '../rarity-look.ts';
import { createHeightField, type HeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { beamTintOf } from './beam-mesh.ts';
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
  /** 这个实体挂的网格是 build 这个形状的第几档品质光（0～6；-1 = 没烘颜色的原样；-9 = 都不是）。品质色不在材质里（材质是共用的 beam），在网格里。 */
  const tintOf = (entity: unknown, build: Parameters<typeof beamTintOf>[2]) => beamTintOf(assets, world.get(entity as never, MeshFilter).unwrap().assetHandle, build);
  return { world, assets, materials, auras, fx, tintOf };
}

/** 地面光环（8 颗星）和冲击环（12 颗星）的原始形状，和 fx.ts 建池子时用的一样。 */
const haloShape = () => haloKit(HALO_STRENGTH, 8, 0.13);
const novaShape = () => haloKit(HALO_STRENGTH, 12, 0.07);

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

  it('有职业：四个职业共用一套门槛，光身都没有光环，一身粗铁都有，一身紫晶都是 2 档，参考的强者都是 3 档', () => {
    const range = classPowerRange();
    const power = (id: ClassId, gear: ReturnType<typeof fullSet>, realm = 0) => computePower(computeStats(gear, realm, id), id);
    for (const id of CLASS_IDS) {
      expect(auraTier(power(id, [null, null, null, null]), range), id).toBe(0);
      expect(auraTier(power(id, fullSet(0)), range), id).toBe(1);
      expect(auraTier(power(id, fullSet(3)), range), id).toBe(2);
      expect(auraTier(power(id, fullSet(5), 5), range), id).toBe(3);
    }
    // 职业自带的加成把战力抬高了，两头都得跟着高，否则光着身子就有光环。
    expect(range.base).toBeGreaterThan(powerRange().base);
    expect(range.max).toBeGreaterThan(powerRange().max);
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
  it('开局光着身子：有职业、没有职业都没有光环；同样的战力，有没有职业各按各的门槛', () => {
    const { auras } = setup();
    for (const classes of [undefined, 'auto'] as const) {
      const state = createMatch({ seed: 7, ...(classes === undefined ? {} : { classes }) });
      const anchors = state.fighters.map((f) => ({ x: f.x, y: 1, z: f.z }));
      auras.update(state, anchors, 1);
      expect(state.fighters.map((_, i) => auras.tierOf(i)), String(classes)).toEqual(state.fighters.map(() => 0));
      for (const f of state.fighters) f.power = 450;
      auras.update(state, anchors, 2);
      expect(auras.tierOf(0), String(classes)).toBe(classes === undefined ? 1 : 0);
    }
  });

  it('站在坡上：光环贴着坡面躺，一圈都在地面以上；平放的话高的那一边会埋进地里，缺一块', () => {
    const { world, assets, materials } = setup(), slope = { sample: (x: number, z: number) => x * 0.3 - z * 0.15 } as unknown as HeightField;
    const auras = new PowerAuraView(world, assets, materials, slope), state = createMatch({ seed: 7 }), f = state.fighters[0]!;
    cleanups.push(() => auras.dispose());
    Object.assign(f, { x: 10, z: -4, power: 99999 });
    const anchors = state.fighters.map((m) => ({ x: m.x, y: slope.sample(m.x, m.z), z: m.z }));
    for (let now = 1; now < 30; now += 7.3) {
      auras.update(state, anchors, now);
      const { pos, quat: [qx, qy, qz, qw], scale } = world.get((auras as unknown as { slots: { entity: number }[] }).slots[0]!.entity as never, Transform).unwrap() as unknown as { pos: number[]; quat: [number, number, number, number]; scale: number[] };
      for (let i = 0; i < 24; i += 1) {
        const a = (i / 24) * Math.PI * 2, v = [Math.sin(a) * scale[0]!, 0, Math.cos(a) * scale[2]!];
        // v 绕四元数转：v + 2q × (q × v + w v)。
        const c = [qy * v[2]! - qz * v[1]! + qw * v[0]!, qz * v[0]! - qx * v[2]! + qw * v[1]!, qx * v[1]! - qy * v[0]! + qw * v[2]!];
        const p = [v[0]! + 2 * (qy * c[2]! - qz * c[1]!), v[1]! + 2 * (qz * c[0]! - qx * c[2]!), v[2]! + 2 * (qx * c[1]! - qy * c[0]!)];
        expect(pos[1]! + p[1]! - slope.sample(pos[0]! + p[0]!, pos[2]! + p[2]!)).toBeGreaterThan(0);
      }
    }
  });

  it('每个玩家 1 个实体；穿上装备后出现、换档 / 换品质都是换网格（材质一直是 beam）；升大阶位变大；死了消失', () => {
    const { world, materials, auras, tintOf } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 1, z: f.z }));
    auras.update(state, anchors, 1);
    expect(auras.meshEntityCount).toBe(state.fighters.length);
    expect(auras.tierOf(0)).toBe(0);
    const entity = (auras as unknown as { slots: { entity: number }[] }).slots[0]!.entity as never;
    const hidden = () => world.get(entity, Visibility).unwrap().state === VisibilityStateValue.hidden;
    const mesh = () => world.get(entity, MeshFilter).unwrap().assetHandle;
    const material = () => world.get(entity, MeshRenderer).unwrap().materials[0]!;
    /** 光环此刻是第几档颜色：拿“现在这个档位的形状”去认。 */
    const tint = () => tintOf(entity, () => auraKits()[auras.tierOf(0) - 1]!);
    expect(hidden()).toBe(true);
    const self = state.fighters[0]!;
    wearSet(state, self, 1);
    auras.update(state, anchors, 2);
    const bronzeTier = auras.tierOf(0);
    expect(bronzeTier).toBeGreaterThanOrEqual(1);
    expect(hidden()).toBe(false);
    expect(material()).toBe(materials.beam);
    expect(tint()).toBe(1);
    const bronzeMesh = mesh();
    const pos = world.get(entity, Transform).unwrap().pos;
    expect(pos[0]).toBeCloseTo(anchors[0]!.x, 4);
    expect(pos[1]).toBeGreaterThan(1);
    wearSet(state, self, 5);
    auras.update(state, anchors, 3);
    expect(auras.tierOf(0)).toBe(3);
    expect(auras.tierOf(0)).toBeGreaterThan(bronzeTier);
    expect(mesh()).not.toBe(bronzeMesh);
    expect(material()).toBe(materials.beam);
    expect(tint()).toBe(5);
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
    const tints = new Set<number>();
    for (let i = 0; i < 12; i += 1) {
      auras.update(state, anchors, 4 + i * 0.25);
      seen.add(mesh());
      tints.add(tint());
      expect(material()).toBe(materials.beam);
    }
    expect(seen.size).toBe(RAINBOW_CYCLE.length);
    expect([...tints].sort()).toEqual([...RAINBOW_CYCLE].sort());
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

  it('光柱用品质色的网格（7 档各不相同，材质共用 beam），并且跟着角色走', () => {
    const { world, assets, materials, fx, tintOf } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(replace({ item: newItem(scratch, 'armor', 6) }), 1, state);
    const slot = pool(fx, 'pillar')[0]!.entity as never;
    expect(world.get(slot, MeshRenderer).unwrap().materials[0]).toBe(materials.beam);
    expect(tintOf(slot, pillarKit)).toBe(6);
    // 7 档颜色各一张网格，第 r 张就是第 r 档的颜色，两两不同。
    const pillarMeshes = (fx as unknown as { pools: Record<string, { meshes: number[] }> }).pools['pillar']!.meshes;
    expect(pillarMeshes).toHaveLength(BEAM_TINTS);
    expect(pillarMeshes.map((mesh) => beamTintOf(assets, mesh, pillarKit))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(new Set(pillarMeshes).size).toBe(BEAM_TINTS);
    expect(new Set([0, 1, 2, 3, 4, 5, 6].map((r) => beamRgba(r).join(','))).size).toBe(BEAM_TINTS);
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
    expect(world.get(pillars[2]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.beam);
    expect(RAINBOW_CYCLE).toContain(tintOf(pillars[2]!.entity, pillarKit));
  });

  it('升阶位：小阶段一根光柱；跨大阶位更粗的光柱 + 两圈光环 + 一圈大冲击环，颜色按大阶位', () => {
    const { world, materials, fx, tintOf } = setup();
    const state = createMatch({ seed: 7 });
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    fx.onEvent(realmUp({ level: 1 }), 1, state);
    expect(fx.emitted).toMatchObject({ pillar: 1, halo: 1, nova: 0 });
    const pillars = pool(fx, 'pillar');
    /** 第 i 根光柱是第几档颜色（材质必须是 beam，颜色看网格）。 */
    const colorOf = (i: number) => {
      expect(world.get(pillars[i]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.beam);
      return tintOf(pillars[i]!.entity, pillarKit);
    };
    expect(colorOf(0)).toBe(REALM_FX_RARITY[0]);
    fx.onEvent(realmUp({ level: 3, major: true }), 1, state);
    expect(fx.emitted).toMatchObject({ pillar: 2, halo: 3, nova: 1 });
    // 跨大阶位大一号，但不再是原来的近两倍（特效不能盖住旁边的人）。
    expect(pillars[1]!.size).toBeGreaterThan(pillars[0]!.size * 1.2);
    expect(pillars[1]!.size).toBeLessThan(pillars[0]!.size * 1.6);
    expect(colorOf(1)).toBe(REALM_FX_RARITY[1]);
    // 跟着一起放的两圈地面光环和冲击环也是骑士的颜色。
    expect(tintOf(pool(fx, 'halo')[1]!.entity, haloShape)).toBe(REALM_FX_RARITY[1]);
    expect(tintOf(pool(fx, 'halo')[2]!.entity, haloShape)).toBe(REALM_FX_RARITY[1]);
    expect(tintOf(pool(fx, 'nova')[0]!.entity, novaShape)).toBe(REALM_FX_RARITY[1]);
    // 骑士里的小阶段：还是骑士的颜色，但只是小的一套。
    fx.onEvent(realmUp({ level: 4 }), 1, state);
    expect(fx.emitted).toMatchObject({ pillar: 3, halo: 4, nova: 1 });
    expect(colorOf(2)).toBe(REALM_FX_RARITY[1]);
    fx.onEvent(realmUp({ level: 6, major: true, fighterId: 5 }), 1, state);
    expect(colorOf(3)).toBe(REALM_FX_RARITY[2]);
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
    const { world, materials, fx, tintOf } = setup();
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    const hit = (overrides = {}) => attackEvent({ x: self.x + 2, z: self.z, ...overrides });
    const slots = pool(fx, 'slash');
    fx.onEvent(hit(), 1, state);
    expect(fx.emitted.slash).toBe(1);
    expect(fx.emitted.spark).toBe(1);
    // 没武器：白色的刀光（没烘颜色的原样网格），配 glowSoft。
    expect(world.get(slots[0]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.glowSoft);
    expect(tintOf(slots[0]!.entity, slashKit)).toBe(-1);
    // 目标在 +X 方向：刀光朝 +X（yaw = π/2）。
    expect(slots[0]!.yaw).toBeCloseTo(Math.PI / 2, 5);
    wear(state, self, 'weapon', 6);
    fx.onEvent(hit(), 1, state);
    // 有武器：这一档品质色的刀光网格，配 beam。
    expect(world.get(slots[1]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.beam);
    expect(tintOf(slots[1]!.entity, slashKit)).toBe(6);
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
    const { world, materials, fx, tintOf } = setup();
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    wear(state, self, 'weapon', 2);
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
    fx.setAnchors(anchors);
    const hit = (overrides = {}) => attackEvent({ targetKind: 'fighter', targetId: 1, x: self.x, z: self.z + 2, ...overrides });
    const slashes = pool(fx, 'slash');
    const sparks = pool(fx, 'spark');
    /** 第 i 道刀光是第几档颜色（带色的刀光材质必须是 beam，颜色看网格）。 */
    const slashColor = (i: number) => {
      expect(world.get(slashes[i]!.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.beam);
      return tintOf(slashes[i]!.entity, slashKit);
    };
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
    expect(slashColor(3)).toBe(2);
    // 反击：红色刀光（不是出手的人武器的颜色）。
    fx.onEvent(hit({ attackerId: 1, targetId: 0, counter: true, x: self.x, z: self.z }), 1, state);
    expect(slashColor(4)).toBe(5);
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

describe('首领换代的特效（借用现成的池子，不多占实体）', () => {
  type Slots = { entity: number; size: number; x: number; z: number; active: boolean; start: number }[];
  const slots = (fx: FxView, kind: string) => (fx as unknown as { pools: Record<string, { slots: Slots }> }).pools[kind]!.slots;

  it('出场：中心一根粗光柱 + 红、金两圈冲击环（一先一后）+ 两圈地面光环；代数越高越大，有上限；播完全部收起', () => {
    const { world, materials, fx, tintOf } = setup();
    const entities = fx.meshEntityCount;
    const spawn = (generation: number, x = 3, z = -2): SimEvent => ({ type: 'boss-spawn', monsterId: 1592, generation, x, z, maxHp: 6300, atk: 234 });
    fx.onEvent(spawn(2), 10);
    expect(fx.emitted).toMatchObject({ pillar: 1, nova: 2, halo: 2 });
    expect(fx.bossFx).toEqual({ omens: 0, spawns: 1 });
    expect(fx.meshEntityCount).toBe(entities);
    const novas = slots(fx, 'nova');
    const materialOf = (kind: string, i: number) => world.get(slots(fx, kind)[i]!.entity as never, MeshRenderer).unwrap().materials[0];
    // 材质都是 beam；红、金看网格：冲击环一红一金，光柱是红的，两圈地面光环一金一红。
    for (const [kind, i] of [['nova', 0], ['nova', 1], ['pillar', 0], ['halo', 0], ['halo', 1]] as const) expect(materialOf(kind, i)).toBe(materials.beam);
    expect(tintOf(novas[0]!.entity, novaShape)).toBe(BOSS_FX_RARITY[0]);
    expect(tintOf(novas[1]!.entity, novaShape)).toBe(BOSS_FX_RARITY[1]);
    expect(tintOf(slots(fx, 'pillar')[0]!.entity, pillarKit)).toBe(BOSS_FX_RARITY[0]);
    expect(tintOf(slots(fx, 'halo')[0]!.entity, haloShape)).toBe(BOSS_FX_RARITY[1]);
    expect(tintOf(slots(fx, 'halo')[1]!.entity, haloShape)).toBe(BOSS_FX_RARITY[0]);
    // 都在它出现的那一点。
    for (const kind of ['pillar', 'nova', 'halo']) expect(slots(fx, kind)[0]).toMatchObject({ x: 3, z: -2, active: true });
    // 第二圈晚一点才出现。
    expect(novas[1]!.start).toBeGreaterThan(novas[0]!.start);
    expect(world.get(novas[1]!.entity as never, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    // 冲击环放大到这一代的半径：比升阶位的环大得多（要圈住一条龙），但不超过上限。
    fx.update(10.85);
    const ring = world.get(novas[0]!.entity as never, Transform).unwrap().scale[0]!;
    expect(ring).toBeGreaterThan(NOVA_RADIUS * 1.5);
    expect(ring).toBeLessThanOrEqual(bossSpawnRadius(2) + 1e-4);
    expect(ring).toBeGreaterThan(bossSpawnRadius(2) * 0.9);
    expect(world.get(novas[1]!.entity as never, Visibility).unwrap().state).not.toBe(VisibilityStateValue.hidden);
    // 光柱比人身上的升级光柱粗得多。
    expect(slots(fx, 'pillar')[0]!.size).toBeGreaterThan(3);
    // 半径：第 2 代是基准，一代比一代大，到顶为止。
    expect(bossSpawnRadius(2)).toBe(BOSS_SPAWN_RADIUS);
    for (let g = 3; g <= 9; g += 1) expect(bossSpawnRadius(g)).toBeGreaterThanOrEqual(bossSpawnRadius(g - 1));
    expect(bossSpawnRadius(3)).toBeGreaterThan(bossSpawnRadius(2));
    expect(bossSpawnRadius(9)).toBe(BOSS_SPAWN_RADIUS_MAX);
    // 播完：全部藏起来，没有留在场上的。
    fx.update(13);
    for (const kind of ['pillar', 'nova', 'halo']) {
      for (const slot of slots(fx, kind)) expect(world.get(slot.entity as never, Visibility).unwrap().state).toBe(VisibilityStateValue.hidden);
    }
    // 连着换很多代（一局最多 6 次）也只是循环用那几个格子。
    for (let g = 3; g <= 8; g += 1) fx.onEvent(spawn(g), 20 + g);
    expect(fx.bossFx.spawns).toBe(7);
    expect(fx.meshEntityCount).toBe(entities);
  });

  it('预兆：首领死着、离下一代出现不到 BOSS_OMEN_SECONDS 秒时，每秒在它要出现的地方放一圈红环，越近越大；活着 / 还早 / 不会再来时不放', () => {
    const { world, materials, fx, tintOf } = setup();
    const state = createMatch({ seed: 21 });
    const boss = state.monsters.at(-1)!;
    expect(boss.tier).toBe(BOSS_TIER);
    const shrinkEnd = (CIRCLE_PHASES[0]!.startSecond + SHRINK_DURATION_SECONDS) * TICKS_PER_SECOND;
    // 活着：不放。
    state.tick = shrinkEnd - 2 * TICKS_PER_SECOND;
    fx.bossOmen(state, 1);
    expect(fx.bossFx.omens).toBe(0);
    // 死了但还早（还有 60 秒）：不放。
    boss.alive = false;
    boss.deathTick = 10;
    state.tick = shrinkEnd - 60 * TICKS_PER_SECOND;
    fx.bossOmen(state, 2);
    expect(fx.bossFx.omens).toBe(0);
    // 最后 BOSS_OMEN_SECONDS 秒：每个固定步都调，但每秒只放一圈。
    const halos = slots(fx, 'halo');
    const sizes: number[] = [];
    let now = 3;
    for (state.tick = shrinkEnd - BOSS_OMEN_SECONDS * TICKS_PER_SECOND; state.tick < shrinkEnd; state.tick += 1) {
      const before = fx.bossFx.omens;
      fx.bossOmen(state, now);
      now += 1 / 60;
      if (fx.bossFx.omens !== before) sizes.push(halos[(fx.emitted.halo - 1) % halos.length]!.size);
    }
    expect(fx.bossFx.omens).toBe(BOSS_OMEN_SECONDS);
    expect(fx.emitted.halo).toBe(BOSS_OMEN_SECONDS);
    for (let i = 1; i < sizes.length; i += 1) expect(sizes[i]!).toBeGreaterThan(sizes[i - 1]!);
    // 在老家（地图中心）放，红色；最后一圈和出场的冲击环一样大（下一代是第 2 代）。
    const lastHalo = halos[(fx.emitted.halo - 1) % halos.length]!;
    expect(lastHalo).toMatchObject({ x: boss.homeX, z: boss.homeZ });
    expect(world.get(lastHalo.entity as never, MeshRenderer).unwrap().materials[0]).toBe(materials.beam);
    expect(tintOf(lastHalo.entity, haloShape)).toBe(BOSS_FX_RARITY[0]);
    // 光环的网格半径 1，播到最后放大到 1.6 × size：最后一圈正好长到出场冲击环的半径，第一圈是它的一半。
    expect(sizes.at(-1)! * 1.6).toBeCloseTo(bossSpawnRadius(2), 6);
    expect(sizes[0]! * 1.6).toBeCloseTo(bossSpawnRadius(2) / 2, 6);
    // 时间加速（一步跨过好几秒）：也只放一圈。新的一局从头数。
    fx.reset();
    const start = fx.bossFx.omens;
    state.tick = shrinkEnd - 3 * TICKS_PER_SECOND;
    fx.bossOmen(state, 50);
    fx.bossOmen(state, 50);
    expect(fx.bossFx.omens).toBe(start + 1);
    // 老家已经在安全区外：改在安全区的圆心放（和规则层出现的位置一致）。
    state.circle.cx = 40;
    state.circle.cz = -30;
    state.circle.radius = 20;
    state.tick += TICKS_PER_SECOND;
    fx.bossOmen(state, 51);
    expect(halos[(fx.emitted.halo - 1) % halos.length]).toMatchObject({ x: 40, z: -30 });
    // 最后一轮缩圈（缩到 0）之前才死：不会再有下一代，不放。
    const late = createMatch({ seed: 21 });
    const lateBoss = late.monsters.at(-1)!;
    lateBoss.alive = false;
    lateBoss.deathTick = 10;
    late.tick = (CIRCLE_PHASES.at(-1)!.startSecond + SHRINK_DURATION_SECONDS) * TICKS_PER_SECOND - 2 * TICKS_PER_SECOND;
    const count = fx.bossFx.omens;
    fx.bossOmen(late, 60);
    expect(fx.bossFx.omens).toBe(count);
  });
});

describe('品质光的颜色档（beam-tint.ts）', () => {
  it('只有第 0～6 档；越界（比如把烬冠 7 或 -1 直接传进来）在测试里直接报错，不悄悄当成第 0 档', () => {
    for (let r = 0; r < BEAM_TINTS; r += 1) expect(beamTint(r)).toBe(r);
    for (const bad of [7, -1, 1.5, Number.NaN, 99]) {
      expect(() => beamTint(bad)).toThrow(RangeError);
      expect(() => beamRgba(bad)).toThrow(RangeError);
    }
  });
});

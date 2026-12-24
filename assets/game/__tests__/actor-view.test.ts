/**
 * 玩家木偶（ActorView）的测试：在没有渲染器的 World 里真的建出木偶，改模拟状态，读部件的 Transform / Visibility / 材质。
 * 覆盖：比赛结束后动作接着播完（亚军倒下并消失、冠军收剑、不原地小跑）；
 * 换装看得出来（8 档材质、武器变大、肩甲 / 盔缨 / 光轮出现）；替换上更强的装备、升阶位时整个人鼓一下；
 * 搜刮时蹲下、眩晕时摇晃（别的玩家也看得出来）。
 */
import { meshAttributeChannels } from '@forgeax/engine/geometry';
import { MeshFilter, MeshRenderer } from '@forgeax/engine/render';
import { Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { createMatch } from '../../sim/match.ts';
import type { MatchState } from '../../sim/types.ts';
import { RARITY_COUNT } from '../../sim/config.ts';
import { ActorView, eulerQuat, MAJOR_REALM_POP, POWER_POP_SECONDS, powerPopScale } from '../actor-view.ts';
import { buildHumanoid } from '../actor-models.ts';
import { createMaterials, FIGHTER_COLORS } from '../materials.ts';
import { hex } from '../mesh-kit.ts';
import { RAINBOW_CYCLE, wornRarity } from '../rarity-look.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { bodyScale, SELF_LOOK } from '../self-look.ts';
import { assetWorld } from './asset-world.ts';
import { newItem } from './loot-fixtures.ts';

const DT = 1 / 60;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const actors = new ActorView(world, assets, materials, createHeightField());
  cleanups.push(() => {
    actors.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  type Puppet = (typeof actors.fighters)[number];
  /** 某个部件绕 X 轴转了多少（弧度；只对“只绕 X 转”的部件有意义）。 */
  const pitchOf = (p: Puppet, name: string) => {
    const quat = world.get(p.parts[p.index[name]!]!, Transform).unwrap().quat;
    return 2 * Math.atan2(quat[0]!, quat[3]!);
  };
  const hidden = (p: Puppet) => world.get(p.root, Visibility).unwrap().state === VisibilityStateValue.hidden;
  const part = (p: Puppet, name: string) => p.parts[p.index[name]!]!;
  const partHidden = (p: Puppet, name: string) => world.get(part(p, name), Visibility).unwrap().state === VisibilityStateValue.hidden;
  const scaleOf = (p: Puppet, name: string) => world.get(part(p, name), Transform).unwrap().scale[0]!;
  const materialOf = (p: Puppet, name: string) => world.get(part(p, name), MeshRenderer).unwrap().materials[0]!;
  return { world, assets, actors, materials, pitchOf, hidden, partHidden, scaleOf, materialOf, part };
}

/** 一局“刚好在这一步结束”的状态：冠军这一步刚出手并且在跑，亚军这一步刚死。 */
function finishedState(): MatchState {
  const state = createMatch({ seed: 7 });
  state.tick = 600;
  state.phase = 'finished';
  state.winnerId = 2;
  const winner = state.fighters[2]!;
  winner.lastAttackTick = state.tick;
  winner.moveSpeed = 8;
  const loser = state.fighters[1]!;
  loser.alive = false;
  loser.deathTick = state.tick;
  return state;
}

describe('比赛结束后的姿势', () => {
  it('结束那一帧：亚军还站着，冠军举着剑（动作才刚开始）', () => {
    const { actors, pitchOf, hidden } = setup();
    const state = finishedState();
    actors.beginMatch(state);
    actors.update(state, 1, DT, 10, 0);
    expect(hidden(actors.fighters[1]!)).toBe(false);
    expect(pitchOf(actors.fighters[2]!, 'armR')).toBeCloseTo(-2.6, 2);
  });

  it('结束 1 秒后：亚军倒下并消失，冠军把剑收回、不再原地小跑', () => {
    const { actors, pitchOf, hidden } = setup();
    const state = finishedState();
    actors.beginMatch(state);
    // 模拟已经停了（tick 不变），只有画面时钟在走。
    for (let frame = 0; frame <= 60; frame += 1) actors.update(state, 1, DT, 10 + frame * DT, frame * DT);
    expect(hidden(actors.fighters[1]!)).toBe(true);
    const winner = actors.fighters[2]!;
    expect(pitchOf(winner, 'armR')).toBeCloseTo(-0.15, 2);
    expect(pitchOf(winner, 'legL')).toBeCloseTo(0, 5);
    expect(pitchOf(winner, 'legR')).toBeCloseTo(0, 5);
    expect(winner.stride).toBe(0);
  });

  it('倒地动作播到一半时人是斜的（确实在播，而不是直接消失）', () => {
    const { world, actors, hidden } = setup();
    const state = finishedState();
    actors.beginMatch(state);
    actors.update(state, 1, DT, 10, 0.3);
    const loser = actors.fighters[1]!;
    expect(hidden(loser)).toBe(false);
    const quat = world.get(loser.root, Transform).unwrap().quat;
    expect(Math.hypot(quat[0]!, quat[2]!)).toBeGreaterThan(0.3);
  });
});

describe('换装从外观上看得出来', () => {
  it('没穿：布衣 + 木棍，没有头盔 / 肩甲 / 盔缨', () => {
    const { actors, materials, partHidden, materialOf } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    actors.update(state, 1, DT, 1);
    const p = actors.fighters[0]!;
    expect(partHidden(p, 'helmet')).toBe(true);
    expect(partHidden(p, 'pauldrons')).toBe(true);
    expect(partHidden(p, 'crest')).toBe(true);
    expect(materialOf(p, 'weapon')).toBe(materials.weapon[0]);
    expect(materialOf(p, 'torso')).toBe(materials.gear[0]);
  });

  it('8 档品质：武器一档比一档大、材质换成对应品质；霜银甲长出肩甲，辉金盔长出盔缨，星陨甲背后多一个光轮', () => {
    const { actors, materials, partHidden, scaleOf, materialOf } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const f = state.fighters[0]!;
    const p = actors.fighters[0]!;
    let now = 1;
    const sizes: number[] = [];
    const seen = new Set<unknown>();
    for (let rarity = -1; rarity < RARITY_COUNT; rarity += 1) {
      f.gear[0] = rarity < 0 ? null : newItem(state, 'weapon', rarity);
      actors.update(state, 1, DT, (now += DT));
      sizes.push(scaleOf(p, 'weapon'));
      // 烬冠档没有自己的材质：在前面几档的品质色之间轮换（一身彩虹，见 rarity-look.ts 的 wornRarity）。
      if (rarity === RARITY_COUNT - 1) expect(RAINBOW_CYCLE.some((r) => materials.weapon[r + 1] === materialOf(p, 'weapon'))).toBe(true);
      else expect(materialOf(p, 'weapon')).toBe(materials.weapon[rarity + 1]);
      seen.add(materialOf(p, 'weapon'));
    }
    // 8 种材质（木棍 + 粗铁～星陨）各用各的；大小严格递增，烬冠档比粗铁大两成以上但不会大得离谱。
    expect(seen.size).toBe(RARITY_COUNT);
    for (let i = 1; i < sizes.length; i += 1) expect(sizes[i]!).toBeGreaterThan(sizes[i - 1]! + 0.03);
    expect(sizes[8]! / sizes[1]!).toBeGreaterThan(1.2);
    expect(sizes[8]!).toBeLessThan(1.6);
    // 肩甲：翠铜甲没有，霜银甲有，烬冠甲的更大。
    f.gear[2] = newItem(state, 'armor', 1);
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'pauldrons')).toBe(true);
    f.gear[2] = newItem(state, 'armor', 2);
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'pauldrons')).toBe(false);
    expect(partHidden(p, 'nimbus')).toBe(true);
    const silver = scaleOf(p, 'pauldrons');
    f.gear[2] = newItem(state, 'armor', 7);
    actors.update(state, 1, DT, (now += DT));
    expect(scaleOf(p, 'pauldrons')).toBeGreaterThan(silver + 0.2);
    // 烬冠甲：躯干和肩甲各取一个品质色（一身彩虹），都不是粗铁的灰白，而且两件颜色不同。
    const rainbowGear = RAINBOW_CYCLE.map((r) => materials.gear[r + 1]);
    expect(rainbowGear).toContain(materialOf(p, 'torso'));
    expect(rainbowGear).toContain(materialOf(p, 'pauldrons'));
    expect(materialOf(p, 'torso')).not.toBe(materialOf(p, 'pauldrons'));
    const torsoBefore = materialOf(p, 'torso');
    actors.update(state, 1, DT, now + 2);
    expect(materialOf(p, 'torso')).not.toBe(torsoBefore);
    expect(wornRarity(3, 5, 2)).toBe(3);
    for (let t = 0; t < 8; t += 0.3) expect(RAINBOW_CYCLE).toContain(wornRarity(7, t, 1));
    // 光轮：龙血没有，星陨 / 烬冠有。
    expect(partHidden(p, 'nimbus')).toBe(false);
    f.gear[2] = newItem(state, 'armor', 5);
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'nimbus')).toBe(true);
    f.gear[2] = newItem(state, 'armor', 6);
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'nimbus')).toBe(false);
    // 头盔：粗铁盔出现但没有盔缨，辉金盔有盔缨。
    f.gear[1] = newItem(state, 'helmet', 0);
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'helmet')).toBe(false);
    expect(partHidden(p, 'crest')).toBe(true);
    f.gear[1] = newItem(state, 'helmet', 4);
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'crest')).toBe(false);
    // 别人的外观不受影响。
    expect(partHidden(actors.fighters[1]!, 'helmet')).toBe(true);
  });

  it('死亡时装备进了遗物（gear 全空）：倒地动作期间外观保持死前的样子', () => {
    const { actors, materials, materialOf } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const f = state.fighters[1]!;
    const p = actors.fighters[1]!;
    f.gear[0] = newItem(state, 'weapon', 5);
    actors.update(state, 1, DT, 1);
    expect(materialOf(p, 'weapon')).toBe(materials.weapon[6]);
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    actors.update(state, 1, DT, 1 + DT);
    expect(materialOf(p, 'weapon')).toBe(materials.weapon[6]);
  });

  it('替换上更强的装备 / 升阶位：整个人鼓一下再弹回；战力没涨不鼓；跨大阶位鼓得更大更久', () => {
    const { world, actors } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const p = actors.fighters[0]!;
    // 0 号是主角，平时就比别人大（self-look.ts）；这里量的是“比平时又鼓了多少”。
    expect([SELF_LOOK.scale >= 1.2 && SELF_LOOK.scale <= 1.45, bodyScale(0), bodyScale(1)]).toEqual([true, SELF_LOOK.scale, 1]);
    const rootScale = () => world.get(p.root, Transform).unwrap().scale[0]! / SELF_LOOK.scale;
    const stats = state.fighters[0]!.stats;
    const replace = {
      type: 'loot-replace', fighterId: 0, sourceKind: 'loot', sourceId: 0, item: newItem(state, 'weapon', 2), replaced: null, expGained: 0, statsBefore: stats, statsAfter: stats,
    } as const;
    actors.onEvent({ ...replace, powerBefore: 300, powerAfter: 300 }, 5);
    actors.update(state, 1, DT, 5 + POWER_POP_SECONDS / 2);
    expect(rootScale()).toBeCloseTo(1, 6);
    // 自愿换上更差的（战力降了）也不鼓。
    actors.onEvent({ ...replace, powerBefore: 300, powerAfter: 280 }, 5.5);
    actors.update(state, 1, DT, 5.5 + POWER_POP_SECONDS / 2);
    expect(rootScale()).toBeCloseTo(1, 6);
    actors.onEvent({ ...replace, powerBefore: 300, powerAfter: 460 }, 6);
    actors.update(state, 1, DT, 6 + POWER_POP_SECONDS / 2);
    const gearPop = rootScale();
    expect(gearPop).toBeGreaterThan(1.08);
    actors.update(state, 1, DT, 6 + POWER_POP_SECONDS + 0.05);
    expect(rootScale()).toBeCloseTo(1, 6);
    // 升一个小阶段：和换装一样大；跨大阶位：更大，而且普通的已经弹回时它还没弹完。
    const realm = { type: 'realm-up', fighterId: 0, powerBefore: 460, powerAfter: 500, statsBefore: stats, statsAfter: stats, x: 0, z: 0 } as const;
    actors.onEvent({ ...realm, level: 1, major: false }, 8);
    actors.update(state, 1, DT, 8 + POWER_POP_SECONDS / 2);
    expect(rootScale()).toBeCloseTo(gearPop, 6);
    actors.onEvent({ ...realm, level: 3, major: true }, 10);
    actors.update(state, 1, DT, 10 + (POWER_POP_SECONDS * MAJOR_REALM_POP) / 2);
    expect(rootScale()).toBeGreaterThan(gearPop + 0.06);
    actors.update(state, 1, DT, 10 + POWER_POP_SECONDS + 0.05);
    expect(rootScale()).toBeGreaterThan(1.02);
    actors.update(state, 1, DT, 10 + POWER_POP_SECONDS * MAJOR_REALM_POP + 0.05);
    expect(rootScale()).toBeCloseTo(1, 6);
    expect(powerPopScale(-1)).toBe(1);
    expect(powerPopScale(POWER_POP_SECONDS)).toBe(1);
  });
});

describe('搜刮和眩晕的姿势（别人也看得出来）', () => {
  it('开着对比窗口：整个人蹲下去、上身前倾、双手前伸；关窗后站回来', () => {
    const { world, actors, pitchOf } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const f = state.fighters[3]!;
    const p = actors.fighters[3]!;
    const rootY = () => world.get(p.root, Transform).unwrap().pos[1]!;
    let now = 1;
    actors.update(state, 1, DT, now);
    const standing = rootY();
    const upright = pitchOf(p, 'torso');
    f.looting = { sourceKind: 'loot', sourceId: 0, itemUid: 1, windowOpenTick: 60, itemTick: 60, decideTick: 100, moveArmed: true, lastHitTick: -1, handled: 0 };
    for (let i = 0; i < 30; i += 1) actors.update(state, 1, DT, (now += DT));
    expect(rootY()).toBeLessThan(standing - 0.25);
    expect(pitchOf(p, 'torso')).toBeGreaterThan(upright + 0.4);
    expect(pitchOf(p, 'armL')).toBeLessThan(-0.6);
    expect(pitchOf(p, 'armR')).toBeLessThan(-0.6);
    // 别人不受影响。
    expect(world.get(actors.fighters[2]!.root, Transform).unwrap().pos[1]!).toBeCloseTo(actors.fighters[2]!.y, 6);
    f.looting = null;
    for (let i = 0; i < 40; i += 1) actors.update(state, 1, DT, (now += DT));
    expect(rootY()).toBeCloseTo(standing, 2);
    expect(pitchOf(p, 'torso')).toBeCloseTo(upright, 2);
  });

  it('眩晕：身体左右摇晃（根实体带侧倾），晕完站直', () => {
    const { world, actors } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const f = state.fighters[0]!;
    const p = actors.fighters[0]!;
    /** 根实体绕 Z 轴（侧倾）的分量大小：站直时为 0。 */
    const lean = () => {
      const q = world.get(p.root, Transform).unwrap().quat;
      const yawOnly = eulerQuat(0, p.yaw, 0);
      return Math.hypot(q[0]! - yawOnly[0], q[2]! - yawOnly[2]);
    };
    let now = 1;
    actors.update(state, 1, DT, now);
    expect(lean()).toBeCloseTo(0, 6);
    f.stunTicks = 36;
    let most = 0;
    for (let i = 0; i < 30; i += 1) {
      actors.update(state, 1, DT, (now += DT));
      most = Math.max(most, lean());
    }
    expect(most).toBeGreaterThan(0.05);
    f.stunTicks = 0;
    for (let i = 0; i < 40; i += 1) actors.update(state, 1, DT, (now += DT));
    expect(lean()).toBeLessThan(0.005);
  });
});

describe('队伍色', () => {
  it('8 个人的披风共用 1 个白材质，各队的颜色在各自的网格里：乘出来 = 披风原来的顶点色 × 那一队的颜色（float32 相乘，和以前每队一个材质逐位相同）', () => {
    const { world, assets, actors, materials, part, materialOf } = setup();
    actors.beginMatch(createMatch({ seed: 7 }));
    const kit = buildHumanoid().parts.find((p) => p.name === 'cape')!.kit;
    const values = (assets.read(materials.identity[0]! as never).unwrap() as { values: { baseColor?: number[]; roughness?: number; metallic?: number } }).values;
    expect([values.baseColor ?? [1, 1, 1, 1], values.roughness, values.metallic ?? 0]).toEqual([[1, 1, 1, 1], 0.85, 0]);
    const meshes = new Set<number>();
    actors.fighters.forEach((p, id) => {
      expect(materialOf(p, 'cape')).toBe(materials.identity[0]);
      const mesh = (world.get(part(p, 'cape'), MeshFilter).unwrap() as { assetHandle: number }).assetHandle;
      meshes.add(mesh);
      const got = [...(meshAttributeChannels(assets.read(mesh as never).unwrap() as never) as { color: Float32Array }).color];
      const team = [...hex(FIGHTER_COLORS[id]!), 1].map(Math.fround);
      expect(got).toEqual(kit.colors.map((c, i) => Math.fround(Math.fround(c) * team[i % 4]!)));
    });
    expect([actors.fighters.length, meshes.size]).toEqual([8, 8]);
  });
});

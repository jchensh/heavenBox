/**
 * 玩家木偶（ActorView）的测试：在没有渲染器的 World 里真的建出木偶，改模拟状态，读部件的 Transform / Visibility / 材质。
 * 覆盖：比赛结束后动作接着播完（亚军倒下并消失、冠军收剑、不原地小跑）；
 * 换装看得出来（材质、武器变大、肩甲和盔缨出现）；换上更强的装备时整个人鼓一下。
 */
import { MeshRenderer } from '@forgeax/engine/render';
import { Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { createMatch } from '../../sim/match.ts';
import type { MatchState } from '../../sim/types.ts';
import { ActorView, POWER_POP_SECONDS, powerPopScale } from '../actor-view.ts';
import { createMaterials } from '../materials.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';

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
  return { world, actors, materials, pitchOf, hidden, partHidden, scaleOf, materialOf };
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

  it('品质越高：武器越大、材质换成对应品质；绿甲长出肩甲，蓝盔长出盔缨', () => {
    const { actors, materials, partHidden, scaleOf, materialOf } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const f = state.fighters[0]!;
    const p = actors.fighters[0]!;
    let now = 1;
    const sizes: number[] = [];
    for (const rarity of [-1, 0, 1, 2, 3] as const) {
      f.gear[0] = rarity;
      actors.update(state, 1, DT, (now += DT));
      sizes.push(scaleOf(p, 'weapon'));
      expect(materialOf(p, 'weapon')).toBe(materials.weapon[rarity + 1]);
    }
    for (let i = 1; i < sizes.length; i += 1) expect(sizes[i]!).toBeGreaterThan(sizes[i - 1]! + 0.1);
    expect(sizes[4]! / sizes[1]!).toBeGreaterThan(1.4);
    // 白甲没有肩甲，绿甲有，紫甲的更大。
    f.gear[2] = 0;
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'pauldrons')).toBe(true);
    f.gear[2] = 1;
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'pauldrons')).toBe(false);
    const green = scaleOf(p, 'pauldrons');
    f.gear[2] = 3;
    actors.update(state, 1, DT, (now += DT));
    expect(scaleOf(p, 'pauldrons')).toBeGreaterThan(green + 0.2);
    expect(materialOf(p, 'torso')).toBe(materials.gear[4]);
    expect(materialOf(p, 'pauldrons')).toBe(materials.gear[4]);
    // 头盔：白盔出现但没有盔缨，蓝盔有盔缨。
    f.gear[1] = 0;
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'helmet')).toBe(false);
    expect(partHidden(p, 'crest')).toBe(true);
    f.gear[1] = 2;
    actors.update(state, 1, DT, (now += DT));
    expect(partHidden(p, 'crest')).toBe(false);
    // 别人的外观不受影响。
    expect(partHidden(actors.fighters[1]!, 'helmet')).toBe(true);
  });

  it('换上更强的装备：整个人鼓一下再弹回；没换上 / 战力没涨就不鼓', () => {
    const { world, actors } = setup();
    const state = createMatch({ seed: 7 });
    state.tick = 60;
    actors.beginMatch(state);
    const p = actors.fighters[0]!;
    const rootScale = () => world.get(p.root, Transform).unwrap().scale[0]!;
    const stats = state.fighters[0]!.stats;
    const pickup = { type: 'loot-pickup', lootId: 0, fighterId: 0, item: { slot: 'weapon', rarity: 2 }, replaced: -1, statsBefore: stats, statsAfter: stats } as const;
    actors.onEvent({ ...pickup, equipped: false, powerBefore: 300, powerAfter: 300 }, 5);
    actors.update(state, 1, DT, 5 + POWER_POP_SECONDS / 2);
    expect(rootScale()).toBeCloseTo(1, 6);
    actors.onEvent({ ...pickup, equipped: true, powerBefore: 300, powerAfter: 460 }, 6);
    actors.update(state, 1, DT, 6 + POWER_POP_SECONDS / 2);
    expect(rootScale()).toBeGreaterThan(1.2);
    actors.update(state, 1, DT, 6 + POWER_POP_SECONDS + 0.05);
    expect(rootScale()).toBeCloseTo(1, 6);
    expect(powerPopScale(-1)).toBe(1);
    expect(powerPopScale(POWER_POP_SECONDS)).toBe(1);
  });
});

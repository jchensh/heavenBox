/**
 * 职业的地面预警和赤潮的伤害范围（class-view.ts / class-patch.ts / class-looks.ts；技能特效在 class-ult.test.ts）：
 * 画出来的范围就是规则打得到的范围、贴着地形、跟着人走而方向不变、该收的时候都收、没有职业时什么都没有。画面上好不好看要真人看。
 */
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES, RARITY_COLORS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { skillConfig, skillReaches } from '../../sim/classes.ts';
import { createMatch } from '../../sim/match.ts';
import type { ClassSkillId, MatchState } from '../../sim/types.ts';
import { CAST_LOOK, castEdge, tidePaint } from '../class-looks.ts';
import { PATCH_COLS, PATCH_LIFT, PATCH_ROWS, type PatchField } from '../class-patch.ts';
import { type ClassAnchor, ClassView } from '../class-view.ts';
import { createMaterials, FIGHTER_COLORS } from '../materials.ts';
import { hex } from '../mesh-kit.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { createWorldField } from '../world-field.ts';
import { assetWorld } from './asset-world.ts';
import { covers, giveClass, isVisible, startCast, tones } from './class-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup(field: PatchField = createHeightField()) {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets), before = liveAssets(), count = materials.count;
  const view = new ClassView(world, assets, materials, field);
  const state = createMatch({ seed: 7 });
  state.tick = 600;
  cleanups.push(() => {
    view.dispose();
    expect(view.meshEntityCount).toBe(0);
    expect(liveAssets(), '收摊以后没有漏放的网格').toBe(before);
    expect(materials.count, '没有新建材质').toBe(count);
    materials.dispose();
    assets.dispose();
  });
  const anchors = (): ClassAnchor[] => state.fighters.map((f) => ({ x: f.x, y: field.sample(f.x, f.z), z: f.z, yaw: f.yaw, shown: f.alive }));
  /** 画一帧：规则刚走完这一步（lag = 0）。 */
  const draw = (now = 10): void => view.update(state, anchors(), now, state.tick / TICKS_PER_SECOND);
  return { world, assets, view, state, draw };
}

const HITTERS = CLASS_IDS.flatMap((id) => [CLASSES[id].q.id, CLASSES[id].ult.id]).filter((id) => skillConfig(id).shape.kind !== 'self');
const classWith = (skill: ClassSkillId) => CLASS_IDS.find((id) => CLASSES[id].q.id === skill || CLASSES[id].ult.id === skill)!;

describe('预警的范围 = 规则的判定范围', () => {
  it.each(HITTERS)('%s：随机取点，画着的地方打得到，没画的地方打不到（目标按一个点算）', (skill) => {
    const { view, state, draw } = setup();
    const f = giveClass(state.fighters[1]!, classWith(skill)), cfg = skillConfig(skill);
    let random = 12345, inside = 0;
    const roll = (): number => (random = (random * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const yaw of [0, 0.7, 2.9, -1.8]) {
      const dirX = Math.sin(yaw), dirZ = Math.cos(yaw);
      startCast(f, skill, dirX, dirZ, 0.4);
      draw();
      const patch = view.patchesOf(1)!.cast;
      expect(patch.shown).toBe(true);
      for (let i = 0; i < 400; i += 1) {
        const x = (roll() - 0.5) * 24, z = (roll() - 0.5) * 24;
        const near = (by: number): boolean => skillReaches(cfg, 0, 0, dirX, dirZ, x, z, by);
        // 边线上下 3 厘米以内不较真：圆是用折线画的。
        const hit = near(0);
        if (!hit && near(0.03)) continue;
        if (hit && [[0.03, 0], [-0.03, 0], [0, 0.03], [0, -0.03]].some(([dx, dz]) => !skillReaches(cfg, 0, 0, dirX, dirZ, x + dx!, z + dz!, 0))) continue;
        expect(covers(patch, x, z), `${skill} (${x.toFixed(2)}, ${z.toFixed(2)})`).toBe(hit);
        if (hit) inside += 1;
      }
    }
    expect(inside).toBeGreaterThan(20);
  });

  it('不打人的大招（长风、千雾）没有判定范围：只在脚边收一个淡淡的小圈，别人放的也不亮威胁边', () => {
    const { view, state, draw } = setup();
    for (const [i, skill] of [[1, 'long-gale'], [2, 'thousand-mist']] as const) startCast(giveClass(state.fighters[i]!, classWith(skill)), skill, 0, 1, 0.5);
    draw();
    for (const i of [1, 2]) {
      const patch = view.patchesOf(i)!.cast;
      expect(patch.shown).toBe(true);
      expect(covers(patch, 0, CAST_LOOK.selfRadius - 0.05)).toBe(true);
      expect(covers(patch, 0, CAST_LOOK.selfRadius + 0.05)).toBe(false);
      expect(Math.max(...tones(patch).map((t) => t.alpha))).toBeLessThan(CAST_LOOK.threat.solid[0]);
    }
  });
});

describe('看得清', () => {
  it('贴着地形：世界地图上随便挑 200 处放最大的圈，每个点都在地面以上，几乎没有地方被坡顶戳穿', () => {
    const field = createWorldField(), { view, state, draw } = setup(field);
    const f = giveClass(state.fighters[1]!, 'bloodpact');
    startCast(f, 'crimson-tide', 0, 1, 0.5);
    let poked = 0, total = 0;
    for (let k = 0; k < 200; k += 1) {
      const a = k * 2.399, r = 15 + 255 * ((k * 0.618) % 1);
      f.x = Math.sin(a) * r;
      f.z = Math.cos(a) * r;
      draw();
      const { positions: p } = view.patchesOf(1)!.cast, base = field.seen(f.x, f.z);
      const above = (x: number, y: number, z: number): number => base + y - field.seen(f.x + x, f.z + z);
      for (let i = 0; i < PATCH_ROWS * PATCH_COLS; i += 7) expect(above(p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!)).toBeCloseTo(PATCH_LIFT, 3);
      for (let row = 0; row + 1 < PATCH_ROWS; row += 1) {
        for (let col = 0; col + 1 < PATCH_COLS; col += 3) {
          const i = row * PATCH_COLS + col, j = i + PATCH_COLS + 1, mid = (c: number): number => (p[i * 3 + c]! + p[j * 3 + c]!) / 2;
          total += 1;
          if (above(mid(0), mid(1), mid(2)) < 0) poked += 1;
        }
      }
    }
    expect(poked / total).toBeLessThan(0.001);
  });

  it('别人的预警比自己的粗、亮、实，底下还压暗；大招比 Q 更粗更亮', () => {
    const { view, state, draw } = setup();
    const look = (id: number, skill: ClassSkillId) => {
      startCast(giveClass(state.fighters[id]!, classWith(skill)), skill, 0, 1, 0.5);
      draw();
      const all = tones(view.patchesOf(id)!.cast), solid = Math.max(...all.map((t) => t.alpha));
      return { solid, bright: Math.max(...all.filter((t) => t.alpha === solid).map((t) => t.bright)), dark: Math.max(0, ...all.filter((t) => t.bright < 0.05).map((t) => t.alpha)), edge: castEdge(id !== 0, skillConfig(skill).ult) };
    };
    const [enemyQ, enemyUlt, ownQ, ownUlt] = [look(1, 'verdict'), look(2, 'finale'), look(0, 'verdict'), look(0, 'finale')];
    for (const [enemy, own] of [[enemyQ, ownQ], [enemyUlt, ownUlt]] as const) {
      expect(enemy.edge).toBeGreaterThan(own.edge * 2);
      expect(enemy.bright).toBeGreaterThan(own.bright * 1.5);
      expect(enemy.solid).toBeGreaterThan(own.solid * 1.4);
      expect([enemy.dark > 0.35, own.dark]).toEqual([true, 0]);
    }
    for (const [q, ult] of [[enemyQ, enemyUlt], [ownQ, ownUlt]] as const) {
      expect(ult.edge).toBeGreaterThan(q.edge * 1.5);
      expect(ult.bright).toBeGreaterThan(q.bright);
      expect(ult.solid).toBeGreaterThan(q.solid);
    }
    // 敌人的边亮过泛光的线（1.1）；自己的 Q 不泛光。
    expect(enemyQ.bright).toBeGreaterThan(1.1);
    expect(ownQ.bright).toBeLessThan(1.1);
  });

  it('预警的颜色是没有色相的骨白和墨黑：比任何一种带颜色的品质色、队伍色都灰得多', () => {
    const { view, state, draw } = setup();
    startCast(giveClass(state.fighters[1]!, 'mist'), 'mist-blade', 0, 1, 0.5);
    draw();
    const colorful = (r: number, g: number, b: number): number => 1 - Math.min(r, g, b) / Math.max(r, g, b);
    const c = view.patchesOf(1)!.cast.colors;
    let most = 0;
    for (let i = 0; i < c.length; i += 4) most = Math.max(most, colorful(c[i]!, c[i + 1]!, c[i + 2]!));
    // 第 0 档（白）和第 7 档（烬冠的保底单色）本来就近乎无色，不比。
    for (const color of [...RARITY_COLORS.slice(1, 7), ...FIGHTER_COLORS]) expect(colorful(...hex(color)), color).toBeGreaterThan(most);
  });

  it('随进度填满：亮面从人往外推，前摇走完时推到头', () => {
    const { view, state, draw } = setup();
    const f = giveClass(state.fighters[1]!, 'cleaver'), { length } = skillConfig('finale').shape as { length: number };
    let last = -1;
    for (const done of [0, 0.25, 0.5, 0.75, 0.97]) {
      startCast(f, 'finale', 0, 1, done);
      draw();
      const patch = view.patchesOf(1)!.cast;
      // 中间那一行里，不暗的点最远到哪。
      const front = tones(patch).reduce((far, t, i) => (t.bright > 0.05 && t.bright < 1 && Math.abs(patch.positions[i * 3]!) < 0.9 ? Math.max(far, patch.positions[i * 3 + 2]!) : far), 0);
      expect(front).toBeGreaterThan(last);
      expect(Math.abs(front - done * length)).toBeLessThan(0.6);
      last = front;
    }
  });
});

describe('什么时候亮、什么时候收', () => {
  it('没有职业的对局：一个实体都不建', () => {
    const { view, state, draw } = setup();
    view.beginMatch(state);
    for (let i = 0; i < 5; i += 1) draw(i);
    expect([view.meshEntityCount, view.shown]).toEqual([0, { casts: 0, auras: 0, backs: 0 }]);
  });

  it('开始前摇就亮、跟着人走、方向不变；放出来、被打断、死了都收；换一局全收', () => {
    const { world, view, state, draw } = setup();
    const f = giveClass(state.fighters[1]!, 'cleaver');
    view.beginMatch(state);
    draw();
    expect(view.shown.casts).toBe(0);
    const begin = (): void => {
      view.onEvent(startCast(f, 'verdict', 1, 0, 0.2), 10, state);
      draw();
      expect(view.shown.casts).toBe(1);
    };
    begin();
    const patch = view.patchesOf(1)!.cast, at = (): number[] => [...world.get(patch.entity, Transform).unwrap().pos];
    const shape = [...patch.positions].filter((_, i) => i % 3 === 0);
    expect([at()[0], at()[2]]).toEqual([Math.fround(f.x), Math.fround(f.z)]);
    // 人走开、转身：预警跟着走，方向还是按下去那一刻的。
    f.x += 1.5;
    f.yaw += 2;
    draw();
    expect(at()[0]).toBeCloseTo(f.x, 4);
    expect([...patch.positions].filter((_, i) => i % 3 === 0)).toEqual(shape);
    // 放出来 / 被晕打断：规则清掉 cast。
    f.cls.cast = null;
    draw();
    expect([view.shown.casts, isVisible(world, patch.entity)]).toEqual([0, false]);
    begin();
    f.alive = false;
    draw();
    expect(view.shown.casts).toBe(0);
    f.alive = true;
    begin();
    // 同一批实体用到换局：不新建也不漏。
    const count = view.meshEntityCount;
    view.beginMatch(state);
    expect([view.shown.casts, view.meshEntityCount]).toEqual([0, count]);
    // 下一局没人有职业：实体全部还掉。
    state.fighters.forEach((each) => giveClass(each, null));
    view.beginMatch(state);
    expect(view.meshEntityCount).toBe(0);
  });

  it('比赛结束时还在前摇的（规则停住了，永远数不完）不留在地上', () => {
    const { view, state, draw } = setup();
    startCast(giveClass(state.fighters[2]!, 'gale'), 'skim', 0, 1);
    draw();
    expect(view.shown.casts).toBe(1);
    state.phase = 'finished';
    draw();
    expect(view.shown.casts).toBe(0);
  });

  it('8 个人一直放技能、开大：实体数从头到尾不变，不超过 24 个；加上特效画布（8 张）也在 45 个以内', () => {
    const { view, state, draw } = setup();
    state.fighters.forEach((f, i) => giveClass(f, CLASS_IDS[i % 4]!));
    const counts = new Set<number>();
    for (let k = 0; k < 40; k += 1) {
      state.fighters.forEach((f, i) => {
        const c = CLASSES[f.classId!];
        if ((k + i) % 3 === 0) f.cls.cast = null;
        else startCast(f, (k + i) % 2 === 0 ? c.q.id : c.ult.id, Math.sin(k), Math.cos(k), (k % 10) / 10);
        f.cls.tideTicks = f.classId === 'bloodpact' ? k * 6 : 0;
        f.cls.galeTicks = f.classId === 'gale' ? k * 6 : 0;
        f.cls.mistTicks = f.classId === 'mist' ? k * 3 : 0;
      });
      draw(k * 0.1);
      counts.add(view.meshEntityCount);
    }
    expect(counts.size).toBe(1);
    expect([...counts][0]).toBeLessThanOrEqual(24);
  });
});

describe('持续的圈', () => {
  const on = (state: MatchState, id: 'bloodpact' | 'gale' | 'mist', key: 'tideTicks' | 'galeTicks' | 'mistTicks', left: number) => {
    const f = state.fighters[1]!;
    if (f.classId !== id) giveClass(f, id);
    f.cls[key] = Math.round(left * TICKS_PER_SECOND);
  };

  it('赤潮：圈就是伤害范围，跟着人；时间一到就收', () => {
    const { view, state, draw } = setup();
    const { radius } = CLASSES.bloodpact.ult.shape as { radius: number };
    on(state, 'bloodpact', 'tideTicks', 2);
    draw();
    const { aura } = view.patchesOf(1)!;
    expect([covers(aura, radius - 0.05, 0), covers(aura, radius + 0.05, 0)]).toEqual([true, false]);
    // 圈里不挡东西：除了边线，最实的地方也过半透明。
    const inner = tones(aura).filter((_, i) => Math.hypot(aura.positions[i * 3]!, aura.positions[i * 3 + 2]!) < radius - 0.4);
    expect(Math.max(...inner.map((t) => t.alpha))).toBeLessThan(0.7);
    on(state, 'bloodpact', 'tideTicks', 0);
    draw();
    expect(view.shown.auras).toBe(0);
  });

  it('比赛结束时还开着赤潮：范围圈和特效不在一帧里灭，约半秒淡掉；没放完的预警马上收', () => {
    const { world, assets, view, state } = setup(), end = state.tick / TICKS_PER_SECOND;
    void world, assets;
    on(state, 'bloodpact', 'tideTicks', 2);
    startCast(giveClass(state.fighters[2]!, 'cleaver'), CLASSES.cleaver.q.id, 0, 1, 0.4);
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, yaw: f.yaw, shown: f.alive }));
    const ink = (afterEnd: number): number => {
      view.update(state, anchors, 10 + afterEnd, end + afterEnd);
      const { aura } = view.patchesOf(1)!;
      return aura.shown ? tones(aura).reduce((sum, t) => sum + t.alpha, 0) : 0;
    };
    const before = ink(0);
    expect(before).toBeGreaterThan(1);
    expect(view.shown.casts).toBe(1);
    state.phase = 'finished';
    const seen = [1 / 60, 0.1, 0.2, 0.3, 0.4].map(ink);
    expect(view.shown.casts).toBe(0);
    expect(seen[0]! / before).toBeGreaterThan(0.8);
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]!).toBeLessThanOrEqual(seen[i - 1]! + 1e-6);
    expect(ink(0.6)).toBe(0);
    expect(view.shown.auras).toBe(0);
  });
  it('赤潮放出来的第一帧，边线就是满的（第一跳伤害就在那一步）；里面的底色才慢慢铺开；快结束时一起淡掉', () => {
    const { durationSeconds } = CLASSES.bloodpact.ult, at = (inset: number, age: number): number => {
      const out: [number, number, number, number] = [0, 0, 0, 0];
      tidePaint(age, durationSeconds - age, true)({ inset, along: 3 } as Parameters<ReturnType<typeof tidePaint>>[0], out);
      return out[3];
    };
    expect([at(0.1, 0), at(0.1, 0.05)]).toEqual([at(0.1, 1), at(0.1, 1)]);
    expect(at(0.1, 0)).toBeGreaterThan(0.9);
    expect(at(2, 0)).toBe(0);
    expect(at(2, 0.2)).toBeGreaterThan(0.1);
    expect(at(0.1, durationSeconds - 0.1)).toBeLessThan(0.3);
  });

  it('长风和千雾不打人：没有圈，免得被当成要躲的范围（它们的样子归特效画）', () => {
    for (const [id, key] of [['mist', 'mistTicks'], ['gale', 'galeTicks']] as const) {
      const { view, state, draw } = setup();
      on(state, id, key, 1);
      draw();
      expect(view.shown.auras).toBe(0);
    }
  });
});

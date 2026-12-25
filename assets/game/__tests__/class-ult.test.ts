/**
 * 职业技能的特效（class-ult*.ts）：范围不骗人、节拍跟着规则、持续的从头到尾看得出、该收的都收；八个人一起放也不多建东西；只读规则状态。
 * 好不好看要截图看，这里守的是会出错的那些。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { skillConfig } from '../../sim/classes.ts';
import { createMatch } from '../../sim/match.ts';
import type { ClassId, ClassSkillId, Fighter, SimEvent } from '../../sim/types.ts';
import { TIDE_OUTRO, whirl } from '../class-ult-bloodpact.ts';
import { CANVAS_QUADS, UltCanvas } from '../class-ult-canvas.ts';
import { CRACK_SECONDS, finale, verdict } from '../class-ult-cleaver.ts';
import type { Act, Body } from '../class-ult-common.ts';
import { DECOYS, mistBlades } from '../class-ult-mist.ts';
import { setUltSheetSource } from '../class-ult-sheet.ts';
import { ClassUlts, CRACKS, ULT_FULL, ULT_REACH, type UltAnchor } from '../class-ult.ts';
import { createMaterials } from '../materials.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { createWorldField } from '../world-field.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass, release, startCast } from './class-fixtures.ts';
import { attackEvent } from './loot-fixtures.ts';
import { corners, memorySheetSource } from './ult-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  setUltSheetSource(null);
});
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** 一局 8 个人；每帧 1/60 秒：先走规则那边的步数，再画。 */
async function stage(ids: readonly (ClassId | null)[] = CLASS_IDS) {
  setUltSheetSource(memorySheetSource);
  const { world, assets, liveAssets } = assetWorld(), before = liveAssets(), field = createHeightField();
  const ults = new ClassUlts(world, assets, field), state = createMatch({ seed: 7 });
  state.tick = 600;
  state.fighters.forEach((f, i) => Object.assign(giveClass(f, ids[i % ids.length]!), { x: i * 3, z: 0 }));
  cleanups.push(() => {
    ults.dispose();
    expect(ults.meshEntityCount + ults.materialCount).toBe(0);
    expect(liveAssets(), '收摊以后没有漏放的网格、贴图和材质').toBe(before);
    assets.dispose();
  });
  let now = 10;
  const anchors = (): UltAnchor[] => state.fighters.map((f) => ({ x: f.x, y: field.sample(f.x, f.z), z: f.z, yaw: f.yaw, shown: f.alive }));
  const send = (...events: SimEvent[]): void => events.forEach((e) => ults.onEvent(e, now, state));
  /** 走 seconds 秒，每帧看一眼。 */
  const run = (seconds: number, look: (age: number) => void = () => {}, step: () => void = () => {}): void => {
    for (let i = 1; i <= Math.round(seconds * 60); i += 1) {
      now += 1 / 60;
      state.tick += 1;
      for (const f of state.fighters) for (const key of ['tideTicks', 'galeTicks', 'mistTicks'] as const) if (f.cls[key] > 0) f.cls[key] -= 1;
      step();
      ults.update(state, anchors(), now, 0);
      look(i / 60);
    }
  };
  ults.prepare(8);
  await settle();
  ults.prepare(8);
  run(0.1);
  return { ults, state, send, run, world, assets };
}
const ofClass = (skill: ClassSkillId): ClassId => CLASS_IDS.find((id) => CLASSES[id].q.id === skill || CLASSES[id].ult.id === skill)!;
/** 放一个技能；持续的把剩余步数也写上。 */
function cast(state: Awaited<ReturnType<typeof stage>>['state'], f: Fighter, skill: ClassSkillId): SimEvent {
  if (f.classId !== ofClass(skill)) giveClass(f, ofClass(skill));
  const event = release(state, f, skill), long = Math.round(skillConfig(skill).durationSeconds * TICKS_PER_SECOND);
  if (skill === 'crimson-tide') f.cls.tideTicks = long;
  if (skill === 'long-gale') f.cls.galeTicks = long;
  if (skill === 'thousand-mist') f.cls.mistTicks = long;
  return event;
}
/** 单独一张画布，直接量某一段的某一层。 */
function bare(field = createHeightField() as ConstructorParameters<typeof UltCanvas>[3]) {
  const { world, assets } = assetWorld(), materials = createMaterials(assets), canvas = new UltCanvas(world, assets, materials.glowSoft, field);
  cleanups.push(() => {
    canvas.dispose();
    materials.dispose();
    assets.dispose();
  });
  const body: Body = { id: 1, x: 0, y: canvas.ground(0, 0), z: 0, yaw: 0, scale: 1, moveX: 0, moveZ: 1, speed: 0, attackAge: 99, own: false };
  const draw = (act: Act, layer: 'ground' | 'air', age: number) => {
    canvas.begin(body.x, body.z);
    act(canvas, layer, age, body);
    canvas.end();
    return corners(canvas).filter((p) => p.alpha > 0.03);
  };
  return { canvas, body, draw };
}

describe('范围不骗人', () => {
  const cases: readonly (readonly [ClassSkillId, () => Act])[] = [['verdict', () => verdict(0, 0, 0, 1)], ['finale', () => finale(0, 0, 0, 1)], ['whirl', () => whirl(0, 0, 0)], ['mist-blade', () => mistBlades(0, 0, 0, 1)]];
  it.each(cases)('%s：贴地的那一层不超出判定范围，而且真的铺到了边', (skill, make) => {
    const { draw } = bare(), { shape } = skillConfig(skill), act = make();
    let far = 0;
    for (let age = 0; age < 2; age += 1 / 60) {
      const all = draw(act, 'ground', age);
      // 扇形里的雾团是方片，四个角比圆多出一块，图上那里是全透明的：按每片的中心量。
      const points = shape.kind !== 'fan' ? all : Array.from({ length: Math.floor(all.length / 4) }, (_, i) => ({ x: all.slice(i * 4, i * 4 + 4).reduce((sum, p) => sum + p.x / 4, 0), z: all.slice(i * 4, i * 4 + 4).reduce((sum, p) => sum + p.z / 4, 0) }));
      for (const p of points) {
        const over = shape.kind === 'line' ? Math.max(p.z - shape.length, Math.abs(p.x) - shape.width / 2, -p.z) : shape.kind === 'circle' || shape.kind === 'fan' ? Math.hypot(p.x, p.z) - shape.radius : 0;
        expect(over, `${skill} 第 ${age.toFixed(2)} 秒`).toBeLessThan(0.02);
        far = Math.max(far, Math.hypot(p.x, p.z));
      }
    }
    const reach = shape.kind === 'line' ? shape.length : (shape as { radius: number }).radius;
    expect(far).toBeGreaterThan(reach * 0.85);
  });

  it('终裁的剑影砸倒的那一刻，正好盖满 9 × 3 米的判定范围', () => {
    const { draw } = bare(), { length, width } = CLASSES.cleaver.ult.shape as { length: number; width: number }, act = finale(0, 0, 0, 1);
    const standing = draw(act, 'air', 0.001), lying = draw(act, 'air', 0.0801).filter((p) => p.alpha > 0.5);
    expect(Math.max(...standing.map((p) => p.y))).toBeGreaterThan(4);
    expect(Math.max(...lying.map((p) => p.z))).toBeCloseTo(length, 1);
    expect(Math.max(...lying.map((p) => p.x))).toBeCloseTo(width / 2, 1);
    expect(Math.min(...lying.map((p) => p.x))).toBeCloseTo(-width / 2, 1);
  });

  it('长风、千雾不打人：贴地的东西不出脚边（长风 1 米、千雾 2 米多一点），不会被当成要躲的圈', async () => {
    for (const [skill, most] of [['long-gale', 1.4], ['thousand-mist', 2.6]] as const) {
      const { ults, state, send, run } = await stage([null]);
      // 排在第 ULT_FULL 名以后的人只画贴地的那一层：借它单看这一层。
      state.fighters.forEach((f, i) => Object.assign(f, { x: i, z: 0 }));
      state.fighters.forEach((f) => send(cast(state, f, skill)));
      run(1, () => {
        const far = corners(ults.canvasOf(7)!).filter((p) => p.alpha > 0.03).map((p) => Math.hypot(p.x, p.z));
        expect(Math.max(0, ...far)).toBeLessThan(most * Math.SQRT2);
      });
    }
  });
});

describe('持续型大招', () => {
  it.each([['crimson-tide', TIDE_OUTRO], ['long-gale', 0.4], ['thousand-mist', 0.4]] as const)('%s：从头到尾每一帧都在；快结束时变淡；结束后 %s 秒内收干净', async (skill, outro) => {
    const { ults, state, send, run } = await stage([ofClass(skill)]), f = state.fighters[1]!, long = skillConfig(skill).durationSeconds;
    send(cast(state, f, skill));
    const canvas = ults.canvasOf(1)!, weight: number[] = [];
    run(long, () => {
      expect(canvas.shown).toBe(true);
      weight.push(corners(canvas).reduce((sum, p) => sum + p.alpha, 0));
    });
    const mean = (from: number, to: number): number => weight.slice(from * 60, to * 60).reduce((a, b) => a + b, 0) / ((to - from) * 60);
    expect(mean(long - 0.25, long - 0.05)).toBeLessThan(mean(long * 0.35, long * 0.35 + 0.5) * 0.9);
    run(0.1);
    expect(canvas.shown, '有收尾').toBe(true);
    run(outro + 0.2);
    expect(canvas.shown).toBe(false);
  });

  it('赤潮：每半秒一圈浪，从脚下推到边，共 8 圈', async () => {
    const { ults, state, send, run } = await stage(['bloodpact']), f = state.fighters[1]!;
    send(cast(state, f, 'crimson-tide'));
    let last = 9, waves = 0;
    run(4, () => {
      // 浪尖是整张画布上最高的那一圈。
      const all = corners(ults.canvasOf(1)!).filter((p) => p.alpha > 0.2), top = Math.max(...all.map((p) => p.y)), r = Math.hypot(...((p) => [p.x, p.z] as const)(all.find((p) => p.y === top)!));
      if (top > 0.3 && r < last - 2) waves += 1;
      if (top > 0.3) last = r;
    });
    expect(waves).toBe(8);
  });

  it('千雾：有人打空，最近的分身替他挡下、碎掉，一会儿再补上；赤潮：被打中的人身上飞出血珠', async () => {
    const { ults, state, send, run } = await stage(['mist']), f = state.fighters[1]!, enemy = state.fighters[2]!;
    send(cast(state, f, 'thousand-mist'));
    run(0.5);
    const before = ults.emitted, broken = (): number => (ults as unknown as { slots: { broken: number[] }[] }).slots[1]!.broken.filter((at) => at > 0).length;
    for (let i = 0; i < DECOYS; i += 1) send(attackEvent({ attackerKind: 'fighter', attackerId: enemy.id, targetKind: 'fighter', targetId: f.id, dodged: true, x: f.x, z: f.z }));
    expect([ults.emitted - before, broken()]).toEqual([DECOYS, DECOYS]);
    const tide = await stage(['bloodpact']);
    tide.send(cast(tide.state, tide.state.fighters[1]!, 'crimson-tide'));
    const count = tide.ults.emitted;
    tide.send(attackEvent({ attackerKind: 'fighter', attackerId: 1, targetKind: 'monster', targetId: 5, skill: true, x: 5, z: 2 }));
    expect(tide.ults.emitted).toBe(count + 1);
  });
});

describe('该收的都收', () => {
  it('前摇被打断：0.15 秒里散掉；放出来以后不留前摇', async () => {
    const { ults, state, run } = await stage(['cleaver']), f = state.fighters[1]!;
    startCast(f, 'finale', 0, 1, 0.6);
    run(0.1);
    expect(ults.canvasOf(1)!.shown).toBe(true);
    f.cls.cast = null;
    run(0.2);
    expect(ults.canvasOf(1)!.shown).toBe(false);
  });

  it('裁锋的裂缝同屏最多两道：再放一次，最老的那道马上收', async () => {
    const { ults, state, send, run } = await stage(['cleaver']);
    for (const id of [0, 1, 2]) {
      send(cast(state, state.fighters[id]!, 'finale'));
      run(0.3);
    }
    run(0.1);
    expect([0, 1, 2].map((id) => corners(ults.canvasOf(id)!).some((p) => p.alpha > 0.05))).toEqual([false, true, true]);
    expect(CRACKS).toBe(2);
    run(CRACK_SECONDS);
    expect(ults.shown).toBe(0);
  });

  it('人死了、比赛结束、换一局：持续的马上没；太远的不画', async () => {
    const { ults, state, send, run } = await stage(['bloodpact']), f = state.fighters[1]!, canvas = ults.canvasOf(1)!;
    send(cast(state, f, 'crimson-tide'));
    run(0.5);
    f.x = ULT_REACH + 1;
    run(0.05);
    expect(canvas.shown).toBe(false);
    f.x = 3;
    run(0.05);
    expect(canvas.shown).toBe(true);
    f.alive = false;
    run(0.05);
    expect(canvas.shown).toBe(false);
    f.alive = true;
    run(0.05);
    expect(canvas.shown).toBe(true);
    ults.reset();
    expect(ults.shown).toBe(0);
    state.phase = 'finished';
    run(0.05);
    expect(canvas.shown).toBe(false);
  });
});

describe('省', () => {
  it('八个人一直放技能、互相打：每人 1 个实体、一共 1 个材质，从头到尾不变；画布装得下，不新建资源；超过 5 个人时远的只画贴地的', async () => {
    const { ults, state, send, run, assets } = await stage(), made: string[] = [];
    for (const key of ['create', 'createOwned', 'copy'] as const) {
      const real = (assets[key] as (...a: unknown[]) => unknown).bind(assets);
      (assets as unknown as Record<string, unknown>)[key] = (...a: unknown[]) => (made.push(key), real(...a));
    }
    let most = 0, step = 0;
    run(12, () => {
      expect([ults.meshEntityCount, ults.materialCount]).toEqual([8, 1]);
      for (let i = 0; i < 8; i += 1) most = Math.max(most, ults.canvasOf(i)!.quads);
    }, () => {
      step += 1;
      state.fighters.forEach((f, i) => {
        const c = CLASSES[f.classId!], beat = (step + i * 7) % 90;
        if (beat === 20) startCast(f, step % 2 === 0 ? c.q.id : c.ult.id, 0, 1, 0.3);
        if (beat === 40) send(cast(state, f, (step >> 6) % 2 === 0 ? c.q.id : c.ult.id));
        if (beat === 60) send({ type: 'dash', fighterId: i, x: f.x, z: f.z });
        if (step % 15 === i) send(attackEvent({ attackerKind: 'fighter', attackerId: i, targetKind: 'fighter', targetId: (i + 1) % 8, skill: i % 2 === 0, combo: true, dodged: state.fighters[(i + 1) % 8]!.cls.mistTicks > 0, x: f.x + 2, z: f.z }));
      });
    });
    expect(made).toEqual([]);
    expect(most).toBeGreaterThan(200);
    expect(most).toBeLessThan(CANVAS_QUADS);
    for (let i = 0; i < 8; i += 1) expect(ults.canvasOf(i)!.dropped).toBe(0);
    // 分身和残影只画给近的几个人看。
    state.fighters.forEach((f) => send(cast(state, f, 'thousand-mist')));
    run(0.3);
    const tall = state.fighters.filter((f) => corners(ults.canvasOf(f.id)!).some((p) => p.alpha > 0.1 && p.y > 0.9)).length;
    expect(tall).toBe(ULT_FULL);
    console.log(`[特效] 最挤的一张画布用了 ${most} / ${CANVAS_QUADS} 个四边形`);
  });

  it('只读规则状态：画一整套，状态一个字不变', async () => {
    const { ults, state, send, run } = await stage();
    state.fighters.forEach((f) => send(cast(state, f, CLASSES[f.classId!].ult.id)));
    const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, yaw: 0, shown: true })), before = JSON.stringify(state.fighters);
    for (let i = 0; i < 60; i += 1) ults.update(state, anchors, 20 + i / 60, 0.5);
    expect(JSON.stringify(state.fighters)).toBe(before);
    run(0.1);
  });

  it('总图还没加载好、没人有职业：一个实体都不建', async () => {
    const { world, assets } = assetWorld(), ults = new ClassUlts(world, assets, createHeightField()), state = createMatch({ seed: 7 });
    expect([ults.meshEntityCount, ults.materialCount]).toEqual([0, 0]);
    setUltSheetSource(async () => ({ ok: false, error: 'x' }));
    ults.onEvent(release(state, state.fighters[0]!, 'finale'), 1, state);
    ults.update(state, [], 1, 0);
    expect(ults.meshEntityCount).toBe(0);
    ults.dispose();
    assets.dispose();
  });
});

it('贴着地形：世界地图上随便挑 60 处砸终裁，裂缝和刀光都在地面以上', () => {
  const field = createWorldField(), { canvas, body, draw } = bare(field);
  for (let k = 0; k < 60; k += 1) {
    const a = k * 2.399, r = 15 + 255 * ((k * 0.618) % 1);
    Object.assign(body, { x: Math.sin(a) * r, z: Math.cos(a) * r });
    const act = finale(body.x, body.z, Math.sin(k), Math.cos(k)), base = canvas.ground(body.x, body.z);
    for (const p of draw(act, 'ground', 0.12)) expect(base + p.y - canvas.ground(body.x + p.x, body.z + p.z)).toBeGreaterThan(0.1);
  }
});

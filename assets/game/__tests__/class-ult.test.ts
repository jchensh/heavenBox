/**
 * 职业技能的特效（class-ult*.ts）：范围不骗人、节拍跟着规则、持续的从头到尾看得出、该收的都收；八个人一起放也不多建东西；只读规则状态。
 * 好不好看要截图看，这里守的是会出错的那些。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES, TICKS_PER_SECOND } from '../../sim/config.ts';
import { skillConfig } from '../../sim/classes.ts';
import { createMatch } from '../../sim/match.ts';
import type { ClassId, ClassSkillId, Fighter, SimEvent } from '../../sim/types.ts';
import { bloodDash, tide, TIDE_OUTRO, tideOutro, tideWindup, whirl } from '../class-ult-bloodpact.ts';
import { CANVAS_QUADS, UltCanvas } from '../class-ult-canvas.ts';
import { CRACK_SECONDS, finale, finaleWindup, verdict } from '../class-ult-cleaver.ts';
import type { Act, Body } from '../class-ult-common.ts';
import { castStroke } from '../class-ult-edge.ts';
import { skim } from '../class-ult-gale.ts';
import { DECOYS, MIST_OUTRO, mistBlades, mistOutro, thousandMist } from '../class-ult-mist.ts';
import { CELLS, setUltSheetSource } from '../class-ult-sheet.ts';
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
  /** 这一帧铺的方片（血涡、雾团：四个角在图上是全透明的，要按“圆心 + 半径”量），和它们用掉的格子数。 */
  const discs: { x: number; z: number; radius: number }[] = [];
  const real = canvas.disc.bind(canvas), flat = new Set<number>();
  canvas.disc = (...a: Parameters<UltCanvas['disc']>): void => {
    const from = canvas.quads;
    discs.push({ x: a[1], z: a[2], radius: a[3] });
    real(...a);
    for (let i = from; i < canvas.quads; i += 1) flat.add(i);
  };
  const paint = (fill: () => void) => {
    discs.length = 0;
    flat.clear();
    canvas.begin(body.x, body.z);
    fill();
    canvas.end();
    return corners(canvas).filter((p) => p.alpha > 0.03);
  };
  const draw = (act: Act, layer: 'ground' | 'air', age: number) => paint(() => void act(canvas, layer, age, body));
  /** 方片以外的点。 */
  const lines = () => corners(canvas).filter((p, i) => p.alpha > 0.03 && !flat.has(Math.floor(i / 4)));
  return { canvas, body, draw, paint, discs, lines };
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

  it('赤潮：血涡、浪和边线都不超出 6 米；持续的 4 秒里，亮边线一直贴着判定范围的边——站在外面就是安全的', () => {
    const { canvas, body, paint, discs, lines } = bare(), { shape, durationSeconds } = CLASSES.bloodpact.ult, { radius } = shape as { radius: number };
    /** 量一帧：返回最靠外的亮线在几米。 */
    const measure = (fill: () => void, slack: number): number => {
      paint(fill);
      for (const d of discs) expect(Math.hypot(d.x, d.z) + d.radius).toBeLessThan(radius + 0.01);
      const points = lines().map((p) => ({ r: Math.hypot(p.x, p.z), ...p }));
      for (const p of points) expect(p.r).toBeLessThan(radius + slack);
      return Math.max(0, ...points.filter((p) => p.bright > 0.8 && p.alpha > 0.3).map((p) => p.r));
    };
    for (let age = 1 / 60; age < durationSeconds; age += 1 / 60) {
      const bright = measure(() => tide(canvas, 'ground', body, age, durationSeconds - age), 0.02);
      // 从放出来的第一帧起就在：第一跳伤害就在那一步（2026-12-28 以前边线要淡入 0.2 秒，预警一收，整个圈会灭掉一会儿）。
      if (age < durationSeconds - 0.95) expect(bright, `第 ${age.toFixed(2)} 秒`).toBeGreaterThan(radius * 0.96);
    }
    for (let k = 0; k <= 1; k += 1 / 30) {
      measure(() => tideWindup(canvas, 'ground', 0, 0, k), 0.06);
      measure(() => void tideOutro(canvas, 'ground', k * TIDE_OUTRO, body), 0.02);
    }
  });

  it('雾刃：落雾都在扇形的角度里；掠风斩：刀带跟着人铺，不超出路线的长和宽', () => {
    const { body, draw, discs } = bare(), fan = CLASSES.mist.q.shape as { halfAngleDegrees: number }, rush = CLASSES.gale.q.shape as { length: number; width: number };
    const blades = mistBlades(0, 0, 0, 1);
    let widest = 0;
    for (let age = 0; age < 2; age += 1 / 60) {
      draw(blades, 'ground', age);
      for (const d of discs) widest = Math.max(widest, Math.abs(Math.atan2(d.x, d.z)) * (180 / Math.PI));
    }
    expect(widest).toBeGreaterThan(fan.halfAngleDegrees * 0.4);
    expect(widest).toBeLessThan(fan.halfAngleDegrees + 0.1);
    const act = skim(0, 0, 0, 1);
    let far = 0;
    for (let age = 0; age < 0.7; age += 1 / 60) {
      body.z = Math.min(1, age / 0.2) * rush.length;
      // 画布的点是相对人站的地方。
      for (const p of draw(act, 'ground', age)) {
        expect(Math.abs(p.x)).toBeLessThan(rush.width / 2);
        far = Math.max(far, p.z + body.z);
      }
    }
    expect(far).toBeGreaterThan(rush.length * 0.9);
    expect(far).toBeLessThan(rush.length + 0.1);
  });

  it('预警边线上的职业笔触：自己放的、别人放的，都画在预警范围里面', () => {
    const { canvas, paint } = bare();
    for (const id of CLASS_IDS) for (const skill of [CLASSES[id].q.id, CLASSES[id].ult.id]) for (const threat of [false, true]) {
      const { shape } = skillConfig(skill), points = paint(() => castStroke(canvas, skill, 0, 0, 0, 1, 0.8, threat));
      for (const p of points) {
        if (shape.kind === 'line') expect(Math.max(p.z - shape.length, Math.abs(p.x) - shape.width / 2, -p.z), skill).toBeLessThan(0.02);
        if (shape.kind === 'circle' || shape.kind === 'fan') expect(Math.hypot(p.x, p.z), skill).toBeLessThan(shape.radius + 0.02);
        if (shape.kind === 'fan') expect(Math.abs(Math.atan2(p.x, p.z)) * (180 / Math.PI), skill).toBeLessThan(shape.halfAngleDegrees + 0.2);
      }
      if (skill === 'verdict' || skill === 'whirl' || skill === 'mist-blade') expect(points.length, skill).toBeGreaterThan(0);
    }
  });

  it('血影冲的血痕只抹到人真的冲到的地方：撞上石头停在 1 米，痕迹也停在 1 米；冲满了就铺满，冲完再走也不变长', () => {
    const { distance, durationSeconds } = CLASSES.bloodpact.dash;
    for (const [stop, least, most] of [[1, 0.5, 1.2], [99, distance * 0.93, distance + 0.1]] as const) {
      const { body, draw } = bare(), act = bloodDash(0, 0, 0, 1);
      let far = 0;
      for (let age = 0; age < 0.75; age += 1 / 60) {
        body.z = Math.min(stop, (age / durationSeconds) * distance);
        for (const p of draw(act, 'ground', age)) far = Math.max(far, p.z + body.z);
      }
      expect(far).toBeGreaterThan(least);
      // 冲完那 0.1 秒里还算在冲：人还能带出去一点。
      expect(far).toBeLessThan(most);
    }
  });

  it('终裁的剑影在前摇最后 0.08 秒砸倒：放出来结算的那一刻正好平躺、盖满 9 × 3 米的判定范围；砸之前立着停一口气，停 0.15 秒以上', () => {
    const { canvas, draw, paint } = bare(), { shape, windupSeconds } = CLASSES.cleaver.ult, { length, width } = shape as { length: number; width: number }, act = finale(0, 0, 0, 1);
    const wind = (left: number) => paint(() => finaleWindup(canvas, 'air', 0, 0, 0, 1, 1 - left / windupSeconds)), top = (points: readonly { y: number }[]): number => Math.max(...points.map((p) => p.y));
    // 前摇里：最后 0.08 秒以前剑立着；停的那一会儿高度不变。
    const still = [0.23, 0.2, 0.15, 0.1, 0.085].map((left) => top(wind(left)));
    expect(Math.min(...still)).toBeGreaterThan(4);
    expect(Math.max(...still) - Math.min(...still)).toBeLessThan(0.15);
    // 剑尖伸到前面几米：0.08 秒以前还没动，之后越来越快地往前倒。
    const ahead = [0.085, 0.06, 0.04, 0.02, 0].map((left) => Math.max(...wind(left).filter((p) => p.alpha > 0.6).map((p) => p.z)));
    expect(ahead[0]).toBeLessThan(1);
    for (let i = 1; i < ahead.length; i += 1) expect(ahead[i]!).toBeGreaterThan(ahead[i - 1]!);
    // 走完那一刻和放出来的第一帧：都已经躺平，剑一样长一样宽。
    for (const points of [wind(0), draw(act, 'air', 0)]) {
      const flat = points.filter((p) => p.alpha > 0.5);
      expect(top(flat)).toBeLessThan(0.5);
      expect(Math.max(...flat.map((p) => p.z))).toBeCloseTo(length, 1);
    }
    const lying = draw(act, 'air', 0).filter((p) => p.alpha > 0.5);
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

describe('放出来就有画面', () => {
  const ALL = CLASS_IDS.flatMap((id) => [CLASSES[id].q.id, CLASSES[id].ult.id]);
  it.each(ALL)('%s：放出来那个人的画布亮起来，有方向的朝着放的方向，演完自己收', async (skill) => {
    const { ults, state, send, run } = await stage([ofClass(skill)]), f = state.fighters[1]!, dir = { x: 0.6, z: 0.8 }, { shape, durationSeconds } = skillConfig(skill);
    // 掠风斩的刀带按人实际走到哪来画：放的时候让他沿着方向冲出去。
    const rush = shape.kind === 'rush' ? shape.length : 0, start = { x: f.x, z: f.z };
    send({ ...cast(state, f, skill), x: f.x, z: f.z, dirX: dir.x, dirZ: dir.z } as SimEvent);
    let lit = 0, ahead = 0, weight = 0, step = 0;
    run(0.45, () => {
      const seen = corners(ults.canvasOf(1)!).filter((p) => p.alpha > 0.1);
      lit += seen.length;
      for (const p of seen) {
        weight += p.alpha;
        ahead += p.alpha * ((p.x + f.x - start.x) * dir.x + (p.z + f.z - start.z) * dir.z);
      }
    }, () => {
      step += 1;
      const gone = rush * Math.min(1, step / 12);
      Object.assign(f, { x: start.x + dir.x * gone, z: start.z + dir.z * gone });
    });
    expect(lit).toBeGreaterThan(100);
    if (shape.kind === 'line' || shape.kind === 'fan' || shape.kind === 'rush') expect(ahead / weight).toBeGreaterThan(1.5);
    expect(state.fighters.filter((o) => o !== f && ults.canvasOf(o.id)!.shown)).toEqual([]);
    run(durationSeconds + CRACK_SECONDS + 1);
    expect(ults.shown).toBe(0);
  });

  it('冲刺的痕迹：血契、雾影各有一道，裁锋、逐风没有（通用的冲刺尘土归 fx.ts）；血契的从起点沿冲刺方向铺出去', async () => {
    const { ults, state, send, run } = await stage(), { distance, durationSeconds } = CLASSES.bloodpact.dash;
    for (const f of state.fighters.slice(0, 4)) {
      const before = ults.emitted;
      Object.assign(f, { dashDx: 0.6, dashDz: 0.8 });
      send({ type: 'dash', fighterId: f.id, x: f.x, z: f.z });
      expect(ults.emitted - before, f.classId!).toBe(f.classId === 'bloodpact' || f.classId === 'mist' ? 1 : 0);
    }
    const f = state.fighters.find((o) => o.classId === 'bloodpact')!, start = { x: f.x, z: f.z };
    let step = 0, far = 0, side = 0;
    run(durationSeconds + 0.05, () => {
      for (const p of corners(ults.canvasOf(f.id)!).filter((q) => q.alpha > 0.1)) {
        const x = p.x + f.x - start.x, z = p.z + f.z - start.z;
        far = Math.max(far, x * 0.6 + z * 0.8);
        side = Math.max(side, Math.abs(x * 0.8 - z * 0.6));
      }
    }, () => {
      step += 1;
      const gone = distance * Math.min(1, step / 60 / durationSeconds);
      Object.assign(f, { x: start.x + 0.6 * gone, z: start.z + 0.8 * gone });
    });
    expect(far).toBeGreaterThan(distance * 0.9);
    expect(side).toBeLessThan(1);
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

  it('赤潮结束：血涡从最后那么淡接着收，不在一帧里跳浓（自己的、别人的都是）', () => {
    const { canvas, body } = bare(), long = CLASSES.bloodpact.ult.durationSeconds;
    /** 血涡那张大圆图有多浓。 */
    const pool = (fill: () => void): number => {
      const seen: number[] = [], real = canvas.disc;
      canvas.disc = (...a: Parameters<UltCanvas['disc']>): void => void seen.push(a[7]);
      fill();
      canvas.disc = real;
      return seen[0]!;
    };
    for (const own of [true, false]) {
      const who = { ...body, own }, last = pool(() => tide(canvas, 'ground', who, long - 0.001, 0.001));
      let before = last;
      expect(last).toBeLessThan(0.5);
      for (let age = 0; age < TIDE_OUTRO; age += 1 / 60) {
        const at = pool(() => void tideOutro(canvas, 'ground', age, who));
        expect(Math.abs(at - before), `第 ${age.toFixed(3)} 秒`).toBeLessThan(0.2);
        before = at;
      }
      // 圈边滴的血和暗底也不在一帧里没掉：第一帧还和原来一样浓，0.1 秒以后没了。
      const edge = (fill: () => void): number => {
        const seen: number[] = [], real = canvas.ring;
        canvas.ring = (...a: Parameters<UltCanvas['ring']>): void => void (a[0] === CELLS.drip && seen.push(a[3][0]!.alpha));
        fill();
        canvas.ring = real;
        return seen[0] ?? 0;
      };
      /** 圈里那层暗底有多浓：从脚边 0.9 米铺到圈边的那一圈。 */
      const floor = (fill: () => void): number => {
        const seen: number[] = [], real = canvas.ring;
        canvas.ring = (...a: Parameters<UltCanvas['ring']>): void => void (a[3][0]!.r === 0.9 && seen.push(a[3].at(-1)!.alpha));
        fill();
        canvas.ring = real;
        return seen[0] ?? 0;
      };
      for (const [name, measure] of [['滴的血', edge], ['暗底', floor]] as const) {
        const [first, half, gone] = [0, 0.05, 0.11].map((age) => measure(() => void tideOutro(canvas, 'ground', age, who))), kept = measure(() => tide(canvas, 'ground', who, long - 0.001, 0.001));
        expect(kept, name).toBeGreaterThan(0.2);
        expect(first! / kept, name).toBeCloseTo(1, 1);
        expect(half! / first!, name).toBeCloseTo(0.5, 1);
        expect(gone, name).toBe(0);
      }
    }
  });

  it('千雾结束：分身和脚下的白圈从最后一帧的样子接着演——还亮着的留在原地，没亮的慢慢淡出来，碎着的不会凭空冒出来，白圈淡掉而不是一帧没了', () => {
    const { canvas, body } = bare(), long = CLASSES.mist.ult.durationSeconds;
    const look = (fill: () => void) => {
      const men: { x: number; z: number; alpha: number }[] = [], rings: number[] = [], { figure, ring } = canvas;
      canvas.figure = (...a: Parameters<UltCanvas['figure']>): void => void men.push({ x: a[1], z: a[3], alpha: a[6] });
      canvas.ring = (...a: Parameters<UltCanvas['ring']>): void => void rings.push(Math.max(...a[3].map((e) => e.alpha)));
      fill();
      Object.assign(canvas, { figure, ring });
      return { men: men.filter((m) => m.alpha > 0.01), ring: rings[0] ?? 0 };
    };
    for (const gone of [[], [0, 1, 2]] as const) {
      const broken = (i: number): boolean => (gone as readonly number[]).includes(i), act = mistOutro(broken);
      const last = look(() => thousandMist(canvas, 'air', body, long - 0.001, 0.001, broken)), first = look(() => void act(canvas, 'air', 0, body));
      expect(first.ring).toBeCloseTo(last.ring, 1);
      expect(first.men.length).toBe(last.men.length);
      first.men.forEach((m, i) => expect([m.x, m.z, m.alpha].map((v, k) => Math.abs(v - [last.men[i]!.x, last.men[i]!.z, last.men[i]!.alpha][k]!) < 0.05)).toEqual([true, true, true]));
      // 之后每一帧，最浓的那个分身和白圈都只变一点；0.07 秒以后三个都在，0.1 秒以后白圈没了。
      let before = { man: Math.max(0, ...first.men.map((m) => m.alpha)), ring: first.ring };
      for (let age = 1 / 60; age < MIST_OUTRO; age += 1 / 60) {
        const at = look(() => void act(canvas, 'air', age, body)), man = Math.max(0, ...at.men.map((m) => m.alpha));
        expect(Math.abs(man - before.man), `分身，第 ${age.toFixed(3)} 秒`).toBeLessThan(0.25);
        expect(Math.abs(at.ring - before.ring), `白圈，第 ${age.toFixed(3)} 秒`).toBeLessThan(0.15);
        if (age > 0.07 && age < 0.15) expect(at.men.length).toBe(DECOYS);
        if (age > 0.1) expect(at.ring).toBe(0);
        before = { man, ring: at.ring };
      }
    }
  });

  it('千雾结束那一刻碎着的分身：整套走下来也不会一帧冒出来（收尾要知道谁碎着）', async () => {
    /** 结束后第一帧，画布上最浓的分身有多浓。 */
    const first = async (shattered: boolean): Promise<number> => {
      const { ults, state, send, run } = await stage(['mist']), f = state.fighters[1]!, enemy = state.fighters[2]!, canvas = ults.canvasOf(1)!;
      const men: number[] = [], figure = canvas.figure.bind(canvas);
      canvas.figure = (...a: Parameters<UltCanvas['figure']>): void => {
        men.push(a[6]);
        figure(...a);
      };
      send(cast(state, f, 'thousand-mist'));
      run(CLASSES.mist.ult.durationSeconds - 0.25);
      // 替他挡的那个人影 0.17 秒就没了，补上要 0.35 秒：结束时正好碎着。
      if (shattered) for (let i = 0; i < DECOYS; i += 1) send(attackEvent({ attackerKind: 'fighter', attackerId: enemy.id, targetKind: 'fighter', targetId: f.id, dodged: true, x: f.x, z: f.z }));
      run(0.25 - 1 / 60);
      men.length = 0;
      run(1 / 60);
      expect(f.cls.mistTicks).toBe(0);
      return Math.max(0, ...men);
    };
    expect(await first(false)).toBeGreaterThan(0.3);
    expect(await first(true)).toBeLessThan(0.1);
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

describe('雾团不插进地里', () => {
  it('千雾脚下每一团雾，四个角都在地面以上：插进去会被地面切出一条直边', () => {
    const flat = { sample: () => 0 } as unknown as ConstructorParameters<typeof UltCanvas>[3], { canvas, body, paint } = bare(flat);
    let puffs = 0, lowest = Infinity;
    const real = canvas.sprite.bind(canvas);
    canvas.sprite = (...a: Parameters<UltCanvas['sprite']>): void => {
      const from = canvas.quads;
      real(...a);
      if (a[0] !== CELLS.fog0 && a[0] !== CELLS.fog1) return;
      puffs += canvas.quads - from;
      for (let i = from * 4; i < canvas.quads * 4; i += 1) lowest = Math.min(lowest, canvas.positions[i * 3 + 1]!);
    };
    for (let age = 0.1; age < 1.9; age += 0.1) paint(() => void thousandMist(canvas, 'air', body, age, 2 - age, () => false));
    expect(puffs).toBeGreaterThan(200);
    expect(lowest).toBeGreaterThan(-0.05);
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

/**
 * 风暴里的地面一定是暗的（storm-ground.ts）：不管人在圈外多远、圈还剩多大，镜头里看得到的、在风暴里的地面都要压暗；圈里的一点都不能暗。
 * 做法：用真的 CircleView 走，再把它那张网格取出来，一个点一个点地量“这里有没有被盖住、有多浓、是不是被地面戳穿”。
 */
import { MeshFilter } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { describe, expect, it } from 'vitest';
import { SHOWDOWN, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch, stepMatch } from '../../sim/index.ts';
import type { CircleState } from '../../sim/types.ts';
import { CircleView } from '../circle-view.ts';
import { createMaterials } from '../materials.ts';
import type { MeshKit } from '../mesh-kit.ts';
import { DEFAULT_DISTANCE, visibleGroundRadius } from '../royale-camera.ts';
import { StormGround } from '../storm-ground.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';

const field = createHeightField();
const circleOf = (radius: number, over: Partial<CircleState> = {}): CircleState => ({
  cx: 0, cz: 0, radius, fromRadius: radius, toRadius: radius, phase: 1, shrinking: false, ticksToNextChange: 100, damagePercentPerSecond: 1, ...over,
}) as CircleState;

/** 正在收的圈。 */
const closing = (radius: number): CircleState => circleOf(radius, { shrinking: true });

/** 一个真的 CircleView，外加“现在画出来的压暗地面”的探针。 */
function rig() {
  const { world, assets, liveAssets } = assetWorld();
  const before = liveAssets();
  const materials = createMaterials(assets);
  const view = new CircleView(world, assets, materials, field);
  /** (x, z) 处压暗多少（0 = 没压暗）。 */
  const shadeAt = (): ((x: number, z: number) => number) => {
    if (!view.edgeVisible) return () => 0;
    const kit = view.edgeKit!;
    const { pos, scale } = world.get(view.edgeEntity, Transform).unwrap() as unknown as { pos: number[]; scale: number[] };
    expect(world.get(view.edgeEntity, MeshFilter).unwrap()).toBeTruthy();
    return probe(kit, pos[0]!, pos[2]!, scale[0]!);
  };
  /** 只问一个点时用这个：不用先给三角形分格子，快得多。 */
  const shadeNow = (x: number, z: number): number => {
    if (!view.edgeVisible) return 0;
    const { pos, scale } = world.get(view.edgeEntity, Transform).unwrap() as unknown as { pos: number[]; scale: number[] };
    return probe(view.edgeKit!, pos[0]!, pos[2]!, scale[0]!, [x, z])(x, z);
  };
  return { view, shadeAt, shadeNow, dispose: () => { view.dispose(); materials.dispose(); expect(liveAssets()).toBe(before); } };
}

/** 把网格的三角形按平面格子分好，查一个点落在哪个三角形里。only = 只打算查这一个点，别处的三角形不用管。 */
function probe(kit: MeshKit, ox: number, oz: number, scale: number, only?: readonly [number, number]): (x: number, z: number) => number {
  const CELL = 6;
  const cells = new Map<string, number[]>();
  const px = (v: number) => kit.positions[v * 3]! * scale + ox, pz = (v: number) => kit.positions[v * 3 + 2]! * scale + oz;
  for (let t = 0; t < kit.indices.length; t += 3) {
    const a = kit.indices[t]!, b = kit.indices[t + 1]!, c = kit.indices[t + 2]!;
    // 三角形最长十来米，离得远的直接跳过
    if (only !== undefined && (Math.abs(px(a) - only[0]) > 16 || Math.abs(pz(a) - only[1]) > 16)) continue;
    const x0 = Math.floor(Math.min(px(a), px(b), px(c)) / CELL), x1 = Math.floor(Math.max(px(a), px(b), px(c)) / CELL);
    const z0 = Math.floor(Math.min(pz(a), pz(b), pz(c)) / CELL), z1 = Math.floor(Math.max(pz(a), pz(b), pz(c)) / CELL);
    for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
      const key = `${i},${j}`;
      const list = cells.get(key);
      if (list) list.push(t); else cells.set(key, [t]);
    }
  }
  return (x, z) => {
    let best = 0;
    for (const t of cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
      const [a, b, c] = [kit.indices[t]!, kit.indices[t + 1]!, kit.indices[t + 2]!];
      const d = (pz(b) - pz(c)) * (px(a) - px(c)) + (px(c) - px(b)) * (pz(a) - pz(c));
      if (Math.abs(d) < 1e-9) continue;
      const u = ((pz(b) - pz(c)) * (x - px(c)) + (px(c) - px(b)) * (z - pz(c))) / d;
      const v = ((pz(c) - pz(a)) * (x - px(c)) + (px(a) - px(c)) * (z - pz(c))) / d;
      const w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
      const y = u * kit.positions[a * 3 + 1]! + v * kit.positions[b * 3 + 1]! + w * kit.positions[c * 3 + 1]!;
      // 低于地面 = 被小土包戳穿，看不见
      if (y <= field.sample(x, z)) continue;
      best = Math.max(best, u * kit.colors[a * 4 + 3]! + v * kit.colors[b * 4 + 3]! + w * kit.colors[c * 4 + 3]!);
    }
    return best;
  };
}

/** 镜头焦点周围 range 米里的地面：在风暴里却没压暗的占几成；在圈里却被压暗的最浓多少。 */
function survey(shade: (x: number, z: number) => number, circle: CircleState, fx: number, fz: number, range: number) {
  let storm = 0, bright = 0, darkInside = 0;
  for (let i = -20; i <= 20; i++) for (let j = -20; j <= 20; j++) {
    const x = fx + (i / 20) * range + 0.13, z = fz + (j / 20) * range + 0.07;
    if (Math.hypot(x - fx, z - fz) > range || Math.hypot(x, z) > 298) continue;
    const out = Math.hypot(x - circle.cx, z - circle.cz) - circle.radius;
    if (out > 1) {
      storm++;
      if (shade(x, z) < 0.4) bright++;
    } else if (out < -2.7) darkInside = Math.max(darkInside, shade(x, z));
  }
  return { storm, bright: storm === 0 ? 0 : bright / storm, darkInside };
}

const NORMAL = visibleGroundRadius(DEFAULT_DISTANCE, 16 / 9);
/** 32:9 拉到最远时，左右最多看得到 57 米（EDGE_HALF_LENGTH 的注释；不含余量）。 */
const WIDEST = 57;

describe('风暴里的地面一定是暗的', () => {
  it('人在圈外多远都一样：0～200 米，16:9 默认镜头到 32:9 拉到最远', () => {
    const { view, shadeAt, dispose } = rig();
    for (const radius of [186, 90, 54, 18]) {
      for (const out of [2, 20, 40, 61, 63, 75, 90, 120, 200]) {
        if (radius + out > 295) continue;
        const circle = circleOf(radius);
        view.update(circle, 0, 0, radius + out);
        for (const range of [NORMAL, WIDEST]) {
          const s = survey(shadeAt(), circle, 0, radius + out, range);
          expect(s.storm).toBeGreaterThan(100);
          expect(s.bright, `圈 ${radius} 米、人在圈外 ${out} 米、看得到 ${range.toFixed(0)} 米`).toBeLessThan(0.03);
          expect(s.darkInside).toBe(0);
        }
      }
    }
    dispose();
  });

  it('在风暴深处走动（沿着圈跑、往外跑、往回跑）：每一刻身边都是暗的', () => {
    const { view, shadeAt, dispose } = rig();
    for (const radius of [120, 60, 30, 14]) {
      const circle = circleOf(radius);
      let worst = 0;
      // 绕着走一段弧，同时在圈外 5～100 米之间来回
      for (let i = 0; i < 240; i++) {
        const u = i * 0.012, r = radius + 52 - 47 * Math.cos(i / 24);
        const x = Math.sin(u) * r, z = Math.cos(u) * r;
        view.update(circle, 0, x, z);
        if (i % 5 === 0) worst = Math.max(worst, survey(shadeAt(), circle, x, z, WIDEST).bright);
      }
      expect(worst, `圈 ${radius} 米`).toBeLessThan(0.03);
    }
    dispose();
  });

  it('风暴合拢到 0：全图都是暗的，不管人站在哪', () => {
    const { view, shadeAt, dispose } = rig();
    for (const [x, z] of [[0, 0], [8, 0], [-15, 30], [120, -160]] as const) {
      const circle = circleOf(0);
      view.update(circle, 0, x, z);
      expect(survey(shadeAt(), circle, x, z, WIDEST).bright, `(${x}, ${z})`).toBeLessThan(0.03);
    }
    dispose();
  });

  it('圈在收的每一帧：往风暴深处看，超宽屏能看到的最远处（57 米）也是暗的，不会在重建前亮一下', () => {
    for (const fx of [15.9, 20, 31.9, 54]) {
      const { view, shadeNow, dispose } = rig();
      let worst = 1;
      for (let r = 27; r > 0.1; r -= 5 / 60) {
        view.update(closing(r), 0, fx, 0);
        if (fx > r) worst = Math.min(worst, shadeNow(fx + WIDEST, 0.01));
      }
      expect(worst, `人在 ${fx} 米`).toBeGreaterThan(0.4);
      dispose();
    }
  }, 60_000);

  it('以人为中心的那一整片：正中间没有漏一个小亮点', () => {
    const { view, shadeAt, dispose } = rig();
    const circle = circleOf(0);
    view.update(circle, 0, 10, 30);
    view.update(circle, 0, 13, 30);
    const shade = shadeAt();
    for (let dx = -0.1; dx <= 0.1; dx += 0.01) for (let dz = -0.1; dz <= 0.1; dz += 0.01) expect(shade(10 + dx, 30 + dz)).toBeGreaterThan(0.4);
    dispose();
  });

  it('最后合拢的全过程（每一帧都量）：画面边上不会提前变亮，也没有哪一帧空着', () => {
    // 人在圈里、一开始就在圈外不远、在圈外很远：超宽屏的角落都不能在重建前亮一下
    for (const fx of [6, 20, 54]) {
    const { view, shadeAt, dispose } = rig();
    const speed = SHOWDOWN.arenaRadius / SHOWDOWN.closeSeconds / TICKS_PER_SECOND;
    let worst = 0;
    for (let r = SHOWDOWN.arenaRadius, i = 0; r > -0.2; r -= speed, i++) {
      const circle = closing(Math.max(0, r));
      view.update(circle, i / 60, fx, -5);
      if (i % 13 === 0 || (r < 1 && i % 3 === 0)) worst = Math.max(worst, survey(shadeAt(), circle, fx, -5, WIDEST).bright);
    }
    expect(worst, `人在 ${fx} 米`).toBeLessThan(0.03);
    dispose();
    }
  }, 60_000);

  it('决战里站着不动的人：从风暴扫过到死，脚下一直是暗的（真的规则、每一帧）', () => {
    // [开始时的圈, 人站在哪]。后三处在坡上：以前就算离圈不远，地面也会每 0.2 秒闪一下（暗影跟着圈缩放时滑进坡里）。
    for (const [radius, px, pz] of [[186, 0, 150], [240, 0, 200], [135, 0, 110], [270, -248, 0], [270, 0, -241.9], [110, 77.2, 20.7]] as const) {
      const at = Math.hypot(px, pz);
      const state = createMatch({ seed: 11, humanCount: 8 });
      for (const m of state.monsters) m.alive = false;
      for (const f of state.fighters) f.alive = f.id < 2;
      state.circle.radius = radius;
      state.circle.fromRadius = radius;
      Object.assign(state.fighters[0]!, { x: px, z: pz });
      Object.assign(state.fighters[1]!, { x: 0, z: -5 });
      const { view, shadeAt, dispose } = rig();
      let inStorm = 0, deepest = 0, hidden = 0, worst = 0;
      while (state.phase === 'running' && state.fighters[0]!.alive) {
        stepMatch(state, []);
        view.update(state.circle, 0, px, pz);
        const out = at - state.circle.radius;
        if (out <= 0) continue;
        inStorm++;
        deepest = Math.max(deepest, out);
        if (!view.edgeVisible) hidden++;
        // 11 步一量：重建大约 12 步一次，错着量才碰得到“快要重建”的那几步
        if (inStorm % 11 === 0) worst = Math.max(worst, survey(shadeAt(), state.circle, px, pz, NORMAL).bright);
      }
      // 确实走到了以前会变亮的地方（62 米以外；离中心 80 米的那一处最深只到 62 米，它看的是坡）
      expect(deepest).toBeGreaterThan(at > 100 ? 75 : 60);
      expect(hidden, `圈 ${radius}、人在 (${px}, ${pz})`).toBe(0);
      expect(worst, `圈 ${radius}、人在 (${px}, ${pz})`).toBeLessThan(0.03);
      dispose();
    }
  }, 60_000);
});

describe('圈停住、人跑回来', () => {
  /** 人脚下的暗影离地多高（米）。 */
  const liftAt = (view: CircleView, scale: number, x: number, z: number): number => {
    const kit = view.edgeKit!;
    let best = Infinity, y = 0;
    for (let v = 0; v < kit.vertexCount; v++) {
      const vx = kit.positions[v * 3]! * scale, vz = kit.positions[v * 3 + 2]! * scale;
      const d = Math.hypot(vx - x, vz - z);
      if (d < best) [best, y] = [d, kit.positions[v * 3 + 1]! - field.sample(vx, vz)];
    }
    return y;
  };
  it('圈一停住，暗影就重新贴紧地面（只重建一次），不会悬在小腿上；再开始收又会抬起来', () => {
    for (const [x, z] of [[-35.2, 48.6], [-14.9, 63.3], [-43.3, 32.2]] as const) {
      const { view, dispose } = rig();
      for (let r = 40; r > 18; r -= 5 / 60) view.update(closing(r), 0, x, z);
      const moving = view.edgeRebuilds;
      for (let i = 0; i < 120; i++) view.update(circleOf(18.02), 0, x, z);
      expect(view.edgeRebuilds - moving).toBe(1);
      expect(liftAt(view, 1, x, z)).toBeCloseTo(0.18, 3);
      view.update(closing(17.98), 0, x, z);
      expect(view.edgeRebuilds - moving).toBe(2);
      dispose();
    }
  });
  it('从风暴 60 多米深处往回跑（圈停着、圈还在收两种）：坡上一直是暗的', () => {
    for (const [px, pz] of [[0, -1], [-1, 0]] as const) for (const start of [248, 249.9]) {
      const { view, shadeAt, dispose } = rig();
      let r = 240, at = start, worst = 0;
      for (let i = 0; at > 200; i++) {
        const moving = r > 186;
        if (moving) r = Math.max(186, r - 1.8 / 60);
        else at -= 7 / 60;
        const circle = moving ? closing(r) : circleOf(r);
        view.update(circle, 0, px * at, pz * at);
        if (at > r && at - r < 63 && (!moving ? i % 9 === 0 : i % 60 === 0)) worst = Math.max(worst, survey(shadeAt(), circle, px * at, pz * at, NORMAL).bright);
      }
      expect(worst, `从 ${start} 米往回跑`).toBeLessThan(0.03);
      // 圈还在收：站到 62 米深再往回跑。越过 60 米那条线的前后几帧最容易出错，逐帧量
      worst = 0;
      for (r = 240, at = start - 2; at > 195; ) {
        r = Math.max(18, r - 5 / 60);
        if (at - r > 62 || at < start - 2) at -= 7 / 60;
        view.update(closing(r), 0, px * at, pz * at);
        const depth = at - r;
        if (at < start - 2 && Math.abs(depth - 59.5) < 1) worst = Math.max(worst, survey(shadeAt(), closing(r), px * at, pz * at, NORMAL).bright);
      }
      expect(worst, '边收边跑').toBeLessThan(0.03);
      dispose();
    }
  }, 60_000);
  it('刚走出三十米左右的小圈：画面能越过圈看到对面，对面的风暴也是暗的', () => {
    const { view, shadeAt, dispose } = rig();
    for (const radius of [25, 28, 31, 34, 38]) for (const out of [0.5, 4, 10]) {
      const circle = circleOf(radius);
      view.update(circle, 0, radius + out, 0);
      const shade = shadeAt();
      // 32:9 拉到最远时的左右上角、和正左边
      for (const [dx, dz] of [[-56.7, 19.7], [56.7, 19.7], [-56, 0], [-50, -10]] as const) {
        const x = radius + out + dx, z = dz;
        if (Math.hypot(x, z) > radius + 1.5) expect(shade(x, z), `圈 ${radius}、圈外 ${out}、画面上 (${dx}, ${dz})`).toBeGreaterThan(0.4);
      }
    }
    dispose();
  });
});

describe('暗边跟着圈平滑地走', () => {
  /** 沿 +X 方向，暗影从哪里开始（离圆心多少米，透明度到 0.4）。 */
  const edgeAt = (shade: (x: number, z: number) => number, near: number): number => {
    for (let x = near - 1.6; x < near + 1.6; x += 0.01) if (shade(x, 0.001) >= 0.4) return x;
    return NaN;
  };
  it('人在圈里看最后合拢：暗边和圈线的距离一直不变，不会停一下、跳一下（雾墙是平滑的，两者不能错开）', () => {
    const { view, shadeAt, dispose } = rig();
    let low = Infinity, high = -Infinity;
    for (let r = 14; r > 2.5; r -= 1.2 / 60) {
      view.update(closing(r), 0, 2, 0);
      const offset = edgeAt(shadeAt(), r) - r;
      low = Math.min(low, offset);
      high = Math.max(high, offset);
    }
    expect(high - low).toBeLessThan(0.06);
    dispose();
  });
  it('人在圈外四五十米、超宽屏边上还看得到圈线：暗边一样跟着圈走', () => {
    const { view, shadeAt, dispose } = rig();
    let low = Infinity, high = -Infinity;
    for (let r = 85; r > 65; r -= 5 / 60) {
      view.update(closing(r), 0, 120, 0);
      const offset = edgeAt(shadeAt(), r) - r;
      low = Math.min(low, offset);
      high = Math.max(high, offset);
    }
    expect(high - low).toBeLessThan(0.1);
    dispose();
  });
});

describe('不多花、不乱动', () => {
  it('还在圈里的人：和以前一样，离圈 62 米以外就不画', () => {
    const { view, dispose } = rig();
    view.update(circleOf(200), 0, 0, 0);
    expect(view.edgeVisible).toBe(false);
    view.update(circleOf(200), 0, 0, 137);
    expect(view.edgeVisible).toBe(false);
    view.update(circleOf(200), 0, 0, 139);
    expect(view.edgeVisible).toBe(true);
    dispose();
  });

  it('站着不动、圈离得很远以后不再重建；来回踱步也不会一帧一建', () => {
    const { view, dispose } = rig();
    for (let r = 150; r > 60; r -= 5 / 60) {
      view.update(closing(r), 0, 0, 150);
    }
    const settled = view.edgeRebuilds;
    for (let r = 60; r > 18; r -= 5 / 60) view.update(closing(r), 0, 0, 150);
    expect(view.edgeRebuilds - settled).toBeLessThanOrEqual(1);
    // 在每一个会换档的距离上左右晃 1 米
    for (let out = 0; out <= 100; out += 4) {
      view.update(circleOf(90), 0, 0, 90 + out);
      const start = view.edgeRebuilds;
      for (let i = 0; i < 120; i++) view.update(circleOf(90), 0, 0, 90 + out + Math.sin(i / 3));
      expect(view.edgeRebuilds - start, `圈外 ${out} 米`).toBeLessThanOrEqual(1);
    }
    dispose();
  });

  it('网格最大也不超过一万两千个顶点：圈和人的位置挨个试一遍', () => {
    const { view, dispose } = rig();
    let most = 0;
    for (let r = 0; r <= 200; r += r < 30 ? 1.5 : 10) for (let out = 0; out <= 95; out += 4.5) {
      if (r + out > 298) continue;
      view.update(circleOf(r), 0, 0, r + out);
      most = Math.max(most, view.edgeKit!.vertexCount);
    }
    expect(most).toBeGreaterThan(4000);
    expect(most).toBeLessThan(12_000);
    dispose();
  });

  it('最后合拢时每秒重建不超过 6 次（圈越小越勤，平均下来）', () => {
    const { view, dispose } = rig();
    const start = view.edgeRebuilds;
    for (let i = 0; i <= SHOWDOWN.closeSeconds * 60; i++) view.update(closing(Math.max(0, SHOWDOWN.arenaRadius - (i * SHOWDOWN.arenaRadius) / (SHOWDOWN.closeSeconds * 60))), 0, 5, 0);
    expect((view.edgeRebuilds - start) / SHOWDOWN.closeSeconds).toBeLessThan(6);
    dispose();
  });

  it('实体一直放在圆心上：半透明的先后按实体位置排，压暗层跟着人跑的话，光柱和脚影的叠放会变', () => {
    const { world, assets } = assetWorld();
    const materials = createMaterials(assets);
    const ground = new StormGround(world, assets, materials.glowSoft, field);
    for (const [r, z] of [[90, 95], [90, 150], [90, 250], [0, 40]] as const) {
      ground.update(circleOf(r), 0, z);
      expect((world.get(ground.entity, Transform).unwrap() as unknown as { pos: ArrayLike<number> }).pos[2]).toBe(0);
    }
    ground.dispose();
    materials.dispose();
  });
});

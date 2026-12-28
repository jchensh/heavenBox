/**
 * 雾影的特效。同一句话：暗的雾，亮的边，忽有忽无。时间以放出来那一步为 0。
 *   雾刃（Q）   五片细长的菱形雾刃从左到右依次甩出去，到边就散，雾沉到地上在扇形里铺薄薄一层再退掉；中了减速的人脚踝缠一圈淡雾
 *   千雾（大招） 雾从脚边翻开到 2 米，一直翻滚、高不过膝盖；三个石板蓝灰的分身绕着他轮流闪；有人打空，最近的分身替他挡下、碎成菱形
 * 分身是气氛不是骗术：本尊始终是实心的，脚下还有一圈细的冷白光，真人在哪永远看得清（技能照样打得中他，对手得能瞄）。
 */
import { CLASSES } from '../sim/config.ts';
import { bladeAngle, BLADES, tipAt } from './blade-flight.ts';
import { TAU, TO_EYE, type UltCanvas } from './class-ult-canvas.ts';
import { type Act, type Body, clamp01, easeIn, easeOut, fogCell, type Layer, lerp, MIST, MIST_DARK, MIST_EDGE, rnd, smooth01, window01 } from './class-ult-common.ts';
import { type Cell, CELLS } from './class-ult-sheet.ts';
import { type Rgb, shade } from './mesh-kit.ts';

const FAN = CLASSES.mist.q.shape as { readonly radius: number; readonly halfAngleDegrees: number };
const HALF = (FAN.halfAngleDegrees * Math.PI) / 180;
/** 人影那一格有多大（米，方图的边长）：图里站着的人约占八成半高，俯视下来正好和真人一样高。 */
const FIGURE = 1.85;
/** 雾翻到多远、多高（米）；分身离他多远、每个亮多少秒、碎了以后多少秒补一个新的。 */
const MIST_REACH = 2, MIST_HIGH = 0.6, DECOY_AWAY = 1.1;
export const DECOYS = 3;
export const DECOY_REST = 0.35;
const DECOY_LIT = 0.28;
export const MIST_OUTRO = 0.4;
const MIST_ENDING = 0.6;
const GHOST: Rgb = shade(MIST_EDGE, 0.9);
const FOG_LIGHT: Rgb = shade(MIST, 2);
const SELF_EDGE: Rgb = shade(MIST_EDGE, 1.4);

/** 雾刃的前摇：两团雾往手边收。 */
export function bladeWindup(c: UltCanvas, layer: Layer, body: Body, dirX: number, dirZ: number, p: number): void {
  if (layer === 'ground') return;
  for (let i = 0; i < 6; i += 1) {
    const s = i % 2 === 0 ? 1 : -1, r = lerp(1.5, 0.55, easeIn(p)), side = s * r, fwd = 0.2 + 0.25 * rnd(i, 3) - 0.6 * (1 - p), px = body.x + fwd * dirX + side * dirZ, pz = body.z + fwd * dirZ - side * dirX;
    c.sprite(fogCell(i), px, body.y + lerp(0.25, 0.8, p), pz, 0.9, 0.7, i < 3 ? MIST_DARK : MIST, 0.6 * smooth01(p * 4), i * 1.1 + p * 2);
  }
}

/** 雾刃放出来：五片从左到右依次飞出去（怎么飞在 blade-flight.ts，命中的火花也照它算）。 */
export function mistBlades(x: number, z: number, dirX: number, dirZ: number): Act {
  const heading = Math.atan2(dirX, dirZ);
  return (c, layer, age) => {
    if (layer === 'ground') {
      // 散开的雾沉在扇形里。
      for (let i = 0; i < 11; i += 1) {
        const t = (age - 0.1 - 0.12 * rnd(i, 7)) / 0.75;
        if (t <= 0 || t >= 1) continue;
        const r = 1.4 + 3.7 * Math.sqrt(rnd(i, 8)), size = 1.35 * lerp(0.7, 1.15, t), room = Math.max(0.1, HALF - Math.asin(Math.min(1, (size * 0.75) / r))), a = heading + (rnd(i, 9) * 2 - 1) * room;
        const far = Math.min(r, FAN.radius - size);
        c.disc(fogCell(i % 3), x + Math.sin(a) * far, z + Math.cos(a) * far, size, i + t * 0.5, 3, i % 2 === 0 ? MIST : MIST_DARK, 0.6 * window01(t, 0, 0.2, 0.35, 1));
      }
    } else {
      for (let i = 0; i < BLADES.count; i += 1) {
        const t = (age - i * BLADES.apart) / BLADES.seconds;
        if (t <= 0) continue;
        // 从左到右（按他面朝的方向）；到边以后不再走，0.12 秒里散掉。
        const a = heading + bladeAngle(i), k = clamp01(t), dx = Math.sin(a), dz = Math.cos(a), out = clamp01((t - 1) / 0.6);
        if (out >= 1) continue;
        const tip = tipAt(k), long = Math.min(tip - 0.35, 2.5), half = 0.5 * (1 - 0.6 * out), sx = dz * half, sz = -dx * half;
        const point = (d: number, s: number): [number, number, number] => {
          const px = x + dx * d + sx * s, pz = z + dz * d + sz * s;
          return [px, c.ground(px, pz) + 0.55 - 0.35 * out, pz];
        };
        const mid = tip - long * 0.5, back = tip - long;
        c.sheet(CELLS.blade, point(back, -1), point(back, 1), point(mid, 1), point(mid, -1), MIST_EDGE, 0.95 * (1 - out), 0, 0.5);
        c.sheet(CELLS.blade, point(mid, -1), point(mid, 1), point(tip, 1), point(tip, -1), MIST_EDGE, 1 - out, 0.5, 1);
        // 前缘一条冷白边，暗的地方靠它看见。
        c.shard(x + dx * (tip - 0.62), c.ground(x + dx * tip, z + dz * tip) + 0.6, z + dz * (tip - 0.62), dx * 0.6, 0, dz * 0.6, 0.05, shade(MIST_EDGE, 1.7), 0.9 * (1 - out), 0.2);
      }
      // 到边碎成的小片往外溅一点点。
      for (let i = 0; i < 15; i += 1) {
        const t = (age - BLADES.seconds - Math.floor(i / 3) * BLADES.apart) / 0.28;
        if (t <= 0 || t >= 1) continue;
        const a = heading + bladeAngle(Math.floor(i / 3)) + (rnd(i, 15) - 0.5) * 0.3 * HALF, r = FAN.radius - 1.1 + 0.95 * easeOut(t) * rnd(i, 16), px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
        c.shard(px, c.ground(px, pz) + 0.5 - 0.35 * t, pz, Math.sin(a + 0.4) * 0.17, 0.06, Math.cos(a + 0.4) * 0.17, 0.055, i % 2 === 0 ? MIST_EDGE : MIST_DARK, 0.95 * (1 - t));
      }
    }
    return age < 1;
  };
}

/** 被雾刃减速的人脚踝上缠的一圈淡雾。where 每帧问一次他在哪；不在了（死了、减速没了）返回 null 就收。 */
export function ankleFog(where: () => { readonly x: number; readonly z: number } | null, seconds: number): Act {
  return (c, layer, age) => {
    const at = where();
    if (at === null || age >= seconds) return false;
    if (layer === 'ground') {
      const show = window01(age, 0.15, 0.35, seconds - 0.4, seconds);
      c.disc(CELLS.fog1, at.x, at.z, 0.95, age * 1.6, 3, MIST_DARK, 0.55 * show);
      c.disc(CELLS.fog2, at.x, at.z, 0.85, -age * 1.1 + 1, 3, FOG_LIGHT, 0.55 * show, 0.2);
    }
    return true;
  };
}

/** 雾团是朝着镜头立着的图，下面三成会插进地里、被切出一条直边：沿视线往镜头挪这么多米，画面上的位置和大小不变，只是不再插进去。 */
const PUFF_NEAR = 0.5;

/** 贴地翻滚的雾：reach = 铺到多远（米），strength = 多浓，drift = 整体往外流走多少米。 */
function ground(c: UltCanvas, layer: Layer, body: Body, age: number, reach: number, strength: number, drift: number): void {
  if (strength <= 0.01) return;
  if (layer === 'ground') {
    // 一片匀的暗底，压住下面的地面；翻滚的雾团在上面。
    c.disc(CELLS.soft, body.x, body.z, (reach + drift) * 1.12, 0, 6, MIST_DARK, 0.75 * strength);
    return;
  }
  // 从远到近画（近的盖住远的），每团自己慢慢鼓起来又塌下去。
  for (let i = 0; i < 16; i += 1) {
    const u = (i + 0.5) / 16, inner = i % 2 === 0, side = inner ? 1 : -1, a = Math.acos(2 * u - 1) * side + Math.sin(age * 1.1 + i) * 0.35, breathe = 0.5 + 0.5 * Math.sin(age * 3.4 + i * 2.4);
    const r = Math.max(0.3, (inner ? 0.86 : 0.7) * (reach - 0.35) * (0.9 + 0.1 * Math.sin(age * 2.3 + i * 1.9))) + drift, px = body.x + Math.sin(a) * r, pz = body.z + Math.cos(a) * r, size = 1.55 + 0.4 * breathe;
    c.sprite(i % 3 === 1 ? CELLS.fog1 : CELLS.fog0, px, c.ground(px, pz) + Math.min(MIST_HIGH - 0.3, 0.12 + 0.14 * breathe) + TO_EYE[1] * PUFF_NEAR, pz + TO_EYE[2] * PUFF_NEAR, size * 1.1, size, i % 3 === 0 ? FOG_LIGHT : MIST, (0.42 + 0.2 * breathe) * strength, 0.25 * Math.sin(age * 1.3 + i * 1.7), i % 4 < 2);
  }
}

/** 千雾的前摇：雾从斗篷的尖角往下淌，在脚边铺开。 */
export function mistWindup(c: UltCanvas, layer: Layer, body: Body, p: number): void {
  ground(c, layer, body, p * 0.6, lerp(0.5, 1.2, p), 0.8 * smooth01(p * 2), 0);
  if (layer === 'ground') return;
  for (let i = 0; i < 6; i += 1) {
    const t = clamp01(p * 1.3 - i * 0.05), a = (i / 6) * TAU + 0.4, r = lerp(0.4, 0.8, t) * body.scale;
    c.sprite(CELLS.fog2, body.x + Math.sin(a) * r, body.y + lerp(1.1, 0.25, easeIn(t)) * body.scale, body.z + Math.cos(a) * r, 0.6, 0.85, FOG_LIGHT, 0.55 * window01(t, 0, 0.2, 0.8, 1), a);
  }
}

/** 照他这一刻在做什么挑一张人影：出刀、跑、背对镜头、站着；面朝屏幕左边就翻过来。 */
function pose(body: Body, turn: number): { readonly cell: Cell; readonly mirror: boolean } {
  const facing = Math.sin(body.yaw), mirror = facing > 0;
  if (body.attackAge < 0.4) return { cell: CELLS.mistStrike, mirror };
  if (body.speed > 1.5) return { cell: CELLS.mistRun, mirror: Math.abs(body.moveX) > 0.3 ? body.moveX > 0 : mirror };
  return Math.abs(facing) < 0.5 && Math.cos(body.yaw) > 0 && turn % 2 === 0 ? { cell: CELLS.mistBack, mirror: false } : { cell: CELLS.mistStand, mirror };
}

/** 第 i 个分身第 turn 次亮起来时在哪个方位（弧度）：三个互隔 120 度，每亮一次换个角度。 */
const decoyAngle = (i: number, turn: number): number => (i / DECOYS) * TAU + turn * 0.9 + rnd(turn * DECOYS + i, 33) * 0.7;
/** 第 i 个分身现在是第几次亮、亮了几成。 */
function decoyPhase(i: number, age: number): { readonly turn: number; readonly lit: number } {
  const cycle = DECOY_LIT * 1.5, at = age + (i * cycle) / DECOYS, turn = Math.floor(at / cycle), t = (at - turn * cycle) / DECOY_LIT;
  return { turn, lit: window01(t, 0, 0.18, 0.75, 1) };
}
/** 快结束时，第 i 个分身的第 turn 次不亮（越闪越稀）。 */
const resting = (i: number, turn: number): boolean => (turn + i) % 2 === 0;
/** 第 i 个分身此刻站在哪（世界坐标）。 */
export function decoyAt(body: Body, i: number, age: number): { readonly x: number; readonly z: number } {
  const a = decoyAngle(i, decoyPhase(i, age).turn), r = DECOY_AWAY * body.scale;
  return { x: body.x + Math.sin(a) * r, z: body.z + Math.cos(a) * r };
}

/** 快结束时白圈和分身淡到几成。 */
const FAINT = 0.6;
/** 本尊脚下那圈细的冷白光。 */
function selfRing(c: UltCanvas, body: Body, alpha: number): void {
  const s = body.scale;
  c.ring(CELLS.solid, body.x, body.z, [{ r: 0.52 * s, lift: 0.3, color: SELF_EDGE, alpha: 0 }, { r: 0.555 * s, lift: 0.3, color: SELF_EDGE, alpha }, { r: 0.6 * s, lift: 0.3, color: SELF_EDGE, alpha: 0 }], 0, TAU, 28, 1);
}

/** 千雾持续的样子。broken(i) = 第 i 个分身碎了、还没补上。 */
export function thousandMist(c: UltCanvas, layer: Layer, body: Body, age: number, left: number, broken: (i: number) => boolean): void {
  const ending = smooth01(left / MIST_ENDING), open = lerp(1.2, MIST_REACH, easeOut(age / 0.18));
  ground(c, layer, body, age, open, lerp(0.55, 1, ending), 0);
  if (layer === 'ground') return;
  // 本尊脚下一圈细的冷白光：分身都没有，一眼认得出哪个是真人。
  const show = smooth01(age / 0.12) * lerp(FAINT, 1, ending), s = body.scale, self = pose(body, 1);
  selfRing(c, body, 0.9 * show);
  for (let i = 0; i < DECOYS; i += 1) {
    if (broken(i)) continue;
    const { turn, lit } = decoyPhase(i, age), at = decoyAt(body, i, age), look = turn % 2 === 1 ? pose(body, turn) : self;
    // 快结束时越闪越稀。
    if (left < MIST_ENDING && resting(i, turn)) continue;
    c.figure(look.cell, at.x, c.ground(at.x, at.z), at.z, FIGURE * s, GHOST, 0.85 * lit * show, look.mirror);
  }
}

/**
 * 千雾收尾：分身往本尊身上一合，雾贴地流走。broken(i) = 结束那一刻第 i 个分身碎着。
 * 全部从持续阶段最后一帧的样子接着演：还亮着的分身留在原地、原来那么浓，没亮的 0.07 秒里淡出来，再一起往里合；脚下的白圈 0.1 秒淡掉。
 */
export function mistOutro(broken: (i: number) => boolean): Act {
  const long = CLASSES.mist.ult.durationSeconds;
  const from = Array.from({ length: DECOYS }, (_, i) => {
    const { turn, lit } = decoyPhase(i, long);
    return { angle: decoyAngle(i, turn), turn, alpha: broken(i) || resting(i, turn) ? 0 : 0.85 * FAINT * lit };
  });
  return (c, layer, age, body) => {
    const t = clamp01(age / MIST_OUTRO);
    ground(c, layer, body, long + age, MIST_REACH, 0.55 * (1 - t), 1.1 * easeOut(t));
    if (layer === 'air') {
      selfRing(c, body, 0.9 * FAINT * (1 - clamp01(age / 0.1)));
      from.forEach(({ angle, turn, alpha }) => {
        const look = pose(body, turn % 2 === 1 ? turn : 1), r = DECOY_AWAY * body.scale * (1 - easeIn(t * 1.25)), px = body.x + Math.sin(angle) * r, pz = body.z + Math.cos(angle) * r;
        c.figure(look.cell, px, c.ground(px, pz), pz, FIGURE * body.scale, GHOST, lerp(alpha, 0.6, smooth01(age / 0.07)) * smooth01((1 - t * 1.25) * 3), look.mirror);
      });
    }
    return t < 1;
  };
}

/**
 * 有人打空：分身从 (x, z) 一下挡到攻击者和本尊中间，碎成几片菱形，朝攻击者身后飞散。(ax, az) = 攻击者在哪。
 * 雾步落空、平时闪开时的那一下也用它（从本尊身上出来）。
 */
export function shatter(x: number, z: number, ax: number, az: number, body: Body, seed: number): Act {
  const dx = ax - body.x, dz = az - body.z, long = Math.hypot(dx, dz) || 1, nx = dx / long, nz = dz / long, stop = Math.min(1, long * 0.5), sx = body.x + nx * stop, sz = body.z + nz * stop, scale = body.scale;
  return (c, layer, age) => {
    if (layer === 'air') {
      const leap = clamp01(age / 0.05), t = clamp01((age - 0.05) / 0.32), px = lerp(x, sx, leap), pz = lerp(z, sz, leap), y = c.ground(sx, sz);
      if (t < 0.35) c.figure(CELLS.mistStrike, px, c.ground(px, pz), pz, FIGURE * scale, GHOST, 0.9 * (1 - t / 0.35), nx > 0);
      for (let i = 0; i < 8 && t > 0 && t < 1; i += 1) {
        const fly = (0.6 + 2.6 * rnd(i, seed)) * easeOut(t), side = (rnd(i, seed + 1) - 0.5) * (0.5 + 1.6 * t), up = lerp(0.4 + 1.3 * rnd(i, seed + 2), 0.2, easeIn(t)) * scale;
        const qx = sx + nx * fly + nz * side, qz = sz + nz * fly - nx * side, tilt = (rnd(i, seed + 3) - 0.5) * 1.4, size = 0.34 * (0.7 + 0.6 * rnd(i, seed + 4));
        c.shard(qx, y + up, qz - 0.3, nx * size + nz * tilt * 0.2, tilt * 0.2, nz * size - nx * tilt * 0.2, size * 0.42, MIST_DARK, 0.9 * (1 - t));
        c.shard(qx, y + up, qz - 0.34, nx * size * 0.95 + nz * tilt * 0.2, tilt * 0.2, nz * size * 0.95 - nx * tilt * 0.2, size * 0.13, shade(MIST_EDGE, 1.5), 1 - t);
      }
      c.sprite(CELLS.fog2, sx, y + 0.6, sz, 1.5 + t, 1.1 + 0.6 * t, MIST, 0.5 * (1 - t) * leap, seed);
    }
    return age < 0.4;
  };
}

/** 雾步：起点留一个人影和一团雾，人影很快淡掉。 */
export function mistDash(x: number, z: number, body: Body): Act {
  const look = pose({ ...body, attackAge: 9, speed: 5 }, 1), scale = body.scale;
  return (c, layer, age) => {
    const t = clamp01(age / 0.8);
    if (layer === 'ground') c.disc(CELLS.fog1, x, z, lerp(0.9, 1.6, easeOut(t)), t, 5, MIST_DARK, 0.6 * (1 - t));
    else {
      if (t < 0.6) c.figure(look.cell, x, c.ground(x, z), z, FIGURE * scale, GHOST, 0.6 * (1 - t / 0.6), look.mirror);
      for (let i = 0; i < 4; i += 1) {
        const a = i * 1.7, r = 0.3 + 0.9 * easeOut(t), px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
        c.sprite(fogCell(i), px, c.ground(px, pz) + 0.3, pz, 1.2, 0.75, i % 2 === 0 ? FOG_LIGHT : MIST, 0.5 * (1 - t), a);
      }
    }
    return t < 1;
  };
}

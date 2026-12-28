/**
 * 逐风的特效。同一句话：细长的带子，不停。时间以放出来那一步为 0。
 *   掠风斩（Q）  人冲过去，腰高的地方留一条带点 S 形的青灰刀带，下面跟着一条暗影，身后三个残影；路两边的草屑往后外侧倒飞
 *   长风（大招） 两条细风带从脚边绕着人往上走，跑起来整个往身后倒；身后拖四个残影，每步踢起一撮草屑；快结束时风带变细变慢
 * 长风不打人，所以地上没有圈：起手那一下尘土也不超过 1.5 米，免得被当成伤害范围。
 * 带子是亮的，底下永远垫一条同形的暗影：黄草地上靠暗影看得见，暗树林里靠亮带子看得见。
 */
import { CLASS_MECHANICS, CLASSES } from '../sim/config.ts';
import { TAU, type UltCanvas } from './class-ult-canvas.ts';
import { type Act, type Body, clamp01, DUST, DUST_DARK, easeIn, easeOut, type Layer, lerp, puff, rnd, smooth01, straw, WIND, WIND_SHADE, window01 } from './class-ult-common.ts';
import { type Cell, CELLS } from './class-ult-sheet.ts';
import { type Rgb, shade } from './mesh-kit.ts';

const RUSH = CLASSES.gale.q.shape as { readonly length: number; readonly width: number };
const RUN = CLASS_MECHANICS.gust.skimSeconds;
/** 残影有多大（米，方图的边长）：图里的人连飘带一起占满一格。 */
const FIGURE = 2.55;
const EDGE: Rgb = shade(WIND, 1.25);
/** 带子正中的一道亮芯：远处全靠它认出“一条带子”。 */
const CORE: Rgb = shade(EDGE, 1.2);
/** 长风的风带：多高、下面和上面的半径、半宽（米）、走一趟多少秒、绕几圈；跑起来往后倒多少度；快结束前多少秒开始变细。 */
const COIL = { tall: 2.2, low: 0.95, high: 0.5, half: 0.3, lap: 0.6, turns: 1.35, lean: Math.tan((35 * Math.PI) / 180), ending: 0.7 } as const;
export const GALE_OUTRO = 0.4;
/** 残影：几个、隔多少秒。 */
export const ECHOES = 4;
export const ECHO_GAP = 0.08;
/** 跑多少秒踢一次草屑。 */
const STEP_SECONDS = 0.26;

/** 往 (dirX, dirZ) 跑的残影用哪张图、要不要左右翻。屏幕右 = 世界 -X。 */
function runCell(dirX: number, dirZ: number, dash: boolean): { readonly cell: Cell; readonly mirror: boolean } {
  if (Math.abs(dirX) > 0.55) return { cell: dash ? CELLS.galeDash : CELLS.galeSide, mirror: dirX > 0 };
  return { cell: dirZ > 0 ? CELLS.galeAway : CELLS.galeToward, mirror: false };
}

/** 一个残影：底下垫一个深的，亮的草地上靠它看得出人形。 */
function echo(c: UltCanvas, { cell, mirror }: ReturnType<typeof runCell>, x: number, z: number, scale: number, alpha: number): void {
  const y = c.ground(x, z);
  c.figure(cell, x + 0.05, y - 0.06, z, FIGURE * scale, WIND_SHADE, alpha * 0.85, mirror);
  c.figure(cell, x, y, z, FIGURE * scale, WIND, alpha, mirror);
}

/** 掠风斩的前摇：草屑在脚边打一个急转。 */
export function skimWindup(c: UltCanvas, layer: Layer, x: number, z: number, p: number): void {
  if (layer === 'ground') return;
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * TAU + p * 5, r = lerp(1.3, 0.55, p), px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
    straw(c, px, c.ground(px, pz) + 0.15 + 0.3 * rnd(i, 3), pz, a + 1.4, 0.24, 0.8 * smooth01(p * 4), i % 2 === 0 ? WIND : DUST_DARK);
  }
}

/** 掠风斩放出来。targets 不用：打中的人各有一道 cutMark。 */
export function skim(x: number, z: number, dirX: number, dirZ: number): Act {
  const pose = runCell(dirX, dirZ, true);
  let far = 0;
  return (c, layer, age, body) => {
    // 刀带的头跟着人走（路上被挡住就短一截），尾巴从起点开始追着他消失。
    const gone = clamp01(((body.x - x) * dirX + (body.z - z) * dirZ) / RUSH.length);
    if (age < RUN + 0.1) far = Math.max(far, Math.min(gone, clamp01(age / RUN) + 0.05));
    const tail = smooth01((age - 0.14) / 0.42) * far, long = far * RUSH.length;
    if (long > 0.3 && age < 0.62) {
      const band = (cell: Cell, offset: number, high: number, sway: number, half: number, color: Rgb, strength: number, cols: number): void =>
        c.ribbon(cell, cols, (k, out) => {
          const u = k * far, fwd = u * RUSH.length, bend = Math.sin(u * TAU * 0.95 + offset * 3) * sway, side = offset + bend;
          out.x = x + fwd * dirX + side * dirZ;
          out.z = z + fwd * dirZ - side * dirX;
          out.y = c.ground(out.x, out.z) + high;
          out.half = half * smooth01(k * 5) * (0.45 + 0.55 * smooth01((1 - k) * 8));
          out.u = u * 0.75 - age * 0.6;
          out.color = color;
          out.alpha = strength * smooth01((u - tail) * 7) * smooth01((0.62 - age) / 0.15);
        });
      if (layer === 'ground') {
        band(CELLS.wind, 0, 0.17, 0.3, 0.5, WIND_SHADE, 1, 18);
        band(CELLS.wind, 0.62, 0.17, 0.15, 0.24, WIND_SHADE, 0.7, 12);
        band(CELLS.wind, -0.62, 0.17, 0.15, 0.24, WIND_SHADE, 0.7, 12);
      } else {
        band(CELLS.wind, 0.6, 0.55, 0.16, 0.2, WIND, 0.85, 14);
        band(CELLS.wind, -0.6, 0.7, 0.16, 0.2, WIND, 0.85, 14);
        band(CELLS.wind, 0, 0.95, 0.3, 0.46, EDGE, 1, 22);
        band(CELLS.solid, 0, 0.95, 0.3, 0.045, shade(EDGE, 1.3), 0.95, 22);
      }
    }
    if (layer === 'air') {
      // 三个残影：人经过那里时留下，再淡掉。
      for (let i = 0; i < 3; i += 1) {
        const at = 0.16 + i * 0.27, t = (age - at * RUN) / 0.36;
        if (t <= 0 || t >= 1 || at > far + 0.05) continue;
        const px = x + at * RUSH.length * dirX, pz = z + at * RUSH.length * dirZ;
        echo(c, pose, px, pz, body.scale, (0.45 + 0.1 * i) * (1 - t));
      }
      // 路两边的草屑往后外侧倒飞。
      const heading = Math.atan2(dirX, dirZ);
      for (let i = 0; i < 20; i += 1) {
        const u = rnd(i, 11) * far, t = (age - u * RUN - 0.02) / (0.35 + 0.2 * rnd(i, 12));
        if (t <= 0 || t >= 1) continue;
        const s = i % 2 === 0 ? 1 : -1, side = s * (0.45 + 1.0 * easeOut(t) * (0.6 + 0.5 * rnd(i, 13))), fwd = u * RUSH.length - 1.3 * easeOut(t);
        const px = x + fwd * dirX + side * dirZ, pz = z + fwd * dirZ - side * dirX;
        straw(c, px, c.ground(px, pz) + 0.15 + 0.9 * Math.sin(t * Math.PI) * rnd(i, 14), pz, heading + Math.PI - s * 0.7 + t * 2, 0.26, 0.95 * (1 - t), i % 3 === 0 ? DUST_DARK : i % 3 === 1 ? DUST : WIND);
      }
      // 停下的那一刻，飘带往前一甩：两片羽形的光片飞出去。
      for (let i = 0; i < 2; i += 1) {
        const t = (age - RUN) / 0.3;
        if (t <= 0 || t >= 1) continue;
        const s = i === 0 ? 1 : -1, fwd = long + 0.3 + 1.6 * easeOut(t), side = s * (0.35 + 0.5 * t), px = x + fwd * dirX + side * dirZ, pz = z + fwd * dirZ - side * dirX;
        c.shard(px, c.ground(px, pz) + 1.1 + 0.2 * t, pz, dirX * 0.5 + dirZ * s * 0.12, 0.05, dirZ * 0.5 - dirX * s * 0.12, 0.09, EDGE, 0.95 * (1 - t), 0.1);
      }
    }
    return age < 0.7;
  };
}

/** 掠过去时划在一个人身上的斩痕：顺着前进方向，细长的一道。 */
export function cutMark(x: number, y: number, z: number, dirX: number, dirZ: number, wait: number): Act {
  return (c, layer, age) => {
    const t = (age - wait) / 0.26;
    if (layer === 'air' && t > 0 && t < 1) {
      const long = 1.35 * easeOut(t * 3), thin = 0.1 * (1 - easeIn(t));
      c.shard(x, y, z - 0.45, dirX * long * 1.05, 0.1, dirZ * long * 1.05, thin * 2.1, WIND_SHADE, 0.6 * (1 - t));
      c.shard(x, y, z - 0.5, dirX * long, 0.1, dirZ * long, thin, shade(EDGE, 1.35), 1 - t * t);
    }
    return t < 1;
  };
}

/** 长风里每次必定连击的那一下：目标身上两道平行的细弧，间隔 0.06 秒，像同一把刀划了两次。 */
export function doubleCut(x: number, y: number, z: number, dirX: number, dirZ: number): Act {
  return (c, layer, age) => {
    if (layer === 'air') {
      for (let i = 0; i < 2; i += 1) {
        const t = (age - i * 0.06) / 0.24;
        if (t <= 0 || t >= 1) continue;
        const s = (i === 0 ? 1 : -1) * 0.16, open = easeOut(t * 2.5);
        for (const [color, half, alpha] of [[WIND_SHADE, 0.13, 0.55], [shade(EDGE, 1.35), 0.06, 1]] as const) {
          c.ribbon(CELLS.solid, 8, (k, out) => {
            const a = (k - 0.5) * 2.1 * open, r = 0.95;
            out.x = x - dirX * (0.55 + s) + dirX * r * Math.cos(a) + dirZ * r * Math.sin(a);
            out.z = z - 0.45 - dirZ * (0.55 + s) + dirZ * r * Math.cos(a) - dirX * r * Math.sin(a);
            out.y = y + s + Math.sin(a) * 0.35;
            out.half = half * Math.sin(k * Math.PI) * (1 - t * 0.7);
            out.u = k;
            out.color = color;
            out.alpha = alpha * (1 - t * t);
          });
        }
      }
    }
    return age < 0.32;
  };
}

/** 长风的前摇：草屑贴着地绕脚踝打转，越转越小。 */
export function galeWindup(c: UltCanvas, layer: Layer, body: Body, p: number): void {
  if (layer === 'ground') return;
  for (let i = 0; i < 14; i += 1) {
    const r = lerp(1.35, 0.35, easeIn(p)) * body.scale * (0.75 + 0.5 * rnd(i, 21)), a = (i / 14) * TAU + p * p * 9, px = body.x + Math.sin(a) * r, pz = body.z + Math.cos(a) * r;
    straw(c, px, c.ground(px, pz) + 0.15 + 0.25 * rnd(i, 22) * p, pz, a + Math.PI / 2, 0.24, 0.9 * smooth01(p * 4), i % 3 === 0 ? WIND : i % 3 === 1 ? DUST_DARK : DUST);
  }
}

/** 长风放出来那一下：脚下推开一圈尘土，不超过 1.5 米。 */
export function galeBurst(x: number, z: number): Act {
  return (c, layer, age) => {
    const t = clamp01(age / 0.4);
    if (layer === 'air') {
      for (let i = 0; i < 9; i += 1) {
        const a = (i / 9) * TAU + 0.3 * rnd(i, 31), r = lerp(0.35, 1.25, easeOut(t));
        puff(c, i, x + Math.sin(a) * r, z + Math.cos(a) * r, 0.15, lerp(0.4, 0.8, t), i % 3 === 0 ? DUST_DARK : DUST, 0.7 * (1 - t));
      }
      for (let i = 0; i < 10; i += 1) {
        const a = (i / 10) * TAU, r = lerp(0.3, 1.45, easeOut(t)), px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
        straw(c, px, c.ground(px, pz) + 0.2 + 0.6 * Math.sin(t * Math.PI) * rnd(i, 32), pz, a, 0.26, 1 - t, i % 2 === 0 ? WIND : DUST_DARK);
      }
    }
    return t < 1;
  };
}

/** 一条绕着人往上走的风带。phase = 从哪个角度开始，grow = 0～1 露出来几成（从下往上），slip = 整条往上飘走多少米，thin = 变细到几成。 */
function coil(c: UltCanvas, body: Body, phase: number, spin: number, flow: number, thin: number, strength: number, slip: number, part: 'shadow' | 'band' | 'core'): void {
  const s = body.scale, run = clamp01(body.speed / 5), shadow = part === 'shadow', half = COIL.half * thin * s * (shadow ? 1.15 : part === 'core' ? 0.13 : 1);
  c.ribbon(part === 'band' ? CELLS.wind : CELLS.solid, 26, (k, out) => {
    const high = (k * COIL.tall + slip) * s, r = lerp(COIL.low, COIL.high, k) * s * (1 + 0.25 * slip), a = phase + spin + k * COIL.turns * TAU, back = high * COIL.lean * run + 0.25 * run * k * s;
    out.x = body.x + Math.sin(a) * r - body.moveX * back;
    out.z = body.z + Math.cos(a) * r - body.moveZ * back;
    out.y = body.y + 0.12 + high * (1 - 0.18 * run) - (shadow ? 0.12 : 0);
    out.half = half * smooth01(k * 5) * smooth01((1 - k) * 4 + 0.05);
    out.u = part === 'band' ? k * 0.7 - flow : k;
    out.color = shadow ? WIND_SHADE : part === 'core' ? CORE : EDGE;
    // 绕到人背后的那半圈淡一点，前后分得开；一道亮斑每 0.6 秒从脚边跑到头顶。
    const front = 0.6 + 0.4 * -Math.cos(a), sweep = 0.72 + 0.28 * Math.cos((k - flow * 1.4) * TAU);
    out.alpha = strength * front * sweep * smooth01(k * 6) * smooth01((1 - k) * 5);
  });
}

/** 长风持续的样子。where(seconds) = 多少秒以前他在哪（残影用），没有返回 null。 */
export function gale(c: UltCanvas, layer: Layer, body: Body, age: number, left: number, where: (seconds: number) => { readonly x: number; readonly z: number } | null): void {
  const show = smooth01(age / 0.25), ending = smooth01(left / COIL.ending), thin = lerp(0.35, 1, ending) * show, spin = -age * (TAU / COIL.lap) * 0.28 * lerp(0.5, 1, ending), flow = age / (COIL.lap * 1.4);
  if (layer === 'ground') {
    // 脚边一小团暗影，说明风是从这儿起的；不到半米，不会被当成范围。
    c.disc(CELLS.soft, body.x, body.z, 0.95 * body.scale, 0, 4, WIND_SHADE, 0.4 * show * ending);
    return;
  }
  const running = clamp01((body.speed - 1.5) / 3), pose = runCell(body.moveX, body.moveZ, false);
  if (running > 0) {
    for (let i = ECHOES; i >= 1; i -= 1) {
      const at = where(i * ECHO_GAP);
      if (at === null || Math.hypot(at.x - body.x, at.z - body.z) < 0.25) continue;
      echo(c, pose, at.x, at.z + 0.05 * i, body.scale, 0.5 * (1 - (i - 1) / ECHOES) * running * show * lerp(0.4, 1, ending));
    }
    for (let i = 0; i < 9; i += 1) {
      const step = Math.floor(i / 3), t = ((age + step * STEP_SECONDS) % (STEP_SECONDS * 3)) / (STEP_SECONDS * 3), was = where(t * STEP_SECONDS * 3);
      if (was === null) continue;
      const s = step % 2 === 0 ? 0.25 : -0.25, px = was.x + body.moveZ * s - body.moveX * 0.5 * t + (rnd(i, 41) - 0.5) * 0.7 * t, pz = was.z - body.moveX * s - body.moveZ * 0.5 * t + (rnd(i, 42) - 0.5) * 0.7 * t;
      straw(c, px, c.ground(px, pz) + 0.1 + 0.7 * Math.sin(t * Math.PI) * (0.5 + rnd(i, 43)), pz, i * 2.1 + t * 4, 0.24, 0.95 * (1 - t) * running, i % 2 === 0 ? DUST_DARK : DUST);
    }
  }
  for (const phase of [0, Math.PI]) {
    const strength = show * lerp(0.6, 1, ending);
    coil(c, body, phase, spin, flow, thin, 0.42 * strength, 0, 'shadow');
    coil(c, body, phase, spin, flow, thin, 0.95 * strength, 0, 'band');
    coil(c, body, phase, spin, flow, thin, 0.95 * strength, 0, 'core');
  }
}

/** 长风收尾：带子从头顶飘走，草屑落下来。 */
export const galeOutro: Act = (c, layer, age, body) => {
  const t = clamp01(age / GALE_OUTRO);
  if (layer === 'air') {
    const spin = -CLASSES.gale.ult.durationSeconds * (TAU / COIL.lap) * 0.28 - t * 0.6;
    for (const phase of [0, Math.PI]) for (const part of ['band', 'core'] as const) coil(c, body, phase, spin, t, 0.4, 0.85 * (1 - t), 1.5 * easeIn(t), part);
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU, r = 0.7 + 0.4 * rnd(i, 51);
      straw(c, body.x + Math.sin(a) * r, body.y + lerp(1.5, 0.2, easeIn(t)) * (0.6 + 0.6 * rnd(i, 52)), body.z + Math.cos(a) * r, a + t * 3, 0.22, window01(t, 0, 0.1, 0.7, 1), i % 2 === 0 ? DUST : DUST_DARK);
    }
  }
  return t < 1;
};

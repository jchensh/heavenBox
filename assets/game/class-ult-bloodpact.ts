/**
 * 血契的特效。同一句话：一圈，往外推，再吸回来。时间以放出来那一步为 0。
 *   钢刃回旋（Q）  人带着斧子转一整圈，一片月牙形的钢色弧光跟着斧刃贴地扫过去，从 3 米甩到 5 米，拖一条干血色的尾巴；地上五道钩子形的划痕
 *   赤潮（大招）   前摇时血丝打着旋收到脚下，像吸一口气 → 4 秒里三条旋臂的暗血涡贴地慢转，每半秒一圈浪从脚下推到判定范围的边
 *                 → 两拍之间，被打中的人身上飞出血珠，划弧线回到他胸口 → 结束时最后一圈浪倒着收回脚下
 * 血是暗的、不发光，比绯红队伍色和龙血品质色都暗得多；浪尖一道细细的骨白湿光，让它在焦褐的地面上也看得见。
 */
import { CLASSES } from '../sim/config.ts';
import { whirlTurn, WHIRL_SPIN_SECONDS } from './clip-map.ts';
import { TAU, type UltCanvas } from './class-ult-canvas.ts';
import { type Act, BLOOD, BLOOD_DEEP, type Body, clamp01, CREST, DUST, easeIn, easeOut, INK, type Layer, lerp, puff, rnd, smooth01, STEEL, WET, window01 } from './class-ult-common.ts';
import { CELLS } from './class-ult-sheet.ts';
import { type Rgb, shade } from './mesh-kit.ts';

const WHIRL = CLASSES.bloodpact.q.shape as { readonly radius: number };
const TIDE = CLASSES.bloodpact.ult, REACH = (TIDE.shape as { readonly radius: number }).radius;
/** 一圈浪从脚下推到边用多少秒（比一拍短一点，下一拍之前正好到边）。 */
const WAVE_SECONDS = 0.42;
/** 收回脚下用多少秒；还剩多少秒时开始看得出要结束。 */
export const TIDE_OUTRO = 0.45;
const TIDE_ENDING = 0.9;
const SWING: Rgb = shade(STEEL, 1.7);
/** 血涡的旋臂：盖在黄草地上会被衬成棕色，所以比干血再红一点，盖得实一点。 */
const ARM: Rgb = shade(BLOOD, 1.28);
const WET_LINE: Rgb = shade(WET, 1.15);

/** 钢刃回旋的前摇：脚边的土跟着刀转起来，越转越大。 */
export function whirlWindup(c: UltCanvas, layer: Layer, x: number, z: number, p: number): void {
  if (layer === 'ground') return;
  for (let i = 0; i < 7; i += 1) {
    const a = (i / 7) * TAU + p * 3, r = 0.7 + 1.1 * p;
    puff(c, i, x + Math.sin(a) * r, z + Math.cos(a) * r, 0.15, 0.5 + 0.3 * p, DUST, 0.5 * smooth01(p * 3));
  }
}

/** 钢刃回旋：转一圈用 SWEEP 秒，弧光长 ARC 弧度；挥到命中帧时斧刃比面朝的方向偏多少（量动作 skill_sweep 第 0.25 秒得到的，8 度）。 */
const SWEEP = WHIRL_SPIN_SECONDS, ARC = 2.3, EDGE = 0.14;
export function whirl(x: number, z: number, yaw: number): Act {
  /** 过了 t 秒时刀头转到哪（和人转身用同一个函数，斧刃一直在月牙的头上）；转到 angle 时甩到多远。 */
  const headAt = (t: number): number => yaw + EDGE + whirlTurn(t), from = headAt(0), full = headAt(SWEEP) - from, reachAt = (angle: number): number => lerp(3, WHIRL.radius, easeOut((angle - from) / full));
  return (c, layer, age) => {
    if (layer === 'ground') {
      // 五道钩子形的划痕，全朝着转的方向，刀扫过去才露出来。宽写成负的 = 图左右翻过来：转的方向反了，钩子也要跟着反。
      for (let i = 0; i < 5; i += 1) {
        const at = (i + 0.4) / 5, t = age - 0.04 - SWEEP * at;
        if (t <= 0) continue;
        const a = headAt(SWEEP * at), r = 3.1 + 1.1 * rnd(i, 71), dirX = Math.cos(a), dirZ = -Math.sin(a);
        c.decal(CELLS.hook, x + Math.sin(a) * r, z + Math.cos(a) * r, dirX, dirZ, 1.9, -0.75, INK, 0.7 * Math.min(1, t * 20) * smooth01((0.62 - age) / 0.25), 3);
      }
      const show = 1 - easeIn((age - SWEEP) / 0.16), head = headAt(Math.min(age, SWEEP));
      if (age < SWEEP + 0.16) {
        const blade = (color: Rgb, strength: number, long: number, thick: number, outside: number, lift: number): void =>
          c.arc(CELLS.slash, x, z, 26, (k, out) => {
            // 弧光上越靠尾巴的地方，是刀越早以前到过的地方；两头收尖，是一弯月牙（方头是裁锋的）。
            const angle = head - (1 - k) * long, taper = k < 0.68 ? Math.sin((k / 0.68) * (Math.PI / 2)) : Math.cos(((k - 0.68) / 0.32) * (Math.PI / 2));
            out.angle = angle;
            out.outer = reachAt(angle) + outside;
            out.inner = out.outer - thick * taper;
            out.lift = lift;
            out.color = color;
            out.alpha = angle < from ? 0 : strength * show * smooth01(k * 3);
          });
        blade(INK, 0.45, ARC, 1.75, 0, 0.2);
        blade(BLOOD, 0.85, ARC * 1.7, 0.34, -0.55, 0.26);
        blade(SWING, 0.95, ARC, 1.45, 0, 0.34);
      }
    } else {
      for (let i = 0; i < 12; i += 1) {
        const at = (i + 0.5) / 12, t = (age - SWEEP * at) / 0.4;
        if (t <= 0 || t >= 1) continue;
        const a = headAt(SWEEP * at), r = lerp(3.4, 4.6, easeOut(t));
        puff(c, i, x + Math.sin(a) * r, z + Math.cos(a) * r, 0.2, 0.7 + 0.5 * t, DUST, 0.45 * (1 - t) * Math.min(1, t * 8));
      }
    }
    return age < 0.62;
  };
}

/** 赤潮的前摇：血丝从圆边往里打着旋，收到脚下。 */
export function tideWindup(c: UltCanvas, layer: Layer, x: number, z: number, p: number): void {
  if (layer !== 'ground') return;
  const pull = easeIn(p), radius = lerp(REACH, 1.1, pull);
  c.disc(CELLS.vortex, x, z, radius, 2.4 * p + 1.6 * pull, 12, ARM, 0.85 * smooth01(p * 4));
  c.disc(CELLS.vortex, x, z, Math.min(REACH, radius * 1.35), 2.4 * p + 1.6 * pull + 1, 12, BLOOD_DEEP, 0.4 * smooth01(p * 4));
  // 前锋一圈细的湿光，看得出是往里收。
  c.ring(CELLS.solid, x, z, [{ r: radius, lift: 0.2, color: WET_LINE, alpha: 0 }, { r: radius + 0.05, lift: 0.22, color: WET_LINE, alpha: 0.55 * smooth01(p * 6) }, { r: radius + 0.3, lift: 0.18, color: CREST, alpha: 0 }], 0, TAU, 48, 1, (k) => 0.35 + 0.65 * rnd(Math.round(k * 48) % 48, 80));
}

/** 一圈浪：浪头在 r 米；strength = 多浓；back = 往回收（浪背在外面）。 */
function wave(c: UltCanvas, x: number, z: number, r: number, strength: number, back: boolean, seed: number): void {
  const s = back ? -1 : 1, high = 0.28 * Math.min(1, r / 1.2), at = (d: number): number => Math.max(0.02, Math.min(REACH, r + s * d));
  const body = [
    { r: at(-1.5), lift: 0.17, color: BLOOD_DEEP, alpha: 0 },
    { r: at(-0.6), lift: 0.17 + high * 0.5, color: BLOOD_DEEP, alpha: 0.5 * strength },
    { r: at(-0.12), lift: 0.17 + high, color: CREST, alpha: 0.9 * strength },
    { r: at(0), lift: 0.17 + high * 0.85, color: BLOOD, alpha: 0.9 * strength },
    { r: at(0.14), lift: 0.17, color: BLOOD_DEEP, alpha: 0 },
  ];
  // 环要从里往外给；往回收的时候翻过来，不然贴图是反的（面是双面的，不影响看不看得见）。
  c.ring(CELLS.solid, x, z, back ? body.reverse() : body, 0, TAU, 48, 1, null);
  const gleam = 0.9 * strength, top = 0.19 + high;
  const line = [{ r: at(-0.17), lift: top, color: WET_LINE, alpha: 0 }, { r: at(-0.1), lift: top + 0.02, color: WET_LINE, alpha: gleam }, { r: at(-0.03), lift: top, color: WET_LINE, alpha: 0 }];
  c.ring(CELLS.solid, x, z, back ? line.reverse() : line, 0, TAU, 48, 1, (k) => 0.25 + 0.75 * rnd(Math.round(k * 48) % 48, 90 + seed));
}

/** 判定圆的边：一条实线，往里滴。 */
function rim(c: UltCanvas, x: number, z: number, turn: number, strength: number, own: boolean): void {
  c.ring(CELLS.drip, x, z, [{ r: REACH - 1.7, lift: 0.17, color: ARM, alpha: strength, v: 0 }, { r: REACH, lift: 0.17, color: BLOOD, alpha: strength, v: 1 }], turn, turn + TAU, 56, 2);
  const bright = strength * (own ? 0.4 : 0.8);
  c.ring(CELLS.solid, x, z, [{ r: REACH - 0.11, lift: 0.19, color: WET_LINE, alpha: 0 }, { r: REACH - 0.05, lift: 0.19, color: WET_LINE, alpha: bright }, { r: REACH, lift: 0.19, color: WET_LINE, alpha: 0 }], 0, TAU, 56, 1);
}

/** 血涡多浓；快结束时淡到 FAINT 倍。 */
const POOL = 0.92, FAINT = 0.45;
const softness = (own: boolean): number => (own ? 0.85 : 1);

/** 圈里匀匀的一层暗底。 */
function stain(c: UltCanvas, x: number, z: number, strength: number): void {
  c.ring(CELLS.solid, x, z, [{ r: 0.9, lift: 0.15, color: BLOOD_DEEP, alpha: 0 }, { r: 2, lift: 0.15, color: BLOOD_DEEP, alpha: 0.3 * strength }, { r: REACH, lift: 0.15, color: BLOOD_DEEP, alpha: 0.42 * strength }], 0, TAU, 40, 1);
}
/** 血涡慢慢转：放出来 age 秒时转到哪。 */
const swirl = (age: number): number => -age * (Math.PI / 2);
/** 边线一明一暗，还剩 left 秒时多亮（快结束时才闪）。 */
const blink = (left: number): number => (left >= TIDE_ENDING ? 1 : 0.6 + 0.4 * Math.sin(left * 22) ** 2);

/** 赤潮持续的样子：age = 放出来多少秒，left = 还剩多少秒。 */
export function tide(c: UltCanvas, layer: Layer, body: Body, age: number, left: number): void {
  if (layer !== 'ground') return;
  const { x, z, own } = body, show = smooth01(age / 0.2), ending = smooth01(left / TIDE_ENDING), beat = age % TIDE.tickSeconds, nth = Math.floor(age / TIDE.tickSeconds);
  // 快结束时血涡变淡、转得慢下来，边线一明一暗。
  const soft = softness(own), turn = swirl(age);
  stain(c, x, z, show * soft);
  c.disc(CELLS.vortex, x, z, REACH * lerp(0.35, 0.985, easeOut(age / 0.35)), turn, 14, ARM, POOL * show * soft * lerp(FAINT, 1, ending), 0.17);
  // 边线不淡入：放出来那一步就在割人，预警一收，危险的边当场就得在。
  rim(c, x, z, turn * 0.4, 0.95 * blink(left), own);
  // 每拍一圈浪；第一拍最重。最后一拍也照常推出去，推完才往回收。
  if (beat < WAVE_SECONDS + 0.08) {
    const t = clamp01(beat / WAVE_SECONDS);
    wave(c, x, z, lerp(0.5, REACH - 0.1, easeOut(t) * 0.6 + t * 0.4), (nth === 0 ? 1 : 0.85) * (1 - 0.35 * t) * smooth01((WAVE_SECONDS + 0.08 - beat) / 0.1) * lerp(0.7, 1, ending), false, nth);
  }
}

/** 赤潮收尾：最后一圈浪倒着收回脚下，血涡跟着反转缩没。血涡从持续阶段最后那么淡接着画，0.1 秒里变浓（这时圈几乎还没往里收），不在一帧里跳浓；圈边滴的血和暗底也用这 0.1 秒淡掉。 */
export const tideOutro: Act = (c, layer, age, body) => {
  const t = clamp01(age / TIDE_OUTRO), pull = easeIn(t);
  if (layer === 'ground') {
    const old = 1 - clamp01(age / 0.1), turn = swirl(TIDE.durationSeconds);
    if (old > 0) {
      stain(c, body.x, body.z, old * softness(body.own));
      rim(c, body.x, body.z, turn * 0.4, 0.95 * blink(0) * old, body.own);
    }
    c.disc(CELLS.vortex, body.x, body.z, lerp(REACH, 0.6, pull), turn + 4 * pull, 12, ARM, lerp(POOL * FAINT * softness(body.own), 0.9, smooth01(age / 0.1)) * smooth01((1 - t) * 4), 0.17);
    wave(c, body.x, body.z, lerp(REACH - 0.3, 0.4, pull), smooth01((1 - t) * 5), true, 9);
  }
  return t < 1;
};

/** 一颗血珠飞多少秒。 */
const BEAD_SECONDS = 0.35;
/** 被打中的人身上飞出几颗血珠，划弧线回到他胸口；到的那一下暗红闪一闪。(x, y, z) = 被打中的人的胸口。 */
export function beads(x: number, y: number, z: number, count: number, seed: number): Act {
  return (c, layer, age, body) => {
    if (layer === 'air') {
      const cx = body.x, cy = body.y + 1.15 * body.scale, cz = body.z;
      const place = (i: number, t: number): [number, number, number] => {
        const k = easeIn(t) * 0.55 + t * 0.45, bend = Math.sin(t * Math.PI), side = (rnd(i, seed) - 0.5) * 2.2;
        const dx = cx - x, dz = cz - z, long = Math.hypot(dx, dz) || 1;
        return [lerp(x, cx, k) + (dz / long) * side * bend, lerp(y, cy, k) + bend * (0.5 + 0.7 * rnd(i, seed + 1)), lerp(z, cz, k) - (dx / long) * side * bend];
      };
      for (let i = 0; i < count; i += 1) {
        const t = (age - 0.06 - i * 0.035) / BEAD_SECONDS;
        if (t <= 0 || t >= 1) continue;
        const [px, py, pz] = place(i, t), [qx, qy, qz] = place(i, Math.max(0, t - 0.09)), size = 0.3 * (0.75 + 0.5 * rnd(i, seed + 2)) * (1 - 0.3 * t);
        const vx = px - qx, vy = py - qy, vz = pz - qz;
        c.shard((px + qx) / 2, (py + qy) / 2, (pz + qz) / 2, vx * 0.75, vy * 0.75, vz * 0.75, size * 0.24, BLOOD, 0.85, 0.05);
        // 血珠的头朝着飞的方向：屏幕上的右是 -X，上是抬高加往北。
        c.sprite(CELLS.bead, px, py, pz, size * 1.5, size * 1.5, shade(CREST, 1.5), 1, Math.atan2(vy * 0.545 + vz * 0.839, -vx));
      }
      const hit = window01(age, BEAD_SECONDS, BEAD_SECONDS + 0.05, BEAD_SECONDS + 0.08, BEAD_SECONDS + 0.24);
      if (hit > 0) c.sprite(CELLS.soft, cx, cy + 0.5, cz - 0.35, 0.55 * body.scale, 0.55 * body.scale, shade(CREST, 1.2), 0.42 * hit);
    }
    return age < BEAD_SECONDS + 0.06 + count * 0.035 + 0.24;
  };
}

/** 血影冲：沿路一条干血拖痕，跟着人往前抹（撞上石头、岸边停住就只抹到那里），再从头开始干掉。 */
export function bloodDash(x: number, z: number, dirX: number, dirZ: number): Act {
  const { distance, durationSeconds } = CLASSES.bloodpact.dash;
  let head = 0;
  return (c, layer, age, body) => {
    // 只在冲的那一会儿跟人：冲完他接着往前走，痕迹不能跟着变长。
    if (age < durationSeconds + 0.1) head = Math.max(head, Math.min(clamp01(age / durationSeconds), clamp01(((body.x - x) * dirX + (body.z - z) * dirZ) / distance)));
    if (layer === 'ground' && head > 0.02) {
      const tail = smooth01((age - 0.18) / 0.5) * head;
      c.lane(CELLS.wind, x, z, dirX, dirZ, 0, distance * head, 0.62, 16, 1, 0.17, (u, out) => {
        const at = u * head;
        out.half = 0.62 * smooth01(u * 5) * (0.6 + 0.4 * at);
        out.u = at * 0.5;
        out.color = BLOOD;
        out.alpha = 0.95 * smooth01((at - tail) * 5 + 0.6 * (1 - tail)) * smooth01((0.75 - age) / 0.25);
      });
      c.lane(CELLS.solid, x, z, dirX, dirZ, 0, distance * head, 0.05, 10, 1, 0.19, (u, out) => {
        out.color = WET_LINE;
        out.alpha = 0.6 * smooth01((u * head - tail) * 4) * smooth01((0.4 - age) / 0.2);
      });
    }
    return age < 0.75;
  };
}

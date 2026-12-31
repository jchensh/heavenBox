/**
 * 职业技能的特效总管：谁在什么时候画哪一种。怎么画在四个 class-ult-<职业>.ts 里，画到哪张网格上在 class-ult-canvas.ts，贴图和材质在 class-ult-sheet.ts。
 *
 * 为什么是“贴图 + 代码动画”，不是引擎自带的粒子特效（@forgeax/engine/vfx）：
 *  - 这些特效的形状要和规则的判定范围严丝合缝（9 × 3 米的直线、半径 6 米的圆），还要贴着起伏的地形，粒子给不了准边；
 *  - 节拍要跟着规则走（赤潮每半秒一拍、被打空的那一刻分身替他挡下），粒子特效按自己的时间表放；
 *  - 粒子每种发射器各要自己的材质和着色器，还得在构建时烘焙；这里八个人四个职业合用 1 个材质、每人 1 个实体，零散的碎片每次也就十来片，用不上显卡算。
 *
 * 三种来源：
 *  前摇和持续的部分照规则状态画（cls.cast、…Ticks），所以被晕、死亡、换局、时间加速都不用单独处理；
 *  放出来那一下和打中人的反应从规则事件来，每件是一段自己演完的 Act；
 *  收尾（赤潮倒吸、风带飘走、分身合拢）看“上一帧还在、这一帧没了”。
 * 只读规则状态，不写规则。没有职业的对局里一个实体、一个材质都不建。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import { CLASSES, TICKS_PER_SECOND } from '../sim/config.ts';
import type { ClassSkillId, Fighter, MatchState, SimEvent } from '../sim/types.ts';
import type { PatchField } from './class-patch.ts';
import { beads, bloodDash, tide, tideOutro, tideWindup, whirl, whirlWindup } from './class-ult-bloodpact.ts';
import { UltCanvas } from './class-ult-canvas.ts';
import { finale, finaleWindup, verdict, verdictWindup } from './class-ult-cleaver.ts';
import type { Act, Body, Layer } from './class-ult-common.ts';
import { smooth01 } from './class-ult-common.ts';
import { castStroke } from './class-ult-edge.ts';
import { cutMark, doubleCut, gale, galeBurst, galeOutro, galeWindup, skim, skimWindup } from './class-ult-gale.ts';
import { ankleFog, bladeWindup, DECOY_REST, decoyAt, DECOYS, mistBlades, mistDash, mistOutro, mistWindup, shatter, thousandMist } from './class-ult-mist.ts';
import { UltSheet } from './class-ult-sheet.ts';
import type { FxAnchor } from './fx.ts';
import { selfId } from './self-id.ts';
import { bodyScale } from './self-look.ts';

/** 每个人这一帧画在哪（下标 = 玩家 id，y 是脚底）。 */
export type UltAnchor = FxAnchor & { readonly yaw: number; readonly shown: boolean };

/** 离镜头焦点超过这么多米的不画（36 米镜头的画面边上约 25 米，拉到最远约 33 米，再加上最长的 9 米）。 */
export const ULT_REACH = 45;
/** 同屏最多几个人画全套；再多的，离焦点远的只画贴地的那一层。 */
export const ULT_FULL = 5;
/** 同屏最多留几道裁锋的裂缝：再放一次大招，最老的那道马上收掉。 */
export const CRACKS = 2;
/** 前摇被打断后，已经出现的东西多少秒里散掉。 */
const SCATTER = 0.15;
/** 比赛一结束规则就停了（……Ticks 不再减）：人还活着、开着的大招用这么多秒淡掉，不在一帧里灭。 */
export const OVER_FADE = 0.45;
/** 一个人身上同时最多几段：混战里真挤满了，丢掉最老的。 */
const ACTS = 48;
/** 记多少帧以前的位置（残影和踢起来的草屑用）。 */
const TRAIL = 90;

interface Playing {
  readonly act: Act;
  readonly start: number;
}

interface Slot {
  readonly canvas: UltCanvas;
  readonly body: Body;
  readonly acts: Playing[];
  /** 最近一次看到的前摇：技能、方向、走到几成、什么时候看到的；放出来或散完以后 skill 清空。 */
  readonly wind: { skill: ClassSkillId | ''; dirX: number; dirZ: number; p: number; at: number };
  /** 上一帧开着哪种持续大招。 */
  aura: 'tide' | 'gale' | 'mist' | '';
  /** 三个分身各在什么时候碎的（画面时间）。 */
  readonly broken: number[];
  /** 走过的位置：[x, z, 画面时间] 循环写。 */
  readonly trail: Float64Array;
  head: number;
  seen: boolean;
}

export class ClassUlts {
  private readonly slots: Slot[] = [];
  private readonly sheet: UltSheet;
  /** 裁锋大招砸出来的裂缝，从老到新；cutAt = 从什么时候起提前收掉。 */
  private cracks: { start: number; cutAt: number }[] = [];
  private lastNow = -1;
  /** 持续大招画多浓：比赛进行中 = 1，结束后 OVER_FADE 秒里降到 0。 */
  private keep = 1;
  /** 累计开了多少段（测试用）。 */
  emitted = 0;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, private readonly field: PatchField) {
    this.sheet = new UltSheet(assets);
  }

  get meshEntityCount(): number {
    return this.slots.length;
  }
  get materialCount(): number {
    return this.sheet.count;
  }
  /** 这一帧有几个人的画布显示着。 */
  get shown(): number {
    return this.slots.filter((s) => s.canvas.shown).length;
  }
  /** 某个人的画布（测试量范围用）。 */
  canvasOf(id: number): UltCanvas | null {
    return this.slots[id]?.canvas ?? null;
  }

  /** 这一局有 count 个人、有人有职业：开始加载总图，好了就把每人的画布建好（都在开局时，不在打起来以后）。 */
  prepare(count: number): void {
    this.sheet.load();
    const { material } = this.sheet;
    if (material === null) return;
    while (this.slots.length < count) {
      this.slots.push({
        canvas: new UltCanvas(this.world, this.assets, material, this.field),
        body: { id: this.slots.length, x: 0, y: 0, z: 0, yaw: 0, scale: 1, moveX: 0, moveZ: 1, speed: 0, attackAge: 99, own: this.slots.length === selfId() },
        acts: [], wind: { skill: '', dirX: 0, dirZ: 1, p: 0, at: -9 }, aura: '', broken: Array.from({ length: DECOYS }, () => -9), trail: new Float64Array(TRAIL * 3), head: 0, seen: false,
      });
    }
    for (const slot of this.slots.splice(count)) slot.canvas.dispose();
  }

  private play(id: number, act: Act, now: number): void {
    const slot = this.slots[id];
    if (slot === undefined) return;
    if (slot.acts.length >= ACTS) slot.acts.shift();
    slot.acts.push({ act, start: now });
    this.emitted += 1;
  }

  onEvent(event: SimEvent, now: number, state: MatchState): void {
    if (this.slots.length === 0) return;
    if (event.type === 'cast-release') this.release(event, now);
    else if (event.type === 'dash') this.dash(event, now, state);
    else if (event.type === 'attack') this.hit(event, now, state);
  }

  private release({ fighterId: id, skill, x, z, dirX, dirZ }: Extract<SimEvent, { type: 'cast-release' }>, now: number): void {
    const slot = this.slots[id];
    if (slot === undefined) return;
    slot.wind.skill = '';
    if (skill === 'verdict') this.play(id, verdict(x, z, dirX, dirZ), now);
    else if (skill === 'finale') {
      const crack = { start: now, cutAt: Infinity };
      this.cracks.push(crack);
      while (this.cracks.length > CRACKS) this.cracks.shift()!.cutAt = now;
      this.play(id, finale(x, z, dirX, dirZ, () => crack.cutAt - crack.start), now);
    } else if (skill === 'whirl') this.play(id, whirl(x, z, slot.body.yaw), now);
    else if (skill === 'skim') this.play(id, skim(x, z, dirX, dirZ), now);
    else if (skill === 'mist-blade') this.play(id, mistBlades(x, z, dirX, dirZ), now);
    else if (skill === 'long-gale') this.play(id, galeBurst(x, z), now);
    else if (skill === 'thousand-mist') slot.broken.fill(-9);
  }

  private dash(event: Extract<SimEvent, { type: 'dash' }>, now: number, state: MatchState): void {
    const f = state.fighters[event.fighterId], slot = this.slots[event.fighterId];
    if (f === undefined || slot === undefined) return;
    const long = Math.hypot(f.dashDx, f.dashDz) || 1;
    if (f.classId === 'bloodpact') this.play(f.id, bloodDash(event.x, event.z, f.dashDx / long, f.dashDz / long), now);
    else if (f.classId === 'mist') this.play(f.id, mistDash(event.x, event.z, slot.body), now);
  }

  /** 打中 / 打空：血珠飞回来、斩痕、脚踝上的雾、分身替他挡下。 */
  private hit(event: Extract<SimEvent, { type: 'attack' }>, now: number, state: MatchState): void {
    if (event.targetKind === 'fighter' && event.dodged) this.whiff(event, now, state);
    if (event.attackerKind !== 'fighter' || event.dodged) return;
    const f = state.fighters[event.attackerId], slot = this.slots[event.attackerId];
    if (f === undefined || slot === undefined || f.classId === null) return;
    const tall = event.targetKind === 'fighter' ? bodyScale(event.targetId) : 1, x = event.x, z = event.z, y = slot.canvas.ground(x, z) + 1.05 * tall, seed = (event.targetId * 7 + Math.round(now * 60)) % 997;
    const { lastSkill, lastSkillTick } = f.cls, fresh = lastSkillTick === state.tick;
    if (f.classId === 'bloodpact' && event.skill) this.play(f.id, beads(x, y, z, lastSkill === 'whirl' && fresh ? 3 : 4, seed), now);
    else if (f.classId === 'gale') {
      const dx = x - slot.body.x, dz = z - slot.body.z, long = Math.hypot(dx, dz) || 1;
      if (event.skill && lastSkill === 'skim') this.play(f.id, cutMark(x, y, z, Math.sin(f.yaw), Math.cos(f.yaw), fresh ? Math.min(0.2, long / 40) : 0), now);
      else if (event.combo && f.cls.galeTicks > 0) this.play(f.id, doubleCut(x, y, z, dx / long, dz / long), now);
    } else if (f.classId === 'mist' && event.skill && lastSkill === 'mist-blade') {
      const target = event.targetKind === 'fighter' ? state.fighters[event.targetId] : state.monsters[event.targetId];
      if (target !== undefined) this.play(f.id, ankleFog(() => (target.alive ? target : null), CLASSES.mist.q.slowSeconds), now);
    }
  }

  /** 有人对雾影打空了：千雾里由最近的分身挡下来，平时（闪开、雾步落空）从他自己身上散出一个。 */
  private whiff(event: Extract<SimEvent, { type: 'attack' }>, now: number, state: MatchState): void {
    const f = state.fighters[event.targetId], slot = this.slots[event.targetId];
    if (f === undefined || slot === undefined || f.classId !== 'mist') return;
    const from = event.attackerKind === 'fighter' ? state.fighters[event.attackerId] : state.monsters[event.attackerId], { body } = slot;
    if (from === undefined) return;
    let x = body.x, z = body.z;
    if (f.cls.mistTicks > 0) {
      const age = CLASSES.mist.ult.durationSeconds - f.cls.mistTicks / TICKS_PER_SECOND;
      let best = -1, near = Infinity;
      for (let i = 0; i < DECOYS; i += 1) {
        const at = decoyAt(body, i, age), away = Math.hypot(at.x - from.x, at.z - from.z) + (now - slot.broken[i]! < DECOY_REST ? 50 : 0);
        if (away < near) [best, near, x, z] = [i, away, at.x, at.z];
      }
      slot.broken[best] = now;
    }
    this.play(f.id, shatter(x, z, from.x, from.z, body, Math.round(now * 60) % 997), now);
  }

  /**
   * 每帧。lag = 画面离“规则这一步走完”还差多少步（0～1）；(focusX, focusZ) = 镜头对着哪，不给就按自己（self-id.ts）算。
   */
  update(state: MatchState, anchors: readonly UltAnchor[], now: number, lag: number, focusX = anchors[selfId()]?.x ?? 0, focusZ = anchors[selfId()]?.z ?? 0, keep = state.phase === 'running' ? 1 : 0): void {
    // 换了一局：画面时间倒退，或者停了很久。
    const dt = now - this.lastNow;
    if (dt < 0 || dt > 1) this.reset();
    this.lastNow = now;
    this.keep = keep;
    const { slots } = this;
    /** 这一帧有东西要画的人，离焦点近的排前面。 */
    const busy: { slot: Slot; f: Fighter; away: number; live: boolean }[] = [];
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!, f = state.fighters[i], at = anchors[i];
      if (f === undefined || at === undefined) {
        slot.canvas.hide();
        continue;
      }
      this.track(slot, f, at, now, dt, state.tick, lag);
      const live = f.alive && at.shown && keep > 0;
      this.watch(slot, f, live, now, lag);
      const active = slot.acts.length > 0 || slot.wind.skill !== '' || (live && slot.aura !== '');
      const away = Math.hypot(at.x - focusX, at.z - focusZ);
      if (!active || !at.shown || away > ULT_REACH) {
        slot.canvas.hide();
        // 看不见的也要照常过时，不能攒着等走近了再放。
        for (let k = slot.acts.length - 1; k >= 0; k -= 1) if (now - slot.acts[k]!.start > 3) slot.acts.splice(k, 1);
      } else busy.push({ slot, f, away, live });
    }
    busy.sort((a, b) => a.away - b.away);
    busy.forEach(({ slot, f, live }, i) => this.draw(slot, f, live, now, lag, i >= ULT_FULL));
  }

  /** 记下他在哪、往哪走、多快。 */
  private track(slot: Slot, f: Fighter, at: UltAnchor, now: number, dt: number, tick: number, lag: number): void {
    const { body, trail } = slot;
    if (slot.seen && dt > 0) {
      const dx = at.x - body.x, dz = at.z - body.z, step = Math.hypot(dx, dz), speed = step / dt;
      // 一帧挪出去好几米是被搬走的（换局、展台），不是跑过去的。
      if (step > 3) trail.fill(0);
      else {
        const k = Math.min(1, dt * 14);
        body.speed += (speed - body.speed) * k;
        if (speed > 0.6) {
          const mx = body.moveX + (dx / step - body.moveX) * k, mz = body.moveZ + (dz / step - body.moveZ) * k, long = Math.hypot(mx, mz) || 1;
          body.moveX = mx / long;
          body.moveZ = mz / long;
        }
      }
    }
    slot.seen = true;
    body.x = at.x;
    body.y = at.y;
    body.z = at.z;
    body.yaw = at.yaw;
    body.scale = bodyScale(f.id);
    // 每帧现问：联机时两局之间“自己”可能换成别的号（self-id.ts），画布是跨局留着的。
    body.own = f.id === selfId();
    body.attackAge = f.lastAttackTick < 0 ? 99 : Math.max(0, (tick - lag - f.lastAttackTick) / TICKS_PER_SECOND);
    slot.head = (slot.head + 1) % TRAIL;
    trail[slot.head * 3] = at.x;
    trail[slot.head * 3 + 1] = at.z;
    trail[slot.head * 3 + 2] = now;
  }

  /** seconds 秒以前他在哪；没记到那么早返回 null。 */
  private where(slot: Slot, now: number, seconds: number): { readonly x: number; readonly z: number } | null {
    const { trail } = slot, want = now - seconds;
    for (let i = 0; i < TRAIL; i += 1) {
      const k = (slot.head - i + TRAIL) % TRAIL, time = trail[k * 3 + 2]!;
      if (time === 0) return null;
      if (time <= want) return { x: trail[k * 3]!, z: trail[k * 3 + 1]! };
    }
    return null;
  }

  /** 前摇走到哪了、持续大招还开没开；刚收掉的补一段收尾。 */
  private watch(slot: Slot, f: Fighter, live: boolean, now: number, lag: number): void {
    const { cast, tideTicks, galeTicks, mistTicks } = f.cls, { wind } = slot;
    if (live && this.keep === 1 && cast !== null) Object.assign(wind, { skill: cast.skill, dirX: cast.dirX, dirZ: cast.dirZ, p: Math.min(1, Math.max(0, 1 - (cast.ticks + lag) / Math.max(1, cast.totalTicks))), at: now });
    else if (wind.skill !== '' && now - wind.at > SCATTER) wind.skill = '';
    const aura = !live ? '' : tideTicks > 0 ? 'tide' : galeTicks > 0 ? 'gale' : mistTicks > 0 ? 'mist' : '';
    if (aura === slot.aura) return;
    // 人死了就直接收，不演收尾。
    if (live && slot.aura !== '') this.play(f.id, slot.aura === 'tide' ? tideOutro : slot.aura === 'gale' ? galeOutro : mistOutro((i) => now - slot.broken[i]! < DECOY_REST), now);
    slot.aura = aura;
  }

  private draw(slot: Slot, f: Fighter, live: boolean, now: number, lag: number, simple: boolean): void {
    const { canvas: c, body } = slot;
    c.begin(body.x, body.z);
    this.layer(slot, f, live, now, lag, 'ground');
    if (!simple) this.layer(slot, f, live, now, lag, 'air');
    c.end();
  }

  private layer(slot: Slot, f: Fighter, live: boolean, now: number, lag: number, layer: Layer): void {
    const { canvas: c, body, wind, acts } = slot;
    if (live && slot.aura !== '') {
      const ticks = slot.aura === 'tide' ? f.cls.tideTicks : slot.aura === 'gale' ? f.cls.galeTicks : f.cls.mistTicks, total = CLASSES[slot.aura === 'tide' ? 'bloodpact' : slot.aura].ult.durationSeconds;
      const left = (ticks + lag) / TICKS_PER_SECOND, age = Math.max(0, total - left);
      c.fade = this.keep;
      if (slot.aura === 'tide') tide(c, layer, body, age, left);
      else if (slot.aura === 'gale') gale(c, layer, body, age, left, (seconds) => this.where(slot, now, seconds));
      else thousandMist(c, layer, body, age, left, (i) => now - slot.broken[i]! < DECOY_REST);
      c.fade = 1;
    }
    if (wind.skill !== '') {
      // 被打断的前摇：停在原来的样子，很快散掉。
      c.fade = smooth01(1 - (now - wind.at) / SCATTER);
      this.windup(c, layer, body, wind.skill, wind.dirX, wind.dirZ, wind.p);
      c.fade = 1;
    }
    for (let i = 0; i < acts.length; ) {
      const { act, start } = acts[i]!;
      // 贴地那一层先问：演完了整段拿掉。空中的那一层照画。
      if (!act(c, layer, now - start, body) && layer === 'ground') acts.splice(i, 1);
      else i += 1;
    }
  }

  private windup(c: UltCanvas, layer: Layer, body: Body, skill: ClassSkillId, dirX: number, dirZ: number, p: number): void {
    const { x, z } = body;
    if (layer === 'ground') castStroke(c, skill, x, z, dirX, dirZ, p, !body.own);
    if (skill === 'verdict') verdictWindup(c, layer, x, z, dirX, dirZ, p);
    else if (skill === 'finale') finaleWindup(c, layer, x, z, dirX, dirZ, p);
    else if (skill === 'whirl') whirlWindup(c, layer, x, z, p);
    else if (skill === 'crimson-tide') tideWindup(c, layer, x, z, p);
    else if (skill === 'skim') skimWindup(c, layer, x, z, p);
    else if (skill === 'long-gale') galeWindup(c, layer, body, p);
    else if (skill === 'mist-blade') bladeWindup(c, layer, body, dirX, dirZ, p);
    else mistWindup(c, layer, body, p);
  }

  /** 换局：正在演的全部收掉，实体留着下一局用。 */
  reset(): void {
    this.cracks = [];
    for (const slot of this.slots) {
      slot.acts.length = 0;
      slot.wind.skill = '';
      slot.aura = '';
      slot.broken.fill(-9);
      slot.trail.fill(0);
      slot.seen = false;
      slot.body.speed = 0;
      slot.canvas.hide();
    }
  }

  /** 实体全部还掉（这一局没人有职业）。总图和材质留着。 */
  clear(): void {
    for (const slot of this.slots.splice(0)) slot.canvas.dispose();
    this.cracks = [];
  }

  dispose(): void {
    this.clear();
    this.sheet.dispose();
  }
}

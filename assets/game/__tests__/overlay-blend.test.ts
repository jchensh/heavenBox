/**
 * 上半身叠加的淡入淡出（clip-map.ts 的 ClipDriver + model-instance.ts 的遮罩），在四个真实模型上量：
 * 战士、灰疤兽人、烬鳞龙裔、烬冠禁卫边跑边打时腿播跑步、spine 往上播攻击 / 受击。
 *
 * 2026-12-22 以前，“谁管上半身、谁管下半身”的遮罩是当帧换、当帧撤的：
 *  - 打到一半停下来 / 被打死 / 被打晕：遮罩一撤，跑步和攻击两个片段都还有一半权重，上半身一帧变成两个动作的平均，
 *    兽人的棒子一帧跳 1.4 米、禁卫的戟 2 米（被打死时 3.4 米），过零点几秒再回来；
 *  - 边跑边挨打、打完收势：上半身一帧换成另一个动作，没有过渡；站着打到一半起跑：腿一帧换掉，脚尖跳一米多。
 * 这里把这几种情况在跑步循环的各个相位上都走一遍，量武器尖 / 脚尖一帧最多走多远。拿旧代码跑，“一帧不许跳太远”那一组四个模型全红。
 *
 * 证明不了的：连起来看顺不顺眼，要上屏看。
 */
import { AnimationPlayer } from '@forgeax/engine/animation';
import { Transform } from '@forgeax/engine/scene';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLEND_SECONDS, buildClipTable, ClipDriver, OVERLAY_BLEND_SECONDS, pickAnimState, type AnimState } from '../clip-map.ts';
import type { ModelSlotId } from '../model-slots.ts';
import { distance, largestStep, MOTION_DT as DT, motionRigs, type Beat, type MotionRig, type TipRule } from './clip-motion.ts';

interface Subject {
  readonly slot: ModelSlotId;
  readonly attack: string;
  readonly weapon: TipRule;
  readonly toe: TipRule;
  /**
   * 一帧最多走多远（米）。每一项后面注释里是旧代码量到的数；上限 = 新代码量到的数往上留一点。
   * 几个大个子本来就快：死 / 晕那一下，武器要在 0.1 秒里从“砸在地上”换到“仰面倒下”的姿势，隔着好几米，所以每帧几十厘米是正常的过渡。
   */
  readonly limit: { readonly stop: number; readonly end: number; readonly hit: number; readonly fall: number; readonly toe: number };
}
const SUBJECTS: readonly Subject[] = [
  {
    slot: 'character.hero', attack: 'attack_1', weapon: { bone: 'socket_weapon_r', node: 'weapon_a' }, toe: { bone: 'lefttoebase', node: 'body' },
    limit: { stop: 0.15, end: 0.15, hit: 0.25, fall: 0.3, toe: 0.2 }, // 0.39 0.48 0.64 0.38 0.62
  },
  {
    slot: 'monster.orc_brute', attack: 'attack', weapon: { bone: 'weapon_r' }, toe: { bone: 'toe_l' },
    limit: { stop: 0.15, end: 0.15, hit: 0.25, fall: 0.65, toe: 0.25 }, // 1.42 0.43 0.53 2.08 0.76
  },
  {
    slot: 'monster.ember_dragonkin', attack: 'attack', weapon: { bone: 'spear' }, toe: { bone: 'toe_l' },
    limit: { stop: 0.3, end: 0.35, hit: 0.65, fall: 1, toe: 0.32 }, // 1.07 1.04 1.76 1.60 1.04
  },
  {
    slot: 'monster.ember_guard', attack: 'attack', weapon: { bone: 'halberd' }, toe: { bone: 'toe_l' },
    limit: { stop: 0.35, end: 0.25, hit: 0.25, fall: 1.2, toe: 0.25 }, // 1.95 0.93 0.93 3.39 0.85
  },
];
/** 跑步循环里每隔几拍取一个相位。 */
const PHASE_STEP = 3;
/** 换动作以后看多少拍（淡入淡出最长 6 拍，多看几拍）。 */
const WATCH = 10;

let rigs: Map<ModelSlotId, MotionRig>;
let dispose = () => {};
beforeAll(async () => {
  const made = await motionRigs([...SUBJECTS.map((s) => s.slot), 'monster.ember_dragon']);
  rigs = made.rigs;
  dispose = made.dispose;
});
// 过渡用的遮罩是现做现还的；漏还了资产的话 dispose 会报错。
afterAll(() => dispose());

const beats = (n: number, f: (i: number) => Beat): Beat[] => Array.from({ length: n }, (_, i) => f(i));
const phases = (rig: MotionRig): number[] => {
  const cycle = Math.round(rig.seconds('run') / DT);
  return Array.from({ length: Math.ceil(cycle / PHASE_STEP) }, (_, i) => 12 + i * PHASE_STEP);
};

describe('驱动：上半身和下半身各自淡入淡出', () => {
  const table = buildClipTable([
    { name: 'idle', duration: 2 }, { name: 'run', duration: 0.8 }, { name: 'attack', duration: 0.9 }, { name: 'hit', duration: 0.3 }, { name: 'death', duration: 1.4 }, { name: 'stun', duration: 1 },
  ]);
  const [idle, run, attack] = [0, 1, 2];
  const calm = { deadFor: -1, stunned: false, looting: false, whirlAge: 9, attackAge: 9, hitAge: 9, dashing: false, moveSpeed: 0 };
  const OVERLAY = ['attack', 'hit'] as const;
  const sum = (w: readonly number[]) => w.reduce((a, b) => a + b, 0);

  it('跑着出手：腿一直满权重跑，上半身在 0.05～0.1 秒里换成攻击；打到一半停下，上半身的权重一点不变，只有腿淡过去', () => {
    expect(OVERLAY_BLEND_SECONDS).toBeGreaterThanOrEqual(0.05);
    expect(OVERLAY_BLEND_SECONDS).toBeLessThan(BLEND_SECONDS);
    const driver = new ClipDriver(table);
    const step = (facts: Beat) => driver.step(pickAnimState({ ...calm, ...facts }, table), DT, 1, 0, OVERLAY);
    for (let i = 0; i < 20; i += 1) step({ moveSpeed: 4 });
    expect(driver.lower).toEqual(driver.upper);
    const fade = Math.round(OVERLAY_BLEND_SECONDS / DT);
    for (let i = 0; i < fade; i += 1) {
      expect(driver.upper[attack]).toBeCloseTo(i / fade, 6);
      step({ moveSpeed: 4, attackAge: i * DT });
      expect(driver.lower[run]).toBe(1);
      expect(sum(driver.upper)).toBeCloseTo(1, 9);
    }
    expect(driver.upper[attack]).toBeCloseTo(1, 9);
    // 停下：上半身的目标还是同一个片段。
    for (let i = 0; i < 6; i += 1) {
      step({ attackAge: (fade + i) * DT });
      expect(driver.upper[attack]).toBeCloseTo(1, 9);
      expect(driver.lower[attack]).toBeCloseTo((i + 1) / 6, 6);
      expect(sum(driver.lower)).toBeCloseTo(1, 9);
      expect(sum(driver.weights)).toBeCloseTo(1, 9);
    }
    // 两半又一样了 = 不用遮罩了（多走一拍，抹掉除法留下的 1e-16 零头）。
    step({ attackAge: 0.2 });
    expect(driver.lower).toEqual(driver.upper);
    // 再站回去。
    for (let i = 0; i < 12; i += 1) step({});
    expect(driver.weights[idle]).toBe(1);
  });

  it('淡到一半脚下停了 / 跑起来了，上半身不中途变速', () => {
    const driver = new ClipDriver(table);
    const step = (facts: Beat) => driver.step(pickAnimState({ ...calm, ...facts }, table), DT, 1, 0, OVERLAY);
    // 站着出手（整身，0.1 秒换完），第 2 拍起跑起来：上半身照原来的快慢走完。
    for (let i = 0; i < 5; i += 1) step({});
    for (let i = 0; i < 6; i += 1) {
      step({ attackAge: i * DT, moveSpeed: i < 2 ? 0 : 4 });
      expect(driver.upper[attack]).toBeCloseTo((i + 1) / 6, 6);
    }
  });

  it('没写 overlay 的模型（棘妖、狼）和以前逐位相同：两半永远一样，权重就是老办法算的那一份', () => {
    const driver = new ClipDriver(table);
    // 老办法：一份权重，每拍朝“全给目标片段”最多挪 dt / 0.1，再归一化。
    let old = table.clips.map(() => 0), first = true;
    const script: { facts: Beat; frames: number }[] = [
      { facts: {}, frames: 5 }, { facts: { moveSpeed: 4 }, frames: 4 }, { facts: { moveSpeed: 4, attackAge: 0.1 }, frames: 3 }, { facts: { attackAge: 0.2 }, frames: 5 },
      { facts: { moveSpeed: 4, hitAge: 0.05 }, frames: 8 }, { facts: { stunned: true }, frames: 3 }, { facts: { deadFor: 0.1 }, frames: 9 },
    ];
    for (const { facts, frames } of script) {
      for (let i = 0; i < frames; i += 1) {
        const { clip } = driver.step(pickAnimState({ ...calm, ...facts }, table), DT);
        const k = first ? 1 : Math.min(1, DT / BLEND_SECONDS);
        first = false;
        old = old.map((w, j) => w + Math.min(k, Math.max(-k, (j === clip ? 1 : 0) - w)));
        const total = sum(old);
        old = old.map((w) => w / total);
        expect(driver.lower).toEqual(driver.upper);
        driver.weights.forEach((w, j) => expect(w).toBeCloseTo(old[j]!, 12));
      }
    }
  });
});

describe('引擎的混合规则（这套做法靠它成立，换引擎版本时先看这里）', () => {
  it('按骨骼归一化：同一根骨骼上各片段的“权重 × 遮罩”加权平均再除以它们的和，所以遮罩把一半骨骼让给别的片段时，剩下的片段在那一半上就是满权重', () => {
    const rig = rigs.get('monster.orc_brute')!;
    const poses = (list: readonly Beat[]) => {
      rig.play(list, [], list.length - 1);
      return new Map(['spine', 'chest', 'hand_r', 'hips', 'thigh_l', 'toe_r'].map((name) => [name, [...rig.world.get(rig.instance.nodes.get(name)! as never, Transform).unwrap().quat]]));
    };
    const same = (a: readonly number[], b: readonly number[]) => 1 - Math.abs(a.reduce((s, v, i) => s + v * b[i]!, 0)) < 1e-6;
    // 边跑边砸（两个片段写给引擎的权重各 0.5）对照：同一时刻只跑、只砸。
    const at = 18 * DT;
    const mixed = poses([...beats(30, () => ({ moveSpeed: rig.runSpeed })), ...beats(19, (i) => ({ moveSpeed: rig.runSpeed, attackAge: i * DT }))]);
    const player = rig.world.get(rig.instance.root, AnimationPlayer).unwrap();
    expect([...player.weights].filter((w) => w > 0).map((w) => Math.round(w * 1000) / 1000)).toEqual([0.5, 0.5]);
    const runOnly = poses(beats(49, () => ({ moveSpeed: rig.runSpeed })));
    const attackOnly = poses(beats(12, () => ({ attackAge: at })));
    for (const bone of ['spine', 'chest', 'hand_r']) expect(same(mixed.get(bone)!, attackOnly.get(bone)!), bone).toBe(true);
    for (const bone of ['hips', 'thigh_l', 'toe_r']) expect(same(mixed.get(bone)!, runOnly.get(bone)!), bone).toBe(true);
    // 而且这几根骨骼上两个片段的姿势真的不一样（不然上面什么也没证明）。
    for (const bone of ['spine', 'hand_r', 'hips', 'thigh_l']) expect(same(runOnly.get(bone)!, attackOnly.get(bone)!), bone).toBe(false);
  });

  it('过渡用的遮罩现做现还：播放器手里那份是唯一的一份，换下来就没了；过渡完遮罩全撤掉', () => {
    const rig = rigs.get('monster.orc_brute')!;
    const masks = () => [...rig.world.get(rig.instance.root, AnimationPlayer).unwrap().masks] as number[];
    const refs = (mask: number) => rig.world.sharedRefs.refcount(mask as never);
    const v = rig.runSpeed;
    const script = [...beats(12, () => ({ moveSpeed: v })), ...beats(20, (i) => ({ moveSpeed: i < 10 ? v : 0, attackAge: i * DT }))];
    // 叠加当中：攻击片段用“只管上半身”，run 用“只管下半身”，两个都是长期留着的（实例自己一份 + 播放器一份）。
    rig.play(script.slice(0, 20), [], 19);
    const steady = masks().filter((m) => m !== 0);
    expect(steady.map(refs)).toEqual([2, 2]);
    // 停下后第 2 拍：run 还在淡出（只管下半身），攻击片段“上半身满、下半身淡了一部分”，这个遮罩是现做的。
    rig.play(script.slice(0, 24), [], 23);
    const passing = masks().filter((m) => m !== 0 && !steady.includes(m));
    expect(passing).toHaveLength(1);
    expect(refs(passing[0]!)).toBe(1);
    rig.play(script, [], script.length - 1);
    expect(masks()).toEqual([]);
    expect(refs(passing[0]!)).toBe(0);
  });
});

describe('真实模型：换动作时武器和脚一帧不许跳太远（跑步的各个相位都走一遍）', () => {
  it.each(SUBJECTS)('$slot', ({ slot, attack, weapon, toe, limit }) => {
    const rig = rigs.get(slot)!, v = rig.runSpeed;
    const A = Math.round(rig.seconds(attack) / DT), H = Math.round(rig.seconds('hit') / DT);
    const run = (n: number) => beats(n, () => ({ moveSpeed: v }));
    /** 第 at 拍换动作：量从换之前那一拍起的 WATCH 拍。 */
    const watch = (list: readonly Beat[], at: number) => {
      const [w, t] = rig.play(list.slice(0, at + WATCH), [weapon, toe], at - 1);
      return { weapon: largestStep(w!), toe: largestStep(t!) };
    };
    const most = { stop: 0, end: 0, hit: 0, fall: 0, toe: 0 };
    const note = (kind: 'stop' | 'end' | 'hit' | 'fall' | null, got: { weapon: number; toe: number }) => {
      if (kind !== null) most[kind] = Math.max(most[kind], got.weapon);
      most.toe = Math.max(most.toe, got.toe);
    };
    for (const n of phases(rig)) {
      // 打到一半停下。从第 8 拍起停：更早的话武器本来就还在往下砸，一帧一两米是动作自己的速度（下一条测试管开头那几拍）。
      for (const s of [8, 12, 20]) note('stop', watch([...run(n), ...beats(s + WATCH, (i) => ({ moveSpeed: i < s ? v : 0, attackAge: i * DT }))], n + s));
      // 站着打到一半起跑（只看脚：上半身没有理由动，和上一条是同一件事）。
      for (const s of [4, 12]) note(null, watch([...beats(8, () => ({})), ...beats(s + WATCH, (i) => ({ moveSpeed: i < s ? 0 : v, attackAge: i * DT }))], 8 + s));
      // 边跑边打、边跑边挨打的收尾：动作播完，上半身回到跑步。
      note('end', watch([...run(n), ...beats(A + WATCH, (i) => ({ moveSpeed: v, attackAge: i * DT }))], n + A));
      note('end', watch([...run(n), ...beats(H + WATCH, (i) => ({ moveSpeed: v, hitAge: i * DT }))], n + H));
      // 边跑边挨打的开头，和挨到一半停下。
      note('hit', watch([...run(n), ...beats(WATCH, (i) => ({ moveSpeed: v, hitAge: i * DT }))], n));
      note('hit', watch([...run(n), ...beats(6 + WATCH, (i) => ({ moveSpeed: i < 6 ? v : 0, hitAge: i * DT }))], n + 6));
      // 边跑边打的时候被打死 / 打晕。
      for (const s of [6, 14]) {
        note('fall', watch([...run(n), ...beats(s, (i) => ({ moveSpeed: v, attackAge: i * DT })), ...beats(WATCH, (i) => ({ deadFor: i * DT }))], n + s));
        note('fall', watch([...run(n), ...beats(s, (i) => ({ moveSpeed: v, attackAge: i * DT })), ...beats(WATCH, () => ({ stunned: true }))], n + s));
      }
    }
    const show = (o: Record<string, number>) => Object.entries(o).map(([k, d]) => `${k} ${d.toFixed(2)}`).join('，');
    console.log(`[叠加过渡] ${slot} 一帧最多走（米）：${show(most)}（上限 ${show(limit)}）`);
    for (const [kind, d] of Object.entries(most)) expect(d, kind).toBeLessThan(limit[kind as keyof typeof limit]);
  });

  it('淡入够短：伤害落下的那一下，命中姿势照样到位（出手后 0.05 秒起，和“上半身早就完全换好了”的姿势差不到 1 厘米）', () => {
    for (const { slot, weapon } of SUBJECTS) {
      const rig = rigs.get(slot)!, v = rig.runSpeed;
      for (const n of phases(rig).filter((_, i) => i % 3 === 0)) {
        const track = rig.play([...beats(n, () => ({ moveSpeed: v })), ...beats(6, (i) => ({ moveSpeed: v, attackAge: i * DT }))], [weapon], n)[0]!;
        for (const k of [3, 4, 5]) {
          // 对照：跑到同一个相位，攻击片段从 12 拍以前就停在这个时间上。
          const full = rig.play([...beats(n + k - 11, () => ({ moveSpeed: v })), ...beats(12, () => ({ moveSpeed: v, attackAge: k * DT }))], [weapon], n + k)[0]!;
          expect(full).toHaveLength(1);
          expect(distance(track[k]!, full[0]!), `${slot} 第 ${k} 拍`).toBeLessThan(0.01);
        }
      }
    }
  });
});

describe('古龙的叠加（脖子和翅膀的共同上级 upper 往下，播攻击 / 受击 / 怒吼）', () => {
  it('边走边挨打：头照样甩到位，四条腿和尾巴还在走；开始和结束都是淡过去的', () => {
    const rig = rigs.get('monster.ember_dragon')!, v = rig.runSpeed;
    expect(rig.instance.overlayStates).toEqual(['attack', 'hit', 'roar'] satisfies AnimState[]);
    const head: TipRule = { bone: 'head' }, foot: TipRule = { bone: 'forefoot_l' };
    let step = 0, off = 0;
    for (const n of phases(rig)) {
      const script = [...beats(n, () => ({ moveSpeed: v })), ...beats(32, (i) => ({ moveSpeed: v, hitAge: i * DT }))];
      const [h, f] = rig.play(script, [head, foot], n - 1);
      const [calmHead, calmFoot] = rig.play(beats(n + 32, () => ({ moveSpeed: v })), [head, foot], n - 1);
      step = Math.max(step, largestStep(h!));
      // 腿和没挨打时一模一样。
      f!.forEach((p, i) => expect(distance(p, calmFoot![i]!)).toBeLessThan(1e-4));
      off = Math.max(off, ...h!.map((p, i) => distance(p, calmHead![i]!)));
    }
    console.log(`[叠加过渡] 古龙边走边挨打：头最多甩开 ${off.toFixed(2)} 米，一帧最多走 ${step.toFixed(2)} 米`);
    expect(off).toBeGreaterThan(0.8);
    // 旧代码：开始 0.45 米，结束 0.32 米。
    expect(step).toBeLessThan(0.3);
  });
});

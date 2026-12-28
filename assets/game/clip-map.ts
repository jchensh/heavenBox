/**
 * 动画状态 → 动画片段的对应关系，和“这一帧每个片段播到哪、占多大比重”的计算（纯函数 / 纯数据，不碰引擎，可单测）。
 *
 * 引擎没有现成的动画状态机：它只提供“一组片段，各自的时间和权重由游戏代码写”。
 * 所以这里做三件事：
 *  1. 约定十一种状态（站 / 跑 / 砍 / 受击 / 倒地 / 突进 / 回旋斩 / 搜刮 / 眩晕，和首领才有的怒吼 / 从天而降）各自找哪些名字的片段；
 *  2. 文件里没有某个片段时怎么退（见 FALLBACK 和下面的表）；
 *  3. 每帧算出各片段的时间和权重（状态切换时用约 0.1 秒交叉淡入淡出）；
 *  4. 上半身叠加：清单里给槽位写了 overlay 的模型，边跑边砍 / 边跑边挨打时腿继续播 run，上半身播 attack / hit。
 *     上半身和下半身各有一份自己的权重、各自淡入淡出（谁管哪些骨骼由 model-instance.ts 写给引擎的遮罩决定），
 *     所以叠加开始、结束、打到一半停下、打到一半被打死，哪一半都不会一帧跳过去。没写 overlay 的模型两半永远一样，就是整身切换。
 *
 * 缺片段时的退路（文档里也写了，见 assets/models/README.md）：
 *   run 缺        → 用 idle
 *   dash 缺       → 用 run（再缺用 idle），突进的位移本来就是规则层给的
 *   attack 缺     → 保持站 / 跑，不出手势（伤害数字和刀光特效照常）
 *   whirlwind 缺  → 用 attack；再缺就保持站 / 跑，由代码把整个模型转两圈（codeSpin）
 *   hit 缺        → 保持当前动作
 *   stun / loot 缺→ 用 idle（头顶的眩晕 / 搜刮标记照常）
 *   roar / arrive 缺 → 不进这两种状态（只有古龙有；没有 arrive 的首领照旧“从地里拔起来”）
 *   cleave / sweep 缺 → 借 attack（前摇时举着不动，放出来那一刻劈下去）；再缺就保持站 / 跑
 *   cast 缺       → 保持站 / 跑
 *   death 缺      → 停在 idle 的姿势，由代码把整个模型向后放倒（codeTilt）
 */

import type { ClassSkillId } from '../sim/types.ts';

export const ANIM_STATES = ['idle', 'run', 'attack', 'hit', 'death', 'dash', 'whirlwind', 'loot', 'stun', 'roar', 'arrive'] as const;
/** 职业技能专用的三种动作：直劈 / 横扫 / 施法。只有战士有，缺了就安静地走退路，不算在 missingStates 里。 */
export const SKILL_STATES = ['cleave', 'sweep', 'cast'] as const;
export type AnimState = (typeof ANIM_STATES)[number] | (typeof SKILL_STATES)[number];

/** 每种状态默认找的片段名（按 docs/asset-list.md 的命名）。写了多个的会轮换着播。 */
export const DEFAULT_CLIP_NAMES: Readonly<Record<AnimState, readonly string[]>> = {
  idle: ['idle'],
  run: ['run'],
  attack: ['attack_1', 'attack_2', 'attack', 'attack_bite', 'attack_tail'],
  hit: ['hit'],
  death: ['death'],
  dash: ['skill_dash'],
  whirlwind: ['skill_whirl'],
  loot: ['loot_loop'],
  stun: ['stun'],
  roar: ['roar'],
  arrive: ['arrive'],
  cleave: ['skill_cleave'],
  sweep: ['skill_sweep'],
  cast: ['skill_cast'],
};
/** 搜刮的进入动作（播完接 loot 的循环段）；没有就直接进循环段。 */
export const LOOT_INTRO_CLIP = 'loot_in';

/** 循环播放的状态；其余的播一遍停在最后一帧。 */
const LOOPING: Readonly<Record<AnimState, boolean>> = {
  idle: true, run: true, attack: false, hit: false, death: false, dash: false, whirlwind: false, loot: true, stun: true, roar: false, arrive: false,
  cleave: false, sweep: false, cast: false,
};

/** 没有片段时退到哪个状态；'base' = 保持站 / 跑。 */
const FALLBACK: Readonly<Record<AnimState, AnimState | 'base' | 'none'>> = {
  idle: 'none',
  run: 'idle',
  attack: 'base',
  hit: 'base',
  death: 'idle',
  dash: 'run',
  whirlwind: 'attack',
  loot: 'idle',
  stun: 'idle',
  roar: 'base',
  arrive: 'idle',
  cleave: 'attack',
  sweep: 'attack',
  cast: 'base',
};

/** 没有片段可参考时，各个一次性动作按多长算（秒）。 */
export const DEFAULT_ONE_SHOT_SECONDS = { attack: 0.5, whirlwind: 0.5, hit: 0.3, death: 0.7, dash: 0.25, roar: 0, arrive: 0, cleave: 0, sweep: 0, cast: 0 } as const;
/** 交叉淡入淡出的时长（秒）。 */
export const BLEND_SECONDS = 0.1;
/**
 * 边跑边出手 / 边跑边挨打时，上半身换成那个动作用多久（秒）。比平时的 0.1 秒短：伤害在出手那一步就结算了，
 * 动作的命中姿势在片段的第 1～2 帧（0.03～0.07 秒），淡入拖得长，命中那一下就被盖住了。
 */
export const OVERLAY_BLEND_SECONDS = 1 / 15;

export interface ClipInfo {
  readonly name: string;
  /** 秒。 */
  readonly duration: number;
}

/** 每种状态实际能用的片段（下标指向 clips 数组）。 */
export interface ClipTable {
  readonly clips: readonly ClipInfo[];
  readonly byState: Readonly<Record<AnimState, readonly number[]>>;
  /** loot_in 的下标；没有为 -1。 */
  readonly lootIntro: number;
}

/** 按“默认名 + 槽位里写的覆盖”把文件里有的片段分到各个状态。 */
export function buildClipTable(clips: readonly ClipInfo[], overrides: Readonly<Partial<Record<AnimState, readonly string[]>>> = {}): ClipTable {
  const index = new Map<string, number>();
  clips.forEach((clip, i) => index.set(clip.name, i));
  const byState = {} as Record<AnimState, number[]>;
  for (const state of [...ANIM_STATES, ...SKILL_STATES]) {
    const names = overrides[state] ?? DEFAULT_CLIP_NAMES[state];
    byState[state] = names.map((name) => index.get(name) ?? -1).filter((i) => i >= 0);
  }
  return { clips, byState, lootIntro: index.get(LOOT_INTRO_CLIP) ?? -1 };
}

/** 哪些状态没有自己的片段（要走退路）。 */
export function missingStates(table: ClipTable): AnimState[] {
  return ANIM_STATES.filter((state) => table.byState[state].length === 0);
}

/** 一个一次性动作有多长：有片段用片段的（多个取最长），没有用默认值。 */
export function oneShotSeconds(table: ClipTable, state: keyof typeof DEFAULT_ONE_SHOT_SECONDS): number {
  let best = 0;
  for (const i of table.byState[state]) best = Math.max(best, table.clips[i]!.duration);
  return best > 0 ? best : DEFAULT_ONE_SHOT_SECONDS[state];
}

/** 正在放、或者刚放出来的职业技能。 */
export interface SkillFacts {
  readonly id: ClassSkillId;
  /** 前摇走了几成（0～1）；已经放出来了为 -1。 */
  readonly windup: number;
  /** 放出来多久了（秒）；还在前摇时不用。 */
  readonly age: number;
}

/**
 * 每个技能用哪种动作、打中的姿势在片段的第几秒。
 * 血契的钢刃回旋播横扫：前摇由代码把身子往反方向拧（whirlTwist），放出来以后停在“斧子挥到正前方”的姿势，由代码带着整个人转一圈（whirlTurn），转完再收招。
 * 不用现有的 skill_whirl：那一段是回旋踢，人横在空中、斧子停在另一边，和扫一圈的刀光对不上。没有职业的人照旧播它（whirlAge 管）。
 */
export const SKILL_MOVES: Readonly<Record<ClassSkillId, { readonly state: 'cleave' | 'sweep' | 'cast'; readonly hit: number }>> = {
  verdict: { state: 'cleave', hit: 0.35 },
  finale: { state: 'cleave', hit: 0.35 },
  skim: { state: 'sweep', hit: 0.25 },
  'mist-blade': { state: 'sweep', hit: 0.25 },
  'crimson-tide': { state: 'cast', hit: 0.3 },
  'long-gale': { state: 'cast', hit: 0.3 },
  'thousand-mist': { state: 'cast', hit: 0.3 },
  whirl: { state: 'sweep', hit: 0.25 },
};
/** 借用普通攻击的片段时，打中的姿势在第几秒（普攻片段一开头就是命中帧，见 docs/asset-list.md 3.2）。 */
const ATTACK_HIT = 0.05;

/**
 * 技能动作现在该播哪种、播到第几秒：前摇里把“开头到命中帧”拉伸到前摇那么长，放出来那一刻正好在命中帧，之后按原速收招。
 * 钢刃回旋放出来以后先停在命中帧，等整个人转完那一圈（WHIRL_SPIN_SECONDS）再收招；没有横扫片段的模型不借普攻，照旧播回旋斩（whirlAge 管）。
 * 播完了、或者没有能用的片段返回 null（照平时的站 / 跑 / 攻击走）。
 */
export function skillAction(skill: SkillFacts, table: ClipTable): { readonly state: AnimState; readonly time: number } | null {
  const move = SKILL_MOVES[skill.id];
  const own = table.byState[move.state].length > 0, spin = skill.id === 'whirl';
  if (!own && (spin || move.state === 'cast' || table.byState.attack.length === 0)) return null;
  const state = own ? move.state : 'attack', hit = own ? move.hit : ATTACK_HIT;
  const time = skill.windup >= 0 ? skill.windup * hit : hit + (spin ? Math.max(0, skill.age - WHIRL_SPIN_SECONDS) : skill.age);
  return time < 0 || time >= oneShotSeconds(table, state) ? null : { state, time };
}

/** 钢刃回旋的前摇：身子往反方向拧这么多弧度蓄力，放出来以后这么多秒内松开。 */
const WHIRL_WIND = 1.05;
const WHIRL_UNWIND_SECONDS = 0.1;
export function whirlTwist(skill: SkillFacts | null): number {
  if (skill === null || skill.id !== 'whirl') return 0;
  const k = skill.windup >= 0 ? skill.windup : 1 - skill.age / WHIRL_UNWIND_SECONDS, t = Math.min(1, Math.max(0, k));
  return t === 0 ? 0 : -WHIRL_WIND * t * t * (3 - 2 * t);
}

/** 血契的钢刃回旋：放出来以后整个人用多少秒转完一圈。 */
export const WHIRL_SPIN_SECONDS = 0.25;
/**
 * 放出来 seconds 秒时，整个人比面朝的方向多转了多少弧度：从蓄力拧着的角度开始，松开的同时转满一整圈（方位角变大，和横扫挥的方向一致），转完停在 2π。
 * 刀光（class-ult-bloodpact.ts）的刀头也用这个函数，转圈时面朝的方向又停着不变（actor-view.ts 的 updateFighter），所以放完接着跑动，斧子和刀光也在同一个方向。seconds 要用真实经过的时间，不扣“顿”，不然人会落在刀光后面。
 */
export const whirlTurn = (seconds: number): number => (seconds < 0 ? 0 : whirlTwist({ id: 'whirl', windup: -1, age: seconds }) + Math.PI * 2 * Math.min(1, seconds / WHIRL_SPIN_SECONDS));

/** 画面层从规则状态里读出来的“这个单位现在在干什么”。时间都是秒；没发生过的填一个大数（如 9）。 */
export interface AnimFacts {
  /** 死了多久；活着为 -1。 */
  readonly deadFor: number;
  readonly stunned: boolean;
  readonly looting: boolean;
  /** 距上一次回旋斩 / 普通攻击 / 受击多久。 */
  readonly whirlAge: number;
  readonly attackAge: number;
  readonly hitAge: number;
  readonly dashing: boolean;
  /** 首领专用（别的单位不填）：开始怒吼 / 开始从天而降多久了；没在做为 -1。 */
  readonly roarAge?: number;
  readonly arriveAge?: number;
  /** 移动速度（米 / 秒）。 */
  readonly moveSpeed: number;
  /** 职业技能；没有职业的人不填。 */
  readonly skill?: SkillFacts | null;
}

export interface AnimChoice {
  readonly state: AnimState;
  /** 这个状态已经持续了多久（一次性动作用它当播放时间）；循环状态填 -1，由驱动自己计时。 */
  readonly age: number;
  /** 没有专门片段时保持的底层动作。 */
  readonly base: 'idle' | 'run';
}

/** 走得比这个快才算“跑”（米 / 秒）。 */
export const RUN_THRESHOLD = 0.3;

/**
 * 按优先级选状态：从天而降 > 倒地 > 眩晕 > 搜刮 > 职业技能 > 回旋斩 > 突进 > 攻击 > 怒吼 > 受击 > 跑 > 站。
 * 职业技能放出来以后的收招，会被接着来的突进和普攻打断（前摇里规则本来就不让做这两件事）；钢刃回旋转圈的那 0.25 秒不打断。
 * 从天而降排在倒地前面：那时规则层里这只首领还算死着（下一步才活过来）。
 * 没有 hit 片段时不进 hit 状态（否则会打断跑步循环却什么也不演）。
 */
export function pickAnimState(facts: AnimFacts, table: ClipTable): AnimChoice {
  const base: 'idle' | 'run' = facts.moveSpeed > RUN_THRESHOLD ? 'run' : 'idle';
  if (facts.arriveAge !== undefined && facts.arriveAge >= 0 && table.byState.arrive.length > 0) return { state: 'arrive', age: facts.arriveAge, base: 'idle' };
  if (facts.deadFor >= 0) return { state: 'death', age: facts.deadFor, base: 'idle' };
  if (facts.stunned) return { state: 'stun', age: -1, base: 'idle' };
  if (facts.looting) return { state: 'loot', age: -1, base: 'idle' };
  const skill = facts.skill ?? null;
  const spinning = skill !== null && skill.id === 'whirl' && skill.windup < 0 && skill.age < WHIRL_SPIN_SECONDS;
  if (skill !== null && (skill.windup >= 0 || spinning || !(facts.dashing || (facts.attackAge >= 0 && facts.attackAge < skill.age - 0.02)))) {
    const action = skillAction(skill, table);
    if (action !== null) return { state: action.state, age: action.time, base };
  }
  // 有职业的人、模型又有横扫片段：回旋在上面演过了，收招被打断时不能再掉进回旋踢。
  const kick = skill === null || table.byState.sweep.length === 0;
  if (kick && facts.whirlAge >= 0 && facts.whirlAge < oneShotSeconds(table, 'whirlwind')) return { state: 'whirlwind', age: facts.whirlAge, base };
  if (facts.dashing) return { state: 'dash', age: -1, base: 'run' };
  if (facts.attackAge >= 0 && facts.attackAge < oneShotSeconds(table, 'attack')) return { state: 'attack', age: facts.attackAge, base };
  if (facts.roarAge !== undefined && facts.roarAge >= 0 && facts.roarAge < oneShotSeconds(table, 'roar')) return { state: 'roar', age: facts.roarAge, base };
  if (table.byState.hit.length > 0 && facts.hitAge >= 0 && facts.hitAge < oneShotSeconds(table, 'hit')) return { state: 'hit', age: facts.hitAge, base };
  return { state: base, age: -1, base };
}

export interface DriverResult {
  /** 这一帧主要在播的片段下标；没有任何片段为 -1。 */
  readonly clip: number;
  /** 上半身叠加时，下半身在播的那个片段（run）的下标；没有叠加为 -1。 */
  readonly under: number;
  /** 回旋斩没有片段可用：请代码把整个模型转两圈。 */
  readonly codeSpin: boolean;
  /** 倒地没有片段可用：请代码把整个模型向后放倒。 */
  readonly codeTilt: boolean;
}

/**
 * 一个模型实例的动画驱动：每帧调 step，然后把 times / weights 原样写进引擎的 AnimationPlayer
 *（播放速度一律写 0：时间完全由这里给，所以同样的输入永远得到同样的姿势）。
 */
export class ClipDriver {
  readonly times: number[];
  /**
   * 写给引擎的权重，加起来恒为 1。一个片段的下半身和上半身的权重不一样时，这里放的是大的那个（再归一化），
   * 差多少由 model-instance.ts 用遮罩补上（见 lower / upper）。
   */
  readonly weights: number[];
  /**
   * 每个片段在下半身 / 上半身各占多大比重，各自加起来恒为 1。引擎按骨骼归一化（同一根骨骼上各片段的“权重 × 遮罩”先加权平均、再除以它们的和），
   * 所以两半互不影响。平时两份逐个相等 = 不用遮罩；只有叠加的时候、和叠加刚开始 / 刚结束的那零点几秒才不一样。
   */
  readonly lower: number[];
  readonly upper: number[];
  private state: AnimState | null = null;
  /** 当前状态持续了多久（循环状态用）。 */
  private stateClock = 0;
  private idleClock = 0;
  private runClock = 0;
  /**
   * 现在是不是在叠加：overlayClip 播在上半身、underClip 播在下半身；都是 -1 = 整身播一个动作（上一次叠加可能还在淡出，看 lower / upper）。
   */
  overlayClip = -1;
  underClip = -1;
  /** 上半身正在换成哪个片段、用多久换完。快慢在换目标的那一刻就定死：淡到一半脚下停了 / 跑起来了，不会中途变速。 */
  private upperClip = -1;
  private upperSeconds = BLEND_SECONDS;

  constructor(readonly table: ClipTable) {
    this.times = table.clips.map(() => 0);
    this.weights = table.clips.map(() => 0);
    this.lower = table.clips.map(() => 0);
    this.upper = table.clips.map(() => 0);
  }

  /** 复位（新的一局 / 实例换给另一个单位）：下一帧直接跳到目标姿势，不做淡入淡出。 */
  reset(): void {
    this.state = null;
    this.stateClock = 0;
    this.idleClock = 0;
    this.runClock = 0;
    this.weights.fill(0);
    this.lower.fill(0);
    this.upper.fill(0);
    this.times.fill(0);
    this.overlayClip = -1;
    this.underClip = -1;
    this.upperClip = -1;
  }

  /**
   * choice = pickAnimState 的结果；dt = 这一帧的秒数；runScale = 跑步循环的播放速度倍数（实际速度 / 设计速度）；
   * variant = 同一状态有多个片段时用哪一个（比如第几次攻击）。
   * overlay = 这个模型哪些状态可以只播上半身（模型有上半身遮罩时由调用方传入；不传 = 全部整身播）：
   *   状态在 overlay 里、底层动作是 run、两边都有自己的片段时，下半身的目标是 run、上半身的目标是这个状态的片段；其余时候两半的目标是同一个片段。
   */
  step(choice: AnimChoice, dt: number, runScale = 1, variant = 0, overlay: readonly AnimState[] = []): DriverResult {
    const table = this.table;
    const snap = this.state === null;
    if (choice.state !== this.state) {
      this.state = choice.state;
      this.stateClock = 0;
    } else {
      this.stateClock += dt;
    }
    this.idleClock += dt;
    this.runClock += dt * runScale;

    // 沿着退路找到第一个有片段的状态。
    const codeSpin = choice.state === 'whirlwind' && table.byState.whirlwind.length === 0 && table.byState.attack.length === 0;
    const codeTilt = choice.state === 'death' && table.byState.death.length === 0;
    let state: AnimState = choice.state;
    for (let guard = 0; guard < 5 && table.byState[state].length === 0; guard += 1) {
      const next: AnimState | 'base' | 'none' = FALLBACK[state];
      if (next === 'none') break;
      state = next === 'base' ? choice.base : next;
    }
    const list = table.byState[state];
    if (list.length === 0) {
      for (const half of [this.weights, this.lower, this.upper]) half.fill(0);
      this.overlayClip = -1;
      this.underClip = -1;
      return { clip: -1, under: -1, codeSpin, codeTilt };
    }

    let target = list[((variant % list.length) + list.length) % list.length]!;
    let time: number;
    // 走了退路（比如回旋斩借用攻击的片段）时，播放时间仍然按原状态的时间算。
    const age = choice.age >= 0 ? choice.age : this.stateClock;
    if (state === 'loot' && table.lootIntro >= 0 && age < table.clips[table.lootIntro]!.duration) {
      target = table.lootIntro;
      time = age;
    } else if (LOOPING[state]) {
      const duration = Math.max(1e-3, table.clips[target]!.duration);
      const clock = state === 'idle' ? this.idleClock : state === 'run' ? this.runClock : state === 'loot' && table.lootIntro >= 0 ? age - table.clips[table.lootIntro]!.duration : age;
      time = ((clock % duration) + duration) % duration;
    } else {
      // 一次性：停在最后一帧（留一点余量，免得刚好等于时长时被当成回到第 0 帧）。
      time = Math.min(Math.max(0, age), Math.max(0, table.clips[target]!.duration - 1e-3));
    }
    this.times[target] = time;

    // 上半身叠加：没走退路（这个状态有自己的片段）、底层是跑、并且有 run 片段时，run 照常循环着播。
    let under = -1;
    if (state === choice.state && choice.base === 'run' && overlay.includes(state) && table.byState.run.length > 0) {
      under = table.byState.run[0]!;
      const duration = Math.max(1e-3, table.clips[under]!.duration);
      this.times[under] = ((this.runClock % duration) + duration) % duration;
    }
    this.overlayClip = under < 0 ? -1 : target;
    this.underClip = under;

    // 下半身和上半身各走各的。打到一半停下来时，上半身的目标没变（还是这个攻击片段），所以它纹丝不动，只有腿从 run 淡到攻击片段里的站姿；
    // 站着打到一半又跑起来是反过来的同一件事。
    fadeToward(this.lower, under < 0 ? target : under, snap ? 1 : dt / BLEND_SECONDS);
    if (target !== this.upperClip) {
      this.upperClip = target;
      this.upperSeconds = under < 0 ? BLEND_SECONDS : OVERLAY_BLEND_SECONDS;
    }
    fadeToward(this.upper, target, snap ? 1 : dt / this.upperSeconds);
    let sum = 0;
    for (let i = 0; i < this.weights.length; i += 1) sum += this.weights[i] = Math.max(this.lower[i]!, this.upper[i]!);
    // 和是 0 只有一种情况：上一帧一个能播的片段都没有（模型缺 idle），这一帧又没走时间。除下去会得到 NaN。
    if (sum > 0) for (let i = 0; i < this.weights.length; i += 1) this.weights[i] = this.weights[i]! / sum;
    return { clip: target, under, codeSpin, codeTilt };
  }
}

/** 把一组权重朝“全给 target”匀速推一步（每帧最多变 step），推完仍然加起来等于 1。 */
function fadeToward(weights: number[], target: number, step: number): void {
  const k = Math.min(1, step);
  let sum = 0;
  for (let i = 0; i < weights.length; i += 1) {
    const w = weights[i]! + Math.min(k, Math.max(-k, (i === target ? 1 : 0) - weights[i]!));
    weights[i] = w;
    sum += w;
  }
  if (sum > 0) for (let i = 0; i < weights.length; i += 1) weights[i] = weights[i]! / sum;
}

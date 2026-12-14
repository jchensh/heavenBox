/**
 * 动画状态 → 动画片段的对应关系，和“这一帧每个片段播到哪、占多大比重”的计算（纯函数 / 纯数据，不碰引擎，可单测）。
 *
 * 引擎没有现成的动画状态机：它只提供“一组片段，各自的时间和权重由游戏代码写”。
 * 所以这里做三件事：
 *  1. 约定九种状态（站 / 跑 / 砍 / 受击 / 倒地 / 突进 / 回旋斩 / 搜刮 / 眩晕）各自找哪些名字的片段；
 *  2. 文件里没有某个片段时怎么退（见 FALLBACK 和下面的表）；
 *  3. 每帧算出各片段的时间和权重（状态切换时用约 0.1 秒交叉淡入淡出）；
 *  4. 上半身叠加：清单里给槽位写了 overlay 的模型，边跑边砍 / 边跑边挨打时腿继续播 run，上半身播 attack / hit
 *     （两个片段同时满权重，谁管哪些骨骼由 model-instance.ts 写给引擎的遮罩决定）。没写 overlay 的模型一律整身切换。
 *
 * 缺片段时的退路（文档里也写了，见 assets/models/README.md）：
 *   run 缺        → 用 idle
 *   dash 缺       → 用 run（再缺用 idle），突进的位移本来就是规则层给的
 *   attack 缺     → 保持站 / 跑，不出手势（伤害数字和刀光特效照常）
 *   whirlwind 缺  → 用 attack；再缺就保持站 / 跑，由代码把整个模型转两圈（codeSpin）
 *   hit 缺        → 保持当前动作
 *   stun / loot 缺→ 用 idle（头顶的眩晕 / 搜刮标记照常）
 *   death 缺      → 停在 idle 的姿势，由代码把整个模型向后放倒（codeTilt）
 */

export const ANIM_STATES = ['idle', 'run', 'attack', 'hit', 'death', 'dash', 'whirlwind', 'loot', 'stun'] as const;
export type AnimState = (typeof ANIM_STATES)[number];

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
};
/** 搜刮的进入动作（播完接 loot 的循环段）；没有就直接进循环段。 */
export const LOOT_INTRO_CLIP = 'loot_in';

/** 循环播放的状态；其余的播一遍停在最后一帧。 */
const LOOPING: Readonly<Record<AnimState, boolean>> = {
  idle: true, run: true, attack: false, hit: false, death: false, dash: false, whirlwind: false, loot: true, stun: true,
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
};

/** 没有片段可参考时，各个一次性动作按多长算（秒）。 */
export const DEFAULT_ONE_SHOT_SECONDS = { attack: 0.5, whirlwind: 0.5, hit: 0.3, death: 0.7, dash: 0.25 } as const;
/** 交叉淡入淡出的时长（秒）。 */
export const BLEND_SECONDS = 0.1;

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
  for (const state of ANIM_STATES) {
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
export function oneShotSeconds(table: ClipTable, state: 'attack' | 'whirlwind' | 'hit' | 'death' | 'dash'): number {
  let best = 0;
  for (const i of table.byState[state]) best = Math.max(best, table.clips[i]!.duration);
  return best > 0 ? best : DEFAULT_ONE_SHOT_SECONDS[state];
}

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
  /** 移动速度（米 / 秒）。 */
  readonly moveSpeed: number;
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
 * 按优先级选状态：倒地 > 眩晕 > 搜刮 > 回旋斩 > 突进 > 攻击 > 受击 > 跑 > 站。
 * 没有 hit 片段时不进 hit 状态（否则会打断跑步循环却什么也不演）。
 */
export function pickAnimState(facts: AnimFacts, table: ClipTable): AnimChoice {
  const base: 'idle' | 'run' = facts.moveSpeed > RUN_THRESHOLD ? 'run' : 'idle';
  if (facts.deadFor >= 0) return { state: 'death', age: facts.deadFor, base: 'idle' };
  if (facts.stunned) return { state: 'stun', age: -1, base: 'idle' };
  if (facts.looting) return { state: 'loot', age: -1, base: 'idle' };
  if (facts.whirlAge >= 0 && facts.whirlAge < oneShotSeconds(table, 'whirlwind')) return { state: 'whirlwind', age: facts.whirlAge, base };
  if (facts.dashing) return { state: 'dash', age: -1, base: 'run' };
  if (facts.attackAge >= 0 && facts.attackAge < oneShotSeconds(table, 'attack')) return { state: 'attack', age: facts.attackAge, base };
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
  readonly weights: number[];
  private state: AnimState | null = null;
  /** 当前状态持续了多久（循环状态用）。 */
  private stateClock = 0;
  private idleClock = 0;
  private runClock = 0;
  /**
   * 上半身叠加的现状（给 model-instance 写遮罩用）：overlayClip 只管上半身、underClip 只管下半身；都是 -1 = 没有叠加。
   */
  overlayClip = -1;
  underClip = -1;

  constructor(readonly table: ClipTable) {
    this.times = table.clips.map(() => 0);
    this.weights = table.clips.map(() => 0);
  }

  /** 复位（新的一局 / 实例换给另一个单位）：下一帧直接跳到目标姿势，不做淡入淡出。 */
  reset(): void {
    this.state = null;
    this.stateClock = 0;
    this.idleClock = 0;
    this.runClock = 0;
    this.weights.fill(0);
    this.times.fill(0);
    this.overlayClip = -1;
    this.underClip = -1;
  }

  /**
   * choice = pickAnimState 的结果；dt = 这一帧的秒数；runScale = 跑步循环的播放速度倍数（实际速度 / 设计速度）；
   * variant = 同一状态有多个片段时用哪一个（比如第几次攻击）。
   * overlay = 这个模型哪些状态可以只播上半身（模型有上半身遮罩时由调用方传入；不传 = 全部整身播）：
   *   状态在 overlay 里、底层动作是 run、两边都有自己的片段时，run 继续满权重播（只管下半身），这个状态的片段也满权重播（只管上半身）。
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
      this.weights.fill(0);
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

    const k = snap ? 1 : Math.min(1, dt / BLEND_SECONDS);
    let sum = 0;
    for (let i = 0; i < this.weights.length; i += 1) {
      // 叠加时两个片段各占一半（权重之和仍是 1；它们管的骨骼不重叠，引擎按骨骼各自归一化，所以每根骨骼上都是满权重）。
      const goal = i === target || i === under ? (under < 0 ? 1 : 0.5) : 0;
      // 匀速过渡：每帧最多变 k，BLEND_SECONDS 之内一定换完。
      const w = this.weights[i]! + Math.min(k, Math.max(-k, goal - this.weights[i]!));
      this.weights[i] = w;
      sum += w;
    }
    if (sum > 0) for (let i = 0; i < this.weights.length; i += 1) this.weights[i] = this.weights[i]! / sum;
    return { clip: target, under, codeSpin, codeTilt };
  }
}

/**
 * 很轻量的合成音效（Web Audio，不用任何音频文件）：命中、暴击、受伤、换上装备、升段、连杀、击杀、缩圈警报、技能、首领降临、古龙的重招、四个职业的 12 个技能和机制。
 * 每种音效 = 几个滑音（SFX_TONES）+ 可选的几段噪声（SFX_NOISES，负责“脆”“风声”“碎石”）。
 * 唯一一个持续的声音是赤潮的低鸣（SFX_HUM + hum()）：响多久看比赛状态，不是定死的长度。
 * 所有声音都过同一个限幅器再出去，同时发声的数量也有上限：混战里只会显得满，不会爆音。
 * 浏览器不允许页面一打开就出声，所以 AudioContext 要等玩家第一次按键 / 点击后才创建；在那之前的音效直接丢弃。
 */
import type { ClassId, ClassProc, ClassSkillId } from '../sim/types.ts';

export type SfxName = 'hit' | 'crit' | 'whirl-hit' | 'hurt' | 'hurt-heavy' | 'upgrade' | 'tierup' | 'streak' | 'kill' | 'slay' | 'circle' | 'dash' | 'whirlwind' | 'win' | 'boss'
  | 'dragon-slam' | 'dragon-land' | 'dragon-roar' | 'dragon-breath'
  // 职业：三个新的空格（逐风沿用 dash）、八个 Q / 大招（血契的 Q 是加厚的 whirlwind；没有职业时的回旋还用原来那个）
  | 'press-step' | 'blood-dash' | 'mist-step'
  | 'verdict' | 'finale' | 'blood-whirl' | 'crimson-tide' | 'skim' | 'long-gale' | 'mist-blade' | 'thousand-mist'
  // 前摇预备音（threat = 朝着自己来的，有警示感）、四种机制触发、大招攒满、流派成型、选好职业
  | 'windup' | 'windup-ult' | 'threat' | 'threat-ult'
  | 'opening' | 'gust' | 'riposte' | 'evade' | 'ult-ready' | 'style-up' | 'class-pick';

/** 职业的技能和机制各放哪个声音。 */
export const CLASS_DASH_SFX: Readonly<Record<ClassId, SfxName>> = { cleaver: 'press-step', bloodpact: 'blood-dash', gale: 'dash', mist: 'mist-step' };
export const CLASS_CAST_SFX: Readonly<Record<ClassSkillId, SfxName>> = {
  verdict: 'verdict', finale: 'finale', whirl: 'blood-whirl', 'crimson-tide': 'crimson-tide', skim: 'skim', 'long-gale': 'long-gale', 'mist-blade': 'mist-blade', 'thousand-mist': 'thousand-mist',
};
export const CLASS_PROC_SFX: Readonly<Record<ClassProc, SfxName>> = { opening: 'opening', gust: 'gust', riposte: 'riposte', evade: 'evade' };

interface Layer {
  /** 起始 / 结束频率（Hz）；噪声层是滤波器的频率。 */
  from: number;
  to: number;
  /** 持续秒数。 */
  dur: number;
  gain: number;
  /** 相对这个音效开始的延迟秒数。 */
  at?: number;
  /** 渐强用多少秒（不写 = 一上来就最响，适合敲击）。 */
  attack?: number;
  /** 渐强之后保持最响多少秒再衰减（吼声、喷火这种长音用）。 */
  hold?: number;
}

interface Tone extends Layer {
  type: OscillatorType;
}

interface Noise extends Layer {
  filter: BiquadFilterType;
}

/** 每种音效由几个滑音组成。 */
export const SFX_TONES: Readonly<Record<SfxName, readonly Tone[]>> = {
  hit: [{ from: 520, to: 180, dur: 0.07, type: 'square', gain: 0.1 }],
  // 暴击：低频一击垫底，一点高音瞬间收掉（“脆”主要靠 SFX_NOISES 里那一下短噪声）。
  crit: [
    { from: 170, to: 52, dur: 0.17, type: 'sine', gain: 0.3 },
    { from: 640, to: 200, dur: 0.05, type: 'square', gain: 0.07 },
  ],
  // 钢刃回旋打中人：一圈只响一声，打中越多越重（见 WHIRL_MERGE_SECONDS）。
  'whirl-hit': [{ from: 150, to: 55, dur: 0.15, type: 'triangle', gain: 0.22 }],
  hurt: [{ from: 190, to: 70, dur: 0.14, type: 'sawtooth', gain: 0.14 }],
  // 挨了重击：只有低频，闷。三角波那层是给放不出低音的小音箱听的（没有它，小喇叭上挨重击比普通受伤还轻）。
  'hurt-heavy': [
    { from: 120, to: 42, dur: 0.26, type: 'sine', gain: 0.32 },
    { from: 130, to: 50, dur: 0.15, type: 'sawtooth', gain: 0.08 },
    { from: 420, to: 200, dur: 0.16, type: 'triangle', gain: 0.12 },
  ],
  // 换上更好的装备：三连上行音，比普通提示更“亮”。
  upgrade: [
    { from: 660, to: 660, dur: 0.07, type: 'triangle', gain: 0.15 },
    { from: 880, to: 880, dur: 0.07, type: 'triangle', gain: 0.15, at: 0.07 },
    { from: 1320, to: 1320, dur: 0.18, type: 'triangle', gain: 0.15, at: 0.14 },
  ],
  // 战力升段：一段小号角。
  tierup: [
    { from: 523, to: 523, dur: 0.1, type: 'square', gain: 0.09, at: 0.3 },
    { from: 784, to: 784, dur: 0.1, type: 'square', gain: 0.09, at: 0.4 },
    { from: 1047, to: 1047, dur: 0.32, type: 'square', gain: 0.09, at: 0.5 },
  ],
  // 连杀里程碑：短促的上滑音。
  streak: [{ from: 500, to: 1200, dur: 0.12, type: 'triangle', gain: 0.12 }],
  kill: [
    { from: 440, to: 440, dur: 0.09, type: 'square', gain: 0.1 },
    { from: 660, to: 660, dur: 0.09, type: 'square', gain: 0.1, at: 0.09 },
    { from: 880, to: 880, dur: 0.2, type: 'square', gain: 0.1, at: 0.18 },
    // 垫一记低音，才有“打倒了”的分量。
    { from: 130, to: 46, dur: 0.24, type: 'sine', gain: 0.26 },
  ],
  // 打死一只怪：只垫一记低音，不出旋律（清怪时一秒好几只，再多就吵了）。
  slay: [{ from: 140, to: 48, dur: 0.18, type: 'sine', gain: 0.2 }],
  circle: [
    { from: 300, to: 420, dur: 0.3, type: 'sawtooth', gain: 0.1 },
    { from: 300, to: 420, dur: 0.3, type: 'sawtooth', gain: 0.1, at: 0.4 },
  ],
  dash: [{ from: 900, to: 240, dur: 0.16, type: 'sine', gain: 0.12 }],
  whirlwind: [{ from: 160, to: 620, dur: 0.3, type: 'sawtooth', gain: 0.09 }],
  // 新一代首领降临：一声往下沉的低吼，后面跟两记更沉的鼓点（和缩圈警报的上行锯齿音分得开）。
  boss: [
    { from: 220, to: 70, dur: 0.55, type: 'sawtooth', gain: 0.16 },
    { from: 110, to: 55, dur: 0.6, type: 'square', gain: 0.08 },
    { from: 90, to: 60, dur: 0.18, type: 'triangle', gain: 0.18, at: 0.6 },
    { from: 90, to: 50, dur: 0.3, type: 'triangle', gain: 0.18, at: 0.82 },
  ],
  win: [
    { from: 523, to: 523, dur: 0.14, type: 'triangle', gain: 0.16 },
    { from: 659, to: 659, dur: 0.14, type: 'triangle', gain: 0.16, at: 0.14 },
    { from: 784, to: 784, dur: 0.14, type: 'triangle', gain: 0.16, at: 0.28 },
    { from: 1047, to: 1047, dur: 0.4, type: 'triangle', gain: 0.16, at: 0.42 },
  ],
  // 古龙砸地 / 落地：低频重击。三角波那层是给放不出超低音的小音箱听的。
  'dragon-slam': [
    { from: 125, to: 34, dur: 0.42, type: 'sine', gain: 0.42 },
    { from: 190, to: 60, dur: 0.16, type: 'triangle', gain: 0.18 },
  ],
  'dragon-land': [
    { from: 95, to: 32, dur: 0.5, type: 'sine', gain: 0.38 },
    { from: 150, to: 50, dur: 0.2, type: 'triangle', gain: 0.14 },
  ],
  // 怒吼：两个差几赫兹的锯齿音互相打架，听着就是喉咙里的颤。
  'dragon-roar': [
    { from: 104, to: 58, dur: 0.9, type: 'sawtooth', gain: 0.17, attack: 0.1, hold: 0.35 },
    { from: 111, to: 63, dur: 0.9, type: 'sawtooth', gain: 0.14, attack: 0.1, hold: 0.35 },
  ],
  'dragon-breath': [{ from: 70, to: 50, dur: 1, type: 'triangle', gain: 0.1, attack: 0.15, hold: 0.45 }],

  // ── 空格：最轻的一档，短，只是“动了”。 ──
  // 压步：短促的金属声，剑刃亮起。
  'press-step': [{ from: 1500, to: 900, dur: 0.09, type: 'triangle', gain: 0.1 }, { from: 420, to: 190, dur: 0.1, type: 'sine', gain: 0.1 }],
  // 血影冲：往下沉的一下，闷。
  'blood-dash': [{ from: 340, to: 95, dur: 0.2, type: 'sine', gain: 0.16 }],
  // 雾步：只有气声（见噪声层），垫一点点往上飘的音。
  'mist-step': [{ from: 300, to: 520, dur: 0.2, type: 'sine', gain: 0.05, attack: 0.05 }],
  // ── Q：第二档，和回旋差不多重。 ──
  // 裁决斩：重物劈下来。
  verdict: [{ from: 210, to: 48, dur: 0.24, type: 'sine', gain: 0.28 }, { from: 880, to: 300, dur: 0.07, type: 'square', gain: 0.05 }],
  // 钢刃回旋：抡开一圈，往上卷；光靠锯齿音太轻，刀风在噪声层。
  'blood-whirl': [{ from: 160, to: 620, dur: 0.3, type: 'sawtooth', gain: 0.14 }],
  // 掠风斩：贴着地刷过去的一下，亮。
  skim: [{ from: 980, to: 320, dur: 0.18, type: 'triangle', gain: 0.1 }],
  // 雾刃：三片薄刃前后脚甩出去。
  'mist-blade': [
    { from: 1300, to: 760, dur: 0.07, type: 'triangle', gain: 0.07 },
    { from: 1500, to: 860, dur: 0.07, type: 'triangle', gain: 0.07, at: 0.035 },
    { from: 1750, to: 980, dur: 0.09, type: 'triangle', gain: 0.07, at: 0.07 },
  ],
  // ── 大招：开场最重。 ──
  // 终裁：落地的重击，后面跟着地裂的余响。
  finale: [
    { from: 170, to: 32, dur: 0.5, type: 'sine', gain: 0.4 },
    { from: 260, to: 70, dur: 0.18, type: 'triangle', gain: 0.16 },
    { from: 70, to: 40, dur: 0.4, type: 'triangle', gain: 0.12, at: 0.14 },
  ],
  // 赤潮：开场一记重的，然后压着嗓子低吼，后面接 SFX_HUM 的持续低鸣（每跳用普通命中声）。
  'crimson-tide': [
    { from: 130, to: 44, dur: 0.35, type: 'sine', gain: 0.32 },
    { from: 82, to: 62, dur: 1.1, type: 'sawtooth', gain: 0.07, attack: 0.15, hold: 0.45 },
    { from: 87, to: 66, dur: 1.1, type: 'sawtooth', gain: 0.06, attack: 0.15, hold: 0.45 },
  ],
  // 长风：往上卷的风，带一个越来越亮的音。
  'long-gale': [{ from: 180, to: 640, dur: 0.5, type: 'triangle', gain: 0.14, attack: 0.08 }, { from: 120, to: 60, dur: 0.25, type: 'sine', gain: 0.24 }],
  // 千雾：吸进去的一口气，然后空了。
  'thousand-mist': [{ from: 440, to: 220, dur: 0.6, type: 'sine', gain: 0.1, attack: 0.12 }, { from: 663, to: 331, dur: 0.6, type: 'sine', gain: 0.06, attack: 0.12 }, { from: 110, to: 55, dur: 0.22, type: 'sine', gain: 0.22 }],
  // ── 前摇：拉弓一样往上提；朝着自己来的换成两下急的高音，一听就知道要躲。 ──
  // Q 的前摇 0.2～0.35 秒，这一声响约 0.19 秒，盖住大半段；再响或再长就压过放出来那一声了。
  windup: [{ from: 220, to: 420, dur: 0.25, type: 'triangle', gain: 0.05, attack: 0.05, hold: 0.06 }],
  'windup-ult': [{ from: 140, to: 420, dur: 0.38, type: 'sawtooth', gain: 0.06, attack: 0.12 }, { from: 70, to: 105, dur: 0.38, type: 'sine', gain: 0.14, attack: 0.12 }],
  threat: [{ from: 1180, to: 1180, dur: 0.07, type: 'square', gain: 0.075 }, { from: 1180, to: 1180, dur: 0.08, type: 'square', gain: 0.075, at: 0.1 }],
  'threat-ult': [
    { from: 1180, to: 1180, dur: 0.07, type: 'square', gain: 0.09 },
    { from: 1180, to: 1180, dur: 0.07, type: 'square', gain: 0.09, at: 0.1 },
    { from: 1480, to: 1480, dur: 0.14, type: 'square', gain: 0.09, at: 0.2 },
    { from: 95, to: 60, dur: 0.4, type: 'sine', gain: 0.24 },
  ],
  // ── 机制触发：叠在暴击 / 命中声上面，所以只补一点各自的味道。 ──
  // 破绽必暴：刃口“叮”的一声。
  opening: [{ from: 2100, to: 1900, dur: 0.16, type: 'triangle', gain: 0.09 }, { from: 3150, to: 2900, dur: 0.1, type: 'sine', gain: 0.04 }],
  // 满层风势：一股风推着打出去。
  gust: [{ from: 240, to: 70, dur: 0.2, type: 'sine', gain: 0.22 }],
  // 反隙：格开、马上还手，两下。
  riposte: [{ from: 1700, to: 1500, dur: 0.05, type: 'triangle', gain: 0.09 }, { from: 620, to: 200, dur: 0.11, type: 'square', gain: 0.07, at: 0.05 }],
  // 躲开一刀：轻轻一闪，和反隙差不多响（再轻，混战里就听不见了）。
  evade: [{ from: 760, to: 1240, dur: 0.1, type: 'sine', gain: 0.1 }],
  // 大招攒满：炉火点着，往上三个音，最后一个留住。
  'ult-ready': [
    { from: 392, to: 392, dur: 0.1, type: 'triangle', gain: 0.13 },
    { from: 587, to: 587, dur: 0.1, type: 'triangle', gain: 0.13, at: 0.09 },
    { from: 784, to: 784, dur: 0.42, type: 'triangle', gain: 0.15, at: 0.18 },
    { from: 98, to: 98, dur: 0.4, type: 'sine', gain: 0.16, at: 0.18 },
  ],
  // 流派成型：比威名晋升短的两声号角。
  'style-up': [
    { from: 587, to: 587, dur: 0.12, type: 'square', gain: 0.08, at: 0.12 },
    { from: 880, to: 880, dur: 0.36, type: 'square', gain: 0.08, at: 0.24 },
  ],
  // 选好职业：铁砧上落一锤。
  'class-pick': [{ from: 150, to: 52, dur: 0.3, type: 'sine', gain: 0.32 }, { from: 1240, to: 1180, dur: 0.35, type: 'triangle', gain: 0.08 }],
};

/** 噪声层：没写的音效就没有。 */
export const SFX_NOISES: Readonly<Partial<Record<SfxName, readonly Noise[]>>> = {
  crit: [{ filter: 'highpass', from: 2600, to: 2600, dur: 0.06, gain: 0.14 }],
  'whirl-hit': [{ filter: 'bandpass', from: 1900, to: 700, dur: 0.09, gain: 0.14 }],
  'hurt-heavy': [{ filter: 'lowpass', from: 420, to: 110, dur: 0.12, gain: 0.2 }],
  'dragon-slam': [{ filter: 'lowpass', from: 900, to: 110, dur: 0.3, gain: 0.24 }],
  'dragon-land': [{ filter: 'lowpass', from: 520, to: 90, dur: 0.38, gain: 0.22 }],
  'dragon-roar': [{ filter: 'bandpass', from: 420, to: 180, dur: 0.9, gain: 0.2, attack: 0.12, hold: 0.3 }],
  // 喷火的呼呼声：气流低频 + 火舌中频。
  'dragon-breath': [
    { filter: 'lowpass', from: 380, to: 260, dur: 1, gain: 0.24, attack: 0.12, hold: 0.5 },
    { filter: 'bandpass', from: 700, to: 1100, dur: 1, gain: 0.14, attack: 0.18, hold: 0.45 },
  ],
  'press-step': [{ filter: 'highpass', from: 3200, to: 3200, dur: 0.05, gain: 0.08 }],
  'blood-dash': [{ filter: 'lowpass', from: 900, to: 260, dur: 0.2, gain: 0.14 }],
  'mist-step': [{ filter: 'bandpass', from: 1400, to: 500, dur: 0.24, gain: 0.14, attack: 0.05 }],
  verdict: [{ filter: 'lowpass', from: 1600, to: 180, dur: 0.18, gain: 0.2 }],
  finale: [{ filter: 'lowpass', from: 1300, to: 100, dur: 0.45, gain: 0.26 }],
  'crimson-tide': [{ filter: 'lowpass', from: 520, to: 180, dur: 0.6, gain: 0.16, attack: 0.05 }],
  'blood-whirl': [{ filter: 'bandpass', from: 700, to: 2200, dur: 0.3, gain: 0.18, attack: 0.04 }],
  skim: [{ filter: 'bandpass', from: 2600, to: 800, dur: 0.22, gain: 0.18 }],
  'long-gale': [{ filter: 'bandpass', from: 400, to: 1800, dur: 0.7, gain: 0.22, attack: 0.15, hold: 0.15 }],
  'mist-blade': [{ filter: 'highpass', from: 2200, to: 3400, dur: 0.16, gain: 0.1 }],
  'thousand-mist': [{ filter: 'bandpass', from: 1500, to: 380, dur: 0.7, gain: 0.16, attack: 0.1, hold: 0.1 }],
  gust: [{ filter: 'bandpass', from: 900, to: 2200, dur: 0.2, gain: 0.18 }],
  evade: [{ filter: 'bandpass', from: 1800, to: 900, dur: 0.12, gain: 0.16 }],
  'class-pick': [{ filter: 'highpass', from: 2800, to: 2800, dur: 0.05, gain: 0.1 }],
};

/** 赤潮的低鸣：两个差 4 赫兹的锯齿音打架，一直“嗡”着，音高接在 'crimson-tide' 那声低吼滑到的地方。比每一跳的命中声再轻一点，不盖过打击。 */
export const SFX_HUM: readonly Pick<Tone, 'from' | 'type' | 'gain'>[] = [
  { from: 62, type: 'sawtooth', gain: 0.03 },
  { from: 66, type: 'sawtooth', gain: 0.027 },
];
/** 低鸣这么久没人续就自己收（秒）。状态包每秒 15 个，比赛在走就不会断；切到后台、页面卡住时状态包停了，它也跟着停，不会一个人响下去。 */
export const HUM_KEEP_SECONDS = 0.3;
/** 低鸣起来、收掉的快慢（秒，指数趋近的时间常数）：收掉约 0.15 秒就听不见了。 */
const HUM_RISE = 0.12;
const HUM_FALL = 0.04;

/** 同一种音效两次之间至少隔这么久（毫秒），避免一堆命中声叠成噪音。 */
export const SFX_MIN_GAP_MS = 55;
/** 个别音效要隔得更久：连着来时重音会糊成一片。 */
const SFX_GAP_MS: Readonly<Partial<Record<SfxName, number>>> = {
  crit: 90, slay: 120, 'hurt-heavy': 200, 'dragon-slam': 200, 'dragon-land': 200, 'dragon-roar': 700, 'dragon-breath': 700,
  windup: 120, 'windup-ult': 250, threat: 200, 'threat-ult': 300, evade: 150,
};
/** 回旋的命中声晚这么多秒响：这段时间里又打中的都并进同一声，只把它加重（耳朵听不出这点延迟）。 */
export const WHIRL_MERGE_SECONDS = 0.04;
/** 限幅器建好以后要这么多秒才稳（见 createSfx 的 unlock）；这之前要放的声音往后挪到这一刻。 */
export const OUTPUT_SETTLE_SECONDS = 0.08;
/** 同时在响的音效上限；普通打击的上限更低，给击杀、升级、首领这些重要的声音留位置。暴击和挨重击也算重要的，最挤时不能被丢掉。 */
export const SFX_MAX_ACTIVE = 14;
export const SFX_MAX_ACTIVE_HITS = 7;
const HIT_SOUNDS: ReadonlySet<SfxName> = new Set<SfxName>(['hit', 'whirl-hit', 'slay', 'hurt', 'windup', 'evade']);
/** 比这还轻的（古龙在很远处）就不放了。 */
const MIN_STRENGTH = 0.03;
const MAX_STRENGTH = 1.3;

/** 回旋打中 count 个时的轻重：1 个 0.7，每多一个加一点，6 个起封顶 1.3。 */
export function whirlStrength(count: number): number {
  return Math.min(MAX_STRENGTH, 0.7 + 0.12 * (Math.max(1, count) - 1));
}

export interface Sfx {
  /** strength：这一声的音量倍数（默认 1），古龙的声音按远近传 0～1。 */
  play(name: SfxName, strength?: number): void;
  /** 赤潮的低鸣：赤潮期间每收到一包状态就 hum(true) 续一次，结束、倒下、重开时 hum(false) 立刻收。只关心 play 的测试可以不写。 */
  hum?(on: boolean): void;
  dispose(): void;
}

interface GestureTarget {
  addEventListener(type: string, listener: () => void, options?: unknown): void;
  removeEventListener(type: string, listener: () => void, options?: unknown): void;
}

/** 总出口：限幅器。先压低再过它，是因为浏览器的压缩器会自动把整体抬高约 3.4 分贝，抵掉以后平时的音量和以前一样。 */
function createOutput(ctx: AudioContext): AudioNode {
  const input = ctx.createGain();
  input.gain.value = 0.68;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  input.connect(limiter).connect(ctx.destination);
  return input;
}

/** 一秒白噪声，所有噪声层共用。 */
function createNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function slide(param: AudioParam, layer: Layer, start: number): void {
  param.setValueAtTime(layer.from, start);
  if (layer.to !== layer.from) param.exponentialRampToValueAtTime(Math.max(1, layer.to), start + layer.dur);
}

/** 音量包络：（渐强）→（保持）→ 衰减到听不见。 */
function envelope(param: AudioParam, layer: Layer, start: number): void {
  const peakAt = start + (layer.attack ?? 0);
  if (layer.attack) {
    param.setValueAtTime(0.0001, start);
    param.exponentialRampToValueAtTime(layer.gain, peakAt);
  } else param.setValueAtTime(layer.gain, start);
  if (layer.hold) param.setValueAtTime(layer.gain, peakAt + layer.hold);
  param.exponentialRampToValueAtTime(0.0001, start + layer.dur);
}

/** target 一般是 window；拿不到 AudioContext 的环境里返回一个什么都不做的实现。 */
export function createSfx(target: GestureTarget | undefined, now: () => number = () => Date.now()): Sfx {
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!target || !Ctor) return { play() {}, dispose() {} };
  let ctx: AudioContext | null = null;
  let output: AudioNode | null = null;
  /** 限幅器是什么时候建好的（音频时钟，秒）。 */
  let outputAt = 0;
  let noise: AudioBuffer | null = null;
  let disposed = false;
  /** 每种声音上一次是什么时候、多响。 */
  const last = new Map<SfxName, { t: number; strength: number }>();
  /** 正在响的每一声各自什么时候结束（音频时钟，秒）。 */
  let endings: number[] = [];
  /** 还没开始响的那一声回旋命中：再打中就只加重它。 */
  let whirl: { gain: AudioParam; start: number; count: number } | null = null;
  /** 正在响的低鸣；end = 声源停下的时刻，过了就得重新建。 */
  let hum: { gain: AudioParam; oscs: OscillatorNode[]; end: number } | null = null;
  const gestures = ['keydown', 'pointerdown', 'touchend'];
  const unlock = () => {
    if (disposed) return;
    try {
      ctx ??= new Ctor();
      // 限幅器要早点建好：Chrome 刚建好的压缩器头 0.1 秒会把声音压掉十几分贝，等第一声来了再建，每次进页面的第一声就特别轻。
      if (output === null) {
        output = createOutput(ctx);
        outputAt = ctx.currentTime;
      }
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    } catch {
      ctx = null;
      output = null;
    }
  };
  for (const g of gestures) target.addEventListener(g, unlock, { capture: true, passive: true });

  return {
    play(name, strength = 1) {
      if (!ctx || !output || ctx.state !== 'running') return;
      if (!(strength >= MIN_STRENGTH)) return;
      const t0 = ctx.currentTime;
      if (name === 'whirl-hit' && whirl !== null && t0 < whirl.start) {
        whirl.count++;
        whirl.gain.value = whirlStrength(whirl.count);
        return;
      }
      const t = now();
      const before = last.get(name);
      // 隔得太近就不放；但更响的照放：别人的大招刚轻轻响了一下，自己同一招那一声不能被它吞掉。
      if (before && t - before.t < (SFX_GAP_MS[name] ?? SFX_MIN_GAP_MS) && strength <= before.strength) return;
      endings = endings.filter((end) => end > t0);
      if (endings.length >= (HIT_SOUNDS.has(name) ? SFX_MAX_ACTIVE_HITS : SFX_MAX_ACTIVE)) return;
      last.set(name, { t, strength });

      const group = ctx.createGain();
      group.gain.value = Math.min(MAX_STRENGTH, strength);
      group.connect(output);
      // 第一下按键就要出声（直接回车开打）：等限幅器稳下来再响，晚这一点听不出来。
      let begin = Math.max(t0, outputAt + OUTPUT_SETTLE_SECONDS);
      if (name === 'whirl-hit') {
        begin += WHIRL_MERGE_SECONDS;
        group.gain.value = whirlStrength(1);
        whirl = { gain: group.gain, start: begin, count: 1 };
      }
      let end = begin;
      for (const tone of SFX_TONES[name]) {
        const start = begin + (tone.at ?? 0);
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = tone.type;
        slide(osc.frequency, tone, start);
        envelope(gain.gain, tone, start);
        osc.connect(gain).connect(group);
        osc.start(start);
        osc.stop(start + tone.dur + 0.02);
        end = Math.max(end, start + tone.dur);
      }
      for (const layer of SFX_NOISES[name] ?? []) {
        const start = begin + (layer.at ?? 0);
        noise ??= createNoiseBuffer(ctx);
        const source = ctx.createBufferSource();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        source.buffer = noise;
        source.loop = true;
        filter.type = layer.filter;
        slide(filter.frequency, layer, start);
        envelope(gain.gain, layer, start);
        source.connect(filter).connect(gain).connect(group);
        source.start(start);
        source.stop(start + layer.dur + 0.02);
        end = Math.max(end, start + layer.dur);
      }
      endings.push(end);
    },
    hum(on) {
      if (!ctx || !output || ctx.state !== 'running') return;
      const t0 = ctx.currentTime;
      if (hum !== null && t0 >= hum.end) hum = null;
      if (!on) {
        if (hum === null) return;
        hum.gain.cancelScheduledValues(t0);
        hum.gain.setTargetAtTime(0, t0, HUM_FALL);
        for (const osc of hum.oscs) osc.stop(t0 + HUM_FALL * 8);
        hum = null;
        return;
      }
      if (hum === null) {
        const group = ctx.createGain();
        group.gain.setValueAtTime(0, t0);
        group.connect(output);
        const oscs: OscillatorNode[] = [];
        for (const tone of SFX_HUM) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = tone.type;
          osc.frequency.value = tone.from;
          gain.gain.value = tone.gain;
          osc.connect(gain).connect(group);
          osc.start(t0);
          oscs.push(osc);
        }
        hum = { gain: group.gain, oscs, end: 0 };
      } else hum.gain.cancelScheduledValues(t0);
      // 续一次：先（继续）响着，同时排好“没人再续就收掉”。
      const fadeAt = t0 + HUM_KEEP_SECONDS;
      hum.gain.setTargetAtTime(1, t0, HUM_RISE);
      hum.gain.setTargetAtTime(0, fadeAt, HUM_FALL);
      hum.end = fadeAt + HUM_FALL * 8;
      for (const osc of hum.oscs) osc.stop(hum.end);
    },
    dispose() {
      disposed = true;
      for (const g of gestures) target.removeEventListener(g, unlock, { capture: true });
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}

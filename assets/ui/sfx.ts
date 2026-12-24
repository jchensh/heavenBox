/**
 * 很轻量的合成音效（Web Audio，不用任何音频文件）：命中、暴击、受伤、换上装备、升段、连杀、击杀、缩圈警报、技能、首领降临、古龙的重招。
 * 每种音效 = 几个滑音（SFX_TONES）+ 可选的几段噪声（SFX_NOISES，负责“脆”“风声”“碎石”）。
 * 所有声音都过同一个限幅器再出去，同时发声的数量也有上限：混战里只会显得满，不会爆音。
 * 浏览器不允许页面一打开就出声，所以 AudioContext 要等玩家第一次按键 / 点击后才创建；在那之前的音效直接丢弃。
 */
export type SfxName = 'hit' | 'crit' | 'whirl-hit' | 'hurt' | 'hurt-heavy' | 'upgrade' | 'tierup' | 'streak' | 'kill' | 'slay' | 'circle' | 'dash' | 'whirlwind' | 'win' | 'boss'
  | 'dragon-slam' | 'dragon-land' | 'dragon-roar' | 'dragon-breath';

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
  // 挨了重击：只有低频，闷。
  'hurt-heavy': [
    { from: 120, to: 42, dur: 0.26, type: 'sine', gain: 0.32 },
    { from: 130, to: 50, dur: 0.15, type: 'sawtooth', gain: 0.08 },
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
};

/** 同一种音效两次之间至少隔这么久（毫秒），避免一堆命中声叠成噪音。 */
export const SFX_MIN_GAP_MS = 55;
/** 个别音效要隔得更久：连着来时重音会糊成一片。 */
const SFX_GAP_MS: Readonly<Partial<Record<SfxName, number>>> = {
  crit: 90, slay: 120, 'hurt-heavy': 200, 'dragon-slam': 200, 'dragon-land': 200, 'dragon-roar': 700, 'dragon-breath': 700,
};
/** 回旋的命中声晚这么多秒响：这段时间里又打中的都并进同一声，只把它加重（耳朵听不出这点延迟）。 */
export const WHIRL_MERGE_SECONDS = 0.04;
/** 同时在响的音效上限；普通打击的上限更低，给击杀、升级、首领这些重要的声音留位置。暴击和挨重击也算重要的，最挤时不能被丢掉。 */
export const SFX_MAX_ACTIVE = 14;
export const SFX_MAX_ACTIVE_HITS = 7;
const HIT_SOUNDS: ReadonlySet<SfxName> = new Set<SfxName>(['hit', 'whirl-hit', 'slay', 'hurt']);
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
  let noise: AudioBuffer | null = null;
  let disposed = false;
  const last = new Map<SfxName, number>();
  /** 正在响的每一声各自什么时候结束（音频时钟，秒）。 */
  let endings: number[] = [];
  /** 还没开始响的那一声回旋命中：再打中就只加重它。 */
  let whirl: { gain: AudioParam; start: number; count: number } | null = null;
  const gestures = ['keydown', 'pointerdown', 'touchend'];
  const unlock = () => {
    if (disposed) return;
    try {
      ctx ??= new Ctor();
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    } catch {
      ctx = null;
    }
  };
  for (const g of gestures) target.addEventListener(g, unlock, { capture: true, passive: true });

  return {
    play(name, strength = 1) {
      if (!ctx || ctx.state !== 'running') return;
      if (!(strength >= MIN_STRENGTH)) return;
      const t0 = ctx.currentTime;
      if (name === 'whirl-hit' && whirl !== null && t0 < whirl.start) {
        whirl.count++;
        whirl.gain.value = whirlStrength(whirl.count);
        return;
      }
      const t = now();
      if (t - (last.get(name) ?? -1e9) < (SFX_GAP_MS[name] ?? SFX_MIN_GAP_MS)) return;
      endings = endings.filter((end) => end > t0);
      if (endings.length >= (HIT_SOUNDS.has(name) ? SFX_MAX_ACTIVE_HITS : SFX_MAX_ACTIVE)) return;
      last.set(name, t);

      output ??= createOutput(ctx);
      const group = ctx.createGain();
      group.gain.value = Math.min(MAX_STRENGTH, strength);
      group.connect(output);
      let begin = t0;
      if (name === 'whirl-hit') {
        begin = t0 + WHIRL_MERGE_SECONDS;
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
    dispose() {
      disposed = true;
      for (const g of gestures) target.removeEventListener(g, unlock, { capture: true });
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}

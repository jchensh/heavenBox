/**
 * 很轻量的合成音效（Web Audio，不用任何音频文件）：命中、受伤、换上装备、升段、连杀、击杀、缩圈警报、技能、首领降临。
 * 浏览器不允许页面一打开就出声，所以 AudioContext 要等玩家第一次按键 / 点击后才创建；在那之前的音效直接丢弃。
 */
export type SfxName = 'hit' | 'hurt' | 'upgrade' | 'tierup' | 'streak' | 'kill' | 'circle' | 'dash' | 'whirlwind' | 'win' | 'boss';

interface Tone {
  /** 起始 / 结束频率（Hz）。 */
  from: number;
  to: number;
  /** 持续秒数。 */
  dur: number;
  type: OscillatorType;
  gain: number;
  /** 相对这个音效开始的延迟秒数。 */
  at?: number;
}

/** 每种音效由几个滑音组成。 */
export const SFX_TONES: Readonly<Record<SfxName, readonly Tone[]>> = {
  hit: [{ from: 520, to: 180, dur: 0.07, type: 'square', gain: 0.1 }],
  hurt: [{ from: 190, to: 70, dur: 0.14, type: 'sawtooth', gain: 0.14 }],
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
  ],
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
};

/** 同一种音效两次之间至少隔这么久（毫秒），避免一堆命中声叠成噪音。 */
export const SFX_MIN_GAP_MS = 55;

export interface Sfx {
  play(name: SfxName): void;
  dispose(): void;
}

interface GestureTarget {
  addEventListener(type: string, listener: () => void, options?: unknown): void;
  removeEventListener(type: string, listener: () => void, options?: unknown): void;
}

/** target 一般是 window；拿不到 AudioContext 的环境里返回一个什么都不做的实现。 */
export function createSfx(target: GestureTarget | undefined, now: () => number = () => Date.now()): Sfx {
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!target || !Ctor) return { play() {}, dispose() {} };
  let ctx: AudioContext | null = null;
  let disposed = false;
  const last = new Map<SfxName, number>();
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
    play(name) {
      if (!ctx || ctx.state !== 'running') return;
      const t = now();
      if (t - (last.get(name) ?? -1e9) < SFX_MIN_GAP_MS) return;
      last.set(name, t);
      const t0 = ctx.currentTime;
      for (const tone of SFX_TONES[name]) {
        const start = t0 + (tone.at ?? 0);
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = tone.type;
        osc.frequency.setValueAtTime(tone.from, start);
        if (tone.to !== tone.from) osc.frequency.exponentialRampToValueAtTime(Math.max(1, tone.to), start + tone.dur);
        gain.gain.setValueAtTime(tone.gain, start);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + tone.dur + 0.02);
      }
    },
    dispose() {
      disposed = true;
      for (const g of gestures) target.removeEventListener(g, unlock, { capture: true });
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}

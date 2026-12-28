/** 合成音效：没点过页面不出声、限幅、同时发声上限、回旋合并成一声、按远近变轻。用假的 AudioContext，只记参数。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSfx, HUM_KEEP_SECONDS, OUTPUT_SETTLE_SECONDS, SFX_HUM, SFX_MAX_ACTIVE, SFX_MAX_ACTIVE_HITS, SFX_NOISES, SFX_TONES, whirlStrength, WHIRL_MERGE_SECONDS, type SfxName } from '../sfx.ts';
import { FakeWindow } from './fake-dom.ts';

class Param {
  value = 1;
  readonly points: [number, number][] = [];
  setValueAtTime(v: number, t: number) { this.points.push([v, t]); }
  exponentialRampToValueAtTime(v: number, t: number) { this.points.push([v, t]); }
  setTargetAtTime(v: number, t: number) { this.points.push([v, t]); }
  cancelScheduledValues(t: number) { this.points.splice(0, this.points.length, ...this.points.filter(([, at]) => at < t)); }
}
class Node {
  kind: string;
  to: Node | null = null;
  startAt = Number.NaN;
  stopAt = Number.NaN;
  gain = new Param(); frequency = new Param(); threshold = new Param(); knee = new Param(); ratio = new Param(); attack = new Param(); release = new Param();
  constructor(kind: string) { this.kind = kind; }
  connect(n: Node) { this.to = n; return n; }
  start(t: number) { this.startAt = t; }
  stop(t: number) { this.stopAt = t; }
}
let last: FakeAudio;
class FakeAudio {
  state = 'running';
  currentTime = 0;
  sampleRate = 100;
  destination = new Node('out');
  nodes: Node[] = [];
  constructor() { last = this; }
  private make(kind: string) { const n = new Node(kind); this.nodes.push(n); return n; }
  createGain() { return this.make('gain'); }
  createOscillator() { return this.make('osc'); }
  createBufferSource() { return this.make('noise'); }
  createBiquadFilter() { return this.make('filter'); }
  createDynamicsCompressor() { return this.make('limiter'); }
  createBuffer(_c: number, n: number) { const d = new Float32Array(n); return { getChannelData: () => d }; }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
  get sources() { return this.nodes.filter((n) => n.kind === 'osc' || n.kind === 'noise'); }
}

const names = Object.keys(SFX_TONES) as SfxName[];
const layers = (name: SfxName) => [...SFX_TONES[name], ...(SFX_NOISES[name] ?? [])];
const seconds = (name: SfxName) => Math.max(...layers(name).map((l) => (l.at ?? 0) + l.dur));

/** 解锁后先过 0.2 秒：限幅器早稳了，声音说放就放（第一下就要出声的情形单独有一条）。 */
function setup(unlock = true) {
  const win = new FakeWindow();
  const clock = { t: 0 };
  const sfx = createSfx(win as never, () => clock.t);
  const wait = (ms: number) => { clock.t += ms; last.currentTime += ms / 1000; };
  if (unlock) {
    win.dispatch('pointerdown');
    wait(200);
  }
  return { win, sfx, wait };
}
/** 一个声源往外走，经过的第一个“整组音量”节点（音量包络的下一站）。 */
const groupOf = (n: Node) => { let x = n.to!; while (x.kind !== 'gain') x = x.to!; return x.to!; };

beforeEach(() => vi.stubGlobal('AudioContext', FakeAudio));
afterEach(() => vi.unstubAllGlobals());

describe('音效表', () => {
  const total = (name: SfxName) => layers(name).reduce((sum, l) => sum + l.gain, 0);
  it('单独一声的各层加起来不超过满幅；每层的渐强 + 保持都短于总时长', () => {
    for (const name of names) {
      expect(layers(name).filter((l) => !l.at).reduce((sum, l) => sum + l.gain, 0), name).toBeLessThanOrEqual(0.9);
      for (const l of layers(name)) expect((l.attack ?? 0) + (l.hold ?? 0), name).toBeLessThan(l.dur);
    }
  });
  it('轻重分得开：普通命中最轻；暴击有低频也有高频尾；重击只有低频；击杀带低音', () => {
    expect(total('hit')).toBeLessThan(total('crit') / 3);
    expect(Math.min(...SFX_TONES.crit.map((l) => l.to))).toBeLessThan(60);
    expect(SFX_NOISES.crit![0]!.from).toBeGreaterThan(2000);
    expect(Math.max(...layers('hurt-heavy').map((l) => l.from))).toBeLessThan(500);
    expect(Math.min(...SFX_TONES.kill.map((l) => l.to))).toBeLessThan(60);
  });
  it('血契的 Q 比没有职业时的回旋重一倍多，但轻过大招', () => {
    expect(total('blood-whirl')).toBeGreaterThan(total('whirlwind') * 2);
    expect(total('blood-whirl')).toBeLessThan(total('crimson-tide'));
  });
  it('Q 的预备音盖住大半段前摇：0.1 秒以后才开始收，总长 0.25 秒', () => {
    const [windup] = SFX_TONES.windup;
    expect((windup!.attack ?? 0) + (windup!.hold ?? 0)).toBeGreaterThan(0.1);
    expect(windup!.dur).toBeGreaterThanOrEqual(0.25);
  });
  it('躲开的声音不比反隙轻', () => {
    expect(total('evade')).toBeGreaterThanOrEqual(total('riposte'));
  });
  it('挨重击有一层 200～420 赫兹的，小喇叭也放得出来', () => {
    expect(SFX_TONES['hurt-heavy'].some((l) => l.from > 300 && l.to >= 200 && l.gain >= 0.1)).toBe(true);
  });
  it('古龙：怒吼约 0.9 秒，喷火约 1 秒', () => {
    expect(seconds('dragon-roar')).toBeCloseTo(0.9);
    expect(seconds('dragon-breath')).toBeCloseTo(1);
  });
});

describe('播放', () => {
  it('没点过页面不出声；点过以后每种都放得出来，而且都经过限幅器', () => {
    const { win, sfx, wait } = setup(false);
    sfx.play('hit');
    win.dispatch('keydown');
    expect(last.sources).toHaveLength(0);
    for (const name of names) {
      const before = last.sources.length;
      sfx.play(name);
      expect(last.sources.length - before, name).toBe(layers(name).length);
      wait(3000);
    }
    for (const n of last.sources) expect(groupOf(n).to!.to!.kind).toBe('limiter');
    expect(last.nodes.filter((n) => n.kind === 'limiter')).toHaveLength(1);
    sfx.dispose();
    expect(win.listenerCount).toBe(0);
  });
  it('进页面第一下按键就要出声：限幅器解锁时就建好，第一声等它稳下来再响；过一会儿再放就不用等', () => {
    const first = setup(false);
    first.win.dispatch('keydown');
    expect(last.nodes.filter((n) => n.kind === 'limiter')).toHaveLength(1);
    first.sfx.play('class-pick');
    expect(last.sources[0]!.startAt).toBeCloseTo(OUTPUT_SETTLE_SECONDS);
    first.wait(20);
    first.sfx.play('whirl-hit');
    expect(last.sources.at(-1)!.startAt).toBeCloseTo(OUTPUT_SETTLE_SECONDS + WHIRL_MERGE_SECONDS);
    const later = setup();
    later.sfx.play('class-pick');
    expect(last.sources[0]!.startAt).toBeCloseTo(0.2);
  });
  it('同一种声音隔太近不重放，但自己那一声不会被别人刚放的轻声吞掉', () => {
    const { sfx, wait } = setup();
    const one = layers('finale').length;
    sfx.play('finale', 0.5);
    wait(10);
    sfx.play('finale', 0.4);
    expect(last.sources).toHaveLength(one);
    sfx.play('finale');
    expect(last.sources).toHaveLength(one * 2);
    sfx.play('finale');
    expect(last.sources).toHaveLength(one * 2);
  });
  it('赤潮的低鸣：一直续就一直是同一声，说停就停；没人续（切后台）自己收；停了还能再起', () => {
    const { sfx, wait } = setup();
    const hums = SFX_HUM.length;
    sfx.hum!(false);
    expect(last.sources).toHaveLength(0);
    for (let i = 0; i < 60; i++) { sfx.hum!(true); wait(1000 / 15); }
    expect(last.sources).toHaveLength(hums);
    const group = () => groupOf(last.sources.at(-1)!);
    expect(group().to!.to!.kind).toBe('limiter');
    // 最后一次续在 66 毫秒前：声源还排在 0.3 秒多以后才停。
    expect(last.sources[0]!.stopAt).toBeGreaterThan(last.currentTime + 0.3);
    // 每续一次都清掉上一次排好的收尾：往 0 收的只剩最后一次续的那个（开头那个 0 是起点）。留着旧的，声音会一直断断续续。
    const [start, ...later] = group().gain.points;
    expect(start![0]).toBe(0);
    const fades = later.filter(([level]) => level === 0);
    expect(fades).toHaveLength(1);
    expect(fades[0]![1]).toBeCloseTo(last.currentTime - 1 / 15 + HUM_KEEP_SECONDS);
    sfx.hum!(false);
    expect(group().gain.points.at(-1)).toEqual([0, last.currentTime]);
    for (const n of last.sources) expect(n.stopAt - last.currentTime).toBeLessThan(0.4);
    // 又开一次；这回没人续：到点往 0 收，声源也停。
    wait(20);
    sfx.hum!(true);
    expect(last.sources).toHaveLength(hums * 2);
    const [level, at] = group().gain.points.at(-1)!;
    expect(level).toBe(0);
    expect(at - last.currentTime).toBeCloseTo(HUM_KEEP_SECONDS);
    expect(last.sources.at(-1)!.stopAt - last.currentTime).toBeLessThan(HUM_KEEP_SECONDS + 0.4);
    wait(5000);
    sfx.hum!(true);
    expect(last.sources).toHaveLength(hums * 3);
  });
  it('低鸣不占“同时在响”的名额', () => {
    const { sfx } = setup();
    sfx.hum!(true);
    const long: SfxName[] = ['dragon-roar', 'dragon-breath', 'boss', 'win', 'circle', 'tierup'];
    expect(long).toHaveLength(SFX_MAX_ACTIVE_HITS - 1);
    for (const name of long) sfx.play(name);
    const n = last.sources.length;
    sfx.play('hit');
    expect(last.sources).toHaveLength(n + 1);
  });
  it('古龙的声音按远近变轻，太远就不放', () => {
    const { sfx, wait } = setup();
    sfx.play('dragon-slam', 0);
    expect(last.sources).toHaveLength(0);
    sfx.play('dragon-slam', 0.4);
    expect(groupOf(last.sources[0]!).gain.value).toBeCloseTo(0.4);
    wait(1000);
    sfx.play('dragon-slam', Number.NaN);
    expect(last.sources).toHaveLength(layers('dragon-slam').length);
  });
  it('回旋：几十毫秒内打中的并成一声，越多越重但封顶；下一圈重新算', () => {
    const { sfx, wait } = setup();
    const t0 = last.currentTime;
    for (let i = 0; i < 4; i++) { sfx.play('whirl-hit'); wait(5); }
    const one = layers('whirl-hit').length;
    expect(last.sources).toHaveLength(one);
    expect(last.sources[0]!.startAt).toBeCloseTo(t0 + WHIRL_MERGE_SECONDS);
    expect(groupOf(last.sources[0]!).gain.value).toBeCloseTo(whirlStrength(4));
    expect(whirlStrength(1)).toBeLessThan(whirlStrength(4));
    expect(whirlStrength(30)).toBe(1.3);
    wait(1000);
    sfx.play('whirl-hit');
    expect(last.sources).toHaveLength(one * 2);
    expect(groupOf(last.sources[one]!).gain.value).toBeCloseTo(whirlStrength(1));
  });
  it('同时在响的有上限，普通打击先停，暴击和挨重击还放得出来；响完以后恢复', () => {
    const { sfx, wait } = setup();
    // 同一时刻各放一声，凑满打击类的上限（都是比较长的声音）
    const long: SfxName[] = ['dragon-roar', 'dragon-breath', 'boss', 'win', 'circle', 'tierup', 'kill'];
    expect(long).toHaveLength(SFX_MAX_ACTIVE_HITS);
    for (const name of long) sfx.play(name);
    let n = last.sources.length;
    for (const name of ['hit', 'whirl-hit', 'slay', 'hurt'] as const) sfx.play(name);
    expect(last.sources).toHaveLength(n);
    for (const name of ['crit', 'hurt-heavy'] as const) {
      sfx.play(name);
      expect(last.sources, name).toHaveLength(n += layers(name).length);
    }
    // 重要的声音还放得出来，直到总上限
    for (let i = 0; i < 40; i++) sfx.play(names[i % names.length]!);
    expect(new Set(last.sources.map(groupOf)).size).toBeLessThanOrEqual(SFX_MAX_ACTIVE);
    expect(last.sources.length).toBeGreaterThan(n);
    wait(3000);
    n = last.sources.length;
    sfx.play('hit');
    expect(last.sources).toHaveLength(n + 1);
  });
});

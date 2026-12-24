/** 打击反馈的 HUD 部分：命中 / 暴击 / 回旋 / 重击各响哪个声音，古龙的消息，受击红边。 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, DAMAGE_VARIANCE } from '../../sim/config.ts';
import type { HudEvent } from '../../shared/royale-protocol.ts';
import {
  createHurtEdge, HURT_FLASH_MS, HURT_FLASH_REDUCED_MS, HURT_MIN_GAP_MS, HURT_PEAK_MAX, HURT_PEAK_MIN, HURT_REPEAT_SCALE, HURT_RISE, hurtPeak,
} from '../damage-view.ts';
import { HEAVY_HIT_FRACTION, installHud } from '../hud-view.ts';
import { asEl, createFakeHudRoot, FakeElement, FakePort } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const damage = (over: Record<string, unknown>) => ({
  type: 'br-event', matchId: 1, kind: 'damage', amount: 40, dealtBySelf: false, sx: 0.5, sy: 0.5,
  skill: false, crit: false, dodged: false, combo: false, counter: false, stun: false, heal: 0, ...over,
}) as HudEvent;

function setup() {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const clock = { t: 0 };
  const played: [string, number | undefined][] = [];
  installHud(dom.root, port as unknown as MessagePort, {
    now: () => clock.t, sfx: { play: (n, s) => played.push([n, s]), dispose() {} }, reducedMotion: () => false,
  });
  port.deliver(makeState());
  return { edge: dom.parts['hurt-edge']!, port, clock, played, names: () => played.map(([n]) => n) };
}
const flashing = (el: FakeElement) => el.classList.contains('ha') || el.classList.contains('hb');

describe('声音', () => {
  it('普通命中 / 暴击 / 回旋（暴不暴击都一样）/ 受伤 / 重击', () => {
    const { port, names } = setup();
    port.deliver(damage({ dealtBySelf: true }));
    port.deliver(damage({ dealtBySelf: true, crit: true }));
    port.deliver(damage({ dealtBySelf: true, skill: true, crit: true }));
    port.deliver(damage({ amount: 1000 * HEAVY_HIT_FRACTION - 1 }));
    port.deliver(damage({ amount: 1000 * HEAVY_HIT_FRACTION }));
    port.deliver(damage({ crit: true }));
    expect(names()).toEqual(['hit', 'crit', 'whirl-hit', 'hurt', 'hurt-heavy', 'hurt-heavy']);
  });
  it('打死怪只垫一记低音；打死首领是完整的击杀音', () => {
    const { port, names } = setup();
    port.deliver({ type: 'br-event', matchId: 1, kind: 'monster-kill', tier: 1, hits: 2, sx: 0.5, sy: 0.5 });
    port.deliver({ type: 'br-event', matchId: 1, kind: 'monster-kill', tier: BOSS_TIER, hits: 40, sx: 0.5, sy: 0.5 });
    expect(names()).toEqual(['slay', 'kill']);
  });
  it('古龙的消息：四种各有声音，音量跟着远近；格式不对的忽略', () => {
    const { port, played } = setup();
    for (const kind of ['slam', 'land', 'roar', 'breath']) port.deliver({ type: 'br-impact', kind, near: 0.5 });
    port.deliver({ type: 'br-impact', kind: 'slam', near: 2 });
    port.deliver({ type: 'br-impact', kind: 'sneeze', near: 1 });
    expect(played).toEqual([['dragon-slam', 0.5], ['dragon-land', 0.5], ['dragon-roar', 0.5], ['dragon-breath', 0.5]]);
  });
});

describe('受击红边', () => {
  it('挨打闪一下；自己打别人、闪避都不闪；新的一局清掉', () => {
    const { port, edge } = setup();
    port.deliver(damage({ dealtBySelf: true }));
    port.deliver(damage({ dodged: true }));
    expect(flashing(edge)).toBe(false);
    port.deliver(damage({}));
    expect(flashing(edge)).toBe(true);
    port.deliver(makeState({ matchId: 2 }));
    expect(flashing(edge)).toBe(false);
  });
  it('挨得越重越亮，有上下限', () => {
    expect(hurtPeak(0.001)).toBeCloseTo(HURT_PEAK_MIN, 1);
    expect(hurtPeak(0.1)).toBeGreaterThan(hurtPeak(0.03));
    expect(hurtPeak(1)).toBe(HURT_PEAK_MAX);
  });
  it('间隔不到 0.2 秒不重闪，更重的一下只把这次提亮；连着挨打后面更淡、接着剩下的亮度', () => {
    const el = new FakeElement();
    const edge = createHurtEdge(asEl(el));
    const peak = () => Number(el.style.getPropertyValue('--fx-hurt'));
    const from = () => Number(el.style.getPropertyValue('--fx-hurt-from'));
    edge.hit(0.04, 0);
    expect([el.className, peak(), from()]).toEqual(['ha', 0.55, 0]);
    edge.hit(0.02, 100);
    expect([el.className, peak()]).toEqual(['ha', 0.55]);
    edge.hit(0.1, 150);
    expect([el.className, peak()]).toEqual(['ha', 0.7]);
    edge.hit(0.04, HURT_MIN_GAP_MS);
    expect(el.className).toBe('hb');
    expect(peak()).toBeCloseTo(0.55 * HURT_REPEAT_SCALE, 1);
    expect(from()).toBeGreaterThan(0);
    expect(from()).toBeLessThan(0.2);
    // 每 20 毫秒挨一下、连挨 10 秒：从不超过单独一下的亮度，每秒最多重闪 5 次
    let flashes = 0;
    let cls = el.className;
    for (let t = 220; t < 10220; t += 20) {
      edge.hit(0.04, t);
      expect(peak()).toBeLessThanOrEqual(0.55);
      if (el.className !== cls) flashes++;
      cls = el.className;
    }
    expect(flashes).toBeLessThanOrEqual(50);
  });
  it('同级怪连着打：每下 ±10% 的浮动不算“更重”，第一下之后一直是打折后的亮度；真的重一下才亮', () => {
    const el = new FakeElement();
    const edge = createHurtEdge(asEl(el));
    const peak = () => Number(el.style.getPropertyValue('--fx-hurt'));
    // 最轻、最重、中间轮着来：第一下最轻，后面每一下都可能比它重
    const base = 0.032;
    const swing = [-1, 1, 0, 0.6, -0.4, 1, -1];
    const dimmed = hurtPeak(base * (1 + DAMAGE_VARIANCE)) * HURT_REPEAT_SCALE + 0.005;
    edge.hit(base * (1 - DAMAGE_VARIANCE), 0);
    const first = peak();
    for (let i = 1; i <= 80; i++) {
      edge.hit(base * (1 + DAMAGE_VARIANCE * swing[i % swing.length]!), i * 125);
      if (i === 1) expect(peak()).toBe(first);
      else expect(peak(), `第 ${i} 下`).toBeLessThanOrEqual(dimmed);
    }
    edge.hit(0.12, 81 * 125);
    expect(peak()).toBeCloseTo(hurtPeak(0.12));
  });
  it('减少动态效果：整段闪完之前不再闪', () => {
    const el = new FakeElement();
    const edge = createHurtEdge(asEl(el), () => true);
    edge.hit(0.04, 0);
    edge.hit(0.04, HURT_FLASH_REDUCED_MS - 1);
    expect(el.className).toBe('ha');
    edge.hit(0.04, HURT_FLASH_REDUCED_MS);
    expect(el.className).toBe('hb');
  });
  it('样式：正中六成全透明；四条边的正中也有颜色；处处比血量低的红边淡；时长和代码一致；减少动态效果时更淡更慢', () => {
    const css = readFileSync(new URL('../hud.ui.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const stops = (rule: string) => [...rule.matchAll(/\/ (\d+)%\) (\d+)%/g)].map((m) => ({ alpha: Number(m[1]), at: Number(m[2]) }));
    const [normal, reduced] = [...css.matchAll(/\.hurt-edge \{([^}]*)\}/g)].map((m) => stops(m[1]!));
    const low = stops(css.match(/\.vignette::before \{ background: ([^}]*)\}/)![1]!);
    const lowDimmest = Number(css.match(/@keyframes pulse \{[^\n]*to \{ opacity: ([\d.]+)/)![1]);
    expect(normal![0]!.alpha).toBe(0);
    expect(normal![0]!.at).toBeGreaterThanOrEqual(60);
    expect(reduced![0]).toEqual(normal![0]);
    const alphaAt = (list: { alpha: number; at: number }[], at: number) => {
      const i = list.findIndex((s) => s.at >= at);
      const [a, b] = [list[Math.max(0, i - 1)]!, list[i]!];
      return b.at === a.at ? b.alpha : a.alpha + (b.alpha - a.alpha) * (at - a.at) / (b.at - a.at);
    };
    // 两边都是折线：在所有色标处比过，就是处处比过
    for (const { at } of [...normal!, ...low.slice(1)]) {
      expect(alphaAt(normal!, at) * HURT_PEAK_MAX, `${at}%`).toBeLessThan(alphaAt(low, at) * lowDimmest);
    }
    // 椭圆渐变的 100% 在屏幕角上，边的正中在 1/√2 处
    expect(alphaAt(normal!, 100 * Math.SQRT1_2)).toBeGreaterThan(12);
    expect(alphaAt(reduced!, 100 * Math.SQRT1_2)).toBeGreaterThan(6);
    for (const { at } of normal!.slice(1)) expect(alphaAt(reduced!, at)).toBeLessThan(alphaAt(normal!, at));
    for (const x of ['a', 'b']) {
      expect(css).toContain(`.hurt-edge.h${x} { animation: hurt-${x} ${HURT_FLASH_MS / 1000}s linear; }`);
      expect(css).toMatch(new RegExp(`@keyframes hurt-${x} \\{[^\\n]* ${HURT_RISE * 100}% \\{ opacity: var\\(--fx-hurt, 0\\)`));
    }
    expect(css).toContain(`animation-duration: ${HURT_FLASH_REDUCED_MS / 1000}s;`);
  });
});

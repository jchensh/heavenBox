/** 「余烬铸铁」这一版新加的界面部件：风暴牌（storm-view）、主角脚下的小血条（foot-view），以及 hud-view 里新接的几处（假 DOM）。 */
import { describe, expect, it } from 'vitest';
import { buildHudState, buildLabels } from '../../game/hud-bridge.ts';
import { CAMERA_FOV, createCameraRig, DEFAULT_DISTANCE, MAX_DISTANCE, stepCamera } from '../../game/royale-camera.ts';
import { createProjector } from '../../game/screen-projection.ts';
import { createMatch } from '../../sim/index.ts';
import { BIG_HIT_FRACTION, installHud } from '../hud-view.ts';
import { stormDuelTexts, stormTexts } from '../storm-view.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeItem, makeLooting, makeState } from './fixtures.ts';

function setup() {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  installHud(dom.root, port as unknown as MessagePort, { keyTarget: new FakeWindow(), now: () => 0 });
  return { ...dom, port };
}

describe('风暴牌：文字', () => {
  const circle = { phase: 1, totalPhases: 7, shrinking: false, secondsToNextChange: 90 };
  it('平时：小字写第几轮和现在的状态，大字是倒计时；缩完了写“决战”', () => {
    expect(stormTexts(circle)).toEqual({ state: '第 2/7 轮 · 距风暴收拢', time: '01:30' });
    expect(stormTexts({ ...circle, phase: 2, shrinking: true, secondsToNextChange: 19.2 })).toEqual({ state: '第 2/7 轮 · 风暴收拢中', time: '00:20' });
    expect(stormTexts({ ...circle, phase: 7 })).toEqual({ state: '风暴已合拢', time: '决战' });
  });
  it('王冠决战：每一步的状态', () => {
    const at = (stage: 'warning' | 'shrink' | 'hold' | 'close' | 'closed') => stormDuelTexts({ stage, secondsLeft: 8 });
    expect(at('warning')).toEqual({ state: '王冠决战 · 距风暴收拢', time: '00:08' });
    expect(at('shrink').state).toBe('王冠决战 · 风暴收拢中');
    expect(at('hold').state).toBe('王冠决战 · 距风暴合拢');
    expect(at('close').state).toBe('王冠决战 · 风暴合拢中');
    expect(at('closed')).toEqual({ state: '王冠决战', time: '已合拢' });
  });
});

describe('风暴牌：界面', () => {
  it('七颗菱形按已开始的轮数点亮，只建一次；快收拢 / 正在收拢换颜色；完整的一句话还在', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ circle: { phase: 3, secondsToNextChange: 10 } }));
    const pips = parts['storm-pips']!.children;
    expect(pips.map((p) => p.classList.contains('on'))).toEqual([true, true, true, false, false, false, false]);
    const plate = parts['storm-state']!.parentElement!;
    expect(plate.classList.contains('soon')).toBe(true);
    port.deliver(makeState({ circle: { phase: 4, shrinking: true, secondsToNextChange: 20 } }));
    expect(parts['storm-pips']!.children[0]).toBe(pips[0]);
    expect(plate.classList.contains('soon')).toBe(false);
    expect(plate.classList.contains('shrinking')).toBe(true);
    expect(parts['storm-time']!.textContent).toBe('00:20');
    expect(parts['circle-line']!.textContent).toBe('第 4/7 轮  风暴收拢中 00:20');
  });
  it('附注：首领几时回来、决战对手多远；没有就收起', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    expect(parts['storm-note']!.classList.contains('on')).toBe(false);
    port.deliver(makeState({ boss: { alive: false, generation: 1, secondsToReturn: 84 } }));
    expect(parts['storm-note']!.textContent).toBe('烬冠古龙·二代 01:24 后降临');
    expect(parts['storm-note']!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ showdown: { stage: 'warning', secondsLeft: 8, arenaRadius: 18, names: ['玩家1', '布兰德'], opponent: { name: '布兰德', distance: 43 } } }));
    expect(parts['storm-note']!.textContent).toBe('对手 布兰德 43 米');
    expect(parts['storm-state']!.parentElement!.classList.contains('duel')).toBe(true);
    port.deliver(makeState());
    expect(parts['storm-note']!.classList.contains('on')).toBe(false);
  });
});

describe('主角脚下的小血条', () => {
  const screen = { sx: 0.5, sy: 0.6 };
  it('跟着引擎给的位置走；血量和两颗技能灯；第一次出现不过渡，之后补平', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { screen, hp: 250, maxHp: 1000, skillCd: [0, 7] } }));
    expect(parts.foot!.classList.contains('on')).toBe(true);
    expect(parts.foot!.classList.contains('snap')).toBe(true);
    // 假 DOM 的标签层是 1000 × 500
    expect(parts.foot!.style.getPropertyValue('transform')).toBe('translate(500px, 300px)');
    expect(parts['foot-fill']!.style.getPropertyValue('transform')).toBe('scaleX(0.25)');
    expect(parts.foot!.classList.contains('low')).toBe(true);
    expect([parts['foot-s0']!, parts['foot-s1']!].map((p) => p.classList.contains('ready'))).toEqual([true, false]);
    port.deliver(makeState({ self: { screen: { sx: 0.52, sy: 0.6 }, skillCd: [3, 0] } }));
    expect(parts.foot!.classList.contains('snap')).toBe(false);
    expect(parts.foot!.style.getPropertyValue('transform')).toBe('translate(520px, 300px)');
    expect([parts['foot-s0']!, parts['foot-s1']!].map((p) => p.classList.contains('ready'))).toEqual([false, true]);
  });
  it('没有位置、淘汰、结算时收起', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    expect(parts.foot!.classList.contains('on')).toBe(false);
    port.deliver(makeState({ self: { screen } }));
    expect(parts.foot!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ self: { screen, alive: false } }));
    expect(parts.foot!.classList.contains('on')).toBe(false);
  });
});

describe('血量、眩晕、装备格、按钮', () => {
  it('血量低于四分之一：四边泛红；一下掉两成以上血槽闪一下，慢慢掉不闪', () => {
    const { port, parts } = setup();
    const box = parts['hp-fill']!.parentElement!;
    port.deliver(makeState({ self: { hp: 1000 } }));
    port.deliver(makeState({ self: { hp: 1000 - (BIG_HIT_FRACTION * 1000 - 10) } }));
    expect(box.classList.contains('ha')).toBe(false);
    port.deliver(makeState({ self: { hp: 240 } }));
    expect(box.classList.contains('ha')).toBe(true);
    expect(parts.vignette!.classList.contains('low')).toBe(true);
    port.deliver(makeState({ self: { hp: 900 } }));
    expect(parts.vignette!.classList.contains('low')).toBe(false);
  });
  it('自己被晕住：状态区整个罩灰', () => {
    const { port, parts } = setup();
    const status = parts.power!.parentElement!.parentElement!;
    port.deliver(makeState({ self: { stunned: true } }));
    expect(status.classList.contains('stunned')).toBe(true);
    port.deliver(makeState());
    expect(status.classList.contains('stunned')).toBe(false);
  });
  it('对比窗口开着：正在比的那一格亮起来、更划算的按钮烧热；关了都还原', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting({ item: makeItem('armor', 3) }) } }));
    expect([0, 1, 2, 3].map((i) => parts[`slot-${i}`]!.classList.contains('cmp'))).toEqual([false, false, true, false]);
    expect(parts['loot-replace']!.classList.contains('hot')).toBe(true);
    expect(parts['loot-dismantle']!.classList.contains('hot')).toBe(false);
    port.deliver(makeState());
    expect(parts['slot-2']!.classList.contains('cmp')).toBe(false);
  });
  it('设置面板开着：左下角列出每件装备的属性；关了收起', () => {
    const { port, parts } = setup();
    const status = parts.power!.parentElement!.parentElement!;
    port.deliver(makeState());
    parts['settings-btn']!.dispatch('click');
    port.deliver(makeState());
    expect(status.classList.contains('detail')).toBe(true);
    parts['settings-btn']!.dispatch('click');
    port.deliver(makeState());
    expect(status.classList.contains('detail')).toBe(false);
  });
  it('按 F 提示的图标：散件按部位，遗物是口袋', () => {
    const { port, parts } = setup();
    const prompt = { sourceKind: 'loot' as const, rarity: 3 as const, slot: 'helmet' as const, bagOwner: '', count: 1, bestRarity: 3 as const, willAutoDismantle: false };
    port.deliver(makeState({ self: { lootPrompt: prompt } }));
    expect(parts.prompt!.classList.contains('ic-helmet')).toBe(true);
    port.deliver(makeState({ self: { lootPrompt: { ...prompt, sourceKind: 'bag' } } }));
    expect(parts.prompt!.classList.contains('ic-helmet')).toBe(false);
    expect(parts.prompt!.classList.contains('bag')).toBe(true);
  });
});

describe('引擎发来的脚下位置（hud-bridge 的 HudState.self.screen）', () => {
  it('自己脚下的屏幕位置：在脚边、比脚稍低；镜头拉近拉远都贴着；镜头落在后面时跟着人走；淘汰或没有镜头时不带', () => {
    const state = createMatch({ seed: 7 });
    const self = state.fighters[0]!;
    const anchors = {
      fighters: state.fighters.map((f) => ({ x: f.x, y: 3, z: f.z, model: { height: 1.9 } })),
      monsters: state.monsters.map((m) => ({ x: m.x, y: 3, z: m.z, model: { height: 1 } })),
    };
    const at = (distance: number, lag = 0) => {
      const rig = createCameraRig();
      rig.distance = distance;
      rig.distanceGoal = distance;
      stepCamera(rig, self.x + lag, 3, self.z, 1 / 60, 0);
      const project = createProjector({ eye: rig.eye, look: rig.look, fovY: CAMERA_FOV, aspect: 16 / 9 });
      const screen = buildHudState(state, 1, 0, buildLabels(state, anchors, project, 0)).self.screen;
      return { screen, feet: project(self.x, 3, self.z) };
    };
    for (const distance of [DEFAULT_DISTANCE, MAX_DISTANCE]) {
      const { screen, feet } = at(distance);
      expect(screen!.sx).toBeCloseTo(feet.sx, 2);
      expect(screen!.sy).toBeGreaterThan(feet.sy + 0.02);
      expect(screen!.sy).toBeLessThan(feet.sy + 0.12);
    }
    // 镜头比人慢半拍：条跟着人偏开，不留在屏幕正中
    expect(Math.abs(at(DEFAULT_DISTANCE, 3).screen!.sx - 0.5)).toBeGreaterThan(0.05);
    expect(buildHudState(state, 1, 0, []).self.screen).toBeUndefined();
    self.alive = false;
    expect(at(DEFAULT_DISTANCE).screen).toBeUndefined();
  });
});

/** 选职业界面：默认停在哪张、鼠标和键盘怎么选、只确认一次、按键不漏进游戏、网址参数直接选好。 */
import { describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASSES } from '../../sim/config.ts';
import type { ClassId } from '../../sim/types.ts';
import { CLASS_STORAGE_KEY } from '../class-setting.ts';
import { HUD_PARTS, installHud, RESTART_GUARD_MS } from '../hud-view.ts';
import { parseClassOption } from '../url-options.ts';
import type { SfxName } from '../sfx.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

function setup(search = '', stored: Record<string, string> = {}) {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const win = new FakeWindow();
  const played: SfxName[] = [];
  const clock = { t: 0 };
  const storage = { data: { ...stored }, getItem: (k: string) => storage.data[k] ?? null, setItem: (k: string, v: string) => { storage.data[k] = v; } };
  const hud = installHud(dom.root, port as unknown as MessagePort, { search, keyTarget: win, now: () => clock.t, storage, sfx: { play: (n) => played.push(n), dispose() {} } });
  const { parts } = dom;
  const cards = () => parts['pick-cards']!.children;
  return {
    parts, port, win, played, storage, hud, cards, clock,
    /** 打开选职业界面。 */
    ask: (chosen: ClassId | null = null, over = {}) => port.deliver(makeState({ timeSec: 0, classSelect: { chosen }, ...over })),
    /** 现在停在哪张。 */
    current: () => CLASS_IDS[cards().findIndex((c) => c.classList.contains('on'))],
    /** 按一下键；返回这一下有没有被拦住（没拦住 = 会传给游戏）。 */
    key(code: string, type = 'keydown', repeat = false) {
      const seen = { prevented: 0, stopped: 0 };
      win.dispatch(type, { code, repeat, preventDefault: () => seen.prevented++, stopImmediatePropagation: () => seen.stopped++ });
      return seen.prevented > 0 && seen.stopped > 0;
    },
    picks: () => port.sent.filter((m) => (m as { kind: string }).kind === 'select-class'),
  };
}
const pick = (classId: ClassId | 'auto') => ({ type: 'br-command', kind: 'select-class', classId });

describe('选职业：打开和收起', () => {
  it('带着 classSelect 就全屏打开，鼠标归界面；不带了就收起、鼠标还给游戏', () => {
    const { parts, port, ask, win } = setup();
    port.deliver(makeState());
    expect(parts.pick!.classList.contains('on')).toBe(false);
    ask(null, { matchId: 2 });
    expect(parts.pick!.classList.contains('on')).toBe(true);
    expect(parts.pick!.hidden).toBe(false);
    expect(port.sent).toEqual([{ type: 'br-command', kind: 'ui-pointer', over: 1 }]);
    expect(win.listeners.get('keydown')!.size).toBe(1);
    port.deliver(makeState({ matchId: 2 }));
    expect(parts.pick!.hidden).toBe(true);
    expect(port.sent.at(-1)).toEqual({ type: 'br-command', kind: 'ui-pointer', over: 0 });
    expect(win.listeners.get('keydown')!.size).toBe(0);
    expect(win.listeners.get('keyup')!.size).toBe(0);
  });
  it('四张卡片的字全部来自 config：名字、流派、玩法、机制、三个技能、初始加成、怕什么、适合谁', () => {
    const { cards } = setup();
    expect(cards()).toHaveLength(4);
    CLASS_IDS.forEach((id, i) => {
      const c = CLASSES[id];
      const text = cards()[i]!.allText;
      for (const part of [c.name, c.style, c.tagline, c.passive.name, c.passive.text, c.dash.name, c.dash.text, c.q.name, c.q.text, c.ult.name, c.ult.text, c.weakness, c.fits, String(i + 1)]) {
        expect(text).toContain(part);
      }
      expect(cards()[i]!.attrs.get('tabindex')).toBe('-1');
    });
    expect(cards()[0]!.allText).toContain('暴击 +10%，攻击 +6%，生命 +9%');
    expect(cards()[2]!.allText).toContain('连击 +6%，攻击 +12%，移速 +4%');
  });
  it('每张卡片垫着自己职业的立绘：在最底下、读屏软件跳过、里面没有字', () => {
    const { cards } = setup();
    CLASS_IDS.forEach((id, i) => {
      const art = cards()[i]!.children[0]!;
      expect(art.classList.contains('pick-art') && art.classList.contains(`p-${id}`), id).toBe(true);
      expect(art.attrs.get('aria-hidden')).toBe('true');
      expect(art.allText.trim()).toBe('');
    });
  });
  it('卡片背后的光跟着选中的那张走：位置和颜色都换', () => {
    const { parts, ask, key } = setup();
    ask('cleaver');
    const list = parts['pick-cards']!;
    const at = () => [list.style.getPropertyValue('--fx-at'), CLASS_IDS.filter((id) => list.classList.contains(`at-${id}`))];
    expect(at()).toEqual(['0', ['cleaver']]);
    key('Digit4');
    expect(at()).toEqual(['3', ['mist']]);
  });
  it('默认停在：引擎记着的 → 浏览器存的 → 血契', () => {
    const a = setup();
    a.ask();
    expect(a.current()).toBe('bloodpact');
    expect(a.parts['pick-start']!.textContent).toBe('用血契开战');
    const b = setup('', { [CLASS_STORAGE_KEY]: 'mist' });
    b.ask();
    expect(b.current()).toBe('mist');
    const c = setup('', { [CLASS_STORAGE_KEY]: 'mist' });
    c.ask('gale');
    expect(c.current()).toBe('gale');
    const bad = setup('', { [CLASS_STORAGE_KEY]: '乱写的' });
    bad.ask();
    expect(bad.current()).toBe('bloodpact');
  });
});

describe('选职业：鼠标', () => {
  it('点一张只是选中，点“开战”才确认；点完失焦；记进浏览器；响一声', () => {
    const { cards, parts, ask, current, picks, storage, played } = setup();
    ask();
    cards()[2]!.dispatch('click');
    expect(current()).toBe('gale');
    expect(picks()).toEqual([]);
    expect(cards()[2]!.blurred).toBe(1);
    parts['pick-start']!.dispatch('click');
    expect(picks()).toEqual([pick('gale')]);
    expect(parts['pick-start']!.blurred).toBe(1);
    expect(storage.data[CLASS_STORAGE_KEY]).toBe('gale');
    expect(played).toEqual(['class-pick']);
  });
  it('双击卡片直接确认', () => {
    const { cards, ask, picks } = setup();
    ask();
    for (const type of ['click', 'click', 'dblclick']) cards()[3]!.dispatch(type);
    expect(picks()).toEqual([pick('mist')]);
  });
  it('在结算界面双击“换职业”：第二下落到刚打开的卡片上，浏览器报的双击不算确认，只是选中；再好好双击才确认', () => {
    const { cards, ask, picks, current, port } = setup();
    // 打开以后只收到一下点击，或者一下都没收到。
    ask();
    cards()[2]!.dispatch('dblclick');
    cards()[2]!.dispatch('click');
    cards()[2]!.dispatch('dblclick');
    expect(picks()).toEqual([]);
    expect(current()).toBe('gale');
    // 两下点在不同的卡片上也不算。
    cards()[0]!.dispatch('click');
    cards()[0]!.dispatch('dblclick');
    expect(picks()).toEqual([]);
    cards()[0]!.dispatch('click');
    cards()[0]!.dispatch('dblclick');
    expect(picks()).toEqual([pick('cleaver')]);
    // 上一次打开时点过的不带到下一次。
    port.deliver(makeState());
    ask('cleaver', { matchId: 2 });
    cards()[0]!.dispatch('click');
    cards()[0]!.dispatch('dblclick');
    expect(picks()).toHaveLength(1);
  });
  it('在结算界面双击“换职业”，第二下落在刚打开的“开战”上（浏览器数成第 2 下）：不开打；重新点一下才开打', () => {
    const { parts, ask, picks } = setup();
    ask('gale');
    parts['pick-start']!.dispatch('click', { detail: 2 });
    parts['pick-start']!.dispatch('click', { detail: 3 });
    expect(picks()).toEqual([]);
    parts['pick-start']!.dispatch('click', { detail: 1 });
    expect(picks()).toEqual([pick('gale')]);
  });
  it('重复确认只发一次；确认后也不能再换；下一次打开可以重新选', () => {
    const { cards, parts, ask, picks, key, current, port } = setup();
    ask();
    parts['pick-start']!.dispatch('click');
    parts['pick-start']!.dispatch('click');
    key('Enter');
    cards()[0]!.dispatch('dblclick');
    ask();
    cards()[0]!.dispatch('click');
    parts['pick-start']!.dispatch('click');
    expect(picks()).toEqual([pick('bloodpact')]);
    expect(current()).toBe('bloodpact');
    port.deliver(makeState());
    ask('bloodpact', { matchId: 2 });
    for (const type of ['click', 'click', 'dblclick']) cards()[0]!.dispatch(type);
    expect(picks()).toEqual([pick('bloodpact'), pick('cleaver')]);
  });
});

describe('选职业：键盘', () => {
  it('1～4 和左右方向键选，回车 / 空格确认；用到的键都不传给游戏，别的键不管', () => {
    const { ask, key, current, picks } = setup();
    ask();
    expect(key('Digit4')).toBe(true);
    expect(current()).toBe('mist');
    expect(key('ArrowRight')).toBe(true);
    expect(current()).toBe('mist');
    key('ArrowLeft');
    expect(current()).toBe('gale');
    key('Numpad1');
    expect(current()).toBe('cleaver');
    expect(key('Digit7')).toBe(false);
    expect(key('KeyW')).toBe(false);
    expect(picks()).toEqual([]);
    expect(key('Enter')).toBe(true);
    expect(picks()).toEqual([pick('cleaver')]);
  });
  it('按住空格确认：开打以后还在连发的空格也拦住，松手后才解除；再按的空格归游戏', () => {
    const { ask, key, win, port, picks } = setup();
    ask();
    expect(key('Space')).toBe(true);
    expect(key('Space', 'keydown', true)).toBe(true);
    port.deliver(makeState());
    expect(key('Space', 'keydown', true)).toBe(true);
    expect(key('KeyQ')).toBe(false);
    key('Space', 'keyup');
    expect(win.listeners.get('keydown')!.size).toBe(0);
    expect(key('Space')).toBe(false);
    expect(picks()).toHaveLength(1);
  });
  it('松手的消息丢了（切走窗口）：下一次真按的空格照样归游戏', () => {
    const { ask, key, win, port } = setup();
    ask();
    key('Space');
    port.deliver(makeState());
    expect(key('Space')).toBe(false);
    expect(win.listeners.get('keydown')!.size).toBe(0);
  });
  it('打开时就按着的空格（连发）不算确认', () => {
    const { ask, key, picks } = setup();
    ask();
    expect(key('Space', 'keydown', true)).toBe(true);
    expect(picks()).toEqual([]);
  });
  it('拆掉 HUD：监听全部解除', () => {
    const { ask, hud, win, cards, parts } = setup();
    ask();
    hud.dispose();
    expect(win.listenerCount).toBe(0);
    expect(cards()[0]!.listenerCount + parts['pick-start']!.listenerCount).toBe(0);
  });
});

describe('选职业：网址参数', () => {
  it('?class=… 认四个职业和 auto；写了 auto=1 / showcase / tour 没写 class 当 auto；其余照常停下来', () => {
    expect([...CLASS_IDS, 'auto'].map((c) => parseClassOption(`?class=${c}`))).toEqual([...CLASS_IDS, 'auto']);
    for (const s of ['?auto=1', '?showcase=5', '?tour=0', '?auto=1&class=nobody']) expect(parseClassOption(s), s).toBe('auto');
    expect(parseClassOption('?auto=1&class=gale')).toBe('gale');
    for (const s of ['', '?class=nobody', '?auto=0', '?showcase=0', '?speed=8']) expect(parseClassOption(s), s).toBeNull();
  });
  it('直接选好、界面不出来；同一次打开只发一次；玩家没点过“换职业”，每次打开都会替他选', () => {
    const { ask, parts, picks, port, win } = setup('?class=mist');
    ask();
    ask();
    expect(picks()).toEqual([pick('mist')]);
    expect(parts.pick!.classList.contains('on')).toBe(false);
    expect(win.listeners.has('keydown')).toBe(false);
    port.deliver(makeState());
    ask('mist', { matchId: 2 });
    expect(picks()).toHaveLength(2);
  });
  const ended = (matchId: number) => makeState({ matchId, self: { alive: false }, result: { rank: 3, won: false, winnerName: '', kills: 0, monsterKills: 0, power: 300, realmLevel: 0, survivedSec: 9, classId: 'mist', styleTier: 0 } });
  it('?class=mist 打完点“换职业”：选职业界面照常打开，不再替玩家选回去，以后每次也一样', () => {
    for (const search of ['?class=mist', '?class=auto', '?class=mist&speed=8']) {
      const { ask, parts, picks, port, clock, current } = setup(search);
      ask();
      expect(picks()).toHaveLength(1);
      port.deliver(ended(2));
      parts['result-change']!.dispatch('click');
      ask('mist', { matchId: 3 });
      expect(parts.pick!.classList.contains('on'), search).toBe(true);
      expect(current()).toBe('mist');
      expect(picks()).toHaveLength(1);
      port.deliver(makeState({ matchId: 4 }));
      clock.t = 60_000;
      ask('mist', { matchId: 5 });
      expect(picks()).toHaveLength(1);
      expect(parts.pick!.classList.contains('on')).toBe(true);
    }
  });
  it('“换职业”没真正发出去（刚点过“再来一局”，被防连点挡掉）不算点过', () => {
    const { ask, parts, picks, port, clock } = setup('?class=mist');
    ask();
    port.deliver(ended(2));
    parts['result-restart']!.dispatch('click');
    clock.t = RESTART_GUARD_MS - 1;
    parts['result-change']!.dispatch('click');
    expect(port.sent.filter((m) => (m as { kind: string }).kind === 'change-class')).toEqual([]);
    ask('mist', { matchId: 3 });
    expect(picks()).toHaveLength(2);
    expect(parts.pick!.classList.contains('on')).toBe(false);
  });
  it('没人看着的页面（代打 / 展台 / 看风景）：点过“换职业”也照样每次自动选，不会卡住', () => {
    for (const [search, id] of [['?auto=1', 'auto'], ['?auto=1&class=gale', 'gale'], ['?class=gale&showcase=5', 'gale'], ['?tour=0', 'auto']] as const) {
      const { ask, parts, picks, port } = setup(search);
      ask();
      port.deliver(ended(2));
      parts['result-change']!.dispatch('click');
      ask(null, { matchId: 3 });
      expect(picks(), search).toEqual([pick(id), pick(id)]);
      expect(parts.pick!.classList.contains('on')).toBe(false);
    }
  });
  it('代打：先选职业，等真开打了再发 autopilot / 加速（停在选职业时发了，新开的那一局就收不到）', () => {
    const { ask, port } = setup('?auto=1&speed=8');
    ask();
    expect(port.sent).toEqual([pick('auto')]);
    port.deliver(makeState({ matchId: 2 }));
    expect(port.sent.slice(1)).toEqual([{ type: 'br-command', kind: 'autopilot', value: 1 }, { type: 'br-command', kind: 'timescale', value: 8 }]);
  });
  it('固定种子（?seed=）照旧第一条状态就发，不等选职业', () => {
    const { ask, port } = setup('?seed=7&class=gale');
    ask();
    expect(port.sent).toEqual([{ type: 'br-debug', kind: 'light-lab', seed: 7, parts: null }, pick('gale')]);
  });
});

it('没有职业系统的局：一条相关命令都不发，也不听键盘', () => {
  const { port, win } = setup();
  port.deliver(makeState());
  expect(port.sent).toEqual([]);
  expect(win.listeners.has('keydown')).toBe(false);
  expect(HUD_PARTS).toContain('pick');
});

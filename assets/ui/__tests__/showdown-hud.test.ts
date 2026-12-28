/** 王冠决战（只剩最后两人）在 HUD 里的表现：文字（showdown-format）、战报（hud-store）、状态行 / 横幅 / 声音（hud-view，假 DOM）。 */
import { describe, expect, it } from 'vitest';
import type { HudEvent, HudShowdown } from '../../shared/royale-protocol.ts';
import { applyMessage, createHudStore } from '../hud-store.ts';
import { installHud, SHOWDOWN_BANNER_HOLD_MS } from '../hud-view.ts';
import type { SfxName } from '../sfx.ts';
import { showdownBannerText, showdownFeedText, showdownLine, showdownSuffix } from '../showdown-format.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const now = (over: Partial<HudShowdown> = {}): HudShowdown => ({
  stage: 'warning', secondsLeft: 8, arenaRadius: 18, names: ['玩家1', '布兰德'], opponent: { name: '布兰德', distance: 43 }, ...over,
});
const event = (over: Record<string, unknown> = {}) =>
  ({ type: 'br-event', matchId: 1, kind: 'showdown', stage: 'warning', seconds: 10, names: ['玩家1', '布兰德'], opponent: '布兰德', ...over }) as HudEvent;

describe('王冠决战：文字', () => {
  it('状态行：每一步写清楚接下来会怎样、还有几秒', () => {
    const line = (stage: HudShowdown['stage'], secondsLeft: number) => showdownLine(now({ stage, secondsLeft }));
    expect(line('warning', 8)).toEqual({ text: '王冠决战  00:08 后风暴收拢', mode: 'soon' });
    expect(line('shrink', 20)).toEqual({ text: '王冠决战  风暴收拢中 00:20', mode: 'shrinking' });
    expect(line('hold', 15)).toEqual({ text: '王冠决战  00:15 后风暴合拢', mode: 'soon' });
    expect(line('close', 9)).toEqual({ text: '王冠决战  风暴合拢中 00:09', mode: 'shrinking' });
    expect(line('closed', 0)).toEqual({ text: '王冠决战  风暴已合拢', mode: 'closed' });
  });
  it('后半句：对手是谁、离多远；自己已经淘汰就不写', () => {
    expect(showdownSuffix(now())).toBe('对手 布兰德 43 米');
    expect(showdownSuffix(now({ opponent: null }))).toBe('');
  });
  it('横幅：自己参战写对手，旁观写两个人；停住和合拢完不出横幅', () => {
    const banner = (stage: HudShowdown['stage'], opponent = '布兰德') => showdownBannerText({ stage, names: ['艾登', '布兰德'], opponent });
    expect(banner('warning')).toBe('王冠决战！对手 布兰德');
    expect(banner('warning', '')).toBe('王冠决战！艾登 对 布兰德');
    expect(banner('shrink')).toBe('风暴收拢！往王座去');
    expect(banner('shrink', '')).toBe('风暴开始收拢！');
    expect(banner('close')).toBe('风暴合拢！最后时刻');
    expect(banner('hold')).toBe('');
    expect(banner('closed')).toBe('');
    expect(showdownFeedText({ names: ['艾登', '布兰德'], seconds: 10 })).toBe('王冠决战：艾登 对 布兰德 · 10 秒后风暴收拢');
  });
});

describe('王冠决战：战报', () => {
  it('只在开始时记一条醒目的；后面几步不刷屏；和自己有关才高亮', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    applyMessage(store, event(), 10);
    for (const stage of ['shrink', 'hold', 'close', 'closed']) applyMessage(store, event({ stage }), 20);
    expect(store.feed.map((e) => [e.text, e.boss, e.self])).toEqual([['王冠决战：玩家1 对 布兰德 · 10 秒后风暴收拢', true, true]]);
    const watcher = createHudStore();
    applyMessage(watcher, makeState(), 0);
    applyMessage(watcher, event({ names: ['艾登', '布兰德'], opponent: '' }), 10);
    expect(watcher.feed[0]).toMatchObject({ self: false, boss: true });
  });
});

function setup() {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const clock = { t: 0 };
  const played: SfxName[] = [];
  installHud(dom.root, port as unknown as MessagePort, {
    keyTarget: new FakeWindow(),
    now: () => clock.t,
    sfx: { play: (n) => played.push(n), dispose() {} },
  });
  return { ...dom, port, clock, played };
}

describe('王冠决战：HUD 表现（假 DOM）', () => {
  it('状态行换成决战的；没有这个字段就照旧显示第几轮；比赛结束后停在结束那一刻，不跳回第几轮', () => {
    const { port, parts } = setup();
    const line = parts['circle-line']!;
    port.deliver(makeState({ circle: { phase: 4, secondsToNextChange: 30 } }));
    expect(line.textContent).toBe('第 5/7 轮  00:30 后风暴收拢');
    port.deliver(makeState({ showdown: now(), circle: { phase: 4 } }));
    expect(line.textContent).toBe('王冠决战  00:08 后风暴收拢  ·  对手 布兰德 43 米');
    expect(line.classList.contains('soon')).toBe(true);
    port.deliver(makeState({ showdown: now({ stage: 'shrink', secondsLeft: 20, opponent: null }) }));
    expect(line.textContent).toBe('王冠决战  风暴收拢中 00:20');
    expect(line.classList.contains('soon')).toBe(false);
    expect(line.classList.contains('shrinking')).toBe(true);
    port.deliver(makeState({ phase: 'finished', showdown: now(), circle: { phase: 4, secondsToNextChange: 30 } }));
    expect(line.textContent).toBe('王冠决战  00:08 后风暴收拢  ·  对手 布兰德 43 米');
  });

  it('开始时的横幅顶掉“击败 某某！”，而且亮着的头几秒不被别的横幅顶掉；之后几步各响一声', () => {
    const { port, parts, played, clock } = setup();
    port.deliver(makeState());
    port.deliver({ type: 'br-event', matchId: 1, kind: 'kill', killer: '玩家1', victim: '赛琳', byCircle: false, byMonster: false, selfInvolved: true, aliveLeft: 2 });
    expect(parts.banner!.textContent).toBe('击败 赛琳！');
    port.deliver(event());
    expect(parts.banner!.textContent).toBe('王冠决战！对手 布兰德');
    expect(parts.banner!.classList.contains('gold')).toBe(true);
    clock.t = SHOWDOWN_BANNER_HOLD_MS - 1;
    port.deliver({ type: 'br-event', matchId: 1, kind: 'rare-drop', slot: 'weapon', rarity: 6, sx: 0.5, sy: 0.5 });
    expect(parts.banner!.textContent).toBe('王冠决战！对手 布兰德');
    clock.t = 10_000;
    played.length = 0;
    port.deliver(event({ stage: 'shrink' }));
    expect(parts.banner!.textContent).toBe('风暴收拢！往王座去');
    port.deliver(event({ stage: 'hold' }));
    expect(parts.banner!.textContent).toBe('风暴收拢！往王座去');
    port.deliver(event({ stage: 'close' }));
    expect(parts.banner!.textContent).toBe('风暴合拢！最后时刻');
    expect(played).toEqual(['circle', 'circle']);
  });
});

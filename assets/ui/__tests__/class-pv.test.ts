/** 选职业卡片的 PV：选中才播、换一张就换人、开战后停掉释放、放不了就退回立绘、减少动态效果时不放。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLASS_IDS } from '../../sim/config.ts';
import type { ClassId } from '../../sim/types.ts';
import type { ClassPvSource } from '../class-pv.ts';
import { createClassPvSource, pvFile } from '../class-pv-source.ts';
import { installHud, type HudEnv } from '../hud-view.ts';
import { CURTAIN_ID, watchCurtain } from '../loading-curtain.ts';
import { createFakeHudRoot, FakePort, FakeVideo, FakeWindow } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

/** 让已经排上队的 Promise 都跑完。 */
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function setup(over: Partial<ClassPvSource> = {}, env: HudEnv = {}) {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const win = new FakeWindow();
  const loads: ClassId[] = [];
  const signals: AbortSignal[] = [];
  const urls = new Set<string>();
  const pvSource: ClassPvSource = {
    async load(id, signal) {
      loads.push(id);
      signals.push(signal);
      const url = `blob:${id}-${loads.length}`;
      urls.add(url);
      return url;
    },
    release: (url) => void urls.delete(url),
    reducedMotion: () => false,
    ...over,
  };
  const hud = installHud(dom.root, port as unknown as MessagePort, { keyTarget: win, storage: null, pvSource, ...env });
  const cards = () => dom.parts['pick-cards']!.children;
  const art = (id: ClassId) => cards()[CLASS_IDS.indexOf(id)]!.children[0]!;
  const video = (id: ClassId) => art(id).children.find((c) => c instanceof FakeVideo) as FakeVideo | undefined;
  return {
    hud, port, dom, loads, signals, urls, cards, art, video,
    ask: (chosen: ClassId | null = null, matchId = 1) => port.deliver(makeState({ matchId, timeSec: 0, classSelect: { chosen } })),
    fight: (matchId = 1) => port.deliver(makeState({ matchId })),
    key: (code: string) => win.dispatch('keydown', { code, repeat: false, preventDefault() {}, stopImmediatePropagation() {} }),
    /** 浏览器真的放出画面了。 */
    async roll(id: ClassId) {
      await settle();
      video(id)!.dispatch('playing');
      await settle();
    },
    playing: () => CLASS_IDS.filter((id) => video(id) !== undefined && !video(id)!.paused),
    live: () => CLASS_IDS.filter((id) => art(id).classList.contains('live')),
    look: () => CLASS_IDS.filter((_, i) => cards()[i]!.classList.contains('look')),
    hover(id: ClassId, moved = 3) {
      const card = cards()[CLASS_IDS.indexOf(id)]!;
      card.dispatch('mouseenter');
      card.dispatch('mousemove', { movementX: moved, movementY: 0 });
    },
    leave: (id: ClassId) => cards()[CLASS_IDS.indexOf(id)]!.dispatch('mouseleave'),
  };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  FakeVideo.all.length = 0;
  FakeVideo.supported = true;
  FakeVideo.blocked = false;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('选职业 PV：谁在播', () => {
  it('没打开界面时一段都不取；打开后只播选中的那张，放出画面了才盖住立绘', async () => {
    const t = setup();
    t.fight();
    await settle();
    expect(t.loads).toEqual([]);
    t.ask('gale');
    expect(t.loads).toEqual(['gale']);
    await settle();
    expect(t.playing()).toEqual(['gale']);
    expect(t.live()).toEqual([]); // 还没有画面：看到的是立绘
    await t.roll('gale');
    expect(t.live()).toEqual(['gale']);
    const v = t.video('gale')!;
    expect([v.muted, v.loop, v.playsInline, v.className]).toEqual([true, true, true, 'pick-video']);
  });
  it('这一段放起来以后才在后台取另外三段，取来了也不自己播', async () => {
    const t = setup();
    t.ask('bloodpact');
    await settle();
    expect(t.loads).toEqual(['bloodpact']);
    await t.roll('bloodpact');
    // 一段一段来：上一段取完才取下一段
    for (let i = 0; i < 4; i++) await t.roll('bloodpact');
    expect([...t.loads].sort()).toEqual([...CLASS_IDS].sort());
    expect(t.playing()).toEqual(['bloodpact']);
  });
  it('键盘换一张：新的从头播，旧的停下、退回立绘；再按同一张不重来', async () => {
    const t = setup();
    t.ask('cleaver');
    await t.roll('cleaver');
    t.key('Digit3');
    expect(t.live()).toEqual([]);
    await t.roll('gale');
    expect(t.playing()).toEqual(['gale']);
    expect(t.live()).toEqual(['gale']);
    t.video('gale')!.currentTime = 2.5;
    t.key('Digit3');
    expect(t.video('gale')!.currentTime).toBe(2.5);
    t.video('cleaver')!.currentTime = 4;
    t.key('Digit1');
    expect(t.video('cleaver')!.currentTime).toBe(0);
    await t.roll('cleaver');
    expect(t.playing()).toEqual(['cleaver']);
    expect(FakeVideo.all.length).toBeLessThanOrEqual(4);
  });
  it('换得比取得快：迟到的片子不会自己播起来', async () => {
    const waiting = new Map<ClassId, (url: string) => void>();
    const t = setup({ load: (id) => new Promise((done) => waiting.set(id, done)) });
    t.ask('cleaver');
    t.key('Digit4');
    waiting.get('cleaver')!('blob:late');
    await settle();
    expect(t.playing()).toEqual([]);
    waiting.get('mist')!('blob:mist');
    await settle();
    expect(t.playing()).toEqual(['mist']);
  });
  it('鼠标移上去先演那张，选中的不变；移开又回到选中的', async () => {
    const t = setup();
    t.ask('cleaver');
    await t.roll('cleaver');
    t.hover('mist');
    await t.roll('mist');
    expect([t.look(), t.playing(), t.live()]).toEqual([['mist'], ['mist'], ['mist']]);
    expect(t.cards()[0]!.classList.contains('on')).toBe(true);
    t.leave('mist');
    await t.roll('cleaver');
    expect([t.look(), t.playing(), t.live()]).toEqual([['cleaver'], ['cleaver'], ['cleaver']]);
  });
  it('鼠标没真的动（界面在鼠标底下打开）不抢戏；用键盘换过以后，停在旧卡片上的鼠标也不抢回来', async () => {
    const t = setup();
    t.ask('cleaver');
    t.hover('gale', 0);
    expect(t.look()).toEqual(['cleaver']);
    t.hover('gale');
    expect(t.look()).toEqual(['gale']);
    t.key('Digit2');
    t.cards()[2]!.dispatch('mousemove', { movementX: 5, movementY: 5 });
    expect(t.look()).toEqual(['bloodpact']);
  });
});

describe('选职业 PV：停掉和释放', () => {
  it('确认开战就定格；开打以后视频、地址、请求一个不留', async () => {
    const t = setup();
    t.ask('cleaver');
    for (let i = 0; i < 5; i++) await t.roll('cleaver');
    expect(t.urls.size).toBe(4);
    t.key('Space');
    expect(t.playing()).toEqual([]);
    expect(t.live()).toEqual(['cleaver']); // 画面停住，不闪回立绘
    t.fight();
    expect(t.live()).toEqual([]);
    expect(t.urls.size).toBe(0);
    expect(FakeVideo.all.every((v) => v.paused && !v.alive && v.parentElement === null)).toBe(true);
    expect(CLASS_IDS.every((id) => t.video(id) === undefined)).toBe(true);
    expect(t.signals.every((s) => s.aborted)).toBe(true);
  });
  it('反复换职业不会越开越多', async () => {
    const t = setup();
    for (let round = 1; round <= 6; round++) {
      t.ask('mist', round);
      for (let i = 0; i < 5; i++) await t.roll('mist');
      expect(FakeVideo.all.filter((v) => v.alive)).toHaveLength(4);
      t.key('Enter');
      t.fight(round);
      expect(FakeVideo.all.filter((v) => v.alive)).toHaveLength(0);
      expect(t.urls.size).toBe(0);
    }
  });
  it('还没取完就开打：取来的地址当场归还，不再挂视频', async () => {
    let done = (_: string) => {};
    const released: string[] = [];
    const t = setup({ load: () => new Promise((ok) => (done = ok)), release: (url) => released.push(url) });
    t.ask('cleaver');
    t.key('Space');
    t.fight();
    done('blob:late');
    await settle();
    expect(released).toEqual(['blob:late']);
    expect(FakeVideo.all.some((v) => v.alive || !v.paused)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
  it('整个 HUD 拆掉时也一起释放，卡片上不留监听', async () => {
    const t = setup();
    t.ask('cleaver');
    await t.roll('cleaver');
    const cards = t.cards();
    t.hud.dispose();
    expect(t.urls.size).toBe(0);
    expect(FakeVideo.all.some((v) => v.alive)).toBe(false);
    expect(cards.map((c) => c.listenerCount)).toEqual([0, 0, 0, 0]);
  });
});

describe('选职业 PV：放不了就退回立绘，不挡开战', () => {
  /** 选一张 → 确认，命令照样发得出去。 */
  const canStart = (t: ReturnType<typeof setup>) => {
    t.key('Digit1');
    t.key('Space');
    expect(t.port.sent.at(-1)).toEqual({ type: 'br-command', kind: 'select-class', classId: 'cleaver' });
  };
  it('取不到：留在立绘上，别的照放；下次打开再试一次', async () => {
    let broken = true;
    const t = setup({ load: async (id) => { if (broken && id === 'cleaver') throw new Error('HTTP 404'); return `blob:${id}`; } });
    t.ask('cleaver');
    await settle();
    expect(t.live()).toEqual([]);
    expect(t.video('cleaver')).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    t.key('Digit2');
    await t.roll('bloodpact');
    expect(t.live()).toEqual(['bloodpact']);
    canStart(t);
    t.fight();
    broken = false;
    t.ask('cleaver', 2);
    await t.roll('cleaver');
    expect(t.live()).toEqual(['cleaver']);
  });
  it('放到一半解码失败：当场退回立绘，释放掉', async () => {
    const t = setup();
    t.ask('cleaver');
    await t.roll('cleaver');
    const v = t.video('cleaver')!;
    v.error = { message: 'PIPELINE_ERROR_DECODE' };
    v.dispatch('error');
    expect(t.live()).toEqual([]);
    expect([v.alive, v.parentElement]).toEqual([false, null]);
    expect(warn.mock.calls[0]!.join(' ')).toContain('裁锋');
    canStart(t);
  });
  it('自动播放被拦、浏览器不认这种格式：一直是立绘', async () => {
    FakeVideo.blocked = true;
    const a = setup();
    a.ask('cleaver');
    await settle();
    expect(a.live()).toEqual([]);
    expect(FakeVideo.all.some((v) => !v.paused)).toBe(false);
    canStart(a);
    FakeVideo.blocked = false;
    FakeVideo.supported = false;
    const b = setup();
    b.ask('cleaver');
    await settle();
    expect(b.loads).toEqual([]); // 放不了就不白取
    canStart(b);
  });
  it('系统开了“减少动态效果”：片子不取、不放，只有立绘', async () => {
    const t = setup({ reducedMotion: () => true });
    t.ask('cleaver');
    t.key('Digit4');
    t.hover('gale');
    await settle();
    expect(t.loads).toEqual([]);
    expect(FakeVideo.all).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
    canStart(t);
  });
  it('不给片子的来源（老的用法）照样能选', () => {
    const t = setup();
    const dom = createFakeHudRoot();
    const port = new FakePort();
    installHud(dom.root, port as unknown as MessagePort, { storage: null });
    port.deliver(makeState({ timeSec: 0, classSelect: { chosen: 'mist' } }));
    expect(dom.parts['pick-cards']!.children[3]!.classList.contains('on')).toBe(true);
    t.hud.dispose();
  });
});

describe('选职业 PV：等加载画面撤掉再开场', () => {
  /** 假的加载画面：一个元素加一个只在属性变了时叫人的观察者。 */
  function fakeCurtain() {
    let hidden = 'false';
    const watchers = new Set<() => void>();
    class Observer {
      constructor(private readonly fn: () => void) {}
      observe() {
        watchers.add(this.fn);
      }
      disconnect() {
        watchers.delete(this.fn);
      }
    }
    const doc = { getElementById: (id: string) => (id === CURTAIN_ID ? { getAttribute: () => hidden } : null) };
    return {
      curtain: watchCurtain(doc, Observer as never),
      watchers,
      set(value: 'true' | 'false') {
        hidden = value;
        for (const fn of [...watchers]) fn();
      },
    };
  }

  it('还盖着：片子先取好但不播，入场先停住；撤掉的那一刻从头播', async () => {
    const c = fakeCurtain();
    const t = setup({}, { curtain: c.curtain });
    const panel = t.dom.parts.pick!;
    t.ask('mist');
    await settle();
    expect(t.loads).toEqual(['mist']);
    expect(t.playing()).toEqual([]);
    expect(panel.classList.contains('wait')).toBe(true);
    c.set('false'); // 别的变化不算
    expect(panel.classList.contains('wait')).toBe(true);
    c.set('true');
    expect(panel.classList.contains('wait')).toBe(false);
    await t.roll('mist');
    expect([t.playing(), t.live()]).toEqual([['mist'], ['mist']]);
    expect(c.watchers.size).toBe(0);
    // 以后“换职业”再打开就不用等了
    t.fight();
    t.ask('cleaver', 2);
    expect(panel.classList.contains('wait')).toBe(false);
    await settle();
    expect(t.playing()).toEqual(['cleaver']);
  });
  it('盖着的时候换了一张：撤掉以后播的是新的那张；盖着就确认、拆掉也不留尾巴', async () => {
    const c = fakeCurtain();
    const t = setup({}, { curtain: c.curtain });
    t.ask('mist');
    t.key('Digit1');
    c.set('true');
    await settle();
    expect(t.playing()).toEqual(['cleaver']);
    const d = fakeCurtain();
    const u = setup({}, { curtain: d.curtain });
    u.ask('gale');
    u.key('Space');
    expect(u.port.sent.at(-1)).toMatchObject({ kind: 'select-class', classId: 'gale' });
    u.fight();
    expect(d.watchers.size).toBe(0);
    u.ask('gale', 2);
    u.hud.dispose();
    expect(d.watchers.size).toBe(0);
  });
  it('找不到加载画面、或者没有观察者：当作已经撤了', () => {
    expect(watchCurtain(null).down).toBe(false);
    expect(watchCurtain({ getElementById: () => null }, class {} as never).down).toBe(false);
    expect(watchCurtain({ getElementById: () => ({ getAttribute: () => 'false' }) }, undefined).down).toBe(false);
  });
});

describe('选职业 PV：片子的来源', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('按界面资源的地址整段取下来，做成本地地址；服务器报错、没有这个资源都算取不到', async () => {
    const asked: string[] = [];
    let status = 200;
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(new Uint8Array([1, 2, 3]), { status });
    });
    const source = createClassPvSource((ref) => (ref === pvFile('mist') ? { ok: false, error: new Error('companion-not-declared') } : { ok: true, value: `/pack/${ref}` }));
    const url = await source.load('gale', new AbortController().signal);
    expect(asked).toEqual(['/pack/art/pv-gale.webm']);
    expect(url).toMatch(/^blob:/);
    source.release(url);
    await expect(source.load('mist', new AbortController().signal)).rejects.toThrow('companion-not-declared');
    status = 404;
    await expect(source.load('gale', new AbortController().signal)).rejects.toThrow('HTTP 404');
  });
  it('认系统的“减少动态效果”', () => {
    const source = createClassPvSource(() => ({ ok: false, error: null }));
    expect(source.reducedMotion()).toBe(false);
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') }));
    expect(source.reducedMotion()).toBe(true);
  });
});

/**
 * 局域网对战的界面（docs/lan-versus.md 第 5 节）：进房间、房间名单、准备和开战、掉线、结算、哪些命令绝不发出去。
 * 单机（网址不带 vs=1、状态包不带 net）必须和以前一样，开头那一组守着。
 */
import { describe, expect, it } from 'vitest';
import type { HudNet, HudState } from '../../shared/royale-protocol.ts';
import type { ClassId } from '../../sim/types.ts';
import { CLASS_IDS } from '../../sim/config.ts';
import { CLASS_STORAGE_KEY, KEEP_MAIN_STORAGE_KEY } from '../class-setting.ts';
import { installHud, RESTART_GUARD_MS, type HudEnv } from '../hud-view.ts';
import { CONFIRM_RETRY_MS, START_ARM_MS, START_RETRY_MS } from '../net-lobby.ts';
import { NAME_STORAGE_KEY } from '../net-setting.ts';
import { PROBE_HOLD_GLOBAL } from '../probe-sink.ts';
import { createFakeHudRoot, FakePort, FakeWindow, type FakeElement } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

type Player = HudNet['players'][number];
const player = (name: string, over: Partial<Player> = {}): Player => ({ name, classId: null, ready: false, connected: true, host: false, self: false, ...over });
const me = (over: Partial<Player> = {}) => player('阿青', { self: true, ...over });
const makeNet = (over: Partial<HudNet> = {}): HudNet => ({ phase: 'lobby', host: false, waiting: false, players: [], notice: '', pingMs: -1, ...over });

function setup(search = '?vs=1', stored: Record<string, string> = {}, env: HudEnv = {}) {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const win = new FakeWindow();
  const clock = { t: 0 };
  const storage = { data: { ...stored }, getItem: (k: string) => storage.data[k] ?? null, setItem: (k: string, v: string) => { storage.data[k] = v; } };
  const hud = installHud(dom.root, port as unknown as MessagePort, { search, keyTarget: win, now: () => clock.t, storage, ...env });
  const { parts } = dom;
  const kinds = () => port.sent.map((m) => (m as { kind: string }).kind);
  const cards = () => parts['pick-cards']!.children;
  return {
    ...dom, port, win, clock, storage, hud, kinds, cards,
    /** 除了“指针在不在界面上”以外发出去的命令。 */
    commands: () => kinds().filter((k) => k !== 'ui-pointer'),
    count: (kind: string) => kinds().filter((k) => k === kind).length,
    /** 引擎发来一包带房间的状态（默认停在选职业）。 */
    room(net: Partial<HudNet> = {}, state: Record<string, unknown> = {}) {
      const phase = net.phase ?? 'lobby';
      const lobby = phase === 'lobby' || phase === 'connecting';
      port.deliver(makeState({ timeSec: 0, ...(lobby ? { classSelect: { chosen: null } } : {}), ...state, net: makeNet(net) } as Partial<HudState> as never));
    },
    current: () => CLASS_IDS[cards().findIndex((c) => c.classList.contains('on'))],
    key(code: string, repeat = false) {
      const seen = { prevented: 0 };
      win.dispatch('keydown', { code, repeat, preventDefault: () => seen.prevented++, stopImmediatePropagation: () => {} });
      return seen.prevented > 0;
    },
    click: (name: string, event: Record<string, unknown> = {}) => parts[name]!.dispatch('click', event),
    on: (name: string, cls: string) => parts[name]!.classList.contains(cls),
    text: (name: string) => parts[name]!.textContent,
  };
}
const rows = (strip: FakeElement) => strip.children.map((row) => ({ cls: row.className, text: row.allText, name: row.children[0]!.className }));
const dead = { rank: 3, won: false, winnerName: '', kills: 1, monsterKills: 4, power: 900, realmLevel: 2, survivedSec: 200, classId: 'gale' as ClassId, styleTier: 0 as const };

describe('单机：和以前一样', () => {
  it('网址不带 vs=1：不发 net-join，没有一条新命令；选职业界面没有名单和说明，按钮还是“用某某开战”', () => {
    const { port, parts, commands, on, text } = setup('');
    expect(port.sent).toEqual([]);
    port.deliver(makeState({ timeSec: 0, classSelect: { chosen: null } }));
    expect(commands()).toEqual([]);
    expect(on('pick', 'on')).toBe(true);
    expect(['net', 'locked', 'refused', 'go'].some((c) => on('pick', c))).toBe(false);
    expect(parts['pick-room']!.hidden).toBe(true);
    expect(parts['pick-room']!.children).toHaveLength(0);
    expect(parts['pick-note']!.hidden).toBe(true);
    expect(text('pick-note')).toBe('');
    expect(text('pick-start')).toBe('用血契开战');
    parts['pick-start']!.dispatch('click');
    expect(commands()).toEqual(['select-class']);
    expect(text('pick-start')).toBe('准备开战…');
    // 确认以后再点、再按，什么都不发（没有“开战”这一步）。
    parts['pick-start']!.dispatch('click');
    expect(commands()).toEqual(['select-class']);
  });
  it('对局里：延迟和掉线横幅一次都没被碰过；结算照旧有“再来一局 (R)”和“换职业”，点了照发', () => {
    const { port, parts, commands, clock } = setup('');
    port.deliver(makeState());
    for (const name of ['net-ping', 'net-lost']) {
      expect(parts[name]!.textWrites, name).toBe(0);
      expect(parts[name]!.className, name).toBe('');
    }
    port.deliver(makeState({ self: { alive: false }, result: dead }));
    expect(parts.result!.hidden).toBe(false);
    expect(['net', 'slim'].some((c) => parts.result!.classList.contains(c))).toBe(false);
    expect(parts['result-restart']!.hidden).toBe(false);
    expect(parts['result-restart']!.textContent).toBe('再来一局 (R)');
    expect(parts['result-change']!.hidden).toBe(false);
    expect(parts['result-wait']!.hidden).toBe(true);
    parts['result-change']!.dispatch('click');
    clock.t = RESTART_GUARD_MS + 1;
    parts['result-restart']!.dispatch('click');
    expect(commands()).toEqual(['change-class', 'restart']);
  });
  it('单机的状态包不带 net：仓库不记房间走到哪一段', () => {
    expect('net' in makeState()).toBe(false);
  });
});

describe('进房间：net-join', () => {
  it('网址带 vs=1：页面一打开就发，只发一次；名字来自网址，宽高比现读，版本号从页脚找', () => {
    const footer = { textContent: 'Game a808b5226c72 | Engine 0.7.0 | Render FPS 60' };
    const { port, room, count } = setup('?vs=1&name=%20老王%20', { [NAME_STORAGE_KEY]: '存的名字' }, {
      aspect: () => 2560 / 1080,
      hostDocument: { getElementById: (id) => (id === 'forgeax-status' ? footer : null) },
    });
    expect(port.sent).toEqual([{ type: 'br-command', kind: 'net-join', name: '老王', aspect: 2.37, build: 'a808b5226c72' }]);
    room({ phase: 'connecting' });
    room({ players: [me()] });
    room({ phase: 'playing' });
    room({ phase: 'ended' });
    room({ players: [me()] });
    expect(count('net-join')).toBe(1);
  });
  it('网址没写名字：用浏览器里存的；都没有就是空串。宽高比读不到按 16:9，页脚找不到是空串', () => {
    const saved = setup('?vs=1', { [NAME_STORAGE_KEY]: '存的名字' });
    expect(saved.port.sent).toEqual([{ type: 'br-command', kind: 'net-join', name: '存的名字', aspect: 1.778, build: '' }]);
    const blank = setup('?vs=1&name=');
    expect(blank.port.sent[0]).toMatchObject({ name: '', build: '' });
    const broken = setup('?vs=1', {}, {
      aspect: () => Number.NaN,
      hostDocument: { getElementById: () => { throw new Error('不让读'); }, body: { textContent: 'Game 0123456789ab' } },
    });
    expect(broken.port.sent).toEqual([{ type: 'br-command', kind: 'net-join', name: '', aspect: 1.778, build: '' }]);
  });
  it('口令：引擎交过来就存进这个标签页；页面刷新（重新装一遍 HUD）以后 net-join 带着它；单机不存也不带', () => {
    const tab = { data: {} as Record<string, string>, getItem: (k: string) => tab.data[k] ?? null, setItem: (k: string, v: string) => { tab.data[k] = v; } };
    const token = 'a1b2c3d4'.repeat(6);
    const first = setup('?vs=1&name=老王', {}, { tabStorage: tab });
    expect(first.port.sent).toEqual([{ type: 'br-command', kind: 'net-join', name: '老王', aspect: 1.778, build: '' }]);
    first.port.deliver({ type: 'br-net-token', token });
    first.port.deliver({ type: 'br-net-token', token: '不像 口令' });
    expect(Object.values(tab.data)).toEqual([token]);
    // 口令不进 localStorage（那是所有标签页共用的，两个标签页会互相顶）。
    expect(JSON.stringify(first.storage.data)).not.toContain(token);
    const second = setup('?vs=1&name=老王', {}, { tabStorage: tab });
    expect(second.port.sent).toEqual([{ type: 'br-command', kind: 'net-join', name: '老王', aspect: 1.778, build: '', token }]);
    // 没有 sessionStorage 的环境：照常进房间，只是不带口令。
    const bare = setup('?vs=1');
    bare.port.deliver({ type: 'br-net-token', token });
    expect(bare.port.sent).toEqual([{ type: 'br-command', kind: 'net-join', name: '', aspect: 1.778, build: '' }]);
    expect(setup('', {}, { tabStorage: tab }).port.sent).toEqual([]);
  });
  it('vs 只认 1', () => {
    for (const search of ['?vs=0', '?vs=true', '?vs=', '?name=老王']) expect(setup(search).port.sent, search).toEqual([]);
  });
  it('服务器定下来的自己的名字记进浏览器，下次打开拿它进房间；别人的名字不记', () => {
    const first = setup('?vs=1');
    first.room({ players: [player('布兰德', { host: true }), me({ name: '阿青2' })] });
    expect(first.storage.data[NAME_STORAGE_KEY]).toBe('阿青2');
    const again = setup('?vs=1', first.storage.data);
    expect(again.port.sent[0]).toMatchObject({ kind: 'net-join', name: '阿青2' });
    const nobody = setup('?vs=1');
    nobody.room({ players: [player('布兰德', { host: true })] });
    expect(nobody.storage.data[NAME_STORAGE_KEY]).toBeUndefined();
  });
});

describe('还没进去：正在进房间 / 进不去', () => {
  it('引擎还没发来房间状态：选职业界面先按“正在进房间”画，卡片、按钮、键盘都不能确认', () => {
    const { port, parts, on, text, key, cards, commands, current } = setup('?vs=1');
    port.deliver(makeState({ timeSec: 0, classSelect: { chosen: null } }));
    expect(on('pick', 'on')).toBe(true);
    expect(on('pick', 'net') && on('pick', 'locked')).toBe(true);
    expect(text('pick-start')).toBe('正在进房间…');
    expect(text('pick-note')).toBe('正在进房间…');
    expect(parts['pick-note']!.hidden).toBe(false);
    cards()[0]!.dispatch('click');
    expect(current()).toBe('bloodpact');
    parts['pick-start']!.dispatch('click');
    for (const type of ['click', 'click', 'dblclick']) cards()[2]!.dispatch(type);
    expect(key('Enter')).toBe(true);
    expect(key('Space')).toBe(true);
    expect(commands()).toEqual(['net-join']);
  });
  it('阶段是 connecting：一样；引擎那一包里没带 classSelect 界面也开着', () => {
    const { port, on, text, commands, click } = setup('?vs=1');
    port.deliver(makeState({ timeSec: 0, net: makeNet({ phase: 'connecting' }) } as never));
    expect(on('pick', 'on') && on('pick', 'locked')).toBe(true);
    expect(text('pick-start')).toBe('正在进房间…');
    click('pick-start');
    expect(commands()).toEqual(['net-join']);
  });
  it('一直连不上时引擎给了一句原因（“请用地址打开”）：按钮下面那行显示它，不能一直只是“正在进房间…”；照样什么都不能点', () => {
    const { port, on, text, commands, click } = setup('?vs=1');
    port.deliver(makeState({ timeSec: 0, net: makeNet({ phase: 'connecting', notice: '一直连不上对战：请用地址打开网页' }) } as never));
    expect(on('pick', 'on') && on('pick', 'locked')).toBe(true);
    expect(text('pick-start')).toBe('正在进房间…');
    expect(text('pick-note')).toBe('一直连不上对战：请用地址打开网页');
    click('pick-start');
    expect(commands()).toEqual(['net-join']);
  });
  it('进不去：整屏只剩服务器给的那句原因，点什么、按什么都不发命令；没给原因写“进不了房间”', () => {
    const { parts, room, on, text, key, cards, commands, click } = setup('?vs=1');
    room({ phase: 'refused', notice: '房间满了（8 / 8）', players: [player('布兰德')] });
    expect(on('pick', 'on') && on('pick', 'refused') && on('pick', 'locked')).toBe(true);
    expect(text('pick-note')).toBe('房间满了（8 / 8）');
    expect(text('pick-start')).toBe('');
    expect(parts['pick-room']!.children).toHaveLength(0);
    click('pick-start');
    for (const type of ['click', 'click', 'dblclick']) cards()[1]!.dispatch(type);
    key('Enter');
    key('Digit3');
    expect(commands()).toEqual(['net-join']);
    expect(parts.result!.hidden).toBe(true);
    room({ phase: 'refused' });
    expect(text('pick-note')).toBe('进不了房间');
  });
  it('原因和名字只当字显示：带尖括号的原样写出来，不会变成标签', () => {
    const { parts, room, text } = setup('?vs=1');
    room({ phase: 'refused', notice: '<b>版本不一样</b><script>alert(1)</script>' });
    expect(text('pick-note')).toBe('<b>版本不一样</b><script>alert(1)</script>');
    expect(parts['pick-note']!.children).toHaveLength(0);
    room({ players: [player('<b>x</b>', { host: true }), me({ name: '<script>' })] });
    const strip = parts['pick-room']!;
    expect(strip.children.map((row) => row.children[0]!.textContent)).toEqual(['<b>x</b>', '<script>']);
    // 每一条下面只有我们自己建的那几个小格子，没有多出来的节点。
    expect(strip.children.map((row) => row.children.map((c) => c.tagName))).toEqual([['SPAN', 'SPAN', 'SPAN'], ['SPAN', 'SPAN', 'SPAN']]);
    room({ phase: 'lost', notice: '<i>超时</i>' }, { classSelect: undefined });
    expect(text('net-lost')).toBe('和服务器断开了，正在重连…（<i>超时</i>）');
    expect(parts['net-lost']!.children).toHaveLength(0);
  });
});

describe('房间：名单和准备', () => {
  const four = [
    player('布兰德', { host: true, classId: 'cleaver', ready: true }),
    me(),
    player('名字特别特别长的一个人', { classId: 'mist', ready: true, connected: false }),
    player(''),
  ];
  it('名单：名字（和名牌一样最多 8 个字）、职业图标、（你）、房主、准备了没有；掉线的变淡', () => {
    const { parts, room, on } = setup('?vs=1');
    room({ players: four });
    expect(on('pick', 'net')).toBe(true);
    expect(parts['pick-room']!.hidden).toBe(false);
    expect(rows(parts['pick-room']!)).toEqual([
      { cls: 'room-player ready', text: '布兰德|房主|已准备', name: 'room-name feed-name c-cleaver' },
      { cls: 'room-player self', text: '阿青|（你）|还在选', name: 'room-name feed-name' },
      { cls: 'room-player ready off', text: '名字特别特别长…|掉线了', name: 'room-name feed-name c-mist' },
      { cls: 'room-player', text: '玩家|还在选', name: 'room-name feed-name' },
    ]);
  });
  it('名单没变不重建；有人准备了、走了才重画', () => {
    const { parts, room } = setup('?vs=1');
    room({ players: four });
    const first = parts['pick-room']!.children[0];
    room({ players: four.map((p) => ({ ...p })) });
    expect(parts['pick-room']!.children[0]).toBe(first);
    room({ players: [four[0]!, me({ classId: 'gale', ready: true })] });
    expect(rows(parts['pick-room']!).map((r) => r.text)).toEqual(['布兰德|房主|已准备', '阿青|（你）|已准备']);
  });
  it('选和确认跟单机一样，只确认一次；确认 = 准备好了，发的还是 select-class；界面不收，等房主', () => {
    const { parts, room, on, text, key, cards, commands, current, click, storage } = setup('?vs=1');
    room({ players: [player('布兰德', { host: true, ready: true, classId: 'cleaver' }), me(), player('赛琳')] });
    expect(on('pick', 'locked')).toBe(false);
    expect(text('pick-start')).toBe('选定血契');
    expect(text('pick-note')).toBe('选定职业就算准备好了，房主点开战就开打');
    key('Digit3');
    expect(current()).toBe('gale');
    expect(text('pick-start')).toBe('选定逐风');
    click('pick-start');
    expect(afterJoin(commands())).toEqual(['select-class']);
    expect(storage.data[CLASS_STORAGE_KEY]).toBe('gale');
    expect(on('pick', 'on') && on('pick', 'sent')).toBe(true);
    expect(on('pick', 'go')).toBe(false);
    expect(text('pick-start')).toBe('等房主开战（已准备 1 / 3）');
    // 确认以后不能再换、不能再确认。
    cards()[0]!.dispatch('click');
    key('Digit1');
    for (const type of ['click', 'click', 'dblclick']) cards()[0]!.dispatch(type);
    expect(current()).toBe('gale');
    // 服务器的名单跟上来：人数跟着变。
    room({ players: [player('布兰德', { host: true, ready: true, classId: 'cleaver' }), me({ ready: true, classId: 'gale' }), player('赛琳', { ready: true, classId: 'mist' })] });
    expect(text('pick-start')).toBe('等房主开战（已准备 3 / 3）');
    expect(parts['pick-note']!.textContent).toBe('开战时还没选的人随机分一个职业，空位由电脑补上');
    expect(afterJoin(commands())).toEqual(['select-class']);
  });
  it('不是房主：按钮、空格、回车都开不了战，过多久都一样', () => {
    const { room, key, click, clock, count, text } = setup('?vs=1');
    const players = [player('布兰德', { host: true, ready: true }), me({ ready: true, classId: 'gale' })];
    room({ players });
    expect(text('pick-start')).toBe('等房主开战（已准备 2 / 2）');
    clock.t = 60_000;
    room({ players });
    click('pick-start');
    click('pick-start', { detail: 1 });
    expect(key('Enter')).toBe(true);
    expect(key('Space')).toBe(true);
    expect(key('NumpadEnter')).toBe(true);
    expect(count('net-start')).toBe(0);
    expect(count('select-class')).toBe(0);
  });
  it('房主：自己确认以后按钮才变成“开战（已准备 n / m）”；点一下发一次 net-start，连点不重复', () => {
    const { room, on, text, click, clock, count, commands } = setup('?vs=1');
    const lobby = (ready: boolean) => room({ host: true, players: [me({ host: true, ready, classId: ready ? 'bloodpact' : null }), player('赛琳', { ready: true, classId: 'mist' })] });
    lobby(false);
    expect(text('pick-note')).toBe('你是房主：先选定自己的职业，再点开战');
    expect(text('pick-start')).toBe('选定血契');
    expect(on('pick', 'go')).toBe(false);
    click('pick-start');
    expect(afterJoin(commands())).toEqual(['select-class']);
    // 服务器还没把自己记成“已准备”：先等着（见下面“正在准备…”那一条）。
    expect(on('pick', 'go')).toBe(false);
    lobby(true);
    expect(text('pick-start')).toBe('开战（已准备 2 / 2）');
    expect(on('pick', 'go')).toBe(true);
    clock.t = START_ARM_MS;
    click('pick-start');
    click('pick-start');
    click('pick-start', { detail: 2 });
    expect(count('net-start')).toBe(1);
    expect(text('pick-start')).toBe('正在开战…');
    expect(on('pick', 'go')).toBe(false);
    clock.t += START_RETRY_MS - 1;
    lobby(true);
    click('pick-start');
    expect(count('net-start')).toBe(1);
  });
  it('房主点了开战，2 秒以后房间还停在选职业（服务器没答应）：按钮放开，可以再点', () => {
    const { room, on, text, click, clock, count } = setup('?vs=1');
    const lobby = () => room({ host: true, players: [me({ host: true, ready: true, classId: 'bloodpact' })] });
    lobby();
    clock.t = 1000;
    click('pick-start');
    expect(count('net-start')).toBe(1);
    clock.t = 1000 + START_RETRY_MS;
    lobby();
    expect(text('pick-start')).toBe('开战（已准备 1 / 1）');
    expect(on('pick', 'go')).toBe(true);
    click('pick-start');
    expect(count('net-start')).toBe(2);
  });
  it('房主连着点：浏览器把后面几下数成连点（detail 2、3…）也照样算开战；只有确认后 400 毫秒以内的那一下不算', () => {
    const { room, click, clock, count, text } = setup('?vs=1');
    const lobby = (ready: boolean) => room({ host: true, players: [me({ host: true, ready, classId: ready ? 'bloodpact' : null })] });
    lobby(false);
    click('pick-start', { detail: 1 });
    lobby(true);
    expect(text('pick-start')).toBe('开战（已准备 1 / 1）');
    clock.t = START_ARM_MS - 1;
    click('pick-start', { detail: 2 });
    expect(count('net-start')).toBe(0);
    // 每隔 0.45 秒点一下，浏览器一直往上数：第一下够了 400 毫秒就发出去，后面的在 2 秒里不重复发。
    clock.t = 450;
    click('pick-start', { detail: 3 });
    expect(count('net-start')).toBe(1);
    expect(text('pick-start')).toBe('正在开战…');
    for (const [t, detail] of [[900, 4], [1350, 5], [1800, 6]] as const) {
      clock.t = t;
      click('pick-start', { detail });
    }
    expect(count('net-start')).toBe(1);
    // 服务器没答应，2 秒后放开：他还在连点（detail 越数越大），这一下也要算。
    clock.t = 450 + START_RETRY_MS;
    lobby(true);
    click('pick-start', { detail: 7 });
    expect(count('net-start')).toBe(2);
    expect(count('select-class')).toBe(1);
  });
  it('还没确认时，连点里的第二下不算确认（上一下点在别的界面上，比如结算的“再来一局”）：对战里也一样', () => {
    const { room, click, count, text } = setup('?vs=1');
    room({ host: true, players: [me({ host: true })] });
    click('pick-start', { detail: 2 });
    expect(count('select-class')).toBe(0);
    expect(text('pick-start')).toBe('选定血契');
    click('pick-start', { detail: 1 });
    expect(count('select-class')).toBe(1);
  });
  it('房主确认了、服务器的名单里自己还没变成“已准备”：按钮写“正在准备…”、是灰的，点了、按了都不开战；名单跟上来才能开', () => {
    const { room, on, text, click, key, clock, count } = setup('?vs=1');
    const lobby = (ready: boolean) => room({ host: true, players: [me({ host: true, ready, classId: ready ? 'bloodpact' : null }), player('赛琳')] });
    lobby(false);
    click('pick-start');
    expect(text('pick-start')).toBe('正在准备…');
    expect(on('pick', 'go')).toBe(false);
    clock.t = 500;
    lobby(false);
    expect(text('pick-start')).toBe('正在准备…');
    expect(on('pick', 'go')).toBe(false);
    click('pick-start');
    key('Enter');
    expect(count('net-start')).toBe(0);
    expect(count('select-class')).toBe(1);
    lobby(true);
    expect(text('pick-start')).toBe('开战（已准备 1 / 2）');
    expect(on('pick', 'go')).toBe(true);
    click('pick-start');
    expect(count('net-start')).toBe(1);
  });
  it('名单里还没有自己那一行（刚进来，名单没到）：房主确认以后照旧可以开战', () => {
    const { room, on, text, click, clock, count } = setup('?vs=1');
    room({ host: true });
    click('pick-start');
    expect(text('pick-start')).toBe('开战（已准备 0 / 0）');
    expect(on('pick', 'go')).toBe(true);
    clock.t = START_ARM_MS;
    click('pick-start');
    expect(count('net-start')).toBe(1);
  });
  it('房主用键盘：确认那一下顺手多按的空格 / 回车不算开战，按住不放的连发也不算；松开再按才开', () => {
    const { room, key, clock, count } = setup('?vs=1');
    room({ host: true, players: [me({ host: true }), player('赛琳')] });
    key('Space');
    key('Space', true);
    key('Enter');
    expect(count('select-class')).toBe(1);
    expect(count('net-start')).toBe(0);
    // 服务器收下了：名单里自己已经准备好。
    room({ host: true, players: [me({ host: true, ready: true, classId: 'bloodpact' }), player('赛琳')] });
    clock.t = START_ARM_MS;
    key('Enter', true);
    expect(count('net-start')).toBe(0);
    key('Enter');
    key('Enter');
    expect(count('net-start')).toBe(1);
  });
  it('刷新页面 / 重连回来时服务器说自己已经准备好了：直接停在等开战，卡片换到当时选的，不再发 select-class', () => {
    const { room, on, text, current, click, commands, clock } = setup('?vs=1');
    room({ host: true, players: [me({ host: true, ready: true, classId: 'mist' }), player('赛琳')] });
    expect(current()).toBe('mist');
    expect(on('pick', 'sent') && on('pick', 'go')).toBe(true);
    expect(text('pick-start')).toBe('开战（已准备 1 / 2）');
    clock.t = START_ARM_MS;
    click('pick-start');
    expect(commands()).toEqual(['net-join', 'net-start']);
  });
  it('确认了 2 秒，名单里自己还是没准备（没送到）：放开让他再确认一次', () => {
    const { room, on, text, click, clock, count } = setup('?vs=1');
    const lobby = () => room({ players: [player('布兰德', { host: true }), me()] });
    lobby();
    click('pick-start');
    clock.t = CONFIRM_RETRY_MS - 1;
    lobby();
    expect(on('pick', 'sent')).toBe(true);
    clock.t = CONFIRM_RETRY_MS;
    lobby();
    expect(on('pick', 'sent')).toBe(false);
    expect(text('pick-start')).toBe('选定血契');
    click('pick-start');
    expect(count('select-class')).toBe(2);
  });
  it('这一局已经开打了才进来：卡片点不了，一行“这一局已经开打了，等下一局”', () => {
    const { room, on, text, key, cards, click, commands, current } = setup('?vs=1');
    room({ waiting: true, players: [player('布兰德', { host: true, ready: true, classId: 'cleaver' }), me()] });
    expect(on('pick', 'on') && on('pick', 'locked')).toBe(true);
    expect(text('pick-note')).toBe('这一局已经开打了，等下一局');
    expect(text('pick-start')).toBe('等下一局');
    cards()[3]!.dispatch('click');
    key('Digit4');
    expect(current()).toBe('bloodpact');
    click('pick-start');
    key('Enter');
    for (const type of ['click', 'click', 'dblclick']) cards()[3]!.dispatch(type);
    expect(commands()).toEqual(['net-join']);
    // 下一局轮到他了：能选了。
    room({ players: [player('布兰德', { host: true }), me()] });
    expect(on('pick', 'locked')).toBe(false);
    click('pick-start');
    expect(commands()).toEqual(['net-join', 'select-class']);
  });
  it('开打：引擎不带 classSelect 了，界面收起，键盘还给游戏', () => {
    const { room, on, win, parts } = setup('?vs=1');
    room({ players: [me({ ready: true, classId: 'gale' })] });
    expect(win.listeners.get('keydown')!.size).toBe(1);
    room({ phase: 'playing', pingMs: 23 });
    expect(on('pick', 'on')).toBe(false);
    expect(parts.pick!.hidden).toBe(true);
    expect(win.listeners.get('keydown')!.size).toBe(0);
  });

  /** 这几条里 commands() 带着开头那条 net-join，去掉它再比。 */
  function afterJoin(list: string[]): string[] {
    return list.filter((k) => k !== 'net-join');
  }
});

describe('对局里：延迟和掉线', () => {
  it('延迟：顶上一行“延迟 23 ms”；还不知道（-1）不显示', () => {
    const { room, parts, text } = setup('?vs=1');
    room({ phase: 'playing', pingMs: 23.4 });
    expect(text('net-ping')).toBe('延迟 23 ms');
    expect(parts['net-ping']!.classList.contains('on')).toBe(true);
    expect(parts['net-ping']!.hidden).toBe(false);
    room({ phase: 'playing', pingMs: -1 });
    expect(parts['net-ping']!.classList.contains('on')).toBe(false);
    expect(parts['net-ping']!.hidden).toBe(true);
  });
  it('掉线：压一条“和服务器断开了，正在重连…”；连回来就收起', () => {
    const { room, parts, text } = setup('?vs=1');
    room({ phase: 'playing' });
    expect(parts['net-lost']!.classList.contains('on')).toBe(false);
    room({ phase: 'lost' });
    expect(text('net-lost')).toBe('和服务器断开了，正在重连…');
    expect(parts['net-lost']!.classList.contains('on')).toBe(true);
    expect(parts['net-lost']!.hidden).toBe(false);
    room({ phase: 'playing' });
    expect(parts['net-lost']!.classList.contains('on')).toBe(false);
    expect(parts['net-lost']!.hidden).toBe(true);
  });
  it('在房间里掉线：界面还开着的话什么都不能点；连回来接着选，之前确认过的还算数', () => {
    const { room, on, text, click, key, commands } = setup('?vs=1');
    const players = [player('布兰德', { host: true }), me()];
    room({ players });
    room({ phase: 'lost', players }, { classSelect: { chosen: null } });
    expect(on('pick', 'locked')).toBe(true);
    expect(text('pick-start')).toBe('正在重连…');
    expect(text('pick-note')).toBe('和服务器断开了，正在重连…');
    click('pick-start');
    key('Enter');
    expect(commands()).toEqual(['net-join']);
    room({ players });
    expect(on('pick', 'locked')).toBe(false);
    click('pick-start');
    expect(commands()).toEqual(['net-join', 'select-class']);
  });
  it('选职业时掉线，引擎那一包里没带 classSelect：界面照样开着、锁住，点过还没确认的那张卡片不丢；连回来接着选', () => {
    const { room, on, text, cards, current, click, key, commands } = setup('?vs=1');
    const players = [player('布兰德', { host: true }), me()];
    room({ players }, { classSelect: undefined });
    cards()[3]!.dispatch('click');
    expect(current()).toBe('mist');
    room({ phase: 'lost', players }, { classSelect: undefined });
    expect(on('pick', 'on') && on('pick', 'locked')).toBe(true);
    expect(text('pick-start')).toBe('正在重连…');
    expect(on('net-lost', 'on')).toBe(true);
    click('pick-start');
    key('Enter');
    expect(commands()).toEqual(['net-join']);
    room({ players }, { classSelect: undefined });
    expect(on('pick', 'on')).toBe(true);
    expect(on('pick', 'locked')).toBe(false);
    expect(current()).toBe('mist');
    expect(text('pick-start')).toBe('选定雾影');
  });
  it('第二局选职业时掉线：上一局的结算不会重新盖上来（引擎那一包里还带着上一局的结算数据也一样）', () => {
    const { room, parts, on, click, clock } = setup('?vs=1');
    const last = { phase: 'finished', self: { alive: false }, result: dead, classSelect: undefined };
    room({ players: [me()] });
    click('pick-start');
    room({ phase: 'playing' }, { timeSec: 5 });
    room({ phase: 'ended' }, { timeSec: 600, ...last });
    expect(parts.result!.hidden).toBe(false);
    clock.t = 5000;
    room({ players: [me()] }, last);
    expect(parts.result!.hidden).toBe(true);
    expect(on('pick', 'on')).toBe(true);
    room({ phase: 'lost', players: [me()] }, last);
    expect(parts.result!.hidden).toBe(true);
    expect(on('pick', 'on') && on('pick', 'locked')).toBe(true);
    room({ phase: 'connecting' }, last);
    expect(parts.result!.hidden).toBe(true);
    expect(on('pick', 'on') && on('pick', 'locked')).toBe(true);
  });
  it('对局里重连，引擎报的是 connecting 而不是 lost：不当成回到开打前——选职业界面不盖上来，照样压“断开了”的横幅，战报和每局一次的命令都不重来', () => {
    const { room, port, parts, on, text, count } = setup('?vs=1&move=2');
    room({ players: [me()] });
    room({ phase: 'playing' }, { timeSec: 100 });
    port.deliver({ type: 'br-event', matchId: 1, kind: 'kill', killer: 'a', victim: 'b', byCircle: false, byMonster: false, selfInvolved: false, aliveLeft: 3 });
    expect(parts.feed!.children).toHaveLength(1);
    room({ phase: 'lost' }, { timeSec: 100 });
    // （room() 默认给 connecting 配上 classSelect；对局里引擎不带它，这里写明不带。）
    room({ phase: 'connecting' }, { timeSec: 100, classSelect: undefined });
    expect(on('pick', 'on')).toBe(false);
    expect(on('net-lost', 'on')).toBe(true);
    expect(text('net-lost')).toBe('和服务器断开了，正在重连…');
    expect(parts.feed!.children).toHaveLength(1);
    // 倒下以后看别人打的时候重连：窄带还在。
    room({ phase: 'connecting' }, { timeSec: 100, classSelect: undefined, self: { alive: false }, result: dead });
    expect(parts.result!.hidden).toBe(false);
    expect(on('result', 'slim')).toBe(true);
    room({ phase: 'playing' }, { timeSec: 101 });
    expect(on('net-lost', 'on')).toBe(false);
    expect(on('pick', 'on')).toBe(false);
    expect(parts.feed!.children).toHaveLength(1);
    expect(count('move-feel')).toBe(1);
  });
  it('对局里有一包状态没带 net：沿用上一包的房间状态，不会闪出“正在进房间…”，也不重发每局一次的命令', () => {
    const { room, port, on, text, count } = setup('?vs=1&move=2');
    room({ players: [me()] });
    room({ phase: 'playing', pingMs: 23 }, { timeSec: 100 });
    port.deliver(makeState({ timeSec: 100.1 }));
    expect(on('pick', 'on')).toBe(false);
    expect(text('net-ping')).toBe('延迟 23 ms');
    // 时间归零的一包空状态也一样（对战里不看时间倒退）。
    port.deliver(makeState({ timeSec: 0 }));
    expect(on('pick', 'on')).toBe(false);
    room({ phase: 'playing', pingMs: 23 }, { timeSec: 101 });
    expect(count('move-feel')).toBe(1);
    // 倒下以后那一包没带 net：照样是窄带，不会变回单机的整张结算和“再来一局 (R)”。
    port.deliver(makeState({ timeSec: 102, self: { alive: false }, result: dead }));
    expect(on('result', 'slim') && on('result', 'net')).toBe(true);
  });
});

describe('对战的结算', () => {
  it('这一局没有座位的人（中途进来等下一局的）：打完以后没有结算数据，也给一张只有一句话的简版——房主有“再来一局”，别人是“等房主开下一局”', () => {
    const hosted = setup('?vs=1');
    hosted.room({ waiting: true, host: true, players: [me({ host: true })] });
    hosted.room({ phase: 'ended', host: true, players: [me({ host: true })] }, { phase: 'finished', result: null });
    expect(hosted.on('pick', 'on')).toBe(false);
    expect(hosted.parts.result!.hidden).toBe(false);
    expect(hosted.on('result', 'net') && hosted.on('result', 'bare')).toBe(true);
    expect(hosted.on('result', 'slim') || hosted.on('result', 'won')).toBe(false);
    expect(hosted.text('result-title')).toBe('这一局打完了');
    expect(hosted.text('result-sub')).toBe('这一局你没有上场');
    expect(hosted.parts['result-restart']!.hidden).toBe(false);
    expect(hosted.text('result-restart')).toBe('再来一局');
    expect(hosted.parts['result-change']!.hidden).toBe(true);
    hosted.clock.t = 5000;
    hosted.click('result-restart');
    hosted.click('result-change');
    expect(hosted.commands()).toEqual(['net-join', 'net-again']);
    // 回到选职业：简版收起，下一张有数据的结算不带着“简版”的样子。
    hosted.room({ host: true, players: [me({ host: true })] });
    expect(hosted.parts.result!.hidden).toBe(true);
    hosted.room({ phase: 'playing', host: true }, { timeSec: 1 });
    hosted.room({ phase: 'ended', host: true }, { timeSec: 300, phase: 'finished', self: { alive: false }, result: dead });
    expect(hosted.on('result', 'bare')).toBe(false);
    expect(hosted.text('result-title')).toBe('第 3 名');

    const guest = setup('?vs=1');
    guest.room({ waiting: true, players: [player('布兰德', { host: true }), me()] });
    guest.room({ phase: 'ended' }, { phase: 'finished', result: null });
    expect(guest.parts.result!.hidden).toBe(false);
    expect(guest.on('result', 'bare')).toBe(true);
    expect(guest.parts['result-restart']!.hidden).toBe(true);
    expect(guest.text('result-wait')).toBe('等房主开下一局');
    guest.click('result-restart');
    expect(guest.commands()).toEqual(['net-join']);
  });
  it('对局还在打、自己没有结算数据（没座位的人在看，或者自己还活着）：什么结算都不显示', () => {
    const { room, parts } = setup('?vs=1');
    room({ phase: 'playing', host: true }, { result: null });
    expect(parts.result!.hidden).toBe(true);
    room({ phase: 'lost', host: true }, { result: null });
    expect(parts.result!.hidden).toBe(true);
  });
  it('自己倒下了、比赛还在打：收成一条窄带（名次 + 被谁击败），没有按钮，点到了也不发命令', () => {
    const { room, parts, on, click, commands, text } = setup('?vs=1');
    room({ phase: 'playing' }, { self: { alive: false, rank: 3, killedBy: '布兰德' }, result: dead });
    expect(parts.result!.hidden).toBe(false);
    expect(on('result', 'slim') && on('result', 'net')).toBe(true);
    expect(text('result-title')).toBe('第 3 名');
    expect(text('result-sub')).toBe('你被 布兰德 击败 · 比赛还在继续');
    expect(parts['result-restart']!.hidden).toBe(true);
    expect(parts['result-change']!.hidden).toBe(true);
    expect(parts['result-change']!.classList.contains('on')).toBe(false);
    expect(parts['result-wait']!.hidden).toBe(true);
    click('result-restart');
    click('result-change');
    expect(commands()).toEqual(['net-join']);
  });
  it('窄带上没有能点的东西：指针原来压在按钮上的话，补一条“离开了”', () => {
    const { room, parts, port } = setup('?vs=1');
    room({ phase: 'ended', host: true }, { phase: 'finished', self: { alive: false }, result: dead });
    parts['result-restart']!.dispatch('pointerenter');
    expect(port.sent.at(-1)).toEqual({ type: 'br-command', kind: 'ui-pointer', over: 1 });
    room({ phase: 'ended', host: false }, { phase: 'finished', self: { alive: false }, result: dead });
    expect(port.sent.at(-1)).toEqual({ type: 'br-command', kind: 'ui-pointer', over: 0 });
  });
  it('打完了，房主：整张结算，只有一个“再来一局”，点了发 net-again；连点只发一次', () => {
    const { room, parts, on, click, commands, text, clock } = setup('?vs=1');
    room({ phase: 'ended', host: true }, { phase: 'finished', self: { alive: false }, result: dead });
    expect(on('result', 'slim')).toBe(false);
    expect(on('result', 'net')).toBe(true);
    expect(parts['result-restart']!.hidden).toBe(false);
    expect(text('result-restart')).toBe('再来一局');
    expect(parts['result-change']!.hidden).toBe(true);
    expect(parts['result-wait']!.hidden).toBe(true);
    clock.t = 5000;
    click('result-restart');
    click('result-restart');
    click('result-change');
    expect(commands()).toEqual(['net-join', 'net-again']);
    expect(parts['result-restart']!.blurred).toBeGreaterThanOrEqual(1);
  });
  it('打完了，不是房主：没有按钮，一行“等房主开下一局”，点什么都不发', () => {
    const { room, parts, on, click, commands, text } = setup('?vs=1');
    room({ phase: 'ended' }, { phase: 'finished', result: { ...dead, rank: 1, won: true, winnerName: '阿青' } });
    expect(on('result', 'slim')).toBe(false);
    expect(on('result', 'won')).toBe(true);
    expect(parts['result-restart']!.hidden).toBe(true);
    expect(parts['result-change']!.hidden).toBe(true);
    expect(text('result-wait')).toBe('等房主开下一局');
    expect(parts['result-wait']!.hidden).toBe(false);
    expect(parts['result-wait']!.classList.contains('on')).toBe(true);
    click('result-restart');
    click('result-change');
    expect(commands()).toEqual(['net-join']);
  });
  it('比赛算完了、房间还没走到“等房主”：房主先看到整张结算，按钮等房间到了那一步才出来', () => {
    const { room, parts, on, click, commands } = setup('?vs=1');
    room({ phase: 'playing', host: true }, { phase: 'finished', self: { alive: false }, result: dead });
    expect(on('result', 'slim')).toBe(false);
    expect(parts['result-restart']!.hidden).toBe(true);
    expect(parts['result-wait']!.hidden).toBe(true);
    click('result-restart');
    expect(commands()).toEqual(['net-join']);
    room({ phase: 'ended', host: true }, { phase: 'finished', self: { alive: false }, result: dead });
    expect(parts['result-restart']!.hidden).toBe(false);
  });
  it('重开和换职业在对战里从不发出去：倒下、打完、按 R、点按钮都一样', () => {
    const { room, click, win, kinds, clock } = setup('?vs=1');
    for (const phase of ['playing', 'lost', 'ended'] as const) {
      for (const host of [true, false]) {
        clock.t += 10_000;
        room({ phase, host }, { phase: phase === 'ended' ? 'finished' : 'running', self: { alive: false }, result: dead });
        click('result-restart');
        click('result-change');
        win.dispatch('keydown', { code: 'KeyR', repeat: false, preventDefault() {}, stopImmediatePropagation() {} });
      }
    }
    expect(kinds().filter((k) => k === 'restart' || k === 'change-class')).toEqual([]);
    // HUD 在对局里不听键盘（R 只归引擎那边读）。
    expect(win.listeners.get('keydown')?.size ?? 0).toBe(0);
  });
  it('房主点了“再来一局”：回到选职业，结算收起，可以重新选、重新确认', () => {
    const { room, parts, on, click, text, count, clock } = setup('?vs=1');
    const lobby = () => room({ host: true, players: [me({ host: true })] });
    lobby();
    click('pick-start');
    room({ phase: 'playing', host: true }, { timeSec: 5 });
    room({ phase: 'ended', host: true }, { timeSec: 600, phase: 'finished', self: { alive: false }, result: dead });
    expect(parts.result!.hidden).toBe(false);
    clock.t = 5000;
    lobby();
    expect(parts.result!.hidden).toBe(true);
    expect(on('pick', 'on')).toBe(true);
    expect(on('pick', 'sent')).toBe(false);
    expect(text('pick-start')).toBe('选定血契');
    click('pick-start');
    expect(count('select-class')).toBe(2);
  });
});

describe('对战里的网址参数', () => {
  it('会动规则和节奏的调试参数一条都不发：代打、加速、展台、看风景、定种子、量数', () => {
    const search = '?vs=1&auto=1&speed=8&showcase=5&spot=1&tour=3&probe=1&dist=30&seed=7&light=a';
    const { room, port, commands, on } = setup(search);
    room({ players: [me()] });
    // 没人替玩家选职业：界面开着等他自己选。
    expect(on('pick', 'on')).toBe(true);
    room({ phase: 'playing' });
    room({ phase: 'ended' }, { phase: 'finished', result: dead });
    expect(commands()).toEqual(['net-join']);
    expect(port.sent.filter((m) => (m as { type: string }).type === 'br-debug')).toEqual([]);
    expect((globalThis as Record<string, unknown>)[PROBE_HOLD_GLOBAL]).toBeUndefined();
    // 同样的参数在单机里是会发的（对照；量数那两个会往页面上挂东西，这里不带）。
    const single = setup(search.replace('vs=1&', '').replace('&probe=1&dist=30', ''));
    single.port.deliver(makeState({ timeSec: 0, classSelect: { chosen: null } }));
    single.port.deliver(makeState({ matchId: 2 }));
    expect(single.commands()).toEqual(expect.arrayContaining(['select-class', 'autopilot', 'timescale', 'showcase', 'terrain-tour', 'light-lab']));
  });
  it('只改自己画面的照旧：手感档位和地表细节，开打以后各发一次', () => {
    const { room, port } = setup('?vs=1&move=1&ground=0.5');
    room({ players: [me()] });
    expect(port.sent.filter((m) => (m as { kind: string }).kind !== 'ui-pointer')).toHaveLength(1);
    room({ phase: 'playing' });
    room({ phase: 'playing' });
    expect(port.sent).toEqual(expect.arrayContaining([
      { type: 'br-command', kind: 'move-feel', value: 1 },
      { type: 'br-debug', kind: 'ground-detail', strength: 0.5 },
    ]));
    expect(port.sent.filter((m) => (m as { kind: string }).kind === 'move-feel')).toHaveLength(1);
  });
  it('class= 只让卡片先停在那个职业上，不替玩家确认；class=auto 不管用', () => {
    const picked = setup('?vs=1&class=mist', { [CLASS_STORAGE_KEY]: 'gale' });
    picked.room({ players: [me()] });
    expect(picked.on('pick', 'on')).toBe(true);
    expect(picked.current()).toBe('mist');
    expect(picked.commands()).toEqual(['net-join']);
    picked.click('pick-start');
    expect(picked.port.sent.at(-1)).toEqual({ type: 'br-command', kind: 'select-class', classId: 'mist' });
    const auto = setup('?vs=1&class=auto', { [CLASS_STORAGE_KEY]: 'gale' });
    auto.room({ players: [me()] });
    expect(auto.on('pick', 'on')).toBe(true);
    expect(auto.current()).toBe('gale');
    expect(auto.commands()).toEqual(['net-join']);
  });
});

describe('对战里“每局只发一次”的那几条', () => {
  it('选职业、掉线时不发；开打以后发一次；下一局再发一次（局号变没变都一样）', () => {
    const { room, count, click, clock } = setup('?vs=1&move=2');
    const lobby = () => room({ host: true, players: [me({ host: true })] }, { self: { autoKeepMain: true } });
    const play = (timeSec: number, phase: HudNet['phase'] = 'playing') => room({ phase, host: true }, { timeSec, self: { autoKeepMain: true } });
    lobby();
    lobby();
    click('pick-start');
    expect(count('move-feel')).toBe(0);
    play(0.1);
    play(30);
    expect(count('move-feel')).toBe(1);
    // 掉线时引擎发来一包时间归零的空状态，又连回来：不是新的一局，不重发。
    play(0, 'lost');
    play(31);
    play(600, 'ended');
    expect(count('move-feel')).toBe(1);
    // 房主再来一局：选职业 → 开打。
    clock.t = 10_000;
    lobby();
    expect(count('move-feel')).toBe(1);
    click('pick-start');
    play(0.1);
    play(1);
    expect(count('move-feel')).toBe(2);
    expect(count('select-class')).toBe(2);
  });
  it('存着的自动分解门槛也是每局开打以后各重发一次', () => {
    const { room, count } = setup('?vs=1', { 'tiangong-royale.autoDismantleBelow': '3' });
    room({ players: [me()] });
    expect(count('auto-dismantle')).toBe(0);
    room({ phase: 'playing' }, { timeSec: 1 });
    room({ phase: 'playing' }, { timeSec: 2 });
    room({ phase: 'ended' }, { timeSec: 300 });
    expect(count('auto-dismantle')).toBe(1);
    room({ players: [me()] });
    room({ phase: 'playing' }, { timeSec: 1 });
    expect(count('auto-dismantle')).toBe(2);
  });
  it('“本职业词条不自动分解”也一样：选职业时那一包里带着上一局的设置也不发，每局开打以后各发一次', () => {
    const { room, count } = setup('?vs=1', { [KEEP_MAIN_STORAGE_KEY]: '1' });
    const lobby = () => room({ players: [me()] }, { self: { autoKeepMain: true } });
    const play = (timeSec: number, phase: HudNet['phase'] = 'playing') => room({ phase }, { timeSec, self: { autoKeepMain: true } });
    lobby();
    expect(count('auto-keep-main')).toBe(0);
    play(1);
    play(2);
    play(2, 'lost');
    play(3);
    play(300, 'ended');
    expect(count('auto-keep-main')).toBe(1);
    lobby();
    lobby();
    expect(count('auto-keep-main')).toBe(1);
    play(1);
    play(2);
    expect(count('auto-keep-main')).toBe(2);
  });
  it('选职业时比赛时间来回跳（引擎那边换了占位的对局）：已经确认的职业不会被冲掉，不用再确认', () => {
    const { room, on, click, count, text } = setup('?vs=1');
    const lobby = (timeSec: number) => room({ players: [player('布兰德', { host: true }), me({ ready: true, classId: 'bloodpact' })] }, { timeSec });
    room({ players: [player('布兰德', { host: true }), me()] }, { timeSec: 40 });
    click('pick-start');
    lobby(40);
    lobby(0);
    lobby(12);
    lobby(0);
    expect(on('pick', 'sent')).toBe(true);
    expect(text('pick-start')).toBe('等房主开战（已准备 1 / 2）');
    click('pick-start');
    expect(count('select-class')).toBe(1);
  });
});

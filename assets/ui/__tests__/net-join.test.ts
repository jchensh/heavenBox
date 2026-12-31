/** 局域网对战：进房间那条命令里的三样东西（名字、宽高比、版本号）怎么来，对战的网址里哪些参数还认。 */
import { describe, expect, it } from 'vitest';
import { isHudCommand, isNetJoin } from '../../shared/royale-protocol.ts';
import { BUILD_STAMP_ID, DEFAULT_ASPECT, findBuildStamp, netJoinCommand, safeAspect } from '../net-join.ts';
import { cleanName, loadName, NAME_MAX_CHARS, NAME_STORAGE_KEY, saveName } from '../net-setting.ts';
import { loadToken, saveToken, TOKEN_STORAGE_KEY } from '../net-token.ts';
import { isNetTokenMessage, netTokenMessage } from '../../shared/net-token-message.ts';
import { isVersus, parseClassCard, parseClassOption, parseNameOption, parseUrlOptions, versusSearch } from '../url-options.ts';
import { parseGroundDetail } from '../../shared/ground-detail-message.ts';
import { parseLightLab } from '../../shared/light-lab-message.ts';
import { parseProbe } from '../../shared/probe-message.ts';
import { parseShowcaseStage } from '../../shared/showcase-message.ts';
import { parseTerrainTour } from '../../shared/terrain-tour-message.ts';

const memory = (data: Record<string, string> = {}) => ({ data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } });

describe('页脚的版本号', () => {
  const footer = (text: string | null) => ({ getElementById: (id: string) => (id === BUILD_STAMP_ID ? { textContent: text } : null) });
  it('从页脚那个元素里读“Game”后面的 12 位十六进制（和成品首页一样的写法）', () => {
    expect(findBuildStamp(footer('Game a808b5226c72 | Engine 0.7.0 | Render FPS 60'))).toBe('a808b5226c72');
    expect(findBuildStamp(footer('Game 0392f1d930d0 | Engine 0.7.0 | Render FPS --'))).toBe('0392f1d930d0');
  });
  it('页脚那个元素没有：在整页的字里找', () => {
    expect(findBuildStamp({ getElementById: () => null, body: { textContent: '加载中… Game 17aecbb0f767 | Engine 0.7.0' } })).toBe('17aecbb0f767');
    expect(findBuildStamp({ body: { textContent: 'Game: 8d3452f0cea9' } })).toBe('8d3452f0cea9');
  });
  it('找不到、不够 12 位、页面读不了、根本没有页面：都是空串，不抛错', () => {
    expect(findBuildStamp(footer('Engine 0.7.0 | Render FPS 60'))).toBe('');
    expect(findBuildStamp(footer('Game a808b52 | Engine 0.7.0'))).toBe('');
    expect(findBuildStamp(footer(null))).toBe('');
    expect(findBuildStamp({ getElementById: () => { throw new Error('不让读'); } })).toBe('');
    expect(findBuildStamp({ get body(): never { throw new Error('不让读'); } })).toBe('');
    expect(findBuildStamp({})).toBe('');
    expect(findBuildStamp(null)).toBe('');
    expect(findBuildStamp(undefined)).toBe('');
  });
});

describe('宽高比', () => {
  it('现读，保留三位小数；读不到、不是正数、读的时候出错都按 16:9', () => {
    expect(safeAspect(() => 1600 / 900)).toBe(1.778);
    expect(safeAspect(() => 3440 / 1440)).toBe(2.389);
    expect(safeAspect(() => 900 / 1600)).toBe(0.563);
    const fallback = Math.round(DEFAULT_ASPECT * 1000) / 1000;
    for (const read of [undefined, () => Number.NaN, () => 0, () => -2, () => Infinity, () => { throw new Error('没有窗口'); }]) expect(safeAspect(read)).toBe(fallback);
  });
});

describe('名字', () => {
  it(`收拾：去掉首尾空白和换行，最多 ${NAME_MAX_CHARS} 个字；不是字符串当没有`, () => {
    expect(cleanName('  老王 \n')).toBe('老王');
    expect(cleanName('老\n王\t二')).toBe('老 王 二');
    expect([...cleanName('很'.repeat(40))]).toHaveLength(NAME_MAX_CHARS);
    expect([...cleanName('😀'.repeat(40))]).toHaveLength(NAME_MAX_CHARS);
    for (const raw of [null, undefined, 7, {}, '', '   ']) expect(cleanName(raw)).toBe('');
  });
  it('存取：空的不存；存储坏了当没存过', () => {
    const storage = memory();
    expect(saveName(storage, '  ')).toBe(false);
    expect(storage.data[NAME_STORAGE_KEY]).toBeUndefined();
    expect(saveName(storage, ' 阿青 ')).toBe(true);
    expect(loadName(storage)).toBe('阿青');
    expect(loadName(null)).toBe('');
    const broken = { getItem: () => { throw new Error('坏了'); }, setItem: () => { throw new Error('坏了'); } };
    expect(loadName(broken)).toBe('');
    expect(saveName(broken, '阿青')).toBe(false);
  });
  it('进房间用的名字：网址写的 → 浏览器存的 → 空串', () => {
    const storage = memory({ [NAME_STORAGE_KEY]: '存的' });
    expect(netJoinCommand('?vs=1&name=网址的', storage, undefined, null).name).toBe('网址的');
    expect(netJoinCommand('?vs=1&name=%20%20', storage, undefined, null).name).toBe('存的');
    expect(netJoinCommand('?vs=1', storage, undefined, null).name).toBe('存的');
    expect(netJoinCommand('?vs=1', memory(), undefined, null).name).toBe('');
    expect(netJoinCommand('?vs=1', null, undefined, null)).toEqual({ type: 'br-command', kind: 'net-join', name: '', aspect: 1.778, build: '' });
  });
});

describe('口令（刷新页面后认回座位）', () => {
  const TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef';
  it('存在这个标签页里：存了读得回来；不像口令的不存、读出来不像口令的不用；存储坏了当没存过', () => {
    const tab = memory();
    expect(loadToken(tab)).toBe('');
    expect(saveToken(tab, TOKEN)).toBe(true);
    expect(tab.data[TOKEN_STORAGE_KEY]).toBe(TOKEN);
    expect(loadToken(tab)).toBe(TOKEN);
    for (const bad of ['', 'has space', '带中文', 'x'.repeat(65), 7, null, undefined]) expect(saveToken(tab, bad)).toBe(false);
    expect(loadToken(tab)).toBe(TOKEN);
    expect(loadToken(memory({ [TOKEN_STORAGE_KEY]: '<script>' }))).toBe('');
    expect(loadToken(null)).toBe('');
    const broken = { getItem: () => { throw new Error('坏了'); }, setItem: () => { throw new Error('坏了'); } };
    expect(loadToken(broken)).toBe('');
    expect(saveToken(broken, TOKEN)).toBe(false);
  });
  it('进房间时带上存着的口令；没存过就没有这个字段（和以前一模一样）', () => {
    const tab = memory({ [TOKEN_STORAGE_KEY]: TOKEN });
    const withToken = netJoinCommand('?vs=1&name=老王', null, () => 2, null, tab);
    expect(withToken).toEqual({ type: 'br-command', kind: 'net-join', name: '老王', aspect: 2, build: '', token: TOKEN });
    expect(isNetJoin(withToken)).toBe(true);
    expect('token' in netJoinCommand('?vs=1', null, undefined, null, memory())).toBe(false);
    expect('token' in netJoinCommand('?vs=1', null, undefined, null)).toBe(false);
    expect(isNetJoin({ ...withToken, token: 7 })).toBe(false);
  });
  it('引擎交过来的那条消息：只认写对了的', () => {
    expect(netTokenMessage(TOKEN)).toEqual({ type: 'br-net-token', token: TOKEN });
    expect(isNetTokenMessage(netTokenMessage(TOKEN))).toBe(true);
    for (const bad of [null, 'br-net-token', { type: 'br-net-token' }, { type: 'br-net-token', token: '' }, { type: 'br-net-token', token: 'a b' }, { type: 'br-hud', token: TOKEN }]) {
      expect(isNetTokenMessage(bad)).toBe(false);
    }
  });
});

describe('进房间的命令：格式校验', () => {
  it('组出来的一定过得了校验；缺字段、类型不对、宽高比不是正数的过不了', () => {
    const good = netJoinCommand('?vs=1&name=老王', null, () => 2, null);
    expect(isHudCommand(good) && isNetJoin(good)).toBe(true);
    for (const bad of [
      { ...good, name: 7 }, { ...good, build: null }, { ...good, aspect: '2' }, { ...good, aspect: 0 }, { ...good, aspect: Number.NaN },
      { ...good, kind: 'net-start' }, { ...good, type: 'br-hud' }, null, 'net-join',
    ]) expect(isNetJoin(bad)).toBe(false);
  });
});

describe('对战的网址', () => {
  it('vs=1 才是对战', () => {
    expect(isVersus('?vs=1')).toBe(true);
    expect(isVersus('?class=mist&vs=1&name=a')).toBe(true);
    for (const s of ['', '?vs=0', '?vs=2', '?vs=true', '?versus=1']) expect(isVersus(s), s).toBe(false);
  });
  it('对战里只留进房间用的和只改自己画面的参数，别的全部丢掉（以后新加的调试参数默认也进不来）', () => {
    const kept = versusSearch('?vs=1&name=老王&class=mist&move=1&ground=0.5&auto=1&speed=8&showcase=5&spot=1&tour=3&probe=1&dist=30&seed=7&light=a&whatever=1');
    expect([...new URLSearchParams(kept).keys()]).toEqual(['vs', 'name', 'class', 'move', 'ground']);
    expect(parseUrlOptions(kept)).toEqual({ auto: false, speed: null, move: 1 });
    expect(parseShowcaseStage(kept)).toBe(0);
    expect(parseTerrainTour(kept)).toBe(-1);
    expect(parseLightLab(kept)).toBeNull();
    expect(parseProbe(kept)).toBeNull();
    expect(parseGroundDetail(kept)).toEqual({ type: 'br-debug', kind: 'ground-detail', strength: 0.5 });
    expect(parseNameOption(kept)).toBe('老王');
    expect(versusSearch('?auto=1&speed=8')).toBe('');
    expect(versusSearch('')).toBe('');
  });
  it('对战里的 class=：四个职业只当“卡片先停在这”，auto 和乱写的不算；代打那些参数不会再把它变成自动选', () => {
    expect(parseClassCard('?vs=1&class=gale')).toBe('gale');
    for (const s of ['?vs=1&class=auto', '?vs=1&class=nobody', '?vs=1']) expect(parseClassCard(s), s).toBeNull();
    expect(parseClassOption(versusSearch('?vs=1&auto=1&showcase=5&tour=0'))).toBeNull();
  });
});

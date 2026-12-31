/**
 * 消息格式（net-protocol.ts）：服务器读客户端发来的字节——超长的、不是 JSON 的、形状不对的、类型不对的一律不认，
 * 认的也只带走核对过的字段；名字怎么收拾。
 */
import { describe, expect, it } from 'vitest';
import { BOT_NAMES, MONSTER_TIERS } from '../../sim/config.ts';
import { CIRCLE_KILLER_NAME } from '../../sim/damage.ts';
import { NET_LIMITS, NET_PROTOCOL, cleanName, parseClientMessage, parseServerMessage, reservedNames } from '../net-protocol.ts';
import { ASPECT_DEFAULT } from '../net-view-policy.ts';

const parse = (value: unknown, max?: number) => parseClientMessage(JSON.stringify(value), max);

describe('parseClientMessage：不认的', () => {
  it('不是字符串、空的、超长的（超长的连解析都不做）', () => {
    for (const bad of [undefined, null, 5, {}, [], new Uint8Array(4), '']) expect(parseClientMessage(bad)).toBeNull();
    const big = JSON.stringify({ t: 'ping', at: 1, pad: 'x'.repeat(NET_LIMITS.messageBytes) });
    expect(parseClientMessage(big)).toBeNull();
    expect(parseClientMessage(big, 100000)).toEqual({ t: 'ping', at: 1 });
    // 按字节算：700 个汉字是 2100 字节，虽然只有 700 多个字符。
    const wide = JSON.stringify({ t: 'ping', at: 1, pad: '字'.repeat(700) });
    expect(wide.length).toBeLessThan(NET_LIMITS.messageBytes);
    expect(parseClientMessage(wide)).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'ping', at: 1, pad: '字'.repeat(600) }))).toEqual({ t: 'ping', at: 1 });
  });

  it('不是 JSON、不是对象、是数组、没有 t、t 不认识', () => {
    for (const bad of ['{', 'hello', '{"t":"ping","at":1', 'null', '3', '"ping"', 'true', '[]', '[{"t":"ping","at":1}]', '{}', '{"t":"nope"}', '{"t":5}', '{"t":null}', '{"t":["ping"]}', '{"T":"ping","at":1}']) {
      expect(parseClientMessage(bad)).toBeNull();
    }
  });

  it('字段类型不对的整条不认', () => {
    expect(parse({ t: 'hello', protocol: '1', build: 'b', name: 'n', aspect: 1.5 })).toBeNull();
    expect(parse({ t: 'hello', protocol: 1.5, build: 'b', name: 'n', aspect: 1.5 })).toBeNull();
    expect(parse({ t: 'hello', protocol: 1, build: 7, name: 'n', aspect: 1.5 })).toBeNull();
    expect(parse({ t: 'pick', classId: 'wizard' })).toBeNull();
    expect(parse({ t: 'pick' })).toBeNull();
    expect(parse({ t: 'pick', classId: ['gale'] })).toBeNull();
    expect(parse({ t: 'in', seq: -1, input: {} })).toBeNull();
    expect(parse({ t: 'in', seq: 1.5, input: {} })).toBeNull();
    expect(parse({ t: 'in', seq: '3', input: {} })).toBeNull();
    expect(parse({ t: 'in', seq: 3 })).toBeNull();
    expect(parse({ t: 'in', seq: 3, input: null })).toBeNull();
    expect(parse({ t: 'in', seq: 3, input: [] })).toBeNull();
    expect(parse({ t: 'in', seq: 3, input: 'dash' })).toBeNull();
    expect(parse({ t: 'ping' })).toBeNull();
    expect(parse({ t: 'ping', at: '1' })).toBeNull();
    expect(parseClientMessage('{"t":"ping","at":1e999}')).toBeNull();
  });
});

describe('parseClientMessage：认的，只带走核对过的字段', () => {
  it('hello：名字先只截长度，宽高比收进范围，口令不合格就不带', () => {
    expect(parse({ t: 'hello', protocol: NET_PROTOCOL, build: '2026-12-31_a1', name: '小明', aspect: 1.6, token: 'abc_DEF-123', extra: 1 }))
      .toEqual({ t: 'hello', protocol: NET_PROTOCOL, build: '2026-12-31_a1', name: '小明', aspect: 1.6, token: 'abc_DEF-123' });
    const odd = parse({ t: 'hello', protocol: 99, build: ' b\u0000u\nild 版本 '.repeat(20), name: 5, aspect: 'wide', token: 'has space' });
    expect(odd).toMatchObject({ t: 'hello', protocol: 99, name: '', aspect: ASPECT_DEFAULT });
    expect(odd && 'token' in odd).toBe(false);
    expect((odd as { build: string }).build).toMatch(/^[\x21-\x7e]{1,64}$/);
    expect(parse({ t: 'hello', protocol: 1, build: 'b', name: 'n'.repeat(500) + 'x', aspect: 99 }, 5000)).toMatchObject({ name: 'n'.repeat(64), aspect: 2.4 });
    expect(parse({ t: 'hello', protocol: 1, build: 'b', name: 'n', aspect: 0.01 })).toMatchObject({ aspect: 1 });
    expect(parse({ t: 'hello', protocol: 1, build: 'b', name: 'n', aspect: null, token: 'x'.repeat(65) })).toEqual({ t: 'hello', protocol: 1, build: 'b', name: 'n', aspect: ASPECT_DEFAULT });
  });

  it('pick / start / again / ping', () => {
    expect(parse({ t: 'pick', classId: 'mist', seat: 3 })).toEqual({ t: 'pick', classId: 'mist' });
    expect(parse({ t: 'pick', classId: null })).toEqual({ t: 'pick', classId: null });
    expect(parse({ t: 'start', force: true })).toEqual({ t: 'start' });
    expect(parse({ t: 'again', seed: 5 })).toEqual({ t: 'again' });
    expect(parse({ t: 'ping', at: 123.5, now: 9 })).toEqual({ t: 'ping', at: 123.5 });
  });

  it('in：操作照白名单重建，装备编号只认正整数', () => {
    const got = parse({ t: 'in', seq: 12, lootUid: 34, input: { moveX: 5, moveZ: '1', dash: 'true', whirlwind: true, interact: 1, lootChoice: 'replace', autoDismantleBelow: 9, autoKeepMain: null, hp: 1 }, seat: 0 });
    expect(got).toEqual({ t: 'in', seq: 12, lootUid: 34, input: { moveX: 1, moveZ: 0, dash: false, whirlwind: true, interact: false, lootChoice: 'replace' } });
    for (const uid of [undefined, null, '34', -1, 0, 1.5, 2 ** 60]) expect(parse({ t: 'in', seq: 0, lootUid: uid, input: {} })).toMatchObject({ lootUid: 0 });
  });

  it('in：窗口变了形状可以再报一次宽高比；收进 1～2.4，不是有限的数就当没报', () => {
    expect(parse({ t: 'in', seq: 1, input: {}, aspect: 2.2 })).toMatchObject({ t: 'in', seq: 1, aspect: 2.2 });
    expect(parse({ t: 'in', seq: 1, input: {}, aspect: 99 })).toMatchObject({ aspect: 2.4 });
    expect(parse({ t: 'in', seq: 1, input: {}, aspect: 0.2 })).toMatchObject({ aspect: 1 });
    for (const bad of [undefined, null, '2', {}, [2], true]) {
      const got = parse({ t: 'in', seq: 1, input: {}, aspect: bad });
      expect(got).not.toBeNull();
      expect(got && 'aspect' in got).toBe(false);
    }
    const huge = parseClientMessage('{"t":"in","seq":1,"input":{},"aspect":1e999}');
    expect(huge && 'aspect' in huge).toBe(false);
  });

  it('带 __proto__ / constructor 的消息：不污染任何东西，出来的对象是干净的', () => {
    const got = parseClientMessage('{"t":"in","seq":1,"__proto__":{"host":true},"input":{"__proto__":{"dash":true},"constructor":{"prototype":{"evil":1}},"moveX":0.25}}');
    expect(got).toEqual({ t: 'in', seq: 1, lootUid: 0, input: { moveX: 0.25, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' } });
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).host).toBeUndefined();
    expect(({} as Record<string, unknown>).evil).toBeUndefined();
    // t 写在原型上不算。
    expect(parseClientMessage('{"__proto__":{"t":"start"}}')).toBeNull();
  });
});

describe('parseServerMessage', () => {
  it('只管是不是一条认识的消息', () => {
    expect(parseServerMessage('{"t":"pong","at":1,"now":2}')).toEqual({ t: 'pong', at: 1, now: 2 });
    for (const bad of ['{', '[]', 'null', '{"t":"hello"}', '{}', 5]) expect(parseServerMessage(bad)).toBeNull();
  });
});

describe('cleanName', () => {
  const taken = ['小明', ...reservedNames()];
  const points = (text: string) => Array.from(text).length;

  it('保留名单里有电脑、怪和凋零风暴', () => {
    const reserved = reservedNames();
    for (const name of [...BOT_NAMES, ...MONSTER_TIERS.map((m) => m.name), CIRCLE_KILLER_NAME]) expect(reserved).toContain(name);
  });

  it('空的、不是字符串的、全是空白的：叫“玩家N”', () => {
    for (const raw of ['', '   ', '\t\n', undefined, null, 5, {}, ['a']]) expect(cleanName(raw, taken, 3)).toBe('玩家3');
    expect(cleanName('', taken)).toBe('玩家1');
    expect(cleanName('', [...taken, '玩家1'])).toBe('玩家12');
  });

  it('首尾空白去掉，中间连着的空白并成一个', () => {
    expect(cleanName('  阿  \t 杰  ', taken)).toBe('阿 杰');
  });

  it('最多 8 个字，表情也按一个字算，不会把一个表情切成两半', () => {
    const emoji = cleanName('😀'.repeat(30), taken);
    expect(points(emoji)).toBe(8);
    expect(emoji).toBe('😀'.repeat(8));
    expect(cleanName('一二三四五六七八九十', taken)).toBe('一二三四五六七八');
    expect(cleanName('abcdefgh ijk', taken)).toBe('abcdefgh');
  });

  it('控制字符、零宽字符、反转文字方向的字符都去掉', () => {
    expect(cleanName('a\u0000b\u0007c\u001b[31md\u007f', taken)).toBe('abc[31md');
    expect(cleanName('\u202Egnim\u202C', taken)).toBe('gnim');
    expect(cleanName('a\u200Bb\u200Fc\u2066d\u2069\uFEFF', taken)).toBe('abcd');
    expect(cleanName('上\u2028下\u2029', taken)).toBe('上下');
    expect(cleanName('\u202E\u200B\u0000', taken, 2)).toBe('玩家2');
  });

  it('不显示出来的字也去掉：不能叫一个空白的名字，也不能靠夹一个看不见的字和别人“看起来重名”', () => {
    // 韩文填充符、盲文空格、半角韩文填充符、韩文初声 / 中声填充符：单独用就是一片空白。
    for (const blank of ['\u3164', '\u2800\u2800', '\uFFA0', '\u115F\u1160', '\u3164 \u2800', '\uFE0F', '\u034F\u034F']) expect(cleanName(blank, taken, 4), JSON.stringify(blank)).toBe('玩家4');
    // 组合用连接符、变体选择符、标签字符、蒙古文变体选择符：夹在名字里看不出来。
    for (const hidden of ['\u034F', '\uFE00', '\uFE0F', '\u{E0100}', '\u{E0041}', '\u180B', '\u3164', '\u2800', '\u17B5', '\u2064']) {
      expect(cleanName(`小明${hidden}`, taken), JSON.stringify(hidden)).toBe('小明2');
      expect(cleanName(`小${hidden}明`, taken), JSON.stringify(hidden)).toBe('小明2');
      expect(cleanName(`${CIRCLE_KILLER_NAME}${hidden}`, taken), JSON.stringify(hidden)).toBe(`${CIRCLE_KILLER_NAME}2`);
      expect(cleanName(`${BOT_NAMES[0]}${hidden}`, taken), JSON.stringify(hidden)).toBe(`${BOT_NAMES[0]}2`);
      // 没重名的时候，洗出来的名字里也没有它。
      expect(cleanName(`阿${hidden}杰`, taken)).toBe('阿杰');
    }
    // 已经占着的名字里要是带了这种字（比如旧版本洗出来的），比重名时一样不算数。
    expect(cleanName('Alice', ['Alice\u034F'])).toBe('Alice2');
    // 洗出来的名字逐个字检查：没有不显示的字。
    const unseen = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800\u3164\u115f\u1160\uffa0]/u;
    for (const raw of ['a\u034Fb\uFE01c', '\u3164x\u2800y', '😀\uFE0F😀', 'e\u0301\u034F']) expect(unseen.test(cleanName(raw, taken)), JSON.stringify(raw)).toBe(false);
  });

  it('和别的真人重名：后面加数字，仍然不超过 8 个字', () => {
    expect(cleanName('小明', taken)).toBe('小明2');
    expect(cleanName('小明', [...taken, '小明2', '小明3'])).toBe('小明4');
    const long = cleanName('一二三四五六七八', [...taken, '一二三四五六七八']);
    expect(long).toBe('一二三四五六七2');
    expect(points(long)).toBe(8);
    // 全角半角、大小写不同也算重名。
    expect(cleanName('ＡＢｃ', [...taken, 'abC'])).toBe('ＡＢｃ2');
    // 靠塞看不见的字符来冒充别人：洗掉以后就是重名。
    expect(cleanName('小\u200B明', taken)).toBe('小明2');
  });

  it('和电脑、怪、凋零风暴重名：一样要改', () => {
    expect(cleanName(BOT_NAMES[0], taken)).toBe(`${BOT_NAMES[0]}2`);
    expect(cleanName(MONSTER_TIERS[0]!.name, taken)).toBe(`${MONSTER_TIERS[0]!.name}2`);
    expect(cleanName(CIRCLE_KILLER_NAME, taken)).toBe(`${CIRCLE_KILLER_NAME}2`);
    expect(cleanName(` ${CIRCLE_KILLER_NAME}\u200B `, taken)).toBe(`${CIRCLE_KILLER_NAME}2`);
  });

  it('八个人挨个取同一个名字：最后互不相同', () => {
    const names: string[] = [];
    for (let i = 0; i < 8; i++) names.push(cleanName('凋零风暴凋零风暴', [...reservedNames(), ...names], i + 1));
    expect(new Set(names).size).toBe(8);
    for (const name of names) expect(points(name)).toBeLessThanOrEqual(8);
  });
});

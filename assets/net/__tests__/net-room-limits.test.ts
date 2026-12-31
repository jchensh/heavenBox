// 房间防捣乱的几条限制（审查后补的）：服务器自己卡住不冤枉人、同一个地址进几个人、带口令连回来的底稿限速、
// 版本换了以后给新网页的人说真话、告诉服务器“这条连接报到了”。
import { describe, expect, it } from 'vitest';
import { REFUSE } from '../net-protocol.ts';
import { ROOM_CLOSE, createRoom } from '../net-room.ts';
import { type FakeClient, type Harness, REAL_SIM, STEP_MS, createHarness, fakeRandom, quickSim, startWith } from './net-room-harness.ts';

const ping = (c: FakeClient, at = 0) => c.send({ t: 'ping', at });
const playing = (humans: string[], tunables = {}): { h: Harness; clients: FakeClient[] } => {
  const h = createHarness({ sim: quickSim(1_000_000), tunables });
  h.track = true;
  return { h, clients: startWith(h, humans) };
};

describe('服务器自己卡住了', () => {
  it('pump 隔了 16 秒才来：谁也不踢、座位不交给电脑；之后真的 10 秒不说话照样断开', () => {
    const { h, clients } = playing(['甲', '乙']);
    const [a, b] = clients as [FakeClient, FakeClient];
    const silent = h.connect('还没报到的');
    h.steps(30);
    // 服务器卡了 16 秒（别人猛发东西把它堵住了、电脑睡了一下）：这期间它什么都没读，所以每个人“上一次说话”都是 16 秒以前。
    h.advance(16_000);
    expect([a.closed, b.closed, silent.closed]).toEqual([null, null, null]);
    expect(h.room.snapshot().players.map((p) => p.connected)).toEqual([true, true]);
    // 卡完以后表照常走：甲接着说话，乙真的不说了——乙 10 秒后才断，没报到的那条 5 秒内被请出去。
    for (let second = 0; second < 9; second++) {
      h.advance(1000);
      ping(a, second);
    }
    expect(b.closed).toBeNull();
    expect(silent.closed?.code).toBe(ROOM_CLOSE.refused);
    h.advance(1000);
    expect(b.closed?.code).toBe(ROOM_CLOSE.silent);
    expect(a.closed).toBeNull();
  });

  it('掉线的人的 60 秒也不算卡住的那一段', () => {
    const { h, clients } = playing(['甲', '乙']);
    const [a, b] = clients as [FakeClient, FakeClient];
    h.steps(5);
    b.leave();
    for (let second = 0; second < 50; second++) {
      h.advance(1000);
      ping(a, second);
    }
    // 第 50 秒时服务器卡了 30 秒：乙这时想连也连不上。
    h.advance(30_000);
    ping(a);
    expect(a.last('room')!.players.map((p) => p.name)).toEqual(['甲', '乙']);
    const back = h.join('乙', { token: b.token });
    expect(back.last('begin')).toMatchObject({ seat: 1 });
  });
});

describe('同一个地址进几个人', () => {
  it('最多 2 个：第 3 个被拒（crowded），带口令连回来的不算新人；没给地址的不限', () => {
    const h = createHarness();
    const first = h.connect('192.168.1.7');
    first.hello('脚本1');
    const second = h.connect('192.168.1.7');
    second.hello('脚本2');
    const third = h.connect('192.168.1.7');
    third.hello('脚本3');
    expect(third.last('refuse')).toMatchObject({ reason: REFUSE.crowded });
    expect(third.closed?.code).toBe(ROOM_CLOSE.refused);
    expect(h.room.snapshot().players.map((p) => p.name)).toEqual(['脚本1', '脚本2']);
    // 同一个人换一条连接（带口令）：还是他，照常进。
    const again = h.connect('192.168.1.7');
    again.hello('脚本2', { token: second.token });
    expect(again.last('welcome')).toMatchObject({ you: second.you });
    expect(second.closed?.code).toBe(ROOM_CLOSE.replaced);
    // 别的地址不受影响；走了一个就空出一个。
    const other = h.connect('192.168.1.8');
    other.hello('老实人');
    expect(other.last('welcome')).toBeDefined();
    first.leave();
    const fourth = h.connect('192.168.1.7');
    fourth.hello('脚本4');
    expect(fourth.last('welcome')).toBeDefined();
    // 没给地址的（服务器对本机回环就不给）不限。
    for (let i = 0; i < 4; i++) {
      const local = h.connect('');
      local.hello(`本机${i}`);
      expect(local.last('welcome')).toBeDefined();
    }
    expect(h.room.snapshot().players).toHaveLength(7);
  });

  it('上限可以调', () => {
    const h = createHarness({ tunables: { perAddress: 4 } });
    const got = [0, 1, 2, 3, 4].map((i) => {
      const c = h.connect('10.0.0.9');
      c.hello(`人${i}`);
      return c.last('refuse')?.reason;
    });
    expect(got).toEqual([undefined, undefined, undefined, undefined, REFUSE.crowded]);
  });
});

describe('带口令连回来的底稿限速', () => {
  it('两份底稿之间至少隔 1 秒：太快的那次先只有 welcome 和 room，到点才补底稿，中间不发 tick；补上以后每一步都接得上', () => {
    const { h, clients } = playing(['甲', '乙']);
    const b = clients[1]!;
    h.steps(20);
    const first = h.join('乙', { token: b.token });
    expect(first.all('begin')).toHaveLength(1);
    h.steps(6);
    expect(first.ticks).toBe(6);
    // 0.1 秒以后又连回来一次。
    const second = h.join('乙', { token: b.token });
    expect(first.closed?.code).toBe(ROOM_CLOSE.replaced);
    expect(second.messages.map((m) => m.t)).toEqual(['welcome', 'room']);
    expect(second.last('room')!.players[1]).toMatchObject({ connected: true, seat: 1 });
    // 欠着底稿的时候不发 tick；他的角色已经还给他了（不是电脑在打）。
    h.steps(40);
    expect([second.ticks, second.all('begin').length]).toEqual([0, 0]);
    // 离上一份满 1 秒（60 步）的那一步补上，底稿就是那一刻的，后面的补丁条条打得上。
    h.steps(20);
    expect(second.all('begin')).toHaveLength(1);
    expect(second.last('begin')!.tick).toBe(second.replica!.tick - second.ticks);
    h.steps(30);
    expect(second.ticks).toBeGreaterThan(30);
    expect(second.replica!.tick).toBe(h.room.snapshot().matchTick);
    expect(second.problems).toEqual([]);
    expect(h.leaks).toEqual([]);
  });

  it('一个脚本拿自己的口令猛连：一秒最多逼出一份底稿；一分钟超过 12 次，口令作废', () => {
    const { h, clients } = playing(['甲', '乙']);
    const [a, b] = clients as [FakeClient, FakeClient];
    h.steps(10);
    let begins = 0;
    const tries: FakeClient[] = [];
    // 3 秒里连 12 次（每 15 步一次）。
    for (let i = 0; i < 12; i++) {
      const c = h.join('乙', { token: b.token });
      tries.push(c);
      h.steps(15);
      begins = tries.reduce((n, t) => n + t.all('begin').length, 0);
    }
    expect(begins).toBeLessThanOrEqual(4);
    expect(tries.every((c) => c.last('welcome') !== undefined)).toBe(true);
    // 第 13 次：拒掉，口令从此不认（再来就是个新人，对局中没有座位）。
    const over = h.join('乙', { token: b.token });
    expect(over.last('refuse')).toMatchObject({ reason: REFUSE.flood });
    expect(over.all('begin')).toHaveLength(0);
    expect(h.reports.some(([kind]) => kind === 'resume-flood')).toBe(true);
    const stranger = h.join('乙', { token: b.token });
    expect(stranger.last('welcome')!.you).not.toBe(b.you);
    expect(stranger.all('begin')).toHaveLength(0);
    // 甲不受影响。
    expect([a.closed, a.problems]).toEqual([null, []]);
  });

  it('隔得开的重连不受影响：一分钟 12 次以内，每次当场拿到底稿', () => {
    const { h, clients } = playing(['甲', '乙']);
    const b = clients[1]!;
    for (let i = 0; i < 12; i++) {
      h.steps(Math.ceil(2000 / STEP_MS));
      const back = h.join('乙', { token: b.token });
      expect(back.all('begin')).toHaveLength(1);
    }
    // 一分钟过了，之前的不再算。
    h.wait(61_000);
    expect(h.join('乙', { token: b.token }).all('begin')).toHaveLength(1);
  });
});

describe('版本换了', () => {
  it('服务器说这个房间用的是旧版：版本对不上的人收到的是“等这一局打完”（old-room），不是“请刷新”', () => {
    let stale = false;
    const h = createHarness({ release: 'old-build', tweak: (o) => void (o.superseded = () => stale) });
    const fresh = h.connect();
    fresh.hello('新网页', { build: 'new-build' });
    expect(fresh.last('refuse')).toMatchObject({ reason: REFUSE.build });
    stale = true;
    const later = h.connect();
    later.hello('新网页', { build: 'new-build' });
    expect(later.last('refuse')).toMatchObject({ reason: REFUSE.oldRoom });
    expect(later.last('refuse')!.text).toContain('打完');
    expect(later.last('refuse')!.text).not.toContain('请刷新');
    expect(later.closed?.code).toBe(ROOM_CLOSE.refused);
    // 版本一样的人照常进。
    const same = h.connect();
    same.hello('旧网页', { build: 'old-build' });
    expect(same.last('welcome')).toBeDefined();
  });
});

describe('告诉服务器“这条连接报到了”', () => {
  it('新人进门和带口令连回来各叫一次 admitted；没报到的、被拒的不叫', () => {
    const admitted: string[] = [];
    let time = 0;
    const room = createRoom({ sim: REAL_SIM, now: () => time, secureRandom: fakeRandom(7), release: '' });
    const link = (label: string) => {
      const texts: string[] = [];
      const peer = room.connect({ send: (text) => void texts.push(text), close: () => {}, admitted: () => void admitted.push(label) });
      return { peer, texts };
    };
    const hello = (extra = {}) => JSON.stringify({ t: 'hello', protocol: 1, build: '', name: '甲', aspect: 1.6, ...extra });
    const a = link('a');
    expect(admitted).toEqual([]);
    a.peer.receive(hello());
    expect(admitted).toEqual(['a']);
    const token = (JSON.parse(a.texts[0]!) as { token: string }).token;
    link('没报到');
    link('乱说').peer.receive('{"t":"start"}');
    link('版本不对').peer.receive(hello({ protocol: 99 }));
    time += 10;
    link('a2').peer.receive(hello({ token }));
    expect(admitted).toEqual(['a', 'a2']);
  });
});

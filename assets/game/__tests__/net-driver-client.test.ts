/**
 * 局域网对战，浏览器这一头的连接（net-client.ts）：地址怎么拼、连不上 / 断了怎么重连、什么时候不再连、
 * “这个地址没有对战服务”怎么认。另一头是真的房间（net-driver-kit.ts），假 WebSocket、假表、假 fetch。
 */
import { describe, expect, it } from 'vitest';
import { CLOSE_REPLACED, REFUSED_REPLACED } from '../../net/net-session.ts';
import { ROOM_CLOSE } from '../../net/net-room.ts';
import { CONNECT_TIMEOUT_MS, createNetClient, HANDSHAKE_HINT_AFTER, LINK_HINT_TEXT, NO_SERVICE_TEXT, REFUSED_NO_SERVICE, serviceUrls, type NetClient } from '../net-client.ts';
import { createVsKit, FRAME_MS, KIT_RELEASE, type VsKit } from './net-driver-kit.ts';

/** 让 fetch 的回答落地（几个微任务）。 */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function open(kit: VsKit, overrides: Parameters<typeof createNetClient>[0] | object = {}): NetClient {
  return createNetClient({ ...kit.env, name: '阿青', aspect: 16 / 9, build: KIT_RELEASE, ...overrides });
}

/** 过 ms 毫秒：每一帧假网络走一下、连接看一眼表。 */
function run(kit: VsKit, client: NetClient, ms: number): void {
  for (let n = Math.round(ms / FRAME_MS); n > 0; n -= 1) {
    kit.pump();
    client.update();
  }
}

/** 每条连接是开始以后第几秒建的（四舍五入到整秒：发现“断了”和“到点了”各会晚一两帧）。 */
const bornAfter = (kit: VsKit, start: number): number[] => kit.sockets.map((s) => Math.round((s.bornAt - start) / 1000));

describe('对战服务的地址', () => {
  it('https 的页面连 wss，http 的连 ws，路径是 /__vs；状态页是 /__play', () => {
    expect(serviceUrls({ protocol: 'https:', host: '192.168.1.20:8843' })).toEqual({ ws: 'wss://192.168.1.20:8843/__vs', info: 'https://192.168.1.20:8843/__play' });
    expect(serviceUrls({ protocol: 'http:', host: 'localhost:8800' })).toEqual({ ws: 'ws://localhost:8800/__vs', info: 'http://localhost:8800/__play' });
  });
  it('引擎线程是从 blob: 地址起的：从 origin / 地址里拆出主机', () => {
    const want = { ws: 'wss://pc.lan:8843/__vs', info: 'https://pc.lan:8843/__play' };
    expect(serviceUrls({ protocol: 'blob:', host: '', origin: 'https://pc.lan:8843', href: 'blob:https://pc.lan:8843/0d6f' })).toEqual(want);
    expect(serviceUrls({ protocol: 'blob:', host: '', origin: 'null', href: 'blob:https://pc.lan:8843/0d6f' })).toEqual(want);
    expect(serviceUrls({ protocol: 'blob:', host: '' }, 'https://pc.lan:8843')).toEqual(want);
  });
  it('认不出来：null', () => {
    expect(serviceUrls(null)).toBeNull();
    expect(serviceUrls(undefined, 'null')).toBeNull();
    expect(serviceUrls({ protocol: 'file:', host: '', origin: 'null', href: 'file:///C:/game/index.html' })).toBeNull();
    expect(serviceUrls({ protocol: 'about:', host: '' }, 42)).toBeNull();
  });
});

describe('连接', () => {
  it('连上就报到，进了房间；口令记在会话里', () => {
    const kit = createVsKit();
    const client = open(kit);
    expect(client.url).toBe('wss://play.test:8843/__vs');
    expect(client.session.phase).toBe('connecting');
    run(kit, client, 100);
    expect(client.session.phase).toBe('lobby');
    expect(client.session.token).not.toBe('');
    expect(client.attempts).toBe(1);
    expect(JSON.parse(kit.sockets[0]!.sent[0]!)).toMatchObject({ t: 'hello', name: '阿青', build: KIT_RELEASE });
    expect(kit.asked).toEqual([]);
    // 每秒一次 ping，量到了延迟。
    run(kit, client, 3000);
    expect(client.session.pingMs).toBeGreaterThanOrEqual(0);
    expect(kit.sockets[0]!.sent.filter((t) => t.startsWith('{"t":"ping"')).length).toBeGreaterThanOrEqual(3);
  });

  it('没有 WebSocket、或者认不出页面的地址：当场报“这个地址没有对战服务”，不连、不问', () => {
    for (const missing of [{ WebSocket: null }, { location: null }, { location: { protocol: 'file:', host: '' } }]) {
      const kit = createVsKit();
      const client = open(kit, missing);
      expect(client.session.phase).toBe('refused');
      expect(client.session.refusedReason).toBe(REFUSED_NO_SERVICE);
      expect(client.session.hudNet()).toMatchObject({ phase: 'refused', notice: NO_SERVICE_TEXT, players: [] });
      run(kit, client, 20_000);
      expect(client.session.phase).toBe('refused');
      expect(kit.sockets).toHaveLength(0);
      expect(kit.asked).toEqual([]);
      expect(kit.room.snapshot().connections).toBe(0);
    }
  });

  it('第一次就没连上，状态页说没有对战服务（vs: false、没有 vs、答的不是 JSON）：报“进不去”，不再连', async () => {
    for (const info of [{ release: 'x', vs: false }, { release: 'x', pid: 1 }, 'html' as const]) {
      const kit = createVsKit();
      kit.reachable = false;
      kit.playInfo = info;
      const client = open(kit);
      run(kit, client, 50);
      expect(client.session.phase).toBe('connecting');
      await settle();
      expect(kit.asked).toEqual(['https://play.test:8843/__play']);
      expect(client.session.hudNet()).toMatchObject({ phase: 'refused', notice: NO_SERVICE_TEXT });
      expect(client.session.refusedReason).toBe(REFUSED_NO_SERVICE);
      run(kit, client, 30_000);
      await settle();
      expect(kit.sockets).toHaveLength(1);
      expect(kit.asked).toHaveLength(1);
      expect(client.session.phase).toBe('refused');
    }
  });

  it('连不上，状态页问不到（没有 fetch / 网络不通）或者说有对战服务：一直是“正在进房间”，1、2、4、8、8 秒重连', async () => {
    for (const setup of [{ noFetch: true }, { playInfo: 'error' as const }, { playInfo: { vs: true } }]) {
      const kit = createVsKit();
      kit.reachable = false;
      if (setup.playInfo !== undefined) kit.playInfo = setup.playInfo;
      const start = kit.clock.now;
      const client = open(kit, setup.noFetch === true ? { fetch: null } : {});
      run(kit, client, 50);
      await settle();
      // 头两次没连上：不管状态页怎么说，都还只是“正在进房间”。
      expect(client.session.hudNet()).toMatchObject({ phase: 'connecting', notice: '' });
      run(kit, client, 32_000);
      await settle();
      expect(client.session.phase).toBe('connecting');
      // 状态页说这里有对战服务、握手却连着几次都被拒（打开网页用的名字服务器不认、没报到的连接太多）：
      // 改之前界面永远只有“正在进房间…”，没有任何原因。问不到状态页的（服务可能只是在重启）不乱猜。
      expect(client.session.hudNet().notice).toBe(setup.playInfo !== undefined && setup.playInfo !== 'error' ? LINK_HINT_TEXT : '');
      expect(bornAfter(kit, start)).toEqual([0, 1, 3, 7, 15, 23, 31]);
      expect(kit.asked).toHaveLength(setup.noFetch === true ? 0 : 1);
      // 服务起来了：下一次就连上，那句话也收掉。
      kit.reachable = true;
      run(kit, client, 9000);
      expect(client.session.phase).toBe('lobby');
      expect(client.session.hudNet().notice).toBe('');
      expect(client.attempts).toBe(kit.sockets.length);
    }
  });

  it(`状态页说有对战服务：第 ${HANDSHAKE_HINT_AFTER} 次没连上才给那句话，之前不给；进过房间以后再断线不给（那是真的掉线）`, async () => {
    const kit = createVsKit();
    kit.reachable = false;
    kit.playInfo = { vs: true };
    const client = open(kit);
    run(kit, client, 50);
    await settle();
    run(kit, client, 2000);
    expect(kit.sockets).toHaveLength(HANDSHAKE_HINT_AFTER - 1);
    expect(client.session.hudNet().notice).toBe('');
    run(kit, client, 2000);
    expect(kit.sockets).toHaveLength(HANDSHAKE_HINT_AFTER);
    expect(client.session.hudNet()).toMatchObject({ phase: 'connecting', notice: LINK_HINT_TEXT });
    kit.reachable = true;
    run(kit, client, 5000);
    expect(client.session.hudNet()).toMatchObject({ phase: 'lobby', notice: '' });
    kit.reachable = false;
    kit.cut(kit.live!);
    run(kit, client, 20_000);
    expect(client.session.hudNet()).toMatchObject({ phase: 'lost', notice: '' });
  });

  it('连接发出去没人答：5 秒算没连上，照常重连', () => {
    const kit = createVsKit();
    kit.hang = true;
    const start = kit.clock.now;
    const client = open(kit, { fetch: null });
    run(kit, client, CONNECT_TIMEOUT_MS - 200);
    expect(kit.sockets).toHaveLength(1);
    run(kit, client, 1400);
    expect(bornAfter(kit, start)).toEqual([0, 6]);
    expect(kit.sockets[0]!.state).toBe('closed');
    kit.hang = false;
    run(kit, client, 8000);
    expect(client.session.phase).toBe('lobby');
  });

  it('进了房间以后断了：报 lost，1 秒后带着口令连回去还是同一个人；重连的等待重新从 1 秒算', () => {
    const kit = createVsKit();
    const client = open(kit);
    run(kit, client, 200);
    const { you, token } = client.session;
    let start = kit.clock.now;
    kit.cut(kit.live!);
    run(kit, client, 100);
    expect(client.session.phase).toBe('lost');
    run(kit, client, 800);
    expect(kit.sockets).toHaveLength(1);
    run(kit, client, 300);
    expect(kit.sockets).toHaveLength(2);
    expect(JSON.parse(kit.sockets[1]!.sent[0]!)).toMatchObject({ t: 'hello', token });
    expect(client.session.phase).toBe('lobby');
    // 没开打时断开的人房间当场去掉了，带旧口令回来算新人：编号可能变，但口令换成了新的、还在房间里。
    expect(client.session.you).toBeGreaterThanOrEqual(you);
    expect(kit.room.snapshot().players).toHaveLength(1);
    // 又断了，而且这回连不上：还是 1、2、4 秒。
    start = kit.clock.now;
    kit.reachable = false;
    kit.cut(kit.live!);
    run(kit, client, 7500);
    expect(bornAfter(kit, start).slice(2)).toEqual([1, 3, 7]);
    expect(client.session.phase).toBe('lost');
    expect(kit.asked).toEqual([]);
  });

  it('5 秒没收到服务器的任何消息：自己断开重连；旧连接上迟到的消息和“断了”不再转给会话', () => {
    const kit = createVsKit();
    const client = open(kit);
    run(kit, client, 200);
    const old = kit.live!;
    old.muted = true;
    run(kit, client, 4800);
    expect(client.session.phase).toBe('lobby');
    run(kit, client, 400);
    expect(client.session.phase).toBe('lost');
    expect(old.state).toBe('closed');
    expect(kit.reports.some((line) => line.includes('重连') && line.includes('秒没收到'))).toBe(true);
    run(kit, client, 1200);
    expect(kit.sockets).toHaveLength(2);
    expect(client.session.phase).toBe('lobby');
    const { you, token } = client.session;
    // 旧连接这时候才把东西送到：一样都不该起作用。
    old.onmessage?.({ data: JSON.stringify({ t: 'refuse', reason: 'full', text: '满了' }) });
    old.onmessage?.({ data: JSON.stringify({ t: 'welcome', protocol: 1, release: '', you: 7, token: 'stolen', host: false }) });
    old.onerror?.({});
    old.onclose?.({ code: CLOSE_REPLACED });
    expect(client.session).toMatchObject({ phase: 'lobby', you, token, refusedReason: '' });
    run(kit, client, 3000);
    expect(kit.sockets).toHaveLength(2);
  });

  it('被服务器拒绝（版本对不上）：报 refused，不再连', () => {
    const kit = createVsKit();
    const client = open(kit, { build: 'old-build' });
    run(kit, client, 100);
    expect(client.session.phase).toBe('refused');
    expect(client.session.refusedReason).toBe('build');
    expect(client.session.hudNet().notice).not.toBe('');
    run(kit, client, 30_000);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.sockets[0]!.state).toBe('closed');
    expect(kit.asked).toEqual([]);
  });

  it('同一个口令在别处进了房间，这条被顶掉（原因码 4002）：报 refused，不再连（不然两边互相顶个没完）', () => {
    const kit = createVsKit();
    const client = open(kit);
    run(kit, client, 200);
    expect(ROOM_CLOSE.replaced).toBe(CLOSE_REPLACED);
    const thief = kit.raw('另一个窗口', client.session.token);
    run(kit, client, 200);
    expect(thief.last('welcome')).toBeDefined();
    expect(client.session.phase).toBe('refused');
    expect(client.session.refusedReason).toBe(REFUSED_REPLACED);
    expect(client.session.hudNet().notice).not.toBe('');
    run(kit, client, 20_000);
    expect(kit.sockets).toHaveLength(1);
    expect(thief.closed).toBeNull();
  });

  it('close()：关掉连接，以后不再连；房间那头也知道人走了', () => {
    const kit = createVsKit();
    const client = open(kit);
    run(kit, client, 200);
    expect(kit.room.snapshot().players).toHaveLength(1);
    client.close();
    run(kit, client, 20_000);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.sockets[0]!.state).toBe('closed');
    expect(kit.room.snapshot().players).toHaveLength(0);
    expect(client.session.phase).toBe('lost');
    client.close();
  });

  it('页面被切走（画面帧停了，没人调 update()）：每秒照常报平安，房间里的人不会被服务器当成掉线请出去', () => {
    const kit = createVsKit();
    const client = open(kit);
    run(kit, client, 200);
    expect(kit.timers).toBe(1);
    const other = kit.raw('同事');
    expect(kit.room.snapshot().players.map((p) => [p.name, p.host])).toEqual([['阿青', true], ['同事', false]]);
    const pings = () => kit.live!.sent.filter((t) => t.startsWith('{"t":"ping"')).length;
    const before = pings();
    // 切走 30 秒：只有网络和定时器在走。改之前第 10 秒就被服务器按“太久没说话”（4003）断开、从房间里去掉，房主换成同事。
    kit.pump(30 * 60);
    expect(pings() - before).toBeGreaterThanOrEqual(19);
    expect(pings() - before).toBeLessThanOrEqual(31);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.live).toBe(kit.sockets[0]);
    expect(kit.room.snapshot().players.map((p) => [p.name, p.host, p.connected])).toEqual([['阿青', true, true], ['同事', false, true]]);
    expect(kit.reports).toEqual([]);
    // 切回来：还在房间里，还是房主，没有重连过。
    run(kit, client, 500);
    expect(client.session.phase).toBe('lobby');
    expect(client.session.host).toBe(true);
    expect(client.attempts).toBe(1);
    other.leave();
    // 关掉以后定时器也停了。
    client.close();
    expect(kit.timers).toBe(0);
  });

  it('切走的时候服务器真的没动静了：5 秒算掉线照样记着，等画面帧回来才断开重连（切走期间不自己折腾）', () => {
    const kit = createVsKit();
    const client = open(kit);
    run(kit, client, 200);
    kit.live!.muted = true;
    kit.pump(8 * 60);
    expect(kit.sockets).toHaveLength(1);
    expect(client.session.wantsReconnect).toBe(true);
    run(kit, client, 1200);
    expect(kit.sockets).toHaveLength(2);
    expect(client.session.phase).toBe('lobby');
  });

  it('被拒以后定时器不留着；环境里没有定时器（every: null）也照常能用', () => {
    const kit = createVsKit();
    const refused = open(kit, { build: 'someone-elses-build' });
    run(kit, refused, 200);
    expect(refused.session.phase).toBe('refused');
    kit.pump(90);
    expect(kit.timers).toBe(0);
    const plain = open(kit, { every: null });
    run(kit, plain, 200);
    expect(plain.session.phase).toBe('lobby');
    expect(kit.timers).toBe(0);
    plain.close();
  });

  it('页面存着上一次的口令（刷新页面以后）：报到时带上，对局中回来还是自己那个座位；不带就是个新人', () => {
    const kit = createVsKit();
    const first = open(kit);
    run(kit, first, 200);
    first.session.pick('gale');
    run(kit, first, 100);
    first.session.start();
    run(kit, first, 200);
    expect(first.session.phase).toBe('playing');
    const { token, you, seat } = first.session;
    // 刷新页面：旧页面的连接断了，新页面带着存下来的口令进来。
    first.close();
    const back = open(kit, { token });
    run(kit, back, 300);
    expect(JSON.parse(kit.sockets[1]!.sent[0]!)).toMatchObject({ t: 'hello', token });
    expect([back.session.phase, back.session.you, back.session.seat]).toEqual(['playing', you, seat]);
    expect(back.session.replica).not.toBeNull();
    // 对照：不带口令的新页面是个新人，这一局只能等（改之前刷新页面就是这个下场）。
    back.close();
    const stranger = open(kit);
    run(kit, stranger, 300);
    expect(stranger.session.you).not.toBe(you);
    expect(stranger.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: true });
    stranger.close();
  });
});

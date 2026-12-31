/**
 * 整条链路，人来人往：掉线和连回来、过了一分钟才回来、对局中途才进来、房主走了、同一个口令开了两个窗口、规则出错。
 * 一个真的房间接几个真的会话（e2e-harness.ts）；有座位的人的复制品照旧逐条核对。
 * 要快点看到“打完”的地方用“到第 N 步就判定结束”的规则；这里测的都和谁输谁赢无关，所以真人不会倒下（每一步血补满）。别的都是真的。
 */
import { describe, expect, it } from 'vitest';
import type { MatchSim } from '../net-log.ts';
import { ROOM_CLOSE } from '../net-room.ts';
import { CLOSE_REPLACED, REFUSED_REPLACED } from '../net-session.ts';
import { type E2E, type E2EClient, REAL_SIM, createE2E, quickSim, safeSim, scriptedPlayer } from './e2e-harness.ts';

/** 进来一个人，等他进了房间。 */
function enter(h: E2E, name: string): E2EClient {
  const c = h.join(name);
  h.until(() => c.session.phase !== 'connecting', 20, `${name} 进房间`);
  return c;
}

/** names 里的人依次进来、都选职业、第一个人开战；等到每个人手里都有复制品。 */
function startWith(h: E2E, names: string[]): E2EClient[] {
  const all = names.map((name) => enter(h, name));
  for (const c of all) expect(c.session.pick('cleaver')).toBe(true);
  h.frames(3);
  expect(all[0]!.session.start()).toBe(true);
  h.until(() => all.every((c) => c.session.replica !== null && c.session.phase === 'playing'), 20, '开打');
  for (const c of all) c.script = scriptedPlayer();
  return all;
}

const lines = (log: string[]): { k?: string; tick?: number; seat?: number; on?: boolean }[] => log.map((line) => JSON.parse(line) as { k?: string }).filter((l) => !Array.isArray(l));

describe('打着打着掉线', () => {
  it('电脑当步接管；3 秒后连回来还是原来的座位、一份新底稿；过了 60 秒才回来就是新人，等下一局', { timeout: 90_000 }, () => {
    const END = 4500;
    const h = createE2E({ seed: 404, sim: quickSim(END, safeSim(3)) });
    const [a, b, c] = startWith(h, ['甲', '乙', '丙']) as [E2EClient, E2EClient, E2EClient];
    const match = h.match!;
    for (const x of [a, b, c]) x.autoReconnect = false;
    h.frames(300);

    // ── 乙掉线 ──
    const token = b.session.token;
    const you = b.session.you;
    const oldReplica = b.session.replica!;
    const stepsBefore = h.roomSteps;
    expect(match.state.fighters[1]!.isBot).toBe(false);
    const tickBefore = match.state.tick;
    b.drop();
    // 服务器知道的那一刻（过一个 2 毫秒的延迟）就换成电脑打，等不到下一步。
    h.advance(2.5);
    expect(match.state.fighters[1]!.isBot).toBe(true);
    expect(h.roomSteps - stepsBefore).toBeLessThanOrEqual(1);
    const lostAt = match.state.tick;
    h.frames(2);
    expect(b.session.phase).toBe('lost');
    expect(b.session.hudNet().phase).toBe('lost');
    expect(b.session.replica).toBe(oldReplica);
    for (const x of [a, c]) {
      const net = x.session.hudNet();
      expect(net.phase).toBe('playing');
      expect(net.players.map((p) => p.connected)).toEqual([true, false, true]);
      expect(net.notice).toContain('乙');
      expect(net.notice).toContain('掉线');
    }
    // 掉线的这 3 秒：他那个座位不再喂操作（电脑自己打），对局照走，别人的复制品照样逐条对得上。
    h.frames(180);
    expect(match.fed.at(-1)![1]).toBeUndefined();
    expect(match.fed.at(-1)![0]).toBeDefined();
    expect(b.session.phase).toBe('lost');
    expect(b.session.replica!.tick).toBeLessThan(lostAt + 3);

    // ── 3 秒后连回来 ──
    const beginsBefore = h.checks.begins;
    b.connect();
    h.until(() => b.session.phase === 'playing' && b.session.replica !== oldReplica, 20, '乙接回对局');
    expect(match.state.fighters[1]!.isBot).toBe(false);
    expect(match.state.fighters[1]!.goal).toBe('human');
    expect(b.session.you).toBe(you);
    expect(b.session.token).toBe(token);
    expect(b.session.seat).toBe(1);
    expect(b.session.matchId).toBe(match.matchId);
    // 新底稿当场整份核对过（checks.begins 多了一份）；再要一次整份的，之后每条照旧逐条核对。
    expect(h.checks.begins).toBe(beginsBefore + 1);
    expect(match.state.tick - b.session.replica!.tick).toBeLessThan(8);
    const fullBefore = h.checks.full;
    b.fullNext = true;
    h.frames(30);
    expect(h.checks.full).toBeGreaterThan(fullBefore);
    expect(match.state.tick - b.session.replica!.tick).toBeLessThan(8);
    expect(match.fed.at(-1)![1]).toBeDefined();
    expect(a.session.hudNet().players.map((p) => p.connected)).toEqual([true, true, true]);
    expect(a.session.hudNet().notice).toContain('回来');
    // 录像里记着：哪一步交给电脑、哪一步还回来。
    const drivers = lines(h.logs[0]!).filter((l) => l.k === 'bot');
    expect(drivers).toHaveLength(2);
    expect(drivers[0]).toMatchObject({ seat: 1, on: true });
    expect(drivers[0]!.tick).toBeGreaterThanOrEqual(tickBefore);
    expect(drivers[0]!.tick).toBeLessThanOrEqual(tickBefore + 1);
    expect(drivers[1]).toMatchObject({ seat: 1, on: false });
    expect(drivers[1]!.tick! - lostAt).toBeGreaterThan(170);
    expect(drivers[1]!.tick! - lostAt).toBeLessThan(200);

    // ── 丙掉线，一分钟以后才回来 ──
    const oldC = { you: c.session.you, token: c.session.token };
    c.drop();
    h.frames(60 * 60 - 30);
    // 快到一分钟了：名单里还有他（没连着），角色由电脑打。
    expect(a.session.hudNet().players.map((p) => [p.name, p.connected])).toEqual([['甲', true], ['乙', true], ['丙', false]]);
    h.frames(60);
    expect(a.session.hudNet().players.map((p) => p.name)).toEqual(['甲', '乙']);
    expect(match.state.fighters[2]!.isBot).toBe(true);
    c.connect();
    h.until(() => c.session.phase === 'lobby', 20, '丙作为新人进来');
    expect(c.session.you).not.toBe(oldC.you);
    expect(c.session.token).not.toBe(oldC.token);
    // 场上那个角色还叫“丙”，名字被它占着。
    expect(c.session.name).toBe('丙2');
    expect(c.session.seat).toBeNull();
    expect(c.session.replica).toBeNull();
    const waiting = c.session.hudNet();
    expect(waiting).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    expect(waiting.players.map((p) => [p.name, p.self])).toEqual([['甲', false], ['乙', false], ['丙2', true]]);
    expect(c.session.pick('gale')).toBe(false);
    expect(c.session.sendInput({ moveX: 1, moveZ: 0, dash: true, whirlwind: false, interact: false, lootChoice: 'none' }, 0)).toBe(0);
    expect(match.state.fighters[2]!.isBot).toBe(true);
    const ticksBefore = c.got.get('tick') ?? 0;
    h.frames(60);
    expect(c.got.get('tick') ?? 0).toBe(ticksBefore);

    // ── 这一局打完：等着的人也看到“打完了”；房主再来一局，他和别人一样选职业、上场 ──
    h.until(() => a.session.phase === 'ended' && c.session.phase === 'ended', END, '打完');
    expect(c.session.hudNet()).toMatchObject({ phase: 'ended', waiting: false, host: false });
    expect(c.session.over).toEqual(a.session.over);
    expect(a.session.over!.standings.find((s) => s.seat === 2)!.name).toBe('丙');
    expect(c.session.again()).toBe(false);
    h.frames(6);
    expect(a.session.again()).toBe(true);
    h.until(() => c.session.phase === 'lobby', 10, '回到选职业');
    expect(c.session.hudNet().waiting).toBe(false);
    for (const x of [a, b, c]) expect(x.session.pick('gale')).toBe(true);
    h.frames(3);
    expect(a.session.start()).toBe(true);
    h.until(() => c.session.phase === 'playing' && c.session.replica !== null, 20, '第二局开打');
    expect([a, b, c].map((x) => x.session.seat)).toEqual([0, 1, 2]);
    expect(h.match!.state.fighters.slice(0, 3).map((f) => f.name)).toEqual(['甲', '乙', '丙2']);
    h.frames(60);
    expect(c.phases).toEqual(['connecting', 'lobby', 'playing', 'lost', 'lobby', 'ended', 'lobby', 'playing']);
    expect(b.phases).toEqual(['connecting', 'lobby', 'playing', 'lost', 'playing', 'ended', 'lobby', 'playing']);
    expect(h.reports).toEqual([]);
  });

  it('浏览器先发现断线、服务器还不知道：带口令连回来，旧连接被顶掉，座位还是他的', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 405, sim: quickSim(100_000, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    h.frames(120);
    const you = b.session.you;
    b.drop({ silent: true });
    h.frames(30);
    // 服务器还当他连着：没人接管，别人看他也是连着的。
    expect(h.match!.state.fighters[1]!.isBot).toBe(false);
    expect(a.session.hudNet().players[1]!.connected).toBe(true);
    b.connect();
    h.until(() => b.session.phase === 'playing', 20, '乙接回对局');
    expect(b.closes).toEqual([{ code: ROOM_CLOSE.replaced, reason: 'replaced' }]);
    expect(b.session.you).toBe(you);
    expect(b.session.seat).toBe(1);
    expect(b.session.refusedReason).toBe('');
    expect(h.match!.state.fighters[1]!.isBot).toBe(false);
    // 没掉过线（在服务器看来），所以别人没收到“掉线 / 回来”的提示，录像里也没有换人。
    expect(a.session.hudNet().notice).toBe('');
    expect(lines(h.logs[0]!).filter((l) => l.k === 'bot')).toEqual([]);
    h.frames(120);
    expect(h.match!.state.tick - b.session.replica!.tick).toBeLessThan(8);
    expect(b.opens).toBe(2);
  });

  it('同一个口令开了第二个窗口：第一个窗口被顶掉，不再重连（不然两个窗口你顶我、我顶你）', { timeout: 60_000 }, () => {
    expect(CLOSE_REPLACED).toBe(ROOM_CLOSE.replaced);
    const h = createE2E({ seed: 406, sim: quickSim(100_000, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    h.frames(60);
    const twin = h.join('乙', { token: b.session.token });
    h.until(() => twin.session.phase === 'playing', 20, '第二个窗口接上对局');
    expect(twin.session.you).toBe(b.session.you);
    expect(twin.session.seat).toBe(1);
    h.frames(6);
    expect(b.closes).toEqual([{ code: ROOM_CLOSE.replaced, reason: 'replaced' }]);
    expect(b.session.phase).toBe('refused');
    expect(b.session.refusedReason).toBe(REFUSED_REPLACED);
    expect(b.session.hudNet().notice).toContain('另一个窗口');
    // 五秒过去：第一个窗口没有自己连回来，第二个窗口一直好好的。
    twin.script = scriptedPlayer();
    h.frames(300);
    expect(b.opens).toBe(1);
    expect(twin.opens).toBe(1);
    expect(twin.closes).toEqual([]);
    expect(twin.session.phase).toBe('playing');
    expect(a.session.hudNet().players.map((p) => p.connected)).toEqual([true, true]);
    expect(h.match!.state.fighters[1]!.isBot).toBe(false);
  });
});

describe('对局中途才进来的人', () => {
  it('先是“等下一局”；那一局打完就是“打完了”；房主中途走了，打完时房主换成还在的人；下一局他能选职业、上场', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 501, sim: quickSim(900, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    a.autoReconnect = false;
    h.frames(100);
    const d = enter(h, '丁');
    expect(d.phases).toEqual(['connecting', 'lobby']);
    expect(d.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    expect(d.session.hudNet().players.map((p) => [p.name, p.self])).toEqual([['甲', false], ['乙', false], ['丁', true]]);
    expect(d.session.replica).toBeNull();
    expect(d.session.pick('mist')).toBe(false);
    expect(d.session.start()).toBe(false);
    h.frames(100);
    expect(d.got.get('begin')).toBeUndefined();
    expect(d.got.get('tick')).toBeUndefined();
    expect(h.room.snapshot().players.map((p) => [p.name, p.seat])).toEqual([['甲', 0], ['乙', 1], ['丁', null]]);

    // 房主（甲）中途走了，没再回来：对局里的一分钟内房主还是他。
    a.drop();
    h.frames(30);
    expect(b.session.host).toBe(false);
    expect(d.session.hudNet().players.map((p) => [p.name, p.host, p.connected])).toEqual([['甲', true, false], ['乙', false, true], ['丁', false, true]]);

    // 打完：没回来的人去掉，房主换成最早进来而且还在的乙；丁报“打完了”，不再是“等下一局”。
    h.until(() => b.session.phase === 'ended' && d.session.phase === 'ended', 1200, '打完');
    expect(d.session.hudNet()).toMatchObject({ phase: 'ended', waiting: false, host: false });
    expect(d.session.over).toEqual(b.session.over);
    expect(d.session.replica).toBeNull();
    expect(b.session.hudNet()).toMatchObject({ phase: 'ended', host: true });
    expect(b.session.hudNet().players.map((p) => [p.name, p.host])).toEqual([['乙', true], ['丁', false]]);
    expect(d.session.again()).toBe(false);
    expect(b.session.again()).toBe(true);
    h.until(() => d.session.phase === 'lobby' && b.session.phase === 'lobby', 10, '回到选职业');
    expect(d.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: false });
    expect(d.session.pick('mist')).toBe(true);
    expect(b.session.pick('gale')).toBe(true);
    h.frames(3);
    expect(b.session.start()).toBe(true);
    h.until(() => d.session.replica !== null && d.session.phase === 'playing', 20, '第二局开打');
    expect([b.session.seat, d.session.seat]).toEqual([0, 1]);
    expect(h.match!.state.fighters.slice(0, 2).map((f) => [f.name, f.classId])).toEqual([['乙', 'gale'], ['丁', 'mist']]);
    d.script = scriptedPlayer();
    h.frames(120);
    expect(d.phases).toEqual(['connecting', 'lobby', 'ended', 'lobby', 'playing']);
    expect(h.reports).toEqual([]);
  });

  it('场上的人全走了、一分钟都没回来：这一局收掉，等着的人成了房主，自己就能开下一局', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 502, sim: quickSim(1_000_000, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    a.autoReconnect = false;
    b.autoReconnect = false;
    h.frames(60);
    const d = enter(h, '丁');
    expect(d.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    a.drop();
    b.drop();
    h.frames(60 * 60 - 60);
    expect(h.room.snapshot().phase).toBe('playing');
    expect(d.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    h.frames(120);
    expect(h.room.snapshot()).toMatchObject({ phase: 'lobby', matchId: null });
    const net = d.session.hudNet();
    expect(net).toMatchObject({ phase: 'lobby', waiting: false, host: true });
    expect(net.players.map((p) => [p.name, p.host, p.self])).toEqual([['丁', true, true]]);
    expect(net.notice).toContain('回到房间');
    // 录像里这一局记的是中断。
    expect(lines(h.logs[0]!).at(-1)).toMatchObject({ k: 'abort' });
    expect(h.logClosed).toEqual([true]);
    expect(d.session.pick('bloodpact')).toBe(true);
    h.frames(3);
    expect(d.session.start()).toBe(true);
    h.until(() => d.session.replica !== null && d.session.phase === 'playing', 20, '丁自己开了一局');
    expect(d.session.seat).toBe(0);
    expect(h.match!.state.fighters.map((f) => f.isBot)).toEqual([false, true, true, true, true, true, true, true]);
    d.script = scriptedPlayer();
    h.frames(120);
    expect(d.phases).toEqual(['connecting', 'lobby', 'playing']);
    expect(h.reports).toEqual([]);
  });
});

describe('房主走了', () => {
  it('还没开打时走：下一个人当场成为房主，能开战', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 601, sim: quickSim(300, safeSim(3)) });
    const a = enter(h, '甲');
    const b = enter(h, '乙');
    const c = enter(h, '丙');
    a.autoReconnect = false;
    expect([a, b, c].map((x) => x.session.host)).toEqual([true, false, false]);
    expect(b.session.start()).toBe(false);
    a.drop();
    h.frames(3);
    expect([b, c].map((x) => x.session.host)).toEqual([true, false]);
    for (const x of [b, c]) {
      const net = x.session.hudNet();
      expect(net.players.map((p) => [p.name, p.host])).toEqual([['乙', true], ['丙', false]]);
      expect(net.notice).toContain('乙');
      expect(net.notice).toContain('房主');
    }
    expect(c.session.start()).toBe(false);
    expect(b.session.pick('cleaver')).toBe(true);
    h.frames(3);
    expect(b.session.start()).toBe(true);
    h.until(() => c.session.phase === 'playing' && c.session.replica !== null, 20, '开打');
    expect([b.session.seat, c.session.seat]).toEqual([0, 1]);
    // 原来的房主这时再进来：口令早就作废了，是个新人，这一局只能等。
    a.connect();
    h.until(() => a.session.phase === 'lobby', 20, '甲再进来');
    expect(a.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    expect(a.phases).toEqual(['connecting', 'lobby', 'lost', 'lobby']);
  });

  it('对局里走了、一分钟没回来：下一个人成为房主，打完由他点再来一局', { timeout: 60_000 }, () => {
    const END = 4200;
    const h = createE2E({ seed: 602, sim: quickSim(END, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    a.autoReconnect = false;
    h.frames(120);
    a.drop();
    h.frames(60 * 60 - 60);
    // 一分钟以内房主还是甲（对局里也用不着房主）。
    expect(b.session.host).toBe(false);
    expect(b.session.hudNet().players.map((p) => [p.name, p.host, p.connected])).toEqual([['甲', true, false], ['乙', false, true]]);
    h.frames(120);
    expect(b.session.host).toBe(true);
    expect(b.session.hudNet().players.map((p) => [p.name, p.host])).toEqual([['乙', true]]);
    expect(b.session.phase).toBe('playing');
    expect(b.session.again()).toBe(false);
    h.until(() => b.session.phase === 'ended', END, '打完');
    expect(b.session.hudNet()).toMatchObject({ phase: 'ended', host: true });
    expect(b.session.over!.standings.map((s) => s.name)).toContain('甲');
    h.frames(6);
    expect(b.session.again()).toBe(true);
    h.until(() => b.session.phase === 'lobby', 10, '回到选职业');
    expect(b.session.replica).toBeNull();
    expect(b.session.hudNet().players.map((p) => [p.name, p.host, p.ready])).toEqual([['乙', true, false]]);
    expect(b.stats.stalls).toBeLessThanOrEqual(2);
    expect(h.reports).toEqual([]);
  });
});

describe('规则出了错', () => {
  it('这一局收掉，所有人回到选职业，看到一句提示（不带错误原文）；马上能再开一局', { timeout: 60_000 }, () => {
    let failAt = 150;
    const sim: MatchSim = {
      createMatch: REAL_SIM.createMatch,
      stepMatch(state, inputs) {
        if (state.tick === failAt) {
          failAt = -1;
          throw new Error('装作规则出错 secret-detail-123');
        }
        REAL_SIM.stepMatch(state, inputs);
      },
    };
    const h = createE2E({ seed: 701, sim });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    h.until(() => a.session.phase === 'lobby' && b.session.phase === 'lobby', 300, '回到选职业');
    for (const x of [a, b]) {
      expect(x.session.replica).toBeNull();
      expect(x.session.seat).toBeNull();
      const net = x.session.hudNet();
      expect(net.players.map((p) => [p.name, p.classId, p.ready])).toEqual([['甲', null, false], ['乙', null, false]]);
      expect(net.notice).toContain('出了问题');
      expect(net.notice).not.toContain('secret-detail');
      expect(x.closes).toEqual([]);
      expect(x.opens).toBe(1);
    }
    expect(h.reports.map((r) => r[0])).toEqual(['match-aborted']);
    expect(h.reports[0]![1]).toContain('secret-detail-123');
    expect(lines(h.logs[0]!).at(-1)).toMatchObject({ k: 'abort', tick: 150 });
    for (const x of [a, b]) expect(x.session.pick('mist')).toBe(true);
    h.frames(3);
    expect(a.session.start()).toBe(true);
    h.until(() => b.session.phase === 'playing' && b.session.replica !== null, 20, '重新开打');
    h.frames(200);
    expect(h.match!.state.tick).toBeGreaterThan(190);
    expect(a.phases).toEqual(['connecting', 'lobby', 'playing', 'lobby', 'playing']);
  });
});

describe('两头容易对不上的几处', () => {
  it('对局结束的那一瞬间改了窗口形状：还在路上的那条操作带着的新宽高比，下一局照样算数', { timeout: 60_000 }, () => {
    // 延迟调到 40 毫秒：服务器判定“这一局到此为止”的时候，客户端还不知道，手里那条带着新宽高比的操作要晚几十毫秒才到。
    const h = createE2E({ seed: 801, sim: quickSim(240, safeSim(3)), down: { latencyMs: 40 }, up: { latencyMs: 40 } });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    h.until(() => h.match!.afterEnd >= 179, 600, '快打完');
    expect(h.room.snapshot().phase).toBe('playing');
    a.session.setAspect(2.4);
    const sent = a.stats.sent;
    h.until(() => a.stats.sent > sent, 3, '带着新宽高比的那条操作发出去');
    // 30 毫秒以后：房间已经打完了，那条操作还在路上（要 40 毫秒）。
    h.advance(30);
    expect(h.room.snapshot().phase).toBe('ended');
    h.until(() => a.session.phase === 'ended' && b.session.phase === 'ended', 30, '打完');
    h.frames(6);
    expect(a.session.again()).toBe(true);
    h.until(() => a.session.phase === 'lobby' && b.session.phase === 'lobby', 20, '回到选职业');
    for (const x of [a, b]) expect(x.session.pick('gale')).toBe(true);
    h.frames(8);
    expect(a.session.start()).toBe(true);
    h.until(() => a.session.replica !== null && b.session.replica !== null, 30, '第二局开打');
    // 第二局里甲再没报过宽高比（会话以为服务器早就知道了）。
    const begins = h.checks.begins;
    expect(begins).toBe(4);
    const near = h.checks.nearMonsters;
    // 这里的逐条核对是按 2.4 的视野给甲算的：房间要是还按旧的 16:9 发，两边视野里的怪对不上，当场抛错。
    h.frames(200);
    expect(h.checks.nearMonsters).toBeGreaterThan(near + 1000);
    expect(a.session.replica!.tick).toBeGreaterThan(150);
  });

  it('名字特别长（几百个字）：照样进得了门，名字被截短', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 802 });
    const c = h.join('很长的名字'.repeat(200));
    h.until(() => c.session.phase === 'lobby', 20, '进房间');
    expect(c.session.refusedReason).toBe('');
    expect(c.session.name).toBe('很长的名字很长的');
  });

  it('一下子发了一百多条操作（卡了一下以后补帧）：被服务器请出去，自己带口令连回来，座位还在', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 803, sim: quickSim(100_000, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    h.frames(120);
    const you = b.session.you;
    for (let i = 0; i < 130; i++) b.session.sendInput({ moveX: 0, moveZ: 1, dash: false, whirlwind: false, interact: false, lootChoice: 'none' }, 0);
    h.frames(3);
    expect(b.closes).toEqual([{ code: ROOM_CLOSE.refused, reason: 'flood' }]);
    // 不算“进不去”：是掉线，照常重连；那句提示留在界面上几秒。
    expect(b.session.phase).toBe('lost');
    expect(b.session.refusedReason).toBe('');
    expect(b.session.hudNet().notice).toContain('太多太快');
    expect(h.match!.state.fighters[1]!.isBot).toBe(true);
    h.until(() => b.session.phase === 'playing', 90, '乙自己连回来');
    expect(b.opens).toBe(2);
    expect(b.session.you).toBe(you);
    expect(b.session.seat).toBe(1);
    expect(h.match!.state.fighters[1]!.isBot).toBe(false);
    h.frames(120);
    expect(h.match!.state.tick - b.session.replica!.tick).toBeLessThan(8);
    expect(a.closes).toEqual([]);
  });

  it('服务要停（换版本）：对局记成中断，所有连接被关；一秒后各自连回来，是一间空房间里的新人，能再开一局', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 804, sim: quickSim(100_000, safeSim(3)) });
    const [a, b] = startWith(h, ['甲', '乙']) as [E2EClient, E2EClient];
    h.frames(120);
    h.room.shutdown();
    h.frames(3);
    for (const x of [a, b]) {
      expect(x.closes).toEqual([{ code: ROOM_CLOSE.shutdown, reason: 'shutdown' }]);
      expect(x.session.phase).toBe('lost');
    }
    expect(lines(h.logs[0]!).at(-1)).toMatchObject({ k: 'abort' });
    expect(h.room.snapshot()).toMatchObject({ phase: 'lobby', players: [], connections: 0 });
    h.until(() => a.session.phase === 'lobby' && b.session.phase === 'lobby', 90, '连回来');
    for (const x of [a, b]) {
      expect(x.session.replica).toBeNull();
      expect(x.session.hudNet()).toMatchObject({ phase: 'lobby', waiting: false });
      expect(x.opens).toBe(2);
    }
    const host = a.session.host ? a : b;
    expect([a.session.host, b.session.host].filter(Boolean)).toHaveLength(1);
    for (const x of [a, b]) expect(x.session.pick('cleaver')).toBe(true);
    h.frames(3);
    expect(host.session.start()).toBe(true);
    h.until(() => a.session.phase === 'playing' && b.session.phase === 'playing', 20, '再开一局');
    expect(a.phases).toEqual(['connecting', 'lobby', 'playing', 'lost', 'lobby', 'playing']);
  });
});

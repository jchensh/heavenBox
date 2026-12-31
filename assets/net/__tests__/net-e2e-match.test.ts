/**
 * 整条链路，第一条：三个真人加五个电脑，延迟 2 毫秒，一个真的房间接三个真的会话，从进门一直走到第二局开打。
 *   进门（起名、重名）→ 选职业（改主意、有人不选）→ 房主开战 → 照着自己的复制品玩（走向怪、冲刺、放 Q、捡装备、在对比窗口里做选择）
 *   → 打完（over、名次）→ 房主再来一局 → 重新选职业 → 第二局开打。
 * 从头到尾每一帧、每个人：会话打上去的每一条补丁，复制品都等于服务器照定义给这个人算的那一份（e2e-harness.ts 里逐条核对，
 * 对不上当场抛错）。
 * 真打完一局要十来分钟的对局时间，这里用“到第 2700 步就判定结束”的规则（规则本身还是真的）；打到自然结束的一整局在 net-e2e-full.test.ts。
 */
import { describe, expect, it } from 'vitest';
import type { ClassId } from '../../sim/types.ts';
import { type E2EClient, createE2E, quickSim, scriptedPlayer } from './e2e-harness.ts';

const END_TICK = 2700;

describe('三个真人加电脑：进门 → 开战 → 打完 → 再来一局', () => {
  it('两头接起来整套走得通，复制品每一帧都等于服务器给他算的那一份', { timeout: 90_000 }, () => {
    const h = createE2E({ seed: 31, sim: quickSim(END_TICK) });

    // ── 进门 ──
    const a = h.join('甲');
    expect(a.session.phase).toBe('connecting');
    h.frames(3);
    expect(a.session.phase).toBe('lobby');
    expect(a.session.host).toBe(true);
    const b = h.join('  乙\u200b ');
    const c = h.join('甲');
    h.frames(6);
    const all: E2EClient[] = [a, b, c];
    // 名字是服务器收拾过的：去掉看不见的字和首尾空白；重名的在后面加 2。
    expect(all.map((x) => x.session.name)).toEqual(['甲', '乙', '甲2']);
    for (const x of all) {
      const net = x.session.hudNet();
      expect(net.phase).toBe('lobby');
      expect(net.waiting).toBe(false);
      expect(net.players.map((p) => [p.name, p.host, p.self, p.ready, p.connected])).toEqual([
        ['甲', true, x === a, false, true],
        ['乙', false, x === b, false, true],
        ['甲2', false, x === c, false, true],
      ]);
      expect(net.host).toBe(x === a);
      expect(net.pingMs).toBeGreaterThanOrEqual(0);
      expect(net.pingMs).toBeLessThanOrEqual(10);
      expect(x.session.token).toMatch(/^[0-9a-f]{48}$/);
    }
    expect(new Set(all.map((x) => x.session.token)).size).toBe(3);

    // ── 选职业：甲选血契；乙先选逐风又改成雾影；丙不选 ──
    expect(a.session.pick('bloodpact')).toBe(true);
    expect(b.session.pick('gale')).toBe(true);
    h.frames(3);
    expect(b.session.pick('mist')).toBe(true);
    // 不是房主的人点不了开战；房主自己还没准备时服务器不认。
    expect(b.session.start()).toBe(false);
    h.frames(3);
    expect(c.session.hudNet().players.map((p) => [p.classId, p.ready])).toEqual([['bloodpact', true], ['mist', true], [null, false]]);
    expect(h.room.snapshot().phase).toBe('lobby');

    // ── 开战 ──
    expect(a.session.start()).toBe(true);
    h.frames(4);
    const first = h.match!;
    expect(h.room.snapshot().phase).toBe('playing');
    for (const [seat, x] of all.entries()) {
      expect(x.session.phase).toBe('playing');
      expect(x.session.seat).toBe(seat);
      expect(x.session.matchId).toBe(first.matchId);
      expect(x.session.replica).not.toBeNull();
      expect(x.session.focus).toBe(seat);
      expect(x.session.over).toBeNull();
    }
    // 服务器上：真人按进房间的先后坐 0、1、2 号，名字和职业是房间里的；没选的那个人随机分到一个；其余是电脑。
    expect(first.state.fighters.map((f) => f.name).slice(0, 3)).toEqual(['甲', '乙', '甲2']);
    expect(first.state.fighters.map((f) => f.isBot)).toEqual([false, false, false, true, true, true, true, true]);
    expect(first.state.fighters[0]!.classId).toBe('bloodpact');
    expect(first.state.fighters[1]!.classId).toBe('mist');
    const dealt = first.state.fighters[2]!.classId;
    expect(dealt).not.toBeNull();
    expect(a.session.hudNet().players.map((p) => [p.classId, p.ready])).toEqual([['bloodpact', true], ['mist', true], [dealt, false]]);
    // 对局编号不是种子。
    expect(first.matchId).not.toBe(h.header(0).options.seed);
    expect(a.session.replica!.seed).toBe(first.matchId);

    // ── 打：三个人都照着自己的复制品玩 ──
    // 顺带记下对局还在打的时候，每个人的镜头跟过谁。
    const watched = all.map(() => new Set<number>());
    all.forEach((x, i) => {
      const play = scriptedPlayer();
      x.script = (client) => {
        if (client.session.replica?.phase === 'running') watched[i]!.add(client.session.focus);
        return play(client);
      };
    });
    const spawn = first.state.fighters.slice(0, 3).map((f) => [f.x, f.z]);
    h.until(() => all.every((x) => x.session.phase === 'ended'), END_TICK + 400, '三个人都看到打完');
    // “打完了”的消息到的时候，会话的队列里还排着最后两三条补丁：接着每帧照打，几帧以后才是最后的样子。
    expect(all.some((x) => x.session.queued > 0)).toBe(true);
    h.frames(6);
    for (const x of all) expect(x.session.queued).toBe(0);

    // 逐帧核对真的做了：每人每一步一条，隔一阵整份一遍，三份底稿。
    const ticksEach = END_TICK + 180;
    expect(h.checks.ticks).toBe(ticksEach * 3);
    expect(h.checks.begins).toBe(3);
    expect(h.checks.full).toBeGreaterThan(150);
    expect(h.checks.nearMonsters).toBeGreaterThan(50_000);
    for (const x of all) {
      expect(x.stats.applied).toBe(ticksEach);
      expect(x.got.get('tick')).toBe(ticksEach);
      expect(x.stats.stalls).toBe(0);
      expect(x.stats.queueMax).toBeLessThanOrEqual(4);
      expect(x.opens).toBe(1);
      expect(x.closes).toEqual([]);
    }

    // 操作真的起了作用（服务器上的账）：人走开了；打死了怪；冲刺、放 Q；开了对比窗口，替换过也分解过。
    const count = (key: string): number => first.events.get(key) ?? 0;
    const sum = (type: string): number => count(`${type}@0`) + count(`${type}@1`) + count(`${type}@2`);
    for (let seat = 0; seat < 3; seat++) {
      const f = first.state.fighters[seat]!;
      expect(Math.hypot(f.x - spawn[seat]![0]!, f.z - spawn[seat]![1]!)).toBeGreaterThan(5);
    }
    expect(sum('monster-death')).toBeGreaterThan(10);
    expect(sum('loot-open')).toBeGreaterThan(2);
    // 镜头：活着的人一直跟着自己；中途倒下的人（这一局有没有、是谁，看规则的数值）换到了别人身上接着看。
    for (let seat = 0; seat < 3; seat++) {
      const fell = !first.state.fighters[seat]!.alive;
      expect(count(`fighter-death@${seat}`)).toBe(fell ? 1 : 0);
      expect(all[seat]!.session.replica!.fighters[seat]!.alive).toBe(!fell);
      if (fell) expect(watched[seat]!.size).toBeGreaterThan(1);
      else expect([...watched[seat]!]).toEqual([seat]);
    }
    expect(sum('dash')).toBeGreaterThan(2);
    expect(sum('cast-start') + sum('whirlwind')).toBeGreaterThan(5);
    expect(sum('loot-replace')).toBeGreaterThan(0);
    expect(sum('loot-dismantle')).toBeGreaterThan(0);
    // 窗口里的选择是带着“哪一件”的编号过了服务器的核对才喂给规则的。
    const choices = first.fed.reduce((n, row) => n + row.slice(0, 3).filter((input) => input !== undefined && input.lootChoice !== 'none').length, 0);
    expect(choices).toBeGreaterThanOrEqual(sum('loot-replace'));
    expect(choices).toBeGreaterThan(0);
    // 只给当事人的事件一条没少：每个人收到的“自己开了窗口 / 换上了 / 分解了”和服务器上发生的次数一样。
    for (const [seat, x] of all.entries()) {
      for (const type of ['loot-open', 'loot-replace', 'loot-dismantle', 'loot-close', 'dash', 'cast-start']) {
        expect(x.seen.get(`${type}@${seat}`) ?? 0, `${seat} 号的 ${type}`).toBe(count(`${type}@${seat}`));
      }
    }

    // ── 打完 ──
    const over = a.session.over!;
    expect(over.matchId).toBe(first.matchId);
    expect(over.tick).toBe(END_TICK);
    expect(over.standings.map((s) => s.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(over.standings[0]!.seat).toBe(over.winnerSeat);
    expect(over.standings.map((s) => s.seat).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const s of over.standings) expect(s.name).toBe(first.state.fighters[s.seat]!.name);
    for (const x of all) {
      expect(x.session.over).toEqual(over);
      const r = x.session.replica!;
      expect(r.tick).toBe(END_TICK);
      expect(r.phase).toBe('finished');
      expect(r.winnerId).toBe(over.winnerSeat);
      // 结束后的那 3 秒里镜头转到了冠军身上。
      expect(x.session.focus).toBe(over.winnerSeat);
      expect(x.session.lastAck).toBeGreaterThan(END_TICK - 20);
      // 打完以后不再发操作。
      expect(x.session.sendInput({ moveX: 1, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' }, 0)).toBe(0);
      const net = x.session.hudNet();
      expect(net.phase).toBe('ended');
      expect(net.host).toBe(x === a);
    }
    expect(h.logClosed).toEqual([true]);
    expect(JSON.parse(h.logs[0]!.at(-1)!)).toMatchObject({ k: 'end', tick: END_TICK, winnerSeat: over.winnerSeat });

    // ── 再来一局：只有房主能点 ──
    expect(b.session.again()).toBe(false);
    expect(a.session.again()).toBe(true);
    h.frames(3);
    for (const x of all) {
      expect(x.session.phase).toBe('lobby');
      expect(x.session.replica).toBeNull();
      expect(x.session.seat).toBeNull();
      expect(x.session.over).toBeNull();
      expect(x.session.hudNet().players.map((p) => [p.name, p.classId, p.ready])).toEqual([['甲', null, false], ['乙', null, false], ['甲2', null, false]]);
    }

    // ── 第二局：重新选，这次三个人都选，而且和上一局不一样 ──
    const picks: ClassId[] = ['cleaver', 'gale', 'mist'];
    all.forEach((x, i) => expect(x.session.pick(picks[i]!)).toBe(true));
    h.frames(3);
    expect(a.session.start()).toBe(true);
    h.frames(120);
    const second = h.match!;
    expect(h.matches.length).toBe(2);
    expect(second.matchId).not.toBe(first.matchId);
    expect(second.state.fighters.slice(0, 3).map((f) => f.classId)).toEqual(picks);
    for (const [seat, x] of all.entries()) {
      expect(x.session.phase).toBe('playing');
      expect(x.session.matchId).toBe(second.matchId);
      expect(x.session.seat).toBe(seat);
      expect(x.session.over).toBeNull();
      expect(x.session.replica!.tick).toBeGreaterThan(100);
      expect(x.session.replica!.tick).toBeLessThanOrEqual(second.state.tick);
      expect(x.session.replica!.fighters[seat]!.classId).toBe(picks[seat]);
      // 界面认“新的一局”靠的就是这一串：选职业和对局之间来回切，中间没有别的。
      expect(x.phases).toEqual(['connecting', 'lobby', 'playing', 'ended', 'lobby', 'playing']);
      expect(x.opens).toBe(1);
    }
    expect(h.checks.begins).toBe(6);
    expect(h.checks.ticks).toBeGreaterThan(ticksEach * 3 + 300);
    expect(h.reports).toEqual([]);
  });
});

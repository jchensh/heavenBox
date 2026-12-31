/**
 * 整局：八个真人（假客户端，照脚本边走边按键）从进门、选职业、开战一直打到 over，中途有人掉线又回来、有人掉线不回来。
 * 用的是真的规则，表是假的（一步一步往前拨，所以几分钟的一局十来秒跑完）。
 * 顺带查三件事：
 *  - 保密：整局发给每个人的每一个字节里，都没有种子、密钥的任何一段、别人的口令；
 *  - 复制品：两个客户端全程照着 begin / tick 维护复制品，没有一条补丁打不上；
 *  - 录像：整局的录像原样重放，每个指纹、最后的名次都对得上。
 */
import { describe, expect, it } from 'vitest';
import type { FighterInput } from '../../sim/types.ts';
import { replayLog } from '../net-log.ts';
import { type FakeClient, REAL_SIM, STEP_MS, createHarness } from './net-room-harness.ts';

const NAMES = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];
const PICKS = ['cleaver', 'bloodpact', 'gale', 'mist', 'cleaver', null, 'gale', null];
const ASPECTS = [16 / 9, 2.4, 16 / 10, 21 / 9, 4 / 3, 16 / 9, 1, 2];

/** 脚本：绕着圈走，每 20 步换一次方向；隔一会儿按冲刺、技能、拾取。 */
function act(seat: number, n: number): Partial<FighterInput> {
  const angle = Math.floor(n / 20) * 0.1 + seat;
  return { moveX: Math.sin(angle), moveZ: Math.cos(angle), dash: n % 431 === 17 + seat, whirlwind: n % 307 === 5 + seat * 3, interact: n % 37 === seat };
}

describe('八个真人打完一整局', () => {
  it('进门 → 选职业 → 开战 → 打到 over → 再来一局；保密、复制品、录像重放都过', { timeout: 120_000 }, () => {
    const h = createHarness({ seed: 8088 });
    const clients: FakeClient[] = [];
    for (let i = 0; i < 8; i++) {
      // 0 号和 5 号全程维护复制品；别人只数字节（省时间）。
      h.track = i === 0 || i === 5;
      const c = h.join(NAMES[i]!, { aspect: ASPECTS[i] });
      c.keep = false;
      clients.push(c);
    }
    h.track = true;
    clients.forEach((c, i) => PICKS[i] !== null && c.send({ t: 'pick', classId: PICKS[i] }));
    clients[0]!.send({ t: 'start' });
    expect(h.room.snapshot().phase).toBe('playing');
    for (const [seat, c] of clients.entries()) expect(c.last('begin')).toMatchObject({ seat, tick: 0 });
    // 种子 1 个、密钥 8 段（各两种写法）、口令 8 个，都登记上了。
    expect(h.secrets.filter((s) => s.owner === null)).toHaveLength(2 + 1 + 16);
    expect(h.secrets.filter((s) => s.owner !== null)).toHaveLength(8);
    for (const s of h.secrets) expect(s.text.length).toBeGreaterThanOrEqual(8);

    // 6 号第 300 步掉线、第 900 步带口令回来；7 号第 500 步掉线，再也不回来（60 秒后被去掉）。
    let seat6 = clients[6]!;
    let steps = 0;
    while (h.room.snapshot().phase === 'playing' && steps < 60_000) {
      if (steps === 300) seat6.leave();
      if (steps === 500) clients[7]!.leave();
      if (steps === 900) {
        seat6 = h.join('庚', { token: clients[6]!.token, aspect: 2.4 });
        seat6.keep = false;
        expect(seat6.last('begin')).toMatchObject({ seat: 6 });
      }
      for (let i = 0; i < 6; i++) clients[i]!.input(act(i, steps));
      if (steps < 300 || steps >= 900) seat6.input(act(6, steps));
      if (steps < 500) clients[7]!.input(act(7, steps));
      h.time += STEP_MS;
      expect(h.room.pump()).toBe(1);
      steps++;
    }
    expect(h.room.snapshot().phase).toBe('ended');
    expect(h.reports).toEqual([]);

    // over：还在房间里的人都收到了同一份；名次 1～8 各一个。
    const over = clients[0]!.last('over')!;
    const still = [...clients.slice(0, 6), seat6];
    for (const c of still) {
      expect(c.last('over')).toEqual(over);
      expect(c.messages.slice(-2).map((m) => m.t)).toEqual(['over', 'room']);
      expect(c.problems).toEqual([]);
      expect(c.closed).toBeNull();
    }
    expect(over.tick).toBe(steps - 180);
    expect(over.standings.map((s) => s.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(over.standings[0]!.seat).toBe(over.winnerSeat);
    expect(over.standings.map((s) => s.seat).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(over.standings.filter((s) => s.seat < 8).map((s) => s.name).sort()).toEqual([...NAMES].sort());
    expect(clients[0]!.last('room')!.players.map((p) => [p.name, p.seat, p.connected])).toEqual(
      NAMES.slice(0, 7).map((name, seat) => [name, seat, true]),
    );

    // 每走一步每人一条 tick，一条不多一条不少。
    for (let i = 0; i < 6; i++) expect(clients[i]!.ticks).toBe(steps);
    expect(clients[6]!.ticks).toBe(300);
    expect(seat6.ticks).toBe(steps - 900);
    expect(clients[7]!.ticks).toBe(500);
    for (let i = 0; i < 6; i++) expect(clients[i]!.ack).toBe(steps);

    // 复制品：两个全程跟着的，和中途回来的那个，都停在同一个结局上。
    for (const c of [clients[0]!, clients[5]!, seat6]) {
      expect(c.replica!.tick).toBe(over.tick);
      expect(c.replica!.phase).toBe('finished');
      expect(c.replica!.winnerId).toBe(over.winnerSeat);
      expect(c.replica!.fighters.map((f) => f.rank)).toEqual(over.standings.slice().sort((a, b) => a.seat - b.seat).map((s) => s.rank));
    }

    // 保密：整局下来一处都没搜到。
    expect(h.leaks).toEqual([]);
    const bytes = clients.reduce((sum, c) => sum + c.bytes, 0) + seat6.bytes;
    expect(bytes).toBeGreaterThan(5_000_000);

    // 录像：关好了，原样重放，全都对得上。
    expect(h.closed).toEqual([true]);
    const log = h.logs[0]!;
    const drivers = log.map((line) => JSON.parse(line) as { k?: string }).filter((l) => l.k === 'bot');
    expect(drivers).toEqual([
      { k: 'bot', tick: 300, seat: 6, on: true },
      { k: 'bot', tick: 500, seat: 7, on: true },
      { k: 'bot', tick: 900, seat: 6, on: false },
    ]);
    const replay = replayLog(log, REAL_SIM);
    expect(replay.problem).toBeNull();
    expect(replay).toMatchObject({ ok: true, complete: true, firstMismatchTick: null, ticks: over.tick, aborted: null });
    expect(replay.checked).toBe(Math.floor(over.tick / 600) + 1);
    expect(replay.standings).toEqual(over.standings);
    expect(replay.seats).toHaveLength(8);
    expect(replay.seats.map((s) => s.name)).toEqual(NAMES);
    expect(replay.seats[6]!.botTicks).toBeGreaterThan(0);
    expect(replay.seats[6]!.botTicks).toBeLessThanOrEqual(600);
    for (const s of replay.seats.slice(0, 6)) {
      expect(s.ticks).toBeGreaterThan(600);
      expect(s.botTicks).toBe(0);
      expect(s.moveShare).toBe(1);
      expect(s.presses).toBeGreaterThan(0);
      // 脚本每 20 步换一次方向：每秒 3 次。
      expect(s.turnsPerSecond).toBeGreaterThan(2.8);
      expect(s.turnsPerSecond).toBeLessThanOrEqual(3.05);
    }

    // 再来一局：回到选职业，只剩还连着的七个人。
    clients[0]!.send({ t: 'again' });
    expect(seat6.last('room')).toMatchObject({ phase: 'lobby' });
    expect(seat6.last('room')!.players.map((p) => [p.name, p.seat, p.ready])).toEqual(NAMES.slice(0, 7).map((name) => [name, null, false]));
  });
});

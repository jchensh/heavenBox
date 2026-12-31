/**
 * 整条链路，八个真人打完一整局：一个真的房间接八个真的会话，用真的规则打到自然结束（不是“到点就算完”）。
 * 表是假的，一分多钟的一局几秒跑完。中途 6 号掉线、一秒后自己连回来。
 * 要看的：
 *  - 打得完；八个人收到的 over 是同一份，名次齐全，各人的复制品停在同一个结局上；
 *  - 全程每个人每一条补丁，复制品都等于服务器给他算的那一份（e2e-harness.ts 逐条核对）；
 *  - 保密：发给八个人的每一个字节里，都没有种子、密钥的任何一段、别人的口令；
 *  - 录像：原样重放一遍，每个指纹、最后的名次都对得上。
 */
import { describe, expect, it } from 'vitest';
import type { ClassId } from '../../sim/types.ts';
import { replayLog } from '../net-log.ts';
import { type E2EClient, type FrameInput, REAL_SIM, createE2E } from './e2e-harness.ts';

const NAMES = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];
const PICKS: (ClassId | null)[] = ['cleaver', 'bloodpact', 'gale', 'mist', 'cleaver', null, 'gale', null];
const ASPECTS = [16 / 9, 2.4, 16 / 10, 21 / 9, 4 / 3, 16 / 9, 1, 2];

/**
 * 脚本：只看自己的复制品，朝最近的还活着的人走过去打（普攻是自动的），路远冲刺、到跟前放 Q；
 * 脚边有遗物、对手又不在跟前就捡，对比窗口开着就站住、过了防误触的那一小会儿就选。
 * 八个人这样互相找着打，一两分钟就剩最后一个——一整局打到自然结束，又不用跑十几分钟的对局时间。
 */
function brawler(seat: number): (client: E2EClient) => FrameInput | null {
  return (client) => {
    const r = client.session.replica;
    if (r === null) return null;
    const n = client.frame;
    const me = r.fighters[seat]!;
    if (!me.alive) return { input: { moveX: 0, moveZ: 0 } };
    if (me.looting !== null) {
      const uid = me.looting.itemUid;
      return { input: { moveX: 0, moveZ: 0, lootChoice: r.tick >= me.looting.decideTick + 2 ? (uid % 2 === 0 ? 'dismantle' : 'replace') : 'none' }, lootUid: uid };
    }
    let foeX = 0;
    let foeZ = 0;
    let distance = Infinity;
    for (const f of r.fighters) {
      if (!f.alive || f.id === seat) continue;
      const d = Math.hypot(f.x - me.x, f.z - me.z);
      if (d < distance) {
        distance = d;
        foeX = f.x;
        foeZ = f.z;
      }
    }
    if (distance === Infinity) return { input: { moveX: 0, moveZ: 0 } };
    if (distance > 6) for (const bag of r.bags) if (bag.alive && Math.hypot(bag.x - me.x, bag.z - me.z) < 2.5) return { input: { moveX: 0, moveZ: 0, interact: n % 5 === 0 } };
    if (distance <= 1.6) return { input: { moveX: 0, moveZ: 0, whirlwind: n % 30 === 0 } };
    return { input: { moveX: (foeX - me.x) / distance, moveZ: (foeZ - me.z) / distance, dash: distance > 9 && n % 97 === seat, whirlwind: distance < 5 && n % 30 === 0 } };
  };
}

describe('八个真人打完一整局', () => {
  it('打得完，八个人看到的是同一个结局；逐条核对、保密、录像重放都过', { timeout: 180_000 }, () => {
    const h = createE2E({ seed: 8088, secrecy: true });
    const all: E2EClient[] = [];
    for (let i = 0; i < 8; i++) {
      const c = h.join(NAMES[i]!, { aspect: ASPECTS[i]! });
      h.until(() => c.session.phase === 'lobby', 20, `${NAMES[i]} 进房间`);
      all.push(c);
    }
    all.forEach((c, i) => PICKS[i] !== null && expect(c.session.pick(PICKS[i]!)).toBe(true));
    h.frames(3);
    expect(all[0]!.session.start()).toBe(true);
    h.until(() => all.every((c) => c.session.phase === 'playing' && c.session.replica !== null), 20, '开打');
    const match = h.match!;
    expect(match.state.fighters.map((f) => f.isBot)).toEqual([false, false, false, false, false, false, false, false]);
    expect(match.state.fighters.map((f) => f.name)).toEqual(NAMES);
    all.forEach((c, seat) => {
      expect(c.session.seat).toBe(seat);
      c.script = brawler(seat);
    });
    // 种子 1 个（两种写法）、密钥整段 + 8 段（各两种写法）、口令 8 个，都登记上了。
    expect(h.secretCount).toBe(2 + 1 + 16 + 8);

    // 6 号在第 300 帧掉线，一秒后自己连回来（带口令，拿回座位）。
    h.frames(300);
    all[6]!.drop();
    h.frames(30);
    expect(match.state.fighters[6]!.isBot).toBe(true);
    h.until(() => all[6]!.session.phase === 'playing' && all[6]!.opens === 2, 120, '6 号连回来');
    expect(match.state.fighters[6]!.isBot).toBe(false);

    const frames = h.until(() => all.every((c) => c.session.phase === 'ended'), 20_000, '打完');
    h.frames(6);
    expect(frames).toBeGreaterThan(600);
    expect(h.room.snapshot().phase).toBe('ended');
    expect(h.reports).toEqual([]);

    // over：八个人收到的是同一份；名次 1～8 各一个；冠军是活到最后的那个。
    const over = all[0]!.session.over!;
    expect(over.matchId).toBe(match.matchId);
    expect(over.tick).toBe(match.state.tick);
    expect(over.standings.map((s) => s.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(over.standings[0]!.seat).toBe(over.winnerSeat);
    expect(over.standings.map((s) => s.name).sort()).toEqual([...NAMES].sort());
    expect(match.state.phase).toBe('finished');
    expect(match.afterEnd).toBe(180);
    for (const [seat, c] of all.entries()) {
      expect(c.session.over).toEqual(over);
      const r = c.session.replica!;
      expect(r.tick).toBe(over.tick);
      expect(r.phase).toBe('finished');
      expect(r.winnerId).toBe(over.winnerSeat);
      expect(r.fighters.map((f) => f.rank)).toEqual(match.state.fighters.map((f) => f.rank));
      expect(r.fighters.map((f) => f.alive)).toEqual(match.state.fighters.map((f) => f.alive));
      expect(c.session.focus).toBe(over.winnerSeat);
      expect(c.session.queued).toBe(0);
      expect(c.closes).toEqual([]);
      expect(c.opens).toBe(seat === 6 ? 2 : 1);
      // 每一步一条补丁，一条没少（6 号少的是掉线那一秒多）。
      if (seat !== 6) expect(c.stats.applied).toBe(over.tick + 180);
      else expect(over.tick + 180 - c.stats.applied).toBeLessThan(120);
      expect(c.stats.stalls).toBeLessThanOrEqual(1);
    }
    // 逐条核对的账：每个人打上去的每一条都比过。
    expect(h.checks.ticks).toBe(all.reduce((n, c) => n + c.stats.applied, 0));
    expect(h.checks.begins).toBe(9);
    expect(h.checks.full).toBeGreaterThan(200);

    // 保密：整局下来一处都没搜到。
    expect(h.leaks).toEqual([]);
    const bytes = all.reduce((n, c) => n + c.bytes, 0);
    expect(bytes).toBeGreaterThan(3_000_000);

    // 录像：关好了；里面记着 6 号交给电脑又还回来；原样重放，全都对得上。
    expect(h.logClosed).toEqual([true]);
    const log = h.logs[0]!;
    const drivers = log.map((line) => JSON.parse(line) as { k?: string; seat?: number; on?: boolean }).filter((l) => l.k === 'bot');
    expect(drivers.map((d) => [d.seat, d.on])).toEqual([[6, true], [6, false]]);
    const replay = replayLog(log, REAL_SIM);
    expect(replay.problem).toBeNull();
    expect(replay).toMatchObject({ ok: true, complete: true, firstMismatchTick: null, ticks: over.tick, aborted: null });
    expect(replay.checked).toBe(Math.floor(over.tick / 600) + 1);
    expect(replay.standings).toEqual(over.standings);
    expect(replay.seats.map((s) => s.name)).toEqual(NAMES);
    expect(replay.seats[6]!.botTicks).toBeGreaterThan(30);
    expect(replay.seats[6]!.botTicks).toBeLessThan(150);
    for (const s of replay.seats.filter((_, seat) => seat !== 6)) expect(s.botTicks).toBe(0);
    console.log(`[e2e 量数] 八个真人一整局：${over.tick} 步（${Math.round(over.tick / 60)} 秒的对局），发出去 ${(bytes / 1e6).toFixed(1)} MB，逐条核对 ${h.checks.ticks} 条、整份 ${h.checks.full} 次，录像 ${log.length} 行、核对了 ${replay.checked} 个指纹`);
  });
});

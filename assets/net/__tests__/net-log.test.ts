/**
 * 录像（net-log.ts）：每一行长什么样、怎么重放、被改过查不查得出来。
 *  - 前半：直接用 createMatchLog 记几行，逐行对格式；
 *  - 后半：用房间真的录一局（两个真人照脚本走，中途一个人掉线又回来），原样重放必须全对；
 *    然后分别改一条操作、删掉一行“换人”、改密钥、改指纹……重放必须说对不上，而且说得出是哪一步。
 *    “房间每一步都搅了随机数”也是靠这个证明的：重放时每一步都用录像里的密钥搅，房间哪一步漏了，指纹就对不上。
 */
import { describe, expect, it } from 'vitest';
import { createMatch, stepMatch } from '../../sim/match.ts';
import type { FighterInput, MatchState } from '../../sim/types.ts';
import { stateHash } from '../net-hash.ts';
import { LOG_HASH_EVERY_TICKS, LOG_VERSION, type MatchLogInfo, createMatchLog, replayLog, setBotDriver, standingsOf } from '../net-log.ts';
import { NET_PROTOCOL } from '../net-protocol.ts';
import { rngVeilKeyFromText, veilRng } from '../net-rng-veil.ts';
import { REAL_SIM, createHarness, quickSim, startWith } from './net-room-harness.ts';

const still: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
const KEY = [1, 2, 3, 4, 5, 6, 7, 0xffffffff];
const INFO: MatchLogInfo = {
  protocol: NET_PROTOCOL, release: 'r-1', matchId: 4242, key: KEY, startedAt: 1234.5,
  options: { seed: 5, humanCount: 2, humanNames: ['甲', '乙'], humanClasses: ['gale', null], classes: 'auto' },
};

function memorySink() {
  const lines: string[] = [];
  const sink = { closed: 0, write: (line: string) => void lines.push(line), close: () => void sink.closed++ };
  return { lines, sink, parsed: () => lines.map((l) => JSON.parse(l) as unknown) };
}
/** 只有步数和人数的假状态（记操作时只看这两样）。 */
const at = (tick: number): MatchState => ({ tick, fighters: new Array(8).fill(null) }) as unknown as MatchState;

describe('怎么记', () => {
  it('第一行：版本、协议、成品、对局编号、密钥（64 个十六进制字符）、开局时刻、开局选项', () => {
    const m = memorySink();
    createMatchLog(m.sink, INFO);
    expect(m.parsed()).toEqual([{
      k: 'head', v: LOG_VERSION, protocol: NET_PROTOCOL, release: 'r-1', matchId: 4242,
      key: '00000001000000020000000300000004000000050000000600000007ffffffff', startedAt: 1234.5,
      options: { seed: 5, humanCount: 2, humanNames: ['甲', '乙'], humanClasses: ['gale', null], classes: 'auto' },
    }]);
    for (const line of m.lines) expect(line).not.toContain('\n');
  });

  it('操作：只写和上一步不一样的座位；谁都没变就整行不写；null = 没给', () => {
    const m = memorySink();
    const log = createMatchLog(m.sink, INFO);
    const a: FighterInput = { ...still, moveX: 0.5, moveZ: -1, dash: true };
    log.inputs(at(0), [a, still]);
    log.inputs(at(1), [a, still]);
    log.inputs(at(2), [{ ...a }, { ...still }]);
    log.inputs(at(3), [a, { ...still, whirlwind: true, interact: true }]);
    log.inputs(at(4), [undefined, { ...still, lootChoice: 'replace' }]);
    log.inputs(at(5), [undefined, { ...still, lootChoice: 'dismantle' }]);
    log.inputs(at(6), [still, undefined]);
    log.inputs(at(7), [still, undefined]);
    expect(m.parsed().slice(1)).toEqual([
      [0, 0, [0.5, -1, 1], 1, [0, 0, 0]],
      [3, 1, [0, 0, 6]],
      [4, 0, null, 1, [0, 0, 8]],
      [5, 1, [0, 0, 16]],
      [6, 0, [0, 0, 0], 1, null],
    ]);
  });

  it('操作里带了设置：跟在后面；外面之后改了传进来的对象不影响已经记下的', () => {
    const m = memorySink();
    const log = createMatchLog(m.sink, INFO);
    const input: FighterInput = { ...still, autoDismantleBelow: 3 };
    log.inputs(at(0), [input]);
    input.autoDismantleBelow = undefined;
    log.inputs(at(1), [input]);
    log.inputs(at(2), [{ ...still, autoKeepMain: false }]);
    log.inputs(at(3), [{ ...still, autoDismantleBelow: 0, autoKeepMain: true }]);
    expect(m.parsed().slice(1)).toEqual([
      [0, 0, [0, 0, 0, 3]],
      [1, 0, [0, 0, 0]],
      [2, 0, [0, 0, 0, -1, 0]],
      [3, 0, [0, 0, 0, 0, 1]],
    ]);
  });

  it('换人、指纹（每 600 步）、结束：结束以后关掉，再写什么都不算', () => {
    const m = memorySink();
    const log = createMatchLog(m.sink, INFO);
    const state = createMatch({ seed: 5, humanCount: 2, classes: 'auto' });
    log.driver(17, 1, true);
    log.driver(90, 1, false);
    state.tick = LOG_HASH_EVERY_TICKS - 1;
    log.stepped(state);
    state.tick = LOG_HASH_EVERY_TICKS;
    log.stepped(state);
    const hash600 = stateHash(state);
    state.tick = 777;
    state.phase = 'finished';
    state.winnerId = 3;
    state.fighters.forEach((f, i) => void (f.rank = ((i + 5) % 8) + 1));
    log.end(state);
    expect(m.sink.closed).toBe(1);
    log.inputs(at(778), [still]);
    log.driver(778, 0, true);
    log.abort(778, '不该写进去');
    log.end(state);
    expect(m.sink.closed).toBe(1);
    expect(log.failed).toBeNull();
    expect(m.parsed().slice(1)).toEqual([
      { k: 'bot', tick: 17, seat: 1, on: true },
      { k: 'bot', tick: 90, seat: 1, on: false },
      { k: 'hash', tick: 600, hash: hash600 },
      { k: 'end', tick: 777, hash: stateHash(state), winnerSeat: 3, standings: standingsOf(state) },
    ]);
    expect(LOG_HASH_EVERY_TICKS).toBe(600);
  });

  it('中断：记一行原因，关掉', () => {
    const m = memorySink();
    const log = createMatchLog(m.sink, INFO);
    log.abort(55, '规则出错');
    expect(m.parsed()[1]).toEqual({ k: 'abort', tick: 55, why: '规则出错' });
    expect(m.sink.closed).toBe(1);
  });

  it('收录像的那一头抛错：不往外抛，从此不再写，failed 里有那句错', () => {
    let writes = 0;
    let closes = 0;
    const log = createMatchLog({
      write: () => {
        if (++writes === 2) throw new Error('磁盘满了');
      },
      close: () => {
        closes++;
        throw new Error('关也关不上');
      },
    }, INFO);
    expect(log.failed).toBeNull();
    expect(() => log.driver(1, 0, true)).not.toThrow();
    expect(log.failed).toContain('磁盘满了');
    log.driver(2, 0, false);
    log.end(createMatch({ seed: 5, humanCount: 1 }));
    expect(writes).toBe(2);
    expect(closes).toBe(1);
  });

  it('名次表：按名次从前到后，没有名次的排最后；交给电脑 / 还给真人和单机的代打开关一样', () => {
    const state = createMatch({ seed: 5, humanCount: 2, classes: 'auto' });
    state.fighters.forEach((f, i) => void (f.rank = [3, 0, 1, 0, 2, 5, 4, 6][i]!));
    state.fighters[2]!.kills = 4;
    const table = standingsOf(state);
    expect(table.map((s) => s.seat)).toEqual([2, 4, 0, 6, 5, 7, 1, 3]);
    expect(table[0]).toEqual({ seat: 2, name: state.fighters[2]!.name, rank: 1, kills: 4, classId: state.fighters[2]!.classId });

    const f = state.fighters[1]!;
    expect([f.isBot, f.goal]).toEqual([false, 'human']);
    setBotDriver(state, 1, true);
    expect(f.isBot).toBe(true);
    f.goal = 'fight';
    setBotDriver(state, 1, false);
    expect([f.isBot, f.goal]).toEqual([false, 'human']);
    expect(() => setBotDriver(state, 99, true)).not.toThrow();
  });
});

// ───────────────────────── 录一局真的，再验 ─────────────────────────

const END = 1300;
const SIM = quickSim(END, 0);
const LEAVE = 150;
const RETURN = 400;

/** 脚本：每 12 步换一次方向，隔一会儿按冲刺、技能、拾取。 */
function act(seat: number, n: number): Partial<FighterInput> {
  const angle = Math.floor(n / 12) * 0.37 + seat * 2;
  return { moveX: Math.sin(angle), moveZ: Math.cos(angle), dash: n % 97 === 11 + seat, whirlwind: n % 151 === 30 + seat, interact: n % 41 === seat };
}

/** 用房间录一局：两个真人，1 号第 150 步掉线、第 400 步回来，第 1300 步打完。 */
function record(): string[] {
  const h = createHarness({ sim: SIM, seed: 4711 });
  const [a, b] = startWith(h, ['甲', '乙'], ['gale', 'bloodpact']);
  let seat1 = b!;
  for (let n = 0; h.room.snapshot().phase === 'playing' && n < END + 400; n++) {
    if (n === LEAVE) seat1.leave();
    if (n === RETURN) seat1 = h.join('乙', { token: b!.token });
    a!.input(act(0, n));
    if (n < LEAVE || n >= RETURN) seat1.input(act(1, n));
    h.steps(1);
  }
  expect(h.room.snapshot().phase).toBe('ended');
  expect(h.closed).toEqual([true]);
  expect(h.leaks).toEqual([]);
  return h.logs[0]!;
}

let recorded: string[] | null = null;
const lines = (): string[] => (recorded ??= record());
type Line = unknown[] | { k: string; tick: number; [key: string]: unknown };
const parse = (): Line[] => lines().map((l) => JSON.parse(l) as Line);
const text = (rows: Line[]): string[] => rows.map((r) => JSON.stringify(r));
/** 第一条“步数在 from ～ to 之间、带着 seat 号操作”的行是第几行，和那条操作在行里的位置。 */
function findInput(rows: Line[], seat: number, from: number, to: number): [row: number, at: number] {
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (!Array.isArray(row) || (row[0] as number) < from || (row[0] as number) > to) continue;
    for (let k = 1; k < row.length; k += 2) if (row[k] === seat && row[k + 1] !== null) return [i, k + 1];
  }
  throw new Error('录像里没有找到这样的操作');
}

describe('重放', () => {
  it('原样重放：三个指纹（600、1200、结束）都对得上，名次一样', { timeout: 60_000 }, () => {
    const rows = parse();
    expect(rows[0]).toMatchObject({ k: 'head', v: 1, options: { humanCount: 2, humanNames: ['甲', '乙'], humanClasses: ['gale', 'bloodpact'], classes: 'auto' } });
    expect(rows.filter((r) => !Array.isArray(r)).map((r) => (r as { k: string; tick: number }).k + (r as { tick?: number }).tick)).toEqual([
      'headundefined', `bot${LEAVE}`, `bot${RETURN}`, 'hash600', 'hash1200', `end${END}`,
    ]);
    const end = rows[rows.length - 1] as unknown as { hash: number; standings: unknown };
    const result = replayLog(lines(), SIM);
    expect(result.problem).toBeNull();
    expect(result).toMatchObject({ ok: true, ticks: END, firstMismatchTick: null, finalHash: end.hash, checked: 3, complete: true, aborted: null });
    expect(result.standings).toEqual(end.standings);
    expect(result.header).toEqual(rows[0]);
    // 给整段文字（一行一个）也一样。
    expect(replayLog(`${lines().join('\n')}\n`, SIM)).toEqual(result);
  });

  it('不靠 replayLog，手写一遍“换人 → 搅 → 走”：指纹一样；不搅、或者少搅一步，指纹就不一样', { timeout: 60_000 }, () => {
    const rows = parse();
    const head = rows[0] as unknown as { key: string; options: Parameters<typeof createMatch>[0] };
    const hash600 = (rows.find((r) => !Array.isArray(r) && r.k === 'hash') as unknown as { hash: number }).hash;
    const key = rngVeilKeyFromText(head.key)!;
    const run = (veil: (tick: number) => boolean): number => {
      const state = createMatch(head.options);
      const inputs: (FighterInput | undefined)[] = [];
      let next = 1;
      while (state.tick < 600) {
        for (; next < rows.length; next++) {
          const row = rows[next]!;
          const tick = Array.isArray(row) ? (row[0] as number) : row.tick;
          if (tick > state.tick || (!Array.isArray(row) && row.k !== 'bot')) break;
          if (!Array.isArray(row)) setBotDriver(state, row.seat as number, row.on as boolean);
          else {
            for (let k = 1; k < row.length; k += 2) {
              const code = row[k + 1] as number[] | null;
              inputs[row[k] as number] = code === null ? undefined : {
                moveX: code[0]!, moveZ: code[1]!, dash: (code[2]! & 1) !== 0, whirlwind: (code[2]! & 2) !== 0, interact: (code[2]! & 4) !== 0,
                lootChoice: (code[2]! & 8) !== 0 ? 'replace' : (code[2]! & 16) !== 0 ? 'dismantle' : 'none',
                ...(code.length > 3 && code[3]! >= 0 ? { autoDismantleBelow: code[3]! } : {}),
                ...(code.length > 4 ? { autoKeepMain: code[4] === 1 } : {}),
              };
            }
          }
        }
        if (veil(state.tick)) veilRng(state, key);
        stepMatch(state, inputs);
      }
      return stateHash(state);
    };
    expect(run(() => true)).toBe(hash600);
    expect(run(() => false)).not.toBe(hash600);
    expect(run((tick) => tick !== 0)).not.toBe(hash600);
    expect(run((tick) => tick !== 599)).not.toBe(hash600);
  });

  it('改一条操作（把方向反过来）：下一个指纹就对不上', () => {
    const rows = parse();
    const [row, at] = findInput(rows, 0, 100, 140);
    const code = (rows[row] as unknown[])[at] as number[];
    code[0] = -code[0]! || 0.5;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: 600, ticks: 600, checked: 1, problem: null });
  });

  it('多按一下冲刺：对不上', () => {
    const rows = parse();
    // 第 1 步（脚本要到第 11 步才第一次按冲刺）。
    const [row, at] = findInput(rows, 0, 1, 1);
    ((rows[row] as unknown[])[at] as number[])[2]! |= 1;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: 600 });
  });

  it('改的是 1200 步以后的操作：前两个指纹对得上，结束那一个对不上', () => {
    const rows = parse();
    const [row, at] = findInput(rows, 0, 1210, 1280);
    const code = (rows[row] as unknown[])[at] as number[];
    code[1] = -code[1]! || 0.5;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: END, checked: 3, complete: true });
  });

  it('删掉“电脑接管”那一行：对不上；删掉“还给真人”那一行：也对不上', () => {
    for (const on of [true, false]) {
      const rows = parse().filter((r) => Array.isArray(r) || r.k !== 'bot' || r.on !== on);
      expect(rows).toHaveLength(lines().length - 1);
      expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: 600, problem: null });
    }
  });

  it('改密钥（只改一位）：对不上', () => {
    const rows = parse();
    const head = rows[0] as unknown as { key: string };
    head.key = (head.key.startsWith('0') ? '1' : '0') + head.key.slice(1);
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: 600, problem: null });
  });

  it('改种子、改职业、改指纹、改名次、换一版规则：都对不上，说得出是哪一步', () => {
    let rows = parse();
    (rows[0] as unknown as { options: { seed: number } }).options.seed ^= 1;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: 600 });

    rows = parse();
    (rows[0] as unknown as { options: { humanClasses: string[] } }).options.humanClasses[0] = 'mist';
    expect(replayLog(text(rows), SIM).ok).toBe(false);

    rows = parse();
    const second = rows.filter((r) => !Array.isArray(r) && r.k === 'hash')[1] as unknown as { hash: number };
    second.hash = (second.hash + 1) >>> 0;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: 1200, checked: 2 });

    rows = parse();
    const end = rows[rows.length - 1] as unknown as { standings: { kills: number }[] };
    end.standings[0]!.kills += 1;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: END });

    // 用真的规则（到 1300 步不会结束）重放：录像说打完了，重放出来还在打。
    expect(replayLog(lines(), REAL_SIM)).toMatchObject({ ok: false, firstMismatchTick: END, checked: 3 });
    // 用更早结束的规则重放：录像说还在打，重放出来已经打完了。
    expect(replayLog(lines(), quickSim(700, 0))).toMatchObject({ ok: false, firstMismatchTick: 700, ticks: 700 });
  });

  it('录像没写完（服务器中途停了）：有指纹的部分照样能验；一个指纹都没有就不算验过', () => {
    const rows = parse();
    const cut = rows.findIndex((r) => Array.isArray(r) && (r[0] as number) >= 700);
    expect(replayLog(text(rows.slice(0, cut)), SIM)).toMatchObject({ ok: true, complete: false, checked: 1, firstMismatchTick: null, aborted: null });
    const early = rows.findIndex((r) => Array.isArray(r) && (r[0] as number) >= 100);
    const short = replayLog(text(rows.slice(0, early)), SIM);
    expect(short).toMatchObject({ ok: false, complete: false, checked: 0, firstMismatchTick: null, problem: null });
    expect(short.ticks).toBeGreaterThan(50);
    expect(short.ticks).toBeLessThanOrEqual(100);
    // 中断的一局：读得出原因。
    const aborted = [...rows.slice(0, cut), { k: 'abort', tick: 700, why: '规则出错' }];
    expect(replayLog(text(aborted), SIM)).toMatchObject({ ok: true, complete: false, aborted: '规则出错', ticks: 700 });
  });

  it('结束行里的“谁赢了”也要对得上（以前只比名次表，把赢家改成别人查不出）', () => {
    const rows = parse();
    const end = rows[rows.length - 1] as unknown as { winnerSeat: number };
    expect(end.winnerSeat).toBe(0);
    end.winnerSeat = 1;
    expect(replayLog(text(rows), SIM)).toMatchObject({ ok: false, firstMismatchTick: END });
  });

  it('最后一个对得上的指纹以后还重放了几步，结果里写明（unverifiedTicks）：那一段是真是假说不了', () => {
    const rows = parse();
    // 打完的一局：从头对到尾。
    expect(replayLog(lines(), SIM).unverifiedTicks).toBe(0);
    // 把 1200 步的指纹和结束行删掉，再把 600 步以后的操作随便改：指纹“全对”，但后面 600 多步没有东西可对。
    const kept = rows.filter((r) => Array.isArray(r) || r.k === 'head' || r.k === 'bot' || (r.k === 'hash' && r.tick === 600));
    const [row, at] = findInput(kept, 0, 900, 1100);
    ((kept[row] as unknown[])[at] as number[])[2] = 1;
    const forged = replayLog(text(kept), SIM);
    expect(forged).toMatchObject({ ok: true, complete: false, checked: 1, firstMismatchTick: null });
    expect(forged.unverifiedTicks).toBe(forged.ticks - 600);
    expect(forged.unverifiedTicks).toBeGreaterThan(300);
    // 正好停在指纹上的（后面什么都没有）：没有没核对的。
    const cut = rows.findIndex((r) => !Array.isArray(r) && r.k === 'hash' && r.tick === 600);
    expect(replayLog(text(rows.slice(0, cut + 1)), SIM)).toMatchObject({ ok: true, ticks: 600, unverifiedTicks: 0 });
  });

  it('中断那一行带着指纹的：一直能对到停下的那一步；指纹对不上、步数对不上都算对不上', () => {
    const rows = parse();
    const cut = rows.findIndex((r) => Array.isArray(r) && (r[0] as number) >= 700);
    const upTo = replayLog(text(rows.slice(0, cut)), SIM);
    const ticks = upTo.ticks;
    const good = [...rows.slice(0, cut), { k: 'abort', tick: ticks, why: '人都走了', hash: upTo.finalHash }];
    expect(replayLog(text(good), SIM)).toMatchObject({ ok: true, complete: false, aborted: '人都走了', checked: 2, ticks, unverifiedTicks: 0 });
    const bad = [...rows.slice(0, cut), { k: 'abort', tick: ticks, why: '人都走了', hash: (upTo.finalHash + 1) >>> 0 }];
    expect(replayLog(text(bad), SIM)).toMatchObject({ ok: false, firstMismatchTick: ticks });
    // 改了中断前最后一段里的操作：以前查不出，现在指纹对不上。
    const [row, at] = findInput(good, 0, 620, ticks - 2);
    const forged = good.map((r) => (Array.isArray(r) ? [...r] : r));
    const code = [...((forged[row] as unknown[])[at] as number[])];
    code[0] = code[0] === 1 ? -1 : 1;
    code[1] = 0;
    (forged[row] as unknown[])[at] = code;
    expect(replayLog(text(forged), SIM)).toMatchObject({ ok: false, firstMismatchTick: ticks });
    // 没带指纹的中断（规则走到一半出错的那种）：后面那一段照旧算没核对的。
    const plain = [...rows.slice(0, cut), { k: 'abort', tick: ticks, why: '规则出错' }];
    expect(replayLog(text(plain), SIM)).toMatchObject({ ok: true, unverifiedTicks: ticks - 600 });
  });

  it('房间记的中断：人都走了的带指纹，规则出错的不带', () => {
    const h = createHarness({ sim: quickSim(1_000_000), tunables: { reconnectGraceMs: 0 } });
    const [a] = startWith(h, ['甲']);
    h.steps(30);
    a!.leave();
    h.steps(1);
    const last = JSON.parse(h.logs[0]!.at(-1)!) as { k: string; tick: number; hash?: number };
    expect(last).toMatchObject({ k: 'abort', tick: 30 });
    expect(typeof last.hash).toBe('number');
    // 不到 600 步没有别的指纹，靠中断这一行的指纹也能核对。
    expect(replayLog(h.logs[0]!, quickSim(1_000_000))).toMatchObject({ ok: true, checked: 1, ticks: 30, unverifiedTicks: 0 });

    let boom = false;
    const sim = { createMatch: REAL_SIM.createMatch, stepMatch: (...args: Parameters<typeof REAL_SIM.stepMatch>) => {
      if (boom) throw new Error('规则炸了');
      REAL_SIM.stepMatch(...args);
    } };
    const h2 = createHarness({ sim });
    startWith(h2, ['甲']);
    h2.steps(5);
    boom = true;
    h2.steps(1);
    const broken = JSON.parse(h2.logs[0]!.at(-1)!) as { k: string; hash?: number };
    expect(broken.k).toBe('abort');
    expect(broken.hash).toBeUndefined();
  });

  it('读不了的录像：不抛错，problem 里说明', () => {
    const good = lines();
    const bad: (string[] | string)[] = [
      [], '', ['not json'], ['{"k":"hash","tick":1,"hash":2}'], ['[0,0,[0,0,0]]'],
      [good[0]!.replace('"v":1', '"v":2')],
      [good[0]!.replace(/"key":"[0-9a-f]{64}"/, '"key":"zz"')],
      [good[0]!.replace(/"key":"[0-9a-f]{64}"/, `"key":"${'0'.repeat(64)}"`)],
      [good[0]!.replace(/"seed":\d+/, '"seed":"x"')],
      [good[0]!, '{bad'],
      [good[0]!, '[1]'],
      [good[0]!, '[1,0]'],
      [good[0]!, '[1,0,[0,0]]'],
      [good[0]!, '[1,0,[0,"x",0]]'],
      [good[0]!, '[1,0,[0,0,64]]'],
      [good[0]!, '[1,99,[0,0,0]]'],
      [good[0]!, '[-1,0,[0,0,0]]'],
      [good[0]!, '[1,0,[0,0,0,-2]]'],
      [good[0]!, '[1,0,[0,0,0,1,2]]'],
      [good[0]!, '{"k":"bot","tick":1,"seat":"0","on":true}'],
      [good[0]!, '{"k":"hash","tick":1}'],
      [good[0]!, '{"k":"what","tick":1}'],
      [good[0]!, '7'],
      [good[0]!, good[good.length - 1]!, good[1]!],
    ];
    for (const log of bad) {
      const result = replayLog(log, SIM);
      expect(result.ok, JSON.stringify(log).slice(0, 80)).toBe(false);
      expect(result.problem, JSON.stringify(log).slice(0, 80)).toEqual(expect.any(String));
      expect(result.seats).toEqual([]);
    }
  });

  it('重放时规则抛错：不往外抛，problem 里说明是第几步', () => {
    const throwing = { createMatch, stepMatch: (state: MatchState, inputs: readonly (FighterInput | undefined)[]) => {
      if (state.tick === 42) throw new Error('炸了');
      stepMatch(state, inputs);
    } };
    const result = replayLog(lines(), throwing);
    expect(result).toMatchObject({ ok: false, ticks: 42 });
    expect(result.problem).toContain('42');
    const noStart = replayLog(lines(), { createMatch: () => { throw new Error('开不了'); }, stepMatch });
    expect(noStart.ok).toBe(false);
    expect(noStart.problem).toContain('开不了');
  });

  it('操作统计是重放时顺手算的：步数、代打的步数、按键次数和脚本对得上', () => {
    const result = replayLog(lines(), SIM);
    const [s0, s1] = result.seats;
    expect(result.seats).toHaveLength(2);
    expect(s0).toMatchObject({ seat: 0, name: '甲', ticks: END, botTicks: 0, moveShare: 1 });
    expect(s1).toMatchObject({ seat: 1, name: '乙', ticks: END - (RETURN - LEAVE), botTicks: RETURN - LEAVE });
    const count = (seat: number, key: 'dash' | 'whirlwind' | 'interact', skip: (n: number) => boolean): number => {
      let total = 0;
      for (let n = 0; n < END; n++) if (!skip(n) && act(seat, n)[key] === true) total++;
      return total;
    };
    expect(s0!.dashes).toBe(count(0, 'dash', () => false));
    expect(s0!.skills).toBe(count(0, 'whirlwind', () => false));
    expect(s0!.interacts).toBe(count(0, 'interact', () => false));
    expect(s1!.dashes).toBe(count(1, 'dash', (n) => n >= LEAVE && n < RETURN));
    expect(s0!.presses).toBe(s0!.dashes + s0!.skills + s0!.interacts + s0!.lootReplace + s0!.lootDismantle);
    expect(s0!.apm).toBeCloseTo(s0!.presses / (END / 3600), 6);
    // 每 12 步换一次方向：每秒 5 次。
    expect(s0!.turnsPerSecond).toBeGreaterThan(4.9);
    expect(s0!.turnsPerSecond).toBeLessThanOrEqual(5);
    expect(s0!.threats).toBeGreaterThanOrEqual(s0!.reactions);
  });
});

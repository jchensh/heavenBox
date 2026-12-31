/**
 * 整条链路，网络不整齐的时候：
 *  1. “Windows 定时器的样子”——服务器的补丁一阵一阵地到（每隔 15～31 毫秒放一批，一批 0、1、2 条，再加 5 毫秒抖动），
 *     服务器自己的定时器也是 15.6 毫秒才醒一次。量三样：有没有哪一帧没有补丁可打、队列攒了几条、从按下冲刺到自己的复制品上看到冲刺隔了几帧。
 *  2. 按键不丢不重：上行也一阵一阵地到（最长憋 100 毫秒，五六条一起到，服务器那 4 条的队列会满），随机按 200 多下，
 *     服务器喂给规则的按键和客户端按的一下对一下。
 * 两条都开着逐帧核对（复制品每一步都等于服务器给他算的那一份）。
 */
import { describe, expect, it } from 'vitest';
import { CLASSES } from '../../sim/config.ts';
import { createMatch, stepMatch } from '../../sim/match.ts';
import type { FighterInput } from '../../sim/types.ts';
import type { MatchSim } from '../net-log.ts';
import { type E2EClient, FRAME_MS, createE2E, safeSim } from './e2e-harness.ts';

const NAMES = ['甲', '乙', '丙', '丁'];

/** 进门、选职业、开战；返回按座位排好的客户端。 */
function startMatch(h: ReturnType<typeof createE2E>, count: number): E2EClient[] {
  const joined: E2EClient[] = [];
  for (let i = 0; i < count; i++) {
    joined.push(h.join(NAMES[i]!));
    // 一个一个进：网络是一阵一阵的，同时进的话谁先到说不准。
    h.until(() => joined[i]!.session.phase === 'lobby', 30, `${NAMES[i]} 进房间`);
  }
  for (const c of joined) c.session.pick('cleaver');
  h.until(() => joined[0]!.session.hudNet().players.every((p) => p.ready), 30, '都准备好');
  expect(joined[0]!.session.start()).toBe(true);
  h.until(() => joined.every((c) => c.session.phase === 'playing' && c.stats.applied > 0), 30, '都开始走');
  joined.forEach((c, seat) => expect(c.session.seat).toBe(seat));
  return joined;
}

/** 补丁一阵一阵地到：每隔 15～31 毫秒放一批，再加 5 毫秒抖动；服务器的定时器 15.6 毫秒醒一次。 */
const WINDOWS = {
  pumpEveryMs: 15.625,
  down: { latencyMs: 2, jitterMs: 5, burst: { minGapMs: 15, maxGapMs: 31 } },
  up: { latencyMs: 2, jitterMs: 5 },
} as const;

/**
 * 量延迟用的规则：真人的冲刺永远是好的（不用等 7 秒冷却），这样一分钟能量上百次而不是七八次。别的都是真的规则。
 * 只在这里用；量的是“按下 → 服务器用上 → 补丁回来 → 打到复制品上”这一路，和冷却长短无关。
 */
function dashAlwaysReady(humans: number): MatchSim {
  return safeSim(humans, {
    createMatch,
    stepMatch(state, inputs) {
      for (let seat = 0; seat < humans; seat++) {
        const f = state.fighters[seat]!;
        f.skillCdTicks[0] = 0;
        f.cls.dashRechargeTicks = 0;
        f.cls.dashCharges = f.classId === null ? 1 : CLASSES[f.classId].dash.charges;
      }
      stepMatch(state, inputs);
    },
  });
}

describe('补丁一阵一阵地到（Windows 定时器的样子）', () => {
  it('50 秒里每个人最多停两帧；队列在 0～6 条之内；按下冲刺到看见冲刺：中位数不超过 4 帧，最多不超过 8 帧', { timeout: 90_000 }, () => {
    const h = createE2E({ seed: 52, sim: dashAlwaysReady(4), ...WINDOWS });
    const players = startMatch(h, 4);

    // 每个人隔一秒多按一次冲刺，记下按的那一帧；自己的复制品上 dashTicks 一大于 0 就算看见了。
    const delays: number[] = [];
    players.forEach((c, i) => {
      let pressedAt = -1;
      let next = 70 + i * 17;
      c.script = (client) => {
        const me = client.session.replica!.fighters[client.session.seat!]!;
        if (pressedAt >= 0 && me.dashTicks > 0) {
          delays.push(client.frame - pressedAt);
          pressedAt = -1;
          next = client.frame + 60 + ((client.frame * 7) % 23);
        }
        if (pressedAt < 0 && me.dashTicks === 0 && client.frame >= next) {
          pressedAt = client.frame;
          return { input: { moveX: 0, moveZ: 0, dash: true } };
        }
        return { input: { moveX: 0, moveZ: 0 } };
      };
    });

    const FRAMES = 3000;
    for (const c of players) c.resetStats();
    h.frames(FRAMES);

    const report: string[] = [];
    for (const [seat, c] of players.entries()) {
      const s = c.stats;
      report.push(`  ${seat} 号：${s.liveFrames} 帧里停了 ${s.stalls} 帧；每帧开头队列里有几条 → 帧数：${[...s.queueHist].map((n, q) => `${q} 条 ${n ?? 0}`).join('，')}；一帧打几条 → 帧数：${[...s.perFrame].map((n, k) => `${k} 条 ${n ?? 0}`).join('，')}`);
      // 每条连接最多停两帧（为什么不是一帧不停，见下一条测试）。
      expect(s.stalls, `${seat} 号`).toBeLessThanOrEqual(2);
      expect(s.queueMax).toBeLessThanOrEqual(6);
      expect(s.liveFrames).toBe(FRAMES);
      // 没有越落越后：这 50 秒打的补丁数就是服务器走的步数（差不出队列里那几条）。
      expect(Math.abs(s.applied - FRAMES)).toBeLessThanOrEqual(6);
      expect(c.opens).toBe(1);
      expect(h.match!.state.fighters[seat]!.alive).toBe(true);
    }
    delays.sort((x, y) => x - y);
    const median = delays[delays.length >> 1]!;
    const max = delays[delays.length - 1]!;
    const spread = new Map<number, number>();
    for (const d of delays) spread.set(d, (spread.get(d) ?? 0) + 1);
    report.push(`  按下冲刺 → 自己的复制品上看到冲刺，共 ${delays.length} 次：${[...spread].map(([d, n]) => `${d} 帧 ${n} 次`).join('，')}`);
    report.push(`  中位数 ${median} 帧（约 ${Math.round(median * FRAME_MS)} 毫秒），最多 ${max} 帧（约 ${Math.round(max * FRAME_MS)} 毫秒）`);
    console.log(`[e2e 量数] 补丁一阵一阵地到（每 15～31 毫秒一批 + 5 毫秒抖动，服务器定时器 15.6 毫秒）：\n${report.join('\n')}`);
    expect(delays.length).toBeGreaterThanOrEqual(100);
    expect(median).toBeLessThanOrEqual(4);
    expect(max).toBeLessThanOrEqual(8);
    // 这一路的每一条补丁都逐格核对过。
    expect(h.checks.ticks).toBeGreaterThan(FRAMES * 4);
    expect(h.checks.full).toBeGreaterThan(200);
    expect(h.reports).toEqual([]);
  });

  it('换 12 种网络时序各打 10 秒：每条连接最多停两帧，停过以后缓冲就够了；队列不超过 6 条', { timeout: 90_000 }, () => {
    // 会话攒够 2 条就开始走。这 2 条要是同一批到的，垫不住后面最长的那一阵（36 毫秒，两帧多），哪一帧就会没有补丁可打——
    // 空过的那一帧正好让缓冲多出一条，够了就不再空。所以做不到“从头到尾一帧不停”，做得到的是“每条连接最多空一两帧”。
    // 想一帧都不空，得开头就多攒一条（SessionOptions.bufferTicks = 3），代价是大约一半的连接从此多一帧延迟。
    const stalls: number[] = [];
    let latest = 0;
    let longest = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const h = createE2E({ seed: seed * 101, sim: safeSim(3), check: false, ...WINDOWS });
      const players = startMatch(h, 3);
      for (const c of players) c.script = () => ({ input: { moveX: 0, moveZ: 0 } });
      h.frames(600);
      for (const c of players) {
        stalls.push(c.stats.stalls);
        for (const at of c.stats.stallAt) if (at > latest) latest = at;
        if (c.stats.queueMax > longest) longest = c.stats.queueMax;
        expect(c.stats.applied).toBeGreaterThan(590);
      }
    }
    const spread = [0, 1, 2].map((n) => stalls.filter((s) => s === n).length);
    console.log(`[e2e 量数] 12 种网络时序 × 3 个人 = 36 条连接，各打 10 秒：一帧没停的 ${spread[0]} 条，停过 1 帧的 ${spread[1]} 条，停过 2 帧的 ${spread[2]} 条；最晚的一次停在开打后第 ${latest} 帧；队列最长 ${longest} 条`);
    expect(Math.max(...stalls)).toBeLessThanOrEqual(2);
    expect(longest).toBeLessThanOrEqual(6);
  });
});

describe('按键不丢、不重', () => {
  it('上行一憋就是几十上百毫秒、五六条一起到：随机按的 600 多下，服务器喂给规则的和按的一下对一下', { timeout: 90_000 }, () => {
    const h = createE2E({ seed: 77, sim: safeSim(3), ...WINDOWS, up: { latencyMs: 2, jitterMs: 5, burst: { minGapMs: 15, maxGapMs: 100 } } });
    const players = startMatch(h, 3);
    type Key = 'dash' | 'whirlwind' | 'interact';
    const KEYS: Key[] = ['dash', 'whirlwind', 'interact'];
    let rnd = 987654321;
    const random = (): number => ((rnd = (Math.imul(rnd, 1103515245) + 12345) & 0x7fffffff) / 0x80000000);
    const pressed: Key[][] = players.map(() => []);
    players.forEach((c, i) => {
      c.script = () => {
        const input: Partial<FighterInput> = { moveX: 0, moveZ: 0 };
        // 平均十帧按一下，只按一帧；偶尔连着两帧按不同的键。
        if (random() < 0.1) {
          const key = KEYS[Math.floor(random() * 3)]!;
          input[key] = true;
          pressed[i]!.push(key);
        }
        return { input };
      };
    });
    h.frames(2400);
    for (const c of players) c.script = () => ({ input: { moveX: 0, moveZ: 0 } });
    h.frames(30);

    const match = h.match!;
    for (let seat = 0; seat < players.length; seat++) {
      expect(match.state.fighters[seat]!.alive).toBe(true);
      // 服务器一步一步喂给规则的操作里，这个座位按下去的键，按先后排出来。
      const fed: Key[] = [];
      for (const row of match.fed) {
        const input = row[seat];
        if (input === undefined) continue;
        const down = KEYS.filter((key) => input[key]);
        expect(down.length).toBeLessThanOrEqual(1);
        fed.push(...down);
      }
      expect(pressed[seat]!.length).toBeGreaterThanOrEqual(200);
      expect(fed.length, `${seat} 号按了 ${pressed[seat]!.length} 下`).toBe(pressed[seat]!.length);
      expect(fed).toEqual(pressed[seat]);
      expect(players[seat]!.opens).toBe(1);
      expect(players[seat]!.closes).toEqual([]);
    }
    console.log(`[e2e 量数] 按键：三个人各按了 ${pressed.map((p) => p.length).join(' / ')} 下，服务器各用了同样多下，先后一样（上行每 15～100 毫秒放一批）`);
    expect(h.reports).toEqual([]);
  });
});

describe('网络卡一下', () => {
  it('卡的那一下过去以后，按下到看见不会从此一直慢下去', { timeout: 90_000 }, () => {
    // 两头接起来才量得出来的毛病（改之前）：上行卡一次 80 毫秒，按下到看见从 2 帧变成 5 帧；下行再卡一次，变成 7 帧——
    // 而且再也回不来：服务器的操作队列和浏览器的补丁队列都是“进一条出一条”，卡的时候压进去的那几条永远压在里面。
    // 现在：服务器只用最新的方向（带按键的照旧一条不丢），浏览器连着 5 秒用不上的缓冲会消掉。
    const h = createE2E({ seed: 61, sim: dashAlwaysReady(2) });
    const [a, b] = startMatch(h, 2) as [E2EClient, E2EClient];
    const delays: number[][] = [[], []];
    [a, b].forEach((c, i) => {
      let pressedAt = -1;
      let next = 70 + i * 17;
      c.script = (client) => {
        const me = client.session.replica!.fighters[client.session.seat!]!;
        if (pressedAt >= 0 && me.dashTicks > 0) {
          delays[i]!.push(client.frame - pressedAt);
          pressedAt = -1;
          next = client.frame + 40 + ((client.frame * 7) % 23);
        }
        if (pressedAt < 0 && me.dashTicks === 0 && client.frame >= next) {
          pressedAt = client.frame;
          return { input: { moveX: 0, moveZ: 0, dash: true } };
        }
        return { input: { moveX: 0, moveZ: 0 } };
      };
    });
    /** 往前走这么多帧，返回这段时间里 0 号量到的延迟（帧）的中位数和最大值。 */
    const measure = (frames: number): { median: number; max: number } => {
      delays[0]!.length = 0;
      delays[1]!.length = 0;
      h.frames(frames);
      const sorted = [...delays[0]!].sort((x, y) => x - y);
      expect(sorted.length).toBeGreaterThan(3);
      return { median: sorted[sorted.length >> 1]!, max: sorted[sorted.length - 1]! };
    };
    const before = measure(600);
    // 上行卡 80 毫秒：他那五条操作一起到。
    a.hiccup(80, 'up');
    h.frames(30);
    const afterUp = measure(300);
    // 下行卡 80 毫秒：五条补丁一起到。
    a.hiccup(80, 'down');
    h.frames(30);
    const afterDown = measure(240);
    h.frames(360);
    const later = measure(600);
    const other = [...delays[1]!].sort((x, y) => x - y);
    console.log(`[e2e 量数] 网络卡一下（延迟 2 毫秒的局域网，按下冲刺 → 看见冲刺，中位数 / 最多，帧）：平时 ${before.median} / ${before.max}；上行卡 80 毫秒之后 ${afterUp.median} / ${afterUp.max}；下行卡 80 毫秒之后的头几秒 ${afterDown.median} / ${afterDown.max}，10 秒以后 ${later.median} / ${later.max}；没卡的那个人一直是 ${other[other.length >> 1]}`);
    expect(before.median).toBeLessThanOrEqual(3);
    // 上行卡过：马上就回到平时的样子。
    expect(afterUp.max).toBeLessThanOrEqual(before.max);
    // 下行卡过：头几秒多一两帧（缓冲里多了两条），10 秒以后最多比平时多一帧。
    expect(afterDown.median).toBeLessThanOrEqual(before.median + 2);
    expect(later.median).toBeLessThanOrEqual(before.median + 1);
    expect(later.max).toBeLessThanOrEqual(before.max + 1);
    // 没卡的那个人不受影响。
    expect(other[other.length - 1]).toBeLessThanOrEqual(3);
    for (const c of [a, b]) {
      expect(c.opens).toBe(1);
      expect(c.stats.queueMax).toBeLessThanOrEqual(6);
    }
  });
});

describe('两边的表走得不一样快', () => {
  it('客户端快 1% / 慢 1%（比真的电脑夸张一百倍）：不会越攒越多、越落越后，也不掉线；按键照样一下对一下', { timeout: 90_000 }, () => {
    const h = createE2E({ seed: 91, sim: safeSim(2) });
    const fast = h.join('快', { frameMs: FRAME_MS / 1.01 });
    h.until(() => fast.session.phase === 'lobby', 30, '进房间');
    const slow = h.join('慢', { frameMs: FRAME_MS * 1.01 });
    h.until(() => slow.session.phase === 'lobby', 30, '进房间');
    for (const c of [fast, slow]) c.session.pick('cleaver');
    h.frames(4);
    expect(fast.session.start()).toBe(true);
    h.until(() => fast.session.replica !== null && slow.session.replica !== null, 30, '开打');
    const pressed = [0, 0];
    [fast, slow].forEach((c, seat) => {
      c.script = (client) => {
        const dash = client.frame % 11 === 3;
        if (dash) pressed[seat]!++;
        return { input: { moveX: 0, moveZ: 0, dash } };
      };
    });
    h.frames(3000);
    for (const c of [fast, slow]) c.script = () => ({ input: { moveX: 0, moveZ: 0 } });
    h.frames(30);
    const match = h.match!;
    const steps = match.simSteps;
    for (const [seat, c] of [fast, slow].entries()) {
      expect(c.opens).toBe(1);
      expect(c.closes).toEqual([]);
      // 跟得上：打上去的补丁数和服务器走的步数只差队列里那几条。
      expect(steps - c.stats.applied).toBeLessThanOrEqual(6);
      expect(c.stats.queueMax).toBeLessThanOrEqual(6);
      expect(match.state.tick - c.session.replica!.tick).toBeLessThanOrEqual(6);
      expect(match.fed.filter((row) => row[seat]?.dash).length, `${seat} 号按了 ${pressed[seat]} 下`).toBe(pressed[seat]);
    }
    // 快的那个每一百帧多出一帧没有新补丁可打（服务器没走那么快），这是必然的；慢的那个靠偶尔一帧打两条追上。
    expect(fast.stats.stalls).toBeGreaterThan(20);
    expect(fast.stats.stalls).toBeLessThan(45);
    expect(slow.stats.stalls).toBeLessThanOrEqual(2);
    expect(slow.stats.perFrame[2] ?? 0).toBeGreaterThan(20);
    console.log(`[e2e 量数] 表不一样快（±1%，50 秒）：快的那个 ${fast.stats.liveFrames} 帧里有 ${fast.stats.stalls} 帧没有新补丁，发了 ${fast.stats.sent} 条操作、服务器只走了 ${steps} 步（多出来的丢的都是只有方向的）；慢的那个有 ${slow.stats.perFrame[2] ?? 0} 帧一帧打了两条`);
    expect(h.reports).toEqual([]);
  });
});

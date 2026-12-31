/**
 * 局域网对战的对局驱动，“两边对不齐”的几种时候（审查后补的）：
 *  - 页面被切走（画面帧停了）：不掉线、角色站住、回来一步追上，不是 4 倍速快进；
 *  - 上行卡了一两秒：攒下的操作一起到，不会被服务器当成乱发断开；
 *  - 自己刚按的那一下还没在复制品上显出来：驱动说得出“还在路上”。
 * 另一头是真的房间和真的规则（net-driver-kit.ts），没有真的网络，也不装引擎。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { killFighter } from '../../sim/damage.ts';
import type { FighterInput, MatchState, SimEvent } from '../../sim/types.ts';
import type { HudCommand } from '../../shared/royale-protocol.ts';
import { MatchDriver, NO_INPUT } from '../match-driver.ts';
import { isAnnouncement, UNACKED_MAX } from '../net-driver.ts';
import { keyWait } from '../player-input.ts';
import { selfId, setSelfId } from '../self-id.ts';
import { placeLoot } from './loot-fixtures.ts';
import { createVsKit, KIT_RELEASE, type VsKit } from './net-driver-kit.ts';

afterEach(() => setSelfId(0));

type Bare<C> = C extends HudCommand ? Omit<C, 'type'> : never;
const cmd = (command: Bare<HudCommand>): HudCommand => ({ type: 'br-command', ...command }) as HudCommand;

interface Rig {
  readonly kit: VsKit;
  readonly driver: MatchDriver;
  /** 最近一个固定步里：记了几次旧位置、照常放的事件、只当播报交上来的事件、说了几次“这一步是跳过去的”。 */
  before: number;
  jumps: number;
  events: SimEvent[];
  skipped: SimEvent[];
  /** syncNet 说过几次“画面要重新进场”。 */
  reentries: number;
  /** 过 n 个固定步（每步：假网络过一帧 → syncNet → step）。 */
  frame(input?: Partial<FighterInput>, n?: number): void;
}

/** 进房间 → 选职业 → 自己开战，走到复制品到手再走 30 步。 */
function startAlone(kit: VsKit = createVsKit(), classId: 'gale' | 'cleaver' = 'gale'): Rig {
  let seeds = 0;
  const driver = new MatchDriver(() => 900 + seeds++, undefined, true, kit.env);
  const rig: Rig = {
    kit, driver, before: 0, jumps: 0, events: [], skipped: [], reentries: 0,
    frame(input = {}, n = 1) {
      for (let i = 0; i < n; i += 1) {
        kit.pump();
        if (driver.syncNet() !== null) rig.reentries += 1;
        rig.before = 0;
        rig.jumps = 0;
        rig.events = [];
        rig.skipped = [];
        driver.step({ ...NO_INPUT, ...input }, {
          beforeStep: () => void (rig.before += 1),
          onEvent: (event) => void rig.events.push(event),
          onSkippedEvent: (event) => void rig.skipped.push(event),
          // 要在最后一步之前说：最后一步的事件是照常交的，得数进新的一轮里。
          onCatchUp: () => {
            rig.jumps += 1;
            expect(rig.before).toBe(0);
            expect(rig.events).toEqual([]);
          },
        });
      }
    },
  };
  const until = (done: () => boolean, what: string): void => {
    for (let i = 0; i < 20 && !done(); i += 1) rig.frame();
    if (!done()) throw new Error(`没等到：${what}`);
  };
  driver.applyCommand(cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: KIT_RELEASE }));
  until(() => driver.hudNet?.phase === 'lobby', '进了房间');
  driver.applyCommand(cmd({ kind: 'select-class', classId }));
  until(() => driver.hudNet?.players[0]?.ready === true, '准备好了');
  driver.applyCommand(cmd({ kind: 'net-start' }));
  until(() => !driver.selecting, '开打');
  rig.frame({}, 30);
  rig.reentries = 0;
  return rig;
}

const server = (rig: Rig): MatchState => rig.kit.server.state!;
/** 服务器最近喂给 0 号的那一条操作。 */
const lastFed = (rig: Rig): FighterInput | undefined => rig.kit.server.fed.at(-1)?.[0];

describe('页面被切走（画面帧停了，网络和定时器照常）', () => {
  it('切走 20 秒：服务器那头人一直连着、没换成电脑，角色站住不再往前走；切回来不重连，一步追上', () => {
    const rig = startAlone();
    const { kit, driver } = rig;
    rig.frame({ moveX: 1 }, 30);
    expect(lastFed(rig)).toMatchObject({ moveX: 1 });
    const me = server(rig).fighters[0]!;

    // 切走：只有网络和定时器在走。
    kit.pump(60);
    expect(lastFed(rig)).toMatchObject({ moveX: 0, moveZ: 0, dash: false });
    const stoodAt = [me.x, me.z];
    kit.pump(19 * 60);
    // 改之前：第 10 秒被服务器按“太久没说话”断开，角色交给电脑。
    expect(kit.room.snapshot().players).toMatchObject([{ name: '阿青', connected: true, seat: 0 }]);
    expect(me.isBot).toBe(false);
    expect([me.x, me.z]).toEqual(stoodAt);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.reports).toEqual([]);
    const behind = server(rig).tick - driver.state.tick;
    expect(behind).toBeGreaterThan(1100);

    // 切回来的第一个固定步：追到只差缓冲那两三步；只记一次旧位置（画面从倒数第二步插到最后一步）。
    rig.frame();
    expect(server(rig).tick - driver.state.tick).toBeLessThanOrEqual(4);
    expect(rig.before).toBe(1);
    expect(rig.reentries).toBe(0);
    expect(driver.hudNet!.phase).toBe('playing');
    // 之后照常一步一条，按键照常到服务器。
    rig.frame({ moveX: -1 }, 20);
    expect(rig.before).toBeLessThanOrEqual(2);
    expect(lastFed(rig)).toMatchObject({ moveX: -1 });
    expect(kit.sockets).toHaveLength(1);
  });

  it('切走 5 秒，这期间有人倒下：回来那一步不放中间的特效，只把播报交上来；最后一步的事件照常', () => {
    const rig = startAlone();
    const { kit, driver } = rig;
    const killAt = server(rig).tick + 120;
    kit.server.afterStep = (state) => {
      if (state.tick === killAt) killFighter(state, state.fighters[5]!, 'circle', -1);
    };
    kit.pump(5 * 60);
    const queued = driver.net!.session.queued;
    expect(queued).toBeGreaterThan(290);
    rig.frame();
    // 一步打完了排着的那三百来条（改之前一步最多 4 条，要快进 1.7 秒）。
    expect(driver.net!.session.queued).toBeLessThanOrEqual(3);
    expect(rig.before).toBe(1);
    expect(rig.skipped.map((e) => e.type)).toContain('fighter-death');
    expect(rig.skipped.every(isAnnouncement)).toBe(true);
    expect(driver.state.fighters[5]!.alive).toBe(false);
    expect(driver.netStarved).toBe(false);
    // 这一步是跳过去的：画面层靠它把“这只怪我打了几下”重新数（中间那些步的出手、普通怪的死活它都没看到）。
    expect(rig.jumps).toBe(1);
    rig.frame();
    expect(rig.jumps).toBe(0);
    // 落后不到半秒的照旧一步几条地追，每一条都记旧位置、放事件。
    kit.pump(20);
    rig.frame();
    expect(rig.before).toBeGreaterThanOrEqual(2);
    expect(rig.before).toBeLessThanOrEqual(4);
    expect(rig.skipped).toEqual([]);
    expect(rig.jumps).toBe(0);
  });

  // 复审后补：补丁攒满一分钟（3600 条）要重新要底稿。改之前是断开、等 1 秒再连：这 1 秒里电脑替他打，别人看到“掉线了”“回来了”。
  for (const seconds of [61, 75, 300]) {
    it(`切走 ${seconds} 秒（超过一分钟）：回来当场换一条连接要新底稿，电脑一步都没替他打，别人看不到他掉线`, () => {
      const rig = startAlone();
      const { kit, driver } = rig;
      // 对局中途进来的另一个人（没有座位，只收房间名单和提示）：看他眼里这个人掉没掉线。
      const other = kit.raw('乙');
      rig.frame({ moveX: 1 }, 30);
      let botSteps = 0;
      kit.server.afterStep = (state) => void (botSteps += state.fighters[0]!.isBot ? 1 : 0);
      const seen = (): number => other.messages.length;
      const before = seen();
      kit.pump(seconds * 60);
      expect(kit.sockets).toHaveLength(1);
      // 回来：第一步就开了新连接（不等 1 秒），几步之内拿到新底稿接着走。
      const backAt = kit.clock.now;
      let lostFrames = 0;
      for (let i = 0; i < 90; i += 1) {
        rig.frame();
        if (driver.hudNet!.phase !== 'playing') lostFrames += 1;
      }
      expect(kit.sockets).toHaveLength(2);
      expect(kit.sockets[1]!.bornAt - backAt).toBeLessThan(100);
      expect(lostFrames).toBeLessThanOrEqual(4);
      expect(botSteps).toBe(0);
      expect(server(rig).fighters[0]!.isBot).toBe(false);
      expect(kit.room.snapshot().players.find((p) => p.name === '阿青')).toMatchObject({ connected: true, seat: 0 });
      // 别人那里：没有“掉线了 / 回来了”的提示，名单里他也一直连着。
      const news = other.messages.slice(before);
      expect(news.filter((m) => m.t === 'notice')).toEqual([]);
      for (const m of news) if (m.t === 'room') expect(m.players.find((p) => p.name === '阿青')?.connected).toBe(true);
      // 同一局接上：不重建摆设，追到只差缓冲，操作照常到服务器；旧连接已经放开。
      expect(rig.reentries).toBe(1);
      expect(server(rig).tick - driver.state.tick).toBeLessThanOrEqual(4);
      expect(kit.sockets[0]!.state).toBe('closed');
      expect(kit.room.snapshot().connections).toBe(2);
      rig.frame({ moveX: -1 }, 20);
      expect(kit.sockets[1]!.sent.filter((t) => t.startsWith('{"t":"in"')).length).toBeGreaterThanOrEqual(15);
      // 站了五分钟的那一次，人已经被风暴收走了：倒下的人的操作服务器不喂给规则。
      if (server(rig).fighters[0]!.alive) expect(lastFed(rig)).toMatchObject({ moveX: -1 });
      expect(kit.sockets).toHaveLength(2);
    });
  }

  // 复审后补：画面帧停了以后替玩家发的那条“什么都不按”，在服务器眼里等于“松过手了”。
  it('按着方向开的对比窗口，画面卡 1 秒：窗口不会被恢复以后还按着的方向键关掉（改之前必关）；真切走 5 秒以上才替他松手站住', () => {
    const rig = startAlone();
    const { kit, driver } = rig;
    const me = server(rig).fighters[0]!;
    me.autoDismantleBelow = 0;
    placeLoot(server(rig), me.x - 1.2, me.z, 'helmet', 3);
    rig.frame({}, 10);
    rig.frame({ moveX: 1, interact: true });
    rig.frame({ moveX: 1 }, 20);
    expect(me.looting).toMatchObject({ moveArmed: false });
    expect(driver.state.fighters[selfId()]!.looting).not.toBeNull();
    // 画面卡 1 秒（网络和定时器照常），手一直按着方向。
    kit.pump(60);
    expect(me.looting).toMatchObject({ moveArmed: false });
    rig.frame({ moveX: 1 }, 40);
    expect(me.looting).not.toBeNull();
    expect(kit.server.events.get('loot-close@0') ?? 0).toBe(0);
    // 真的切走了（5 秒）：照发那条“站住”——窗口要是被别人拿空关掉了，人不能照着切走前的方向一直走下去。
    kit.pump(5 * 60);
    expect(lastFed(rig)).toMatchObject({ moveX: 0, moveZ: 0 });
    expect(me.looting).toMatchObject({ moveArmed: true });
  });

  it('没开对比窗口时照旧：画面帧停半秒多一点就替他站住', () => {
    const rig = startAlone();
    rig.frame({ moveX: 1 }, 30);
    expect(lastFed(rig)).toMatchObject({ moveX: 1 });
    rig.kit.pump(70);
    expect(lastFed(rig)).toMatchObject({ moveX: 0, moveZ: 0 });
  });

  it('哪些事件算播报：倒下、缩圈、决战、首领、对局结束、自己的装备和境界提示；出手、冲刺、前摇、掉落都不算', () => {
    const type = (t: string, extra: object = {}): SimEvent => ({ type: t, ...extra }) as unknown as SimEvent;
    for (const t of ['fighter-death', 'boss-spawn', 'circle-shrink-start', 'circle-shrink-end', 'showdown', 'match-end', 'loot-replace', 'loot-dismantle', 'loot-taken-by-other', 'loot-close', 'realm-up']) {
      expect(isAnnouncement(type(t)), t).toBe(true);
    }
    for (const t of ['attack', 'dash', 'whirlwind', 'cast-start', 'cast-release', 'class-proc', 'loot-drop', 'bag-drop', 'loot-open', 'exp-gain']) expect(isAnnouncement(type(t)), t).toBe(false);
    expect(isAnnouncement(type('monster-death', { tier: 1 }))).toBe(false);
  });
});

describe('上行卡住（Wi-Fi 抖了一下），攒下的操作一起到', () => {
  for (const frames of [66, 120, 240]) {
    it(`卡 ${frames} 帧（${(frames / 60).toFixed(1)} 秒）一直按着方向：恢复以后不会被服务器当成“发得太多太快”断开`, () => {
      const rig = startAlone();
      const { kit, driver } = rig;
      rig.frame({ moveZ: 1 }, 30);
      const socket = kit.live!;
      const sentBefore = socket.sent.filter((t) => t.startsWith('{"t":"in"')).length;
      kit.holdUplink = true;
      rig.frame({ moveZ: 1 }, frames);
      const sentDuring = socket.sent.filter((t) => t.startsWith('{"t":"in"')).length - sentBefore;
      // 服务器不回话以后就少发了：改之前是每帧一条，66 帧攒 66 条，和恢复后的那一秒加起来超过 120 条。
      expect(sentDuring).toBeLessThan(frames * 0.75);
      expect(sentDuring).toBeGreaterThan(UNACKED_MAX);
      kit.holdUplink = false;
      kit.releaseUplink();
      rig.frame({ moveZ: 1 }, 180);
      expect(kit.sockets).toHaveLength(1);
      expect(kit.live).toBe(socket);
      expect(driver.hudNet).toMatchObject({ phase: 'playing', notice: '' });
      expect(kit.reports).toEqual([]);
      expect(rig.reentries).toBe(0);
      expect(server(rig).fighters[0]!.isBot).toBe(false);
      expect(lastFed(rig)).toMatchObject({ moveZ: 1 });
    });
  }

  // 复审后补：卡得再久一点、玩家又在连按键（发现没反应的人都会这么按），攒下的加上恢复后那一秒照常发的，以前会超过服务器一秒 120 条的上限。
  for (const [frames, everyFrames] of [[270, 15], [294, 15], [270, 10], [480, 0], [570, 10]] as const) {
    const what = everyFrames === 0 ? '只按着方向' : `每 ${everyFrames} 帧按一下空格 / Q / F`;
    it(`卡 ${(frames / 60).toFixed(1)} 秒、${what}：恢复以后不会被服务器当成“发得太多太快”断开，电脑一步都没替他打`, () => {
      const rig = startAlone();
      const { kit, driver } = rig;
      rig.frame({ moveZ: 1 }, 30);
      const socket = kit.live!;
      let botSteps = 0;
      kit.server.afterStep = (state) => void (botSteps += state.fighters[0]!.isBot ? 1 : 0);
      kit.holdUplink = true;
      for (let i = 0; i < frames; i += 1) {
        const press = everyFrames > 0 && i % everyFrames === 0;
        const key = Math.floor(i / Math.max(1, everyFrames)) % 3;
        rig.frame({ moveZ: 1, dash: press && key === 0, whirlwind: press && key === 1, interact: press && key === 2 });
      }
      kit.holdUplink = false;
      // 攒下的（操作和每秒一条的 ping）在同一瞬间到服务器。
      const burst = kit.releaseUplink();
      expect(burst).toBeLessThan(100);
      rig.frame({ moveZ: 1 }, 240);
      expect(kit.sockets).toHaveLength(1);
      expect(kit.live).toBe(socket);
      expect(kit.reports).toEqual([]);
      expect(driver.hudNet).toMatchObject({ phase: 'playing', notice: '' });
      expect(rig.reentries).toBe(0);
      expect(botSteps).toBe(0);
      // 恢复以后操作照常到服务器，限速不会赖着不走：最后一秒还是每步一条。
      expect(lastFed(rig)).toMatchObject({ moveZ: 1 });
      const before = socket.sent.filter((t) => t.startsWith('{"t":"in"')).length;
      rig.frame({ moveZ: 1 }, 60);
      expect(socket.sent.filter((t) => t.startsWith('{"t":"in"')).length - before).toBe(60);
    });
  }

  it('卡住的时候按的键一条不少：按了一下 Q、两下 F，恢复以后服务器喂给规则的正好是一下 Q、两下 F', () => {
    const rig = startAlone();
    const { kit } = rig;
    kit.holdUplink = true;
    for (let i = 0; i < 90; i += 1) rig.frame({ moveX: 1, whirlwind: i === 10, interact: i === 40 || i === 70 });
    kit.holdUplink = false;
    kit.releaseUplink();
    rig.frame({ moveX: 1 }, 60);
    const fed = kit.server.fed.map((row) => row[0]).filter((i): i is FighterInput => i !== undefined);
    expect(fed.filter((i) => i.whirlwind)).toHaveLength(1);
    expect(fed.filter((i) => i.interact)).toHaveLength(2);
    expect(kit.sockets).toHaveLength(1);
  });

  it('平时（服务器照常在收）每个固定步一条，一条不少发', () => {
    const rig = startAlone();
    const socket = rig.kit.live!;
    const before = socket.sent.filter((t) => t.startsWith('{"t":"in"')).length;
    rig.frame({ moveX: 1 }, 300);
    expect(socket.sent.filter((t) => t.startsWith('{"t":"in"')).length - before).toBe(300);
  });
});

describe('自己刚按的那一下还没在复制品上显出来', () => {
  it('空格：发出去以后、复制品上显出“在冲刺”之前，驱动一直说“还在路上”，中间没有一步两头都不认', () => {
    const rig = startAlone();
    const { driver } = rig;
    const self = () => driver.state.fighters[selfId()]!;
    expect(driver.netPressPending('dash')).toBe(false);
    // 按下的那一步之前，照复制品看空格交上去会冲出去。
    expect(driver.netKeyWait(self(), keyWait(self(), driver.state.tick))).toMatchObject({ dash: false, dashStarts: true });
    rig.frame({ moveX: 1, dash: true });
    const seen: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const pending = driver.netPressPending('dash');
      const shown = self().dashTicks > 0;
      seen.push(pending ? (shown ? 'both' : 'pending') : shown ? 'shown' : 'none');
      // 还在路上的时候：照“正在冲刺”办——后按的空格和 Q 都先留着。
      const wait = driver.netKeyWait(self(), keyWait(self(), driver.state.tick));
      if (pending) expect(wait).toMatchObject({ dash: true, whirlwind: true, dashStarts: false });
      rig.frame({ moveX: 1 });
    }
    const firstShown = seen.findIndex((s) => s === 'shown' || s === 'both');
    // 复制品晚了至少两步才显出来（改之前这两三步里按的 Q 会被当成“现在能用”发上去，服务器不理）。
    expect(firstShown).toBeGreaterThanOrEqual(2);
    expect(seen.slice(0, firstShown).every((s) => s === 'pending')).toBe(true);
    expect(rig.kit.server.events.get('dash@0')).toBe(1);
    // 显出来以后就不再算“在路上”。
    rig.frame({}, 40);
    expect(driver.netPressPending('dash')).toBe(false);
  });

  it('F：发出去以后到服务器的结果打到复制品上之前算“在路上”；结果到了（哪怕什么都没捡到）就不算了', () => {
    const rig = startAlone();
    const { driver } = rig;
    rig.frame({ interact: true });
    expect(driver.netPressPending('interact')).toBe(true);
    let steps = 0;
    while (driver.netPressPending('interact') && steps < 40) {
      rig.frame();
      steps += 1;
    }
    expect(steps).toBeGreaterThanOrEqual(2);
    expect(steps).toBeLessThanOrEqual(8);
    expect(driver.state.fighters[selfId()]!.looting).toBeNull();
  });

  it('冷却没好的空格服务器本来就不理：不记“在路上”，后面的键不用白等；断了线的、换了一局的也不留', () => {
    const rig = startAlone(createVsKit(), 'cleaver');
    const { driver, kit } = rig;
    const self = () => driver.state.fighters[selfId()]!;
    const press = (): void => {
      driver.netKeyWait(self(), keyWait(self(), driver.state.tick));
      kit.pump();
      driver.syncNet();
      driver.step({ ...NO_INPUT, dash: true });
    };
    press();
    expect(driver.netPressPending('dash')).toBe(true);
    rig.frame({}, 20);
    expect(self().skillCdTicks[0]).toBeGreaterThan(1);
    expect(driver.netPressPending('dash')).toBe(false);
    press();
    expect(driver.netPressPending('dash')).toBe(false);
    // 在路上的时候断了线：重新接上以后不算了。
    rig.frame({}, 600);
    press();
    expect(driver.netPressPending('dash')).toBe(true);
    kit.cut(kit.live!);
    rig.frame({}, 120);
    expect(kit.sockets).toHaveLength(2);
    expect(driver.hudNet!.phase).toBe('playing');
    expect(driver.netPressPending('dash')).toBe(false);
    // 单机：永远不算，键怎么留原样返回。
    const solo = new MatchDriver(() => 7, undefined, true);
    const base = keyWait(solo.state.fighters[0], 0);
    expect(solo.netKeyWait(solo.state.fighters[0], base)).toBe(base);
    expect(solo.netPressPending('dash')).toBe(false);
    expect(solo.netToken).toBeNull();
  });
});

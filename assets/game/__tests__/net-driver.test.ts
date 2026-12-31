/**
 * 局域网对战：对局驱动的“联网那一半”（match-driver.ts + net-driver.ts + net-client.ts），不装引擎。
 * 另一头是一个真的房间和真的规则（见 net-driver-kit.ts），中间没有任何真的网络。
 *
 * 覆盖：从 HUD 的三条命令（进房间、选职业、开战）走到联网对局；自己是几号跟着服务器给的座位；
 * 驱动手里的状态就是会话的复制品、从不交给 stepMatch；每打一条补丁前后调的钩子和事件；操作到了服务器；
 * 搜刮的点击照旧并进操作；对战里不生效的命令；断线重连、补丁坏了重连；打完 → 回房间 → 第二局换了座位；
 * 中途进来等下一局；被拒；发得太密时压住。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FighterInput, MatchState, SimEvent } from '../../sim/types.ts';
import type { HudCommand } from '../../shared/royale-protocol.ts';
import { buildHudState } from '../hud-bridge.ts';
import { MatchDriver, NO_INPUT } from '../match-driver.ts';
import { INPUT_MAX_PER_SECOND } from '../net-driver.ts';
import { selfId, setSelfId } from '../self-id.ts';
import { placeLoot } from './loot-fixtures.ts';
import { createVsKit, KIT_RELEASE, type VsKit } from './net-driver-kit.ts';

/** 被 stepMatch 走过的每一份状态（服务器那一份会在里面；复制品绝不该在）。 */
const stepped = vi.hoisted(() => new Set<object>());
vi.mock('../../sim/match.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../sim/match.ts')>();
  return {
    ...real,
    stepMatch: (state: MatchState, inputs: readonly (FighterInput | undefined)[]) => {
      stepped.add(state);
      real.stepMatch(state, inputs);
    },
  };
});

afterEach(() => {
  setSelfId(0);
  stepped.clear();
});

type Bare<C> = C extends HudCommand ? Omit<C, 'type'> : never;
const cmd = (command: Bare<HudCommand>): HudCommand => ({ type: 'br-command', ...command }) as HudCommand;
const JOIN = cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: KIT_RELEASE });

interface Rig {
  readonly kit: VsKit;
  readonly driver: MatchDriver;
  /** syncNet 每次说“画面要重新进场”时记一笔。 */
  readonly changes: { rebuildScenery: boolean; selfId: number; matchId: number }[];
  /** 钩子收到的事件、beforeStep 调了几次、成功打了几条补丁。 */
  readonly events: SimEvent[];
  before: number;
  applied: number;
  /** 驱动手里出现过的每一份状态。 */
  readonly states: Set<MatchState>;
  /** 过 n 个固定步（每步：假网络过一帧 → syncNet → step）。 */
  frame(input?: Partial<FighterInput>, n?: number): void;
  /** 一直走到 done() 为真；走了 max 步还不成就抛错。 */
  until(done: () => boolean, max: number, what: string): void;
}

function createRig(kit: VsKit = createVsKit()): Rig {
  let seeds = 0;
  const driver = new MatchDriver(() => 500 + seeds++, undefined, true, kit.env);
  const rig: Rig = {
    kit, driver, changes: [], events: [], before: 0, applied: 0, states: new Set([driver.state]),
    frame(input = {}, n = 1) {
      for (let i = 0; i < n; i += 1) {
        kit.pump();
        const change = driver.syncNet();
        if (change !== null) rig.changes.push({ ...change, selfId: selfId(), matchId: driver.matchId });
        rig.states.add(driver.state);
        driver.step({ ...NO_INPUT, ...input }, {
          beforeStep: (state) => {
            expect(state).toBe(driver.state);
            rig.before += 1;
          },
          onEvent: (event) => void rig.events.push(event),
        });
      }
    },
    until(done, max, what) {
      for (let i = 0; i < max; i += 1) {
        if (done()) return;
        rig.frame();
      }
      if (!done()) throw new Error(`走了 ${max} 步还没等到：${what}`);
    },
  };
  return rig;
}

/** 进房间，并开始数“成功打了几条补丁”。 */
function join(rig: Rig, command: HudCommand = JOIN): void {
  expect(rig.driver.applyCommand(command)).toBe(true);
  const session = rig.driver.net!.session;
  const real = session.applyNextTick;
  session.applyNextTick = () => {
    const result = real();
    if (result.ok) rig.applied += 1;
    return result;
  };
}

/** 进房间 → 选职业 → 自己开战，走到复制品到手。 */
function startAlone(rig: Rig): void {
  join(rig);
  rig.until(() => rig.driver.hudNet?.phase === 'lobby', 10, '进了房间');
  rig.driver.applyCommand(cmd({ kind: 'select-class', classId: 'gale' }));
  rig.until(() => rig.driver.hudNet?.players[0]?.ready === true, 10, '准备好了');
  rig.driver.applyCommand(cmd({ kind: 'net-start' }));
  rig.until(() => !rig.driver.selecting, 10, '开打');
}

const serverState = (rig: Rig): MatchState => rig.kit.server.state!;
const inputsOf = (rig: Rig, seat: number): FighterInput[] => rig.kit.server.fed.map((row) => row[seat]).filter((i): i is FighterInput => i !== undefined);

describe('局域网对战的对局驱动', () => {
  it('没收到 net-join：还是单机，不开连接；房间的命令不起作用', () => {
    const kit = createVsKit();
    const rig = createRig(kit);
    const { driver } = rig;
    expect(driver.networked).toBe(false);
    expect(driver.hudNet).toBeUndefined();
    expect(driver.netFocus).toBeNull();
    expect(driver.netStarved).toBe(false);
    expect(driver.syncNet()).toBeNull();
    expect(driver.applyCommand(cmd({ kind: 'net-start' }))).toBe(false);
    expect(driver.applyCommand(cmd({ kind: 'net-again' }))).toBe(false);
    // 写得不对的“进房间”不理。
    expect(driver.applyCommand({ type: 'br-command', kind: 'net-join', name: 5, aspect: 0, build: '' } as unknown as HudCommand)).toBe(false);
    expect(driver.net).toBeNull();
    expect(driver.applyCommand(cmd({ kind: 'select-class', classId: 'gale' }))).toBe(true);
    driver.reportAspect(2.2);
    for (let i = 0; i < 30; i += 1) {
      expect(driver.syncNet()).toBeNull();
      driver.step({ ...NO_INPUT, moveX: 1 });
    }
    expect(driver.state.tick).toBe(30);
    expect(stepped.has(driver.state)).toBe(true);
    expect(driver.canRestart()).toBe(false);
    driver.dispose();
    expect(kit.sockets).toHaveLength(0);
    expect('net' in buildHudState(driver.state, driver.matchId, 0, [], () => [], driver.classSelect, driver.hudNet)).toBe(false);
  });

  it('进房间 → 选职业 → 房主开战：进了联网对局，状态就是会话的复制品', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    const backdrop = driver.state;
    join(rig);
    // 还没连上：正在进房间；画面垫着原来那一局（时间不走），选职业界面开着。
    expect(driver.networked).toBe(true);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.sockets[0]!.url).toBe('wss://play.test:8843/__vs');
    expect(driver.hudNet).toMatchObject({ phase: 'connecting', players: [] });
    expect(driver.classSelect).toEqual({ chosen: null });
    expect(driver.state).toBe(backdrop);
    rig.frame({ moveX: 1, dash: true }, 5);
    expect(driver.hudNet).toMatchObject({ phase: 'lobby', host: true, waiting: false, players: [{ name: '阿青', ready: false, self: true, host: true }] });
    expect(driver.classSelect).toEqual({ chosen: null });
    expect(driver.selecting).toBe(true);
    expect(driver.state).toBe(backdrop);
    expect(backdrop.tick).toBe(0);
    expect(driver.netFocus).toBeNull();
    // 没准备好时点开战：服务器不理。
    driver.applyCommand(cmd({ kind: 'net-start' }));
    rig.frame({}, 5);
    expect(driver.selecting).toBe(true);
    // 选职业 = 准备好了；'auto' 在对战里不算。
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'auto' }));
    rig.frame({}, 3);
    expect(driver.hudNet!.players[0]).toMatchObject({ ready: false, classId: null });
    expect(driver.applyCommand(cmd({ kind: 'select-class', classId: 'mist' }))).toBe(false);
    rig.frame({}, 3);
    expect(driver.hudNet!.players[0]).toMatchObject({ ready: true, classId: 'mist' });
    expect(driver.classSelect).toEqual({ chosen: null });
    expect(rig.changes).toEqual([]);
    const matchIdBefore = driver.matchId;
    expect(driver.applyCommand(cmd({ kind: 'net-start' }))).toBe(false);
    rig.until(() => !driver.selecting, 10, '开打');
    // 复制品到手：先改了“自己是几号”，再换状态，画面重新进场（新地图）。
    expect(rig.changes).toEqual([{ rebuildScenery: true, selfId: 0, matchId: matchIdBefore + 1 }]);
    const session = driver.net!.session;
    expect(driver.state).toBe(session.replica);
    expect(driver.state).not.toBe(backdrop);
    expect(driver.classSelect).toBeUndefined();
    expect(driver.hudNet!.phase).toBe('playing');
    expect(session.seat).toBe(0);
    expect(driver.state.fighters[0]).toMatchObject({ name: '阿青', classId: 'mist' });
    expect(driver.netFocus).toBe(0);
    rig.frame({}, 60);
    expect(driver.state.tick).toBeGreaterThan(50);
    expect(driver.state).toBe(session.replica);
    // 垫着的那一局自始至终没走过一步；整个过程只开过一条连接。
    expect(backdrop.tick).toBe(0);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.reports).toEqual([]);
    driver.dispose();
    expect(kit.sockets[0]!.state).toBe('closed');
  });

  it('已经在单机里开打了才收到 net-join：换成一局新建的、时间不走的垫在后面；调试开关关掉', () => {
    const rig = createRig();
    const { driver } = rig;
    driver.applyCommand(cmd({ kind: 'autopilot', value: 1 }));
    driver.applyCommand(cmd({ kind: 'timescale', value: 8 }));
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'cleaver' }));
    driver.step(NO_INPUT);
    const played = driver.state;
    expect(played.tick).toBe(8);
    join(rig);
    expect(driver.state).not.toBe(played);
    expect(driver.state.seed).not.toBe(played.seed);
    expect(driver.selecting).toBe(true);
    expect([driver.autopilot, driver.timescale]).toEqual([false, 1]);
    expect(driver.state.fighters[0]!.isBot).toBe(false);
    rig.frame({ moveX: 1 }, 10);
    expect(driver.state.tick).toBe(0);
    // 再发一次 net-join 不会开第二条连接。
    expect(driver.applyCommand(JOIN)).toBe(false);
    expect(rig.kit.sockets).toHaveLength(1);
  });

  it('第二个进房间的人坐 1 号：自己是几号跟着服务器给的座位', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    const host = kit.raw('老房主');
    join(rig);
    rig.until(() => driver.hudNet?.phase === 'lobby', 10, '进了房间');
    expect(driver.hudNet).toMatchObject({ host: false, players: [{ name: '老房主', host: true, self: false }, { name: '阿青', host: false, self: true }] });
    // 不是房主：开战发不出去。
    driver.applyCommand(cmd({ kind: 'net-start' }));
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'bloodpact' }));
    host.pick('cleaver');
    rig.frame({}, 5);
    expect(driver.selecting).toBe(true);
    host.send({ t: 'start' });
    rig.until(() => !driver.selecting, 10, '开打');
    expect(selfId()).toBe(1);
    expect(rig.changes).toEqual([{ rebuildScenery: true, selfId: 1, matchId: driver.matchId }]);
    expect(driver.net!.session.seat).toBe(1);
    expect(driver.state.fighters[1]).toMatchObject({ name: '阿青', classId: 'bloodpact' });
    expect(driver.state.fighters[0]).toMatchObject({ name: '老房主', classId: 'cleaver' });
    expect(driver.netFocus).toBe(1);
    // 操作进的是 1 号那一格。
    rig.frame({ moveZ: 1 }, 30);
    expect(inputsOf(rig, 1).filter((i) => i.moveZ === 1).length).toBeGreaterThan(20);
    expect(inputsOf(rig, 0).every((i) => i.moveZ === 0)).toBe(true);
  });

  it('复制品从不交给 stepMatch；每打一条补丁前调一次 beforeStep，自己的位置就是服务器那一步的位置', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    startAlone(rig);
    const session = driver.net!.session;
    let lastTick = driver.state.tick;
    let starvedSteps = 0;
    for (let i = 0; i < 240; i += 1) {
      const before = rig.before, applied = rig.applied;
      rig.frame({ moveX: i < 120 ? 1 : -1, moveZ: 0.5 });
      // 这一步打了几条就记了几次旧位置；一条没打就一次不记，并且报“没有新的一步”。
      expect(rig.before - before).toBe(rig.applied - applied);
      expect(driver.netStarved).toBe(rig.applied === applied);
      if (rig.applied === applied) starvedSteps += 1;
      const state = driver.state;
      expect(state).toBe(session.replica);
      expect(state.tick).toBeGreaterThanOrEqual(lastTick);
      expect(state.tick).toBeLessThanOrEqual(serverState(rig).tick);
      lastTick = state.tick;
      const at = kit.server.track.get(state.tick);
      if (at !== undefined) expect([state.fighters[0]!.x, state.fighters[0]!.z]).toEqual([at[0], at[1]]);
    }
    expect(rig.applied).toBeGreaterThan(200);
    expect(starvedSteps).toBeLessThan(10);
    expect(lastTick).toBeGreaterThan(200);
    // 服务器那一份走过；驱动手里出现过的状态里，只有复制品之前垫着的那一局可能在（它也没走过）。
    expect(stepped.has(serverState(rig))).toBe(true);
    expect(rig.states.size).toBe(2);
    for (const state of rig.states) expect(stepped.has(state)).toBe(false);
    expect(stepped.size).toBe(1);
  });

  it('操作到了服务器：按住方向，服务器上的自己在走；只按一帧的冲刺正好冲一次，事件原样回到钩子里', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    startAlone(rig);
    rig.frame({}, 10);
    const me = serverState(rig).fighters[0]!;
    const from = { x: me.x, z: me.z };
    rig.frame({ moveX: 1 }, 60);
    rig.frame({}, 10);
    const walked = Math.hypot(me.x - from.x, me.z - from.z);
    expect(walked).toBeGreaterThan(2);
    const held = inputsOf(rig, 0).filter((i) => i.moveX === 1).length;
    expect(held).toBeGreaterThanOrEqual(58);
    expect(held).toBeLessThanOrEqual(62);
    // 复制品上的自己也到了同一个地方。
    expect(Math.hypot(driver.state.fighters[0]!.x - me.x, driver.state.fighters[0]!.z - me.z)).toBeLessThan(0.01);

    expect(kit.server.events.get('dash@0') ?? 0).toBe(0);
    rig.frame({ dash: true });
    rig.frame({}, 30);
    expect(inputsOf(rig, 0).filter((i) => i.dash).length).toBe(1);
    expect(kit.server.events.get('dash@0')).toBe(1);
    expect(rig.events.filter((e) => e.type === 'dash' && e.fighterId === 0)).toHaveLength(1);
    // 每局第一步带一次自动分解的设置，之后不再带。
    const settings = inputsOf(rig, 0).filter((i) => i.autoDismantleBelow !== undefined);
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ autoDismantleBelow: driver.autoDismantleBelow, autoKeepMain: true });
    // 服务器答了流水号，会话没有要重连。
    expect(driver.net!.session.lastAck).toBeGreaterThan(90);
    expect(kit.reports).toEqual([]);
  });

  it('搜刮的点击照旧并进操作：拾取、带着窗口里那一件的编号、替换；点的不是眼前这一件就不发', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    startAlone(rig);
    rig.frame({}, 5);
    const me = serverState(rig).fighters[0]!;
    kit.server.beforeStep = (state) => {
      kit.server.beforeStep = null;
      placeLoot(state, me.x + 0.3, me.z, 'weapon', 5);
    };
    rig.until(() => driver.state.loot.some((l) => l.alive && Math.hypot(l.x - me.x, l.z - me.z) < 1), 20, '散装备出现在复制品上');
    const sentBefore = kit.live!.sent.length;
    driver.applyCommand(cmd({ kind: 'loot-interact' }));
    expect(driver.interactPending).toBe(true);
    rig.until(() => driver.state.fighters[0]!.looting !== null, 30, '窗口开了');
    const looting = driver.state.fighters[0]!.looting!;
    expect(inputsOf(rig, 0).filter((i) => i.interact)).toHaveLength(1);
    // 开窗以前发的操作 lootUid 是 0；开窗以后带着窗口里那一件的编号。
    rig.frame({}, 3);
    const sent = kit.live!.sent.slice(sentBefore).map((text) => JSON.parse(text) as { t: string; lootUid?: number }).filter((m) => m.t === 'in');
    expect(sent[0]!.lootUid).toBe(0);
    expect(sent[sent.length - 1]!.lootUid).toBe(looting.itemUid);
    // 点的是别的一件（窗口已经跳走了）：不发。
    rig.until(() => driver.state.tick >= looting.decideTick, 200, '过了防误触时间');
    driver.applyCommand(cmd({ kind: 'loot-choice', choice: 'replace', itemUid: looting.itemUid + 999 }));
    rig.frame({}, 10);
    expect(inputsOf(rig, 0).filter((i) => i.lootChoice !== 'none')).toHaveLength(0);
    expect(driver.state.fighters[0]!.looting).not.toBeNull();
    driver.applyCommand(cmd({ kind: 'loot-choice', choice: 'replace', itemUid: looting.itemUid }));
    rig.until(() => driver.state.fighters[0]!.gear[0]?.uid === looting.itemUid, 30, '换上了');
    expect(inputsOf(rig, 0).filter((i) => i.lootChoice === 'replace')).toHaveLength(1);
    expect(me.gear[0]?.uid).toBe(looting.itemUid);
    expect(rig.events.some((e) => e.type === 'loot-replace' && e.fighterId === 0)).toBe(true);
    // 改设置：下一条操作带上。
    driver.applyCommand(cmd({ kind: 'auto-dismantle', below: 3 }));
    rig.frame({}, 10);
    expect(me.autoDismantleBelow).toBe(3);
  });

  it('对战里不生效的：重开、换职业、AI 代打、加速；canRestart 永远是 false', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    join(rig);
    rig.frame({}, 5);
    const backdrop = driver.state;
    const idBefore = driver.matchId;
    const forbidden: HudCommand[] = [
      cmd({ kind: 'restart' }), cmd({ kind: 'change-class' }), cmd({ kind: 'autopilot', value: 1 }), cmd({ kind: 'timescale', value: 8 }), JOIN,
    ];
    for (const command of forbidden) expect(driver.applyCommand(command)).toBe(false);
    driver.restart();
    expect(driver.state).toBe(backdrop);
    expect([driver.autopilot, driver.timescale, driver.matchId, driver.canRestart()]).toEqual([false, 1, idBefore, false]);

    driver.applyCommand(cmd({ kind: 'select-class', classId: 'gale' }));
    rig.frame({}, 3);
    driver.applyCommand(cmd({ kind: 'net-start' }));
    rig.until(() => !driver.selecting, 10, '开打');
    rig.frame({}, 20);
    const replica = driver.state;
    const id = driver.matchId;
    for (const command of forbidden) expect(driver.applyCommand(command)).toBe(false);
    driver.restart();
    rig.frame({}, 5);
    expect(driver.state).toBe(replica);
    expect([driver.autopilot, driver.timescale, driver.matchId, driver.selecting]).toEqual([false, 1, id, false]);
    expect(replica.fighters[0]!.isBot).toBe(false);
    expect(serverState(rig).fighters[0]!.isBot).toBe(false);
    // 自己倒下以后也不能自己重开（单机这时可以按 R）。
    kit.server.afterStep = (state) => {
      const f = state.fighters[0]!;
      if (f.alive) {
        f.alive = false;
        f.hp = 0;
        f.deathTick = state.tick;
      }
    };
    rig.until(() => !driver.state.fighters[0]!.alive, 20, '自己倒下了');
    expect(driver.canRestart()).toBe(false);
    expect(driver.applyCommand(cmd({ kind: 'restart' }))).toBe(false);
    expect(driver.state).toBe(replica);
    expect(kit.sockets).toHaveLength(1);
  });

  it('对局中断线：画面留在最后一份上；重连接上是同一局，局号不变，不重建摆设，接着走', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    startAlone(rig);
    rig.frame({ moveX: 1 }, 40);
    const first = driver.state;
    const id = driver.matchId;
    const token = driver.net!.session.token;
    kit.cut(kit.live!);
    rig.frame({ moveX: 1 }, 30);
    expect(driver.hudNet!.phase).toBe('lost');
    expect(driver.state).toBe(first);
    expect(driver.netStarved).toBe(true);
    expect(driver.classSelect).toBeUndefined();
    const frozenAt = first.tick;
    const appliedBefore = rig.applied;
    // 服务器那头电脑接管了。
    expect(serverState(rig).fighters[0]!.isBot).toBe(true);
    rig.until(() => driver.state !== first, 90, '重连接上');
    expect(rig.applied).toBe(appliedBefore);
    expect(first.tick).toBe(frozenAt);
    expect(kit.sockets).toHaveLength(2);
    expect(JSON.parse(kit.sockets[1]!.sent[0]!)).toMatchObject({ t: 'hello', token });
    expect(rig.changes[rig.changes.length - 1]).toEqual({ rebuildScenery: false, selfId: 0, matchId: id });
    expect(driver.state).toBe(driver.net!.session.replica);
    expect(driver.hudNet!.phase).toBe('playing');
    expect(serverState(rig).fighters[0]!.isBot).toBe(false);
    const fedBefore = kit.server.fed.length;
    rig.frame({ moveZ: -1 }, 40);
    expect(driver.state.tick).toBeGreaterThan(frozenAt + 30);
    expect(kit.server.fed.slice(fedBefore).filter((row) => row[0]?.moveZ === -1).length).toBeGreaterThan(30);
    // 电脑代打时可能改过自动分解的门槛：回来以后服务器上还是玩家自己的设置。
    expect(serverState(rig).fighters[0]).toMatchObject({ autoDismantleBelow: driver.autoDismantleBelow, autoKeepMain: driver.autoKeepMain });
    for (const state of rig.states) expect(stepped.has(state)).toBe(false);
  });

  it('补丁坏了：那一条不打（复制品没动），连接自己断开重连，拿到新的底稿接着走', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    startAlone(rig);
    rig.frame({}, 30);
    const first = driver.state;
    let broken = 0;
    kit.tamper = (text) => {
      if (broken > 0 || !text.startsWith('{"t":"tick"')) return text;
      broken += 1;
      // 镜头跟 99 号：没有这个人，整条补丁不合格。
      return `${text.slice(0, -1)},"c":99}`;
    };
    rig.until(() => kit.reports.length > 0, 20, '发现补丁坏了');
    expect(kit.reports[0]).toContain('重连');
    expect(driver.state).toBe(first);
    const tickAtBreak = first.tick;
    rig.until(() => driver.state !== first, 90, '重连接上');
    expect(first.tick).toBe(tickAtBreak);
    expect(kit.sockets).toHaveLength(2);
    rig.frame({}, 30);
    expect(driver.hudNet!.phase).toBe('playing');
    expect(driver.state.tick).toBeGreaterThan(tickAtBreak + 60);
  });

  it('打完 → 房主再来一局 → 回到房间 → 第二局换了座位，画面两次都重新进场', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    const host = kit.raw('老房主');
    join(rig);
    rig.until(() => driver.hudNet?.phase === 'lobby', 10, '进了房间');
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'gale' }));
    host.pick('mist');
    rig.frame({}, 3);
    host.send({ t: 'start' });
    rig.until(() => !driver.selecting, 10, '开打');
    expect(selfId()).toBe(1);
    const firstId = driver.matchId;
    const first = driver.state;
    kit.server.endAtTick = serverState(rig).tick + 20;
    rig.until(() => driver.state.phase === 'finished', 60, '规则判定结束');
    // 判定结束以后服务器还走 3 秒才发“打完了”：这期间状态还是那份复制品，再来一局发不出去。
    expect(driver.hudNet!.phase).toBe('playing');
    driver.applyCommand(cmd({ kind: 'net-again' }));
    rig.until(() => driver.hudNet!.phase === 'ended', 240, '打完了');
    expect(driver.state).toBe(first);
    expect(driver.net!.session.over).not.toBeNull();
    expect(driver.classSelect).toBeUndefined();
    expect(driver.canRestart()).toBe(false);
    // 不是房主：再来一局发不出去。
    driver.applyCommand(cmd({ kind: 'net-again' }));
    rig.frame({}, 10);
    expect(driver.hudNet!.phase).toBe('ended');
    // 房主走了：轮到自己当房主。
    host.leave();
    rig.until(() => driver.hudNet!.host, 10, '当上房主');
    driver.applyCommand(cmd({ kind: 'net-again' }));
    rig.until(() => driver.selecting, 10, '回到房间');
    expect(driver.hudNet).toMatchObject({ phase: 'lobby', host: true, players: [{ name: '阿青', ready: false, classId: null, self: true }] });
    expect(driver.classSelect).toEqual({ chosen: null });
    expect(driver.state).not.toBe(first);
    expect(driver.state.tick).toBe(0);
    expect(driver.net!.session.replica).toBeNull();
    expect(driver.netFocus).toBeNull();
    expect(selfId()).toBe(0);
    expect(rig.changes[rig.changes.length - 1]).toEqual({ rebuildScenery: true, selfId: 0, matchId: firstId + 1 });
    const backdrop = driver.state;
    rig.frame({ moveX: 1 }, 10);
    expect(backdrop.tick).toBe(0);
    // 第二局：这回自己是 0 号。
    kit.server.endAtTick = null;
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'cleaver' }));
    rig.frame({}, 3);
    driver.applyCommand(cmd({ kind: 'net-start' }));
    rig.until(() => !driver.selecting, 10, '第二局开打');
    expect(kit.server.matches).toBe(2);
    expect(selfId()).toBe(0);
    expect(rig.changes[rig.changes.length - 1]).toEqual({ rebuildScenery: true, selfId: 0, matchId: firstId + 2 });
    expect(driver.state).toBe(driver.net!.session.replica);
    expect(driver.state.fighters[0]).toMatchObject({ name: '阿青', classId: 'cleaver' });
    rig.frame({ moveX: 1 }, 30);
    expect(driver.state.tick).toBeGreaterThan(20);
    expect(rig.changes).toHaveLength(3);
    for (const state of rig.states) expect(stepped.has(state)).toBe(false);
    expect(kit.sockets).toHaveLength(1);
  });

  it('对局中途才进来：这一局只能等（选职业界面开着、垫着本地那一局）；那一局打完了报 ended，不再带选职业', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    const host = kit.raw('老房主');
    host.pick('gale');
    host.send({ t: 'start' });
    kit.pump(30);
    join(rig);
    rig.frame({}, 10);
    expect(driver.hudNet).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    expect(driver.classSelect).toEqual({ chosen: null });
    expect(driver.selecting).toBe(true);
    // 等着的人选职业、开战都发不出去。
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'mist' }));
    driver.applyCommand(cmd({ kind: 'net-start' }));
    rig.frame({ moveX: 1 }, 10);
    expect(driver.hudNet!.players.find((p) => p.self)).toMatchObject({ ready: false, classId: null });
    kit.server.endAtTick = serverState(rig).tick + 5;
    rig.until(() => driver.hudNet!.phase === 'ended', 260, '别人那一局打完了');
    expect(driver.classSelect).toBeUndefined();
    expect(driver.selecting).toBe(true);
    expect(driver.net!.session.replica).toBeNull();
    expect(driver.state.tick).toBe(0);
    expect(rig.changes).toEqual([]);
    host.send({ t: 'again' });
    rig.until(() => driver.hudNet!.phase === 'lobby', 10, '回到选职业');
    expect(driver.hudNet!.waiting).toBe(false);
    expect(driver.classSelect).toEqual({ chosen: null });
  });

  it('进不去（版本对不上）：报 refused，不重连，永远开不了打', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    join(rig, cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: 'another-build' }));
    rig.frame({}, 5);
    expect(driver.hudNet!.phase).toBe('refused');
    expect(driver.hudNet!.notice).not.toBe('');
    expect(driver.net!.session.refusedReason).toBe('build');
    // 被拒以后不带选职业（界面自己会留着那句原因）。
    expect(driver.classSelect).toBeUndefined();
    driver.applyCommand(cmd({ kind: 'select-class', classId: 'gale' }));
    driver.applyCommand(cmd({ kind: 'net-start' }));
    driver.applyCommand(cmd({ kind: 'net-again' }));
    rig.frame({ moveX: 1 }, 60 * 20);
    expect(driver.hudNet!.phase).toBe('refused');
    expect(kit.sockets).toHaveLength(1);
    expect(kit.sockets[0]!.state).toBe('closed');
    expect(kit.server.matches).toBe(0);
    expect(driver.selecting).toBe(true);
    expect(driver.state.tick).toBe(0);
    expect(rig.changes).toEqual([]);
    expect(driver.canRestart()).toBe(false);
  });

  it('卡了一下连着补好多个固定步：一秒里发出去的操作压在 100 条以内，压着的按键并进后面那一条', () => {
    const rig = createRig();
    const { driver, kit } = rig;
    startAlone(rig);
    rig.frame({}, 30);
    const socket = kit.live!;
    const ins = () => socket.sent.filter((text) => text.startsWith('{"t":"in"')).length;
    const before = ins();
    // 表不走，连着走 300 个固定步。
    for (let i = 0; i < 300; i += 1) {
      driver.syncNet();
      driver.step({ ...NO_INPUT, dash: i === 200, moveX: 1 });
    }
    // 这一秒里之前已经发过三十来条，加起来不超过上限；而且服务器一条都没回（表没走），发了二十来条以后“只有方向”的就隔几步才发一条。
    const recent = socket.sent.filter((text) => text.startsWith('{"t":"in"')).length - (ins() - before);
    expect(recent).toBeGreaterThanOrEqual(30);
    expect(ins() - before).toBeGreaterThanOrEqual(30);
    expect(ins() - before).toBeLessThanOrEqual(INPUT_MAX_PER_SECOND - 30);
    expect(inputsOf(rig, 0).filter((i) => i.dash)).toHaveLength(0);
    rig.frame({ moveX: 1 }, 90);
    // 没被服务器当成乱发断开；压着的那一下冲刺正好冲了一次。
    expect(kit.sockets).toHaveLength(1);
    expect(driver.hudNet!.phase).toBe('playing');
    expect(inputsOf(rig, 0).filter((i) => i.dash)).toHaveLength(1);
    expect(kit.server.events.get('dash@0')).toBe(1);
  });
});

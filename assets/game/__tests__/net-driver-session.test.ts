/**
 * 局域网对战的整机测试：真正的根插件（royale.pack.ts，没有渲染器）+ 假键鼠 + HUD 端口，另一头是真的房间和真的规则
 * （net-driver-kit.ts），中间没有真的网络。只测“接线”：HUD 命令怎么进、每一包 HUD 状态带不带房间、画面跟着谁、
 * 单机的调试入口在对战里是不是真的不生效、插值的旧位置什么时候记。驱动本身的细节在 net-driver.test.ts。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { killFighter } from '../../sim/damage.ts';
import type { Fighter, MatchState } from '../../sim/types.ts';
import { isNetTokenMessage } from '../../shared/net-token-message.ts';
import type { HudCommand, HudEvent, HudState } from '../../shared/royale-protocol.ts';
import { ActorView } from '../actor-view.ts';
import { MonsterView } from '../monster-view.ts';
import { NO_SERVICE_TEXT } from '../net-client.ts';
import { selfId, setSelfId } from '../self-id.ts';
import { quiet } from './loot-fixtures.ts';
import { createVsKit, KIT_RELEASE, type VsKit } from './net-driver-kit.ts';
import { DT, disposeHarnesses, flush, hudEvents, hudStates, install, type Harness } from './royale-harness.ts';

afterEach(() => {
  vi.restoreAllMocks();
  disposeHarnesses();
  setSelfId(0);
});

type Bare<C> = C extends HudCommand ? Omit<C, 'type'> : never;
const cmd = (command: Bare<HudCommand>): HudCommand => ({ type: 'br-command', ...command }) as HudCommand;
const JOIN = cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: KIT_RELEASE });
const SEED = 20261231;
/** 整机的测试一条要建一两遍场景、走几百帧；全量并行时机器忙，给足时间（只管“多久算卡死”）。 */
const SLOW = 60_000;

/** 过 n 帧：每帧假网络先走一下，再让世界走一帧（和 royale-harness.ts 的 frame 一样，只是多了假网络）。 */
async function run(h: Harness, kit: VsKit, n = 1): Promise<void> {
  await flush();
  for (let i = 0; i < n; i += 1) {
    kit.pump();
    h.world.update(DT).unwrap();
    h.keyboard.pressed.clear();
    h.mouse.movementDelta.x = 0;
    h.mouse.movementDelta.y = 0;
    h.mouse.wheelDelta = 0;
    if (i % 30 === 29) await flush();
  }
  await flush();
}

async function until(h: Harness, kit: VsKit, done: () => boolean, max: number, what: string): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    if (done()) return;
    await run(h, kit);
  }
  if (!done()) throw new Error(`走了 ${max} 帧还没等到：${what}`);
}

/** 装上根插件，进房间，选职业，自己开战，走到复制品到手。 */
async function startNetMatch(kit: VsKit, options: Parameters<typeof install>[0] = {}): Promise<Harness> {
  const h = install({ ...options, config: { seed: SEED, classes: true, net: kit.env } });
  h.send(JOIN);
  await until(h, kit, () => h.driver.hudNet?.phase === 'lobby', 20, '进了房间');
  h.send(cmd({ kind: 'select-class', classId: 'cleaver' }));
  await until(h, kit, () => h.driver.hudNet?.players[0]?.ready === true, 20, '准备好了');
  h.send(cmd({ kind: 'net-start' }));
  await until(h, kit, () => !h.driver.selecting, 20, '开打');
  return h;
}

/** 复制品上自己的位置，等于服务器那一步的位置。 */
function expectSelfOnTrack(h: Harness, kit: VsKit): void {
  const state = h.driver.state, seat = selfId();
  const at = kit.server.track.get(state.tick)!;
  expect([state.fighters[seat]!.x, state.fighters[seat]!.z]).toEqual([at[seat * 2], at[seat * 2 + 1]]);
}

/** 摆一只一碰就倒的小怪到某人跟前（服务器上的状态 / 单机的状态都这么摆）。 */
function placePrey(state: MatchState, self: Fighter): void {
  const prey = state.monsters.find((m) => m.alive && m.tier === 1)!;
  prey.x = self.x + 1.1;
  prey.z = self.z;
  prey.hp = 1;
}

const selfHits = (events: HudEvent[]) => events.filter((e): e is Extract<HudEvent, { kind: 'damage' }> => e.kind === 'damage' && e.dealtBySelf);

describe('局域网对战（根插件）', () => {
  it('单机：没收到 net-join 就不开连接，每一包 HUD 状态都不带 net；装不装对战的家什，结果逐项相同', async () => {
    const kit = createVsKit();
    const plain = install({ config: { seed: SEED, classes: true } });
    const wired = install({ config: { seed: SEED, classes: true, net: kit.env } });
    for (const h of [plain, wired]) {
      await h.frame(5);
      // 房间的命令在单机里不起作用。
      if (h === wired) {
        h.send(cmd({ kind: 'net-start' }));
        h.send(cmd({ kind: 'net-again' }));
      }
      h.send(cmd({ kind: 'select-class', classId: 'gale' }));
      await h.frame(5);
      h.keyboard.down.add('KeyD');
      h.keyboard.pressed.add('Space');
      await h.frame(50);
      h.keyboard.down.delete('KeyD');
      h.keyboard.pressed.add('KeyR');
      await h.frame(30);
    }
    expect(kit.sockets).toHaveLength(0);
    expect(wired.driver.networked).toBe(false);
    expect(wired.read()).toEqual(plain.read());
    expect(wired.read().tick).toBeGreaterThan(70);
    const states = hudStates(wired);
    expect(states.length).toBeGreaterThan(5);
    for (const state of states) expect('net' in state).toBe(false);
    expect(states).toEqual(hudStates(plain));
    expect(hudEvents(wired)).toEqual(hudEvents(plain));
  }, SLOW);

  it('HUD 发 net-join → 选职业 → 开战：进了联网对局；每一包 HUD 状态都带 net；键盘的操作到了服务器', async () => {
    const kit = createVsKit();
    const h = install({ config: { seed: SEED, classes: true, net: kit.env } });
    h.send(JOIN);
    await run(h, kit, 20);
    expect(kit.sockets).toHaveLength(1);
    expect(h.read()).toMatchObject({ classSelect: true, tick: 0, cameraTarget: 0 });
    h.send(cmd({ kind: 'select-class', classId: 'cleaver' }));
    await run(h, kit, 10);
    const lobby = hudStates(h);
    expect(lobby.length).toBeGreaterThan(3);
    for (const state of lobby) {
      expect(state.net).toBeDefined();
      expect(state.classSelect).toEqual({ chosen: null });
      expect(state.lootLabels).toEqual([]);
    }
    expect(lobby[0]!.net!.phase).toBe('connecting');
    expect(lobby[lobby.length - 1]!.net).toMatchObject({ phase: 'lobby', host: true, players: [{ name: '阿青', ready: true, classId: 'cleaver', self: true }] });
    const lobbyMatchId = lobby[lobby.length - 1]!.matchId;

    h.send(cmd({ kind: 'net-start' }));
    await until(h, kit, () => !h.driver.selecting, 20, '开打');
    const session = h.driver.net!.session;
    expect(h.driver.state).toBe(session.replica);
    await run(h, kit, 30);
    const read = h.read();
    expect(read).toMatchObject({ classSelect: false, cameraTarget: 0, autopilot: false, timescale: 1, phase: 'running' });
    expect(read.tick).toBe(h.driver.state.tick);
    expect(read.tick).toBeGreaterThan(20);
    expect(read.self.classId).toBe('cleaver');
    expectSelfOnTrack(h, kit);
    const playing = hudStates(h).slice(lobby.length);
    expect(playing.length).toBeGreaterThan(3);
    for (const state of playing) expect(state.net).toBeDefined();
    const last = playing[playing.length - 1]!;
    expect(last.net).toMatchObject({ phase: 'playing', waiting: false });
    expect(last.classSelect).toBeUndefined();
    expect(last.matchId).toBe(lobbyMatchId + 1);
    expect(last.self.name).toBe('阿青');
    expect(last.total).toBe(8);

    // 按住 D 走一秒：服务器上的自己在走；空格只按一帧：正好冲一次。
    const me = kit.server.state!.fighters[0]!;
    const from = { x: me.x, z: me.z };
    h.keyboard.down.add('KeyD');
    await run(h, kit, 60);
    h.keyboard.down.delete('KeyD');
    await run(h, kit, 10);
    expect(Math.hypot(me.x - from.x, me.z - from.z)).toBeGreaterThan(2);
    expectSelfOnTrack(h, kit);
    expect(kit.server.events.get('dash@0') ?? 0).toBe(0);
    h.keyboard.pressed.add('Space');
    await run(h, kit, 30);
    expect(kit.server.fed.filter((row) => row[0]?.dash === true)).toHaveLength(1);
    expect(kit.server.events.get('dash@0')).toBe(1);
    expect(h.read().fxEmitted).toBeDefined();
    expect(kit.reports).toEqual([]);

    // 插件拆掉：连接跟着关。
    disposeHarnesses();
    expect(kit.sockets[0]!.state).toBe('closed');
  }, SLOW);

  it('第二个进房间的人：自己是 1 号，镜头、HUD、读数都跟着 1 号', async () => {
    const kit = createVsKit();
    const host = kit.raw('老房主');
    const h = install({ config: { seed: SEED, classes: true, net: kit.env } });
    h.send(JOIN);
    await until(h, kit, () => h.driver.hudNet?.phase === 'lobby', 20, '进了房间');
    h.send(cmd({ kind: 'select-class', classId: 'mist' }));
    host.pick('gale');
    await run(h, kit, 5);
    host.send({ t: 'start' });
    await until(h, kit, () => !h.driver.selecting, 20, '开打');
    await run(h, kit, 30);
    expect(selfId()).toBe(1);
    const read = h.read();
    expect(read.cameraTarget).toBe(1);
    expect(read.self.classId).toBe('mist');
    expectSelfOnTrack(h, kit);
    const last = hudStates(h).at(-1)!;
    expect(last.self.name).toBe('阿青');
    expect(last.net).toMatchObject({ phase: 'playing', host: false });
    // 小地图上“别人”有 7 个（不含自己）。
    expect(last.minimap.fighters.length).toBe(21);
    h.keyboard.down.add('KeyW');
    await run(h, kit, 30);
    expect(kit.server.fed.filter((row) => (row[1]?.moveX ?? 0) !== 0 || (row[1]?.moveZ ?? 0) !== 0).length).toBeGreaterThan(20);
    expect(kit.server.fed.every((row) => row[0]?.moveX === 0 && row[0]?.moveZ === 0)).toBe(true);
  }, SLOW);

  it('自己出手打怪：HUD 收到的伤害数字和击杀播报，和单机里是同一副样子', async () => {
    // 单机。
    const solo = install({ config: { seed: SEED, classes: true } });
    solo.send(cmd({ kind: 'select-class', classId: 'cleaver' }));
    await solo.frame(3);
    placePrey(solo.driver.state, quiet(solo.driver.state));
    await solo.frame(90);
    const soloEvents = hudEvents(solo);
    const soloHit = selfHits(soloEvents)[0]!;
    expect(soloHit).toBeDefined();

    // 对战：同样的摆法摆在服务器上。
    const kit = createVsKit();
    const h = await startNetMatch(kit);
    kit.server.beforeStep = (state) => {
      kit.server.beforeStep = null;
      placePrey(state, quiet(state));
    };
    await run(h, kit, 90);
    const events = hudEvents(h);
    const hit = selfHits(events)[0]!;
    expect(hit).toBeDefined();
    expect(Object.keys(hit).sort()).toEqual(Object.keys(soloHit).sort());
    expect(hit).toMatchObject({ kind: 'damage', dealtBySelf: true, skill: soloHit.skill, dodged: false, stun: soloHit.stun, counter: soloHit.counter });
    expect(hit.amount).toBeGreaterThan(0);
    expect(hit.matchId).toBe(h.driver.matchId);
    const kills = (list: HudEvent[]) => list.filter((e) => e.kind === 'monster-kill').map((e) => ({ ...e, matchId: 0, sx: 0, sy: 0 }));
    expect(kills(events)).toHaveLength(1);
    expect(kills(events)).toEqual(kills(soloEvents));
    // 服务器那边确实是 0 号出的手。
    expect(kit.server.events.get('attack@0')).toBeGreaterThanOrEqual(1);
  }, SLOW);

  it('对战里不生效的调试入口：按 R、展台、风景、定种子、量数用的暂停、AI 代打、加速', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit);
    await run(h, kit, 20);
    const session = h.driver.net!.session;
    const replica = h.driver.state;
    const matchId = h.driver.matchId;
    const check = async (what: string) => {
      const tick = h.driver.state.tick;
      await run(h, kit, 20);
      expect(h.driver.state, what).toBe(replica);
      expect(session.replica, what).toBe(replica);
      expect(h.driver.matchId, what).toBe(matchId);
      // 时间照走（没被暂停，也没被加速）。
      expect(h.driver.state.tick - tick, what).toBeGreaterThanOrEqual(17);
      expect(h.driver.state.tick - tick, what).toBeLessThanOrEqual(23);
      // 复制品没被人动过（展台 / 风景会把人挪走）。
      expectSelfOnTrack(h, kit);
      expect(h.read(), what).toMatchObject({ classSelect: false, autopilot: false, timescale: 1, cameraTarget: 0 });
    };
    h.send(cmd({ kind: 'restart' }));
    h.send(cmd({ kind: 'change-class' }));
    h.send(cmd({ kind: 'autopilot', value: 1 }));
    h.send(cmd({ kind: 'timescale', value: 16 }));
    await check('重开 / 换职业 / 代打 / 加速');
    h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: 4 });
    await check('展台');
    h.front!.postMessage({ type: 'br-debug', kind: 'terrain-tour', spot: 1 });
    await check('风景');
    h.front!.postMessage({ type: 'br-debug', kind: 'light-lab', seed: 77, parts: null });
    await check('定种子');
    h.front!.postMessage({ type: 'br-debug', kind: 'probe', distance: null, hold: true });
    await check('量数用的暂停');
    // 自己倒下以后按 R：单机会重开，对战里不会。
    kit.server.afterStep = (state) => {
      kit.server.afterStep = null;
      killFighter(state, state.fighters[0]!, 'fighter', 3);
    };
    await until(h, kit, () => !h.driver.state.fighters[0]!.alive, 30, '自己倒下了');
    h.keyboard.pressed.add('KeyR');
    await run(h, kit, 5);
    expect(h.driver.state).toBe(replica);
    expect(h.driver.matchId).toBe(matchId);
    expect(kit.server.matches).toBe(1);
    expect(kit.sockets).toHaveLength(1);
    expect(kit.reports).toEqual([]);

    // 倒下以后镜头跟着服务器选的观战对象（打倒自己的 3 号）。
    await until(h, kit, () => session.focus !== 0, 200, '服务器换了观战对象');
    await run(h, kit, 3);
    expect(session.focus).toBe(3);
    expect(h.read().cameraTarget).toBe(3);
    expect(h.driver.netFocus).toBe(3);
    const last = hudStates(h).at(-1)!;
    expect(last.self.alive).toBe(false);
    expect(last.net!.phase).toBe('playing');
  }, SLOW);

  it('镜头跟谁听服务器的，不照本地的规则选：服务器说跟 5 号就跟 5 号（哪怕自己还活着）', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit);
    await run(h, kit, 10);
    expect(h.read().cameraTarget).toBe(0);
    let said = false;
    kit.tamper = (text) => {
      if (said || !text.startsWith('{"t":"tick"') || text.includes('"c":')) return text;
      said = true;
      return `${text.slice(0, -1)},"c":5}`;
    };
    await until(h, kit, () => h.driver.net!.session.focus === 5, 20, '收到“跟 5 号”');
    await run(h, kit, 5);
    expect(h.driver.state.fighters[0]!.alive).toBe(true);
    expect(h.driver.netFocus).toBe(5);
    expect(h.read().cameraTarget).toBe(5);
    const five = h.driver.state.fighters[5]!;
    await run(h, kit, 60);
    // 镜头的注视点追到了 5 号身上。
    const look = h.read().cameraLook;
    expect(Math.hypot(look[0] - five.x, look[2] - five.z)).toBeLessThan(3);
    // 自己是谁没变：HUD 里的“自己”还是 0 号。
    expect(hudStates(h).at(-1)!.self.name).toBe('阿青');
  }, SLOW);

  it('插值：打几条补丁记几次旧位置；没有新的一步（断线）时一次不记，画面停在最新的位置上', async () => {
    const captures = vi.spyOn(ActorView.prototype, 'captureBeforeStep');
    const monsterCaptures = vi.spyOn(MonsterView.prototype, 'captureBeforeStep');
    const draws = vi.spyOn(ActorView.prototype, 'update');
    const kit = createVsKit();
    const h = await startNetMatch(kit);
    const session = h.driver.net!.session;
    let applied = 0;
    const real = session.applyNextTick;
    session.applyNextTick = () => {
      const result = real();
      if (result.ok) applied += 1;
      return result;
    };
    captures.mockClear();
    monsterCaptures.mockClear();
    await run(h, kit, 60);
    expect(applied).toBeGreaterThan(50);
    expect(captures).toHaveBeenCalledTimes(applied);
    expect(monsterCaptures).toHaveBeenCalledTimes(applied);
    for (const call of captures.mock.calls) expect(call[0]).toBe(h.driver.state);
    // 平时：按固定步走到哪了来插值（和单机一样，不是恒为 1）。
    draws.mockClear();
    await run(h, kit, 30);
    expect(draws.mock.calls.some((call) => call[1] < 1)).toBe(true);
    for (const call of draws.mock.calls) expect(call[0]).toBe(h.driver.state);

    // 断线：没有新的一步。
    const first = h.driver.state;
    kit.cut(kit.live!);
    await run(h, kit, 5);
    captures.mockClear();
    draws.mockClear();
    const appliedBefore = applied;
    await run(h, kit, 30);
    expect(h.driver.hudNet!.phase).toBe('lost');
    expect(applied).toBe(appliedBefore);
    expect(captures).not.toHaveBeenCalled();
    expect(draws.mock.calls.length).toBe(30);
    for (const call of draws.mock.calls) expect(call[1]).toBe(1);
    expect(h.driver.state).toBe(first);
    const lost = hudStates(h).at(-1)!;
    expect(lost.net!.phase).toBe('lost');
    expect(lost.classSelect).toBeUndefined();
    const matchId = lost.matchId;

    // 重连接上：同一局，局号不变，画面重新进场以后接着走。
    await until(h, kit, () => h.driver.state !== first, 90, '重连接上');
    await run(h, kit, 30);
    expect(h.driver.state).toBe(session.replica);
    expect(h.driver.state.tick).toBeGreaterThan(first.tick + 20);
    expectSelfOnTrack(h, kit);
    const back = hudStates(h).at(-1)!;
    expect(back.net!.phase).toBe('playing');
    expect(back.matchId).toBe(matchId);
    expect(h.read().cameraTarget).toBe(0);
  }, SLOW);

  it('打完 → 再来一局 → 回到房间 → 第二局：画面每次都重新进场，HUD 的局号一路往上走', async () => {
    // 规则判定结束以后服务器本来还要走 3 秒才发“打完了”；这里调成半秒，省点时间。
    const kit = createVsKit({ tunables: { afterEndTicks: 30 } });
    const h = await startNetMatch(kit);
    const firstId = h.driver.matchId;
    kit.server.endAtTick = kit.server.state!.tick + 10;
    await until(h, kit, () => h.driver.hudNet!.phase === 'ended', 120, '打完了');
    await run(h, kit, 5);
    const ended = hudStates(h).at(-1)!;
    expect(ended).toMatchObject({ phase: 'finished', matchId: firstId, net: { phase: 'ended', host: true } });
    expect(ended.result).not.toBeNull();
    expect(ended.classSelect).toBeUndefined();
    // 打完了按 R 没用，要房主点“再来一局”。
    h.keyboard.pressed.add('KeyR');
    await run(h, kit, 5);
    expect(h.driver.matchId).toBe(firstId);
    h.send(cmd({ kind: 'net-again' }));
    await until(h, kit, () => h.driver.selecting, 20, '回到房间');
    await run(h, kit, 5);
    const lobby = hudStates(h).at(-1)!;
    expect(lobby).toMatchObject({ phase: 'running', matchId: firstId + 1, classSelect: { chosen: null }, net: { phase: 'lobby', players: [{ ready: false, classId: null }] } });
    expect(lobby.timeSec).toBe(0);
    expect(h.read()).toMatchObject({ classSelect: true, tick: 0, secondsSinceFinish: 0 });
    kit.server.endAtTick = null;
    h.send(cmd({ kind: 'select-class', classId: 'bloodpact' }));
    await run(h, kit, 5);
    h.send(cmd({ kind: 'net-start' }));
    await until(h, kit, () => !h.driver.selecting, 20, '第二局开打');
    await run(h, kit, 30);
    expect(kit.server.matches).toBe(2);
    const second = hudStates(h).at(-1)!;
    expect(second).toMatchObject({ phase: 'running', matchId: firstId + 2, net: { phase: 'playing' } });
    expect(h.read().self.classId).toBe('bloodpact');
    expect(h.read().tick).toBeGreaterThan(20);
    expectSelfOnTrack(h, kit);
    for (const state of hudStates(h)) expect(state.net).toBeDefined();
    expect(kit.sockets).toHaveLength(1);
  }, SLOW);

  it('窗口变了形状：差 2% 以上才报，新的宽高比跟着下一条操作带给服务器', async () => {
    const kit = createVsKit();
    const canvas = { width: 1600, height: 900 };
    const h = await startNetMatch(kit, { canvas });
    await run(h, kit, 10);
    const aspects = () => kit.live!.sent.map((text) => JSON.parse(text) as { t: string; aspect?: number }).filter((m) => m.t === 'in' && m.aspect !== undefined).map((m) => m.aspect);
    expect(aspects()).toEqual([]);
    canvas.width = 1620;
    await run(h, kit, 10);
    expect(aspects()).toEqual([]);
    canvas.width = 1800;
    await run(h, kit, 10);
    expect(aspects()).toEqual([2]);
    await run(h, kit, 10);
    expect(aspects()).toEqual([2]);
  }, SLOW);

  it('进不去：版本对不上 / 这个地址没有对战服务——HUD 看到 refused 和原因，对局永远不开始', async () => {
    const refused = async (h: Harness, kit: VsKit): Promise<HudState> => {
      await run(h, kit, 120);
      expect(h.read()).toMatchObject({ classSelect: true, tick: 0 });
      expect(h.driver.net!.session.replica).toBeNull();
      const states = hudStates(h);
      for (const state of states) expect(state.net).toBeDefined();
      return states.at(-1)!;
    };
    const kit = createVsKit();
    const h = install({ config: { seed: SEED, classes: true, net: kit.env } });
    h.send(cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: 'another-build' }));
    const a = await refused(h, kit);
    expect(a.net!.phase).toBe('refused');
    expect(a.net!.notice).not.toBe('');
    expect(kit.sockets).toHaveLength(1);

    const bare = createVsKit();
    const g = install({ config: { seed: SEED, classes: true, net: { ...bare.env, WebSocket: null } } });
    g.send(JOIN);
    const b = await refused(g, bare);
    expect(b.net).toMatchObject({ phase: 'refused', notice: NO_SERVICE_TEXT, players: [] });
    expect(bare.sockets).toHaveLength(0);
  }, SLOW);

  it('口令：服务器一给就交给页面（只交一次）；页面刷新以后 net-join 把它带回来，对局中回来还是自己那个座位', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit);
    await run(h, kit, 30);
    const token = h.driver.net!.session.token;
    const posted = (from: Harness) => from.messages.filter((m) => isNetTokenMessage(m));
    expect(posted(h)).toEqual([{ type: 'br-net-token', token }]);
    // 这条消息不混在 HUD 的状态包里。
    for (const state of hudStates(h)) expect(JSON.stringify(state)).not.toContain(token);
    const seat = selfId();
    const tick = kit.server.state!.tick;

    // 刷新页面：旧页面拆掉（连接断开，电脑先替他打），新页面带着存下来的口令进来。
    disposeHarnesses();
    await flush();
    kit.pump(30);
    expect(kit.server.state!.fighters[seat]!.isBot).toBe(true);
    const again = install({ config: { seed: SEED + 1, classes: true, net: kit.env } });
    again.send(cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: KIT_RELEASE, token }));
    await until(again, kit, () => !again.driver.selecting, 40, '回到对局');
    await run(again, kit, 20);
    expect(JSON.parse(kit.sockets.at(-1)!.sent[0]!)).toMatchObject({ t: 'hello', token });
    expect(again.driver.hudNet).toMatchObject({ phase: 'playing', waiting: false });
    expect(selfId()).toBe(seat);
    expect(kit.server.matches).toBe(1);
    expect(kit.server.state!.fighters[seat]!.isBot).toBe(false);
    expect(again.driver.state.tick).toBeGreaterThan(tick);
    expectSelfOnTrack(again, kit);
    // 口令没换，但这是个新页面：照样交一次，让它存着。
    expect(posted(again)).toEqual([{ type: 'br-net-token', token }]);
  }, SLOW);
});

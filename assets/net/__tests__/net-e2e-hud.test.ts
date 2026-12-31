/**
 * 整条链路，给界面的那一份：真的房间接真的会话，每一帧把每个会话的 hudNet() 拿出来，
 *  - 对着 royale-protocol.ts 里 HudNet 上面写的五条约定查；
 *  - 喂给界面那头的纯逻辑（assets/ui/net-lobby.ts 的 lobbyStage / 按钮上的字，hud-store.ts 的 netStageOf，result-view.ts 的 resultNetMode），
 *    看走到每一步时界面该是什么样：正在进房间 → 选职业 → 正在准备 → 可以开战 / 等房主 → 正在开战 → 收起 → 掉线 → 打完（房主 / 别人 / 没上场的）→ 再选。
 * 这里只引入界面的纯逻辑，不碰 DOM。
 */
import { describe, expect, it } from 'vitest';
import { HUD_NET_PHASES, type HudNet } from '../../shared/royale-protocol.ts';
import { type NetStage, netStageOf } from '../../ui/hud-store.ts';
import { type LobbyStage, NET_CONNECTING, canPick, isLocked, lobbyButtonText, lobbyNoteText, lobbySelect, lobbyStage, matchStarted } from '../../ui/net-lobby.ts';
import { resultNetMode } from '../../ui/result-view.ts';
import { type E2E, type E2EClient, createE2E, quickSim, scriptedPlayer } from './e2e-harness.ts';

/** 界面那头为一个人记着的三样：点过“选定”没有、点过“开战”没有、房间走到哪一段。 */
interface Panel {
  readonly client: E2EClient;
  confirmed: boolean;
  starting: boolean;
  stage: NetStage | null;
  /** 一路上走过的界面步骤（相邻不重复）。 */
  readonly stages: LobbyStage[];
  /** “新的一段”开始了几次（pre ↔ match 每换一次算一次）。 */
  flips: number;
}

function panelOf(client: E2EClient): Panel {
  return { client, confirmed: false, starting: false, stage: null, stages: [], flips: 0 };
}

const net = (p: Panel): HudNet => p.client.session.hudNet();
/** 界面现在走到哪一步（顺带记进 stages）。 */
function stageOf(p: Panel): LobbyStage {
  const stage = lobbyStage(net(p), p.confirmed, p.starting);
  if (p.stages[p.stages.length - 1] !== stage) p.stages.push(stage);
  return stage;
}

/** 每一帧、每个人：查约定，顺带照界面的做法更新“走到哪一段”。 */
function watch(h: E2E, panels: Panel[]): void {
  const roomPhase = h.room.snapshot().phase;
  for (const p of panels) {
    const n = net(p);
    const label = p.client.label;
    // 约定一：每一包都带着完整的一份。
    expect(HUD_NET_PHASES, label).toContain(n.phase);
    expect(Object.keys(n).sort(), label).toEqual(['host', 'notice', 'phase', 'pingMs', 'players', 'waiting']);
    expect(typeof n.notice, label).toBe('string');
    expect(n.pingMs, label).toBeGreaterThanOrEqual(-1);
    for (const row of n.players) expect(Object.keys(row).sort(), label).toEqual(['classId', 'connected', 'host', 'name', 'ready', 'self']);
    if (n.phase === 'lobby' || n.phase === 'playing' || n.phase === 'ended') {
      // 进了房间：名单里有且只有一行是自己，自己是不是房主和那一行说的一样，房主有且只有一个。
      expect(n.players.filter((row) => row.self), label).toHaveLength(1);
      expect(n.players.find((row) => row.self)!.host, label).toBe(n.host);
      expect(n.players.filter((row) => row.host), label).toHaveLength(1);
    }
    // 约定四：waiting 只在“别人那一局还在打”时是 true，而且阶段是 lobby。
    if (n.waiting) {
      expect(n.phase, label).toBe('lobby');
      expect(p.client.session.replica, label).toBeNull();
    }
    if (roomPhase === 'lobby' && n.phase === 'lobby' && p.client.online) expect(n.waiting, label).toBe(false);
    // 约定三：界面认“新的一段”靠 pre ↔ match 的切换；掉线、正在进房间沿用之前那一段。
    const before = p.stage;
    p.stage = netStageOf(n.phase, before);
    if (before !== null && before !== p.stage) {
      p.flips++;
      // 新的一段：界面把“点过选定 / 点过开战”清掉。
      p.confirmed = false;
      p.starting = false;
    }
    expect(matchStarted(n), label).toBe(n.phase === 'playing' || n.phase === 'ended');
    // 选职业界面该不该开着：还没开打的那一段一定开着，开打以后不带 classSelect 就收起。
    expect(lobbySelect(null, p.stage) === null, label).toBe(p.stage === 'match');
    const stage = stageOf(p);
    // 约定五：界面让房主点“开战”的那一刻，名单里他自己那一行一定已经是“已准备”。
    if (stage === 'ready-host') expect(n.players.find((row) => row.self)!.ready, label).toBe(true);
    expect(canPick(stage) && isLocked(stage), label).toBe(false);
  }
}

describe('给界面的房间状态（HudNet）', () => {
  it('每一帧都守着五条约定；一路走下来界面的每一步都对', { timeout: 60_000 }, () => {
    const h = createE2E({ seed: 909, sim: quickSim(420) });
    const panels: Panel[] = [];
    const run = (frames: number): void => {
      for (let i = 0; i < frames; i++) {
        h.frames(1);
        watch(h, panels);
      }
    };
    const add = (client: E2EClient): Panel => {
      const p = panelOf(client);
      panels.push(p);
      watch(h, panels);
      return p;
    };

    // ── 正在进房间 ──
    const a = add(h.join('阿青'));
    expect(net(a)).toEqual(NET_CONNECTING);
    expect(stageOf(a)).toBe('connecting');
    expect(isLocked(stageOf(a))).toBe(true);
    expect(lobbyButtonText(stageOf(a), net(a), '裁锋')).toBe('正在进房间…');
    run(4);
    // ── 选职业（房主）──
    expect(stageOf(a)).toBe('picking');
    expect(canPick(stageOf(a))).toBe(true);
    expect(lobbyButtonText(stageOf(a), net(a), '裁锋')).toBe('选定裁锋');
    expect(lobbyNoteText(stageOf(a), net(a))).toContain('你是房主');
    const b = add(h.join('小白'));
    run(4);
    expect(stageOf(b)).toBe('picking');
    expect(lobbyNoteText(stageOf(b), net(b))).toContain('房主点开战就开打');

    // ── 房主点了“选定”：服务器的名单还没回来之前是“正在准备”，不能开战；回来了才是“开战” ──
    expect(a.client.session.pick('cleaver')).toBe(true);
    a.confirmed = true;
    expect(stageOf(a)).toBe('readying');
    expect(lobbyButtonText(stageOf(a), net(a), '裁锋')).toBe('正在准备…');
    run(3);
    expect(stageOf(a)).toBe('ready-host');
    expect(lobbyButtonText(stageOf(a), net(a), '裁锋')).toBe('开战（已准备 1 / 2）');
    // ── 别人点了“选定”：等房主 ──
    expect(b.client.session.pick('gale')).toBe(true);
    b.confirmed = true;
    expect(stageOf(b)).toBe('ready-guest');
    run(3);
    expect(lobbyButtonText(stageOf(b), net(b), '逐风')).toBe('等房主开战（已准备 2 / 2）');
    expect(lobbyButtonText(stageOf(a), net(a), '裁锋')).toBe('开战（已准备 2 / 2）');

    // ── 房主点“开战”：正在开战 → 开打了，界面收起 ──
    expect(a.client.session.start()).toBe(true);
    a.starting = true;
    expect(stageOf(a)).toBe('starting');
    expect(lobbyButtonText(stageOf(a), net(a), '裁锋')).toBe('正在开战…');
    run(4);
    for (const p of [a, b]) {
      expect(net(p).phase).toBe('playing');
      expect(stageOf(p)).toBe('closing');
      expect(p.stage).toBe('match');
      expect(p.flips).toBe(1);
      p.client.script = scriptedPlayer();
      // 对局里自己还站着：没有结算。
      expect(resultNetMode({ phase: 'running', result: null }, net(p), p.stage)).toBe('hidden');
    }

    // ── 对局中途进来的人：等下一局，什么都不能点 ──
    const d = add(h.join('路过'));
    run(4);
    expect(net(d)).toMatchObject({ phase: 'lobby', waiting: true, host: false });
    expect(stageOf(d)).toBe('waiting');
    expect(isLocked(stageOf(d))).toBe(true);
    expect(lobbyButtonText(stageOf(d), net(d), '雾影')).toBe('等下一局');
    expect(lobbyNoteText(stageOf(d), net(d))).toBe('这一局已经开打了，等下一局');
    expect(d.stage).toBe('pre');
    expect(resultNetMode({ phase: 'running', result: null }, net(d), d.stage)).toBe('hidden');

    // ── 对局里掉线：报 lost（不是 connecting），界面还算在对局那一段里；连回来直接回到对局 ──
    b.client.autoReconnect = false;
    b.client.drop();
    run(30);
    expect(net(b).phase).toBe('lost');
    expect(stageOf(b)).toBe('offline');
    expect(lobbyButtonText(stageOf(b), net(b), '逐风')).toBe('正在重连…');
    expect(b.stage).toBe('match');
    expect(net(a).players.map((row) => [row.name, row.connected])).toEqual([['阿青', true], ['小白', false], ['路过', true]]);
    b.client.connect();
    // 连上到名单回来之前的那一两帧也是 lost。
    expect(net(b).phase).toBe('lost');
    run(6);
    expect(net(b).phase).toBe('playing');
    expect(b.stage).toBe('match');
    expect(b.flips).toBe(1);

    // ── 打完：房主是“再来一局”，别人是“等房主”，没上场的那个人也报“打完了”（给他一张简版）──
    h.until(() => {
      watch(h, panels);
      return panels.every((p) => net(p).phase === 'ended');
    }, 600, '打完');
    run(6);
    expect(resultNetMode({ phase: 'finished', result: {} as never }, net(a), a.stage)).toBe('host');
    expect(resultNetMode({ phase: 'finished', result: {} as never }, net(b), b.stage)).toBe('guest');
    expect(net(d)).toMatchObject({ phase: 'ended', waiting: false, host: false });
    expect(d.stage).toBe('match');
    expect(resultNetMode({ phase: 'running', result: null }, net(d), d.stage)).toBe('guest');
    expect(stageOf(d)).toBe('closing');
    for (const p of [a, b, d]) expect(matchStarted(net(p))).toBe(true);

    // ── 房主点“再来一局”：所有人回到选职业，没上场的那个人也能选 ──
    expect(a.client.session.again()).toBe(true);
    run(4);
    for (const p of [a, b, d]) {
      expect(net(p)).toMatchObject({ phase: 'lobby', waiting: false });
      expect(p.stage).toBe('pre');
      expect(stageOf(p)).toBe('picking');
      expect(canPick(stageOf(p))).toBe(true);
      expect(net(p).players.map((row) => [row.name, row.ready, row.classId])).toEqual([['阿青', false, null], ['小白', false, null], ['路过', false, null]]);
    }
    expect([a.flips, b.flips, d.flips]).toEqual([2, 2, 2]);

    // ── 选职业时掉线：也是 lost；一秒后自己连回来（口令已经作废，是新人，排到名单最后），接着选 ──
    b.client.autoReconnect = true;
    b.client.drop();
    run(3);
    expect(net(b).phase).toBe('lost');
    expect(stageOf(b)).toBe('offline');
    expect(b.stage).toBe('pre');
    run(70);
    expect(net(b).phase).toBe('lobby');
    expect(stageOf(b)).toBe('picking');
    expect(net(a).players.map((row) => row.name)).toEqual(['阿青', '路过', '小白']);
    expect(b.flips).toBe(2);

    // ── 进不去：版本对不上。只剩一句原因，不自己重连 ──
    const e = add(h.join('旧版', { build: 'old-build' }));
    run(4);
    expect(net(e).phase).toBe('refused');
    expect(net(e).notice).toBe('游戏更新了，请刷新页面。');
    expect(stageOf(e)).toBe('refused');
    expect(isLocked(stageOf(e))).toBe(true);
    expect(lobbyButtonText(stageOf(e), net(e), '裁锋')).toBe('');
    expect(lobbyNoteText(stageOf(e), net(e))).toBe('游戏更新了，请刷新页面。');
    run(200);
    expect(e.client.opens).toBe(1);
    expect(net(e).phase).toBe('refused');
    expect(net(a).players.map((row) => row.name)).toEqual(['阿青', '路过', '小白']);

    // ── 第二局：这次“路过”是房主以外第一个准备的 ──
    for (const p of [a, d, b]) {
      expect(p.client.session.pick('mist')).toBe(true);
      p.confirmed = true;
    }
    expect(stageOf(a)).toBe('readying');
    expect(stageOf(d)).toBe('ready-guest');
    run(3);
    expect(stageOf(a)).toBe('ready-host');
    expect(lobbyButtonText(stageOf(a), net(a), '雾影')).toBe('开战（已准备 3 / 3）');
    expect(a.client.session.start()).toBe(true);
    a.starting = true;
    expect(stageOf(a)).toBe('starting');
    run(30);
    for (const p of [a, b, d]) {
      expect(net(p).phase).toBe('playing');
      expect(p.flips).toBe(3);
      expect(p.confirmed).toBe(false);
    }

    // 约定二：进过房间以后，再也没报过“正在进房间”。
    for (const p of [a, b, d]) expect(p.client.phases.indexOf('connecting', 1)).toBe(-1);
    expect(a.client.phases).toEqual(['connecting', 'lobby', 'playing', 'ended', 'lobby', 'playing']);
    expect(b.client.phases).toEqual(['connecting', 'lobby', 'playing', 'lost', 'playing', 'ended', 'lobby', 'lost', 'lobby', 'playing']);
    expect(d.client.phases).toEqual(['connecting', 'lobby', 'ended', 'lobby', 'playing']);
    expect(e.client.phases).toEqual(['connecting', 'refused']);
    // 界面一路走过的步骤。
    expect(a.stages).toEqual(['connecting', 'picking', 'readying', 'ready-host', 'starting', 'closing', 'picking', 'readying', 'ready-host', 'starting', 'closing']);
    expect(d.stages).toEqual(['connecting', 'waiting', 'closing', 'picking', 'ready-guest', 'closing']);
    expect(h.reports).toEqual([]);
  });
});

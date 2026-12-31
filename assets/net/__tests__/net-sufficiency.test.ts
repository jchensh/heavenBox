/**
 * “够用”：遮过以后，游戏该显示的东西一样不少。
 *  1. 自己的角色：除了表里 never 的那几格（是不是电脑、电脑的打算和记忆），和真实记录逐字段相等；
 *  2. 界面：用遮过的状态（服务器发的底稿 / 一步步打补丁的复制品）让游戏自己的 hud-bridge 组装一遍 HUD 数据和播报，
 *     和用真实状态组装出来的比。只有下面 KNOWN 里列的三处允许不同（都是“血量只给到 1%”），其余必须逐字段相等。
 * 界面的组装用的是画面层原样的代码（assets/game/hud-bridge.ts 等），镜头和投影也是它自己的。
 */
import { describe, expect, it } from 'vitest';
import { bossKillEvent, buildHudState, buildLabels, toHudEvent, type LabelSources } from '../../game/hud-bridge.ts';
import { buildLootLabels } from '../../game/hud-loot.ts';
import { CAMERA_FOV, CAMERA_YAW_SIM, MAX_DISTANCE, cameraOffset, visibleGroundRadius } from '../../game/royale-camera.ts';
import { createProjector } from '../../game/screen-projection.ts';
import { setSelfId } from '../../game/self-id.ts';
import type { HudEvent, HudState } from '../../shared/royale-protocol.ts';
import type { MatchState } from '../../sim/types.ts';
import { plansOf, projectFighter, readCell } from '../net-mask.ts';
import { applyTick, createReplica, replicaFocus } from '../net-replica.ts';
import { createTickShare, createViewerSync } from '../net-sync.ts';
import { createBaseline } from '../net-view.ts';
import { firstDiff, newMatch, runTo, stepScripted, wire } from './net-fixtures.ts';

const SEED = 20261231;
const HUD_MATCH = 5;
const ASPECT = 16 / 9;

/**
 * 界面上允许和真实状态不一样的地方（全部在这里，没有别的）：
 *  - labels[].hpFraction：别人和怪的头顶血条。真实的是三位小数，遮过的是整数百分比（四舍五入；头顶血条自己画的时候也是取整到 1%）。
 *  - boss.hpFraction：首领的大血条，同上。
 *    这两处要求：差不超过 0.01；“有血 / 没血”必须一致；“满血 / 没满”只允许在真实血量是 99.5%～100% 时不一致。
 *  - labels 的先后：怪太多、标签位不够时，“受了伤的怪”排在“没受伤的怪”前面。差不到半个百分点满血的怪，别人看到的是满血，
 *    所以按没受伤排（单机里它按受伤排，而它的血条画出来本来就是满的）。核对时把真实状态里这样的怪先当成满血再组装（见 asSeen），
 *    用完改回去；一共碰到多少次会打印出来。
 * 为什么不保留“满没满血是精确的”：那等于告诉别人“这只怪 / 这个人有没有被蹭过一下”，比说好的 1% 细得多。
 */
const KNOWN = ['labels[].hpFraction', 'boss.hpFraction', 'labels 的先后（99.5%～100% 的怪按满血排）'] as const;

function closeFraction(masked: number, real: number, where: string): void {
  if (Math.abs(masked - real) > 0.01 + 1e-9) throw new Error(`${where}：血条差太多 ${masked} / ${real}`);
  if ((masked >= 1) !== (real >= 1) && !(real >= 0.995 - 1e-9)) throw new Error(`${where}：一边满血一边没满 ${masked} / ${real}`);
  if ((masked <= 0) !== (real <= 0) && !(real < 0.0005)) throw new Error(`${where}：一边有血一边没血 ${masked} / ${real}`);
}

let snapped = 0;
/** 真实状态里“差不到半个百分点满血”的怪先当成满血，做完 build 再原样改回去（KNOWN 第三条）。 */
function asSeen<T>(state: MatchState, build: () => T): T {
  const saved: [number, number][] = [];
  for (const m of state.monsters) {
    if (m.alive && m.hp < m.maxHp && Math.round((m.hp / Math.max(1, m.maxHp)) * 100) >= 100) {
      saved.push([m.id, m.hp]);
      m.hp = m.maxHp;
    }
  }
  snapped += saved.length;
  try {
    return build();
  } finally {
    for (const [id, hp] of saved) state.monsters[id]!.hp = hp;
  }
}

/** 把 KNOWN 里那两处核对完以后抹平，剩下的必须逐字段相等。 */
function expectSameHud(masked: HudState, real: HudState, where: string): void {
  const a = wire(masked);
  const b = wire(real);
  if (a.labels.length !== b.labels.length) throw new Error(`${where}：标签数 ${a.labels.length} ≠ ${b.labels.length}`);
  for (let i = 0; i < a.labels.length; i++) {
    closeFraction(a.labels[i]!.hpFraction, b.labels[i]!.hpFraction, `${where} 第 ${i} 个标签（${b.labels[i]!.kind} ${b.labels[i]!.id}）`);
    a.labels[i]!.hpFraction = b.labels[i]!.hpFraction = -1;
  }
  closeFraction(a.boss.hpFraction, b.boss.hpFraction, `${where} 首领`);
  a.boss.hpFraction = b.boss.hpFraction = -1;
  const diff = firstDiff(a, b);
  if (diff !== '') throw new Error(`${where}：界面数据不一样 → ${diff}`);
}

/** 照游戏的做法给一份状态组装 HUD 数据和这一步的播报。focus = 镜头跟着谁；distance = 镜头拉多远。 */
function hudOf(state: MatchState, focus: number, distance: number): { hud: HudState; events: HudEvent[] } {
  const target = state.fighters[focus]!;
  const look: [number, number, number] = [target.x, 1, target.z];
  const offset = cameraOffset(distance);
  const pose = { eye: [look[0] + offset[0], look[1] + offset[1], look[2] + offset[2]] as const, look, fovY: CAMERA_FOV, aspect: ASPECT };
  const project = createProjector(pose);
  const anchors: LabelSources = {
    fighters: state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z, model: { height: 1.9 } })),
    monsters: state.monsters.map((m) => ({ x: m.x, y: 0, z: m.z, model: { height: 1 + m.radius } })),
  };
  const flat = () => 0;
  const labels = buildLabels(state, anchors, project, focus, visibleGroundRadius(distance, ASPECT));
  const hud = buildHudState(state, HUD_MATCH, CAMERA_YAW_SIM, labels, (reach) => buildLootLabels(state, reach, project, flat));
  const events: HudEvent[] = [];
  for (const event of state.events) {
    const message = toHudEvent(event, state, HUD_MATCH, project, flat);
    if (message !== null) events.push(message);
    const boss = bossKillEvent(event, state, HUD_MATCH);
    if (boss !== null) events.push(boss);
  }
  return { hud, events };
}

describe('自己的角色：除了 never 的格子，和真实记录逐字段相等', () => {
  const state = newMatch(SEED);
  const plan = plansOf().fighter;
  const never = plan.cells.filter((c) => c.row.tier === 'never').map((c) => c.path);

  it('never 的只有这三样', () => {
    expect(never.sort()).toEqual(['brain', 'goal', 'isBot']);
  });

  for (const tick of [1, 900, 3600, 10800, 14200]) {
    it(`第 ${tick} 步，八个座位`, () => {
      runTo(state, tick);
      for (const f of state.fighters) {
        const seen = projectFighter(f, 'self', state.tick);
        for (const cell of plan.cells) {
          const got = readCell(seen, cell);
          if (cell.row.tier === 'never') {
            // 中性值：和真实值无关（电脑的 isBot 是 true，发出去是 false）。
            if (cell.path === 'isBot') expect(got).toBe(false);
            if (cell.path === 'goal') expect(got).toBe('human');
          } else expect(firstDiff(got, readCell(f, cell)), `${f.id} 号的 ${cell.path}`).toBe('');
        }
        // 抄了一份，不是同一个对象（规则接着改真实状态，不会带着改已经算好的这一份）。
        expect(seen.cls).not.toBe(f.cls);
        expect(seen.stats).not.toBe(f.stats);
        expect(seen.gear).not.toBe(f.gear);
        expect(seen.skillCdTicks).not.toBe(f.skillCdTicks);
      }
    });
  }
});

describe('界面：用遮过的状态组装出来的，和用真实状态组装出来的一样', () => {
  it('允许不同的只有血条那三处', () => {
    expect(KNOWN).toHaveLength(3);
  });

  it('开局的底稿：第 1、3 分钟，三个真人各看各的，镜头默认远近和拉到最远都试', () => {
    const state = newMatch(SEED);
    const baseline = createBaseline(state, 99);
    let labelled = 0;
    try {
      for (const tick of [3600, 10800]) {
        runTo(state, tick);
        for (const seat of [0, 1, 2]) {
          setSelfId(seat);
          const replica = createReplica(wire(createViewerSync({ seat, aspect: ASPECT, baseline }).begin(state)));
          expect(replicaFocus(replica)).toBe(seat);
          for (const distance of [36, MAX_DISTANCE]) {
            const real = asSeen(state, () => hudOf(state, seat, distance));
            const masked = hudOf(replica, seat, distance);
            expectSameHud(masked.hud, real.hud, `第 ${tick} 步 ${seat} 号`);
            labelled += real.hud.labels.length;
          }
        }
      }
    } finally {
      setSelfId(0);
    }
    // 画面里确实有带血条的东西（不然上面什么都没比）。
    expect(labelled).toBeGreaterThan(10);
  });

  it('一步步打补丁的复制品：两段各一千多步（含搜刮、打怪、自己倒下以后观战），每一步的 HUD 数据和播报都一样', { timeout: 90_000 }, () => {
    const state = newMatch(SEED);
    const baseline = createBaseline(state, 99);
    const seen = { labels: 0, events: 0, looting: 0, prompt: 0, result: 0, lootLabels: 0, kinds: new Set<string>() };
    try {
      // [座位, 从第几步, 到第几步]：0 号前 70 秒（开局就打怪、捡东西）；2 号在第 14090 步倒下，之后是观战。
      for (const [seat, from, to] of [[0, 0, 4200], [2, 13300, 14700]] as const) {
        runTo(state, from);
        setSelfId(seat);
        const sync = createViewerSync({ seat, aspect: ASPECT, baseline, farRefreshTicks: { fighter: 1, monster: 1 } });
        let share = createTickShare(state, baseline);
        const replica = createReplica(wire(sync.begin(state, share)));
        while (state.tick < to) {
          stepScripted(state);
          share = createTickShare(state, baseline, share);
          expect(applyTick(replica, wire(sync.tick(state, share)))).toBeNull();
          const focus = replicaFocus(replica);
          const real = asSeen(state, () => hudOf(state, focus, 36));
          const masked = hudOf(replica, focus, 36);
          const where = `第 ${state.tick} 步 ${seat} 号`;
          expectSameHud(masked.hud, real.hud, where);
          const diff = firstDiff(wire(masked.events), wire(real.events));
          if (diff !== '') throw new Error(`${where}：播报不一样 → ${diff}`);
          seen.labels += real.hud.labels.length;
          seen.events += real.events.length;
          seen.lootLabels += real.hud.lootLabels.length;
          if (real.hud.self.looting !== null) seen.looting++;
          if (real.hud.self.lootPrompt !== null) seen.prompt++;
          if (real.hud.result !== null) seen.result++;
          for (const e of real.events) seen.kinds.add(e.kind);
        }
      }
    } finally {
      setSelfId(0);
    }
    process.stdout.write(
      `[net-sufficiency] 逐步对过的界面：标签 ${seen.labels} 个、播报 ${seen.events} 条（${[...seen.kinds].sort().join(' / ')}）、` +
      `对比窗口开着 ${seen.looting} 步、“按 F”提示 ${seen.prompt} 步、掉落标签 ${seen.lootLabels} 个、结算 ${seen.result} 步；` +
      `“差不到半个百分点满血的怪当成满血”用上了 ${snapped} 只次\n`,
    );
    // 这两段确实走到了界面的各个部分。
    expect(seen.labels).toBeGreaterThan(1000);
    expect(seen.looting).toBeGreaterThan(10);
    expect(seen.prompt).toBeGreaterThan(10);
    expect(seen.result).toBeGreaterThan(100);
    for (const kind of ['damage', 'kill', 'monster-kill', 'loot-close']) expect([...seen.kinds]).toContain(kind);
  });
});

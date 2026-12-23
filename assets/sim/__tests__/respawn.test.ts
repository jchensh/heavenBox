/**
 * 怪物重生：一窝全死光后过一阵，在没人看得见、又还在安全区里的时候整窝原地复活。
 * 目的是整局都有怪可割（第二轮反馈：全 AI 一分钟就把外圈清空了，真人没怪可打）。
 */
import { describe, expect, it } from 'vitest';
import {
  BOSS_TIER,
  MONSTER_AGGRO_RADIUS,
  MONSTER_RESPAWN_CLEAR_RADIUS,
  MONSTER_RESPAWN_EDGE_MARGIN,
  MONSTER_TIERS,
  MONSTER_TOTAL_BUDGET,
  TICKS_PER_SECOND,
} from '../config.ts';
import { createMatch, stepMatch } from '../match.ts';
import { campRange } from '../monsters.ts';
import type { MatchState, Monster } from '../types.ts';
import { runActiveHuman } from './active-human.ts';

/** 全是不动的真人的一局；找一窝离所有人都很远的 tier 档怪。 */
function setup(tier: number): { state: MatchState; camp: Monster[] } {
  const state = createMatch({ seed: 21, humanCount: 8 });
  const range = { start: 0, end: 0 };
  for (const m of state.monsters) {
    if (m.tier !== tier) continue;
    let far = true;
    for (const f of state.fighters) if (Math.hypot(f.x - m.x, f.z - m.z) < MONSTER_RESPAWN_CLEAR_RADIUS + 30) far = false;
    if (!far) continue;
    campRange(m.id, m.tier, range);
    return { state, camp: state.monsters.slice(range.start, range.end) };
  }
  throw new Error('没找到合适的窝');
}

/** 直接把一窝怪标成“这一步刚死”。 */
function wipe(state: MatchState, camp: Monster[]): void {
  for (const m of camp) {
    m.alive = false;
    m.hp = 0;
    m.deathTick = state.tick;
    m.x += 3;
  }
}

function run(state: MatchState, seconds: number): void {
  for (let i = 0; i < seconds * TICKS_PER_SECOND; i++) stepMatch(state, []);
}

describe('怪物重生', () => {
  it('配置：五档小怪都会重生，越往里越慢；首领不按窝重生（它等缩圈换代，见 boss.test.ts）', () => {
    const seconds = MONSTER_TIERS.map((c) => c.respawnSeconds);
    expect(seconds.length).toBe(BOSS_TIER);
    expect(seconds[0]!).toBeGreaterThan(0);
    for (let t = 1; t < BOSS_TIER - 1; t++) expect(seconds[t]!, `第 ${t + 1} 档`).toBeGreaterThan(seconds[t - 1]!);
    expect(seconds[BOSS_TIER - 1]).toBe(0);
    // 重生点要在“看不见”的距离之外（画面层 40 米以内才画怪）。
    expect(MONSTER_RESPAWN_CLEAR_RADIUS).toBeGreaterThan(40);
  });

  it('一窝全死光：到时间前不重生，到时间后整窝在老地方满血复活（沿用原来的 id）', () => {
    const { state, camp } = setup(1);
    const seconds = MONSTER_TIERS[0]!.respawnSeconds;
    const total = state.monsters.length;
    run(state, 1);
    wipe(state, camp);
    run(state, seconds - 2);
    expect(camp.every((m) => !m.alive)).toBe(true);
    run(state, 4);
    for (const m of camp) {
      expect(m.alive).toBe(true);
      expect(m.hp).toBe(m.maxHp);
      expect(m.x).toBe(m.homeX);
      expect(m.z).toBe(m.homeZ);
      expect(m.targetFighterId).toBe(-1);
      expect(m.returning).toBe(false);
      expect(m.deathTick).toBe(-1);
      expect(state.monsters[m.id]).toBe(m);
    }
    expect(state.monsters.length).toBe(total);
    expect(total).toBeLessThanOrEqual(MONSTER_TOTAL_BUDGET);
  });

  it('还有一只活着就不算“死光”：不重生', () => {
    const { state, camp } = setup(1);
    run(state, 1);
    wipe(state, camp.slice(1));
    run(state, MONSTER_TIERS[0]!.respawnSeconds + 10);
    expect(camp[0]!.alive).toBe(true);
    expect(camp.slice(1).every((m) => !m.alive)).toBe(true);
  });

  it('附近有人就先不重生，等人走远了才重生', () => {
    const { state, camp } = setup(1);
    const seconds = MONSTER_TIERS[0]!.respawnSeconds;
    const f = state.fighters[0]!;
    const oldX = f.x;
    const oldZ = f.z;
    run(state, 1);
    wipe(state, camp);
    // 0 号站在离窝 30 米的地方（看得见）。
    f.x = camp[0]!.homeX;
    f.z = camp[0]!.homeZ + (camp[0]!.homeZ > 0 ? -30 : 30);
    run(state, seconds + 10);
    expect(camp.every((m) => !m.alive)).toBe(true);
    f.x = oldX;
    f.z = oldZ;
    run(state, 2);
    expect(camp.every((m) => m.alive)).toBe(true);
  });

  it('窝已经在凋零风暴外（或紧贴圈边）：不再重生', () => {
    const { state, camp } = setup(1);
    run(state, 1);
    wipe(state, camp);
    // 把圈直接缩到这窝怪的里面。
    const d = Math.hypot(camp[0]!.homeX, camp[0]!.homeZ);
    state.circle.radius = d + MONSTER_RESPAWN_EDGE_MARGIN - 8;
    state.circle.fromRadius = state.circle.radius;
    // 别让真人在圈外被毒死而结束比赛：全部挪进圈里远离这窝怪的另一侧。
    // 彼此隔开 6 米：挤在一起会互相打到只剩两人，触发王冠决战把圈收走，这里要测的“紧贴圈边”就变成“早在圈外”了。
    // 站的地方要没有怪（2026-12-23 换了地形，原来写死的那一处正好有一窝怪，会把人打到只剩两个）：从 0.3 开始往外挪，挪到 8 个人都清净为止。
    let k = 0.3;
    const quiet = () => state.fighters.every((f) => state.monsters.every((m) => !m.alive || Math.hypot(m.x - (-camp[0]!.homeX * k + f.id * 6), m.z + camp[0]!.homeZ * k) > MONSTER_AGGRO_RADIUS + 3));
    while (!quiet() && k < 0.8) k += 0.01;
    expect(k).toBeLessThan(0.8);
    for (const f of state.fighters) {
      f.x = -camp[0]!.homeX * k + f.id * 6;
      f.z = -camp[0]!.homeZ * k;
    }
    run(state, MONSTER_TIERS[0]!.respawnSeconds + 10);
    expect(camp.every((m) => !m.alive)).toBe(true);
    expect(state.showdown).toBeNull();
    expect(state.circle.radius).toBeGreaterThan(d);
  });

  it('首领不按窝重生：死了以后，缩圈缩完之前一直是死的（110 秒 < 第一轮缩完的 150 秒）', () => {
    const state = createMatch({ seed: 21, humanCount: 8 });
    const boss = state.monsters[state.monsters.length - 1]!;
    run(state, 1);
    wipe(state, [boss]);
    run(state, 110);
    expect(boss.alive).toBe(false);
  });
});

describe('整局都有怪可打', () => {
  // 怪物数量 ×3 之后重新量的：20 局全 AI，1～4 分钟圈里活着的小怪最少 527 只（三倍之前最少 86 只，带子是 100）。
  // 再加一半（1593 只）之后又量了一次：20 局全 AI（种子 1～20），1～4 分钟最少 941 只（带子从 350 提到 650）。
  // 这条也守着“不用到处找怪”：以后掉回一两百只，说明密度又不够了。
  it('全 AI 对局：1～4 分钟每个时刻，圈里活着的小怪都不少于 650 只（不会一分钟就清空）', () => {
    const lines: string[] = [];
    for (const seed of [1, 7, 42]) {
      const state = createMatch({ seed, humanCount: 0 });
      const cells: string[] = [];
      for (const sec of [60, 120, 180, 240, 300, 420]) {
        while (state.tick < sec * TICKS_PER_SECOND && state.phase === 'running') stepMatch(state, []);
        const byTier = MONSTER_TIERS.map(() => 0);
        let inCircle = 0;
        for (const m of state.monsters) {
          if (!m.alive) continue;
          byTier[m.tier - 1]!++;
          if (m.tier < BOSS_TIER && Math.hypot(m.x, m.z) < state.circle.radius) inCircle++;
        }
        cells.push(`${sec}s ${byTier.join('/')} 圈内${inCircle}`);
        if (sec <= 240) expect(inCircle, `seed ${seed} 第 ${sec} 秒`).toBeGreaterThanOrEqual(650);
        expect(state.monsters.filter((m) => m.alive).length).toBeLessThanOrEqual(MONSTER_TOTAL_BUDGET);
      }
      lines.push(`seed ${seed}: ` + cells.join(' | '));
    }
    console.log('\n活着的怪（棘妖/狼/灰疤兽人/烬鳞龙裔/烬冠禁卫/首领）：\n' + lines.join('\n') + '\n');
  });

  it('只在外圈转悠的真人：前两分钟每分钟都有怪打，不会打完第一波就没了', () => {
    for (const seed of [5, 23, 61, 87]) {
      const r = runActiveHuman(seed, { seconds: 120, maxTier: 1 });
      expect(r.dead, `seed ${seed}`).toBe(false);
      // 怪物数量 ×3 之后重新量的（30 个种子）：第 1 分钟最少 29 只、第 2 分钟最少 21 只（三倍之前是 11 只和 6 只，带子是 8 和 4）。
      expect(r.killsPerMinute[0]!, `seed ${seed} 第 1 分钟`).toBeGreaterThanOrEqual(18);
      expect(r.killsPerMinute[1]!, `seed ${seed} 第 2 分钟`).toBeGreaterThanOrEqual(12);
    }
  });
});

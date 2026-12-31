/**
 * “互不干扰”——反作弊里“看不到”那一层的证明。
 *
 * 做法：拿一局真实的对局（第 1 分钟和第 3 分钟各取一处），对每个座位的观看者：
 *   把他【不该知道】的东西全部改掉——视野外角色和怪的血量、冷却、目标、朝向……，视野内别人的血量数值、属性、冷却、
 *   装备词条、战意、正在看哪一件；电脑的打算；种子、随机数状态、装备编号；够不着的散装备和遗物里的词条；和他无关的事件里的数字——
 *   然后看发给他的字节：开局的底稿、下一步的补丁、整份的“他该看到的样子”，必须和没改之前【一个字节都不差】。
 *
 * 改哪些不是手写的名单，而是照字段表（net-view-policy.ts）循环：
 *   这一格在他这一档“不给”→ 随便改；“给粗略版”→ 在粗略版不变的前提下改（血量在同一个百分比里挪、装备换一件同部位同品质的……）；
 *   “给原值”→ 不动。所以表里把某一格的档位放宽，这里不用改；规则层加了字段而表里没登记，net-view-policy.test.ts 会红。
 * 事件改哪些，照另写的期望表（event-expect.ts）来，不照抄过滤规则；“血量在同一个百分比里”也是这里自己另写的判断。
 * 除了“前后两步一起改”，还有一组“只改后一步”：隐藏的东西在两步之间变了，补丁也不能变。
 * 最后有一组对照：改一样他【该看到】的东西，字节必须变（证明这套办法真的查得出东西）。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER } from '../../sim/config.ts';
import type { Fighter, Item, LootBag, LootingState, MatchState, Monster } from '../../sim/types.ts';
import { type Plan, formOf, plansOf, readCell, writeCell } from '../net-mask.ts';
import { createTickShare, createViewerSync } from '../net-sync.ts';
import { type Baseline, type Eye, type ViewerTiers, FAR, NEAR, SELF, TIER_NAMES, createBaseline, createTiers, eyeOf, projectView, updateTiers } from '../net-view.ts';
import { type Coarse, LOOT_HIT_FLASH_TICKS, VIEW_POLICY } from '../net-view-policy.ts';
import { bump, disturb, reroll, sightOf, withinTenth } from './event-expect.ts';
import { newMatch, stepScripted, wire } from './net-fixtures.ts';

const SEED = 20261231;
const MATCH_ID = 424242;

// ───────────────────────── 怎么改 ─────────────────────────

/**
 * 别人能看到的血条是哪一格——这里另写的约定，不用 net-mask.ts 的 hpPercent：
 * 四舍五入到 1%；没血是 0，还有血至少算 1。同一格里的血量，别人不该分得出来（包括“满血”和“差不到半个百分点”）。
 */
function hpBucket(hp: number, maxHp: number): number {
  if (!(hp > 0)) return 0;
  return Math.min(100, Math.max(1, Math.round((hp / Math.max(1, maxHp)) * 100)));
}

interface Counts { hidden: number; coarse: number; skipped: number; events: number }

/**
 * 在“粗略版不变”的前提下改一格。source = 整条真实记录（改的就是它）；返回改了没有。
 * centre / eye 用来避开“正好站在视野边上”的东西（挪 5 厘米就可能进出视野，那是另一回事）。
 */
function nudge(as: Coarse, record: Record<string, unknown>, plan: Plan, j: number, tick: number, guard: (x: number, z: number) => boolean): boolean {
  const cell = plan.cells[j]!;
  const value = readCell(record, cell);
  switch (as) {
    case 'tenth': {
      const v = value as number;
      if (!guard(record.x as number, record.z as number)) return false;
      const next = withinTenth(v);
      if (next === v) return false;
      writeCell(record, cell, next);
      return true;
    }
    case 'percent': {
      // 血量、最大生命、护盾一起翻倍（比例不变），再把血量在同一个百分比里挪一点。
      const stats = record.stats as { maxHp: number } | undefined;
      const maxHp = stats !== undefined ? stats.maxHp : (record.maxHp as number);
      const hp = record.hp as number;
      // 满血的也要蹭掉一点点（0.07%）：别人不该看得出来。
      const before = hpBucket(hp, maxHp);
      let nextHp = hp * 2;
      for (const k of [0.9993, 1.0007, 0.99999]) {
        if (nextHp * k !== nextHp && nextHp * k <= maxHp * 2 && hpBucket(nextHp * k, maxHp * 2) === before) {
          nextHp *= k;
          break;
        }
      }
      if (hpBucket(nextHp, maxHp * 2) !== before) return false;
      record.hp = nextHp;
      if (stats !== undefined) {
        stats.maxHp = maxHp * 2;
        const cls = record.cls as { shield: number };
        cls.shield *= 2;
      } else record.maxHp = maxHp * 2;
      return nextHp !== hp || maxHp !== 0;
    }
    case 'hundred':
    case 'shield-percent':
      // 和 percent 一起改过了。
      return false;
    case 'flag': {
      const v = value as number;
      if (!(v > 0)) return false;
      writeCell(record, cell, v + 5);
      return true;
    }
    case 'target-flag': {
      const v = value as number;
      if (!(v >= 0)) return false;
      writeCell(record, cell, (v + 1) % 8);
      return true;
    }
    case 'gear-look': {
      const gear = value as (Item | null)[];
      if (gear.every((item) => item === null)) return false;
      writeCell(record, cell, gear.map((item) => (item === null ? null : reroll(item))));
      return true;
    }
    case 'looting-flag': {
      const looting = value as LootingState | null;
      if (looting === null) return false;
      const shown = looting.lastHitTick >= 0 && tick - looting.lastHitTick <= LOOT_HIT_FLASH_TICKS;
      writeCell(record, cell, {
        sourceKind: looting.sourceKind === 'loot' ? 'bag' : 'loot', sourceId: looting.sourceId + 1, itemUid: looting.itemUid + 1,
        windowOpenTick: looting.windowOpenTick - 3, itemTick: looting.itemTick - 2, decideTick: looting.decideTick + 7, moveArmed: !looting.moveArmed,
        // 还在闪红的那一步别人看得见，不动；没在闪的换成另一个“也没在闪”的值。
        lastHitTick: shown ? looting.lastHitTick : looting.lastHitTick < 0 ? tick - LOOT_HIT_FLASH_TICKS - 40 : -1,
        handled: looting.handled + 1,
      } satisfies LootingState);
      return true;
    }
    case 'item-look':
      writeCell(record, cell, reroll(value as Item));
      return true;
    case 'bag-best': {
      const items = value as Item[];
      if (items.length === 0) return false;
      let best = 0;
      for (let i = 1; i < items.length; i++) if (items[i]!.rarity > items[best]!.rarity) best = i;
      // 件数和最好的品质不变；别的件连部位和品质都换掉。
      writeCell(record, cell, items.map((item, i) => (i === best ? reroll(item) : { ...reroll(item), slot: 'boots', rarity: 0 })));
      return true;
    }
    case 'bag-look': {
      const items = value as Item[];
      if (items.length === 0) return false;
      writeCell(record, cell, items.map(reroll));
      return true;
    }
  }
}

/** 把一条记录里这个人不该知道的格子全改掉。 */
function mutateRecord(record: object, plan: Plan, tier: number, boss: boolean, tick: number, guard: (x: number, z: number) => boolean, counts: Counts): void {
  const rec = record as Record<string, unknown>;
  for (let j = 0; j < plan.cells.length; j++) {
    const cell = plan.cells[j]!;
    const form = formOf(cell.row, TIER_NAMES[tier]!, boss);
    if (form === 'exact') continue;
    if (form === null) {
      writeCell(rec, cell, bump(readCell(rec, cell)));
      counts.hidden++;
    } else if (nudge(form, rec, plan, j, tick, guard)) counts.coarse++;
    else counts.skipped++;
  }
}

/** 把整份状态里 seat 号不该知道的东西全改掉（原地改）。tiers = 他此刻对每样东西的档位。 */
function mutateHidden(state: MatchState, tiers: ViewerTiers, seat: number, eye: Eye, counts: Counts): void {
  const plans = plansOf();
  const centre = state.fighters[tiers.focus]!;
  // 离进 / 出视野的那两条线 0.3 米以内的不挪位置。
  const guard = (x: number, z: number): boolean => {
    const d = Math.hypot(x - centre.x, z - centre.z);
    return Math.abs(d - eye.enter) > 0.3 && Math.abs(d - eye.leave) > 0.3;
  };
  for (const f of state.fighters) mutateRecord(f, plans.fighter, tiers.fighters[f.id]!, false, state.tick, guard, counts);
  for (const m of state.monsters) mutateRecord(m, plans.monster, m.tier === BOSS_TIER ? NEAR : tiers.monsters[m.id]!, m.tier === BOSS_TIER, state.tick, guard, counts);
  for (const l of state.loot) mutateRecord(l, plans.loot, tiers.loot[l.id]!, false, state.tick, guard, counts);
  const own = state.fighters[seat]!;
  for (const b of state.bags) {
    const tier = tiers.bags[b.id]!;
    if (tier === SELF) {
      // 到了跟前：最上面那件和自己正在看的那件是整件，别的仍然只有品质。
      const looked = own.alive && own.looting !== null && own.looting.sourceKind === 'bag' && own.looting.sourceId === b.id ? own.looting.itemUid : -1;
      b.items = b.items.map((item, i) => {
        if (i === 0 || item.uid === looked) return item;
        counts.coarse++;
        return reroll(item);
      });
    } else mutateRecord(b, plans.bag, tier, false, state.tick, guard, counts);
  }
  // 全局：表里 never 的那几样。
  const g = state as unknown as Record<string, unknown>;
  for (const row of VIEW_POLICY.global) {
    if (row.tier !== 'never') continue;
    const [head, sub] = row.path.split('.') as [string, string | undefined];
    if (sub === undefined) g[head] = bump(g[head]);
    else (g[head] as Record<string, unknown>)[sub] = bump((g[head] as Record<string, unknown>)[sub]);
    counts.hidden++;
  }
}

/** 这一步的事件里，seat 号不该知道的内容全改掉：改哪些照期望表（event-expect.ts 的 disturb）。 */
function mutateEvents(state: MatchState, tiers: ViewerTiers, seat: number, eye: Eye, counts: Counts): void {
  const sight = sightOf(state, tiers, seat, eye);
  for (const event of state.events) if (disturb(event, sight, state.fighters.length)) counts.events++;
}

// ───────────────────────── 一处取样：前一步 A、这一步 B ─────────────────────────

interface Sample { a: MatchState; b: MatchState; baseline: Baseline }

/** 走到 tick 附近，挑一个“这一步事件够多”的地方：a = 前一步的状态，b = 这一步的状态（带着这一步的事件）。 */
function sampleAt(tick: number): Sample {
  const state = newMatch(SEED);
  const baseline = createBaseline(state, MATCH_ID);
  while (state.tick < tick - 1) stepScripted(state);
  // 要求：事件不止一种，而且对每个座位来说，都至少有一次“和他无关的出手”（这样每个人都有该遮的事件）。
  const foreignAttack = (seat: number): boolean => state.events.some((e) =>
    e.type === 'attack' && !(e.attackerKind === 'fighter' && e.attackerId === seat) && !(e.targetKind === 'fighter' && e.targetId === seat));
  for (let tries = 0; tries < 3000; tries++) {
    const a = wire(state);
    stepScripted(state);
    const kinds = new Set(state.events.map((e) => e.type));
    if (state.events.length >= 4 && kinds.size >= 2 && [0, 1, 2, 3, 4, 5, 6, 7].every(foreignAttack)) return { a, b: wire(state), baseline };
  }
  throw new Error('没找到事件够多的一步');
}

/** 给 seat 号算三样字节：底稿（在 a 上）、补丁（a → b）、整份的样子（b）。返回时顺带给出他在 a、b 两步的档位。 */
function bytesFor(sample: Sample, seat: number, aspect: number, a: MatchState, b: MatchState): { base: string; patch: string; view: string; tiersA: ViewerTiers; tiersB: ViewerTiers } {
  const eye = eyeOf(seat, aspect);
  const sync = createViewerSync({ seat, aspect, baseline: sample.baseline });
  const shareA = createTickShare(a, sample.baseline);
  const base = JSON.stringify(sync.begin(a, shareA));
  const patch = JSON.stringify(sync.tick(b, createTickShare(b, sample.baseline, shareA)));
  const tiersA = createTiers(a, seat);
  updateTiers(tiersA, a, eye);
  const tiersB: ViewerTiers = { focus: tiersA.focus, fighters: tiersA.fighters.slice(), monsters: tiersA.monsters.slice(), loot: [...tiersA.loot], bags: [...tiersA.bags], bossInView: tiersA.bossInView, bossId: tiersA.bossId };
  updateTiers(tiersB, b, eye);
  return { base, patch, view: JSON.stringify(projectView(b, tiersB, seat, sample.baseline)), tiersA, tiersB };
}

const ASPECTS = [16 / 9, 2.4, 1.3, 16 / 10];

/**
 * 核心的一步：把 seat 号不该知道的全改掉（both = 前后两步都改；否则只改后一步），发给他的三样字节必须一个不变。
 * 返回改了多少、没改时的字节和档位、改过以后的两步状态。
 */
function expectUnchanged(sample: Sample, seat: number, both: boolean): { counts: Counts; clean: ReturnType<typeof bytesFor>; a: MatchState; b: MatchState } {
  const aspect = ASPECTS[seat % ASPECTS.length]!;
  const eye = eyeOf(seat, aspect);
  const clean = bytesFor(sample, seat, aspect, sample.a, sample.b);
  const a = wire(sample.a);
  const b = wire(sample.b);
  const counts: Counts = { hidden: 0, coarse: 0, skipped: 0, events: 0 };
  if (both) mutateHidden(a, clean.tiersA, seat, eye, counts);
  mutateHidden(b, clean.tiersB, seat, eye, counts);
  mutateEvents(b, clean.tiersB, seat, eye, counts);
  const dirty = bytesFor(sample, seat, aspect, a, b);
  // 档位没被带偏（否则下面比的就不是一回事了）。
  expect(dirty.tiersB).toEqual(clean.tiersB);
  expect(dirty.base === clean.base, '底稿变了').toBe(true);
  expect(dirty.patch === clean.patch, '补丁变了').toBe(true);
  expect(dirty.view === clean.view, '整份的样子变了').toBe(true);
  return { counts, clean, a, b };
}

for (const tick of [3600, 10800]) {
  describe(`第 ${tick / 60} 秒前后：改掉他不该知道的一切，发给他的字节一个不变`, () => {
    const sample = sampleAt(tick);

    it('取样的这一步确实有内容', () => {
      expect(sample.b.tick).toBe(sample.a.tick + 1);
      expect(sample.b.events.length).toBeGreaterThanOrEqual(4);
      expect(sample.b.loot.length).toBeGreaterThan(10);
    });

    for (let seat = 0; seat < 8; seat++) {
      it(`${seat} 号${seat < 3 ? '（真人）' : '（电脑的座位）'}`, () => {
        const { counts, clean, a } = expectUnchanged(sample, seat, true);
        // 真的改了很多东西：一万多个格子，其中有“在粗略版不变的前提下改”的，也有事件。
        expect(counts.hidden).toBeGreaterThan(20000);
        expect(counts.coarse).toBeGreaterThan(1000);
        expect(counts.events).toBeGreaterThan(0);
        expect(JSON.stringify(a)).not.toBe(JSON.stringify(sample.a));
        expect(a.rngState).not.toBe(sample.a.rngState);
        expect(a.seed).not.toBe(sample.a.seed);
        // 发出去的文字里没有真种子和随机数状态。（这只说明没有原样发；它们能不能从别的公开数据反推出来、
        // 反推出来有没有用，是 net-rng-veil.test.ts 管的事。）
        expect(clean.base.includes(String(sample.a.rngState))).toBe(false);
      });
    }

    for (const seat of [0, 3, 5]) {
      it(`${seat} 号：只改后一步（隐藏的东西在两步之间变了），补丁和整份的样子也不变`, () => {
        const { counts } = expectUnchanged(sample, seat, false);
        expect(counts.hidden).toBeGreaterThan(10000);
        expect(counts.coarse).toBeGreaterThan(500);
      });
    }

    it('近处满血的人和怪被蹭掉一点点血（不到半个百分点）：看不出来', () => {
      const seat = 0;
      const aspect = ASPECTS[0]!;
      const clean = bytesFor(sample, seat, aspect, sample.a, sample.b);
      const b = wire(sample.b);
      let scratched = 0;
      for (const m of b.monsters) {
        if (!m.alive || m.hp !== m.maxHp || clean.tiersB.monsters[m.id]! < NEAR) continue;
        m.hp = m.maxHp * 0.9975;
        scratched++;
      }
      for (const f of b.fighters) {
        if (!f.alive || f.id === seat || f.hp !== f.stats.maxHp || clean.tiersB.fighters[f.id]! < NEAR) continue;
        f.hp = f.stats.maxHp * 0.9975;
        scratched++;
      }
      expect(scratched).toBeGreaterThan(5);
      const dirty = bytesFor(sample, seat, aspect, sample.a, b);
      expect(dirty.patch === clean.patch, '补丁变了').toBe(true);
      expect(dirty.view === clean.view, '整份的样子变了').toBe(true);
    });

    it('对照：改一样他该看到的东西，字节就变', () => {
      const seat = 0;
      const aspect = ASPECTS[0]!;
      const clean = bytesFor(sample, seat, aspect, sample.a, sample.b);
      const tiers = clean.tiersB;
      // 第三项 = 这一步的补丁里也该看得出来（远处的位置是隔几步才发的，所以那一条只看“整份的样子”）。
      const changes: [string, (s: MatchState) => void, boolean][] = [
        ['自己的血量', (s) => { s.fighters[seat]!.hp -= 1; }, true],
        ['自己的冷却', (s) => { s.fighters[seat]!.skillCdTicks[1] += 3; }, true],
        ['远处角色的战力', (s) => { s.fighters[farFighter(s)]!.power += 1; }, true],
        ['远处角色的位置（挪 1 米）', (s) => { s.fighters[farFighter(s)]!.x += 1; }, false],
        ['首领的朝向', (s) => { s.monsters[s.monsters.length - 1]!.yaw += 0.5; }, true],
        ['远处一只怪的死活', (s) => { const m = farMonster(s); m.alive = !m.alive; }, true],
        ['一件散装备被拿走', (s) => { s.loot.find((x) => x.alive)!.alive = false; }, true],
        ['圈的半径', (s) => { s.circle.radius -= 1; }, true],
      ];
      const farFighter = (s: MatchState) => s.fighters.findIndex((f: Fighter) => tiers.fighters[f.id] === FAR);
      const farMonster = (s: MatchState): Monster => s.monsters.find((m) => tiers.monsters[m.id] === FAR && m.tier !== BOSS_TIER)!;
      expect(farFighter(sample.b)).toBeGreaterThanOrEqual(0);
      for (const [name, change, inPatch] of changes) {
        const b = wire(sample.b);
        change(b);
        const dirty = bytesFor(sample, seat, aspect, sample.a, b);
        if (inPatch) expect(dirty.patch !== clean.patch, `${name}：补丁居然没变`).toBe(true);
        expect(dirty.view !== clean.view, `${name}：整份的样子居然没变`).toBe(true);
      }
    });

    it('遗物：够不着的只知道几件和最好的品质；到了跟前也只看得到最上面那件的词条', () => {
      // 这一处要是还没有遗物，就摆一个；再让 0 号站到它跟前。
      const b = wire(sample.b);
      const own = b.fighters[0]!;
      const victim = b.fighters[7]!;
      const items: Item[] = [3, 5, 2].map((rarity, i) => ({ ...reroll(b.loot[0]!.item), uid: 900 + i, rarity: rarity as Item['rarity'], slot: (['weapon', 'helmet', 'boots'] as const)[i]! }));
      const bag: LootBag = { id: b.bags.length, alive: true, x: own.x + 1, z: own.z, ownerId: victim.id, ownerName: victim.name, items };
      b.bags.push(bag);
      const eye = eyeOf(0, 16 / 9);
      const tiers = createTiers(b, 0);
      updateTiers(tiers, b, eye);
      expect(tiers.bags[bag.id]).toBe(SELF);
      const seen = projectView(b, tiers, 0, sample.baseline).bags[bag.id]!;
      expect(seen.items[0]).toEqual(items[0]);
      expect(seen.items[1]).toMatchObject({ uid: 0, slot: 'helmet', rarity: 5, affixes: [] });
      expect(seen.items[2]).toMatchObject({ uid: 0, slot: 'boots', rarity: 2, affixes: [] });
      // 别的座位（离得远）：三件都是“最好的那一档”的标准件。
      const other = b.fighters.findIndex((f) => f.id !== 0 && Math.hypot(f.x - own.x, f.z - own.z) > 80);
      expect(other).toBeGreaterThan(0);
      const tiersOther = createTiers(b, other);
      updateTiers(tiersOther, b, eyeOf(other, 16 / 9));
      expect(tiersOther.bags[bag.id]).toBe(FAR);
      const far = projectView(b, tiersOther, other, sample.baseline).bags[bag.id]!;
      expect(far.items.map((i) => [i.uid, i.rarity, i.affixes.length])).toEqual([[0, 5, 0], [0, 5, 0], [0, 5, 0]]);
      expect(far.ownerName).toBe(victim.name);
    });
  });
}

// ───────────────────────── 审查查出来的三种时刻，各找一步真实的 ─────────────────────────

/** 正好取第 tick 步：a = 前一步，b = 这一步。 */
function sampleExactly(tick: number): Sample {
  const state = newMatch(SEED);
  const baseline = createBaseline(state, MATCH_ID);
  while (state.tick < tick - 1) stepScripted(state);
  const a = wire(state);
  stepScripted(state);
  return { a, b: wire(state), baseline };
}

interface Spot { tick: number; seat: number; index: number }

/** 空跑一遍，找到三种时刻各一处（哪一步、该看的人是几号、是这一步的第几条事件）。 */
function findSpots(): { boss: Spot | null; leech: Spot | null; death: Spot | null } {
  const spots: { boss: Spot | null; leech: Spot | null; death: Spot | null } = { boss: null, leech: null, death: null };
  const state = newMatch(SEED);
  const apart = (p: { x: number; z: number }, q: { x: number; z: number }) => Math.hypot(p.x - q.x, p.z - q.z) > 120;
  while (state.phase === 'running' && state.tick < 30000 && (spots.boss === null || spots.leech === null || spots.death === null)) {
    stepScripted(state);
    const boss = state.monsters[state.monsters.length - 1]!;
    state.events.forEach((e, index) => {
      if (e.type === 'attack') {
        const bossSide = (e.attackerKind === 'monster' && e.attackerId === boss.id) || (e.targetKind === 'monster' && e.targetId === boss.id);
        const who = e.attackerKind === 'fighter' ? e.attackerId : e.targetKind === 'fighter' ? e.targetId : -1;
        if (bossSide && who >= 0 && spots.boss === null) {
          // 首领在打某个人（或者被他打），而另有一个活人离他俩都很远。
          const other = state.fighters[who]!;
          const viewer = state.fighters.find((f) => f.alive && f.id !== who && apart(f, other) && apart(f, boss));
          if (viewer !== undefined) spots.boss = { tick: state.tick, seat: viewer.id, index };
        }
        // 挨了一个会吸血的人一下（吸了不止 1 点），挨打的人还活着。
        if (spots.leech === null && e.attackerKind === 'fighter' && e.targetKind === 'fighter' && e.lifesteal > 1 && state.fighters[e.targetId]!.alive) spots.leech = { tick: state.tick, seat: e.targetId, index };
      } else if (e.type === 'fighter-death' && spots.death === null && Math.hypot(e.x, e.z) > 5) {
        const viewer = state.fighters.find((f) => f.alive && apart(f, e));
        if (viewer !== undefined) spots.death = { tick: state.tick, seat: viewer.id, index };
      }
    });
  }
  return spots;
}

describe('专门挑的三种时刻：首领和远处的人在打、被会吸血的人打了一下、远处有人倒下', () => {
  const spots = findSpots();

  it('首领和远处的人在打：那条出手事件怎么改（换成另一个远处的人、挪位置），离得远的人收到的字节都不变——因为根本不该发给他', () => {
    const spot = spots.boss!;
    expect(spot).not.toBeNull();
    const sample = sampleExactly(spot.tick);
    const before = sample.b.events[spot.index]!;
    expect(before.type).toBe('attack');
    const { clean, b } = expectUnchanged(sample, spot.seat, true);
    // 那条事件确实被改了（当事人和位置都换了），而且发给他的补丁里没有任何出手事件提到首领。
    expect(JSON.stringify(b.events[spot.index])).not.toBe(JSON.stringify(before));
    const bossId = sample.b.monsters.length - 1;
    const sent = (JSON.parse(clean.patch) as { e?: { type: string; attackerKind?: string; attackerId?: number; targetKind?: string; targetId?: number }[] }).e ?? [];
    expect(sent.filter((e) => e.type === 'attack' && ((e.attackerKind === 'monster' && e.attackerId === bossId) || (e.targetKind === 'monster' && e.targetId === bossId)))).toEqual([]);
  });

  it('被会吸血的人打了一下：对方这一下吸了多少怎么改，挨打的人收到的字节都不变（只知道“吸了”）', () => {
    const spot = spots.leech!;
    expect(spot).not.toBeNull();
    const sample = sampleExactly(spot.tick);
    const before = sample.b.events[spot.index]! as { type: string; lifesteal: number; damage: number };
    expect(before.lifesteal).toBeGreaterThan(1);
    const { clean, b } = expectUnchanged(sample, spot.seat, true);
    expect((b.events[spot.index] as unknown as { lifesteal: number }).lifesteal).toBe(before.lifesteal + 3);
    // 他收到的那一条：伤害是原值，吸血是 1。
    const sent = (JSON.parse(clean.patch) as { e?: { type: string; targetId?: number; damage?: number; lifesteal?: number }[] }).e ?? [];
    const mine = sent.filter((e) => e.type === 'attack' && e.targetId === spot.seat && (e.lifesteal ?? 0) > 0);
    expect(mine.length).toBeGreaterThan(0);
    for (const e of mine) expect(e.lifesteal).toBe(1);
    expect(mine.some((e) => e.damage === before.damage)).toBe(true);
  });

  it('远处有人倒下：位置在 0.1 米以内怎么挪、遗物编号怎么改，离得远的人收到的字节都不变；收到的位置不是地图正中', () => {
    const spot = spots.death!;
    expect(spot).not.toBeNull();
    const sample = sampleExactly(spot.tick);
    const before = sample.b.events[spot.index]! as { type: string; x: number; z: number; bagId: number };
    expect(before.type).toBe('fighter-death');
    const { clean, b } = expectUnchanged(sample, spot.seat, true);
    const after = b.events[spot.index] as unknown as { x: number; z: number; bagId: number };
    expect(after.bagId).not.toBe(before.bagId);
    expect(after.x !== before.x || after.z !== before.z).toBe(true);
    const sent = ((JSON.parse(clean.patch) as { e?: { type: string; x: number; z: number; bagId: number }[] }).e ?? []).filter((e) => e.type === 'fighter-death');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ x: Math.round(before.x * 10) / 10, z: Math.round(before.z * 10) / 10, bagId: -1 });
  });
});


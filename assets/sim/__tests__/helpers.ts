/**
 * 测试辅助：把一局跑到结束并收集统计数据。
 */
import { BOSS_TIER, RARITY_COLOR_NAMES, RARITY_COUNT, TICKS_PER_SECOND } from '../config.ts';
import { createMatch, stepMatch } from '../match.ts';
import type { Affix, Fighter, FighterInput, Gear, Item, Loot, MatchState, Rarity, Slot } from '../types.ts';
import { baseItem, itemScore } from '../items.ts';
import { refreshFighterStats, slotIndex } from '../gear.ts';
import { realmLevelForExp } from '../realm.ts';
import { REALMS, SLOTS } from '../config.ts';

export interface MatchSummary {
  seed: number;
  state: MatchState;
  endSecond: number;
  wallMs: number;
  /** 每个死者的死因，按死亡顺序。 */
  deathCauses: ('fighter' | 'monster' | 'circle')[];
  /** 每次死亡发生在第几秒。 */
  deathSeconds: number[];
  /** 每次死亡的细节（和 deathCauses 同下标），用来分清“怪自己打死的”和“被人打残、怪补了最后一下”。 */
  deathDetails: DeathDetail[];
  fighterDeaths: number;
  monsterDeaths: number;
  circleDeaths: number;
  /** 第一次玩家杀玩家发生在第几秒；没有为 -1。 */
  firstPkSecond: number;
  winnerPower: number;
  /** 冠军在比赛结束时身上的四件装备品质（-1 = 没穿）。 */
  winnerGear: number[];
  /** 冠军结束时的阶位层数和累计余烬。 */
  winnerRealm: number;
  winnerExp: number;
  /** 每个人升到第 N 层阶位是第几秒（下标 0 不用；没升到为 -1）。下标 = 玩家 id。 */
  realmSeconds: number[][];
  /** AI 单次搜刮窗口开得最久的一次（秒）：用来抓“AI 永远卡在窗口里”的问题。 */
  longestLootWindowSeconds: number;
  /** 各种搜刮事件的次数。 */
  lootCounts: { open: number; replace: number; dismantle: number; autoDismantle: number; taken: number; closeMoved: number; bagDrops: number; bagItemsLooted: number };
  /** 被玩家打死的人里，死的时候正开着搜刮窗口的有几个。 */
  killedWhileLooting: number;
  /** 第 5 / 10 分钟时活着的人的平均战力（没人活着或比赛已结束为 0）。 */
  avgPowerAt5: number;
  avgPowerAt10: number;
  /** 卡住检测发现的问题（空 = 没问题）。 */
  stuckReports: string[];
  monstersKilled: number;
  /** 成长曲线：在 PROGRESS_SECONDS 的每个时刻，对活着的人拍一张快照（比赛已结束的时刻没有）。 */
  progress: ProgressSample[];
  /** 每个人捡到第一件装备是第几秒（没捡到过为 -1），下标 = 玩家 id。 */
  firstItemSeconds: number[];
  /** 每个人第一次穿上某品质装备是第几秒（下标 = 品质 0～7），没穿过为 -1。下标 = 玩家 id。 */
  firstRaritySeconds: number[][];
  /** 这一局有人打死过首领吗。 */
  bossKilled: boolean;
  /** 这一局一共打死了几只首领（每一代算一只），以及打死过的最高是第几代（没打死过为 0）。 */
  bossKills: number;
  bossGenerationKilled: number;
}

export interface DeathDetail {
  fighterId: number;
  /** 精确到小数的秒。 */
  second: number;
  killerName: string;
  /** 死前 DEATH_WINDOW_SECONDS 秒里，被别的玩家 / 被怪打掉的血。 */
  damageFromFighters: number;
  damageFromMonsters: number;
  /** 上面两项里玩家占的比例（0～1；这段时间没挨过打算 0）。 */
  fighterShare: number;
  /** 死的地方离自己出生点多远、离地图中心多远（米）。 */
  spawnDistance: number;
  centerDistance: number;
}

/** 死因细节往回看多少秒。 */
export const DEATH_WINDOW_SECONDS = 10;
/**
 * “死于怪”的人里，死前这段时间掉的血至少这么大比例是玩家打掉的，就算“被人打残、怪补了最后一下”（本质是死于玩家）；
 * 低于它才算怪自己打死的。和 active-human.test.ts 用的是同一条线。
 */
export const PVP_ASSIST_SHARE = 0.6;

/** 这次死亡是不是“怪自己打死的”（记在怪头上，而且不是被人打残后补的最后一下）。 */
export function isPveDeath(s: MatchSummary, i: number): boolean {
  return s.deathCauses[i] === 'monster' && s.deathDetails[i]!.fighterShare < PVP_ASSIST_SHARE;
}

/** 成长曲线的采样时刻（秒）：1 / 2 / 3 / 5 / 8 分钟。 */
export const PROGRESS_SECONDS = [60, 120, 180, 300, 480] as const;

export interface ProgressSample {
  second: number;
  alive: number;
  avgPower: number;
  maxPower: number;
  /** 活着的人身上所有部位的品质分布：[没穿, 粗铁, 翠铜, …, 烬冠] 各占多少件（9 个数）。 */
  gearCounts: number[];
  /** 活着的人的平均 / 最高阶位层数。 */
  avgRealm: number;
  maxRealm: number;
}

/** 身上四件的品质（-1 = 没穿）。 */
export function gearRarities(gear: Gear): number[] {
  return gear.map((g) => (g === null ? -1 : g.rarity));
}

/** 把一串品质写成“白绿蓝紫金红青彩”，没穿写 -。 */
export function rarityLetters(rarities: readonly number[]): string {
  return rarities.map((g) => (g < 0 ? '-' : RARITY_COLOR_NAMES[g])).join('');
}

/** 测试用：给人直接穿上一件“标准件”（中心值、无词条），并刷新属性。返回这件装备。 */
export function equipBase(f: Fighter, slot: Slot, rarity: number, uid = 0): Item {
  const item = baseItem(slot, rarity as Rarity, uid);
  f.gear[slotIndex(slot)] = item;
  refreshFighterStats(f);
  return item;
}

/** 测试用：四件都穿同一品质的标准件，并把阶位设到 realmLevel（余烬设成刚好够）；血回满。 */
export function equipFullSet(f: Fighter, rarity: number, realmLevel = 0): void {
  for (const slot of SLOTS) f.gear[slotIndex(slot)] = rarity < 0 ? null : baseItem(slot, rarity as Rarity);
  f.exp = REALMS[realmLevel]!.expRequired;
  f.realmLevel = realmLevelForExp(f.exp);
  refreshFighterStats(f);
  f.hp = f.stats.maxHp;
}

function sampleProgress(state: MatchState, second: number): ProgressSample {
  const gearCounts = Array.from({ length: RARITY_COUNT + 1 }, () => 0);
  let alive = 0;
  let sum = 0;
  let max = 0;
  let realmSum = 0;
  let maxRealm = 0;
  for (const f of state.fighters) {
    if (!f.alive) continue;
    alive++;
    sum += f.power;
    if (f.power > max) max = f.power;
    realmSum += f.realmLevel;
    if (f.realmLevel > maxRealm) maxRealm = f.realmLevel;
    for (const g of f.gear) gearCounts[(g === null ? -1 : g.rarity) + 1]!++;
  }
  return {
    second, alive, avgPower: alive > 0 ? Math.round(sum / alive) : 0, maxPower: max, gearCounts,
    avgRealm: alive > 0 ? realmSum / alive : 0, maxRealm,
  };
}

function avgAlivePower(state: MatchState): number {
  let sum = 0;
  let n = 0;
  for (const f of state.fighters) {
    if (f.alive) {
      sum += f.power;
      n++;
    }
  }
  return n > 0 ? Math.round(sum / n) : 0;
}

const WINDOW_TICKS = 20 * TICKS_PER_SECOND;
const SAMPLE_TICKS = 30;

export function runMatch(
  seed: number,
  humanCount = 0,
  inputs: readonly (FighterInput | undefined)[] = [],
  maxTicks = 60 * TICKS_PER_SECOND * 16,
): MatchSummary {
  const state = createMatch({ seed, humanCount });
  const deathCauses: MatchSummary['deathCauses'] = [];
  const deathSeconds: number[] = [];
  const deathDetails: DeathDetail[] = [];
  const spawnX = state.fighters.map((f) => f.x);
  const spawnZ = state.fighters.map((f) => f.z);
  // 每个人挨过的打：[第几步, 是不是玩家打的(1/0), 伤害] 连着存，死的时候往回数 DEATH_WINDOW_SECONDS 秒。
  const hitLog: number[][] = state.fighters.map(() => []);
  let firstPkSecond = -1;
  let avgPowerAt5 = 0;
  let avgPowerAt10 = 0;
  let monstersKilled = 0;
  let bossKilled = false;
  let bossKills = 0;
  let bossGenerationKilled = 0;
  const progress: ProgressSample[] = [];
  const firstItemSeconds = state.fighters.map(() => -1);
  const firstRaritySeconds = state.fighters.map(() => Array.from({ length: RARITY_COUNT }, () => -1));
  const realmSeconds = state.fighters.map(() => Array.from({ length: REALMS.length }, () => -1));
  const lootCounts = { open: 0, replace: 0, dismantle: 0, autoDismantle: 0, taken: 0, closeMoved: 0, bagDrops: 0, bagItemsLooted: 0 };
  let longestLootWindowSeconds = 0;
  let killedWhileLooting = 0;
  let winnerGear: number[] = [];
  const stuckReports: string[] = [];
  // 卡住检测：每个 AI 记一个 20 秒窗口的起点；窗口内打过架、或者圈已经很小，就不算。
  const winX = state.fighters.map((f) => f.x);
  const winZ = state.fighters.map((f) => f.z);
  const winStart = state.fighters.map(() => 0);
  const winMax = state.fighters.map(() => 0);
  const winFought = state.fighters.map(() => false);

  const t0 = performance.now();
  while (state.phase === 'running' && state.tick < maxTicks) {
    stepMatch(state, inputs);
    for (const e of state.events) {
      if (e.type === 'attack') {
        if (e.targetKind === 'fighter') hitLog[e.targetId]!.push(state.tick, e.attackerKind === 'fighter' ? 1 : 0, e.damage);
      } else if (e.type === 'fighter-death') {
        // 死之前那条 loot-close('dead') 说明他是开着窗口被打死的。
        const prev = state.events[state.events.indexOf(e) - 1];
        if (e.killerKind === 'fighter' && prev !== undefined && prev.type === 'loot-close' && prev.reason === 'dead' && prev.fighterId === e.fighterId) {
          killedWhileLooting++;
        }
        deathCauses.push(e.killerKind);
        deathSeconds.push(Math.round(state.tick / TICKS_PER_SECOND));
        let fromFighters = 0;
        let fromMonsters = 0;
        const log = hitLog[e.fighterId]!;
        for (let k = log.length - 3; k >= 0 && log[k]! > state.tick - DEATH_WINDOW_SECONDS * TICKS_PER_SECOND; k -= 3) {
          if (log[k + 1] === 1) fromFighters += log[k + 2]!;
          else fromMonsters += log[k + 2]!;
        }
        const total = fromFighters + fromMonsters;
        deathDetails.push({
          fighterId: e.fighterId,
          second: state.tick / TICKS_PER_SECOND,
          killerName: e.killerName,
          damageFromFighters: fromFighters,
          damageFromMonsters: fromMonsters,
          fighterShare: total > 0 ? fromFighters / total : 0,
          spawnDistance: Math.hypot(e.x - spawnX[e.fighterId]!, e.z - spawnZ[e.fighterId]!),
          centerDistance: Math.hypot(e.x, e.z),
        });
        if (e.killerKind === 'fighter' && firstPkSecond < 0) firstPkSecond = state.tick / TICKS_PER_SECOND;
      } else if (e.type === 'monster-death') {
        monstersKilled++;
        if (e.tier === BOSS_TIER) {
          bossKilled = true;
          bossKills++;
          const g = state.monsters[e.monsterId]!.generation;
          if (g > bossGenerationKilled) bossGenerationKilled = g;
        }
      } else if (e.type === 'loot-replace') {
        const sec = state.tick / TICKS_PER_SECOND;
        lootCounts.replace++;
        if (e.sourceKind === 'bag') lootCounts.bagItemsLooted++;
        if (firstItemSeconds[e.fighterId]! < 0) firstItemSeconds[e.fighterId] = sec;
        const fr = firstRaritySeconds[e.fighterId]!;
        if (fr[e.item.rarity]! < 0) fr[e.item.rarity] = sec;
      } else if (e.type === 'loot-dismantle') {
        if (e.auto) lootCounts.autoDismantle++;
        else lootCounts.dismantle++;
        if (e.sourceKind === 'bag') lootCounts.bagItemsLooted++;
      } else if (e.type === 'loot-open') {
        lootCounts.open++;
      } else if (e.type === 'loot-taken-by-other') {
        lootCounts.taken++;
      } else if (e.type === 'loot-close') {
        if (e.reason === 'moved') lootCounts.closeMoved++;
      } else if (e.type === 'bag-drop') {
        lootCounts.bagDrops++;
      } else if (e.type === 'realm-up') {
        realmSeconds[e.fighterId]![e.level] = state.tick / TICKS_PER_SECOND;
      }
    }
    for (const f of state.fighters) {
      if (f.alive && f.looting !== null) {
        const open = (state.tick - f.looting.windowOpenTick) / TICKS_PER_SECOND;
        if (open > longestLootWindowSeconds) longestLootWindowSeconds = open;
      }
    }
    if ((state.phase as string) === 'finished') {
      const w = state.fighters[state.winnerId];
      if (w !== undefined) winnerGear = gearRarities(w.gear);
    }
    for (const sec of PROGRESS_SECONDS) {
      if (state.tick === sec * TICKS_PER_SECOND && state.phase === 'running') progress.push(sampleProgress(state, sec));
    }
    if (state.tick === 300 * TICKS_PER_SECOND) avgPowerAt5 = avgAlivePower(state);
    if (state.tick === 600 * TICKS_PER_SECOND) avgPowerAt10 = avgAlivePower(state);

    if (state.tick % SAMPLE_TICKS === 0) {
      for (const f of state.fighters) {
        const i = f.id;
        if (!f.alive || !f.isBot) continue;
        const d = Math.hypot(f.x - winX[i]!, f.z - winZ[i]!);
        if (d > winMax[i]!) winMax[i] = d;
        if (f.lastCombatTick >= winStart[i]! || state.circle.radius < 20) winFought[i] = true;
        if (state.tick - winStart[i]! >= WINDOW_TICKS) {
          if (!winFought[i] && winMax[i]! < 3) {
            stuckReports.push(
              `seed ${seed} ${f.name}(#${i}) 在第 ${Math.round(winStart[i]! / 60)}~${Math.round(state.tick / 60)} 秒只移动了 ${winMax[i]!.toFixed(2)} 米，goal=${f.goal} 位置=(${f.x.toFixed(1)},${f.z.toFixed(1)})`,
            );
          }
          winX[i] = f.x;
          winZ[i] = f.z;
          winStart[i] = state.tick;
          winMax[i] = 0;
          winFought[i] = false;
        }
      }
    }
  }
  const wallMs = performance.now() - t0;
  const winner = state.fighters[state.winnerId];
  return {
    seed,
    state,
    endSecond: state.tick / TICKS_PER_SECOND,
    wallMs,
    deathCauses,
    deathSeconds,
    deathDetails,
    fighterDeaths: deathCauses.filter((c) => c === 'fighter').length,
    monsterDeaths: deathCauses.filter((c) => c === 'monster').length,
    circleDeaths: deathCauses.filter((c) => c === 'circle').length,
    firstPkSecond,
    winnerPower: winner ? winner.power : 0,
    winnerGear: winner ? (winnerGear.length > 0 ? winnerGear : gearRarities(winner.gear)) : [],
    winnerRealm: winner ? winner.realmLevel : 0,
    winnerExp: winner ? winner.exp : 0,
    realmSeconds,
    longestLootWindowSeconds,
    lootCounts,
    killedWhileLooting,
    avgPowerAt5,
    avgPowerAt10,
    stuckReports,
    monstersKilled,
    progress,
    firstItemSeconds,
    firstRaritySeconds,
    bossKilled,
    bossKills,
    bossGenerationKilled,
  };
}

/** 一行摘要。 */
export function formatSummary(s: MatchSummary): string {
  const causes = s.deathCauses
    .map((c, i) => `${s.deathSeconds[i]}${c === 'fighter' ? '人' : c === 'monster' ? '怪' : '圈'}`)
    .join(' ');
  const gear = rarityLetters(s.winnerGear);
  return (
    `seed ${String(s.seed).padStart(4)} | 结束 ${s.endSecond.toFixed(0).padStart(3)}s | 死因 ${causes} ` +
    `(人${s.fighterDeaths} 怪${s.monsterDeaths} 圈${s.circleDeaths}) | 首杀 ${s.firstPkSecond.toFixed(0).padStart(3)}s | ` +
    `冠军战力 ${String(s.winnerPower).padStart(4)} 装备 ${gear} 阶位 ${s.winnerRealm} | 5分均战力 ${s.avgPowerAt5} 10分 ${s.avgPowerAt10} | ` +
    `杀怪 ${s.monstersKilled} | 卡住 ${s.stuckReports.length} | ${s.wallMs.toFixed(0)}ms`
  );
}

/** 递归检查状态里有没有 NaN / 无穷大；返回第一个坏值的路径，没有则为空串。 */
export function findBadNumber(value: unknown, path = 'state'): string {
  if (typeof value === 'number') return Number.isFinite(value) ? '' : path;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const r = findBadNumber(value[i], `${path}[${i}]`);
      if (r) return r;
    }
    return '';
  }
  if (value !== null && typeof value === 'object') {
    for (const k of Object.keys(value)) {
      const r = findBadNumber((value as Record<string, unknown>)[k], `${path}.${k}`);
      if (r) return r;
    }
  }
  return '';
}

/** 成长曲线的一行摘要：每个采样时刻的“平均战力(最高战力) 阶位 平均/最高 [没穿/粗铁/…/烬冠 件数]”。 */
export function formatProgress(s: MatchSummary): string {
  const parts = s.progress.map(
    (p) => `${p.second / 60}分 ${p.avgPower}(${p.maxPower}) 境${p.avgRealm.toFixed(1)}/${p.maxRealm} [${p.gearCounts.join('/')}]×${p.alive}人`,
  );
  const got = s.firstItemSeconds.filter((t) => t >= 0);
  const avgFirst = got.length > 0 ? got.reduce((a, b) => a + b, 0) / got.length : -1;
  return `seed ${String(s.seed).padStart(5)} | 首件 ${avgFirst.toFixed(0)}s | ${parts.join(' | ')} | 首领${s.bossKilled ? `杀了 ${s.bossKills} 只（到第 ${s.bossGenerationKilled} 代）` : '没杀'}`;
}

/** 测试用：一件带指定词条的装备（主属性取中心值）。 */
export function makeItem(slot: Slot, rarity: number, affixes: Affix[] = [], uid = 0): Item {
  const item = baseItem(slot, rarity as Rarity, uid);
  item.affixes = affixes;
  item.score = itemScore(item.main, affixes);
  return item;
}

/** 测试用：直接在 (x,z) 放一件散件（不散开、不消耗随机数、不发事件）。 */
export function placeLoot(state: MatchState, x: number, z: number, item: Item): Loot {
  const loot: Loot = { id: state.loot.length, alive: true, x, z, item };
  state.loot.push(loot);
  return loot;
}

/** 测试用：拼一份输入，没写的字段都是“没按”。 */
export function inp(partial: Partial<FighterInput> = {}): FighterInput {
  return { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none', ...partial };
}

/**
 * 场上多留一个人：7 号当成真人，站在天边一动不动（离哪儿都两百米以上，不碍事）。
 * 只剩两个人会触发王冠决战（怪物让路、AI 换一套打法）；要测“平时”两个人之间的规矩，清场以后调一下这个。
 */
export function keepFarBystander(state: MatchState): void {
  const f = state.fighters[7]!;
  f.alive = true;
  f.isBot = false;
  f.x = 0;
  f.z = -235;
}

/**
 * 测试用的空场地：8 个人都是真人（不给输入就不动），怪物全清掉；
 * 0 号站在 (20, 0)，其余的人沿着远处一条线排开（互相够不着），需要谁就自己挪过来。
 */
export function arena(seed = 11): MatchState {
  const state = createMatch({ seed, humanCount: 8 });
  for (const m of state.monsters) m.alive = false;
  for (const f of state.fighters) {
    f.x = -200 + f.id * 20;
    f.z = 150;
  }
  state.fighters[0]!.x = 20;
  state.fighters[0]!.z = 0;
  return state;
}

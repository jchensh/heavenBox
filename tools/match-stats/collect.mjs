/**
 * 跑一局全 AI 对局，把统计要用的原始数字记下来（一局一个纯数据对象，可以直接存成 JSON）。
 * 只“看”对局、不改对局：不碰状态、不消耗随机数，所以量的就是玩家会遇到的那套规则。
 * 口径照 docs/gameplay-design-review.md 的附录；和附录不同或附录没写清楚的地方，在字段注释里写明。
 *
 * sim = { api: assets/sim/index.ts 的导出, config: assets/sim/config.ts 的导出 }，由调用方按目录加载，
 * 所以同一份统计代码既能量现在的规则，也能量另一个目录里“改之前”的规则。
 */
import { watchClasses } from './class-collect.mjs';

/** 每整分钟记一次战力排名，最多记到第 14 分钟（15 分钟是硬上限）。 */
export const RANK_MINUTES = Array.from({ length: 14 }, (_, i) => i + 1);

/**
 * “交手机会”的定义：两人的圆心距离第一次不超过这么多米——一个冲刺（9 米）加普攻够得着的距离（约 3 米），
 * 也就是谁想动手，下一步就能打到对方。评审文档只写了“出现交手机会”，没有给定义，这是这份脚本定的。
 */
export const CONTACT_DISTANCE = 12;

const round2 = (v) => Math.round(v * 100) / 100;

function livingByPower(state) {
  // 附录第 3 条：按战力降序，同战力沿用角色数组顺序（sort 是稳定的）。
  return state.fighters.filter((f) => f.alive).sort((a, b) => b.power - a.power);
}

/** 跑一局并返回原始记录。classes = true：每个人都有职业，记录里多一项 players（见 class-collect.mjs）。 */
export function collectMatch(sim, seed, classes = false) {
  const { createMatch, stepMatch } = sim.api;
  const { TICKS_PER_SECOND, BOSS_TIER, MATCH_HARD_LIMIT_SECONDS } = sim.config;
  const state = createMatch(classes ? { seed, humanCount: 0, classes: 'auto' } : { seed, humanCount: 0 });
  const watch = watchClasses(sim, state);
  const sec = () => state.tick / TICKS_PER_SECOND;
  const hardTicks = (MATCH_HARD_LIMIT_SECONDS + 1) * TICKS_PER_SECOND;

  /** 每个人第一次换上装备的时刻（没穿过为 null）。 */
  const firstItem = state.fighters.map(() => null);
  let firstPvpDamage = null;
  /** 每次淘汰：时刻、谁、死因、击杀者、击杀者战力 ÷ 死者战力（死于怪或圈为 null）。 */
  const deaths = [];
  /** 每分钟的战力前二和存活人数（只在比赛还在进行时记）。 */
  const minuteRanks = {};
  /** 每只被打死的首领：第几代、时刻、击杀者、攻击过它的不同玩家数。 */
  const bossKills = [];
  let bossAttackers = new Set();
  let firstBossAttack = null;
  /** 搜刮窗口：新开次数、其中开窗期间挨过别的玩家打的次数、被抢走次数。 */
  const loot = { windows: 0, windowsHit: 0, taken: 0 };
  const windowHit = state.fighters.map(() => false);
  /** 最后两人阶段；一直没有出现过（同一步死了两个）为 null。 */
  let duel = null;

  while (state.phase === 'running' && state.tick < hardTicks) {
    stepMatch(state, []);
    watch?.step();
    for (const e of state.events) {
      if (e.type === 'attack') {
        if (e.attackerKind === 'fighter' && e.targetKind === 'fighter' && e.damage > 0) {
          if (firstPvpDamage === null) firstPvpDamage = sec();
          if (state.fighters[e.targetId].looting !== null) windowHit[e.targetId] = true;
          if (duel !== null) {
            if (duel.firstDamage === null) duel.firstDamage = round2(sec() - duel.start);
            duel.lastDamageBy[duel.ids.indexOf(e.attackerId)] = sec();
            duel.hits++;
            if (duel.firstMutual === null && duel.lastDamageBy.every((t) => t !== null)) duel.firstMutual = round2(sec() - duel.start);
          }
        } else if (e.attackerKind === 'fighter' && e.targetKind === 'monster') {
          if (state.monsters[e.targetId].tier === BOSS_TIER) {
            bossAttackers.add(e.attackerId);
            if (firstBossAttack === null) firstBossAttack = sec();
          }
        } else if (duel !== null && e.attackerKind === 'monster') {
          duel.monsterDamage += e.damage;
        }
      } else if (e.type === 'loot-replace') {
        if (firstItem[e.fighterId] === null) firstItem[e.fighterId] = sec();
      } else if (e.type === 'loot-open') {
        if (e.first) {
          loot.windows++;
          windowHit[e.fighterId] = false;
        }
      } else if (e.type === 'loot-close') {
        if (windowHit[e.fighterId]) loot.windowsHit++;
        windowHit[e.fighterId] = false;
      } else if (e.type === 'loot-taken-by-other') {
        loot.taken++;
      } else if (e.type === 'monster-death' && e.tier === BOSS_TIER) {
        bossKills.push({ generation: state.monsters[e.monsterId].generation, second: round2(sec()), killerId: e.killerFighterId, attackers: bossAttackers.size, duringDuel: duel !== null });
        bossAttackers = new Set();
      } else if (e.type === 'fighter-death') {
        const victim = state.fighters[e.fighterId];
        const killer = e.killerKind === 'fighter' ? state.fighters[e.killerId] : null;
        // 附录第 3 条：取死亡那一步结束时的数值；死者保留死前战力。
        deaths.push({ second: round2(sec()), id: e.fighterId, by: e.killerKind, killerId: killer ? killer.id : -1, powerRatio: killer ? round2(killer.power / victim.power) : null });
      }
    }

    // 以下都按“这一步结束时”的状态量。
    if (state.tick % (60 * TICKS_PER_SECOND) === 0 && state.phase === 'running') {
      const living = livingByPower(state);
      minuteRanks[state.tick / (60 * TICKS_PER_SECOND)] = { alive: living.length, first: living[0].id, second: living[1]?.id ?? -1 };
    }
    if (duel === null && state.phase === 'running') {
      const living = livingByPower(state);
      if (living.length === 2) {
        const [a, b] = living;
        const boss = state.monsters[state.monsters.length - 1];
        duel = {
          start: sec(),
          ids: [a.id, b.id],
          powers: [a.power, b.power],
          hpFractions: [round2(a.hp / a.stats.maxHp), round2(b.hp / b.stats.maxHp)],
          /** 两人离多远；各自离安全区圆心多远；安全区半径；第几轮缩圈；首领活着没有。 */
          distance: round2(Math.hypot(a.x - b.x, a.z - b.z)),
          centerDistances: [round2(Math.hypot(a.x - state.circle.cx, a.z - state.circle.cz)), round2(Math.hypot(b.x - state.circle.cx, b.z - state.circle.cz))],
          radius: round2(state.circle.radius),
          circlePhase: state.circle.phase,
          bossAlive: boss.alive,
          /** 进入这个阶段后多少秒：第一次离得够近（CONTACT_DISTANCE）、第一次有人打中对方、双方都打中过对方。没发生为 null。 */
          contact: null,
          firstDamage: null,
          firstMutual: null,
          lastDamageBy: [null, null],
          hits: 0,
          monsterDamage: 0,
          /** 两人各在凋零风暴里待了多少秒。 */
          stormSeconds: [0, 0],
          duration: 0,
          endedBy: '',
          winnerHadHigherPower: null,
        };
      }
    }
    if (duel !== null) {
      const a = state.fighters[duel.ids[0]];
      const b = state.fighters[duel.ids[1]];
      if (duel.contact === null && a.alive && b.alive && Math.hypot(a.x - b.x, a.z - b.z) <= CONTACT_DISTANCE) duel.contact = round2(sec() - duel.start);
      if (a.alive && a.outsideCircle) duel.stormSeconds[0] += 1 / TICKS_PER_SECOND;
      if (b.alive && b.outsideCircle) duel.stormSeconds[1] += 1 / TICKS_PER_SECOND;
    }
  }

  const end = sec();
  if (duel !== null) {
    duel.duration = round2(end - duel.start);
    duel.start = round2(duel.start);
    duel.stormSeconds = duel.stormSeconds.map(round2);
    delete duel.lastDamageBy;
    const last = deaths[deaths.length - 1];
    // 比赛结束时两个人都还活着 = 到了 15 分钟硬上限按血量判的。
    duel.endedBy = state.fighters.filter((f) => f.alive).length > 1 ? 'time-limit' : last.by;
    // 战力一样高的不算（谁赢都说明不了“强者赢”）。
    duel.winnerHadHigherPower = duel.powers[0] === duel.powers[1] ? null : state.winnerId === duel.ids[0];
  }
  return {
    seed,
    finished: state.phase === 'finished',
    end: round2(end),
    winnerId: state.winnerId,
    winnerPower: state.fighters[state.winnerId]?.power ?? 0,
    winnerRealm: state.fighters[state.winnerId]?.realmLevel ?? 0,
    firstItem,
    firstPvpDamage,
    deaths,
    minuteRanks,
    bossKills,
    firstBossAttack,
    loot,
    duel,
    ...(watch === null ? {} : { players: watch.players() }),
  };
}

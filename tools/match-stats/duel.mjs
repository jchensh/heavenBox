/**
 * 真规则里的一对一：两个 AI 同装备、同阶位、满血，在一块空场地上打到死一个。class-duel.mjs 用它。
 *
 * 场地：照 assets/sim/__tests__/helpers.ts 的 arena()——怪全清掉（也不让重生），障碍和水也去掉，场上多留一个站在天边的旁观者，
 * 不然只剩两个人会触发王冠决战。圈定在半径 ARENA_RADIUS、不缩、不掉血：半径小于 AI 的“决战”线（bots.ts 的 ENDGAME_RADIUS），
 * 所以两个 AI 见面就打、不逃，否则势均力敌的两个 AI 谁也不会先动手。
 */

const ARENA_RADIUS = 55;
/** 一场最多打多少秒；到点按血量比例判。必须小于第一次缩圈的时刻（120 秒），圈才不会动。 */
export const LIMIT_SECONDS = 90;
/** 开打时相距多少米（按种子取）：从一个冲刺够得着，到要跑几步。 */
const START_DISTANCE = [8, 20];
/** 两个人用这两个编号：每步从谁开始结算是按编号轮的，隔 4 位正好各先手一半。 */
const SEATS = [0, 4];
const BYSTANDER = 7;

/**
 * 三档强弱：攻 / 防 / 血 / 移速、阶位、词条都是“定向掉落 3 倍”下 128 局全 AI 对局里活着的人的中位数（2026-12-25），不含职业自带的加成。
 * main = 主词条来自装备的部分，other = 其余五种词条各多少，都以暴击为尺子（别的词条按它们单条数值的大小折算）。
 */
export const STAGES = {
  early: { name: '开局（1 分 30 秒）', rarity: 2, realm: 2, atk: 108, def: 28, maxHp: 1963, speed: 7.6, main: 0.029, other: 0.01 },
  mid: { name: '第 4 分钟', rarity: 4, realm: 5, atk: 226, def: 78, maxHp: 3751, speed: 8.1, main: 0.135, other: 0.04 },
  late: { name: '第 8 分钟', rarity: 5, realm: 8, atk: 316, def: 107, maxHp: 4897, speed: 8.3, main: 0.208, other: 0.06 },
};

/** 给一个人穿上这一档的四件装备，升到这一档的阶位，血回满。 */
function dress(sim, f, stage) {
  const { baseItem, refreshFighterStats } = sim.api;
  const { AFFIX_KINDS, AFFIXES, CLASSES, FIGHTER_BASE, REALMS, SLOTS } = sim.config;
  const bonus = 1 + REALMS[stage.realm].statBonusPercent / 100;
  const main = {
    weapon: { atk: stage.atk / bonus - FIGHTER_BASE.atk },
    helmet: { maxHp: stage.maxHp / bonus - FIGHTER_BASE.maxHp },
    armor: { def: stage.def / bonus - FIGHTER_BASE.def },
    boots: { speed: stage.speed - FIGHTER_BASE.speed },
  };
  const size = (kind) => AFFIXES[kind].rollMin + AFFIXES[kind].rollMax;
  const affixes = AFFIX_KINDS.map((kind) => ({
    kind,
    value: ((kind === CLASSES[f.classId].mainAffix ? stage.main : stage.other) * size(kind)) / size('crit'),
  }));
  f.gear = SLOTS.map((slot, i) => ({
    ...baseItem(slot, stage.rarity),
    main: { maxHp: 0, atk: 0, def: 0, speed: 0, ...main[slot] },
    affixes: affixes.filter((_, k) => k % SLOTS.length === i),
  }));
  f.exp = REALMS[stage.realm].expRequired;
  f.realmLevel = stage.realm;
  refreshFighterStats(f);
  f.hp = f.stats.maxHp;
}

/** 清空的场地，按两个编号的职业各建一次、反复用（开一局要摆一千多只怪，比打一场还慢）。 */
const arenas = new Map();
function emptyArena(sim, seatClasses) {
  const key = seatClasses.join();
  if (arenas.has(key)) return arenas.get(key);
  const humanClasses = [];
  SEATS.forEach((id, i) => (humanClasses[id] = seatClasses[i]));
  const state = sim.api.createMatch({ seed: 1, humanCount: sim.config.FIGHTER_COUNT, classes: 'auto', humanClasses });
  state.map.obstacles = [];
  delete state.map.terrain;
  Object.assign(state.circle, { radius: ARENA_RADIUS, fromRadius: ARENA_RADIUS, toRadius: ARENA_RADIUS, damagePercentPerSecond: 0 });
  // 死亡时刻写在很远的将来 = 永远等不到重生。
  for (const m of state.monsters) Object.assign(m, { alive: false, deathTick: 1e9 });
  for (const f of state.fighters) if (!SEATS.includes(f.id) && f.id !== BYSTANDER) f.alive = false;
  Object.assign(state.fighters[BYSTANDER], { x: 0, z: -235 });
  arenas.set(key, state);
  return state;
}

/** 空场地上摆好两个人：[编号 0 的职业, 编号 4 的职业]。mirrored = 左右对调。 */
export function duelArena(sim, seatClasses, stage, seed, mirrored = false) {
  const { nextRange, seedToState, ultUnlocked } = sim.api;
  // 死怪和空地图不会再变，几场共用；其余的每场抄一份新的。
  const { monsters, map, ...rest } = emptyArena(sim, seatClasses);
  const state = { ...structuredClone(rest), monsters, map, seed, rngState: seedToState(seed) };
  // 开场的距离和战意用另一份随机数：不动对局自己的。
  const rng = { rngState: seedToState(seed + 1_000_003) };
  const distance = nextRange(rng, ...START_DISTANCE);
  for (const [i, id] of SEATS.entries()) {
    const f = state.fighters[id];
    const side = (i === 0) === mirrored ? 1 : -1;
    Object.assign(f, { isBot: true, goal: 'idle', x: (side * distance) / 2, z: 0, yaw: (-side * Math.PI) / 2 });
    Object.assign(f.brain, { goalX: f.x, goalZ: f.z, stuckX: f.x, stuckZ: f.z });
    dress(sim, f, stage);
    // 真对局里碰上人的时候战意攒了多少都有可能；没解锁大招就是 0。
    const fury = nextRange(rng, 0, sim.config.CLASS_SYSTEM.furyMax);
    if (ultUnlocked(f)) f.cls.fury = fury;
  }
  return state;
}

/** 打一场。返回赢的是第几个编号（0 / 1；到点时血量比例也一样为 null）、打了几秒、是不是到点判的。 */
export function runDuel(sim, seatClasses, stage, seed, mirrored) {
  const state = duelArena(sim, seatClasses, stage, seed, mirrored);
  const [a, b] = SEATS.map((id) => state.fighters[id]);
  const limit = LIMIT_SECONDS * sim.config.TICKS_PER_SECOND;
  while (a.alive && b.alive && state.tick < limit) sim.api.stepMatch(state, []);
  const lead = a.hp / a.stats.maxHp - b.hp / b.stats.maxHp;
  return { seat: lead === 0 ? null : lead > 0 ? 0 : 1, seconds: state.tick / sim.config.TICKS_PER_SECOND, timeout: a.alive && b.alive };
}

/**
 * 同一个种子打两场，第二场两个职业对调编号，先手和战意的运气就抵消了；左右按种子轮换
 *（空场地左右对称，同一个种子对调左右打出来一模一样，所以不必各打一遍）。
 * 返回两条 { score（a 赢 1、输 0、平 0.5）, seat（赢的编号）, left（赢的人在左边）, seconds, timeout }。
 */
export function runDuelPair(sim, { stage, a, b, seed }) {
  const mirrored = seed % 2 === 1;
  return [false, true].map((swapped) => {
    const r = runDuel(sim, swapped ? [b, a] : [a, b], STAGES[stage], seed, mirrored);
    return { ...r, score: r.seat === null ? 0.5 : (r.seat === 0) !== swapped ? 1 : 0, left: r.seat === null ? null : (r.seat === 0) !== mirrored };
  });
}

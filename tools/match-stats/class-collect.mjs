/**
 * 有职业的对局每局多记的东西：每个人的职业、名次、流派和大招的时刻、放了几次技能、打玩家的伤害从哪来。
 * 和 collect.mjs 一样只看不改。谁杀了谁、最后两人是谁，collect.mjs 已经记了编号，汇总时查这里的职业。
 */

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * 这一步里被职业机制加强过的攻击（破绽必暴、满层风势、反隙）。
 * class-proc 事件不带“加强的是哪一下”，契约也没写它排在 attack 的前面还是后面，所以找同一个人这一步里离它最近的那一下：
 * 风势和反隙只加强普攻本体；破绽也可能落在连击上，但一定是暴击。
 */
export function boostedAttacks(events) {
  const boosted = new Set();
  events.forEach((p, at) => {
    if (p.type !== 'class-proc' || p.proc === 'evade') return;
    let best = -1;
    events.forEach((e, i) => {
      if (e.type !== 'attack' || e.attackerKind !== 'fighter' || e.attackerId !== p.fighterId) return;
      if (e.skill || e.counter || e.dodged || boosted.has(e) || (p.proc === 'opening' ? !e.crit : e.combo)) return;
      if (best < 0 || Math.abs(i - at) < Math.abs(best - at)) best = i;
    });
    if (best >= 0) boosted.add(events[best]);
  });
  return boosted;
}

/** 开始看一局。返回 { step(), players() }；规则里没有职业（旧目录、没开职业）返回 null。 */
export function watchClasses(sim, state) {
  if (!state.fighters[0].classId) return null;
  const { TICKS_PER_SECOND, CLASSES, CLASS_SYSTEM, PVP_HIT_MAX_HP_FRACTION } = sim.config;
  const players = state.fighters.map((f) => ({
    classId: f.classId,
    rank: 0,
    kills: 0,
    /** 活了多少秒（冠军 = 整局）。 */
    life: 0,
    /** 第几秒流派第一次到一级 / 二级、第几秒大招解锁（没到为 null）。 */
    tierAt: [null, null],
    ultAt: null,
    /** 真正放出来的次数（前摇被打断的不算）。 */
    casts: { dash: 0, q: 0, ult: 0 },
    /** 大招打中玩家几下（持续的每一跳都算）；至少打中过一个玩家的大招有几次。 */
    ultHits: 0,
    ultLanded: 0,
    /** 第 3 分钟整的余烬（已经出局为 null）。 */
    exp3m: null,
    /** 对玩家的伤害，按来源分；加强过的那一下整个算进 boosted，不再算进普攻 / 连击。含溢出。 */
    damage: { basic: 0, combo: 0, counter: 0, q: 0, ult: 0, boosted: 0 },
    /** 打中玩家几下，其中几下碰到单次封顶。 */
    hits: 0,
    capped: 0,
  }));
  /** 最近一次大招已经打中过玩家没有。 */
  const landed = players.map(() => false);
  /** 持续型大招每一跳的封顶是整个大招的几分之一（契约第 2 节）。 */
  const ultTicks = state.fighters.map((f) => {
    const { durationSeconds, tickSeconds } = CLASSES[f.classId].ult;
    return tickSeconds > 0 ? Math.round(durationSeconds / tickSeconds) : 1;
  });

  function noteHit(e, source) {
    const p = players[e.attackerId];
    p.damage[source] += e.damage;
    p.hits++;
    const cap = state.fighters[e.targetId].stats.maxHp * PVP_HIT_MAX_HP_FRACTION;
    if (e.damage >= Math.floor(source === 'ult' ? cap / ultTicks[e.attackerId] : cap)) p.capped++;
    if (source !== 'ult') return;
    p.ultHits++;
    if (!landed[e.attackerId]) p.ultLanded++;
    landed[e.attackerId] = true;
  }

  /** 每步 stepMatch 之后调用一次。 */
  function step() {
    const sec = state.tick / TICKS_PER_SECOND;
    /** 这一步谁放出了什么：'q' / 'ult'。之后的技能伤害算它的；没放却有技能伤害 = 持续型大招在跳。 */
    const released = {};
    const release = (id, what) => {
      if (released[id] !== undefined) return;
      released[id] = what;
      players[id].casts[what]++;
      if (what === 'ult') landed[id] = false;
    };
    const boosted = boostedAttacks(state.events);
    for (const e of state.events) {
      if (e.type === 'dash') players[e.fighterId].casts.dash++;
      else if (e.type === 'cast-release') release(e.fighterId, e.ult ? 'ult' : 'q');
      // 只有 whirlwind 没有 cast-release = 规则还是没接职业技能的旧回旋。
      else if (e.type === 'whirlwind') release(e.fighterId, 'q');
      else if (e.type === 'attack' && e.attackerKind === 'fighter' && e.targetKind === 'fighter' && e.damage > 0) {
        noteHit(e, e.skill ? (released[e.attackerId] ?? 'ult') : boosted.has(e) ? 'boosted' : e.combo ? 'combo' : e.counter ? 'counter' : 'basic');
      }
    }
    for (const f of state.fighters) {
      if (!f.alive) continue;
      const p = players[f.id];
      if (p.ultAt === null && f.realmLevel >= CLASS_SYSTEM.ultRealmLevel) p.ultAt = round2(sec);
      for (let t = 0; t < 2; t++) if (p.tierAt[t] === null && f.cls.tier > t) p.tierAt[t] = round2(sec);
      if (state.tick === 180 * TICKS_PER_SECOND) p.exp3m = f.exp;
    }
  }

  return {
    step,
    players() {
      for (const f of state.fighters) {
        const life = round2((f.deathTick < 0 ? state.tick : f.deathTick) / TICKS_PER_SECOND);
        Object.assign(players[f.id], { rank: f.rank, kills: f.kills, life });
      }
      return players;
    },
  };
}

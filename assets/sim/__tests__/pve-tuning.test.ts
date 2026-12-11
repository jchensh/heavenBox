/**
 * 第二轮数值调整的验收：暗黑式“割草”手感。
 *  - 装备跟得上的话，小怪一两刀一只；旋风斩一下清掉一整窝。
 *  - 装备跟不上就往里冲，危险来自“怪打人疼 + 一窝好几只”，不是怪血厚。
 *  - 首领仍然是一场真正的首领战；玩家打玩家不会变成秒杀。
 */
import { describe, expect, it } from 'vitest';
import {
  DAMAGE_VARIANCE,
  FIGHTER_BASE,
  GEAR_TABLE,
  MONSTER_KILL_HEAL_PERCENT,
  MONSTER_TIERS,
  MONSTER_TOTAL_BUDGET,
  RARITY_NAMES,
  SKILL_WHIRLWIND,
  TICKS_PER_SECOND,
} from '../config.ts';
import { rollDamage } from '../damage.ts';
import { refreshFighterStats } from '../gear.ts';
import { createMatch, stepMatch } from '../match.ts';
import { campMemberCounts, campRange } from '../monsters.ts';
import type { EquippedRarity, Fighter, FighterInput, MatchState, Monster } from '../types.ts';

/** 武器品质 → 攻击力（-1 = 裸装）。 */
function atkOf(weapon: EquippedRarity): number {
  return FIGHTER_BASE.atk + (weapon === -1 ? 0 : GEAR_TABLE.weapon.atk[weapon]);
}
/** 一刀最少 / 最多打多少（和 rollDamage 同一个公式：怪物没有防御，±10% 浮动后四舍五入）。 */
function minHit(atk: number): number {
  return Math.round(atk * (1 - DAMAGE_VARIANCE));
}
function maxHit(atk: number): number {
  return Math.round(atk * (1 + DAMAGE_VARIANCE));
}
/** 最倒霉（每刀都掷到最低）要几刀。 */
function worstHits(hp: number, weapon: EquippedRarity): number {
  return Math.ceil(hp / minHit(atkOf(weapon)));
}
function bestHits(hp: number, weapon: EquippedRarity): number {
  return Math.ceil(hp / maxHit(atkOf(weapon)));
}
function weaponName(w: EquippedRarity): string {
  return w === -1 ? '裸装' : `${RARITY_NAMES[w]}武器`;
}

const WEAPONS: EquippedRarity[] = [-1, 0, 1, 2, 3];
const tier = (t: number) => MONSTER_TIERS[t - 1]!;

/** 给玩家穿上一整套同品质装备（-1 = 脱光）并回满血。 */
function dress(f: Fighter, rarity: EquippedRarity): void {
  for (let s = 0; s < 4; s++) f.gear[s] = rarity;
  refreshFighterStats(f);
  f.hp = f.stats.maxHp;
}

/** 全是真人（都不动）的一局；0 号以外的人挪到地图另一头，免得碍事。 */
function soloState(seed = 21): MatchState {
  const state = createMatch({ seed, humanCount: 8 });
  for (let i = 1; i < state.fighters.length; i++) {
    state.fighters[i]!.x = -250 + i * 6;
    state.fighters[i]!.z = -250;
  }
  for (const m of state.monsters) {
    const f1 = state.fighters[1]!;
    if (Math.hypot(m.x - f1.x, m.z - f1.z) < 80) m.alive = false;
  }
  return state;
}

/** 找某一档里只数等于 size 的第一窝，返回这一窝的怪。 */
function findCamp(state: MatchState, t: number, size: number): Monster[] {
  const range = { start: 0, end: 0 };
  for (const m of state.monsters) {
    if (m.tier !== t) continue;
    campRange(m.id, m.tier, range);
    if (range.end - range.start === size) return state.monsters.slice(range.start, range.end);
  }
  throw new Error(`第 ${t} 档没有 ${size} 只一窝的`);
}

function campCenter(camp: Monster[]): { x: number; z: number } {
  let x = 0;
  let z = 0;
  for (const m of camp) {
    x += m.x;
    z += m.z;
  }
  return { x: x / camp.length, z: z / camp.length };
}

describe('几刀一只（按真实伤害公式，含 ±10% 浮动的最坏情况）', () => {
  it('打印：各档怪物 × 各品质武器 的刀数表', () => {
    const lines = ['怪物（血）      | ' + WEAPONS.map((w) => `${weaponName(w)}(攻${atkOf(w)})`.padEnd(13)).join('| ')];
    for (const cfg of MONSTER_TIERS) {
      const cells = WEAPONS.map((w) => {
        const best = bestHits(cfg.maxHp, w);
        const worst = worstHits(cfg.maxHp, w);
        return (best === worst ? `${worst} 刀` : `${best}～${worst} 刀`).padEnd(15);
      });
      lines.push(`${cfg.name}（${cfg.maxHp}）`.padEnd(12) + '| ' + cells.join('| '));
    }
    console.log('\n' + lines.join('\n') + '\n');
  });

  it('实际掷出来的伤害不会低于表里用的“最低一刀”', () => {
    const state = createMatch({ seed: 5, humanCount: 0 });
    for (const w of WEAPONS) {
      const atk = atkOf(w);
      let lo = Infinity;
      let hi = 0;
      for (let i = 0; i < 2000; i++) {
        const d = rollDamage(state, atk, 0);
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      expect(lo).toBeGreaterThanOrEqual(minHit(atk));
      expect(hi).toBeLessThanOrEqual(maxHit(atk));
    }
  });

  it('史莱姆：裸装最多 2 刀，有任何一把武器就 1 刀', () => {
    expect(worstHits(tier(1).maxHp, -1)).toBeLessThanOrEqual(2);
    for (const w of [0, 1, 2, 3] as const) expect(worstHits(tier(1).maxHp, w)).toBe(1);
  });

  it('荒原狼：绿/蓝武器最多 2 刀，紫武器 1 刀', () => {
    expect(worstHits(tier(2).maxHp, 1)).toBeLessThanOrEqual(2);
    expect(worstHits(tier(2).maxHp, 2)).toBeLessThanOrEqual(2);
    expect(worstHits(tier(2).maxHp, 3)).toBe(1);
  });

  it('石像魔：蓝/紫武器最多 2 刀', () => {
    expect(worstHits(tier(3).maxHp, 2)).toBeLessThanOrEqual(2);
    expect(worstHits(tier(3).maxHp, 3)).toBeLessThanOrEqual(2);
  });

  it('装备跟不上时明显更费刀：裸装打狼至少 3 刀、打石像魔至少 5 刀', () => {
    expect(bestHits(tier(2).maxHp, -1)).toBeGreaterThanOrEqual(3);
    expect(bestHits(tier(3).maxHp, -1)).toBeGreaterThanOrEqual(5);
    // 每升一档武器，同一只怪要的刀数不会变多。
    for (const cfg of MONSTER_TIERS) {
      for (let i = 1; i < WEAPONS.length; i++) {
        expect(worstHits(cfg.maxHp, WEAPONS[i]!)).toBeLessThanOrEqual(worstHits(cfg.maxHp, WEAPONS[i - 1]!));
      }
    }
  });

  it('首领不是一两刀的事：紫武器也要 20 刀以上', () => {
    expect(bestHits(tier(4).maxHp, 3)).toBeGreaterThanOrEqual(20);
  });

  it('越往里怪打人越疼', () => {
    const dps = MONSTER_TIERS.map((c) => c.atk / c.attackIntervalSeconds);
    expect(dps[1]!).toBeGreaterThan(dps[0]! * 2);
    expect(dps[2]!).toBeGreaterThan(dps[1]! * 1.5);
    expect(MONSTER_TIERS[3]!.atk).toBeGreaterThan(MONSTER_TIERS[2]!.atk);
  });
});

describe('怪物成窝、总数在预算内', () => {
  it('总数 280～340，不超过 MONSTER_TOTAL_BUDGET', () => {
    const total = MONSTER_TIERS.reduce((a, c) => a + c.count, 0);
    console.log(
      '怪物数量：' +
        MONSTER_TIERS.map((c) => `${c.name} ${c.count} 只 / ${campMemberCounts(c.tier).length} 窝`).join('，') +
        `，合计 ${total}`,
    );
    expect(MONSTER_TOTAL_BUDGET).toBe(340);
    expect(total).toBeLessThanOrEqual(MONSTER_TOTAL_BUDGET);
    expect(total).toBeGreaterThanOrEqual(280);
    expect(createMatch({ seed: 3, humanCount: 0 }).monsters.length).toBe(total);
  });

  it('每窝只数：史莱姆 5～7、狼 4～5、石像魔 3～4、首领 1', () => {
    const bands: [number, number][] = [[5, 7], [4, 5], [3, 4], [1, 1]];
    for (const cfg of MONSTER_TIERS) {
      const sizes = campMemberCounts(cfg.tier);
      const [lo, hi] = bands[cfg.tier - 1]!;
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(cfg.count);
      for (const s of sizes) {
        expect(s).toBeGreaterThanOrEqual(lo);
        expect(s).toBeLessThanOrEqual(hi);
      }
    }
  });

  it('同一窝的怪生成在一起（离窝中心不超过 8 米），campRange 和实际一致', () => {
    const state = createMatch({ seed: 14, humanCount: 0 });
    const range = { start: 0, end: 0 };
    for (const m of state.monsters) {
      campRange(m.id, m.tier, range);
      expect(m.id).toBeGreaterThanOrEqual(range.start);
      expect(m.id).toBeLessThan(range.end);
      const camp = state.monsters.slice(range.start, range.end);
      const c = campCenter(camp);
      for (const mate of camp) {
        expect(mate.tier).toBe(m.tier);
        expect(Math.hypot(mate.x - c.x, mate.z - c.z)).toBeLessThan(8);
      }
    }
  });
});

describe('旋风斩清一整窝', () => {
  it.each([
    [1, -1],
    [2, 1],
    [3, 2],
  ] as const)('%i 档怪：对应装备的人站进最大的一窝里放一次旋风斩，全灭', (t, weapon) => {
    // 最低伤害也够秒：不靠运气。
    expect(minHit(atkOf(weapon) * SKILL_WHIRLWIND.damageMultiplier)).toBeGreaterThanOrEqual(tier(t).maxHp);
    const sizes = campMemberCounts(t);
    const state = soloState();
    const camp = findCamp(state, t, Math.max(...sizes));
    const f = state.fighters[0]!;
    f.gear[0] = weapon;
    refreshFighterStats(f);
    const c = campCenter(camp);
    f.x = c.x;
    f.z = c.z;
    stepMatch(state, [{ moveX: 0, moveZ: 0, dash: false, whirlwind: true }]);
    expect(camp.every((m) => !m.alive)).toBe(true);
    expect(f.monsterKills).toBe(camp.length);
  });
});

/** 站在一窝怪中间只用普攻（带顺劈）硬打，返回结果。 */
function standAndFight(t: number, gear: EquippedRarity, useWhirlwind: boolean, seed = 21) {
  const state = soloState(seed);
  const camp = findCamp(state, t, Math.max(...campMemberCounts(t)));
  for (const m of state.monsters) if (!camp.includes(m)) m.alive = false;
  const f = state.fighters[0]!;
  dress(f, gear);
  const c = campCenter(camp);
  f.x = c.x;
  f.z = c.z;
  const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: useWhirlwind };
  let ticks = 0;
  while (f.alive && camp.some((m) => m.alive) && ticks < 120 * TICKS_PER_SECOND) {
    stepMatch(state, [input]);
    ticks++;
  }
  return {
    survived: f.alive,
    seconds: ticks / TICKS_PER_SECOND,
    hpLostFraction: f.alive ? 1 - f.hp / f.stats.maxHp : 1,
    killed: camp.filter((m) => !m.alive).length,
    size: camp.length,
  };
}

/** 站桩打怪堆的测试用这几局的地图（每局的窝摆法不一样）。 */
const PACK_SEEDS = [21, 3, 8, 14];

describe('站在怪堆里：对应装备掉一截血，装备差太多会死', () => {
  it('打印：一身同品质装备、只用普攻站桩打最大的一窝', () => {
    const lines: string[] = [];
    for (const t of [1, 2, 3]) {
      const cells = WEAPONS.map((g) => {
        const r = standAndFight(t, g, false);
        return r.survived ? `${r.seconds.toFixed(1)}s 掉${Math.round(r.hpLostFraction * 100)}%` : `阵亡(杀${r.killed}/${r.size})`;
      });
      lines.push(`${tier(t).name}×${Math.max(...campMemberCounts(t))}`.padEnd(8) + ' | ' + cells.map((c) => c.padEnd(13)).join('| '));
    }
    console.log('\n站桩打一窝   | ' + WEAPONS.map((w) => (w === -1 ? '裸装' : `全${RARITY_NAMES[w]}`).padEnd(14)).join('| ') + '\n' + lines.join('\n') + '\n');
  });

  it.each([
    [1, -1],
    [2, 1],
    [3, 2],
  ] as const)('%i 档怪 vs 对应装备：打得过，但会掉一截血（3%～50%）', (t, gear) => {
    const r = standAndFight(t, gear, false);
    expect(r.survived).toBe(true);
    expect(r.hpLostFraction).toBeGreaterThan(0.03);
    expect(r.hpLostFraction).toBeLessThan(0.5);
  });

  it('裸装硬闯内圈：只靠普攻站在一窝石像魔里会死；交了旋风斩也要掉一大截血', () => {
    for (const seed of PACK_SEEDS) {
      expect(standAndFight(3, -1, false, seed).survived).toBe(false);
      const withSkill = standAndFight(3, -1, true, seed);
      expect(!withSkill.survived || withSkill.hpLostFraction > 0.3).toBe(true);
    }
  });

  it('裸装站在一窝狼里：打得赢，但要去掉四成以上的血', () => {
    for (const seed of PACK_SEEDS) {
      const r = standAndFight(2, -1, false, seed);
      expect(r.hpLostFraction).toBeGreaterThan(0.4);
    }
  });

  /**
   * 真人实际的节奏是“穿着上一环的装备进下一环”：外圈出白装 → 一身白去打狼；中圈出绿装 → 一身绿去打石像魔。
   * 这时一窝怪只用普攻硬打，代价应该是“掉一截血”（一成到三成多），而不是半管血或者直接死。
   */
  it.each([
    [2, 0],
    [3, 1],
  ] as const)('穿着上一环的装备打 %i 档怪最大的一窝（只用普攻）：掉血 8%～35%', (t, gear) => {
    const lost: number[] = [];
    for (const seed of PACK_SEEDS) {
      const r = standAndFight(t, gear, false, seed);
      expect(r.survived).toBe(true);
      lost.push(r.hpLostFraction);
      expect(r.hpLostFraction).toBeGreaterThan(0.08);
      expect(r.hpLostFraction).toBeLessThan(0.35);
    }
    console.log(`全${RARITY_NAMES[gear]} 打 ${tier(t).name}×${Math.max(...campMemberCounts(t))}（普攻）：掉血 ${lost.map((x) => Math.round(x * 100) + '%').join(' / ')}`);
  });

  it('同样的情况先交一个旋风斩：掉血不到 15%', () => {
    for (const [t, gear] of [[2, 0], [3, 1]] as const) {
      for (const seed of PACK_SEEDS) {
        const r = standAndFight(t, gear, true, seed);
        expect(r.survived).toBe(true);
        expect(r.hpLostFraction).toBeLessThan(0.15);
      }
    }
  });

  it('每打死一只怪回一点血（割草续航）', () => {
    expect(MONSTER_KILL_HEAL_PERCENT).toBeGreaterThan(0);
    expect(MONSTER_KILL_HEAL_PERCENT).toBeLessThanOrEqual(3);
    const state = soloState();
    const f = state.fighters[0]!;
    const slime = state.monsters.find((m) => m.tier === 1 && m.alive)!;
    for (const m of state.monsters) if (m !== slime) m.alive = false;
    dress(f, 3);
    f.hp = f.stats.maxHp * 0.5;
    f.x = slime.x + 1.5;
    f.z = slime.z;
    // 这只史莱姆先别出手，免得混进它打的那一下。
    slime.attackCdTicks = 999;
    stepMatch(state, [{ moveX: 0, moveZ: 0, dash: false, whirlwind: false }]);
    expect(slime.alive).toBe(false);
    expect(f.hp).toBeCloseTo(f.stats.maxHp * (0.5 + MONSTER_KILL_HEAL_PERCENT / 100), 5);
  });

  it('同一窝怪，装备越好掉血越少', () => {
    for (const t of [2, 3]) {
      let prev = 2;
      for (const g of WEAPONS) {
        const lost = standAndFight(t, g, false).hpLostFraction;
        expect(lost).toBeLessThanOrEqual(prev + 0.02);
        prev = lost;
      }
    }
  });
});

/** 一个人单挑首领（站桩普攻 + 旋风斩好了就放）。 */
function bossFight(gear: Fighter['gear']) {
  const state = soloState();
  const boss = state.monsters[state.monsters.length - 1]!;
  for (const m of state.monsters) if (m !== boss) m.alive = false;
  const f = state.fighters[0]!;
  for (let s = 0; s < 4; s++) f.gear[s] = gear[s]!;
  refreshFighterStats(f);
  f.hp = f.stats.maxHp;
  f.x = boss.x + 3;
  f.z = boss.z;
  const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: true };
  let ticks = 0;
  while (f.alive && boss.alive && ticks < 300 * TICKS_PER_SECOND) {
    stepMatch(state, [input]);
    ticks++;
  }
  return { won: !boss.alive && f.alive, seconds: ticks / TICKS_PER_SECOND, hpLeft: f.alive ? f.hp / f.stats.maxHp : 0, bossHpLeft: boss.hp / boss.maxHp };
}

describe('首领战', () => {
  it('一身紫 / 大部分紫：15～25 秒打完，自己掉不少血但死不了', () => {
    for (const gear of [[3, 3, 3, 3], [3, 3, 3, 2], [3, 2, 3, 3], [3, 2, 2, 3]] as Fighter['gear'][]) {
      const r = bossFight(gear);
      console.log(`首领战 装备 ${gear.map((g) => RARITY_NAMES[g as 0]).join('')}：${r.seconds.toFixed(1)} 秒，剩余血量 ${Math.round(r.hpLeft * 100)}%`);
      expect(r.won).toBe(true);
      expect(r.seconds).toBeGreaterThanOrEqual(15);
      expect(r.seconds).toBeLessThanOrEqual(25);
      expect(r.hpLeft).toBeLessThan(0.85);
    }
  });

  it('装备不够（裸装 / 全白 / 全绿）单挑首领必死', () => {
    for (const g of [-1, 0, 1] as const) {
      const r = bossFight([g, g, g, g]);
      console.log(`首领战 ${g === -1 ? '裸装' : '全' + RARITY_NAMES[g]}：${r.seconds.toFixed(1)} 秒阵亡，首领还剩 ${Math.round(r.bossHpLeft * 100)}% 血`);
      expect(r.won).toBe(false);
    }
  });
});

/** 两个装备完全一样的人面对面站桩互砍（旋风斩好了就放），返回分出胜负用了几秒。 */
function duelSeconds(rarity: EquippedRarity, seed: number): { seconds: number; firstHitFraction: number } {
  const state = createMatch({ seed, humanCount: 8 });
  for (const m of state.monsters) m.alive = false;
  const a = state.fighters[0]!;
  const b = state.fighters[1]!;
  for (let i = 2; i < 8; i++) {
    state.fighters[i]!.x = -200 + i * 20;
    state.fighters[i]!.z = 200;
  }
  dress(a, rarity);
  dress(b, rarity);
  a.x = 20;
  a.z = 0;
  b.x = 22;
  b.z = 0;
  const input: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: true };
  let ticks = 0;
  let biggest = 0;
  while (a.alive && b.alive && ticks < 120 * TICKS_PER_SECOND) {
    stepMatch(state, [input, input]);
    ticks++;
    for (const e of state.events) {
      if (e.type === 'attack' && e.targetKind === 'fighter' && e.damage > biggest) biggest = e.damage;
    }
  }
  return { seconds: ticks / TICKS_PER_SECOND, firstHitFraction: biggest / a.stats.maxHp };
}

describe('玩家打玩家仍然是拼数值，不会秒杀', () => {
  it('同装备单挑：分出胜负的时间在带内，单次伤害不超过最大生命的 30%', () => {
    const lines: string[] = [];
    for (const r of WEAPONS) {
      const times: number[] = [];
      let worstBurst = 0;
      for (const seed of [1, 2, 3, 4, 5]) {
        const d = duelSeconds(r, seed);
        times.push(d.seconds);
        if (d.firstHitFraction > worstBurst) worstBurst = d.firstHitFraction;
      }
      const avg = times.reduce((x, y) => x + y, 0) / times.length;
      lines.push(`${r === -1 ? '裸装' : '全' + RARITY_NAMES[r]}：平均 ${avg.toFixed(1)} 秒（${Math.min(...times).toFixed(1)}～${Math.max(...times).toFixed(1)}），最重一下占最大生命 ${Math.round(worstBurst * 100)}%`);
      // 第二轮没有改玩家的攻击 / 生命 / 装备数值，单挑节奏和第一版一样（实测：裸装约 14 秒 ～ 全紫约 24 秒）。
      expect(Math.min(...times)).toBeGreaterThanOrEqual(PVP_TTK_MIN_SECONDS);
      expect(Math.max(...times)).toBeLessThanOrEqual(PVP_TTK_MAX_SECONDS);
      expect(worstBurst).toBeLessThan(0.3);
    }
    console.log('\n同装备单挑用时：\n' + lines.join('\n') + '\n');
  });
});

/**
 * 同装备单挑的用时带（秒）。这是第一版就有的节奏（玩家的攻击 / 生命 / 装备数值两轮都没动过）：
 * 实测裸装约 14 秒、全紫约 24 秒，这里按实测值上下各留 2～3 秒。
 * （第二轮任务书里写的参考值是 6～12 秒，和第一版的实际节奏不符；要改成那个节奏需要把玩家互打的伤害翻倍，属于玩法决定，没有擅自改。）
 */
const PVP_TTK_MIN_SECONDS = 12;
const PVP_TTK_MAX_SECONDS = 27;

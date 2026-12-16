/**
 * 暗黑式“割草”手感的验收（第 2 轮定的目标，第 3 轮按 8 档品质 + 阶位重新对了一遍）：
 *  - 装备跟得上的话，小怪一两刀一只；钢刃回旋一下清掉一整窝。
 *  - 装备跟不上就往里冲，危险来自“怪打人疼 + 一窝好几只”，不是怪血厚。
 *  - 首领仍然是一场真正的首领战；玩家打玩家不会变成秒杀。
 * 这里穿的都是“标准件”（主属性取中心值、没有词条），所以结果不靠运气。
 */
import { describe, expect, it } from 'vitest';
import {
  BOSS_TIER,
  DAMAGE_VARIANCE,
  FIGHTER_BASE,
  GEAR_TABLE,
  MONSTER_KILL_HEAL_PERCENT,
  MONSTER_TIERS,
  MONSTER_TOTAL_BUDGET,
  NORMAL_MONSTER_TIER_COUNT,
  RARITY_NAMES,
  REALMS,
  SKILL_WHIRLWIND,
  TICKS_PER_SECOND,
} from '../config.ts';
import { rollDamage } from '../damage.ts';
import { createMatch, stepMatch } from '../match.ts';
import { campMemberCounts, campRange } from '../monsters.ts';
import type { EquippedRarity, FighterInput, MatchState, Monster } from '../types.ts';
import { equipBase, equipFullSet, inp } from './helpers.ts';

/** 武器品质 → 攻击力（-1 = 裸装），再乘上阶位加成。 */
function atkOf(weapon: EquippedRarity, realm = 0): number {
  const base = FIGHTER_BASE.atk + (weapon === -1 ? 0 : GEAR_TABLE.weapon.atk[weapon]);
  return Math.round(base * (1 + REALMS[realm]!.statBonusPercent / 100));
}
/** 一刀最少 / 最多打多少（和 rollDamage 同一个公式：怪物没有防御，±10% 浮动后四舍五入）。 */
function minHit(atk: number): number {
  return Math.round(atk * (1 - DAMAGE_VARIANCE));
}
function maxHit(atk: number): number {
  return Math.round(atk * (1 + DAMAGE_VARIANCE));
}
/** 最倒霉（每刀都掷到最低）要几刀。 */
function worstHits(hp: number, weapon: EquippedRarity, realm = 0): number {
  return Math.ceil(hp / minHit(atkOf(weapon, realm)));
}
function bestHits(hp: number, weapon: EquippedRarity, realm = 0): number {
  return Math.ceil(hp / maxHit(atkOf(weapon, realm)));
}
function setName(w: EquippedRarity): string {
  return w === -1 ? '裸装' : RARITY_NAMES[w];
}

const WEAPONS: EquippedRarity[] = [-1, 0, 1, 2, 3, 4, 5, 6, 7];
const tier = (t: number) => MONSTER_TIERS[t - 1]!;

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

describe('几刀一只（按真实伤害公式，含 ±10% 浮动的最坏情况；不算暴击和阶位）', () => {
  it('打印：各档怪物 × 各品质武器 的刀数表', () => {
    const lines = ['怪物（血）      | ' + WEAPONS.map((w) => `${setName(w)}(攻${atkOf(w)})`.padEnd(11)).join('| ')];
    for (const cfg of MONSTER_TIERS) {
      const cells = WEAPONS.map((w) => {
        const best = bestHits(cfg.maxHp, w);
        const worst = worstHits(cfg.maxHp, w);
        return (best === worst ? `${worst} 刀` : `${best}～${worst} 刀`).padEnd(13);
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

  it('棘妖：裸装最多 2 刀，有任何一把武器就 1 刀', () => {
    expect(worstHits(tier(1).maxHp, -1)).toBeLessThanOrEqual(2);
    for (const w of [0, 1, 2, 3, 4, 5, 6, 7] as const) expect(worstHits(tier(1).maxHp, w)).toBe(1);
  });

  it('荒牙狼：翠铜 / 霜银 / 紫晶 / 辉金武器最多 2 刀，龙血以上 1 刀', () => {
    for (const w of [1, 2, 3, 4] as const) expect(worstHits(tier(2).maxHp, w)).toBeLessThanOrEqual(2);
    for (const w of [5, 6, 7] as const) expect(worstHits(tier(2).maxHp, w)).toBe(1);
  });

  it('灰疤兽人：紫晶 / 辉金 / 龙血武器最多 2 刀；霜银武器到了骑士初阶也是 2 刀；星陨以上 1 刀', () => {
    for (const w of [3, 4, 5] as const) expect(worstHits(tier(3).maxHp, w)).toBeLessThanOrEqual(2);
    expect(worstHits(tier(3).maxHp, 2, 3)).toBeLessThanOrEqual(2);
    for (const w of [6, 7] as const) expect(worstHits(tier(3).maxHp, w)).toBe(1);
    // 龙血 + 骑士高阶：基本一刀。
    expect(bestHits(tier(3).maxHp, 5, 5)).toBe(1);
  });

  it('烬鳞龙裔（第 4 档）：要上一环（灰疤兽人）掉的辉金 / 龙血才打得顺——辉金 + 骑士中阶起、龙血以上稳定 2 刀；紫晶至少 3 刀，霜银至少 4 刀', () => {
    const hp = tier(4).maxHp;
    expect(worstHits(hp, 4, 4)).toBe(2);
    for (const w of [5, 6, 7] as const) expect(worstHits(hp, w)).toBe(2);
    // 没有阶位的辉金最坏 3 刀；没有阶位的紫晶一定要 3 刀；霜银至少 4 刀。
    expect(worstHits(hp, 4)).toBe(3);
    expect(bestHits(hp, 3)).toBeGreaterThanOrEqual(3);
    expect(bestHits(hp, 2)).toBeGreaterThanOrEqual(4);
    // 龙血 + 骑士高阶也还是 2 刀（不会像灰疤兽人那样变成一刀一只）。
    expect(bestHits(hp, 5, 5)).toBe(2);
  });

  it('烬冠禁卫（第 5 档）：要上一环（烬鳞龙裔）掉的龙血才打得动——龙血 + 骑士高阶稳定 3 刀，星陨 + 领主中阶起 2 刀；辉金 + 骑士至少 4 刀，紫晶至少 5 刀', () => {
    const hp = tier(5).maxHp;
    expect(worstHits(hp, 5, 5)).toBe(3);
    expect(bestHits(hp, 5, 5)).toBe(3);
    expect(worstHits(hp, 6, 7)).toBe(2);
    expect(worstHits(hp, 7, 6)).toBe(2);
    expect(bestHits(hp, 4, 3)).toBeGreaterThanOrEqual(4);
    expect(bestHits(hp, 3)).toBeGreaterThanOrEqual(5);
    // 烬冠 + 领主高阶也要 2 刀。
    expect(bestHits(hp, 7, 8)).toBe(2);
    // 每一档都比上一档明显耐打，但都还是“几刀一只”的小怪，不是血牛。
    expect(tier(4).maxHp).toBeGreaterThanOrEqual(tier(3).maxHp * 1.5);
    expect(tier(5).maxHp).toBeGreaterThanOrEqual(tier(4).maxHp * 1.5);
    expect(tier(5).maxHp).toBeLessThan(tier(BOSS_TIER).maxHp / 4);
  });

  it('装备跟不上时明显更费刀：裸装打狼至少 3 刀、打灰疤兽人至少 4 刀', () => {
    expect(bestHits(tier(2).maxHp, -1)).toBeGreaterThanOrEqual(3);
    expect(bestHits(tier(3).maxHp, -1)).toBeGreaterThanOrEqual(4);
    // 每升一档武器，同一只怪要的刀数不会变多。
    for (const cfg of MONSTER_TIERS) {
      for (let i = 1; i < WEAPONS.length; i++) {
        expect(worstHits(cfg.maxHp, WEAPONS[i]!)).toBeLessThanOrEqual(worstHits(cfg.maxHp, WEAPONS[i - 1]!));
      }
    }
  });

  it('首领不是一两刀的事：辉金武器要 20 刀以上，烬冠武器 + 领主高阶也要 8 刀以上', () => {
    expect(bestHits(tier(BOSS_TIER).maxHp, 4)).toBeGreaterThanOrEqual(20);
    expect(bestHits(tier(BOSS_TIER).maxHp, 7, 8)).toBeGreaterThanOrEqual(8);
  });

  it('越往里怪打人越疼', () => {
    const dps = MONSTER_TIERS.map((c) => c.atk / c.attackIntervalSeconds);
    expect(dps[1]!).toBeGreaterThan(dps[0]! * 2);
    expect(dps[2]!).toBeGreaterThan(dps[1]! * 1.5);
    // 新的两档：每一档的每秒伤害都比上一档高三成以上。
    expect(dps[3]!).toBeGreaterThan(dps[2]! * 1.3);
    expect(dps[4]!).toBeGreaterThan(dps[3]! * 1.3);
    // 首领是单只怪里最强的：每下的伤害和血量都比任何普通怪高（它出手慢，每秒伤害不比一窝禁卫高，靠的是血厚）。
    const boss = tier(BOSS_TIER);
    for (const cfg of MONSTER_TIERS) {
      if (cfg.tier === BOSS_TIER) continue;
      expect(boss.atk).toBeGreaterThan(cfg.atk);
      expect(boss.maxHp).toBeGreaterThan(cfg.maxHp * 4);
    }
    // 普通怪每一档的攻击和血量都严格递增。
    for (let t = 1; t < BOSS_TIER - 1; t++) {
      expect(MONSTER_TIERS[t]!.atk).toBeGreaterThan(MONSTER_TIERS[t - 1]!.atk);
      expect(MONSTER_TIERS[t]!.maxHp).toBeGreaterThan(MONSTER_TIERS[t - 1]!.maxHp);
    }
  });
});

describe('怪物成窝、总数在预算内', () => {
  it('总数 1580～1600（前三档 729 / 527 / 252，是上一轮的 1.5 倍；新两档 60 / 24），不超过 MONSTER_TOTAL_BUDGET；首领只有 1 只、id 最大', () => {
    const total = MONSTER_TIERS.reduce((a, c) => a + c.count, 0);
    console.log(
      '怪物数量：' +
        MONSTER_TIERS.map((c) => `${c.name} ${c.count} 只 / ${campMemberCounts(c.tier).length} 窝`).join('，') +
        `，合计 ${total}`,
    );
    expect(MONSTER_TOTAL_BUDGET).toBe(1600);
    expect(total).toBeLessThanOrEqual(MONSTER_TOTAL_BUDGET);
    expect(total).toBeGreaterThanOrEqual(1580);
    // 产品定的三个数：在上一轮 486 / 351 / 168 的基础上各加一半。
    expect(MONSTER_TIERS.slice(0, 3).map((c) => c.count)).toEqual([729, 527, 252]);
    expect(MONSTER_TIERS.length).toBe(BOSS_TIER);
    expect(NORMAL_MONSTER_TIER_COUNT).toBe(BOSS_TIER - 1);
    MONSTER_TIERS.forEach((c, i) => expect(c.tier).toBe(i + 1));
    const monsters = createMatch({ seed: 3, humanCount: 0 }).monsters;
    expect(monsters.length).toBe(total);
    // 首领不跟着翻倍：全图只有 1 只，而且是最后一个 id（AI 和画面层都靠这一点找它）。
    expect(monsters.filter((m) => m.tier === BOSS_TIER).length).toBe(1);
    expect(monsters[monsters.length - 1]!.tier).toBe(BOSS_TIER);
  });

  it('每窝只数：棘妖 5～7、狼 4～5、灰疤兽人 3～4、烬鳞龙裔 2～3、烬冠禁卫 2～3、首领 1（没有只剩一两只的残窝）', () => {
    const bands: [number, number][] = [[5, 7], [4, 5], [3, 4], [2, 3], [2, 3], [1, 1]];
    expect(bands.length).toBe(MONSTER_TIERS.length);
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

describe('钢刃回旋清一整窝', () => {
  it.each([
    [1, -1],
    [2, 1],
    [3, 2],
    [4, 4],
    [5, 7],
  ] as const)('%i 档怪：拿着对应武器（品质 %i）的人站进最大的一窝里放一次钢刃回旋，全灭', (t, weapon) => {
    // 最低伤害也够秒：不靠运气。
    expect(minHit(atkOf(weapon) * SKILL_WHIRLWIND.damageMultiplier)).toBeGreaterThanOrEqual(tier(t).maxHp);
    const sizes = campMemberCounts(t);
    const state = soloState();
    const camp = findCamp(state, t, Math.max(...sizes));
    const f = state.fighters[0]!;
    if (weapon >= 0) equipBase(f, 'weapon', weapon);
    const c = campCenter(camp);
    f.x = c.x;
    f.z = c.z;
    stepMatch(state, [inp({ whirlwind: true })]);
    expect(camp.every((m) => !m.alive)).toBe(true);
    expect(f.monsterKills).toBe(camp.length);
  });
});

/** 站在一窝怪中间只用普攻（带顺劈）硬打，返回结果。 */
function standAndFight(t: number, gear: EquippedRarity, useWhirlwind: boolean, seed = 21, realm = 0) {
  const state = soloState(seed);
  const camp = findCamp(state, t, Math.max(...campMemberCounts(t)));
  for (const m of state.monsters) if (!camp.includes(m)) m.alive = false;
  const f = state.fighters[0]!;
  equipFullSet(f, gear, realm);
  const c = campCenter(camp);
  f.x = c.x;
  f.z = c.z;
  const input: FighterInput = inp({ whirlwind: useWhirlwind });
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
  it('打印：一身同品质装备（扈从初阶）、只用普攻站桩打最大的一窝', () => {
    const lines: string[] = [];
    for (const t of [1, 2, 3, 4, 5]) {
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
    [2, 2],
    [3, 3],
    [3, 4],
    [4, 4],
    [4, 5],
    [5, 5],
    [5, 6],
  ] as const)('%i 档怪 vs 这一环出的装备（品质 %i）：打得过，但会掉一截血（2%～50%）', (t, gear) => {
    const r = standAndFight(t, gear, false);
    expect(r.survived).toBe(true);
    expect(r.hpLostFraction).toBeGreaterThan(0.02);
    expect(r.hpLostFraction).toBeLessThan(0.5);
  });

  it('裸装硬闯内圈：只靠普攻站在一窝灰疤兽人里会死；交了钢刃回旋也要掉一大截血', () => {
    for (const seed of PACK_SEEDS) {
      expect(standAndFight(3, -1, false, seed).survived).toBe(false);
      const withSkill = standAndFight(3, -1, true, seed);
      expect(!withSkill.survived || withSkill.hpLostFraction > 0.3).toBe(true);
    }
  });

  it('装备差两环硬闯新的两档：一身翠铜站在一窝烬鳞龙裔里会死，一身紫晶站在一窝烬冠禁卫里会死（只用普攻）', () => {
    for (const seed of PACK_SEEDS) {
      expect(standAndFight(4, 1, false, seed).survived).toBe(false);
      expect(standAndFight(5, 3, false, seed).survived).toBe(false);
    }
  });

  it('裸装站在一窝狼里：打得赢，但要去掉四成以上的血', () => {
    for (const seed of PACK_SEEDS) {
      const r = standAndFight(2, -1, false, seed);
      expect(r.hpLostFraction).toBeGreaterThan(0.4);
    }
  });

  /**
   * 真人实际的节奏是“穿着上一环的装备进下一环”：外圈出粗铁 → 一身粗铁（扈从中阶）去打狼；
   * 中圈出翠铜 / 霜银 → 一身霜银（扈从高阶）去打灰疤兽人。
   * 这时一窝怪只用普攻硬打，代价应该是“掉一截血”（一成到三成多），而不是半管血或者直接死。
   */
  it.each([
    [2, 0, 1, 0.08, 0.4],
    [3, 2, 2, 0.08, 0.4],
    // 新的两档（4 个种子实测）：紫晶 + 骑士初阶打烬鳞龙裔掉 34%；辉金 + 骑士中阶掉 13%～14%；
    // 辉金 + 骑士高阶打烬冠禁卫掉 39%～49%（最里面一环就是更狠）；龙血 + 骑士高阶掉 23%～24%。
    [4, 3, 3, 0.2, 0.45],
    [4, 4, 4, 0.06, 0.25],
    [5, 4, 5, 0.3, 0.6],
    [5, 5, 5, 0.12, 0.35],
  ] as const)('穿着上一环的装备打 %i 档怪最大的一窝（品质 %i、阶位 %i，只用普攻）：掉一截血但死不了（各自的带见用例）', (t, gear, realm, lo, hi) => {
    const lost: number[] = [];
    for (const seed of PACK_SEEDS) {
      const r = standAndFight(t, gear, false, seed, realm);
      expect(r.survived).toBe(true);
      lost.push(r.hpLostFraction);
      expect(r.hpLostFraction).toBeGreaterThan(lo);
      expect(r.hpLostFraction).toBeLessThan(hi);
    }
    console.log(`全${RARITY_NAMES[gear]}（${REALMS[realm]!.name}）打 ${tier(t).name}×${Math.max(...campMemberCounts(t))}（普攻）：掉血 ${lost.map((x) => Math.round(x * 100) + '%').join(' / ')}`);
  });

  it('同样的情况先交一个钢刃回旋：掉血不到 15%', () => {
    for (const [t, gear, realm] of [[2, 0, 1], [3, 2, 2], [4, 3, 3], [5, 4, 5]] as const) {
      for (const seed of PACK_SEEDS) {
        const r = standAndFight(t, gear, true, seed, realm);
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
    equipFullSet(f, 3);
    f.hp = f.stats.maxHp * 0.5;
    f.x = slime.x + 1.5;
    f.z = slime.z;
    // 这只棘妖先别出手，免得混进它打的那一下。
    slime.attackCdTicks = 999;
    stepMatch(state, [inp()]);
    expect(slime.alive).toBe(false);
    expect(f.hp).toBeCloseTo(f.stats.maxHp * (0.5 + MONSTER_KILL_HEAL_PERCENT / 100), 5);
  });

  it('同一窝怪，装备越好掉血越少', () => {
    for (const t of [2, 3, 4, 5]) {
      let prev = 2;
      for (const g of WEAPONS) {
        const lost = standAndFight(t, g, false).hpLostFraction;
        expect(lost).toBeLessThanOrEqual(prev + 0.02);
        prev = lost;
      }
    }
  });
});

/** 全图所有的窝：档位、id 范围、怪的平均位置。 */
function allCamps(state: MatchState): { tier: number; start: number; end: number; x: number; z: number }[] {
  const out: { tier: number; start: number; end: number; x: number; z: number }[] = [];
  const range = { start: 0, end: 0 };
  for (let i = 0; i < state.monsters.length; i = range.end) {
    const m = state.monsters[i]!;
    campRange(m.id, m.tier, range);
    const c = campCenter(state.monsters.slice(range.start, range.end));
    out.push({ tier: m.tier, start: range.start, end: range.end, x: c.x, z: c.z });
  }
  return out;
}

/**
 * 怪物密度是第一版的 4.5 倍以后，“打着这一窝把隔壁那一窝也引来”成了常事。
 * 这里摆最坏的站位：真人站在某一窝和离它最近的另一窝（不分档位，首领除外）的正中间，其他怪都留在原地（不清场），
 * 不走位、只用普攻，一直打到身上没有怪为止。返回引来了几窝、掉了多少血。
 */
function fightBetweenCamps(seed: number, campIndex: number, t: number, gear: EquippedRarity, realm: number) {
  const state = createMatch({ seed, humanCount: 8 });
  const camps = allCamps(state);
  const mine = camps.filter((c) => c.tier === t)[campIndex]!;
  let nearest = mine;
  let nearestD = Infinity;
  for (const c of camps) {
    if (c === mine || c.tier === BOSS_TIER) continue;
    const d = Math.hypot(c.x - mine.x, c.z - mine.z);
    if (d < nearestD) {
      nearestD = d;
      nearest = c;
    }
  }
  const f = state.fighters[0]!;
  for (const o of state.fighters) if (o !== f) o.alive = false;
  equipFullSet(f, gear, realm);
  f.x = (mine.x + nearest.x) / 2;
  f.z = (mine.z + nearest.z) / 2;
  const engaged = new Set<number>();
  const range = { start: 0, end: 0 };
  const input: FighterInput = inp();
  let quiet = 0;
  for (let ticks = 0; f.alive && ticks < 90 * TICKS_PER_SECOND && quiet < 3 * TICKS_PER_SECOND; ticks++) {
    stepMatch(state, [input]);
    let any = false;
    for (const m of state.monsters) {
      if (!m.alive || m.targetFighterId !== 0) continue;
      any = true;
      campRange(m.id, m.tier, range);
      engaged.add(range.start);
    }
    quiet = any ? 0 : quiet + 1;
  }
  return { survived: f.alive, camps: engaged.size, hpLostFraction: f.alive ? 1 - f.hp / f.stats.maxHp : 1, gap: nearestD };
}

describe('两窝同时上身（怪物加密后的常态）：穿着上一环的装备基本死不了', () => {
  const SEEDS = [21, 3, 8, 14];
  // [档位, 品质, 阶位, 说明, 最多允许阵亡的比例]：和上面“穿着上一环的装备进下一环”用同一套装备。
  // 怪物再加一半、环带重新划分以后，一身粗铁夹在两窝狼（一窝 5 只 + 一窝 4～5 只）正中间不走位硬打，
  // 实测 80 场里死了 1 场（上一轮是 0 场）：产品接受“更难了、可以死在怪手里”，所以这一档放到 5%，其余各档仍然必须 0 场。
  const CASES: [number, EquippedRarity, number, string, number][] = [
    [1, -1, 0, '裸装', 0],
    [2, 0, 1, '全粗铁（扈从中阶）', 0.05],
    [3, 2, 2, '全霜银（扈从高阶）', 0],
    [4, 3, 3, '全紫晶（骑士初阶）', 0],
    [4, 4, 4, '全辉金（骑士中阶）', 0],
    [5, 4, 5, '全辉金（骑士高阶）', 0],
    [5, 5, 5, '全龙血（骑士高阶）', 0],
  ];
  it.each(CASES)('%i 档怪：站在两窝正中间只用普攻硬打，活得下来（%i 品质、阶位 %i）', (t, gear, realm, label, maxDeathFraction) => {
    const lost: number[] = [];
    const died: string[] = [];
    let fights = 0;
    let two = 0;
    let worstCamps = 0;
    for (const seed of SEEDS) {
      const count = campMemberCounts(t).length;
      // 每 6 窝抽 1 窝（每个种子 12～22 窝），不然太慢；新的两档窝少（24 / 10 窝），抽得密一些。
      const stride = Math.max(1, Math.min(6, Math.floor(count / 5)));
      for (let c = 0; c < count; c += stride) {
        const r = fightBetweenCamps(seed, c, t, gear, realm);
        if (r.camps === 0) continue;
        fights++;
        if (r.camps >= 2) two++;
        if (r.camps > worstCamps) worstCamps = r.camps;
        lost.push(r.hpLostFraction);
        if (!r.survived) died.push(`seed ${seed} 第 ${c} 窝（邻窝 ${r.gap.toFixed(1)} 米，引来 ${r.camps} 窝）`);
      }
    }
    lost.sort((a, b) => a - b);
    const p = (x: number) => Math.round(x * 100) + '%';
    console.log(
      `${tier(t).name} ${label}，站在两窝中间只用普攻：${fights} 场，引来两窝以上 ${p(two / fights)}，最多 ${worstCamps} 窝；` +
        `掉血 中位 ${p(lost[lost.length >> 1]!)} / 九成位 ${p(lost[Math.floor(lost.length * 0.9)]!)} / 最多 ${p(lost[lost.length - 1]!)}；` +
        `阵亡 ${died.length} 场${died.length > 0 ? '：' + died.join('；') : ''}`,
    );
    expect(fights).toBeGreaterThanOrEqual(15);
    expect(died.length / fights, died.join('；')).toBeLessThanOrEqual(maxDeathFraction);
    // 窝间距不小于 16 米、警戒距离 11 米：站在两窝中间一般只惊动这两窝（这几个种子里没出现过第三窝；
    // 三窝正好围成一圈时理论上会有，所以这里留到 3）。
    expect(worstCamps).toBeLessThanOrEqual(3);
    // 中位数和只打一窝差不多（一成到三成）；最坏的情况（正好夹在两窝中间、邻窝还是更里面一环的）会掉大半管血，但不会死。
    expect(lost[lost.length >> 1]!).toBeLessThan(0.4);
  });
});

/** 一个人单挑首领（站桩普攻 + 钢刃回旋好了就放）。 */
function bossFight(gear: EquippedRarity, realm: number) {
  const state = soloState();
  const boss = state.monsters[state.monsters.length - 1]!;
  for (const m of state.monsters) if (m !== boss) m.alive = false;
  const f = state.fighters[0]!;
  equipFullSet(f, gear, realm);
  f.x = boss.x + 3;
  f.z = boss.z;
  const input: FighterInput = inp({ whirlwind: true });
  let ticks = 0;
  while (f.alive && boss.alive && ticks < 300 * TICKS_PER_SECOND) {
    stepMatch(state, [input]);
    ticks++;
  }
  return { state, won: !boss.alive && f.alive, seconds: ticks / TICKS_PER_SECOND, hpLeft: f.alive ? f.hp / f.stats.maxHp : 0, bossHpLeft: boss.hp / boss.maxHp };
}

describe('首领战', () => {
  it('一身辉金 / 龙血 + 骑士：12～25 秒打完，自己掉不少血但死不了', () => {
    for (const [gear, realm] of [[4, 3], [4, 4], [4, 5], [5, 4], [5, 5]] as const) {
      const r = bossFight(gear, realm);
      console.log(`首领战 全${RARITY_NAMES[gear]}（${REALMS[realm]!.name}）：${r.seconds.toFixed(1)} 秒，剩余血量 ${Math.round(r.hpLeft * 100)}%`);
      expect(r.won).toBe(true);
      expect(r.seconds).toBeGreaterThanOrEqual(12);
      expect(r.seconds).toBeLessThanOrEqual(25);
      // 剩余血量跟这一局的随机数有关：40 个种子实测全辉金剩 66%～77%、全龙血剩 83%～86%（怪物数量改动前后一样）。
      expect(r.hpLeft).toBeLessThan(0.88);
    }
  });

  it('首领死了掉 5 件，都是辉金以上', () => {
    const r = bossFight(5, 5);
    const drops = r.state.events.filter((e) => e.type === 'loot-drop');
    expect(drops.length).toBe(5);
    for (const d of drops) if (d.type === 'loot-drop') expect(d.item.rarity).toBeGreaterThanOrEqual(4);
  });

  it('装备不够（裸装 / 粗铁 / 翠铜 / 霜银，没有阶位）单挑首领必死', () => {
    for (const g of [-1, 0, 1, 2] as const) {
      const r = bossFight(g, 0);
      console.log(`首领战 ${g === -1 ? '裸装' : '全' + RARITY_NAMES[g]}：${r.seconds.toFixed(1)} 秒阵亡，首领还剩 ${Math.round(r.bossHpLeft * 100)}% 血`);
      expect(r.won).toBe(false);
    }
  });
});

/** 两个装备完全一样的人面对面站桩互砍（钢刃回旋好了就放），返回分出胜负用了几秒。 */
function duelSeconds(rarity: EquippedRarity, realm: number, seed: number): { seconds: number; firstHitFraction: number } {
  const state = createMatch({ seed, humanCount: 8 });
  for (const m of state.monsters) m.alive = false;
  const a = state.fighters[0]!;
  const b = state.fighters[1]!;
  for (let i = 2; i < 8; i++) {
    state.fighters[i]!.x = -200 + i * 20;
    state.fighters[i]!.z = 200;
  }
  equipFullSet(a, rarity, realm);
  equipFullSet(b, rarity, realm);
  a.x = 20;
  a.z = 0;
  b.x = 22;
  b.z = 0;
  const input: FighterInput = inp({ whirlwind: true });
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

/**
 * 同装备单挑的用时带（秒）。第 1、2 轮实测裸装约 14 秒、全紫约 24 秒；
 * 第 3 轮换成 8 档 + 阶位以后按“这一档装备通常配的阶位”重新量：裸装约 14 秒 ～ 星陨 + 领主约 25 秒。
 * 烬冠整套 + 领主高阶（一局里几乎不会出现）约 30 秒，单独放宽。
 */
const PVP_TTK_MIN_SECONDS = 10;
const PVP_TTK_MAX_SECONDS = 27;

describe('玩家打玩家仍然是拼数值，不会秒杀', () => {
  it('同装备单挑：分出胜负的时间在带内，单次伤害不超过最大生命的 30%', () => {
    const lines: string[] = [];
    // [品质, 这一档装备通常配的阶位]
    const cases: [EquippedRarity, number][] = [[-1, 0], [0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 8]];
    for (const [r, realm] of cases) {
      const times: number[] = [];
      let worstBurst = 0;
      for (const seed of [1, 2, 3, 4, 5]) {
        const d = duelSeconds(r, realm, seed);
        times.push(d.seconds);
        if (d.firstHitFraction > worstBurst) worstBurst = d.firstHitFraction;
      }
      const avg = times.reduce((x, y) => x + y, 0) / times.length;
      lines.push(`${r === -1 ? '裸装' : '全' + RARITY_NAMES[r]}（${REALMS[realm]!.name}）：平均 ${avg.toFixed(1)} 秒（${Math.min(...times).toFixed(1)}～${Math.max(...times).toFixed(1)}），最重一下占最大生命 ${Math.round(worstBurst * 100)}%`);
      expect(Math.min(...times)).toBeGreaterThanOrEqual(PVP_TTK_MIN_SECONDS);
      expect(Math.max(...times)).toBeLessThanOrEqual(r === 7 ? 32 : PVP_TTK_MAX_SECONDS);
      expect(worstBurst).toBeLessThan(0.3);
    }
    console.log('\n同装备单挑用时（标准件、无词条）：\n' + lines.join('\n') + '\n');
  });
});

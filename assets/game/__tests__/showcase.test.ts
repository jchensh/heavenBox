/**
 * “展台”调试模式（?showcase=N）：默认关；开了以后把展品摆到主角身边并钉住。
 * 它只在画面层改当前这一局的状态，这里守住：参数解析、摆出来的东西齐全、钉得住、关着的时候什么都不发生。
 */
import { describe, expect, it } from 'vitest';
import { isHudCommand } from '../../shared/royale-protocol.ts';
import { isShowcaseMessage, parseShowcaseStage, SHOWCASE_STAGES } from '../../shared/showcase-message.ts';
import { BOSS_TIER, MAP_RADIUS, MONSTER_TIERS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch, NO_INPUT, stepMatch } from '../../sim/match.ts';
import { BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS, MONSTER_SPOT, Showcase, showcaseBossGeneration } from '../showcase.ts';

describe('展台：网址参数和消息', () => {
  it('只认 1～N 的整数，其它都是关', () => {
    expect(parseShowcaseStage('')).toBe(0);
    expect(parseShowcaseStage('?auto=1&speed=4')).toBe(0);
    expect(parseShowcaseStage('?showcase=1')).toBe(1);
    expect(parseShowcaseStage(`?showcase=${SHOWCASE_STAGES}`)).toBe(SHOWCASE_STAGES);
    for (const bad of ['0', '-1', '1.5', 'abc', '', String(SHOWCASE_STAGES + 1)]) expect(parseShowcaseStage(`?showcase=${bad}`)).toBe(0);
  });

  it('展台消息不是玩法命令（玩法协议不认它）', () => {
    const message = { type: 'br-debug', kind: 'showcase', stage: 2 };
    expect(isShowcaseMessage(message)).toBe(true);
    expect(isHudCommand(message)).toBe(false);
    expect(isShowcaseMessage({ type: 'br-command', kind: 'restart' })).toBe(false);
    expect(isShowcaseMessage(null)).toBe(false);
    // 引擎这边自己也把关：不是 1～N 的整数一律不认（这条消息会直接改当前这一局的状态）。
    for (const stage of [0, -1, 1.5, SHOWCASE_STAGES + 1, 99, Number.NaN, '2']) expect(isShowcaseMessage({ type: 'br-debug', kind: 'showcase', stage })).toBe(false);
    expect(isShowcaseMessage({ type: 'br-debug', kind: 'showcase', stage: SHOWCASE_STAGES })).toBe(true);
  });
});

describe('展台：摆放', () => {
  it('没开的时候不动任何东西', () => {
    const state = createMatch({ seed: 5 });
    const before = JSON.stringify(state);
    const showcase = new Showcase();
    expect(showcase.active).toBe(false);
    showcase.pin();
    expect(showcase.fxEvents(state)).toEqual([]);
    expect(JSON.stringify(state)).toBe(before);
  });

  it('摆出 8 档品质的散件、一个遗物、六种怪（五档普通怪 + 首领）各至少一只；展品被钉在原地、不掉血', () => {
    const state = createMatch({ seed: 5 });
    const showcase = new Showcase();
    showcase.arrange(state, 1);
    expect(showcase.active).toBe(true);
    const hero = state.fighters[0]!;
    const near = (x: number, z: number) => Math.hypot(x - hero.x, z - hero.z) < 14;
    const loot = state.loot.filter((l) => l.alive && near(l.x, l.z));
    expect(new Set(loot.map((l) => l.item.rarity)).size).toBe(8);
    expect(state.bags.filter((b) => b.alive && near(b.x, b.z)).length).toBe(1);
    expect(MONSTER_SPOT).toHaveLength(MONSTER_TIERS.length);
    for (let tier = 1; tier <= BOSS_TIER; tier += 1) {
      expect(state.monsters.filter((m) => m.tier === tier && m.alive && near(m.x, m.z)).length).toBe(MONSTER_SPOT[tier - 1]!.length);
    }
    // 三个直立的大个子（兽人 / 烬鳞龙裔 / 烬冠禁卫）挨着站，彼此隔开两米以上，方便比轮廓。
    const bigs = [3, 4, 5].map((tier) => state.monsters.find((m) => m.tier === tier && near(m.x, m.z))!);
    for (let i = 1; i < bigs.length; i += 1) {
      const gap = Math.hypot(bigs[i]!.x - bigs[i - 1]!.x, bigs[i]!.z - bigs[i - 1]!.z);
      expect(gap).toBeGreaterThan(2);
      expect(gap).toBeLessThan(3.5);
    }
    // 主角和三个 AI 穿着不同品质的装备，都不再由 AI 控制。
    expect(state.fighters.slice(0, 5).map((f) => f.gear[0]?.rarity ?? -1)).toEqual([6, 7, 4, 1, -1]);
    expect(state.fighters.slice(0, 5).every((f) => !f.isBot)).toBe(true);
    const spots = state.fighters.slice(0, 5).map((f) => [f.x, f.z]);
    for (let i = 0; i < 180; i += 1) {
      stepMatch(state, [NO_INPUT]);
      showcase.pin();
    }
    expect(state.fighters.slice(0, 5).map((f) => [f.x, f.z])).toEqual(spots);
    for (const f of state.fighters.slice(0, 5)) expect(f.hp).toBe(f.stats.maxHp);
    // 新开一局：展台作废。
    showcase.reset();
    expect(showcase.active).toBe(false);
  });

  it('王座那一档：首领每隔几秒换一代的样子（只改 generation，血和攻击不动）；别的档不动它', () => {
    expect(showcaseBossGeneration(0)).toBe(1);
    const seen = new Set<number>();
    for (let s = 0; s < BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS; s += 1) seen.add(showcaseBossGeneration(s * TICKS_PER_SECOND));
    expect([...seen].sort()).toEqual(Array.from({ length: BOSS_LOOK_GENERATIONS }, (_, i) => i + 1));
    expect(showcaseBossGeneration(BOSS_LOOK_SECONDS * BOSS_LOOK_GENERATIONS * TICKS_PER_SECOND)).toBe(1);
    const state = createMatch({ seed: 5 });
    const boss = state.monsters.at(-1)!;
    const { maxHp, atk } = boss;
    const showcase = new Showcase();
    showcase.arrange(state, 4);
    showcase.pin(BOSS_LOOK_SECONDS * TICKS_PER_SECOND * 2);
    expect(boss.generation).toBe(3);
    expect(boss.maxHp).toBe(maxHp);
    expect(boss.atk).toBe(atk);
    expect(boss.hp).toBe(maxHp);
    // 古林那一档：首领一直是第 1 代。
    const other = createMatch({ seed: 5 });
    const plain = new Showcase();
    plain.arrange(other, 1);
    plain.pin(BOSS_LOOK_SECONDS * TICKS_PER_SECOND * 2);
    expect(other.monsters.at(-1)!.generation).toBe(1);
  });

  it('特效台把每种特效用得到的事件一起放出来；其余几档每隔一会儿放一种', () => {
    const state = createMatch({ seed: 9 });
    const showcase = new Showcase();
    showcase.arrange(state, 5);
    expect(state.loot.length).toBe(0);
    state.tick = 90;
    const kinds = new Set(showcase.fxEvents(state).map((e) => e.type));
    for (const kind of ['attack', 'monster-death', 'whirlwind', 'realm-up', 'loot-replace', 'dash', 'fighter-death']) expect(kinds.has(kind as never)).toBe(true);
    state.tick = 91;
    expect(showcase.fxEvents(state)).toEqual([]);
  });

  it('凋零风暴边 / 废墟旁 / 树林里：只站角色；圈临时收到草甸上，主角站在废墟或树的南边', () => {
    const edge = createMatch({ seed: 11 });
    const showcase = new Showcase();
    showcase.arrange(edge, 6);
    expect(edge.loot.length).toBe(0);
    expect(edge.circle.radius).toBeLessThan(MAP_RADIUS * 0.9);
    expect(edge.circle.radius).toBeGreaterThan(edge.circle.toRadius);
    const hero = edge.fighters[0]!;
    expect(Math.hypot(hero.x - edge.circle.cx, hero.z - edge.circle.cz)).toBeCloseTo(edge.circle.radius - 4, 3);
    for (const [stage, kind] of [[8, 'ruin'], [9, 'tree']] as const) {
      const state = createMatch({ seed: 11 });
      showcase.reset();
      showcase.arrange(state, stage);
      const self = state.fighters[0]!;
      // 北边十来米内有一个这种障碍。
      expect(state.map.obstacles.some((o) => o.kind === kind && Math.abs(o.x - self.x) < 0.01 && o.z > self.z && o.z - self.z < o.r + 6)).toBe(true);
    }
  });
});

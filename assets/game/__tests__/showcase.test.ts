/**
 * “展台”调试模式（?showcase=N）：默认关；开了以后把展品摆到主角身边并钉住。
 * 它只在画面层改当前这一局的状态，这里守住：参数解析、摆出来的东西齐全、钉得住、关着的时候什么都不发生。
 */
import { describe, expect, it } from 'vitest';
import { isHudCommand } from '../../shared/royale-protocol.ts';
import { isShowcaseMessage, parseShowcaseStage, SHOWCASE_STAGES } from '../../shared/showcase-message.ts';
import { BOSS_TIER, MAP_RADIUS, MONSTER_TIERS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch, NO_INPUT, stepMatch } from '../../sim/match.ts';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { pickObstacleRule } from '../env-plan-obstacles.ts';
import { DEFAULT_DISTANCE } from '../royale-camera.ts';
import {
  BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS, COVER_LOOK_SECONDS, COVER_LOOKS, COVER_STAGE, COVER_STAND_OFF, coverSpots, GROVE_RADIUS, GROVE_STAND_OFF, groveStandZ,
  MONSTER_SPOT, pickGroveTree, Showcase, showcaseBossGeneration, showcaseCoverLook, showcaseDistance,
} from '../showcase.ts';
import { groundRing } from '../terrain-mesh.ts';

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

  it('废墟旁（showcase=8）的精确站位：离主角出生点最近的那处废墟的正南 r + 5.5 米（一样近时取障碍表里靠前的）；这张地图没有废墟就留在原地', () => {
    // 2026-12-22 把“树林里”从同一段代码里拆出去以后，这一档的站位单独钉住：它不该跟着变。
    for (const seed of [7, 11, 20261211]) {
      const state = createMatch({ seed });
      const start = [state.fighters[0]!.x, state.fighters[0]!.z] as const;
      const ruins = state.map.obstacles.filter((o) => o.kind === 'ruin');
      expect(ruins.length).toBeGreaterThan(0);
      const nearest = Math.min(...ruins.map((o) => Math.hypot(o.x - start[0], o.z - start[1])));
      const ruin = ruins.find((o) => Math.hypot(o.x - start[0], o.z - start[1]) === nearest)!;
      const showcase = new Showcase();
      showcase.arrange(state, 8);
      const hero = state.fighters[0]!;
      expect([seed, hero.x, hero.z]).toEqual([seed, ruin.x, ruin.z - (ruin.r + 5.5)]);
      // 只站角色，不摆怪和散件；其余四个角色照常在主角两侧排开。
      expect([state.loot.length, state.bags.length]).toEqual([0, 0]);
      expect(state.fighters.slice(1, 5).map((f) => [Number((hero.x - f.x).toFixed(1)), Number((f.z - hero.z).toFixed(1))])).toEqual([[-4.6, -1.4], [-2.3, -1.6], [2.3, -1.6], [4.6, -1.4]]);
    }
    const bare = createMatch({ seed: 11 });
    const before = [bare.fighters[0]!.x, bare.fighters[0]!.z];
    bare.map.obstacles.splice(0, bare.map.obstacles.length, ...bare.map.obstacles.filter((o) => o.kind !== 'ruin'));
    const showcase = new Showcase();
    showcase.arrange(bare, 8);
    expect([bare.fighters[0]!.x, bare.fighters[0]!.z]).toEqual(before);
  });
});

describe('展台：树林里（showcase=9）落在古林环带里最密的树丛', () => {
  /** 一棵树周围 GROVE_RADIUS 米以内有几棵古林（外环）的树（含它自己）。 */
  const groveScore = (o: Obstacle, grove: readonly Obstacle[]): number => grove.filter((t) => Math.hypot(t.x - o.x, t.z - o.z) < GROVE_RADIUS).length;
  /** 改之前的挑法：不分环带，全图“周围 12 米里树最多”的那一棵。 */
  const densestAnywhere = (obstacles: readonly Obstacle[]): Obstacle => {
    const trees = obstacles.filter((o) => o.kind === 'tree');
    let best = trees[0]!, bestScore = -1;
    for (const o of trees) {
      const score = trees.filter((t) => Math.hypot(t.x - o.x, t.z - o.z) < GROVE_RADIUS).length;
      if (score > bestScore) [best, bestScore] = [o, score];
    }
    return best;
  };

  it('十张地图：挑中的树在古林（外环）里、主角的站位也在古林里；它是古林里周围树最多的那一棵；它会换成橡树（规则表给古林的树配的是 oak_*）', () => {
    expect([GROVE_RADIUS, GROVE_STAND_OFF]).toEqual([12, 3]);
    let movedIntoGrove = 0;
    for (const seed of [1, 2, 3, 5, 7, 9, 11, 20261211, 20261214, 20261221]) {
      const obstacles = generateMap(seed).obstacles;
      const grove = obstacles.filter((o) => o.kind === 'tree' && groundRing(o.x, o.z) === 0);
      expect(grove.length).toBeGreaterThan(50);
      const pick = pickGroveTree(obstacles)!;
      expect([seed, pick.kind, groundRing(pick.x, pick.z), groundRing(pick.x, groveStandZ(pick))]).toEqual([seed, 'tree', 0, 0]);
      expect(groveStandZ(pick)).toBeCloseTo(pick.z - pick.r - 3, 9);
      // 最密：站位也在古林里的那些树当中，没有哪一棵周围的古林树比它多；一样多时取障碍表里靠前的。
      const candidates = grove.filter((o) => groundRing(o.x, groveStandZ(o)) === 0);
      const best = Math.max(...candidates.map((o) => groveScore(o, grove)));
      expect([seed, groveScore(pick, grove)]).toEqual([seed, best]);
      expect(candidates.find((o) => groveScore(o, grove) === best)).toBe(pick);
      // 是一片树丛，不是孤零零一棵。
      expect(best).toBeGreaterThanOrEqual(5);
      // 古林的树由古林套件的橡树顶替（套件到货时这一档拍到的就是橡树）。
      expect(pickObstacleRule(pick, groundRing(pick.x, pick.z))).toMatchObject({ slot: 'env.forest_kit', node: expect.stringMatching(/^oak_[abc]$/) });
      if (groundRing(densestAnywhere(obstacles).x, densestAnywhere(obstacles).z) !== 0) movedIntoGrove += 1;
    }
    // 改之前（全图最密）在这十张地图里有 4 张落在别的环带（原野 / 废堡），看不到古林的树——这就是为什么要限定在古林里。
    expect(movedIntoGrove).toBe(4);
  });

  it('摆出来：主角站在那棵树的正南 r + 3 米，别的角色照常排开；只站角色，不摆怪和散件', () => {
    for (const seed of [7, 11, 20261211]) {
      const state = createMatch({ seed });
      const pick = pickGroveTree(state.map.obstacles)!;
      const showcase = new Showcase();
      showcase.arrange(state, 9);
      const hero = state.fighters[0]!;
      expect([hero.x, hero.z]).toEqual([pick.x, groveStandZ(pick)]);
      expect(groundRing(hero.x, hero.z)).toBe(0);
      expect(state.loot.length).toBe(0);
      expect(state.bags.length).toBe(0);
      // 其余四个角色在主角两侧偏南（屏幕下方），间隔两米多。
      expect(state.fighters.slice(1, 5).map((f) => [Number((hero.x - f.x).toFixed(1)), Number((f.z - hero.z).toFixed(1))])).toEqual([[-4.6, -1.4], [-2.3, -1.6], [2.3, -1.6], [4.6, -1.4]]);
    }
  });

  it('主角的站位也要在古林里：最密的那棵树长在古林的内沿（它南边 r + 3 米已经是原野的地面）时不挑它，改挑站位在古林里的', () => {
    // 上面那十张真地图上这条筛选碰巧不起作用（2026-12-22 审查时扫了 400 个种子也一样：去掉它挑中的树不变），所以单造一张会起作用的地图把它钉住。
    // 沿正北方向找古林的内沿：第一个“自己在古林、往南 3.6 米就出了古林”的位置。
    let edgeZ = 0;
    for (let z = MAP_RADIUS * 0.2; z < MAP_RADIUS * 0.95; z += 0.1) {
      if (groundRing(0, z) === 0 && groundRing(0, z - 3.6) !== 0) {
        edgeZ = z;
        break;
      }
    }
    expect(edgeZ).toBeGreaterThan(0);
    // 内沿上一棵（排在障碍表最前面），它北边挨着三棵：四棵互相都在 12 米以内，周围的树一样多。
    const edge: Obstacle = { kind: 'tree', x: 0, z: edgeZ, r: 0.6, variant: 0 };
    const cluster: Obstacle[] = [
      edge,
      { kind: 'tree', x: 0, z: edgeZ + 5, r: 0.6, variant: 0 },
      { kind: 'tree', x: 3, z: edgeZ + 7, r: 0.6, variant: 0 },
      { kind: 'tree', x: -3, z: edgeZ + 8, r: 0.6, variant: 0 },
    ];
    // 前提：四棵都在古林里；内沿那棵的站位不在古林里，另外三棵的站位在。
    expect(cluster.map((o) => groundRing(o.x, o.z))).toEqual([0, 0, 0, 0]);
    expect(groveStandZ(edge)).toBeCloseTo(edgeZ - 3.6, 9);
    expect(groundRing(edge.x, groveStandZ(edge))).not.toBe(0);
    expect(cluster.slice(1).map((o) => groundRing(o.x, groveStandZ(o)))).toEqual([0, 0, 0]);
    expect(cluster.map((o) => groveScore(o, cluster))).toEqual([4, 4, 4, 4]);
    // 不看站位的话，一样密时取靠前的，挑中的就是内沿那棵；看站位：挑它后面那棵。
    const pick = pickGroveTree(cluster)!;
    expect(pick).not.toBe(edge);
    expect(pick).toBe(cluster[1]);
    expect(groundRing(pick.x, groveStandZ(pick))).toBe(0);
    // 哪怕内沿那棵明显更密（它南边原野里的树不算数、北边再多两棵只有它够得着也一样）：站位不在古林里就不挑。
    const denser: Obstacle[] = [...cluster, { kind: 'tree', x: 11.5, z: edgeZ + 1, r: 0.6, variant: 0 }, { kind: 'tree', x: -11.5, z: edgeZ + 1, r: 0.6, variant: 0 }];
    expect(denser.slice(4).map((o) => groundRing(o.x, o.z))).toEqual([0, 0]);
    const grove = denser.filter((o) => groundRing(o.x, groveStandZ(o)) === 0);
    expect(groveScore(edge, denser)).toBeGreaterThan(Math.max(...grove.map((o) => groveScore(o, denser))));
    const second = pickGroveTree(denser)!;
    expect(second).not.toBe(edge);
    expect(groundRing(second.x, groveStandZ(second))).toBe(0);
    // 摆出来：主角真的站在古林的地面上。
    const state = createMatch({ seed: 11 });
    state.map.obstacles.splice(0, state.map.obstacles.length, ...cluster);
    const showcase = new Showcase();
    showcase.arrange(state, 9);
    expect([state.fighters[0]!.x, state.fighters[0]!.z]).toEqual([cluster[1]!.x, groveStandZ(cluster[1]!)]);
    expect(groundRing(state.fighters[0]!.x, state.fighters[0]!.z)).toBe(0);
  });

  it('古林里一棵树都没有（正常地图不会）：退回全图最密的那一棵；全图没有树：不挑（留在原地）', () => {
    // 造一张只有内圈有树的地图：三棵挨着的 + 远处一棵。
    const inner: Obstacle[] = [
      { kind: 'tree', x: 40, z: 40, r: 0.6, variant: 0 },
      { kind: 'tree', x: 80, z: -20, r: 0.6, variant: 0 },
      { kind: 'tree', x: 82, z: -22, r: 0.7, variant: 0 },
      { kind: 'tree', x: 84, z: -19, r: 0.8, variant: 0 },
      { kind: 'rock', x: 81, z: -21, r: 1.5, variant: 0 },
    ];
    expect(inner.every((o) => groundRing(o.x, o.z) !== 0)).toBe(true);
    expect(pickGroveTree(inner)).toBe(inner[1]);
    expect(pickGroveTree(inner.filter((o) => o.kind !== 'tree'))).toBeNull();
    expect(pickGroveTree([])).toBeNull();
    const state = createMatch({ seed: 11 });
    const before = [state.fighters[0]!.x, state.fighters[0]!.z];
    state.map.obstacles.length = 0;
    const showcase = new Showcase();
    showcase.arrange(state, 9);
    expect([state.fighters[0]!.x, state.fighters[0]!.z]).toEqual(before);
  });
});

describe('展台：树后面（showcase=10）和各档的镜头距离', () => {
  it('前九档的镜头固定 26 米（它们是按 26 米摆的；滚轮上限放到 48 米以后不能跟着变远），树后面那一档用平时玩的默认距离', () => {
    for (let stage = 1; stage < COVER_STAGE; stage += 1) expect(showcaseDistance(stage), `第 ${stage} 档`).toBe(26);
    expect(showcaseDistance(COVER_STAGE)).toBe(DEFAULT_DISTANCE);
    expect(COVER_STAGE).toBe(SHOWCASE_STAGES);
  });

  it('每隔几秒换一种画法：自带材质 → 不开洞 → 开洞 → 再从头；别的档位和没开展台时一直是“开洞”（平时的样子）', () => {
    const at = (seconds: number) => showcaseCoverLook(seconds * TICKS_PER_SECOND);
    expect(COVER_LOOKS.map((_, i) => at(i * COVER_LOOK_SECONDS + 0.5))).toEqual(['imported', 'off', 'on']);
    expect(at(COVER_LOOKS.length * COVER_LOOK_SECONDS)).toBe('imported');
    const showcase = new Showcase();
    const state = createMatch({ seed: 11 });
    expect(showcase.coverLook(0)).toBe('on');
    showcase.arrange(state, 9);
    expect([0, 300, 600].map((tick) => showcase.coverLook(tick))).toEqual(['on', 'on', 'on']);
    showcase.arrange(state, COVER_STAGE);
    expect(showcase.coverLook(0)).toBe('imported');
    showcase.reset();
    expect(showcase.coverLook(0)).toBe('on');
  });

  it('站位：主角在古林最密的那棵树正北、贴着碰撞圆 1.2 米；另一个角色和几只怪各站在附近另一棵树的正北；都钉住；散件一个没有、特效也不放', () => {
    for (const seed of [20261214, 20261221, 20261211, 7]) {
      const state = createMatch({ seed });
      const showcase = new Showcase();
      showcase.arrange(state, COVER_STAGE);
      const tree = pickGroveTree(state.map.obstacles)!, hero = state.fighters[0]!;
      expect([hero.x, hero.z]).toEqual([tree.x, tree.z + tree.r + COVER_STAND_OFF]);
      const spots = coverSpots(state.map.obstacles);
      expect(spots.length).toBeGreaterThanOrEqual(4);
      expect(new Set(spots.map((spot) => spot.tree)).size).toBe(spots.length);
      for (const { x, z, tree: own } of spots) {
        expect(groundRing(own.x, own.z)).toBe(0);
        expect([x, z]).toEqual([own.x, own.z + own.r + COVER_STAND_OFF]);
        // 站得下人：不在任何障碍的碰撞圆里。
        for (const o of state.map.obstacles) expect(Math.hypot(o.x - x, o.z - z)).toBeGreaterThan(o.r + 0.5);
      }
      const second = state.fighters[1]!;
      expect([second.x, second.z]).toEqual([spots[1]!.x, spots[1]!.z]);
      // 五档普通怪各一只（站位多出来就空着）。
      const bodies = spots.slice(2, 2 + BOSS_TIER - 1).map((spot, i) => state.monsters.find((m) => m.tier === i + 1 && Math.hypot(m.x - spot.x, m.z - spot.z) < 0.01));
      expect(bodies.every((m) => m !== undefined)).toBe(true);
      for (let i = 0; i < 120; i += 1) {
        stepMatch(state, [NO_INPUT]);
        showcase.pin(state.tick);
        expect(showcase.fxEvents(state)).toEqual([]);
      }
      expect([hero.x, hero.z]).toEqual([tree.x, tree.z + tree.r + COVER_STAND_OFF]);
      bodies.forEach((m, i) => expect([m!.x, m!.z]).toEqual([spots[i + 2]!.x, spots[i + 2]!.z]));
      expect(hero.hp).toBe(hero.stats.maxHp);
    }
  });
});

/**
 * “展台”调试模式（?showcase=N）：默认关；开了以后把展品摆到主角身边并钉住。
 * 它只在画面层改当前这一局的状态，这里守住：参数解析、摆出来的东西齐全、钉得住、关着的时候什么都不发生。
 */
import { describe, expect, it, vi } from 'vitest';
import { isHudCommand } from '../../shared/royale-protocol.ts';
import { isShowcaseMessage, parseShowcaseSpot, parseShowcaseStage, SHOWCASE_SPOTS, SHOWCASE_STAGES } from '../../shared/showcase-message.ts';
import { BOSS_TIER, FIGHTER_RADIUS, MAP_RADIUS, MONSTER_ATTACK_RANGE, MONSTER_TIERS, NORMAL_MONSTER_TIER_COUNT, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch, NO_INPUT, stepMatch } from '../../sim/match.ts';
import { generateMap } from '../../sim/map.ts';
import type { Obstacle } from '../../sim/types.ts';
import { worldRing } from '../../sim/world-zones.ts';
import { pickObstacleRule } from '../env-plan-obstacles.ts';
import { pickRuinRecipe } from '../env-plan-ruins.ts';
import { landmarkSpots } from '../landmark-layout.ts';
import { CAMERA_FOV, cameraOffset, DEFAULT_DISTANCE, MAX_DISTANCE } from '../royale-camera.ts';
import { createProjector } from '../screen-projection.ts';
import {
  BOSS_LOOK_GENERATIONS, BOSS_LOOK_SECONDS, COVER_LOOK_SECONDS, COVER_LOOKS, COVER_STAGE, COVER_STAND_OFF, coverSpots, GROVE_RADIUS, GROVE_STAND_OFF, groveStandZ,
  CLASS_STAGE, DRAGON_STAGE, MONSTER_SPOT, MOTION_STAGE, pickGroveTree, PLAINS_VIEW_STAGE, RUIN_VIEW_STAGE, Showcase, showcaseBossGeneration, showcaseCoverLook, showcaseDistance, THRONE_VIEW_STAGE,
} from '../showcase.ts';
import { CLASS_SPOTS } from '../showcase-class.ts';
import { MOTION_LANES, MOTION_SECONDS, motionBeat, motionStageName } from '../showcase-motion.ts';
import {
  archCoverSpots, COVER_ARCH_SPOT, COVER_RINGS, pickPlainsView, pickRuinView, plainsInView, RUIN_VIEW_GAP, RUIN_VIEW_RECIPES, RUIN_VIEW_SOUTH, ruinViewStation, THRONE_VIEW_STATIONS,
} from '../showcase-spots.ts';
import { groundRing } from '../terrain-mesh.ts';

describe('展台：网址参数和消息', () => {
  it('只认 1～N 的整数，其它都是关', () => {
    expect(parseShowcaseStage('')).toBe(0);
    expect(parseShowcaseStage('?auto=1&speed=4')).toBe(0);
    expect(parseShowcaseStage('?showcase=1')).toBe(1);
    expect(parseShowcaseStage(`?showcase=${SHOWCASE_STAGES}`)).toBe(SHOWCASE_STAGES);
    for (const bad of ['0', '-1', '1.5', 'abc', '', String(SHOWCASE_STAGES + 1)]) expect(parseShowcaseStage(`?showcase=${bad}`)).toBe(0);
  });

  it('同一档里的第几个站位（&spot=K）：只认 0～N - 1 的整数，不写或写错都是 0', () => {
    expect(parseShowcaseSpot('?showcase=12')).toBe(0);
    for (let spot = 0; spot < SHOWCASE_SPOTS; spot += 1) expect(parseShowcaseSpot(`?showcase=10&spot=${spot}`)).toBe(spot);
    for (const bad of ['-1', '0.5', 'abc', '', String(SHOWCASE_SPOTS)]) expect(parseShowcaseSpot(`?showcase=10&spot=${bad}`)).toBe(0);
    // 引擎这边照样自己把关；不带 spot 的老消息也认。
    const message = { type: 'br-debug', kind: 'showcase', stage: 12 };
    expect(isShowcaseMessage({ ...message, spot: SHOWCASE_SPOTS - 1 })).toBe(true);
    for (const spot of [-1, 0.5, SHOWCASE_SPOTS, Number.NaN, '1', null]) expect(isShowcaseMessage({ ...message, spot })).toBe(false);
    // 站位最多的一档（职业：四个职业 + 背饰 + 敌人的预警 + 八人同时开大 + 四个职业 × 另外三种地面）正好用满；树后面那一档是三种树 + 断拱。
    expect(CLASS_SPOTS).toBe(SHOWCASE_SPOTS);
    expect(COVER_ARCH_SPOT).toBe(3);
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
      const pick = pickGroveTree(state.map.obstacles, 0, worldRing)!;
      const showcase = new Showcase();
      showcase.arrange(state, 9);
      const hero = state.fighters[0]!;
      expect([hero.x, hero.z]).toEqual([pick.x, groveStandZ(pick)]);
      expect(worldRing(hero.x, hero.z)).toBe(0);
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
    // 这一簇树是按旧地图的正圆环带摆的，就当它是旧地图（2026-12-23 起真的对局用世界地形，环带的边是弯的）。
    delete state.map.terrain;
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
  it('前九档的镜头固定 26 米（它们是按 26 米摆的；滚轮上限放到 48 米以后不能跟着变远），树后面那一档用平时玩的默认距离，看环境套件的三档各定各的、都不超过玩家能拉到的最远', () => {
    for (let stage = 1; stage < COVER_STAGE; stage += 1) expect(showcaseDistance(stage), `第 ${stage} 档`).toBe(26);
    expect(showcaseDistance(COVER_STAGE)).toBe(DEFAULT_DISTANCE);
    expect([RUIN_VIEW_STAGE, THRONE_VIEW_STAGE, PLAINS_VIEW_STAGE].map(showcaseDistance)).toEqual([32, 48, 36]);
    for (let stage = 1; stage <= SHOWCASE_STAGES; stage += 1) expect(showcaseDistance(stage)).toBeLessThanOrEqual(MAX_DISTANCE);
    // 档号从 1 连着排到最后一档，没有空档。
    expect([COVER_STAGE, RUIN_VIEW_STAGE, THRONE_VIEW_STAGE, PLAINS_VIEW_STAGE, MOTION_STAGE, DRAGON_STAGE, CLASS_STAGE]).toEqual([10, 11, 12, 13, 14, 15, SHOWCASE_STAGES]);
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
      const tree = pickGroveTree(state.map.obstacles, 0, worldRing)!, hero = state.fighters[0]!;
      expect([hero.x, hero.z]).toEqual([tree.x, tree.z + tree.r + COVER_STAND_OFF]);
      const spots = coverSpots(state.map.obstacles, 0, worldRing);
      expect(spots.length).toBeGreaterThanOrEqual(4);
      expect(new Set(spots.map((spot) => spot.tree)).size).toBe(spots.length);
      for (const { x, z, tree: own } of spots) {
        expect(worldRing(own.x, own.z)).toBe(0);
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

  it('换一种东西挡（&spot=K）：0 橡树、1 桦树、2 霜松各在自己的环带里挑最密的那棵；3 是王座的断拱，附近的怪钉在窝里不过来', () => {
    expect(COVER_RINGS).toEqual([0, 1, 2]);
    const nodes = [/^oak_[abc]$/, /^birch_[ab]$/, /^frostpine_[ab]$/];
    for (const seed of [20261214, 20261221, 7]) {
      COVER_RINGS.forEach((ring, spot) => {
        const state = createMatch({ seed }), showcase = new Showcase();
        showcase.arrange(state, COVER_STAGE, spot);
        const spots = coverSpots(state.map.obstacles, ring, worldRing), hero = state.fighters[0]!;
        expect(spots.length).toBeGreaterThanOrEqual(4);
        expect([hero.x, hero.z]).toEqual([spots[0]!.x, spots[0]!.z]);
        for (const { tree } of spots) expect(pickObstacleRule(tree, worldRing(tree.x, tree.z))!.node).toMatch(nodes[spot]!);
      });
      const state = createMatch({ seed }), showcase = new Showcase();
      showcase.arrange(state, COVER_STAGE, COVER_ARCH_SPOT);
      const [first, second] = archCoverSpots(), arch = landmarkSpots('arch')[0]!;
      for (const at of [first!, second!]) expect(Math.hypot(at.x - arch.x, at.z - arch.z)).toBeLessThan(4);
      expect(state.fighters.slice(0, 2).map((f) => [f.x, f.z])).toEqual([[first!.x, first!.z], [second!.x, second!.z]]);
      expectMonstersStayHome(state, showcase);
    }
    // 没有的站位按第一个算。
    const state = createMatch({ seed: 7 }), showcase = new Showcase();
    showcase.arrange(state, COVER_STAGE);
    expect([state.fighters[0]!.x, state.fighters[0]!.z]).toEqual([coverSpots(state.map.obstacles, 0, worldRing)[0]!.x, coverSpots(state.map.obstacles, 0, worldRing)[0]!.z]);
  });
});

/** 走两秒：三个（或两个）展品和全图的怪都还在原地，主角不掉血。 */
function expectMonstersStayHome(state: ReturnType<typeof createMatch>, showcase: Showcase): void {
  const where = () => [...state.monsters.map((m) => [m.x, m.z]), ...state.fighters.slice(0, 2).map((f) => [f.x, f.z])];
  const before = where();
  for (const m of state.monsters) expect([m.x, m.z]).toEqual([m.homeX, m.homeZ]);
  for (let i = 0; i < 120; i += 1) {
    stepMatch(state, [NO_INPUT]);
    showcase.pin(state.tick);
    expect(showcase.fxEvents(state)).toEqual([]);
  }
  expect(where()).toEqual(before);
  expect(state.fighters[0]!.hp).toBe(state.fighters[0]!.stats.maxHp);
}

describe('展台：看环境套件的三档（showcase=11 废墟全景 / 12 王座地标 / 13 原野）', () => {
  const SEEDS = [20261214, 20261221, 20261211, 7] as const;
  /** 从这个站位、这个镜头距离看，一个点落在画面的哪（0～1，左上角是原点）。 */
  const viewFrom = (at: { x: number; z: number }, distance: number, aspect: number) => {
    const look: [number, number, number] = [at.x, 1, at.z], off = cameraOffset(distance);
    return createProjector({ eye: [look[0] + off[0], look[1] + off[1], look[2] + off[2]], look, fovY: CAMERA_FOV, aspect });
  };
  const arrange = (seed: number, stage: number, spot = 0) => {
    const state = createMatch({ seed }), showcase = new Showcase();
    showcase.arrange(state, stage, spot);
    return { state, showcase, hero: state.fighters[0]! };
  };

  it('三档都一样：三个角色站成一排面向镜头，散件和遗物一个没有、特效不放，全图的怪都钉在自己窝里（不过来挡画面）；主角的位置站得下人', () => {
    for (const seed of SEEDS) for (const [stage, spots] of [[RUIN_VIEW_STAGE, 2], [THRONE_VIEW_STAGE, 3], [PLAINS_VIEW_STAGE, 1]] as const) {
      for (let spot = 0; spot < spots; spot += 1) {
        const { state, showcase, hero } = arrange(seed, stage, spot);
        // 另外两个人排在主角的左边或右边（王座那档的正中站位排左边：右边是宝藏堆），间隔两米多。
        const side = stage === THRONE_VIEW_STAGE && spot !== 1 ? -1 : 1;
        expect(state.fighters.slice(0, 3).map((f) => [Number((hero.x - f.x).toFixed(1)), Number((f.z - hero.z).toFixed(1))])).toEqual([[0, 0], [2.3 * side, -0.6], [4.6 * side, -0.3]]);
        for (const o of state.map.obstacles) expect(Math.hypot(o.x - hero.x, o.z - hero.z), `种子 ${seed} 第 ${stage} 档`).toBeGreaterThan(o.r + 0.5);
        expect([state.loot.length, state.bags.length]).toEqual([0, 0]);
        expectMonstersStayHome(state, showcase);
      }
    }
  });

  it('位置写死的几处（王座的三个站位、断拱背后的两处）：正好有树或石头长在那儿的地图上挪到旁边最近的空地，没有就一步不挪', () => {
    // 这几张地图在改之前会把人摆进树里（拿 1～400 号地图扫出来的）。
    let moved = 0;
    for (const seed of [62, 68, 122, 175, 305, 394, 32, 74, 330, 380, 392]) {
      // 世界地形的王座四周什么都不长，这种事不会再发生；拿旧地图来考“真长了东西会不会挪开”。
      const { obstacles } = generateMap(seed);
      const onOldMap = (stage: number, spot: number) => {
        const state = createMatch({ seed }), showcase = new Showcase();
        state.map = generateMap(seed);
        showcase.arrange(state, stage, spot);
        return { state, hero: state.fighters[0]! };
      };
      const clear = (at: { x: number; z: number }) => obstacles.every((o) => Math.hypot(o.x - at.x, o.z - at.z) > o.r + 0.5);
      const pairs: (readonly [{ x: number; z: number }, { x: number; z: number }])[] = [];
      THRONE_VIEW_STATIONS.forEach((at, spot) => {
        const { hero } = onOldMap(THRONE_VIEW_STAGE, spot);
        pairs.push([at, { x: hero.x, z: hero.z }]);
      });
      const { state } = onOldMap(COVER_STAGE, COVER_ARCH_SPOT);
      archCoverSpots().forEach((at, i) => pairs.push([at, { x: state.fighters[i]!.x, z: state.fighters[i]!.z }]));
      for (const [wanted, got] of pairs) {
        const away = Math.hypot(got.x - wanted.x, got.z - wanted.z);
        expect(clear(got), `种子 ${seed}`).toBe(true);
        expect(away).toBeLessThanOrEqual(4);
        if (away > 0) moved += 1;
        else expect(got).toEqual(wanted);
      }
      // 断拱背后的两个人不会挪到一起。
      expect(Math.hypot(state.fighters[0]!.x - state.fighters[1]!.x, state.fighters[0]!.z - state.fighters[1]!.z)).toBeGreaterThan(1.5);
    }
    expect(moved).toBeGreaterThanOrEqual(11);
  });

  /** 点在画面上是不是被顶上正中的缩圈条、底下正中的状态栏盖着。HUD 是固定像素大小：窗口比 16:9 宽时，它占的比例按 16:9 的宽度缩小。 */
  const underHud = (sx: number, sy: number, aspect: number): boolean => {
    const off = Math.abs(sx - 0.5) * (aspect / (16 / 9));
    return (off < 0.125 && sy < 0.13) || (off < 0.285 && sy > 0.755);
  };

  it('废墟全景：spot 0 是残垣式、1 是塔基式；整处废墟（地面到 5 米高）都在画面左半边，不碰顶上的缩圈条、右上角的小地图和底下的状态栏', () => {
    expect(RUIN_VIEW_RECIPES).toEqual(['remnant', 'tower']);
    for (const seed of SEEDS) RUIN_VIEW_RECIPES.forEach((recipe, spot) => {
      const { state, hero } = arrange(seed, RUIN_VIEW_STAGE, spot);
      const ruin = pickRuinView(state.map.obstacles, recipe)!;
      expect(pickRuinRecipe(ruin)!.id).toBe(recipe);
      expect([hero.x, hero.z]).toEqual([ruin.x - ruin.r - RUIN_VIEW_GAP, ruin.z - RUIN_VIEW_SOUTH]);
      expect(ruinViewStation(ruin)).toEqual({ x: hero.x, z: hero.z });
      // 南边（镜头这一侧）没有树挡着它。
      expect(state.map.obstacles.filter((o) => o.kind === 'tree' && o.z < ruin.z && Math.hypot(o.x - ruin.x, o.z - ruin.z) < ruin.r + 4)).toEqual([]);
      const project = viewFrom(hero, showcaseDistance(RUIN_VIEW_STAGE), 16 / 9);
      for (let i = 0; i < 16; i += 1) for (const y of [0, 5]) {
        const k = y === 0 ? 1 : 0.6, angle = (i / 16) * Math.PI * 2;
        const { sx, sy } = project(ruin.x + Math.cos(angle) * ruin.r * k, y, ruin.z + Math.sin(angle) * ruin.r * k);
        expect(sx).toBeGreaterThan(0.02);
        expect(sx).toBeLessThan(0.5);
        expect(sy).toBeGreaterThan(0.01);
        expect(sy).toBeLessThan(0.75);
        expect(underHud(sx, sy, 16 / 9), `种子 ${seed} ${recipe}`).toBe(false);
      }
    });
  });

  it('废墟全景：这张地图没有要看的那种废墟时退回另一种；一处废墟都没有就留在原地', () => {
    const state = createMatch({ seed: 7 });
    const towers = state.map.obstacles.filter((o) => pickRuinRecipe(o)?.id === 'tower');
    expect(pickRuinRecipe(pickRuinView(towers, 'remnant')!)!.id).toBe('tower');
    expect(pickRuinView(state.map.obstacles.filter((o) => o.kind !== 'ruin'), 'remnant')).toBeNull();
    const before = [state.fighters[0]!.x, state.fighters[0]!.z];
    state.map.obstacles.length = 0;
    for (const stage of [RUIN_VIEW_STAGE, PLAINS_VIEW_STAGE]) {
      new Showcase().arrange(state, stage);
      expect([state.fighters[0]!.x, state.fighters[0]!.z]).toEqual(before);
    }
  });

  it('王座地标：正中站位看得全王座、宝藏堆和两座断拱（21:9 的窗口里再加两座方尖碑），王座的尖顶不钻到缩圈条底下；两边的站位各看得全王座、宝藏堆、一座断拱和一座方尖碑', () => {
    /** 构件的顶和底都在画面里、都没被 HUD 的底栏和缩圈条盖住（右上角的小地图不算：正中站位时它会盖住右边那座断拱的一角）。 */
    const whole = (at: { x: number; z: number }, aspect: number, part: 'throne' | 'hoard' | 'arch' | 'obelisk', height: number): number => {
      const project = viewFrom(at, showcaseDistance(THRONE_VIEW_STAGE), aspect);
      return landmarkSpots(part).filter((spot) => [0, height].every((y) => {
        const { sx, sy } = project(spot.x, y, spot.z);
        return sx > 0.01 && sx < 0.99 && sy > 0.02 && sy < 0.98 && !underHud(sx, sy, aspect);
      })).length;
    };
    const [middle, right, left] = THRONE_VIEW_STATIONS;
    const count = (at: { x: number; z: number }, aspect: number) => [whole(at, aspect, 'throne', 6), whole(at, aspect, 'hoard', 1.2), whole(at, aspect, 'arch', 9), whole(at, aspect, 'obelisk', 4)];
    expect(count(middle!, 16 / 9)).toEqual([1, 1, 2, 0]);
    expect(count(middle!, 21 / 9)).toEqual([1, 1, 2, 2]);
    expect(count(right!, 16 / 9)).toEqual([1, 1, 1, 1]);
    expect(count(left!, 16 / 9)).toEqual([1, 1, 1, 1]);
    for (const [spot, at] of THRONE_VIEW_STATIONS.entries()) {
      const { hero } = arrange(7, THRONE_VIEW_STAGE, spot);
      expect([hero.x, hero.z]).toEqual([at.x, at.z]);
    }
  });

  it('原野：画面里 HUD 以外的地方，两款桦树和石冢三种都有；石冢稀的地图（只试“正南 3 米”时画面里没有石冢的那几张）换个站法也凑得齐', () => {
    for (const seed of [...SEEDS, 16, 44, 75, 79, 101, 160, 264]) {
      const { state, hero } = arrange(seed, PLAINS_VIEW_STAGE);
      expect(pickPlainsView(state.map.obstacles, worldRing)).toEqual({ x: hero.x, z: hero.z });
      expect(worldRing(hero.x, hero.z)).toBe(1);
      const seen = plainsInView(state.map.obstacles, hero, worldRing);
      for (const [node, count] of Object.entries(seen)) expect(count, `种子 ${seed}：${node}`).toBeGreaterThan(0);
    }
  });
});

describe('展台：怪物动作（showcase=14）', () => {
  const TIERS = Array.from({ length: NORMAL_MONSTER_TIER_COUNT }, (_, i) => i + 1);
  const ROUND = Math.round(MOTION_SECONDS * TICKS_PER_SECOND);

  it('时间表：每一档都按自己的速度走、不瞬移；出手时都在规则的出手距离以内；会做的事一轮里全演到（跑着打、打到一半停下、站着打、跑着挨打、眩晕、出手时被打死）', () => {
    for (const tier of TIERS) {
      const { speed, radius } = MONSTER_TIERS[tier - 1]!, reach = radius + FIGHTER_RADIUS + MONSTER_ATTACK_RANGE;
      const seen = new Set<string>();
      let before = motionBeat(tier, 0);
      for (let i = 1; i < ROUND; i += 1) {
        const t = i / TICKS_PER_SECOND, now = motionBeat(tier, t);
        // 怪走的路 = 圆心距的变化 + 人往后退的路。
        const moved = Math.abs(now.gap - before.gap) + (now.back - before.back);
        expect(moved).toBeLessThanOrEqual(speed / TICKS_PER_SECOND + 1e-9);
        if (!now.running && !before.running) expect(moved).toBeLessThan(1e-9);
        if (now.attackAt > before.attackAt) {
          expect(now.gap, `第 ${tier} 档第 ${t.toFixed(2)} 秒出手`).toBeLessThanOrEqual(reach + 1e-9);
          seen.add(now.running ? '跑着打' : '站着打');
        }
        if (now.hitAt > before.hitAt && now.deadAt < 0) seen.add(now.running ? '跑着挨打' : '站着挨打');
        if (before.running && !now.running && now.attackAt >= 0 && t - now.attackAt < 0.4) seen.add('打到一半停下');
        if (now.stunned) seen.add('眩晕');
        if (now.deadAt >= 0 && before.deadAt < 0) seen.add(t - now.attackAt < 0.3 ? '出手时被打死' : '倒地');
        before = now;
      }
      expect([...seen].sort()).toEqual(['出手时被打死', '打到一半停下', '眩晕', '站着打', '站着挨打', '跑着打', '跑着挨打'].sort());
      // 停下的位置就是规则里追人停步的地方：出手距离的八成。
      expect(motionBeat(tier, 4).gap).toBeCloseTo(reach * 0.8, 9);
    }
    expect(motionStageName(0)).toBe('站着');
    expect(motionStageName(MOTION_SECONDS)).toBe('倒地');
  });

  it('四个环带都找得到一块没有障碍的空地；五档普通怪各一只，对面各站一个角色，正对镜头的那个是主角；走两轮：谁都不掉血，死了的下一轮照样站起来，挨打的事件只发给台上的怪', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    for (const [spot, ring] of [0, 1, 2, 3].entries()) {
      const state = createMatch({ seed: 7 });
      const showcase = new Showcase();
      showcase.arrange(state, MOTION_STAGE, spot);
      const hero = state.fighters[0]!;
      expect(worldRing(hero.x, hero.z), `第 ${spot} 个站位`).toBe(ring);
      expect(state.map.obstacles.filter((o) => o.x < hero.x + 16 && o.x > hero.x - 9 && o.z > hero.z - 8 && o.z < hero.z + 11)).toEqual([]);
      const lanes = TIERS.map((tier) => state.monsters.find((m) => m.tier === tier && Math.abs(m.x - (hero.x - MOTION_LANES[tier - 1]!)) < 1e-6 && Math.abs(m.z - hero.z) < 12)!);
      expect(lanes.every((m) => m !== undefined)).toBe(true);
      // 台上只有这五只（王座那一处还有首领）：原来住在这里的怪都撤掉了，不会站在道上挡着。
      expect(state.monsters.filter((m) => m.alive && !lanes.includes(m) && m.tier < BOSS_TIER && Math.hypot(m.x - hero.x, m.z - hero.z) < 24)).toEqual([]);
      const targets = state.fighters.slice(0, 5);
      expect(targets.map((f) => hero.x - f.x).sort((a, b) => a - b)).toEqual([...MOTION_LANES].map((x) => expect.closeTo(x, 9)));
      const hits = new Map<number, number>();
      let deaths = 0;
      for (let i = 0; i < ROUND * 2; i += 1) {
        const alive = lanes.map((m) => m.alive);
        stepMatch(state, [NO_INPUT]);
        showcase.pin(state.tick);
        for (const event of showcase.fxEvents(state)) if (event.type === 'attack') hits.set(event.targetId, (hits.get(event.targetId) ?? 0) + 1);
        lanes.forEach((m, k) => {
          if (alive[k] && !m.alive) deaths += 1;
        });
        for (const f of targets) expect(f.hp).toBe(f.stats.maxHp);
      }
      expect(deaths).toBe(5 * 2);
      // 每一轮每只挨三下：跑着一下、站着一下、打死的那一下。
      expect([...hits.keys()].sort()).toEqual(lanes.map((m) => m.id).sort());
      expect([...hits.values()]).toEqual([6, 6, 6, 6, 6]);
      showcase.reset();
      expect(showcase.fxEvents(state)).toEqual([]);
    }
    // 控制台按阶段留一行，截图才知道拍到的是哪一段。
    expect(info.mock.calls.some(([line]) => String(line).startsWith('[showcase] 怪物动作：追着打'))).toBe(true);
    info.mockRestore();
  });
});

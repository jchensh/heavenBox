/**
 * 怪物：开局按档位环带一窝一窝（每窝 2～7 只）地刷出来，首领在地图正中心。
 * 小怪整窝死光后过一阵会在老地方重生（见 stepMonsterRespawn）；
 * 首领不按窝重生：被打死后等下一次缩圈缩完，换成更强的下一代（见 respawnBossAfterShrink）。
 * AI：待机 → 发现玩家就追着打 → 追出太远就放弃、跑回家并回满血。
 */
import {
  BOSS_GENERATION,
  BOSS_TIER,
  CIRCLE_PHASES,
  DT,
  FIGHTER_RADIUS,
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_ATTACK_RANGE,
  MONSTER_LEASH_RADIUS,
  MONSTER_RESPAWN_CLEAR_RADIUS,
  MONSTER_RESPAWN_EDGE_MARGIN,
  MONSTER_TIERS,
  RARITY_COUNT,
  SHOWDOWN,
  SHRINK_DURATION_SECONDS,
  TICKS_PER_SECOND,
  WORLD,
} from './config.ts';
import {
  invalidateMonsterGrid,
  isMonsterGridFresh,
  monsterGridMaxRadius,
  monsterMayBeNearFighter,
  markFightersInMonsterGrid,
  monsterQuery,
  moveMonsterInGrid,
  queryMonstersNear,
  rebuildMonsterGrid,
} from './monster-grid.ts';
import { monsterHitsFighter } from './strike.ts';
import { clampToMap, resolveObstacles } from './movement.ts';
import { nextFloat, nextRange } from './rng.ts';
import type { GameMap, MatchState, Monster } from './types.ts';
import { worldTerrain } from './world-terrain.ts';
import { detourAroundWater, hasWater, waterBetween, type WaterDetour } from './world-water.ts';

// ───────────────────────── 首领的“代” ─────────────────────────

const BOSS_CONFIG = MONSTER_TIERS[BOSS_TIER - 1]!;

/** 把“第几代”规整成 ≥ 1 的整数（存档里缺这个字段、或者传进来奇怪的数时按第 1 代算）。 */
function generationOf(generation: number): number {
  return generation >= 1 ? Math.floor(generation) : 1;
}

/** 纯。第 generation 代首领的最大生命和攻击（第 1 代 = MONSTER_TIERS 里的数值）。规则见 config.ts 的 BOSS_GENERATION。 */
export function bossGenerationStats(generation: number): { maxHp: number; atk: number } {
  const steps = generationOf(generation) - 1;
  return {
    maxHp: Math.round(BOSS_CONFIG.maxHp * Math.pow(BOSS_GENERATION.hpMultiplier, steps)),
    atk: Math.round(BOSS_CONFIG.atk * Math.pow(BOSS_GENERATION.atkMultiplier, steps)),
  };
}

/** 纯。第 generation 代首领掉几件。 */
export function bossDropCount(generation: number): number {
  const n = BOSS_CONFIG.dropCount + (generationOf(generation) - 1) * BOSS_GENERATION.dropCountStep;
  return n < BOSS_GENERATION.dropCountMax ? n : BOSS_GENERATION.dropCountMax;
}

/** 每挪一次权重后的品质概率表（下标 = 挪了几次），第一次用到时算好。 */
const BOSS_RARITY_TABLES: number[][] = [];

/**
 * 纯。第 generation 代首领每件掉落的品质概率（8 个数，和为 1）。返回的数组是共用的，不要改。
 * 每一代把每档 rarityShift 比例的权重挪给高一档（同时进行，最高档只进不出），最多挪 rarityShiftMaxSteps 次。
 */
export function bossDropRarityWeights(generation: number): readonly number[] {
  let steps = generationOf(generation) - 1;
  if (steps > BOSS_GENERATION.rarityShiftMaxSteps) steps = BOSS_GENERATION.rarityShiftMaxSteps;
  if (BOSS_RARITY_TABLES.length === 0) BOSS_RARITY_TABLES.push([...BOSS_CONFIG.dropRarityWeights]);
  while (BOSS_RARITY_TABLES.length <= steps) {
    const prev = BOSS_RARITY_TABLES[BOSS_RARITY_TABLES.length - 1]!;
    const next: number[] = [];
    const shift = BOSS_GENERATION.rarityShift;
    for (let r = 0; r < RARITY_COUNT; r++) {
      const stay = r === RARITY_COUNT - 1 ? prev[r]! : prev[r]! * (1 - shift);
      const fromBelow = r > 0 ? prev[r - 1]! * shift : 0;
      next.push(stay + fromBelow);
    }
    BOSS_RARITY_TABLES.push(next);
  }
  return BOSS_RARITY_TABLES[steps]!;
}

/**
 * 纯。首领死着的时候，离下一代出现还有多少步（= 离“下一次缩圈缩完”还有多少步）。
 * -1 = 首领活着，或者后面已经没有会生成首领的缩圈了（不会再有下一代）。HUD 的“古龙将在 N 秒后归来”用它。
 */
export function bossRespawnTicks(state: MatchState): number {
  const boss = bossMonster(state);
  if (boss === undefined || boss.alive) return -1;
  // 王冠决战开始后不再按时间表缩圈，首领也就不会再换代。
  if (state.showdown !== null) return -1;
  for (let i = 0; i < CIRCLE_PHASES.length; i++) {
    const phase = CIRCLE_PHASES[i]!;
    const end = (phase.startSecond + SHRINK_DURATION_SECONDS) * TICKS_PER_SECOND;
    // 这一轮已经缩完了（包括“正好是这一步”：首领要是这一步才死的，也赶不上这一轮）。
    if (end <= state.tick) continue;
    // 缩完以后没有安全区了：不生成，后面也不会再有。
    if (phase.radiusFraction <= 0) return -1;
    return end - state.tick;
  }
  return -1;
}

/** 首领（state.monsters 的最后一只）。不管死活都返回；一只怪都没有（测试里清空了）时为 undefined。 */
export function bossMonster(state: MatchState): Monster | undefined {
  const m = state.monsters[state.monsters.length - 1];
  return m !== undefined && m.tier === BOSS_TIER ? m : undefined;
}

/**
 * 每档怪物一窝最多几只（下标 = 档位 - 1）。真正每一窝几只看 MONSTER_TIERS[档].campSizes（循环取用）。
 */
export const CAMP_SIZES: readonly number[] = MONSTER_TIERS.map((cfg) => Math.max(...cfg.campSizes));
/** 怪物窝离出生点至少这么远（米），避免一出生就被怪围住。任何情况下都不会放宽。 */
export const CAMP_SPAWN_CLEARANCE = 24;
/** 两个窝的中心希望至少隔这么远（米）。环带里摆得下就一定保证。 */
export const CAMP_MIN_SPACING = 16;
/**
 * 窝间距的硬下限（米）：某个环带实在挤不下 CAMP_MIN_SPACING 时，退而求其次取“离别的窝最远”的位置，
 * 但绝不低于这个数（一窝的怪站在离窝中心最多 4.4 米处，10 米能保证两窝不会混成一堆）。
 * 连这个数都保证不了说明配置的怪太多了：直接报错，不悄悄叠在一起。
 * （当前配置 60 个种子实测：五档都摆得下 16 米，从没用到放宽；最近的邻窝中位数：棘妖约 21 米、狼约 19 米、
 *   灰疤兽人、烬鳞龙裔、烬冠禁卫都是约 18 米（离 16 米的下限已经很近，往里面三环再加窝之前先看间距表）。见 __tests__/monsters.test.ts 打印的间距表。）
 */
export const CAMP_SPACING_FLOOR = 10;
/** 先在“自己那一份扇区”里试这么多次（保证各个方向分布均匀），不行再在整个环带里找。 */
const CAMP_SLICE_ATTEMPTS = 24;
/** 每个窝总共最多随机试这么多次；都不满足 CAMP_MIN_SPACING 才走放宽。 */
const CAMP_TOTAL_ATTEMPTS = 240;
/** 回家路上的移速倍率和每秒回血比例。 */
const RETURN_SPEED_MULTIPLIER = 1.6;
/** 绕着深水回家时，朝着当前方向“看出去”多远（米）；只要比一步长就行。 */
const RETURN_STRIDE = 5;
const RETURN_HEAL_PERCENT_PER_SECOND = 25;

/**
 * 每只怪属于哪一窝：CAMP_START[id] / CAMP_END[id] = 同一窝的 id 范围 [start, end)。
 * 怪物 id 按“档位 → 窝 → 窝内顺序”连续排列，所以只看配置就能算出来（和对局种子无关）。
 */
const CAMP_START: number[] = [];
const CAMP_END: number[] = [];
/** 每档有几窝、每窝几只（生成怪物时用）。 */
const TIER_CAMP_MEMBERS: number[][] = [];
/** 全部的窝（不分档位，按 id 顺序）：每一窝第一只怪的 id。重生检查时按窝遍历。 */
const CAMP_FIRST_IDS: number[] = [];
{
  let id = 0;
  for (let t = 0; t < MONSTER_TIERS.length; t++) {
    const cfg = MONSTER_TIERS[t]!;
    const members: number[] = [];
    let remaining = cfg.count;
    for (let c = 0; remaining > 0; c++) {
      let size = cfg.campSizes[c % cfg.campSizes.length]!;
      if (size < 1) size = 1;
      if (size > remaining) size = remaining;
      members.push(size);
      CAMP_FIRST_IDS.push(id);
      for (let k = 0; k < size; k++) {
        CAMP_START.push(id);
        CAMP_END.push(id + size);
      }
      id += size;
      remaining -= size;
    }
    TIER_CAMP_MEMBERS.push(members);
  }
}

/** 同一窝怪物的 id 范围 [start, end)。结果写进 out，避免每次新建数组。（tier 参数保留是为了不改调用方。） */
export function campRange(monsterId: number, _tier: number, out: { start: number; end: number }): void {
  out.start = CAMP_START[monsterId]!;
  out.end = CAMP_END[monsterId]!;
}

/** 某一档每一窝的只数（按窝的顺序）。测试和画面层调试用。 */
export function campMemberCounts(tier: number): readonly number[] {
  return TIER_CAMP_MEMBERS[tier - 1]!;
}

const scratch = { x: 0, z: 0 };

/** 一个窝的中心（测试和调试用）。 */
export interface CampCenter {
  tier: number;
  x: number;
  z: number;
}

/** (x, z) 离任何出生点都不小于 CAMP_SPAWN_CLEARANCE 吗？ */
function clearOfSpawnPoints(spawnPoints: MatchState['map']['spawnPoints'], x: number, z: number): boolean {
  const min2 = CAMP_SPAWN_CLEARANCE * CAMP_SPAWN_CLEARANCE;
  for (let s = 0; s < spawnPoints.length; s++) {
    const sp = spawnPoints[s]!;
    const dx = x - sp.x;
    const dz = z - sp.z;
    if (dx * dx + dz * dz < min2) return false;
  }
  return true;
}

/** (x, z) 能不能放一窝怪：离出生点够远；有河有湖的地图上还要离深水够远、不泡在溪里。 */
function campAllowed(map: GameMap, x: number, z: number): boolean {
  if (!clearOfSpawnPoints(map.spawnPoints, x, z)) return false;
  if (!hasWater(map)) return true;
  const world = worldTerrain();
  if (world.blockedDistance(x, z) < WORLD.campWaterGap || world.waterDistance(x, z) < 3) return false;
  // 窝的正中压着大石头或废墟的话，一窝怪会被挤散。
  const obstacles = map.obstacles;
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    if (o.kind === 'tree') continue;
    const reach = o.r + 1.5;
    if ((o.x - x) * (o.x - x) + (o.z - z) * (o.z - z) < reach * reach) return false;
  }
  return true;
}

/** 摆匀：窝和窝互相推开几轮；多远以内会推（米）、一轮最多挪多远（米）。 */
const EVEN_ROUNDS = 60;
const EVEN_REACH = 26;
const EVEN_STEP = 1.1;
/** 窝的中心离地图中心最多这么远（米）才会重生。 */
const EVEN_EDGE = MAP_RADIUS - MONSTER_RESPAWN_EDGE_MARGIN - 1;

/**
 * 有河有湖有岩坎的地图上，能放怪的地方被切得一块一块，随机摆会这里一堆、那里一片空。选完以后让挨得近的窝互相推开一点：
 * 每个窝只在自己那一环里、只往能放的地方挪，而且不会因此离别的窝更近（低于 CAMP_MIN_SPACING 的话）。不用随机数。
 * 贴着地图边的窝另外往里拉：离风暴边缘不到 MONSTER_RESPAWN_EDGE_MARGIN 米的窝不会重生，开局圈就在地图边上，那儿的怪打掉就没了。
 */
function evenOutCamps(map: GameMap, campXs: number[], campZs: number[], inner: readonly number[], outer: readonly number[]): void {
  const n = campXs.length;
  const nearest = (x: number, z: number, self: number): number => {
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      if (k === self) continue;
      const d2 = (campXs[k]! - x) * (campXs[k]! - x) + (campZs[k]! - z) * (campZs[k]! - z);
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  };
  for (let round = 0; round < EVEN_ROUNDS; round++) {
    for (let i = 0; i < n; i++) {
      if (outer[i]! <= 0) continue;
      let px = 0;
      let pz = 0;
      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const dx = campXs[i]! - campXs[k]!;
        const dz = campZs[i]! - campZs[k]!;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d >= EVEN_REACH || d < 1e-6) continue;
        const push = (EVEN_REACH - d) / EVEN_REACH / d;
        px += dx * push;
        pz += dz * push;
      }
      const from = Math.sqrt(campXs[i]! * campXs[i]! + campZs[i]! * campZs[i]!);
      if (from > EVEN_EDGE) {
        px -= (campXs[i]! / from) * 0.5;
        pz -= (campZs[i]! / from) * 0.5;
      }
      const len = Math.sqrt(px * px + pz * pz);
      if (len < 0.02) continue;
      const step = Math.min(EVEN_STEP, len * 4) / len;
      const now = nearest(campXs[i]!, campZs[i]!, i);
      // 正对着推不动（那边是水、是坎、出了环带）就往两边偏着试。
      for (const turn of EVEN_TURNS) {
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        const x = campXs[i]! + (px * cos + pz * sin) * step;
        const z = campZs[i]! + (pz * cos - px * sin) * step;
        const r = Math.sqrt(x * x + z * z);
        if (r < inner[i]! || r > outer[i]! || (r > EVEN_EDGE && r > from) || !campAllowed(map, x, z)) continue;
        if (nearest(x, z, i) < Math.min(now, CAMP_MIN_SPACING + 1.5)) continue;
        campXs[i] = x;
        campZs[i] = z;
        break;
      }
    }
  }
}
const EVEN_TURNS: readonly number[] = [0, 0.7, -0.7, 1.4, -1.4];

/** (x, z) 到已有的窝中心的最近距离的平方（还没有窝时为无穷大）。 */
function nearestCampD2(campXs: readonly number[], campZs: readonly number[], x: number, z: number): number {
  let best = Infinity;
  for (let k = 0; k < campXs.length; k++) {
    const dx = x - campXs[k]!;
    const dz = z - campZs[k]!;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) best = d2;
  }
  return best;
}

const campPick = { x: 0, z: 0 };

/**
 * 给一个窝选中心，结果写进 campPick。规则（全部用对局的种子随机数，完全确定）：
 *  1. 离出生点不足 CAMP_SPAWN_CLEARANCE 的位置永远不要；
 *  2. 先在自己那份扇区里随机试，再在整个环带里随机试，第一个离所有已有的窝 ≥ CAMP_MIN_SPACING 的位置就用；
 *  3. 都试完还没有：用试过的位置里“离别的窝最远”的那个（间距逐步放宽，而不是随便叠上去）；
 *  4. 那个位置连 CAMP_SPACING_FLOOR 都不到：把整个环带按格子扫一遍取最远的；还不到就报错（配置的怪太多了）。
 *     有河有湖的地图能放的地方少一截，随机不容易碰上：只要不到 CAMP_MIN_SPACING 就先扫一遍，再决定要不要放宽。
 */
function pickCampCenter(
  state: MatchState,
  inner: number,
  outer: number,
  phase: number,
  c: number,
  campCount: number,
  campXs: readonly number[],
  campZs: readonly number[],
): void {
  const map = state.map;
  const want2 = CAMP_MIN_SPACING * CAMP_MIN_SPACING;
  let bestD2 = -1;
  let bestX = 0;
  let bestZ = 0;
  for (let attempt = 0; attempt < CAMP_TOTAL_ATTEMPTS; attempt++) {
    // 角度：前几次按窝数均分再加抖动（分布均匀），之后整圈随便取。半径：在本档环带里按面积均匀取。
    const turn = attempt < CAMP_SLICE_ATTEMPTS ? (c + nextFloat(state)) / campCount : nextFloat(state);
    const angle = phase + turn * Math.PI * 2;
    const dist = Math.sqrt(nextRange(state, inner * inner, outer * outer));
    const x = Math.sin(angle) * dist;
    const z = Math.cos(angle) * dist;
    if (!campAllowed(map, x, z)) continue;
    const d2 = nearestCampD2(campXs, campZs, x, z);
    if (d2 > bestD2) {
      bestD2 = d2;
      bestX = x;
      bestZ = z;
    }
    if (d2 >= want2) break;
  }
  if (bestD2 < (hasWater(map) ? want2 : CAMP_SPACING_FLOOR * CAMP_SPACING_FLOOR)) {
    // 随机没找到够用的位置：按 2 米一格把整个环带扫一遍（不消耗随机数），取离别的窝最远的格子。
    const step = 2;
    const rings = Math.max(1, Math.ceil((outer - inner) / step));
    for (let i = 0; i <= rings; i++) {
      const r = inner + ((outer - inner) * i) / rings;
      const n = Math.max(8, Math.ceil((r * Math.PI * 2) / step));
      for (let k = 0; k < n; k++) {
        const angle = phase + (k / n) * Math.PI * 2;
        const x = Math.sin(angle) * r;
        const z = Math.cos(angle) * r;
        if (!campAllowed(map, x, z)) continue;
        const d2 = nearestCampD2(campXs, campZs, x, z);
        if (d2 > bestD2) {
          bestD2 = d2;
          bestX = x;
          bestZ = z;
        }
      }
    }
    if (bestD2 < CAMP_SPACING_FLOOR * CAMP_SPACING_FLOOR) {
      throw new Error(
        `怪物窝摆不下：第 ${c + 1} / ${campCount} 个窝在环带 ${inner.toFixed(0)}～${outer.toFixed(0)} 米里找不到离别的窝 ≥ ${CAMP_SPACING_FLOOR} 米的位置（MONSTER_TIERS 的 count 太大或环带太窄）`,
      );
    }
  }
  campPick.x = bestX;
  campPick.z = bestZ;
}

/**
 * 开局生成全部怪物（用对局的种子随机数）。
 * campsOut 传一个数组的话，会把每个窝的中心按 id 顺序写进去（测试和调试用，不影响结果）。
 */
export function spawnMonsters(state: MatchState, campsOut?: CampCenter[]): void {
  const monsters = state.monsters;
  const campXs: number[] = [];
  const campZs: number[] = [];

  // 先把全部的窝选好（外环 → 内环 → 首领），再一窝一窝地放怪：摆匀的时候要看得到所有的窝。
  const inners: number[] = [];
  const outers: number[] = [];
  for (let t = 0; t < MONSTER_TIERS.length; t++) {
    const cfg = MONSTER_TIERS[t]!;
    const campCount = TIER_CAMP_MEMBERS[t]!.length;
    const phase = nextFloat(state) * Math.PI * 2;
    const inner = cfg.ringInner * MAP_RADIUS;
    const outer = Math.min(cfg.ringOuter * MAP_RADIUS, MAP_RADIUS - 8);
    for (let c = 0; c < campCount; c++) {
      // 选窝的中心；环带宽度为 0 的档位（首领）固定在地图正中心。
      let cx = 0;
      let cz = 0;
      if (cfg.ringOuter > 0) {
        pickCampCenter(state, inner, outer, phase, c, campCount, campXs, campZs);
        cx = campPick.x;
        cz = campPick.z;
      }
      campXs.push(cx);
      campZs.push(cz);
      inners.push(inner);
      outers.push(cfg.ringOuter > 0 ? outer : 0);
    }
  }
  if (hasWater(state.map)) evenOutCamps(state.map, campXs, campZs, inners, outers);

  let camp = 0;
  for (let t = 0; t < MONSTER_TIERS.length; t++) {
    const cfg = MONSTER_TIERS[t]!;
    const campMembers = TIER_CAMP_MEMBERS[t]!;
    for (let c = 0; c < campMembers.length; c++, camp++) {
      const cx = campXs[camp]!;
      const cz = campZs[camp]!;
      if (campsOut !== undefined) campsOut.push({ tier: cfg.tier, x: cx, z: cz });

      const members = campMembers[c]!;
      const baseAngle = nextFloat(state) * Math.PI * 2;
      for (let k = 0; k < members; k++) {
        if (members === 1) {
          scratch.x = cx;
          scratch.z = cz;
        } else {
          const a = baseAngle + (k / members) * Math.PI * 2;
          // 一窝只数多的站得松一点，不然生成时就叠在一起。
          const d = nextRange(state, 2.2, 3.6) + (members > 4 ? 0.8 : 0);
          scratch.x = cx + Math.sin(a) * d;
          scratch.z = cz + Math.cos(a) * d;
        }
        resolveObstacles(state.map, scratch, cfg.radius + 0.4);
        clampToMap(scratch, cfg.radius + 1);
        monsters.push({
          id: monsters.length,
          tier: cfg.tier,
          generation: 1,
          alive: true,
          x: scratch.x,
          z: scratch.z,
          yaw: nextFloat(state) * Math.PI * 2,
          moveSpeed: 0,
          hp: cfg.maxHp,
          maxHp: cfg.maxHp,
          atk: cfg.atk,
          speed: cfg.speed,
          radius: cfg.radius,
          homeX: scratch.x,
          homeZ: scratch.z,
          targetFighterId: -1,
          returning: false,
          attackCdTicks: 0,
          lastAttackTick: -1,
          deathTick: -1,
          stunTicks: 0,
          stunImmuneTicks: 0,
        });
      }
    }
  }
}

function startReturning(m: Monster): void {
  m.targetFighterId = -1;
  const dx = m.homeX - m.x;
  const dz = m.homeZ - m.z;
  // 本来就在家门口就不用“回家”了。
  m.returning = dx * dx + dz * dz > 0.25;
  if (!m.returning) m.hp = m.maxHp;
}

/** 把 m 从怪 o 身上挤开一点（只挪 m）。挪了返回 true。 */
function pushApart(m: Monster, o: Monster): boolean {
  const min = m.radius + o.radius;
  const dx = m.x - o.x;
  const dz = m.z - o.z;
  if (dx > min || dx < -min || dz > min || dz < -min) return false;
  const d2 = dx * dx + dz * dz;
  if (d2 >= min * min) return false;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    // 只挤开一半，两只怪各自处理时会逐渐分开，不会抖。
    const k = ((min - d) * 0.5) / d;
    m.x += dx * k;
    m.z += dz * k;
  } else {
    m.x += min * 0.5;
  }
  return true;
}

/**
 * 用网格查附近的怪时多看这么远（米）：挤开的过程中 m 自己会被推着走，
 * 只要它离出发点不超过这个数，“附近的怪”就一定包含了所有可能碰到的；万一超过了就退回全表循环重算。
 */
const SEPARATE_SLACK = 3;

/** 追击中的怪不和别的怪叠在一起（只挪自己）。按 id 从小到大逐只处理（顺序是确定性的一部分）。 */
function separateFromMonsters(state: MatchState, m: Monster): void {
  const monsters = state.monsters;
  if (isMonsterGridFresh(state)) {
    // 快路径：只看网格里附近的怪。结果和下面的全表循环完全一样（见 monster-grid.ts 开头的说明）。
    const sx = m.x;
    const sz = m.z;
    const n = queryMonstersNear(sx, sz, m.radius + monsterGridMaxRadius() + SEPARATE_SLACK);
    let ok = true;
    for (let k = 0; k < n; k++) {
      const o = monsters[monsterQuery[k]!]!;
      if (o === m || !o.alive) continue;
      if (!pushApart(m, o)) continue;
      const mx = m.x - sx;
      const mz = m.z - sz;
      if (mx > SEPARATE_SLACK || mx < -SEPARATE_SLACK || mz > SEPARATE_SLACK || mz < -SEPARATE_SLACK) {
        ok = false;
        break;
      }
    }
    if (ok) return;
    // 被推得太远，附近的怪可能没看全：回到出发点，用全表循环重算一遍。
    m.x = sx;
    m.z = sz;
  }
  for (let i = 0; i < monsters.length; i++) {
    const o = monsters[i]!;
    if (o === m || !o.alive) continue;
    pushApart(m, o);
  }
}

/** 多少步检查一次重生（不用每步都查）。 */
const RESPAWN_CHECK_TICKS = 30;

/**
 * 怪物重生（按窝）：一窝全死光、过了这一档的 respawnSeconds、窝还在安全区里、附近也没有活人时，整窝在老地方满血复活。
 * 复活的怪沿用原来的 id（不会新增怪物，所以全图总数永远不超过开局的数量）。
 * 只在“没人看得见”的地方重生，所以不需要事件：画面层下次走近时照常按 alive 显示就行。
 */
export function stepMonsterRespawn(state: MatchState): void {
  const tick = state.tick;
  // 重生会让怪活过来、回到原位：这一步的网格到此作废（下一步开头重建）。
  invalidateMonsterGrid();
  if (tick % RESPAWN_CHECK_TICKS !== 0) return;
  const monsters = state.monsters;
  const fighters = state.fighters;
  const c = state.circle;
  const safeR = c.radius - MONSTER_RESPAWN_EDGE_MARGIN;
  if (safeR <= 0) return;
  const clear2 = MONSTER_RESPAWN_CLEAR_RADIUS * MONSTER_RESPAWN_CLEAR_RADIUS;
  for (let k = 0; k < CAMP_FIRST_IDS.length; k++) {
    const start = CAMP_FIRST_IDS[k]!;
    const first = monsters[start];
    if (first === undefined || first.alive) continue;
    const respawnSeconds = MONSTER_TIERS[first.tier - 1]!.respawnSeconds;
    if (respawnSeconds <= 0) continue;
    const end = CAMP_END[start]!;
    // 整窝都死了吗？最后一只是什么时候死的？
    let lastDeath = -1;
    let wiped = true;
    let cx = 0;
    let cz = 0;
    for (let i = start; i < end; i++) {
      const m = monsters[i]!;
      if (m.alive) {
        wiped = false;
        break;
      }
      if (m.deathTick > lastDeath) lastDeath = m.deathTick;
      cx += m.homeX;
      cz += m.homeZ;
    }
    if (!wiped || tick - lastDeath < respawnSeconds * TICKS_PER_SECOND) continue;
    cx /= end - start;
    cz /= end - start;
    // 窝已经在（或马上要在）凋零风暴外了：不再重生。
    const dcx = cx - c.cx;
    const dcz = cz - c.cz;
    if (dcx * dcx + dcz * dcz > safeR * safeR) continue;
    // 附近有人（看得见）就先不重生，等人走远。
    let seen = false;
    for (let j = 0; j < fighters.length; j++) {
      const f = fighters[j]!;
      if (!f.alive) continue;
      const dx = f.x - cx;
      const dz = f.z - cz;
      if (dx * dx + dz * dz < clear2) {
        seen = true;
        break;
      }
    }
    if (seen) continue;
    for (let i = start; i < end; i++) {
      const m = monsters[i]!;
      m.alive = true;
      m.hp = m.maxHp;
      m.x = m.homeX;
      m.z = m.homeZ;
      m.moveSpeed = 0;
      m.targetFighterId = -1;
      m.returning = false;
      m.attackCdTicks = 0;
      m.lastAttackTick = -1;
      m.deathTick = -1;
      m.stunTicks = 0;
      m.stunImmuneTicks = 0;
    }
  }
}

/**
 * 首领换代。只在“某一轮缩圈刚缩完”的那一步、一步的最后调用一次（match.ts）：
 * 首领是死的（而且不是这一步才死的）→ 同一只怪作为下一代满血出现在地图中心，发 'boss-spawn'。返回有没有生成。
 *  - 地图中心（首领的老家）已经在安全区外 → 改在安全区的圆心（现在的圈固定向地图中心缩，所以实际上总是老家）；
 *  - 安全区已经缩没了（最后一圈）→ 不再生成；
 *  - 首领还活着 → 什么都不做（这一轮缩圈不欠账，下次死了要等下一轮）。
 * 不看附近有没有人：新首领是全场播报的大事，就是要让人看见。站在中心的人下一步会被照常挤开。
 */
export function respawnBossAfterShrink(state: MatchState): boolean {
  const boss = bossMonster(state);
  if (boss === undefined || boss.alive) return false;
  if (boss.deathTick < 0 || boss.deathTick >= state.tick) return false;
  const c = state.circle;
  if (c.radius <= 0) return false;
  // 这一步的怪物网格里没有它（重建时它是死的）：作废，之后的查询走全表循环，下一步开头照常重建。
  invalidateMonsterGrid();
  let x = boss.homeX;
  let z = boss.homeZ;
  const dx = x - c.cx;
  const dz = z - c.cz;
  if (dx * dx + dz * dz > c.radius * c.radius) {
    scratch.x = c.cx;
    scratch.z = c.cz;
    resolveObstacles(state.map, scratch, boss.radius + 0.4);
    clampToMap(scratch, boss.radius + 1);
    x = scratch.x;
    z = scratch.z;
  }
  const generation = generationOf(boss.generation) + 1;
  const stats = bossGenerationStats(generation);
  boss.generation = generation;
  boss.alive = true;
  boss.maxHp = stats.maxHp;
  boss.hp = stats.maxHp;
  boss.atk = stats.atk;
  boss.x = x;
  boss.z = z;
  boss.homeX = x;
  boss.homeZ = z;
  boss.moveSpeed = 0;
  boss.targetFighterId = -1;
  boss.returning = false;
  boss.attackCdTicks = 0;
  boss.lastAttackTick = -1;
  boss.deathTick = -1;
  boss.stunTicks = 0;
  boss.stunImmuneTicks = 0;
  state.events.push({ type: 'boss-spawn', monsterId: boss.id, generation, x, z, maxHp: boss.maxHp, atk: boss.atk });
  return true;
}

const detour: WaterDetour = { x: 0, z: 0, length: 0 };

/** 被深水或岩坎隔开的怪每隔这么多步找一次路（各只怪错开），中间照着上一次的方向走。 */
const FIND_WAY_TICKS = 10;

/** 这一步轮到它找路的话，把绕路的第一站和路程写进 detour 并返回 true；没轮到返回 false（接着朝 m.yaw 走）。 */
function findsWay(state: MatchState, m: Monster, x: number, z: number): boolean {
  if ((state.tick + m.id) % FIND_WAY_TICKS !== 0) return false;
  detourAroundWater(state.map, m.x, m.z, x, z, detour);
  return true;
}

/** 绕着深水追一步：朝 m.yaw 走（这时候够不着人，不出手）。 */
function chaseAround(state: MatchState, m: Monster, index: number): void {
  const step = m.speed * DT;
  const ox = m.x;
  const oz = m.z;
  m.x += Math.sin(m.yaw) * step;
  m.z += Math.cos(m.yaw) * step;
  separateFromMonsters(state, m);
  resolveObstacles(state.map, m, m.radius);
  clampToMap(m, m.radius);
  moveMonsterInGrid(index, m.x, m.z);
  m.moveSpeed = Math.hypot(m.x - ox, m.z - oz) * TICKS_PER_SECOND;
}

/** 所有怪物走一步：索敌、追击、攻击、脱战回家。 */
export function stepMonsters(state: MatchState): void {
  const monsters = state.monsters;
  const fighters = state.fighters;
  const tick = state.tick;
  const aggro2 = MONSTER_AGGRO_RADIUS * MONSTER_AGGRO_RADIUS;
  const leash2 = MONSTER_LEASH_RADIUS * MONSTER_LEASH_RADIUS;
  // 怪物网格（只是加速，不改结果）：正常由 stepMatch 在这一步开头建好；单独调用本函数时在这里补建。
  if (!isMonsterGridFresh(state)) rebuildMonsterGrid(state);
  markFightersInMonsterGrid(state, MONSTER_AGGRO_RADIUS);
  // 王冠决战里怪物让路：不再主动找人（已经追着人的、被人打了还手的照旧）。
  const standDown = SHOWDOWN.monstersStandDown && state.showdown !== null;

  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (!m.alive) continue;
    if (m.attackCdTicks > 0) m.attackCdTicks--;
    m.moveSpeed = 0;
    // 被打晕了：不移动、不攻击（冷却照常倒数；眩晕步数在 match.ts 的冷却倒数里减）。
    if (m.stunTicks > 0) continue;

    if (m.returning) {
      // 回家：走直线、无视障碍（保证一定回得去；隔着深水就先绕到桥或浅滩），路上快速回血，到家回满。
      m.hp += (m.maxHp * RETURN_HEAL_PERCENT_PER_SECOND * DT) / 100;
      if (m.hp > m.maxHp) m.hp = m.maxHp;
      const around = waterBetween(state.map, m.x, m.z, m.homeX, m.homeZ);
      if (around && findsWay(state, m, m.homeX, m.homeZ)) m.yaw = Math.atan2(detour.x - m.x, detour.z - m.z);
      const dx = around ? Math.sin(m.yaw) * RETURN_STRIDE : m.homeX - m.x;
      const dz = around ? Math.cos(m.yaw) * RETURN_STRIDE : m.homeZ - m.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      const step = m.speed * RETURN_SPEED_MULTIPLIER * DT;
      if (!around && d <= step) {
        m.x = m.homeX;
        m.z = m.homeZ;
        m.returning = false;
        m.hp = m.maxHp;
      } else {
        const go = d > 1e-9 ? Math.min(step, d) / d : 0;
        m.x += dx * go;
        m.z += dz * go;
        m.yaw = Math.atan2(dx, dz);
        m.moveSpeed = m.speed * RETURN_SPEED_MULTIPLIER;
      }
      moveMonsterInGrid(i, m.x, m.z);
      continue;
    }

    if (m.targetFighterId < 0) {
      // 待机：找警戒范围内最近的活人。附近的格子里根本没有人的话不用量（待机的怪不会动，网格里的位置是准的）。
      if (standDown || !monsterMayBeNearFighter(i)) continue;
      let best = -1;
      let bestD2 = aggro2;
      for (let j = 0; j < fighters.length; j++) {
        const f = fighters[j]!;
        if (!f.alive) continue;
        const dx = f.x - m.x;
        const dz = f.z - m.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          best = j;
          bestD2 = d2;
        }
      }
      if (best < 0) continue;
      // 河对岸的人闻得到、够不着：不理他。
      if (waterBetween(state.map, m.x, m.z, fighters[best]!.x, fighters[best]!.z)) continue;
      m.targetFighterId = best;
    }

    const target = fighters[m.targetFighterId]!;
    if (!target.alive) {
      startReturning(m);
      continue;
    }
    const hx = m.x - m.homeX;
    const hz = m.z - m.homeZ;
    const dx = target.x - m.x;
    const dz = target.z - m.z;
    const d2 = dx * dx + dz * dz;
    // 自己离家太远，或者目标已经跑得太远：放弃。
    if (hx * hx + hz * hz > leash2 || d2 > leash2) {
      startReturning(m);
      continue;
    }
    const d = Math.sqrt(d2);
    // 他过了河、上了坎：绕过去不远就从桥、浅滩或缺口追，太远就放弃。
    if (waterBetween(state.map, m.x, m.z, target.x, target.z)) {
      if (findsWay(state, m, target.x, target.z)) {
        if (detour.length > MONSTER_LEASH_RADIUS) {
          startReturning(m);
          continue;
        }
        m.yaw = Math.atan2(detour.x - m.x, detour.z - m.z);
      }
      chaseAround(state, m, i);
      continue;
    }
    m.yaw = Math.atan2(dx, dz);
    const reach = m.radius + FIGHTER_RADIUS + MONSTER_ATTACK_RANGE;
    if (d > reach * 0.85) {
      let step = m.speed * DT;
      const want = d - reach * 0.8;
      if (step > want) step = want;
      const ox = m.x;
      const oz = m.z;
      m.x += (dx / d) * step;
      m.z += (dz / d) * step;
      separateFromMonsters(state, m);
      resolveObstacles(state.map, m, m.radius);
      clampToMap(m, m.radius);
      moveMonsterInGrid(i, m.x, m.z);
      m.moveSpeed = Math.hypot(m.x - ox, m.z - oz) * TICKS_PER_SECOND;
    }
    // 目标冲刺免疫时不出手（留着这一下）。
    if (d <= reach && m.attackCdTicks === 0 && target.dashTicks === 0) {
      const cfg = MONSTER_TIERS[m.tier - 1]!;
      m.attackCdTicks = Math.round(cfg.attackIntervalSeconds * TICKS_PER_SECOND);
      m.lastAttackTick = tick;
      monsterHitsFighter(state, m, target);
      if (state.phase !== 'running') return;
    }
  }
}

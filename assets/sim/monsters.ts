/**
 * 怪物：开局按档位环带一窝一窝（每窝 3～7 只）地刷出来，首领在地图正中心。
 * 小怪整窝死光后过一阵会在老地方重生（见 stepMonsterRespawn）；首领不重生。
 * AI：待机 → 发现玩家就追着打 → 追出太远就放弃、跑回家并回满血。
 */
import {
  DT,
  FIGHTER_RADIUS,
  MAP_RADIUS,
  MONSTER_AGGRO_RADIUS,
  MONSTER_ATTACK_RANGE,
  MONSTER_LEASH_RADIUS,
  MONSTER_RESPAWN_CLEAR_RADIUS,
  MONSTER_RESPAWN_EDGE_MARGIN,
  MONSTER_TIERS,
  TICKS_PER_SECOND,
} from './config.ts';
import { hurtFighter, rollDamage } from './damage.ts';
import { clampToMap, resolveObstacles } from './movement.ts';
import { nextFloat, nextRange } from './rng.ts';
import type { MatchState, Monster } from './types.ts';

/**
 * 每档怪物一窝最多几只（下标 = 档位 - 1）。真正每一窝几只看 MONSTER_TIERS[档].campSizes（循环取用）。
 */
export const CAMP_SIZES: readonly number[] = MONSTER_TIERS.map((cfg) => Math.max(...cfg.campSizes));
/** 怪物窝离出生点至少这么远（米），避免一出生就被怪围住。 */
const CAMP_SPAWN_CLEARANCE = 24;
/** 两个窝的中心至少隔这么远（米）。 */
const CAMP_MIN_SPACING = 16;
/** 回家路上的移速倍率和每秒回血比例。 */
const RETURN_SPEED_MULTIPLIER = 1.6;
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

/** 开局生成全部怪物（用对局的种子随机数）。 */
export function spawnMonsters(state: MatchState): void {
  const monsters = state.monsters;
  const spawnPoints = state.map.spawnPoints;
  const campXs: number[] = [];
  const campZs: number[] = [];

  for (let t = 0; t < MONSTER_TIERS.length; t++) {
    const cfg = MONSTER_TIERS[t]!;
    const campMembers = TIER_CAMP_MEMBERS[t]!;
    const campCount = campMembers.length;
    const phase = nextFloat(state) * Math.PI * 2;
    for (let c = 0; c < campCount; c++) {
      // 选窝的中心：角度按窝数均分再加抖动（分布均匀），半径在本档环带里随机。
      let cx = 0;
      let cz = 0;
      if (cfg.ringOuter > 0) {
        for (let attempt = 0; attempt < 40; attempt++) {
          const angle = phase + ((c + nextFloat(state)) / campCount) * Math.PI * 2;
          const inner = cfg.ringInner * MAP_RADIUS;
          const outer = Math.min(cfg.ringOuter * MAP_RADIUS, MAP_RADIUS - 8);
          const dist = Math.sqrt(nextRange(state, inner * inner, outer * outer));
          cx = Math.sin(angle) * dist;
          cz = Math.cos(angle) * dist;
          let ok = true;
          for (let s = 0; s < spawnPoints.length && ok; s++) {
            const sp = spawnPoints[s]!;
            if (Math.hypot(cx - sp.x, cz - sp.z) < CAMP_SPAWN_CLEARANCE) ok = false;
          }
          for (let k = 0; k < campXs.length && ok; k++) {
            if (Math.hypot(cx - campXs[k]!, cz - campZs[k]!) < CAMP_MIN_SPACING) ok = false;
          }
          if (ok) break;
        }
      }
      campXs.push(cx);
      campZs.push(cz);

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

/** 追击中的怪不和别的怪叠在一起（只挪自己）。 */
function separateFromMonsters(state: MatchState, m: Monster): void {
  const monsters = state.monsters;
  for (let i = 0; i < monsters.length; i++) {
    const o = monsters[i]!;
    if (o === m || !o.alive) continue;
    const min = m.radius + o.radius;
    const dx = m.x - o.x;
    const dz = m.z - o.z;
    if (dx > min || dx < -min || dz > min || dz < -min) continue;
    const d2 = dx * dx + dz * dz;
    if (d2 >= min * min) continue;
    if (d2 > 1e-12) {
      const d = Math.sqrt(d2);
      // 只挤开一半，两只怪各自处理时会逐渐分开，不会抖。
      const k = ((min - d) * 0.5) / d;
      m.x += dx * k;
      m.z += dz * k;
    } else {
      m.x += min * 0.5;
    }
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
    // 窝已经在（或马上要在）毒圈外了：不再重生。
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
    }
  }
}

/** 所有怪物走一步：索敌、追击、攻击、脱战回家。 */
export function stepMonsters(state: MatchState): void {
  const monsters = state.monsters;
  const fighters = state.fighters;
  const tick = state.tick;
  const aggro2 = MONSTER_AGGRO_RADIUS * MONSTER_AGGRO_RADIUS;
  const leash2 = MONSTER_LEASH_RADIUS * MONSTER_LEASH_RADIUS;

  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i]!;
    if (!m.alive) continue;
    if (m.attackCdTicks > 0) m.attackCdTicks--;
    m.moveSpeed = 0;

    if (m.returning) {
      // 回家：走直线、无视障碍（保证一定回得去），路上快速回血，到家回满。
      m.hp += (m.maxHp * RETURN_HEAL_PERCENT_PER_SECOND * DT) / 100;
      if (m.hp > m.maxHp) m.hp = m.maxHp;
      const dx = m.homeX - m.x;
      const dz = m.homeZ - m.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      const step = m.speed * RETURN_SPEED_MULTIPLIER * DT;
      if (d <= step) {
        m.x = m.homeX;
        m.z = m.homeZ;
        m.returning = false;
        m.hp = m.maxHp;
      } else {
        m.x += (dx / d) * step;
        m.z += (dz / d) * step;
        m.yaw = Math.atan2(dx, dz);
        m.moveSpeed = m.speed * RETURN_SPEED_MULTIPLIER;
      }
      continue;
    }

    if (m.targetFighterId < 0) {
      // 待机：找警戒范围内最近的活人。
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
      m.moveSpeed = Math.hypot(m.x - ox, m.z - oz) * TICKS_PER_SECOND;
    }
    // 目标冲刺免疫时不出手（留着这一下）。
    if (d <= reach && m.attackCdTicks === 0 && target.dashTicks === 0) {
      const cfg = MONSTER_TIERS[m.tier - 1]!;
      m.attackCdTicks = Math.round(cfg.attackIntervalSeconds * TICKS_PER_SECOND);
      m.lastAttackTick = tick;
      const dmg = rollDamage(state, m.atk, target.stats.def);
      state.events.push({
        type: 'attack', attackerKind: 'monster', attackerId: m.id,
        targetKind: 'fighter', targetId: target.id, damage: dmg, x: target.x, z: target.z, skill: false,
      });
      hurtFighter(state, target, dmg, 'monster', m.id);
      if (state.phase !== 'running') return;
    }
  }
}

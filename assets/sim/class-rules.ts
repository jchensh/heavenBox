/**
 * 职业规则里会改状态的那一半：治疗和护盾、战意、空格充能、前摇与放出、四个职业的机制。
 * 完整规矩见 CONTRACT-CLASSES.md；纯判断在 classes.ts，数值全在 config.ts。
 * 没有职业的人（classId === null）走到这里的每个函数都等于什么都没做，也不消耗随机数。
 */
import { nextCast, skillConfig, skillReaches, ultUnlocked } from './classes.ts';
import {
  CLASS_IDS,
  CLASS_MECHANICS,
  CLASS_SYSTEM,
  CLASSES,
  type ClassSkillConfig,
  CRIT_DAMAGE_MULTIPLIER,
  DT,
  FIGHTER_HOSTILE_SECONDS,
  FIGHTER_RADIUS,
  SKILL_DASH,
  TICKS_PER_SECOND,
} from './config.ts';
import { isMonsterGridFresh, monsterGridMaxRadius, monsterQuery, queryMonstersNear } from './monster-grid.ts';
import { fighterHitsFighter, fighterHitsMonster, HIT_BASIC, HIT_COMBO, HIT_COUNTER, HIT_SKILL, type HitKind } from './strike.ts';
import type { ClassId, ClassProc, Fighter, MatchState } from './types.ts';

const toTicks = (seconds: number): number => Math.round(seconds * TICKS_PER_SECOND);

const { opening: OPENING, blood: BLOOD, gust: GUST, riposte: RIPOSTE } = CLASS_MECHANICS;
const OPENING_KEEP_TICKS = toTicks(OPENING.keepSeconds);
const STEP_CRIT_TICKS = toTicks(OPENING.stepSeconds);
const STEP_EVADE_TICKS = toTicks(RIPOSTE.stepSeconds);
const RIPOSTE_TICKS = toTicks(RIPOSTE.seconds);
const SHIELD_KEEP_TICKS = toTicks(BLOOD.shieldKeepSeconds);
const SKIM_TICKS = toTicks(GUST.skimSeconds);
const FOE_TICKS = toTicks(FIGHTER_HOSTILE_SECONDS);
const TIDE = CLASSES.bloodpact.ult;
const TIDE_STEP_TICKS = toTicks(TIDE.tickSeconds);

// ───────────────────────── 治疗、护盾 ─────────────────────────

/** 一切治疗都走这里（中了重创打折），返回实际回了多少生命。toShield = 溢出的部分变成护盾（只有吸血给）。 */
export function healFighter(f: Fighter, amount: number, toShield = false): number {
  if (f.cls.woundTicks > 0) amount *= CLASS_SYSTEM.woundHealFactor;
  if (!(amount > 0)) return 0;
  const missing = f.stats.maxHp - f.hp;
  const healed = amount < missing ? amount : missing > 0 ? missing : 0;
  f.hp += healed;
  if (toShield && amount > healed) {
    const cap = shieldCap(f);
    const shield = f.cls.shield + amount - healed;
    if (cap > 0) f.cls.shield = shield < cap ? shield : cap;
  }
  return healed;
}

/** 护盾现在最多能有多少（生命值）；不是血契、流派没成型为 0。 */
export function shieldCap(f: Fighter): number {
  return f.classId === 'bloodpact' ? f.stats.maxHp * BLOOD.shieldFraction[f.cls.tier] : 0;
}

/** 护盾先替生命挨打，返回剩下多少要扣生命。 */
export function absorbWithShield(f: Fighter, amount: number): number {
  const shield = f.cls.shield;
  if (shield <= 0) return amount;
  const used = amount < shield ? amount : shield;
  f.cls.shield = shield - used;
  return amount - used;
}

/** 这个人这一下吸血的比例（血债：残血时更高，可以超过词条上限）。 */
export function lifestealOf(f: Fighter): number {
  const ls = f.stats.lifesteal;
  if (f.classId !== 'bloodpact' || f.hp >= f.stats.maxHp * BLOOD.debtHpFraction) return ls;
  const boosted = ls * BLOOD.debtFactor;
  return boosted < BLOOD.debtCap ? boosted : BLOOD.debtCap;
}

// ───────────────────────── 战意 ─────────────────────────

/** 加战意（大招还没解锁、已经满了都不加）；攒满的那一步发 ult-ready。 */
export function gainFury(state: MatchState, f: Fighter, points: number): void {
  const s = f.cls;
  if (!f.alive || !(points > 0) || !ultUnlocked(f) || s.fury >= CLASS_SYSTEM.furyMax) return;
  s.fury += f.realmLevel >= CLASS_SYSTEM.furyFastRealmLevel ? points * CLASS_SYSTEM.furyFastFactor : points;
  if (s.fury < CLASS_SYSTEM.furyMax) return;
  s.fury = CLASS_SYSTEM.furyMax;
  state.events.push({ type: 'ult-ready', fighterId: f.id });
}

// ───────────────────────── 空格 ─────────────────────────

interface DashSpec {
  readonly ticks: number;
  /** 每一步冲多少米。 */
  readonly step: number;
  readonly cooldownTicks: number;
}
function dashSpec(c: { readonly durationSeconds: number; readonly distance: number; readonly cooldownSeconds: number }): DashSpec {
  const ticks = toTicks(c.durationSeconds);
  return { ticks, step: c.distance / ticks, cooldownTicks: toTicks(c.cooldownSeconds) };
}
const PLAIN_DASH = dashSpec(SKILL_DASH);
const CLASS_DASH = Object.fromEntries(CLASS_IDS.map((id) => [id, dashSpec(CLASSES[id].dash)])) as Record<ClassId, DashSpec>;

/** 发动冲刺：朝 (dx, dz)（已归一化），用掉一次空格。能不能冲由调用方判断。 */
export function startDash(f: Fighter, dx: number, dz: number): void {
  const spec = f.classId === null ? PLAIN_DASH : CLASS_DASH[f.classId];
  f.dashDx = dx * spec.step;
  f.dashDz = dz * spec.step;
  f.dashTicks = spec.ticks;
  if (f.classId === null) {
    f.skillCdTicks[0] = spec.cooldownTicks;
    return;
  }
  const s = f.cls;
  s.dashTouched.length = 0;
  s.dashCharges--;
  if (s.dashRechargeTicks === 0) s.dashRechargeTicks = spec.cooldownTicks;
  f.skillCdTicks[0] = s.dashCharges > 0 ? 0 : s.dashRechargeTicks;
}

/** 空格充能往前走 ticks 步；skillCdTicks[0] 始终是“还要几步才能用”。 */
function rechargeDash(f: Fighter, classId: ClassId, ticks: number): void {
  const s = f.cls;
  if (s.dashRechargeTicks > ticks) s.dashRechargeTicks -= ticks;
  else if (s.dashRechargeTicks > 0) {
    s.dashCharges++;
    s.dashRechargeTicks = s.dashCharges < CLASSES[classId].dash.charges ? CLASS_DASH[classId].cooldownTicks : 0;
  }
  f.skillCdTicks[0] = s.dashCharges > 0 ? 0 : s.dashRechargeTicks;
}

/** 冲刺结束的那一步：压步 / 雾步的窗口从这里开始。 */
export function landDash(f: Fighter): void {
  if (f.classId === 'cleaver') f.cls.sureCritTicks = STEP_CRIT_TICKS;
  else if (f.classId === 'mist') f.cls.evadeTicks = STEP_EVADE_TICKS;
}

/** 血影冲：这一步从 (ox, oz) 冲到现在的位置，身体碰到的活人 / 活怪每个回一次血。 */
export function stepBloodDash(state: MatchState, f: Fighter, ox: number, oz: number): void {
  const touched = f.cls.dashTouched;
  if (touched.length >= BLOOD.dashHealMax) return;
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o !== f && o.alive) touchInDash(f, -1 - i, o.x, o.z, FIGHTER_RADIUS, ox, oz);
  }
  const count = findMonsters(state, f.x, f.z, FIGHTER_RADIUS + Math.hypot(f.x - ox, f.z - oz));
  for (let k = 0; k < count; k++) {
    const m = state.monsters[monsterAt(k)]!;
    if (m.alive) touchInDash(f, m.id, m.x, m.z, m.radius, ox, oz);
  }
}

function touchInDash(f: Fighter, key: number, x: number, z: number, radius: number, ox: number, oz: number): void {
  const touched = f.cls.dashTouched;
  if (touched.length >= BLOOD.dashHealMax) return;
  // 目标圆心到这一步那条线段的距离。
  const sx = f.x - ox;
  const sz = f.z - oz;
  const len2 = sx * sx + sz * sz;
  let t = len2 > 0 ? ((x - ox) * sx + (z - oz) * sz) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = x - ox - sx * t;
  const dz = z - oz - sz * t;
  const reach = FIGHTER_RADIUS + radius;
  if (dx * dx + dz * dz > reach * reach || touched.includes(key)) return;
  touched.push(key);
  healFighter(f, f.stats.maxHp * BLOOD.dashHealFraction);
}

// ───────────────────────── 附近的怪 ─────────────────────────

let usingGrid = false;
/** 找圆心可能在 reach + 自己半径 以内的怪，返回个数，用 monsterAt(k) 取 id（从小到大）；没有这一步的网格就是全表。只多不少，要自己再量一遍。 */
function findMonsters(state: MatchState, x: number, z: number, reach: number): number {
  usingGrid = isMonsterGridFresh(state);
  return usingGrid ? queryMonstersNear(x, z, reach + monsterGridMaxRadius()) : state.monsters.length;
}
function monsterAt(k: number): number {
  return usingGrid ? monsterQuery[k]! : k;
}

// ───────────────────────── 每步开头的倒数 ─────────────────────────

/** 职业状态的倒数（每步开头，和别的冷却一起）。前摇不在这里减：它在“玩家出手”时倒数，数到 0 当场放。 */
export function tickClassState(state: MatchState, f: Fighter): void {
  const s = f.cls;
  // 重创和减速谁都可能中，不看自己有没有职业。
  if (s.woundTicks > 0) s.woundTicks--;
  if (s.slowTicks > 0 && --s.slowTicks === 0) s.slowFraction = 0;
  if (f.classId === null) return;
  if (s.sureCritTicks > 0) s.sureCritTicks--;
  if (s.tideTicks > 0) s.tideTicks--;
  if (s.galeTicks > 0) s.galeTicks--;
  if (s.riposteTicks > 0) s.riposteTicks--;
  if (s.evadeTicks > 0) s.evadeTicks--;
  if (s.mistTicks > 0) s.mistTicks--;
  if (s.openingKind !== 'none' && state.tick - s.openingTick > OPENING_KEEP_TICKS) resetOpening(f);
  rechargeDash(f, f.classId, 1);
  if (s.shield > 0) {
    // 换了装备上限可能变低；脱战一会儿以后慢慢掉光。
    const cap = shieldCap(f);
    let left = s.shield < cap ? s.shield : cap;
    if (state.tick - f.lastCombatTick >= SHIELD_KEEP_TICKS) left -= cap * BLOOD.shieldDecayPerSecond * DT;
    s.shield = left > 0 ? left : 0;
  }
}

/** 死了：取消前摇，战意、护盾和各种持续状态清零。 */
export function clearClassOnDeath(state: MatchState, f: Fighter): void {
  cancelCast(state, f);
  const s = f.cls;
  s.fury = 0;
  s.shield = 0;
  s.sureCritTicks = s.tideTicks = s.galeTicks = s.riposteTicks = s.evadeTicks = s.mistTicks = s.woundTicks = s.slowTicks = 0;
  s.gust = 0;
  s.slowFraction = 0;
  resetOpening(f);
}

// ───────────────────────── 前摇与放出 ─────────────────────────

/** 正在掠风斩的位移里（放出来之后的 skimSeconds 秒）：不能普攻、不能再按键、从人和怪中间穿过去，但不免疫伤害。 */
export function isSkimming(f: Fighter, tick: number): boolean {
  return f.cls.lastSkill === 'skim' && tick - f.cls.lastSkillTick <= SKIM_TICKS && f.stunTicks === 0;
}

/** 前摇或掠风斩位移中：空格、Q、F 都无效，也不普攻。 */
export function isCastBusy(f: Fighter, tick: number): boolean {
  return f.cls.cast !== null || isSkimming(f, tick);
}

/** 按了 Q：能放就开始前摇，方向当场锁死（有普攻目标朝目标，没有就朝面向——走动时面向就是移动方向）。 */
export function beginCast(state: MatchState, f: Fighter): void {
  const cfg = isCastBusy(f, state.tick) ? null : nextCast(f);
  if (cfg === null) return;
  const target = f.targetKind === 'fighter' ? state.fighters[f.targetId]! : f.targetKind === 'monster' ? state.monsters[f.targetId]! : null;
  if (target !== null && (target.x !== f.x || target.z !== f.z)) f.yaw = Math.atan2(target.x - f.x, target.z - f.z);
  const dirX = Math.sin(f.yaw);
  const dirZ = Math.cos(f.yaw);
  const ticks = toTicks(cfg.windupSeconds);
  f.cls.cast = { skill: cfg.id, ult: cfg.ult, dirX, dirZ, ticks, totalTicks: ticks };
  if (!cfg.ult) f.skillCdTicks[1] = toTicks(cfg.cooldownSeconds);
  state.events.push({ type: 'cast-start', fighterId: f.id, skill: cfg.id, ult: cfg.ult, x: f.x, z: f.z, dirX, dirZ, seconds: cfg.windupSeconds });
}

/** 前摇倒数一步，数到 0 就放出来。返回 true = 这一步放了（目标可能死了，要重新选）。 */
export function stepCast(state: MatchState, f: Fighter): boolean {
  const s = f.cls;
  const cast = s.cast;
  if (cast === null || --cast.ticks > 0) return false;
  const cfg = skillConfig(cast.skill);
  const { dirX, dirZ, ult } = cast;
  s.cast = null;
  s.lastSkill = cfg.id;
  s.lastSkillTick = f.lastWhirlwindTick = f.lastAttackTick = f.lastCombatTick = state.tick;
  if (ult) s.fury = 0;
  state.events.push({ type: 'cast-release', fighterId: f.id, skill: cfg.id, ult, x: f.x, z: f.z, dirX, dirZ });
  // 持续型的大招只是给自己加一个状态。
  if (cfg.id === 'long-gale') s.galeTicks = toTicks(cfg.durationSeconds);
  else if (cfg.id === 'thousand-mist') s.mistTicks = toTicks(cfg.durationSeconds);
  else if (cfg.id === 'crimson-tide') {
    s.tideTicks = toTicks(cfg.durationSeconds);
    stepTide(state, f);
  }
  if (cfg.durationSeconds > 0) return true;
  if (cfg.id === 'whirl') state.events.push({ type: 'whirlwind', fighterId: f.id, x: f.x, z: f.z });
  const hits = sweep(state, f, cfg, dirX, dirZ);
  if (cfg.shape.kind === 'rush') {
    // 从下一步的移动开始掠过去（movement.ts），一共 SKIM_TICKS 步。
    f.dashDx = (dirX * cfg.shape.length) / SKIM_TICKS;
    f.dashDz = (dirZ * cfg.shape.length) / SKIM_TICKS;
    if (hits > 0) addGust(f, GUST.skimLayers);
  }
  return true;
}

/** 赤潮：第一下在放出来的那一步，之后每 tickSeconds 一下。它是绕着人转的圈，被晕、开着搜刮窗口也照样割。 */
export function stepTide(state: MatchState, f: Fighter): void {
  if (f.cls.tideTicks === 0 || f.cls.tideTicks % TIDE_STEP_TICKS !== 0) return;
  f.cls.tideHitTick = state.tick;
  sweep(state, f, TIDE, 0, 1);
}

/** f 是不是正在打 o：最近 FIGHTER_HOSTILE_SECONDS 秒里用普攻朝他出过手（技能打中正在打的人会续上，顺带扫到的路人不算）。 */
export function isMyFoe(f: Fighter, o: Fighter, tick: number): boolean {
  return f.cls.foeId === o.id && tick - f.cls.foeTick <= FOE_TICKS;
}

/** 从 f 现在的位置朝 (dirX, dirZ) 放 cfg 这个技能：够得着的玩家和怪各打一下，返回打中了几个。冲刺中的玩家打不到，算他躲开一次。 */
function sweep(state: MatchState, f: Fighter, cfg: ClassSkillConfig, dirX: number, dirZ: number): number {
  let hits = 0;
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const o = fighters[i]!;
    if (o === f || !o.alive || !skillReaches(cfg, f.x, f.z, dirX, dirZ, o.x, o.z, FIGHTER_RADIUS)) continue;
    if (o.dashTicks > 0) {
      onDodged(o);
      continue;
    }
    hits++;
    if (isMyFoe(f, o, state.tick)) f.cls.foeTick = state.tick;
    fighterHitsFighter(state, f, o, HIT_SKILL, cfg);
    if (state.phase !== 'running') return hits;
  }
  const shape = cfg.shape;
  const reach = shape.kind === 'self' ? 0 : shape.kind === 'circle' || shape.kind === 'fan' ? shape.radius : Math.hypot(shape.length, shape.width / 2);
  const count = findMonsters(state, f.x, f.z, reach);
  for (let k = 0; k < count; k++) {
    const m = state.monsters[monsterAt(k)]!;
    if (!m.alive || !skillReaches(cfg, f.x, f.z, dirX, dirZ, m.x, m.z, m.radius)) continue;
    hits++;
    fighterHitsMonster(state, f, m, HIT_SKILL, cfg);
  }
  return hits;
}

/** 前摇被打断（被晕、死了）：大招留下一部分战意，Q 退一部分冷却。没在前摇什么都不做。 */
export function cancelCast(state: MatchState, f: Fighter): void {
  const cast = f.cls.cast;
  if (cast === null) return;
  f.cls.cast = null;
  if (cast.ult) f.cls.fury *= CLASS_SYSTEM.cancelFuryKeep;
  else f.skillCdTicks[1] = Math.round(f.skillCdTicks[1] * CLASS_SYSTEM.cancelCooldownFactor);
  state.events.push({ type: 'cast-cancel', fighterId: f.id, skill: cast.skill, ult: cast.ult });
}

/** 一个技能放一次一共打几下（持续型的每一跳算一下）：玩家打玩家的伤害封顶要按它平分。 */
export function skillHitCount(cfg: ClassSkillConfig): number {
  return cfg.tickSeconds > 0 ? Math.round(cfg.durationSeconds / cfg.tickSeconds) : 1;
}

/** 技能打中玩家以后的重创 / 减速：重复中 = 重新计时，减速取更狠的那个。 */
export function applySkillDebuffs(t: Fighter, cfg: ClassSkillConfig): void {
  const s = t.cls;
  if (cfg.woundSeconds > 0) s.woundTicks = Math.max(s.woundTicks, toTicks(cfg.woundSeconds));
  if (cfg.slowSeconds > 0) {
    s.slowTicks = Math.max(s.slowTicks, toTicks(cfg.slowSeconds));
    s.slowFraction = Math.max(s.slowFraction, cfg.slowFraction);
  }
}

// ───────────────────────── 普攻上的职业机制 ─────────────────────────

/** 这一下普攻带不带蓄好的加成：逐风的满层风势 / 雾影的反隙。带着的都不能被闪避属性和雾步躲掉。 */
export function readyBoost(a: Fighter, kind: HitKind): 'gust' | 'riposte' | null {
  if (kind !== HIT_BASIC) return null;
  if (a.classId === 'gale' && a.cls.gust >= GUST.layers) return 'gust';
  if (a.classId === 'mist' && a.cls.riposteTicks > 0) return 'riposte';
  return null;
}

/** 加成的伤害倍数。 */
export function boostMultiplier(a: Fighter, boost: 'gust' | 'riposte' | null): number {
  return boost === null ? 1 : boost === 'gust' ? GUST.damageMultiplier : RIPOSTE.damageMultiplier[a.cls.tier];
}

/** 长风期间：普攻和连击都躲不掉，而且普攻以后必定连击。 */
export function inLongGale(a: Fighter): boolean {
  return a.cls.galeTicks > 0;
}

/** 机制打出来了：发 class-proc，用掉风势 / 反隙。(x, z) = 目标的位置。只在这一下真的打中时才调：落空的不算用掉。 */
export function fireProc(state: MatchState, a: Fighter, proc: ClassProc, x: number, z: number): void {
  if (proc === 'gust') a.cls.gust = GUST.keepLayers[a.cls.tier];
  else if (proc === 'riposte') a.cls.riposteTicks = 0;
  state.events.push({ type: 'class-proc', fighterId: a.id, proc, x, z });
}

/** 裁锋：这一下打中了，数破绽；返回 true = 必暴（数满了，或者压步刚落地）。 */
export function countOpening(a: Fighter, kind: HitKind, targetKind: 'fighter' | 'monster', targetId: number, tick: number): boolean {
  if (a.classId !== 'cleaver' || (kind !== HIT_BASIC && kind !== HIT_COMBO)) return false;
  const s = a.cls;
  const same = s.openingKind === targetKind && s.openingId === targetId;
  if (kind === HIT_BASIC && s.sureCritTicks > 0) {
    // 压步的必暴不动计数，但确实打中了：同一个目标的 3 秒重新算。
    s.sureCritTicks = 0;
    if (same) s.openingTick = tick;
    return true;
  }
  const before = same ? s.openingHits : 0;
  const full = before >= OPENING.hits - 1;
  s.openingKind = targetKind;
  s.openingId = targetId;
  s.openingHits = full ? 0 : before + 1;
  s.openingTick = tick;
  return full;
}

function resetOpening(f: Fighter): void {
  const s = f.cls;
  s.openingKind = 'none';
  s.openingId = -1;
  s.openingHits = 0;
  s.openingTick = -1;
}

/** 这一下暴击了：返回暴击倍数。裁锋的倍数看流派等级，二级起每次暴击让 Q 的冷却少一点。 */
export function landCrit(a: Fighter): number {
  if (a.classId !== 'cleaver') return CRIT_DAMAGE_MULTIPLIER;
  const refund = toTicks(OPENING.qRefundSeconds[a.cls.tier]);
  a.skillCdTicks[1] = a.skillCdTicks[1] > refund ? a.skillCdTicks[1] - refund : 0;
  return OPENING.critMultiplier[a.cls.tier];
}

/** 一下普攻 / 连击 / 反击 / 怪的攻击打到 t，是不是被职业机制直接躲掉：千雾什么都躲（压过必中），雾步躲一次但躲不掉必中的和反击。 */
export function evadeByClass(t: Fighter, kind: HitKind, sureHit: boolean): boolean {
  if (t.cls.mistTicks > 0) return true;
  if (t.cls.evadeTicks === 0 || sureHit || kind === HIT_COUNTER) return false;
  t.cls.evadeTicks = 0;
  return true;
}

/** t 躲开了一次攻击（普攻落空，或者冲刺中被技能扫到）：雾影得到反隙，一级起空格的冷却也少一点。 */
export function onDodged(t: Fighter): void {
  if (t.classId !== 'mist') return;
  t.cls.riposteTicks = RIPOSTE_TICKS;
  const refund = toTicks(RIPOSTE.dashRefundSeconds[t.cls.tier]);
  if (refund > 0) rechargeDash(t, 'mist', refund);
}

/** 逐风加风势（层数带小数，满了不再加）。 */
function addGust(f: Fighter, layers: number): void {
  const g = f.cls.gust + layers;
  f.cls.gust = g < GUST.layers ? g : GUST.layers;
}

/** 逐风靠自己跑动攒风势：distance = 这一步实际走了多少米（冲刺和掠风斩的位移不算）。 */
export function gainGust(f: Fighter, distance: number): void {
  if (f.classId === 'gale') addGust(f, (distance / GUST.metersPerLayer) * GUST.gainFactor[f.cls.tier]);
}

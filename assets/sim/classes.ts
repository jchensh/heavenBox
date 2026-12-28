/**
 * 职业的纯函数（查表、判断、几何）。规则层、AI、画面层、HUD 都用这一份，免得四处各算一遍、对不上。
 * 都不改状态、不消耗对局的随机数。会改状态的职业规则在 class-rules.ts。
 */
import {
  CLASS_IDS,
  CLASS_MECHANICS,
  CLASS_SYSTEM,
  CLASSES,
  type ClassConfig,
  type ClassSkillConfig,
} from './config.ts';
import { nextInt, seedToState } from './rng.ts';
import type { ClassId, ClassSkillId, ClassState, Fighter, Item, Stats, StyleTier } from './types.ts';

/** 分职业用的种子偏移：和对局本身的随机数错开，这样有没有职业，同一个种子的地图和怪都一样。 */
const CLASS_SEED_SALT = 0x51a55e5;

/** 这个人的职业配置；没有职业为 null。 */
export function classOf(f: Pick<Fighter, 'classId'>): ClassConfig | null {
  return f.classId === null ? null : CLASSES[f.classId];
}

const SKILL_TABLE = new Map<ClassSkillId, ClassSkillConfig>();
for (const id of CLASS_IDS) {
  SKILL_TABLE.set(CLASSES[id].q.id, CLASSES[id].q);
  SKILL_TABLE.set(CLASSES[id].ult.id, CLASSES[id].ult);
}
/** 某个技能的配置。 */
export function skillConfig(id: ClassSkillId): ClassSkillConfig {
  return SKILL_TABLE.get(id)!;
}

/** 一份全新的职业状态（没有职业的人也有一份，全是初始值）。 */
export function emptyClassState(classId: ClassId | null): ClassState {
  return {
    tier: 0, fury: 0, cast: null,
    dashCharges: classId === null ? 1 : CLASSES[classId].dash.charges, dashRechargeTicks: 0, dashTouched: [],
    lastSkill: '', lastSkillTick: -1,
    openingKind: 'none', openingId: -1, openingHits: 0, openingTick: -1, sureCritTicks: 0,
    shield: 0, tideTicks: 0, gust: 0, galeTicks: 0, riposteTicks: 0, evadeTicks: 0, mistTicks: 0,
    woundTicks: 0, slowTicks: 0, slowFraction: 0, tideHitTick: -1, foeId: -1, foeTick: -1,
  };
}

/** 主词条过了几道门槛。没有职业恒为 0。 */
export function styleTier(stats: Stats, classId: ClassId | null): StyleTier {
  if (classId === null) return 0;
  const c = CLASSES[classId];
  const v = stats[c.mainAffix];
  return v >= c.tierAt[1] ? 2 : v >= c.tierAt[0] ? 1 : 0;
}

/**
 * 给一局的 count 个人分职业。picks[i] = 第 i 个人自己选的（null / 没有 = 没选）。
 * 先满足自己选的，其余名额洗牌后按 id 顺序发：每个职业最多 CLASS_SYSTEM.perMatch 个（自己选的已经超了就不再往里分）。
 */
export function assignClasses(seed: number, count: number, picks: readonly (ClassId | null | undefined)[] = []): ClassId[] {
  const left = new Map<ClassId, number>(CLASS_IDS.map((id) => [id, CLASS_SYSTEM.perMatch]));
  const out: (ClassId | null)[] = [];
  for (let i = 0; i < count; i++) {
    const pick = picks[i] ?? null;
    out.push(pick);
    if (pick !== null) left.set(pick, left.get(pick)! - 1);
  }
  const pool: ClassId[] = [];
  for (const id of CLASS_IDS) for (let k = left.get(id)!; k > 0; k--) pool.push(id);
  // 人比名额多（以后开更多人的局）：一轮一轮地补。
  let missing = 0;
  for (const c of out) if (c === null) missing++;
  for (let k = 0; pool.length < missing; k++) pool.push(CLASS_IDS[k % CLASS_IDS.length]!);
  const rng = { rngState: seedToState((seed ^ CLASS_SEED_SALT) >>> 0) };
  for (let i = pool.length - 1; i > 0; i--) {
    const j = nextInt(rng, i + 1);
    const tmp = pool[i]!;
    pool[i] = pool[j]!;
    pool[j] = tmp;
  }
  let next = 0;
  return out.map((c) => c ?? pool[next++]!);
}

/** 大招解锁了没有（有职业、阶位够）。 */
export function ultUnlocked(f: Pick<Fighter, 'classId' | 'realmLevel'>): boolean {
  return f.classId !== null && f.realmLevel >= CLASS_SYSTEM.ultRealmLevel;
}

/** 战意满了，现在按 Q 放出来的是大招。 */
export function ultReady(f: Pick<Fighter, 'classId' | 'realmLevel' | 'cls'>): boolean {
  return ultUnlocked(f) && f.cls.fury >= CLASS_SYSTEM.furyMax;
}

/** 现在按 Q 会放哪个技能：战意满了是大招（不看 Q 的冷却），否则 Q 冷却好了是 Q；都不行、正在前摇、没有职业为 null。 */
export function nextCast(f: Pick<Fighter, 'classId' | 'realmLevel' | 'cls' | 'skillCdTicks'>): ClassSkillConfig | null {
  const c = classOf(f);
  if (c === null || f.cls.cast !== null) return null;
  if (ultReady(f)) return c.ult;
  return f.skillCdTicks[1] === 0 ? c.q : null;
}

/** 这一步实际的移速（米/秒）：stats.speed 乘上减速、长风、赤潮、前摇。冲刺和掠风斩的位移不看它。 */
export function effectiveSpeed(f: Pick<Fighter, 'stats' | 'cls'>): number {
  const s = f.cls;
  let v = f.stats.speed;
  if (s.slowTicks > 0) v *= 1 - s.slowFraction;
  if (s.galeTicks > 0) v *= CLASS_MECHANICS.gust.galeSpeedFactor;
  if (s.tideTicks > 0) v *= CLASS_MECHANICS.blood.tideSpeedFactor;
  if (s.cast !== null) v *= skillConfig(s.cast.skill).windupMoveFactor;
  return v;
}

/**
 * 技能从 (x, z) 朝 (dirX, dirZ)（已归一化）放出来，打不打得到圆心在 (tx, tz)、半径 radius 的目标。
 * self 类恒为 false；rush 按整条路径算。预警画多大、AI 往哪躲、规则打中谁都用它。
 */
export function skillReaches(cfg: Pick<ClassSkillConfig, 'shape'>, x: number, z: number, dirX: number, dirZ: number, tx: number, tz: number, radius: number): boolean {
  const s = cfg.shape;
  const dx = tx - x;
  const dz = tz - z;
  if (s.kind === 'self') return false;
  if (s.kind === 'circle') {
    const r = s.radius + radius;
    return dx * dx + dz * dz <= r * r;
  }
  if (s.kind === 'fan') {
    const r = s.radius + radius;
    const d2 = dx * dx + dz * dz;
    if (d2 > r * r) return false;
    const d = Math.sqrt(d2);
    if (d <= radius) return true;
    const along = (dx * dirX + dz * dirZ) / d;
    if (along >= Math.cos((s.halfAngleDegrees * Math.PI) / 180)) return true;
    // 圆心在扇形外：看离两条直边够不够近。
    for (let side = -1; side <= 1; side += 2) {
      const a = (side * s.halfAngleDegrees * Math.PI) / 180;
      const ex = dirX * Math.cos(a) + dirZ * Math.sin(a);
      const ez = dirZ * Math.cos(a) - dirX * Math.sin(a);
      let t = dx * ex + dz * ez;
      if (t < 0) t = 0;
      else if (t > s.radius) t = s.radius;
      const px = dx - ex * t;
      const pz = dz - ez * t;
      if (px * px + pz * pz <= radius * radius) return true;
    }
    return false;
  }
  // line / rush：长方形里离目标圆心最近的一点。
  const along = dx * dirX + dz * dirZ;
  const across = dx * dirZ - dz * dirX;
  const half = s.width / 2;
  const na = along < 0 ? 0 : along > s.length ? s.length : along;
  const nc = across < -half ? -half : across > half ? half : across;
  const ex = along - na;
  const ez = across - nc;
  return ex * ex + ez * ez <= radius * radius;
}

/** 这件装备带不带本职业的主词条（自动分解保护、界面标记用）。 */
export function hasMainAffix(item: Pick<Item, 'affixes'>, classId: ClassId | null): boolean {
  if (classId === null) return false;
  const kind = CLASSES[classId].mainAffix;
  for (let i = 0; i < item.affixes.length; i++) if (item.affixes[i]!.kind === kind) return true;
  return false;
}

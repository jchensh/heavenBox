/**
 * 展台第 16 档“职业”（?showcase=16）：看职业的预警、技能特效、机制提示和背饰。摆场地的事在 showcase.ts，这里管谁站哪、第几秒演什么。
 *   &spot=0～3  裁锋 / 血契 / 逐风 / 雾影：主角是这个职业，正前方（屏幕右边）站一个敌人、旁边三只怪，按固定节拍循环：
 *               空格 → Q 的前摇、放出 → 大招的前摇、放出、持续 → 机制触发（血契没有触发类的机制，换成一下吸血的暴击；雾影先落空、再反隙）；
 *   &spot=4     四个职业并排背对镜头站着，跑一会儿、转一圈：看背饰；
 *   &spot=5     一个敌人朝主角把四种 Q 的预警挨个放一遍；
 *   &spot=6     八个人围成一圈同时放大招（前摇是原速），收完再一起放 Q：看混在一起分不分得清、够不够省；
 *   &spot=7～18 把 0～3 搬到古林、废堡、王座的地面上演（每种地面四个）：看深浅不同的地面上清不清楚。
 * 逐风开大时绕着小圈跑（看风带往后倒和残影），雾影开大时敌人一直砍他（看分身替他挡）。
 *
 * 全是照着时间表直接改这一局的状态（cls.cast、…Ticks、lastSkill），再造几条假事件给特效看，不走职业的规则：规则改了数值，形状和时长从 config.ts 里跟着变。
 * 唯一不真实的是前摇的快慢：真的只有 0.2～0.6 秒，截图抓不到，这里放慢（SLOW_CAST / DRILL_CAST）；放出来以后都是原速。
 */
import { CLASS_IDS, CLASS_MECHANICS, CLASSES, type ClassSkillConfig, TICKS_PER_SECOND } from '../sim/config.ts';
import { emptyClassState, skillReaches } from '../sim/classes.ts';
import type { ClassId, ClassProc, ClassSkillId, Fighter, MatchState, Monster, SimEvent } from '../sim/types.ts';
import type { Station } from './showcase-spots.ts';

export const CLASS_DISTANCE = 26;
/** 几号站位看什么。 */
export const CLASS_LINEUP_SPOT = 4;
export const CLASS_DRILL_SPOT = 5;
export const CLASS_BRAWL_SPOT = 6;
/** 7 号起每四个换一种地面：环带 0 古林、2 废堡、3 王座（0～6 号都在 1 原野）。 */
const GROUNDS = [0, 2, 3] as const;
const GROUND_FROM = CLASS_BRAWL_SPOT + 1;
export const CLASS_SPOTS = GROUND_FROM + GROUNDS.length * CLASS_IDS.length;
/** 这个站位演的是 0～6 里的哪一种、在哪个环带的地面上。 */
export const classSpot = (spot: number): { readonly act: number; readonly ring: number } =>
  spot < GROUND_FROM || spot >= CLASS_SPOTS ? { act: spot, ring: 1 } : { act: (spot - GROUND_FROM) % CLASS_IDS.length, ring: GROUNDS[Math.floor((spot - GROUND_FROM) / CLASS_IDS.length)]! };
/** 前摇放慢几倍；挨个放预警那一站，不管哪个技能都固定这么多秒。 */
export const SLOW_CAST = 3;
export const DRILL_CAST = 1.8;
/** 单个职业的一轮（秒）：冲刺、Q、大招、机制触发各从第几秒开始。大招最长 = 放慢的前摇 1.8 + 持续 4，正好在机制触发之前收完。 */
const AT = { dash: 1, q: 3, ult: 6, proc: 12, riposte: 12.7 } as const;
export const CLASS_SECONDS = 14;
const DRILL_SECONDS = 3.2;
const LINEUP_SECONDS = 12;
const BRAWL_SECONDS = 9;
/** 八个人站的圈多大（米）；第几秒开始大招、开始 Q。 */
const BRAWL = { radius: 7.5, ult: 1, q: 6.8 } as const;
/** 逐风开大时绕的小圈多大（米）、跑多快；4 秒正好跑整圈数，回到原位。 */
const LAP = { radius: 2.2, laps: 2 } as const;
/** 雾影开大时敌人隔多少秒砍一刀。 */
const SWING_SECONDS = 0.45;
/** 敌人离主角多远；三只怪站在哪（往前、往旁边，米）；四个人并排的左右位置（屏幕坐标，0 是主角，镜头跟着他）。 */
const ENEMY_AHEAD = 3;
const MONSTERS_AT: readonly (readonly [number, number])[] = [[1.6, 2.2], [4.6, 1.7], [2.8, -2.4]];
const LINEUP: readonly number[] = [0, -2.7, 2.7, 5.4];
/** 三只怪的档位，和它们临时改成多少血（演的时候别被真打死）。 */
const MONSTER_TIER = [1, 2, 1] as const;
const MONSTER_HP = 1e6;

/** 一个技能在一轮里的时刻表（秒）。 */
interface SkillTimes {
  readonly cfg: ClassSkillConfig;
  readonly from: number;
  readonly release: number;
}
const times = (cfg: ClassSkillConfig, from: number, windup: number): SkillTimes => ({ cfg, from, release: from + windup });
/** 某个职业这一轮放的两个技能。 */
export const classSkillTimes = (id: ClassId): readonly SkillTimes[] =>
  [times(CLASSES[id].q, AT.q, CLASSES[id].q.windupSeconds * SLOW_CAST), times(CLASSES[id].ult, AT.ult, CLASSES[id].ult.windupSeconds * SLOW_CAST)];

/** 给人看的阶段名（换阶段时控制台留一行，截图才知道拍到的是哪一段）。 */
export function classStageName(id: ClassId, t: number): string {
  const [q, ult] = classSkillTimes(id), c = CLASSES[id];
  const stages: readonly (readonly [number, string])[] = [
    [0, '站着'], [AT.dash, `空格·${c.dash.name}`], [AT.q, `Q·${c.q.name}，前摇`], [q!.release, `Q·${c.q.name}，放出`], [AT.ult, `大招·${c.ult.name}，前摇`], [ult!.release, `大招·${c.ult.name}，放出`], [AT.proc, `机制·${c.passive.name}`],
  ];
  return stages.filter(([from]) => t >= from).at(-1)![1];
}

/** 主角在一轮的第 t 秒站在哪：离“敌人面前那个点”往前多少米。先从身后冲过来；掠风斩掠过去以后，放大招前回到原位。 */
export function classAhead(id: ClassId, t: number): number {
  const { dash, q } = CLASSES[id];
  if (t < AT.dash) return -dash.distance;
  if (t < AT.dash + dash.durationSeconds) return -dash.distance * (1 - (t - AT.dash) / dash.durationSeconds);
  const release = classSkillTimes(id)[0]!.release;
  if (q.shape.kind !== 'rush' || t < release || t >= AT.ult - 0.8) return 0;
  return q.shape.length * Math.min(1, (t - release) / CLASS_MECHANICS.gust.skimSeconds);
}

/** 让 f 正在前摇：还剩 left 秒、一共 total 秒。步数不低于 2：真规则每步减 1，到 0 会自己放出来，那样就放两遍了。 */
function setCast(f: Fighter, skill: ClassSkillId, ult: boolean, dirX: number, dirZ: number, left: number, total: number): void {
  f.cls.cast = { skill, ult, dirX, dirZ, ticks: Math.max(2, Math.round(left * TICKS_PER_SECOND)), totalTicks: Math.round(total * TICKS_PER_SECOND) };
}

export class ClassStage {
  /** 现在演到哪一段（给控制台）。 */
  name = '';
  private round = -1;
  private readonly monsters: readonly Monster[];
  private readonly cast: readonly Fighter[];

  constructor(private readonly at: Station, private readonly spot: number, state: MatchState, dress: (f: Fighter, rarity: number) => void) {
    const lineup = spot === CLASS_LINEUP_SPOT, drill = spot === CLASS_DRILL_SPOT, brawl = spot === CLASS_BRAWL_SPOT;
    this.cast = state.fighters.slice(0, lineup ? CLASS_IDS.length : brawl ? state.fighters.length : 2);
    this.cast.forEach((f, i) => {
      // 敌人的职业错开一个；并排那一站按顺序各一个。
      f.classId = lineup || brawl ? CLASS_IDS[i % CLASS_IDS.length]! : CLASS_IDS[(drill ? 1 - i : spot + i) % CLASS_IDS.length]!;
      f.cls = emptyClassState(f.classId);
      dress(f, i === 0 ? 5 : 3);
    });
    const taken = new Set<Monster>();
    this.monsters = lineup || drill || brawl ? [] : MONSTER_TIER.flatMap((tier) => {
      const m = state.monsters.find((each) => each.alive && each.tier === tier && !taken.has(each));
      if (m === undefined) return [];
      taken.add(m);
      m.maxHp = MONSTER_HP;
      return [m];
    });
  }

  /** 摆场地时留在台上的怪（别的都撤掉）。 */
  get props(): readonly Monster[] {
    return this.monsters;
  }

  /** 每个固定步（模拟走完之后）调一次：把台上的人摆成这一刻的样子，返回这一步该放的事件。 */
  step(state: MatchState): SimEvent[] {
    const long = this.spot === CLASS_LINEUP_SPOT ? LINEUP_SECONDS : this.spot === CLASS_DRILL_SPOT ? DRILL_SECONDS * CLASS_IDS.length : this.spot === CLASS_BRAWL_SPOT ? BRAWL_SECONDS : CLASS_SECONDS;
    if (this.round < 0 || state.tick - this.round >= long * TICKS_PER_SECOND) this.round = state.tick;
    const t = (state.tick - this.round) / TICKS_PER_SECOND;
    for (const f of this.cast) {
      Object.assign(f, { moveSpeed: 0, hp: f.stats.maxHp, stunTicks: 0, attackCdTicks: 30, dashTicks: 0 });
      Object.assign(f.cls, { cast: null, tideTicks: 0, galeTicks: 0, mistTicks: 0 });
    }
    if (this.spot === CLASS_LINEUP_SPOT) return this.lineup(t);
    if (this.spot === CLASS_BRAWL_SPOT) return this.brawl(state.tick, t);
    return this.spot === CLASS_DRILL_SPOT ? this.drill(state.tick, t) : this.solo(state.tick, t);
  }

  /** 第 at 秒是不是就在这一步。 */
  private now(tick: number, at: number): boolean {
    return tick === this.round + Math.round(at * TICKS_PER_SECOND);
  }

  private lineup(t: number): SimEvent[] {
    this.name = t < 3 ? '四个职业并排，背对镜头' : t < 6 ? '跑起来' : '转一圈';
    this.cast.forEach((f, i) => {
      f.x = this.at.x - LINEUP[i]!;
      f.z = this.at.z;
      f.yaw = Math.max(0, (t - 6) / (LINEUP_SECONDS - 6)) * Math.PI * 2;
      f.moveSpeed = t >= 3 && t < 6 ? 7 : 0;
    });
    return [];
  }

  private drill(tick: number, t: number): SimEvent[] {
    const turn = Math.floor(t / DRILL_SECONDS), id = CLASS_IDS[turn]!, [hero, enemy] = this.cast as [Fighter, Fighter];
    Object.assign(hero, { x: this.at.x, z: this.at.z, yaw: 0 });
    Object.assign(enemy, { x: this.at.x, z: this.at.z + 4, yaw: Math.PI });
    if (enemy.classId !== id) {
      enemy.classId = id;
      enemy.cls = emptyClassState(id);
    }
    this.name = `敌人朝你放 ${CLASSES[id].q.name}`;
    return this.play(tick, t, enemy, 0, -1, times(CLASSES[id].q, turn * DRILL_SECONDS + 0.4, DRILL_CAST), [hero]);
  }

  /** 八个人围成一圈、面朝圈心，同一刻开始大招，收完再同一刻放 Q。 */
  private brawl(tick: number, t: number): SimEvent[] {
    const events: SimEvent[] = [], n = this.cast.length;
    this.name = t < BRAWL.ult ? '八个人站着' : t < BRAWL.ult + 0.6 ? '八个人同时放大招，前摇' : t < BRAWL.q ? '八个人同时放大招' : '八个人同时放 Q';
    this.cast.forEach((f, i) => {
      const a = (i / n) * Math.PI * 2;
      Object.assign(f, { x: this.at.x + Math.sin(a) * BRAWL.radius, z: this.at.z + Math.cos(a) * BRAWL.radius, yaw: a + Math.PI });
    });
    this.cast.forEach((f, i) => {
      const a = (i / n) * Math.PI * 2, dirX = -Math.sin(a), dirZ = -Math.cos(a), c = CLASSES[f.classId!], next = this.cast[(i + 1) % n]!, others = this.cast.filter((o) => o !== f);
      const ult = times(c.ult, BRAWL.ult, c.ult.windupSeconds);
      this.lap(f, t - ult.release);
      for (const skill of [ult, times(c.q, BRAWL.q, c.q.windupSeconds)]) events.push(...this.play(tick, t, f, dirX, dirZ, skill, others));
      if (f.cls.mistTicks > 0 && f.cls.mistTicks % Math.round(SWING_SECONDS * TICKS_PER_SECOND) === 0) events.push(this.hit(next, f, { damage: 0, dodged: true }));
    });
    return events;
  }

  /** 逐风开大以后第 since 秒：绕着他站的地方跑小圈。 */
  private lap(f: Fighter, since: number): void {
    const long = CLASSES.gale.ult.durationSeconds;
    if (f.classId !== 'gale' || since < 0 || since > long) return;
    const a = (since / long) * LAP.laps * Math.PI * 2;
    f.x += Math.sin(a) * LAP.radius;
    f.z += (1 - Math.cos(a)) * LAP.radius;
    f.yaw = Math.PI / 2 - a;
    f.moveSpeed = (LAP.laps * Math.PI * 2 * LAP.radius) / long;
  }

  private solo(tick: number, t: number): SimEvent[] {
    const id = CLASS_IDS[this.spot] ?? CLASS_IDS[0]!, [hero, enemy] = this.cast as [Fighter, Fighter], c = CLASSES[id];
    const dirX = -1, dirZ = 0, ahead = classAhead(id, t), events: SimEvent[] = [];
    this.name = classStageName(id, t);
    Object.assign(hero, { x: this.at.x + dirX * ahead, z: this.at.z, yaw: Math.atan2(dirX, dirZ) });
    Object.assign(enemy, { x: this.at.x + dirX * ENEMY_AHEAD, z: this.at.z, yaw: Math.atan2(-dirX, dirZ) });
    this.monsters.forEach((m, i) => {
      const [fwd, side] = MONSTERS_AT[i]!;
      Object.assign(m, { x: this.at.x + dirX * fwd, z: this.at.z - dirX * side, yaw: Math.atan2(side * dirZ - dirX, -side), hp: m.maxHp, moveSpeed: 0, attackCdTicks: 30, stunTicks: 0 });
    });
    if (t >= AT.dash && t < AT.dash + c.dash.durationSeconds) {
      hero.dashTicks = 1;
      hero.moveSpeed = 7;
      const speed = c.dash.distance / c.dash.durationSeconds;
      hero.dashDx = dirX * speed;
      hero.dashDz = dirZ * speed;
      if (this.now(tick, AT.dash)) events.push({ type: 'dash', fighterId: hero.id, x: hero.x, z: hero.z });
    }
    for (const skill of classSkillTimes(id)) events.push(...this.play(tick, t, hero, dirX, dirZ, skill, [enemy, ...this.monsters]));
    const since = t - classSkillTimes(id)[1]!.release, beat = Math.round(since * TICKS_PER_SECOND) % Math.round(SWING_SECONDS * TICKS_PER_SECOND) === 0;
    this.lap(hero, since);
    // 开着大招的几秒里：逐风路过时每刀必定连击；雾影被敌人一直砍，刀刀落空。
    if (beat && hero.cls.galeTicks > 0) events.push(this.hit(hero, enemy, { combo: true }));
    if (beat && hero.cls.mistTicks > 0) {
      enemy.lastAttackTick = tick;
      events.push(this.hit(enemy, hero, { damage: 0, dodged: true }));
    }
    const proc = (kind: ClassProc, at: Station): SimEvent => ({ type: 'class-proc', fighterId: hero.id, proc: kind, x: at.x, z: at.z });
    const swing = (flags: object): SimEvent => {
      hero.lastAttackTick = tick;
      return this.hit(hero, enemy, { damage: 80, ...flags });
    };
    if (this.now(tick, AT.proc)) {
      if (id === 'cleaver') events.push(swing({ crit: true }), proc('opening', enemy));
      else if (id === 'bloodpact') events.push(swing({ crit: true, lifesteal: 40 }));
      else if (id === 'gale') events.push(swing({}), proc('gust', enemy));
      else {
        enemy.lastAttackTick = tick;
        events.push(this.hit(enemy, hero, { damage: 0, dodged: true }), proc('evade', hero));
      }
    }
    if (id === 'mist' && this.now(tick, AT.riposte)) events.push(swing({}), proc('riposte', enemy));
    return events;
  }

  /** f 按时刻表放一个技能：前摇、放出来（打中够得着的 targets）、持续。 */
  private play(tick: number, t: number, f: Fighter, dirX: number, dirZ: number, { cfg, from, release }: SkillTimes, targets: readonly (Fighter | Monster)[]): SimEvent[] {
    const events: SimEvent[] = [], ids = { fighterId: f.id, skill: cfg.id, ult: cfg.ult, x: f.x, z: f.z, dirX, dirZ };
    const start = this.round + Math.round(release * TICKS_PER_SECOND), since = tick - start;
    if (t < from || (since > 0 && since > cfg.durationSeconds * TICKS_PER_SECOND)) return events;
    if (this.now(tick, from)) events.push({ type: 'cast-start', ...ids, seconds: release - from });
    if (since < 0) {
      setCast(f, cfg.id, cfg.ult, dirX, dirZ, -since / TICKS_PER_SECOND, release - from);
      return events;
    }
    if (since === 0) {
      Object.assign(f.cls, { lastSkill: cfg.id, lastSkillTick: tick });
      f.lastWhirlwindTick = tick;
      events.push({ type: 'cast-release', ...ids });
      if (cfg.id === 'whirl') events.push({ type: 'whirlwind', fighterId: f.id, x: f.x, z: f.z });
    }
    const left = Math.round(cfg.durationSeconds * TICKS_PER_SECOND) - since;
    if (cfg.id === 'crimson-tide') f.cls.tideTicks = left;
    else if (cfg.id === 'long-gale') f.cls.galeTicks = left;
    else if (cfg.id === 'thousand-mist') f.cls.mistTicks = left;
    // 赤潮每隔 tickSeconds 打一次，别的只在放出来那一步打一次。
    const beat = cfg.tickSeconds > 0 ? since % Math.round(cfg.tickSeconds * TICKS_PER_SECOND) === 0 && left > 0 : since === 0;
    if (beat) for (const m of targets) if (skillReaches(cfg, f.x, f.z, dirX, dirZ, m.x, m.z, 0.5)) events.push(this.hit(f, m, { skill: true }));
    return events;
  }

  private hit(from: Fighter, to: Fighter | Monster, flags: object): SimEvent {
    return {
      type: 'attack', attackerKind: 'fighter', attackerId: from.id, targetKind: 'classId' in to ? 'fighter' : 'monster', targetId: to.id, damage: 60, x: to.x, z: to.z, skill: false,
      crit: false, dodged: false, combo: false, counter: false, stun: false, lifesteal: 0, ...flags,
    };
  }
}

/**
 * 局域网对战：重放录像时顺手给每个真人座位记的“操作统计”，给人看的，不下结论。
 *
 * 录像里没有网络消息，只有每一步实际喂给规则的操作，所以数的都是操作：
 *  - 按键：冲刺 / 技能 / 拾取 / 替换 / 分解 各按了几次（上一步没按、这一步按了才算一次），折成每分钟几次；
 *  - 移动：有方向的步数占多少；方向“变了”几次，折成每秒几次；
 *  - 对预警的反应：别人开始放技能（cast-start）、而且照规则自己的判定（skillReaches，和界面上“这一下朝你来”是同一个函数）
 *    打得到这个座位时记一次；从那一步数到这个座位下一次“按冲刺”或者“方向变了”用了几步。
 *    报：一共几次、其中 1.5 秒内有反应的几次、反应步数的中位数、不到 6 步（100 毫秒）的占全部几成。
 *
 * 两个词的准确意思：
 *  - “方向变了”= 从站着到走、从走到站着，或者两步的方向差了 1 度以上；连着几步都在变（画面层的转向是分几步转过去的）只算开头那一次。
 *  - “反应用了几步”= 用上那条操作的那一步，减去发出 cast-start 的那一步。最少是 1：客户端看到预警的那一步之后，最快也只能赶上下一步。
 *
 * 只统计“真人自己在操作、而且活着”的那些步；电脑代打的步数另记。
 * 这个文件只能引入 assets/sim（服务器的 Node 直接读它，见 README.md）。
 */
import { skillConfig, skillReaches } from '../sim/classes.ts';
import { FIGHTER_RADIUS, TICKS_PER_SECOND } from '../sim/config.ts';
import type { FighterInput, MatchState } from '../sim/types.ts';

/** 预警出现以后，多少步之内的动作算“对它的反应”（1.5 秒）。过了就算没反应。 */
export const REACTION_WINDOW_TICKS = Math.round(TICKS_PER_SECOND * 1.5);
/** “快得不像人”的线：不到这么多步（100 毫秒）。 */
export const REACTION_FAST_TICKS = 6;
/** 两步的方向差多少度以上才算变了。 */
const TURN_DEGREES = 1;
const TURN_COS = Math.cos((TURN_DEGREES * Math.PI) / 180);

/** 一个真人座位的操作统计。 */
export interface SeatAudit {
  seat: number;
  name: string;
  /** 真人自己在操作、而且活着的步数；折成分钟是 minutes。 */
  ticks: number;
  minutes: number;
  /** 电脑代打（掉线期间）的步数。 */
  botTicks: number;
  /** 按键次数：冲刺、技能、拾取、替换、分解，和它们的总数；apm = 总数 ÷ 分钟。 */
  dashes: number;
  skills: number;
  interacts: number;
  lootReplace: number;
  lootDismantle: number;
  presses: number;
  apm: number;
  /** 有移动方向的步数占 ticks 的几成（0 ～ 1）。 */
  moveShare: number;
  /** 方向变了几次，和每秒几次。 */
  turns: number;
  turnsPerSecond: number;
  /** 朝他来的预警一共几次；其中 1.5 秒内有反应的几次。 */
  threats: number;
  reactions: number;
  /** 反应用了几步的中位数（一次反应都没有为 null）。 */
  reactionMedianTicks: number | null;
  /** 反应不到 6 步（100 毫秒）的次数，和它占 threats 的几成（0 ～ 1；一次预警都没有为 0）。 */
  reactionFast: number;
  reactionFastShare: number;
}

export interface Audit {
  /** 每一步调 stepMatch 之前调：state 是走这一步之前的状态，inputs 是这一步喂给规则的操作（没有 = 电脑代打或者人不在了）。 */
  before(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void;
  /** 每一步调 stepMatch 之后调：从这一步的事件里找朝真人来的预警。 */
  after(state: MatchState): void;
  /** 到现在为止的统计（每次都是新算的一份）。 */
  result(state: MatchState): SeatAudit[];
}

interface Track {
  ticks: number;
  botTicks: number;
  dashes: number;
  skills: number;
  interacts: number;
  lootReplace: number;
  lootDismantle: number;
  moving: number;
  turns: number;
  threats: number;
  reactionTicks: number[];
  /** 上一步的操作（没有 = 上一步不是真人在操作）。 */
  prev: FighterInput | null;
  /** 上一步方向是不是变了（连着变的只算开头）。 */
  prevTurned: boolean;
  /** 还没等到反应的预警：各自是哪一步发出来的。 */
  waiting: number[];
}

function newTrack(): Track {
  return {
    ticks: 0, botTicks: 0, dashes: 0, skills: 0, interacts: 0, lootReplace: 0, lootDismantle: 0,
    moving: 0, turns: 0, threats: 0, reactionTicks: [], prev: null, prevTurned: false, waiting: [],
  };
}

function isMoving(input: FighterInput): boolean {
  return input.moveX !== 0 || input.moveZ !== 0;
}

/** 这一步的方向和上一步比，变了没有。 */
function turned(now: FighterInput, prev: FighterInput): boolean {
  const a = isMoving(now);
  const b = isMoving(prev);
  if (a !== b) return true;
  if (!a) return false;
  const dot = now.moveX * prev.moveX + now.moveZ * prev.moveZ;
  const len = Math.hypot(now.moveX, now.moveZ) * Math.hypot(prev.moveX, prev.moveZ);
  return dot < len * TURN_COS;
}

function median(sorted: readonly number[]): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/** humanCount = 这一局有几个真人座位（0 ～ humanCount-1 号）。 */
export function createAudit(humanCount: number): Audit {
  const tracks: Track[] = [];
  for (let seat = 0; seat < humanCount; seat++) tracks.push(newTrack());

  function before(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void {
    const tick = state.tick;
    for (let seat = 0; seat < tracks.length; seat++) {
      const t = tracks[seat]!;
      const f = state.fighters[seat];
      const input = inputs[seat];
      // 过了时限还没反应的预警：不再等。
      while (t.waiting.length > 0 && tick + 1 - t.waiting[0]! > REACTION_WINDOW_TICKS) t.waiting.shift();
      if (f === undefined || !f.alive || input === undefined) {
        if (f !== undefined && f.alive && f.isBot) t.botTicks++;
        t.prev = null;
        t.prevTurned = false;
        t.waiting.length = 0;
        continue;
      }
      t.ticks++;
      const prev = t.prev;
      const dash = input.dash && !(prev !== null && prev.dash);
      if (dash) t.dashes++;
      if (input.whirlwind && !(prev !== null && prev.whirlwind)) t.skills++;
      if (input.interact && !(prev !== null && prev.interact)) t.interacts++;
      if (input.lootChoice !== 'none' && !(prev !== null && prev.lootChoice === input.lootChoice)) {
        if (input.lootChoice === 'replace') t.lootReplace++;
        else t.lootDismantle++;
      }
      if (isMoving(input)) t.moving++;
      const turnedNow = prev !== null && turned(input, prev);
      const turnStart = turnedNow && !t.prevTurned;
      if (turnStart) t.turns++;
      t.prevTurned = turnedNow;
      t.prev = input;
      if ((dash || turnStart) && t.waiting.length > 0) {
        // 这一步会把状态从 tick 走到 tick + 1；预警是在走到 waiting[k] 的那一步发出来的。
        for (let k = 0; k < t.waiting.length; k++) t.reactionTicks.push(tick + 1 - t.waiting[k]!);
        t.waiting.length = 0;
      }
    }
  }

  function after(state: MatchState): void {
    const events = state.events;
    for (let k = 0; k < events.length; k++) {
      const e = events[k]!;
      if (e.type !== 'cast-start') continue;
      const cfg = skillConfig(e.skill);
      for (let seat = 0; seat < tracks.length; seat++) {
        if (seat === e.fighterId) continue;
        const f = state.fighters[seat];
        if (f === undefined || !f.alive || f.isBot) continue;
        if (!skillReaches(cfg, e.x, e.z, e.dirX, e.dirZ, f.x, f.z, FIGHTER_RADIUS)) continue;
        const t = tracks[seat]!;
        t.threats++;
        t.waiting.push(state.tick);
      }
    }
  }

  function result(state: MatchState): SeatAudit[] {
    return tracks.map((t, seat) => {
      const minutes = t.ticks / (TICKS_PER_SECOND * 60);
      const presses = t.dashes + t.skills + t.interacts + t.lootReplace + t.lootDismantle;
      const sorted = [...t.reactionTicks].sort((a, b) => a - b);
      let fast = 0;
      for (let k = 0; k < sorted.length; k++) if (sorted[k]! < REACTION_FAST_TICKS) fast++;
      return {
        seat,
        name: state.fighters[seat]?.name ?? '',
        ticks: t.ticks,
        minutes,
        botTicks: t.botTicks,
        dashes: t.dashes,
        skills: t.skills,
        interacts: t.interacts,
        lootReplace: t.lootReplace,
        lootDismantle: t.lootDismantle,
        presses,
        apm: minutes > 0 ? presses / minutes : 0,
        moveShare: t.ticks > 0 ? t.moving / t.ticks : 0,
        turns: t.turns,
        turnsPerSecond: t.ticks > 0 ? (t.turns * TICKS_PER_SECOND) / t.ticks : 0,
        threats: t.threats,
        reactions: sorted.length,
        reactionMedianTicks: median(sorted),
        reactionFast: fast,
        reactionFastShare: t.threats > 0 ? fast / t.threats : 0,
      };
    });
  }

  return { before, after, result };
}

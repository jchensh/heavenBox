/**
 * 局域网对战：一局的录像——怎么记（createMatchLog），怎么原样重放一遍核对（replayLog）。
 *
 * 录像是一行一行的文字，每行一个 JSON 值，交给外面传进来的“收的人”（LogSink）；这里不碰文件。
 * 录像里有密钥和种子，只能留在服务器本地，绝不能发给客户端。
 *
 *   第一行  {"k":"head", v, protocol, release, matchId, key, startedAt, options}
 *           options 是开局时真的传给 createMatch 的那一份（种子、真人数、名字、职业）；key 是搅随机数的密钥（64 个十六进制字符）。
 *   操作    [步数, 座位, 操作, 座位, 操作, …]
 *           “步数”= 走这一步之前 state.tick 是几。只写和上一步不一样的座位；这一步谁都没变就整行不写。
 *           操作 = [moveX, moveZ, 按键]；带了设置时后面再跟一个数：自动分解门槛（只带了主词条保护时写 -1）；
 *           还带了主词条保护的再跟一个 0 / 1。null = 没给（电脑代打，或者人倒下了）。
 *           按键是几个数加起来：冲刺 1、技能 2、拾取 4、替换 8、分解 16。
 *   换人    {"k":"bot", tick, seat, on}    走第 tick 步之前，seat 号改由电脑打（on = true）或者还给真人（false）。
 *   指纹    {"k":"hash", tick, hash}       走到第 tick 步时的状态指纹（net-hash.ts），每 600 步一个。
 *   结束    {"k":"end", tick, hash, winnerSeat, standings}
 *   中断    {"k":"abort", tick, why, hash?} 这一局没打完（规则出错、人都走了、服务停了）。hash = 停下那一刻的状态指纹；
 *                                           规则走到一半出错的那种不带（状态可能只改了一半）。
 *
 * 重放：照第一行开局，然后每一步——先做这一步的“换人”，再用录像里的密钥搅一次随机数，再用录像里的操作走一步；
 * 走到有指纹的步数就比一下。对不上说明录像被改过，或者规则换了版本。
 *
 * 核对得了什么、核对不了什么：指纹只管“照这些操作走，状态是不是这样”。
 *  - 最后一个对得上的指纹以后的那一段，没有东西可以对（ReplayResult.unverifiedTicks 就是这一段有几步）：打完的一局是 0；
 *    服务被强行停掉的一局最多差 599 步；有人把后面的指纹和结束行删掉再改操作，这个数就会很大——所以它不是 0 就不能说“核对通过”。
 *  - 开头里的对局编号、开局时刻、版本号不在状态里，改了查不出。指纹没有密钥，认真造假的人可以连指纹一起重算；
 *    要防到那一步，得让服务器记的时候用一把只有它知道的密钥给每个指纹签名（还没做）。
 *
 * 这个文件只能引入 assets/sim 和 assets/net 自己（服务器的 Node 直接读它，见 README.md）。
 */
import type { ClassId, CreateMatchOptions, FighterInput, MatchState } from '../sim/types.ts';
import { type SeatAudit, createAudit } from './net-audit.ts';
import { stateHash } from './net-hash.ts';
import type { ServerOver } from './net-protocol.ts';
import { type RngVeilKey, rngVeilKeyFromText, rngVeilKeyToText, veilRng } from './net-rng-veil.ts';

/** 录像格式的版本。 */
export const LOG_VERSION = 1;
/** 每隔多少步记一个指纹。 */
export const LOG_HASH_EVERY_TICKS = 600;

/** 规则层的两个入口。房间和重放都从外面拿，这样服务器可以递进来“现在发布的那一版”的规则。 */
export interface MatchSim {
  createMatch(options: CreateMatchOptions): MatchState;
  stepMatch(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void;
}

/** 收录像的人：一行一行地收，最后关掉。 */
export interface LogSink {
  write(line: string): void;
  close(): void;
}

/** 名次表（和 over 消息里的一样）。 */
export type Standings = ServerOver['standings'];

/** 开局时传给 createMatch 的那一份。 */
export interface LogMatchOptions {
  seed: number;
  humanCount: number;
  humanNames: string[];
  humanClasses: (ClassId | null)[];
  classes: 'none' | 'auto';
}

/** 录像的第一行。 */
export interface LogHeader {
  k: 'head';
  v: number;
  protocol: number;
  release: string;
  matchId: number;
  /** 搅随机数的密钥（64 个十六进制字符）。 */
  key: string;
  /** 开局的时刻（毫秒；房间的 wallClock 给的，没给就是房间那只只算间隔的表）。 */
  startedAt: number;
  options: LogMatchOptions;
}

/** 开始记一局要给的东西。 */
export interface MatchLogInfo {
  protocol: number;
  release: string;
  matchId: number;
  key: RngVeilKey;
  startedAt: number;
  options: LogMatchOptions;
}

export interface MatchLog {
  /** 每一步调 stepMatch 之前调：记这一步喂给规则的操作（只写变了的座位）。state 是走这一步之前的状态。 */
  inputs(state: MatchState, inputs: readonly (FighterInput | undefined)[]): void;
  /** 走第 tick 步之前，seat 号改由电脑打（bot = true）或者还给真人。 */
  driver(tick: number, seat: number, bot: boolean): void;
  /** 每一步调 stepMatch 之后调：到了该记指纹的步数就记一个。 */
  stepped(state: MatchState): void;
  /** 打完了：记最后的指纹和名次，关掉。 */
  end(state: MatchState): void;
  /** 没打完：记一行原因，关掉。state = 停下那一刻的状态（给了就把指纹也记上；状态不完好时不要给）。 */
  abort(tick: number, why: string, state?: MatchState): void;
  /** 写的时候出过错（比如磁盘满了）就是那句错；出错以后不再写。没出过错是 null。 */
  readonly failed: string | null;
}

// ───────────────────────── 两边共用的小东西 ─────────────────────────

/**
 * 把 seat 号交给电脑打 / 还给真人。和单机的“AI 代打”开关（assets/game/match-driver.ts 的 applyAutopilot）做的是同一件事：
 * 只拨 isBot；还给真人时把 goal 写回 'human'。房间和重放都用这一个函数，免得两边做得不一样。
 */
export function setBotDriver(state: MatchState, seat: number, bot: boolean): void {
  const f = state.fighters[seat];
  if (f === undefined) return;
  f.isBot = bot;
  if (!bot) f.goal = 'human';
}

/** 名次表：按名次从前到后（没有名次的排最后），同名次按座位。 */
export function standingsOf(state: MatchState): Standings {
  const rows = state.fighters.map((f) => ({ seat: f.id, name: f.name, rank: f.rank, kills: f.kills, classId: f.classId }));
  rows.sort((a, b) => {
    const ra = a.rank > 0 ? a.rank : 1e9;
    const rb = b.rank > 0 ? b.rank : 1e9;
    return ra !== rb ? ra - rb : a.seat - b.seat;
  });
  return rows;
}

const BIT_DASH = 1;
const BIT_SKILL = 2;
const BIT_INTERACT = 4;
const BIT_REPLACE = 8;
const BIT_DISMANTLE = 16;

type InputCode = null | number[];

function encodeInput(input: FighterInput | undefined): InputCode {
  if (input === undefined) return null;
  const bits = (input.dash ? BIT_DASH : 0) | (input.whirlwind ? BIT_SKILL : 0) | (input.interact ? BIT_INTERACT : 0)
    | (input.lootChoice === 'replace' ? BIT_REPLACE : input.lootChoice === 'dismantle' ? BIT_DISMANTLE : 0);
  const code = [input.moveX, input.moveZ, bits];
  if (input.autoDismantleBelow !== undefined || input.autoKeepMain !== undefined) {
    code.push(input.autoDismantleBelow === undefined ? -1 : input.autoDismantleBelow);
    if (input.autoKeepMain !== undefined) code.push(input.autoKeepMain ? 1 : 0);
  }
  return code;
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isNumber = (v: unknown): v is number => typeof v === 'number' && v - v === 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 读回一条操作。格式不对返回 false。 */
function decodeInput(code: unknown): FighterInput | undefined | false {
  if (code === null) return undefined;
  if (!Array.isArray(code) || code.length < 3 || code.length > 5) return false;
  const [moveX, moveZ, bits, below, keep] = code as unknown[];
  if (!isNumber(moveX) || !isNumber(moveZ) || !isCount(bits) || bits > 31) return false;
  const input: FighterInput = {
    moveX, moveZ,
    dash: (bits & BIT_DASH) !== 0,
    whirlwind: (bits & BIT_SKILL) !== 0,
    interact: (bits & BIT_INTERACT) !== 0,
    lootChoice: (bits & BIT_REPLACE) !== 0 ? 'replace' : (bits & BIT_DISMANTLE) !== 0 ? 'dismantle' : 'none',
  };
  if (below !== undefined) {
    if (typeof below !== 'number' || !Number.isInteger(below) || below < -1) return false;
    if (below >= 0) input.autoDismantleBelow = below;
  }
  if (keep !== undefined) {
    if (keep !== 0 && keep !== 1) return false;
    input.autoKeepMain = keep === 1;
  }
  return input;
}

function sameInput(a: FighterInput | undefined, b: FighterInput | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.moveX === b.moveX && a.moveZ === b.moveZ && a.dash === b.dash && a.whirlwind === b.whirlwind && a.interact === b.interact
    && a.lootChoice === b.lootChoice && a.autoDismantleBelow === b.autoDismantleBelow && a.autoKeepMain === b.autoKeepMain;
}

// ───────────────────────── 记 ─────────────────────────

/** 开始记一局：马上写第一行。sink 抛错不会传出来，只是从此不再写（看 failed）。 */
export function createMatchLog(sink: LogSink, info: MatchLogInfo): MatchLog {
  let open = true;
  let failed: string | null = null;
  const prev: (FighterInput | undefined)[] = [];

  function shut(): void {
    if (!open) return;
    open = false;
    try {
      sink.close();
    } catch (error) {
      if (failed === null) failed = String(error);
    }
  }
  function put(value: unknown): void {
    if (!open) return;
    try {
      sink.write(JSON.stringify(value));
    } catch (error) {
      failed = String(error);
      shut();
    }
  }

  const header: LogHeader = {
    k: 'head', v: LOG_VERSION, protocol: info.protocol, release: info.release, matchId: info.matchId,
    key: rngVeilKeyToText(info.key), startedAt: info.startedAt,
    options: {
      seed: info.options.seed, humanCount: info.options.humanCount, humanNames: [...info.options.humanNames],
      humanClasses: [...info.options.humanClasses], classes: info.options.classes,
    },
  };
  put(header);

  return {
    inputs(state, inputs): void {
      if (!open) return;
      let line: unknown[] | null = null;
      const seats = state.fighters.length;
      for (let seat = 0; seat < seats; seat++) {
        const input = inputs[seat];
        if (sameInput(input, prev[seat])) continue;
        // 存一份自己的：外面的对象之后可能被改。
        prev[seat] = input === undefined ? undefined : { ...input };
        if (line === null) line = [state.tick];
        line.push(seat, encodeInput(input));
      }
      if (line !== null) put(line);
    },
    driver(tick, seat, bot): void {
      put({ k: 'bot', tick, seat, on: bot });
    },
    stepped(state): void {
      if (open && state.tick % LOG_HASH_EVERY_TICKS === 0) put({ k: 'hash', tick: state.tick, hash: stateHash(state) });
    },
    end(state): void {
      put({ k: 'end', tick: state.tick, hash: stateHash(state), winnerSeat: state.winnerId, standings: standingsOf(state) });
      shut();
    },
    abort(tick, why, state): void {
      put(state === undefined ? { k: 'abort', tick, why } : { k: 'abort', tick, why, hash: stateHash(state) });
      shut();
    },
    get failed() {
      return failed;
    },
  };
}

// ───────────────────────── 验 ─────────────────────────

export interface ReplayResult {
  /** 录像读得了、至少核对过一个指纹、而且全都对得上。 */
  ok: boolean;
  /** 重放走到了第几步（对不上就停在对不上的那一步）。 */
  ticks: number;
  /** 第一个对不上的指纹是第几步的；都对得上为 null。岔开的地方在它前面 600 步之内。 */
  firstMismatchTick: number | null;
  /** 重放停下来时的状态指纹。 */
  finalHash: number;
  /** 核对了几个指纹（含最后那一个）。 */
  checked: number;
  /**
   * 最后一个对得上的指纹以后又重放了几步：这一段照录像走了，但没有指纹可以对，里面的操作是真是假说不了。
   * 打完的一局（有结束行而且对上了）、带指纹的中断是 0。对不上、读不了的时候没有意义。
   */
  unverifiedTicks: number;
  /** 录像里有没有“结束”那一行（没有 = 服务器中途停了，或者这一局中断了）。 */
  complete: boolean;
  /** 录像本身读不了时的说明；读得了为 null。 */
  problem: string | null;
  /** 中断那一行写的原因；没有中断为 null。 */
  aborted: string | null;
  header: LogHeader | null;
  /** 重放出来的名次表（录像读不了时是空的）。 */
  standings: Standings;
  /** 每个真人座位的操作统计（见 net-audit.ts）。 */
  seats: SeatAudit[];
}

function readHeader(raw: unknown): LogHeader | string {
  if (!isRecord(raw) || raw.k !== 'head') return '第一行不是录像的开头';
  if (raw.v !== LOG_VERSION) return `录像格式的版本不认识（${String(raw.v).slice(0, 20)}）`;
  const o = raw.options;
  if (!isRecord(o) || !isCount(o.seed) || !isCount(o.humanCount) || !Array.isArray(o.humanNames) || !Array.isArray(o.humanClasses)) return '开头里的开局选项不完整';
  if (o.classes !== 'auto' && o.classes !== 'none') return '开头里的开局选项不完整';
  for (const name of o.humanNames) if (typeof name !== 'string') return '开头里的名字不是文字';
  for (const c of o.humanClasses) if (c !== null && typeof c !== 'string') return '开头里的职业不对';
  if (typeof raw.key !== 'string' || rngVeilKeyFromText(raw.key) === null) return '开头里的密钥读不了';
  if (!isCount(raw.matchId) || typeof raw.release !== 'string' || !isCount(raw.protocol) || !isNumber(raw.startedAt)) return '开头不完整';
  return {
    k: 'head', v: LOG_VERSION, protocol: raw.protocol, release: raw.release, matchId: raw.matchId, key: raw.key, startedAt: raw.startedAt,
    options: {
      seed: o.seed, humanCount: o.humanCount, humanNames: o.humanNames as string[],
      humanClasses: o.humanClasses as (ClassId | null)[], classes: o.classes,
    },
  };
}

interface Parsed {
  header: LogHeader;
  /** 步数 → 这一步变了的 [座位, 操作]。 */
  inputs: Map<number, [number, FighterInput | undefined][]>;
  /** 步数 → 这一步之前的换人。 */
  drivers: Map<number, [number, boolean][]>;
  hashes: Map<number, number>;
  end: { tick: number; hash: number; winnerSeat: unknown; standings: unknown } | null;
  abort: { tick: number; why: string; hash: number | null } | null;
  /** 录像里提到的最后一步。 */
  lastTick: number;
}

function parseLog(lines: readonly string[]): Parsed | string {
  let parsed: Parsed | null = null;
  for (let n = 0; n < lines.length; n++) {
    const text = lines[n]!;
    if (typeof text !== 'string' || text.trim() === '') continue;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return `第 ${n + 1} 行不是 JSON`;
    }
    if (parsed === null) {
      const header = readHeader(raw);
      if (typeof header === 'string') return header;
      parsed = { header, inputs: new Map(), drivers: new Map(), hashes: new Map(), end: null, abort: null, lastTick: 0 };
      continue;
    }
    if (parsed.end !== null || parsed.abort !== null) return `第 ${n + 1} 行：结束以后还有东西`;
    const seats = 64;
    if (Array.isArray(raw)) {
      const tick: unknown = raw[0];
      if (!isCount(tick) || raw.length < 3 || raw.length % 2 !== 1) return `第 ${n + 1} 行：操作的格式不对`;
      let list = parsed.inputs.get(tick);
      if (list === undefined) parsed.inputs.set(tick, (list = []));
      for (let k = 1; k < raw.length; k += 2) {
        const seat: unknown = raw[k];
        const input = decodeInput(raw[k + 1]);
        if (!isCount(seat) || seat >= seats || input === false) return `第 ${n + 1} 行：操作的格式不对`;
        list.push([seat, input]);
      }
      if (tick + 1 > parsed.lastTick) parsed.lastTick = tick + 1;
      continue;
    }
    if (!isRecord(raw) || !isCount(raw.tick)) return `第 ${n + 1} 行：不认识`;
    const tick = raw.tick;
    if (raw.k === 'bot') {
      if (!isCount(raw.seat) || raw.seat >= seats || typeof raw.on !== 'boolean') return `第 ${n + 1} 行：换人的格式不对`;
      let list = parsed.drivers.get(tick);
      if (list === undefined) parsed.drivers.set(tick, (list = []));
      list.push([raw.seat, raw.on]);
    } else if (raw.k === 'hash') {
      if (!isCount(raw.hash)) return `第 ${n + 1} 行：指纹的格式不对`;
      parsed.hashes.set(tick, raw.hash);
    } else if (raw.k === 'end') {
      if (!isCount(raw.hash)) return `第 ${n + 1} 行：结束的格式不对`;
      parsed.end = { tick, hash: raw.hash, winnerSeat: raw.winnerSeat, standings: raw.standings };
    } else if (raw.k === 'abort') {
      if (raw.hash !== undefined && !isCount(raw.hash)) return `第 ${n + 1} 行：中断的格式不对`;
      parsed.abort = { tick, why: typeof raw.why === 'string' ? raw.why : '', hash: isCount(raw.hash) ? raw.hash : null };
    } else return `第 ${n + 1} 行：不认识`;
    if (tick > parsed.lastTick) parsed.lastTick = tick;
  }
  if (parsed === null) return '录像是空的';
  if (parsed.end !== null) parsed.lastTick = parsed.end.tick;
  else if (parsed.abort !== null) parsed.lastTick = parsed.abort.tick;
  return parsed;
}

function unreadable(problem: string, header: LogHeader | null = null): ReplayResult {
  return { ok: false, ticks: 0, firstMismatchTick: null, finalHash: 0, checked: 0, unverifiedTicks: 0, complete: false, problem, aborted: null, header, standings: [], seats: [] };
}

/**
 * 重放一局录像并核对。lines = 录像的每一行（也可以给整段文字，按换行拆）；sim = 用哪一版规则重放（要和录的时候是同一版）。
 * 不会抛错：录像读不了、规则抛了错，都写在 problem 里。
 */
export function replayLog(lines: readonly string[] | string, sim: MatchSim): ReplayResult {
  const parsed = parseLog(typeof lines === 'string' ? lines.split('\n') : lines);
  if (typeof parsed === 'string') return unreadable(parsed);
  const header = parsed.header;
  const key = rngVeilKeyFromText(header.key)!;
  let state: MatchState;
  try {
    state = sim.createMatch({ ...header.options });
  } catch (error) {
    return unreadable(`照录像开局时规则出错：${String(error).slice(0, 200)}`, header);
  }
  const audit = createAudit(Math.min(header.options.humanCount, state.fighters.length));
  const inputs: (FighterInput | undefined)[] = [];
  let firstMismatchTick: number | null = null;
  let problem: string | null = null;
  let checked = 0;
  /** 最后一个对得上的指纹是第几步的。 */
  let verifiedTick = 0;

  while (state.tick < parsed.lastTick) {
    if (state.phase !== 'running') {
      // 录像说还在打，重放出来已经打完了。
      firstMismatchTick = state.tick;
      break;
    }
    const tick = state.tick;
    const drivers = parsed.drivers.get(tick);
    if (drivers !== undefined) for (const [seat, bot] of drivers) setBotDriver(state, seat, bot);
    const changed = parsed.inputs.get(tick);
    if (changed !== undefined) for (const [seat, input] of changed) inputs[seat] = input;
    audit.before(state, inputs);
    try {
      veilRng(state, key);
      sim.stepMatch(state, inputs);
    } catch (error) {
      problem = `重放到第 ${tick} 步时规则出错：${String(error).slice(0, 200)}`;
      break;
    }
    if (state.tick !== tick + 1) {
      problem = `重放到第 ${tick} 步时规则没有往前走`;
      break;
    }
    audit.after(state);
    const expected = parsed.hashes.get(state.tick);
    if (expected !== undefined) {
      checked++;
      if (stateHash(state) !== expected) {
        firstMismatchTick = state.tick;
        break;
      }
      verifiedTick = state.tick;
    }
  }

  const finalHash = stateHash(state);
  const standings = standingsOf(state);
  const end = parsed.end;
  if (end !== null && firstMismatchTick === null && problem === null) {
    checked++;
    // 结束行里写的每一样都要和重放出来的一样：步数、指纹、谁赢了、名次表。
    if (state.tick !== end.tick || finalHash !== end.hash || state.phase === 'running' || end.winnerSeat !== state.winnerId
      || JSON.stringify(standings) !== JSON.stringify(end.standings)) firstMismatchTick = end.tick;
    else verifiedTick = state.tick;
  }
  const abort = parsed.abort;
  if (abort !== null && abort.hash !== null && firstMismatchTick === null && problem === null) {
    checked++;
    if (state.tick !== abort.tick || finalHash !== abort.hash) firstMismatchTick = abort.tick;
    else verifiedTick = state.tick;
  }
  return {
    ok: problem === null && firstMismatchTick === null && checked > 0,
    ticks: state.tick,
    firstMismatchTick,
    finalHash,
    checked,
    unverifiedTicks: state.tick - verifiedTick,
    complete: end !== null,
    problem,
    aborted: parsed.abort === null ? null : parsed.abort.why,
    header,
    standings,
    seats: audit.result(state),
  };
}

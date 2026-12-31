/**
 * 局域网对战：浏览器和服务器之间说的话（全是 JSON 文本，一条消息一个对象，用 t 字段区分种类）。
 *
 * 这里有三样东西：
 *  1. 两个方向各有哪些消息（类型定义）；
 *  2. 服务器收到客户端的字节以后怎么安全地读（parseClientMessage）：先看长度，再解析，再逐个字段核对类型和范围，
 *     认不出来的字段不理，不合格整条丢掉。读出来的永远是新建的对象，绝不把收到的东西展开、合并进任何状态；
 *  3. 名字怎么收拾干净（cleanName）。
 *
 * 【每一步的补丁长什么样】（NetPatch，服务器 → 客户端，net-sync.ts 生成，net-replica.ts 打到复制品上）
 *   {
 *     tick: 1234,                              这是第几步
 *     f: [[3, { "x": 12.3, "cls.fury": 40 }]], 角色：[编号, { 路径: 新值 }]。只带变了的格子；路径就是字段表里的 path
 *     m: [[817, { "x": -4.1, "hp": 62 }]],     怪，同上
 *     l: [[55, { 完整的一条 }]],               散装备，同上。编号等于现有数量 = 新掉的一件，这时必须带全部格子
 *     b: [[2, { "items": [...] }]],            遗物，同上
 *     g: { "circle.radius": 201.5 },           全局里变了的格子
 *     e: [ ...事件 ],                          这一步他该收到的事件（已过滤）
 *     c: 5                                     镜头该跟着几号（变了才带；倒下以后观战用）
 *   }
 *   没变化的部分整个键都不带。数组里的编号从小到大。值是对象 / 数组的格子（比如 cls.cast、gear、items）整格替换。
 *
 * 【开局的底稿】（NetBase，begin 消息里的 base）：一份“他该看到的”完整状态。
 *   和规则层的 MatchState 同样的字段，只有两处不同：没有 events；monsters 压成了表格 { keys: [字段名…], rows: [[值…], …] }
 *   （一千五百多只怪，每只都写一遍字段名太占地方）。net-replica.ts 的 createReplica 把它还原成 MatchState。
 */
import { BOT_NAMES, CLASS_IDS, MONSTER_TIERS } from '../sim/config.ts';
import { CIRCLE_KILLER_NAME } from '../sim/damage.ts';
import type { ClassId, Fighter, FighterInput, Loot, LootBag, MatchState, SimEvent } from '../sim/types.ts';
import { cleanInput } from './net-input.ts';
import { clampAspect } from './net-view-policy.ts';

/** 协议版本。两边不一样就不让进（消息的含义对不上）。 */
export const NET_PROTOCOL = 1;

/** 各种上限。 */
export const NET_LIMITS = {
  /** 客户端一条消息最多这么多字节（按 UTF-8 算；正常的操作消息不到 200）。 */
  messageBytes: 2048,
  /** 名字最多几个字（按 Unicode 码点算）。 */
  nameLength: 8,
  /** 版本号、口令这类短字符串最多多长。 */
  shortText: 64,
} as const;

// ───────────────────────── 客户端 → 服务器 ─────────────────────────

/** 进门的第一句：我说哪一版协议、用的是哪一版成品、想叫什么、屏幕多宽。token = 上次给的口令（断线重连用）。 */
export interface ClientHello { t: 'hello'; protocol: number; build: string; name: string; aspect: number; token?: string }
/** 选职业；null = 取消准备。 */
export interface ClientPick { t: 'pick'; classId: ClassId | null }
/** 房主：开战 / 再来一局。 */
export interface ClientStart { t: 'start' }
export interface ClientAgain { t: 'again' }
/**
 * 一步的操作。seq = 客户端自己编的流水号（服务器在 tick 消息里用 ack 告诉他用到第几条了）；
 * lootUid = 他窗口里正在看的那件装备的 uid（没开窗口是 0）：选“替换 / 分解”时服务器靠它核对是不是同一件。
 * input 已经照白名单重建过（net-input.ts 的 cleanInput），用之前还要过一遍 sanitizeInput 核对 lootUid。
 * aspect = 窗口的宽高比，只在变了的时候带（进门时的在 hello 里）：服务器收到就调 ViewerSync.setAspect，
 * 不然把窗口从半屏拉成带鱼屏以后，屏幕两个上角会落在视野半径外面。读出来已经收进 1 ～ 2.4。
 */
export interface ClientIn { t: 'in'; seq: number; input: FighterInput; lootUid: number; aspect?: number }
/** 量延迟：at = 客户端自己的时钟，服务器原样送回。 */
export interface ClientPing { t: 'ping'; at: number }

export type ClientMessage = ClientHello | ClientPick | ClientStart | ClientAgain | ClientIn | ClientPing;

// ───────────────────────── 服务器 → 客户端 ─────────────────────────

export type NetDelta = Record<string, unknown>;
export type NetEntry = [id: number, delta: NetDelta];

/** 一步的补丁（格式见文件开头）。 */
export interface NetPatch {
  tick: number;
  f?: NetEntry[];
  m?: NetEntry[];
  l?: NetEntry[];
  b?: NetEntry[];
  g?: NetDelta;
  e?: SimEvent[];
  c?: number;
}

/** 开局的底稿（见文件开头）。focus = 镜头该跟着几号。 */
export interface NetBase extends Omit<MatchState, 'monsters' | 'events'> {
  fighters: Fighter[];
  monsters: { keys: string[]; rows: unknown[][] };
  loot: Loot[];
  bags: LootBag[];
  focus: number;
}

/** 让你进了。you = 你在房间里的编号；token = 断线重连的口令；host = 你是不是房主；release = 服务器发的是哪一版成品。 */
export interface ServerWelcome { t: 'welcome'; protocol: number; release: string; you: number; token: string; host: boolean }
/** 不让进 / 被请出去。reason 给程序看（见 REFUSE），text 给人看。 */
export interface ServerRefuse { t: 'refuse'; reason: string; text: string }
export interface RoomPlayer {
  id: number;
  name: string;
  classId: ClassId | null;
  ready: boolean;
  connected: boolean;
  host: boolean;
  /** 对局里是几号（Fighter.id）；还没开打 / 这一局没他为 null。 */
  seat: number | null;
}
/** 房间现在什么样（有人进出、准备、开打、打完都发一次）。 */
export interface ServerRoom { t: 'room'; phase: 'lobby' | 'playing' | 'ended'; players: RoomPlayer[]; you: number }
/** 开打（或者中途连回来）：你是几号、这一局的公开编号、现在第几步、底稿。 */
export interface ServerBegin { t: 'begin'; seat: number; matchId: number; tick: number; base: NetBase }
/** 一步。ack = 你的操作服务器已经用到第几条（seq）。其余是 NetPatch。 */
export interface ServerTick extends NetPatch { t: 'tick'; ack: number }
/** 打完了。名次表按名次从前到后。 */
export interface ServerOver {
  t: 'over';
  matchId: number;
  tick: number;
  winnerSeat: number;
  standings: { seat: number; name: string; rank: number; kills: number; classId: ClassId | null }[];
}
export interface ServerPong { t: 'pong'; at: number; now: number }
/** 给人看的一句提示（谁掉线了、房主换人了……）。 */
export interface ServerNotice { t: 'notice'; kind: string; text: string }

export type ServerMessage = ServerWelcome | ServerRefuse | ServerRoom | ServerBegin | ServerTick | ServerOver | ServerPong | ServerNotice;

/** 不让进的几种原因（ServerRefuse.reason）。 */
export const REFUSE = {
  protocol: 'protocol',
  build: 'build',
  full: 'full',
  badHello: 'bad-hello',
  flood: 'flood',
  /** 同一个地址进房间的人已经到上限了。 */
  crowded: 'crowded',
  /** 房间里的一局还在用旧版本打（服务器已经换了新版）：新网页的人要等这一局打完，刷新没用。 */
  oldRoom: 'old-room',
} as const;

// ───────────────────────── 安全地读客户端的消息 ─────────────────────────

const has = Object.prototype.hasOwnProperty;
function own(raw: object, key: string): unknown {
  return has.call(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;
}

/** 短字符串：必须是字符串；只留可见的 ASCII，截到上限。 */
function shortText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.replace(/[^\x21-\x7e]/g, '').slice(0, NET_LIMITS.shortText);
}

const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

/** 这段文字按 UTF-8 是多少字节。 */
function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      // 代理对：两个码元合起来 4 个字节。
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * 读一条客户端发来的消息。不合格返回 null（调用的人据此计数、断开）。
 * text 必须是字符串；超过 maxBytes 字节的不解析直接丢。
 */
export function parseClientMessage(text: unknown, maxBytes: number = NET_LIMITS.messageBytes): ClientMessage | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > maxBytes || (text.length * 3 > maxBytes && utf8Bytes(text) > maxBytes)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  switch (own(raw, 't')) {
    case 'hello': {
      const protocol = own(raw, 'protocol');
      const build = shortText(own(raw, 'build'));
      const name = own(raw, 'name');
      if (typeof protocol !== 'number' || !Number.isInteger(protocol) || build === null) return null;
      const out: ClientHello = {
        t: 'hello', protocol, build,
        // 名字先只截长度；洗干净、去重由房间调 cleanName（那时才知道已经有哪些名字）。
        name: typeof name === 'string' ? name.slice(0, 64) : '',
        aspect: clampAspect(own(raw, 'aspect')),
      };
      const token = own(raw, 'token');
      if (typeof token === 'string' && TOKEN.test(token)) out.token = token;
      return out;
    }
    case 'pick': {
      const classId = own(raw, 'classId');
      if (classId === null) return { t: 'pick', classId: null };
      const at = CLASS_IDS.indexOf(classId as ClassId);
      return at < 0 ? null : { t: 'pick', classId: CLASS_IDS[at]! };
    }
    case 'start':
      return { t: 'start' };
    case 'again':
      return { t: 'again' };
    case 'in': {
      const seq = own(raw, 'seq');
      const input = own(raw, 'input');
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
      if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
      const uid = own(raw, 'lootUid');
      const out: ClientIn = { t: 'in', seq, input: cleanInput(input), lootUid: typeof uid === 'number' && Number.isSafeInteger(uid) && uid > 0 ? uid : 0 };
      const aspect = own(raw, 'aspect');
      if (typeof aspect === 'number' && Number.isFinite(aspect)) out.aspect = clampAspect(aspect);
      return out;
    }
    case 'ping': {
      const at = own(raw, 'at');
      return typeof at === 'number' && Number.isFinite(at) ? { t: 'ping', at } : null;
    }
    default:
      return null;
  }
}

/**
 * 客户端读服务器的消息：服务器是自己人，这里只管“是不是一条认识的消息”，内容的核对在各自用的地方
 * （补丁由 net-replica.ts 的 applyTick 核对）。不认识返回 null。
 */
export function parseServerMessage(text: unknown): ServerMessage | null {
  if (typeof text !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  switch (own(raw, 't')) {
    case 'welcome': case 'refuse': case 'room': case 'begin': case 'tick': case 'over': case 'pong': case 'notice':
      return raw as ServerMessage;
    default:
      return null;
  }
}

// ───────────────────────── 名字 ─────────────────────────

/**
 * 不许真人用的名字：电脑的名字、怪的名字、“凋零风暴”。
 * 镜头在人倒下以后是按“被谁打倒”的名字去找人的，真人要是叫“凋零风暴”，被风暴带走的人的镜头就会跟到他身上。
 */
export function reservedNames(): string[] {
  return [...BOT_NAMES, ...MONSTER_TIERS.map((m) => m.name), CIRCLE_KILLER_NAME];
}

/**
 * 名字里不许有的字：控制字符、格式字符（包括会把文字方向反过来的那几个）、没人用的码位、行 / 段分隔符，
 * 再加上“不显示出来”的字——Unicode 标明默认不显示的（变体选择符、组合用连接符、韩文填充符……）和盲文空格。
 * 留着它们，就能叫一个空白的名字，或者叫一个和别人、和“凋零风暴”肉眼分不出来的名字。
 */
const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\u3164\u115f\u1160\uffa0]/gu;

/** 比较重名用的样子：全角半角、大小写不同、夹了看不见的字，都算同一个名字。 */
function nameKey(name: string): string {
  return name.normalize('NFKC').replace(UNSEEN, '').toLowerCase();
}

function firstPoints(text: string, count: number): string {
  return Array.from(text).slice(0, count).join('');
}

/**
 * 把想叫的名字收拾成能用的：
 *  - 不是字符串当成空的；
 *  - 去掉控制字符、看不见的格式字符（包括会把文字方向反过来的那几个）、没人用的码位、不显示出来的字（见 UNSEEN）；
 *    连着的空白并成一个空格，去掉首尾空白；
 *  - 最多 8 个字（按码点算，表情也算一个字）；
 *  - 空了就叫“玩家N”（N = fallbackNumber）；
 *  - 和 taken 里的重名（全角半角、大小写不同也算）就在后面加 2、3……，加了以后仍然不超过 8 个字。
 * 防不了的：长得像的不同文字（比如西里尔字母的 а 和拉丁字母的 a）。镜头找人按名字精确相等比，不受影响。
 * taken = 已经被占的名字：房间里其他真人的名字 + reservedNames()。
 */
export function cleanName(raw: unknown, taken: readonly string[], fallbackNumber = 1): string {
  const limit = NET_LIMITS.nameLength;
  let name = typeof raw === 'string' ? raw.slice(0, 256) : '';
  name = name.replace(UNSEEN, '').normalize('NFC').replace(/\s+/gu, ' ').trim();
  name = firstPoints(name, limit).trim();
  if (name === '') name = `玩家${Number.isSafeInteger(fallbackNumber) && fallbackNumber > 0 ? fallbackNumber : 1}`;
  const used = new Set<string>();
  for (let i = 0; i < taken.length; i++) used.add(nameKey(String(taken[i])));
  if (!used.has(nameKey(name))) return name;
  for (let n = 2; n < 10000; n++) {
    const tail = String(n);
    const candidate = firstPoints(name, limit - tail.length).trim() + tail;
    if (!used.has(nameKey(candidate))) return candidate;
  }
  return name;
}

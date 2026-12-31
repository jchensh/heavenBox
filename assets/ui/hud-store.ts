/**
 * HUD 的数据仓库（纯逻辑，不碰 DOM）：收消息 → 更新状态。
 *  - 用 matchId 丢掉上一局的过期消息；来了更大的 matchId 就清空播报、从新一局开始。
 *  - 局号倒退的自救：引擎那边如果被整个重建（比如开发时热更新只重建了玩法 Worker），局号会从 1 重新数，
 *    而页面这边还记着更大的局号。同一个端口上的消息是按顺序到的，真正的“上一局残留”只会是零星几条，
 *    所以出现下面任一情况就认定是新会话，按新一局处理，而不是永远丢弃：
 *      a) 小局号的状态包，比赛时间还在开头（≤ RESYNC_EARLY_SECONDS）；
 *      b) 同一个小局号的状态包连续来了 RESYNC_STALE_STATES 条，中间没有任何当前局的消息；
 *      c) 局号没变，但比赛时间明显倒退了（同一局里比赛时间只会往前走）。
 *  - 击杀播报最多留 5 条、装备提示（换上 / 自动分解 / 拾取中断 / 稀有掉落 / 流派成型和掉级）最多 3 条，过一段时间自动过期。
 *    自动分解的提示很低调，而且连着来的会并进同一条（“自动分解 ×3，余烬 +42”），不刷屏。
 *  - 记录“战力涨了多少”，界面用它闪一下战力数字。
 *  - 首领（烬冠古龙）会换代：新一代出现（'boss-spawn'）和被打死都进击杀播报，用醒目的“首领”样式。
 *    “被打死”有三个来源，哪个先到都行，同一代只出一条、后到的把内容补全：
 *      a) 状态包里 boss.alive 从 true 变 false（一定会有；带“下一代还有多久”）；
 *      b) 'boss-kill' 事件（带是谁打死的；引擎侧发了才有）；
 *      c) 自己打死首领时的 'monster-kill'（tier = BOSS_TIER；这时知道是自己打死的）。
 *  - 局域网对战（状态包带着 net）：一局从头到尾不会倒带，所以不看“比赛时间倒退”——选职业时时间是 0、掉线时引擎可能发一包空的、
 *    连回来又接上，这些都不是新的一局，认错了会把玩家已经确认的职业冲掉。改成看房间走到哪一段（NetStage）：
 *    “还没开打”（进房间 / 选职业 / 进不去）和“开打以后”（对局中 / 打完等房主）之间每换一次，就是新的一段，按新一局处理
 *    （清播报、收结算、每局只发一次的设置重发一次）。掉线（lost）算在它之前的那一段里；进过对局以后又报“正在进房间”
 *    （connecting，重连时可能这么报）、或者中间有一包没带 net，也沿用之前那一段，不当成回到开打前。局号变大照旧算新一局。
 */
import type { HudEvent, HudMessage, HudNet, HudState } from '../shared/royale-protocol.ts';
import { BOSS_TIER } from '../sim/config.ts';
import {
  autoDismantleToastText, bossKillFeedText, bossSpawnFeedText, killFeedParts, killFeedText, lootCloseText, rareDropText, rarityColor, replaceToastText,
  type FeedPart,
} from './hud-format.ts';
import { styleTierText } from './class-format.ts';
import { rarityStyle } from './rarity-style.ts';
import { showdownFeedText } from './showdown-format.ts';

export const FEED_MAX = 5;
export const FEED_TTL_MS = 7000;
export const TOAST_MAX = 3;
export const TOAST_TTL_MS = 3500;
/** “流派成型”那条提示的颜色：和顶部的金色横幅是一回事，借用辉金那一档的金色。 */
const STYLE_UP_COLOR = rarityColor(4);
/** 过期前这么久开始变淡。 */
export const FADE_MS = 1000;
/** 小局号的状态包，比赛时间不超过这么多秒就直接认作新会话。 */
export const RESYNC_EARLY_SECONDS = 1;
/** 同一个小局号的状态包连续来这么多条（约 15 条 / 秒）也认作新会话。 */
export const RESYNC_STALE_STATES = 8;
/** 同一局号里比赛时间倒退超过这么多秒，认作新会话。 */
export const RESYNC_REWIND_SECONDS = 0.5;

/** 局域网对战走到哪一段：pre = 还没开打，match = 开打以后（含打完等房主）。 */
export type NetStage = 'pre' | 'match';

/** 这个阶段算哪一段；掉线、正在进房间（重连时可能这么报）沿用之前那一段（之前不知道就当还没开打）。 */
export function netStageOf(phase: HudNet['phase'], before: NetStage | null): NetStage {
  if (phase === 'lost' || phase === 'connecting') return before ?? 'pre';
  return phase === 'playing' || phase === 'ended' ? 'match' : 'pre';
}

export interface FeedEntry {
  id: number;
  text: string;
  /** 和自己有关（高亮）。 */
  self: boolean;
  /** 死于凋零风暴。 */
  circle: boolean;
  /** 全场大事（首领新一代出现 / 被打死，王冠决战开始）：用醒目的样式。 */
  boss: boolean;
  /** 名字旁边要画职业图标时，这句话拆成的几段（合起来就是 text）。 */
  parts?: FeedPart[];
  bornMs: number;
}

/** 这一局里最近一次“首领被打死”的播报（同一代只出一条，后到的消息往里补）。 */
export interface BossKillNote {
  generation: number;
  /** 谁打死的；还不知道为空串。 */
  killer: string;
  self: boolean;
  /** 下一代还有几秒（-1 = 不会再有）；还不知道为 null。 */
  secondsToReturn: number | null;
  /** 对应的那条播报的 id。 */
  entryId: number;
}

export interface ToastEntry {
  id: number;
  text: string;
  /** 品质颜色；null = 普通提示。 */
  color: string | null;
  /** 醒目的提示（换上了更强的装备、稀有掉落）；false = 普通的灰色小提示。 */
  equipped: boolean;
  /** 彩色档（烬冠）：提示用循环变色。 */
  rainbow: boolean;
  /** 自动分解的合并提示：已经并了几件、一共多少余烬；其他提示为 null。 */
  auto: { count: number; exp: number } | null;
  bornMs: number;
}

export interface HudStore {
  /** 当前认的局号；-1 = 还没收到过消息。 */
  matchId: number;
  hud: HudState | null;
  feed: FeedEntry[];
  toasts: ToastEntry[];
  /** 战力每涨一次加 1（界面比较这个数来决定要不要播闪光）。 */
  powerPulse: number;
  /** 最近一次涨了多少战力。 */
  powerGain: number;
  nextId: number;
  /** 正在连续收到的小局号（-1 = 没有）和已经连续收到的状态包条数。 */
  staleId: number;
  staleStates: number;
  /** 最近一次“首领被打死”的播报；这一局还没有为 null。 */
  bossKill: BossKillNote | null;
  /** 局域网对战走到哪一段；单机 / 还没收到过带 net 的状态包为 null。收到过以后，没带 net 的状态包不改它。 */
  netStage: NetStage | null;
}

export type StoreResult =
  /** 上一局的消息，已丢弃。 */
  | { kind: 'stale' }
  | { kind: 'state'; newMatch: boolean; state: HudState }
  | { kind: 'event'; newMatch: boolean; event: HudEvent };

export function createHudStore(): HudStore {
  return { matchId: -1, hud: null, feed: [], toasts: [], powerPulse: 0, powerGain: 0, nextId: 1, staleId: -1, staleStates: 0, bossKill: null, netStage: null };
}

function beginMatch(store: HudStore, matchId: number): void {
  store.matchId = matchId;
  store.hud = null;
  store.feed = [];
  store.toasts = [];
  store.powerGain = 0;
  store.staleId = -1;
  store.staleStates = 0;
  store.bossKill = null;
}

function pushFeed(store: HudStore, entry: Omit<FeedEntry, 'id' | 'bornMs'>, nowMs: number): FeedEntry {
  const row: FeedEntry = { id: store.nextId++, bornMs: nowMs, ...entry };
  store.feed.push(row);
  if (store.feed.length > FEED_MAX) store.feed.splice(0, store.feed.length - FEED_MAX);
  return row;
}

/**
 * 记一次“第 generation 代首领被打死”。同一代已经播报过就把新知道的内容（谁打死的 / 下一代还有多久）补进那一条，
 * 不再出第二条；那一条已经过期被清掉了就算了（不为补一个字段把旧消息再翻出来）。
 */
function noteBossKill(
  store: HudStore,
  info: { generation: number; killer?: string; self?: boolean; secondsToReturn?: number },
  nowMs: number,
): void {
  const generation = Math.max(1, Math.round(info.generation));
  const prev = store.bossKill?.generation === generation ? store.bossKill : null;
  const note: BossKillNote = {
    generation,
    killer: info.killer || prev?.killer || '',
    self: (info.self ?? false) || (prev?.self ?? false),
    secondsToReturn: info.secondsToReturn ?? prev?.secondsToReturn ?? null,
    entryId: prev?.entryId ?? -1,
  };
  const text = bossKillFeedText(note.generation, note.killer, note.secondsToReturn);
  if (prev === null) {
    note.entryId = pushFeed(store, { text, self: note.self, circle: false, boss: true }, nowMs).id;
  } else {
    const row = store.feed.find((e) => e.id === prev.entryId);
    if (row) {
      row.text = text;
      row.self = note.self;
    }
  }
  store.bossKill = note;
}

/** 小局号的消息：是该丢的残留（false），还是引擎重建后的新会话（true）。 */
function isNewSession(store: HudStore, message: HudMessage): boolean {
  // 事件不带比赛时间，单凭它判断不了：丢掉，也不打断计数。
  if (message.type !== 'br-hud') return false;
  if (message.timeSec <= RESYNC_EARLY_SECONDS) return true;
  if (store.staleId !== message.matchId) {
    store.staleId = message.matchId;
    store.staleStates = 0;
  }
  store.staleStates++;
  return store.staleStates >= RESYNC_STALE_STATES;
}

function pushToast(store: HudStore, toast: Omit<ToastEntry, 'id' | 'bornMs'>, nowMs: number): void {
  store.toasts.push({ id: store.nextId++, bornMs: nowMs, ...toast });
  if (store.toasts.length > TOAST_MAX) store.toasts.splice(0, store.toasts.length - TOAST_MAX);
}

/** 处理一条消息（原地修改 store）。nowMs 由调用方给（测试里可控）。 */
export function applyMessage(store: HudStore, message: HudMessage, nowMs: number): StoreResult {
  let newMatch = message.matchId > store.matchId;
  // 局域网对战的状态包：这一包算哪一段（不是对战 / 不是状态包为 null）。已经在对战里、这一包却没带 net：沿用之前那一段。
  const stage = message.type !== 'br-hud' ? null : message.net === undefined ? store.netStage : netStageOf(message.net.phase, store.netStage);
  if (message.matchId < store.matchId) {
    if (!isNewSession(store, message)) return { kind: 'stale' };
    newMatch = true;
  } else if (stage !== null && store.netStage !== null) {
    // 对战里不看时间倒退，只看房间换没换段。
    if (stage !== store.netStage) newMatch = true;
  } else if (
    !newMatch && message.type === 'br-hud' && store.hud !== null &&
    message.timeSec < store.hud.timeSec - RESYNC_REWIND_SECONDS
  ) {
    newMatch = true;
  }
  if (message.type === 'br-hud') store.netStage = stage;
  if (newMatch) beginMatch(store, message.matchId);
  else if (store.staleId !== -1) {
    // 当前局的消息还在来：之前那几条小局号确实只是残留。
    store.staleId = -1;
    store.staleStates = 0;
  }

  if (message.type === 'br-hud') {
    const before = store.hud;
    // 同一局里战力上涨才闪（新一局的第一帧不算）。
    if (before && message.self.power > before.self.power) {
      store.powerPulse++;
      store.powerGain = message.self.power - before.self.power;
    }
    // 同一局里首领从活着变成死了：播报一条（新一局的第一帧不算；generation 这时还是刚死的那一代）。
    if (before && before.boss?.alive && message.boss && !message.boss.alive) {
      noteBossKill(store, { generation: message.boss.generation, secondsToReturn: message.boss.secondsToReturn }, nowMs);
    }
    store.hud = message;
    return { kind: 'state', newMatch, state: message };
  }

  if (message.kind === 'kill') {
    const parts = killFeedParts(message);
    pushFeed(store, { text: killFeedText(message), self: message.selfInvolved, circle: message.byCircle, boss: false, ...(parts === null ? {} : { parts }) }, nowMs);
  } else if (message.kind === 'boss-spawn') {
    pushFeed(store, { text: bossSpawnFeedText(message.generation, message.maxHp, message.atk), self: false, circle: false, boss: true }, nowMs);
  } else if (message.kind === 'showdown') {
    if (message.stage === 'warning') pushFeed(store, { text: showdownFeedText(message), self: message.opponent !== '', circle: false, boss: true }, nowMs);
  } else if (message.kind === 'boss-kill') {
    noteBossKill(store, {
      generation: message.generation, killer: message.killer, self: message.selfInvolved, secondsToReturn: message.secondsToReturn,
    }, nowMs);
  } else if (message.kind === 'monster-kill' && message.tier >= BOSS_TIER) {
    // 自己打死了首领。第几代看最近的状态包（代数只在下一代出现时才加 1，所以这时一定还是刚死的那一代）。
    noteBossKill(store, { generation: store.hud?.boss?.generation ?? 1, killer: store.hud?.self.name ?? '', self: true }, nowMs);
  } else if (message.kind === 'loot-replace') {
    const up = message.powerAfter > message.powerBefore;
    pushToast(store, {
      text: replaceToastText(message.slot, message.rarity, message.powerBefore, message.powerAfter),
      color: rarityColor(message.rarity), equipped: up, rainbow: up && rarityStyle(message.rarity).rainbow, auto: null,
    }, nowMs);
  } else if (message.kind === 'loot-dismantle') {
    // 手动分解不出提示（余烬条那边会冒“余烬 +N”）；自动分解出一条低调的，连着来的并在一起。
    if (message.auto) {
      const last = store.toasts[store.toasts.length - 1];
      if (last?.auto && nowMs - last.bornMs < TOAST_TTL_MS - FADE_MS) {
        last.auto = { count: last.auto.count + 1, exp: last.auto.exp + message.exp };
        last.text = autoDismantleToastText(last.auto.count, last.auto.exp);
        last.bornMs = nowMs;
      } else {
        pushToast(store, { text: autoDismantleToastText(1, message.exp), color: null, equipped: false, rainbow: false, auto: { count: 1, exp: message.exp } }, nowMs);
      }
    }
  } else if (message.kind === 'style-tier') {
    // 升级除了顶部横幅（hud-view）再留一条金色提示：横幅可能被首领 / 决战的压住或马上被别的顶掉；掉级只出一条普通提示。
    const up = message.to > message.from;
    if (message.to !== message.from) pushToast(store, { text: styleTierText(message.classId, message.from, message.to), color: up ? STYLE_UP_COLOR : null, equipped: up, rainbow: false, auto: null }, nowMs);
  } else if (message.kind === 'loot-close') {
    const text = lootCloseText(message.reason);
    if (text !== '') pushToast(store, { text, color: null, equipped: false, rainbow: false, auto: null }, nowMs);
  } else if (message.kind === 'rare-drop') {
    pushToast(store, {
      text: rareDropText(message.slot, message.rarity), color: rarityColor(message.rarity), equipped: true,
      rainbow: rarityStyle(message.rarity).rainbow, auto: null,
    }, nowMs);
  }
  return { kind: 'event', newMatch, event: message };
}

/** 去掉过期的播报；有变化返回 true。 */
export function expireEntries(store: HudStore, nowMs: number): boolean {
  const feed = store.feed.filter((e) => nowMs - e.bornMs < FEED_TTL_MS);
  const toasts = store.toasts.filter((e) => nowMs - e.bornMs < TOAST_TTL_MS);
  const changed = feed.length !== store.feed.length || toasts.length !== store.toasts.length;
  store.feed = feed;
  store.toasts = toasts;
  return changed;
}

/** 这条播报是否该开始变淡了。 */
export function isFading(bornMs: number, ttlMs: number, nowMs: number): boolean {
  return nowMs - bornMs >= ttlMs - FADE_MS;
}

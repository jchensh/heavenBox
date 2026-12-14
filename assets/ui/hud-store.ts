/**
 * HUD 的数据仓库（纯逻辑，不碰 DOM）：收消息 → 更新状态。
 *  - 用 matchId 丢掉上一局的过期消息；来了更大的 matchId 就清空播报、从新一局开始。
 *  - 局号倒退的自救：引擎那边如果被整个重建（比如开发时热更新只重建了玩法 Worker），局号会从 1 重新数，
 *    而页面这边还记着更大的局号。同一个端口上的消息是按顺序到的，真正的“上一局残留”只会是零星几条，
 *    所以出现下面任一情况就认定是新会话，按新一局处理，而不是永远丢弃：
 *      a) 小局号的状态包，比赛时间还在开头（≤ RESYNC_EARLY_SECONDS）；
 *      b) 同一个小局号的状态包连续来了 RESYNC_STALE_STATES 条，中间没有任何当前局的消息；
 *      c) 局号没变，但比赛时间明显倒退了（同一局里比赛时间只会往前走）。
 *  - 击杀播报最多留 5 条、装备提示（换上 / 自动分解 / 拾取中断 / 稀有掉落）最多 3 条，过一段时间自动过期。
 *    自动分解的提示很低调，而且连着来的会并进同一条（“自动分解 ×3，余烬 +42”），不刷屏。
 *  - 记录“战力涨了多少”，界面用它闪一下战力数字。
 */
import type { HudEvent, HudMessage, HudState } from '../shared/royale-protocol.ts';
import { autoDismantleToastText, killFeedText, lootCloseText, rareDropText, rarityColor, replaceToastText } from './hud-format.ts';
import { rarityStyle } from './rarity-style.ts';

export const FEED_MAX = 5;
export const FEED_TTL_MS = 7000;
export const TOAST_MAX = 3;
export const TOAST_TTL_MS = 3500;
/** 过期前这么久开始变淡。 */
export const FADE_MS = 1000;
/** 小局号的状态包，比赛时间不超过这么多秒就直接认作新会话。 */
export const RESYNC_EARLY_SECONDS = 1;
/** 同一个小局号的状态包连续来这么多条（约 15 条 / 秒）也认作新会话。 */
export const RESYNC_STALE_STATES = 8;
/** 同一局号里比赛时间倒退超过这么多秒，认作新会话。 */
export const RESYNC_REWIND_SECONDS = 0.5;

export interface FeedEntry {
  id: number;
  text: string;
  /** 和自己有关（高亮）。 */
  self: boolean;
  /** 死于凋零风暴。 */
  circle: boolean;
  bornMs: number;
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
}

export type StoreResult =
  /** 上一局的消息，已丢弃。 */
  | { kind: 'stale' }
  | { kind: 'state'; newMatch: boolean; state: HudState }
  | { kind: 'event'; newMatch: boolean; event: HudEvent };

export function createHudStore(): HudStore {
  return { matchId: -1, hud: null, feed: [], toasts: [], powerPulse: 0, powerGain: 0, nextId: 1, staleId: -1, staleStates: 0 };
}

function beginMatch(store: HudStore, matchId: number): void {
  store.matchId = matchId;
  store.hud = null;
  store.feed = [];
  store.toasts = [];
  store.powerGain = 0;
  store.staleId = -1;
  store.staleStates = 0;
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
  if (message.matchId < store.matchId) {
    if (!isNewSession(store, message)) return { kind: 'stale' };
    newMatch = true;
  } else if (
    !newMatch && message.type === 'br-hud' && store.hud !== null &&
    message.timeSec < store.hud.timeSec - RESYNC_REWIND_SECONDS
  ) {
    newMatch = true;
  }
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
    store.hud = message;
    return { kind: 'state', newMatch, state: message };
  }

  if (message.kind === 'kill') {
    store.feed.push({
      id: store.nextId++,
      text: killFeedText(message),
      self: message.selfInvolved,
      circle: message.byCircle,
      bornMs: nowMs,
    });
    if (store.feed.length > FEED_MAX) store.feed.splice(0, store.feed.length - FEED_MAX);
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

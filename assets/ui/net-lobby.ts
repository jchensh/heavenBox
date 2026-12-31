/**
 * 局域网对战时选职业界面的“房间那一半”（纯逻辑，不碰 DOM）：现在走到哪一步、按钮上写什么、下面那行字写什么。
 * 界面本身在 class-select-view.ts，名单在 net-room-view.ts。
 *
 * 一共这几步（LobbyStage）：
 *   connecting 正在进房间（还没连上，什么都不能点）
 *   refused    进不去（只剩一句原因，什么都不能点）
 *   offline    掉线了正在重连（什么都不能点，屏幕上另有一条“断开了”的横幅）
 *   waiting    这一局已经开打了才进来：等下一局（什么都不能点）
 *   picking    选职业，还没确认（能选、能确认）
 *   ready-guest 已经确认，不是房主：等房主开战
 *   readying   已经确认，是房主，但服务器的名单里自己还没变成“已准备”：先等一下，还不能开战（最多等到确认重来的那 2 秒）
 *   ready-host 已经确认，是房主，名单里自己也是“已准备”了：可以点“开战”
 *   starting   房主刚点了“开战”，等服务器（防连点；2 秒还没开就放开重点）
 *   closing    已经开打，界面马上收起
 */
import type { HudClassSelect, HudNet } from '../shared/royale-protocol.ts';
import type { NetStage } from './hud-store.ts';

export type LobbyStage = 'connecting' | 'refused' | 'offline' | 'waiting' | 'picking' | 'ready-guest' | 'readying' | 'ready-host' | 'starting' | 'closing';

/** 房主点了“开战”以后，这么久房间还停在选职业（服务器没答应），按钮放开让他再点（毫秒）。 */
export const START_RETRY_MS = 2000;
/** 自己确认了职业以后，这么久服务器的名单里自己还是“没准备”，就当这次没送到，放开让他再确认（毫秒）。 */
export const CONFIRM_RETRY_MS = 2000;
/** 确认职业以后这么久以内的“开战”不算：按两下空格 / 回车不该一下子就开打，别人还没选呢（毫秒）。 */
export const START_ARM_MS = 400;

/** 网址带 vs=1、引擎还没发来房间状态时，界面先按“正在进房间”画。 */
export const NET_CONNECTING: HudNet = { phase: 'connecting', host: false, waiting: false, players: [], notice: '', pingMs: -1 };

/**
 * 对战里选职业界面该不该开着：引擎带着 classSelect 就开（和单机一样）；
 * 另外，房间还没开打的那一段（进房间 / 选职业 / 进不去，以及在这几步里掉线、重连）一定开着，哪怕引擎那一包里没带 classSelect：
 * 选职业时掉线不该把界面收掉、露出底下还没开打的画面，点过还没确认的卡片也不该丢。
 * stage = 仓库记的“房间走到哪一段”（hud-store.ts 的 netStage；还不知道为 null，当还没开打）。
 */
export function lobbySelect(select: HudClassSelect | null | undefined, stage: NetStage | null): HudClassSelect | null {
  if (select) return select;
  return stage === 'match' ? null : { chosen: null };
}

/** 对局已经开打了（对局中 / 打完等房主）：每局只发一次的那几条命令这时才发；进房间、选职业、掉线的时候都不发。 */
export const matchStarted = (net: Pick<HudNet, 'phase'>): boolean => net.phase === 'playing' || net.phase === 'ended';

/** 现在走到哪一步。confirmed = 自己确认过职业了；starting = 房主刚点过“开战”还在等。 */
export function lobbyStage(net: HudNet, confirmed: boolean, starting: boolean): LobbyStage {
  switch (net.phase) {
    case 'connecting': return 'connecting';
    case 'refused': return 'refused';
    case 'lost': return 'offline';
    case 'lobby':
      if (net.waiting) return 'waiting';
      if (!confirmed) return 'picking';
      if (!net.host) return 'ready-guest';
      // 名单里有自己那一行就以它为准：服务器还没把自己记成“已准备”时开战，自己会被随机分一个职业。名单里还没有自己就只看本地。
      if (net.players.some((p) => p.self && !p.ready)) return 'readying';
      return starting ? 'starting' : 'ready-host';
    default: return 'closing';
  }
}

/** 这一步能不能选职业、确认。 */
export const canPick = (stage: LobbyStage): boolean => stage === 'picking';
/** 这一步界面上什么都不能点（卡片压暗、按钮是灰的）。 */
export const isLocked = (stage: LobbyStage): boolean => stage === 'connecting' || stage === 'offline' || stage === 'waiting' || stage === 'closing' || stage === 'refused';

/** 房间里几个人准备好了 / 一共几个人（掉线的也算在名单里）。 */
export function readyCount(net: Pick<HudNet, 'players'>): { ready: number; total: number } {
  let ready = 0;
  for (const p of net.players) if (p.ready) ready += 1;
  return { ready, total: net.players.length };
}

/** “（已准备 2 / 3）” */
function readyText(net: Pick<HudNet, 'players'>): string {
  const { ready, total } = readyCount(net);
  return `（已准备 ${ready} / ${total}）`;
}

/** 那颗大按钮上写什么。className = 现在停在哪个职业上（“血契”）。 */
export function lobbyButtonText(stage: LobbyStage, net: Pick<HudNet, 'players'>, className: string): string {
  switch (stage) {
    case 'connecting': return '正在进房间…';
    case 'refused': return '';
    case 'offline': return '正在重连…';
    case 'waiting': return '等下一局';
    case 'picking': return `选定${className}`;
    case 'ready-guest': return `等房主开战${readyText(net)}`;
    case 'readying': return '正在准备…';
    case 'ready-host': return `开战${readyText(net)}`;
    case 'starting': return '正在开战…';
    case 'closing': return '准备开战…';
  }
}

/** 进不去又没给原因时写的话。 */
export const REFUSED_TEXT = '进不了房间';

/** 按钮下面那行字。 */
export function lobbyNoteText(stage: LobbyStage, net: Pick<HudNet, 'host' | 'notice'>): string {
  switch (stage) {
    // 一直连不上时引擎会给一句原因（比如“请用地址打开”）：有就显示它，不能一直只是“正在进房间…”。
    case 'connecting': return net.notice.trim() === '' ? '正在进房间…' : net.notice;
    case 'refused': return net.notice.trim() === '' ? REFUSED_TEXT : net.notice;
    case 'offline': return '和服务器断开了，正在重连…';
    case 'waiting': return '这一局已经开打了，等下一局';
    case 'picking': return net.host ? '你是房主：先选定自己的职业，再点开战' : '选定职业就算准备好了，房主点开战就开打';
    case 'ready-guest':
    case 'readying':
    case 'ready-host':
    case 'starting': return '开战时还没选的人随机分一个职业，空位由电脑补上';
    case 'closing': return '';
  }
}

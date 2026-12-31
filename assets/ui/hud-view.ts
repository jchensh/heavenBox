/**
 * HUD 总控：把端口收到的消息变成界面。
 *   端口消息 → hud-store（丢过期局、攒播报）→ 各个小视图（小地图 / 头顶标签 / 飘字 / 播报 / 结算，
 *   “变强了”的那一套：战力面板 power-view、升级横幅 upgrade-banner-view、连杀 streak-view、一击必杀 kill-pop-view，
 *   以及第 3 轮的：对比窗口 loot-panel-view、拾取提示 loot-prompt-view、掉落物标签 loot-labels-view、
 *   阶位和余烬 realm-view、六个战斗属性 attrs-view、装备格 gear-slots-view、设置 settings-view）。
 *   有职业时再加：选职业界面 class-select-view、护盾 / 持续状态 / 流派 class-status-view；技能格 skills-view 有没有职业都用。
 * 约定：
 *  - 只用 addEventListener + start() 听端口，不覆盖 port.onmessage，也不关闭端口（端口是借来的）。
 *  - 整个 HUD 不接收鼠标，能点的只有：结算的“再来一局 / 换职业”、对比窗口的“替换 / 分解”、拾取提示条、设置齿轮和设置面板，以及整个选职业界面。
 *    指针进出这些地方时发 'ui-pointer' 命令（ui-pointer.ts），引擎那边就不会把这次按键当成“朝指针走”。
 *  - 搜刮的键盘（F / 1 / 2）和 R 一样只归引擎侧读；HUD 只提供能用鼠标点的按钮，点了发 HudCommand，由引擎变成下一步的输入。
 *  - “变强了”的表现由两种事件触发：'loot-replace'（战力涨了才算）和 'realm-up'。对比窗口、提示条、阶位、装备格都只看 HudState。
 *  - 自动分解门槛：玩家在设置里选的值存在 localStorage，每一局收到第一条状态后重发一次（引擎重建、刷新页面后也不丢）。
 *  - R 键重开只归引擎侧管（assets/game 从引擎输入里读 R，并用 canRestart() 把关）。HUD 不监听 R：
 *    两边都处理的话，一次按键可能先后触发两次重开（引擎先重开一次，HUD 的命令晚一步到又重开一次）。
 *    引擎在焦点留在界面里时收不到键盘，所以按钮点完必须失焦（见 restart / result-view.ts）。
 *  - 需要逐帧推进的动画（战力数字滚动、连杀倒计时、横幅到点收起）走 env.requestFrame，只在有东西在动时才跑；
 *    没有 requestFrame 的环境（测试）里靠每条状态消息推进，结果一样只是没那么顺。
 *  - 网址参数 ?auto=1 / ?speed=N：每一局收到第一条状态后各发一次调试命令（无界面验收用）；正停在选职业界面时，等开打了再发。
 *  - 选职业：HudState.classSelect 带着就打开界面；网址写了 ?class=… 或是截图 / 代打（见 url-options.ts）时不打开，直接替玩家选好。
 *    没有职业的局（self.cls、labels[].classId 这些字段都不带）整个 HUD 和职业系统之前一样。
 *  - 首领换代：'boss-spawn'（新一代出现在中心）用顶部那条横幅播“烬冠古龙·二代 降临！”（类名 boss：龙焰色、停留更久）并响一声低吼；
 *    顶部横幅只有一条，谁后来谁顶掉前面的，所以首领横幅亮着的头几秒（BOSS_BANNER_HOLD_MS）里普通横幅
 *    （击败玩家 / 稀有掉落 / 风暴 / 威名晋升）不顶它——它们各自还有战报、提示条、风暴状态行和声音，不会丢信息。
 *    首领死着、还会有下一代时，风暴状态行后面接一句“烬冠古龙·三代 02:10 后降临”。战报里的首领消息见 hud-store.ts。
 *  - 顶部的风暴牌（storm-view.ts）把状态行拆成小字状态和大字倒计时；主角脚下另有一条小血条和两颗技能灯（foot-view.ts）。
 *  - 王冠决战（只剩两人）：状态行改成“王冠决战 00:08 后风暴收拢 · 对手 布兰德 43 米”，预告、收拢、合拢开始时出横幅、响一声（停留和合拢完毕只改状态行；文字见 showdown-format.ts）。
 *  - 局域网对战（docs/lan-versus.md 第 5 节）。单机（网址不带 vs=1、状态包不带 net）时下面这些一样都不发生：
 *    · 网址带 vs=1：页面打开后发一次 'net-join'（名字、窗口宽高比、页脚的版本号，见 net-join.ts）；
 *      会动规则和节奏的调试参数（代打、加速、展台、看风景、定种子、量数的暂停）一律不认，只认手感档位和地表细节；
 *      class= 只让卡片先停在那个职业上，不替玩家确认。引擎还没发来房间状态时，先按“正在进房间”画，不让玩家点。
 *    · 状态包带着 net：选职业界面同时是房间（class-select-view.ts），确认职业 = 准备好了，房主才有“开战”（发 'net-start'）；
 *      结算不给“重开 / 换职业”，这两条命令在对战里从不发出去（R 键本来就只归引擎管）；倒下以后结算收成一条窄带，
 *      打完了房主点“再来一局”（发 'net-again'）；顶上多一行延迟，掉线时屏幕上压一条“正在重连”（net-status-view.ts）。
 *    · 每局只发一次的那几条（设置重发等）在对战里是“开打以后”发，选职业和掉线的时候不发；什么算新的一局见 hud-store.ts。
 *    · 对战里有一包状态没带 net：沿用上一包的房间状态（不会闪回“正在进房间”，也不会变回单机的结算）。
 *    · 服务器定下来的自己的名字（名单里 self 那一行）记进 localStorage，下次进房间直接用。
 *    · 引擎交过来的口令（'br-net-token'）记进 sessionStorage，'net-join' 带回去：对局中刷新页面还是自己那个座位。
 */
import { BOSS_TIER, CLASSES } from '../sim/config.ts';
import type { ClassId } from '../sim/types.ts';
import { createAttrsView, ATTR_PARTS } from './attrs-view.ts';
import { clampAutoDismantle, loadAutoDismantle, saveAutoDismantle, type StorageLike } from './auto-dismantle-setting.ts';
import { skillNames, styleTierText } from './class-format.ts';
import type { ClassPvSource } from './class-pv.ts';
import { createClassSelectView, PICK_PARTS } from './class-select-view.ts';
import { netJoinCommand, type BuildStampSource } from './net-join.ts';
import { lobbySelect, matchStarted, NET_CONNECTING } from './net-lobby.ts';
import { loadName, saveName } from './net-setting.ts';
import { saveToken } from './net-token.ts';
import { createNetStatusView, NET_PARTS } from './net-status-view.ts';
import { loadKeepMain, saveKeepMain } from './class-setting.ts';
import { CLASS_STATUS_PARTS, createClassStatusView } from './class-status-view.ts';
import { isMinimapTerrainImage, type MinimapTerrainRequest } from '../shared/minimap-terrain-message.ts';
import { isNetTokenMessage } from '../shared/net-token-message.ts';
import { isHudMessage, type HudCommand, type HudEvent, type HudNet, type HudState } from '../shared/royale-protocol.ts';
import { isImpactMessage, type ImpactKind } from '../shared/impact-message.ts';
import { isProbeReport, parseProbe } from '../shared/probe-message.ts';
import { parseGroundDetail } from '../shared/ground-detail-message.ts';
import { installGroundDetailSwitch } from './ground-detail-sink.ts';
import { installProbeHold, publishProbe } from './probe-sink.ts';
import { createDamageView, createHurtEdge, damageFraction } from './damage-view.ts';
import { createFootView, FOOT_PARTS } from './foot-view.ts';
import { replayAnimation, requirePart, setStyle, setText } from './dom-util.ts';
import { createGearSlotsView, SLOT_PARTS } from './gear-slots-view.ts';
import {
  bossKillBannerText, bossReturnSuffix, bossSpawnBannerText, circleBannerText, circleDamageText, circleLine,
  formatAlive, formatClock, formatHp, hpFraction, hpLevel, outsideWarningText, rareDropText, truncateName,
} from './hud-format.ts';
import { applyMessage, createHudStore, expireEntries } from './hud-store.ts';
import { createKillPopView } from './kill-pop-view.ts';
import { isStreakMilestone } from './kill-streak.ts';
import { createKillfeedView } from './killfeed.ts';
import { createLabelsView } from './labels-view.ts';
import type { Curtain } from './loading-curtain.ts';
import { createLootLabelsView } from './loot-labels-view.ts';
import { createLootPanelView, LOOT_PARTS } from './loot-panel-view.ts';
import { createLootPromptView, PROMPT_PARTS } from './loot-prompt-view.ts';
import { createMinimapView } from './minimap.ts';
import { tierUpText } from './power-tier.ts';
import { createPowerView, POWER_PARTS } from './power-view.ts';
import { createRealmView, REALM_PARTS } from './realm-view.ts';
import { createResultView, RESULT_PARTS } from './result-view.ts';
import { createSettingsView, SETTINGS_PARTS } from './settings-view.ts';
import { CLASS_CAST_SFX, CLASS_DASH_SFX, CLASS_PROC_SFX, type Sfx, type SfxName } from './sfx.ts';
import { showdownBannerText, showdownLine, showdownSuffix } from './showdown-format.ts';
import { createSkillsView, SKILL_PARTS } from './skills-view.ts';
import { createStormView, STORM_PARTS } from './storm-view.ts';
import { createStreakView, STREAK_PARTS } from './streak-view.ts';
import { createUiPointerTracker, trackHover } from './ui-pointer.ts';
import { createUpgradeBannerView, UPGRADE_PARTS } from './upgrade-banner-view.ts';
import { isUnattended, isVersus, parseClassCard, parseClassOption, parseUrlOptions, versusSearch } from './url-options.ts';
import { parseShowcaseSpot, parseShowcaseStage, type ShowcaseMessage } from '../shared/showcase-message.ts';
import { parseLightLab } from '../shared/light-lab-message.ts';
import { parseTerrainTour, type TerrainTourMessage } from '../shared/terrain-tour-message.ts';

/** HUD 需要的全部 data-ui-part（hud.ui.html 里每个都要有且只出现一次；有测试检查）。 */
export const HUD_PARTS = [
  'vignette', 'hurt-edge', 'loot-labels', ...FOOT_PARTS, 'labels', 'floaters',
  ...STORM_PARTS, 'alive', 'timer', 'circle-dmg', 'circle-line', 'warn', 'banner',
  'minimap', 'feed', 'toasts', 'hint', 'hint-dash', 'hint-q',
  ...UPGRADE_PARTS, ...STREAK_PARTS, ...POWER_PARTS, ...REALM_PARTS, ...ATTR_PARTS,
  ...SETTINGS_PARTS, ...LOOT_PARTS, ...PROMPT_PARTS,
  'self-name', 'hp-lag', 'hp-fill', 'hp-text',
  ...SLOT_PARTS,
  ...SKILL_PARTS, ...CLASS_STATUS_PARTS,
  ...RESULT_PARTS, ...PICK_PARTS, ...NET_PARTS,
] as const;

/** 一下掉了这么多血（占最大生命的比例）以上，血槽闪一下。 */
export const BIG_HIT_FRACTION = 0.2;
/** 挨了暴击，或单独一下就掉这么多血（占最大生命的比例）以上，换成更闷的受伤声（和 game/impact.ts 里镜头抖的门槛一致）。 */
export const HEAVY_HIT_FRACTION = 0.15;
/** 古龙的四种动静各放哪个声音。 */
const IMPACT_SFX: Readonly<Record<ImpactKind, SfxName>> = {
  slam: 'dragon-slam', land: 'dragon-land', roar: 'dragon-roar', breath: 'dragon-breath',
};
/** 开局操作说明显示多久（按比赛时间算，秒）。 */
export const HINT_SECONDS = 8;
/** 连点按钮时，两次重开命令之间至少隔这么久（毫秒）。 */
export const RESTART_GUARD_MS = 1000;
/** “新一代首领降临”的横幅亮出来后，这么久以内普通横幅不顶掉它（毫秒；横幅本身约 4 秒，后面一秒在淡出）。 */
export const BOSS_BANNER_HOLD_MS = 3000;
/** 自己打死首领的横幅保这么久（毫秒）：首领一死紧跟着就是好几条“稀有掉落”，不保的话一眼都看不到。 */
export const BOSS_KILL_BANNER_HOLD_MS = 1800;
/** “王冠决战！”的横幅保这么久（毫秒）：它紧跟在“击败 某某！”和捡遗物的提示后面，不保的话会被顶掉。 */
export const SHOWDOWN_BANNER_HOLD_MS = 2500;
/**
 * “流派成型”的横幅亮出来后，这么久以内的“威名晋升”不顶掉它（毫秒）：流派成型会加战力，常常同一步就跨了威名，
 * 不让的话玩家看不到成型给了什么。只让这一种：别的横幅照旧能顶掉它，它也照旧顶不掉首领 / 决战的横幅。
 */
export const STYLE_BANNER_KEEP_MS = 2500;
/** 自己放出 Q / 大招以后这么久以内的技能伤害算那一招打的（毫秒）：放出来和打中在同一步，赤潮的跳隔 500 毫秒，不会认错。 */
const CAST_HIT_MS = 60;
/** 顶部横幅的样子：plain = 象牙白，gold = 金色（好事），boss = 龙焰色、停留更久（首领的消息）。 */
export type BannerTone = 'plain' | 'gold' | 'boss';

const hasTide = (cls: HudState['self']['cls']): boolean => cls?.effects.some((e) => e.kind === 'crimson-tide') === true;

interface KeyTarget {
  addEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
}

export interface HudEnv {
  /** 页面网址的 query（"?auto=1&speed=8"）。 */
  search?: string;
  /** 监听窗口大小变化的对象，一般是 window（HUD 不监听键盘，只有选职业界面开着时临时听一下）。 */
  keyTarget?: KeyTarget;
  now?: () => number;
  devicePixelRatio?: number;
  sfx?: Sfx;
  /** 浏览器的 requestAnimationFrame（逐帧动画用）；不给就只靠状态消息推进。 */
  requestFrame?: (callback: () => void) => unknown;
  /** 浏览器的 localStorage（记住自动分解的设置和上次选的职业）；不给或读写失败就只在这次打开页面期间有效。 */
  storage?: StorageLike | null;
  /** 浏览器的 sessionStorage（局域网对战的口令按标签页记在这里，见 net-token.ts）；不给 = 刷新页面以后是个新人。 */
  tabStorage?: StorageLike | null;
  /** 选职业卡片里 PV 短片的来源；不给就一直是静态立绘。 */
  pvSource?: ClassPvSource;
  /** 引擎的加载画面；不给就当已经撤了。 */
  curtain?: Curtain;
  /** 系统有没有设“减少动态效果”；不给就问浏览器。 */
  reducedMotion?: () => boolean;
  /** 现读窗口的宽 ÷ 高（进对战时报给服务器算视野）；不给就按 16:9。 */
  aspect?: () => number;
  /** 引擎宿主的页面（进对战时在页脚里找版本号）；不给就报空串。 */
  hostDocument?: BuildStampSource | null;
}

function prefersReducedMotion(): boolean {
  return (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export interface HudHandle {
  dispose(): void;
}

export function installHud(root: ParentNode, port: MessagePort, env: HudEnv = {}): HudHandle {
  const now = env.now ?? (() => Date.now());
  /** 局域网对战的页面（网址带 vs=1）。 */
  const versus = isVersus(env.search ?? '');
  /** 下面各个参数都从这里读：对战里只留不动规则的那几个（versusSearch），代打、加速、展台、看风景、定种子、量数的暂停都读不到。 */
  const search = versus ? versusSearch(env.search ?? '') : (env.search ?? '');
  const options = parseUrlOptions(search);
  /** 不停在选职业界面、直接替玩家选的职业（null = 让玩家选）。玩家自己点过“换职业”以后就作废，不然一点又选回原来那个。对战里从不替玩家选。 */
  let presetClass = versus ? null : parseClassOption(search);
  /** 没人看着的页面（代打 / 展台 / 看风景）：每次都得自动选，不能卡在选职业界面。 */
  const unattended = isUnattended(search);
  /** 看画面用的调试参数 ?showcase=N（0 = 关）和 &spot=K（那一档里的第几个站位，不写 = 0）。 */
  const showcaseStage = parseShowcaseStage(search);
  const showcaseSpot = parseShowcaseSpot(search);
  /** 看风景的调试参数 ?tour=K（-1 = 关）。 */
  const tourSpot = parseTerrainTour(search);
  /** 比光影效果用的调试参数 ?seed=N&light=…（null = 没写）；整个页面只发一次。 */
  let lightLab = parseLightLab(search);
  /** 量画面的调试参数 ?probe=1[&dist=N]（null = 没写，什么都不发、收到也不理）。 */
  const probe = parseProbe(search);
  /** 对比地表细节的调试参数 ?ground=0～1（null = 没写，什么都不发）。 */
  const groundDetail = parseGroundDetail(search);
  const sfx = env.sfx;
  const part = (name: (typeof HUD_PARTS)[number]) => requirePart(root, name);
  const send = (command: HudCommand) => port.postMessage(command);

  const el = {
    vignette: part('vignette'), alive: part('alive'), timer: part('timer'), circleDmg: part('circle-dmg'),
    circleLine: part('circle-line'), warn: part('warn'), banner: part('banner'), hint: part('hint'),
    hintDash: part('hint-dash'), hintQ: part('hint-q'),
    power: part('power'), selfName: part('self-name'),
    hpLag: part('hp-lag'), hpFill: part('hp-fill'), hpText: part('hp-text'),
  };
  const hpBox = el.hpFill.parentElement;
  const statusBox = el.power.parentElement?.parentElement ?? null;
  const streakBox = part('streak');

  const store = createHudStore();
  const minimap = createMinimapView(part('minimap'), env.devicePixelRatio ?? 1);
  const labelsLayer = part('labels');
  const labels = createLabelsView(labelsLayer);
  const foot = createFootView(part);
  const storm = createStormView(part);
  const damage = createDamageView(part('floaters'));
  const hurtEdge = createHurtEdge(part('hurt-edge'), env.reducedMotion ?? prefersReducedMotion);
  const killfeed = createKillfeedView(part('feed'), part('toasts'));
  const power = createPowerView(part);
  const upgrade = createUpgradeBannerView(part);
  const streak = createStreakView(part);
  const killPops = createKillPopView(part('floaters'));
  const pointer = createUiPointerTracker((over) => send({ type: 'br-command', kind: 'ui-pointer', over }));
  const lootPanel = createLootPanelView(part, send, pointer);
  const lootPrompt = createLootPromptView(part, send, pointer);
  const lootLabels = createLootLabelsView(part('loot-labels'));
  const realm = createRealmView(part);
  const attrs = createAttrsView(part);
  const gear = createGearSlotsView(part);
  const skills = createSkillsView(part);
  const classStatus = createClassStatusView(part);
  const netStatus = createNetStatusView(part);
  /** 最近一包状态里的房间（单机为 undefined）；网址带 vs=1、引擎还没发来时是“正在进房间”。 */
  let netNow: HudNet | undefined = versus ? NET_CONNECTING : undefined;
  /** 浏览器里存着的自己的名字（对战用）。 */
  let savedName = loadName(env.storage);
  // 自动分解门槛：玩家选过的值（null = 从没选过，用引擎的默认值，不主动发）。
  let autoPref = loadAutoDismantle(env.storage);
  const sendAutoDismantle = () => {
    if (autoPref !== null) send({ type: 'br-command', kind: 'auto-dismantle', below: autoPref });
  };
  const settings = createSettingsView(part, (below) => {
    autoPref = clampAutoDismantle(below);
    saveAutoDismantle(env.storage, autoPref);
    sendAutoDismantle();
  }, pointer, (on) => {
    keepMainPref = on;
    saveKeepMain(env.storage, on);
    sendKeepMain();
  });
  // “本职业词条不自动分解”：同样记住玩家动过的值，每局第一次看到这个设置时重发一次（没有职业的局没有它）。
  let keepMainPref = loadKeepMain(env.storage);
  let keepMainSentFor = -1;
  const sendKeepMain = () => {
    if (keepMainPref !== null) send({ type: 'br-command', kind: 'auto-keep-main', on: keepMainPref ? 1 : 0 });
  };
  const pickClass = (classId: ClassId | 'auto') => send({ type: 'br-command', kind: 'select-class', classId });
  const picker = createClassSelectView(part, (id) => {
    sfx?.play('class-pick');
    pickClass(id);
  }, pointer, env.keyTarget, env.storage, env.pvSource, env.curtain, {
    onStart: () => send({ type: 'br-command', kind: 'net-start' }),
    now,
    prefer: versus ? parseClassCard(search) : null,
  });
  /** 这次打开已经替玩家选过了（引擎还没来得及开打时不重复发）。 */
  let presetSent = false;

  // 逐帧动画：只要还有东西在动就继续要下一帧，都停了就不再跑。
  let disposed = false;
  let framePending = false;
  const tickAnimations = (): boolean => {
    const t = now();
    const rolling = power.tick(t);
    const streaking = streak.tick(t);
    const bannerUp = upgrade.tick(t);
    const noticeUp = lootPanel.tick(t);
    return rolling || streaking || bannerUp || noticeUp;
  };
  const scheduleFrame = () => {
    if (!env.requestFrame || framePending || disposed) return;
    framePending = true;
    env.requestFrame(() => {
      framePending = false;
      if (!disposed && tickAnimations()) scheduleFrame();
    });
  };

  let lastRestartMs = -Infinity;
  const newMatch = (kind: 'restart' | 'change-class' | 'net-again') => {
    // 对战里谁也不能自己重开、换职业，只有房主的“再来一局”；单机没有“再来一局”这条命令。
    if ((netNow !== undefined) !== (kind === 'net-again')) return;
    const t = now();
    if (t - lastRestartMs < RESTART_GUARD_MS) return;
    lastRestartMs = t;
    if (kind === 'change-class' && !unattended) presetClass = null;
    send({ type: 'br-command', kind });
    // 焦点留在界面里引擎会收不到键盘：点完把焦点放掉。
    ((root as ShadowRoot).activeElement as HTMLElement | null)?.blur?.();
  };
  const result = createResultView(root, () => newMatch('restart'), () => newMatch('change-class'), () => newMatch('net-again'));
  const untrackResult = [trackHover(pointer, 'restart', part('result-restart')), trackHover(pointer, 'change', part('result-change'))];

  /** 结算界面收起来时，浏览器不一定给 pointerleave：替它补上。 */
  const leaveResult = () => {
    pointer.leave('restart');
    pointer.leave('change');
  };

  // 每局重置的记忆
  let debugSentFor = -1;
  let seenPulse = 0;
  let prevHpFraction = 1;
  let wonPlayedFor = -1;
  /** 自己上一次放出 Q / 大招的时刻：用来分清这一下伤害是刚放的那一招，还是赤潮每半秒的一跳。 */
  let castAt = -Infinity;

  /** 这个时刻之前，不带 holdMs 的横幅不显示（首领横幅正亮着）。 */
  let bannerHoldUntil = -Infinity;
  /** 现在横幅上写的就是“流派成型”时，它亮起来的时刻；被压住没亮、已经被别的顶掉为 -Infinity。 */
  let styleBannerAt = -Infinity;
  /** 返回亮没亮出来（false = 首领 / 决战的横幅还压着）。 */
  const showBanner = (text: string, tone: BannerTone, holdMs = 0): boolean => {
    const t = now();
    if (holdMs <= 0 && t < bannerHoldUntil) return false;
    bannerHoldUntil = holdMs > 0 ? t + holdMs : -Infinity;
    styleBannerAt = -Infinity;
    setText(el.banner, text);
    el.banner.classList.toggle('gold', tone === 'gold');
    el.banner.classList.toggle('boss', tone === 'boss');
    replayAnimation(el.banner, 'ba', 'bb');
    return true;
  };

  const renderState = (state: HudState, net: HudNet | undefined) => {
    const self = state.self;
    const cls = self.cls;
    const circle = state.circle;
    setText(el.alive, formatAlive(state.alive, state.total));
    setText(el.timer, formatClock(state.timeSec));
    setText(el.circleDmg, circleDamageText(circle.damagePercentPerSecond));
    // 比赛结束以后引擎照发决战状态、停在结束那一刻：牌子也跟着停住，不要在结算盖上来之前跳回“第几轮”。
    const showdown = state.showdown ?? null;
    const line = showdown === null ? circleLine(circle) : showdownLine(showdown);
    // 首领死着、还会有下一代：在同一行后面接“烬冠古龙·三代 02:10 后降临”（下一代就是在缩圈缩完时出现的）。
    // 王冠决战里不会再有下一代，这半句换成“对手 布兰德 43 米”。
    const suffix = showdown !== null ? showdownSuffix(showdown) : state.phase === 'running' ? bossReturnSuffix(state.boss) : '';
    setText(el.circleLine, suffix ? `${line.text}  ·  ${suffix}` : line.text);
    storm.update(circle, showdown, line.mode, suffix);
    el.circleLine.classList.toggle('soon', line.mode === 'soon');
    el.circleLine.classList.toggle('shrinking', line.mode === 'shrinking' || line.mode === 'closed');

    const outside = self.alive && self.outsideCircle && state.phase === 'running';
    el.vignette.classList.toggle('on', outside);
    el.warn.classList.toggle('on', outside);
    if (outside) setText(el.warn, outsideWarningText(circle.damagePercentPerSecond));

    // 血条
    const frac = hpFraction(self.hp, self.maxHp);
    const scale = `scaleX(${Math.round(frac * 1000) / 1000})`;
    setStyle(el.hpFill, 'transform', scale);
    setStyle(el.hpLag, 'transform', scale);
    setText(el.hpText, formatHp(self.hp, self.maxHp));
    const level = hpLevel(frac);
    hpBox?.classList.toggle('mid', level === 'mid');
    hpBox?.classList.toggle('low', level === 'low' && self.alive);
    el.vignette.classList.toggle('low', level === 'low' && self.alive && state.result === null);
    if (hpBox && prevHpFraction - frac >= BIG_HIT_FRACTION) replayAnimation(hpBox, 'ha', 'hb');
    prevHpFraction = frac;
    // 赤潮持续低鸣：每包状态续一次，人倒下、比赛结束、赤潮结束就收；没有状态包来（切后台）它自己会收，见 sfx.ts。
    sfx?.hum?.(self.alive && state.phase === 'running' && state.result === null && hasTide(cls));
    statusBox?.classList.toggle('stunned', self.alive && self.stunned);
    // 对比窗口开着时空格和 Q 按了没用（要先移动、把窗口关掉）：和眩晕一样罩灰。
    statusBox?.classList.toggle('looting', self.alive && (self.looting ?? null) !== null);
    classStatus.update(cls, frac);
    foot.update(self, labelsLayer.clientWidth, labelsLayer.clientHeight, self.alive && state.result === null);
    statusBox?.classList.toggle('dead', !self.alive);

    // 战力：涨了就滚上去、闪一下并冒出 +N；威名、进度条、排名一起刷新；升段时出横幅
    let gained: number | null = null;
    if (store.powerPulse !== seenPulse) {
      seenPulse = store.powerPulse;
      gained = store.powerGain;
    }
    const promoted = power.update(state, now(), gained);
    if (promoted) {
      // 流派成型的说明正亮着：威名只响声音、闪徽章（power-view 里闪），不抢横幅。
      if (now() - styleBannerAt >= STYLE_BANNER_KEEP_MS) showBanner(tierUpText(promoted), 'gold');
      sfx?.play('tierup');
    }
    setText(el.selfName, truncateName(self.name, 10));

    // 装备格（完整装备数据）、六个战斗属性、阶位和余烬条
    gear.update(self.gear);
    attrs.update(self.attrs, cls === undefined ? undefined : CLASSES[cls.id].mainAffix);
    realm.update(self);
    settings.update(self.autoDismantleBelow ?? 0, self.autoKeepMain);
    // 对战里和别的“每局发一次”的命令一样，等开打了再发：选职业时那一包里可能还带着上一局的设置。
    if (self.autoKeepMain !== undefined && keepMainSentFor !== state.matchId && (net === undefined || matchStarted(net))) {
      keepMainSentFor = state.matchId;
      sendKeepMain();
    }

    // 对比窗口和拾取提示：只看状态（不为 null 就显示）。淘汰 / 结算后都不显示
    // （结算界面不拦鼠标，窗口留在它下面的话两个按钮还能点）。
    const looting = self.alive && state.result === null ? (self.looting ?? null) : null;
    // 设置面板和对比窗口在同一个角上：窗口一开就把设置面板收起，免得盖住窗口。
    if (looting !== null) settings.close();
    // 设置面板开着时，左下角把每件装备的属性列出来；对比窗口开着时，正在比的那一格亮起来。
    statusBox?.classList.toggle('detail', settings.open);
    gear.compare(looting === null ? null : looting.item.slot);
    lootPanel.update(looting, cls?.id);
    lootPrompt.update(self.alive && looting === null && state.result === null ? (self.lootPrompt ?? null) : null);
    lootLabels.update(state.result === null ? state.lootLabels : []);
    // 连杀计数也在左边：开着窗口时让开。
    streakBox.classList.toggle('under', looting !== null);

    skills.update(self);
    const names = skillNames(cls?.id);
    setText(el.hintDash, names.hintDash);
    setText(el.hintQ, names.hintQ);

    // 开局操作说明和对比窗口都在左边：开着窗口时把说明让开。
    el.hint.classList.toggle('on', state.timeSec < HINT_SECONDS && self.alive && state.result === null && looting === null);

    // 比赛结束以后决战的提示停住不闪。
    minimap?.draw(state, state.phase === 'running' ? now() : null);
    labels.update(state.labels, self.power);

    const wasVisible = result.visible;
    if (result.update(state, net, store.netStage) && !wasVisible && state.result?.won && wonPlayedFor !== state.matchId) {
      wonPlayedFor = state.matchId;
      sfx?.play('win');
    }
    // “再来一局”按钮跟着结算界面一起消失（对战里还有收成窄带、换成“等房主”）时，浏览器不一定给 pointerleave。
    if (!result.clickable) leaveResult();

    // 对战：延迟、掉线横幅；服务器定下来的自己的名字存起来，下次进房间直接用。
    netStatus.update(net, store.netStage);
    const mine = net?.players.find((p) => p.self)?.name ?? '';
    if (mine !== '' && mine !== savedName) {
      // 存不了也只试这一次（隐私模式之类）：这次打开期间照样能玩，只是下次不记得。
      savedName = mine;
      saveName(env.storage, mine);
    }

    expireEntries(store, now());
    killfeed.render(store, now());
    if (tickAnimations()) scheduleFrame();
  };

  const handleEvent = (event: HudEvent) => {
    switch (event.kind) {
      case 'damage':
        damage.show(event, store.hud?.self.maxHp);
        // 被闪掉的那一下没有打中：只飘“闪避”，不响命中 / 受伤的声音。雾影例外：躲开一次就有反隙，不管靠的是
        // 雾步 / 千雾还是闪避属性都响一声（前两种后面还跟着一条 class-proc，会被 sfx.ts 的间隔并成一声）。
        if (event.dodged) {
          if (!event.dealtBySelf && store.hud?.self.cls?.id === 'mist') sfx?.play('evade');
          break;
        }
        if (event.dealtBySelf) {
          // 技能一下打中好几个：只用 'whirl-hit' 这一声，由 sfx.ts 按数量加重；赤潮每半秒一跳，用最轻的那一声。
          // 赤潮期间自己又放了 Q：放出来的播报就在这一步的伤害前面，刚响过就还是 'whirl-hit'。
          const tide = hasTide(store.hud?.self.cls) && now() - castAt > CAST_HIT_MS;
          sfx?.play(event.skill ? (tide ? 'hit' : 'whirl-hit') : event.crit ? 'crit' : 'hit');
        } else {
          const fraction = damageFraction(event.amount, store.hud?.self.maxHp);
          hurtEdge.hit(fraction, now());
          sfx?.play(event.crit || fraction >= HEAVY_HIT_FRACTION ? 'hurt-heavy' : 'hurt');
        }
        break;
      case 'kill':
        killfeed.render(store, now());
        if (event.selfInvolved && !event.byCircle && !event.byMonster && event.killer === store.hud?.self.name) {
          showBanner(`击败 ${event.victim}！`, 'gold');
          sfx?.play('kill');
        }
        break;
      case 'loot-replace':
        killfeed.render(store, now());
        if (event.expGained > 0) realm.gain(event.expGained, now());
        if (event.powerAfter > event.powerBefore) {
          // 换上了更强的装备：正中弹横幅、属性旁边冒 +x、那一格闪一下、响一声
          // 属性旁边的 +x 用横幅合并后的总数：同一步里替换 + 升阶位时，四个数才对得上横幅。
          power.showDeltas(upgrade.push(event, now()).delta);
          gear.flash(event.slot);
          sfx?.play('upgrade');
        }
        scheduleFrame();
        break;
      case 'loot-dismantle':
        killfeed.render(store, now());
        realm.gain(event.exp, now());
        break;
      case 'loot-taken':
        lootPanel.taken(event.byName, now());
        scheduleFrame();
        break;
      case 'loot-close':
        killfeed.render(store, now());
        break;
      case 'realm-up':
        // 升阶位：一定变强。小阶段 = 横幅 + 徽章闪；跨大阶 = 隆重的“晋封”横幅 + 号角。
        power.showDeltas(upgrade.push(event, now()).delta);
        realm.levelUp(event.major);
        sfx?.play(event.major ? 'tierup' : 'upgrade');
        scheduleFrame();
        break;
      case 'rare-drop':
        killfeed.render(store, now());
        showBanner(rareDropText(event.slot, event.rarity), 'gold');
        sfx?.play('streak');
        break;
      case 'monster-kill': {
        const s = streak.kill(now());
        if (event.hits === 1) killPops.show(event.sx, event.sy);
        if (isStreakMilestone(s.count)) sfx?.play('streak');
        if (event.tier >= BOSS_TIER) {
          // 自己打死了首领：横幅写上是第几代（代数看最近的状态包，下一代出现前不会变），战报在 hud-store 里记。
          killfeed.render(store, now());
          showBanner(bossKillBannerText(store.hud?.boss?.generation ?? 1), 'boss', BOSS_KILL_BANNER_HOLD_MS);
          sfx?.play('kill');
        } else sfx?.play('slay');
        scheduleFrame();
        break;
      }
      case 'boss-spawn':
        // 新一代首领出现在中心（全场播报）：横幅 + 战报 + 一声低吼。
        killfeed.render(store, now());
        showBanner(bossSpawnBannerText(event.generation), 'boss', BOSS_BANNER_HOLD_MS);
        sfx?.play('boss');
        break;
      case 'boss-kill':
        // 战报在 hud-store 里记（和状态包里“首领死了”合并成一条）；是自己打死的话横幅已经由 'monster-kill' 播过。
        killfeed.render(store, now());
        break;
      case 'circle':
        if (event.started) {
          showBanner(circleBannerText(event.phase, true), 'plain');
          sfx?.play('circle');
        }
        break;
      case 'showdown': {
        killfeed.render(store, now());
        const text = showdownBannerText(event);
        if (text === '') break;
        const opening = event.stage === 'warning';
        showBanner(text, opening ? 'gold' : 'plain', opening ? SHOWDOWN_BANNER_HOLD_MS : 0);
        sfx?.play(opening ? 'tierup' : 'circle');
        break;
      }
      case 'skill':
        if (event.skill === 1) castAt = now();
        if (event.skill === 0) sfx?.play(event.classId === undefined ? 'dash' : CLASS_DASH_SFX[event.classId]);
        else sfx?.play(event.cast === undefined ? 'whirlwind' : CLASS_CAST_SFX[event.cast]);
        break;
      case 'cast':
        // 前摇：自己的和朝自己来的要听清；别人放给别人的只当背景。
        if (event.threat && !event.bySelf) sfx?.play(event.ult ? 'threat-ult' : 'threat');
        else sfx?.play(event.ult ? 'windup-ult' : 'windup', event.bySelf ? 1 : 0.4);
        break;
      case 'other-cast':
        // 附近别人放出来的：同一个声音，贴身 0.7 倍、16 米 0.35 倍，永远比自己放的轻。
        sfx?.play(CLASS_CAST_SFX[event.cast], 0.35 + 0.35 * event.near);
        break;
      case 'class-proc':
        sfx?.play(CLASS_PROC_SFX[event.proc]);
        break;
      case 'ult-ready':
        skills.ultReady();
        sfx?.play('ult-ready');
        break;
      case 'style-tier':
        killfeed.render(store, now());
        if (event.to > event.from) {
          if (showBanner(styleTierText(event.classId, event.from, event.to), 'gold')) styleBannerAt = now();
          sfx?.play('style-up');
        }
        break;
    }
  };

  const onMessage = (e: MessageEvent) => {
    const data: unknown = e.data;
    if (isMinimapTerrainImage(data)) minimap?.setTerrain(data);
    // 局域网对战：服务器给的口令，存在这个标签页里（刷新页面后 net-join 带回去，认回自己的座位）。
    if (isNetTokenMessage(data)) saveToken(env.tabStorage, data.token);
    if (isImpactMessage(data)) sfx?.play(IMPACT_SFX[data.kind], data.near);
    if (probe !== null && isProbeReport(data)) publishProbe(data);
    if (!isHudMessage(data)) return;
    const r = applyMessage(store, data, now());
    if (r.kind === 'stale') return;
    if (r.newMatch) {
      // 新的一局：清掉上一局留在画面上的东西
      picker.update(null);
      presetSent = false;
      keepMainSentFor = -1;
      labels.clear();
      lootLabels.clear();
      lootPanel.clear();
      lootPrompt.clear();
      settings.close();
      realm.reset();
      gear.reset();
      damage.clear();
      hurtEdge.clear();
      killPops.clear();
      upgrade.clear();
      streak.clear();
      power.reset();
      result.hide();
      debugSentFor = -1;
      wonPlayedFor = -1;
      bannerHoldUntil = -Infinity;
      styleBannerAt = -Infinity;
      castAt = -Infinity;
      sfx?.hum?.(false);
      skills.reset();
      prevHpFraction = 1;
      foot.clear();
      leaveResult();
      // 引擎在新开一局时把“指针在界面上”复位成 0：指针其实还压着（比如设置按钮）就补发一条。
      pointer.resync();
      seenPulse = store.powerPulse;
      killfeed.render(store, now());
    }
    if (r.kind === 'state') {
      if (lightLab !== null) port.postMessage(lightLab);
      lightLab = null;
      // 对战的房间状态：引擎给的；这一包没带就沿用上一包的（网址带 vs=1 而引擎还一次都没给过时，是开头那个“正在进房间”）。
      const net = r.state.net ?? netNow;
      netNow = net;
      const select = net === undefined ? (r.state.classSelect ?? null) : lobbySelect(r.state.classSelect, store.netStage);
      if (select === null) presetSent = false;
      else if (net === undefined && presetClass !== null && !presetSent) {
        presetSent = true;
        pickClass(presetClass);
      }
      picker.update(presetClass === null || net !== undefined ? select : null, net);
      // 每一局（含引擎重建后局号没变的新会话）发一次调试命令；选职业时世界停着，等开打了再发。
      // 对战里“开打了”看房间的阶段：对局中 / 打完了才算，进房间、选职业、掉线的时候都不发。
      const playing = net === undefined ? select === null : matchStarted(net);
      if (playing && debugSentFor !== store.matchId) {
        debugSentFor = store.matchId;
        if (options.auto) send({ type: 'br-command', kind: 'autopilot', value: 1 });
        if (options.speed !== null) send({ type: 'br-command', kind: 'timescale', value: options.speed });
        if (options.move !== null) send({ type: 'br-command', kind: 'move-feel', value: options.move });
        sendAutoDismantle();
        if (minimap?.wantsTerrain === true) port.postMessage({ type: 'br-minimap', kind: 'request' } satisfies MinimapTerrainRequest);
        if (showcaseStage > 0) port.postMessage({ type: 'br-debug', kind: 'showcase', stage: showcaseStage, spot: showcaseSpot } satisfies ShowcaseMessage);
        if (tourSpot >= 0) port.postMessage({ type: 'br-debug', kind: 'terrain-tour', spot: tourSpot } satisfies TerrainTourMessage);
        // 排在展台 / 看风景后面发：它们会改镜头距离，量画面要的距离最后说了算。
        if (probe !== null) port.postMessage(probe);
        if (groundDetail !== null) port.postMessage(groundDetail);
      }
      renderState(r.state, net);
    } else {
      handleEvent(r.event);
    }
  };

  const onResize = () => minimap?.refit();

  port.addEventListener('message', onMessage);
  port.start();
  // 局域网对战：进房间，整个页面只发这一次。
  if (versus) send(netJoinCommand(search, env.storage, env.aspect, env.hostDocument, env.tabStorage));
  // 量数工具截图前后叫对局停住 / 接着走（只在网址带 probe=1 时才挂这个入口）。
  if (probe !== null) installProbeHold((hold) => port.postMessage({ ...probe, hold }));
  // 量帧率的工具在同一个页面里来回切旧画法 / 新画法（只在网址带 ground= 时才挂这个入口）。
  if (groundDetail !== null) installGroundDetailSwitch((message) => port.postMessage(message));
  env.keyTarget?.addEventListener('resize', onResize);

  return {
    dispose() {
      disposed = true;
      port.removeEventListener('message', onMessage);
      env.keyTarget?.removeEventListener('resize', onResize);
      result.dispose();
      for (const off of untrackResult) off();
      picker.dispose();
      lootPanel.dispose();
      lootPrompt.dispose();
      settings.dispose();
    },
  };
}

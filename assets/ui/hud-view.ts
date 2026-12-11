/**
 * HUD 总控：把端口收到的消息变成界面。
 *   端口消息 → hud-store（丢过期局、攒播报）→ 各个小视图（小地图 / 头顶标签 / 飘字 / 播报 / 结算，
 *   以及“变强了”的那一套：战力面板 power-view、升级横幅 upgrade-banner-view、连杀 streak-view、一击必杀 kill-pop-view）。
 * 约定：
 *  - 只用 addEventListener + start() 听端口，不覆盖 port.onmessage，也不关闭端口（端口是借来的）。
 *  - 整个 HUD 不接收鼠标，只有结算界面的“再来一局”按钮能点。
 *  - R 键重开只归引擎侧管（assets/game 从引擎输入里读 R，并用 canRestart() 把关）。HUD 不监听 R：
 *    两边都处理的话，一次按键可能先后触发两次重开（引擎先重开一次，HUD 的命令晚一步到又重开一次）。
 *    引擎在焦点留在界面里时收不到键盘，所以按钮点完必须失焦（见 restart / result-view.ts）。
 *  - 需要逐帧推进的动画（战力数字滚动、连杀倒计时、横幅到点收起）走 env.requestFrame，只在有东西在动时才跑；
 *    没有 requestFrame 的环境（测试）里靠每条状态消息推进，结果一样只是没那么顺。
 *  - 网址参数 ?auto=1 / ?speed=N：每一局收到第一条状态后各发一次调试命令（无界面验收用）。
 */
import { SKILLS } from '../sim/config.ts';
import { isHudMessage, type HudCommand, type HudEvent, type HudState } from '../shared/royale-protocol.ts';
import { createDamageView } from './damage-view.ts';
import { replayAnimation, requirePart, setStyle, setText } from './dom-util.ts';
import {
  circleBannerText, circleDamageText, circleLine, cooldownFraction, cooldownText, formatAlive, formatClock, formatHp,
  hpFraction, hpLevel, outsideWarningText, rarityColor, rarityName, truncateName,
} from './hud-format.ts';
import { applyMessage, createHudStore, expireEntries } from './hud-store.ts';
import { createKillPopView } from './kill-pop-view.ts';
import { isStreakMilestone } from './kill-streak.ts';
import { createKillfeedView } from './killfeed.ts';
import { createLabelsView } from './labels-view.ts';
import { createMinimapView } from './minimap.ts';
import { tierUpText } from './power-tier.ts';
import { createPowerView, POWER_PARTS } from './power-view.ts';
import { createResultView, RESULT_PARTS } from './result-view.ts';
import type { Sfx } from './sfx.ts';
import { createStreakView, STREAK_PARTS } from './streak-view.ts';
import { createUpgradeBannerView, UPGRADE_PARTS } from './upgrade-banner-view.ts';
import { parseUrlOptions } from './url-options.ts';

/** HUD 需要的全部 data-ui-part（hud.ui.html 里每个都要有且只出现一次；有测试检查）。 */
export const HUD_PARTS = [
  'vignette', 'labels', 'floaters',
  'alive', 'timer', 'circle-dmg', 'circle-line', 'warn', 'banner',
  'minimap', 'feed', 'toasts', 'hint',
  ...UPGRADE_PARTS, ...STREAK_PARTS, ...POWER_PARTS,
  'self-name', 'hp-lag', 'hp-fill', 'hp-text',
  'slot-0', 'slot-0-q', 'slot-1', 'slot-1-q', 'slot-2', 'slot-2-q', 'slot-3', 'slot-3-q',
  'skill-0', 'skill-0-sweep', 'skill-0-cd', 'skill-1', 'skill-1-sweep', 'skill-1-cd',
  ...RESULT_PARTS,
] as const;

/** 开局操作说明显示多久（按比赛时间算，秒）。 */
export const HINT_SECONDS = 8;
/** 连点按钮时，两次重开命令之间至少隔这么久（毫秒）。 */
export const RESTART_GUARD_MS = 1000;

interface KeyTarget {
  addEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
}

export interface HudEnv {
  /** 页面网址的 query（"?auto=1&speed=8"）。 */
  search?: string;
  /** 监听窗口大小变化的对象，一般是 window（HUD 不监听键盘）。 */
  keyTarget?: KeyTarget;
  now?: () => number;
  devicePixelRatio?: number;
  sfx?: Sfx;
  /** 浏览器的 requestAnimationFrame（逐帧动画用）；不给就只靠状态消息推进。 */
  requestFrame?: (callback: () => void) => unknown;
}

export interface HudHandle {
  dispose(): void;
}

export function installHud(root: ParentNode, port: MessagePort, env: HudEnv = {}): HudHandle {
  const now = env.now ?? (() => Date.now());
  const options = parseUrlOptions(env.search ?? '');
  const sfx = env.sfx;
  const part = (name: (typeof HUD_PARTS)[number]) => requirePart(root, name);
  const send = (command: HudCommand) => port.postMessage(command);

  const el = {
    vignette: part('vignette'), alive: part('alive'), timer: part('timer'), circleDmg: part('circle-dmg'),
    circleLine: part('circle-line'), warn: part('warn'), banner: part('banner'), hint: part('hint'),
    power: part('power'), selfName: part('self-name'),
    hpLag: part('hp-lag'), hpFill: part('hp-fill'), hpText: part('hp-text'),
    slots: [0, 1, 2, 3].map((i) => ({ box: part(`slot-${i}` as never), q: part(`slot-${i}-q` as never) })),
    skills: [0, 1].map((i) => ({
      box: part(`skill-${i}` as never), sweep: part(`skill-${i}-sweep` as never), cd: part(`skill-${i}-cd` as never),
    })),
  };
  const hpBox = el.hpFill.parentElement;
  const statusBox = el.power.parentElement?.parentElement ?? null;

  const store = createHudStore();
  const minimap = createMinimapView(part('minimap'), env.devicePixelRatio ?? 1);
  const labels = createLabelsView(part('labels'));
  const damage = createDamageView(part('floaters'));
  const killfeed = createKillfeedView(part('feed'), part('toasts'));
  const power = createPowerView(part);
  const upgrade = createUpgradeBannerView(part);
  const streak = createStreakView(part);
  const killPops = createKillPopView(part('floaters'));

  // 逐帧动画：只要还有东西在动就继续要下一帧，都停了就不再跑。
  let disposed = false;
  let framePending = false;
  const tickAnimations = (): boolean => {
    const t = now();
    const rolling = power.tick(t);
    const streaking = streak.tick(t);
    const bannerUp = upgrade.tick(t);
    return rolling || streaking || bannerUp;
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
  const restart = () => {
    const t = now();
    if (t - lastRestartMs < RESTART_GUARD_MS) return;
    lastRestartMs = t;
    send({ type: 'br-command', kind: 'restart' });
    // 焦点留在界面里引擎会收不到键盘：点完把焦点放掉。
    ((root as ShadowRoot).activeElement as HTMLElement | null)?.blur?.();
  };
  const result = createResultView(root, restart);

  // 每局重置的记忆
  let debugSentFor = -1;
  let seenPulse = 0;
  let prevGear: number[] | null = null;
  let prevCooling = [false, false];
  let wonPlayedFor = -1;

  const showBanner = (text: string, gold: boolean) => {
    setText(el.banner, text);
    el.banner.classList.toggle('gold', gold);
    replayAnimation(el.banner, 'ba', 'bb');
  };

  const renderState = (state: HudState) => {
    const self = state.self;
    const circle = state.circle;
    setText(el.alive, formatAlive(state.alive, state.total));
    setText(el.timer, formatClock(state.timeSec));
    setText(el.circleDmg, circleDamageText(circle.damagePercentPerSecond));
    const line = circleLine(circle);
    setText(el.circleLine, line.text);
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
    statusBox?.classList.toggle('dead', !self.alive);

    // 战力：涨了就滚上去、闪一下并冒出 +N；段位、进度条、排名一起刷新；升段时出横幅
    let gained: number | null = null;
    if (store.powerPulse !== seenPulse) {
      seenPulse = store.powerPulse;
      gained = store.powerGain;
    }
    const promoted = power.update(state, now(), gained);
    if (promoted) {
      showBanner(tierUpText(promoted), true);
      sfx?.play('tierup');
    }
    setText(el.selfName, truncateName(self.name, 10));

    // 装备格：按品质上色，换上更好的时闪一下
    for (let i = 0; i < el.slots.length; i++) {
      const rarity = self.gear[i] ?? -1;
      const before = prevGear ? prevGear[i]! : null;
      if (before === rarity) continue;
      const slot = el.slots[i]!;
      setText(slot.q, rarityName(rarity));
      setStyle(slot.box, '--fx-q', rarityColor(rarity));
      slot.box.classList.toggle('has', rarity >= 0);
      if (before !== null && rarity > before) replayAnimation(slot.box, 'sa', 'sb');
    }
    prevGear = [...self.gear];

    // 技能冷却：黑色遮罩从上往下退 + 剩余秒数
    for (let i = 0; i < el.skills.length; i++) {
      const skill = el.skills[i]!;
      const seconds = self.skillCd[i] ?? 0;
      const cooling = seconds > 0;
      const f = cooldownFraction(seconds, SKILLS[i]?.cooldownSeconds ?? 1);
      setStyle(skill.sweep, 'transform', `scaleY(${Math.round(f * 100) / 100})`);
      setText(skill.cd, cooldownText(seconds));
      skill.box.classList.toggle('cooling', cooling);
      if (prevCooling[i] && !cooling) replayAnimation(skill.box, 'ready-a', 'ready-b');
      prevCooling[i] = cooling;
    }

    el.hint.classList.toggle('on', state.timeSec < HINT_SECONDS && self.alive && state.result === null);

    minimap?.draw(state);
    labels.update(state.labels, self.power);

    const wasVisible = result.visible;
    if (result.update(state) && !wasVisible && state.result?.won && wonPlayedFor !== state.matchId) {
      wonPlayedFor = state.matchId;
      sfx?.play('win');
    }

    expireEntries(store, now());
    killfeed.render(store, now());
    if (tickAnimations()) scheduleFrame();
  };

  const handleEvent = (event: HudEvent) => {
    switch (event.kind) {
      case 'damage':
        damage.show(event, store.hud?.self.maxHp);
        sfx?.play(event.dealtBySelf ? 'hit' : 'hurt');
        break;
      case 'kill':
        killfeed.render(store, now());
        if (event.selfInvolved && !event.byCircle && !event.byMonster && event.killer === store.hud?.self.name) {
          showBanner(`击败 ${event.victim}！`, true);
          sfx?.play('kill');
        }
        break;
      case 'loot':
        killfeed.render(store, now());
        if (event.equipped) {
          // 换上了更好的装备：正中弹横幅、属性旁边冒 +x、响一声
          upgrade.push(event, now());
          power.showDeltas(event);
          sfx?.play('upgrade');
          scheduleFrame();
        }
        break;
      case 'monster-kill': {
        const s = streak.kill(now());
        if (event.hits === 1) killPops.show(event.sx, event.sy);
        if (isStreakMilestone(s.count)) sfx?.play('streak');
        scheduleFrame();
        break;
      }
      case 'circle':
        if (event.started) {
          showBanner(circleBannerText(event.phase, true), false);
          sfx?.play('circle');
        }
        break;
      case 'skill':
        sfx?.play(event.skill === 0 ? 'dash' : 'whirlwind');
        break;
    }
  };

  const onMessage = (e: MessageEvent) => {
    const data: unknown = e.data;
    if (!isHudMessage(data)) return;
    const r = applyMessage(store, data, now());
    if (r.kind === 'stale') return;
    if (r.newMatch) {
      // 新的一局：清掉上一局留在画面上的东西
      labels.clear();
      damage.clear();
      killPops.clear();
      upgrade.clear();
      streak.clear();
      power.reset();
      result.hide();
      debugSentFor = -1;
      wonPlayedFor = -1;
      prevGear = null;
      prevCooling = [false, false];
      seenPulse = store.powerPulse;
      killfeed.render(store, now());
    }
    if (r.kind === 'state') {
      // 每一局（含引擎重建后局号没变的新会话）发一次调试命令。
      if (debugSentFor !== store.matchId) {
        debugSentFor = store.matchId;
        if (options.auto) send({ type: 'br-command', kind: 'autopilot', value: 1 });
        if (options.speed !== null) send({ type: 'br-command', kind: 'timescale', value: options.speed });
      }
      renderState(r.state);
    } else {
      handleEvent(r.event);
    }
  };

  const onResize = () => minimap?.refit();

  port.addEventListener('message', onMessage);
  port.start();
  env.keyTarget?.addEventListener('resize', onResize);

  return {
    dispose() {
      disposed = true;
      port.removeEventListener('message', onMessage);
      env.keyTarget?.removeEventListener('resize', onResize);
      result.dispose();
    },
  };
}

/**
 * 结算界面：state.result 不为 null 时显示（自己被淘汰，或比赛结束）。
 * 第 1 名显示“烬冠加冕，王座归你！”，否则“第 N 名”；下面是被谁击败、击败数、战力、阶位、存活时间和“再来一局”。
 * 有职业时多写一格职业和流派，多一个“换职业”按钮（开新的一局、停在选职业界面）；“再来一局”沿用原来的职业。
 * 镜头是固定俯视角，鼠标一直是自由的，按钮可以直接点；也可以按 R 键。
 * R 键由引擎侧（assets/game）自己读并重开，HUD 不监听，避免一次按键重开两次。
 *
 * 局域网对战（update 的第二个参数带着房间状态；单机不带，上面说的都不变）：谁也不能自己重开、换职业，所以没有“换职业”，也不提 R 键。
 *  - 自己倒下了、比赛还在打：收成顶部下面的一条窄带（名次 + 被谁击败），不挡画面、没有按钮，镜头跟着打倒自己的人接着看；
 *  - 打完了：整张结算。房主只有一个“再来一局”（发 net-again，所有人回到选职业）；别人是一行“等房主开下一局”；
 *  - 这一局自己没有座位（对局中途才进来、一直在等下一局的人）：打完以后没有结算数据，也给一张简版（类名 bare：一句“这一局打完了”，
 *    没有王冠和数据格），房主照样有“再来一局”、别人照样是“等房主开下一局”——房主正好是这样的人时，不然谁也开不了下一局；
 *  - 房间还没开打的那一段（进房间 / 选职业 / 进不去，以及在这几步里掉线、重连）不显示，哪怕引擎那一包里还带着上一局的结算数据。
 */
import { CLASSES } from '../sim/config.ts';
import type { HudNet, HudState } from '../shared/royale-protocol.ts';
import { setClassIcon, styleName } from './class-format.ts';
import { requirePart, setStyle, setText } from './dom-util.ts';
import { formatClock, formatPower, resultSubtitle, resultTitle } from './hud-format.ts';
import type { NetStage } from './hud-store.ts';
import { realmInfo } from './realm-format.ts';

export const RESULT_PARTS = [
  'result', 'result-title', 'result-sub', 'result-kills', 'result-monsters', 'result-power', 'result-realm', 'result-time', 'result-restart',
  'result-class', 'result-style', 'result-change', 'result-wait',
] as const;

/**
 * 局域网对战里结算界面怎么摆：
 *   hidden 不显示（房间还没开打；或者对局还在打、自己没有结算数据）
 *   watch  自己倒下了、比赛还在打：一条窄带
 *   host   打完了，自己是房主，房间在等他：一个“再来一局”（没有结算数据也是）
 *   guest  打完了，自己不是房主：一行“等房主开下一局”（没有结算数据也是）
 *   over   打完了，自己是房主，但房间还没走到“等房主”那一步（或者掉线了）：整张结算，先不给按钮
 * stage = 仓库记的“房间走到哪一段”（hud-store.ts 的 netStage；还不知道为 null，当还没开打）。
 */
export type ResultNetMode = 'hidden' | 'watch' | 'host' | 'guest' | 'over';

export function resultNetMode(state: Pick<HudState, 'phase' | 'result'>, net: Pick<HudNet, 'phase' | 'host'>, stage: NetStage | null): ResultNetMode {
  if (stage !== 'match') return 'hidden';
  if (net.phase === 'ended') return net.host ? 'host' : 'guest';
  if (state.result === null) return 'hidden';
  if (state.phase !== 'finished') return 'watch';
  return net.host ? 'over' : 'guest';
}

export const RESTART_TEXT = '再来一局 (R)';
export const AGAIN_TEXT = '再来一局';
export const WAIT_HOST_TEXT = '等房主开下一局';
/** 对战里打完了、自己这一局没有座位（没有结算数据）时那张简版上的两句话。 */
export const BARE_TITLE = '这一局打完了';
export const BARE_SUBTITLE = '这一局你没有上场';

export interface ResultTexts {
  title: string;
  subtitle: string;
  kills: string;
  monsterKills: string;
  power: string;
  /** 结束时的阶位（“骑士·中阶”）和它的大阶代表色。 */
  realm: string;
  realmColor: string;
  time: string;
  won: boolean;
  /** 自己的职业和流派（“裁锋” / “暴击流 二级”）；没有职业为空串。 */
  className: string;
  style: string;
}

/** 结算界面上的全部文字（纯函数）。 */
export function resultTexts(state: Pick<HudState, 'phase' | 'result'> & { self: Pick<HudState['self'], 'killedBy'> }): ResultTexts | null {
  const r = state.result;
  if (!r) return null;
  const won = r.won || r.rank === 1;
  const realm = realmInfo(r.realmLevel ?? 0);
  return {
    title: resultTitle(r.rank, r.won),
    subtitle: resultSubtitle({ won, killedBy: state.self.killedBy, winnerName: r.winnerName, finished: state.phase === 'finished' }),
    kills: String(r.kills),
    monsterKills: String(r.monsterKills),
    power: formatPower(r.power),
    realm: realm.name,
    realmColor: realm.color,
    time: formatClock(r.survivedSec),
    won,
    className: r.classId === undefined ? '' : CLASSES[r.classId].name,
    style: r.classId === undefined ? '' : styleName(r.classId, r.styleTier ?? 0),
  };
}

export interface ResultView {
  /** 按状态显示 / 隐藏并填字；返回当前是否显示。net = 局域网对战的房间状态，单机不给；stage = 房间走到哪一段（见 resultNetMode）。 */
  update(state: HudState, net?: HudNet, stage?: NetStage | null): boolean;
  hide(): void;
  readonly visible: boolean;
  /** 现在上面有没有能点的按钮（显示着，而且不是窄带、不是“等房主”）。 */
  readonly clickable: boolean;
  dispose(): void;
}

export function createResultView(root: ParentNode, onRestart: () => void, onChangeClass: () => void, onAgain: () => void = () => {}): ResultView {
  const panel = requirePart(root, 'result');
  const title = requirePart(root, 'result-title');
  const sub = requirePart(root, 'result-sub');
  const kills = requirePart(root, 'result-kills');
  const monsters = requirePart(root, 'result-monsters');
  const power = requirePart(root, 'result-power');
  const realm = requirePart(root, 'result-realm');
  const time = requirePart(root, 'result-time');
  const button = requirePart<HTMLButtonElement>(root, 'result-restart');
  const change = requirePart<HTMLButtonElement>(root, 'result-change');
  const classText = requirePart(root, 'result-class');
  const styleText = requirePart(root, 'result-style');
  const wait = requirePart(root, 'result-wait');
  let visible = false;
  /** 对战里现在是哪种摆法；单机为 null。 */
  let mode: ResultNetMode | null = null;

  const setVisible = (on: boolean) => {
    if (visible === on) return;
    visible = on;
    panel.classList.toggle('off', !on);
    panel.hidden = !on;
  };
  // 焦点留在界面里的话引擎会忽略键盘，所以点完马上让按钮失焦。
  const onClick = () => {
    // 对战里这颗按钮只有房主在“打完了”时看得见，别的时候点到了也不算。
    if (mode === null) onRestart();
    else if (mode === 'host') onAgain();
    button.blur();
  };
  const onChange = () => {
    if (mode === null) onChangeClass();
    change.blur();
  };
  button.addEventListener('click', onClick);
  change.addEventListener('click', onChange);

  return {
    update(state, net, stage = null) {
      mode = net === undefined ? null : resultNetMode(state, net, stage);
      const texts = mode === 'hidden' ? null : resultTexts(state);
      // 对战里打完了、自己没有结算数据（这一局没座位）：简版，只有一句话和“再来一局 / 等房主”。
      const bare = texts === null && (mode === 'host' || mode === 'guest');
      if (!texts && !bare) {
        setVisible(false);
        return false;
      }
      setText(title, texts?.title ?? BARE_TITLE);
      setText(sub, texts?.subtitle ?? BARE_SUBTITLE);
      if (texts) {
        setText(kills, texts.kills);
        setText(monsters, texts.monsterKills);
        setText(power, texts.power);
        setText(realm, texts.realm);
        setStyle(realm, '--fx-q', texts.realmColor);
        setText(time, texts.time);
      }
      const classed = texts !== null && texts.className !== '';
      const cell = classText.parentElement;
      cell?.classList.toggle('on', classed);
      if (cell) setClassIcon(cell, state.result?.classId); // 这一格左边的小头像
      setText(classText, texts?.className ?? '');
      setText(styleText, texts?.style ?? '');
      setClassIcon(classText, state.result?.classId);
      // 对战里不能换职业、不能自己重开：只有房主在打完以后有一个“再来一局”。
      const canChange = classed && mode === null;
      change.classList.toggle('on', canChange);
      change.hidden = !canChange;
      button.hidden = mode !== null && mode !== 'host';
      setText(button, mode === null ? RESTART_TEXT : AGAIN_TEXT);
      setText(wait, mode === 'guest' ? WAIT_HOST_TEXT : '');
      wait.classList.toggle('on', mode === 'guest');
      wait.hidden = mode !== 'guest';
      panel.classList.toggle('net', mode !== null);
      panel.classList.toggle('slim', mode === 'watch');
      panel.classList.toggle('bare', bare);
      panel.classList.toggle('won', texts?.won ?? false);
      setVisible(true);
      return true;
    },
    hide() {
      setVisible(false);
    },
    get visible() {
      return visible;
    },
    get clickable() {
      return visible && (mode === null || mode === 'host');
    },
    dispose() {
      button.removeEventListener('click', onClick);
      change.removeEventListener('click', onChange);
    },
  };
}

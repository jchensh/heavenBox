/**
 * 结算界面：state.result 不为 null 时显示（自己被淘汰，或比赛结束）。
 * 第 1 名显示“烬冠加冕，王座归你！”，否则“第 N 名”；下面是被谁击败、击败数、战力、阶位、存活时间和“再来一局”。
 * 镜头是固定俯视角，鼠标一直是自由的，按钮可以直接点；也可以按 R 键。
 * R 键由引擎侧（assets/game）自己读并重开，HUD 不监听，避免一次按键重开两次。
 */
import type { HudState } from '../shared/royale-protocol.ts';
import { requirePart, setStyle, setText } from './dom-util.ts';
import { formatClock, formatPower, resultSubtitle, resultTitle } from './hud-format.ts';
import { realmInfo } from './realm-format.ts';

export const RESULT_PARTS = [
  'result', 'result-title', 'result-sub', 'result-kills', 'result-monsters', 'result-power', 'result-realm', 'result-time', 'result-restart',
] as const;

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
  };
}

export interface ResultView {
  /** 按状态显示 / 隐藏并填字；返回当前是否显示。 */
  update(state: HudState): boolean;
  hide(): void;
  readonly visible: boolean;
  dispose(): void;
}

export function createResultView(root: ParentNode, onRestart: () => void): ResultView {
  const panel = requirePart(root, 'result');
  const title = requirePart(root, 'result-title');
  const sub = requirePart(root, 'result-sub');
  const kills = requirePart(root, 'result-kills');
  const monsters = requirePart(root, 'result-monsters');
  const power = requirePart(root, 'result-power');
  const realm = requirePart(root, 'result-realm');
  const time = requirePart(root, 'result-time');
  const button = requirePart<HTMLButtonElement>(root, 'result-restart');
  let visible = false;

  const setVisible = (on: boolean) => {
    if (visible === on) return;
    visible = on;
    panel.classList.toggle('off', !on);
    panel.hidden = !on;
  };
  const onClick = () => {
    onRestart();
    // 焦点留在界面里的话引擎会忽略键盘，所以点完马上让按钮失焦。
    button.blur();
  };
  button.addEventListener('click', onClick);

  return {
    update(state) {
      const texts = resultTexts(state);
      if (!texts) {
        setVisible(false);
        return false;
      }
      setText(title, texts.title);
      setText(sub, texts.subtitle);
      setText(kills, texts.kills);
      setText(monsters, texts.monsterKills);
      setText(power, texts.power);
      setText(realm, texts.realm);
      setStyle(realm, '--fx-q', texts.realmColor);
      setText(time, texts.time);
      panel.classList.toggle('won', texts.won);
      setVisible(true);
      return true;
    },
    hide() {
      setVisible(false);
    },
    get visible() {
      return visible;
    },
    dispose() {
      button.removeEventListener('click', onClick);
    },
  };
}

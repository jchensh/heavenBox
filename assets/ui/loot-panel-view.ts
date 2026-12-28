/**
 * 对比窗口（“搜刮”窗口）的显示。内容只看 HudState.self.looting：不为 null 就显示，为 null 就关；
 * 排版用 loot-panel.ts 算好的模型。窗口贴在屏幕左边、在底部状态面板以上的那一段里上下居中，宽度不大：
 * 镜头是俯视的，主角在屏幕正中，不能挡住他和他周围。
 *  - 游戏不暂停。窗口本身不拦鼠标（点它等于点地面），只有“替换 / 分解”两个按钮能点；
 *  - 按钮点了发 HudCommand 'loot-choice'（带当前这件的 uid），然后立刻失焦（焦点留在界面里引擎收不到键盘）；
 *  - ready = false（刚换到这一件的防误触时间）时按钮是灰的，点了不发命令；
 *  - 挨打时边框闪红，窗口不关；被别人先拿走时显示“已被 某某 拿走”：只盖住窗口的标题那一行，不挡属性对比（窗口随即跳到下一件或关掉，这句话多留一会儿）。
 *  - 有职业时：主词条那一行标出来；换上会让流派升级 / 掉级时，按钮上面多一行（掉级红、升级金）。
 */
import type { HudCommand, HudLooting } from '../shared/royale-protocol.ts';
import { blurButton, makeEl, replayAnimation, setText } from './dom-util.ts';
import { betterChoice, lootPanelModel, lootTakenText, type LootChoiceButton, type LootColumn, type LootPanelModel } from './loot-panel.ts';
import type { ClassId, Slot } from '../sim/types.ts';
import { applyRarity } from './rarity-style.ts';
import { trackHover, type UiPointerTracker } from './ui-pointer.ts';

export const LOOT_PARTS = [
  'loot', 'loot-title', 'loot-count', 'loot-old', 'loot-new', 'loot-power', 'loot-style', 'loot-style-title', 'loot-style-detail', 'loot-replace', 'loot-dismantle', 'loot-notice',
] as const;

export type LootPartName = (typeof LOOT_PARTS)[number];

/** “已被拿走”显示多久（毫秒）；和 CSS 里 notice-a / notice-b 动画的时长一致。 */
export const LOOT_NOTICE_MS = 1800;

export interface LootPanelView {
  /** 按最新状态刷新（null = 关窗）；classId = 自己的职业，没有不传。 */
  update(looting: HudLooting | null, classId?: ClassId): void;
  /** 正在看的那件被别人先拿走了。 */
  taken(byName: string, nowMs: number): void;
  /** 推进“已被拿走”的计时；还在显示返回 true。 */
  tick(nowMs: number): boolean;
  /** 新的一局。 */
  clear(): void;
  readonly visible: boolean;
  dispose(): void;
}

interface ChoiceButton {
  el: HTMLElement;
  label: HTMLElement;
  power: HTMLElement;
  sub: HTMLElement;
  realm: HTMLElement;
}

/** 按钮上的字：名字、战力变多少、得多少余烬、会晋升到哪一阶（没有的那行是空的，不占高度）。 */
function fillButton(b: ChoiceButton, model: LootChoiceButton): void {
  setText(b.label, model.label);
  setText(b.power, model.power ?? '');
  b.power.classList.toggle('down', model.powerDir === 'down');
  setText(b.sub, model.sub);
  setText(b.realm, model.realm ?? '');
}

/**
 * 填一栏：小标题、图标 + 品质名 + 部位、评分。
 * 右栏（was = 左栏）下面再列一张表，每项写“原来 → 现在 ↑ 变化”，左栏就不用再列一遍。
 */
function fillColumn(host: HTMLElement, col: LootColumn, slot: Slot, was: LootColumn | null): void {
  const nodes: HTMLElement[] = [makeEl(host, 'span', 'loot-col-head', col.heading)];
  const name = makeEl(host, 'div', 'loot-name');
  name.append(makeEl(host, 'span', `loot-icon ic-${slot}`), makeEl(host, 'b', 'loot-q', col.rarityName), makeEl(host, 'span', 'loot-slot', col.slotName));
  applyRarity(name, col.rarity);
  nodes.push(name);
  if (col.empty) {
    nodes.push(makeEl(host, 'div', 'loot-empty', '这个部位还没有装备'));
  } else {
    nodes.push(makeEl(host, 'span', 'loot-score', col.score));
    for (const row of was === null ? [] : col.rows) {
      const line = makeEl(host, 'div', `loot-row ${row.dir}${row.main ? ' main' : ''}`);
      line.append(
        makeEl(host, 'span', 'loot-row-name', row.name),
        makeEl(host, 'span', 'loot-row-old', was?.rows.find((r) => r.key === row.key)?.value ?? '—'),
        makeEl(host, 'span', 'loot-row-to', '›'),
        makeEl(host, 'span', 'loot-row-val', row.value),
      );
      if (row.delta !== '') line.append(makeEl(host, 'span', 'loot-row-d', row.delta));
      nodes.push(line);
    }
  }
  host.replaceChildren(...nodes);
  host.classList.toggle('empty', col.empty);
}

export function createLootPanelView(
  part: (name: LootPartName) => HTMLElement,
  send: (command: HudCommand) => void,
  pointer: UiPointerTracker,
): LootPanelView {
  const panel = part('loot');
  const title = part('loot-title');
  const count = part('loot-count');
  const oldCol = part('loot-old');
  const newCol = part('loot-new');
  const power = part('loot-power');
  const notice = part('loot-notice');
  const style = part('loot-style');
  const styleTitle = part('loot-style-title');
  const styleDetail = part('loot-style-detail');
  const button = (name: 'loot-replace' | 'loot-dismantle'): ChoiceButton => {
    const el = part(name);
    const label = makeEl(el, 'strong', 'loot-btn-label');
    const powerLine = makeEl(el, 'span', 'loot-btn-power');
    const sub = makeEl(el, 'span', 'loot-btn-sub');
    const realm = makeEl(el, 'span', 'loot-btn-realm');
    el.replaceChildren(label, powerLine, sub, realm);
    return { el, label, power: powerLine, sub, realm };
  };
  const replace = button('loot-replace');
  const dismantle = button('loot-dismantle');

  let model: LootPanelModel | null = null;
  let oldKey = '';
  let newKey = '';
  let noticeUntil = -1;

  const choose = (choice: 'replace' | 'dismantle', el: HTMLElement) => {
    // 防误触时间里、或者窗口已经关了：不发命令（引擎那边也会再把一次关）。
    if (model !== null && model.ready) send({ type: 'br-command', kind: 'loot-choice', choice, itemUid: model.uid });
    blurButton(el);
  };
  const onReplace = () => choose('replace', replace.el);
  const onDismantle = () => choose('dismantle', dismantle.el);
  replace.el.addEventListener('click', onReplace);
  dismantle.el.addEventListener('click', onDismantle);
  const untrack = [trackHover(pointer, 'loot-replace', replace.el), trackHover(pointer, 'loot-dismantle', dismantle.el)];

  const setVisible = (on: boolean) => {
    panel.classList.toggle('on', on);
    panel.hidden = !on;
    if (!on) {
      // 按钮跟着窗口一起消失时浏览器不一定给 pointerleave：主动告诉引擎指针已经不在按钮上了。
      pointer.leave('loot-replace');
      pointer.leave('loot-dismantle');
    }
  };

  const hideNotice = () => {
    noticeUntil = -1;
    notice.classList.remove('on');
  };

  return {
    update(looting, classId) {
      if (looting === null) {
        if (model !== null) {
          model = null;
          oldKey = '';
          newKey = '';
          panel.classList.remove('hit');
          setVisible(false);
        }
        return;
      }
      const next = lootPanelModel(looting, classId);
      const changedItem = model === null || model.uid !== next.uid;
      const wasOpen = model !== null;
      model = next;
      setText(title, next.title);
      setText(count, next.countText);
      const ok = JSON.stringify(next.old);
      if (ok !== oldKey) {
        oldKey = ok;
        fillColumn(oldCol, next.old, looting.item.slot, null);
      }
      const nk = JSON.stringify([next.old.rows, next.next]);
      if (nk !== newKey) {
        newKey = nk;
        fillColumn(newCol, next.next, looting.item.slot, next.old);
      }
      setText(power, next.powerText);
      power.classList.toggle('up', next.powerDir === 'up');
      power.classList.toggle('down', next.powerDir === 'down');
      style.classList.toggle('on', next.style !== null);
      // 属性行多、又多出流派这一行时，小窗口里放不下：标成 tight，由样式收掉次要的字。
      panel.classList.toggle('tight', next.style !== null && next.next.rows.length >= 8);
      style.classList.toggle('up', next.style?.dir === 'up');
      style.classList.toggle('down', next.style?.dir === 'down');
      if (next.style !== null) {
        setText(styleTitle, next.style.title);
        setText(styleDetail, next.style.detail);
      }
      fillButton(replace, next.replace);
      fillButton(dismantle, next.dismantle);
      // 战力涨得多的那个按钮烧热；一样多（或者都不涨）就都是冷铁。
      const better = betterChoice(looting);
      replace.el.classList.toggle('hot', better === 'replace');
      dismantle.el.classList.toggle('hot', better === 'dismantle');
      for (const b of [replace, dismantle]) {
        b.el.classList.toggle('wait', !next.ready);
        b.el.setAttribute('aria-disabled', next.ready ? 'false' : 'true');
      }
      // 挨打只闪红，不关窗。
      panel.classList.toggle('hit', next.flashing);
      if (!wasOpen) setVisible(true);
      if (changedItem) replayAnimation(panel, 'la', 'lb');
    },
    taken(byName, nowMs) {
      setText(notice, lootTakenText(byName));
      notice.classList.add('on');
      replayAnimation(notice, 'na', 'nb');
      noticeUntil = nowMs + LOOT_NOTICE_MS;
    },
    tick(nowMs) {
      if (noticeUntil < 0) return false;
      if (nowMs >= noticeUntil) {
        hideNotice();
        return false;
      }
      return true;
    },
    clear() {
      model = null;
      oldKey = '';
      newKey = '';
      panel.classList.remove('hit');
      setVisible(false);
      hideNotice();
    },
    get visible() {
      return model !== null;
    },
    dispose() {
      replace.el.removeEventListener('click', onReplace);
      dismantle.el.removeEventListener('click', onDismantle);
      for (const off of untrack) off();
    },
  };
}

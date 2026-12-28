/**
 * 选职业界面：HudState.classSelect 带着时全屏显示（这时世界停着），四张卡片，选好就开打。卡片内容全部从 config.CLASSES 读。
 *  - 每张卡片上部是这个职业的半身立绘（类名 p-职业；图在 art/，怎么来的见 icons/class-portraits.py），上面盖着他的 PV 短片（class-pv.ts）。
 *    同一时刻只有一张在演（类名 look）：平时是选中的那张；鼠标移到别的卡片上就先演那张，移开又回到选中的。其余停在立绘上、压暗。
 *  - 鼠标：点一张 = 选中，再点“开战”或双击卡片 = 确认（两下都要点在这次打开以后的同一张上：在结算界面双击“换职业”，
 *    第二下会落到刚打开的卡片或“开战”上，浏览器照样报双击；“开战”因此只认连点里的第一下）。键盘：1～4 / 左右方向键选，回车或空格确认。
 *  - 默认停在上次选的那张（引擎记着的 → 浏览器里存的 → 血契：血厚能吸，最适合新手）。
 *  - 整个界面拦住鼠标，开着时告诉引擎“指针在界面上”；点完按钮失焦（同 result-view.ts，焦点留在界面里引擎收不到键盘）。
 *  - HUD 平时不听键盘；只有这个界面开着时才在 keyTarget 上临时听，关掉就解除。它用到的键都拦下来不给游戏；
 *    确认用的那个键要拦到松手为止：按着不放会连发，漏进游戏就是第一下突进。
 *  - 引擎的加载画面还盖着时（第一次打开），入场动画和短片先不动，等它撤掉再开始（类名 wait，见 loading-curtain.ts）；选和确认不受影响。
 *  - 一次打开只确认一次；确认以后停在“准备开战”，等引擎把 classSelect 拿掉再收起。
 */
import { CLASS_IDS, CLASSES } from '../sim/config.ts';
import type { ClassId } from '../sim/types.ts';
import type { HudClassSelect } from '../shared/royale-protocol.ts';
import type { StorageLike } from './auto-dismantle-setting.ts';
import { baseBonusText, dashIconClass, skillIconClass, ultUnlockText } from './class-format.ts';
import { createClassPv, type ClassPvSource } from './class-pv.ts';
import { loadClass, saveClass } from './class-setting.ts';
import { blurButton, makeEl, setStyle, setText } from './dom-util.ts';
import type { Curtain } from './loading-curtain.ts';
import type { UiPointerTracker } from './ui-pointer.ts';

export const PICK_PARTS = ['pick', 'pick-cards', 'pick-start'] as const;
export type PickPartName = (typeof PICK_PARTS)[number];

/** 第一次玩默认停在这张。 */
export const FIRST_CLASS: ClassId = 'bloodpact';

export interface KeySource {
  addEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
}
type KeyEventLike = Pick<KeyboardEvent, 'code' | 'repeat' | 'preventDefault' | 'stopImmediatePropagation'>;

export interface ClassSelectView {
  /** 按最新状态打开 / 收起（null = 没在选）。 */
  update(select: HudClassSelect | null): void;
  readonly open: boolean;
  dispose(): void;
}

/** 一张卡片。 */
function buildCard(host: HTMLElement, id: ClassId, index: number): HTMLElement {
  const c = CLASSES[id];
  const el = (tag: string, cls: string, text = '') => makeEl(host, tag, cls, text);
  const card = el('button', 'pick-card');
  card.setAttribute('type', 'button');
  card.setAttribute('tabindex', '-1');

  // 立绘垫在最底下，铺满卡片上部、往下淡掉；名字压在它的下沿，字全部在它上面。
  const art = el('span', `pick-art p-${id}`);
  art.setAttribute('aria-hidden', 'true');
  art.append(el('span', 'pick-figure'), el('span', 'pick-motes'));

  const head = el('span', 'pick-head');
  const title = el('span', 'pick-title');
  title.append(el('strong', 'pick-name', c.name), el('span', 'pick-style', c.style));
  head.append(el('span', `pick-emblem c-${id}`), title);

  const skills = el('span', 'pick-skills');
  const row = (icon: string, key: string, name: string, text: string) => {
    const line = el('span', 'pick-skill');
    const label = el('span', 'pick-skill-name');
    label.append(el('b', '', name), el('span', 'pick-skill-key', key));
    const body = el('span', 'pick-skill-body');
    body.append(label, el('span', 'pick-text', text));
    line.append(el('span', `pick-icon ${icon}`), body);
    return line;
  };
  skills.append(
    row(`mask c-${id}`, '一直有效', c.passive.name, c.passive.text),
    row(dashIconClass(id), '空格', c.dash.name, c.dash.text),
    row(skillIconClass(c.q.id), 'Q', c.q.name, c.q.text),
    row(skillIconClass(c.ult.id), `大招 · ${ultUnlockText()}`, c.ult.name, c.ult.text),
  );

  const facts = el('span', 'pick-facts');
  for (const [key, text] of [['初始', baseBonusText(id)], ['怕', c.weakness], ['适合', c.fits]] as const) {
    facts.append(el('span', 'pick-fact-key', key), el('span', 'pick-fact', text));
  }
  card.append(art, el('kbd', 'pick-key', String(index + 1)), head, el('span', 'pick-tagline', c.tagline), skills, facts);
  return card;
}

export function createClassSelectView(
  part: (name: PickPartName) => HTMLElement,
  onPick: (id: ClassId) => void,
  pointer: UiPointerTracker,
  keys: KeySource | undefined,
  storage: StorageLike | null | undefined,
  pvSource?: ClassPvSource,
  curtain?: Curtain,
): ClassSelectView {
  const panel = part('pick');
  const list = part('pick-cards');
  const start = part('pick-start');
  let open = false;
  let sent = false;
  let selected: ClassId = FIRST_CLASS;
  /** 这次打开以后每张卡片收到过几次点击。 */
  const clicks = CLASS_IDS.map(() => 0);
  /** 确认时按着的键，松手前它的连发都拦下来。 */
  let held: string | null = null;
  let listening = false;

  const pv = createClassPv((id) => cards[CLASS_IDS.indexOf(id)]!.children[0] as HTMLElement, pvSource);
  /** 鼠标刚进了哪张卡片、还没真的动过。 */
  let entered: ClassId | null = null;
  /** 正在演哪张。 */
  let looking: ClassId = FIRST_CLASS;
  /** 还在等加载画面撤掉时 = “不等了”。 */
  let stopWaiting: (() => void) | null = null;

  /** 换成这一张来演。 */
  const look = (id: ClassId) => {
    CLASS_IDS.forEach((other, i) => cards[i]!.classList.toggle('look', other === id));
    looking = id;
    if (stopWaiting === null) pv.play(id);
    else pv.cue(id);
  };
  const reveal = () => {
    stopWaiting = null;
    panel.classList.remove('wait');
    pv.play(looking);
  };
  const select = (id: ClassId) => {
    if (sent) return;
    selected = id;
    look(id);
    CLASS_IDS.forEach((other, i) => {
      cards[i]!.classList.toggle('on', other === id);
      cards[i]!.setAttribute('aria-pressed', other === id ? 'true' : 'false');
      // 卡片背后那团光滑到选中的这张后面
      list.classList.toggle(`at-${other}`, other === id);
    });
    setStyle(list, '--fx-at', String(CLASS_IDS.indexOf(id)));
    setText(start, `用${CLASSES[id].name}开战`);
  };
  const confirm = () => {
    if (!open || sent) return;
    sent = true;
    look(selected);
    pv.hold();
    panel.classList.add('sent');
    setText(start, '准备开战…');
    saveClass(storage, selected);
    onPick(selected);
  };

  const offs: (() => void)[] = [];
  const on = (el: HTMLElement, type: string, fn: (e: MouseEvent | undefined) => void) => {
    const handler = (e: Event | undefined) => {
      fn(e as MouseEvent | undefined);
      blurButton(el);
    };
    el.addEventListener(type, handler);
    offs.push(() => el.removeEventListener(type, handler));
  };
  const hover = (el: HTMLElement, type: string, fn: (e: MouseEvent) => void) => {
    const handler = (e: Event) => {
      if (open && !sent) fn(e as MouseEvent);
    };
    el.addEventListener(type, handler);
    offs.push(() => el.removeEventListener(type, handler));
  };
  const cards = CLASS_IDS.map((id, i) => {
    const card = buildCard(list, id, i);
    // 进来以后真的动了一下才算：界面在鼠标底下打开、或者用键盘换职业时鼠标正停在别的卡片上，都不该抢戏。
    hover(card, 'mouseenter', () => {
      entered = id;
    });
    hover(card, 'mousemove', (e) => {
      if (entered !== id || (e.movementX === 0 && e.movementY === 0)) return;
      entered = null;
      look(id);
    });
    hover(card, 'mouseleave', () => {
      entered = null;
      look(selected);
    });
    on(card, 'click', () => {
      clicks[i]! += 1;
      select(id);
    });
    on(card, 'dblclick', () => {
      if (clicks[i]! >= 2) confirm();
    });
    return card;
  });
  list.replaceChildren(...cards);
  // detail = 浏览器数的连点次数：第一下就报 2，说明前一下点在别的界面上。
  on(start, 'click', (e) => {
    if ((e?.detail ?? 1) <= 1) confirm();
  });

  const swallow = (e: KeyEventLike) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onKeyDown = (e: KeyEventLike) => {
    if (!open) {
      if (e.code === held && e.repeat) swallow(e);
      else if (e.code === held) release();
      return;
    }
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
    const at = CLASS_IDS.indexOf(selected);
    const to = digit ? CLASS_IDS[Number(digit[1]) - 1]
      : e.code === 'ArrowLeft' ? CLASS_IDS[Math.max(0, at - 1)]
      : e.code === 'ArrowRight' ? CLASS_IDS[Math.min(CLASS_IDS.length - 1, at + 1)]
      : undefined;
    if (to !== undefined) {
      swallow(e);
      select(to);
    } else if (e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter') {
      swallow(e);
      if (e.repeat) return;
      held = e.code;
      confirm();
    }
  };
  const onKeyUp = (e: KeyEventLike) => {
    if (e.code === held) release();
  };
  const listen = (yes: boolean) => {
    if (listening === yes || keys === undefined) return;
    listening = yes;
    // capture：赶在引擎读键盘之前。
    const method = yes ? 'addEventListener' : 'removeEventListener';
    keys[method]('keydown', onKeyDown as (e: never) => void, { capture: true });
    keys[method]('keyup', onKeyUp as (e: never) => void, { capture: true });
  };
  const release = () => {
    held = null;
    if (!open) listen(false);
  };

  return {
    update(next) {
      if ((next !== null) === open) return;
      open = next !== null;
      sent = false;
      clicks.fill(0);
      panel.classList.remove('sent');
      panel.classList.toggle('on', open);
      panel.hidden = !open;
      entered = null;
      stopWaiting?.();
      stopWaiting = null;
      panel.classList.remove('wait');
      if (next !== null) {
        pv.open();
        if (curtain?.down) {
          panel.classList.add('wait');
          stopWaiting = curtain.onUp(reveal);
        }
        select(next.chosen ?? loadClass(storage) ?? FIRST_CLASS);
        held = null;
        listen(true);
        pointer.enter('pick');
      } else {
        pv.close();
        if (held === null) listen(false);
        pointer.leave('pick');
      }
    },
    get open() {
      return open;
    },
    dispose() {
      open = false;
      stopWaiting?.();
      stopWaiting = null;
      pv.close();
      listen(false);
      pointer.leave('pick');
      for (const off of offs) off();
    },
  };
}

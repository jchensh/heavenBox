/**
 * 左上角的设置：一个小齿轮按钮（鼠标一直是自由的，可以直接点），点开是一个很小的面板：“自动分解”，有职业时再加一个“本职业词条不自动分解”开关。
 *  - 选项：“关 / 低于 翠铜 / 低于 霜银 …”（auto-dismantle-setting.ts），点了就回调 onChange（由 hud-view 记进本地存储并发命令给引擎）；
 *  - 面板上显示的当前值以引擎发回来的 HudState.self.autoDismantleBelow 为准；
 *  - 面板和对比窗口在同一个角上：对比窗口一打开、或者新开一局，面板自动收起（hud-view 调 close）；
 *  - 按钮点完都失焦（焦点留在界面里引擎收不到键盘）。
 */
import { blurButton, makeEl, setText } from './dom-util.ts';
import { autoDismantleOptions, autoDismantleSummary, clampAutoDismantle } from './auto-dismantle-setting.ts';
import { applyRarity } from './rarity-style.ts';
import { trackHover, type UiPointerTracker } from './ui-pointer.ts';

export const SETTINGS_PARTS = ['settings-btn', 'settings', 'settings-now', 'settings-options', 'settings-keep'] as const;

export type SettingsPartName = (typeof SETTINGS_PARTS)[number];

export interface SettingsView {
  /** 引擎确认的当前门槛；keepMain = 本职业词条不自动分解，undefined = 没有职业，不显示这个开关。 */
  update(below: number, keepMain?: boolean): void;
  readonly open: boolean;
  /** 收起小面板（对比窗口打开、新的一局时调用；本来就关着则什么都不做）。 */
  close(): void;
  dispose(): void;
}

export function createSettingsView(
  part: (name: SettingsPartName) => HTMLElement,
  onChange: (below: number) => void,
  pointer: UiPointerTracker,
  onKeepMain: (on: boolean) => void,
): SettingsView {
  const gear = part('settings-btn');
  const panel = part('settings');
  const nowText = part('settings-now');
  const list = part('settings-options');
  const keep = part('settings-keep');
  let open = false;
  let shown = -1;
  let keepMain: boolean | undefined;

  const setOpen = (on: boolean) => {
    open = on;
    panel.classList.toggle('on', on);
    panel.hidden = !on;
    gear.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) pointer.leave('settings');
  };

  const offs: (() => void)[] = [];
  const buttons = autoDismantleOptions().map((option) => {
    const el = makeEl(list, 'button', 'settings-option', option.label);
    el.setAttribute('type', 'button');
    el.setAttribute('tabindex', '-1');
    applyRarity(el, option.rarity);
    const onClick = () => {
      onChange(option.below);
      setOpen(false);
      blurButton(el);
    };
    el.addEventListener('click', onClick);
    offs.push(() => el.removeEventListener('click', onClick));
    return { el, below: option.below };
  });
  list.replaceChildren(...buttons.map((b) => b.el));

  const onGear = () => {
    setOpen(!open);
    blurButton(gear);
  };
  gear.addEventListener('click', onGear);
  const onKeep = () => {
    if (keepMain !== undefined) onKeepMain(!keepMain);
    blurButton(keep);
  };
  keep.addEventListener('click', onKeep);
  offs.push(() => keep.removeEventListener('click', onKeep));
  offs.push(() => gear.removeEventListener('click', onGear), trackHover(pointer, 'settings-btn', gear), trackHover(pointer, 'settings', panel));

  return {
    update(below, keepNow) {
      if (keepNow !== keepMain) {
        keepMain = keepNow;
        keep.hidden = keepNow === undefined;
        keep.classList.toggle('on', keepNow !== undefined);
        keep.classList.toggle('active', keepNow === true);
        keep.setAttribute('aria-pressed', keepNow === true ? 'true' : 'false');
        setText(keep, `本职业词条不自动分解：${keepNow === true ? '开' : '关'}`);
      }
      const b = clampAutoDismantle(below);
      if (b === shown) return;
      shown = b;
      setText(nowText, autoDismantleSummary(b));
      for (const button of buttons) button.el.classList.toggle('active', button.below === b);
    },
    get open() {
      return open;
    },
    close() {
      if (open) setOpen(false);
    },
    dispose() {
      for (const off of offs) off();
    },
  };
}

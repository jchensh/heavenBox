/**
 * 几个很小的 DOM 写入助手：值没变就不写（避免每帧触发样式重算）。
 */

/** 文字没变就不写。 */
export function setText(el: { textContent: string | null }, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** 样式值没变就不写（用 setProperty，自定义属性 --fx-* 也能用）；value 为 null 表示去掉这个属性。 */
export function setStyle(el: { style: CSSStyleDeclaration }, prop: string, value: string | null): void {
  const current = el.style.getPropertyValue(prop);
  if (value === null) {
    if (current !== '') el.style.removeProperty(prop);
  } else if (current !== value) {
    el.style.setProperty(prop, value);
  }
}

/**
 * 重新播放一段 CSS 动画：在 a / b 两个类名之间来回换（两份关键帧内容一样）。
 * 返回这次用的是不是 a。
 */
export function replayAnimation(el: { classList: DOMTokenList }, a: string, b: string): boolean {
  const useA = !el.classList.contains(a);
  el.classList.toggle(a, useA);
  el.classList.toggle(b, !useA);
  return useA;
}

/** 按 data-ui-part 找元素；找不到就报错（HTML 和代码对不上应该立刻暴露，而不是悄悄不显示）。 */
export function requirePart<T extends Element = HTMLElement>(root: ParentNode, name: string): T {
  const el = root.querySelector<T>(`[data-ui-part="${name}"]`);
  if (!el) throw new Error(`HUD 缺少部件 data-ui-part="${name}"`);
  return el;
}

/** 新建一个带类名（和文字）的元素。运行时才建的节点都走这里，不拼 innerHTML。 */
export function makeEl(owner: { ownerDocument: Document | null }, tag: string, className: string, text = ''): HTMLElement {
  const el = owner.ownerDocument!.createElement(tag);
  el.className = className;
  if (text !== '') el.textContent = text;
  return el;
}

/** 按钮点完马上失焦：焦点留在界面里的话，引擎收不到键盘。 */
export function blurButton(button: { blur?: () => void }): void {
  button.blur?.();
}

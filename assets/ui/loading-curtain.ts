/**
 * 引擎的加载画面还盖着没有。
 * HUD 比加载画面先就绪（选职业界面在它底下就打开了），入场动画和 PV 要等它撤掉再开始，不然玩家看到时已经演了一半。
 * 引擎没有为这件事发消息，只能看它那个元素的 aria-hidden（true = 撤了）；找不到元素、环境里没有 MutationObserver，就当已经撤了，宁可早演也不能不演。
 */
export interface Curtain {
  /** 还盖着。 */
  readonly down: boolean;
  /** 撤掉的那一刻叫一次；返回“不等了”。 */
  onUp(fn: () => void): () => void;
}

export const CURTAIN_ID = 'forgeax-loading';

type DocLike = { getElementById?(id: string): { getAttribute(name: string): string | null } | null };
type ObserverLike = new (fn: () => void) => { observe(el: never, options: { attributes: boolean; attributeFilter: string[] }): void; disconnect(): void };

export function watchCurtain(doc: DocLike | null | undefined, Observer: ObserverLike | undefined = globalThis.MutationObserver as never): Curtain {
  const el = Observer === undefined ? null : (doc?.getElementById?.(CURTAIN_ID) ?? null);
  const down = () => el !== null && el.getAttribute('aria-hidden') !== 'true';
  return {
    get down() {
      return down();
    },
    onUp(fn) {
      const observer = new Observer!(() => {
        if (down()) return;
        observer.disconnect();
        fn();
      });
      observer.observe(el as never, { attributes: true, attributeFilter: ['aria-hidden'] });
      return () => observer.disconnect();
    },
  };
}

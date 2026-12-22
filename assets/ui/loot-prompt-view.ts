/**
 * “按 F 拾取 / 搜刮”提示条：屏幕底部正中、状态面板的上方。HudState.self.lootPrompt 不为 null 时显示。
 * 颜色跟够得着的最高品质走；整条可以用鼠标点（等同按一下 F），点完失焦。
 */
import { SLOTS } from '../sim/config.ts';
import type { HudCommand, HudLootPrompt } from '../shared/royale-protocol.ts';
import { blurButton, setText } from './dom-util.ts';
import { lootPromptTexts } from './loot-prompt.ts';
import { applyRarity } from './rarity-style.ts';
import { trackHover, type UiPointerTracker } from './ui-pointer.ts';

export const PROMPT_PARTS = ['prompt', 'prompt-key', 'prompt-text', 'prompt-sub'] as const;

export type PromptPartName = (typeof PROMPT_PARTS)[number];

export interface LootPromptView {
  update(prompt: HudLootPrompt | null): void;
  clear(): void;
  readonly visible: boolean;
  dispose(): void;
}

export function createLootPromptView(
  part: (name: PromptPartName) => HTMLElement,
  send: (command: HudCommand) => void,
  pointer: UiPointerTracker,
): LootPromptView {
  const box = part('prompt');
  const key = part('prompt-key');
  const text = part('prompt-text');
  const sub = part('prompt-sub');
  let visible = false;

  const onClick = () => {
    if (visible) send({ type: 'br-command', kind: 'loot-interact' });
    blurButton(box);
  };
  box.addEventListener('click', onClick);
  const untrack = trackHover(pointer, 'prompt', box);

  const setVisible = (on: boolean) => {
    if (visible === on) return;
    visible = on;
    box.classList.toggle('on', on);
    box.hidden = !on;
    if (!on) pointer.leave('prompt');
  };

  return {
    update(prompt) {
      if (prompt === null) {
        setVisible(false);
        return;
      }
      const texts = lootPromptTexts(prompt);
      setText(key, texts.key);
      setText(text, texts.action);
      setText(sub, texts.sub);
      box.setAttribute('aria-label', texts.text);
      box.classList.toggle('auto', prompt.willAutoDismantle);
      box.classList.toggle('bag', prompt.sourceKind === 'bag');
      // 左边的图标：散件画它的部位，遗物画一只口袋
      for (const slot of SLOTS) box.classList.toggle(`ic-${slot}`, prompt.sourceKind !== 'bag' && prompt.slot === slot);
      applyRarity(box, texts.rarity);
      setVisible(true);
    },
    clear() {
      setVisible(false);
    },
    get visible() {
      return visible;
    },
    dispose() {
      box.removeEventListener('click', onClick);
      untrack();
    },
  };
}

/**
 * “按 F 拾取”提示上的字（纯逻辑）。HudState.self.lootPrompt 不为 null 时显示在屏幕底部正中、状态面板的上方。
 *  - 散件：“拾取 紫晶 · 武器”，附近不止一件时加“（附近共 N 件）”；
 *  - 遗物：“搜刮遗物（N 件）”，下面一行写“布兰德的遗物”；
 *  - 那一件低于自动分解门槛：“自动分解 粗铁 · 头盔”（按下去不弹窗口）。
 * 颜色跟“够得着的里面最高的品质”走。
 */
import { LOOT_BAG_NAME, LOOT_KEYS } from '../sim/config.ts';
import type { Rarity } from '../sim/types.ts';
import type { HudLootLabel, HudLootPrompt } from '../shared/royale-protocol.ts';
import { itemTitle } from './item-format.ts';
import { rarityStyle } from './rarity-style.ts';

export interface LootPromptTexts {
  /** 键帽上的字（F）。 */
  key: string;
  /** 完整的一句（“按 F 拾取 紫晶 · 武器”），给测试和无障碍朗读用。 */
  text: string;
  /** 键帽后面的那半句（“拾取 紫晶 · 武器”）。 */
  action: string;
  /** 第二行小字；没有为空串。 */
  sub: string;
  /** 上色用的品质。 */
  rarity: Rarity;
}

export function lootPromptTexts(prompt: HudLootPrompt): LootPromptTexts {
  const key = LOOT_KEYS.interact.label;
  const count = Math.max(1, Math.round(prompt.count));
  const title = itemTitle(prompt);
  let action: string;
  let sub = '';
  if (prompt.willAutoDismantle) {
    action = `自动分解 ${title}`;
    if (count > 1) sub = `附近共 ${count} 件`;
  } else if (prompt.sourceKind === 'bag') {
    action = `搜刮遗物（${count} 件）`;
    sub = prompt.bagOwner ? `${prompt.bagOwner}的${LOOT_BAG_NAME}` : LOOT_BAG_NAME;
  } else {
    action = `${LOOT_KEYS.interact.name} ${title}${count > 1 ? `（附近共 ${count} 件）` : ''}`;
  }
  return { key, text: `按 ${key} ${action}`, action, sub, rarity: prompt.bestRarity };
}

/** 掉落物上方的小标签：散件写品质名和部位，遗物写“布兰德的遗物 ×3”。 */
export function lootLabelText(label: Pick<HudLootLabel, 'kind' | 'rarity' | 'slot' | 'count' | 'ownerName'>): string {
  if (label.kind === 'bag') {
    const name = label.ownerName ? `${label.ownerName}的${LOOT_BAG_NAME}` : LOOT_BAG_NAME;
    return `${name} ×${Math.max(0, Math.round(label.count))}`;
  }
  return label.slot ? itemTitle({ slot: label.slot, rarity: label.rarity }) : rarityStyle(label.rarity).name;
}

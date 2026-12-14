/**
 * 掉落物上方的小标签：品质名 + 部位（散件）或“布兰德的遗物 ×3”（遗物）；现在按 F 会先处理的那个上面多一个“F”键帽。
 * 位置由引擎投影好发过来（HudState.lootLabels，最多 8 个）。节点按顺序复用，不拼 innerHTML。
 */
import type { HudLootLabel } from '../shared/royale-protocol.ts';
import { LOOT_KEYS } from '../sim/config.ts';
import { makeEl, setStyle, setText } from './dom-util.ts';
import { lootLabelText } from './loot-prompt.ts';
import { applyRarity } from './rarity-style.ts';

export const LOOT_LABEL_MAX = 8;

/** 屏幕顶上正中那排 HUD（存活 / 计时 / 风暴伤害 + 缩圈提示）占的范围（屏幕比例）：左右各半宽、下沿。 */
export const TOP_HUD_HALF_WIDTH = 0.2;
export const TOP_HUD_BOTTOM = 0.175;

/**
 * 标签的纵向位置（屏幕比例）：落在顶上那排 HUD 后面的，往下挪到 HUD 的下沿（不然会被计时器盖住，只露出半个字）。
 * 纯函数。
 */
export function lootLabelScreenY(sx: number, sy: number): number {
  return Math.abs(sx - 0.5) < TOP_HUD_HALF_WIDTH && sy < TOP_HUD_BOTTOM ? TOP_HUD_BOTTOM : sy;
}

interface Node {
  root: HTMLElement;
  key: HTMLElement;
  text: HTMLElement;
  cls: string;
}

/** 标签的类名（纯函数）。 */
export function lootLabelClassName(label: Pick<HudLootLabel, 'kind' | 'inReach'>): string {
  return `loot-label${label.kind === 'bag' ? ' bag' : ''}${label.inReach ? ' reach' : ''}`;
}

export interface LootLabelsView {
  update(labels: readonly HudLootLabel[] | undefined): void;
  clear(): void;
  readonly activeCount: number;
}

export function createLootLabelsView(layer: HTMLElement): LootLabelsView {
  const nodes: Node[] = [];
  let active = 0;
  const setClass = (node: Node, cls: string) => {
    if (node.cls === cls) return;
    node.cls = cls;
    node.root.className = cls;
  };
  return {
    update(labels) {
      const list = (labels ?? []).slice(0, LOOT_LABEL_MAX);
      const width = layer.clientWidth;
      const height = layer.clientHeight;
      for (let i = 0; i < list.length; i++) {
        const label = list[i]!;
        let node = nodes[i];
        if (!node) {
          const root = makeEl(layer, 'div', 'loot-label off');
          const inner = makeEl(layer, 'div', 'loot-label-in');
          const key = makeEl(layer, 'kbd', 'loot-label-key', LOOT_KEYS.interact.label);
          const text = makeEl(layer, 'span', 'loot-label-text');
          inner.append(key, text);
          root.append(inner);
          layer.append(root);
          node = { root, key, text, cls: 'loot-label off' };
          nodes[i] = node;
        }
        setClass(node, lootLabelClassName(label));
        setText(node.text, lootLabelText(label));
        applyRarity(node.root, label.rarity);
        const x = Math.round(label.sx * width * 10) / 10;
        const y = Math.round(lootLabelScreenY(label.sx, label.sy) * height * 10) / 10;
        setStyle(node.root, 'transform', `translate(${x}px, ${y}px)`);
      }
      for (let i = list.length; i < active; i++) setClass(nodes[i]!, 'loot-label off');
      active = list.length;
    },
    clear() {
      for (const node of nodes) setClass(node, 'loot-label off');
      active = 0;
    },
    get activeCount() {
      return active;
    },
  };
}

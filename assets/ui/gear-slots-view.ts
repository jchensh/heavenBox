/**
 * 底部面板的四个装备格（武器 / 头盔 / 铠甲 / 靴子）。
 * 每格常显：部位图标（底色按品质）和品质名（按 8 档品质上色，烬冠档循环变色）；
 * 主属性（“攻击 104”）和词条简写（“暴4.5% 眩2.1%”）平时收着，打开设置面板时列在格子上方（hud-view 给 .status 加 detail）。
 * 身上的装备现在是完整数据（HudState.self.gear），不再只是一个品质数字。换上更强的那一格按品质色闪一下。
 */
import { SLOTS } from '../sim/config.ts';
import type { Item, Slot } from '../sim/types.ts';
import { replayAnimation, setText } from './dom-util.ts';
import { itemAffixText, itemMainText } from './item-format.ts';
import { applyRarity } from './rarity-style.ts';

export const SLOT_PARTS = [
  'slot-0', 'slot-0-q', 'slot-0-main', 'slot-0-affix',
  'slot-1', 'slot-1-q', 'slot-1-main', 'slot-1-affix',
  'slot-2', 'slot-2-q', 'slot-2-main', 'slot-2-affix',
  'slot-3', 'slot-3-q', 'slot-3-main', 'slot-3-affix',
] as const;

export type SlotPartName = (typeof SLOT_PARTS)[number];

export interface GearSlotsView {
  update(gear: readonly (Item | null)[] | undefined): void;
  /** 这个部位刚换上了更强的：闪一下。 */
  flash(slot: Slot): void;
  /** 对比窗口正在比哪个部位：那一格亮起来（null = 没在比）。 */
  compare(slot: Slot | null): void;
  reset(): void;
}

/** 不是完整装备数据（比如旧版引擎发来的数字）一律当没穿。 */
export function asItem(value: unknown): Item | null {
  if (typeof value !== 'object' || value === null) return null;
  const item = value as Partial<Item>;
  return typeof item.rarity === 'number' && typeof item.main === 'object' && item.main !== null && Array.isArray(item.affixes) ? (value as Item) : null;
}

export function createGearSlotsView(part: (name: SlotPartName) => HTMLElement): GearSlotsView {
  const slots = [0, 1, 2, 3].map((i) => ({
    box: part(`slot-${i}` as SlotPartName), q: part(`slot-${i}-q` as SlotPartName),
    main: part(`slot-${i}-main` as SlotPartName), affix: part(`slot-${i}-affix` as SlotPartName),
    /** 上一次画的是哪件（uid）；-1 = 空；null = 还没画过。 */
    shown: null as number | null,
  }));
  return {
    update(gear) {
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!;
        const item = asItem(gear?.[i]);
        const id = item ? item.uid : -1;
        if (slot.shown === id) continue;
        slot.shown = id;
        const style = applyRarity(slot.box, item ? item.rarity : -1);
        setText(slot.q, style.name);
        setText(slot.main, item ? itemMainText(item) : '');
        setText(slot.affix, item ? itemAffixText(item) : '');
        slot.box.classList.toggle('has', item !== null);
      }
    },
    flash(slot) {
      const target = slots[SLOTS.indexOf(slot)];
      if (target) replayAnimation(target.box, 'sa', 'sb');
    },
    compare(slot) {
      const index = slot === null ? -1 : SLOTS.indexOf(slot);
      for (let i = 0; i < slots.length; i++) {
        const box = slots[i]!.box;
        if (box.classList.contains('cmp') !== (i === index)) box.classList.toggle('cmp', i === index);
      }
    },
    reset() {
      for (const slot of slots) slot.shown = null;
    },
  };
}

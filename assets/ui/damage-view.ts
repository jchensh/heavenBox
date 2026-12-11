/**
 * 伤害飘字：收到 'damage' 事件时在 (sx, sy) 冒一个数字，往上飘并淡出（动画在 CSS 里）。
 * 黄色 = 我打出去的，红色 = 我受到的；技能伤害换个颜色。
 * 字的大小跟着伤害走（damageScale）：
 *  - 我打出去的：和“光身一刀”（基础攻击力）比。装备越好，打出来的数字越大，一眼能看出自己变强了；
 *  - 我受到的：和自己的最大生命比。蹭一下是小字，一口掉两成血是大字。
 * 用固定数量的节点轮流复用（环形），同时冒很多字也不会无限建节点。
 */
import { FIGHTER_BASE } from '../sim/config.ts';
import type { HudEvent } from '../shared/royale-protocol.ts';
import { setStyle, setText } from './dom-util.ts';

export const FLOATER_COUNT = 24;
/** 1 倍大小的字号（像素）。 */
export const FLOATER_BASE_PX = 20;
export const DAMAGE_SCALE_MIN = 0.8;
export const DAMAGE_SCALE_MAX = 2.2;
/** 达到这个倍数算“大数字”，另加高亮。 */
export const DAMAGE_BIG_SCALE = 1.5;
/** 受到的伤害拿“最大生命的这个比例”当 1 份。 */
export const TAKEN_REFERENCE_HP_FRACTION = 0.05;

export type DamageEvent = Extract<HudEvent, { kind: 'damage' }>;

/**
 * 飘字的放大倍数（0.8～2.2）。伤害每翻一倍，字大约大三分之一。
 * selfMaxHp：自己的最大生命（算“我受到的伤害有多疼”用）；不知道时按基础生命算。
 */
export function damageScale(event: Pick<DamageEvent, 'amount' | 'dealtBySelf'>, selfMaxHp: number = FIGHTER_BASE.maxHp): number {
  const reference = event.dealtBySelf
    ? FIGHTER_BASE.atk
    : Math.max(1, selfMaxHp > 0 ? selfMaxHp : FIGHTER_BASE.maxHp) * TAKEN_REFERENCE_HP_FRACTION;
  const ratio = Math.max(1, Number.isFinite(event.amount) ? event.amount : 1) / Math.max(1, reference);
  const scale = 0.9 + 0.32 * Math.log2(ratio);
  return Math.round(Math.min(DAMAGE_SCALE_MAX, Math.max(DAMAGE_SCALE_MIN, scale)) * 100) / 100;
}

/** 飘字的类名（纯函数，不含动画类）。 */
export function floaterClassName(event: Pick<DamageEvent, 'dealtBySelf' | 'skill'>, scale = 1): string {
  return `floater${event.dealtBySelf ? '' : ' taken'}${event.skill ? ' skill' : ''}${scale >= DAMAGE_BIG_SCALE ? ' big' : ''}`;
}

/** 第 n 个飘字的横向错开量（像素）：连续几个数字不会叠在一起。 */
export function floaterOffset(index: number): number {
  return ((index % 5) - 2) * 14;
}

export function damageText(amount: number): string {
  return String(Math.max(1, Math.round(amount)));
}

export interface DamageView {
  show(event: DamageEvent, selfMaxHp?: number): void;
  clear(): void;
}

export function createDamageView(layer: HTMLElement): DamageView {
  const doc = layer.ownerDocument!;
  const nodes: HTMLElement[] = [];
  let next = 0;
  return {
    show(event, selfMaxHp) {
      const index = next++ % FLOATER_COUNT;
      let node = nodes[index];
      if (!node) {
        node = doc.createElement('span');
        nodes[index] = node;
        layer.append(node);
      }
      const scale = damageScale(event, selfMaxHp);
      const animA = !node.classList.contains('fa');
      node.className = `${floaterClassName(event, scale)} ${animA ? 'fa' : 'fb'}`;
      setText(node, damageText(event.amount));
      setStyle(node, 'font-size', `${Math.round(FLOATER_BASE_PX * scale)}px`);
      setStyle(node, 'left', `calc(${(event.sx * 100).toFixed(2)}% + ${floaterOffset(index)}px)`);
      setStyle(node, 'top', `${(event.sy * 100).toFixed(2)}%`);
    },
    clear() {
      for (const node of nodes) if (node) node.className = 'floater';
    },
  };
}

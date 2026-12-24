/**
 * 伤害飘字：收到 'damage' 事件时在 (sx, sy) 冒一个数字，往上飘并淡出（动画在 CSS 里）。
 * 黄色 = 我打出去的，红色 = 我受到的；技能伤害换个颜色。
 * 第 3 轮的六个战斗属性各有各的飘字：
 *  - 暴击：数字前加“暴击”，字更大、换成橙红色；
 *  - 闪避：这一下没打中，不飘数字，飘“闪避”；
 *  - 连击 / 反击：数字前加“连击”/“反击”（多打的那一下）；眩晕：数字后加“眩晕”；
 *  - 吸血：自己这一下回了血，另飘一个绿色的“+N”。
 * 字的大小跟着伤害走（damageScale）：
 *  - 我打出去的：和“光身一刀”（基础攻击力）比。装备越好，打出来的数字越大，一眼能看出自己变强了；
 *  - 我受到的：和自己的最大生命比。蹭一下是小字，一口掉两成血是大字。
 * 用固定数量的节点轮流复用（环形），同时冒很多字也不会无限建节点。
 */
import { FIGHTER_BASE } from '../sim/config.ts';
import type { HudEvent } from '../shared/royale-protocol.ts';
import { replayAnimation, setStyle, setText } from './dom-util.ts';

export const FLOATER_COUNT = 24;
/** 1 倍大小的字号（1600 × 900 窗口里的像素）。 */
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

/** 暴击的字再放大这么多倍（上限仍是 DAMAGE_SCALE_MAX）。 */
export const CRIT_SCALE_BOOST = 1.3;
export const DODGE_TEXT = '闪避';

type Flags = Partial<Pick<DamageEvent, 'crit' | 'dodged' | 'combo' | 'counter' | 'stun'>>;

/** 算上暴击放大后的最终倍数；闪避固定 1 倍。 */
export function floaterScale(event: Pick<DamageEvent, 'amount' | 'dealtBySelf'> & Flags, selfMaxHp?: number): number {
  if (event.dodged) return 1;
  const base = damageScale(event, selfMaxHp);
  return event.crit ? Math.round(Math.min(DAMAGE_SCALE_MAX, Math.max(DAMAGE_BIG_SCALE, base * CRIT_SCALE_BOOST)) * 100) / 100 : base;
}

/** 飘字的类名（纯函数，不含动画类）。 */
export function floaterClassName(event: Pick<DamageEvent, 'dealtBySelf' | 'skill'> & Flags, scale = 1): string {
  if (event.dodged) return `floater dodge${event.dealtBySelf ? '' : ' taken'}`;
  return `floater${event.dealtBySelf ? '' : ' taken'}${event.skill ? ' skill' : ''}${scale >= DAMAGE_BIG_SCALE ? ' big' : ''}`
    + `${event.crit ? ' crit' : ''}${event.combo ? ' combo' : ''}${event.counter ? ' counter' : ''}${event.stun ? ' stun' : ''}`;
}

/** 第 n 个飘字的横向错开量（像素）：连续几个数字不会叠在一起。 */
export function floaterOffset(index: number): number {
  return ((index % 5) - 2) * 14;
}

export function damageText(amount: number): string {
  return String(Math.max(1, Math.round(amount)));
}

/** 飘字的完整文字：“闪避” / “暴击 123” / “连击·暴击 123 眩晕”。 */
export function floaterText(event: Pick<DamageEvent, 'amount'> & Flags): string {
  if (event.dodged) return DODGE_TEXT;
  const tags: string[] = [];
  if (event.combo) tags.push('连击');
  if (event.counter) tags.push('反击');
  if (event.crit) tags.push('暴击');
  return `${tags.length > 0 ? `${tags.join('·')} ` : ''}${damageText(event.amount)}${event.stun ? ' 眩晕' : ''}`;
}

/** 吸血回血的飘字：“+12”；没回血返回空串。只有自己打出的那一下才算。 */
export function healText(event: Pick<DamageEvent, 'dealtBySelf'> & { heal?: number }): string {
  const heal = Math.round(event.heal ?? 0);
  return event.dealtBySelf && heal > 0 ? `+${heal}` : '';
}

export interface DamageView {
  show(event: DamageEvent, selfMaxHp?: number): void;
  clear(): void;
}

export function createDamageView(layer: HTMLElement): DamageView {
  const doc = layer.ownerDocument!;
  const nodes: HTMLElement[] = [];
  let next = 0;
  const emit = (cls: string, text: string, px: number, sx: number, sy: number) => {
    const index = next++ % FLOATER_COUNT;
    let node = nodes[index];
    if (!node) {
      node = doc.createElement('span');
      nodes[index] = node;
      layer.append(node);
    }
    const animA = !node.classList.contains('fa');
    node.className = `${cls} ${animA ? 'fa' : 'fb'}`;
    setText(node, text);
    // 跟着窗口缩放（--fx-u 见 hud.ui.css 开头）：1600 × 900 窗口里正好是 px 像素
    setStyle(node, 'font-size', `calc(var(--fx-u) * ${px})`);
    setStyle(node, 'left', `calc(${(sx * 100).toFixed(2)}% + ${floaterOffset(index)}px)`);
    setStyle(node, 'top', `${(sy * 100).toFixed(2)}%`);
  };
  return {
    show(event, selfMaxHp) {
      const scale = floaterScale(event, selfMaxHp);
      emit(floaterClassName(event, scale), floaterText(event), Math.round(FLOATER_BASE_PX * scale), event.sx, event.sy);
      const heal = healText(event);
      if (heal !== '') emit('floater heal', heal, FLOATER_BASE_PX, event.sx, event.sy);
    },
    clear() {
      for (const node of nodes) if (node) node.className = 'floater';
    },
  };
}

/**
 * 受击红边：主角挨打时屏幕四边闪一下红（画法和时长在 hud.ui.css 的 .hurt-edge，正中六成画面是全透明的）。
 * 混战里一秒能挨十几下，所以：两次闪之间有最短间隔，间隔内明显更重的一下只把正在闪的这次提亮；
 * 连着挨打时后面的闪得更淡，并且从上一次剩下的亮度接着亮起来，不从头闪。每次都是“换一个亮度”，不会越叠越红。
 */
export const HURT_FLASH_MS = 250;
export const HURT_MIN_GAP_MS = 200;
/** 系统设了“减少动态效果”：一次慢慢的淡入淡出（和 CSS 里那条例外的时长一致），闪完之前不再闪。 */
export const HURT_FLASH_REDUCED_MS = 600;
export const HURT_PEAK_MIN = 0.45;
export const HURT_PEAK_MAX = 0.8;
/** 动画走到这个比例时最亮（和 CSS 关键帧一致）。 */
export const HURT_RISE = 0.2;
/** 离上一次闪不到这么久算“连着挨打”，不是明显更重的话就乘 HURT_REPEAT_SCALE。 */
const HURT_REPEAT_MS = 600;
export const HURT_REPEAT_SCALE = 0.55;
/** 掉血超过这段连续挨打里最重一下的这么多倍才算“明显更重”：同一只怪每下有 ±10% 浮动，最多差 1.1 / 0.9 ≈ 1.22 倍，不能算。 */
const HURT_HEAVIER = 1.25;

/** 一下掉了最大生命的多少（0～1）。 */
export function damageFraction(amount: number, maxHp: number = FIGHTER_BASE.maxHp): number {
  return Math.min(1, Math.max(0, amount) / Math.max(1, maxHp > 0 ? maxHp : FIGHTER_BASE.maxHp));
}

/** 这一下红边最亮多少：蹭一下 0.45，一口掉 14% 血到顶 0.8。 */
export function hurtPeak(fraction: number): number {
  return Math.min(HURT_PEAK_MAX, HURT_PEAK_MIN + 2.5 * fraction);
}

export interface HurtEdge {
  hit(fraction: number, nowMs: number): void;
  clear(): void;
}

export function createHurtEdge(el: HTMLElement, reducedMotion: () => boolean = () => false): HurtEdge {
  let startMs = -Infinity;
  let duration = HURT_FLASH_MS;
  /** 正在闪的这次画出来的最亮值。 */
  let shown = 0;
  /** 这段连续挨打里最重的一下掉了多少（比例）。 */
  let worst = 0;
  const write = (prop: string, value: number) => setStyle(el, prop, String(Math.round(value * 100) / 100));
  return {
    hit(fraction, nowMs) {
      if (!(fraction > 0)) return;
      const peak = hurtPeak(fraction);
      const since = nowMs - startMs;
      const reduced = reducedMotion();
      const heavier = fraction > worst * HURT_HEAVIER;
      if (since < (reduced ? HURT_FLASH_REDUCED_MS : HURT_MIN_GAP_MS)) {
        worst = Math.max(worst, fraction);
        if (heavier) {
          shown = peak;
          write('--fx-hurt', shown);
        }
        return;
      }
      const left = shown * Math.max(0, 1 - Math.max(0, since / duration - HURT_RISE) / (1 - HURT_RISE));
      const repeat = since < HURT_REPEAT_MS;
      shown = repeat && !heavier ? peak * HURT_REPEAT_SCALE : peak;
      worst = repeat ? Math.max(worst, fraction) : fraction;
      startMs = nowMs;
      duration = reduced ? HURT_FLASH_REDUCED_MS : HURT_FLASH_MS;
      write('--fx-hurt-from', left);
      write('--fx-hurt', shown);
      replayAnimation(el, 'ha', 'hb');
    },
    clear() {
      startMs = -Infinity;
      shown = 0;
      worst = 0;
      el.classList.remove('ha', 'hb');
    },
  };
}

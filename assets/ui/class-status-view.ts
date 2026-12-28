/**
 * 有职业时才有的几小块（没有职业全部收起）：
 *  - 血槽上的护盾（接在血的后面，一段浅色）；
 *  - 血槽上方的持续状态：自己的大招 / 压步、雾步的窗口（热的）和中的重创、减速（冷的），图标加剩余秒数；
 *  - 属性面板最下面一行：流派等级、离下一级还差多少。
 */
import type { HudClassState } from '../shared/royale-protocol.ts';
import { setClassIcon, skillIconClass, styleLine } from './class-format.ts';
import { makeEl, setStyle, setText } from './dom-util.ts';

export const CLASS_STATUS_PARTS = ['hp-shield', 'effects', 'style-line', 'style-name', 'style-rest'] as const;
export type ClassStatusPartName = (typeof CLASS_STATUS_PARTS)[number];

type EffectKind = HudClassState['effects'][number]['kind'];
/** 每种状态的图标；负面的是单色剪影，还写上名字（中得少，图标不一定认得）。先后就是显示的先后。 */
const EFFECTS: Readonly<Record<EffectKind, { icon: string; name: string }>> = {
  wound: { icon: 'mask e-wound', name: '重创' },
  slow: { icon: 'mask e-slow', name: '减速' },
  'crimson-tide': { icon: skillIconClass('crimson-tide'), name: '' },
  'long-gale': { icon: skillIconClass('long-gale'), name: '' },
  'thousand-mist': { icon: skillIconClass('thousand-mist'), name: '' },
  'step-crit': { icon: 'k-press-step', name: '' },
  'step-evade': { icon: 'k-mist-step', name: '' },
};

/** 护盾画在血条的哪一段（0～1）：接在血的后面；血太满放不下时往回压一点。 */
export function shieldSpan(hp: number, shield: number): { left: number; width: number } {
  const width = Math.min(1, Math.max(0, shield));
  return { left: Math.max(0, Math.min(hp, 1 - width)), width };
}
/** 把护盾那一段写到元素上；没有护盾就清掉。 */
export function applyShield(el: { style: CSSStyleDeclaration }, hp: number, shield: number | undefined): void {
  const { left, width } = shieldSpan(hp, shield ?? 0);
  const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
  setStyle(el, 'left', width > 0 ? pct(left) : null);
  setStyle(el, 'width', width > 0 ? pct(width) : null);
}

export interface ClassStatusView {
  /** hp = 现在的血量 0～1；cls 不带 = 没有职业。 */
  update(cls: HudClassState | undefined, hp: number): void;
}

export function createClassStatusView(part: (name: ClassStatusPartName) => HTMLElement): ClassStatusView {
  const shield = part('hp-shield');
  const row = part('effects');
  const line = part('style-line');
  const name = part('style-name');
  const rest = part('style-rest');
  const chips = (Object.keys(EFFECTS) as EffectKind[]).map((kind) => {
    const e = EFFECTS[kind];
    const el = makeEl(row, 'span', `effect ${e.name === '' ? 'good' : `bad ${kind}`}`);
    const seconds = makeEl(row, 'b', '');
    el.append(makeEl(row, 'span', `effect-icon ${e.icon}`), seconds);
    return { kind, el, seconds, name: e.name };
  });
  row.replaceChildren(...chips.map((c) => c.el));
  return {
    update(cls, hp) {
      applyShield(shield, hp, cls?.shield);
      for (const chip of chips) {
        const now = cls?.effects.find((e) => e.kind === chip.kind);
        const on = now !== undefined && now.secondsLeft > 0;
        if (chip.el.classList.contains('on') !== on) chip.el.classList.toggle('on', on);
        if (on) setText(chip.seconds, `${chip.name}${chip.name === '' ? '' : ' '}${now.secondsLeft.toFixed(1)}`);
      }
      line.classList.toggle('on', cls !== undefined);
      setClassIcon(name, cls?.id);
      if (cls === undefined) return;
      const text = styleLine(cls);
      setText(name, text.name);
      setText(rest, text.rest);
      name.classList.toggle('formed', cls.tier > 0);
    },
  };
}

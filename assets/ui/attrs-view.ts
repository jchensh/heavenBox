/**
 * 底部面板的六个战斗属性：暴击 / 连击 / 闪避 / 眩晕 / 吸血 / 反击，各一个百分比（一位小数）。
 * 一点都没有的画暗一些；到了个人上限的加“已满”；本职业的主词条那一项前面加标记（类名 main）。数值由引擎发来，名字和上限查 config.AFFIXES。
 */
import { AFFIX_KINDS } from '../sim/config.ts';
import type { AffixKind } from '../sim/types.ts';
import type { HudAttrs } from '../shared/royale-protocol.ts';
import { setText } from './dom-util.ts';
import { attrTexts } from './item-format.ts';

export const ATTR_PARTS = AFFIX_KINDS.map((kind) => `attr-${kind}`) as readonly `attr-${AffixKind}`[];

export type AttrPartName = `attr-${AffixKind}`;

export interface AttrsView {
  /** main = 本职业的主词条；没有职业不传。 */
  update(attrs: Partial<HudAttrs> | undefined, main?: AffixKind): void;
}

export function createAttrsView(part: (name: AttrPartName) => HTMLElement): AttrsView {
  const nodes = new Map<AffixKind, HTMLElement>();
  for (const kind of AFFIX_KINDS) nodes.set(kind, part(`attr-${kind}`));
  return {
    update(attrs, main) {
      for (const t of attrTexts(attrs)) {
        const el = nodes.get(t.kind)!;
        setText(el, t.capped ? `${t.value} 已满` : t.value);
        if (el.classList.contains('zero') !== t.zero) el.classList.toggle('zero', t.zero);
        if (el.classList.contains('capped') !== t.capped) el.classList.toggle('capped', t.capped);
        el.parentElement?.classList.toggle('main', t.kind === main);
      }
    },
  };
}

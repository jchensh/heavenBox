/**
 * 主角脚下的小血条 + 两颗技能灯：打架时眼睛盯着主角，不用往屏幕底下看就知道自己还剩多少血、哪个技能能用。
 *  - 位置由引擎发来（HudState.self.screen：主角脚下的屏幕位置，0～1）：镜头跟随有滞后，主角跑动、突进时不在屏幕正中，
 *    界面自己猜会对不准。引擎没发（没有镜头的场合、已经淘汰）就不显示。
 *  - 和头顶标签一样用 transform 摆位置，两次状态之间由 CSS 的过渡补平；刚出现的那一次不过渡（类名 snap）。
 */
import type { HudState } from '../shared/royale-protocol.ts';
import { setStyle } from './dom-util.ts';
import { hpFraction, hpLevel } from './hud-format.ts';

export const FOOT_PARTS = ['foot', 'foot-fill', 'foot-s0', 'foot-s1'] as const;

export type FootPartName = (typeof FOOT_PARTS)[number];

export interface FootView {
  /** width / height = 画面大小（像素）；visible = false 时收起（淘汰、结算）。 */
  update(self: Pick<HudState['self'], 'hp' | 'maxHp' | 'skillCd' | 'screen'>, width: number, height: number, visible: boolean): void;
  clear(): void;
}

export function createFootView(part: (name: FootPartName) => HTMLElement): FootView {
  const box = part('foot');
  const fill = part('foot-fill');
  const pips = [part('foot-s0'), part('foot-s1')];
  let shown = false;
  const hide = () => {
    shown = false;
    box.classList.remove('on');
  };
  return {
    update(self, width, height, visible) {
      const at = self.screen;
      if (!visible || at === undefined) {
        hide();
        return;
      }
      box.classList.toggle('snap', !shown);
      shown = true;
      box.classList.add('on');
      setStyle(box, 'transform', `translate(${Math.round(at.sx * width * 10) / 10}px, ${Math.round(at.sy * height * 10) / 10}px)`);
      const frac = hpFraction(self.hp, self.maxHp);
      setStyle(fill, 'transform', `scaleX(${Math.round(frac * 1000) / 1000})`);
      const low = hpLevel(frac) === 'low';
      if (box.classList.contains('low') !== low) box.classList.toggle('low', low);
      for (let i = 0; i < pips.length; i++) {
        const ready = !((self.skillCd[i] ?? 0) > 0);
        if (pips[i]!.classList.contains('ready') !== ready) pips[i]!.classList.toggle('ready', ready);
      }
    },
    clear: hide,
  };
}

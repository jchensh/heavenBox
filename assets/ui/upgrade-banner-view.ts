/**
 * “变强了”横幅的显示：屏幕中间偏上弹出「战力 +N ↑」，带当前战力、属性变化、换下 / 换上的品质和升到的阶位。
 * 数据和合并规则在 upgrade-banner.ts；这里只管填字、上色和重播动画（放大一下 + 一道扫光，在 CSS 里）。
 * 跨大阶（“晋封！领主”）用更大的字、一条横贯屏幕的光带和更久的停留（类名 major）；它在屏幕上半部分，不挡正中间的主角。
 */
import { replayAnimation, setStyle, setText } from './dom-util.ts';
import { RAINBOW_CLASS } from './rarity-style.ts';
import { bannerExpired, pushUpgrade, upgradeBannerTexts, type UpgradeBanner, type UpgradeEvent } from './upgrade-banner.ts';

export const UPGRADE_PARTS = ['upgrade', 'upgrade-card', 'upgrade-title', 'upgrade-total', 'upgrade-stats', 'upgrade-items'] as const;

export type UpgradePartName = (typeof UPGRADE_PARTS)[number];

export interface UpgradeBannerView {
  /** 换上了更强的装备 / 升了阶位：弹出（或合并进）横幅。 */
  push(event: UpgradeEvent, nowMs: number): UpgradeBanner;
  /** 到时间就收起；还在显示返回 true。 */
  tick(nowMs: number): boolean;
  clear(): void;
}

export function createUpgradeBannerView(part: (name: UpgradePartName) => HTMLElement): UpgradeBannerView {
  const box = part('upgrade');
  const card = part('upgrade-card');
  const title = part('upgrade-title');
  const total = part('upgrade-total');
  const stats = part('upgrade-stats');
  const items = part('upgrade-items');
  let banner: UpgradeBanner | null = null;

  const clear = () => {
    banner = null;
    box.classList.remove('on');
  };

  return {
    push(event, nowMs) {
      if (banner !== null && bannerExpired(banner, nowMs)) banner = null;
      banner = pushUpgrade(banner, event, nowMs);
      const texts = upgradeBannerTexts(banner);
      setText(title, texts.title);
      setText(total, texts.total);
      setText(stats, texts.stats);
      setText(items, texts.items);
      setStyle(card, '--fx-q', texts.color);
      setStyle(box, '--fx-q', texts.color);
      card.classList.toggle(RAINBOW_CLASS, texts.rainbow);
      box.classList.toggle('major', texts.major);
      box.classList.add('on');
      // 两种样式各有一对动画类；换样式时把另一对摘掉，避免两段动画同时挂着。
      if (texts.major) {
        card.classList.remove('ua', 'ub');
        replayAnimation(card, 'ma', 'mb');
      } else {
        card.classList.remove('ma', 'mb');
        replayAnimation(card, 'ua', 'ub');
      }
      return banner;
    },
    tick(nowMs) {
      if (banner === null) return false;
      if (bannerExpired(banner, nowMs)) {
        clear();
        return false;
      }
      return true;
    },
    clear,
  };
}

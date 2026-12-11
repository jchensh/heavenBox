/**
 * “变强了”横幅的显示：屏幕中间偏上弹出「战力 +N ↑」，带当前战力、属性变化和换下 / 换上的品质。
 * 数据和合并规则在 upgrade-banner.ts；这里只管填字、上色（品质色）和重播动画（放大一下 + 一道扫光，在 CSS 里）。
 */
import { replayAnimation, setStyle, setText } from './dom-util.ts';
import { bannerExpired, pushUpgrade, upgradeBannerTexts, type LootEvent, type UpgradeBanner } from './upgrade-banner.ts';

export const UPGRADE_PARTS = ['upgrade', 'upgrade-card', 'upgrade-title', 'upgrade-total', 'upgrade-stats', 'upgrade-items'] as const;

export type UpgradePartName = (typeof UPGRADE_PARTS)[number];

export interface UpgradeBannerView {
  /** 换上了一件装备：弹出（或合并进）横幅。 */
  push(event: LootEvent, nowMs: number): UpgradeBanner;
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
      box.classList.add('on');
      replayAnimation(card, 'ua', 'ub');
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

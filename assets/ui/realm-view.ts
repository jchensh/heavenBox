/**
 * 底部面板里的阶位：徽章（“骑士·中阶”，颜色跟大阶走）+ 余烬条 + “余烬 30/100”。
 *  - 升一层：徽章闪一下（小庆祝）；跨大阶的大庆祝在屏幕中间的横幅里（upgrade-banner-view.ts）。
 *  - 分解装备得到余烬：余烬条上方冒一个“余烬 +N”落进余烬条，连着得到的合并成一个数字（exp-gain.ts）。
 */
import type { HudState } from '../shared/royale-protocol.ts';
import { replayAnimation, setStyle, setText } from './dom-util.ts';
import { pushExpGain, type ExpGain } from './exp-gain.ts';
import { expGainText, realmBarFraction, realmExpText, realmInfo } from './realm-format.ts';

export const REALM_PARTS = ['realm', 'realm-fill', 'realm-exp', 'exp-gain'] as const;

export type RealmPartName = (typeof REALM_PARTS)[number];

export interface RealmView {
  update(self: Pick<HudState['self'], 'realmLevel' | 'realmExpInto' | 'realmExpSpan' | 'realmProgress'>): void;
  /** 升了一层：徽章闪一下。 */
  levelUp(major: boolean): void;
  /** 得到了余烬：冒“余烬 +N”。 */
  gain(amount: number, nowMs: number): ExpGain | null;
  reset(): void;
}

export function createRealmView(part: (name: RealmPartName) => HTMLElement): RealmView {
  const badge = part('realm');
  const fill = part('realm-fill');
  const exp = part('realm-exp');
  const floater = part('exp-gain');
  let gain: ExpGain | null = null;
  let major = -1;

  return {
    update(self) {
      const info = realmInfo(self.realmLevel ?? 0);
      setText(badge, info.name);
      setStyle(badge, '--fx-q', info.color);
      setStyle(fill, '--fx-q', info.color);
      if (major !== info.major) {
        for (let i = 0; i < 3; i++) badge.classList.toggle(`major-${i}`, i === info.major);
        major = info.major;
      }
      setStyle(fill, 'transform', `scaleX(${Math.round(realmBarFraction(self) * 1000) / 1000})`);
      setText(exp, realmExpText(self.realmExpInto ?? 0, self.realmExpSpan ?? 0));
    },
    levelUp(isMajor) {
      badge.classList.toggle('big', isMajor);
      replayAnimation(badge, 'ra', 'rb');
    },
    gain(amount, nowMs) {
      if (!(amount > 0)) return gain;
      gain = pushExpGain(gain, amount, nowMs);
      setText(floater, expGainText(gain.total));
      replayAnimation(floater, 'ea', 'eb');
      replayAnimation(fill, 'ga', 'gb');
      return gain;
    },
    reset() {
      gain = null;
      major = -1;
      floater.classList.remove('ea', 'eb');
      badge.classList.remove('ra', 'rb', 'big');
    },
  };
}

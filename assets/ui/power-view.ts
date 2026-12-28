/**
 * 底部面板里和“战力”有关的一整块：让玩家看得见自己变强了。
 *  - 战力数字：涨了不是直接跳，而是滚上去（rollup.ts），同时闪一下并冒出 +N；
 *  - 威名徽章（新兵 → 老兵 → 勇将 → 英豪 → 传奇，power-tier.ts）+ 到下一段的进度条，升段时闪光；
 *  - 战力排名（在还活着的人里排第几，power-rank.ts）；
 *  - 攻击 / 防御 / 生命 / 移速 旁边冒绿色的 +x（换上更强的装备、升阶位时）。
 * 阶位徽章和余烬条在 realm-view.ts，六个战斗属性在 attrs-view.ts。
 */
import type { HudState } from '../shared/royale-protocol.ts';
import { replayAnimation, setStyle, setText } from './dom-util.ts';
import { formatPower, formatSpeed } from './hud-format.ts';
import { powerRank, powerRankText } from './power-rank.ts';
import { classPowerTierThresholds, POWER_TIER_NAMES, powerTierInfo, tierNextText, type PowerTierInfo } from './power-tier.ts';
import { rollDone, rollNow, startRoll, type Roll } from './rollup.ts';
import type { Stats } from '../sim/types.ts';
import { statDeltaText } from './upgrade-banner.ts';

export const POWER_PARTS = [
  'power', 'power-delta', 'tier', 'tier-fill', 'tier-next', 'power-rank',
  'stat-atk', 'stat-def', 'stat-hp', 'stat-spd', 'stat-atk-d', 'stat-def-d', 'stat-hp-d', 'stat-spd-d',
] as const;

export type PowerPartName = (typeof POWER_PARTS)[number];

export interface PowerView {
  /**
   * 按最新状态刷新。gained = 这一条状态里战力涨了多少（没涨给 null）。
   * 返回升到的新威名；没升段返回 null。
   */
  update(state: HudState, nowMs: number, gained: number | null): PowerTierInfo | null;
  /** 换上装备 / 升阶位：在各属性旁边冒 +x（delta = 四项最终属性各变了多少）。 */
  showDeltas(delta: Partial<Stats> | undefined): void;
  /** 推进数字滚动；还在滚返回 true。 */
  tick(nowMs: number): boolean;
  /** 新的一局：忘掉上一局的战力和威名。 */
  reset(): void;
}

export function createPowerView(part: (name: PowerPartName) => HTMLElement): PowerView {
  const el = {
    power: part('power'), delta: part('power-delta'), tier: part('tier'), tierFill: part('tier-fill'),
    tierNext: part('tier-next'), rank: part('power-rank'),
    atk: part('stat-atk'), def: part('stat-def'), hp: part('stat-hp'), spd: part('stat-spd'),
    atkD: part('stat-atk-d'), defD: part('stat-def-d'), hpD: part('stat-hp-d'), spdD: part('stat-spd-d'),
  };
  /** 战力的真实值（滚动的终点）；null = 这一局还没收到过状态。 */
  let target: number | null = null;
  let roll: Roll | null = null;
  let tierIndex: number | null = null;

  const showDelta = (node: HTMLElement, text: string) => {
    if (text === '') return;
    setText(node, text);
    replayAnimation(node, 'da', 'db');
  };

  const tick = (nowMs: number): boolean => {
    if (target === null) return false;
    if (roll === null) {
      // 没在滚（包括滚到一半被“战力变低”打断）：高亮一定要摘掉，不然会一直亮着。
      el.power.classList.remove('rolling');
      setText(el.power, formatPower(target));
      return false;
    }
    setText(el.power, formatPower(rollNow(roll, nowMs)));
    if (rollDone(roll, nowMs)) roll = null;
    el.power.classList.toggle('rolling', roll !== null);
    return roll !== null;
  };

  return {
    update(state, nowMs, gained) {
      const self = state.self;
      if (target !== null && self.power > target) {
        // 从“现在屏幕上显示的数”接着往上滚（上一次还没滚完也不会往回跳）。
        roll = startRoll(roll ? rollNow(roll, nowMs) : target, self.power, nowMs);
      } else if (self.power !== target) {
        roll = null;
      }
      target = self.power;
      tick(nowMs);
      if (gained !== null && gained > 0) {
        replayAnimation(el.power, 'pa', 'pb');
        setText(el.delta, `+${formatPower(gained)}`);
        replayAnimation(el.delta, 'pa', 'pb');
      }

      setText(el.atk, formatPower(self.atk));
      setText(el.def, formatPower(self.def));
      setText(el.hp, formatPower(self.maxHp));
      setText(el.spd, formatSpeed(self.speed));

      // 威名：徽章、进度条、还差多少（门槛按自己的职业算）
      const info = powerTierInfo(self.power, classPowerTierThresholds(self.cls?.id));
      setText(el.tier, info.name);
      for (let i = 0; i < POWER_TIER_NAMES.length; i++) el.tier.classList.toggle(`tier-${i}`, i === info.index);
      setStyle(el.tierFill, 'transform', `scaleX(${Math.round(info.progress * 1000) / 1000})`);
      setText(el.tierNext, tierNextText(info));
      const promoted = tierIndex !== null && info.index > tierIndex;
      tierIndex = info.index;
      if (promoted) replayAnimation(el.tier, 'ta', 'tb');

      setText(el.rank, self.alive ? powerRankText(powerRank(self.power, state.minimap.fighters)) : '');
      return promoted ? info : null;
    },
    showDeltas(delta) {
      showDelta(el.atkD, statDeltaText(delta?.atk ?? 0));
      showDelta(el.defD, statDeltaText(delta?.def ?? 0));
      showDelta(el.hpD, statDeltaText(delta?.maxHp ?? 0));
      showDelta(el.spdD, statDeltaText(delta?.speed ?? 0, 1));
    },
    tick,
    reset() {
      target = null;
      roll = null;
      tierIndex = null;
      el.power.classList.remove('rolling');
    },
  };
}

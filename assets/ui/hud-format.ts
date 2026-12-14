/**
 * HUD 的纯文字 / 数值格式化（不碰 DOM，方便单元测试）。
 * 所有给玩家看的字都从这里出。
 */
import { EXP_NAME, MONSTER_TIERS, RARITY_COLORS, RARITY_NAMES, SLOT_NAMES } from '../sim/config.ts';
import type { EquippedRarity, Rarity, Slot } from '../sim/types.ts';
import type { HudEvent, HudState } from '../shared/royale-protocol.ts';

export function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/** 秒 → "mm:ss"（向下取整；负数和非数字当 0）。 */
export function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 倒计时用：向上取整（剩 0.2 秒显示 00:01，而不是 00:00）。 */
export function formatCountdown(seconds: number): string {
  return formatClock(Math.ceil(Number.isFinite(seconds) ? Math.max(0, seconds) : 0));
}

export function formatAlive(alive: number, total: number): string {
  return `${Math.max(0, Math.round(alive))}/${Math.max(0, Math.round(total))}`;
}

/** 百分比去掉多余的小数：1 → "1"，2.5 → "2.5"。 */
export function formatPercent(value: number): string {
  const v = Number.isFinite(value) ? Math.max(0, value) : 0;
  return String(Math.round(v * 10) / 10);
}

export type CircleLineMode = 'waiting' | 'soon' | 'shrinking' | 'closed';

export interface CircleLine {
  text: string;
  mode: CircleLineMode;
}

/** 还剩这么多秒风暴开始收拢时，状态行变成提醒色。 */
export const CIRCLE_SOON_SECONDS = 15;

/**
 * 顶部的风暴状态行。circle.phase = 已经开始过几轮（0～7）：
 *  - 没在缩：显示下一轮「第 k/7 轮  mm:ss 后风暴收拢」；
 *  - 正在缩：显示当前轮「第 k/7 轮  风暴收拢中 mm:ss」；
 *  - 全部缩完：「决战！风暴已合拢」。
 */
export function circleLine(circle: Pick<HudState['circle'], 'phase' | 'totalPhases' | 'shrinking' | 'secondsToNextChange'>): CircleLine {
  const total = Math.max(1, Math.round(circle.totalPhases));
  const started = Math.min(total, Math.max(0, Math.round(circle.phase)));
  if (circle.shrinking) {
    return { text: `第 ${Math.max(1, started)}/${total} 轮  风暴收拢中 ${formatCountdown(circle.secondsToNextChange)}`, mode: 'shrinking' };
  }
  if (started >= total) return { text: '决战！风暴已合拢', mode: 'closed' };
  return {
    text: `第 ${started + 1}/${total} 轮  ${formatCountdown(circle.secondsToNextChange)} 后风暴收拢`,
    mode: circle.secondsToNextChange <= CIRCLE_SOON_SECONDS ? 'soon' : 'waiting',
  };
}

export function circleDamageText(percentPerSecond: number): string {
  return `${formatPercent(percentPerSecond)}%/秒`;
}

export function outsideWarningText(percentPerSecond: number): string {
  return `你在风暴里！每秒 -${formatPercent(percentPerSecond)}% 生命`;
}

export function circleBannerText(phase: number, started: boolean): string {
  return started ? `第 ${phase} 轮风暴开始收拢！` : `第 ${phase} 轮风暴已停下`;
}

// ───────────────────────── 战力对比 ─────────────────────────

export type PowerRelation = 'stronger' | 'weaker' | 'equal';

/** 两边战力相差在这个比例以内算“差不多”。 */
export const POWER_EQUAL_BAND = 0.1;

/** 对方和我比：stronger = 对方比我强（红），weaker = 对方比我弱（绿），equal = 相差 10% 以内（白）。 */
export function comparePower(own: number, other: number): PowerRelation {
  const base = Math.max(1, own);
  if (other > base * (1 + POWER_EQUAL_BAND)) return 'stronger';
  if (other < base * (1 - POWER_EQUAL_BAND)) return 'weaker';
  return 'equal';
}

export const POWER_RELATION_COLORS: Readonly<Record<PowerRelation, string>> = {
  stronger: '#ff5a5a',
  weaker: '#5dff8a',
  equal: '#ffffff',
};

export function powerColor(own: number, other: number): string {
  return POWER_RELATION_COLORS[comparePower(own, other)];
}

export function formatPower(power: number): string {
  return String(Math.max(0, Math.round(Number.isFinite(power) ? power : 0)));
}

// ───────────────────────── 自己的状态 ─────────────────────────

/** 血量文字：活着时至少显示 1（0.4 血不显示成 0）。 */
export function formatHp(hp: number, maxHp: number): string {
  const shown = hp > 0 ? Math.max(1, Math.ceil(hp)) : 0;
  return `${shown} / ${Math.max(0, Math.round(maxHp))}`;
}

export function hpFraction(hp: number, maxHp: number): number {
  return maxHp > 0 ? clamp01(hp / maxHp) : 0;
}

export type HpLevel = 'high' | 'mid' | 'low';

export function hpLevel(fraction: number): HpLevel {
  return fraction <= 0.25 ? 'low' : fraction <= 0.5 ? 'mid' : 'high';
}

export function formatSpeed(speed: number): string {
  return (Number.isFinite(speed) ? speed : 0).toFixed(1);
}

/** 冷却剩余秒数的显示：0 → 空串；不足 1 秒显示一位小数；其余向上取整。 */
export function cooldownText(seconds: number): string {
  if (!(seconds > 0)) return '';
  return seconds < 1 ? seconds.toFixed(1) : String(Math.ceil(seconds));
}

/** 冷却遮罩占技能格的比例（1 = 刚放完，0 = 可用）。 */
export function cooldownFraction(seconds: number, totalSeconds: number): number {
  return totalSeconds > 0 ? clamp01(seconds / totalSeconds) : 0;
}

export function rarityName(rarity: EquippedRarity): string {
  return rarity === -1 ? '空' : (RARITY_NAMES[rarity] ?? '空');
}

/** 品质颜色；没穿返回 null（用样式里的默认灰色）。 */
export function rarityColor(rarity: EquippedRarity): string | null {
  return rarity === -1 ? null : (RARITY_COLORS[rarity] ?? null);
}

// ───────────────────────── 播报 ─────────────────────────

/** 换上了一件装备的提示：“换上 紫晶 · 武器”；战力没涨的（玩家自己愿意换）把战力变化写在后面。 */
export function replaceToastText(slot: Slot, rarity: Rarity, powerBefore: number, powerAfter: number): string {
  const item = `${rarityName(rarity)} · ${SLOT_NAMES[slot] ?? slot}`;
  const d = Math.round(powerAfter - powerBefore);
  if (d > 0) return `换上 ${item}`;
  return d < 0 ? `换上 ${item}（战力 -${-d}）` : `换上 ${item}（战力不变）`;
}

/** 自动分解的合并提示：“自动分解 ×3，余烬 +42”。 */
export function autoDismantleToastText(count: number, exp: number): string {
  return `自动分解 ×${Math.max(1, Math.round(count))}，${EXP_NAME} +${Math.max(0, Math.round(exp))}`;
}

/** 对比窗口被打断的小提示；正常关（处理完 / 阵亡）不提示，返回空串。 */
export function lootCloseText(reason: 'moved' | 'done' | 'dead' | 'out-of-reach'): string {
  if (reason === 'moved') return '移动了，拾取已中断';
  if (reason === 'out-of-reach') return '离得太远，拾取已中断';
  return '';
}

/** 稀有掉落：“稀有掉落！星陨 · 武器”。 */
export function rareDropText(slot: Slot, rarity: Rarity): string {
  return `稀有掉落！${rarityName(rarity)} · ${SLOT_NAMES[slot] ?? slot}`;
}

export type KillEvent = Extract<HudEvent, { kind: 'kill' }>;

export function killFeedText(event: Pick<KillEvent, 'killer' | 'victim' | 'byCircle' | 'byMonster'>): string {
  if (event.byCircle) return `${event.victim} 被凋零风暴吞没`;
  if (event.byMonster) return `${event.victim} 被怪物「${event.killer}」击杀`;
  return `${event.killer} 击败了 ${event.victim}`;
}

// ───────────────────────── 头顶标签 ─────────────────────────

/** 怪物档位（1～4）→ 名字；不认识的档位返回“怪物”。 */
export function monsterTierName(tier: number): string {
  return MONSTER_TIERS.find((t) => t.tier === tier)?.name ?? '怪物';
}

/** 名字太长就截断（UI 校验不允许 text-overflow，只能在这里截）。 */
export function truncateName(name: string, maxChars = 8): string {
  const chars = [...name];
  return chars.length <= maxChars ? name : `${chars.slice(0, maxChars - 1).join('')}…`;
}

/**
 * 标签的远近淡化范围（米，按“离镜头的距离”算）。
 * 现在是固定俯视镜头：镜头离主角 17～28 米（见 assets/game/royale-camera.ts），屏幕最远的角落离镜头大约 40 米。
 * 所以 45 米以内一律满尺寸、不透明——正常画面里的标签不会被缩小变淡；只有更远的（万一以后镜头能拉得更远）才逐渐变小。
 */
export const LABEL_NEAR = 45;
export const LABEL_FAR = 90;

/** 标签随距离缩小：45 米内 1 倍，90 米外 0.6 倍。 */
export function labelScale(dist: number): number {
  const t = clamp01((dist - LABEL_NEAR) / (LABEL_FAR - LABEL_NEAR));
  return Math.round((1 - 0.4 * t) * 100) / 100;
}

/** 标签随距离变淡：45 米内不透明，90 米外 0.45。 */
export function labelAlpha(dist: number): number {
  const t = clamp01((dist - LABEL_NEAR) / (LABEL_FAR - LABEL_NEAR));
  return Math.round((1 - 0.55 * t) * 100) / 100;
}

// ───────────────────────── 结算 ─────────────────────────

export const WIN_TITLE = '烬冠加冕，王座归你！';

export function resultTitle(rank: number, won = false): string {
  return won || rank === 1 ? WIN_TITLE : `第 ${Math.max(2, Math.round(rank))} 名`;
}

/** 结算副标题：怎么输的 / 谁赢了。 */
export function resultSubtitle(info: { won: boolean; killedBy: string; winnerName: string; finished: boolean }): string {
  if (info.won) return '你是最后的幸存者';
  const parts: string[] = [];
  if (info.killedBy) parts.push(info.killedBy === '凋零风暴' ? '你被凋零风暴吞没' : `你被 ${info.killedBy} 击败`);
  if (info.finished && info.winnerName) parts.push(`本局冠军：${info.winnerName}`);
  else if (!info.finished) parts.push('比赛还在继续');
  return parts.join(' · ');
}

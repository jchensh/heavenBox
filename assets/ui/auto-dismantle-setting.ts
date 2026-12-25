/**
 * “自动分解”设置（纯逻辑）：一个 0～7 的门槛，品质【低于】它的装备按 F 时直接分解、不弹窗口。0 = 关。
 *  - 选项文字：“关 / 低于 翠铜 / 低于 霜银 …”；
 *  - 玩家选过的值记在浏览器的 localStorage 里（读写都包了 try/catch：隐私模式、被禁用时就当没存过）；
 *  - 真正生效的值以引擎发回来的 HudState.self.autoDismantleBelow 为准，这里只负责“记住”和“每局开头重发一次”。
 */
import { AUTO_DISMANTLE_DEFAULT, AUTO_DISMANTLE_MAX, RARITY_NAMES } from '../sim/config.ts';

export const AUTO_DISMANTLE_STORAGE_KEY = 'tiangong-royale.autoDismantleBelow';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 截成 0～AUTO_DISMANTLE_MAX 的整数；坏数据当默认值（关）。 */
export function clampAutoDismantle(value: unknown): number {
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n)) return AUTO_DISMANTLE_DEFAULT;
  return Math.min(AUTO_DISMANTLE_MAX, Math.max(0, Math.round(n)));
}

/** 门槛 → 一句话：“关” / “低于 霜银”。 */
export function autoDismantleLabel(below: number): string {
  const b = clampAutoDismantle(below);
  return b === 0 ? '关' : `低于 ${RARITY_NAMES[b]}`;
}

/** 设置面板上那一行：“自动分解：低于 霜银”。 */
export function autoDismantleSummary(below: number): string {
  return `自动分解：${autoDismantleLabel(below)}`;
}

export interface AutoDismantleOption {
  below: number;
  label: string;
  /** 上色用的品质（门槛那一档）；“关”为 -1。 */
  rarity: number;
}

/** 全部选项：0（关）～ AUTO_DISMANTLE_MAX。 */
export function autoDismantleOptions(): AutoDismantleOption[] {
  const out: AutoDismantleOption[] = [];
  for (let below = 0; below <= AUTO_DISMANTLE_MAX; below++) out.push({ below, label: autoDismantleLabel(below), rarity: below === 0 ? -1 : below });
  return out;
}

/** 从本地存储读一个字符串；没存过 / 读不了返回 null。 */
export function readStored(storage: StorageLike | null | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 往本地存储写一个字符串；存不了返回 false（不影响这一局生效）。 */
export function writeStored(storage: StorageLike | null | undefined, key: string, value: string): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** 读出上次存的门槛；没存过 / 读不了 / 存的不是数返回 null。 */
export function loadAutoDismantle(storage: StorageLike | null | undefined): number | null {
  const raw = readStored(storage, AUTO_DISMANTLE_STORAGE_KEY);
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? clampAutoDismantle(n) : null;
}

/** 存下门槛；存不了返回 false。 */
export function saveAutoDismantle(storage: StorageLike | null | undefined, below: number): boolean {
  return writeStored(storage, AUTO_DISMANTLE_STORAGE_KEY, String(clampAutoDismantle(below)));
}

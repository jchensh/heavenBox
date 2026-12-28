/**
 * 和职业有关、要记在浏览器里的两样东西（读写坏了都当没存过）：上次选的职业、“本职业词条不自动分解”开关。
 * 开关真正生效的值以引擎发回来的 HudState.self.autoKeepMain 为准，这里只负责记住和每局开头重发一次（做法同自动分解门槛）。
 */
import type { ClassId } from '../sim/types.ts';
import { readStored, writeStored, type StorageLike } from './auto-dismantle-setting.ts';
import { isClassId } from './class-format.ts';

export const CLASS_STORAGE_KEY = 'tiangong-royale.class';
export const KEEP_MAIN_STORAGE_KEY = 'tiangong-royale.autoKeepMain';

export function loadClass(storage: StorageLike | null | undefined): ClassId | null {
  const raw = readStored(storage, CLASS_STORAGE_KEY);
  return isClassId(raw) ? raw : null;
}
export function saveClass(storage: StorageLike | null | undefined, id: ClassId): boolean {
  return writeStored(storage, CLASS_STORAGE_KEY, id);
}

/** null = 从没动过这个开关（用引擎的默认值，不主动发）。 */
export function loadKeepMain(storage: StorageLike | null | undefined): boolean | null {
  const raw = readStored(storage, KEEP_MAIN_STORAGE_KEY);
  return raw === '1' ? true : raw === '0' ? false : null;
}
export function saveKeepMain(storage: StorageLike | null | undefined, on: boolean): boolean {
  return writeStored(storage, KEEP_MAIN_STORAGE_KEY, on ? '1' : '0');
}

/**
 * 局域网对战里自己的名字，记在浏览器里（读写坏了都当没存过）。
 * 界面上没有输入框（焦点会和引擎抢键盘）：名字来自网址的 name 参数，或者上一次服务器给定下来的那个。
 * 真正用哪个名字由服务器说了算（重名会改），HUD 在房间名单里看到自己的名字就存下来，下次打开直接用。
 */
import { readStored, writeStored, type StorageLike } from './auto-dismantle-setting.ts';

export const NAME_STORAGE_KEY = 'tiangong-royale.name';
/** 报给服务器的名字最多这么多个字（多的截掉；名牌上只显示得下 8 个）。 */
export const NAME_MAX_CHARS = 16;

/** 收拾一个名字：不是字符串当没有，去掉首尾空白和换行，太长就截。 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return [...raw.replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX_CHARS).join('');
}

/** 上次存的名字；没存过为空串。 */
export function loadName(storage: StorageLike | null | undefined): string {
  return cleanName(readStored(storage, NAME_STORAGE_KEY));
}

/** 存下名字（空的不存）；存不了返回 false。 */
export function saveName(storage: StorageLike | null | undefined, name: string): boolean {
  const clean = cleanName(name);
  return clean !== '' && writeStored(storage, NAME_STORAGE_KEY, clean);
}

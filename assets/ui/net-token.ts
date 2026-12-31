/**
 * 局域网对战的口令，记在这个标签页里（sessionStorage：刷新页面还在，关掉标签页就没了；两个标签页各记各的，是两个人）。
 * 口令是服务器进房间时给的，引擎用 'br-net-token' 消息交过来（见 shared/net-token-message.ts）；页面打开时 'net-join' 把它带回去，
 * 对局中刷新一下页面，回来还是自己那个座位（1 分钟内；过期了、服务器重启过，服务器不认得，就当新人进）。
 * 读写坏了都当没存过。
 */
import { isNetToken } from '../shared/net-token-message.ts';
import { readStored, writeStored, type StorageLike } from './auto-dismantle-setting.ts';

export const TOKEN_STORAGE_KEY = 'tiangong-royale.vs-token';

/** 这个标签页存着的口令；没存过、存的东西不像口令，为空串。 */
export function loadToken(storage: StorageLike | null | undefined): string {
  const stored = readStored(storage, TOKEN_STORAGE_KEY);
  return isNetToken(stored) ? stored : '';
}

/** 存下口令（不像口令的不存）；存不了返回 false。 */
export function saveToken(storage: StorageLike | null | undefined, token: unknown): boolean {
  return isNetToken(token) && writeStored(storage, TOKEN_STORAGE_KEY, token);
}

/**
 * 局域网对战：引擎 → 页面（HUD）的“口令”消息。
 *
 * 口令是服务器在进房间时发的（assets/net/net-protocol.ts 的 welcome.token），断线以后带着它连回去，服务器才认得“还是这个人”、
 * 把座位还给他。引擎那个线程没有能存东西的地方，所以收到口令（或者换了一个）就发这条消息，由页面存进 sessionStorage
 * （按标签页存：两个标签页是两个人，不会互相顶）；下次页面打开，'net-join' 命令把它带回来。
 * 口令只对拿着它的这个人有用（别人拿到就能顶替他），所以只在这条消息里走一次，不放进每秒十几包的 HUD 状态里。
 */
export interface NetTokenMessage {
  type: 'br-net-token';
  token: string;
}

/** 口令的样子（和 assets/net/net-protocol.ts 读 hello 时认的一样）：字母、数字、下划线、连字符，最多 64 个。 */
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

export function isNetToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN.test(token);
}

export function netTokenMessage(token: string): NetTokenMessage {
  return { type: 'br-net-token', token };
}

export function isNetTokenMessage(data: unknown): data is NetTokenMessage {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'br-net-token' && isNetToken((data as { token?: unknown }).token);
}
